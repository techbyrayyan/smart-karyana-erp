import { normalizeUnitName } from './unitConverter.js';

const URDU_SCRIPT_REGEX = /[\u0600-\u06FF]/;

export function hasUrduScript(text) {
  return typeof text === 'string' && URDU_SCRIPT_REGEX.test(text);
}

const PHRASE_TRANSLATIONS = [
  ['walk-in customer', 'عام گاہک'],
  ['general kiryana', 'جنرل کریانہ'],
  ['atta / grains', 'آٹا / اناج'],
  ['daalen / pulses', 'دالیں'],
  ['ghee / cooking oil', 'گھی / کوکنگ آئل'],
  ['spices / masalay', 'مصالحہ جات'],
  ['soaps & detergents', 'صابن اور سرف'],
  ['personal care', 'ذاتی صفائی'],
  ['daal masoor', 'دال مسور'],
  ['masoor daal', 'دال مسور'],
  ['daal chana', 'دال چنا'],
  ['chana daal', 'دال چنا'],
  ['daal moong', 'دال مونگ'],
  ['moong daal', 'دال مونگ'],
  ['daal mash', 'دال ماش'],
  ['mash daal', 'دال ماش'],
  ['daal lobia', 'دال لوبیا'],
  ['lobia daal', 'دال لوبیا'],
  ['safaid chana', 'سفید چنے'],
  ['safaid chanay', 'سفید چنے'],
  ['white chana', 'سفید چنے'],
  ['kalay chana', 'کالے چنے'],
  ['kalay chanay', 'کالے چنے'],
  ['black chana', 'کالے چنے'],
  ['sabit garam masala', 'ثابت گرم مصالحہ'],
  ['garam masala', 'گرم مصالحہ'],
  ['kali mirch', 'کالی مرچ'],
  ['kali mirchain', 'کالی مرچیں'],
  ['black pepper', 'کالی مرچ'],
  ['lal mirch', 'لال مرچ'],
  ['red chili', 'لال مرچ'],
  ['red chilli', 'لال مرچ'],
  ['sabit mirch', 'ثابت مرچ'],
  ['sabit mirchain', 'ثابت مرچیں'],
  ['sufi cooking oil', 'صوفی کوکنگ آئل'],
  ['sufi oil', 'صوفی آئل'],
  ['cooking oil', 'کوکنگ آئل'],
  ['banaspati ghee', 'بناسپتی گھی'],
  ['tapal danedar', 'ٹپال دانی دار'],
  ['super karnal basmati', 'سپر کرنل باسمتی'],
  ['basmati rice', 'باسمتی چاول'],
  ['sella rice', 'سیلا چاول'],
  ['sada chawal', 'سادہ چاول'],
  ['tota chawal', 'ٹوٹا چاول'],
  ['rice tota', 'ٹوٹا چاول'],
  ['soya sauce', 'سویا ساس'],
  ['soy sauce', 'سویا ساس'],
  ['chilli sauce', 'چلی ساس'],
  ['chili sauce', 'چلی ساس'],
  ['lux sabun', 'لکس صابن'],
  ['lux soap', 'لکس صابن'],
  ['dettol soap', 'ڈٹول صابن'],
  ['dettol sabun', 'ڈٹول صابن'],
  ['lifebuoy soap', 'لائف بوائے صابن'],
  ['lifebuoy sabun', 'لائف بوائے صابن'],
  ['dove soap', 'ڈو صابن'],
  ['brown sugar', 'شکر'],
  ['wheat flour', 'آٹا'],
  ['all items', 'تمام اشیاء'],
  ['all products', 'تمام اشیاء'],
];

const WORD_TRANSLATIONS = {
  daal: 'دال',
  dal: 'دال',
  dhal: 'دال',
  daalen: 'دالیں',
  pulses: 'دالیں',
  masoor: 'مسور',
  chana: 'چنا',
  chanay: 'چنے',
  moong: 'مونگ',
  mong: 'مونگ',
  mash: 'ماش',
  lobia: 'لوبیا',
  chawal: 'چاول',
  chawl: 'چاول',
  chaval: 'چاول',
  rice: 'چاول',
  basmati: 'باسمتی',
  super: 'سپر',
  karnal: 'کرنل',
  sella: 'سیلا',
  sada: 'سادہ',
  tota: 'ٹوٹا',
  atta: 'آٹا',
  aata: 'آٹا',
  ata: 'آٹا',
  flour: 'آٹا',
  gandum: 'گندم',
  wheat: 'گندم',
  cheeni: 'چینی',
  chini: 'چینی',
  sugar: 'چینی',
  shakkar: 'شکر',
  shakar: 'شکر',
  gur: 'گڑ',
  ghee: 'گھی',
  ghi: 'گھی',
  banaspati: 'بناسپتی',
  oil: 'آئل',
  tail: 'تیل',
  tel: 'تیل',
  cooking: 'کوکنگ',
  sufi: 'صوفی',
  dalda: 'ڈالڈا',
  habib: 'حبیب',
  mezan: 'میزان',
  kashmir: 'کشمیر',
  namak: 'نمک',
  nimak: 'نمک',
  salt: 'نمک',
  mirch: 'مرچ',
  mirchain: 'مرچیں',
  chili: 'مرچ',
  chilli: 'مرچ',
  lal: 'لال',
  kali: 'کالی',
  kalay: 'کالے',
  safaid: 'سفید',
  white: 'سفید',
  black: 'کالا',
  haldi: 'ہلدی',
  turmeric: 'ہلدی',
  dhania: 'دھنیا',
  coriander: 'دھنیا',
  zeera: 'زیرہ',
  cumin: 'زیرہ',
  masala: 'مصالحہ',
  masalay: 'مصالحہ جات',
  garam: 'گرم',
  sabit: 'ثابت',
  chai: 'چائے',
  chaye: 'چائے',
  tea: 'چائے',
  patti: 'پتی',
  tapal: 'ٹپال',
  danedar: 'دانی دار',
  lipton: 'لپٹن',
  sabun: 'صابن',
  saboon: 'صابن',
  soap: 'صابن',
  lux: 'لکس',
  dettol: 'ڈٹول',
  lifebuoy: 'لائف بوائے',
  dove: 'ڈو',
  surf: 'سرف',
  excel: 'ایکسل',
  ariel: 'ایریل',
  bonus: 'بونس',
  brite: 'برائٹ',
  detergent: 'سرف',
  shampoo: 'شیمپو',
  toothpaste: 'ٹوتھ پیسٹ',
  colgate: 'کولگیٹ',
  doodh: 'دودھ',
  dudh: 'دودھ',
  milk: 'دودھ',
  dahi: 'دہی',
  yogurt: 'دہی',
  makhan: 'مکھن',
  butter: 'مکھن',
  anda: 'انڈا',
  anday: 'انڈے',
  egg: 'انڈا',
  eggs: 'انڈے',
  biscuit: 'بسکٹ',
  biscuits: 'بسکٹ',
  machis: 'ماچس',
  matchbox: 'ماچس',
  macaroni: 'میکرونی',
  pasta: 'پاستا',
  suji: 'سوجی',
  maida: 'میدہ',
  besan: 'بیسن',
  piyaz: 'پیاز',
  onion: 'پیاز',
  lehsan: 'لہسن',
  garlic: 'لہسن',
  adrak: 'ادرک',
  ginger: 'ادرک',
  sauce: 'ساس',
  soya: 'سویا',
  soy: 'سویا',
  ketchup: 'کیچپ',
  vinegar: 'سرکہ',
  sirka: 'سرکہ',
  beverages: 'مشروبات',
  dairy: 'ڈیری',
  snacks: 'سنیکس',
  spices: 'مصالحہ جات',
  grains: 'اناج',
  kiryana: 'کریانہ',
  general: 'جنرل',
  special: 'اسپیشل',
  fresh: 'تازہ',
  all: 'تمام',
};

const UNIT_TO_URDU = {
  KG: 'کلو',
  Gram: 'گرام',
  MG: 'ملی گرام',
  'Half KG': 'آدھا کلو',
  Pao: 'پاؤ',
  'Half Pao': 'آدھا پاؤ',
  'Three Pao': 'تین پاؤ',
  Maund: 'من',
  Liter: 'لیٹر',
  ML: 'ملی لیٹر',
  Piece: 'عدد',
  Packet: 'پیکٹ',
  Dozen: 'درجن',
  'Half Dozen': 'آدھا درجن',
  Box: 'ڈبہ',
  Peti: 'پیٹی',
  Bori: 'بوری',
  'Rs. Amount': 'روپے',
};

/**
 * Translate Roman Urdu / English Kiryana text into Urdu script when Urdu text is missing.
 */
export function toUrduText(text) {
  if (!text || typeof text !== 'string') return '';
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (hasUrduScript(trimmed)) return trimmed;

  let working = trimmed.toLowerCase();
  for (const [phrase, urdu] of PHRASE_TRANSLATIONS) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    working = working.replace(new RegExp(`(^|\\s)${escaped}(?=$|\\s)`, 'gi'), `$1${urdu}`);
  }

  const tokens = working.split(/\s+/).filter(Boolean);
  const translated = tokens.map((tok) => {
    const clean = tok.replace(/[(),.:;]/g, '');
    if (WORD_TRANSLATIONS[clean]) {
      return WORD_TRANSLATIONS[clean];
    }
    return tok;
  });

  const joined = translated.join(' ');
  return hasUrduScript(joined) ? joined : trimmed;
}

/**
 * Return localized product name (Urdu script in 'ur' mode, English/Roman in 'en'/'roman_ur').
 */
export function getLocalizedProductName(productOrItem, language = 'en') {
  if (!productOrItem) return '';
  const englishName = String(
    productOrItem.matchedProductName ||
      productOrItem.name ||
      productOrItem.productName ||
      productOrItem.normalizedName ||
      ''
  ).trim();

  if (language === 'ur') {
    const explicitUrdu = String(
      productOrItem.matchedProductUrdu ||
        productOrItem.nameUrdu ||
        productOrItem.productNameUrdu ||
        ''
    ).trim();
    if (hasUrduScript(explicitUrdu)) {
      return explicitUrdu;
    }
    if (englishName) {
      return toUrduText(englishName);
    }
    return explicitUrdu || '';
  }

  return englishName || String(productOrItem.nameUrdu || productOrItem.productNameUrdu || '').trim();
}

/**
 * Return localized category name in Urdu or English cleanly.
 */
export function getLocalizedCategoryName(categoryOrName, language = 'en') {
  if (!categoryOrName) return '';
  const name = typeof categoryOrName === 'string' ? categoryOrName : categoryOrName.name || '';
  const nameUrdu = typeof categoryOrName === 'object' && categoryOrName ? categoryOrName.nameUrdu || '' : '';

  if (language === 'ur') {
    if (hasUrduScript(nameUrdu)) return nameUrdu.trim();
    if (name.trim().toLowerCase() === 'all') return 'تمام اشیاء';
    return toUrduText(name);
  }
  return name;
}

/**
 * Return localized unit label (handles plain units like "KG", "Dozen", or prefixed forms like "1 KG", "500 Gram").
 */
export function getLocalizedUnitName(unit, language = 'en') {
  if (!unit) return '';
  const raw = String(unit).trim();
  const normalized = normalizeUnitName(raw) || raw;

  if (language !== 'ur') {
    return normalized;
  }

  if (UNIT_TO_URDU[normalized]) {
    return UNIT_TO_URDU[normalized];
  }

  // Handle prefixed forms like "1 KG", "500 Gram", "1 Piece"
  const match = raw.match(/^([\d./]+)\s+(.+)$/);
  if (match) {
    const qtyPart = match[1];
    const unitNorm = normalizeUnitName(match[2]) || match[2];
    const urduUnit = UNIT_TO_URDU[unitNorm] || toUrduText(match[2]);
    return `${qtyPart} ${urduUnit}`;
  }

  return toUrduText(raw);
}

/**
 * Return localized variation/pack description cleanly for POS cart and Urdu receipts.
 */
export function getLocalizedVariationName(variationName, language = 'en') {
  if (!variationName) return '';
  const raw = String(variationName).trim();
  if (language !== 'ur') return raw;
  if (hasUrduScript(raw)) return raw;

  const rsWorth = raw.match(/^Rs\.\s*([\d.]+)\s*worth$/i);
  if (rsWorth) {
    return `${rsWorth[1]} روپے کا سامان`;
  }

  const dozenBreakdown = raw.match(/^([\d.]+)\s+(Dozen|Half Dozen|Piece)\s*\(([\d.]+)\s*pcs\s*@\s*Rs\.\s*([\d.]+)\/pc\)$/i);
  if (dozenBreakdown) {
    const urduUnit = getLocalizedUnitName(dozenBreakdown[2], 'ur');
    return `${dozenBreakdown[1]} ${urduUnit} (${dozenBreakdown[3]} عدد • ${dozenBreakdown[4]} روپے فی عدد)`;
  }

  return getLocalizedUnitName(raw, 'ur');
}
