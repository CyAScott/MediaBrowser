/// <reference lib="webworker" />
// Entry point of the service worker, bundled to `sw.js` by scripts/build-service-worker.mjs.
import { ApiOrigin } from './api-origin';
import { IdbApiOriginStore } from './api-origin-store';
import { DOWNLOADS_CACHE_NAME, MediaDownloads } from './downloads';
import { IdbDownloadStore } from './downloads-store';
import { IdbStaticCacheStore } from './idb-store';
import {
  CHECK_STATIC_FILES,
  CLEAR_DOWNLOADS,
  DOWNLOAD_MEDIA,
  DownloadMediaMessage,
  DownloadWorkerMessage,
  GET_DOWNLOAD_PROGRESS,
  KEEP_ALIVE,
  REFRESH_STATIC_FILES,
  REMOVE_DOWNLOAD,
  RemoveDownloadMessage,
  SET_API_ORIGIN,
  SetApiOriginMessage,
  ApiOriginSetMessage,
  API_ORIGIN_SET,
  STATIC_FILES_REFRESHED,
  STATIC_FILES_UPDATED,
  StaticFilesRefreshedMessage,
  StaticFilesUpdatedMessage,
} from './messages';
import { CACHE_NAME, StaticCache, SyncResult } from './static-cache';

declare const self: ServiceWorkerGlobalScope;

// API requests, including downloads, go to the origin selected in the app (see api-origin.ts).
const apiOrigin = new ApiOrigin({
  fetch: (input, init) => fetch(input, init),
  store: new IdbApiOriginStore(indexedDB),
  scope: self.registration.scope,
});

const staticCache = new StaticCache({
  fetch: (input, init) => fetch(input, init),
  openCache: () => caches.open(CACHE_NAME),
  store: new IdbStaticCacheStore(indexedDB),
  scope: self.registration.scope,
});

async function broadcast(
  message: StaticFilesUpdatedMessage | DownloadWorkerMessage,
): Promise<void> {
  for (const client of await self.clients.matchAll({ type: 'window' })) {
    client.postMessage(message);
  }
}

const downloads = new MediaDownloads({
  fetch: apiOrigin.fetch,
  openCache: () => caches.open(DOWNLOADS_CACHE_NAME),
  deleteCache: () => caches.delete(DOWNLOADS_CACHE_NAME),
  store: new IdbDownloadStore(indexedDB),
  notify: (message) => void broadcast(message),
  scope: self.registration.scope,
});

async function resumeDownloads(): Promise<void> {
  try {
    await downloads.resumePending();
  } catch (error) {
    console.warn('Resuming downloads failed', error);
  }
}

async function sync(): Promise<SyncResult | null> {
  try {
    return await staticCache.sync();
  } catch (error) {
    console.warn('Static file cache check failed', error);
    return null;
  }
}

async function refresh(reply: MessagePort | undefined): Promise<void> {
  let message: StaticFilesRefreshedMessage;
  try {
    const result = await staticCache.refresh();
    message = {
      type: STATIC_FILES_REFRESHED,
      ok: true,
      downloaded: result.status === 'updated' ? result.downloaded : 0,
    };
  } catch (error) {
    console.warn('Static file refresh failed', error);
    message = { type: STATIC_FILES_REFRESHED, ok: false, error: String(error) };
  }
  reply?.postMessage(message);
}

async function setApiOrigin(origin: string | null, reply: MessagePort | undefined): Promise<void> {
  try {
    await apiOrigin.set(origin);
  } catch (error) {
    console.warn('Storing the API origin failed', error);
  }
  const message: ApiOriginSetMessage = { type: API_ORIGIN_SET };
  reply?.postMessage(message);
}

async function notifyUpdated(result: SyncResult | null): Promise<void> {
  if (result?.status !== 'updated' || result.firstSync) {
    return;
  }
  await broadcast({ type: STATIC_FILES_UPDATED });
}

self.addEventListener('install', (event) => {
  // A failed initial download must not block installation: requests then go to the network.
  event.waitUntil(sync().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
  const data = event.data as { type?: unknown } | null;
  switch (data?.type) {
    case CHECK_STATIC_FILES:
      event.waitUntil(sync().then(notifyUpdated));
      break;
    case REFRESH_STATIC_FILES:
      event.waitUntil(refresh(event.ports[0]));
      break;
    case SET_API_ORIGIN:
      event.waitUntil(setApiOrigin((data as SetApiOriginMessage).origin, event.ports[0]));
      break;
    case DOWNLOAD_MEDIA:
      // waitUntil keeps the worker alive for the whole download.
      event.waitUntil(downloads.download((data as DownloadMediaMessage).media));
      break;
    case REMOVE_DOWNLOAD:
      event.waitUntil(downloads.remove((data as RemoveDownloadMessage).id));
      break;
    case CLEAR_DOWNLOADS:
      event.waitUntil(downloads.clear());
      break;
    case GET_DOWNLOAD_PROGRESS:
      downloads.progress().forEach((message) => event.source?.postMessage(message));
      event.waitUntil(resumeDownloads());
      break;
    case KEEP_ALIVE:
      // Receiving the message resets the idle timer. If the browser killed the worker during a
      // download, this message started a new one: pick the download up where it stopped.
      event.waitUntil(resumeDownloads());
      break;
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (downloads.handles(request)) {
    event.respondWith(
      downloads
        .respond(request)
        .catch((error: unknown) => {
          console.warn('Download cache lookup failed', error);
          return null;
        })
        .then((response) => response ?? apiOrigin.fetch(request)),
    );
    return;
  }

  const recordId = downloads.recordIdFor(request);
  if (recordId) {
    event.respondWith(downloads.respondRecord(request, recordId));
    return;
  }

  if (apiOrigin.intercepts(request)) {
    event.respondWith(apiOrigin.fetch(request));
    return;
  }

  if (!staticCache.routeFor(request)) {
    return;
  }
  event.respondWith(
    staticCache
      .respond(request)
      .catch((error: unknown) => {
        console.warn('Static file cache lookup failed', error);
        return null;
      })
      .then((response) => response ?? fetch(request)),
  );
});
