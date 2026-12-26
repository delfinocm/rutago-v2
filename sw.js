const APP_VERSION = '3.3';
const CACHE_NAME = `rutago-v3-cache-${APP_VERSION}`;
const CORE_HTML = '/rutago/index.html';
const CORE_ROOT = '/rutago/';
const OPTIONAL_ASSETS = [
  '/rutago/manifest.json',
  '/rutago/icon.svg',
  '/rutago/icon.png'
];
const FIREBASE_SDK_URLS = [
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js'
];

async function fetchWithTimeout(input, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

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

    const rawHtml = await fetchWithTimeout(CORE_HTML, { cache: 'reload' }, 10000);
    if (!rawHtml || !rawHtml.ok) {
      throw new Error('No se pudo descargar index.html');
    }
    const cleanHtml = await toCleanResponse(rawHtml);
    await cache.put(CORE_HTML, cleanHtml.clone());
    await cache.put(CORE_ROOT, cleanHtml.clone());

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

    await Promise.all(
      FIREBASE_SDK_URLS.map(async (url) => {
        try {
          const res = await fetchWithTimeout(url, { mode: 'cors' }, 10000);
          if (res && res.ok) await cache.put(url, res);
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
          .filter((k) => k.startsWith('rutago-v3-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      );
    } catch (e) {}
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Cache-first únicamente para los archivos estáticos del SDK de Firebase
  if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) {
    event.respondWith((async () => {
      const cached = await caches.match(req);
      if (cached) return cached;
      try {
        const netRes = await fetchWithTimeout(req, {}, 10000);
        if (netRes && netRes.ok) {
          const cache = await caches.open(CACHE_NAME);
          cache.put(req, netRes.clone()).catch(() => {});
        }
        return netRes;
      } catch (e) {
        return new Response('', { status: 504 });
      }
    })());
    return;
  }

  // Nunca interceptar Google Maps, Firebase Auth/Firestore, Cloudflare Worker ni otras rutas
  const isOwnAppPath = url.pathname === '/rutago' || url.pathname.startsWith('/rutago/');
  if (
    url.origin !== self.location.origin ||
    !isOwnAppPath ||
    url.pathname.endsWith('/sw.js')
  ) {
    return;
  }

  // Navegación principal (incluyendo ?share_url=... desde Compartir en Android)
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

  // Recursos estáticos locales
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
