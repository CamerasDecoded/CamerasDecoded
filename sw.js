/* sw.js — Cameras Decoded service worker.
   Static file, GitHub Pages safe. Exists so the app is installable
   (Android/Chrome require a fetch handler) and so installed users get
   a graceful offline fallback. Conservative by design:
   - Only same-origin GET requests are touched. Firebase, CDNs, Stripe: never.
   - Pages (navigations): network-first, cache fallback — content stays fresh.
   - Static assets: stale-while-revalidate — fast repeat loads, fresh in background. */
'use strict';

const CACHE = 'cd-v2';
const LAST_CACHE = 'cd-last-screen';
const LAST_KEY = '/__cd_last_screen';
/* Screens never restored: landing, auth, money, admin, launchers, share doors.
   The launchers stamp app context and role-check into their dashboards;
   recording one as a "last screen" would bounce the other app through it. */
const LAST_SKIP = /^\/(index\.html)?$|^\/(login|signup|sign-up|register|auth|checkout|pro-checkout|cart|admin[^/]*|launch-[^/]*|404|p|g|ref)(\/|\.|$)/;
function lastScreenPath(url) {
  if (LAST_SKIP.test(url.pathname)) return null;
  if (!/\.html$/.test(url.pathname) && url.pathname.indexOf('/camera-select/') !== 0) return null;
  return url.pathname + url.search;
}
function recordLastScreen(url) {
  const path = lastScreenPath(url);
  if (!path) return;
  caches.open(LAST_CACHE).then((c) => c.put(LAST_KEY, new Response(
    JSON.stringify({ path: path, ts: Date.now() }),
    { headers: { 'Content-Type': 'application/json' } }
  ))).catch(() => {});
}

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== LAST_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  /* Restore-last-screen probe from the landing page (standalone only,
     checked there). Answered from the last-screen cache, never network. */
  if (url.pathname === LAST_KEY) {
    event.respondWith(
      caches.open(LAST_CACHE).then((c) => c.match(LAST_KEY))
        .then((hit) => hit || new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } }))
        .catch(() => new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } }))
    );
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) recordLastScreen(url);
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => hit);
      return hit || net;
    })
  );
});
