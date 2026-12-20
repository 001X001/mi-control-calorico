/* Service worker de Mi Control Calórico: guarda la app para usarla sin internet. */
const CACHE = "mi-control-calorico-v226";
const FILES = ["./", "./index.html", "./ejercicios.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (e) => {
  // (v226) Instalación tolerante a datos lentos: antes cache.addAll era
  // todo-o-nada; si un archivo fallaba o tardaba con datos móviles, la
  // instalación completa se caía y la versión nueva nunca entraba (solo
  // con wifi). Ahora cada archivo se guarda por separado, el index primero,
  // y un fallo no tumba la actualización: lo que falte se baja al usarlo.
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    for (const f of FILES) {
      try {
        const r = await fetch(f, { cache: "no-store" });
        if (r && r.ok) await c.put(f, r);
      } catch (err) { /* se intentará de nuevo al abrir/usar la app */ }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  const esSw = url.pathname.endsWith("/sw.js");
  const esNavegacion = e.request.mode === "navigate" ||
    url.pathname.endsWith("/") || url.pathname.endsWith("/index.html");
  if (esSw) {
    // El chequeo de versión siempre va a la red, sin caché.
    e.respondWith(fetch(e.request, { cache: "no-store" }));
    return;
  }
  if (esNavegacion) {
    // (v226) Abrir la app ya no espera la descarga completa: si la red
    // responde rápido (menos de 3.5 s) se usa la copia fresca; con datos
    // lentos se muestra la guardada y la nueva queda para la próxima vez.
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const guardada = await cache.match(e.request, { ignoreSearch: true }) ||
        await cache.match("./index.html", { ignoreSearch: true });
      const red = fetch(e.request, { cache: "no-store" }).then(async (r) => {
        if (r && r.ok) { try { await cache.put("./index.html", r.clone()); } catch (err) {} }
        return r;
      }).catch(() => null);
      if (!guardada) {
        const r = await red;
        return r || new Response("Sin conexión", { status: 503 });
      }
      const rapida = await Promise.race([
        red,
        new Promise((res) => setTimeout(() => res(null), 3500))
      ]);
      return rapida || guardada;
    })());
    return;
  }
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).then(async (resp) => {
      if (resp && resp.ok && url.origin === location.origin) {
        try { const c = await caches.open(CACHE); await c.put(e.request, resp.clone()); } catch (err) {}
      }
      return resp;
    }))
  );
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});
