import { computed, inject, Injectable, InjectionToken, OnDestroy, signal } from '@angular/core';
import { ToastService } from '../toast/toast.service';
import { MediaReadModel } from './media.service';
import { SERVICE_WORKER_CONTAINER } from './service-worker.service';
import {
  DownloadRecord,
  DownloadStore,
  IdbDownloadStore,
} from '../../service-worker/downloads-store';
import { DOWNLOADS_CACHE_NAME, deleteDownload } from '../../service-worker/downloads';
import {
  CLEAR_DOWNLOADS,
  ClearDownloadsMessage,
  DOWNLOAD_COMPLETE,
  DOWNLOAD_FAILED,
  DOWNLOAD_MEDIA,
  DOWNLOAD_PROGRESS,
  DownloadMediaMessage,
  DownloadWorkerMessage,
  GET_DOWNLOAD_PROGRESS,
  GetDownloadProgressMessage,
  KEEP_ALIVE,
  KeepAliveMessage,
  REMOVE_DOWNLOAD,
  RemoveDownloadMessage,
} from '../../service-worker/messages';

export type DownloadedMedia = DownloadRecord<MediaReadModel>;

export interface DownloadProgress {
  media: MediaReadModel;
  received: number;
  total?: number;
  /** From 0 to 100, when the total size is known. */
  percent?: number;
}

/** IndexedDB store of the downloads, or null where IndexedDB is unavailable. */
export const DOWNLOAD_STORE = new InjectionToken<DownloadStore | null>('DOWNLOAD_STORE', {
  providedIn: 'root',
  factory: () => (typeof indexedDB !== 'undefined' ? new IdbDownloadStore(indexedDB) : null),
});

/** Cache Storage, or null where it is unavailable (e.g. insecure origins). */
export const CACHE_STORAGE = new InjectionToken<CacheStorage | null>('CACHE_STORAGE', {
  providedIn: 'root',
  factory: () => (typeof caches !== 'undefined' ? caches : null),
});

/** How often the worker is pinged while downloads run, below the browsers' ~30s idle timeout. */
const KEEP_ALIVE_MS = 20000;

/**
 * Downloads media for offline playback. The service worker fetches the files into Cache Storage
 * and records them in IndexedDB; this service starts downloads, tracks their progress and lists
 * the downloaded media.
 */
@Injectable({
  providedIn: 'root',
})
export class DownloadService implements OnDestroy {
  private readonly container = inject(SERVICE_WORKER_CONTAINER);
  private readonly store = inject(DOWNLOAD_STORE);
  private readonly cacheStorage = inject(CACHE_STORAGE);
  private readonly toastService = inject(ToastService);
  private keepAliveTimer?: ReturnType<typeof setInterval>;
  private readonly onMessage = (event: MessageEvent) =>
    this.handleMessage(event.data as DownloadWorkerMessage | null);

  /** Completed downloads, most recent first. */
  readonly downloads = signal<DownloadedMedia[]>([]);
  /** Downloads in progress by media id. */
  readonly inProgress = signal<ReadonlyMap<string, DownloadProgress>>(new Map());
  readonly downloadedIds = computed(() => new Set(this.downloads().map((d) => d.id)));

  constructor() {
    this.container?.addEventListener('message', this.onMessage);
    this.post<GetDownloadProgressMessage>({ type: GET_DOWNLOAD_PROGRESS });
    void this.refresh();
  }

  ngOnDestroy(): void {
    this.container?.removeEventListener('message', this.onMessage);
    this.stopKeepAlive();
  }

  /** True when downloads can be started: they need an active service worker. */
  get isSupported(): boolean {
    return !!this.container?.controller && !!this.store;
  }

  isDownloaded(id: string): boolean {
    return this.downloadedIds().has(id);
  }

  progressOf(id: string): DownloadProgress | undefined {
    return this.inProgress().get(id);
  }

  /**
   * Reloads the list of downloads from IndexedDB. Interrupted downloads (e.g. the browser killed the
   * service worker) are shown as in progress; the keep-alive pings make the worker resume them.
   */
  async refresh(): Promise<void> {
    if (!this.store) {
      return;
    }
    try {
      const records = (await this.store.getAll()) as DownloadedMedia[];
      const completed = records.filter((r) => !r.pending);
      this.downloads.set(completed.sort((a, b) => b.downloadedOn.localeCompare(a.downloadedOn)));
      for (const record of records) {
        if (record.pending && !this.inProgress().has(record.id)) {
          this.setProgress({
            media: record.media,
            received: record.file?.size ?? 0,
            total: record.file?.total ?? record.media.size,
          });
        }
      }
    } catch (error) {
      console.warn('Failed to load downloads', error);
    }
  }

  /** Asks the service worker to download a media file and its thumbnail. */
  download(media: MediaReadModel): void {
    if (this.isDownloaded(media.id) || this.inProgress().has(media.id)) {
      return;
    }
    if (!this.isSupported) {
      this.toastService.showError('Downloads are not available: offline support is not active.');
      return;
    }
    // Ask the browser not to evict downloads when storage runs low.
    void navigator.storage?.persist?.().catch(() => false);
    this.setProgress({ media, received: 0, total: media.size });
    this.post<DownloadMediaMessage<MediaReadModel>>({ type: DOWNLOAD_MEDIA, media });
  }

  /** Cancels a running download or deletes a downloaded media file. */
  async remove(id: string): Promise<void> {
    this.post<RemoveDownloadMessage>({ type: REMOVE_DOWNLOAD, id });
    this.deleteProgress(id);
    this.downloads.update((list) => list.filter((d) => d.id !== id));
    if (this.store && this.cacheStorage) {
      await deleteDownload(this.store, await this.cacheStorage.open(DOWNLOADS_CACHE_NAME), id);
    }
  }

  /** Cancels every download and deletes all downloaded media, e.g. on logout. */
  async clear(): Promise<void> {
    this.post<ClearDownloadsMessage>({ type: CLEAR_DOWNLOADS });
    this.inProgress.set(new Map());
    this.downloads.set([]);
    this.stopKeepAlive();
    try {
      await this.store?.clear();
      await this.cacheStorage?.delete(DOWNLOADS_CACHE_NAME);
    } catch (error) {
      console.warn('Failed to clear downloads', error);
    }
  }

  private post<T extends { type: string }>(message: T): void {
    this.container?.controller?.postMessage(message);
  }

  private handleMessage(message: DownloadWorkerMessage | null): void {
    switch (message?.type) {
      case DOWNLOAD_PROGRESS:
        this.setProgress({
          media: message.media as MediaReadModel,
          received: message.received,
          total: message.total,
        });
        break;
      case DOWNLOAD_COMPLETE:
        this.deleteProgress(message.id);
        void this.refresh();
        break;
      case DOWNLOAD_FAILED: {
        const title = this.progressOf(message.id)?.media.title ?? 'media';
        this.deleteProgress(message.id);
        this.toastService.showError(`Download of ${title} failed: ${message.error}`);
        break;
      }
    }
  }

  private setProgress(progress: DownloadProgress): void {
    const percent =
      progress.total && progress.total > 0
        ? Math.min(100, Math.floor((progress.received / progress.total) * 100))
        : undefined;
    this.inProgress.update((map) => new Map(map).set(progress.media.id, { ...progress, percent }));
    this.startKeepAlive();
  }

  private deleteProgress(id: string): void {
    this.inProgress.update((map) => {
      const next = new Map(map);
      next.delete(id);
      return next;
    });
    if (this.inProgress().size === 0) {
      this.stopKeepAlive();
    }
  }

  private startKeepAlive(): void {
    this.keepAliveTimer ??= setInterval(
      () => this.post<KeepAliveMessage>({ type: KEEP_ALIVE }),
      KEEP_ALIVE_MS,
    );
  }

  private stopKeepAlive(): void {
    clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = undefined;
  }
}
