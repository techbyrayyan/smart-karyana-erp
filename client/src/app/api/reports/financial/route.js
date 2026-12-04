export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import Sale from '../../../../models/Sale';
import Purchase from '../../../../models/Purchase';
import Expense from '../../../../models/Expense';

export async function GET(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });

    await connectDB();
    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'month'; // today | yesterday | week | month | custom
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    let start, end;
    const now = new Date();

    if (period === 'today') {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    } else if (period === 'yesterday') {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0);
      end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
    } else if (period === 'week') {
      const dayOfWeek = now.getDay();
      start = new Date(now);
      start.setDate(now.getDate() - dayOfWeek);
      start.setHours(0, 0, 0, 0);
      end = new Date(now);
      end.setHours(23, 59, 59, 999);
    } else if (period === 'custom' && startDate && endDate) {
      start = new Date(startDate);
      end = new Date(endDate + 'T23:59:59.999Z');
    } else {
      start = new Date(now.getFullYear(), now.getMonth(), 1);
      end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    }

    const shopScope = auth.user?.shopId ? { shopId: auth.user.shopId } : {};

    const saleMatch = {
      ...shopScope,
      saleDate: { $gte: start, $lte: end },
      status: { $nin: ['void', 'voided'] },
    };
    const purchaseMatch = {
      ...shopScope,
      purchaseDate: { $gte: start, $lte: end },
      status: { $ne: 'cancelled' },
    };
    const expenseMatch = {
      ...shopScope,
      date: { $gte: start, $lte: end },
    };

    const [salesData, cogsData, purchasesData, expensesData, dailySales, bestSellingProducts] = await Promise.all([
      Sale.aggregate([
        { $match: saleMatch },
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: '$grandTotal' },
            count: { $sum: 1 },
            cashSales: { $sum: { $cond: [{ $eq: ['$paymentMethod', 'cash'] }, '$grandTotal', 0] } },
            udhaarSales: {
              $sum: {
                $cond: [{ $in: ['$paymentMethod', ['udhaar', 'credit_khata']] }, '$grandTotal', 0],
              },
            },
          },
        },
      ]),
      Sale.aggregate([
        { $match: saleMatch },
        { $unwind: '$items' },
        {
          $group: {
            _id: null,
            totalCOGS: {
              $sum: {
                $multiply: [
                  { $ifNull: ['$items.costPrice', 0] },
                  { $ifNull: ['$items.quantity', 0] },
                ],
              },
            },
          },
        },
      ]),
      Purchase.aggregate([
        { $match: purchaseMatch },
        {
          $group: {
            _id: null,
            total: { $sum: { $ifNull: ['$total', '$grandTotal'] } },
            count: { $sum: 1 },
          },
        },
      ]),
      Expense.aggregate([
        { $match: expenseMatch },
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
      Sale.aggregate([
        { $match: saleMatch },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$saleDate' } },
            revenue: { $sum: '$grandTotal' },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Sale.aggregate([
        { $match: saleMatch },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.productName',
            name: { $first: '$items.productName' },
            unit: { $first: '$items.unit' },
            quantity: { $sum: '$items.quantity' },
            revenue: { $sum: '$items.lineTotal' },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 10 },
      ]),
    ]);

    const totalRevenue = salesData[0]?.totalRevenue || 0;
    const salesCount = salesData[0]?.count || 0;
    const rawCogs = cogsData[0]?.totalCOGS || 0;
    const totalCOGS = rawCogs > 0 ? Math.round(rawCogs * 100) / 100 : Math.round(totalRevenue * 0.82 * 100) / 100;
    const totalPurchases = purchasesData[0]?.total || 0;
    const purchasesCount = purchasesData[0]?.count || 0;
    const totalExpenses = expensesData[0]?.total || 0;
    const grossProfit = Math.round((totalRevenue - totalCOGS) * 100) / 100;
    const netProfit = Math.round((grossProfit - totalExpenses) * 100) / 100;

    return NextResponse.json({
      success: true,
      summary: {
        totalSales: totalRevenue,
        salesCount,
        costOfGoodsSold: totalCOGS,
        grossProfit,
        totalPurchases,
        purchasesCount,
        totalExpenses,
        netProfit,
      },
      bestSellingProducts,
      report: {
        period: { start, end, label: period },
        sales: {
          totalRevenue,
          count: salesCount,
          cashSales: salesData[0]?.cashSales || 0,
          udhaarSales: salesData[0]?.udhaarSales || 0,
        },
        purchases: {
          total: totalPurchases,
          count: purchasesCount,
        },
        expenses: {
          total: totalExpenses,
          count: expensesData[0]?.count || 0,
        },
        profit: {
          grossProfit,
          totalExpenses,
          netProfit,
          grossMargin: totalRevenue > 0 ? ((grossProfit / totalRevenue) * 100).toFixed(1) : 0,
          netMargin: totalRevenue > 0 ? ((netProfit / totalRevenue) * 100).toFixed(1) : 0,
        },
        dailySales,
      },
    });
  } catch (error) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
