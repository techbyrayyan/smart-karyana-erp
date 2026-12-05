import {
  normalizeUnitName,
  inferUnitType,
  getUnitDimension,
  resolveUnitConversion,
  roundAmount,
} from './unitConverter.js';

/**
 * Kiryana & Grocery Pricing Calculator
 * Handles accurate weight conversions, volume conversions (Liter/ML), kiryana presets, and piece-based calculations.
 */

// Kiryana standard weight presets in grams
export const WEIGHT_PRESETS = [
  { label: '1 KG', grams: 1000, urdu: '1 کلو' },
  { label: '500g', grams: 500, urdu: 'آدھا کلو (500 گرام)' },
  { label: '250g', grams: 250, urdu: 'پاؤ (250 گرام)' },
  { label: '750g', grams: 750, urdu: 'تین پاؤ (750 گرام)' },
  { label: '100g', grams: 100, urdu: '100 گرام' },
  { label: '50g', grams: 50, urdu: '50 گرام' },
  { label: '25g', grams: 25, urdu: '25 گرام' },
  { label: '2 KG', grams: 2000, urdu: '2 کلو' },
  { label: '3 KG', grams: 3000, urdu: '3 کلو' },
  { label: '5 KG', grams: 5000, urdu: '5 کلو' },
];

/**
 * Determine if a product is weight-based (including liquid volume) or piece-based.
 * @param {Object} product
 * @returns {'weight' | 'piece'}
 */
export function getProductUnitType(product) {
  if (!product) return 'piece';
  if (product.unitType === 'weight' || product.unitType === 'piece') {
    return product.unitType;
  }
  const unit = product.unit || product.sellingUnit || '';
  return inferUnitType(unit, 'piece');
}

/**
 * Convert mass quantity and unit to total grams.
 * Does NOT convert volume units (Liter/ML) into grams.
 */
export function convertToGrams(quantity, unit = 'KG') {
  const q = Number(quantity) || 0;
  const norm = normalizeUnitName(unit);
  if (norm === 'Gram') return q;
  if (norm === 'MG') return q * 0.001;
  if (norm === 'Half Pao') return q * 125;
  if (norm === 'Pao') return q * 250;
  if (norm === 'Half KG') return q * 500;
  if (norm === 'Three Pao') return q * 750;
  if (norm === 'Maund') return q * 40000;
  if (norm === 'KG') return q * 1000;
  return q * 1000;
}

/**
 * Convert volume quantity and unit to total milliliters (ML).
 * 500 ML -> 500, 1 Liter -> 1000.
 */
export function convertToMilliliters(quantity, unit = 'Liter') {
  const q = Number(quantity) || 0;
  const norm = normalizeUnitName(unit);
  if (norm === 'ML') return q;
  return q * 1000;
}

/**
 * Calculate line item price based on unit dimension (mass, volume, or piece), quantity, and rate list price.
 *
 * Mass Formula: Price = (Quantity in Grams / 1000) * PricePerKG (or scaled to baseUnit if Gram)
 * Volume Formula: Price = (Quantity in ML / 1000) * PricePerLiter (or scaled to baseUnit if ML)
 * Piece Formula: Price = Quantity * PricePerPiece (with Dozen->Piece support when baseUnit differs)
 */
export function calculateLinePrice({
  pricePerUnit = 0,
  quantity = 1,
  unit = 'KG',
  unitType = null,
  baseUnit = null,
  rateUnit = null,
}) {
  const basePrice = Number(pricePerUnit) || 0;
  const qty = Number(quantity) || 0;
  const normUnit = normalizeUnitName(unit) || unit || 'Piece';
  const dim = getUnitDimension(normUnit);

  // Pakistani Kiryana rupee-amount order (e.g., "150 ثابت گرم مصالحہ", "200 روپے کالی مرچیں")
  if (dim === 'amount' || normUnit === 'Rs. Amount') {
    const amountUnitPrice = basePrice > 0 ? basePrice : qty;
    const multiplier = basePrice > 0 && qty > 0 ? qty : 1;
    const lineTotal = roundAmount(multiplier * amountUnitPrice, 2);

    return {
      lineTotal,
      unitPrice: amountUnitPrice,
      unitType: 'piece',
      dimension: 'amount',
      grams: null,
      ml: null,
      kgEquivalent: null,
      literEquivalent: null,
      baseEquivalent: multiplier,
      totalPieces: null,
      perPieceRate: null,
      rateUnit: 'Rs. Amount',
      displayQuantity: multiplier === 1 ? `Rs. ${lineTotal}` : `${multiplier} × Rs. ${amountUnitPrice}`,
      displayUnit: 'Rs. Amount',
      formulaText:
        multiplier === 1
          ? `Rs. ${lineTotal} (Amount order)`
          : `${multiplier} × Rs. ${amountUnitPrice} = Rs. ${lineTotal}`,
    };
  }

  // Volume calculation (strictly separate from weight/grams!)
  if (dim === 'volume' || (baseUnit && getUnitDimension(baseUnit) === 'volume')) {
    const targetBase = normalizeUnitName(baseUnit) || 'Liter';
    const ml = convertToMilliliters(qty, normUnit);
    const conv = resolveUnitConversion({
      quantity: qty,
      invoiceUnit: normUnit,
      targetBaseUnit: targetBase,
    });
    const baseEquivalent = conv.ok ? conv.baseQuantity : ml / 1000;
    const lineTotal = roundAmount(baseEquivalent * basePrice, 2);

    return {
      lineTotal,
      unitPrice: basePrice,
      unitType: 'weight',
      dimension: 'volume',
      grams: null,
      ml,
      kgEquivalent: null,
      literEquivalent: ml / 1000,
      baseEquivalent,
      displayQuantity: ml >= 1000 && ml % 1000 === 0 ? `${ml / 1000} Liter` : `${ml} ML`,
      displayUnit: targetBase,
      formulaText:
        targetBase === 'ML'
          ? `${ml} ML × Rs. ${basePrice} = Rs. ${lineTotal}`
          : `${ml} ML / 1000 × Rs. ${basePrice} = Rs. ${lineTotal}`,
    };
  }

  // Mass calculation
  const effectiveUnitType = unitType || (dim === 'mass' ? 'weight' : 'piece');
  if (effectiveUnitType === 'weight' || dim === 'mass') {
    const targetBase = normalizeUnitName(baseUnit) || 'KG';
    const grams = convertToGrams(qty, normUnit);
    const conv = resolveUnitConversion({
      quantity: qty,
      invoiceUnit: normUnit,
      targetBaseUnit: targetBase,
    });
    const baseEquivalent = conv.ok ? conv.baseQuantity : grams / 1000;
    const lineTotal = roundAmount(baseEquivalent * basePrice, 2);

    return {
      lineTotal,
      unitPrice: basePrice,
      unitType: 'weight',
      dimension: 'mass',
      grams,
      ml: null,
      kgEquivalent: grams / 1000,
      literEquivalent: null,
      baseEquivalent,
      displayQuantity: grams >= 1000 && grams % 1000 === 0 ? `${grams / 1000} KG` : `${grams} Gram`,
      displayUnit: targetBase,
      formulaText:
        targetBase === 'Gram'
          ? `${grams}g × Rs. ${basePrice} = Rs. ${lineTotal}`
          : `${grams}g / 1000 × Rs. ${basePrice} = Rs. ${lineTotal}`,
    };
  }

  // Piece-based (Piece, Half Dozen, Dozen, Packet, Box, etc.)
  // Explicitly derive 1-piece rate when pricing Dozen / Half Dozen so all fractions stay exact.
  const PIECE_MULTIPLIERS = {
    Piece: 1,
    'Half Dozen': 6,
    Dozen: 12,
  };
  const explicitRateUnit = rateUnit ? normalizeUnitName(rateUnit) || rateUnit : null;
  const normalizedBaseUnit = baseUnit ? normalizeUnitName(baseUnit) || baseUnit : null;
  const effectiveRateUnit =
    explicitRateUnit ||
    normalizedBaseUnit ||
    (PIECE_MULTIPLIERS[normUnit] ? normUnit : 'Piece');

  if (PIECE_MULTIPLIERS[normUnit] && PIECE_MULTIPLIERS[effectiveRateUnit]) {
    const orderPiecesPerUnit = PIECE_MULTIPLIERS[normUnit];
    const ratePiecesPerUnit = PIECE_MULTIPLIERS[effectiveRateUnit];
    const totalPieces = roundAmount(qty * orderPiecesPerUnit, 4);
    const exactPerPieceRate = basePrice / ratePiecesPerUnit;
    const perPieceRate = roundAmount(exactPerPieceRate, 2);
    const effectiveQty = roundAmount(totalPieces / ratePiecesPerUnit, 6);
    const lineTotal = roundAmount((totalPieces * basePrice) / ratePiecesPerUnit, 2);

    const formulaText =
      effectiveRateUnit === 'Dozen'
        ? `${qty} ${normUnit} (${totalPieces} pcs × Rs. ${perPieceRate}/pc from Rs. ${basePrice}/Dozen) = Rs. ${lineTotal}`
        : effectiveRateUnit === 'Half Dozen'
          ? `${qty} ${normUnit} (${totalPieces} pcs × Rs. ${perPieceRate}/pc from Rs. ${basePrice}/Half Dozen) = Rs. ${lineTotal}`
          : `${totalPieces} pcs × Rs. ${perPieceRate}/pc = Rs. ${lineTotal}`;

    return {
      lineTotal,
      unitPrice: basePrice,
      unitType: 'piece',
      dimension: 'count',
      grams: null,
      ml: null,
      kgEquivalent: null,
      literEquivalent: null,
      baseEquivalent: effectiveQty,
      totalPieces,
      perPieceRate,
      rateUnit: effectiveRateUnit,
      displayQuantity: `${qty} ${normUnit}`,
      displayUnit: effectiveRateUnit,
      formulaText,
    };
  }

  let effectiveQty = qty;
  if (normalizedBaseUnit) {
    const conv = resolveUnitConversion({
      quantity: qty,
      invoiceUnit: normUnit,
      targetBaseUnit: normalizedBaseUnit,
    });
    if (conv.ok) {
      effectiveQty = conv.baseQuantity;
    }
  }
  const lineTotal = roundAmount(effectiveQty * basePrice, 2);

  return {
    lineTotal,
    unitPrice: basePrice,
    unitType: 'piece',
    dimension: 'count',
    grams: null,
    ml: null,
    kgEquivalent: null,
    literEquivalent: null,
    baseEquivalent: effectiveQty,
    totalPieces: null,
    perPieceRate: null,
    rateUnit: effectiveRateUnit,
    displayQuantity: `${qty} ${normUnit || 'Piece'}`,
    displayUnit: normalizedBaseUnit || normUnit || 'Piece',
    formulaText: `${effectiveQty} × Rs. ${basePrice} = Rs. ${lineTotal}`,
  };
}

/**
 * Generate standard quick price breakdown table for weight-based items
 * Example: Rice @ Rs. 300/KG -> 1KG: 300, 500g: 150, 250g: 75, 100g: 30, 50g: 15, 25g: 7.50
 * @param {number} pricePerKg
 * @returns {Array<{label: string, grams: number, price: number, urdu: string}>}
 */
export function getWeightPriceBreakdown(pricePerKg = 0) {
  const p = Number(pricePerKg) || 0;
  return WEIGHT_PRESETS.map((preset) => {
    const price = Math.round(((preset.grams / 1000) * p + Number.EPSILON) * 100) / 100;
    return {
      label: preset.label,
      grams: preset.grams,
      price,
      urdu: preset.urdu,
    };
  });
}
