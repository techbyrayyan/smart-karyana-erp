/**
 * Centralized Kiryana Unit Conversion & Transaction Pricing Utility
 *
 * Design principles:
 * 1. Never assume a universal weight or count for variable containers (Bori, Peti, Box, Carton).
 * 2. Never silently convert unknown or cross-dimension units.
 * 3. Preserve original invoice transaction quantity and unit alongside base-unit stock quantities.
 * 4. Compute line totals from actual transaction quantity and transaction unit rate.
 */

const UNIT_ALIASES = {
  // Weight
  kg: 'KG',
  kgs: 'KG',
  kilo: 'KG',
  kilos: 'KG',
  kilogram: 'KG',
  kilograms: 'KG',
  'کلو': 'KG',
  'کلوگرام': 'KG',
  'کلوجرام': 'KG',

  g: 'Gram',
  gm: 'Gram',
  gms: 'Gram',
  gram: 'Gram',
  grams: 'Gram',
  'گرام': 'Gram',

  mg: 'MG',
  mgs: 'MG',
  milligram: 'MG',
  milligrams: 'MG',
  'ملی گرام': 'MG',

  pao: 'Pao',
  paao: 'Pao',
  pav: 'Pao',
  'پاؤ': 'Pao',
  'پاو': 'Pao',
  '1/4 kg': 'Pao',
  '1/4 kilo': 'Pao',
  '250g': 'Pao',
  '250 g': 'Pao',
  '250 gram': 'Pao',

  'half pao': 'Half Pao',
  'half-pao': 'Half Pao',
  '1/2 pao': 'Half Pao',
  '1/2 paao': 'Half Pao',
  '1/2 pav': 'Half Pao',
  'adha pao': 'Half Pao',
  'aadha pao': 'Half Pao',
  'adha paao': 'Half Pao',
  'aadha paao': 'Half Pao',
  '125g': 'Half Pao',
  '125 g': 'Half Pao',
  '125 gram': 'Half Pao',
  'آدھا پاؤ': 'Half Pao',
  'آدھا پاو': 'Half Pao',
  '1/2 پاؤ': 'Half Pao',
  '1/2 پاو': 'Half Pao',

  'three pao': 'Three Pao',
  '3 pao': 'Three Pao',
  '3 paao': 'Three Pao',
  '3 pav': 'Three Pao',
  'teen pao': 'Three Pao',
  '3/4 kg': 'Three Pao',
  '3/4 kilo': 'Three Pao',
  '750g': 'Three Pao',
  '750 g': 'Three Pao',
  '750 gram': 'Three Pao',
  'تین پاؤ': 'Three Pao',
  'تین پاو': 'Three Pao',
  '3 پاؤ': 'Three Pao',
  '3 پاو': 'Three Pao',
  '3/4 کلو': 'Three Pao',

  'half kg': 'Half KG',
  'half kilo': 'Half KG',
  'half-kg': 'Half KG',
  '1/2 kg': 'Half KG',
  '1/2 kilo': 'Half KG',
  'adha kilo': 'Half KG',
  'aadha kilo': 'Half KG',
  '500g': 'Half KG',
  '500 g': 'Half KG',
  '500 gram': 'Half KG',
  'آدھا کلو': 'Half KG',
  '1/2 کلو': 'Half KG',

  maund: 'Maund',
  maunds: 'Maund',
  mann: 'Maund',
  man: 'Maund',
  md: 'Maund',
  'من': 'Maund',

  // Volume
  l: 'Liter',
  ltr: 'Liter',
  ltrs: 'Liter',
  liter: 'Liter',
  liters: 'Liter',
  litre: 'Liter',
  litres: 'Liter',
  'لیٹر': 'Liter',

  ml: 'ML',
  milliliter: 'ML',
  milliliters: 'ML',
  millilitre: 'ML',
  millilitres: 'ML',
  'ملی لیٹر': 'ML',

  // Count / Piece
  pc: 'Piece',
  pcs: 'Piece',
  piece: 'Piece',
  pieces: 'Piece',
  unit: 'Piece',
  units: 'Piece',
  'عدد': 'Piece',
  'پیس': 'Piece',
  'دانہ': 'Piece',

  pkt: 'Packet',
  pkts: 'Packet',
  pack: 'Packet',
  packs: 'Packet',
  packet: 'Packet',
  packets: 'Packet',
  'پیکٹ': 'Packet',

  dz: 'Dozen',
  doz: 'Dozen',
  dozen: 'Dozen',
  dozens: 'Dozen',
  'درجن': 'Dozen',
  'half dozen': 'Half Dozen',
  'half-dozen': 'Half Dozen',
  '1/2 dozen': 'Half Dozen',
  'adha dozen': 'Half Dozen',
  'aadha dozen': 'Half Dozen',
  'آدھا درجن': 'Half Dozen',
  '1/2 درجن': 'Half Dozen',
  rs: 'Rs. Amount',
  rupee: 'Rs. Amount',
  rupees: 'Rs. Amount',
  pkr: 'Rs. Amount',
  amount: 'Rs. Amount',
  'rs amount': 'Rs. Amount',
  'rs. amount': 'Rs. Amount',
  'روپے': 'Rs. Amount',
  'روپیہ': 'Rs. Amount',

  // Variable Containers (NO universal factor assumed!)
  bori: 'Bori',
  boris: 'Bori',
  sack: 'Bori',
  sacks: 'Bori',
  bag: 'Bori',
  bags: 'Bori',
  'بوری': 'Bori',

  peti: 'Peti',
  petis: 'Peti',
  carton: 'Peti',
  cartons: 'Peti',
  case: 'Peti',
  cases: 'Peti',
  crate: 'Peti',
  crates: 'Peti',
  'پیٹی': 'Peti',
  'کارٹن': 'Peti',

  box: 'Box',
  boxes: 'Box',
  'ڈبہ': 'Box',
};

// Fixed deterministic conversion tables within same physical dimension
const MASS_TO_GRAMS = {
  KG: 1000,
  Gram: 1,
  MG: 0.001,
  'Half Pao': 125,
  Pao: 250,
  'Half KG': 500,
  'Three Pao': 750,
  Maund: 40000, // Standard Pakistani mandi maund = 40 KG (overridable by product variation)
};

const VOLUME_TO_ML = {
  Liter: 1000,
  ML: 1,
};

const COUNT_TO_PIECES = {
  Piece: 1,
  'Half Dozen': 6,
  Dozen: 12,
};

const VARIABLE_UNITS = new Set(['Bori', 'Peti', 'Box']);

export const SUPPORTED_PURCHASE_UNITS = [
  'KG',
  'Gram',
  'MG',
  'Pao',
  'Half KG',
  'Maund',
  'Liter',
  'ML',
  'Piece',
  'Packet',
  'Dozen',
  'Bori',
  'Peti',
  'Box',
];

export function roundAmount(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(((Number(value) || 0) + Number.EPSILON) * factor) / factor;
}

export function roundQuantity(value, decimals = 6) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = 10 ** decimals;
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

/**
 * Normalize raw unit text (e.g. "1 KG", "gm", "bori", "کلو") to canonical unit name.
 * Strips leading "1 " rate-list prefixes like "1 KG" -> "KG", "1 Piece" -> "Piece"
 * while preserving "Half KG" or "500g".
 */
export function normalizeUnitName(rawUnit) {
  if (!rawUnit || typeof rawUnit !== 'string') return '';
  let cleaned = rawUnit.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';

  const lowerDirect = cleaned.toLowerCase();
  if (UNIT_ALIASES[lowerDirect]) {
    return UNIT_ALIASES[lowerDirect];
  }

  // Strip "1 " prefix commonly produced by Rate List ("1 KG", "1 Piece", "1 Packet")
  const strippedOne = lowerDirect.replace(/^1\s+/, '');
  if (UNIT_ALIASES[strippedOne]) {
    return UNIT_ALIASES[strippedOne];
  }

  return cleaned;
}

export function isVariableUnit(unit) {
  const norm = normalizeUnitName(unit);
  return VARIABLE_UNITS.has(norm);
}

export function getUnitDimension(unit) {
  const norm = normalizeUnitName(unit);
  if (MASS_TO_GRAMS[norm] !== undefined) return 'mass';
  if (VOLUME_TO_ML[norm] !== undefined) return 'volume';
  if (COUNT_TO_PIECES[norm] !== undefined) return 'count';
  if (norm === 'Packet') return 'packet';
  if (norm === 'Rs. Amount') return 'amount';
  if (VARIABLE_UNITS.has(norm)) return 'variable';
  return 'unknown';
}

/**
 * Infer Product.unitType ('weight' | 'piece') from unit string.
 */
export function inferUnitType(unit, fallback = 'piece') {
  const dim = getUnitDimension(unit);
  if (dim === 'mass' || dim === 'volume') return 'weight';
  if (dim === 'count' || dim === 'packet') return 'piece';
  return fallback;
}

/**
 * Find a matching product-configured variation for the invoice unit.
 */
export function findConfiguredVariationFactor(invoiceUnit, productVariations = []) {
  if (!Array.isArray(productVariations) || productVariations.length === 0) return null;
  const normInvoice = normalizeUnitName(invoiceUnit);
  if (!normInvoice) return null;

  for (const variation of productVariations) {
    if (!variation || variation.isActive === false) continue;
    const varUnit = normalizeUnitName(variation.unit || '');
    const varName = normalizeUnitName(variation.name || '');
    const mult = Number(variation.multiplier);
    if (!Number.isFinite(mult) || mult <= 0) continue;

    if (varUnit && varUnit.toLowerCase() === normInvoice.toLowerCase()) {
      return { multiplier: mult, variation };
    }
    if (varName && varName.toLowerCase() === normInvoice.toLowerCase()) {
      return { multiplier: mult, variation };
    }
  }

  return null;
}

/**
 * Resolve conversion from invoice transaction unit -> product's base stock unit.
 *
 * Returns:
 * - On success: { ok: true, requiresConfirmation: false, originalQuantity, originalUnit, normalizedUnit, baseUnit, multiplier, baseQuantity, source }
 * - When confirmation required: { ok: false, requiresConfirmation: true, reason, message, originalQuantity, originalUnit, normalizedUnit, baseUnit, multiplier: null, baseQuantity: null }
 */
export function resolveUnitConversion({
  quantity,
  invoiceUnit,
  targetBaseUnit,
  productVariations = [],
  conversionFactor = null,
  multiplier: explicitMultiplier = null,
  conversionConfirmed = false,
}) {
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty < 0) {
    return {
      ok: false,
      requiresConfirmation: true,
      reason: 'INVALID_QUANTITY',
      message: 'Quantity must be a valid non-negative number.',
      originalQuantity: quantity,
      originalUnit: invoiceUnit || '',
      normalizedUnit: normalizeUnitName(invoiceUnit),
      baseUnit: normalizeUnitName(targetBaseUnit) || targetBaseUnit || '',
      multiplier: null,
      baseQuantity: null,
    };
  }

  const normFrom = normalizeUnitName(invoiceUnit);
  const normTo = normalizeUnitName(targetBaseUnit);

  if (!normFrom) {
    return {
      ok: false,
      requiresConfirmation: true,
      reason: 'MISSING_INVOICE_UNIT',
      message: 'Invoice unit is missing and requires manual confirmation.',
      originalQuantity: qty,
      originalUnit: invoiceUnit || '',
      normalizedUnit: '',
      baseUnit: normTo || targetBaseUnit || '',
      multiplier: null,
      baseQuantity: null,
    };
  }

  if (!normTo) {
    return {
      ok: false,
      requiresConfirmation: true,
      reason: 'MISSING_BASE_UNIT',
      message: `Target product base unit is missing for "${normFrom}".`,
      originalQuantity: qty,
      originalUnit: invoiceUnit,
      normalizedUnit: normFrom,
      baseUnit: '',
      multiplier: null,
      baseQuantity: null,
    };
  }

  // 1. Explicit user-confirmed conversion factor (takes highest priority when explicitly confirmed)
  const parsedFactor =
    conversionFactor !== null && conversionFactor !== undefined && conversionFactor !== ''
      ? Number(conversionFactor)
      : conversionConfirmed && explicitMultiplier !== null && explicitMultiplier !== undefined
        ? Number(explicitMultiplier)
        : null;

  if (parsedFactor !== null && Number.isFinite(parsedFactor) && parsedFactor > 0 && (conversionConfirmed || conversionFactor > 0)) {
    return {
      ok: true,
      requiresConfirmation: false,
      originalQuantity: qty,
      originalUnit: invoiceUnit,
      normalizedUnit: normFrom,
      baseUnit: normTo,
      multiplier: roundQuantity(parsedFactor),
      baseQuantity: roundQuantity(qty * parsedFactor),
      source: 'manual_confirmation',
    };
  }

  // 2. Product-specific configured variations (critical for Bori, Peti, Box, Packet->Piece, custom Maund)
  const configured = findConfiguredVariationFactor(normFrom, productVariations);
  if (configured) {
    return {
      ok: true,
      requiresConfirmation: false,
      originalQuantity: qty,
      originalUnit: invoiceUnit,
      normalizedUnit: normFrom,
      baseUnit: normTo,
      multiplier: roundQuantity(configured.multiplier),
      baseQuantity: roundQuantity(qty * configured.multiplier),
      source: 'product_variation',
    };
  }

  // 3. Exact same canonical unit (e.g. KG -> KG, Piece -> Piece, Packet -> Packet, Bori -> Bori when product base unit IS Bori)
  if (normFrom.toLowerCase() === normTo.toLowerCase()) {
    return {
      ok: true,
      requiresConfirmation: false,
      originalQuantity: qty,
      originalUnit: invoiceUnit,
      normalizedUnit: normFrom,
      baseUnit: normTo,
      multiplier: 1,
      baseQuantity: roundQuantity(qty),
      source: 'exact_unit',
    };
  }

  // 4. Standard deterministic same-dimension conversions
  if (MASS_TO_GRAMS[normFrom] !== undefined && MASS_TO_GRAMS[normTo] !== undefined) {
    const mult = MASS_TO_GRAMS[normFrom] / MASS_TO_GRAMS[normTo];
    return {
      ok: true,
      requiresConfirmation: false,
      originalQuantity: qty,
      originalUnit: invoiceUnit,
      normalizedUnit: normFrom,
      baseUnit: normTo,
      multiplier: roundQuantity(mult),
      baseQuantity: roundQuantity(qty * mult),
      source: 'standard_mass',
    };
  }

  if (VOLUME_TO_ML[normFrom] !== undefined && VOLUME_TO_ML[normTo] !== undefined) {
    const mult = VOLUME_TO_ML[normFrom] / VOLUME_TO_ML[normTo];
    return {
      ok: true,
      requiresConfirmation: false,
      originalQuantity: qty,
      originalUnit: invoiceUnit,
      normalizedUnit: normFrom,
      baseUnit: normTo,
      multiplier: roundQuantity(mult),
      baseQuantity: roundQuantity(qty * mult),
      source: 'standard_volume',
    };
  }

  if (COUNT_TO_PIECES[normFrom] !== undefined && COUNT_TO_PIECES[normTo] !== undefined) {
    const mult = COUNT_TO_PIECES[normFrom] / COUNT_TO_PIECES[normTo];
    return {
      ok: true,
      requiresConfirmation: false,
      originalQuantity: qty,
      originalUnit: invoiceUnit,
      normalizedUnit: normFrom,
      baseUnit: normTo,
      multiplier: roundQuantity(mult),
      baseQuantity: roundQuantity(qty * mult),
      source: 'standard_count',
    };
  }

  // 5. Variable container units (Bori, Peti, Box) or unknown / cross-dimension units -> MUST NOT silently convert!
  const reason = VARIABLE_UNITS.has(normFrom)
    ? 'VARIABLE_UNIT_CONVERSION_REQUIRED'
    : 'UNKNOWN_UNIT_CONVERSION';

  return {
    ok: false,
    requiresConfirmation: true,
    reason,
    message: `Conversion factor from "${normFrom}" to product base unit "${normTo}" is unknown. Please enter how many ${normTo} equal 1 ${normFrom}.`,
    originalQuantity: qty,
    originalUnit: invoiceUnit,
    normalizedUnit: normFrom,
    baseUnit: normTo,
    multiplier: null,
    baseQuantity: null,
  };
}

/**
 * Resolve base unit and conversion for a genuinely NEW product created from a purchase invoice.
 */
export function resolveNewProductConversion({
  quantity,
  invoiceUnit,
  requestedBaseUnit = null,
  conversionFactor = null,
  multiplier = null,
  conversionConfirmed = false,
}) {
  const normFrom = normalizeUnitName(invoiceUnit);
  const dim = getUnitDimension(normFrom);

  // Determine canonical base unit for new product
  let targetBaseUnit = requestedBaseUnit ? normalizeUnitName(requestedBaseUnit) : '';

  if (!targetBaseUnit) {
    if (normFrom === 'Pao' || normFrom === 'Half KG' || normFrom === 'Maund' || normFrom === 'MG') {
      targetBaseUnit = 'KG';
    } else if (dim === 'mass' || dim === 'volume' || dim === 'count' || dim === 'packet') {
      targetBaseUnit = normFrom;
    } else if (VARIABLE_UNITS.has(normFrom)) {
      // Variable container units (Bori, Peti, Box): require explicit factor to KG/Piece OR explicit confirmation to keep unit as base unit
      const hasFactor =
        (conversionFactor !== null && conversionFactor !== undefined && Number(conversionFactor) > 0) ||
        (conversionConfirmed && Number(multiplier) > 0);

      if (!hasFactor && !conversionConfirmed) {
        return {
          ok: false,
          requiresConfirmation: true,
          reason: 'VARIABLE_UNIT_CONVERSION_REQUIRED',
          message: `"${normFrom}" has no universal weight/count. Specify base unit & conversion factor (e.g. 1 ${normFrom} = 50 KG) or confirm using ${normFrom} as base unit.`,
          originalQuantity: Number(quantity) || 0,
          originalUnit: invoiceUnit || '',
          normalizedUnit: normFrom,
          baseUnit: normFrom === 'Bori' ? 'KG' : 'Piece',
          unitType: normFrom === 'Bori' ? 'weight' : 'piece',
          multiplier: null,
          baseQuantity: null,
        };
      }
      const effectiveFactor = Number(conversionFactor) || Number(multiplier) || 1;
      targetBaseUnit = effectiveFactor !== 1 ? (normFrom === 'Bori' ? 'KG' : 'Piece') : normFrom;
    } else {
      // Completely unknown unit string
      if (!conversionConfirmed && !(Number(conversionFactor) > 0)) {
        return {
          ok: false,
          requiresConfirmation: true,
          reason: 'UNKNOWN_UNIT_CONVERSION',
          message: `Unknown unit "${invoiceUnit || ''}". Please confirm conversion or base unit.`,
          originalQuantity: Number(quantity) || 0,
          originalUnit: invoiceUnit || '',
          normalizedUnit: normFrom,
          baseUnit: '',
          unitType: 'piece',
          multiplier: null,
          baseQuantity: null,
        };
      }
      targetBaseUnit = normFrom || 'Piece';
    }
  }

  const conv = resolveUnitConversion({
    quantity,
    invoiceUnit: normFrom || invoiceUnit,
    targetBaseUnit,
    productVariations: [],
    conversionFactor,
    multiplier,
    conversionConfirmed,
  });

  return {
    ...conv,
    unitType: inferUnitType(targetBaseUnit, 'piece'),
  };
}

/**
 * Calculate transaction line total strictly from transaction quantity and transaction unit price.
 */
export function calculateTransactionLineTotal(quantity, unitPrice) {
  const q = Number(quantity);
  const p = Number(unitPrice);
  if (!Number.isFinite(q) || !Number.isFinite(p) || q < 0 || p < 0) {
    return 0;
  }
  return roundAmount(q * p, 2);
}

/**
 * Calculate cost per base unit from transaction line total / base quantity or unitPrice / multiplier.
 */
export function calculateCostPerBaseUnit({ unitPrice = 0, lineTotal = 0, baseQuantity = 0, multiplier = 1 }) {
  const baseQty = Number(baseQuantity);
  const total = Number(lineTotal);
  const rate = Number(unitPrice);
  const mult = Number(multiplier);

  if (Number.isFinite(total) && total > 0 && Number.isFinite(baseQty) && baseQty > 0) {
    return roundAmount(total / baseQty, 2);
  }
  if (Number.isFinite(rate) && rate > 0 && Number.isFinite(mult) && mult > 0) {
    return roundAmount(rate / mult, 2);
  }
  return 0;
}

/**
 * Detect if an AI-extracted unitPrice appears to be a per-KG rate while the line unit is Gram/MG/Pao/Half KG/Maund
 * by comparing against extracted lineTotal.
 */
export function reconcileExtractedTransactionRate({ quantity, unit, extractedUnitPrice, extractedLineTotal }) {
  const qty = Number(quantity) || 0;
  const rawRate = Number(extractedUnitPrice);
  const rawTotal = Number(extractedLineTotal);
  const norm = normalizeUnitName(unit);

  if (qty <= 0) {
    return { unitPrice: null, lineTotal: 0, isDerivedFromLineTotal: false, rateNormalizedFromBaseUnit: false };
  }

  const hasRate = Number.isFinite(rawRate) && rawRate > 0;
  const hasTotal = Number.isFinite(rawTotal) && rawTotal > 0;

  // Case 1: Both rate and total extracted -> verify consistency for fractional mass units (e.g. 500 Gram @ 300/KG = 150)
  if (hasRate && hasTotal) {
    const directTotal = calculateTransactionLineTotal(qty, rawRate);
    const directDiff = Math.abs(directTotal - rawTotal);

    if (directDiff <= Math.max(1, rawTotal * 0.02)) {
      return {
        unitPrice: rawRate,
        lineTotal: rawTotal,
        isDerivedFromLineTotal: false,
        rateNormalizedFromBaseUnit: false,
      };
    }

    if (MASS_TO_GRAMS[norm] !== undefined && norm !== 'KG') {
      const toKgFactor = MASS_TO_GRAMS[norm] / MASS_TO_GRAMS.KG;
      const kgBasedTotal = roundAmount(qty * toKgFactor * rawRate, 2);
      if (Math.abs(kgBasedTotal - rawTotal) <= Math.max(1, rawTotal * 0.02)) {
        return {
          unitPrice: roundAmount(rawTotal / qty, 4),
          lineTotal: rawTotal,
          isDerivedFromLineTotal: false,
          rateNormalizedFromBaseUnit: true,
        };
      }
    }

    if (VOLUME_TO_ML[norm] !== undefined && norm !== 'Liter') {
      const toLiterFactor = VOLUME_TO_ML[norm] / VOLUME_TO_ML.Liter;
      const literBasedTotal = roundAmount(qty * toLiterFactor * rawRate, 2);
      if (Math.abs(literBasedTotal - rawTotal) <= Math.max(1, rawTotal * 0.02)) {
        return {
          unitPrice: roundAmount(rawTotal / qty, 4),
          lineTotal: rawTotal,
          isDerivedFromLineTotal: false,
          rateNormalizedFromBaseUnit: true,
        };
      }
    }

    // Default to transaction rate * qty if lineTotal didn't match either
    return {
      unitPrice: rawRate,
      lineTotal: directTotal,
      isDerivedFromLineTotal: false,
      rateNormalizedFromBaseUnit: false,
    };
  }

  // Case 2: Rate present, total missing
  if (hasRate && !hasTotal) {
    return {
      unitPrice: rawRate,
      lineTotal: calculateTransactionLineTotal(qty, rawRate),
      isDerivedFromLineTotal: false,
      rateNormalizedFromBaseUnit: false,
    };
  }

  // Case 3: Rate missing, lineTotal present -> derive transaction rate
  if (!hasRate && hasTotal) {
    return {
      unitPrice: roundAmount(rawTotal / qty, 4),
      lineTotal: rawTotal,
      isDerivedFromLineTotal: true,
      rateNormalizedFromBaseUnit: false,
    };
  }

  // Case 4: Both missing/zero -> unresolved! Never substitute retail sellingPrice.
  return {
    unitPrice: null,
    lineTotal: 0,
    isDerivedFromLineTotal: false,
    rateNormalizedFromBaseUnit: false,
  };
}
