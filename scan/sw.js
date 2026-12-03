// Offline support. App files use stale-while-revalidate (updates show on the next
// launch); OpenCV is cache-first. Bump VERSION to force a full refresh.
const VERSION = 'scan-v3';
const ASSETS = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'scan.js',
  'pdf.js',
  'pdftools.js',
  'store.js',
  'manifest.webmanifest',
  'vendor/opencv.js',
  'vendor/pdf-lib.min.js',
  'vendor/pdfjs/pdf.min.mjs',
  'vendor/pdfjs/pdf.worker.min.mjs',
  'vendor/fonts/archivo-black.woff2',
  'vendor/fonts/space-grotesk.woff2',
  'icons/favicon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // only touch this app's own caches (the site shares its origin with the portfolio)
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('scan-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached && req.url.includes('/vendor/')) return cached;
    const network = fetch(req).then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => cached);
    if (cached) { e.waitUntil(network); return cached; }
    return network;
  })());
});
