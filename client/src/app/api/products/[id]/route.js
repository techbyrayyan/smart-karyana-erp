export const dynamic = 'force-dynamic';
import mongoose from 'mongoose';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import Product, { computeStockStatus } from '../../../../models/Product';
import StockMovement from '../../../../models/StockMovement';
import Category from '../../../../models/Category';
import { escapeRegex } from '../../../../services/stockService';
import { inferUnitType, normalizeUnitName, roundAmount } from '../../../../lib/unitConverter';
import { extractBrand, extractPackSize } from '../../../../lib/productMatcher';
import { hasUrduScript, toUrduText } from '../../../../lib/urduLocalization';

export async function GET(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }
    if (!mongoose.Types.ObjectId.isValid(String(params?.id || ''))) {
      return NextResponse.json({ success: false, message: 'Invalid product ID' }, { status: 400 });
    }

    await connectDB();
    const [product, movements] = await Promise.all([
      Product.findById(params.id).lean(),
      StockMovement.find({ product: params.id }).sort({ createdAt: -1 }).limit(15).lean(),
    ]);
    if (!product) {
      return NextResponse.json({ success: false, message: 'Product not found' }, { status: 404 });
    }
    if (auth.user?.shopId && product.shopId && String(product.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    return NextResponse.json({
      success: true,
      product: { ...product, stockStatus: product.stockStatus || computeStockStatus(product) },
      movements,
    });
  } catch (error) {
    console.error('Product GET error:', error);
    return NextResponse.json({ success: false, message: error.message || 'Server error loading product' }, { status: 500 });
  }
}

export async function PUT(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }
    if (!mongoose.Types.ObjectId.isValid(String(params?.id || ''))) {
      return NextResponse.json({ success: false, message: 'Invalid product ID' }, { status: 400 });
    }

    await connectDB();
    const product = await Product.findById(params.id);
    if (!product) {
      return NextResponse.json({ success: false, message: 'Product not found' }, { status: 404 });
    }
    if (auth.user?.shopId && product.shopId && String(product.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    const body = await request.json();
    const cleanName = body.name !== undefined ? String(body.name || '').trim() : product.name;
    if (!cleanName) {
      return NextResponse.json({ success: false, message: 'Product name is required' }, { status: 400 });
    }

    const prevStock = Number(product.currentStock) || 0;
    const rawNewStock = body.currentStock !== undefined && body.currentStock !== '' ? Number(body.currentStock) : prevStock;
    if (!Number.isFinite(rawNewStock) || rawNewStock < 0) {
      return NextResponse.json({ success: false, message: 'Stock must be a valid non-negative number' }, { status: 400 });
    }
    const nextStock = parseFloat(rawNewStock.toFixed(3));

    const rawUnit = body.unit !== undefined ? String(body.unit || '').trim() : product.unit;
    const cleanUnit = normalizeUnitName(rawUnit) || rawUnit || product.unit || 'KG';
    const inferredUnitType = body.unitType === 'weight' || body.unitType === 'piece'
      ? body.unitType
      : inferUnitType(cleanUnit, product.unitType || 'piece');

    const rawPurchasePrice =
      body.purchasePrice !== undefined && body.purchasePrice !== '' ? Number(body.purchasePrice) : Number(product.purchasePrice) || 0;
    const rawSellingPrice =
      body.sellingPrice !== undefined && body.sellingPrice !== '' ? Number(body.sellingPrice) : Number(product.sellingPrice) || 0;
    const rawMinAlert =
      body.minStockAlert !== undefined && body.minStockAlert !== '' ? Number(body.minStockAlert) : Number(product.minStockAlert) || 5;

    const cleanPurchase = Number.isFinite(rawPurchasePrice) && rawPurchasePrice >= 0 ? roundAmount(rawPurchasePrice, 2) : 0;
    const cleanSell = Number.isFinite(rawSellingPrice) && rawSellingPrice >= 0 ? roundAmount(rawSellingPrice, 2) : 0;
    const cleanMinAlert = Number.isFinite(rawMinAlert) && rawMinAlert >= 0 ? rawMinAlert : 5;

    const sideWrites = [];
    if (nextStock !== prevStock) {
      const diff = parseFloat((nextStock - prevStock).toFixed(3));
      sideWrites.push(
        StockMovement.create({
          product: product._id,
          productName: cleanName,
          shopId: product.shopId || auth.user?.shopId || null,
          type: 'adjustment',
          quantityChange: diff,
          baseUnit: cleanUnit,
          previousStock: prevStock,
          newStock: nextStock,
          notes: 'Manual Stock Correction',
        })
      );
    }

    if (body.category && typeof body.category === 'string' && body.category.trim()) {
      const catTrim = body.category.trim();
      const catFilter = { name: { $regex: new RegExp(`^${escapeRegex(catTrim)}$`, 'i') } };
      if (auth.user?.shopId) catFilter.shopId = auth.user.shopId;
      sideWrites.push(
        Category.findOneAndUpdate(
          catFilter,
          { $setOnInsert: { name: catTrim, ...(auth.user?.shopId ? { shopId: auth.user.shopId } : {}) } },
          { upsert: true }
        ).catch(() => null)
      );
      product.category = catTrim;
    }

    product.name = cleanName;
    if (body.nameUrdu !== undefined) {
      const candidateUrdu = String(body.nameUrdu || '').trim();
      product.nameUrdu = hasUrduScript(candidateUrdu)
        ? candidateUrdu
        : hasUrduScript(toUrduText(cleanName))
          ? toUrduText(cleanName)
          : candidateUrdu;
    } else if (!hasUrduScript(product.nameUrdu) && hasUrduScript(toUrduText(cleanName))) {
      product.nameUrdu = toUrduText(cleanName);
    }
    if (body.variant !== undefined) product.variant = String(body.variant || '').trim();
    if (body.brand !== undefined) product.brand = String(body.brand || '').trim();
    else if (!product.brand) product.brand = extractBrand(`${cleanName} ${product.variant || ''}`);
    if (body.packSize !== undefined) product.packSize = String(body.packSize || '').trim();
    else if (!product.packSize) product.packSize = extractPackSize(`${cleanName} ${product.variant || ''}`);

    product.unit = cleanUnit;
    product.unitType = inferredUnitType;
    product.purchasePrice = cleanPurchase;
    product.sellingPrice = cleanSell;
    product.salePrice = cleanSell;
    product.pricePerUnit = cleanSell;
    product.currentStock = nextStock;
    product.minStockAlert = cleanMinAlert;

    if (Array.isArray(body.variations)) {
      const sanitizedVariations = body.variations
        .filter((v) => v && typeof v === 'object')
        .map((v) => {
          const vUnit = normalizeUnitName(v.unit || cleanUnit) || v.unit || cleanUnit;
          const vMult = Number(v.multiplier);
          const multiplier = Number.isFinite(vMult) && vMult > 0 ? vMult : 1;
          const vPrice = v.price !== undefined && v.price !== '' ? Number(v.price) : cleanSell;
          const price = Number.isFinite(vPrice) && vPrice >= 0 ? roundAmount(vPrice, 2) : cleanSell;
          const vName = String(v.name || '').trim() || `${multiplier} ${vUnit}`;
          return {
            ...(v._id && mongoose.Types.ObjectId.isValid(String(v._id)) ? { _id: v._id } : {}),
            name: vName,
            unit: vUnit,
            multiplier,
            price,
            isActive: v.isActive !== false,
          };
        });

      product.variations = sanitizedVariations.length > 0
        ? sanitizedVariations
        : [{ name: `1 ${cleanUnit}`, unit: cleanUnit, multiplier: 1, price: cleanSell, isActive: true }];
    }

    product.stockStatus = computeStockStatus(product);
    await Promise.all([product.save(), ...sideWrites]);

    return NextResponse.json({ success: true, message: 'Product updated successfully', product });
  } catch (error) {
    console.error('Product PUT error:', error);
    const isValidation = error?.name === 'ValidationError' || error?.name === 'CastError';
    return NextResponse.json(
      { success: false, message: error?.message || 'Error updating product' },
      { status: isValidation ? 400 : 500 }
    );
  }
}

export async function DELETE(request, { params }) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }
    if (!mongoose.Types.ObjectId.isValid(String(params?.id || ''))) {
      return NextResponse.json({ success: false, message: 'Invalid product ID' }, { status: 400 });
    }

    await connectDB();
    const product = await Product.findById(params.id);
    if (!product) {
      return NextResponse.json({ success: false, message: 'Product not found' }, { status: 404 });
    }
    if (auth.user?.shopId && product.shopId && String(product.shopId) !== String(auth.user.shopId)) {
      return NextResponse.json({ success: false, message: 'Forbidden: cross-shop access denied' }, { status: 403 });
    }

    product.isArchived = true;
    product.stockStatus = 'archived';
    await product.save();

    return NextResponse.json({ success: true, message: 'Product archived successfully', product });
  } catch (error) {
    console.error('Product DELETE error:', error);
    return NextResponse.json({ success: false, message: error.message || 'Server error deleting product' }, { status: 500 });
  }
}
