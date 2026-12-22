// Offline support. Bump CACHE_NAME and the ?v= values (here and in index.html) on each release.
const CACHE_NAME = 'ctu-rota-v3.14.0';
const PAGE = './index.html';
const APP_SHELL = [
  PAGE,
  './features.js?v=3.14.0',
  './manifest.webmanifest?v=3.14.0',
  './icons/header-logo-small.png?v=3.14.0',
  './icons/favicon.png?v=3.14.0',
  './icons/apple-touch-icon.png?v=3.14.0'
];
const SLOW_MS = 4000; // on a weak signal, show the saved page instead of a blank screen

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function fetchAndStore(request, key) {
  const response = await fetch(request);
  if (response && response.ok) {
    const copy = response.clone();
    caches.open(CACHE_NAME).then(cache => cache.put(key, copy)).catch(() => {});
  }
  return response;
}

// The page: newest version first, saved copy when offline or slow. Always stored under one
// key, so "?_r=" reload links do not pile up copies. A reload link waits for the network.
async function page(event, forced) {
  const network = fetchAndStore(event.request, PAGE);
  event.waitUntil(network.catch(() => {}));
  const saved = await caches.match(PAGE);
  if (!saved) return network;
  const slow = forced ? new Promise(() => {}) : new Promise(resolve => setTimeout(() => resolve(saved), SLOW_MS));
  return Promise.race([network.catch(() => saved), slow]);
}

// Versioned files (?v=) never change under the same address, so the saved copy is used at once.
async function asset(event, versioned) {
  const saved = await caches.match(event.request);
  if (versioned && saved) return saved;
  try { return await fetchAndStore(event.request, event.request); }
  catch (err) { if (saved) return saved; throw err; }
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate') event.respondWith(page(event, url.searchParams.has('_r')));
  else event.respondWith(asset(event, url.searchParams.has('v')));
});
