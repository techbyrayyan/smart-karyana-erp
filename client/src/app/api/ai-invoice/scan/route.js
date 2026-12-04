export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import { parseInvoiceImages } from '../../../../services/aiOcrService';
import { validateFileMagicBytes } from '../../../../lib/imagePreprocess';

export const maxDuration = 60; // 60s timeout for AI processing

export async function POST(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });

    await connectDB();

    const formData = await request.formData();
    const files = formData.getAll('invoiceImages');
    const mode = formData.get('mode') === 'sale_parchi' ? 'sale_parchi' : 'purchase';

    if (!files || files.length === 0) {
      return NextResponse.json({ success: false, message: 'No invoice image provided' }, { status: 400 });
    }

    if (files.length > 5) {
      return NextResponse.json({ success: false, message: 'Maximum 5 invoice pages allowed per scan.' }, { status: 400 });
    }

    const imageFiles = [];
    for (const file of files) {
      if (!file || typeof file === 'string') continue;
      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);
      const check = validateFileMagicBytes(buffer, file.type || '');
      if (!check.valid) {
        return NextResponse.json({ success: false, message: check.error }, { status: 400 });
      }
      imageFiles.push({
        buffer,
        mimeType: check.detectedMime || file.type || 'image/jpeg',
      });
    }

    if (imageFiles.length === 0) {
      return NextResponse.json({ success: false, message: 'No valid image or PDF files found' }, { status: 400 });
    }

    const result = await parseInvoiceImages(imageFiles, {
      mode,
      shopId: auth.user?.shopId || null,
    });

    return NextResponse.json({ success: true, data: result, invoice: result });
  } catch (error) {
    console.error('AI Invoice Scan error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
