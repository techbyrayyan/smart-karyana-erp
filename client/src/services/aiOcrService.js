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

  const defaultFallbacks = [
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-flash-latest',
    'gemini-2.5-flash',
  ];
  const list = [
    ...(configuredModel ? [configuredModel] : []),
    ...envFallbacks,
    ...defaultFallbacks,
  ];
  return list.filter((v, i, a) => Boolean(v) && a.indexOf(v) === i);
}

const CATALOG_DIGEST_PROJECTION =
  '_id productId name nameUrdu brand variant packSize unit unitType sellingPrice pricePerUnit salePrice variations currentStock category';

function isModelCachedUnavailable(model) {
  const cached = MODEL_AVAILABILITY_CACHE.get(model);
  return Boolean(cached && cached.available === false && Date.now() - cached.checkedAt < MODEL_CACHE_TTL_MS);
}

function buildCatalogDigest(existingProducts = [], { includePrice = false } = {}) {
  if (!Array.isArray(existingProducts) || existingProducts.length === 0) return '';
  const sample = existingProducts
    .filter((p) => p && !p.isArchived && !p.isMerged)
    .slice(0, 160)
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
Most local Kiryana slips are written FAST in messy cursive Urdu handwriting (Nastaliq / Shikasta / کچی لکھائی) on ruled/lined notebook paper (کاپی / رجسٹر) where dots (نقطے) may be missing, joined, abbreviated, or faint, OR in mixed Urdu + Roman Urdu + English.

HOW TO READ MESSY HANDWRITTEN URDU PARCHIS ACCURATELY:
1. Ignore blue/red horizontal notebook margin lines; read strictly line by line top-to-bottom without skipping faint ink lines or merging two lines together.
2. Recognize common sloppy/fast Kiryana Urdu word shapes (even with missing dots or hurried strokes):
   - چاول / چال / سادہ چاول / باسمتی چاول / ٹوٹا چاول -> Chawal / Rice (e.g. "چاول 2 کلو" = Chawal 2 KG)
   - آٹا / آتا / اتا / گندم -> Atta / Wheat Flour (e.g. "آٹا 2 کلو" = Atta 2 KG)
   - گھی / کھی / بناسپتی گھی -> Ghee / Banaspati
   - صوفی آئل / تیل / کوکنگ آئل / آئل -> Sufi Oil / Cooking Oil (e.g. "1 لیٹر صوفی آئل" = Sufi Oil 1 Liter)
   - چینی / حینی -> Cheeni / Sugar | شکر -> Shakkar / Brown Sugar (NEVER merge Cheeni and Shakkar)
   - ٹپال دانی دار / چائے / پتی / لپٹن -> Tapal Danedar Tea / Patti
   - دال چنا / چنے کی دال -> Daal Chana | دال مسور -> Daal Masoor | دال مونگ / دھلی مونگ -> Daal Moong | دال ماش -> Daal Mash
   - سفید چنے -> Safaid Chanay | کالے چنے -> Kalay Chanay | دال لوبیا / لوبیا -> Daal Lobia
   - ثابت گرم مصالحہ / گرم مصالحہ -> Sabit Garam Masala | کالی مرچیں -> Kali Mirchain | ثابت مرچیں / لال مرچ -> Lal Mirch / Sabit Mirch
   - سویا ساس -> Soy Sauce | چلی ساس -> Chilli Sauce | نمک -> Namak | میکرونی -> Macaroni
   - پیاز / لہسن / ادرک / ہلدی / دھنیا / زیرہ / بیسن / سوجی / میدہ / انڈے / دودھ / ماچس / بسکٹ / سرف / شیمپو
   - صابن / لکس / ڈٹول / لائف بوائے -> Sabun / Soap (keep brand: Lux Sabun, Dettol Sabun, Lifebuoy Sabun)
3. Convert ALL Urdu numerals, fractions, & handwritten unit abbreviations accurately:
   - Urdu digits: ۰=0, ۱=1, ۲=2, ۳=3, ۴=4, ۵=5, ۶=6, ۷=7, ۸=8, ۹=9, ٫=.
   - Spoken words: ایک = 1, دو = 2, تین = 3, چار = 4, پانچ = 5, چھ = 6, سات = 7, آٹھ = 8, نو = 9, دس = 10, بارہ = 12.
   - Fractions & halves (look closely at cursive fractions before "ک" or "کلو" or "پاؤ"):
     * ۱/۲ کلو / ½ کلو / ½ ک / آدھا کلو / ادھا کلو -> quantity: 0.5, unit: "KG"
     * ۱/۴ کلو / ¼ کلو / پاؤ / پاو / ایک پاؤ -> quantity: 1, unit: "Pao" (250g)
     * ۱/۲ پاؤ / ½ پاؤ / آدھا پاؤ -> quantity: 1, unit: "Half Pao" (125g)
     * ۳ پاؤ / تین پاؤ / ۳/۴ کلو / ¾ کلو -> quantity: 1, unit: "Three Pao" (750g)
     * ڈیڑھ کلو -> quantity: 1.5, unit: "KG" | سوا کلو -> quantity: 1.25, unit: "KG" | ڈھائی / اڑھائی کلو -> quantity: 2.5, unit: "KG"
     * آدھا درجن / ½ درجن -> quantity: 1, unit: "Half Dozen" (6 pieces)
   - Units (Urdu + handwritten shorthand + English):
     * کلو / کل / ک (curved kaf stroke) / کلوگرام -> KG
     * گرام / گ -> Gram | ملی گرام -> MG
     * پاؤ / پاو -> Pao | آدھا پاؤ -> Half Pao | تین پاؤ -> Three Pao
     * من -> Maund | لیٹر / لٹر / لتڑ -> Liter | ملی لیٹر -> ML
     * عدد / پیس / دانہ / بوتل -> Piece | پیکٹ / پکٹ / پیک -> Packet
     * درجن -> Dozen | آدھا درجن -> Half Dozen | بوری -> Bori | پیٹی / کارٹن -> Peti | ڈبہ -> Box
   - RUPEE-AMOUNT ORDERS (VERY COMMON IN PAKISTANI KIRYANA):
     When a line specifies a currency amount instead of a weight/count—e.g. "150 ثابت گرم مصالحہ", "200 روپے کالی مرچیں", "100 روپے ثابت مرچیں", "100 کا زیرہ", "50 روپے ہلدی":
     Set "isAmountOrder": true, "requestedAmount": 150, "quantity": 1, "unit": "Rs. Amount", "unitPrice": 150, "lineTotal": 150.
     NEVER treat "150" in "150 ثابت گرم مصالحہ" as 150 KG or 150 Pieces!
   - Only output "Dozen" when "درجن", "doz", "dz", or "dozen" is ACTUALLY written on the slip.
   - If customer wrote ONLY an item + Urdu count word with NO unit word like "ایک نمک" or "ایک سویا ساس" or "گھی ایک", use the Shop Inventory Catalog below or default to "Packet" / "Piece". If weight staples (چاول، آٹا، چینی، شکر، دال) have no clear unit after a count like 2/3, default to "KG".

FEW-SHOT EXAMPLES OF MESSY HANDWRITTEN URDU LINES:
- "1 لیٹر صوفی آئل" -> lineNumber: 1, rawUrduTranscript: "1 لیٹر صوفی آئل", isLineReadable: true, normalizedName: "Sufi Cooking Oil", productNameUrdu: "صوفی آئل", quantity: 1, unit: "Liter", isAmountOrder: false, unitPrice: null
- "1/2 کلو ٹپال دانی دار" -> lineNumber: 4, rawUrduTranscript: "1/2 کلو ٹپال دانی دار", isLineReadable: true, normalizedName: "Tapal Danedar", productNameUrdu: "ٹپال دانی دار", quantity: 0.5, unit: "KG", isAmountOrder: false, unitPrice: null
- "1/2 پاؤ کالی مرچ" -> lineNumber: 6, rawUrduTranscript: "1/2 پاؤ کالی مرچ", isLineReadable: true, normalizedName: "Kali Mirch", productNameUrdu: "کالی مرچ", quantity: 1, unit: "Half Pao", isAmountOrder: false, unitPrice: null
- "150 ثابت گرم مصالحہ" -> lineNumber: 11, rawUrduTranscript: "150 ثابت گرم مصالحہ", isLineReadable: true, normalizedName: "Sabit Garam Masala", productNameUrdu: "ثابت گرم مصالحہ", quantity: 1, unit: "Rs. Amount", isAmountOrder: true, requestedAmount: 150, unitPrice: 150, lineTotal: 150
- "200 روپے کالی مرچیں" -> lineNumber: 12, rawUrduTranscript: "200 روپے کالی مرچیں", isLineReadable: true, normalizedName: "Kali Mirchain", productNameUrdu: "کالی مرچیں", quantity: 1, unit: "Rs. Amount", isAmountOrder: true, requestedAmount: 200, unitPrice: 200, lineTotal: 200
- "2 درجن انڈے" -> lineNumber: 13, rawUrduTranscript: "2 درجن انڈے", isLineReadable: true, normalizedName: "Anda", productNameUrdu: "انڈے", quantity: 2, unit: "Dozen", isAmountOrder: false, unitPrice: null
- [An illegible / smudged / clipped handwritten line #7] -> lineNumber: 7, rawUrduTranscript: "", isLineReadable: false, unreadableReason: "Handwriting is too faint/smudged to read reliably", normalizedName: null, productName: null, productNameUrdu: null, quantity: null, unit: null, unitPrice: null, lineTotal: null, confidence: 0.15

ZERO-HALLUCINATION & BLANK-SLOT GROUNDING RULES (CRITICAL):
1. Step 1 (Visual Grounding): On every visible handwritten line top-to-bottom, FIRST write what ink characters actually exist into "rawUrduTranscript" and assign sequential "lineNumber" (1, 2, 3...).
2. NEVER guess, hallucinate, or substitute unrelated English words (like "Masks", "Apple", "Fumas", etc.) when a line is illegible, smudged, clipped, or ambiguous!
3. If a handwritten row is unreadable or you are less than confident what product is written on that row:
   - You MUST still emit a slot in "items" at its exact "lineNumber" with "isLineReadable": false, "unreadableReason": "<brief reason>", "normalizedName": null, "productName": null, "productNameUrdu": null, "unitPrice": null, "lineTotal": null, "confidence": 0.15!
   - NEVER omit the row and NEVER invent fake products or fake prices to fill the row!
4. NEVER invent or fabricate numbers or prices! ${isSaleParchi ? 'Customer parchis rarely show prices—set unitPrice and lineTotal to null unless a price OR rupee amount order ("150 ثابت گرم مصالحہ" / "200 روپے کالی مرچیں") is explicitly written on the slip (system looks up live Shop Rate List prices).' : 'If a purchase rate, quantity, or name is unreadable/missing, set that numeric field to null (NEVER guess selling price as purchase price), lower fieldConfidence (< 0.6), and explain in "warnings".'}
5. When a handwritten item clearly corresponds to an item in the Shop Inventory Catalog below, match it while keeping distinct variants separate (NEVER merge "دال چنا" with "دال مسور", or "شکر" with "چینی", or "سفید چنے" with "کالے چنے").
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
      "lineNumber": 1,
      "rawUrduTranscript": "Exact visible handwritten/printed words on this line",
      "isLineReadable": true,
      "unreadableReason": null,
      "originalText": "Raw line text as written on the invoice/parchi",
      "normalizedName": "Clean normalized English/Roman name or null if unreadable",
      "productName": "Same as normalizedName or null if unreadable",
      "productNameUrdu": "Urdu script name (e.g. چاول, آٹا, گھی, دال چنا) or null if unreadable",
      "brand": "Brand name if visible, else empty string",
      "variant": "Variant if visible (e.g. Tota, Super, Chana, Masoor), else empty string",
      "packSize": "Pack size if printed (e.g. 100g, 190g, 1L), else empty string",
      "isAmountOrder": false,
      "requestedAmount": null,
      "quantity": 1,
      "unit": "KG | Gram | MG | Half Pao | Pao | Half KG | Three Pao | Maund | Liter | ML | Piece | Packet | Half Dozen | Dozen | Bori | Peti | Box | Rs. Amount",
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
 * Common helper to invoke configured Google Gemini Vision models quickly without pre-flight roundtrips.
 */
async function callGeminiVision(promptText, imageFiles, { thinkingBudget = 256, mediaResolution = 'MEDIA_RESOLUTION_HIGH' } = {}) {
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

  const baseGenerationConfig = {
    response_mime_type: 'application/json',
    temperature: 0,
    maxOutputTokens: 8192,
  };

  let data = null;
  let usedModel = null;
  let lastError = null;
  const customApiUrl = (process.env.AI_OCR_API_URL || '').trim();

  for (let i = 0; i < candidateModels.length; i++) {
    const model = candidateModels[i];
    if (!customApiUrl && isModelCachedUnavailable(model)) {
      lastError = new Error(`Configured AI OCR model "${model}" is not available.`);
      continue;
    }

    try {
      const controller = new AbortController();
      const timeoutMs = i === 0 ? 28000 : 18000;
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      const baseEndpoint =
        i === 0 && customApiUrl
          ? customApiUrl
          : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const separator = baseEndpoint.includes('?') ? '&' : '?';
      const apiUrl = `${baseEndpoint}${separator}key=${apiKey}`;

      const supportsHighRes = /^gemini-(2\.5|3\.)/i.test(model);
      const isFlash25 = /^gemini-2\.5-flash/i.test(model);
      const advancedConfig = { ...baseGenerationConfig };
      if (supportsHighRes) {
        if (mediaResolution) advancedConfig.mediaResolution = mediaResolution;
        if (isFlash25 && Number.isFinite(thinkingBudget)) {
          advancedConfig.thinkingConfig = { thinkingBudget };
        }
      }

      const primaryPayload = {
        contents: [{ parts }],
        generationConfig: supportsHighRes ? advancedConfig : baseGenerationConfig,
      };

      let response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(primaryPayload),
        signal: controller.signal,
      });

      // Fallback cleanly if endpoint/model rejects mediaResolution or thinkingConfig
      if (!response.ok && response.status === 400 && supportsHighRes) {
        await response.text();
        response = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts }], generationConfig: baseGenerationConfig }),
          signal: controller.signal,
        });
      }
      clearTimeout(timeoutId);

      if (response.ok) {
        const json = await response.json();
        if (json?.candidates?.[0]?.content?.parts?.[0]?.text) {
          MODEL_AVAILABILITY_CACHE.set(model, { available: true, checkedAt: Date.now() });
          data = json;
          usedModel = model;
          break;
        }
      } else {
        const errStatus = response.status;
        await response.text(); // drain body without leaking raw upstream errors/keys
        if (errStatus === 404) {
          MODEL_AVAILABILITY_CACHE.set(model, { available: false, checkedAt: Date.now() });
        }
        if (!lastError || errStatus !== 404) {
          lastError = new Error(`AI OCR provider returned status ${errStatus} for model "${model}".`);
        }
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
  const filter = { isArchived: { $ne: true }, isMerged: { $ne: true } };
  if (shopId) filter.shopId = shopId;

  const [{ parsed, modelUsed }, existingProducts] = await Promise.all([
    callGeminiVision(RATE_LIST_PROMPT, imageFiles, {
      thinkingBudget: 0,
      mediaResolution: 'MEDIA_RESOLUTION_HIGH',
    }),
    Product.find(filter).select(CATALOG_DIGEST_PROJECTION).lean(),
  ]);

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
    const lineIndex = Number(item.lineNumber) > 0 ? Number(item.lineNumber) : index + 1;
    const rawQty =
      item.quantity === null || item.quantity === undefined || item.quantity === ''
        ? null
        : Number(item.quantity);
    const isQuantityMissing = rawQty === null || !Number.isFinite(rawQty) || rawQty <= 0;

    const cleanField = (val) => {
      if (val === null || val === undefined) return '';
      const str = String(val).trim();
      return /^(null|none|n\/a|\?|\.+|unreadable|unclear)$/i.test(str) ? '' : str;
    };

    const candidateNormName = cleanField(item.normalizedName);
    const candidateProdName = cleanField(item.productName);
    const candidateUrdu = cleanField(item.productNameUrdu);
    const candidateTranscript = cleanField(item.rawUrduTranscript || item.originalText);

    const isExplicitlyUnreadable =
      item.isLineReadable === false ||
      item.isUnreadable === true ||
      (!candidateNormName && !candidateProdName && !candidateUrdu && !candidateTranscript);

    if (isExplicitlyUnreadable) {
      const unreadableRawUnit = cleanField(item.unit);
      const unreadableUnit = unreadableRawUnit ? normalizeUnitName(unreadableRawUnit) || unreadableRawUnit : '';
      return {
        tempId: `item-${index}-${Date.now()}`,
        lineIndex,
        isUnreadable: true,
        unreadableReason:
          item.unreadableReason ||
          `Line #${lineIndex} handwriting could not be read reliably — please fill or select manually.`,
        originalText: candidateTranscript,
        rawUrduTranscript: candidateTranscript,
        normalizedName: '',
        productName: '',
        productNameUrdu: candidateUrdu || '',
        brand: '',
        variant: '',
        packSize: '',
        isAmountOrder: Boolean(item.isAmountOrder),
        requestedAmount: Number(item.requestedAmount) > 0 ? Number(item.requestedAmount) : null,
        quantity: isQuantityMissing ? 1 : rawQty,
        unit: unreadableUnit,
        originalQuantity: isQuantityMissing ? 1 : rawQty,
        originalUnit: unreadableRawUnit,
        unitPrice: 0,
        rateListPrice: 0,
        isRateListPriceApplied: false,
        lineTotal: 0,
        multiplier: 1,
        rateUnit: unreadableUnit || 'Piece',
        perPieceRate: null,
        totalPieces: null,
        formulaText: '',
        category: 'General Kiryana',
        confidence: Number(item.confidence) || 0.15,
        fieldConfidence: item.fieldConfidence || {
          name: 0.1,
          quantity: 0.2,
          unit: 0.2,
          unitPrice: 0,
          lineTotal: 0,
        },
        warnings: [
          `Line #${lineIndex} سمجھ نہیں آیا / Unclear — empty slot kept at line #${lineIndex} without guessing.`,
        ],
        alternatives: Array.isArray(item.alternatives) ? item.alternatives : [],
        matchStatus: 'unreadable',
        needsProductSelection: false,
        candidateMatches: [],
        matchedProductId: null,
        matchedDisplayId: null,
        matchedProductName: null,
        matchedProductUrdu: '',
        matchedProductUnit: null,
        matchedProductVariations: [],
        matchedProductStock: null,
        isMatch: false,
        needsReview: true,
      };
    }

    const lookupName = candidateNormName || candidateProdName || candidateUrdu || candidateTranscript;
    const matchRes = matchProductToCatalog(
      {
        ...item,
        productName: lookupName,
      },
      existingProducts
    );
    const bestMatch = matchRes.status === 'matched' ? matchRes.product : null;

    let quantity = isQuantityMissing ? 1 : rawQty;
    const rawUnit = cleanField(item.unit) || bestMatch?.unit || 'KG';
    let normalizedUnit = normalizeUnitName(rawUnit) || rawUnit;
    const isAmountOrder = Boolean(item.isAmountOrder) || normalizedUnit === 'Rs. Amount';
    if (isAmountOrder) {
      normalizedUnit = 'Rs. Amount';
    }

    const rateListPrice = bestMatch
      ? bestMatch.sellingPrice || bestMatch.pricePerUnit || bestMatch.salePrice || bestMatch.variations?.[0]?.price || 0
      : 0;

    const normalizedName = (candidateNormName || candidateProdName || candidateTranscript || `Item #${lineIndex}`).trim();
    const originalText = (candidateTranscript || normalizedName).trim();

    if (mode === 'sale_parchi') {
      let unitPrice = Number(item.unitPrice) || 0;
      let isRateListPriceApplied = false;

      if (isAmountOrder) {
        const parsedAmount =
          Number(item.requestedAmount) > 0
            ? Number(item.requestedAmount)
            : unitPrice > 0
              ? unitPrice
              : Number(item.lineTotal) > 0
                ? Number(item.lineTotal)
                : rawQty > 1
                  ? rawQty
                  : 0;
        if (parsedAmount > 0) {
          unitPrice = parsedAmount;
          quantity = 1;
        }
      } else if (unitPrice <= 0 && rateListPrice > 0) {
        unitPrice = rateListPrice;
        isRateListPriceApplied = true;
      }

      const effectiveUnitPrice = unitPrice > 0 ? unitPrice : 0;
      const unitType = bestMatch ? getProductUnitType(bestMatch) : null;
      const normalizedMatchedUnit = bestMatch?.unit
        ? normalizeUnitName(bestMatch.unit) || bestMatch.unit
        : null;
      const effectiveRateUnit =
        item.rateUnit
          ? normalizeUnitName(item.rateUnit) || item.rateUnit
          : normalizedMatchedUnit ||
            (['Dozen', 'Half Dozen', 'Piece'].includes(normalizedUnit) ? normalizedUnit : null);

      const calculated = calculateLinePrice({
        pricePerUnit: effectiveUnitPrice,
        quantity,
        unit: normalizedUnit,
        unitType,
        baseUnit: normalizedMatchedUnit,
        rateUnit: effectiveRateUnit,
      });

      // Never accept an ungrounded AI lineTotal when no unitPrice exists!
      const lineTotal = effectiveUnitPrice > 0 ? calculated.lineTotal : 0;

      return {
        tempId: `item-${index}-${Date.now()}`,
        lineIndex,
        isUnreadable: false,
        unreadableReason: null,
        originalText,
        rawUrduTranscript: candidateTranscript,
        normalizedName,
        productName: normalizedName,
        productNameUrdu: candidateUrdu || bestMatch?.nameUrdu || '',
        brand: item.brand || bestMatch?.brand || '',
        variant: item.variant || bestMatch?.variant || '',
        packSize: item.packSize || bestMatch?.packSize || '',
        isAmountOrder,
        requestedAmount: isAmountOrder ? effectiveUnitPrice : null,
        quantity,
        unit: normalizedUnit,
        originalQuantity: quantity,
        originalUnit: rawUnit,
        unitPrice: effectiveUnitPrice,
        rateListPrice,
        isRateListPriceApplied,
        lineTotal,
        multiplier: 1,
        rateUnit: calculated.rateUnit || effectiveRateUnit || normalizedUnit,
        perPieceRate: calculated.perPieceRate ?? null,
        totalPieces: calculated.totalPieces ?? null,
        formulaText: effectiveUnitPrice > 0 ? calculated.formulaText : '',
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
        needsReview:
          (!bestMatch && !isAmountOrder) ||
          matchRes.status === 'ambiguous' ||
          effectiveUnitPrice <= 0 ||
          (item.confidence && item.confidence < 0.75),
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
  const existingProducts = await Product.find(filter).select(CATALOG_DIGEST_PROJECTION).lean();

  const digest = buildCatalogDigest(existingProducts, { includePrice: mode === 'sale_parchi' });
  const prompt = buildInvoicePrompt(digest, { mode });
  const { parsed: parsedInvoice, modelUsed } = await callGeminiVision(prompt, imageFiles, {
    thinkingBudget: mode === 'sale_parchi' ? 256 : 512,
    mediaResolution: 'MEDIA_RESOLUTION_HIGH',
  });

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
