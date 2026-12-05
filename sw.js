// Offline-first service worker. The app shell is precached on install; the
// big OCR files are cached the first time they're used (or via Settings → Prepare offline OCR).
const VERSION = 'jsl-v21';
const SHELL = [
  './', './index.html', './style.css', './manifest.json',
  './app.js', './store.js', './helper.js', './ocr.js', './parser.js', './receipt-meta.js',
  './ml/engine.js', './ml/text.js', './ml/classifier.js', './ml/history.js', './ml/forecast.js',
  './ml/analytics.js', './ml/basket.js', './ml/sample.js',
  './vendor/preact.module.js', './vendor/hooks.module.js', './vendor/htm.module.js', './vendor/compromise.mjs',
];
const OCR = 'jsl-ocr-v1'; // tesseract worker, wasm core and language data (~15 MB)

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== OCR).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Never cache calls to the local agent helper or other origins.
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const isOcr = url.pathname.includes('/vendor/tesseract/');
  const cacheName = isOcr ? OCR : VERSION;
  e.respondWith((async () => {
    const cached = await caches.match(e.request, { ignoreSearch: true });
    const network = fetch(e.request).then(async (res) => {
      if (res.ok) (await caches.open(cacheName)).put(e.request, res.clone());
      return res;
    });
    if (cached) {
      // OCR files never change for a given version: no revalidation.
      if (!isOcr) e.waitUntil(network.catch(() => {}));
      return cached;
    }
    return network;
  })());
});
