const CACHE_NAME = "care-pwa-v232";
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((key) => key.startsWith("care-pwa-") && key !== CACHE_NAME)
      .map((key) => caches.delete(key))
  )).then(() => self.clients.claim()));
});

// Never cache clinical images, authenticated documents or API responses.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (!/^\/(?:icon(?:-maskable)?(?:-\d+)?\.png|apple-touch-icon\.png|favicon\.ico|manifest\.json|_next\/static\/media\/[\w.-]+\.woff2)$/.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME).catch(() => null);
    try {
      const response = await fetch(event.request);
      if (response.ok && !response.redirected) await cache?.put(event.request, response.clone()).catch(() => {});
      return response;
    } catch {
      return (await cache?.match(event.request)) || Response.error();
    }
  })());
});
