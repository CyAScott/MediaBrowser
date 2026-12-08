// @vitest-environment node
// Node provides the web streams (TransformStream) the service worker uses; jsdom does not.
import { DownloadRecord, DownloadStore } from './downloads-store';
import { downloadKey, MediaDownloads, rangeResponse } from './downloads';
import {
  DOWNLOAD_COMPLETE,
  DOWNLOAD_FAILED,
  DOWNLOAD_PROGRESS,
  DownloadableMedia,
  DownloadWorkerMessage,
} from './messages';

const SCOPE = 'https://media.test/';
const ID = '11111111-2222-3333-4444-555555555555';

class MemoryStore implements DownloadStore {
  records = new Map<string, DownloadRecord>();
  async getAll() {
    return [...this.records.values()];
  }
  async get(id: string) {
    return this.records.get(id);
  }
  async put(record: DownloadRecord) {
    this.records.set(record.id, record);
  }
  async delete(id: string) {
    this.records.delete(id);
  }
  async clear() {
    this.records.clear();
  }
}

class MemoryCache {
  entries = new Map<string, Response>();
  async put(key: string, response: Response) {
    // Read the body like the real cache does, so streamed downloads complete or fail here.
    const body = await response.arrayBuffer();
    this.entries.set(key, new Response(body, { headers: response.headers }));
  }
  async match(key: string) {
    return this.entries.get(key)?.clone();
  }
  async delete(key: string) {
    return this.entries.delete(key);
  }
}

function media(overrides: Partial<DownloadableMedia> = {}): DownloadableMedia & { title: string } {
  return {
    id: ID,
    url: `/api/Media/${ID}/file`,
    thumbnailUrl: `/api/Media/${ID}/file/thumbnail`,
    title: 'Movie',
    ...overrides,
  };
}

function setup() {
  const store = new MemoryStore();
  let cache = new MemoryCache();
  const files = new Map<string, string>();
  const messages: DownloadWorkerMessage[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const body = files.get(url.pathname);
    return body === undefined
      ? new Response('missing', { status: 404 })
      : new Response(body, {
          headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(body.length) },
        });
  });
  const downloads = new MediaDownloads({
    fetch,
    openCache: async () => cache as unknown as Cache,
    deleteCache: async () => {
      cache = new MemoryCache();
      return true;
    },
    store,
    notify: (message) => messages.push(message),
    scope: SCOPE,
    now: () => 0,
  });
  return { store, cache: () => cache, files, messages, fetch, downloads };
}

describe('downloadKey', () => {
  it('ignores case and query strings', () => {
    expect(downloadKey(`/api/Media/${ID}/file?t=1`, SCOPE)).toBe(
      `https://media.test/api/media/${ID}/file`,
    );
  });
});

describe('rangeResponse', () => {
  const file = () => new Response('0123456789', { headers: { 'Content-Type': 'video/mp4' } });

  it('returns the cached response when there is no range', async () => {
    const response = await rangeResponse(file(), null);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('0123456789');
  });

  it('returns partial content for a byte range', async () => {
    const response = await rangeResponse(file(), 'bytes=2-5');
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes 2-5/10');
    expect(response.headers.get('Content-Length')).toBe('4');
    expect(response.headers.get('Content-Type')).toBe('video/mp4');
    expect(await response.text()).toBe('2345');
  });

  it('supports open-ended and suffix ranges', async () => {
    expect(await (await rangeResponse(file(), 'bytes=7-')).text()).toBe('789');
    expect(await (await rangeResponse(file(), 'bytes=-3')).text()).toBe('789');
    expect(await (await rangeResponse(file(), 'bytes=8-100')).text()).toBe('89');
  });

  it('rejects ranges past the end of the file', async () => {
    const response = await rangeResponse(file(), 'bytes=10-');
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe('bytes */10');
  });

  it('returns the whole file for unsupported range forms', async () => {
    const response = await rangeResponse(file(), 'bytes=0-1,4-5');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('0123456789');
  });
});

describe('MediaDownloads', () => {
  it('caches the media file and thumbnail, then stores the full media record', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video-bytes');
    t.files.set(`/api/Media/${ID}/file/thumbnail`, 'jpg');

    await t.downloads.download(media());

    const record = t.store.records.get(ID);
    expect(record?.media).toEqual(media());
    expect(record?.size).toBe('video-bytes'.length);
    expect(record?.keys).toEqual([
      downloadKey(`/api/Media/${ID}/file`, SCOPE),
      downloadKey(`/api/Media/${ID}/file/thumbnail`, SCOPE),
    ]);
    expect(t.messages.at(-1)).toEqual({ type: DOWNLOAD_COMPLETE, id: ID });
    const progress = t.messages.filter((m) => m.type === DOWNLOAD_PROGRESS);
    expect(progress.at(-1)).toMatchObject({ received: 11, total: 11 });
  });

  it('keeps the download when the thumbnail is missing', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video-bytes');

    await t.downloads.download(media());

    expect(t.store.records.get(ID)?.keys).toEqual([downloadKey(`/api/Media/${ID}/file`, SCOPE)]);
  });

  it('reports a failure and stores nothing when the media file cannot be downloaded', async () => {
    const t = setup();

    await t.downloads.download(media());

    expect(t.store.records.size).toBe(0);
    expect(t.cache().entries.size).toBe(0);
    expect(t.messages.at(-1)).toMatchObject({ type: DOWNLOAD_FAILED, id: ID });
  });

  it('serves downloaded files, including byte ranges, and ignores other requests', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, '0123456789');
    await t.downloads.download(media({ thumbnailUrl: null }));

    const full = await t.downloads.respond(new Request(`${SCOPE}api/media/${ID}/file`));
    const partial = await t.downloads.respond(
      new Request(`${SCOPE}api/Media/${ID}/file`, { headers: { Range: 'bytes=0-3' } }),
    );

    expect(await full?.text()).toBe('0123456789');
    expect(partial?.status).toBe(206);
    expect(await partial?.text()).toBe('0123');
    expect(await t.downloads.respond(new Request(`${SCOPE}api/media/other/file`))).toBeNull();
    expect(t.downloads.handles(new Request(`${SCOPE}api/media/search`))).toBe(false);
    expect(t.downloads.handles(new Request(`https://other.test/api/media/${ID}/file`))).toBe(
      false,
    );
  });

  it('removes a download and its cached files', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video');
    await t.downloads.download(media());

    await t.downloads.remove(ID);

    expect(t.store.records.size).toBe(0);
    expect(t.cache().entries.size).toBe(0);
  });

  it('cancels running downloads on clear without reporting a failure', async () => {
    const t = setup();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    t.fetch.mockImplementationOnce(async (_input, init) => {
      await gate;
      init?.signal?.throwIfAborted();
      return new Response('video');
    });

    const download = t.downloads.download(media());
    expect(t.downloads.progress()).toHaveLength(1);
    const clear = t.downloads.clear();
    release();
    await Promise.all([download, clear]);

    expect(t.store.records.size).toBe(0);
    expect(t.downloads.progress()).toHaveLength(0);
    expect(t.messages.some((m) => m.type === DOWNLOAD_FAILED)).toBe(false);
  });

  it('serves the stored media record when the network is unavailable', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video');
    await t.downloads.download(media());
    t.fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const request = new Request(`${SCOPE}api/media/${ID}`);

    expect(t.downloads.recordIdFor(request)).toBe(ID);
    const response = await t.downloads.respondRecord(request, ID);

    expect(await response.json()).toEqual(media());
  });

  it('only matches media record requests', () => {
    const t = setup();
    expect(t.downloads.recordIdFor(new Request(`${SCOPE}api/media/search`))).toBeNull();
    expect(t.downloads.recordIdFor(new Request(`${SCOPE}api/media/${ID}/file`))).toBeNull();
    expect(
      t.downloads.recordIdFor(new Request(`${SCOPE}api/media/${ID}`, { method: 'DELETE' })),
    ).toBeNull();
  });
});
