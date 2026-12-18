/* ========================================================
   KIBANGOUTV - SERVICE WORKER PWA (V2.4.1)
   Network-First pour App Shell/Catalogs & Pass-through Streaming
   ======================================================== */

const CACHE_NAME = "kibangoutv-core-v2.40.0";
const ICON_ASSETS = [
  "/logo.webp",
  "/assets/splash/logo-main.webp",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-192.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
  "/favicon.png"
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ICON_ASSETS)).catch(() => {})
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (
    req.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.includes(".m3u8") ||
    url.pathname.includes(".ts") ||
    url.pathname.includes(".mp4") ||
    url.pathname.startsWith("/api/") ||
    url.pathname.includes("/resolve") ||
    url.pathname.includes("/source/") ||
    url.searchParams.has("u") ||
    url.searchParams.has("url") ||
    url.searchParams.has("download") ||
    req.headers.has("range")
  ) {
    return;
  }

  if (
    req.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname === "/index.html" ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".mjs") ||
    url.pathname.endsWith(".json") ||
    url.pathname.endsWith(".webmanifest")
  ) {
    event.respondWith(
      fetch(req, { cache: "no-store" }).then((networkRes) => {
        if (networkRes && networkRes.status === 200) {
          const cacheTarget = (req.mode === "navigate" && url.pathname !== "/" && url.pathname !== "/index.html")
            ? "/index.html"
            : req;
          const clone = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(cacheTarget, clone));
        }
        return networkRes;
      }).catch(() => caches.match(req).then((c) => c || caches.match("/index.html")))
    );
    return;
  }

  if (ICON_ASSETS.includes(url.pathname) || url.pathname.endsWith(".webp") || url.pathname.endsWith(".png") || url.pathname.endsWith(".svg")) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const net = fetch(req).then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkRes;
        }).catch(() => null);
        return cached || net;
      })
    );
    return;
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch {}
  const title = data.title || "KibangouTV · Alerte Match";
  const body = data.body || "Nouvel événement en direct !";
  const targetUrl = data.url || "/#/football";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { url: targetUrl }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification?.data && event.notification.data.url) || "/#/football";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ("focus" in client) {
          client.navigate?.(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
