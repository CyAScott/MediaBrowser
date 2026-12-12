import {
  MANIFEST_ROUTE,
  parseCsv,
  parseManifest,
  planSync,
  RefCountMap,
  RouteMap,
  StaticCache,
  StaticCacheStore,
  SyncPlan,
} from './static-cache';

const SCOPE = 'https://media.test/';
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);

class MemoryStore implements StaticCacheStore {
  routes: RouteMap = new Map();
  refCounts: RefCountMap = new Map();
  lastModified: string | null = null;

  async getRoutes() {
    return new Map(this.routes);
  }
  async getRefCounts() {
    return new Map(this.refCounts);
  }
  async getLastModified() {
    return this.lastModified;
  }
  async commit(plan: SyncPlan, lastModified: string | null) {
    plan.upsertRoutes.forEach((md5, route) => this.routes.set(route, md5));
    plan.deleteRoutes.forEach((route) => this.routes.delete(route));
    plan.refCounts.forEach((count, md5) =>
      count > 0 ? this.refCounts.set(md5, count) : this.refCounts.delete(md5),
    );
    this.lastModified = lastModified;
  }
}

class MemoryCache {
  entries = new Map<string, Response>();
  async put(key: string, response: Response) {
    this.entries.set(key, response);
  }
  async match(key: string) {
    return this.entries.get(key)?.clone();
  }
  async delete(key: string | Request) {
    return this.entries.delete(typeof key === 'string' ? key : key.url);
  }
  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
}

function manifest(rows: [string, string][]): string {
  return ['MD5,Route', ...rows.map(([md5, route]) => `${md5},${route}`)].join('\n') + '\n';
}

function setup() {
  const store = new MemoryStore();
  const cache = new MemoryCache();
  const files = new Map<string, string>();
  let csv = '';
  let lastModified = 'Mon, 01 Dec 2026 00:00:00 GMT';
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.pathname === MANIFEST_ROUTE) {
      const since = new Headers(init?.headers).get('If-Modified-Since');
      if (since === lastModified) {
        return new Response(null, { status: 304 });
      }
      return new Response(csv, { headers: { 'Last-Modified': lastModified } });
    }
    const body = files.get(url.pathname);
    return body === undefined ? new Response('missing', { status: 404 }) : new Response(body);
  });
  const staticCache = new StaticCache({
    fetch,
    openCache: async () => cache as unknown as Cache,
    store,
    scope: SCOPE,
  });
  return {
    store,
    cache,
    files,
    fetch,
    staticCache,
    publish(rows: [string, string][], modified: string) {
      csv = manifest(rows);
      lastModified = modified;
    },
  };
}

describe('parseCsv', () => {
  it('handles quoted fields, escaped quotes and CRLF line endings', () => {
    expect(parseCsv('a,"b,""c"""\r\nd,e')).toEqual([
      ['a', 'b,"c"'],
      ['d', 'e'],
    ]);
  });
});

describe('parseManifest', () => {
  it('maps decoded routes to lowercase hashes and skips the header and invalid rows', () => {
    const routes = parseManifest(
      `MD5,Route\n${A.toUpperCase()},/main.js\n${B},/media/my%20font.woff2\nnot-a-hash,/x\n`,
    );
    expect([...routes]).toEqual([
      ['/main.js', A],
      ['/media/my font.woff2', B],
    ]);
  });
});

describe('planSync', () => {
  it('increments a hash once per route and downloads only new hashes', () => {
    const plan = planSync(
      new Map(),
      new Map(),
      new Map([
        ['/a.js', A],
        ['/copy-of-a.js', A],
        ['/b.js', B],
      ]),
    );
    expect(plan.refCounts).toEqual(
      new Map([
        [A, 2],
        [B, 1],
      ]),
    );
    expect([...plan.download.keys()].sort()).toEqual([A, B]);
    expect(plan.purge).toEqual([]);
  });

  it('purges a hash when its reference count reaches zero', () => {
    const plan = planSync(
      new Map([
        ['/a.js', A],
        ['/b.js', B],
      ]),
      new Map([
        [A, 1],
        [B, 1],
      ]),
      new Map([
        ['/a.js', C],
        ['/b.js', B],
      ]),
    );
    expect(plan.purge).toEqual([A]);
    expect(plan.download).toEqual(new Map([[C, '/a.js']]));
    expect(plan.upsertRoutes).toEqual(new Map([['/a.js', C]]));
  });

  it('keeps a shared hash cached while other routes still reference it', () => {
    const plan = planSync(
      new Map([
        ['/a.js', A],
        ['/copy-of-a.js', A],
      ]),
      new Map([[A, 2]]),
      new Map([['/a.js', A]]),
    );
    expect(plan.refCounts).toEqual(new Map([[A, 1]]));
    expect(plan.deleteRoutes).toEqual(['/copy-of-a.js']);
    expect(plan.purge).toEqual([]);
    expect(plan.download.size).toBe(0);
  });
});

describe('StaticCache', () => {
  it('downloads every file on the first sync and caches it by hash', async () => {
    const t = setup();
    t.files.set('/index.html', 'index').set('/main.js', 'main');
    t.publish(
      [
        [A, '/index.html'],
        [B, '/main.js'],
      ],
      'v1',
    );

    const result = await t.staticCache.sync();

    expect(result).toEqual({ status: 'updated', firstSync: true, downloaded: 2, purged: 0 });
    expect(await (await t.cache.match(t.staticCache.hashKey(A)))?.text()).toBe('index');
    expect(t.store.refCounts).toEqual(
      new Map([
        [A, 1],
        [B, 1],
      ]),
    );
    expect(t.store.lastModified).toBe('v1');
  });

  it('sends If-Modified-Since and does nothing when the manifest is unchanged', async () => {
    const t = setup();
    t.files.set('/main.js', 'main');
    t.publish([[A, '/main.js']], 'v1');
    await t.staticCache.sync();
    t.fetch.mockClear();

    const result = await t.staticCache.sync();

    expect(result).toEqual({ status: 'not-modified' });
    expect(t.fetch).toHaveBeenCalledTimes(1);
    expect(new Headers(t.fetch.mock.calls[0][1]?.headers).get('If-Modified-Since')).toBe('v1');
  });

  it('downloads changed files and purges files that are no longer referenced', async () => {
    const t = setup();
    t.files.set('/main.js', 'main v1');
    t.publish([[A, '/main.js']], 'v1');
    await t.staticCache.sync();

    t.files.set('/main.js', 'main v2');
    t.publish([[B, '/main.js']], 'v2');
    const result = await t.staticCache.sync();

    expect(result).toEqual({ status: 'updated', firstSync: false, downloaded: 1, purged: 1 });
    expect(t.cache.entries.has(t.staticCache.hashKey(A))).toBe(false);
    expect(await (await t.cache.match(t.staticCache.hashKey(B)))?.text()).toBe('main v2');
    expect(t.store.refCounts).toEqual(new Map([[B, 1]]));
  });

  it('refresh re-downloads every file even when the manifest is unchanged', async () => {
    const t = setup();
    t.files.set('/index.html', 'index v1').set('/main.js', 'main');
    t.publish(
      [
        [A, '/index.html'],
        [B, '/main.js'],
      ],
      'v1',
    );
    await t.staticCache.sync();
    // Simulate a stale cached copy that the manifest still lists under the same hash.
    t.files.set('/index.html', 'index fresh');
    t.fetch.mockClear();

    const result = await t.staticCache.refresh();

    expect(result).toEqual({ status: 'updated', firstSync: false, downloaded: 2, purged: 0 });
    expect(new Headers(t.fetch.mock.calls[0][1]?.headers).get('If-Modified-Since')).toBeNull();
    expect(await (await t.cache.match(t.staticCache.hashKey(A)))?.text()).toBe('index fresh');
    expect(t.store.refCounts).toEqual(
      new Map([
        [A, 1],
        [B, 1],
      ]),
    );
  });

  it('refresh waits for a running check and then downloads again', async () => {
    const t = setup();
    t.files.set('/main.js', 'main');
    t.publish([[A, '/main.js']], 'v1');

    const sync = t.staticCache.sync();
    const refresh = t.staticCache.refresh();

    expect(await sync).toEqual({ status: 'updated', firstSync: true, downloaded: 1, purged: 0 });
    expect(await refresh).toEqual({
      status: 'updated',
      firstSync: false,
      downloaded: 1,
      purged: 0,
    });
  });

  it('commits nothing when a download fails so the next check retries', async () => {
    const t = setup();
    t.publish([[A, '/missing.js']], 'v1');

    await expect(t.staticCache.sync()).rejects.toThrow('/missing.js');
    expect(t.store.routes.size).toBe(0);
    expect(t.store.lastModified).toBeNull();
  });

  it('serves cached files and the index for navigation requests', async () => {
    const t = setup();
    t.files.set('/index.html', 'index').set('/main.js', 'main');
    t.publish(
      [
        [A, '/index.html'],
        [B, '/main.js'],
      ],
      'v1',
    );
    await t.staticCache.sync();
    t.fetch.mockClear();

    const main = await t.staticCache.respond(new Request(`${SCOPE}main.js`));
    const root = await t.staticCache.respond(new Request(SCOPE));

    expect(await main?.text()).toBe('main');
    expect(await root?.text()).toBe('index');
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('ignores API calls, unknown routes and other origins', async () => {
    const t = setup();
    t.files.set('/main.js', 'main');
    t.publish([[A, '/main.js']], 'v1');
    await t.staticCache.sync();

    expect(t.staticCache.routeFor(new Request(`${SCOPE}api/media`))).toBeNull();
    expect(t.staticCache.routeFor(new Request(`${SCOPE}main.js`, { method: 'POST' }))).toBeNull();
    expect(t.staticCache.routeFor(new Request('https://other.test/main.js'))).toBeNull();
    expect(await t.staticCache.respond(new Request(`${SCOPE}unknown.js`))).toBeNull();
  });

  it('re-downloads a file that was evicted from the cache', async () => {
    const t = setup();
    t.files.set('/main.js', 'main');
    t.publish([[A, '/main.js']], 'v1');
    await t.staticCache.sync();
    t.cache.entries.clear();

    const response = await t.staticCache.respond(new Request(`${SCOPE}main.js`));

    expect(await response?.text()).toBe('main');
    expect(t.cache.entries.has(t.staticCache.hashKey(A))).toBe(true);
  });
});
