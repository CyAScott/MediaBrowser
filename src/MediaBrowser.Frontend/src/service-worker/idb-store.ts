import { RefCountMap, RouteMap, StaticCacheStore, SyncPlan } from './static-cache';

const DB_NAME = 'mediabrowser-static-files';
const DB_VERSION = 1;
/** route -> { route, md5 } */
const ROUTES = 'routes';
/** md5 -> { md5, refCount } */
const FILES = 'files';
/** key -> { key, value } */
const META = 'meta';
const LAST_MODIFIED_KEY = 'manifestLastModified';

interface RouteRecord {
  route: string;
  md5: string;
}

interface FileRecord {
  md5: string;
  refCount: number;
}

interface MetaRecord {
  key: string;
  value: string | null;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function completion(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** IndexedDB-backed store of the route -> MD5 map and per-hash reference counts. */
export class IdbStaticCacheStore implements StaticCacheStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore(ROUTES, { keyPath: 'route' });
        db.createObjectStore(FILES, { keyPath: 'md5' });
        db.createObjectStore(META, { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      this.db = null;
      throw error;
    });
    return this.db;
  }

  private async getAll<T>(storeName: string): Promise<T[]> {
    const db = await this.open();
    return promisify(db.transaction(storeName).objectStore(storeName).getAll() as IDBRequest<T[]>);
  }

  async getRoutes(): Promise<RouteMap> {
    const records = await this.getAll<RouteRecord>(ROUTES);
    return new Map(records.map((r) => [r.route, r.md5]));
  }

  async getRefCounts(): Promise<RefCountMap> {
    const records = await this.getAll<FileRecord>(FILES);
    return new Map(records.map((r) => [r.md5, r.refCount]));
  }

  async getLastModified(): Promise<string | null> {
    const db = await this.open();
    const record = await promisify(
      db.transaction(META).objectStore(META).get(LAST_MODIFIED_KEY) as IDBRequest<
        MetaRecord | undefined
      >,
    );
    return record?.value ?? null;
  }

  async commit(plan: SyncPlan, lastModified: string | null): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([ROUTES, FILES, META], 'readwrite');
    const routes = tx.objectStore(ROUTES);
    const files = tx.objectStore(FILES);

    for (const [route, md5] of plan.upsertRoutes) {
      routes.put({ route, md5 } satisfies RouteRecord);
    }
    for (const route of plan.deleteRoutes) {
      routes.delete(route);
    }
    for (const [md5, refCount] of plan.refCounts) {
      if (refCount > 0) {
        files.put({ md5, refCount } satisfies FileRecord);
      } else {
        files.delete(md5);
      }
    }
    tx.objectStore(META).put({ key: LAST_MODIFIED_KEY, value: lastModified } satisfies MetaRecord);

    await completion(tx);
  }
}
