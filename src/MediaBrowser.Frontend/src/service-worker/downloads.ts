import { DownloadRecord, DownloadStore, StoredFile } from './downloads-store';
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

/**
 * Size of the cache entries a media file is split into. Each one is held in memory while it is
 * stored or served, so this bounds the worker's memory use; it is also the most a download loses
 * when the worker is killed.
 */
export const CHUNK_SIZE = 8 * 1024 * 1024;

/** Network failures retried, from where the download stopped, before a download fails. */
const MAX_RETRIES = 5;
const RETRY_DELAY_MS = 2000;

/** Media files and thumbnails: `/api/media/{id}/file...`. */
const FILE_PATTERN = /^\/api\/media\/([^/]+)\/file(\/.*)?$/i;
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
  /** Delay before retrying a failed request, multiplied by the attempt number. */
  retryDelayMs?: number;
  /** Size of the chunks new downloads are stored in; defaults to CHUNK_SIZE. */
  chunkSize?: number;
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

export interface ByteRange {
  start: number;
  /** Inclusive. */
  end: number;
}

/**
 * Parses a single `bytes=` Range header against a file size. Returns null when there is no range
 * or its form is unsupported (the whole file is sent), and 'unsatisfiable' when it is outside the
 * file.
 */
export function parseRange(range: string | null, size: number): ByteRange | 'unsatisfiable' | null {
  const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (!match || (match[1] === '' && match[2] === '')) {
    return null;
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
  return start >= size || start > end ? 'unsatisfiable' : { start, end };
}

function partialHeaders(type: string, range: ByteRange | null, size: number): HeadersInit {
  const headers: Record<string, string> = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
  if (range) {
    headers['Content-Length'] = String(range.end - range.start + 1);
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
  } else {
    headers['Content-Length'] = String(size);
  }
  return headers;
}

function unsatisfiable(size: number): Response {
  return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
}

/**
 * Answers a request for a small file cached whole (a thumbnail), honouring a single `Range`
 * header. Unsupported range forms get the whole file.
 */
export async function rangeResponse(
  cached: Response,
  rangeHeader: string | null,
): Promise<Response> {
  if (!rangeHeader) {
    return cached;
  }
  const blob = await cached.blob();
  const type = cached.headers.get('Content-Type') ?? blob.type;
  const range = parseRange(rangeHeader, blob.size);
  if (range === 'unsatisfiable') {
    return unsatisfiable(blob.size);
  }
  return new Response(range ? blob.slice(range.start, range.end + 1, type) : blob, {
    status: range ? 206 : 200,
    headers: partialHeaders(type, range, blob.size),
  });
}

/** Cache key of one chunk of a stored file. */
export function chunkKey(file: Pick<StoredFile, 'key'>, index: number): string {
  return `${file.key}?chunk=${index}`;
}

/**
 * Keys of every chunk that may be cached for a file, including one past the recorded size: the
 * worker can be killed after caching a chunk but before recording it.
 */
function chunkKeys(file: StoredFile): string[] {
  const last = Math.floor(file.size / file.chunkSize);
  return Array.from({ length: last + 1 }, (_, index) => chunkKey(file, index));
}

/**
 * Answers a request for a chunked file, honouring a single `Range` header so media elements can
 * seek. Chunks are read one at a time as the body is consumed, so a large file is never held in
 * memory.
 */
export function chunkedResponse(
  cache: Cache,
  file: StoredFile,
  rangeHeader: string | null,
): Response {
  const size = file.size;
  const range = parseRange(rangeHeader, size);
  if (range === 'unsatisfiable') {
    return unsatisfiable(size);
  }
  const end = range ? range.end : size - 1;
  let position = range ? range.start : 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (position > end) {
        controller.close();
        return;
      }
      const index = Math.floor(position / file.chunkSize);
      const cached = await cache.match(chunkKey(file, index));
      if (!cached) {
        throw new Error(`Chunk ${index} of ${file.key} is missing`);
      }
      const bytes = new Uint8Array(await cached.arrayBuffer());
      const chunkStart = index * file.chunkSize;
      const piece = bytes.subarray(position - chunkStart, end + 1 - chunkStart);
      if (piece.byteLength === 0) {
        throw new Error(`Chunk ${index} of ${file.key} is truncated`);
      }
      position += piece.byteLength;
      controller.enqueue(piece);
    },
  });
  return new Response(body, {
    status: range ? 206 : 200,
    headers: partialHeaders(file.contentType, range, size),
  });
}

/** Removes one download's record and cached files. */
export async function deleteDownload(
  store: DownloadStore,
  cache: Cache,
  id: string,
): Promise<void> {
  const record = await store.get(id);
  await store.delete(id);
  const keys = [...(record?.keys ?? []), ...(record?.file ? chunkKeys(record.file) : [])];
  await Promise.all(keys.map((key) => cache.delete(key)));
}

/** True for the errors a lost connection causes, as opposed to HTTP or storage errors. */
function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError;
}

async function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
  signal.throwIfAborted();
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

  /**
   * Restarts downloads that were interrupted, e.g. because the browser killed the worker. Resolves
   * when they have finished; downloads already running are left alone.
   */
  async resumePending(): Promise<void> {
    const records = await this.deps.store.getAll();
    await Promise.all(records.filter((r) => r.pending).map((r) => this.download(r.media)));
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
    try {
      const existing = await this.deps.store.get(media.id);
      if (existing && !existing.pending) {
        this.deps.notify({ type: DOWNLOAD_COMPLETE, id: media.id });
        return;
      }
      // Recorded before anything is fetched, so an interrupted download is resumed, not lost.
      const record: DownloadRecord = existing?.file
        ? existing
        : {
            id: media.id,
            media,
            keys: [],
            file: {
              key: this.key(media.url),
              contentType: 'application/octet-stream',
              chunkSize: this.deps.chunkSize ?? CHUNK_SIZE,
              size: 0,
            },
            pending: true,
            size: 0,
            downloadedOn: '',
          };
      const file = record.file!;
      await this.deps.store.put(record);
      entry.received = file.size;
      entry.total = file.total ?? media.size;
      this.reportProgress(entry, true);

      const cache = await this.deps.openCache();
      await this.downloadFile(cache, record, entry, signal);

      const keys: string[] = [];
      if (media.thumbnailUrl) {
        const thumbnailKey = this.key(media.thumbnailUrl);
        try {
          await this.fetchInto(cache, media.thumbnailUrl, thumbnailKey, signal);
          keys.push(thumbnailKey);
        } catch (error) {
          // The thumbnail is optional: keep the download without it unless it was cancelled.
          if (signal.aborted) {
            throw error;
          }
        }
      }

      signal.throwIfAborted();
      const completed: DownloadRecord = {
        ...record,
        keys,
        size: file.size,
        downloadedOn: new Date(this.now()).toISOString(),
      };
      delete completed.pending;
      await this.deps.store.put(completed);
      this.deps.notify({ type: DOWNLOAD_COMPLETE, id: media.id });
    } catch (error) {
      // remove() and clear() delete the files themselves once a cancelled download has stopped.
      if (!signal.aborted) {
        await deleteDownload(this.deps.store, await this.deps.openCache(), media.id).catch(
          (cleanupError: unknown) => console.warn('Failed to clean up download', cleanupError),
        );
        console.warn(`Download of ${media.id} failed`, error);
        this.deps.notify({
          type: DOWNLOAD_FAILED,
          id: media.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * Downloads the media file into chunks, resuming from the last stored chunk and retrying when
   * the connection drops (e.g. while the app is in the background).
   */
  private async downloadFile(
    cache: Cache,
    record: DownloadRecord,
    entry: ActiveDownload,
    signal: AbortSignal,
  ): Promise<void> {
    const file = record.file!;
    for (let attempt = 1; ; attempt++) {
      if (file.total !== undefined && file.size >= file.total) {
        return;
      }
      const before = file.size;
      try {
        await this.fetchChunks(cache, record, entry, signal);
        return;
      } catch (error) {
        if (signal.aborted || !isNetworkError(error)) {
          throw error;
        }
        if (file.size > before) {
          attempt = 1;
        } else if (attempt >= MAX_RETRIES) {
          throw error;
        }
        console.warn(`Download of ${record.id} interrupted, retrying`, error);
        entry.received = file.size;
        this.reportProgress(entry, true);
        await delay((this.deps.retryDelayMs ?? RETRY_DELAY_MS) * attempt, signal);
      }
    }
  }

  /** Fetches the media file from `file.size` on and stores it chunk by chunk. */
  private async fetchChunks(
    cache: Cache,
    record: DownloadRecord,
    entry: ActiveDownload,
    signal: AbortSignal,
  ): Promise<void> {
    const file = record.file!;
    const headers: Record<string, string> = {};
    if (file.size > 0) {
      headers['Range'] = `bytes=${file.size}-`;
      if (file.validator) {
        headers['If-Range'] = file.validator;
      }
    }
    const response = await this.deps.fetch(new URL(record.media.url, this.deps.scope).href, {
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
    });
    const resumed =
      response.status === 206 &&
      file.size > 0 &&
      Number(/^bytes (\d+)-/.exec(response.headers.get('Content-Range') ?? '')?.[1]) === file.size;
    if (!(response.status === 200 || resumed) || !response.body) {
      await response.body?.cancel();
      throw new Error(`Failed to download ${record.media.url}: HTTP ${response.status}`);
    }

    const length = Number(response.headers.get('Content-Length'));
    if (!resumed) {
      // A fresh download, or the file changed on the server since the last attempt: start over.
      if (file.size > 0) {
        await Promise.all(chunkKeys(file).map((key) => cache.delete(key)));
      }
      file.size = 0;
      file.total = length > 0 ? length : undefined;
      file.contentType = response.headers.get('Content-Type') ?? file.contentType;
      file.validator =
        response.headers.get('ETag') ?? response.headers.get('Last-Modified') ?? undefined;
    }
    entry.received = file.size;
    entry.total = file.total ?? entry.total;

    const store = async (bytes: Uint8Array<ArrayBuffer>) => {
      await cache.put(
        chunkKey(file, Math.floor(file.size / file.chunkSize)),
        new Response(bytes, {
          headers: { 'Content-Type': file.contentType, 'Content-Length': String(bytes.byteLength) },
        }),
      );
      file.size += bytes.byteLength;
      record.size = file.size;
      await this.deps.store.put(record);
    };

    const reader = response.body.getReader();
    // The Response constructor copies the bytes, so one buffer is reused for every chunk.
    const buffer = new Uint8Array(file.chunkSize);
    let filled = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        for (let offset = 0; offset < value.byteLength;) {
          const count = Math.min(file.chunkSize - filled, value.byteLength - offset);
          buffer.set(value.subarray(offset, offset + count), filled);
          filled += count;
          offset += count;
          if (filled === file.chunkSize) {
            await store(buffer);
            filled = 0;
          }
        }
        entry.received = file.size + filled;
        this.reportProgress(entry);
      }
      if (filled > 0) {
        await store(buffer.subarray(0, filled));
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    }
    if (file.total !== undefined && file.size < file.total) {
      throw new TypeError(`Download of ${record.media.url} ended early`);
    }
    file.total = file.size;
    entry.total = file.size;
    entry.received = file.size;
    this.reportProgress(entry, true);
  }

  /** Downloads a small URL (a thumbnail) into the cache as a single entry. */
  private async fetchInto(cache: Cache, url: string, key: string, signal: AbortSignal) {
    const response = await this.deps.fetch(new URL(url, this.deps.scope).href, {
      signal,
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (response.status !== 200 || !response.body) {
      throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
    }
    await cache.put(key, response);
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
    const key = this.key(request.url);
    const range = request.headers.get('Range');
    const cache = await this.deps.openCache();
    const file = await this.storedFile(key);
    if (file) {
      return chunkedResponse(cache, file, range);
    }
    const cached = await cache.match(key);
    return cached ? rangeResponse(cached, range) : null;
  }

  /** The completely downloaded media file stored under a cache key, if any. */
  private async storedFile(key: string): Promise<StoredFile | undefined> {
    const id = FILE_PATTERN.exec(new URL(key).pathname)?.[1];
    const record = id ? await this.deps.store.get(id) : undefined;
    return record && !record.pending && record.file?.key === key ? record.file : undefined;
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
