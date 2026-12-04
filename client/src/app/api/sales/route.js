export const dynamic = 'force-dynamic';
import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import connectDB from '../../../lib/db';
import { verifyAuth } from '../../../lib/authHelper';
import Sale from '../../../models/Sale';
import { createSaleTransaction } from '../../../services/saleService';
import { PurchaseValidationError, escapeRegex } from '../../../services/stockService';
import { TransactionUnsupportedError } from '../../../lib/dbTransaction';

export async function GET(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const { searchParams } = new URL(request.url);
    const filter = searchParams.get('filter') || 'today';
    const search = searchParams.get('search');

    const query = { status: { $ne: 'voided' } };
    if (auth.user?.shopId) {
      query.shopId = auth.user.shopId;
    }

    if (search && search.trim()) {
      const regex = new RegExp(escapeRegex(search.trim()), 'i');
      query.$or = [{ receiptNumber: regex }, { customerName: regex }, { customerPhone: regex }];
    }

    const now = new Date();
    let dateRange = null;
    if (filter === 'today') {
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
      dateRange = { $gte: startOfDay, $lte: endOfDay };
    } else if (filter === 'yesterday') {
      const startOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0);
      const endOfYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
      dateRange = { $gte: startOfYesterday, $lte: endOfYesterday };
    } else if (filter === 'this_week') {
      const startOfWeek = new Date(now);
      startOfWeek.setDate(now.getDate() - now.getDay());
      startOfWeek.setHours(0, 0, 0, 0);
      dateRange = { $gte: startOfWeek };
    } else if (filter === 'this_month') {
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      dateRange = { $gte: startOfMonth };
    }

    if (dateRange) {
      query.$or = query.$or
        ? [{ $and: [{ $or: [{ saleDate: dateRange }, { date: dateRange }, { createdAt: dateRange }] }, { $or: query.$or }] }]
        : [{ saleDate: dateRange }, { date: dateRange }, { createdAt: dateRange }];
    }

    const sales = await Sale.find(query).sort({ createdAt: -1, date: -1 }).limit(100).lean();
    return NextResponse.json({ success: true, count: sales.length, sales });
  } catch (error) {
    console.error('Sales GET error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const body = await request.json();
    const { sale, transactionUsed } = await createSaleTransaction({
      payload: body,
      authUser: auth.user,
    });

    return NextResponse.json({ success: true, message: 'Sale completed', sale, transactionUsed }, { status: 201 });
  } catch (error) {
    if (error instanceof PurchaseValidationError || error instanceof TransactionUnsupportedError) {
      return NextResponse.json({ success: false, message: error.message }, { status: error.statusCode });
    }
    console.error('Sales POST error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
