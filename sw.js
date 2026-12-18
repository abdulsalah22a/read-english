/* Read English service worker: every online load checks the network first, so a
   new deploy is visible on the next reload. Offline still works from the cache. */
const VERSION = '20261218052000';
const CACHE = 'read-english-' + VERSION;
const SHELL = ['./', 'index.html', 'main.css?v=' + VERSION, 'main.js?v=' + VERSION];

const withTimeout = (ms, run) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('slow network')), ms);
    run().then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
});

const isCode = (url) => /\/main\.(js|css)$/.test(url.pathname)
    || url.pathname.indexOf('/chunks/') !== -1
    || /\/sw\.js$/.test(url.pathname);

self.addEventListener('install', (event) => {
    // Take over as soon as the new file is in, so a stuck old cache cannot
    // outlive a deploy while a tab stays open.
    self.skipWaiting();
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => undefined));
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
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

    // Pages: the network decides, the cache only covers being offline.
    if (req.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const fresh = await withTimeout(4000, () => fetch(req, { cache: 'no-store' }));
                if (fresh && fresh.ok) {
                    const cache = await caches.open(CACHE);
                    cache.put('index.html', fresh.clone()).catch(() => undefined);
                }
                return fresh;
            } catch {
                const cache = await caches.open(CACHE);
                return (await cache.match('index.html')) || (await cache.match('./')) || Response.error();
            }
        })());
        return;
    }

    // Code: check with the server (a cheap 304 when nothing changed), fall back to cache.
    if (isCode(url)) {
        event.respondWith((async () => {
            const cache = await caches.open(CACHE);
            try {
                const fresh = await withTimeout(5000, () => fetch(req, { cache: 'no-cache' }));
                if (fresh && fresh.ok) cache.put(req, fresh.clone()).catch(() => undefined);
                return fresh;
            } catch {
                return (await cache.match(req)) || Response.error();
            }
        })());
        return;
    }

    // Pictures, fonts, audio and video: cache first, refresh in the background.
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(req);
        const network = fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone()).catch(() => undefined);
            return res;
        }).catch(() => undefined);
        return hit || (await network) || Response.error();
    })());
});
