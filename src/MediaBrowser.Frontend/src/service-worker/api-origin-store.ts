// IndexedDB store of the API origin selected in the app, which the worker cannot read from
// localStorage.
import { ApiOriginStore } from './api-origin';

const DB_NAME = 'mediabrowser-settings';
const DB_VERSION = 1;
/** key -> { key, value } */
const SETTINGS = 'settings';
const API_ORIGIN_KEY = 'apiOrigin';

interface SettingRecord {
  key: string;
  value: string | null;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class IdbApiOriginStore implements ApiOriginStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(SETTINGS, { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      this.db = null;
      throw error;
    });
    return this.db;
  }

  async get(): Promise<string | null> {
    const db = await this.open();
    const record = await promisify(
      db.transaction(SETTINGS).objectStore(SETTINGS).get(API_ORIGIN_KEY) as IDBRequest<
        SettingRecord | undefined
      >,
    );
    return record?.value ?? null;
  }

  async set(origin: string | null): Promise<void> {
    const db = await this.open();
    const record: SettingRecord = { key: API_ORIGIN_KEY, value: origin };
    await promisify(db.transaction(SETTINGS, 'readwrite').objectStore(SETTINGS).put(record));
  }
}
