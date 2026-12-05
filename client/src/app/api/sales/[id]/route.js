export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import Sale from '../../../../models/Sale';
import Customer from '../../../../models/Customer';
import Product from '../../../../models/Product';
import { hasUrduScript, toUrduText } from '../../../../lib/urduLocalization';
import { deductSaleStock, revertSaleStock, PurchaseValidationError } from '../../../../services/stockService';
import { runInTransaction, TransactionUnsupportedError } from '../../../../lib/dbTransaction';

export async function GET(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const sale = await Sale.findById(params.id).populate('customer').lean();
    if (!sale) {
      return NextResponse.json({ success: false, message: 'Sale not found' }, { status: 404 });
    }
    if (auth.user?.shopId && sale.shopId && String(sale.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    return NextResponse.json({ success: true, sale });
  } catch (error) {
    console.error('Error fetching sale:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function PUT(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const sale = await Sale.findById(params.id);
    if (!sale) {
      return NextResponse.json({ success: false, message: 'Sale not found' }, { status: 404 });
    }
    if (auth.user?.shopId && sale.shopId && String(sale.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    const body = await request.json();
    const { items, discount, paidAmount, customerName, notes } = body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ success: false, message: 'Items array cannot be empty' }, { status: 400 });
    }

    const { result: updatedSale } = await runInTransaction(async (session) => {
      const saleDoc = await Sale.findById(params.id).session(session);
      if (saleDoc.items && saleDoc.items.length > 0) {
        await revertSaleStock(saleDoc.items, saleDoc._id, `Reversal for edit on Receipt #${saleDoc.receiptNumber}`, {
          session,
          authUser: auth.user,
        });
      }

      const processedItems = [];
      let subtotal = 0;

      for (const item of items) {
        const rawProdId = item.product?._id || item.product;
        let product = null;
        let validProdId = null;
        if (rawProdId && mongoose.Types.ObjectId.isValid(rawProdId)) {
          product = await Product.findById(rawProdId).session(session);
          validProdId = product?._id || rawProdId;
        }

        const qty = Number(item.quantity) || 1;
        const price = Number(item.unitPrice) || 0;
        const mult = Number(item.multiplier) || 1;
        const lineTotal = Number(item.lineTotal) || parseFloat((qty * price).toFixed(2));
        const costPrice = product ? parseFloat(((product.purchasePrice || 0) * mult).toFixed(2)) : item.costPrice || 0;

        const resolvedEngName = item.productName || product?.name || 'Item';
        const explicitUrdu = item.productNameUrdu || product?.nameUrdu || '';
        const resolvedUrdu = hasUrduScript(explicitUrdu)
          ? explicitUrdu
          : hasUrduScript(toUrduText(resolvedEngName))
            ? toUrduText(resolvedEngName)
            : explicitUrdu;

        subtotal += lineTotal;
        processedItems.push({
          product: validProdId,
          productId: product?.productId || item.productId || null,
          productName: resolvedEngName,
          productNameUrdu: resolvedUrdu,
          variationName: item.variationName || `${qty} ${item.unit || product?.unit || 'KG'}`,
          quantity: qty,
          unit: item.unit || product?.unit || 'KG',
          multiplier: mult,
          unitPrice: price,
          costPrice,
          lineTotal,
        });
      }

      const disc = parseFloat(Number(discount !== undefined ? discount : saleDoc.discount).toFixed(2)) || 0;
      const grandTotal = Math.max(0, parseFloat((subtotal - disc).toFixed(2)));
      const paid = paidAmount !== undefined ? parseFloat(Number(paidAmount).toFixed(2)) : grandTotal;
      const remainingBalance = Math.max(0, parseFloat((grandTotal - paid).toFixed(2)));

      let paymentStatus = 'paid';
      if (paid <= 0) paymentStatus = 'unpaid';
      else if (paid < grandTotal) paymentStatus = 'partial';

      await deductSaleStock(processedItems, saleDoc._id, `Updated items for Receipt #${saleDoc.receiptNumber}`, {
        session,
        authUser: auth.user,
      });

      if (saleDoc.customer) {
        const customer = await Customer.findById(saleDoc.customer).session(session);
        if (customer) {
          const balanceDiff = remainingBalance - (saleDoc.remainingBalance || 0);
          customer.balance = Math.max(0, parseFloat(((customer.balance || 0) + balanceDiff).toFixed(2)));
          await customer.save({ session });
        }
      }

      saleDoc.items = processedItems;
      saleDoc.subtotal = subtotal;
      saleDoc.discount = disc;
      saleDoc.grandTotal = grandTotal;
      saleDoc.paidAmount = paid;
      saleDoc.remainingBalance = remainingBalance;
      saleDoc.paymentStatus = paymentStatus;
      if (customerName) saleDoc.customerName = customerName;
      if (notes !== undefined) saleDoc.notes = notes;
      saleDoc.status = 'edited';

      await saleDoc.save({ session });
      return saleDoc;
    });

    return NextResponse.json({ success: true, message: 'Sale updated successfully', sale: updatedSale });
  } catch (error) {
    if (error instanceof PurchaseValidationError || error instanceof TransactionUnsupportedError) {
      return NextResponse.json({ success: false, message: error.message }, { status: error.statusCode });
    }
    console.error('Error updating sale:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
