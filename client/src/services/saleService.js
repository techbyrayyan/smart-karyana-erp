import mongoose from 'mongoose';
import Sale from '../models/Sale.js';
import Customer from '../models/Customer.js';
import Product from '../models/Product.js';
import { hasUrduScript, toUrduText } from '../lib/urduLocalization.js';
import { runInTransaction } from '../lib/dbTransaction.js';
import { deductSaleStock, revertSaleStock, escapeRegex, PurchaseValidationError } from './stockService.js';

async function generateReceiptNumber(session = null, shopId = null) {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `SK-${dateStr}`;

  const filter = { receiptNumber: new RegExp(`^${prefix}`) };
  if (shopId) filter.shopId = shopId;

  const q = Sale.findOne(filter).sort({ receiptNumber: -1 });
  if (session) q.session(session);
  const lastSale = await q;

  let sequence = 1;
  if (lastSale && lastSale.receiptNumber) {
    const parts = lastSale.receiptNumber.split('-');
    const lastSeq = parseInt(parts[2], 10);
    if (!isNaN(lastSeq)) {
      sequence = lastSeq + 1;
    }
  }

  return `${prefix}-${String(sequence).padStart(4, '0')}`;
}

/**
 * Create a POS Sale atomically inside a MongoDB transaction, deducting stock and updating stockStatus.
 */
export async function createSaleTransaction({ payload = {}, authUser = null, connection = mongoose.connection } = {}) {
  const {
    customerId,
    customerName,
    customerPhone,
    isWalkIn,
    items,
    discount = 0,
    paidAmount,
    paymentMethod = 'cash',
    notes = '',
  } = payload;

  if (!Array.isArray(items) || items.length === 0) {
    throw new PurchaseValidationError('At least one sale item is required.', { statusCode: 400 });
  }

  const shopId = authUser?.shopId || null;

  const { result, transactionUsed } = await runInTransaction(
    async (session) => {
      // Batch-fetch referenced products in ONE query on the session instead of N serial queries
      const objectIds = items
        .map((it) => it.product?._id || it.product)
        .filter((id) => id && mongoose.Types.ObjectId.isValid(String(id)))
        .map((id) => String(id));
      const uniqueObjIds = [...new Set(objectIds)];
      const productById = new Map();
      if (uniqueObjIds.length > 0) {
        const q = Product.find({ _id: { $in: uniqueObjIds } }).select('-priceHistory');
        if (session) q.session(session);
        const foundDocs = await q.lean();
        for (const doc of foundDocs) {
          productById.set(String(doc._id), doc);
        }
      }

      const processedItems = [];
      let subtotal = 0;

      for (const item of items) {
        const prodId = item.product?._id || item.product;
        let product =
          prodId && mongoose.Types.ObjectId.isValid(String(prodId))
            ? productById.get(String(prodId)) || null
            : null;
        if (!product && item.productId) {
          const filter = { productId: item.productId };
          if (shopId) filter.shopId = shopId;
          const q = Product.findOne(filter).select('-priceHistory');
          if (session) q.session(session);
          product = await q.lean();
        }
        if (!product && item.productName) {
          const filter = {
            name: { $regex: new RegExp(`^${escapeRegex(item.productName.trim())}$`, 'i') },
            isArchived: { $ne: true },
            isMerged: { $ne: true },
          };
          if (shopId) filter.shopId = shopId;
          const q = Product.findOne(filter).select('-priceHistory');
          if (session) q.session(session);
          product = await q.lean();
        }

        const qty = Number(item.quantity) || 1;
        const price =
          item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== ''
            ? Number(item.unitPrice)
            : product
              ? product.sellingPrice || product.pricePerUnit || product.salePrice || 0
              : 0;
        const mult = Number(item.multiplier) || 1;
        const lineTotal =
          item.lineTotal !== undefined && Number(item.lineTotal) > 0
            ? Number(item.lineTotal)
            : parseFloat((qty * price).toFixed(2));
        const costPrice = product ? parseFloat(((product.purchasePrice || 0) * mult).toFixed(2)) : 0;

        const resolvedEngName = item.productName || product?.name || 'Item';
        const explicitUrdu = item.productNameUrdu || product?.nameUrdu || '';
        const resolvedUrdu = hasUrduScript(explicitUrdu)
          ? explicitUrdu
          : hasUrduScript(toUrduText(resolvedEngName))
            ? toUrduText(resolvedEngName)
            : explicitUrdu;

        subtotal += lineTotal;
        processedItems.push({
          product: product ? product._id : undefined,
          productId: product ? product.productId : item.productId || undefined,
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

      const disc = parseFloat(Number(discount).toFixed(2)) || 0;
      const grandTotal = Math.max(0, parseFloat((subtotal - disc).toFixed(2)));
      const paid = paidAmount !== undefined ? parseFloat(Number(paidAmount).toFixed(2)) : grandTotal;
      const remainingBalance = Math.max(0, parseFloat((grandTotal - paid).toFixed(2)));

      let paymentStatus = 'paid';
      if (paymentMethod === 'credit_khata' || paid <= 0) {
        paymentStatus = 'unpaid';
      } else if (paid < grandTotal) {
        paymentStatus = 'partial';
      }

      const receiptNumber = await generateReceiptNumber(session, shopId);
      const saleId = new mongoose.Types.ObjectId();

      // Deduct stock first inside transaction (throws PurchaseValidationError if insufficient stock)
      await deductSaleStock(processedItems, saleId, `Customer Sale #${receiptNumber}`, {
        session,
        authUser,
      });

      const [sale] = await Sale.create(
        [
          {
            _id: saleId,
            shopId,
            receiptNumber,
            customer: customerId || undefined,
            customerName: isWalkIn ? 'Walk-in Customer' : customerName || 'General Customer',
            customerPhone: customerPhone || '',
            isWalkIn: !!isWalkIn,
            items: processedItems,
            subtotal,
            discount: disc,
            grandTotal,
            paidAmount: paid,
            remainingBalance,
            paymentMethod,
            paymentStatus,
            notes,
            date: new Date(),
            saleDate: new Date(),
          },
        ],
        { session }
      );

      if (customerId && remainingBalance > 0) {
        await Customer.findByIdAndUpdate(
          customerId,
          {
            $inc: {
              balance: remainingBalance,
              totalSpent: grandTotal,
              totalPurchases: 1,
            },
            $set: { lastPurchaseDate: new Date() },
          },
          { session }
        );
      }

      return { sale };
    },
    { connection }
  );

  return {
    sale: result.sale,
    transactionUsed,
  };
}

export async function voidSaleTransaction({ saleId, authUser = null, connection = mongoose.connection } = {}) {
  const { result, transactionUsed } = await runInTransaction(
    async (session) => {
      const sale = await Sale.findById(saleId).session(session);
      if (!sale) {
        throw new PurchaseValidationError('Sale not found', { statusCode: 404 });
      }
      if (authUser?.shopId && sale.shopId && String(sale.shopId) !== String(authUser.shopId)) {
        throw new PurchaseValidationError('Forbidden: cross-shop access denied', { statusCode: 403 });
      }
      if (sale.status === 'voided') {
        throw new PurchaseValidationError('Sale is already voided', { statusCode: 400 });
      }

      await revertSaleStock(sale.items, sale._id, `Sale Voided: #${sale.receiptNumber}`, {
        session,
        authUser,
      });

      if (sale.customer) {
        const cust = await Customer.findById(sale.customer).session(session);
        if (cust) {
          if (sale.remainingBalance > 0) {
            cust.balance = Math.max(0, parseFloat((cust.balance - sale.remainingBalance).toFixed(2)));
          }
          cust.totalSpent = Math.max(0, parseFloat((cust.totalSpent - sale.grandTotal).toFixed(2)));
          cust.totalPurchases = Math.max(0, cust.totalPurchases - 1);
          await cust.save({ session });
        }
      }

      sale.status = 'voided';
      await sale.save({ session });

      return { sale };
    },
    { connection }
  );

  return { sale: result.sale, transactionUsed };
}
