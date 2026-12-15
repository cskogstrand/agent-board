// Service worker: gjør appen installerbar og viser et skall selv om Macen er utilgjengelig.
// Live-data (/events, /api) går alltid rett til serveren og lagres aldri.
const CACHE = 'agent-board-v18';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/fonts/schibsted-grotesk-latin-wght-normal.woff2', '/fonts/schibsted-grotesk-latin-ext-wght-normal.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/events') || url.pathname.startsWith('/api/')) return;
  if (url.searchParams.has('token')) return; // innlogging med redirect håndteres av nettleseren selv
  // Nett først (alltid nyeste versjon), cache som reserve.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && (e.request.mode === 'navigate' || SHELL.includes(url.pathname))) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request.mode === 'navigate' ? '/' : e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request.mode === 'navigate' ? '/' : e.request))
  );
});

// Push fra Macen. iOS krever at hver push viser et varsel, ellers trekkes tillatelsen tilbake.
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  // Tallet på app-ikonet. Feiler det, skal varselet likevel vises.
  const badge = Number.isInteger(d.badge) && 'setAppBadge' in navigator
    ? (d.badge ? navigator.setAppBadge(d.badge) : navigator.clearAppBadge()).catch(() => {}) : null;
  e.waitUntil(Promise.all([badge, self.registration.showNotification(d.title || 'Agent Board', {
    body: d.body || '', tag: d.tag || d.id || 'agent-board', renotify: true, data: { id: d.id }, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
  })]));
});

// Trykk på et varsel: åpne appen og agenten det gjelder.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const id = (e.notification.data || {}).id;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        c.postMessage({ type: 'open', id });
        return c.focus();
      }
      return self.clients.openWindow('/' + (id ? '#agent=' + encodeURIComponent(id) : ''));
    })
  );
});
