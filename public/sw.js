const CACHE_NAME = 'sentinel-x-v2'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(
  caches.keys()
    .then((names) => Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()),
))
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  // Never cache API responses: they are per-user, and an old warning state is dangerous.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return
  event.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
    try {
      const response = await fetch(event.request)
      if (response.ok) await cache.put(event.request, response.clone())
      return response
    } catch (error) {
      const cached = await cache.match(event.request)
      if (cached) return cached
      throw error
    }
  }))
})
