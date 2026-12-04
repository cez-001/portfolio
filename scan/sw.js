// Offline support. App files are network-first (always the latest version when online,
// cached copy when offline). Large libraries in vendor/ are cache-first.
// Bump VERSION when files are added/removed or a vendor library changes.
const VERSION = 'scan-v9';
const ASSETS = [
  './',
  'index.html',
  'style.css',
  'app.js',
  'scan.js',
  'pdf.js',
  'pdftools.js',
  'compress.js',
  'convert.js',
  'zip.js',
  'ocr.js',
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
    if (req.url.includes('/vendor/')) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }
    try {
      // give the network a few seconds, then fall back to the cached copy
      const res = await Promise.race([
        fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
      ]);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch (_) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw _;
    }
  })());
});
