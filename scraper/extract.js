// חילוץ מודעות מכל מקור: JSON מוטמע / תגובות רשת / טקסט חופשי
import { findCityInText, regionOfCity } from '../js/geo.js';

const PRICE_KEYS = ['price', 'Price', 'rent', 'monthlyRent', 'monthly_price', 'cost', 'priceValue', 'mehir'];
const SIZE_KEYS = ['squareMeter', 'squareMeters', 'square_meters', 'squaremeter', 'SquareMeter', 'builtSquareMeter', 'area', 'size', 'sqm', 'floorArea', 'Area', 'meters', 'metrage'];
const ID_KEYS = ['token', 'orderId', 'adNumber', 'listingId', 'id', 'Id', 'ID', '_id', 'adId', 'itemId', 'modaaNum', 'linkToken'];

const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

function firstKey(o, keys) {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  return undefined;
}

function textOf(v) {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (isObj(v)) return textOf(v.text ?? v.name ?? v.title ?? v.he ?? v.value ?? v.label ?? '');
  return '';
}

function deepFind(o, rx, depth = 3) {
  if (!isObj(o) || depth < 0) return undefined;
  for (const [k, v] of Object.entries(o)) {
    if (rx.test(k) && (typeof v === 'string' || typeof v === 'number' || isObj(v))) {
      const t = textOf(v);
      if (t) return t;
    }
  }
  for (const v of Object.values(o)) {
    if (isObj(v)) {
      const r = deepFind(v, rx, depth - 1);
      if (r) return r;
    }
  }
  return undefined;
}

export function toNumber(v) {
  if (v == null) return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  if (isObj(v)) return toNumber(v.value ?? v.amount ?? v.text);
  const m = String(v).replace(/[,\s]/g, '').match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function looksLikeListing(o) {
  if (!isObj(o)) return false;
  const hasId = ID_KEYS.some((k) => o[k] != null && (typeof o[k] === 'string' || typeof o[k] === 'number'));
  if (!hasId) return false;
  const hasPrice = PRICE_KEYS.some((k) => k in o) || deepFind(o, /^price$/i, 1) != null;
  const hasSize = SIZE_KEYS.some((k) => k in o) || deepFind(o, /square|sqm|^area$/i, 2) != null;
  const hasAddr = 'address' in o || 'city' in o || 'cityName' in o || 'location' in o || 'addressDetails' in o || 'title' in o;
  return (hasPrice || hasSize) && hasAddr;
}

// סורק עץ JSON ומחזיר אובייקטים שנראים כמו מודעות
export function walkForListings(root, out = [], seen = new Set(), depth = 0) {
  if (depth > 14 || root == null || typeof root !== 'object') return out;
  if (seen.has(root)) return out;
  seen.add(root);
  if (Array.isArray(root)) {
    for (const x of root) walkForListings(x, out, seen, depth + 1);
    return out;
  }
  if (looksLikeListing(root)) {
    out.push(root);
    return out;
  }
  for (const v of Object.values(root)) walkForListings(v, out, seen, depth + 1);
  return out;
}

// נרמול אובייקט JSON גולמי למבנה מודעה אחיד
export function normalizeJson(o, source) {
  const id = String(firstKey(o, ID_KEYS));
  const addr = o.address || o.addressDetails || o.location || {};
  const city = textOf(addr.city) || textOf(o.city) || textOf(o.cityName) || textOf(addr.cityName) || deepFind(o, /^city(Name|Text)?$/i, 3) || '';
  const neighborhood = textOf(addr.neighborhood) || textOf(addr.neighbourhood) || textOf(o.neighborhood) || textOf(o.neighbourhood) || '';
  const street = [textOf(addr.street) || textOf(addr.streetName) || textOf(o.street), textOf(addr.house?.number) || textOf(addr.houseNumber) || ''].filter(Boolean).join(' ');
  const details = o.additionalDetails || o.details || {};
  let size = toNumber(details.squareMeter ?? firstKey(o, SIZE_KEYS) ?? deepFind(o, /square|sqm/i, 3));
  let price = toNumber(firstKey(o, PRICE_KEYS));
  const propertyType = textOf(details.property) || textOf(o.propertyType) || textOf(o.commercialType) || textOf(o.buildingClass) || textOf(o.assetType) || deepFind(o, /^(property|propertyType|assetType)$/i, 3) || '';
  const floorRaw = addr.house?.floor ?? o.floor ?? details.floor ?? deepFind(o, /^floor$/i, 3);
  const description = textOf(o.description) || textOf(o.metaData?.description) || textOf(o.info) || textOf(o.text) || deepFind(o, /description/i, 2) || '';
  const title = textOf(o.title) || [propertyType, street || neighborhood, city].filter(Boolean).join(', ');

  // סוג מפרסם
  let advertiser;
  const adType = String(o.adType || o.sellerType || o.poc?.type || o.publisherType || o.ownerType || '').toLowerCase();
  if (/agen|broker|realtor|office|promot|mekasher/.test(adType)) advertiser = 'agency';
  else if (/private|owner|prati/.test(adType)) advertiser = 'private';
  const agencyName = textOf(o.customer?.agencyName) || textOf(o.agencyName) || textOf(o.poc?.officeName) || textOf(o.poc?.agentName) || textOf(o.officeName) || '';
  if (!advertiser && agencyName) advertiser = 'agency';
  if (o.merchant === true || o.isAgency === true || o.hasAgent === true) advertiser = 'agency';
  if (o.hasAgent === false) advertiser = advertiser || 'private';

  // סוג עסקה
  const dealRaw = String(o.dealType || o.deal || o.transactionType || '').toLowerCase();
  let dealType = /sale|buy|forsale|מכיר/.test(dealRaw) ? 'sale' : /rent|השכר/.test(dealRaw) ? 'rent' : null;

  let url = textOf(o.url) || textOf(o.link) || textOf(o.href) || '';
  if (!url && source.itemUrl) url = source.itemUrl.replace('{id}', encodeURIComponent(id));
  if (url && url.startsWith('/')) url = new URL(url, source.base || source.urls?.[0]).href;

  const images = [];
  const imgSrc = o.metaData?.coverImage || o.coverImage || o.image || o.images?.[0] || o.metaData?.images?.[0];
  if (typeof imgSrc === 'string') images.push(imgSrc);
  else if (isObj(imgSrc) && (imgSrc.url || imgSrc.src)) images.push(imgSrc.url || imgSrc.src);

  const features = [];
  for (const [k, v] of Object.entries(o.inProperty || o.amenities || o.features || {})) {
    if (v === true) features.push(k);
  }
  if (Array.isArray(o.tags)) for (const t of o.tags) { const s = textOf(t); if (s) features.push(s); }

  return finalize({
    id: `${source.id}:${id}`,
    source: source.id,
    url,
    title,
    propertyType,
    city,
    neighborhood,
    street,
    size,
    price,
    floorText: floorRaw != null ? String(textOf(floorRaw)) : '',
    description,
    advertiser,
    agencyName,
    dealType,
    images,
    features,
  });
}

// פענוח טקסט חופשי של כרטיס מודעה
export function parseText(text) {
  const t = String(text || '').replace(/ /g, ' ');
  const r = {};
  const sizeM = t.match(/(\d{1,3}(?:,\d{3})+|\d{2,6})\s*(?:מ["״'׳]?ר|מטר(?:ים)?(?:\s*רבוע(?:ים)?)?|sqm|m²|מ\s*״\s*ר)/i);
  if (sizeM) r.size = toNumber(sizeM[1]);
  const priceM = t.match(/₪\s*([\d,]{1,11})|([\d,]{2,11})\s*(?:₪|ש["״]?ח|שקל)/);
  if (priceM) r.price = toNumber(priceM[1] || priceM[2]);
  if (/למ["״]?ר|לממ["״]?ר|למטר|per\s*sqm/i.test(t)) r.perSqmHint = true;
  const floorM = t.match(/קומה\s*(קרקע|מרתף|-?\d+)/);
  if (floorM) r.floorText = floorM[1];
  if (/(להשכרה|השכרה|לשכירות)/.test(t)) r.dealType = 'rent';
  else if (/(למכירה|מכירה)/.test(t)) r.dealType = 'sale';
  return r;
}

// השלמות ונרמול סופי
export function finalize(l) {
  const fromText = parseText([l.title, l.description].join(' '));
  if (!l.size && fromText.size) l.size = fromText.size;
  if (!l.price && fromText.price) l.price = fromText.price;
  if (!l.floorText && fromText.floorText) l.floorText = fromText.floorText;
  if (!l.dealType && fromText.dealType) l.dealType = fromText.dealType;

  // קומה כמספר
  const ft = String(l.floorText || '');
  if (/קרקע|ground/i.test(ft) || ft === '0') l.floor = 0;
  else if (/מרתף/.test(ft)) l.floor = -1;
  else if (/^-?\d+$/.test(ft.trim())) l.floor = Number(ft.trim());

  // מחיר: ערכי סרק / מחיר למ"ר / מכירה
  if (l.price != null && l.price < 10) l.price = null;
  if (l.size != null && (l.size < 5 || l.size > 100000)) l.size = null;
  if (l.price && l.size && (l.price < 300 || fromText.perSqmHint && l.price < 1000)) {
    l.pricePerSqm = l.price;
    l.price = Math.round(l.price * l.size);
    l.priceIsPerSqm = true;
  }
  if (l.price && !l.dealType && l.price > 1500000) l.dealType = 'sale';
  if (l.price && l.size && !l.pricePerSqm) l.pricePerSqm = Math.round(l.price / l.size);

  if (!l.city) l.city = findCityInText([l.title, l.street, l.neighborhood, l.description].join(' ')) || '';
  l.region = regionOfCity(l.city) || null;
  l.title = String(l.title || '').trim().slice(0, 160) || [l.propertyType, l.city].filter(Boolean).join(', ') || 'מודעה';
  l.description = String(l.description || '').trim().slice(0, 2000);
  return l;
}

// מתבצע בתוך הדפדפן: איסוף כרטיסים לפי קישורים למודעות
export function domCardsScript(itemPattern) {
  const rx = new RegExp(itemPattern);
  const out = [];
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    const href = a.href;
    if (!rx.test(href) || seen.has(href)) continue;
    let el = a;
    let best = a;
    for (let i = 0; i < 6 && el; i++) {
      // עצירה אם ההורה מכיל קישור למודעה אחרת (כדי לא לערבב כרטיסים)
      const others = [...el.querySelectorAll('a[href]')].some((x) => x.href !== href && rx.test(x.href));
      if (others) break;
      const len = (el.innerText || '').length;
      if (len > 30 && len < 1500) best = el;
      if (len >= 1500) break;
      el = el.parentElement;
    }
    const text = (best.innerText || a.innerText || '').trim();
    if (text.length < 10) continue;
    seen.add(href);
    const img = best.querySelector('img');
    out.push({ href, text, img: img ? img.src : '' });
  }
  return out;
}

export function normalizeCard(card, source) {
  const lines = card.text.split('\n').map((s) => s.trim()).filter(Boolean);
  const p = parseText(card.text);
  const idM = card.href.match(/([A-Za-z0-9_-]{5,})\/?(?:[?#].*)?$/) || card.href.match(/(\d{4,})/);
  const title = lines.find((s) => !/^₪|^\d[\d,]*\s*₪/.test(s) && s.length > 3) || '';
  return finalize({
    id: `${source.id}:${idM ? idM[1] : card.href}`,
    source: source.id,
    url: card.href,
    title,
    propertyType: '',
    city: '',
    neighborhood: '',
    street: '',
    size: p.size || null,
    price: p.price || null,
    floorText: p.floorText || '',
    description: lines.slice(1).join(' · ').slice(0, 800),
    dealType: p.dealType || null,
    images: card.img ? [card.img] : [],
    features: [],
  });
}
