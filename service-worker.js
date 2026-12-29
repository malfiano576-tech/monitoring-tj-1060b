// Service worker hanya menyimpan "app shell" (tampilan aplikasi).
// Data laporan, foto, token login, dan semua permintaan ke Supabase
// TIDAK PERNAH disimpan di cache.
const CACHE_NAME = "monitoring-tj-1060b-shell-v4";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./apple-touch-icon.png",
];
// Aset inti yang harus selalu seversi: diambil network-first agar
// index/app.js/styles/manifest tidak tercampur versi lama dari cache.
const CORE_SHELL = ["./", "./index.html", "./styles.css", "./app.js", "./manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_SHELL.map((path) =>
          fetch(path, { cache: "no-store", credentials: "same-origin" })
            .then((response) => {
              if (response.ok) return cache.put(path, response);
              return undefined;
            })
            .catch(() => undefined)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Hanya tangani GET dari origin sendiri. Permintaan ke Supabase (data,
  // foto, login) selalu langsung ke jaringan dan tidak di-cache.
  if (event.request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }

  // config.js selalu ambil versi terbaru dari jaringan supaya perubahan
  // konfigurasi langsung terpakai, dan tidak pernah disimpan di cache.
  if (url.pathname.endsWith("/config.js")) {
    event.respondWith(fetch(event.request.url, { cache: "no-store" }));
    return;
  }

  const shellPaths = APP_SHELL.map((p) => new URL(p, self.location.href).pathname);
  const corePaths = CORE_SHELL.map((p) => new URL(p, self.location.href).pathname);
  const isShell =
    shellPaths.includes(url.pathname) || event.request.mode === "navigate";
  if (!isShell) return;

  // App shell inti (navigasi/index, app.js, styles.css, manifest):
  // network-first dengan no-store. Ambil versi terbaru dulu supaya
  // semuanya seversi, simpan salinannya ke cache, dan pakai cache
  // hanya bila offline/gagal.
  const isCore =
    event.request.mode === "navigate" || corePaths.includes(url.pathname);
  if (isCore) {
    event.respondWith(
      fetch(event.request.url, { cache: "no-store", credentials: "same-origin" })
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, copy.clone());
              if (
                event.request.mode === "navigate" ||
                url.pathname.endsWith("/") ||
                url.pathname.endsWith("/index.html")
              ) {
                cache.put("./index.html", copy);
              }
            });
          }
          return response;
        })
        .catch(async () => {
          const cached =
            (await caches.match(event.request, { ignoreSearch: true })) ||
            (event.request.mode === "navigate"
              ? await caches.match("./index.html")
              : undefined);
          if (cached) return cached;
          throw new Error("Offline dan aset belum ada di cache");
        })
    );
    return;
  }

  // Ikon: stale-while-revalidate — tampil cepat dari cache,
  // perbarui di belakang.
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      const network = fetch(event.request)
        .then((response) => {
          if (response.ok && shellPaths.includes(url.pathname)) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});

// Notifikasi push update laporan untuk admin. Isi notifikasi dibuat
// server; service worker hanya menampilkannya dan membuka aplikasi
// yang sesuai saat notifikasi diketuk.
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) {}
  const title = data.title || "Update laporan mesin";
  const options = {
    body: data.body || "Ada update laporan baru.",
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    tag: data.tag || "update-laporan",
    renotify: true,
    data: { url: data.url || "./index.html" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "./index.html";
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url === target && "focus" in client) return client.focus();
      }
      return clients.openWindow(target);
    })
  );
});
