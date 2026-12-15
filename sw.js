// Treinzicht België: maakt de site installeerbaar, sneller en laat meldingen toe.
// - Live gegevens (/api/...) worden nooit bewaard, behalve de vaste kaartlagen hieronder.
// - Kaartlagen en stations: meteen uit de bewaarde kopie, op de achtergrond ververst.
// - De pagina zelf: eerst vers, anders de bewaarde kopie.
const C = 'tzbe-v2';
const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/land-110m.json', '/land-50m.json', '/countries-50m.json'];
const SWR = ['/api/infrabel/lines', '/api/stations', '/api/be/km', '/api/be/etcs', '/api/be/punten', '/api/infrabel/crossings', '/land-110m.json', '/land-50m.json', '/countries-50m.json'];
self.addEventListener('install', e => { e.waitUntil(caches.open(C).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (SWR.includes(u.pathname)) {
    e.respondWith(caches.open(C).then(async c => {
      const hit = await c.match(e.request);
      const net = fetch(e.request).then(r => { if (r.ok && (r.headers.get('content-type') || '').includes('json')) c.put(e.request, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
    return;
  }
  if (u.pathname.startsWith('/api/')) return;
  // Als de server nog opstart, toont Render een eigen wachtpagina: die nooit bewaren, en dan de bewaarde versie tonen.
  e.respondWith(fetch(e.request).then(async r => {
    if (!r.ok) return (await caches.match(e.request)) || r;
    if ((r.headers.get('content-type') || '').includes('text/html')) {
      const t = await r.clone().text();
      if (!t.includes('Treinzicht België')) return (await caches.match(e.request)) || r;
    }
    const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r;
  }).catch(() => caches.match(e.request)));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(l => l.length ? l[0].focus() : self.clients.openWindow('/')));
});
