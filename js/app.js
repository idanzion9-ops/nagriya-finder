import { evaluate, DEFAULT_CRITERIA, ADVERTISER_LABEL, fmt, listingHash, detectAdvertiser } from './match.js';
import { REGIONS, ALL_CITIES, regionOfCity, norm } from './geo.js';
import { DEFAULT_SOURCES, yad2UrlsForRegions, manualLinks } from './sources.js';
import { GUIDE_HTML, LANDLORD_QUESTIONS } from './guide.js';

// ---------------- מצב ----------------
const LS_KEY = 'nagriya-finder-v1';
const S = loadState();
let DATA = { listings: [], updated: null };
let STATUS = { sources: {} };
let REMOTE_CONFIG = null;
let TAB = 'full';
let deferredInstall = null;

function loadState() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { /* ignore */ }
  return {
    criteria: { ...DEFAULT_CRITERIA, ...(s.criteria || {}) },
    sources: s.sources || null,
    read: s.read || {},
    fav: s.fav || {},
    notes: s.notes || {},
    pipe: s.pipe || {},
    qa: s.qa || {},
    hidden: s.hidden || {},
    manual: s.manual || [],
    gh: s.gh || guessRepo(),
    ui: { sort: 'new', adv: 'all', source: 'all', showRead: false, showInactive: false, ...(s.ui || {}) },
    lastVisit: s.lastVisit || null,
    prevVisit: s.prevVisit || null,
    calc: s.calc || { arnona: 60, mgmt: 0 },
  };
}
function save() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch { toast('שגיאה בשמירה מקומית'); }
}
function guessRepo() {
  const h = location.hostname;
  if (h.endsWith('.github.io')) {
    const owner = h.split('.')[0];
    const repo = location.pathname.split('/').filter(Boolean)[0] || `${owner}.github.io`;
    return { owner, repo, branch: 'main', token: '' };
  }
  return { owner: '', repo: '', branch: 'main', token: '' };
}

// ---------------- עזרים ----------------
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '#');
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}
function ago(iso) {
  if (!iso) return '—';
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return 'עכשיו';
  if (d < 3600) return `לפני ${Math.round(d / 60)} דק'`;
  if (d < 86400) return `לפני ${Math.round(d / 3600)} שע'`;
  const days = Math.round(d / 86400);
  return days === 1 ? 'אתמול' : `לפני ${days} ימים`;
}
const srcName = (id) => (allSources().find((s) => s.id === id) || {}).name || (id === 'manual' ? 'הוספה ידנית' : id);
function allSources() {
  const saved = S.sources || REMOTE_CONFIG?.sources || [];
  return DEFAULT_SOURCES.map((d) => ({ ...d, ...(saved.find((s) => s.id === d.id) || {}) }));
}

// ---------------- טעינת נתונים ----------------
async function fetchRepoFile(path) {
  const { owner, repo, branch, token } = S.gh;
  const tries = [];
  if (owner && repo && token) {
    tries.push(() => fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${branch || 'main'}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw+json' }, cache: 'no-store',
    }));
  }
  if (owner && repo) tries.push(() => fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${branch || 'main'}/${path}?t=${Date.now()}`, { cache: 'no-store' }));
  tries.push(() => fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' }));
  for (const t of tries) {
    try {
      const r = await t();
      if (r.ok) return await r.json();
    } catch { /* next */ }
  }
  return null;
}

async function loadData(showToast) {
  $('#statusLine').textContent = 'טוען נתונים…';
  const [d, st, cfg] = await Promise.all([fetchRepoFile('data/listings.json'), fetchRepoFile('data/status.json'), fetchRepoFile('config.json')]);
  if (d) DATA = d;
  if (st) STATUS = st;
  if (cfg) {
    REMOTE_CONFIG = cfg;
    // בפעם הראשונה – לקחת את הקריטריונים מהשרת
    if (!localStorage.getItem(LS_KEY) && cfg.criteria) S.criteria = { ...DEFAULT_CRITERIA, ...cfg.criteria };
  }
  updateStatusLine();
  fillSourceFilter();
  render();
  maybeNotifyLocal();
  if (showToast) toast(d ? 'הנתונים עודכנו' : 'לא הצלחתי לטעון נתונים');
}

function updateStatusLine() {
  const n = DATA.listings.filter((l) => l.active !== false).length;
  const blocked = Object.values(STATUS.sources || {}).filter((s) => s.enabled && (s.blocked || (!s.count && s.error))).length;
  $('#statusLine').textContent = `סריקה אחרונה: ${ago(STATUS.lastRun || DATA.updated)} · ${n} מודעות${blocked ? ` · ⚠️ ${blocked} מקורות בבעיה` : ''}`;
}

// ---------------- חישוב רשימות ----------------
function enriched() {
  const list = [...DATA.listings, ...S.manual];
  const dupMap = new Map();
  for (const l of list) {
    if (!l.size || !l.price) continue;
    const k = `${norm(l.city)}|${l.size}|${l.price}`;
    if (!dupMap.has(k)) dupMap.set(k, []);
    dupMap.get(k).push(l);
  }
  return list.map((l) => {
    const ev = evaluate(l, S.criteria);
    const k = l.size && l.price ? `${norm(l.city)}|${l.size}|${l.price}` : null;
    const dups = k ? dupMap.get(k).filter((x) => x.id !== l.id && x.source !== l.source) : [];
    const readHash = S.read[l.id];
    const hash = l.hash || listingHash(l);
    return {
      ...l,
      hash,
      ev,
      advertiser: ev.advertiser,
      isRead: readHash === hash,
      changedSinceRead: !!readHash && readHash !== hash,
      isNew: S.prevVisit ? (l.firstSeen || '') > S.prevVisit : false,
      dups,
    };
  });
}

function applyFilters(list) {
  const q = norm($('#q').value);
  const u = S.ui;
  return list.filter((l) => {
    if (S.hidden[l.id]) return false;
    if (!u.showInactive && l.active === false) return false;
    if (u.adv !== 'all') {
      if (u.adv === 'private_or_unknown' ? l.advertiser === 'agency' : l.advertiser !== u.adv) return false;
    }
    if (u.source !== 'all' && l.source !== u.source) return false;
    if (q) {
      const hay = norm([l.title, l.city, l.neighborhood, l.street, l.description, l.propertyType, l.agencyName].join(' '));
      if (!q.split(' ').every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

function sortList(list) {
  const s = S.ui.sort;
  const by = {
    new: (a, b) => (b.updatedAt || b.firstSeen || '').localeCompare(a.updatedAt || a.firstSeen || ''),
    score: (a, b) => b.ev.score - a.ev.score,
    carp: (a, b) => b.ev.carpentry.score - a.ev.carpentry.score,
    price: (a, b) => (a.price || 1e12) - (b.price || 1e12),
    ppsqm: (a, b) => (a.pricePerSqm || 1e12) - (b.pricePerSqm || 1e12),
    size: (a, b) => (b.size || 0) - (a.size || 0),
  }[s];
  return list.sort(by);
}

// ---------------- רינדור ----------------
function render() {
  document.querySelectorAll('nav.bottom button').forEach((b) => b.classList.toggle('active', b.dataset.tab === TAB));
  $('#filters').classList.toggle('hidden', ['settings', 'guide'].includes(TAB));
  const all = enriched();
  const visible = applyFilters(all);
  const unread = (l) => !l.isRead;
  $('#bFull').textContent = count(visible.filter((l) => l.ev.level === 'full' && unread(l) && l.active !== false));
  $('#bNear').textContent = count(visible.filter((l) => l.ev.level === 'near' && unread(l) && l.active !== false));

  const v = $('#view');
  if (TAB === 'settings') return renderSettings(v);
  if (TAB === 'guide') { v.innerHTML = GUIDE_HTML; return; }

  let list;
  let title;
  let emptyMsg;
  if (TAB === 'full') {
    list = visible.filter((l) => l.ev.level === 'full');
    title = 'מודעות שעומדות בכל הקריטריונים';
    emptyMsg = 'אין כרגע מודעות שעומדות בכל הקריטריונים. כדאי להציץ בלשונית "כמעט".';
  } else if (TAB === 'near') {
    list = visible.filter((l) => l.ev.level === 'near');
    title = 'קרובות לקריטריונים (בלי התראה) – עם הסבר מה חסר';
    emptyMsg = 'אין מודעות קרובות כרגע.';
  } else if (TAB === 'saved') {
    list = all.filter((l) => S.fav[l.id] || S.pipe[l.id] || S.notes[l.id]);
    title = 'מודעות ששמרת / שאתה בתהליך מולן';
    emptyMsg = 'עוד לא שמרת מודעות. לחץ ⭐ על מודעה כדי לשמור אותה כאן.';
  } else {
    list = visible;
    title = 'כל המודעות שנאספו';
    emptyMsg = 'עדיין אין מודעות. הסורק רץ כל 12 שעות – או לחץ ⟳ כדי להריץ עכשיו.';
  }
  const readCount = TAB === 'saved' ? 0 : list.filter((l) => l.isRead).length;
  if (!S.ui.showRead && TAB !== 'saved') list = list.filter(unread);
  sortList(list);

  const unreadInView = list.filter(unread).length;
  v.innerHTML = `
    <div class="section-title"><span>${title} · ${list.length}${readCount && !S.ui.showRead ? ` (+${readCount} נקראו)` : ''}</span>
      ${unreadInView && TAB !== 'saved' ? '<button class="btn" id="markAll" style="padding:4px 10px;font-size:12px">סמן הכל כנקרא</button>' : ''}</div>
    ${list.length ? list.map(cardHtml).join('') : `<div class="empty"><div class="big">${TAB === 'saved' ? '⭐' : '🪵'}</div>${emptyMsg}</div>`}
    ${TAB === 'all' || TAB === 'full' ? manualLinksHtml() : ''}`;
  const ma = $('#markAll');
  if (ma) ma.onclick = () => { list.forEach((l) => (S.read[l.id] = l.hash)); save(); render(); toast('סומנו כנקראו'); };
  bindCards(v, list);
}
const count = (arr) => (arr.length ? String(arr.length) : '');

function manualLinksHtml() {
  return `<div class="panel" style="margin-top:14px"><h2>🔗 חיפוש ידני במקורות נוספים</h2>
    <p class="small">אתרים שלא נסרקים אוטומטית (פייסבוק, WinWin, הומלס). מצאת שם משהו? הוסף אותו ידנית בהגדרות כדי לעקוב.</p>
    <div class="links">${manualLinks(S.criteria).map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>`).join('')}</div></div>`;
}

function carpTag(score) {
  const cls = score >= 70 ? 'carp-hi' : score >= 50 ? 'carp-mid' : 'carp-lo';
  return `<span class="tag ${cls}" title="ציון התאמה לנגריה">🪚 ${score}</span>`;
}

function priceChange(l) {
  const h = l.history || [];
  if (h.length < 2) return '';
  const a = h[h.length - 2].price;
  const b = h[h.length - 1].price;
  if (!a || !b || a === b) return '';
  return b < a ? `<span class="tag down">📉 ירד מ-₪${fmt(a)}</span>` : `<span class="tag upd">📈 עלה מ-₪${fmt(a)}</span>`;
}

function cardHtml(l) {
  const img = l.images && l.images[0];
  const place = [l.neighborhood, l.city].filter(Boolean).join(', ');
  return `<article class="card ${l.isRead ? 'read' : ''}" data-id="${esc(l.id)}">
    <div class="body" data-open>
      <div class="price">${l.price ? `₪${fmt(l.price)}` : 'מחיר לא צוין'}${l.priceIsPerSqm ? ' <span class="small">(מחושב מ-₪' + fmt(l.pricePerSqm) + ' למ"ר)</span>' : ''}</div>
      <h3>${esc(l.title)}</h3>
      <div class="meta">
        <span><b>${l.size ? fmt(l.size) + ' מ"ר' : '? מ"ר'}</b></span>
        ${l.pricePerSqm && !l.priceIsPerSqm ? `<span>₪${fmt(l.pricePerSqm)} למ"ר</span>` : ''}
        ${place ? `<span>📍 ${esc(place)}</span>` : ''}
        ${l.floorText ? `<span>קומה ${l.floor === 0 ? 'קרקע' : esc(l.floorText)}</span>` : ''}
        <span>${ago(l.firstSeen)}</span>
      </div>
      <div class="tags">
        ${l.isNew ? '<span class="tag new">חדש</span>' : ''}
        ${l.changedSinceRead ? `<span class="tag upd">עודכן${l.lastChange ? ': ' + esc(l.lastChange) : ''}</span>` : ''}
        ${priceChange(l)}
        ${l.active === false ? '<span class="tag gone">ירדה מהאתר</span>' : ''}
        <span class="tag src">${esc(srcName(l.source))}</span>
        <span class="tag ${l.advertiser}">${ADVERTISER_LABEL[l.advertiser]}${l.agencyName ? ' · ' + esc(l.agencyName) : ''}</span>
        ${carpTag(l.ev.carpentry.score)}
        ${l.propertyType ? `<span class="tag">${esc(l.propertyType)}</span>` : ''}
        ${l.dups.length ? `<span class="tag" title="אותה מודעה כנראה מופיעה גם במקור אחר">🔁 גם ב${esc([...new Set(l.dups.map((d) => srcName(d.source)))].join(', '))}</span>` : ''}
        ${S.pipe[l.id] ? `<span class="tag upd">${esc(PIPE[S.pipe[l.id]])}</span>` : ''}
      </div>
      ${l.ev.level !== 'full' && l.ev.reasons.length ? `<div class="reasons">⚠️ ${l.ev.reasons.map(esc).join(' · ')}</div>` : ''}
    </div>
    ${img ? `<img class="thumb" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" data-open />` : ''}
    <div class="actions">
      <a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener" data-act="openurl">🔗 למודעה</a>
      <button data-act="read" class="${l.isRead ? 'on' : ''}">${l.isRead ? '✓ נקרא' : '👁 סמן נקרא'}</button>
      <button data-act="fav" class="${S.fav[l.id] ? 'on' : ''}">${S.fav[l.id] ? '★ שמור' : '☆ שמור'}</button>
      <button data-act="hide" title="הסתר לצמיתות">🗑</button>
    </div>
  </article>`;
}

function bindCards(root, list) {
  const map = new Map(list.map((l) => [l.id, l]));
  root.querySelectorAll('.card').forEach((el) => {
    const l = map.get(el.dataset.id);
    if (!l) return;
    el.querySelectorAll('[data-open]').forEach((x) => (x.onclick = () => openDetail(l)));
    el.querySelector('[data-act=read]').onclick = () => toggleRead(l);
    el.querySelector('[data-act=fav]').onclick = () => { S.fav[l.id] ? delete S.fav[l.id] : (S.fav[l.id] = true); save(); render(); };
    el.querySelector('[data-act=hide]').onclick = () => {
      S.hidden[l.id] = true; S.read[l.id] = l.hash; save(); render();
      toast('המודעה הוסתרה (ניתן לשחזר בהגדרות)');
    };
  });
}

function toggleRead(l) {
  if (l.isRead) delete S.read[l.id];
  else S.read[l.id] = l.hash;
  save();
  render();
}

// ---------------- חלון פרטים ----------------
const PIPE = { '': '— סטטוס —', candidate: '🤔 מועמד', called: '📞 דיברתי', visit: '🗓 נקבע ביקור', visited: '👀 ביקרתי', offer: '🤝 במשא ומתן', rejected: '❌ נפסל' };

function openDetail(l) {
  const c = l.ev.carpentry;
  const qa = S.qa[l.id] || {};
  const addr = [l.street, l.neighborhood, l.city].filter(Boolean).join(', ');
  const mapQ = encodeURIComponent(addr || l.title);
  const share = encodeURIComponent(`${l.title}\n${l.size ? l.size + ' מ"ר' : ''} ${l.price ? '₪' + fmt(l.price) : ''} ${l.city || ''}\n${l.url || ''}`);
  const calc = S.calc;
  const body = `
  <div class="dlg-head"><h2>${esc(l.title)}</h2><button class="dlg-close" data-close>✕</button></div>
  <div class="dlg-content">
    ${l.images?.[0] ? `<img class="hero" src="${esc(l.images[0])}" alt="" referrerpolicy="no-referrer" onerror="this.remove()" />` : ''}
    <dl class="kv">
      <dt>מחיר</dt><dd>${l.price ? '₪' + fmt(l.price) + ' לחודש' : 'לא צוין'}${l.pricePerSqm ? ` · ₪${fmt(l.pricePerSqm)} למ"ר` : ''}</dd>
      <dt>גודל</dt><dd>${l.size ? fmt(l.size) + ' מ"ר' : 'לא צוין'}</dd>
      <dt>מיקום</dt><dd>${esc(addr || '—')}${l.region || regionOfCity(l.city) ? ` <span class="small">(${esc(l.region || regionOfCity(l.city))})</span>` : ''}</dd>
      ${l.floorText ? `<dt>קומה</dt><dd>${l.floor === 0 ? 'קרקע' : esc(l.floorText)}</dd>` : ''}
      ${l.propertyType ? `<dt>סוג נכס</dt><dd>${esc(l.propertyType)}</dd>` : ''}
      <dt>מפרסם</dt><dd>${ADVERTISER_LABEL[l.advertiser]}${l.agencyName ? ' – ' + esc(l.agencyName) : ''}</dd>
      <dt>מקור</dt><dd>${esc(srcName(l.source))}${l.dups.length ? ` · גם ב: ${l.dups.map((d) => `<a href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener">${esc(srcName(d.source))}</a>`).join(', ')}` : ''}</dd>
      <dt>נמצא</dt><dd>${l.firstSeen ? new Date(l.firstSeen).toLocaleString('he-IL') : '—'}${l.updatedAt && l.updatedAt !== l.firstSeen ? ` · עודכן ${ago(l.updatedAt)}` : ''}</dd>
      <dt>התאמה</dt><dd>${{ full: '✅ מלאה', near: '🟡 קרובה', none: '⛔ לא מתאים' }[l.ev.level]}${l.ev.reasons.length ? ' – ' + l.ev.reasons.map(esc).join(' · ') : ''}</dd>
    </dl>
    <div class="btn-row">
      <a class="btn primary" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">🔗 פתח מודעה</a>
      <button class="btn" data-act="read">${l.isRead ? 'סמן כלא נקרא' : '👁 סמן כנקרא'}</button>
      <button class="btn" data-act="fav">${S.fav[l.id] ? '★ הסר משמורים' : '☆ שמור'}</button>
      <a class="btn" href="https://waze.com/ul?q=${mapQ}" target="_blank" rel="noopener">🚗 Waze</a>
      <a class="btn" href="https://www.google.com/maps/search/?api=1&query=${mapQ}" target="_blank" rel="noopener">🗺 מפה</a>
      <a class="btn" href="https://wa.me/?text=${share}" target="_blank" rel="noopener">💬 שתף</a>
    </div>

    <h3>🪚 ציון נגריה: ${c.score}/100 – ${c.label}</h3>
    <div class="meter"><i style="width:${c.score}%"></i></div>
    <div class="proscons">
      <div><b class="ok">יתרונות</b><ul>${c.pros.map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="small">לא זוהו מהטקסט</li>'}</ul></div>
      <div><b class="bad">חסרונות</b><ul>${c.cons.map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="small">לא זוהו מהטקסט</li>'}</ul></div>
    </div>

    ${l.description ? `<h3>תיאור</h3><div class="desc">${esc(l.description)}</div>` : ''}

    ${(l.history || []).length > 1 ? `<h3>היסטוריית מחיר</h3><ul class="small">${l.history.map((h) => `<li>${new Date(h.t).toLocaleDateString('he-IL')}: ${h.price ? '₪' + fmt(h.price) : '—'}${h.size ? ' · ' + h.size + ' מ"ר' : ''}</li>`).join('')}</ul>` : ''}

    <h3>💰 עלות חודשית משוערת</h3>
    <div class="calc">
      <div class="field"><label>שכירות ₪</label><input id="cRent" type="number" value="${l.price || ''}" /></div>
      <div class="field"><label>ארנונה ₪/מ"ר לשנה</label><input id="cArn" type="number" value="${calc.arnona}" /></div>
      <div class="field"><label>ניהול ₪/חודש</label><input id="cMgmt" type="number" value="${calc.mgmt}" /></div>
    </div>
    <div class="calc-total" id="cTotal"></div>
    <div class="small">ארנונה לנכסי מלאכה/תעשייה משתנה מאוד בין רשויות – בדוק בצו הארנונה של העירייה. לא כולל מע"מ.</div>

    <h3>📋 מעקב</h3>
    <div class="field"><select id="dPipe">${Object.entries(PIPE).map(([k, v]) => `<option value="${k}" ${S.pipe[l.id] === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div class="field"><label>הערות שלי</label><textarea id="dNotes" class="rtl" placeholder="שם איש קשר, טלפון, מה נאמר בשיחה…">${esc(S.notes[l.id] || '')}</textarea></div>

    <h3>📞 שאלות לבעל הנכס</h3>
    <div class="checklist">${LANDLORD_QUESTIONS.map((q, i) => `<label><input type="checkbox" data-qa="${i}" ${qa[i] ? 'checked' : ''}/> <span>${esc(q)}</span></label>`).join('')}</div>
  </div>`;
  const dlg = $('#dlg');
  $('#dlgBody').innerHTML = body;
  const close = () => { dlg.close(); render(); };
  $('[data-close]', dlg).onclick = close;
  $('[data-act=read]', dlg).onclick = () => { toggleRead(l); close(); };
  $('[data-act=fav]', dlg).onclick = () => { S.fav[l.id] ? delete S.fav[l.id] : (S.fav[l.id] = true); save(); close(); };
  $('#dPipe').onchange = (e) => { e.target.value ? (S.pipe[l.id] = e.target.value) : delete S.pipe[l.id]; save(); };
  $('#dNotes').oninput = (e) => { e.target.value.trim() ? (S.notes[l.id] = e.target.value) : delete S.notes[l.id]; save(); };
  dlg.querySelectorAll('[data-qa]').forEach((cb) => (cb.onchange = () => {
    S.qa[l.id] = S.qa[l.id] || {};
    S.qa[l.id][cb.dataset.qa] = cb.checked;
    save();
  }));
  const recalc = () => {
    const rent = +$('#cRent').value || 0;
    const arn = +$('#cArn').value || 0;
    const mg = +$('#cMgmt').value || 0;
    S.calc = { arnona: arn, mgmt: mg };
    save();
    const arnMonth = l.size ? Math.round((arn * l.size) / 12) : 0;
    $('#cTotal').textContent = `סה"כ ≈ ₪${fmt(rent + arnMonth + mg)} לחודש${l.size ? ` (ארנונה ≈ ₪${fmt(arnMonth)})` : ''}`;
  };
  ['#cRent', '#cArn', '#cMgmt'].forEach((s) => ($(s).oninput = recalc));
  recalc();
  dlg.onclose = () => { if (location.hash.startsWith('#id=')) history.replaceState(null, '', location.pathname); };
  dlg.showModal();
}

// ---------------- הגדרות ----------------
function renderSettings(v) {
  const c = S.criteria;
  const sources = allSources();
  const st = STATUS.sources || {};
  v.innerHTML = `
  <div class="panel">
    <h2>🎯 קריטריונים לחיפוש</h2>
    <div class="grid2">
      <div class="field"><label>גודל מינימלי (מ"ר)</label><input id="cMin" type="number" value="${c.minSize ?? ''}" /></div>
      <div class="field"><label>גודל מקסימלי (מ"ר)</label><input id="cMax" type="number" value="${c.maxSize ?? ''}" placeholder="ללא הגבלה" /></div>
      <div class="field"><label>מחיר מינימלי ₪</label><input id="cPmin" type="number" value="${c.minPrice ?? ''}" placeholder="ללא" /></div>
      <div class="field"><label>מחיר מקסימלי ₪ לחודש</label><input id="cPmax" type="number" value="${c.maxPrice ?? ''}" placeholder="ללא הגבלה" /></div>
    </div>
    <div class="field"><label>אזורים</label><div class="check-grid" id="cRegions">${REGIONS.map((r) => `<label><input type="checkbox" value="${r}" ${c.regions.includes(r) ? 'checked' : ''}/>${r}</label>`).join('')}</div></div>
    <div class="field"><label>ערים ספציפיות (אם נבחרו – רק הן נחשבות "התאמה מלאה", והאזור שלהן נחשב "כמעט")</label>
      <input id="cCityIn" list="cityList" placeholder="הקלד עיר ולחץ Enter" />
      <datalist id="cityList">${ALL_CITIES.map((x) => `<option value="${x}">`).join('')}</datalist>
      <div class="chips" id="cCities">${c.cities.map((x) => `<span class="chip" data-city="${esc(x)}">${esc(x)} ✕</span>`).join('')}</div>
    </div>
    <div class="field"><label>סוג מפרסם (להתראות ולהתאמה)</label>
      <select id="cAdv">
        ${[['any', 'הכל'], ['private', 'פרטי בלבד'], ['private_or_unknown', 'פרטי או לא ידוע'], ['agency', 'משרד תיווך בלבד'], ['unknown', 'לא ידוע בלבד']].map(([k, t]) => `<option value="${k}" ${c.advertiser === k ? 'selected' : ''}>${t}</option>`).join('')}
      </select></div>
    <div class="field"><label>סוגי נכס רצויים</label><div class="check-grid" id="cTypes">${['מחסן', 'מבנה תעשיה', 'בית מלאכה', 'אולם', 'חנות', 'שטח מסחרי', 'משרד', 'כללי'].map((t) => `<label><input type="checkbox" value="${t}" ${c.propertyTypes.includes(t) ? 'checked' : ''}/>${t}</label>`).join('')}</div></div>
    <div class="field"><label>מילים שפוסלות מודעה (מופרד בפסיקים)</label><input id="cEx" value="${esc(c.excludeKeywords.join(', '))}" /></div>
    <div class="field"><label>חייב לכלול אחת מהמילים (אופציונלי)</label><input id="cReq" value="${esc(c.requireKeywords.join(', '))}" placeholder="למשל: קרקע, תלת פאזי" /></div>
    <div class="grid2">
      <div class="field"><label>סטייה מותרת ל"כמעט" בגודל: <b id="tolSv">${c.sizeTolerancePct}%</b></label><input id="cTolS" type="range" min="0" max="40" step="5" value="${c.sizeTolerancePct}" /></div>
      <div class="field"><label>סטייה מותרת ל"כמעט" במחיר: <b id="tolPv">${c.priceTolerancePct}%</b></label><input id="cTolP" type="range" min="0" max="40" step="5" value="${c.priceTolerancePct}" /></div>
    </div>
    <div class="field"><label>ציון נגריה מינימלי (0 = ללא): <b id="minCv">${c.minCarpentryScore}</b></label><input id="cMinC" type="range" min="0" max="80" step="5" value="${c.minCarpentryScore}" /></div>
    <div class="check-grid">
      <label><input type="checkbox" id="cUP" ${c.includeUnknownPrice ? 'checked' : ''}/>מודעה בלי מחיר = מתאימה</label>
      <label><input type="checkbox" id="cUS" ${c.includeUnknownSize ? 'checked' : ''}/>מודעה בלי גודל = מתאימה</label>
      <label><input type="checkbox" id="cNb" ${c.includeNeighborRegions ? 'checked' : ''}/>ערים סמוכות ב"כמעט"</label>
    </div>
    <div class="btn-row">
      <button class="btn primary" id="saveCrit">💾 שמור</button>
      <button class="btn dark" id="syncCrit">☁️ שמור + עדכן את הסורק</button>
      <button class="btn" id="resetCrit">איפוס לברירת מחדל</button>
    </div>
    <p class="small">"שמור" משנה את התצוגה במכשיר הזה. "עדכן את הסורק" שומר את הקריטריונים והמקורות במאגר בגיטהאב (config.json) – לפיהם נשלחות ההתראות – ומפעיל סריקה מיידית. דורש טוקן (למטה).</p>
  </div>

  <div class="panel">
    <h2>🌐 מקורות חיפוש</h2>
    <div class="hint">הכי אמין: להיכנס לאתר, לסנן שם (השכרה, מחסנים/מבני תעשייה, אזור, 80+ מ"ר), להעתיק את כתובת הדף ולהדביק כאן. שורה לכל כתובת.</div>
    ${sources.map((s) => {
      const ss = st[s.id];
      let stTxt = '<span class="small">עוד לא נסרק</span>';
      if (ss) {
        if (!ss.enabled) stTxt = `<span class="small">${esc(ss.note || 'כבוי')}</span>`;
        else if (ss.blocked) stTxt = '<span class="bad">⛔ האתר חוסם את הסורק – השתמש בכפתור "פתח באתר"</span>';
        else if (ss.count) stTxt = `<span class="ok">✓ ${ss.count} מודעות בסריקה האחרונה</span>`;
        else stTxt = `<span class="warn">⚠️ 0 תוצאות${ss.error ? ' – ' + esc(ss.error) : ''}</span>`;
      }
      return `<div class="field" data-src="${s.id}" style="border-top:1px solid var(--line);padding-top:10px">
        <label style="display:flex;justify-content:space-between;gap:8px;color:var(--ink)"><span><input type="checkbox" class="sEn" ${s.enabled ? 'checked' : ''}/> <b>${esc(s.name)}</b></span><a href="${esc(s.siteUrl)}" target="_blank" rel="noopener">פתח באתר ↗</a></label>
        <div class="src-status">${stTxt}</div>
        <textarea class="sUrls" placeholder="https://...">${esc((s.urls || []).join('\n'))}</textarea>
        <label>מספר עמודים לסרוק לכל כתובת: <input class="sPages" type="number" min="1" max="10" value="${s.maxPages || 1}" style="width:70px" /></label>
      </div>`;
    }).join('')}
    <div class="btn-row">
      <button class="btn" id="yad2Auto">בנה כתובות יד2 לפי האזורים שבחרתי</button>
      <button class="btn" id="srcReset">שחזר ברירת מחדל</button>
    </div>
    <p class="small">השינויים במקורות נשמרים עם כפתור "שמור + עדכן את הסורק" למעלה.</p>
  </div>

  <div class="panel">
    <h2>🔔 התראות לטלפון</h2>
    <p>הסורק רץ אוטומטית כל 12 שעות, ושולח <b>התראה ישירות מהאפליקציה</b> (כמו כל אפליקציה רגילה) על מודעות חדשות שעומדות בכל הקריטריונים ועל ירידות מחיר. על מודעות "כמעט" לא נשלחת התראה.</p>
    <div id="pushState" class="src-status">בודק…</div>
    <div class="btn-row">
      <button class="btn primary" id="pushOn">🔔 הפעל התראות במכשיר הזה</button>
      <button class="btn" id="pushTest">שלח התראת בדיקה</button>
      <button class="btn" id="pushOff">בטל במכשיר הזה</button>
    </div>
    <p class="small">דורש: האפליקציה מותקנת במסך הבית (באייפון חובה, באנדרואיד מומלץ) + טוקן מוגדר בחלק "חיבור לגיטהאב" למטה.</p>
  </div>

  <div class="panel">
    <h2>🔑 חיבור לגיטהאב</h2>
    <div class="grid2">
      <div class="field"><label>שם משתמש (owner)</label><input id="gOwner" value="${esc(S.gh.owner)}" dir="ltr" /></div>
      <div class="field"><label>שם המאגר (repo)</label><input id="gRepo" value="${esc(S.gh.repo)}" dir="ltr" /></div>
    </div>
    <div class="field"><label>טוקן (Fine-grained, הרשאות Contents + Actions: Read and write)</label><input id="gTok" type="password" value="${esc(S.gh.token)}" dir="ltr" placeholder="github_pat_..." /></div>
    <div class="btn-row"><button class="btn primary" id="gSave">שמור חיבור</button><button class="btn" id="gTest">בדוק חיבור</button></div>
    <p class="small">הטוקן נשמר רק במכשיר הזה (localStorage) ומשמש לעדכון הקריטריונים ולהפעלת סריקה מיידית. בלי טוקן האפליקציה עדיין מציגה את המודעות.</p>
  </div>

  <div class="panel">
    <h2>➕ הוספת מודעה ידנית</h2>
    <p class="small">מצאת משהו בפייסבוק / שלט ברחוב? הוסף כדי לעקוב אחריו יחד עם השאר.</p>
    <div class="field"><label>כותרת</label><input id="mTitle" /></div>
    <div class="grid2">
      <div class="field"><label>עיר</label><input id="mCity" list="cityList" /></div>
      <div class="field"><label>גודל מ"ר</label><input id="mSize" type="number" /></div>
      <div class="field"><label>מחיר ₪</label><input id="mPrice" type="number" /></div>
      <div class="field"><label>מפרסם</label><select id="mAdv"><option value="unknown">לא ידוע</option><option value="private">פרטי</option><option value="agency">תיווך</option></select></div>
    </div>
    <div class="field"><label>קישור</label><input id="mUrl" dir="ltr" /></div>
    <div class="field"><label>תיאור</label><textarea id="mDesc" class="rtl"></textarea></div>
    <button class="btn primary" id="mAdd">הוסף</button>
    ${S.manual.length ? `<p class="small">${S.manual.length} מודעות ידניות. <a href="#" id="mClear">מחק את כולן</a></p>` : ''}
  </div>

  <div class="panel">
    <h2>💾 נתונים</h2>
    <div class="btn-row">
      <button class="btn" id="expCsv">ייצוא מודעות ל-CSV</button>
      <button class="btn" id="expState">גיבוי הסימונים שלי</button>
      <label class="btn">שחזור גיבוי<input id="impState" type="file" accept="application/json" hidden /></label>
      <button class="btn" id="unhide">שחזר ${Object.keys(S.hidden).length} מוסתרות</button>
      <button class="btn" id="clearRead">נקה את כל סימוני "נקרא"</button>
    </div>
  </div>`;
  bindSettings(v);
}

function readCriteriaForm() {
  const list = (s) => s.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
  const num = (id) => { const x = $(id).value; return x === '' ? null : Number(x); };
  return {
    ...S.criteria,
    minSize: num('#cMin'),
    maxSize: num('#cMax'),
    minPrice: num('#cPmin'),
    maxPrice: num('#cPmax'),
    regions: [...document.querySelectorAll('#cRegions input:checked')].map((x) => x.value),
    cities: [...document.querySelectorAll('#cCities .chip')].map((x) => x.dataset.city),
    advertiser: $('#cAdv').value,
    propertyTypes: [...document.querySelectorAll('#cTypes input:checked')].map((x) => x.value),
    excludeKeywords: list($('#cEx').value),
    requireKeywords: list($('#cReq').value),
    sizeTolerancePct: +$('#cTolS').value,
    priceTolerancePct: +$('#cTolP').value,
    minCarpentryScore: +$('#cMinC').value,
    includeUnknownPrice: $('#cUP').checked,
    includeUnknownSize: $('#cUS').checked,
    includeNeighborRegions: $('#cNb').checked,
  };
}
function readSourcesForm() {
  return [...document.querySelectorAll('[data-src]')].map((el) => ({
    id: el.dataset.src,
    enabled: $('.sEn', el).checked,
    urls: $('.sUrls', el).value.split(/\n+/).map((x) => x.trim()).filter((x) => /^https?:\/\//.test(x)),
    maxPages: Math.max(1, Math.min(10, +$('.sPages', el).value || 1)),
  }));
}

function bindSettings(v) {
  const addCity = () => {
    const val = $('#cCityIn').value.trim();
    if (!val) return;
    const chips = $('#cCities');
    if (![...chips.children].some((x) => x.dataset.city === val)) {
      chips.insertAdjacentHTML('beforeend', `<span class="chip" data-city="${esc(val)}">${esc(val)} ✕</span>`);
    }
    $('#cCityIn').value = '';
  };
  $('#cCityIn').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); addCity(); } };
  $('#cCityIn').onchange = addCity;
  $('#cCities').onclick = (e) => { if (e.target.dataset.city) e.target.remove(); };
  $('#cTolS').oninput = (e) => ($('#tolSv').textContent = e.target.value + '%');
  $('#cTolP').oninput = (e) => ($('#tolPv').textContent = e.target.value + '%');
  $('#cMinC').oninput = (e) => ($('#minCv').textContent = e.target.value);

  $('#saveCrit').onclick = () => { S.criteria = readCriteriaForm(); S.sources = readSourcesForm(); save(); toast('נשמר במכשיר'); };
  $('#resetCrit').onclick = () => { S.criteria = { ...DEFAULT_CRITERIA }; save(); render(); toast('אופס לברירת מחדל'); };
  $('#syncCrit').onclick = async () => {
    S.criteria = readCriteriaForm();
    S.sources = readSourcesForm();
    // אם כתובות יד2 הן האוטומטיות – לעדכן לפי האזורים שנבחרו
    const y = S.sources.find((x) => x.id === 'yad2');
    if (y && y.urls.every((u) => /^https:\/\/www\.yad2\.co\.il\/realestate\/commercial\/[a-z-]+$/.test(u))) y.urls = yad2UrlsForRegions(S.criteria.regions);
    save();
    await pushConfig();
  };
  $('#yad2Auto').onclick = () => {
    const regions = [...document.querySelectorAll('#cRegions input:checked')].map((x) => x.value);
    const ta = $('[data-src=yad2] .sUrls');
    ta.value = yad2UrlsForRegions(regions).join('\n');
    toast('נבנו כתובות יד2 לפי האזורים');
  };
  $('#srcReset').onclick = () => { S.sources = null; save(); render(); toast('המקורות שוחזרו'); };

  $('#pushOn').onclick = () => pushSubscribe();
  $('#pushOff').onclick = () => pushUnsubscribe();
  $('#pushTest').onclick = async () => {
    try {
      await gh(`/repos/${S.gh.owner}/${S.gh.repo}/actions/workflows/search.yml/dispatches`, { method: 'POST', body: JSON.stringify({ ref: S.gh.branch || 'main', inputs: { test_push: true } }) });
      toast('נשלח – ההתראה תגיע תוך כ-2 דקות', 4000);
    } catch (e) { toast('✗ ' + e.message, 4000); }
  };
  pushStatus();

  $('#gSave').onclick = () => {
    S.gh = { ...S.gh, owner: $('#gOwner').value.trim(), repo: $('#gRepo').value.trim(), token: $('#gTok').value.trim() };
    save();
    toast('החיבור נשמר');
    loadData();
  };
  $('#gTest').onclick = async () => {
    S.gh = { ...S.gh, owner: $('#gOwner').value.trim(), repo: $('#gRepo').value.trim(), token: $('#gTok').value.trim() };
    save();
    try {
      const r = await gh(`/repos/${S.gh.owner}/${S.gh.repo}`);
      toast(r.permissions?.push ? '✓ החיבור תקין עם הרשאת כתיבה' : '⚠️ מחובר, אבל אין הרשאת כתיבה');
    } catch (e) { toast('✗ ' + e.message); }
  };

  $('#mAdd').onclick = () => {
    const title = $('#mTitle').value.trim();
    if (!title) return toast('צריך כותרת');
    const l = {
      id: 'manual:' + Date.now(), source: 'manual', title,
      city: $('#mCity').value.trim(), size: +$('#mSize').value || null, price: +$('#mPrice').value || null,
      advertiser: $('#mAdv').value, url: $('#mUrl').value.trim(), description: $('#mDesc').value.trim(),
      firstSeen: new Date().toISOString(), active: true, images: [], features: [],
    };
    l.region = regionOfCity(l.city);
    if (l.size && l.price) l.pricePerSqm = Math.round(l.price / l.size);
    l.hash = listingHash(l);
    S.manual.push(l);
    S.fav[l.id] = true;
    save();
    toast('נוספה (ומופיעה בשמורות)');
    render();
  };
  const mc = $('#mClear');
  if (mc) mc.onclick = (e) => { e.preventDefault(); if (confirm('למחוק את כל המודעות הידניות?')) { S.manual = []; save(); render(); } };

  $('#expCsv').onclick = exportCsv;
  $('#expState').onclick = () => {
    const { gh: g, ...rest } = S;
    download('nagriya-backup.json', JSON.stringify({ ...rest, gh: { ...g, token: '' } }, null, 1), 'application/json');
  };
  $('#impState').onchange = async (e) => {
    try {
      const obj = JSON.parse(await e.target.files[0].text());
      for (const k of ['criteria', 'read', 'fav', 'notes', 'pipe', 'qa', 'hidden', 'manual', 'sources']) if (obj[k]) S[k] = obj[k];
      save(); render(); toast('הגיבוי שוחזר');
    } catch { toast('קובץ לא תקין'); }
  };
  $('#unhide').onclick = () => { S.hidden = {}; save(); toast('שוחזרו'); render(); };
  $('#clearRead').onclick = () => { if (confirm('לנקות את כל הסימונים "נקרא"?')) { S.read = {}; save(); render(); } };
}

// ---------------- GitHub API ----------------
async function gh(path, opts = {}) {
  const { token } = S.gh;
  if (!token) throw new Error('חסר טוקן – הגדר בחלק "חיבור לגיטהאב"');
  const r = await fetch(`https://api.github.com${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  return j;
}
const b64 = (s) => btoa(unescape(encodeURIComponent(s)));

async function pushConfig() {
  const { owner, repo, branch } = S.gh;
  try {
    toast('שומר בגיטהאב…');
    let sha;
    try { sha = (await gh(`/repos/${owner}/${repo}/contents/config.json?ref=${branch}`)).sha; } catch { /* new */ }
    const cfg = { criteria: S.criteria, sources: S.sources || allSources(), savedAt: new Date().toISOString() };
    await gh(`/repos/${owner}/${repo}/contents/config.json`, {
      method: 'PUT',
      body: JSON.stringify({ message: 'עדכון קריטריונים מהאפליקציה', content: b64(JSON.stringify(cfg, null, 2)), sha, branch }),
    });
    REMOTE_CONFIG = cfg;
    toast('✓ נשמר. סריקה חדשה תתחיל בעוד רגע (כ-5 דקות עד תוצאות)', 4500);
  } catch (e) {
    toast('✗ ' + e.message, 4500);
  }
}

async function runNow() {
  const { owner, repo, branch } = S.gh;
  const btn = $('#btnRun');
  if (!S.gh.token) {
    await loadData(true);
    return;
  }
  btn.classList.add('spin');
  try {
    await gh(`/repos/${owner}/${repo}/actions/workflows/search.yml/dispatches`, { method: 'POST', body: JSON.stringify({ ref: branch || 'main' }) });
    toast('🔎 הסריקה התחילה – התוצאות יתעדכנו תוך כ-5 דקות', 4000);
    pollRun();
  } catch (e) {
    toast('✗ ' + e.message, 4000);
    btn.classList.remove('spin');
  }
}
async function pollRun() {
  const { owner, repo } = S.gh;
  const start = Date.now();
  const btn = $('#btnRun');
  await new Promise((r) => setTimeout(r, 15000));
  while (Date.now() - start < 20 * 60000) {
    try {
      const j = await gh(`/repos/${owner}/${repo}/actions/workflows/search.yml/runs?per_page=1`);
      const run = j.workflow_runs?.[0];
      if (run && run.status === 'completed') {
        btn.classList.remove('spin');
        toast(run.conclusion === 'success' ? '✓ הסריקה הסתיימה' : '⚠️ הסריקה נכשלה – בדוק ב-Actions');
        await new Promise((r) => setTimeout(r, 4000));
        return loadData();
      }
    } catch { /* keep polling */ }
    await new Promise((r) => setTimeout(r, 20000));
  }
  btn.classList.remove('spin');
}

// ---------------- התראות Push ----------------
function urlB64ToUint8(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
async function getSubsFile() {
  const { owner, repo, branch } = S.gh;
  try {
    const j = await gh(`/repos/${owner}/${repo}/contents/push/subscriptions.json?ref=${branch || 'main'}`);
    return { sha: j.sha, data: JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, ''))))) };
  } catch { return { sha: undefined, data: { subscriptions: [] } }; }
}
async function putSubsFile(data, sha, message) {
  const { owner, repo, branch } = S.gh;
  await gh(`/repos/${owner}/${repo}/contents/push/subscriptions.json`, {
    method: 'PUT',
    body: JSON.stringify({ message, content: b64(JSON.stringify(data, null, 2) + '\n'), sha, branch: branch || 'main' }),
  });
}
async function pushStatus() {
  const el = $('#pushState');
  if (!el) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) { el.innerHTML = '<span class="bad">הדפדפן הזה לא תומך בהתראות Push. נסה בכרום, או התקן את האפליקציה למסך הבית.</span>'; return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  el.innerHTML = sub && Notification.permission === 'granted' ? '<span class="ok">✓ ההתראות פעילות במכשיר הזה</span>' : Notification.permission === 'denied' ? '<span class="bad">ההתראות חסומות בהגדרות הדפדפן לאתר הזה</span>' : '<span class="warn">ההתראות עדיין לא הופעלו במכשיר הזה</span>';
}
async function pushSubscribe() {
  try {
    if (!S.gh.token) return toast('צריך קודם להגדיר טוקן בחלק "חיבור לגיטהאב"', 4000);
    if (!('PushManager' in window)) return toast('הדפדפן לא תומך בהתראות');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return toast('לא ניתנה הרשאה להתראות');
    const keyFile = await fetchRepoFile('push/vapid-public.json');
    if (!keyFile?.publicKey) return toast('חסר push/vapid-public.json במאגר – הרץ את פקודת setup-push בטרמוקס', 5000);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey) {
      const cur = btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      if (cur !== keyFile.publicKey) { await sub.unsubscribe(); sub = null; }
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(keyFile.publicKey) });
    const json = sub.toJSON();
    toast('רושם את המכשיר…');
    const { sha, data } = await getSubsFile();
    data.subscriptions = (data.subscriptions || []).filter((x) => x.endpoint !== json.endpoint);
    data.subscriptions.push({ endpoint: json.endpoint, keys: json.keys, device: navigator.userAgent.slice(0, 80), added: new Date().toISOString() });
    await putSubsFile(data, sha, 'הרשמה להתראות');
    toast('✓ ההתראות הופעלו! התראת בדיקה תגיע תוך כ-2 דקות', 5000);
    pushStatus();
  } catch (e) { toast('✗ ' + e.message, 5000); }
}
async function pushUnsubscribe() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return toast('ההתראות כבר כבויות במכשיר הזה');
    const endpoint = sub.endpoint;
    await sub.unsubscribe();
    if (S.gh.token) {
      const { sha, data } = await getSubsFile();
      data.subscriptions = (data.subscriptions || []).filter((x) => x.endpoint !== endpoint);
      await putSubsFile(data, sha, 'ביטול התראות במכשיר');
    }
    toast('ההתראות בוטלו במכשיר הזה');
    pushStatus();
  } catch (e) { toast('✗ ' + e.message); }
}

// ---------------- ייצוא ----------------
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportCsv() {
  const rows = enriched();
  const cols = [['התאמה', (l) => l.ev.level], ['ציון נגריה', (l) => l.ev.carpentry.score], ['כותרת', (l) => l.title], ['עיר', (l) => l.city], ['שכונה', (l) => l.neighborhood], ['מ"ר', (l) => l.size], ['מחיר', (l) => l.price], ['מחיר למ"ר', (l) => l.pricePerSqm], ['מפרסם', (l) => ADVERTISER_LABEL[l.advertiser]], ['משרד', (l) => l.agencyName], ['מקור', (l) => srcName(l.source)], ['קישור', (l) => l.url], ['נמצא', (l) => l.firstSeen], ['פעילה', (l) => (l.active === false ? 'לא' : 'כן')], ['סטטוס', (l) => PIPE[S.pipe[l.id] || '']], ['הערות', (l) => S.notes[l.id] || '']];
  const q = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const csv = '﻿' + [cols.map((c) => q(c[0])).join(','), ...rows.map((l) => cols.map((c) => q(c[1](l))).join(','))].join('\n');
  download('nagriya-listings.csv', csv, 'text/csv');
}

// ---------------- התראה מקומית ----------------
async function maybeNotifyLocal() {
  if (!S.prevVisit || !('Notification' in window) || Notification.permission !== 'granted') return;
  const fresh = enriched().filter((l) => l.isNew && l.ev.level === 'full' && !l.isRead && l.active !== false);
  if (!fresh.length) return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const opts = { body: fresh.slice(0, 3).map((l) => `${l.title} · ${l.size || '?'} מ"ר · ${l.price ? '₪' + fmt(l.price) : ''}`).join('\n'), icon: 'icons/icon-192.png', tag: 'new-listings' };
    const title = `${fresh.length} מודעות חדשות מתאימות`;
    if (reg) reg.showNotification(title, opts); else new Notification(title, opts);
  } catch { /* ignore */ }
}

function fillSourceFilter() {
  const sel = $('#fSource');
  const ids = [...new Set([...DATA.listings, ...S.manual].map((l) => l.source))];
  sel.innerHTML = '<option value="all">כל המקורות</option>' + ids.map((id) => `<option value="${esc(id)}">${esc(srcName(id))}</option>`).join('');
  sel.value = ids.includes(S.ui.source) ? S.ui.source : 'all';
}

// ---------------- אתחול ----------------
function init() {
  // ביקור: "חדש" = נמצא אחרי הביקור הקודם (ביקור נחשב חדש אחרי 30 דק')
  const nowIso = new Date().toISOString();
  if (!S.lastVisit || Date.now() - new Date(S.lastVisit).getTime() > 30 * 60000) S.prevVisit = S.lastVisit;
  S.lastVisit = nowIso;
  save();

  document.querySelectorAll('nav.bottom button').forEach((b) => (b.onclick = () => { TAB = b.dataset.tab; window.scrollTo(0, 0); render(); }));
  const u = S.ui;
  $('#fAdv').value = u.adv;
  $('#fSort').value = u.sort;
  $('#fShowRead').checked = u.showRead;
  $('#fShowInactive').checked = u.showInactive;
  $('#fAdv').onchange = (e) => { u.adv = e.target.value; save(); render(); };
  $('#fSource').onchange = (e) => { u.source = e.target.value; save(); render(); };
  $('#fSort').onchange = (e) => { u.sort = e.target.value; save(); render(); };
  $('#fShowRead').onchange = (e) => { u.showRead = e.target.checked; save(); render(); };
  $('#fShowInactive').onchange = (e) => { u.showInactive = e.target.checked; save(); render(); };
  let qT;
  $('#q').oninput = () => { clearTimeout(qT); qT = setTimeout(render, 200); };
  $('#btnRun').onclick = runNow;

  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; $('#btnInstall').classList.remove('hidden'); });
  $('#btnInstall').onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('#btnInstall').classList.add('hidden'); };

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - (init._last || 0) > 10 * 60000) { init._last = Date.now(); loadData(); } });
  init._last = Date.now();

  loadData().then(() => {
    const m = location.hash.match(/^#id=(.+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const l = enriched().find((x) => x.id === id);
      if (l) openDetail(l);
    }
  });
}

// לשימוש בדיקות
window.__nf = { S, evaluate, detectAdvertiser };
init();
