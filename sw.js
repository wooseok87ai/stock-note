// 화면 파일만 저장한다. 계좌 자료는 여기 저장하지 않는다.
const CACHE = 'stock-note-v58';
const FILES = ['./', 'index.html', 'style.css', 'vendor/pretendard/font.css', 'app.js', 'sample.js', 'lib/ledger.js', 'lib/tradeday.js', 'lib/rebalance.js', 'lib/importer.js', 'lib/gauge.js', 'lib/history.js', 'lib/curve.js', 'lib/savings.js', 'lib/sources.js', 'lib/krx.txt', 'lib/logos.js', 'lib/logos.txt', 'manifest.webmanifest', 'icons/folio-192.png', 'icons/folio-180.png'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('stock-note-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((m) => m || caches.match('index.html'))));
});
