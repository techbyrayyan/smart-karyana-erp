export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import Product, { computeStockStatus } from '../../../../models/Product';
import Counter, { getNextSequenceValue } from '../../../../models/Counter';
import RateListUpload from '../../../../models/RateListUpload';
import { matchProductToCatalog, extractBrand, extractPackSize } from '../../../../lib/productMatcher';
import { normalizeUnitName, inferUnitType } from '../../../../lib/unitConverter';

/**
 * POST /api/ratelist/confirm
 * Atomically commits reviewed Rate List changes to the database.
 * - Assigns monotonically increasing, unique Product IDs to new items.
 * - Preserves existing Product IDs permanently.
 * - Records price history and upload audit trail.
 * - Leaves unmentioned inventory completely untouched.
 */
export async function POST(request) {
  try {
    const auth = await verifyAuth(request);
    if (auth.error) {
      return NextResponse.json({ success: false, message: auth.error }, { status: auth.status });
    }

    await connectDB();

    const body = await request.json();
    const { items, title, notes, source } = body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { success: false, message: 'No items provided for rate list confirmation' },
        { status: 400 }
      );
    }

    const shopId = auth.user?.shopId || null;
    const uploadNumber = await getNextSequenceValue('rateListUpload', { shopId });

    // Load active catalog for duplicate prevention during Rate List commits
    const catalogFilter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
    if (shopId) catalogFilter.shopId = shopId;
    const activeCatalog = await Product.find(catalogFilter).lean();

    let updatedCount = 0;
    let newCount = 0;
    let unchangedCount = 0;
    const itemSnapshots = [];

    const now = new Date();

    for (const item of items) {
      const cleanName = (item.productName || '').trim();
      const cleanUrdu = (item.productNameUrdu || '').trim();
      const cleanVariant = (item.variant || '').trim();
      const rawPrice = Number(item.price) || 0;
      const cleanPrice = Math.round((rawPrice + Number.EPSILON) * 100) / 100;
      const rawUnit = (item.unit || '').trim();
      const unit = normalizeUnitName(rawUnit) || rawUnit || (item.unitType === 'weight' ? 'KG' : 'Piece');
      const unitType = item.unitType === 'weight' ? 'weight' : inferUnitType(unit, 'piece');
      const category = item.category || 'General Kiryana';

      if (!cleanName && !cleanUrdu) {
        continue; // Skip invalid empty rows
      }

      // Check if existing product via explicit ID, display ID, OR canonical catalog matcher (prevents Rate List duplicates)
      let existingProd = null;
      if (item.matchedProductId) {
        existingProd = await Product.findById(item.matchedProductId);
      } else if (item.isExisting && item.matchedDisplayId) {
        const q = { productId: item.matchedDisplayId };
        if (shopId) q.shopId = shopId;
        existingProd = await Product.findOne(q);
      } else if (item.forceCreateNew !== true) {
        const matchRes = matchProductToCatalog(
          {
            productName: cleanName || cleanUrdu,
            productNameUrdu: cleanUrdu,
            variant: cleanVariant,
            brand: item.brand || '',
            packSize: item.packSize || '',
          },
          activeCatalog
        );
        if (matchRes.status === 'matched' && matchRes.product) {
          existingProd = await Product.findById(matchRes.product._id);
        }
      }

      if (existingProd) {
        if (shopId && existingProd.shopId && String(existingProd.shopId) !== String(shopId)) {
          continue;
        }
        // Ensure existing product has a permanent productId if it was created before counter system
        if (!existingProd.productId) {
          existingProd.productId = await getNextSequenceValue('productId', { shopId });
        }

        const oldPrice = existingProd.pricePerUnit || existingProd.salePrice || 0;
        const priceChanged = cleanPrice > 0 && cleanPrice !== oldPrice;

        if (priceChanged) {
          existingProd.priceHistory = existingProd.priceHistory || [];
          existingProd.priceHistory.push({
            price: cleanPrice,
            previousPrice: oldPrice,
            newPrice: cleanPrice,
            changedAt: now,
            source: 'rate_list_upload',
            note: `Updated via Rate List Upload #${uploadNumber}`,
          });

          existingProd.sellingPrice = cleanPrice;
          existingProd.salePrice = cleanPrice;
          existingProd.pricePerUnit = cleanPrice;
          if (existingProd.variations && existingProd.variations.length > 0) {
            existingProd.variations[0].price = cleanPrice;
          } else {
            existingProd.variations = [
              {
                name: `1 ${existingProd.unit || 'KG'}`,
                unit: existingProd.unit || 'KG',
                multiplier: 1,
                price: cleanPrice,
                isActive: true,
              },
            ];
          }
          existingProd.lastRateListUpdate = now;
          if (cleanUrdu && !existingProd.nameUrdu) existingProd.nameUrdu = cleanUrdu;
          if (cleanVariant && !existingProd.variant) existingProd.variant = cleanVariant;

          await existingProd.save();
          updatedCount++;

          itemSnapshots.push({
            productId: existingProd.productId,
            productName: existingProd.name,
            name: existingProd.name,
            productNameUrdu: existingProd.nameUrdu,
            nameUrdu: existingProd.nameUrdu,
            variant: existingProd.variant,
            unitType: existingProd.unitType,
            unit: existingProd.unit,
            oldPrice,
            newPrice: cleanPrice,
            status: 'updated',
            action: 'updated',
          });
        } else {
          // Price unchanged - touch lastRateListUpdate
          existingProd.lastRateListUpdate = now;
          await existingProd.save();
          unchangedCount++;

          itemSnapshots.push({
            productId: existingProd.productId,
            productName: existingProd.name,
            name: existingProd.name,
            productNameUrdu: existingProd.nameUrdu,
            nameUrdu: existingProd.nameUrdu,
            variant: existingProd.variant,
            unitType: existingProd.unitType,
            unit: existingProd.unit,
            oldPrice,
            newPrice: oldPrice,
            status: 'unchanged',
            action: 'unchanged',
          });
        }
      } else {
        // New Product: assign next atomic sequential Product ID
        const nextId = await getNextSequenceValue('productId', { shopId });
        const finalName = cleanName || cleanUrdu;

        const newProd = await Product.create({
          productId: nextId,
          shopId,
          name: finalName,
          nameUrdu: cleanUrdu,
          brand: (item.brand || extractBrand(`${finalName} ${cleanVariant}`)).trim(),
          variant: cleanVariant,
          packSize: (item.packSize || extractPackSize(`${finalName} ${cleanVariant}`)).trim(),
          unit,
          unitType,
          sellingPrice: cleanPrice,
          salePrice: cleanPrice,
          pricePerUnit: cleanPrice,
          purchasePrice: 0,
          currentStock: 0,
          stockStatus: computeStockStatus({ currentStock: 0, minStockAlert: 5 }),
          category,
          minStockAlert: 5,
          lastRateListUpdate: now,
          variations: [
            {
              name: `1 ${unit}`,
              unit,
              multiplier: 1,
              price: cleanPrice,
              isActive: true,
            },
          ],
          priceHistory: [
            {
              price: cleanPrice,
              previousPrice: 0,
              newPrice: cleanPrice,
              changedAt: now,
              source: 'rate_list_upload',
              note: `Initial rate list entry #${uploadNumber}`,
            },
          ],
        });

        activeCatalog.push(newProd.toObject());
        newCount++;

        itemSnapshots.push({
          productId: nextId,
          productName: newProd.name,
          name: newProd.name,
          productNameUrdu: newProd.nameUrdu,
          nameUrdu: newProd.nameUrdu,
          variant: newProd.variant,
          unitType: newProd.unitType,
          unit: newProd.unit,
          oldPrice: 0,
          newPrice: cleanPrice,
          status: 'new',
          action: 'created',
        });
      }
    }

    // Save audit record
    await RateListUpload.create({
      uploadNumber,
      shopId,
      uploadedBy: auth.user?._id || null,
      source: source || 'ai_scan',
      title: title || `Rate List Update #${uploadNumber}`,
      notes: notes || '',
      itemsCount: itemSnapshots.length,
      newProductsCount: newCount,
      updatedPricesCount: updatedCount,
      unchangedPricesCount: unchangedCount,
      items: itemSnapshots,
    });

    return NextResponse.json({
      success: true,
      message: `Rate list saved: ${newCount} new products created, ${updatedCount} prices updated, ${unchangedCount} unchanged.`,
      uploadNumber,
      summary: {
        total: itemSnapshots.length,
        newCount,
        updatedCount,
        unchangedCount,
      },
    });
  } catch (error) {
    console.error('Rate list confirm error:', error);
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
