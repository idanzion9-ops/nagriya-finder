// לוגיקת התאמה משותפת – רצה גם בדפדפן וגם בסורק (Node)
import { regionOfCity, cityMatches } from './geo.js';

export const DEFAULT_CRITERIA = {
  minSize: 80,
  maxSize: null,
  minPrice: null,
  maxPrice: 12000,
  cities: [],
  regions: ['מרכז והשרון', 'תל אביב והסביבה'],
  advertiser: 'any', // any | private | agency | unknown | private_or_unknown
  propertyTypes: ['מחסן', 'מבנה תעשיה', 'בית מלאכה', 'אולם', 'חנות', 'שטח מסחרי', 'כללי'],
  excludeKeywords: ['קליניקה', 'חדר טיפולים', 'שיתופי', 'חלל עבודה משותף', 'מרתף'],
  requireKeywords: [],
  includeUnknownPrice: true,
  includeUnknownSize: false,
  includeNeighborRegions: true,
  sizeTolerancePct: 15,
  priceTolerancePct: 15,
  minCarpentryScore: 0,
};

// ---------- זיהוי סוג מפרסם ----------
const PRIVATE_RX = /(ללא\s*(דמי\s*)?תיווך|בלי\s*תיווך|לא\s*תיווך|ישירות\s*מה?בעלים|מבעלים|מהבעלים|פרטי(?![֐-׿])|בעל\s*הנכס|ללא\s*עמלה)/;
const AGENCY_RX = /(תיווך|מתווך|מתווכת|נדל["״']?ן\s+\S+|משרד\s+נדל|רי\s*\/?\s*מקס|re\/?max|אנגלו\s*סכסון|century\s*21|קולדוול|coldwell|בלעדיות|דמי\s*תיווך|סוכן|יועץ\s*נדל|אביסון|avison|cbre|jll|colliers|קבוצת\s+\S+\s+נכסים|נכסים\s+בע["״]?מ|נכסים$)/i;

export function detectAdvertiser(listing) {
  if (listing.advertiser === 'agency' || listing.advertiser === 'private') return listing.advertiser;
  const text = [listing.title, listing.description, listing.contactName, listing.agencyName].filter(Boolean).join(' ');
  if (PRIVATE_RX.test(text)) return 'private';
  if (listing.agencyName) return 'agency';
  if (AGENCY_RX.test(text)) return 'agency';
  return 'unknown';
}

export const ADVERTISER_LABEL = { agency: 'משרד תיווך', private: 'פרטי', unknown: 'לא ידוע' };

// ---------- ציון התאמה לנגריה ----------
const CARP_POS = [
  [/קומת?\s*קרקע|קומה\s*0(?!\d)|מפלס\s*הרחוב/, 18, 'קומת קרקע'],
  [/תלת\s*-?\s*פאז|3\s*פאז|3x\d{2,3}|חשמל\s*תעשייתי|\d{2,3}\s*אמפר/i, 18, 'חשמל תלת-פאזי/תעשייתי'],
  [/תקרה\s*גבוהה|גובה\s*(תקרה\s*)?\d|גובה\s*של\s*\d|\d(\.\d)?\s*מ(טר)?\s*גובה/, 12, 'תקרה גבוהה'],
  [/רמפ|פריקה\s*(ו)?טעינה|גישה\s*ל?משאיות|גישה\s*לרכב\s*כבד|דלת\s*גלילה|שער\s*(רחב|חשמלי|גלילה)|תריס\s*גלילה/, 14, 'גישה לפריקה וטעינה / שער רחב'],
  [/אזור\s*(ה)?תעשי|א\.?\s*ת\.?\s|פארק\s*תעשי|אזור\s*מלאכה|קרית\s*מלאכה|מתחם\s*(תעשי|מלאכה)/, 14, 'אזור תעשייה / מלאכה'],
  [/נגרי|מסגרי|בית\s*מלאכה|סדנ[הא]|ייצור|מפעל|תעשי(יה|ה)\s*קלה/, 16, 'מתאים/שימש למלאכה'],
  [/מחסן|אולם|מבנה\s*תעשי|האנגר|הנגר/, 10, 'מחסן / אולם / מבנה תעשייה'],
  [/חני(ה|ות)|חנייה/, 4, 'חניה'],
  [/מבנה\s*נפרד|צמוד\s*קרקע|חצר|שטח\s*פתוח/, 6, 'מבנה נפרד / חצר'],
  [/רישיון\s*עסק|רישוי\s*עסק/, 6, 'מוזכר רישוי עסק'],
  [/מיידי|כניסה\s*מיידית/, 2, 'כניסה מיידית'],
];
const CARP_NEG = [
  [/קומה\s*([1-9]|ראשונה|שנייה|שלישית)(?![\d֐-׿])/, -14, 'לא בקומת קרקע'],
  [/מרתף/, -10, 'מרתף (אוורור/פינוי אבק בעייתי)'],
  [/משרד(ים)?(?![֐-׿])|קליניק|חדר\s*טיפול|מרפאה/, -12, 'נראה כמו משרד/קליניקה'],
  [/בבניין\s*מגורים|מגורים|דירת|יחידת\s*דיור/, -14, 'סמוך למגורים'],
  [/קניון|מרכז\s*מסחרי|מתחם\s*קניות/, -12, 'בקניון/מרכז מסחרי'],
  [/ללא\s*רעש|שקט\s*בלבד|לא\s*ל?מלאכה|לא\s*ל?תעשי/, -20, 'הגבלת רעש/מלאכה'],
  [/שיתופי|co-?working|חלל\s*עבודה\s*משותף/i, -20, 'חלל עבודה משותף'],
];

export function carpentryScore(listing) {
  const text = [listing.title, listing.propertyType, listing.description, (listing.features || []).join(' '), listing.floorText].filter(Boolean).join(' ');
  let score = 30;
  const pros = [];
  const cons = [];
  for (const [rx, w, label] of CARP_POS) if (rx.test(text)) { score += w; pros.push(label); }
  for (const [rx, w, label] of CARP_NEG) if (rx.test(text)) { score += w; cons.push(label); }
  if (listing.floor === 0 && !pros.includes('קומת קרקע')) { score += 18; pros.push('קומת קרקע'); }
  if (typeof listing.floor === 'number' && listing.floor > 0 && !cons.includes('לא בקומת קרקע')) { score -= 14; cons.push(`קומה ${listing.floor}`); }
  if (listing.floor < 0 && !cons.some((c) => c.startsWith('מרתף'))) { score -= 10; cons.push('מרתף'); }
  const s = listing.size;
  if (s) {
    if (s >= 80 && s <= 250) { score += 8; pros.push('גודל מתאים לנגריה קטנה-בינונית'); }
    else if (s > 250) { score += 4; pros.push('שטח גדול (אפשר גם לפצל/להשכיר משנה)'); }
    else if (s < 60) { score -= 15; cons.push('קטן מדי למכונות + חומר גלם'); }
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const label = score >= 75 ? 'מצוין לנגריה' : score >= 55 ? 'מתאים' : score >= 40 ? 'אולי' : 'פחות מתאים';
  return { score, label, pros, cons };
}

// ---------- התאמה לקריטריונים ----------
function rx(words) {
  return words.filter(Boolean).map((w) => w.trim()).filter(Boolean);
}

export function evaluate(listing, c0) {
  const c = { ...DEFAULT_CRITERIA, ...(c0 || {}) };
  const checks = []; // {key, status: pass|near|fail|unknown, msg}
  const text = [listing.title, listing.propertyType, listing.description, listing.city, listing.neighborhood].filter(Boolean).join(' ');

  // סוג עסקה
  if (listing.dealType === 'sale') checks.push({ key: 'deal', status: 'fail', msg: 'למכירה ולא להשכרה' });

  // גודל
  const sizeTol = (c.sizeTolerancePct || 0) / 100;
  if (!listing.size) {
    checks.push({ key: 'size', status: c.includeUnknownSize ? 'pass' : 'unknown', msg: 'גודל לא צוין' });
  } else {
    if (c.minSize && listing.size < c.minSize) {
      checks.push({ key: 'size', status: listing.size >= c.minSize * (1 - sizeTol) ? 'near' : 'fail', msg: `${listing.size} מ"ר – קטן מהמינימום (${c.minSize})` });
    } else if (c.maxSize && listing.size > c.maxSize) {
      checks.push({ key: 'size', status: listing.size <= c.maxSize * (1 + sizeTol) ? 'near' : 'fail', msg: `${listing.size} מ"ר – גדול מהמקסימום (${c.maxSize})` });
    } else checks.push({ key: 'size', status: 'pass' });
  }

  // מחיר (חודשי)
  const priceTol = (c.priceTolerancePct || 0) / 100;
  const price = listing.price;
  if (!price) {
    checks.push({ key: 'price', status: c.includeUnknownPrice ? 'pass' : 'unknown', msg: 'מחיר לא צוין' });
  } else if (c.maxPrice && price > c.maxPrice) {
    checks.push({ key: 'price', status: price <= c.maxPrice * (1 + priceTol) ? 'near' : 'fail', msg: `₪${fmt(price)} – מעל התקציב (₪${fmt(c.maxPrice)})` });
  } else if (c.minPrice && price < c.minPrice) {
    checks.push({ key: 'price', status: 'near', msg: `₪${fmt(price)} – מתחת למינימום שהוגדר` });
  } else checks.push({ key: 'price', status: 'pass' });

  // מיקום
  const hasCities = c.cities && c.cities.length;
  const hasRegions = c.regions && c.regions.length;
  if (hasCities || hasRegions) {
    const region = listing.region || regionOfCity(listing.city);
    const cityOk = hasCities && cityMatches(listing.city, c.cities);
    const regionOk = hasRegions && region && c.regions.includes(region);
    if (cityOk || (!hasCities && regionOk)) checks.push({ key: 'loc', status: 'pass' });
    else if (!listing.city && !region) checks.push({ key: 'loc', status: 'unknown', msg: 'מיקום לא ידוע' });
    else if (hasCities && c.includeNeighborRegions) {
      const cityRegions = new Set(c.cities.map(regionOfCity).filter(Boolean));
      if ((region && cityRegions.has(region)) || regionOk) checks.push({ key: 'loc', status: 'near', msg: `${listing.city || region} – באזור קרוב לערים שבחרת` });
      else checks.push({ key: 'loc', status: 'fail', msg: `${listing.city || region} – מחוץ לאזורים` });
    } else checks.push({ key: 'loc', status: 'fail', msg: `${listing.city || region || ''} – מחוץ לאזורים` });
  }

  // מפרסם
  const adv = listing.advertiser || detectAdvertiser(listing);
  if (c.advertiser && c.advertiser !== 'any') {
    const ok = c.advertiser === 'private_or_unknown' ? adv !== 'agency' : adv === c.advertiser;
    if (!ok) checks.push({ key: 'adv', status: 'fail', msg: `מפרסם: ${ADVERTISER_LABEL[adv]}` });
  }

  // סוג נכס
  if (c.propertyTypes && c.propertyTypes.length && listing.propertyType) {
    const pt = listing.propertyType;
    const ok = c.propertyTypes.some((t) => pt.includes(t) || t.includes(pt) || synonymsMatch(pt, t));
    const bad = /משרד|קליניק|חניון|מגרש|מלון|משותף|נופש/.test(pt) && !c.propertyTypes.some((t) => /משרד/.test(t) && /משרד/.test(pt));
    if (!ok) checks.push({ key: 'type', status: bad ? 'fail' : 'near', msg: `סוג נכס: ${pt}` });
  }

  // מילות מפתח
  const ex = rx(c.excludeKeywords || []).find((w) => text.includes(w));
  if (ex) checks.push({ key: 'kw', status: 'fail', msg: `מכיל "${ex}"` });
  const req = rx(c.requireKeywords || []);
  if (req.length && !req.some((w) => text.includes(w))) checks.push({ key: 'kw', status: 'near', msg: `חסרה מילת מפתח (${req.join(' / ')})` });

  const carp = carpentryScore(listing);
  if (c.minCarpentryScore && carp.score < c.minCarpentryScore) checks.push({ key: 'carp', status: 'near', msg: `ציון נגריה ${carp.score} נמוך מ-${c.minCarpentryScore}` });

  const fails = checks.filter((x) => x.status === 'fail');
  const nears = checks.filter((x) => x.status === 'near' || x.status === 'unknown');
  let level = 'full';
  if (fails.length) level = 'none';
  else if (nears.length > 2) level = 'none';
  else if (nears.length) level = 'near';

  // ציון כולל למיון
  let score = 100 - nears.length * 15 - fails.length * 40;
  score = Math.round(score * 0.6 + carp.score * 0.4);
  return { level, score, reasons: [...fails, ...nears].map((x) => x.msg).filter(Boolean), carpentry: carp, advertiser: adv };
}

const SYN = [
  ['מחסן', 'מחסנים', 'אחסנה', 'storeroom', 'warehouse'],
  ['מבנה תעשיה', 'מבני תעשיה', 'מבנה תעשייה', 'תעשיה', 'תעשייה', 'industrial'],
  ['בית מלאכה', 'מלאכה', 'סדנה'],
  ['אולם', 'אולמות', 'האנגר'],
  ['חנות', 'חנויות', 'שטח מסחרי', 'מסחרי', 'store', 'shop'],
  ['משרד', 'משרדים', 'office'],
];
function synonymsMatch(a, b) {
  return SYN.some((g) => g.some((x) => a.includes(x)) && g.some((x) => b.includes(x)));
}

export function fmt(n) {
  return n == null ? '' : Number(n).toLocaleString('he-IL');
}

// טביעת אצבע של פרטי המודעה – משמשת לזיהוי שינויים ("נקרא" מתבטל אם השתנה)
export function listingHash(l) {
  const s = [l.price || '', l.size || '', norm2(l.title), norm2(l.description).slice(0, 400), norm2(l.city), l.floor ?? '', l.advertiser || ''].join('|');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
function norm2(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}
