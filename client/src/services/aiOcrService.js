import Product from '../models/Product.js';
import { calculateLinePrice, getProductUnitType } from '../lib/pricingCalculator.js';
import {
  normalizeUnitName,
  resolveUnitConversion,
  resolveNewProductConversion,
  reconcileExtractedTransactionRate,
  roundAmount,
} from '../lib/unitConverter.js';
import { matchProductToCatalog } from '../lib/productMatcher.js';

const MODEL_AVAILABILITY_CACHE = new Map();
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Build ordered candidate AI model list strictly respecting environment configuration.
 * Never overrides an explicitly configured AI_OCR_MODEL.
 */
export function getCandidateModels() {
  const configuredModel = (process.env.AI_OCR_MODEL || '').trim();
  const envFallbacks = (process.env.AI_OCR_FALLBACK_MODELS || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  const defaultFallbacks = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];
  const list = [
    ...(configuredModel ? [configuredModel] : []),
    ...envFallbacks,
    ...defaultFallbacks,
  ];
  return list.filter((v, i, a) => Boolean(v) && a.indexOf(v) === i);
}

/**
 * Verify model availability via Gemini models metadata endpoint (cached briefly).
 * Falls back gracefully if metadata endpoint is blocked or unreachable.
 */
async function checkModelAvailability(model, apiKey, signal) {
  const cached = MODEL_AVAILABILITY_CACHE.get(model);
  if (cached && Date.now() - cached.checkedAt < MODEL_CACHE_TTL_MS) {
    return cached.available;
  }

  try {
    const metaUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}?key=${apiKey}`;
    const res = await fetch(metaUrl, { method: 'GET', signal });
    if (res.ok) {
      MODEL_AVAILABILITY_CACHE.set(model, { available: true, checkedAt: Date.now() });
      return true;
    }
    if (res.status === 404) {
      MODEL_AVAILABILITY_CACHE.set(model, { available: false, checkedAt: Date.now() });
      return false;
    }
  } catch {
    // Network/timeout on metadata check: allow generateContent attempt directly
  }
  return true;
}

function buildCatalogDigest(existingProducts = [], { includePrice = false } = {}) {
  if (!Array.isArray(existingProducts) || existingProducts.length === 0) return '';
  const sample = existingProducts
    .filter((p) => p && !p.isArchived && !p.isMerged)
    .slice(0, 250)
    .map((p) => {
      const parts = [p.name];
      if (p.nameUrdu) parts.push(p.nameUrdu);
      if (p.brand) parts.push(`brand:${p.brand}`);
      if (p.variant) parts.push(`var:${p.variant}`);
      if (p.packSize) parts.push(`size:${p.packSize}`);
      parts.push(`unit:${p.unit || 'KG'}`);
      if (includePrice) {
        const sell = Number(p.sellingPrice || p.pricePerUnit || p.salePrice || 0);
        if (sell > 0) parts.push(`Rs.${sell}`);
      }
      return `- ${parts.join(' | ')}`;
    });
  return sample.join('\n');
}

function buildInvoicePrompt(catalogDigest = '', { mode = 'purchase' } = {}) {
  const isSaleParchi = mode === 'sale_parchi';
  return `
You are an expert Pakistani / South Asian Kiryana Store & Urdu Handwriting OCR Specialist.
Analyze this ${isSaleParchi ? 'customer order parchi / handwritten grocery slip' : 'supplier invoice, mandi bill, thermal receipt, PDF, or handwritten parchi'} carefully.
Most local Kiryana slips are written FAST in messy cursive Urdu handwriting (Nastaliq / Shikasta / کچی لکھائی) on ruled/lined notebook paper (کاپی / رجسٹر) where dots (نقطے) may be missing, joined, or faded, OR in mixed Urdu + Roman Urdu + English.

HOW TO READ MESSY HANDWRITTEN URDU PARCHIS ACCURATELY:
1. Ignore blue/red horizontal notebook margin lines; read line by line top-to-bottom carefully without skipping faint ink lines.
2. Recognize common sloppy/fast Kiryana Urdu word shapes (even with missing dots or hurried strokes):
   - چاول / چال / سادہ چاول / باسمتی چاول / ٹوٹا چاول -> Chawal / Rice (e.g. "چاول 2 کلو" = Chawal 2 KG)
   - آٹا / آتا / اتا / گندم -> Atta / Wheat Flour (e.g. "آٹا 2 کلو" = Atta 2 KG)
   - گھی / کھی / بناسپتی گھی -> Ghee / Banaspati (e.g. "گھی ایک" = Ghee 1 Packet or Piece)
   - تیل / کوکنگ آئل / آئل -> Cooking Oil
   - چینی / شکر / حینی -> Cheeni / Sugar
   - دال چنا / چنے کی دال / دال چنہ / دال چاء -> Daal Chana
   - دال مسور / لال دال -> Daal Masoor
   - دال مونگ / پیلی دال -> Daal Moong
   - دال ماش -> Daal Mash
   - صابن / صان / لکس / ڈٹول / لائف بوائے -> Sabun / Soap (keep brand: Lux Sabun, Dettol Sabun, Lifebuoy Sabun)
   - چائے / پتی / ٹپال / لپٹن -> Tea / Patti
   - نمک, لال مرچ / مرچ, ہلدی, دھنیا, زیرہ, مصالحہ, سرف, شیمپو, بسکٹ, انڈے, دودھ, ماچس, دہی, مکھن.
3. Convert ALL Urdu numerals & spoken Urdu quantity words accurately:
   - Urdu digits: ۰=0, ۱=1, ۲=2, ۳=3, ۴=4, ۵=5, ۶=6, ۷=7, ۸=8, ۹=9, ٫=.
   - Spoken words: ایک = 1, دو = 2, تین = 3, چار = 4, پانچ = 5, چھ = 6, سات = 7, آٹھ = 8, نو = 9, دس = 10, بارہ = 12.
   - Fractions & halves: آدھا / ادھا / ۱/۲ / ½ + کلو = quantity 0.5, unit "KG" (or "آدھا کلو"); پاؤ / پاو / ۱/۴ / ¼ = quantity 1, unit "Pao" (or 0.25 KG); ڈیڑھ = 1.5; سوا = 1.25; ڈھائی / اڑھائی = 2.5.
   - Units: کلو / کل / ک -> KG | گرام / گ -> Gram | پاؤ / پاو -> Pao | آدھا کلو -> Half KG | من -> Maund | لیٹر / لٹر -> Liter | ملی لیٹر -> ML | عدد / پیس / دانہ -> Piece | پیکٹ / پکٹ / پیک -> Packet | درجن -> Dozen | بوری -> Bori | پیٹی / کارٹن -> Peti | ڈبہ -> Box.
   - If customer wrote ONLY an item + Urdu quantity word with NO unit word after items sold by packet/piece like "گھی ایک", look at the Shop Inventory Catalog below to infer the item's matching unit ("Packet" or "Piece" or "KG")! If no unit is clear on weight staples (چاول، آٹا، چینی، دال), default weight unit to "KG".

FEW-SHOT EXAMPLES OF MESSY HANDWRITTEN URDU LINES:
- Line: "چاول ۲ کلو" -> originalText: "چاول 2 کلو", normalizedName: "Chawal", productNameUrdu: "چاول", quantity: 2, unit: "KG", unitPrice: null
- Line: "گھی ایک" -> originalText: "گھی ایک", normalizedName: "Ghee", productNameUrdu: "گھی", quantity: 1, unit: "Packet", unitPrice: null
- Line: "دال چنا آدھا کلو" -> originalText: "دال چنا آدھا کلو", normalizedName: "Daal Chana", productNameUrdu: "دال چنا", variant: "Chana", quantity: 0.5, unit: "KG", unitPrice: null
- Line: "آٹا 2 کلو" -> originalText: "آٹا 2 کلو", normalizedName: "Atta", productNameUrdu: "آٹا", quantity: 2, unit: "KG", unitPrice: null

CRITICAL ACCURACY RULES:
1. Preserve "originalText" in Urdu/Roman/English exactly as seen on the slip, provide clean "normalizedName" AND ALWAYS populate accurate Urdu "productNameUrdu".
2. NEVER invent or fabricate unreadable numbers or prices! ${isSaleParchi ? 'Customer parchis rarely show prices—set unitPrice and lineTotal to null unless explicitly written on the slip (system looks up live Shop Rate List prices).' : 'If a purchase rate, quantity, or name is unreadable/missing, set that numeric field to null (NEVER guess selling price as purchase price), lower fieldConfidence (< 0.6), and explain in "warnings".'}
3. When a handwritten item clearly corresponds to an item in the Shop Inventory Catalog below (e.g. handwritten "چاول" -> catalog "Sada Chawal | سادہ چاول"), you may use the clean base/catalog name while preserving raw Urdu in "originalText" and "productNameUrdu". NEVER merge different items or variants (e.g. NEVER map "دال چنا" to "دال مسور", or "ٹوٹا چاول" to "باسمتی چاول", or "Lux Sabun" to "Dove Sabun").
4. Extract EVERY visible line item without skipping any row (even on 50+ item lists).
5. Provide "alternatives" (up to 2) if a sloppy handwritten word could reasonably be read in two ways.
${catalogDigest ? `\nExisting Shop Inventory Catalog (match carefully against these exact shop items & Urdu names):\n${catalogDigest}\n` : ''}
Return ONLY a strict JSON object matching this exact schema:
{
  "supplierName": "Supplier / customer / shop name or null if unreadable",
  "invoiceNumber": "Invoice / memo number if visible, else null",
  "invoiceDate": "YYYY-MM-DD formatted date if visible, else null",
  "language": "en | ur | roman_ur | mixed",
  "documentType": "printed_invoice | handwritten_parchi | thermal_receipt | pdf_bill",
  "items": [
    {
      "originalText": "Raw line text as written on the invoice/parchi",
      "normalizedName": "Clean normalized English/Roman name",
      "productName": "Same as normalizedName",
      "productNameUrdu": "Urdu script name (e.g. چاول, آٹا, گھی, دال چنا)",
      "brand": "Brand name if visible, else empty string",
      "variant": "Variant if visible (e.g. Tota, Super, Chana, Masoor), else empty string",
      "packSize": "Pack size if printed (e.g. 100g, 190g, 1L), else empty string",
      "quantity": 1,
      "unit": "KG | Gram | MG | Pao | Half KG | Maund | Liter | ML | Piece | Packet | Dozen | Bori | Peti | Box",
      "unitPrice": null,
      "lineTotal": null,
      "category": "Atta / Grains | Daalen / Pulses | Ghee / Cooking Oil | Spices / Masalay | Beverages | Dairy | Snacks | Soaps & Detergents | General Kiryana",
      "fieldConfidence": {
        "name": 0.95,
        "quantity": 0.95,
        "unit": 0.95,
        "unitPrice": 0.95,
        "lineTotal": 0.95
      },
      "confidence": 0.95,
      "warnings": [],
      "alternatives": []
    }
  ],
  "subtotal": null,
  "discount": 0,
  "tax": 0,
  "grandTotal": null,
  "notes": "Any visible notes or payment terms"
}
`;
}

const RATE_LIST_PROMPT = `
You are an expert South Asian / Pakistan Kiryana Store Rate List and Price Bulletin parser.
Carefully analyze this Grocery / Kiryana Rate List image (which may be a printed wholesale rate sheet, official government price control list (سرکاری ریٹ لسٹ), market bulletin, distributor price list, or handwritten rate sheet in Urdu, Roman Urdu, or English).

Extract EVERY product and its price accurately.

CRITICAL PRODUCT IDENTIFICATION RULES:
1. Distinguish between product variants!
   - "Rice" and "Rice Tota" (ٹوٹا چاول) are TWO DIFFERENT products with different prices.
   - "Super Karnal Basmati Rice" vs "Kainat Sella Rice" are distinct products.
   - "Daal Chana Special" vs "Daal Chana Barik" are distinct.
   - Keep variant details in "variant" and include it in "productName".
2. Accurate Pricing Matching:
   - Every price MUST strictly correspond to its own product name and unit.
   - Never guess or fabricate prices. If an item has an unclear or obscured price, set price: 0 and flag confidence: 0.5.
3. Units & Unit Types:
   - Identify whether product is weight-based (KG, Gram, Liter) or piece-based (Piece, Packet, Box, Dozen, Peti, Bottle).
   - "unitType": "weight" (for items sold by weight like Rice, Sugar, Flour, Daal, Oil) OR "piece" (for items sold per unit/piece like Soap, Toothpaste, Biscuit pack, Matchbox).
   - Normalize "unit" to standard names: "1 KG", "1 Piece", "1 Dozen", "1 Packet", "1 Liter", "1 Box".

Return ONLY a strict JSON object with this exact structure:
{
  "title": "Title of the rate list (e.g. Official Kiryana Rate List / سرکاری ریٹ لسٹ)",
  "effectiveDate": "YYYY-MM-DD date if present or null",
  "items": [
    {
      "productName": "English or Roman Urdu name (e.g. Super Karnal Basmati Rice, Rice Tota, Lux Soap 100g, Chana Daal)",
      "productNameUrdu": "Urdu script name (e.g. سپر کرنل باسمتی چاول, ٹوٹا چاول, لکس صابن, دال چنا)",
      "variant": "Variant if any (e.g. Tota, Super, Sella, Special, 100g, Regular, or null)",
      "unit": "1 KG / 1 Piece / 1 Packet / 1 Dozen / 1 Liter / 1 Box",
      "unitType": "weight" or "piece",
      "price": 300,
      "category": "Atta / Grains | Daalen / Pulses | Ghee / Cooking Oil | Spices / Masalay | Soaps & Detergents | Dairy | Beverages | Snacks | General Kiryana",
      "confidence": 0.95
    }
  ]
}

Ensure all prices are pure numbers (no "Rs.", "PKR", or commas).
`;

/**
 * Common helper to invoke configured Google Gemini Vision models with availability checks & safe fallback.
 */
async function callGeminiVision(promptText, imageFiles) {
  const apiKey = process.env.AI_OCR_API_KEY;
  if (!apiKey) {
    throw new Error('AI_OCR_API_KEY is not configured in environment.');
  }

  const candidateModels = getCandidateModels();

  const parts = [{ text: promptText }];
  for (const file of imageFiles) {
    parts.push({
      inline_data: {
        mime_type: file.mimeType || 'image/jpeg',
        data: Buffer.isBuffer(file.buffer)
          ? file.buffer.toString('base64')
          : Buffer.from(file.buffer).toString('base64'),
      },
    });
  }

  const payload = {
    contents: [{ parts }],
    generationConfig: {
      response_mime_type: 'application/json',
      temperature: 0.1,
      maxOutputTokens: 8192,
    },
  };

  let data = null;
  let usedModel = null;
  let lastError = null;
  const customApiUrl = (process.env.AI_OCR_API_URL || '').trim();

  for (let i = 0; i < candidateModels.length; i++) {
    const model = candidateModels[i];
    try {
      const controller = new AbortController();
      const timeoutMs = i === 0 ? 35000 : 20000;
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      if (!customApiUrl) {
        const available = await checkModelAvailability(model, apiKey, controller.signal);
        if (!available) {
          clearTimeout(timeoutId);
          lastError = new Error(`Configured AI OCR model "${model}" is not available.`);
          continue;
        }
      }

      const baseEndpoint =
        i === 0 && customApiUrl
          ? customApiUrl
          : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const separator = baseEndpoint.includes('?') ? '&' : '?';
      const apiUrl = `${baseEndpoint}${separator}key=${apiKey}`;

      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (response.ok) {
        const json = await response.json();
        if (json?.candidates?.[0]?.content?.parts?.[0]?.text) {
          data = json;
          usedModel = model;
          break;
        }
      } else {
        const errStatus = response.status;
        await response.text(); // drain body without leaking raw upstream errors/keys
        lastError = new Error(`AI OCR provider returned status ${errStatus} for model "${model}".`);
      }
    } catch (err) {
      if (err.name === 'AbortError' || err.message?.includes('aborted')) {
        lastError = new Error('AI Vision OCR request timed out while processing image. Please try again with a clearer picture.');
      } else {
        lastError = err;
      }
    }
  }

  if (!data) {
    throw lastError || new Error('AI OCR API did not return readable candidates from any configured model.');
  }

  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error('AI OCR API did not return readable text.');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      parsed = JSON.parse(jsonMatch[0]);
    } else {
      throw new Error('Failed to parse structured JSON from OCR response.');
    }
  }

  return { parsed, modelUsed: usedModel || candidateModels[0] };
}

/**
 * Match a raw item against an array of existing Product documents.
 * Delegates to centralized productMatcher for bilingual, variant, brand, and pack-size protection.
 */
export function findBestProductMatch(item, existingProducts) {
  const res = matchProductToCatalog(item, existingProducts);
  return {
    product: res.product,
    score: res.score,
    status: res.status,
    candidates: res.candidates,
    reason: res.reason,
  };
}

/**
 * Validate invoice totals and per-line arithmetic using decimal-safe rounding.
 * Never silently overwrites extracted invoice totals.
 */
export function validateExtractedInvoiceMath(parsedInvoice = {}, enrichedItems = []) {
  const calculatedSubtotal = roundAmount(
    enrichedItems.reduce((sum, it) => sum + (Number(it.lineTotal) || 0), 0),
    2
  );
  const discount = roundAmount(Number(parsedInvoice.discount) || 0, 2);
  const tax = roundAmount(Number(parsedInvoice.tax) || 0, 2);
  const calculatedGrandTotal = Math.max(0, roundAmount(calculatedSubtotal - discount + tax, 2));

  const extractedSubtotal =
    parsedInvoice.subtotal !== null && parsedInvoice.subtotal !== undefined && parsedInvoice.subtotal !== ''
      ? roundAmount(Number(parsedInvoice.subtotal), 2)
      : null;
  const extractedGrandTotal =
    parsedInvoice.grandTotal !== null && parsedInvoice.grandTotal !== undefined && parsedInvoice.grandTotal !== ''
      ? roundAmount(Number(parsedInvoice.grandTotal), 2)
      : null;

  const warnings = [];
  let hasDiscrepancy = false;
  let discrepancyAmount = 0;

  if (extractedGrandTotal !== null && extractedGrandTotal > 0) {
    const diff = roundAmount(calculatedGrandTotal - extractedGrandTotal, 2);
    if (Math.abs(diff) > Math.max(1, extractedGrandTotal * 0.01)) {
      hasDiscrepancy = true;
      discrepancyAmount = diff;
      warnings.push(
        `Calculated grand total (Rs. ${calculatedGrandTotal.toFixed(2)}) differs from invoice grand total (Rs. ${extractedGrandTotal.toFixed(2)}) by Rs. ${Math.abs(diff).toFixed(2)}.`
      );
    }
  } else if (extractedSubtotal !== null && extractedSubtotal > 0) {
    const diff = roundAmount(calculatedSubtotal - extractedSubtotal, 2);
    if (Math.abs(diff) > Math.max(1, extractedSubtotal * 0.01)) {
      hasDiscrepancy = true;
      discrepancyAmount = diff;
      warnings.push(
        `Calculated subtotal (Rs. ${calculatedSubtotal.toFixed(2)}) differs from invoice subtotal (Rs. ${extractedSubtotal.toFixed(2)}).`
      );
    }
  }

  for (const item of enrichedItems) {
    if (Array.isArray(item.warnings) && item.warnings.length > 0) {
      hasDiscrepancy = true;
    }
  }

  return {
    calculatedSubtotal,
    calculatedGrandTotal,
    extractedSubtotal,
    extractedGrandTotal,
    discount,
    tax,
    hasDiscrepancy,
    discrepancyAmount,
    warnings,
  };
}

/**
 * Perform AI OCR on Rate List image buffers
 */
export async function parseRateListImages(imageFiles, options = {}) {
  const { shopId = null } = options || {};
  const { parsed, modelUsed } = await callGeminiVision(RATE_LIST_PROMPT, imageFiles);

  const filter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
  if (shopId) filter.shopId = shopId;
  const existingProducts = await Product.find(filter).lean();

  const items = (parsed.items || []).map((item, index) => {
    const rawPrice = Number(item.price) || 0;
    const cleanPrice = Math.round((rawPrice + Number.EPSILON) * 100) / 100;
    const unitType =
      item.unitType === 'weight' || item.unitType === 'piece'
        ? item.unitType
        : ['kg', 'gram', 'liter'].some((u) => (item.unit || '').toLowerCase().includes(u))
          ? 'weight'
          : 'piece';

    const matchRes = matchProductToCatalog(item, existingProducts);
    const matchedProd = matchRes.product;
    const isExisting = matchRes.status === 'matched' && !!matchedProd;
    const currentPrice = isExisting
      ? matchedProd.sellingPrice || matchedProd.pricePerUnit || matchedProd.salePrice || matchedProd.variations?.[0]?.price || 0
      : null;
    const priceChanged = isExisting && cleanPrice > 0 && cleanPrice !== currentPrice;

    return {
      tempId: `ratelist-item-${index}-${Date.now()}`,
      productName: item.productName || `Product #${index + 1}`,
      productNameUrdu: item.productNameUrdu || '',
      variant: item.variant || '',
      unit: item.unit || (unitType === 'weight' ? '1 KG' : '1 Piece'),
      unitType,
      price: cleanPrice,
      category: item.category || matchedProd?.category || 'General Kiryana',
      confidence: item.confidence || 0.9,
      isExisting,
      matchStatus: matchRes.status,
      matchedProductId: isExisting ? matchedProd._id : null,
      matchedDisplayId: isExisting ? matchedProd.productId || null : null,
      matchedProductName: isExisting ? matchedProd.name : null,
      currentPrice,
      priceChanged,
      status: !isExisting ? 'new' : priceChanged ? 'price_update' : 'unchanged',
      needsReview:
        cleanPrice <= 0 ||
        !item.productName ||
        matchRes.status === 'ambiguous' ||
        (item.confidence && item.confidence < 0.7),
    };
  });

  return {
    title: parsed.title || 'Kiryana Rate List',
    effectiveDate: parsed.effectiveDate || new Date().toISOString().split('T')[0],
    scannedAt: new Date().toISOString(),
    modelUsed,
    totalExtracted: items.length,
    newCount: items.filter((it) => it.status === 'new').length,
    updateCount: items.filter((it) => it.status === 'price_update').length,
    unchangedCount: items.filter((it) => it.status === 'unchanged').length,
    items,
  };
}

/**
 * Enrich extracted invoice line items against existing inventory without polluting purchase costs
 * with retail selling prices, preserving ambiguous matches for human review, and validating math.
 */
export function enrichParsedInvoiceItems(rawItems = [], existingProducts = [], options = {}) {
  const { mode = 'purchase' } = options || {};

  return (rawItems || []).map((item, index) => {
    const matchRes = matchProductToCatalog(
      {
        ...item,
        productName: item.normalizedName || item.productName || item.originalText || '',
      },
      existingProducts
    );
    const bestMatch = matchRes.status === 'matched' ? matchRes.product : null;

    const rawQty = item.quantity === null || item.quantity === undefined || item.quantity === '' ? null : Number(item.quantity);
    const isQuantityMissing = rawQty === null || !Number.isFinite(rawQty) || rawQty <= 0;
    const quantity = isQuantityMissing ? 1 : rawQty;

    const rawUnit = String(item.unit || bestMatch?.unit || 'KG').trim();
    const normalizedUnit = normalizeUnitName(rawUnit) || rawUnit;
    const rateListPrice = bestMatch
      ? bestMatch.sellingPrice || bestMatch.pricePerUnit || bestMatch.salePrice || bestMatch.variations?.[0]?.price || 0
      : 0;

    const normalizedName = (item.normalizedName || item.productName || item.originalText || `Item #${index + 1}`).trim();
    const originalText = (item.originalText || item.productName || normalizedName).trim();

    if (mode === 'sale_parchi') {
      let unitPrice = Number(item.unitPrice) || 0;
      let isRateListPriceApplied = false;

      if (unitPrice <= 0 && rateListPrice > 0) {
        unitPrice = rateListPrice;
        isRateListPriceApplied = true;
      }

      const unitType = bestMatch ? getProductUnitType(bestMatch) : null;
      const calculated = calculateLinePrice({
        pricePerUnit: unitPrice > 0 ? unitPrice : rateListPrice,
        quantity,
        unit: normalizedUnit,
        unitType,
        baseUnit: bestMatch?.unit || null,
      });

      const lineTotal =
        Number(item.lineTotal) > 0 && !isRateListPriceApplied
          ? Number(item.lineTotal)
          : calculated.lineTotal;

      return {
        tempId: `item-${index}-${Date.now()}`,
        originalText,
        normalizedName,
        productName: normalizedName,
        productNameUrdu: item.productNameUrdu || '',
        brand: item.brand || bestMatch?.brand || '',
        variant: item.variant || bestMatch?.variant || '',
        packSize: item.packSize || bestMatch?.packSize || '',
        quantity,
        unit: normalizedUnit,
        originalQuantity: quantity,
        originalUnit: rawUnit,
        unitPrice: unitPrice > 0 ? unitPrice : rateListPrice,
        rateListPrice,
        isRateListPriceApplied,
        lineTotal,
        multiplier: 1,
        category: item.category || bestMatch?.category || 'General Kiryana',
        confidence: item.confidence || 0.9,
        fieldConfidence: item.fieldConfidence || {},
        warnings: Array.isArray(item.warnings) ? [...item.warnings] : [],
        alternatives: Array.isArray(item.alternatives) ? item.alternatives : [],
        matchStatus: matchRes.status,
        needsProductSelection: matchRes.status === 'ambiguous',
        candidateMatches: (matchRes.candidates || []).map((c) => ({
          _id: c.product._id,
          productId: c.product.productId,
          name: c.product.name,
          nameUrdu: c.product.nameUrdu || '',
          brand: c.product.brand || '',
          variant: c.product.variant || '',
          packSize: c.product.packSize || '',
          unit: c.product.unit,
          sellingPrice: c.product.sellingPrice || c.product.pricePerUnit || c.product.salePrice || 0,
          currentStock: c.product.currentStock,
          score: c.score,
          reason: c.reason,
        })),
        matchedProductId: bestMatch ? bestMatch._id : null,
        matchedDisplayId: bestMatch ? bestMatch.productId : null,
        matchedProductName: bestMatch ? bestMatch.name : null,
        matchedProductUrdu: bestMatch ? bestMatch.nameUrdu || '' : '',
        matchedProductUnit: bestMatch ? bestMatch.unit : null,
        matchedProductVariations: bestMatch ? bestMatch.variations || [] : [],
        matchedProductStock: bestMatch ? bestMatch.currentStock : null,
        isMatch: !!bestMatch,
        needsReview: !bestMatch || matchRes.status === 'ambiguous' || (item.confidence && item.confidence < 0.75),
      };
    }

    // PURCHASE MODE: Never substitute retail sellingPrice as purchase cost!
    const reconciled = reconcileExtractedTransactionRate({
      quantity,
      unit: normalizedUnit,
      extractedUnitPrice: item.unitPrice,
      extractedLineTotal: item.lineTotal,
    });

    const isPriceUnresolved = reconciled.unitPrice === null || reconciled.unitPrice <= 0;
    const itemWarnings = Array.isArray(item.warnings) ? [...item.warnings] : [];
    if (isQuantityMissing) {
      itemWarnings.push('Quantity was missing or unreadable on the invoice; verify before confirming.');
    }
    if (isPriceUnresolved) {
      itemWarnings.push('Purchase rate was missing or unreadable; enter actual invoice rate.');
    }
    if (
      !isPriceUnresolved &&
      Number(item.lineTotal) > 0 &&
      Math.abs(reconciled.lineTotal - Number(item.lineTotal)) > Math.max(1, Number(item.lineTotal) * 0.02)
    ) {
      itemWarnings.push(
        `Extracted line total (Rs. ${item.lineTotal}) differs from Qty × Rate (Rs. ${reconciled.lineTotal}).`
      );
    }

    const conversion = bestMatch
      ? resolveUnitConversion({
          quantity,
          invoiceUnit: normalizedUnit,
          targetBaseUnit: bestMatch.unit,
          productVariations: bestMatch.variations || [],
        })
      : resolveNewProductConversion({
          quantity,
          invoiceUnit: normalizedUnit,
        });

    const needsConversionConfirmation = !conversion.ok;
    const needsProductSelection = matchRes.status === 'ambiguous';

    return {
      tempId: `item-${index}-${Date.now()}`,
      originalText,
      normalizedName,
      productName: normalizedName,
      productNameUrdu: item.productNameUrdu || '',
      brand: item.brand || bestMatch?.brand || '',
      variant: item.variant || bestMatch?.variant || '',
      packSize: item.packSize || bestMatch?.packSize || '',
      quantity,
      unit: normalizedUnit,
      originalQuantity: quantity,
      originalUnit: rawUnit,
      unitPrice: isPriceUnresolved ? null : reconciled.unitPrice,
      extractedUnitPrice: item.unitPrice ?? null,
      extractedLineTotal: item.lineTotal ?? null,
      lineTotal: reconciled.lineTotal,
      rateListPrice, // Reference only
      isRateListPriceApplied: false,
      isPriceUnresolved,
      isQuantityMissing,
      priceConfirmed: !isPriceUnresolved,
      isDerivedFromLineTotal: reconciled.isDerivedFromLineTotal,
      rateNormalizedFromBaseUnit: reconciled.rateNormalizedFromBaseUnit,
      multiplier: conversion.ok ? conversion.multiplier : null,
      baseUnit: conversion.baseUnit || bestMatch?.unit || '',
      baseQuantity: conversion.ok ? conversion.baseQuantity : null,
      conversionFactor: conversion.ok ? conversion.multiplier : null,
      conversionConfirmed: conversion.ok,
      needsConversionConfirmation,
      conversionMessage: conversion.ok ? '' : conversion.message,
      category: item.category || bestMatch?.category || 'General Kiryana',
      confidence: Number(item.confidence) || 0.9,
      fieldConfidence: item.fieldConfidence || {},
      warnings: itemWarnings,
      alternatives: Array.isArray(item.alternatives) ? item.alternatives : [],
      matchStatus: matchRes.status,
      needsProductSelection,
      candidateMatches: (matchRes.candidates || []).map((c) => ({
        _id: c.product._id,
        productId: c.product.productId,
        name: c.product.name,
        nameUrdu: c.product.nameUrdu || '',
        brand: c.product.brand || '',
        variant: c.product.variant || '',
        packSize: c.product.packSize || '',
        unit: c.product.unit,
        currentStock: c.product.currentStock,
        score: c.score,
        reason: c.reason,
      })),
      matchedProductId: bestMatch ? bestMatch._id : null,
      matchedDisplayId: bestMatch ? bestMatch.productId : null,
      matchedProductName: bestMatch ? bestMatch.name : null,
      matchedProductUnit: bestMatch ? bestMatch.unit : null,
      matchedProductVariations: bestMatch ? bestMatch.variations || [] : [],
      matchedProductStock: bestMatch ? bestMatch.currentStock : null,
      isMatch: !!bestMatch,
      needsReview:
        !bestMatch ||
        needsProductSelection ||
        isPriceUnresolved ||
        isQuantityMissing ||
        needsConversionConfirmation ||
        itemWarnings.length > 0 ||
        (item.confidence && item.confidence < 0.75),
    };
  });
}

/**
 * Perform AI OCR on receipt/invoice image/PDF buffers
 * @param {Array<{buffer: Buffer, mimeType: string}>} imageFiles
 * @param {{ mode?: 'purchase' | 'sale_parchi', shopId?: string | null }} [options]
 * @returns {Promise<Object>}
 */
export async function parseInvoiceImages(imageFiles, options = {}) {
  const { mode = 'purchase', shopId = null } = options || {};

  const filter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
  if (shopId) filter.shopId = shopId;
  const existingProducts = await Product.find(filter).lean();

  const digest = buildCatalogDigest(existingProducts, { includePrice: mode === 'sale_parchi' });
  const prompt = buildInvoicePrompt(digest, { mode });
  const { parsed: parsedInvoice, modelUsed } = await callGeminiVision(prompt, imageFiles);

  const enrichedItems = enrichParsedInvoiceItems(parsedInvoice.items || [], existingProducts, { mode });
  const validation = validateExtractedInvoiceMath(parsedInvoice, enrichedItems);

  return {
    supplierName: parsedInvoice.supplierName || 'General Supplier',
    invoiceNumber: parsedInvoice.invoiceNumber || `INV-${Date.now().toString().slice(-6)}`,
    invoiceDate: parsedInvoice.invoiceDate || new Date().toISOString().split('T')[0],
    language: parsedInvoice.language || 'mixed',
    documentType: parsedInvoice.documentType || 'invoice',
    modelUsed,
    subtotal: validation.calculatedSubtotal,
    discount: validation.discount,
    tax: validation.tax,
    grandTotal: validation.calculatedGrandTotal,
    extractedSubtotal: validation.extractedSubtotal,
    extractedGrandTotal: validation.extractedGrandTotal,
    validation,
    notes: parsedInvoice.notes || '',
    items: enrichedItems,
  };
}
