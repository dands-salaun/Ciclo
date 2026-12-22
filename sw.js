const CACHE_NAME = "meu-ciclo-v13";
const PENDING_REMINDER_CACHE = "meu-ciclo-pending";
const PENDING_REMINDER_KEY = "./__pending_reminder__";
const ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css",
  "./js/cycle.js",
  "./js/storage.js",
  "./js/reminders.js",
  "./js/app.js",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/badge-96.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== PENDING_REMINDER_CACHE)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (!response || !response.ok) {
          throw new Error("Bad network response");
        }
        if (response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(event.request, { ignoreSearch: true }).then(
          (cached) => cached || (event.request.mode === "navigate" ? caches.match("./index.html") : undefined)
        )
      )
  );
});

self.addEventListener("notificationclick", (event) => {
  const detail = event.notification.data?.detail || "1";
  event.notification.close();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PENDING_REMINDER_CACHE);
      await cache.put(
        PENDING_REMINDER_KEY,
        new Response(JSON.stringify({ detail, ts: Date.now() }), {
          headers: { "Content-Type": "application/json" }
        })
      );
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        if ("focus" in client) {
          client.postMessage({ type: "SHOW_REMINDER_DETAIL", detail });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(`./index.html?lembrete=${encodeURIComponent(detail)}`);
      }
      return undefined;
    })()
  );
});
