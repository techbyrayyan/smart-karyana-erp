import { NextResponse } from 'next/server';
import connectDB from '../../../lib/db';
import Category from '../../../models/Category';
import Product from '../../../models/Product';
import { verifyAuth } from '../../../lib/authHelper';
import { escapeRegex } from '../../../services/stockService';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const shopScope = auth.user?.shopId ? { shopId: auth.user.shopId } : {};

    const [categoriesFromDb, productCategories] = await Promise.all([
      Category.find(shopScope).sort({ name: 1 }).lean(),
      Product.distinct('category', {
        ...shopScope,
        isArchived: { $ne: true },
        isMerged: { $ne: true },
      }),
    ]);

    const existingNames = new Set(categoriesFromDb.map((c) => c.name.toLowerCase().trim()));
    const extraCategories = [];

    for (const catName of productCategories) {
      if (catName && !existingNames.has(catName.toLowerCase().trim())) {
        extraCategories.push({
          _id: `auto_${catName}`,
          name: catName,
          nameUrdu: '',
        });
        existingNames.add(catName.toLowerCase().trim());
      }
    }

    const allCategories = [...categoriesFromDb, ...extraCategories];

    return NextResponse.json({
      success: true,
      categories: allCategories,
    });
  } catch (error) {
    console.error('Error fetching categories:', error);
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
    const { name, nameUrdu, icon } = body;

    if (!name || !name.trim()) {
      return NextResponse.json({ success: false, message: 'Category name is required' }, { status: 400 });
    }

    const trimmedName = name.trim();
    const existingFilter = {
      name: { $regex: new RegExp(`^${escapeRegex(trimmedName)}$`, 'i') },
    };
    if (auth.user?.shopId) existingFilter.shopId = auth.user.shopId;

    const existing = await Category.findOne(existingFilter).lean();

    if (existing) {
      return NextResponse.json({
        success: true,
        category: existing,
        message: 'Category already exists',
      });
    }

    const newCategory = await Category.create({
      shopId: auth.user?.shopId || null,
      name: trimmedName,
      nameUrdu: (nameUrdu || '').trim(),
      icon: (icon || '').trim(),
    });

    return NextResponse.json({
      success: true,
      category: newCategory,
    });
  } catch (error) {
    console.error('Error creating category:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ success: false, message: 'Category ID required' }, { status: 400 });
    }

    const existing = await Category.findById(id);
    if (!existing) {
      return NextResponse.json({ success: false, message: 'Category not found' }, { status: 404 });
    }
    if (auth.user?.shopId && existing.shopId && String(existing.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    await Category.findByIdAndDelete(id);

    return NextResponse.json({ success: true, message: 'Category deleted' });
  } catch (error) {
    console.error('Error deleting category:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
