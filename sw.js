const CACHE_NAME = 'trace-shell-v6';
const SHELL = ['./', './index.html', './styles.css?v=0.6', './app.js?v=0.6', './manifest.webmanifest', './icon.svg', './apple-touch-icon.png', './update-v0.6.html'];
const LIBRARY = [
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js',
  'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
  'https://cdn.jsdelivr.net/npm/@tomickigrzegorz/leaflet-rotate@0.3.0/dist/leaflet-rotate.umd.min.js',
  'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js'
];
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(SHELL);
    await Promise.allSettled(LIBRARY.map(async url => {
      const response = await fetch(url, { mode: 'cors' });
      if (response.ok && response.type !== 'opaque') await cache.put(url, response);
    }));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('trace-shell-') && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const isLibrary = LIBRARY.some(item => item === url.href);
  if (url.origin === self.location.origin || isLibrary) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      try {
        const response = await fetch(request);
        if (response.ok && response.type !== 'opaque') cache.put(request, response.clone());
        return response;
      } catch (error) {
        if (url.origin === self.location.origin) return (await cache.match('./index.html')) || Response.error();
        return Response.error();
      }
    })());
  }
  // Public OSM/Esri map tiles and Photon autocomplete are not bulk-downloaded or precached.
});
