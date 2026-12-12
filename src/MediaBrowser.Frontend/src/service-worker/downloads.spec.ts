// @vitest-environment node
// Node provides the web streams (TransformStream) the service worker uses; jsdom does not.
import { DownloadRecord, DownloadStore } from './downloads-store';
import { chunkedResponse, chunkKey, downloadKey, MediaDownloads, rangeResponse } from './downloads';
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

/** A response body that sends `text` and then fails like a dropped connection. */
function brokenBody(text: string): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream({
    pull(controller) {
      if (sent) {
        controller.error(new TypeError('network connection was lost'));
      } else {
        sent = true;
        controller.enqueue(new TextEncoder().encode(text));
      }
    },
  });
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

function setup(chunkSize = 4) {
  const store = new MemoryStore();
  let cache = new MemoryCache();
  const files = new Map<string, string>();
  const messages: DownloadWorkerMessage[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const body = files.get(url.pathname);
    if (body === undefined) {
      return new Response('missing', { status: 404 });
    }
    const start = Number(/^bytes=(\d+)-$/.exec(new Headers(init?.headers).get('Range') ?? '')?.[1]);
    if (start > 0) {
      const part = body.slice(start);
      return new Response(part, {
        status: 206,
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(part.length),
          'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`,
        },
      });
    }
    return new Response(body, {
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
    retryDelayMs: 0,
    chunkSize,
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

describe('chunkedResponse', () => {
  const file = {
    key: `${SCOPE}api/media/${ID}/file`,
    contentType: 'video/mp4',
    chunkSize: 4,
    size: 10,
  };
  async function cache() {
    const memory = new MemoryCache();
    for (const [index, text] of ['0123', '4567', '89'].entries()) {
      await memory.put(chunkKey(file, index), new Response(text));
    }
    return memory as unknown as Cache;
  }

  it('streams the whole file from its chunks', async () => {
    const response = chunkedResponse(await cache(), file, null);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Length')).toBe('10');
    expect(response.headers.get('Content-Type')).toBe('video/mp4');
    expect(await response.text()).toBe('0123456789');
  });

  it('serves byte ranges that span chunks', async () => {
    const response = chunkedResponse(await cache(), file, 'bytes=3-8');
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe('bytes 3-8/10');
    expect(response.headers.get('Content-Length')).toBe('6');
    expect(await response.text()).toBe('345678');
    expect(await chunkedResponse(await cache(), file, 'bytes=-3').text()).toBe('789');
    expect(chunkedResponse(await cache(), file, 'bytes=10-').status).toBe(416);
  });

  it('only reads the chunks the range covers', async () => {
    const memory = await cache();
    const match = vi.spyOn(memory, 'match');
    await chunkedResponse(memory, file, 'bytes=8-9').text();
    expect(match.mock.calls.map(([key]) => key)).toEqual([chunkKey(file, 2)]);
  });

  it('fails the body when a chunk is missing', async () => {
    const memory = await cache();
    await memory.delete(chunkKey(file, 1));
    await expect(chunkedResponse(memory, file, null).text()).rejects.toThrow(/missing/);
  });
});

describe('MediaDownloads', () => {
  const fileKey = downloadKey(`/api/Media/${ID}/file`, SCOPE);

  it('caches the media file in chunks and the thumbnail, then stores the media record', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video-bytes');
    t.files.set(`/api/Media/${ID}/file/thumbnail`, 'jpg');

    await t.downloads.download(media());

    const record = t.store.records.get(ID);
    expect(record?.media).toEqual(media());
    expect(record?.pending).toBeUndefined();
    expect(record?.size).toBe('video-bytes'.length);
    expect(record?.file).toMatchObject({ key: fileKey, size: 11, total: 11, chunkSize: 4 });
    expect(record?.keys).toEqual([downloadKey(`/api/Media/${ID}/file/thumbnail`, SCOPE)]);
    const chunks = [0, 1, 2].map((i) => t.cache().entries.get(chunkKey({ key: fileKey }, i)));
    expect(await Promise.all(chunks.map((c) => c?.text()))).toEqual(['vide', 'o-by', 'tes']);
    expect(t.messages.at(-1)).toEqual({ type: DOWNLOAD_COMPLETE, id: ID });
    const progress = t.messages.filter((m) => m.type === DOWNLOAD_PROGRESS);
    expect(progress.at(-1)).toMatchObject({ received: 11, total: 11 });
  });

  it('keeps the download when the thumbnail is missing', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video-bytes');

    await t.downloads.download(media());

    expect(t.store.records.get(ID)?.keys).toEqual([]);
    expect(t.store.records.get(ID)?.pending).toBeUndefined();
  });

  it('records the download as pending before fetching, so it can resume', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video-bytes');
    const puts: (boolean | undefined)[] = [];
    const put = t.store.put.bind(t.store);
    t.store.put = async (record) => {
      puts.push(record.pending);
      await put(structuredClone(record));
    };

    await t.downloads.download(media({ thumbnailUrl: null }));

    // Once up front, once per stored chunk, then the completed record.
    expect(puts).toEqual([true, true, true, true, undefined]);
  });

  it('resumes from the last stored chunk when the connection drops', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, '0123456789');
    t.fetch.mockImplementationOnce(
      async () =>
        new Response(brokenBody('012345'), { headers: { 'Content-Length': '10', ETag: '"v1"' } }),
    );

    await t.downloads.download(media({ thumbnailUrl: null }));

    const resumed = new Headers(t.fetch.mock.calls[1][1]?.headers);
    expect(resumed.get('Range')).toBe('bytes=4-');
    expect(resumed.get('If-Range')).toBe('"v1"');
    expect(t.store.records.get(ID)?.file?.size).toBe(10);
    const response = await t.downloads.respond(new Request(`${SCOPE}api/media/${ID}/file`));
    expect(await response?.text()).toBe('0123456789');
  });

  it('starts over when the server answers a resumed request with the whole file', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'abcdefghij');
    t.fetch
      .mockImplementationOnce(
        async () => new Response(brokenBody('012345'), { headers: { 'Content-Length': '10' } }),
      )
      .mockImplementationOnce(async () => new Response('ABCDEFGHIJ'));

    await t.downloads.download(media({ thumbnailUrl: null }));

    const response = await t.downloads.respond(new Request(`${SCOPE}api/media/${ID}/file`));
    expect(await response?.text()).toBe('ABCDEFGHIJ');
  });

  it('fails after repeated network errors without progress and removes the partial download', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, 'video');
    t.fetch.mockRejectedValue(new TypeError('Failed to fetch'));

    await t.downloads.download(media({ thumbnailUrl: null }));

    expect(t.fetch).toHaveBeenCalledTimes(5);
    expect(t.store.records.size).toBe(0);
    expect(t.messages.at(-1)).toMatchObject({ type: DOWNLOAD_FAILED, id: ID });
  });

  it('resumes interrupted downloads recorded as pending', async () => {
    const t = setup();
    t.files.set(`/api/Media/${ID}/file`, '0123456789');
    const file = { key: fileKey, contentType: 'video/mp4', chunkSize: 4, size: 4, total: 10 };
    await t.cache().put(chunkKey(file, 0), new Response('0123'));
    t.store.records.set(ID, {
      id: ID,
      media: media({ thumbnailUrl: null }),
      keys: [],
      file,
      pending: true,
      size: 4,
      downloadedOn: '',
    });

    await t.downloads.resumePending();

    expect(new Headers(t.fetch.mock.calls[0][1]?.headers).get('Range')).toBe('bytes=4-');
    expect(t.store.records.get(ID)?.pending).toBeUndefined();
    expect(t.messages.at(-1)).toEqual({ type: DOWNLOAD_COMPLETE, id: ID });
    const response = await t.downloads.respond(new Request(`${SCOPE}api/media/${ID}/file`));
    expect(await response?.text()).toBe('0123456789');
  });

  it('does not serve a download that is still pending', async () => {
    const t = setup();
    const file = { key: fileKey, contentType: 'video/mp4', chunkSize: 4, size: 4 };
    await t.cache().put(chunkKey(file, 0), new Response('0123'));
    t.store.records.set(ID, {
      id: ID,
      media: media(),
      keys: [],
      file,
      pending: true,
      size: 4,
      downloadedOn: '',
    });

    expect(await t.downloads.respond(new Request(`${SCOPE}api/media/${ID}/file`))).toBeNull();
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
    const thumbnail = await t.downloads.respond(new Request(`${SCOPE}api/media/${ID}/file/x`));
    expect(thumbnail).toBeNull();
    expect(await t.downloads.respond(new Request(`${SCOPE}api/media/other/file`))).toBeNull();
    expect(t.downloads.handles(new Request(`${SCOPE}api/media/search`))).toBe(false);
    expect(t.downloads.handles(new Request(`https://other.test/api/media/${ID}/file`))).toBe(false);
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
