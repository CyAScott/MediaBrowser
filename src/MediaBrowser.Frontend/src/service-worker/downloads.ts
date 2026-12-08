import { DownloadRecord, DownloadStore } from './downloads-store';
import {
  DOWNLOAD_COMPLETE,
  DOWNLOAD_FAILED,
  DOWNLOAD_PROGRESS,
  DownloadableMedia,
  DownloadProgressMessage,
  DownloadWorkerMessage,
} from './messages';

export const DOWNLOADS_CACHE_NAME = 'mediabrowser-downloads';

/** Minimum time between two progress messages for the same download. */
const PROGRESS_INTERVAL_MS = 500;

/** Media files and thumbnails: `/api/media/{id}/file...`. */
const FILE_PATTERN = /^\/api\/media\/[^/]+\/file(\/.*)?$/i;
/** A media record: `/api/media/{id}`. */
const RECORD_PATTERN = /^\/api\/media\/([0-9a-f-]{36})$/i;

export interface MediaDownloadsDeps {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  openCache: () => Promise<Cache>;
  deleteCache: () => Promise<boolean>;
  store: DownloadStore;
  /** Sends a message to every window of the app. */
  notify: (message: DownloadWorkerMessage) => void;
  /** Origin and base path the worker serves, normally `registration.scope`. */
  scope: string;
  now?: () => number;
}

interface ActiveDownload {
  media: DownloadableMedia;
  controller: AbortController;
  received: number;
  total?: number;
  lastNotified: number;
  done: Promise<void>;
}

/**
 * Cache key of a downloaded file. The API's paths are case-insensitive and query strings only bust
 * the HTTP cache, so both are ignored when matching requests to downloads.
 */
export function downloadKey(url: string, scope: string): string {
  const parsed = new URL(url, scope);
  return parsed.origin + parsed.pathname.toLowerCase();
}

/**
 * Answers a request for a cached file, honouring a single `Range` header so media elements can
 * seek. Unsupported range forms get the whole file.
 */
export async function rangeResponse(cached: Response, range: string | null): Promise<Response> {
  if (!range) {
    return cached;
  }
  const blob = await cached.blob();
  const size = blob.size;
  const type = cached.headers.get('Content-Type') ?? blob.type;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || (match[1] === '' && match[2] === '')) {
    return new Response(blob, {
      headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
    });
  }

  let start: number;
  let end: number;
  if (match[1] === '') {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1, type), {
    status: 206,
    headers: {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
    },
  });
}

/** Removes one download's record and cached files. */
export async function deleteDownload(store: DownloadStore, cache: Cache, id: string): Promise<void> {
  const record = await store.get(id);
  await store.delete(id);
  await Promise.all((record?.keys ?? []).map((key) => cache.delete(key)));
}

/**
 * Downloads media files into Cache Storage for offline playback, records them in IndexedDB and
 * serves them back to the media element through the media file routes.
 */
export class MediaDownloads {
  private readonly active = new Map<string, ActiveDownload>();

  constructor(private readonly deps: MediaDownloadsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private key(url: string): string {
    return downloadKey(url, this.deps.scope);
  }

  /** Starts downloading a media record; resolves when it is stored or has failed. */
  download(media: DownloadableMedia): Promise<void> {
    const existing = this.active.get(media.id);
    if (existing) {
      return existing.done;
    }
    const entry: ActiveDownload = {
      media,
      controller: new AbortController(),
      received: 0,
      total: media.size,
      lastNotified: 0,
      done: Promise.resolve(),
    };
    this.active.set(media.id, entry);
    entry.done = this.run(entry).finally(() => this.active.delete(media.id));
    return entry.done;
  }

  /** Progress of every download still running, e.g. for a window that was reloaded. */
  progress(): DownloadProgressMessage[] {
    return [...this.active.values()].map((entry) => this.progressMessage(entry));
  }

  /** Cancels a running download and removes a stored one. */
  async remove(id: string): Promise<void> {
    const entry = this.active.get(id);
    entry?.controller.abort();
    await entry?.done;
    await deleteDownload(this.deps.store, await this.deps.openCache(), id);
  }

  /** Cancels every download and deletes all downloaded files and records. */
  async clear(): Promise<void> {
    const running = [...this.active.values()];
    running.forEach((entry) => entry.controller.abort());
    await Promise.all(running.map((entry) => entry.done));
    await this.deps.store.clear();
    await this.deps.deleteCache();
  }

  private progressMessage(entry: ActiveDownload): DownloadProgressMessage {
    return {
      type: DOWNLOAD_PROGRESS,
      media: entry.media,
      received: entry.received,
      total: entry.total,
    };
  }

  private reportProgress(entry: ActiveDownload, force = false): void {
    const now = this.now();
    if (force || now - entry.lastNotified >= PROGRESS_INTERVAL_MS) {
      entry.lastNotified = now;
      this.deps.notify(this.progressMessage(entry));
    }
  }

  private async run(entry: ActiveDownload): Promise<void> {
    const { media, controller } = entry;
    const { signal } = controller;
    const keys: string[] = [];
    try {
      if (await this.deps.store.get(media.id)) {
        this.deps.notify({ type: DOWNLOAD_COMPLETE, id: media.id });
        return;
      }
      this.reportProgress(entry, true);
      const cache = await this.deps.openCache();

      const fileKey = this.key(media.url);
      keys.push(fileKey);
      await this.fetchInto(cache, media.url, fileKey, signal, entry);

      if (media.thumbnailUrl) {
        const thumbnailKey = this.key(media.thumbnailUrl);
        keys.push(thumbnailKey);
        try {
          await this.fetchInto(cache, media.thumbnailUrl, thumbnailKey, signal);
        } catch (error) {
          // The thumbnail is optional: keep the download without it unless it was cancelled.
          if (signal.aborted) {
            throw error;
          }
          keys.pop();
        }
      }

      signal.throwIfAborted();
      const record: DownloadRecord = {
        id: media.id,
        media,
        keys,
        size: entry.received,
        downloadedOn: new Date(this.now()).toISOString(),
      };
      await this.deps.store.put(record);
      this.deps.notify({ type: DOWNLOAD_COMPLETE, id: media.id });
    } catch (error) {
      const cache = await this.deps.openCache();
      await Promise.all(keys.map((key) => cache.delete(key)));
      if (!signal.aborted) {
        console.warn(`Download of ${media.id} failed`, error);
        this.deps.notify({
          type: DOWNLOAD_FAILED,
          id: media.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Downloads a URL into the cache, counting bytes into `progress` when given. */
  private async fetchInto(
    cache: Cache,
    url: string,
    key: string,
    signal: AbortSignal,
    progress?: ActiveDownload,
  ): Promise<void> {
    const response = await this.deps.fetch(new URL(url, this.deps.scope).href, {
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (response.status !== 200 || !response.body) {
      throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
    }
    if (!progress) {
      await cache.put(key, response);
      return;
    }

    const length = Number(response.headers.get('Content-Length'));
    if (length > 0) {
      progress.total = length;
    }
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        progress.received += chunk.byteLength;
        this.reportProgress(progress);
        controller.enqueue(chunk);
      },
    });
    await cache.put(
      key,
      new Response(response.body.pipeThrough(counter), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
    );
    this.reportProgress(progress, true);
  }

  /** True when the request is for a media file or thumbnail that may have been downloaded. */
  handles(request: Request): boolean {
    if (request.method !== 'GET') {
      return false;
    }
    const url = new URL(request.url);
    return url.origin === new URL(this.deps.scope).origin && FILE_PATTERN.test(url.pathname);
  }

  /** Answers a media file request from the downloads, or resolves to null if not downloaded. */
  async respond(request: Request): Promise<Response | null> {
    if (!this.handles(request)) {
      return null;
    }
    const cache = await this.deps.openCache();
    const cached = await cache.match(this.key(request.url));
    return cached ? rangeResponse(cached, request.headers.get('Range')) : null;
  }

  /** Id of the media record a request asks for (`GET /api/media/{id}`), or null. */
  recordIdFor(request: Request): string | null {
    if (request.method !== 'GET') {
      return null;
    }
    const url = new URL(request.url);
    if (url.origin !== new URL(this.deps.scope).origin) {
      return null;
    }
    return RECORD_PATTERN.exec(url.pathname)?.[1] ?? null;
  }

  /** Fetches a media record, falling back to the downloaded copy when the network fails. */
  async respondRecord(request: Request, id: string): Promise<Response> {
    try {
      return await this.deps.fetch(request);
    } catch (error) {
      const record = await this.deps.store.get(id).catch(() => undefined);
      if (!record) {
        throw error;
      }
      return new Response(JSON.stringify(record.media), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }
}
