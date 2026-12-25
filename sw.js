/* Service worker de Mi Control Calórico: guarda la app para usarla sin internet. */
const CACHE = "mi-control-calorico-v244";
const FILES = ["./ejercicios.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];

// (v244) Toda descarga del worker lleva límite de tiempo. Antes un fetch
// colgado (wifi conectado pero sin internet, datos muy lentos) dejaba la
// navegación esperando para siempre y la app se quedaba en la pantalla del
// icono, aunque hubiera copia guardada o aunque debiera servir offline.
function fetchConLimite(url, ms, opciones) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, Object.assign({}, opciones, { signal: ctrl.signal }))
    .finally(() => clearTimeout(t));
}

self.addEventListener("install", (e) => {
  // (v226) Instalación tolerante a datos lentos para los archivos secundarios.
  // (v244) Pero el index.html es obligatorio: antes la instalación
  // "completaba" aunque el index hubiera fallado, el worker nuevo tomaba el
  // control, activate borraba la caché anterior completa y la app quedaba
  // sin copia guardada: al abrir, splash eterno esperando la red. Ahora si
  // el index no baja, la instalación se cancela y la versión anterior
  // sigue funcionando intacta; la nueva entra en un intento posterior.
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    const r = await fetchConLimite("./index.html", 30000, { cache: "no-store" });
    if (!r || !r.ok) throw new Error("index no descargado");
    await c.put("./index.html", r.clone());
    await c.put("./", r);
    await Promise.allSettled(FILES.map(async (f) => {
      const resp = await fetchConLimite(f, 15000, { cache: "no-store" });
      if (resp && resp.ok) await c.put(f, resp);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    // (v244) Solo se borran las cachés anteriores si la nueva trae el index.
    // Si por algo quedó incompleta, la anterior se conserva como respaldo
    // para que la app siempre pueda abrir offline.
    const c = await caches.open(CACHE);
    const tieneIndex = await c.match("./index.html", { ignoreSearch: true });
    if (tieneIndex) {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    }
    await self.clients.claim();
  })());
});

async function copiaGuardada(request) {
  // Busca en todas las cachés (incluida una anterior de respaldo) y bajo
  // las dos llaves posibles: "./index.html" y "./" (antes solo se buscaba
  // index.html; si la instalación había guardado solo "./", la copia
  // existía pero la navegación no la encontraba).
  return await caches.match(request, { ignoreSearch: true }) ||
    await caches.match("./index.html", { ignoreSearch: true }) ||
    await caches.match("./", { ignoreSearch: true });
}

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  const esSw = url.pathname.endsWith("/sw.js");
  const esNavegacion = e.request.mode === "navigate" ||
    url.pathname.endsWith("/") || url.pathname.endsWith("/index.html");
  if (esSw) {
    // El chequeo de versión siempre va a la red, sin caché, con límite.
    e.respondWith(fetchConLimite(e.request, 10000, { cache: "no-store" })
      .catch(() => new Response("", { status: 503 })));
    return;
  }
  if (esNavegacion) {
    // (v226) Abrir la app no espera la descarga completa: si la red responde
    // rápido se usa la copia fresca; si tarda, se muestra la guardada y la
    // nueva queda para la próxima apertura.
    // (v244) La espera tiene límite siempre: con copia guardada, 2 s; sin
    // copia, 10 s y luego una página de reintento, nunca splash eterno.
    // Una respuesta de error del servidor tampoco reemplaza la copia buena.
    e.respondWith((async () => {
      const guardada = await copiaGuardada(e.request);
      const red = fetchConLimite(e.request, 10000, { cache: "no-store" })
        .then((r) => (r && r.ok ? r : null))
        .catch(() => null);
      if (guardada) {
        const rapida = await Promise.race([
          red,
          new Promise((res) => setTimeout(() => res(null), 2000))
        ]);
        if (rapida) {
          const copia = rapida.clone();
          e.waitUntil(caches.open(CACHE)
            .then((c) => c.put("./index.html", copia))
            .catch(() => {}));
          return rapida;
        }
        // La descarga sigue en segundo plano y actualiza la copia.
        e.waitUntil(red.then(async (r) => {
          if (r) {
            try {
              const c = await caches.open(CACHE);
              await c.put("./index.html", r.clone());
              await c.put("./", r);
            } catch (err) {}
          }
        }));
        return guardada;
      }
      const r = await red;
      if (r) {
        const copia1 = r.clone(), copia2 = r.clone();
        e.waitUntil(caches.open(CACHE).then(async (c) => {
          await c.put("./index.html", copia1);
          await c.put("./", copia2);
        }).catch(() => {}));
        return r;
      }
      return new Response(
        "<!DOCTYPE html><html lang=\"es\"><head><meta charset=\"utf-8\">" +
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
        "<title>Mi Control Calórico</title></head><body style=\"font-family:sans-serif;" +
        "text-align:center;padding:40px 20px\"><h2>Sin conexión</h2>" +
        "<p>No se pudo cargar la app. Revisa tu internet y vuelve a intentarlo.</p>" +
        "<button onclick=\"location.reload()\" style=\"font-size:18px;padding:12px 28px\">" +
        "Reintentar</button><script>setTimeout(function(){location.reload()},8000)<\/script>" +
        "</body></html>",
        { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
      );
    })());
    return;
  }
  e.respondWith((async () => {
    const guardada = await caches.match(e.request, { ignoreSearch: true });
    if (guardada) return guardada;
    try {
      const resp = await fetchConLimite(e.request, 15000);
      if (resp && resp.ok && url.origin === location.origin) {
        e.waitUntil(caches.open(CACHE)
          .then((c) => c.put(e.request, resp.clone()))
          .catch(() => {}));
      }
      return resp;
    } catch (err) {
      return new Response("", { status: 503 });
    }
  })());
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SKIP_WAITING") self.skipWaiting();
});
