export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../lib/db';
import { verifyAuth } from '../../../lib/authHelper';
import Product, { computeStockStatus } from '../../../models/Product';
import StockMovement from '../../../models/StockMovement';
import Category from '../../../models/Category';
import Counter, { getNextSequenceValue } from '../../../models/Counter';
import { escapeRegex } from '../../../services/stockService';
import { inferUnitType, normalizeUnitName, resolveUnitConversion, roundAmount } from '../../../lib/unitConverter';
import { matchProductToCatalog, extractBrand, extractPackSize } from '../../../lib/productMatcher';
import { hasUrduScript, toUrduText } from '../../../lib/urduLocalization';

export async function GET(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();
    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search');
    const category = searchParams.get('category');
    const lowStock = searchParams.get('lowStock');
    const stockStatus = searchParams.get('stockStatus'); // 'in_stock' | 'low_stock' | 'out_of_stock' | 'all'
    const includeOutOfStock = searchParams.get('includeOutOfStock') === 'true';

    const query = { isArchived: { $ne: true }, isMerged: { $ne: true } };
    if (auth.user?.shopId) {
      query.shopId = auth.user.shopId;
    }

    if (search && search.trim()) {
      const regex = new RegExp(escapeRegex(search.trim()), 'i');
      query.$or = [{ name: regex }, { nameUrdu: regex }, { category: regex }, { brand: regex }, { variant: regex }];
    }

    if (category && category !== 'all' && category !== 'All') {
      query.category = category;
    }

    if (stockStatus === 'out_of_stock') {
      query.currentStock = { $lte: 0 };
    } else if (stockStatus === 'low_stock' || lowStock === 'true') {
      query.$expr = { $lte: ['$currentStock', '$minStockAlert'] };
    } else if (!includeOutOfStock && stockStatus !== 'all') {
      // Hide Out-of-Stock items from default active & POS product selection
      query.currentStock = { $gt: 0 };
    }

    const rawProducts = await Product.find(query).select('-priceHistory').sort({ updatedAt: -1 }).lean();
    const products = rawProducts.map((p) => ({
      ...p,
      sellingPrice: p.sellingPrice || p.pricePerUnit || p.salePrice || (p.variations?.[0]?.price) || 0,
      stockStatus: p.stockStatus || computeStockStatus(p),
    }));
    return NextResponse.json({ success: true, count: products.length, products });
  } catch (error) {
    console.error('Products GET error:', error);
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
    const {
      name,
      nameUrdu,
      category,
      brand,
      variant,
      packSize,
      purchasePrice,
      sellingPrice,
      currentStock,
      unit,
      minStockAlert,
      variations,
      matchedProductId,
      forceCreateNew,
      conversionFactor,
      conversionConfirmed,
    } = body;

    if (!name || !String(name).trim()) {
      return NextResponse.json({ success: false, message: 'Product name is required' }, { status: 400 });
    }

    const shopId = auth.user?.shopId || null;
    const rawUnit = unit || 'KG';
    const cleanUnit = normalizeUnitName(rawUnit) || rawUnit;
    const inferredUnitType = inferUnitType(cleanUnit, 'piece');
    const incomingQty = Math.max(0, Number(currentStock) || 0);
    const cleanPurchasePrice = Number(purchasePrice) || 0;
    const cleanSellPrice = Number(sellingPrice) || 0;
    const minAlert = Number(minStockAlert) || 5;

    // Duplicate prevention: match against active shop catalog unless user explicitly forces a new SKU
    if (!forceCreateNew) {
      const catalogFilter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
      if (shopId) catalogFilter.shopId = shopId;
      const existingCatalog = await Product.find(catalogFilter)
        .select('_id productId name nameUrdu brand variant packSize unit unitType sellingPrice pricePerUnit salePrice currentStock minStockAlert stockStatus variations category shopId')
        .lean();

      const matchRes = matchProductToCatalog(
        {
          productName: String(name).trim(),
          productNameUrdu: String(nameUrdu || '').trim(),
          brand: String(brand || '').trim(),
          variant: String(variant || '').trim(),
          packSize: String(packSize || '').trim(),
          product: matchedProductId || null,
        },
        existingCatalog
      );

      if (matchRes.status === 'ambiguous') {
        return NextResponse.json(
          {
            success: false,
            requiresProductSelection: true,
            message: `Similar product(s) already exist for "${name.trim()}". Select an existing product to add stock, or confirm creating a separate item.`,
            candidates: matchRes.candidates.map((c) => ({
              _id: c.product._id,
              productId: c.product.productId,
              name: c.product.name,
              nameUrdu: c.product.nameUrdu || '',
              unit: c.product.unit,
              currentStock: c.product.currentStock,
              stockStatus: c.product.stockStatus || computeStockStatus(c.product),
              sellingPrice: c.product.sellingPrice || c.product.pricePerUnit || 0,
            })),
          },
          { status: 409 }
        );
      }

      if (matchRes.status === 'matched' && matchRes.product) {
        const existingDoc = await Product.findById(matchRes.product._id);
        if (existingDoc) {
          let addedStock = incomingQty;
          if (incomingQty > 0) {
            const conv = resolveUnitConversion({
              quantity: incomingQty,
              invoiceUnit: cleanUnit,
              targetBaseUnit: existingDoc.unit,
              productVariations: existingDoc.variations || [],
              conversionFactor,
              conversionConfirmed: Boolean(conversionConfirmed),
            });
            if (!conv.ok) {
              return NextResponse.json(
                { success: false, requiresConfirmation: true, message: conv.message },
                { status: 400 }
              );
            }
            addedStock = conv.baseQuantity;
          }

          const previousStock = Number(existingDoc.currentStock) || 0;
          const nextStock = parseFloat((previousStock + addedStock).toFixed(3));
          existingDoc.currentStock = nextStock;
          existingDoc.stockStatus = computeStockStatus(existingDoc);
          if (cleanPurchasePrice > 0) existingDoc.purchasePrice = roundAmount(cleanPurchasePrice, 2);
          if (cleanSellPrice > 0) {
            const oldSell = Number(existingDoc.sellingPrice || existingDoc.pricePerUnit || 0);
            existingDoc.sellingPrice = cleanSellPrice;
            existingDoc.salePrice = cleanSellPrice;
            existingDoc.pricePerUnit = cleanSellPrice;
            if (Array.isArray(existingDoc.variations) && existingDoc.variations.length > 0) {
              existingDoc.variations[0].price = cleanSellPrice;
            }
            if (cleanSellPrice !== oldSell) {
              existingDoc.priceHistory = existingDoc.priceHistory || [];
              existingDoc.priceHistory.push({
                price: cleanSellPrice,
                previousPrice: oldSell,
                newPrice: cleanSellPrice,
                changedAt: new Date(),
                source: 'manual_edit',
                note: 'Updated when adding stock via Add Product',
              });
            }
          }
          if (nameUrdu && !existingDoc.nameUrdu) existingDoc.nameUrdu = String(nameUrdu).trim();

          const postUpdateWrites = [existingDoc.save()];
          if (addedStock > 0) {
            postUpdateWrites.push(
              StockMovement.create({
                product: existingDoc._id,
                productName: existingDoc.name,
                shopId: existingDoc.shopId || shopId,
                type: 'purchase',
                quantityChange: addedStock,
                baseUnit: existingDoc.unit,
                previousStock,
                newStock: nextStock,
                notes: `Stock added via Add Product (${incomingQty} ${cleanUnit})`,
              })
            );
          }
          await Promise.all(postUpdateWrites);

          return NextResponse.json(
            {
              success: true,
              mergedIntoExisting: true,
              message: `"${existingDoc.name}" already existed — added +${addedStock} ${existingDoc.unit} to existing inventory (Total: ${nextStock} ${existingDoc.unit}).`,
              product: existingDoc,
            },
            { status: 200 }
          );
        }
      }
    }

    let processedVariations = variations;
    if (!processedVariations || processedVariations.length === 0) {
      processedVariations = [
        {
          name: `1 ${cleanUnit}`,
          unit: cleanUnit,
          multiplier: 1,
          price: cleanSellPrice,
          isActive: true,
        },
      ];
    }

    const trimmedCategory = (category || 'General Kiryana').trim();

    // Auto-register category & fetch next sequential Product ID in parallel
    const categoryTask = trimmedCategory
      ? Category.findOneAndUpdate(
          {
            name: { $regex: new RegExp(`^${trimmedCategory.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}$`, 'i') },
            ...(shopId ? { shopId } : {}),
          },
          { $setOnInsert: { name: trimmedCategory, ...(shopId ? { shopId } : {}) } },
          { upsert: true }
        ).catch(() => null)
      : Promise.resolve();

    const [, nextProductId] = await Promise.all([
      categoryTask,
      getNextSequenceValue('productId', { shopId }),
    ]);
    const cleanName = name.trim();
    const rawNameUrdu = String(nameUrdu || '').trim();
    const inferredUrdu = hasUrduScript(rawNameUrdu)
      ? rawNameUrdu
      : hasUrduScript(toUrduText(cleanName))
        ? toUrduText(cleanName)
        : rawNameUrdu;
    const inferredBrand = (brand || extractBrand(`${cleanName} ${variant || ''}`)).trim();
    const inferredPackSize = (packSize || extractPackSize(`${cleanName} ${variant || ''}`)).trim();

    const product = await Product.create({
      productId: nextProductId,
      shopId,
      name: cleanName,
      nameUrdu: inferredUrdu,
      brand: inferredBrand,
      variant: (variant || '').trim(),
      packSize: inferredPackSize,
      category: trimmedCategory,
      purchasePrice: cleanPurchasePrice,
      sellingPrice: cleanSellPrice,
      salePrice: cleanSellPrice,
      pricePerUnit: cleanSellPrice,
      unitType: inferredUnitType,
      currentStock: incomingQty,
      stockStatus: computeStockStatus({ currentStock: incomingQty, minStockAlert: minAlert }),
      unit: cleanUnit,
      minStockAlert: minAlert,
      lastRateListUpdate: new Date(),
      priceHistory: [
        {
          price: cleanSellPrice,
          previousPrice: 0,
          newPrice: cleanSellPrice,
          changedAt: new Date(),
          source: 'manual_edit',
          note: 'Initial product creation',
        },
      ],
      variations: processedVariations,
    });

    if (incomingQty > 0) {
      await StockMovement.create({
        product: product._id,
        productName: product.name,
        shopId,
        type: 'purchase',
        quantityChange: incomingQty,
        baseUnit: product.unit,
        previousStock: 0,
        newStock: incomingQty,
        notes: 'Initial Product Stock',
      });
    }

    return NextResponse.json({ success: true, message: 'Product created successfully', product }, { status: 201 });
  } catch (error) {
    console.error('Products POST error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
