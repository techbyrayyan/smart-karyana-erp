import mongoose from 'mongoose';
import Product, { computeStockStatus } from '../models/Product.js';
import Purchase from '../models/Purchase.js';
import Sale from '../models/Sale.js';
import StockMovement from '../models/StockMovement.js';
import AuditLog from '../models/AuditLog.js';
import { runInTransaction } from '../lib/dbTransaction.js';
import { buildIdentityProfile, normalizeProductText } from '../lib/productMatcher.js';
import { normalizeUnitName } from '../lib/unitConverter.js';

function buildStrictSkuKey(product) {
  const prof = buildIdentityProfile(product);
  const conceptKey = prof.concepts.size > 0
    ? [...prof.concepts].sort().join('+')
    : [...prof.allCoreTokens].sort().join('+') || prof.normName;
  const unitKey = normalizeUnitName(product.unit || '').toLowerCase();
  const variantKey = [...prof.variants].sort().join('+');
  const descKey = [...prof.descriptors].sort().join('+');
  return `${conceptKey}::${prof.brand}::${variantKey}::${descKey}::${prof.packSize}::${unitKey}`;
}

function buildLooseNameKey(product) {
  const prof = buildIdentityProfile(product);
  if (prof.concepts.size > 0) return [...prof.concepts].sort().join('+');
  return prof.normName || prof.normUrdu || String(product._id);
}

/**
 * Audit existing Product collection for exact duplicate SKUs and loose/ambiguous candidates.
 * Strictly read-only dry-run inspection.
 */
export async function auditDuplicateProducts(options = {}) {
  const { shopId = null } = options || {};
  const filter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
  if (shopId) filter.shopId = shopId;

  const products = await Product.find(filter).sort({ productId: 1, createdAt: 1 }).lean();

  const strictGroupsMap = new Map();
  const looseGroupsMap = new Map();

  for (const prod of products) {
    const strictKey = buildStrictSkuKey(prod);
    if (!strictGroupsMap.has(strictKey)) strictGroupsMap.set(strictKey, []);
    strictGroupsMap.get(strictKey).push(prod);

    const looseKey = buildLooseNameKey(prod);
    if (!looseGroupsMap.has(looseKey)) looseGroupsMap.set(looseKey, []);
    looseGroupsMap.get(looseKey).push(prod);
  }

  const candidateIds = new Set();
  for (const list of strictGroupsMap.values()) {
    if (list.length > 1) list.forEach((p) => candidateIds.add(String(p._id)));
  }
  for (const list of looseGroupsMap.values()) {
    if (list.length > 1) list.forEach((p) => candidateIds.add(String(p._id)));
  }

  // Count historical references safely for every candidate product
  const refCounts = new Map();
  if (candidateIds.size > 0) {
    const objectIds = [...candidateIds].map((id) => new mongoose.Types.ObjectId(id));

    const [purchaseCounts, saleCounts, movementCounts] = await Promise.all([
      Purchase.aggregate([
        { $unwind: '$items' },
        { $match: { 'items.product': { $in: objectIds } } },
        { $group: { _id: '$items.product', count: { $sum: 1 } } },
      ]),
      Sale.aggregate([
        { $unwind: '$items' },
        { $match: { 'items.product': { $in: objectIds } } },
        { $group: { _id: '$items.product', count: { $sum: 1 } } },
      ]),
      StockMovement.aggregate([
        { $match: { product: { $in: objectIds } } },
        { $group: { _id: '$product', count: { $sum: 1 } } },
      ]),
    ]);

    for (const id of candidateIds) {
      refCounts.set(id, { purchaseRefs: 0, saleRefs: 0, stockMovementRefs: 0 });
    }
    for (const r of purchaseCounts) {
      const entry = refCounts.get(String(r._id));
      if (entry) entry.purchaseRefs = r.count;
    }
    for (const r of saleCounts) {
      const entry = refCounts.get(String(r._id));
      if (entry) entry.saleRefs = r.count;
    }
    for (const r of movementCounts) {
      const entry = refCounts.get(String(r._id));
      if (entry) entry.stockMovementRefs = r.count;
    }
  }

  const formatCandidate = (p) => {
    const prof = buildIdentityProfile(p);
    const refs = refCounts.get(String(p._id)) || { purchaseRefs: 0, saleRefs: 0, stockMovementRefs: 0 };
    return {
      _id: p._id,
      productId: p.productId ?? null,
      name: p.name,
      nameUrdu: p.nameUrdu || '',
      normalizedName: prof.normName,
      brand: prof.brand || p.brand || '',
      variant: p.variant || [...prof.variants].join(' '),
      packSize: prof.packSize || p.packSize || '',
      unit: p.unit,
      currentStock: Number(p.currentStock) || 0,
      stockStatus: p.stockStatus || computeStockStatus(p),
      ...refs,
      hasHistory: refs.purchaseRefs > 0 || refs.saleRefs > 0 || refs.stockMovementRefs > 0,
    };
  };

  const exactDuplicateGroups = [];
  const exactMemberIds = new Set();

  for (const [key, list] of strictGroupsMap.entries()) {
    if (list.length > 1) {
      list.forEach((p) => exactMemberIds.add(String(p._id)));
      const formatted = list.map(formatCandidate);
      // Prefer canonical product with lowest productId / most history
      const sorted = [...formatted].sort((a, b) => {
        const aHist = a.purchaseRefs + a.saleRefs + a.stockMovementRefs;
        const bHist = b.purchaseRefs + b.saleRefs + b.stockMovementRefs;
        if (bHist !== aHist) return bHist - aHist;
        return (a.productId || Number.MAX_SAFE_INTEGER) - (b.productId || Number.MAX_SAFE_INTEGER);
      });
      exactDuplicateGroups.push({
        groupKey: key,
        classification: 'exact_duplicate',
        suggestedCanonicalId: sorted[0]._id,
        totalCombinedStock: formatted.reduce((s, c) => s + c.currentStock, 0),
        candidates: sorted,
      });
    }
  }

  const ambiguousGroups = [];
  for (const [key, list] of looseGroupsMap.entries()) {
    if (list.length > 1) {
      const nonExactOnly = list.some((p) => !exactMemberIds.has(String(p._id)));
      if (nonExactOnly) {
        ambiguousGroups.push({
          groupKey: key,
          classification: 'ambiguous_manual_review_only',
          note: 'Contains differing pack sizes, variants, brands, or units — do NOT auto-merge.',
          candidates: list.map(formatCandidate),
        });
      }
    }
  }

  return {
    scannedCount: products.length,
    exactDuplicateGroupCount: exactDuplicateGroups.length,
    ambiguousGroupCount: ambiguousGroups.length,
    exactDuplicateGroups,
    ambiguousGroups,
  };
}

/**
 * Safely reconcile confirmed identical duplicate products into one canonical Product.
 * Defaults to dryRun = true. Never permanently deletes duplicate records.
 */
export async function reconcileDuplicateProducts({
  canonicalProductId,
  duplicateProductIds = [],
  dryRun = true,
  authUser = null,
  connection = mongoose.connection,
} = {}) {
  if (!canonicalProductId || !Array.isArray(duplicateProductIds) || duplicateProductIds.length === 0) {
    throw new Error('canonicalProductId and at least one duplicateProductId are required.');
  }

  const dupIdsUnique = [...new Set(duplicateProductIds.map(String))].filter(
    (id) => id !== String(canonicalProductId)
  );
  if (dupIdsUnique.length === 0) {
    throw new Error('No distinct duplicateProductIds provided.');
  }

  const canonicalObjId = new mongoose.Types.ObjectId(String(canonicalProductId));
  const dupObjIds = dupIdsUnique.map((id) => new mongoose.Types.ObjectId(id));

  const canonical = await Product.findById(canonicalObjId).lean();
  if (!canonical || canonical.isArchived || canonical.isMerged) {
    throw new Error('Canonical product not found or inactive.');
  }

  const duplicates = await Product.find({
    _id: { $in: dupObjIds },
    isArchived: { $ne: true },
    isMerged: { $ne: true },
  }).lean();

  if (duplicates.length !== dupObjIds.length) {
    throw new Error('One or more duplicate products were not found or already archived/merged.');
  }

  // Enforce strict SKU compatibility guard so different variants/pack sizes/units are never merged
  const canonicalKey = buildStrictSkuKey(canonical);
  for (const dup of duplicates) {
    if (canonical.shopId && dup.shopId && String(canonical.shopId) !== String(dup.shopId)) {
      throw new Error(`Cross-shop merge refused for "${dup.name}".`);
    }
    const dupKey = buildStrictSkuKey(dup);
    if (dupKey !== canonicalKey) {
      throw new Error(
        `Refused merge: "${dup.name}" (${dupKey}) does not match canonical SKU "${canonical.name}" (${canonicalKey}).`
      );
    }
  }

  const totalIncomingStock = duplicates.reduce((sum, d) => sum + (Number(d.currentStock) || 0), 0);
  const newCombinedStock = parseFloat(((Number(canonical.currentStock) || 0) + totalIncomingStock).toFixed(3));
  const newAliases = [
    ...new Set([
      ...(canonical.aliases || []),
      ...duplicates.flatMap((d) => [d.name, d.nameUrdu, ...(d.aliases || [])]).filter(Boolean),
    ]),
  ].filter((a) => normalizeProductText(a) !== normalizeProductText(canonical.name));

  const [purchaseRefCount, saleRefCount, movementRefCount] = await Promise.all([
    Purchase.countDocuments({ 'items.product': { $in: dupObjIds } }),
    Sale.countDocuments({ 'items.product': { $in: dupObjIds } }),
    StockMovement.countDocuments({ product: { $in: dupObjIds } }),
  ]);

  if (dryRun) {
    return {
      dryRun: true,
      applied: false,
      canonicalProductId: canonical._id,
      duplicateProductIds: dupObjIds,
      stockBefore: Number(canonical.currentStock) || 0,
      stockAddedFromDuplicates: totalIncomingStock,
      stockAfter: newCombinedStock,
      aliasesToAdd: newAliases,
      referencesToReassign: {
        purchases: purchaseRefCount,
        sales: saleRefCount,
        stockMovements: movementRefCount,
      },
    };
  }

  const { result, transactionUsed } = await runInTransaction(
    async (session) => {
      const canonicalDoc = await Product.findById(canonicalObjId).session(session);
      if (!canonicalDoc) throw new Error('Canonical product disappeared during transaction.');

      const dupDocs = await Product.find({
        _id: { $in: dupObjIds },
        isArchived: { $ne: true },
        isMerged: { $ne: true },
      }).session(session);

      let addedStock = 0;
      for (const dupDoc of dupDocs) {
        addedStock += Number(dupDoc.currentStock) || 0;
        dupDoc.currentStock = 0;
        dupDoc.isArchived = true;
        dupDoc.isMerged = true;
        dupDoc.mergedInto = canonicalDoc._id;
        dupDoc.stockStatus = 'archived';
        await dupDoc.save({ session });
      }

      const prevStock = Number(canonicalDoc.currentStock) || 0;
      canonicalDoc.currentStock = parseFloat((prevStock + addedStock).toFixed(3));
      canonicalDoc.aliases = newAliases;
      canonicalDoc.stockStatus = computeStockStatus(canonicalDoc);
      await canonicalDoc.save({ session });

      // Reassign historical references cleanly without deleting records
      for (const dupId of dupObjIds) {
        await Purchase.updateMany(
          { 'items.product': dupId },
          { $set: { 'items.$[elem].product': canonicalDoc._id } },
          { arrayFilters: [{ 'elem.product': dupId }], session }
        );
        await Sale.updateMany(
          { 'items.product': dupId },
          { $set: { 'items.$[elem].product': canonicalDoc._id, 'items.$[elem].productId': canonicalDoc.productId } },
          { arrayFilters: [{ 'elem.product': dupId }], session }
        );
        await StockMovement.updateMany(
          { product: dupId },
          { $set: { product: canonicalDoc._id, productName: canonicalDoc.name } },
          { session }
        );
      }

      await AuditLog.create(
        [
          {
            action: 'RECONCILE_DUPLICATE_PRODUCTS',
            entityType: 'Product',
            entityId: String(canonicalDoc._id),
            shopId: canonicalDoc.shopId || authUser?.shopId || null,
            changes: {
              canonicalProductId: String(canonicalDoc._id),
              duplicateProductIds: dupIdsUnique,
              previousStock: prevStock,
              addedStock,
              newStock: canonicalDoc.currentStock,
              reassignedPurchases: purchaseRefCount,
              reassignedSales: saleRefCount,
              reassignedMovements: movementRefCount,
            },
            performedBy: authUser?.username || 'Shop Owner',
          },
        ],
        { session }
      );

      return {
        canonicalProduct: canonicalDoc,
        mergedCount: dupDocs.length,
        stockAfter: canonicalDoc.currentStock,
      };
    },
    { connection }
  );

  return {
    dryRun: false,
    applied: true,
    transactionUsed,
    ...result,
  };
}
