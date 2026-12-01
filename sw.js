// Service Worker: קבצי האפליקציה נשמרים לעבודה גם בלי רשת; הנתונים תמיד מהרשת קודם
const VERSION = 'nf-v2';
const SHELL = ['./', 'index.html', 'css/style.css', 'js/app.js', 'js/match.js', 'js/geo.js', 'js/sources.js', 'js/guide.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isData = url.pathname.endsWith('.json') || url.hostname !== location.hostname;
  if (isData) {
    // נתונים: רשת קודם, ואם אין רשת – עותק אחרון
    e.respondWith(
      fetch(req).then((r) => {
        if (r.ok && url.hostname !== 'api.github.com') {
          const copy = r.clone();
          const key = new Request(url.origin + url.pathname);
          caches.open(VERSION).then((c) => c.put(key, copy));
        }
        return r;
      }).catch(() => caches.match(new Request(url.origin + url.pathname)))
    );
    return;
  }
  // קבצי אפליקציה: רשת קודם (לקבלת עדכונים), גיבוי מהמטמון
  e.respondWith(
    fetch(req).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return r;
    }).catch(() => caches.match(req).then((m) => m || caches.match('index.html')))
  );
});
// התראת Push מהסורק
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'מוצא נגריה', body: e.data ? e.data.text() : '' }; }
  const actions = d.listingUrl ? [{ action: 'listing', title: 'פתח מודעה' }, { action: 'app', title: 'פתח באפליקציה' }] : [];
  e.waitUntil(self.registration.showNotification(d.title || 'מוצא נגריה', {
    body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', dir: 'rtl', lang: 'he',
    tag: d.tag, data: { url: d.url || './', listingUrl: d.listingUrl || '' }, actions,
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const target = e.action === 'listing' && data.listingUrl ? data.listingUrl : (data.url || './');
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const app = cs.find((c) => c.url.startsWith(self.registration.scope));
    if (app && e.action !== 'listing') { app.navigate(target).catch(() => {}); return app.focus(); }
    return self.clients.openWindow(target);
  }));
});
