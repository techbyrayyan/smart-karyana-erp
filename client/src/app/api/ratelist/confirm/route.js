export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import connectDB from '../../../../lib/db';
import { verifyAuth } from '../../../../lib/authHelper';
import Product, { computeStockStatus } from '../../../../models/Product';
import Counter, { getNextSequenceValue, reserveNextSequenceRange } from '../../../../models/Counter';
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
    const catalogFilter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
    if (shopId) catalogFilter.shopId = shopId;

    // Fetch next uploadNumber and active catalog (without heavy priceHistory arrays) in parallel
    const [uploadNumber, activeCatalog] = await Promise.all([
      getNextSequenceValue('rateListUpload', { shopId }),
      Product.find(catalogFilter).select('-priceHistory').lean(),
    ]);

    const catalogById = new Map(activeCatalog.map((p) => [String(p._id), p]));
    const catalogByDisplayId = new Map(
      activeCatalog.filter((p) => p.productId != null).map((p) => [Number(p.productId), p])
    );

    let updatedCount = 0;
    let newCount = 0;
    let unchangedCount = 0;
    const itemSnapshots = [];
    const bulkUpdateOps = [];
    const pendingNewItems = [];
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
        continue;
      }

      let existingProd = null;
      if (item.matchedProductId && catalogById.has(String(item.matchedProductId))) {
        existingProd = catalogById.get(String(item.matchedProductId));
      } else if (item.isExisting && item.matchedDisplayId && catalogByDisplayId.has(Number(item.matchedDisplayId))) {
        existingProd = catalogByDisplayId.get(Number(item.matchedDisplayId));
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
          existingProd = matchRes.product;
        }
      }

      if (existingProd) {
        if (shopId && existingProd.shopId && String(existingProd.shopId) !== String(shopId)) {
          continue;
        }

        const needsProductId = !existingProd.productId;
        const oldPrice = existingProd.pricePerUnit || existingProd.salePrice || 0;
        const priceChanged = cleanPrice > 0 && cleanPrice !== oldPrice;

        if (priceChanged) {
          const updatedVariations =
            existingProd.variations && existingProd.variations.length > 0
              ? existingProd.variations.map((v, vIdx) => (vIdx === 0 ? { ...v, price: cleanPrice } : v))
              : [
                  {
                    name: `1 ${existingProd.unit || 'KG'}`,
                    unit: existingProd.unit || 'KG',
                    multiplier: 1,
                    price: cleanPrice,
                    isActive: true,
                  },
                ];

          const setFields = {
            sellingPrice: cleanPrice,
            salePrice: cleanPrice,
            pricePerUnit: cleanPrice,
            variations: updatedVariations,
            lastRateListUpdate: now,
            ...(cleanUrdu && !existingProd.nameUrdu ? { nameUrdu: cleanUrdu } : {}),
            ...(cleanVariant && !existingProd.variant ? { variant: cleanVariant } : {}),
          };

          // Sync updated price into in-memory reference in case later rows match same item
          existingProd.sellingPrice = cleanPrice;
          existingProd.salePrice = cleanPrice;
          existingProd.pricePerUnit = cleanPrice;

          bulkUpdateOps.push({
            prodRef: existingProd,
            needsProductId,
            filter: { _id: existingProd._id },
            setFields,
            historyEntry: {
              price: cleanPrice,
              previousPrice: oldPrice,
              newPrice: cleanPrice,
              changedAt: now,
              source: 'rate_list_upload',
              note: `Updated via Rate List Upload #${uploadNumber}`,
            },
          });
          updatedCount++;

          itemSnapshots.push({
            prodRef: existingProd,
            productId: existingProd.productId,
            productName: existingProd.name,
            name: existingProd.name,
            productNameUrdu: setFields.nameUrdu || existingProd.nameUrdu,
            nameUrdu: setFields.nameUrdu || existingProd.nameUrdu,
            variant: setFields.variant || existingProd.variant,
            unitType: existingProd.unitType,
            unit: existingProd.unit,
            oldPrice,
            newPrice: cleanPrice,
            status: 'updated',
            action: 'updated',
          });
        } else {
          bulkUpdateOps.push({
            prodRef: existingProd,
            needsProductId,
            filter: { _id: existingProd._id },
            setFields: { lastRateListUpdate: now },
            historyEntry: null,
          });
          unchangedCount++;

          itemSnapshots.push({
            prodRef: existingProd,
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
        const finalName = cleanName || cleanUrdu;
        const placeholderDoc = {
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
          shopId,
          lastRateListUpdate: now,
          isArchived: false,
          isMerged: false,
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
        };
        activeCatalog.push(placeholderDoc);
        const snapshotIdx = itemSnapshots.length;
        pendingNewItems.push({ placeholderDoc, snapshotIdx, cleanPrice });
        newCount++;

        itemSnapshots.push({
          productId: null,
          productName: placeholderDoc.name,
          name: placeholderDoc.name,
          productNameUrdu: placeholderDoc.nameUrdu,
          nameUrdu: placeholderDoc.nameUrdu,
          variant: placeholderDoc.variant,
          unitType: placeholderDoc.unitType,
          unit: placeholderDoc.unit,
          oldPrice: 0,
          newPrice: cleanPrice,
          status: 'new',
          action: 'created',
        });
      }
    }

    const legacyIdsSeen = new Set();
    const legacyUpdatesNeedingId = [];
    for (const op of bulkUpdateOps) {
      if (op.needsProductId && !legacyIdsSeen.has(String(op.prodRef._id))) {
        legacyIdsSeen.add(String(op.prodRef._id));
        legacyUpdatesNeedingId.push(op);
      }
    }
    const totalIdsNeeded = legacyUpdatesNeedingId.length + pendingNewItems.length;
    const allocatedIds =
      totalIdsNeeded > 0 ? await reserveNextSequenceRange('productId', totalIdsNeeded, { shopId }) : [];

    let idCursor = 0;
    for (const op of legacyUpdatesNeedingId) {
      const assignedId = allocatedIds[idCursor++];
      op.setFields.productId = assignedId;
      op.prodRef.productId = assignedId;
    }
    for (const snap of itemSnapshots) {
      if (snap.prodRef) {
        if (!snap.productId) snap.productId = snap.prodRef.productId;
        delete snap.prodRef;
      }
    }

    const newProductDocs = pendingNewItems.map(({ placeholderDoc, snapshotIdx }) => {
      const assignedId = allocatedIds[idCursor++];
      itemSnapshots[snapshotIdx].productId = assignedId;
      return {
        ...placeholderDoc,
        productId: assignedId,
      };
    });

    const bulkOpsFormatted = bulkUpdateOps.map((op) => ({
      updateOne: {
        filter: op.filter,
        update: op.historyEntry
          ? { $set: op.setFields, $push: { priceHistory: op.historyEntry } }
          : { $set: op.setFields },
      },
    }));

    // Execute all updates, inserts, and audit record in parallel
    await Promise.all([
      bulkOpsFormatted.length > 0 ? Product.bulkWrite(bulkOpsFormatted) : Promise.resolve(),
      newProductDocs.length > 0 ? Product.insertMany(newProductDocs) : Promise.resolve(),
      RateListUpload.create({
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
      }),
    ]);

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
