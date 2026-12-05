import mongoose from 'mongoose';
import Product, { computeStockStatus } from '../models/Product.js';
import StockMovement from '../models/StockMovement.js';
import ShopProfile from '../models/ShopProfile.js';
import Category from '../models/Category.js';
import { getNextSequenceValue } from '../models/Counter.js';
import {
  normalizeUnitName,
  inferUnitType,
  resolveUnitConversion,
  resolveNewProductConversion,
  calculateTransactionLineTotal,
  calculateCostPerBaseUnit,
  roundAmount,
} from '../lib/unitConverter.js';
import {
  matchProductToCatalog,
  buildIdentityProfile,
  extractBrand,
  extractPackSize,
} from '../lib/productMatcher.js';

export class PurchaseValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'PurchaseValidationError';
    this.statusCode = details.statusCode || 400;
    this.requiresConfirmation = Boolean(details.requiresConfirmation);
    this.requiresProductSelection = Boolean(details.requiresProductSelection);
    this.details = details;
  }
}

export function escapeRegex(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verify that an existing product is eligible and belongs to the authenticated user/shop context.
 */
export function verifyProductContext(product, authUser = null) {
  if (!product) {
    throw new PurchaseValidationError('Referenced product does not exist.', { statusCode: 404 });
  }
  if (product.isArchived || product.isMerged) {
    throw new PurchaseValidationError(
      `Referenced product "${product.name}" is archived/merged and cannot receive stock directly.`,
      { statusCode: 400 }
    );
  }
  if (authUser) {
    const allowedRoles = new Set(['owner', 'admin']);
    if (authUser.role && !allowedRoles.has(authUser.role)) {
      throw new PurchaseValidationError('Unauthorized role for inventory updates.', { statusCode: 403 });
    }
    if (authUser.shopId && product.shopId && String(product.shopId) !== String(authUser.shopId)) {
      throw new PurchaseValidationError('Access denied: product belongs to another shop.', { statusCode: 403 });
    }
  }
}

function buildBatchSkuKey(item = {}) {
  const prof = buildIdentityProfile(item);
  const concept = prof.concepts.size > 0
    ? [...prof.concepts].sort().join('+')
    : [...prof.allCoreTokens].sort().join('+') || prof.normName;
  const variants = [...prof.variants].sort().join('+');
  const descs = [...prof.descriptors].sort().join('+');
  const unit = normalizeUnitName(item.baseUnit || item.unit || '').toLowerCase();
  return `${concept}::${prof.brand}::${variants}::${descs}::${prof.packSize}::${unit}`;
}

/**
 * Decrement stock for sold items with unit variation conversion & strict negative-stock enforcement.
 */
export async function deductSaleStock(saleItems, saleId, notes = 'Customer Sale', options = {}) {
  const { session = null, authUser = null } = options || {};
  const profileQuery = authUser?.shopId ? ShopProfile.findOne({ shopId: authUser.shopId }) : ShopProfile.findOne();
  if (session) profileQuery.session(session);
  const profile = await profileQuery.lean();

  // Respect ShopProfile setting (schema defaults to false; never allow negative stock silently)
  const allowNegative = profile?.allowNegativeStock === true;

  const uniqueProductIds = [
    ...new Set(
      saleItems
        .map((it) => (it.product?._id || it.product ? String(it.product?._id || it.product) : null))
        .filter((id) => id && mongoose.Types.ObjectId.isValid(id))
    ),
  ];

  if (uniqueProductIds.length === 0) return [];

  const prodBatchQuery = Product.find({ _id: { $in: uniqueProductIds } }).select('-priceHistory');
  if (session) prodBatchQuery.session(session);
  const prodDocs = await prodBatchQuery.lean();
  const productMap = new Map(prodDocs.map((p) => [String(p._id), { ...p }]));

  const movementsToInsert = [];
  const dirtyProductIds = new Set();

  for (const item of saleItems) {
    if (!item.product) continue;
    const pid = String(item.product?._id || item.product);
    const product = productMap.get(pid);
    if (!product) continue;

    verifyProductContext(product, authUser);

    const multiplier = Number(item.multiplier) || 1;
    const baseQuantityDeduction = parseFloat((Number(item.quantity) * multiplier).toFixed(6));

    if (!allowNegative && product.currentStock < baseQuantityDeduction) {
      throw new PurchaseValidationError(
        `Insufficient stock for "${product.name}". Available: ${product.currentStock} ${product.unit}, Requested: ${baseQuantityDeduction} ${product.unit}.`,
        { statusCode: 400, reason: 'INSUFFICIENT_STOCK', productId: pid }
      );
    }

    const previousStock = Number(product.currentStock) || 0;
    const rawNewStock = parseFloat((previousStock - baseQuantityDeduction).toFixed(3));
    const newStock = allowNegative ? rawNewStock : Math.max(0, rawNewStock);

    product.currentStock = newStock;
    product.stockStatus = computeStockStatus(product);
    dirtyProductIds.add(pid);

    movementsToInsert.push({
      product: product._id,
      productName: product.name,
      shopId: product.shopId || authUser?.shopId || null,
      type: 'sale',
      quantityChange: -baseQuantityDeduction,
      baseUnit: product.unit,
      previousStock,
      newStock,
      referenceId: String(saleId),
      referenceModel: 'Sale',
      notes: `${notes} (${item.variationName || item.unit}: ${item.quantity})`,
    });
  }

  if (dirtyProductIds.size > 0) {
    const bulkUpdates = [...dirtyProductIds].map((pid) => {
      const prod = productMap.get(pid);
      return {
        updateOne: {
          filter: { _id: prod._id },
          update: {
            $set: {
              currentStock: prod.currentStock,
              stockStatus: prod.stockStatus,
            },
          },
        },
      };
    });
    await Product.bulkWrite(bulkUpdates, session ? { session } : undefined);
  }

  if (movementsToInsert.length > 0) {
    return StockMovement.insertMany(movementsToInsert, session ? { session } : undefined);
  }

  return [];
}

async function loadActiveCatalog(session = null, authUser = null) {
  const filter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
  if (authUser?.shopId) {
    filter.shopId = authUser.shopId;
  }
  const q = Product.find(filter).select('-priceHistory');
  if (session) q.session(session);
  return q.lean();
}

async function resolveProductForPurchaseItem(item, catalogCache, session = null, authUser = null) {
  const explicitId = item.product?._id || item.product || item.matchedProductId || null;

  if (explicitId) {
    const idStr = String(explicitId);
    if (!mongoose.Types.ObjectId.isValid(idStr)) {
      throw new PurchaseValidationError(`Invalid product reference ID for "${item.productName || 'item'}".`, {
        statusCode: 400,
      });
    }
    const q = Product.findById(idStr);
    if (session) q.session(session);
    const prod = await q;
    if (!prod) {
      throw new PurchaseValidationError(
        `Referenced product ID "${idStr}" for "${item.productName || 'item'}" was not found.`,
        { statusCode: 404 }
      );
    }
    // If product was merged into canonical SKU, follow redirect safely if same shop
    if (prod.isMerged && prod.mergedInto) {
      const cq = Product.findById(prod.mergedInto);
      if (session) cq.session(session);
      const canonical = await cq;
      if (canonical && !canonical.isArchived && !canonical.isMerged) {
        return { product: canonical, matchStatus: 'matched' };
      }
    }
    return { product: prod, matchStatus: 'matched' };
  }

  const displayId = item.matchedDisplayId || item.productId;
  if (displayId !== undefined && displayId !== null && displayId !== '') {
    const numId = Number(displayId);
    if (Number.isFinite(numId) && numId > 0) {
      const filter = { productId: numId, isArchived: { $ne: true }, isMerged: { $ne: true } };
      if (authUser?.shopId) filter.shopId = authUser.shopId;
      const q = Product.findOne(filter);
      if (session) q.session(session);
      const prod = await q;
      if (prod) {
        return { product: prod, matchStatus: 'matched' };
      }
    }
  }

  // If shopkeeper explicitly chose "Create as new SKU" after viewing candidates
  if (item.forceCreateNew === true) {
    return { product: null, matchStatus: 'new' };
  }

  // Centralized bilingual/variant/packSize/brand product matcher (includes out_of_stock products!)
  if (!catalogCache.loaded) {
    catalogCache.items = await loadActiveCatalog(session, authUser);
    catalogCache.loaded = true;
  }

  const matchResult = matchProductToCatalog(item, catalogCache.items);

  if (matchResult.status === 'matched' && matchResult.product) {
    const q = Product.findById(matchResult.product._id);
    if (session) q.session(session);
    const doc = await q;
    return { product: doc, matchStatus: 'matched' };
  }

  if (matchResult.status === 'ambiguous') {
    return {
      product: null,
      matchStatus: 'ambiguous',
      candidates: matchResult.candidates.map((c) => ({
        _id: c.product._id,
        productId: c.product.productId,
        name: c.product.name,
        nameUrdu: c.product.nameUrdu || '',
        variant: c.product.variant || '',
        brand: c.product.brand || '',
        packSize: c.product.packSize || '',
        unit: c.product.unit,
        currentStock: c.product.currentStock,
        stockStatus: c.product.stockStatus || computeStockStatus(c.product),
        score: c.score,
        reason: c.reason,
      })),
    };
  }

  return { product: null, matchStatus: 'new' };
}

async function ensureCategoryExists(categoryName, session, seenCategories, shopId = null) {
  if (!categoryName) return;
  const key = `${shopId || 'global'}::${categoryName.toLowerCase()}`;
  if (seenCategories.has(key)) return;

  const filter = { name: { $regex: new RegExp(`^${escapeRegex(categoryName)}$`, 'i') } };
  if (shopId) filter.shopId = shopId;

  const q = Category.findOne(filter);
  if (session) q.session(session);
  const existing = await q.lean();

  if (!existing) {
    const doc = { name: categoryName };
    if (shopId) doc.shopId = shopId;
    await Category.create([doc], session ? { session } : undefined);
  }
  seenCategories.add(key);
}

/**
 * Add stock for verified supplier purchases (AI-scanned or manual).
 * Supports MongoDB ClientSession for atomic multi-document transactions.
 */
export async function addPurchaseStock(
  purchaseItems,
  purchaseId,
  notes = 'Supplier Purchase',
  options = {}
) {
  const { session = null, authUser = null, returnDetails = false } = options || {};
  const movements = [];
  const resolvedItems = [];
  const createdInBatch = new Map();
  const seenCategories = new Set();
  const catalogCache = { loaded: false, items: [] };
  const shopId = authUser?.shopId || null;

  for (let index = 0; index < purchaseItems.length; index++) {
    const item = purchaseItems[index];
    const qty = Number(item.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new PurchaseValidationError(
        `Invalid quantity for "${item.productName || `Item #${index + 1}`}". Quantity must be greater than 0.`,
        { itemIndex: index }
      );
    }

    const invoiceUnit = (item.originalUnit || item.unit || 'KG').trim();
    const normInvoiceUnit = normalizeUnitName(invoiceUnit) || invoiceUnit;
    const rawUnitPrice =
      item.unitPrice === null || item.unitPrice === undefined || item.unitPrice === ''
        ? null
        : Number(item.unitPrice);

    if (
      rawUnitPrice === null ||
      !Number.isFinite(rawUnitPrice) ||
      rawUnitPrice < 0 ||
      (rawUnitPrice === 0 && !item.priceConfirmed)
    ) {
      throw new PurchaseValidationError(
        `Purchase rate is unresolved for "${item.productName || `Item #${index + 1}`}". Please enter or confirm the purchase rate.`,
        { itemIndex: index, requiresConfirmation: true, reason: 'PRICE_UNRESOLVED' }
      );
    }

    const lineTotal = calculateTransactionLineTotal(qty, rawUnitPrice);

    // 1. Check in-batch newly created products first (prevents duplicating 2 identical new lines in 1 invoice)
    const batchKey = buildBatchSkuKey(item);
    let product = createdInBatch.get(batchKey) || null;
    let matchStatus = product ? 'matched' : 'new';
    let candidates = [];

    if (!product) {
      const resolved = await resolveProductForPurchaseItem(item, catalogCache, session, authUser);
      product = resolved.product;
      matchStatus = resolved.matchStatus;
      candidates = resolved.candidates || [];
    }

    if (matchStatus === 'ambiguous') {
      throw new PurchaseValidationError(
        `Multiple plausible products match "${item.productName}". Please select the existing product or explicitly confirm creating a new SKU.`,
        {
          itemIndex: index,
          requiresProductSelection: true,
          requiresConfirmation: true,
          reason: 'AMBIGUOUS_PRODUCT_MATCH',
          productName: item.productName,
          candidates,
        }
      );
    }

    if (product) {
      verifyProductContext(product, authUser);

      const conversion = resolveUnitConversion({
        quantity: qty,
        invoiceUnit,
        targetBaseUnit: product.unit,
        productVariations: product.variations || [],
        conversionFactor: item.conversionFactor,
        multiplier: item.multiplier,
        conversionConfirmed: Boolean(item.conversionConfirmed),
      });

      if (!conversion.ok) {
        throw new PurchaseValidationError(conversion.message, {
          itemIndex: index,
          requiresConfirmation: true,
          reason: conversion.reason,
          productName: product.name,
          invoiceUnit,
          baseUnit: product.unit,
        });
      }

      const baseQuantityAddition = conversion.baseQuantity;
      const multiplier = conversion.multiplier;
      const previousStock = Number(product.currentStock) || 0;
      const newStock = parseFloat((previousStock + baseQuantityAddition).toFixed(3));
      const previousPurchasePrice = Number(product.purchasePrice) || 0;

      product.currentStock = newStock;
      product.stockStatus = computeStockStatus(product);

      const costPerBase = calculateCostPerBaseUnit({
        unitPrice: rawUnitPrice,
        lineTotal,
        baseQuantity: baseQuantityAddition,
        multiplier,
      });

      if (rawUnitPrice > 0 && costPerBase > 0) {
        product.purchasePrice = costPerBase;
        if (costPerBase !== previousPurchasePrice) {
          product.priceHistory = product.priceHistory || [];
          product.priceHistory.push({
            price: product.sellingPrice || product.pricePerUnit || 0,
            previousPrice: product.sellingPrice || product.pricePerUnit || 0,
            newPrice: product.sellingPrice || product.pricePerUnit || 0,
            purchasePrice: costPerBase,
            unit: product.unit,
            changedAt: new Date(),
            source: 'purchase_invoice',
            note: `Purchase cost updated from Rs. ${previousPurchasePrice} to Rs. ${costPerBase} / ${product.unit}`,
          });
        }
      }

      if (
        item.saveConversionToProduct &&
        conversion.source === 'manual_confirmation' &&
        normInvoiceUnit.toLowerCase() !== normalizeUnitName(product.unit).toLowerCase()
      ) {
        const existsVar = (product.variations || []).some(
          (v) => normalizeUnitName(v.unit).toLowerCase() === normInvoiceUnit.toLowerCase()
        );
        if (!existsVar) {
          const baseSell = Number(product.sellingPrice || product.pricePerUnit || 0);
          product.variations = product.variations || [];
          product.variations.push({
            name: `1 ${normInvoiceUnit}`,
            unit: normInvoiceUnit,
            multiplier,
            price: roundAmount(baseSell * multiplier, 2),
            isActive: true,
          });
        }
      }

      await product.save(session ? { session } : undefined);

      const [movement] = await StockMovement.create(
        [
          {
            product: product._id,
            productName: product.name,
            shopId: product.shopId || shopId,
            type: 'purchase',
            quantityChange: baseQuantityAddition,
            baseUnit: product.unit,
            previousStock,
            newStock,
            referenceId: String(purchaseId),
            referenceModel: 'Purchase',
            notes: `${notes} (${qty} ${invoiceUnit} = +${baseQuantityAddition} ${product.unit})`,
          },
        ],
        session ? { session } : undefined
      );

      movements.push(movement);

      item.product = product._id;
      item.isNewProduct = false;

      resolvedItems.push({
        product: product._id,
        productName: product.name,
        productNameUrdu: item.productNameUrdu || product.nameUrdu || '',
        quantity: qty,
        unit: invoiceUnit,
        originalQuantity: qty,
        originalUnit: invoiceUnit,
        baseQuantity: baseQuantityAddition,
        baseUnit: product.unit,
        unitPrice: rawUnitPrice,
        lineTotal,
        multiplier,
        conversionFactor: multiplier,
        conversionSource: conversion.source,
        isNewProduct: false,
      });
    } else {
      // 2. Genuinely new product
      const newConv = resolveNewProductConversion({
        quantity: qty,
        invoiceUnit,
        requestedBaseUnit: item.baseUnit || null,
        conversionFactor: item.conversionFactor,
        multiplier: item.multiplier,
        conversionConfirmed: Boolean(item.conversionConfirmed),
      });

      if (!newConv.ok) {
        throw new PurchaseValidationError(newConv.message, {
          itemIndex: index,
          requiresConfirmation: true,
          reason: newConv.reason,
          productName: item.productName || `Item #${index + 1}`,
          invoiceUnit,
          baseUnit: newConv.baseUnit || '',
        });
      }

      const baseUnit = newConv.baseUnit || normInvoiceUnit || 'KG';
      const baseStock = parseFloat(Number(newConv.baseQuantity || 0).toFixed(3));
      const multiplier = newConv.multiplier || 1;
      const unitType =
        item.unitType === 'weight' || item.unitType === 'piece'
          ? item.unitType
          : inferUnitType(baseUnit, newConv.unitType || 'piece');

      const purchasePricePerBase = calculateCostPerBaseUnit({
        unitPrice: rawUnitPrice,
        lineTotal,
        baseQuantity: baseStock,
        multiplier,
      });

      const explicitSellingPrice =
        item.sellingPrice !== undefined && item.sellingPrice !== null && item.sellingPrice !== ''
          ? Number(item.sellingPrice)
          : null;
      const defaultSellingPrice =
        explicitSellingPrice !== null && Number.isFinite(explicitSellingPrice) && explicitSellingPrice >= 0
          ? roundAmount(explicitSellingPrice, 2)
          : purchasePricePerBase > 0
            ? Math.round(purchasePricePerBase * 1.15)
            : 0;

      const categoryName = (item.category || 'General Kiryana').trim();
      await ensureCategoryExists(categoryName, session, seenCategories, shopId);

      const nextProductId = await getNextSequenceValue('productId', { session, shopId });

      const baseVariation = {
        name: `1 ${baseUnit}`,
        unit: baseUnit,
        multiplier: 1,
        price: defaultSellingPrice,
        isActive: true,
      };

      const variations =
        Array.isArray(item.variations) && item.variations.length > 0
          ? item.variations.map((v) => ({
              name: v.name || `1 ${v.unit || baseUnit}`,
              unit: v.unit || baseUnit,
              multiplier: Number(v.multiplier) || 1,
              price: Number(v.price) >= 0 ? Number(v.price) : defaultSellingPrice,
              isActive: v.isActive !== false,
            }))
          : [baseVariation];

      if (
        normInvoiceUnit &&
        normInvoiceUnit.toLowerCase() !== baseUnit.toLowerCase() &&
        !variations.some((v) => normalizeUnitName(v.unit).toLowerCase() === normInvoiceUnit.toLowerCase())
      ) {
        variations.push({
          name: `1 ${normInvoiceUnit}`,
          unit: normInvoiceUnit,
          multiplier,
          price: roundAmount(defaultSellingPrice * multiplier, 2),
          isActive: true,
        });
      }

      const inferredBrand = (item.brand || extractBrand(`${item.productName || ''} ${item.variant || ''}`)).trim();
      const inferredPackSize = (item.packSize || extractPackSize(`${item.productName || ''} ${item.variant || ''}`)).trim();
      const minAlert = Number(item.minStockAlert) || 5;

      const [newProduct] = await Product.create(
        [
          {
            productId: nextProductId,
            shopId,
            name: (item.productName || 'New Product').trim(),
            nameUrdu: (item.productNameUrdu || '').trim(),
            variant: (item.variant || '').trim(),
            brand: inferredBrand,
            packSize: inferredPackSize,
            category: categoryName,
            purchasePrice: purchasePricePerBase,
            sellingPrice: defaultSellingPrice,
            pricePerUnit: defaultSellingPrice,
            currentStock: baseStock,
            stockStatus: computeStockStatus({ currentStock: baseStock, minStockAlert: minAlert }),
            unit: baseUnit,
            unitType,
            minStockAlert: minAlert,
            variations,
            priceHistory: [
              {
                price: defaultSellingPrice,
                previousPrice: 0,
                newPrice: defaultSellingPrice,
                purchasePrice: purchasePricePerBase,
                unit: baseUnit,
                changedAt: new Date(),
                source: 'purchase_creation',
                note: `New product created from purchase (${qty} ${invoiceUnit})`,
              },
            ],
          },
        ],
        session ? { session } : undefined
      );

      createdInBatch.set(batchKey, newProduct);
      if (catalogCache.loaded) {
        catalogCache.items.push(
          typeof newProduct.toObject === 'function' ? newProduct.toObject() : newProduct
        );
      }

      const [movement] = await StockMovement.create(
        [
          {
            product: newProduct._id,
            productName: newProduct.name,
            shopId,
            type: 'purchase',
            quantityChange: baseStock,
            baseUnit: newProduct.unit,
            previousStock: 0,
            newStock: baseStock,
            referenceId: String(purchaseId),
            referenceModel: 'Purchase',
            notes: `New Product created from Purchase: ${newProduct.name} (${qty} ${invoiceUnit} = ${baseStock} ${newProduct.unit})`,
          },
        ],
        session ? { session } : undefined
      );

      movements.push(movement);

      item.product = newProduct._id;
      item.isNewProduct = true;

      resolvedItems.push({
        product: newProduct._id,
        productName: newProduct.name,
        productNameUrdu: newProduct.nameUrdu || '',
        quantity: qty,
        unit: invoiceUnit,
        originalQuantity: qty,
        originalUnit: invoiceUnit,
        baseQuantity: baseStock,
        baseUnit: newProduct.unit,
        unitPrice: rawUnitPrice,
        lineTotal,
        multiplier,
        conversionFactor: multiplier,
        conversionSource: newConv.source,
        isNewProduct: true,
      });
    }
  }

  if (returnDetails) {
    return { movements, resolvedItems };
  }
  return movements;
}

/**
 * Rebalance stock when a sale is updated or voided. Updates stockStatus cleanly.
 */
export async function revertSaleStock(oldSaleItems, saleId, notes = 'Sale Reversal / Void', options = {}) {
  const { session = null, authUser = null } = options || {};
  const movements = [];

  for (const item of oldSaleItems) {
    if (!item.product) continue;
    const prodQuery = Product.findById(item.product);
    if (session) prodQuery.session(session);
    const product = await prodQuery;
    if (product) {
      verifyProductContext(product, authUser);

      const multiplier = Number(item.multiplier) || 1;
      const baseQuantityRefund = parseFloat((Number(item.quantity) * multiplier).toFixed(6));
      const previousStock = Number(product.currentStock) || 0;
      const newStock = parseFloat((previousStock + baseQuantityRefund).toFixed(3));

      product.currentStock = newStock;
      product.stockStatus = computeStockStatus(product);
      await product.save(session ? { session } : undefined);

      const [movement] = await StockMovement.create(
        [
          {
            product: product._id,
            productName: product.name,
            shopId: product.shopId || authUser?.shopId || null,
            type: 'return',
            quantityChange: baseQuantityRefund,
            baseUnit: product.unit,
            previousStock,
            newStock,
            referenceId: String(saleId),
            referenceModel: 'Sale',
            notes,
          },
        ],
        session ? { session } : undefined
      );
      movements.push(movement);
    }
  }

  return movements;
}

/**
 * Reverse stock additions when a purchase is cancelled. Updates stockStatus cleanly.
 */
export async function cancelPurchaseStock(purchase, options = {}) {
  const { session = null, authUser = null } = options || {};
  const movements = [];

  for (const item of purchase.items || []) {
    if (!item.product) continue;
    const prodQuery = Product.findById(item.product);
    if (session) prodQuery.session(session);
    const product = await prodQuery;
    if (!product) continue;

    verifyProductContext(product, authUser);

    const baseQty =
      Number(item.baseQuantity) > 0
        ? Number(item.baseQuantity)
        : parseFloat(((Number(item.quantity) || 0) * (Number(item.multiplier) || 1)).toFixed(6));
    const previousStock = Number(product.currentStock) || 0;
    const newStock = Math.max(0, parseFloat((previousStock - baseQty).toFixed(3)));

    product.currentStock = newStock;
    product.stockStatus = computeStockStatus(product);
    await product.save(session ? { session } : undefined);

    const [movement] = await StockMovement.create(
      [
        {
          product: product._id,
          productName: product.name,
          shopId: product.shopId || authUser?.shopId || null,
          type: 'purchase_cancel',
          quantityChange: -baseQty,
          baseUnit: product.unit,
          previousStock,
          newStock,
          referenceId: String(purchase._id),
          referenceModel: 'Purchase',
          notes: `Purchase Cancelled: #${purchase.invoiceNumber || purchase._id}`,
        },
      ],
      session ? { session } : undefined
    );
    movements.push(movement);
  }

  return movements;
}
