/**
 * CyclingHub PWA Offline & Zero-Flash Asset Cache Service Worker
 * - Never intercepts /api/* or non-GET requests (live auth & data use offlineCache SWR).
 * - Cache-First for immutable Vite hashed assets (/assets/*) -> 0ms hit, zero revalidation flash.
 * - Stale-While-Revalidate for brand icons, guides, SVG sprite, app icons, workout catalog JSON (/data/*),
 *   and webfont CDNs (fonts.loli.net, cdn.jsdelivr.net) -> instant offline & revisit rendering.
 * - Network-First (2.5s timeout) with cached /index.html fallback for SPA document navigations.
 */
const STATIC_CACHE = 'chub-static-v3';
const IMMUTABLE_CACHE = 'chub-immutable-v1';
const FONT_CACHE = 'chub-fonts-v1';
const ACTIVE_CACHES = new Set([STATIC_CACHE, IMMUTABLE_CACHE, FONT_CACHE]);

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons.svg',
  '/favicon.svg?v=2',
  '/favicon-32x32.png?v=2',
  '/apple-touch-icon.png?v=3',
  '/icon-192.png',
  '/brand/strava/btn_strava_connect_with_orange.svg',
  '/brand/strava/api_logo_pwrdBy_strava_horiz_orange.svg',
  '/brand/devices/igpsport.png',
  '/brand/devices/magene.png',
  '/brand/devices/garmin.png',
  '/brand/devices/coros.png',
  '/brand/devices/xingzhe.png',
  '/brand/devices/bryton.png',
  '/brand/devices/wahoo.png',
  '/brand/devices/zwift.png',
  '/brand/devices/intervals.png',
  '/data/workouts-index.json',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(STATIC_CACHE).then(async (cache) => {
      await Promise.allSettled(
        PRECACHE_URLS.map(async (url) => {
          try {
            const resp = await fetch(url, { cache: 'reload' });
            if (resp && resp.ok) {
              await cache.put(url, resp);
            }
          } catch {
            // Best-effort precache; individual failures must not block SW install
          }
        })
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => (!ACTIVE_CACHES.has(key) ? caches.delete(key) : Promise.resolve(false)))
      );
      await self.clients.claim();
    })()
  );
});

function isFontCdnOrigin(url) {
  return url.hostname === 'fonts.loli.net' || url.hostname === 'cdn.jsdelivr.net';
}

function isStaleWhileRevalidatePath(pathname) {
  return (
    pathname.startsWith('/brand/') ||
    pathname.startsWith('/guides/') ||
    pathname.startsWith('/data/') ||
    pathname === '/icons.svg' ||
    pathname === '/manifest.json' ||
    pathname === '/wechat-qr.jpg' ||
    /^\/(icon-\d+(-maskable)?\.png|apple-touch-icon\.png|favicon.*)/.test(pathname)
  );
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const fresh = await fetch(request);
  if (fresh && fresh.ok) {
    cache.put(request, fresh.clone());
  }
  return fresh;
}

async function staleWhileRevalidate(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((resp) => {
      if (resp && (resp.ok || resp.type === 'opaque')) {
        cache.put(request, resp.clone());
      }
      return resp;
    })
    .catch(() => null);

  if (cached) {
    return cached;
  }
  const fresh = await networkPromise;
  if (fresh) return fresh;
  return new Response('', { status: 504, statusText: 'Offline' });
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(STATIC_CACHE);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const fresh = await fetch(request, { cache: 'no-cache', signal: controller.signal });
    clearTimeout(timer);
    if (fresh && fresh.ok) {
      cache.put('/index.html', fresh.clone());
      return fresh;
    }
  } catch {
    // Offline or slow network — fall back to cached SPA shell
  }
  return (
    (await cache.match(request)) ||
    (await cache.match('/index.html')) ||
    (await cache.match('/')) ||
    fetch(request)
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept API calls or OAuth callbacks
  if (url.origin === self.location.origin) {
    if (
      url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/oauth/') ||
      url.pathname === '/sw.js' ||
      (url.pathname === '/index.html' && Boolean(url.search))
    ) {
      return;
    }

    if (request.mode === 'navigate') {
      event.respondWith(networkFirstNavigation(request));
      return;
    }

    if (url.pathname.startsWith('/assets/')) {
      event.respondWith(cacheFirst(request, IMMUTABLE_CACHE));
      return;
    }

    if (isStaleWhileRevalidatePath(url.pathname)) {
      event.respondWith(staleWhileRevalidate(request, STATIC_CACHE));
      return;
    }
    return;
  }

  // Offline & flash-free webfont caching (MiSans + Inter + Space Grotesk)
  if (isFontCdnOrigin(url)) {
    event.respondWith(staleWhileRevalidate(request, FONT_CACHE));
  }
});
