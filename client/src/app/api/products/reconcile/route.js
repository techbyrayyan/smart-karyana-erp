export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import { auditDuplicateProducts, reconcileDuplicateProducts } from '../../../../services/reconciliationService';

export async function GET(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const report = await auditDuplicateProducts({ shopId: auth.user?.shopId || null });
    return NextResponse.json({ success: true, report });
  } catch (error) {
    console.error('Duplicate audit GET error:', error);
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
    const { canonicalProductId, duplicateProductIds, dryRun = true } = body || {};

    const result = await reconcileDuplicateProducts({
      canonicalProductId,
      duplicateProductIds,
      dryRun: dryRun !== false,
      authUser: auth.user,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('Duplicate reconcile POST error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 400 });
  }
}
