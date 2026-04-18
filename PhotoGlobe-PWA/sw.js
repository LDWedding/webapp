/* PhotoGlobe Service Worker
   Caches the app shell for offline use.
   Map tiles and geocoding are always fetched live (never cached — too large). */

const CACHE = 'photoglobe-v1';

const SHELL = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/src/styles.css',
  '/src/db.js',
  '/src/app.js',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
];

// ── Install: pre-cache the app shell ────────────────────────────────────────
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL))
  );
  self.skipWaiting();
});

// ── Activate: purge old caches ───────────────────────────────────────────────
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ── Fetch: cache-first for shell, network-only for tiles / geocoding ─────────
const PASSTHROUGH = [
  'tile.openstreetmap.org',
  'basemaps.cartocdn.com',
  'arcgisonline.com',
  'nominatim.openstreetmap.org',
];

self.addEventListener('fetch', (e) => {
  const { url } = e.request;

  // Always hit the network for map data
  if (PASSTHROUGH.some((h) => url.includes(h))) {
    e.respondWith(fetch(e.request).catch(() => new Response('', { status: 503 })));
    return;
  }

  // Cache-first for everything else (app shell, Leaflet CDN)
  e.respondWith(
    caches.match(e.request).then((cached) => {
      if (cached) return cached;
      return fetch(e.request).then((res) => {
        // Cache successful GET responses
        if (res.ok && e.request.method === 'GET') {
          caches.open(CACHE).then((c) => c.put(e.request, res.clone()));
        }
        return res;
      });
    })
  );
});
