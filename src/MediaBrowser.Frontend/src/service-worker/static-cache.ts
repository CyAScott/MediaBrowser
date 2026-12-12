/** Route of the CSV generated at build time by scripts/generate-static-manifest.mjs. */
export const MANIFEST_ROUTE = '/static-files.csv';
export const CACHE_NAME = 'mediabrowser-static-files';
export const INDEX_ROUTE = '/index.html';

/** Path prefix of the synthetic cache keys: files are cached once per content hash. */
const HASH_KEY_PREFIX = '/__static-files__/';

/** Server-side paths the service worker never answers from the cache. */
const BYPASS_PREFIXES = ['/api/', '/swagger'];
const BYPASS_ROUTES = new Set([MANIFEST_ROUTE, '/sw.js']);

const MD5_PATTERN = /^[0-9a-f]{32}$/;

/** route -> MD5 of the file contents. */
export type RouteMap = Map<string, string>;
/** MD5 -> number of routes referencing the cached file. */
export type RefCountMap = Map<string, number>;

/** Persistent state of the cache (IndexedDB in the browser). */
export interface StaticCacheStore {
  getRoutes(): Promise<RouteMap>;
  getRefCounts(): Promise<RefCountMap>;
  getLastModified(): Promise<string | null>;
  /** Persists a sync plan and the manifest's Last-Modified header in one transaction. */
  commit(plan: SyncPlan, lastModified: string | null): Promise<void>;
}

export interface SyncPlan {
  /** Routes that are new or whose hash changed. */
  upsertRoutes: RouteMap;
  /** Routes no longer in the manifest. */
  deleteRoutes: string[];
  /** New reference count of every hash whose count changed (0 means purge). */
  refCounts: RefCountMap;
  /** Hashes not cached yet, with a route to download each from. */
  download: RouteMap;
  /** Hashes whose reference count dropped to zero. */
  purge: string[];
}

export type SyncResult =
  | { status: 'not-modified' }
  | { status: 'updated'; firstSync: boolean; downloaded: number; purged: number };

export interface StaticCacheDeps {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  openCache: () => Promise<Cache>;
  store: StaticCacheStore;
  /** Origin and base path the worker serves, normally `registration.scope`. */
  scope: string;
}

/** Parses RFC 4180 CSV text into rows of fields. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') {
        i++;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Normalizes a URL path so encoded and decoded forms of the same route match. */
export function normalizeRoute(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/** Reads the `MD5,Route` manifest into a route -> hash map, skipping invalid rows. */
export function parseManifest(text: string): RouteMap {
  const routes: RouteMap = new Map();
  for (const [md5 = '', route = ''] of parseCsv(text)) {
    const hash = md5.trim().toLowerCase();
    if (MD5_PATTERN.test(hash) && route.startsWith('/')) {
      routes.set(normalizeRoute(route), hash);
    }
  }
  return routes;
}

/** Works out how the cache must change to move from `current` routes to `next` routes. */
export function planSync(current: RouteMap, refCounts: RefCountMap, next: RouteMap): SyncPlan {
  const counts: RefCountMap = new Map(refCounts);
  const changed = new Set<string>();
  const adjust = (md5: string, delta: number) => {
    counts.set(md5, (counts.get(md5) ?? 0) + delta);
    changed.add(md5);
  };

  const upsertRoutes: RouteMap = new Map();
  for (const [route, md5] of next) {
    const previous = current.get(route);
    if (previous === md5) {
      continue;
    }
    if (previous !== undefined) {
      adjust(previous, -1);
    }
    adjust(md5, 1);
    upsertRoutes.set(route, md5);
  }

  const deleteRoutes: string[] = [];
  for (const [route, md5] of current) {
    if (!next.has(route)) {
      adjust(md5, -1);
      deleteRoutes.push(route);
    }
  }

  const plan: SyncPlan = {
    upsertRoutes,
    deleteRoutes,
    refCounts: new Map(),
    download: new Map(),
    purge: [],
  };
  for (const md5 of changed) {
    const count = Math.max(0, counts.get(md5) ?? 0);
    const before = refCounts.get(md5) ?? 0;
    if (count === before) {
      continue;
    }
    plan.refCounts.set(md5, count);
    if (count === 0) {
      plan.purge.push(md5);
    } else if (before === 0) {
      const route = [...upsertRoutes].find(([, hash]) => hash === md5)?.[0];
      if (route) {
        plan.download.set(md5, route);
      }
    }
  }
  return plan;
}

/**
 * Keeps the static files listed in the build manifest in Cache Storage, stored once per content
 * hash with a reference count of the routes that point at it.
 */
export class StaticCache {
  private routes: Promise<RouteMap> | null = null;
  private syncing: Promise<SyncResult> | null = null;

  constructor(private readonly deps: StaticCacheDeps) {}

  /** Cache key of the file with the given content hash. */
  hashKey(md5: string): string {
    return new URL(HASH_KEY_PREFIX + md5, this.deps.scope).href;
  }

  /** Checks the manifest for changes; concurrent calls share the same check. */
  sync(): Promise<SyncResult> {
    this.syncing ??= this.runSync(false).finally(() => (this.syncing = null));
    return this.syncing;
  }

  /**
   * Downloads the manifest and every file in it again, even when nothing changed, replacing the
   * cached copies. Waits for a check that is already running instead of sharing it.
   */
  refresh(): Promise<SyncResult> {
    const previous = this.syncing?.catch(() => null) ?? Promise.resolve(null);
    const refreshing: Promise<SyncResult> = previous
      .then(() => this.runSync(true))
      .finally(() => {
        if (this.syncing === refreshing) {
          this.syncing = null;
        }
      });
    this.syncing = refreshing;
    return refreshing;
  }

  private async runSync(force: boolean): Promise<SyncResult> {
    const { store } = this.deps;
    const [current, refCounts, lastModified] = await Promise.all([
      store.getRoutes(),
      store.getRefCounts(),
      store.getLastModified(),
    ]);

    const headers: Record<string, string> = {};
    if (!force && lastModified && current.size > 0) {
      headers['If-Modified-Since'] = lastModified;
    }
    const response = await this.deps.fetch(new URL(MANIFEST_ROUTE, this.deps.scope).href, {
      cache: 'no-store',
      headers,
    });
    if (response.status === 304) {
      return { status: 'not-modified' };
    }
    if (!response.ok) {
      throw new Error(`Failed to download ${MANIFEST_ROUTE}: HTTP ${response.status}`);
    }

    const next = parseManifest(await response.text());
    const plan = planSync(current, refCounts, next);
    if (force) {
      // Re-download every file, not only the new ones.
      next.forEach((md5, route) => {
        if (!plan.download.has(md5)) {
          plan.download.set(md5, route);
        }
      });
    }
    const cache = await this.deps.openCache();

    // Download before committing so the store never references a file that is not cached. If a
    // download fails nothing is committed and the next check retries (no Last-Modified stored).
    await Promise.all(
      [...plan.download].map(async ([md5, route]) => {
        const file = await this.deps.fetch(new URL(route, this.deps.scope).href, {
          cache: 'no-cache',
        });
        if (!file.ok) {
          throw new Error(`Failed to download ${route}: HTTP ${file.status}`);
        }
        await cache.put(this.hashKey(md5), file);
      }),
    );

    await store.commit(plan, response.headers.get('Last-Modified'));
    this.routes = null;

    await Promise.all(plan.purge.map((md5) => cache.delete(this.hashKey(md5))));
    await this.removeOrphans(cache);

    return {
      status: 'updated',
      firstSync: current.size === 0,
      downloaded: plan.download.size,
      purged: plan.purge.length,
    };
  }

  /** Deletes cached files with no references, e.g. left over by an interrupted sync. */
  private async removeOrphans(cache: Cache): Promise<void> {
    const refCounts = await this.deps.store.getRefCounts();
    const prefix = this.hashKey('');
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((key) => key.url.startsWith(prefix))
        .filter((key) => !((refCounts.get(key.url.slice(prefix.length)) ?? 0) > 0))
        .map((key) => cache.delete(key)),
    );
  }

  /** Maps a request to the manifest route it is served from, or null if it is not cacheable. */
  routeFor(request: Request): string | null {
    if (request.method !== 'GET') {
      return null;
    }
    const url = new URL(request.url);
    const scope = new URL(this.deps.scope);
    if (url.origin !== scope.origin) {
      return null;
    }
    const path = normalizeRoute(url.pathname);
    if (BYPASS_ROUTES.has(path) || BYPASS_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      return null;
    }
    // The server answers every client-side route with index.html, so do the same.
    if (request.mode === 'navigate' || path === '/') {
      return INDEX_ROUTE;
    }
    return path;
  }

  /**
   * Answers a request from the cache. Resolves to null when the route is not in the manifest so
   * the browser handles it normally.
   */
  async respond(request: Request): Promise<Response | null> {
    const route = this.routeFor(request);
    if (!route) {
      return null;
    }
    this.routes ??= this.deps.store.getRoutes().catch((error: unknown) => {
      this.routes = null;
      throw error;
    });
    const md5 = (await this.routes).get(route);
    if (!md5) {
      return null;
    }

    const cache = await this.deps.openCache();
    const key = this.hashKey(md5);
    const cached = await cache.match(key);
    if (cached) {
      return cached;
    }

    // The entry went missing (e.g. evicted by the browser): fetch it and put it back.
    const response = await this.deps.fetch(
      request.mode === 'navigate' ? new URL(route, this.deps.scope).href : request,
    );
    if (response.ok && response.status === 200) {
      await cache.put(key, response.clone());
    }
    return response;
  }
}
