// Keeps the app's own files on the phone so it opens with no signal. Data calls are never cached.
var CACHE = 'corizon-v7';
var FILES = ['./', 'index.html', 'app.js', 'style.css', 'config.js', 'manifest.webmanifest', 'jsQR.js', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'favicon.png', 'pdfjs/pdf.min.mjs', 'pdfjs/pdf.worker.min.mjs', 'docs/hs-demo.pdf', 'docs/coshh-demo.pdf'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) { return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;   // API calls go straight to the network
  e.respondWith(fetch(req).then(function (res) {
    var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); return res;
  }).catch(function () { return caches.match(req).then(function (m) { return m || caches.match('index.html'); }); }));
});
