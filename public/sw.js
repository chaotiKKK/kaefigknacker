/* Käfigknacker service worker: keeps the app usable offline after the first visit. */
const CACHE = 'kaefigknacker-v2';
const CORE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './samples/puzzle-1.webp',
  './samples/puzzle-2.webp',
];

async function cacheUrl(cache, url) {
  try {
    const res = await fetch(url, { cache: 'reload' });
    if (res && res.ok) await cache.put(url, res.clone());
    return res;
  } catch {
    return null;
  }
}

async function precache(cache) {
  await cache.addAll(CORE);
  // The hashed JS/CSS/font files only exist in the production build. Read them
  // from index.html and the CSS so an offline start works even with a cold HTTP cache.
  const htmlRes = await cacheUrl(cache, './index.html');
  if (!htmlRes) return;
  const html = await htmlRes.text();
  const assets = new Set();
  for (const match of html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)) {
    assets.add('./' + match[1]);
  }
  for (const url of assets) {
    if (url.endsWith('.css')) {
      const css = await (await cache.match(url))?.text();
      if (!css) continue;
      const fonts = new Set();
      for (const match of css.matchAll(/url\((['"]?)([^'")]+)\1\)/g)) {
        const raw = match[2];
        if (raw.startsWith('data:') || raw.startsWith('http')) continue;
        try {
          fonts.add(new URL(raw, new URL(url, self.location.href)).href);
        } catch {
          /* ignore malformed url */
        }
      }
      await Promise.all([...fonts].map((fontUrl) => cacheUrl(cache, fontUrl)));
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => precache(cache))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html')),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    }),
  );
});
