import mongoose from 'mongoose';
import Purchase from '../models/Purchase.js';
import Supplier from '../models/Supplier.js';
import AuditLog from '../models/AuditLog.js';
import ExtractionFeedback from '../models/ExtractionFeedback.js';
import { runInTransaction, TransactionUnsupportedError } from '../lib/dbTransaction.js';
import {
  addPurchaseStock,
  escapeRegex,
  PurchaseValidationError,
} from './stockService.js';
import {
  calculateTransactionLineTotal,
  roundAmount,
} from '../lib/unitConverter.js';

function buildItemsSignature(items = []) {
  return items
    .map((it) => {
      const name = String(it.productName || '').trim().toLowerCase();
      const qty = Number(it.quantity) || 0;
      const unit = String(it.originalUnit || it.unit || '').trim().toLowerCase();
      const rate = Number(it.unitPrice) || 0;
      return `${name}|${qty}|${unit}|${rate}`;
    })
    .join(';;');
}

function validateAndNormalizeInput(body = {}, source = 'ai_scan') {
  const {
    supplierName,
    invoiceNumber,
    purchaseDate,
    invoiceDate,
    items,
    discount = 0,
    tax = 0,
    paymentMethod = 'cash',
    paymentStatus: requestedPaymentStatus,
    paidAmount: requestedPaidAmount,
    invoiceImageUrl = '',
    notes = '',
  } = body;

  if (!Array.isArray(items) || items.length === 0) {
    throw new PurchaseValidationError('At least one purchase item is required.', { statusCode: 400 });
  }

  const rawDate = purchaseDate || invoiceDate;
  const parsedDate = rawDate ? new Date(rawDate) : new Date();
  if (isNaN(parsedDate.getTime())) {
    throw new PurchaseValidationError('Invalid purchase/invoice date.', { statusCode: 400 });
  }

  const cleanDiscount = Math.max(0, roundAmount(Number(discount) || 0));
  const cleanTax = Math.max(0, roundAmount(Number(tax) || 0));

  const normalizedItems = [];
  let computedSubtotal = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    const productName = String(it.productName || '').trim();
    const productNameUrdu = String(it.productNameUrdu || '').trim();
    if (!productName && !productNameUrdu) {
      throw new PurchaseValidationError(`Item #${i + 1} is missing a product name.`, {
        statusCode: 400,
        itemIndex: i,
      });
    }

    const qty = Number(it.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new PurchaseValidationError(`Item "${productName || `#${i + 1}`}" must have quantity > 0.`, {
        statusCode: 400,
        itemIndex: i,
      });
    }

    const rawPrice =
      it.unitPrice === null || it.unitPrice === undefined || it.unitPrice === ''
        ? null
        : Number(it.unitPrice);

    if (rawPrice === null || !Number.isFinite(rawPrice) || rawPrice < 0) {
      throw new PurchaseValidationError(
        `Purchase rate is unresolved for "${productName || `#${i + 1}`}". Please enter or confirm the purchase rate.`,
        {
          statusCode: 400,
          itemIndex: i,
          requiresConfirmation: true,
          reason: 'PRICE_UNRESOLVED',
        }
      );
    }

    if (rawPrice === 0 && !it.priceConfirmed) {
      throw new PurchaseValidationError(
        `Purchase rate for "${productName || `#${i + 1}`}" is 0 / unknown. Please enter the actual rate or confirm zero cost.`,
        {
          statusCode: 400,
          itemIndex: i,
          requiresConfirmation: true,
          reason: 'PRICE_UNRESOLVED',
        }
      );
    }

    const unit = String(it.originalUnit || it.unit || 'KG').trim() || 'KG';
    const lineTotal = calculateTransactionLineTotal(qty, rawPrice);
    computedSubtotal = roundAmount(computedSubtotal + lineTotal);

    normalizedItems.push({
      ...it,
      product: it.product || it.matchedProductId || null,
      matchedProductId: it.matchedProductId || null,
      productName: productName || productNameUrdu,
      productNameUrdu,
      quantity: qty,
      unit,
      originalQuantity: qty,
      originalUnit: unit,
      unitPrice: rawPrice,
      lineTotal,
    });
  }

  const computedGrandTotal = Math.max(0, roundAmount(computedSubtotal - cleanDiscount + cleanTax));

  let cleanPaidAmount;
  if (requestedPaidAmount !== undefined && requestedPaidAmount !== null && requestedPaidAmount !== '') {
    const parsedPaid = Number(requestedPaidAmount);
    if (!Number.isFinite(parsedPaid) || parsedPaid < 0) {
      throw new PurchaseValidationError('paidAmount must be a valid non-negative number.', { statusCode: 400 });
    }
    cleanPaidAmount = roundAmount(parsedPaid);
  } else if (requestedPaymentStatus === 'unpaid') {
    cleanPaidAmount = 0;
  } else {
    cleanPaidAmount = computedGrandTotal;
  }

  let derivedPaymentStatus = 'paid';
  if (computedGrandTotal > 0) {
    if (cleanPaidAmount <= 0) {
      derivedPaymentStatus = 'unpaid';
    } else if (cleanPaidAmount < computedGrandTotal) {
      derivedPaymentStatus = 'partial';
    } else {
      derivedPaymentStatus = 'paid';
    }
  } else if (requestedPaymentStatus && ['paid', 'partial', 'unpaid'].includes(requestedPaymentStatus)) {
    derivedPaymentStatus = requestedPaymentStatus;
  }

  const cleanSupplierName = String(supplierName || '').trim() || 'General Supplier';
  const cleanInvoiceNumber =
    String(invoiceNumber || '').trim() ||
    `${source === 'ai_scan' ? 'AI' : 'MAN'}-${Date.now().toString().slice(-6)}`;

  return {
    supplierName: cleanSupplierName,
    invoiceNumber: cleanInvoiceNumber,
    purchaseDate: parsedDate,
    items: normalizedItems,
    subtotal: computedSubtotal,
    discount: cleanDiscount,
    tax: cleanTax,
    total: computedGrandTotal,
    grandTotal: computedGrandTotal,
    paymentMethod: ['cash', 'udhaar', 'bank_transfer', 'card'].includes(paymentMethod)
      ? paymentMethod
      : 'cash',
    paymentStatus: derivedPaymentStatus,
    paidAmount: cleanPaidAmount,
    invoiceImageUrl: typeof invoiceImageUrl === 'string' ? invoiceImageUrl.trim() : '',
    notes: typeof notes === 'string' ? notes.trim() : '',
    source: source === 'ai_scan' ? 'ai_scan' : 'manual',
  };
}

/**
 * Confirm and persist a purchase (AI-scanned or manual) atomically inside a MongoDB transaction.
 */
export async function confirmPurchaseTransaction({
  payload = {},
  authUser = null,
  source = 'ai_scan',
  headerIdempotencyKey = '',
  connection = mongoose.connection,
} = {}) {
  const idempotencyKey = String(payload.idempotencyKey || headerIdempotencyKey || '').trim();

  // 1. Fast pre-check for explicit idempotency key replay
  if (idempotencyKey) {
    const existing = await Purchase.findOne({ idempotencyKey }).lean();
    if (existing) {
      return {
        status: 200,
        deduplicated: true,
        message: 'Purchase already confirmed (idempotent replay).',
        purchase: existing,
        transactionUsed: false,
      };
    }
  }

  // 2. Validate & normalize input before opening transaction
  const normalized = validateAndNormalizeInput(payload, source);

  // 3. Fallback short-window deduplication for legacy clients that omit idempotencyKey
  if (!idempotencyKey) {
    const windowStart = new Date(Date.now() - 15000);
    const recentCandidates = await Purchase.find({
      supplierName: normalized.supplierName,
      invoiceNumber: normalized.invoiceNumber,
      total: normalized.total,
      source: normalized.source,
      status: 'confirmed',
      createdAt: { $gte: windowStart },
    }).lean();

    const incomingSig = buildItemsSignature(normalized.items);
    const matchingRecent = recentCandidates.find(
      (cand) => buildItemsSignature(cand.items) === incomingSig
    );
    if (matchingRecent) {
      return {
        status: 200,
        deduplicated: true,
        message: 'Duplicate purchase submission prevented.',
        purchase: matchingRecent,
        transactionUsed: false,
      };
    }
  }

  // 4. Execute supplier upsert, stock updates, product creations, Purchase & AuditLog atomically
  try {
    const { result, transactionUsed } = await runInTransaction(
      async (session) => {
        // Re-check idempotency inside transaction snapshot
        if (idempotencyKey) {
          const existingInTxn = await Purchase.findOne({ idempotencyKey }).session(session).lean();
          if (existingInTxn) {
            return { deduplicated: true, purchase: existingInTxn, stockMovementsCount: 0 };
          }
        }

        // Safely upsert supplier with escaped regex & accurate count vs monetary totals
        const shopId = authUser?.shopId || null;
        let supplier = null;
        if (normalized.supplierName) {
          const unpaidDelta = Math.max(
            0,
            roundAmount(normalized.grandTotal - normalized.paidAmount)
          );
          const supplierFilter = {
            name: { $regex: new RegExp(`^${escapeRegex(normalized.supplierName)}$`, 'i') },
          };
          if (shopId) supplierFilter.shopId = shopId;

          supplier = await Supplier.findOneAndUpdate(
            supplierFilter,
            {
              $setOnInsert: {
                name: normalized.supplierName,
                ...(shopId ? { shopId } : {}),
              },
              $inc: {
                totalPurchases: 1,
                totalAmount: normalized.grandTotal,
                balance: unpaidDelta,
              },
            },
            { upsert: true, new: true, session }
          );
        }

        const purchaseId = new mongoose.Types.ObjectId();
        const stockNote =
          normalized.source === 'ai_scan'
            ? `AI Scanned Invoice #${normalized.invoiceNumber} from ${normalized.supplierName}`
            : `Manual Purchase #${normalized.invoiceNumber} from ${normalized.supplierName}`;

        const { movements, resolvedItems } = await addPurchaseStock(
          normalized.items,
          purchaseId,
          stockNote,
          { session, authUser, returnDetails: true }
        );

        const purchaseDoc = {
          _id: purchaseId,
          shopId,
          supplierName: normalized.supplierName,
          supplier: supplier?._id,
          invoiceNumber: normalized.invoiceNumber,
          purchaseDate: normalized.purchaseDate,
          items: resolvedItems,
          subtotal: normalized.subtotal,
          discount: normalized.discount,
          tax: normalized.tax,
          total: normalized.total,
          grandTotal: normalized.grandTotal,
          paymentMethod: normalized.paymentMethod,
          paymentStatus: normalized.paymentStatus,
          paidAmount: normalized.paidAmount,
          invoiceImageUrl: normalized.invoiceImageUrl,
          notes: normalized.notes,
          createdBy: authUser?.username || '',
          source: normalized.source,
          status: 'confirmed',
        };
        if (idempotencyKey) {
          purchaseDoc.idempotencyKey = idempotencyKey;
        }

        const [purchase] = await Purchase.create([purchaseDoc], { session });

        await AuditLog.create(
          [
            {
              action:
                normalized.source === 'ai_scan'
                  ? 'CONFIRM_PURCHASE_OCR'
                  : 'CREATE_MANUAL_PURCHASE',
              entityType: 'Purchase',
              entityId: String(purchase._id),
              shopId,
              changes: {
                invoiceNumber: purchase.invoiceNumber,
                supplierName: purchase.supplierName,
                itemsCount: resolvedItems.length,
                total: purchase.total,
                paidAmount: purchase.paidAmount,
                idempotencyKey: idempotencyKey || null,
              },
              performedBy: authUser?.username || 'Shop Owner',
            },
          ],
          { session }
        );

        // Log shopkeeper corrections for offline evaluation & prompt improvement (never auto-trains model)
        if (normalized.source === 'ai_scan' && payload.aiExtractionSnapshot) {
          const snap = payload.aiExtractionSnapshot;
          await ExtractionFeedback.create(
            [
              {
                shopId,
                purchaseId: purchase._id,
                originalText: (snap.items || [])
                  .map((it) => it.originalText || it.productName || '')
                  .filter(Boolean)
                  .join('\n'),
                aiResult: {
                  supplierName: snap.supplierName || '',
                  invoiceNumber: snap.invoiceNumber || '',
                  invoiceDate: snap.invoiceDate || '',
                  grandTotal: snap.extractedGrandTotal ?? snap.grandTotal ?? null,
                  items: snap.items || [],
                },
                correctedResult: {
                  supplierName: purchase.supplierName,
                  invoiceNumber: purchase.invoiceNumber,
                  purchaseDate: purchase.purchaseDate,
                  grandTotal: purchase.grandTotal,
                  items: resolvedItems,
                },
                language: snap.language || 'mixed',
                documentType: snap.documentType || 'invoice',
                modelVersion: snap.modelUsed || '',
                recordedBy: authUser?.username || 'Shop Owner',
              },
            ],
            { session }
          );
        }

        return {
          deduplicated: false,
          purchase,
          stockMovementsCount: movements.length,
        };
      },
      { connection }
    );

    if (result.deduplicated) {
      return {
        status: 200,
        deduplicated: true,
        message: 'Purchase already confirmed (idempotent replay).',
        purchase: result.purchase,
        transactionUsed,
      };
    }

    return {
      status: 201,
      deduplicated: false,
      message: 'Purchase confirmed and stock updated successfully',
      purchase: result.purchase,
      stockMovementsCount: result.stockMovementsCount,
      transactionUsed,
    };
  } catch (err) {
    // Concurrent idempotency race: duplicate key error 11000 on idempotencyKey after txn rollback
    if (idempotencyKey && (err?.code === 11000 || err?.cause?.code === 11000)) {
      const existing = await Purchase.findOne({ idempotencyKey }).lean();
      if (existing) {
        return {
          status: 200,
          deduplicated: true,
          message: 'Purchase already confirmed (concurrent idempotent replay).',
          purchase: existing,
          transactionUsed: false,
        };
      }
    }
    throw err;
  }
}

export { PurchaseValidationError, TransactionUnsupportedError };
