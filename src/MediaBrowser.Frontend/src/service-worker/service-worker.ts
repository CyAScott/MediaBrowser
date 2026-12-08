/// <reference lib="webworker" />
// Entry point of the service worker, bundled to `sw.js` by scripts/build-service-worker.mjs.
import { IdbStaticCacheStore } from './idb-store';
import { CHECK_STATIC_FILES, STATIC_FILES_UPDATED, StaticFilesUpdatedMessage } from './messages';
import { CACHE_NAME, StaticCache, SyncResult } from './static-cache';

declare const self: ServiceWorkerGlobalScope;

const staticCache = new StaticCache({
  fetch: (input, init) => fetch(input, init),
  openCache: () => caches.open(CACHE_NAME),
  store: new IdbStaticCacheStore(indexedDB),
  scope: self.registration.scope,
});

async function sync(): Promise<SyncResult | null> {
  try {
    return await staticCache.sync();
  } catch (error) {
    console.warn('Static file cache check failed', error);
    return null;
  }
}

async function notifyUpdated(result: SyncResult | null): Promise<void> {
  if (result?.status !== 'updated' || result.firstSync) {
    return;
  }
  const message: StaticFilesUpdatedMessage = { type: STATIC_FILES_UPDATED };
  for (const client of await self.clients.matchAll({ type: 'window' })) {
    client.postMessage(message);
  }
}

self.addEventListener('install', (event) => {
  // A failed initial download must not block installation: requests then go to the network.
  event.waitUntil(sync().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  if ((event.data as { type?: unknown } | null)?.type === CHECK_STATIC_FILES) {
    event.waitUntil(sync().then(notifyUpdated));
  }
});

self.addEventListener('fetch', (event) => {
  if (!staticCache.routeFor(event.request)) {
    return;
  }
  event.respondWith(
    staticCache
      .respond(event.request)
      .catch((error: unknown) => {
        console.warn('Static file cache lookup failed', error);
        return null;
      })
      .then((response) => response ?? fetch(event.request)),
  );
});
