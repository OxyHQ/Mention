// mention.org's retired service worker. The Expo web app that served this origin before the Bloom app registered a worker at
// /sw.js; the Bloom app registers none. A browser that still holds that registration asks for this script when it checks for
// an update (on a visit) and gets this one instead: it takes over at once, deletes every cache the old worker left and
// unregisters itself, so nothing stands between the page and the network any more. It handles no request.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
      await self.registration.unregister();
    })(),
  );
});
