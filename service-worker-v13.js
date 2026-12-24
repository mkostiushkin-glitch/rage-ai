const CACHE = 'rage-shell-v13';
const files = ['./', './index.html', './model-catalog.js', './manifest.webmanifest', './icons/rage-192.png', './icons/rage-512.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('rage-shell-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  event.respondWith(fetch(request, { cache: 'no-store' }).then(response => {
    if (response.ok) caches.open(CACHE).then(cache => cache.put(request.mode === 'navigate' ? './index.html' : request, response.clone()));
    return response;
  }).catch(() => caches.match(request.mode === 'navigate' ? './index.html' : request)));
});
