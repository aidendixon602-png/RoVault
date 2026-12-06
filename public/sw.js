/* RoVault service worker — offline shell
 *
 * - App shell (HTML/CSS/JS/icons) is precached and served cache-first.
 * - Navigations are NETWORK-FIRST so the per-boot API token embedded in
 *   index.html is always fresh (a cached token would 401 after restart).
 * - /api/* is NEVER cached (it carries cookies/tickets).
 */
const CACHE = 'rovault-v1.3.0-access-1';

const SHELL = [
  '/',
  '/index.html',
  '/styles.css',
  '/lock.css',
  '/images/vault-core.jpg',
  '/fonts/space-grotesk/latin.woff2',
  '/manifest.webmanifest',
  '/js/app.js',
  '/js/store.js',
  '/js/crypto.js',
  '/js/api.js',
  '/js/ui.js',
  '/js/notify.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('rovault-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return; // cross-origin: passthrough
  if (e.request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/')) return; // never cache API traffic

  // Navigations: network first (fresh HTML/token), cache fallback.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Static assets: cache first, network fallback (and fill cache).
  e.respondWith(
    caches.match(e.request).then(
      (cached) =>
        cached ||
        fetch(e.request).then((res) => {
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy));
          }
          return res;
        })
    )
  );
});
