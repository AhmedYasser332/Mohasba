const SW_BUILD_ID = '__MOHASBA_BUILD_ID__';
const IS_STAMPED = SW_BUILD_ID !== '__MOHASBA_' + 'BUILD_ID__';
const CACHE_PREFIX = 'mohasba-shell-';
const ACTIVE_CACHE_NAME = `${CACHE_PREFIX}${SW_BUILD_ID}`;
const NAV_NETWORK_TIMEOUT_MS = 1500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch('/sw-manifest.json', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`Failed loading /sw-manifest.json: ${res.status}`);
      }
      const manifest = await res.json();
      if (!manifest || !manifest.buildId || !Array.isArray(manifest.assets)) {
        throw new Error('Invalid /sw-manifest.json payload');
      }

      const targetCacheName = IS_STAMPED
        ? ACTIVE_CACHE_NAME
        : `${CACHE_PREFIX}${manifest.buildId}`;
      const cache = await caches.open(targetCacheName);
      const requests = manifest.assets.map((assetUrl) => {
        const isImmutableStatic =
          typeof assetUrl === 'string' &&
          assetUrl.startsWith('/_next/static/');
        return new Request(assetUrl, {
          cache: isImmutableStatic ? 'default' : 'reload',
        });
      });
      try {
        await cache.addAll(requests);
      } catch (err) {
        await caches.delete(targetCacheName);
        throw err;
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const shellKeys = keys.filter((k) => k.startsWith(CACHE_PREFIX));
      const keepKey = IS_STAMPED
        ? ACTIVE_CACHE_NAME
        : shellKeys[shellKeys.length - 1] || null;

      await Promise.all(
        shellKeys
          .filter((key) => key !== keepKey)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function matchPrecachedAsset(request, options) {
  if (IS_STAMPED) {
    const activeCache = await caches.open(ACTIVE_CACHE_NAME);
    const activeHit = await activeCache.match(request, options);
    if (activeHit) return activeHit;
  }
  const keys = await caches.keys();
  for (let i = keys.length - 1; i >= 0; i -= 1) {
    const key = keys[i];
    if (!key.startsWith(CACHE_PREFIX)) continue;
    const cache = await caches.open(key);
    const hit = await cache.match(request, options);
    if (hit) return hit;
  }
  return undefined;
}

function fetchWithNavTimeout(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const controller =
      typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (controller) controller.abort();
      reject(new Error('Navigation fetch timed out'));
    }, timeoutMs);

    fetch(request, controller ? { signal: controller.signal } : undefined)
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  // Strictly NetworkOnly for API, SW files, and Next.js RSC payloads
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/sw.js' ||
    url.pathname === '/sw-manifest.json' ||
    request.headers.get('RSC') === '1' ||
    request.headers.has('RSC') ||
    url.searchParams.has('_rsc')
  ) {
    return;
  }

  // Navigation requests: race network against 1.5s timeout so lie-fi falls back fast.
  // Match the exact requested route first (preserving /privacy & /terms) and only fall back
  // to the SPA shell '/' for root/app routes.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const fallbackFromCache = async () => {
          const exactHit = await matchPrecachedAsset(url.pathname, {
            ignoreSearch: true,
          });
          if (exactHit) return exactHit;
          if (url.pathname === '/') {
            return matchPrecachedAsset('/', { ignoreSearch: true });
          }
          return undefined;
        };

        try {
          const networkResponse = await fetchWithNavTimeout(
            request,
            NAV_NETWORK_TIMEOUT_MS,
          );
          if (networkResponse && networkResponse.ok && !networkResponse.redirected) {
            return networkResponse;
          }
          const cached = await fallbackFromCache();
          return cached || networkResponse;
        } catch {
          const cached = await fallbackFromCache();
          if (cached) return cached;
          return new Response('Offline', {
            status: 503,
            statusText: 'Offline',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
      })(),
    );
    return;
  }

  // Static assets: CacheFirst with runtime caching for lazy-loaded chunks & secondary icons
  // so SW install stays minimal on Slow 3G while visited views still become offline-ready.
  if (
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/sounds/') ||
    url.pathname === '/manifest.webmanifest'
  ) {
    event.respondWith(
      (async () => {
        const cached = await matchPrecachedAsset(request);
        if (cached) return cached;
        const networkResponse = await fetch(request);
        if (
          networkResponse &&
          networkResponse.ok &&
          networkResponse.type === 'basic'
        ) {
          try {
            const targetCacheName = IS_STAMPED ? ACTIVE_CACHE_NAME : null;
            if (targetCacheName) {
              const cache = await caches.open(targetCacheName);
              await cache.put(request, networkResponse.clone());
            }
          } catch {
            // Best-effort runtime cache; ignore quota errors
          }
        }
        return networkResponse;
      })(),
    );
  }
});

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let payload = null;
      if (event.data) {
        try {
          payload = event.data.json();
        } catch {
          try {
            const rawText = event.data.text();
            if (rawText) {
              payload = { body: rawText };
            }
          } catch {
            payload = null;
          }
        }
      }

      const title =
        payload && typeof payload.title === 'string' && payload.title.trim()
          ? payload.title.trim()
          : 'جدول المحاسبة';
      const body =
        payload && typeof payload.body === 'string' && payload.body.trim()
          ? payload.body.trim()
          : 'تذكير جديد بالمحاسبة اليومية.';
      const tag =
        payload && typeof payload.tag === 'string' && payload.tag.trim()
          ? payload.tag.trim()
          : 'mohasba-reminder';
      const rawUrl =
        payload && typeof payload.url === 'string' && payload.url.trim()
          ? payload.url.trim()
          : '/';

      await self.registration.showNotification(title, {
        body,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge-96.png',
        tag,
        dir: 'rtl',
        lang: 'ar',
        data: { url: rawUrl },
      });

      if (
        payload &&
        typeof payload.badgeCount === 'number' &&
        Number.isFinite(payload.badgeCount) &&
        payload.badgeCount >= 0
      ) {
        const count = Math.floor(payload.badgeCount);
        if (typeof navigator !== 'undefined' && typeof navigator.setAppBadge === 'function') {
          navigator.setAppBadge(count).catch(() => {});
        }
      }
    })(),
  );
});

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const oldSub = event.oldSubscription;
        const options = oldSub?.options?.applicationServerKey
          ? {
              userVisibleOnly: true,
              applicationServerKey: oldSub.options.applicationServerKey,
            }
          : null;
        if (!options) return;

        const newSub = await self.registration.pushManager.subscribe(options);
        const subJson = newSub.toJSON();
        if (!subJson.endpoint || !subJson.keys?.p256dh || !subJson.keys?.auth) {
          return;
        }
        await fetch('/api/push/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint: subJson.endpoint,
            keys: {
              p256dh: subJson.keys.p256dh,
              auth: subJson.keys.auth,
            },
          }),
        });
      } catch {
        // Best-effort silent re-subscription; client refreshes on next open
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawTarget =
    event.notification?.data && typeof event.notification.data.url === 'string'
      ? event.notification.data.url
      : '/';

  let targetUrl = `${self.location.origin}/`;
  try {
    const resolved = new URL(rawTarget, self.location.origin);
    if (resolved.origin === self.location.origin) {
      targetUrl = resolved.href;
    }
  } catch {
    targetUrl = `${self.location.origin}/`;
  }

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      for (const client of windowClients) {
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin === self.location.origin && 'focus' in client) {
            await client.focus();
            client.postMessage({
              type: 'NOTIFICATION_NAVIGATE',
              url: targetUrl,
            });
            return;
          }
        } catch {
          // ignore invalid client URL
        }
      }

      await self.clients.openWindow(targetUrl);
    })(),
  );
});
