const APP_VERSION = '2.5.1';
const CACHE_NAME = `rutago-v2-cache-${APP_VERSION}`;
const CORE_HTML = '/rutago-v2/index.html';
const CORE_ROOT = '/rutago-v2/';
const OPTIONAL_ASSETS = [
  '/rutago-v2/manifest.json',
  '/rutago-v2/icon.svg',
  '/rutago-v2/icon.png'
];

// Evita que la app se quede colgada cuando el 5G marca señal pero no pasan datos
async function fetchWithTimeout(input, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Limpia respuestas redirigidas para evitar ERR_FAILED en Chrome y Safari iOS
async function toCleanResponse(res) {
  if (!res.redirected) return res;
  const body = await res.clone().arrayBuffer();
  const headers = new Headers(res.headers);
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

async function getCachedAppShell() {
  try {
    const activeCache = await caches.open(CACHE_NAME);
    const fromActive =
      (await activeCache.match(CORE_HTML)) ||
      (await activeCache.match(CORE_ROOT));
    if (fromActive) return fromActive;
  } catch (e) {}

  try {
    return (
      (await caches.match(CORE_HTML)) ||
      (await caches.match(CORE_ROOT))
    );
  } catch (e) {
    return null;
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);

    // 1. Archivo principal obligatorio: si falla la señal al instalar, se cancela sin dañar la versión anterior
    const rawHtml = await fetchWithTimeout(CORE_HTML, { cache: 'reload' }, 10000);
    if (!rawHtml || !rawHtml.ok) {
      throw new Error('No se pudo descargar index.html');
    }
    const cleanHtml = await toCleanResponse(rawHtml);
    await cache.put(CORE_HTML, cleanHtml.clone());
    await cache.put(CORE_ROOT, cleanHtml.clone());

    // 2. Archivos secundarios opcionales: no cancelan la instalación si alguno tarda o falla
    await Promise.all(
      OPTIONAL_ASSETS.map(async (url) => {
        try {
          const res = await fetchWithTimeout(url, { cache: 'reload' }, 6000);
          if (res && res.ok) {
            const clean = await toCleanResponse(res);
            await cache.put(url, clean);
          }
        } catch (e) {}
      })
    );
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('rutago-v2-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      );
    } catch (e) {}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Nunca interceptar APIs externas (Google Maps, Routes, Places) ni el propio sw.js
  if (
    req.method !== 'GET' ||
    url.origin !== self.location.origin ||
    !url.pathname.startsWith('/rutago-v2') ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  // Navegación principal: abre siempre desde la memoria local (funciona sin 5G ni GitHub)
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await getCachedAppShell();
      if (cached) return cached;

      try {
        const netRes = await fetchWithTimeout(CORE_HTML, {}, 8000);
        if (netRes && netRes.ok) {
          const clean = await toCleanResponse(netRes);
          try {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(CORE_HTML, clean.clone());
            await cache.put(CORE_ROOT, clean.clone());
          } catch (e) {}
          return clean;
        }
      } catch (e) {}

      return new Response(
        '<!DOCTYPE html><html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:sans-serif;text-align:center;padding:40px 20px;background:#f1f5f9;color:#0f172a"><h2>Sin conexión temporal</h2><p>No se pudo conectar con GitHub. Revisa tu señal e intenta de nuevo.</p><button onclick="location.reload()" style="background:#0f766e;color:#fff;border:none;padding:12px 20px;border-radius:10px;font-size:16px;font-weight:700">Reintentar</button></body></html>',
        { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    })());
    return;
  }

  // Recursos estáticos locales (íconos, manifest)
  event.respondWith((async () => {
    try {
      const activeCache = await caches.open(CACHE_NAME);
      const cached =
        (await activeCache.match(req, { ignoreSearch: true })) ||
        (await caches.match(req, { ignoreSearch: true }));
      if (cached) return cached;
    } catch (e) {}

    try {
      const netRes = await fetchWithTimeout(req, {}, 6000);
      if (netRes && netRes.ok && netRes.type === 'basic') {
        const clean = await toCleanResponse(netRes);
        try {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(req, clean.clone());
        } catch (e) {}
        return clean;
      }
      return netRes;
    } catch (e) {
      return new Response('', { status: 504 });
    }
  })());
});
