// IndexedDB store of the media downloaded for offline playback. Shared by the service worker, which
// writes a record once the files are cached, and the app, which lists and removes downloads.
import { DownloadableMedia } from './messages';

export const DOWNLOADS_DB_NAME = 'mediabrowser-downloads';
const DB_VERSION = 1;
/** id -> DownloadRecord */
const DOWNLOADS = 'downloads';

export interface DownloadRecord<T extends DownloadableMedia = DownloadableMedia> {
  id: string;
  /** The full media record (title, description, cast, ... as in the NFO) at download time. */
  media: T;
  /** Cache keys of the files stored for this download (media file and thumbnail). */
  keys: string[];
  /** Bytes stored in the cache. */
  size: number;
  downloadedOn: string;
}

export interface DownloadStore {
  getAll(): Promise<DownloadRecord[]>;
  get(id: string): Promise<DownloadRecord | undefined>;
  put(record: DownloadRecord): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class IdbDownloadStore implements DownloadStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open(DOWNLOADS_DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(DOWNLOADS, { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error: unknown) => {
      this.db = null;
      throw error;
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
    const db = await this.open();
    return promisify(action(db.transaction(DOWNLOADS, mode).objectStore(DOWNLOADS)));
  }

  getAll(): Promise<DownloadRecord[]> {
    return this.run('readonly', (store) => store.getAll() as IDBRequest<DownloadRecord[]>);
  }

  get(id: string): Promise<DownloadRecord | undefined> {
    return this.run('readonly', (store) => store.get(id) as IDBRequest<DownloadRecord | undefined>);
  }

  async put(record: DownloadRecord): Promise<void> {
    await this.run('readwrite', (store) => store.put(record));
  }

  async delete(id: string): Promise<void> {
    await this.run('readwrite', (store) => store.delete(id));
  }

  async clear(): Promise<void> {
    await this.run('readwrite', (store) => store.clear());
  }
}
