// סורק ראשי – רץ ב-GitHub Actions כל 12 שעות
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { walkForListings, normalizeJson, domCardsScript, normalizeCard } from './extract.js';
import { evaluate, detectAdvertiser, listingHash, DEFAULT_CRITERIA, fmt, ADVERTISER_LABEL } from '../js/match.js';
import { DEFAULT_SOURCES } from '../js/sources.js';
import { notify } from './notify.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const now = new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (a, b) => a + Math.floor(Math.random() * (b - a));

async function readJson(p, fallback) {
  try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return fallback; }
}

const BLOCK_RX = /(perfdrive|shieldsquare|captcha|are you (a )?human|access denied|radware|bot manager|cf-chl|attention required|אנא אשר שאינך רובוט)/i;

async function scrapeUrl(context, source, url) {
  const page = await context.newPage();
  const jsonRoots = [];
  page.on('response', async (res) => {
    try {
      const ct = res.headers()['content-type'] || '';
      if (!ct.includes('json')) return;
      const u = res.url();
      if (/analytics|google|facebook|doubleclick|hotjar|sentry|segment|optimizely|taboola|outbrain/i.test(u)) return;
      const body = await res.json();
      jsonRoots.push(body);
    } catch { /* ignore */ }
  });
  const result = { url, count: 0, error: null, blocked: false };
  const found = new Map();
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (resp && resp.status() >= 400) result.error = `HTTP ${resp.status()}`;
    await sleep(jitter(3500, 6000));
    // גלילה לטעינת תוכן עצל
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, 1600);
      await sleep(jitter(500, 1000));
    }
    await sleep(1500);
    const html = await page.content();
    const title = await page.title();
    if (BLOCK_RX.test(title) || (BLOCK_RX.test(html.slice(0, 20000)) && html.length < 60000)) {
      result.blocked = true;
      result.error = 'האתר חסם את הסורק (בדיקת רובוט)';
    }

    // 1) JSON מוטמע בדף (__NEXT_DATA__, ld+json, state)
    const embedded = await page.evaluate(() => {
      const out = [];
      for (const s of document.querySelectorAll('script#__NEXT_DATA__, script[type="application/json"], script[type="application/ld+json"]')) {
        try { out.push(JSON.parse(s.textContent)); } catch {}
      }
      for (const k of ['__INITIAL_STATE__', '__APOLLO_STATE__', '__PRELOADED_STATE__', '__NUXT__']) {
        try { if (window[k]) out.push(JSON.parse(JSON.stringify(window[k]))); } catch {}
      }
      return out;
    });
    for (const root of [...embedded, ...jsonRoots]) {
      for (const raw of walkForListings(root)) {
        try {
          const l = normalizeJson(raw, source);
          if (l && l.id && !found.has(l.id)) found.set(l.id, l);
        } catch { /* skip */ }
      }
    }

    // 2) גיבוי: כרטיסים מה-DOM
    if (source.itemPattern) {
      const cards = await page.evaluate(domCardsScript, source.itemPattern);
      const byUrl = new Map([...found.values()].map((l) => [l.url, l]));
      for (const c of cards) {
        const l = normalizeCard(c, source);
        const existing = byUrl.get(l.url);
        if (existing) {
          // השלמת חסרים מהכרטיס
          for (const k of ['size', 'price', 'city', 'floorText']) if (!existing[k] && l[k]) existing[k] = l[k];
          continue;
        }
        if (!found.has(l.id) && (l.size || l.price)) found.set(l.id, l);
      }
    }
  } catch (e) {
    result.error = String(e.message || e).slice(0, 200);
  } finally {
    await page.close().catch(() => {});
  }
  result.count = found.size;
  return { result, listings: [...found.values()] };
}

function pageUrl(url, n, source) {
  if (n === 1) return url;
  const u = new URL(url);
  u.searchParams.set(source.pageParam || 'page', String(n));
  return u.href;
}

async function main() {
  const config = await readJson(path.join(ROOT, 'config.json'), {});
  const criteria = { ...DEFAULT_CRITERIA, ...(config.criteria || {}) };
  const sources = (config.sources && config.sources.length ? config.sources : DEFAULT_SOURCES).map((s) => ({ ...(DEFAULT_SOURCES.find((d) => d.id === s.id) || {}), ...s }));
  const db = await readJson(path.join(DATA, 'listings.json'), { listings: [] });
  const prevStatus = await readJson(path.join(DATA, 'status.json'), { sources: {} });
  const firstRun = !db.listings.length;
  const byId = new Map(db.listings.map((l) => [l.id, l]));

  const browser = await chromium.launch({ headless: true, executablePath: process.env.PW_EXECUTABLE || undefined, args: ['--disable-blink-features=AutomationControlled'] });
  const context = await browser.newContext({
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    viewport: { width: 1366, height: 900 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    extraHTTPHeaders: { 'Accept-Language': 'he-IL,he;q=0.9,en;q=0.8' },
  });
  await context.addInitScript(() => { Object.defineProperty(navigator, 'webdriver', { get: () => undefined }); });

  const status = { lastRun: now, sources: {} };
  const seenThisRun = new Set();
  const okSources = new Set();
  const t0 = Date.now();

  for (const source of sources) {
    if (!source.enabled || !source.urls?.length) {
      status.sources[source.id] = { name: source.name, enabled: false, count: 0, note: source.urls?.length ? 'כבוי' : 'אין כתובות חיפוש' };
      continue;
    }
    const st = { name: source.name, enabled: true, count: 0, urls: [], blocked: false, error: null };
    for (const base of source.urls) {
      for (let n = 1; n <= (source.maxPages || 1); n++) {
        const url = pageUrl(base, n, source);
        console.log(`[${source.id}] ${url}`);
        const { result, listings } = await scrapeUrl(context, source, url);
        st.urls.push(result);
        if (result.blocked) st.blocked = true;
        if (result.error && !st.error) st.error = result.error;
        let fresh = 0;
        for (const l of listings) {
          if (seenThisRun.has(l.id)) continue;
          seenThisRun.add(l.id);
          fresh++;
          mergeListing(byId, l);
        }
        st.count += fresh;
        console.log(`   → ${listings.length} מודעות (${fresh} חדשות בריצה)${result.error ? ' | ' + result.error : ''}`);
        if (!fresh || result.blocked) break; // אין עמודים נוספים
        await sleep(jitter(2500, 5000));
      }
    }
    if (st.count > 0) okSources.add(source.id);
    const prev = prevStatus.sources?.[source.id] || {};
    st.zeroStreak = st.count ? 0 : (prev.zeroStreak || 0) + 1;
    status.sources[source.id] = st;
  }
  await browser.close();

  // מודעות שלא נראו – סימון כלא פעילות אחרי כמה ריצות
  for (const l of byId.values()) {
    if (seenThisRun.has(l.id)) { l.missCount = 0; l.active = true; continue; }
    if (okSources.has(l.source)) {
      l.missCount = (l.missCount || 0) + 1;
      if (l.missCount >= 4) l.active = false;
    }
  }
  // ניקוי מודעות ישנות שירדו לפני יותר מ-60 יום
  const cutoff = Date.now() - 60 * 864e5;
  for (const [id, l] of byId) if (!l.active && new Date(l.lastSeen).getTime() < cutoff) byId.delete(id);

  // הערכה מול הקריטריונים
  const newFull = [];
  const priceDrops = [];
  for (const l of byId.values()) {
    l.advertiser = detectAdvertiser(l);
    const ev = evaluate(l, criteria);
    l.match = { level: ev.level, score: ev.score, reasons: ev.reasons, carpentry: ev.carpentry.score };
    if (l._isNew && ev.level === 'full') newFull.push(l);
    if (l._priceDrop && ev.level !== 'none') priceDrops.push(l);
    delete l._isNew;
    delete l._priceDrop;
  }

  const listings = [...byId.values()].sort((a, b) => (b.firstSeen || '').localeCompare(a.firstSeen || ''));
  status.durationSec = Math.round((Date.now() - t0) / 1000);
  status.totalActive = listings.filter((l) => l.active).length;
  status.newFull = newFull.length;
  status.newTotal = listings.filter((l) => l.firstSeen === now).length;

  await fs.mkdir(DATA, { recursive: true });
  await fs.writeFile(path.join(DATA, 'listings.json'), JSON.stringify({ updated: now, listings }, null, 0));
  await fs.writeFile(path.join(DATA, 'status.json'), JSON.stringify(status, null, 2));
  console.log(`סה"כ פעילות: ${status.totalActive}, חדשות מתאימות: ${newFull.length}, ירידות מחיר: ${priceDrops.length}`);

  // התראות
  const appUrl = process.env.APP_URL || '';
  const msgs = [];
  if (firstRun) {
    const full = listings.filter((l) => l.active && l.match.level === 'full').length;
    msgs.push({ title: 'מנוע הנגריה הופעל 🎉', message: `הסריקה הראשונה הסתיימה. נמצאו ${full} מודעות מתאימות ו-${status.totalActive} מודעות בסך הכל.`, click: appUrl });
  } else {
    for (const l of newFull.slice(0, 8)) msgs.push(listingMsg('מודעה חדשה מתאימה', l, appUrl));
    if (newFull.length > 8) msgs.push({ title: `ועוד ${newFull.length - 8} מודעות חדשות`, message: 'פתח את האפליקציה לרשימה המלאה', click: appUrl });
    for (const l of priceDrops.slice(0, 5)) msgs.push(listingMsg('📉 המחיר ירד', l, appUrl, l.history?.at(-2)?.price));
  }
  for (const [id, st] of Object.entries(status.sources)) {
    if (st.enabled && st.zeroStreak === 3) msgs.push({ title: `⚠️ ${st.name} לא מחזיר תוצאות`, message: st.blocked ? 'האתר חוסם את הסורק. השתמש בכפתור "פתח חיפוש באתר" באפליקציה.' : 'ייתכן שמבנה האתר השתנה או שכתובת החיפוש לא תקינה. בדוק בהגדרות המקורות.', click: appUrl });
  }
  await notify(msgs);
}

function listingMsg(prefix, l, appUrl, oldPrice) {
  const parts = [
    l.size ? `${l.size} מ"ר` : null,
    l.price ? `₪${fmt(l.price)}${oldPrice ? ` (היה ₪${fmt(oldPrice)})` : ''}` : 'מחיר לא צוין',
    l.city,
    ADVERTISER_LABEL[l.advertiser],
    `ציון נגריה ${l.match.carpentry}`,
  ].filter(Boolean);
  return { title: `${prefix} – ${l.sourceName || l.source}`, message: `${l.title}\n${parts.join(' · ')}`, click: l.url || appUrl, appUrl: appUrl ? `${appUrl}#id=${encodeURIComponent(l.id)}` : '' };
}

function mergeListing(byId, l) {
  l.sourceName = DEFAULT_SOURCES.find((s) => s.id === l.source)?.name || l.source;
  const hash = listingHash(l);
  const old = byId.get(l.id);
  if (!old) {
    byId.set(l.id, { ...l, hash, firstSeen: now, lastSeen: now, updatedAt: now, active: true, missCount: 0, history: [{ t: now, price: l.price, size: l.size }], _isNew: true });
    return;
  }
  const merged = { ...old, ...Object.fromEntries(Object.entries(l).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length))) };
  merged.lastSeen = now;
  merged.active = true;
  if (old.hash !== hash) {
    merged.hash = hash;
    merged.updatedAt = now;
    const changes = [];
    if (old.price !== l.price && l.price) changes.push('מחיר');
    if (old.size !== l.size && l.size) changes.push('גודל');
    if ((old.description || '') !== (l.description || '')) changes.push('תיאור');
    merged.lastChange = changes.join(', ') || 'פרטים';
    if (changes.includes('מחיר') || changes.includes('גודל')) {
      merged.history = [...(old.history || []), { t: now, price: l.price, size: l.size }].slice(-20);
      if (old.price && l.price && l.price < old.price) merged._priceDrop = true;
    }
  }
  byId.set(l.id, merged);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
