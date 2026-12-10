const cacheName = 'transchecker-oss-v2';
const assets = ['/', '/tag', '/tag.js', '/tag.css', '/style.css', '/app.js', '/i18n.js', '/i18n-core.js', '/locales/en.js', '/session-policy.js', '/qr.js', '/scan.js'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(assets.map(path => new Request(path, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('transchecker-oss-') && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !assets.includes(url.pathname)) return;
  event.respondWith(caches.open(cacheName).then(async cache => {
    return await cache.match(url.pathname) ?? fetch(event.request);
  }));
});
