// Reet Music — offline service worker
// Bump VERSION whenever app shell files change.

const VERSION = "reet-v1.3.0";

const SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/tokens.css",
  "css/glass.css",
  "css/water.css",
  "css/screens.css",
  "css/animations.css",
  "css/theme-white.css",
  "js/app.js",
  "js/ui.js",
  "js/dom.js",
  "js/views.js",
  "js/playing.js",
  "js/sheets.js",
  "js/store.js",
  "js/util.js",
  "js/library.js",
  "js/tags.js",
  "js/native.js",
  "js/online.js",
  "js/player.js",
  "js/photos.js",
  "js/lyrics.js",
  "js/ai.js",
  "js/visuals.js",
  "assets/icons/icon.svg",
  "assets/icons/icon-192.png",
  "assets/icons/icon-512.png",
  "assets/icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      await Promise.all(
        SHELL.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => null)
        )
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Pages: try network for fresh content, fall back to the cached shell offline.
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            const cache = await caches.open(VERSION);
            cache.put("index.html", fresh.clone()).catch(() => {});
          }
          return fresh;
        } catch {
          return (
            (await caches.match("index.html")) ||
            (await caches.match("./")) ||
            new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } })
          );
        }
      })()
    );
    return;
  }

  // Assets: cache first, then fill the cache in the background as things load
  // (demo audio/photos land here on first use and work offline afterwards).
  event.respondWith(
    (async () => {
      const cached = await caches.match(req);
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok && fresh.type === "basic") {
          const cache = await caches.open(VERSION);
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch {
        return new Response("Offline", { status: 503, headers: { "Content-Type": "text/plain" } });
      }
    })()
  );
});
