/**
 * Centralized Kiryana Product Identity Matching Utility
 *
 * Used by AI invoice scanning, Rate List scanning, Manual purchases, and Purchase confirmation
 * to prevent duplicate product creation while strictly protecting distinct SKUs
 * (brands, variants, and pack sizes).
 */

const CONCEPT_SYNONYMS = {
  // Soaps
  sabun: 'soap',
  saboon: 'soap',
  saban: 'soap',
  soap: 'soap',
  صابن: 'soap',

  // Sugar
  cheeni: 'sugar',
  chini: 'sugar',
  sugar: 'sugar',
  shakar: 'sugar',
  چینی: 'sugar',
  شکر: 'sugar',

  // Flour / Atta
  aata: 'atta',
  ata: 'atta',
  atta: 'atta',
  flour: 'atta',
  گندم: 'atta',
  آٹا: 'atta',
  آتا: 'atta',
  اتا: 'atta',

  // Rice
  chawal: 'rice',
  chawl: 'rice',
  chaval: 'rice',
  rice: 'rice',
  چاول: 'rice',
  چال: 'rice',

  // Lentils / Pulses
  daal: 'daal',
  dal: 'daal',
  dhal: 'daal',
  lentil: 'daal',
  lentils: 'daal',
  pulse: 'daal',
  pulses: 'daal',
  دال: 'daal',
  دالیں: 'daal',

  // Ghee
  ghee: 'ghee',
  ghi: 'ghee',
  banaspati: 'ghee',
  گھی: 'ghee',
  کھی: 'ghee',
  بناسپتی: 'ghee',

  // Cooking Oil
  tail: 'oil',
  tel: 'oil',
  oil: 'oil',
  تیل: 'oil',
  آئل: 'oil',

  // Salt
  namak: 'salt',
  nimak: 'salt',
  salt: 'salt',
  نمک: 'salt',

  // Chili
  mirch: 'chili',
  mirchi: 'chili',
  mirchein: 'chili',
  chili: 'chili',
  chilli: 'chili',
  مرچ: 'chili',

  // Turmeric
  haldi: 'haldi',
  turmeric: 'haldi',
  ہلدی: 'haldi',

  // Tea
  chai: 'tea',
  chaye: 'tea',
  tea: 'tea',
  patti: 'tea',
  چائے: 'tea',
  پتی: 'tea',

  // Milk
  doodh: 'milk',
  dudh: 'milk',
  milk: 'milk',
  دودھ: 'milk',

  // Eggs
  anda: 'egg',
  anday: 'egg',
  egg: 'egg',
  eggs: 'egg',
  انڈا: 'egg',
  انڈے: 'egg',

  // Spices / Masala
  masala: 'masala',
  masalay: 'masala',
  masale: 'masala',
  spice: 'masala',
  spices: 'masala',
  مصالحہ: 'masala',

  // Detergent
  surf: 'detergent',
  detergent: 'detergent',
  سرف: 'detergent',

  // Biscuits
  biscuit: 'biscuit',
  biscuits: 'biscuit',
  cookie: 'biscuit',
  cookies: 'biscuit',
  بسکٹ: 'biscuit',

  // Shampoo
  shampoo: 'shampoo',
  shampu: 'shampoo',
  شیمپو: 'shampoo',

  // Matchbox
  machis: 'matchbox',
  matchbox: 'matchbox',
  ماچس: 'matchbox',

  // Coriander / Cumin / Dairy
  dhaniya: 'dhaniya',
  dhania: 'dhaniya',
  coriander: 'dhaniya',
  دھنیا: 'dhaniya',
  zeera: 'zeera',
  jeera: 'zeera',
  cumin: 'zeera',
  زیرہ: 'zeera',
  dahi: 'dahi',
  yogurt: 'dahi',
  دہی: 'dahi',
  makhan: 'makhan',
  butter: 'makhan',
  مکھن: 'makhan',
};

const KNOWN_BRANDS = new Set([
  'lux',
  'dettol',
  'lifebuoy',
  'dove',
  'palmolive',
  'safeguard',
  'capri',
  'tapal',
  'lipton',
  'vital',
  'supreme',
  'dalda',
  'habib',
  'mezan',
  'sufi',
  'kashmir',
  'tullo',
  'eva',
  'olpers',
  'milkpak',
  'tarang',
  'nurpur',
  'nestle',
  'national',
  'shan',
  'mehran',
  'surf excel',
  'ariel',
  'bonus',
  'brite',
  'express',
  'lays',
  'kurkure',
  'pepsi',
  'coke',
  'coca cola',
  'sprite',
  '7up',
  'fanta',
  'sooper',
  'peek freans',
  'lu',
  'bisconni',
  'guard',
  'falak',
  'colgate',
  'sensodyne',
  'sunsilk',
  'pantene',
  'head & shoulders',
  'clear',
]);

const VARIANT_SYNONYMS = {
  tota: 'tota',
  ٹوٹا: 'tota',
  chana: 'chana',
  chane: 'chana',
  chanay: 'chana',
  channa: 'chana',
  چنا: 'chana',
  چنے: 'chana',
  چنہ: 'chana',
  masoor: 'masoor',
  masur: 'masoor',
  مسور: 'masoor',
  moong: 'moong',
  mung: 'moong',
  مونگ: 'moong',
  mash: 'mash',
  ماش: 'mash',
  basmati: 'basmati',
  باسمتی: 'basmati',
  sella: 'sella',
  سیلا: 'sella',
  kernal: 'kernal',
  karnal: 'kernal',
  کرنل: 'kernal',
  kainat: 'kainat',
  کائنات: 'kainat',
  super: 'super',
  سپر: 'super',
  desi: 'desi',
  دیسی: 'desi',
  kabuli: 'kabuli',
  کابلی: 'kabuli',
  kala: 'kala',
  کالا: 'kala',
  lal: 'lal',
  لال: 'lal',
  safed: 'white',
  سفید: 'white',
  white: 'white',
  brown: 'brown',
  red: 'red',
  black: 'black',
  yellow: 'yellow',
  green: 'green',
};

const VARIANT_TOKENS = new Set([
  ...Object.values(VARIANT_SYNONYMS),
  'cooking',
  'banaspati',
  'special',
  'barik',
  'mota',
  'extra',
  'regular',
  'family',
  'jumbo',
  'mini',
  'small',
  'medium',
  'large',
  'liquid',
  'powder',
  'bar',
  'danedar',
  'chakki',
  'fine',
  'maida',
  'suji',
  'besan',
  'pink',
  'aloe',
  'lemon',
  'herbal',
  'velvet',
]);

// Plain/regular default qualifiers: e.g. customer asking for "Chawal" matches "Sada Chawal" when no variant conflict exists
const GENERIC_DEFAULT_MODIFIERS = new Set(['sada', 'سادہ', 'saada', 'plain', 'normal', 'standard']);

const STOP_WORDS = new Set(['the', 'and', 'of', 'for', 'with', 'in', 'ki', 'ka', 'ke', 'wala', 'wali', 'کی', 'کا', 'کے', 'والا', 'والی', 'pack', 'pkt', 'pcs', 'piece']);

/**
 * Normalize Urdu Unicode characters safely without collapsing meaningful words.
 */
export function normalizeUrduText(text = '') {
  return String(text || '')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // strip Arabic diacritics & tatweel
    .replace(/\u064A|\u0649/g, '\u06CC') // Arabic Yeh / Alef Maksura -> Urdu Yeh ی
    .replace(/\u0643/g, '\u06A9') // Arabic Kaf -> Urdu Keheh ک
    .replace(/\u0647|\u0629/g, '\u06C1') // Arabic Heh / Teh Marbuta -> Urdu Heh Goal ہ
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize English / Roman Urdu / Urdu text for comparison.
 */
export function normalizeProductText(text = '') {
  const urduClean = normalizeUrduText(text);
  return urduClean
    .toLowerCase()
    .replace(/[_/\\|+,.;:!?'"`~()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract canonical pack size token (e.g., "100g", "1kg", "500ml", "1.5l") if present.
 */
export function extractPackSize(text = '') {
  const norm = normalizeProductText(text);
  if (!norm) return '';
  const match = norm.match(/\b(\d+(?:\.\d+)?)\s*(kg|kilogram|kilo|g|gm|gram|mg|l|ltr|liter|litre|ml)\b/i);
  if (!match) return '';
  const num = parseFloat(match[1]);
  let unit = match[2].toLowerCase();
  if (unit === 'kilogram' || unit === 'kilo') unit = 'kg';
  else if (unit === 'gm' || unit === 'gram') unit = 'g';
  else if (unit === 'ltr' || unit === 'liter' || unit === 'litre') unit = 'l';
  return `${num}${unit}`;
}

/**
 * Extract brand if explicitly present or found in text.
 */
export function extractBrand(text = '', explicitBrand = '') {
  const b = normalizeProductText(explicitBrand);
  if (b) return b;
  const norm = normalizeProductText(text);
  if (!norm) return '';

  // Check multi-word brands first
  for (const brand of KNOWN_BRANDS) {
    if (brand.includes(' ') && norm.includes(brand)) {
      return brand;
    }
  }
  const tokens = norm.split(' ');
  for (const tok of tokens) {
    if (KNOWN_BRANDS.has(tok)) return tok;
  }
  return '';
}

/**
 * Build canonical token signature for product comparison.
 */
export function buildIdentityProfile(record = {}) {
  const rawName = record.name || record.productName || '';
  const rawUrdu = record.nameUrdu || record.productNameUrdu || '';
  const rawVariant = record.variant || '';
  const rawBrand = record.brand || '';
  const rawPackSize = record.packSize || '';

  const combined = `${rawName} ${rawUrdu} ${rawVariant}`.trim();
  const normName = normalizeProductText(rawName);
  const normUrdu = normalizeProductText(rawUrdu);
  const normVariant = normalizeProductText(rawVariant);

  const packSize = extractPackSize(rawPackSize) || extractPackSize(combined);
  const brand = extractBrand(combined, rawBrand);

  const rawTokens = normalizeProductText(combined)
    .split(' ')
    .filter(Boolean);

  const concepts = new Set();
  const variants = new Set();
  const descriptors = new Set();

  for (const tok of rawTokens) {
    if (STOP_WORDS.has(tok)) continue;
    // Skip pack-size sub-tokens so "100g" doesn't pollute concept tokens
    if (packSize && (tok === packSize || /^\d+(\.\d+)?$/.test(tok))) {
      continue;
    }
    const concept = CONCEPT_SYNONYMS[tok];
    const variantCanon = VARIANT_SYNONYMS[tok];
    if (concept) {
      concepts.add(concept);
    } else if (variantCanon) {
      variants.add(variantCanon);
    } else if (VARIANT_TOKENS.has(tok)) {
      variants.add(tok);
    } else if (tok !== brand && !GENERIC_DEFAULT_MODIFIERS.has(tok)) {
      descriptors.add(tok);
    }
  }

  // Also add explicit variant words
  if (normVariant) {
    for (const vtok of normVariant.split(' ')) {
      if (vtok && !STOP_WORDS.has(vtok)) {
        const vConcept = CONCEPT_SYNONYMS[vtok];
        const vCanon = VARIANT_SYNONYMS[vtok];
        if (vConcept) concepts.add(vConcept);
        else if (vCanon) variants.add(vCanon);
        else variants.add(vtok);
      }
    }
  }

  return {
    normName,
    normUrdu,
    normVariant,
    brand,
    packSize,
    concepts,
    variants,
    descriptors,
    allCoreTokens: new Set([...concepts, ...variants, ...descriptors]),
  };
}

function jaccardSimilarity(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const val of setA) {
    if (setB.has(val)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function setsOverlap(setA, setB) {
  for (const val of setA) {
    if (setB.has(val)) return true;
  }
  return false;
}

/**
 * Score an incoming invoice/rate-list item against a single existing Product document.
 * Returns { score, isHardConflict, reason }.
 */
export function scoreProductCandidate(item = {}, product = {}) {
  const itemProf = buildIdentityProfile(item);
  const prodProf = buildIdentityProfile(product);

  // 1. Check aliases on existing product
  const aliases = Array.isArray(product.aliases) ? product.aliases : [];
  const normAliases = aliases.map((a) => normalizeProductText(a)).filter(Boolean);

  // 2. Hard Brand Conflict Guard (different brands must NEVER auto-merge)
  if (itemProf.brand && prodProf.brand && itemProf.brand !== prodProf.brand) {
    return { score: 0, isHardConflict: true, reason: `Brand mismatch (${itemProf.brand} vs ${prodProf.brand})` };
  }

  // 3. Hard Pack-Size Conflict Guard (e.g. Sabun 100g vs Sabun 125g)
  if (itemProf.packSize && prodProf.packSize && itemProf.packSize !== prodProf.packSize) {
    return { score: 0, isHardConflict: true, reason: `Pack size mismatch (${itemProf.packSize} vs ${prodProf.packSize})` };
  }

  // 4. Hard Tota / Rice-variant protection
  const itemHasTota = itemProf.variants.has('tota') || itemProf.variants.has('ٹوٹا');
  const prodHasTota = prodProf.variants.has('tota') || prodProf.variants.has('ٹوٹا');
  if (itemHasTota !== prodHasTota) {
    return { score: 0, isHardConflict: true, reason: 'Variant mismatch (tota)' };
  }

  // 5. Hard Variant Conflict Guard: if both specify mutually exclusive variants (e.g. Chana vs Masoor)
  if (itemProf.variants.size > 0 && prodProf.variants.size > 0 && !setsOverlap(itemProf.variants, prodProf.variants)) {
    return { score: 0, isHardConflict: true, reason: 'Variant mismatch' };
  }

  // 6. Exact Normalized Name / Urdu / Alias match
  const exactEnglish = Boolean(itemProf.normName && prodProf.normName && itemProf.normName === prodProf.normName);
  const exactUrdu = Boolean(itemProf.normUrdu && prodProf.normUrdu && itemProf.normUrdu === prodProf.normUrdu);
  const exactAlias = Boolean(
    (itemProf.normName && normAliases.includes(itemProf.normName)) ||
      (itemProf.normUrdu && normAliases.includes(itemProf.normUrdu))
  );

  if (exactEnglish || exactUrdu || exactAlias) {
    // If one has a packSize and the other doesn't, keep as plausible (0.78) rather than blind 1.0 auto-merge
    if (Boolean(itemProf.packSize) !== Boolean(prodProf.packSize)) {
      return { score: 0.78, isHardConflict: false, reason: 'Exact base name but pack size only on one record' };
    }
    if (Boolean(itemProf.brand) !== Boolean(prodProf.brand)) {
      return { score: 0.80, isHardConflict: false, reason: 'Exact base name but brand only on one record' };
    }
    return { score: 1.0, isHardConflict: false, reason: exactAlias ? 'Exact alias match' : 'Exact normalized match' };
  }

  // 7. Concept-normalized match (e.g. Sabun <-> Soap, Cheeni <-> Sugar, Aata <-> Atta)
  if (itemProf.concepts.size > 0 && prodProf.concepts.size > 0) {
    const conceptSim = jaccardSimilarity(itemProf.concepts, prodProf.concepts);
    if (conceptSim === 1.0) {
      // Both represent the exact same grocery concept!
      // Check if one specifies brand/packSize/extra descriptors while the other is generic
      const brandMismatchPresence = Boolean(itemProf.brand) !== Boolean(prodProf.brand);
      const packMismatchPresence = Boolean(itemProf.packSize) !== Boolean(prodProf.packSize);
      const variantMismatchPresence =
        (itemProf.variants.size > 0) !== (prodProf.variants.size > 0);
      const descriptorSim =
        itemProf.descriptors.size === 0 && prodProf.descriptors.size === 0
          ? 1
          : jaccardSimilarity(itemProf.descriptors, prodProf.descriptors);
      const variantSim =
        itemProf.variants.size === 0 && prodProf.variants.size === 0
          ? 1
          : jaccardSimilarity(itemProf.variants, prodProf.variants);

      if (brandMismatchPresence) {
        if (itemProf.brand && !prodProf.brand) {
          // Branded incoming item (e.g. "Lifebuoy Sabun" or "Lux Sabun") is distinct from unbranded generic "Soap"
          return { score: 0.60, isHardConflict: false, reason: 'Branded item vs unbranded generic catalog concept' };
        }
        return { score: 0.68, isHardConflict: false, reason: 'Generic item concept match against branded catalog SKU' };
      }
      if (packMismatchPresence || variantMismatchPresence) {
        return { score: 0.78, isHardConflict: false, reason: 'Concept equivalence with missing/different pack size or variant' };
      }
      if (descriptorSim >= 0.5 && variantSim >= 0.5) {
        return { score: 0.94, isHardConflict: false, reason: 'Canonical bilingual concept equivalence' };
      }
    }
  }

  // 8. Token overlap over core tokens (strictly no loose single-word substring collisions like "oil" -> "hair oil")
  const tokenSim = jaccardSimilarity(itemProf.allCoreTokens, prodProf.allCoreTokens);
  if (tokenSim >= 0.75) {
    if (Boolean(itemProf.brand) !== Boolean(prodProf.brand) || Boolean(itemProf.packSize) !== Boolean(prodProf.packSize)) {
      return { score: 0.72, isHardConflict: false, reason: 'High token overlap with attribute difference' };
    }
    return { score: Number((0.75 + tokenSim * 0.15).toFixed(3)), isHardConflict: false, reason: 'High token overlap' };
  }

  if (tokenSim >= 0.5) {
    return { score: Number((0.55 + tokenSim * 0.2).toFixed(3)), isHardConflict: false, reason: 'Partial token similarity (ambiguous)' };
  }

  return { score: 0, isHardConflict: false, reason: 'No reliable match' };
}

/**
 * Match an incoming item against the shop's Product catalog.
 *
 * Returns:
 * - status: 'matched' | 'ambiguous' | 'new'
 * - product: matched Product (only when status === 'matched')
 * - score: top match score
 * - candidates: array of plausible { product, score, reason } sorted descending
 */
export function matchProductToCatalog(item = {}, existingProducts = [], options = {}) {
  const { autoMatchThreshold = 0.85, candidateThreshold = 0.65, ambiguityGap = 0.08 } = options || {};

  const activeCatalog = (existingProducts || []).filter((p) => p && !p.isArchived && !p.isMerged);

  // 1. Explicit ObjectId reference if valid and present in catalog
  const explicitId = item.product?._id || item.product || item.matchedProductId || null;
  if (explicitId) {
    const found = activeCatalog.find((p) => String(p._id) === String(explicitId));
    if (found) {
      return {
        status: 'matched',
        product: found,
        score: 1.0,
        reason: 'Explicit product ObjectId',
        candidates: [{ product: found, score: 1.0, reason: 'Explicit product ObjectId' }],
      };
    }
  }

  const scored = [];
  for (const prod of activeCatalog) {
    const res = scoreProductCandidate(item, prod);
    if (!res.isHardConflict && res.score >= candidateThreshold) {
      scored.push({ product: prod, score: res.score, reason: res.reason });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.product?.productId ?? Number.MAX_SAFE_INTEGER) - (b.product?.productId ?? Number.MAX_SAFE_INTEGER);
  });

  if (scored.length === 0) {
    return {
      status: 'new',
      product: null,
      score: 0,
      reason: 'No matching product found in catalog',
      candidates: [],
    };
  }

  const top = scored[0];
  const second = scored[1] || null;

  // Check if top two matches are actually accidental duplicate rows for the exact same canonical SKU vs genuinely distinct SKUs (e.g. 100g vs 125g)
  const topProf = buildIdentityProfile(top.product);
  const secondProf = second ? buildIdentityProfile(second.product) : null;
  const secondIsDuplicateSameSku =
    secondProf &&
    [...topProf.concepts].sort().join('+') === [...secondProf.concepts].sort().join('+') &&
    topProf.brand === secondProf.brand &&
    topProf.packSize === secondProf.packSize &&
    [...topProf.variants].sort().join('+') === [...secondProf.variants].sort().join('+') &&
    [...topProf.descriptors].sort().join('+') === [...secondProf.descriptors].sort().join('+');

  // Multiple plausible DIFFERENT matches OR top match is in the ambiguous band (e.g. generic vs sized SKU)
  const isCloseAmbiguity =
    second &&
    !secondIsDuplicateSameSku &&
    second.score >= candidateThreshold &&
    top.score - second.score <= ambiguityGap &&
    top.score < 0.99;

  if (top.score >= autoMatchThreshold && !isCloseAmbiguity) {
    return {
      status: 'matched',
      product: top.product,
      score: top.score,
      reason: top.reason,
      candidates: scored.slice(0, 5),
    };
  }

  return {
    status: 'ambiguous',
    product: null,
    score: top.score,
    reason: isCloseAmbiguity
      ? 'Multiple plausible inventory products match this item; manual selection required.'
      : 'Candidate match found with partial attributes; please confirm or create new SKU.',
    candidates: scored.slice(0, 5),
  };
}
