export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import Customer from '../../../../models/Customer';
import Sale from '../../../../models/Sale';

export async function GET(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });

    await connectDB();
    const customer = await Customer.findById(params.id);
    if (!customer) {
      return NextResponse.json({ success: false, message: 'Customer not found' }, { status: 404 });
    }
    if (auth.user?.shopId && customer.shopId && String(customer.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    const salesHistory = await Sale.find({ customer: params.id, status: { $nin: ['void', 'voided'] } })
      .sort({ saleDate: -1 })
      .limit(50)
      .lean();

    return NextResponse.json({ success: true, customer, salesHistory });
  } catch (error) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function PUT(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });

    await connectDB();
    const existingCust = await Customer.findById(params.id);
    if (!existingCust) {
      return NextResponse.json({ success: false, message: 'Customer not found' }, { status: 404 });
    }
    if (auth.user?.shopId && existingCust.shopId && String(existingCust.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    const body = await request.json();
    const customer = await Customer.findByIdAndUpdate(
      params.id,
      { $set: body },
      { new: true, runValidators: true }
    );
    return NextResponse.json({ success: true, message: 'Customer updated', customer });
  } catch (error) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });

    await connectDB();
    const existingCust = await Customer.findById(params.id);
    if (!existingCust) {
      return NextResponse.json({ success: false, message: 'Customer not found' }, { status: 404 });
    }
    if (auth.user?.shopId && existingCust.shopId && String(existingCust.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    const customer = await Customer.findByIdAndDelete(params.id);
    return NextResponse.json({ success: true, message: 'Customer deleted successfully' });
  } catch (error) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
