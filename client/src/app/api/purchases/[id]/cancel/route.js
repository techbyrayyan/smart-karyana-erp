export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../../lib/db';
import { verifyAuth } from '../../../../../lib/authHelper';
import Purchase from '../../../../../models/Purchase';
import Supplier from '../../../../../models/Supplier';
import AuditLog from '../../../../../models/AuditLog';
import { runInTransaction } from '../../../../../lib/dbTransaction';
import { cancelPurchaseStock } from '../../../../../services/stockService';

export async function POST(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();

    const { result, transactionUsed } = await runInTransaction(async (session) => {
      const purchase = await Purchase.findById(params.id).session(session);
      if (!purchase) {
        const err = new Error('Purchase not found');
        err.statusCode = 404;
        throw err;
      }
      if (auth.user?.shopId && purchase.shopId && String(purchase.shopId) !== String(auth.user.shopId)) {
        const err = new Error('Forbidden: cross-shop access denied');
        err.statusCode = 403;
        throw err;
      }
      if (purchase.status === 'cancelled') {
        const err = new Error('Purchase is already cancelled');
        err.statusCode = 400;
        throw err;
      }

      const movements = await cancelPurchaseStock(purchase, { session, authUser: auth.user });

      if (purchase.supplier) {
        const unpaidDelta = Math.max(0, (Number(purchase.total) || 0) - (Number(purchase.paidAmount) || 0));
        await Supplier.findByIdAndUpdate(
          purchase.supplier,
          {
            $inc: {
              totalPurchases: -1,
              totalAmount: -(Number(purchase.total) || 0),
              balance: -unpaidDelta,
            },
          },
          { session }
        );
      }

      purchase.status = 'cancelled';
      await purchase.save({ session });

      await AuditLog.create(
        [
          {
            action: 'CANCEL_PURCHASE',
            entityType: 'Purchase',
            entityId: String(purchase._id),
            shopId: purchase.shopId || auth.user?.shopId || null,
            changes: {
              invoiceNumber: purchase.invoiceNumber,
              reversedMovements: movements.length,
            },
            performedBy: auth.user?.username || 'Shop Owner',
          },
        ],
        { session }
      );

      return { purchase, reversedMovementsCount: movements.length };
    });

    return NextResponse.json({
      success: true,
      message: 'Purchase cancelled and stock reversed safely.',
      transactionUsed,
      ...result,
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, message: error.message },
      { status: error.statusCode || 500 }
    );
  }
}
