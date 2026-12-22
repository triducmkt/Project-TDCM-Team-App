/* TDCM App Service Worker — Static Shell + Web Push Only */
'use strict';

const SHELL_CACHE = 'tdcm-pwa-shell-v2';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/badge-72.png'
];

function isBypassHostOrPath(url) {
  const host = (url.hostname || '').toLowerCase();
  const path = url.pathname || '';
  if (
    host === 'script.google.com' ||
    host.endsWith('.googleusercontent.com') ||
    host === 'javis.triduccar.media' ||
    host.endsWith('.triduccar.media')
  ) {
    return true;
  }
  if (path.startsWith('/api/')) {
    return true;
  }
  return false;
}

function normalizeSafeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '/';
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return '/';
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, self.location.origin);
    if (parsed.origin === self.location.origin) {
      return parsed.pathname + parsed.search + parsed.hash;
    }
    if (parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch (_) {
    return '/';
  }
  return '/';
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }

  // Never cache external GAS, googleusercontent, Javis/ROG, /api/*, or /api/voice/* requests
  if (isBypassHostOrPath(url)) return;

  // Only handle same-origin shell assets
  if (url.origin !== self.location.origin) return;

  const isHtmlNav =
    req.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html';

  if (isHtmlNav) {
    // Network-First for HTML navigation
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(SHELL_CACHE).then((cache) => {
              cache.put('/index.html', clone);
            }).catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches.match('/index.html').then((cached) => cached || caches.match('/'))
        )
    );
    return;
  }

  // Cache-First for /icons/* and /manifest.json
  const isStaticAsset =
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.json';

  if (isStaticAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(SHELL_CACHE).then((cache) => {
              cache.put(req, clone);
            }).catch(() => {});
          }
          return res;
        });
      })
    );
  }
});

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch (_) {
      try {
        const text = event.data.text();
        if (text) payload = { body: text };
      } catch (__) {
        payload = {};
      }
    }
  }

  const title = (typeof payload.title === 'string' && payload.title.trim())
    ? payload.title.trim()
    : 'Thông báo mới';
  const body = (typeof payload.body === 'string' && payload.body.trim())
    ? payload.body.trim()
    : 'Bạn có cập nhật mới.';
  const pushId = (payload.pushId !== undefined && payload.pushId !== null)
    ? String(payload.pushId).trim()
    : '';
  const tag = (typeof payload.tag === 'string' && payload.tag.trim())
    ? payload.tag.trim()
    : ('tdcm-' + (pushId || Date.now()));
  const targetUrl = normalizeSafeUrl(payload.url);
  const trackEndpoint = (typeof payload.trackEndpoint === 'string' && payload.trackEndpoint.trim())
    ? payload.trackEndpoint.trim()
    : '';
  const lane = (typeof payload.lane === 'string' && payload.lane.trim())
    ? payload.lane.trim()
    : '';

  const options = {
    body: body,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    tag: tag,
    renotify: false,
    data: {
      url: targetUrl,
      pushId: pushId,
      lane: lane,
      trackEndpoint: trackEndpoint
    }
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const targetUrl = normalizeSafeUrl(data.url);
  const pushId = data.pushId ? String(data.pushId) : '';
  const trackEndpoint = data.trackEndpoint ? String(data.trackEndpoint) : '';

  const tasks = [];

  if (trackEndpoint && pushId) {
    try {
      const trackUrl = new URL(trackEndpoint, self.location.origin);
      if (trackUrl.protocol === 'https:' || trackUrl.origin === self.location.origin) {
        tasks.push(
          fetch(trackUrl.href, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pushId: pushId }),
            keepalive: true
          }).catch(() => {})
        );
      }
    } catch (_) {}
  }

  tasks.push(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      const absoluteTarget = new URL(targetUrl, self.location.origin);

      for (const client of windowClients) {
        try {
          const clientUrl = new URL(client.url);
          if (clientUrl.origin === self.location.origin) {
            return client.focus().then((focused) => {
              const targetClient = focused || client;
              if (targetUrl && targetUrl !== '/' && 'navigate' in targetClient && absoluteTarget.origin === self.location.origin) {
                return targetClient.navigate(absoluteTarget.href).catch(() => targetClient);
              }
              return targetClient;
            });
          }
        } catch (_) {}
      }

      if (self.clients.openWindow) {
        return self.clients.openWindow(absoluteTarget.href);
      }
      return null;
    })
  );

  event.waitUntil(Promise.all(tasks));
});
