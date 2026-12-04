export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { authenticateOrBootstrap } from '../../../../services/authService';

export async function POST(request) {
  try {
    await connectDB();
    const body = await request.json();
    const headerSecret = request.headers.get('x-bootstrap-secret') || '';

    const result = await authenticateOrBootstrap({
      username: body?.username,
      password: body?.password,
      bootstrapSecret: body?.bootstrapSecret || body?.setupSecret || headerSecret,
    });

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error('API login error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
