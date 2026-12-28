/* global clients */
// The studio build's service worker. vite.config.studio.js fills in BUILD, PRECACHE and
// SPLIT_RUNTIME and writes it as /sw.js. Cached responses keep the headers they were served
// with, so a page opened offline is still cross-origin isolated.
const BUILD = '__BUILD__';
const PRECACHE = /* __PRECACHE__ */ [];
// Split's ONNX runtime (about 28 MB): kept only when the user asks for offline Split.
const SPLIT_RUNTIME = /* __SPLIT_RUNTIME__ */ [];

const SHELL = `songboard-shell-${BUILD}`;
const SPLIT = 'songboard-split-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
    })()
  );
});

async function splitRuntime(action) {
  if (action === 'remove') {
    await caches.delete(SPLIT);
    return { saved: false };
  }
  const exists = await caches.has(SPLIT);
  const cache = await caches.open(SPLIT);
  if (action === 'save' || (action === 'refresh' && exists)) {
    for (const request of await cache.keys())
      if (!SPLIT_RUNTIME.includes(new URL(request.url).pathname)) await cache.delete(request);
    for (const url of SPLIT_RUNTIME) if (!(await cache.match(url))) await cache.add(url);
  }
  const present = await Promise.all(SPLIT_RUNTIME.map((url) => cache.match(url)));
  if (!exists && action === 'status') await caches.delete(SPLIT);
  return { saved: present.every(Boolean) };
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith('songboard-shell-') && name !== SHELL) await caches.delete(name);
      await splitRuntime('refresh').catch(() => {});
      await clients.claim();
    })()
  );
});

// A new version waits here until the user presses Reload.
self.addEventListener('message', (event) => {
  const { type, action } = event.data || {};
  if (type === 'SKIP_WAITING') self.skipWaiting();
  if (type === 'SPLIT_OFFLINE') {
    const port = event.ports[0];
    event.waitUntil(
      splitRuntime(action)
        .then((result) => port?.postMessage(result))
        .catch((error) => port?.postMessage({ saved: false, error: error.message }))
    );
  }
});

// Network first; after 3 s, or with no network, the page saved with this build.
async function navigate(request) {
  const network = fetch(request);
  network.catch(() => {});
  const timeout = new Promise((resolve) => setTimeout(resolve, 3000, 'timeout'));
  const saved = async () => (await caches.open(SHELL)).match('/', { ignoreVary: true });
  try {
    const first = await Promise.race([network, timeout]);
    if (first !== 'timeout') return first;
    return (await saved()) || (await network);
  } catch (error) {
    const page = await saved();
    if (page) return page;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    // Real files (licence text) are not the app page.
    if (!/\.[a-z0-9]+$/i.test(url.pathname)) event.respondWith(navigate(request));
    return;
  }
  event.respondWith(
    caches.match(request, { ignoreVary: true }).then((hit) => hit || fetch(request))
  );
});
