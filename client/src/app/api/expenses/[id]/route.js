export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import Expense from '../../../../models/Expense';

export async function DELETE(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });

    await connectDB();
    const existing = await Expense.findById(params.id);
    if (!existing) {
      return NextResponse.json({ success: false, message: 'Expense not found' }, { status: 404 });
    }
    if (auth.user?.shopId && existing.shopId && String(existing.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }
    const expense = await Expense.findByIdAndDelete(params.id);
    return NextResponse.json({ success: true, message: 'Expense deleted successfully' });
  } catch (error) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
