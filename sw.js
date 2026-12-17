/* Read English service worker: the shell comes from cache on a repeat visit,
   and a new deploy is picked up in the background. */
const VERSION = '20261217075000';
const CACHE = 'read-english-' + VERSION;
const SHELL = ['./', 'index.html', 'main.css?v=' + VERSION, 'main.js?v=' + VERSION];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => undefined));
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
        await self.clients.claim();
    })());
});

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== location.origin) return;
    // Navigations: network first so a new deploy is seen, cache as the fallback.
    if (req.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const fresh = await fetch(req);
                const cache = await caches.open(CACHE);
                cache.put('index.html', fresh.clone()).catch(() => undefined);
                return fresh;
            } catch {
                const cache = await caches.open(CACHE);
                return (await cache.match('index.html')) || (await cache.match('./')) || Response.error();
            }
        })());
        return;
    }
    // Static assets: cache first, refresh in the background.
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req, { ignoreSearch: false });
        const network = fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone()).catch(() => undefined);
            return res;
        }).catch(() => undefined);
        return hit || (await network) || Response.error();
    })());
});
