export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import User from '../../../../models/User';
import { authenticateOrBootstrap } from '../../../../services/authService';

export async function POST(request) {
  try {
    await connectDB();
    const existingOwners = await User.countDocuments({ role: 'owner' });
    if (existingOwners > 0) {
      return NextResponse.json(
        { success: false, message: 'Forbidden: Initial owner account already exists.' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const headerSecret = request.headers.get('x-bootstrap-secret') || '';

    const result = await authenticateOrBootstrap({
      username: body?.username,
      password: body?.password,
      bootstrapSecret: body?.bootstrapSecret || body?.setupSecret || headerSecret,
    });

    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error('Bootstrap error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
