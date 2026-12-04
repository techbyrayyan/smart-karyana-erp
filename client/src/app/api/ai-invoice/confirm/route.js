export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import {
  confirmPurchaseTransaction,
  PurchaseValidationError,
  TransactionUnsupportedError,
} from '../../../../services/purchaseService';

export async function POST(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const body = await request.json();
    const headerIdempotencyKey = request.headers.get('x-idempotency-key') || '';

    const result = await confirmPurchaseTransaction({
      payload: body,
      authUser: auth.user,
      source: 'ai_scan',
      headerIdempotencyKey,
    });

    return NextResponse.json(
      {
        success: true,
        deduplicated: result.deduplicated,
        message: result.message,
        purchase: result.purchase,
        stockMovementsCount: result.stockMovementsCount,
        transactionUsed: result.transactionUsed,
      },
      { status: result.status }
    );
  } catch (error) {
    if (error instanceof PurchaseValidationError) {
      return NextResponse.json(
        {
          success: false,
          message: error.message,
          requiresConfirmation: error.requiresConfirmation,
          ...error.details,
        },
        { status: error.statusCode }
      );
    }
    if (error instanceof TransactionUnsupportedError) {
      return NextResponse.json(
        {
          success: false,
          message: error.message,
          code: error.code,
        },
        { status: error.statusCode }
      );
    }
    console.error('AI Invoice Confirm error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
