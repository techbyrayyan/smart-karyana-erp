export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../../lib/db';
import { verifyAuth } from '../../../../../lib/authHelper';
import { voidSaleTransaction } from '../../../../../services/saleService';
import { PurchaseValidationError } from '../../../../../services/stockService';
import { TransactionUnsupportedError } from '../../../../../lib/dbTransaction';

export async function POST(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const { sale, transactionUsed } = await voidSaleTransaction({
      saleId: params.id,
      authUser: auth.user,
    });

    return NextResponse.json({ success: true, message: 'Sale voided', sale, transactionUsed });
  } catch (error) {
    if (error instanceof PurchaseValidationError || error instanceof TransactionUnsupportedError) {
      return NextResponse.json({ success: false, message: error.message }, { status: error.statusCode });
    }
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
