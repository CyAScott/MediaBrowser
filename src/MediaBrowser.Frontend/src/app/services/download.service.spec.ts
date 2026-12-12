import { TestBed } from '@angular/core/testing';
import { CACHE_STORAGE, DOWNLOAD_STORE, DownloadService } from './download.service';
import { SERVICE_WORKER_CONTAINER } from './service-worker.service';
import { MediaReadModel } from './media.service';
import { ToastService } from '../toast/toast.service';
import { DownloadRecord, DownloadStore } from '../../service-worker/downloads-store';
import {
  CLEAR_DOWNLOADS,
  DOWNLOAD_COMPLETE,
  DOWNLOAD_FAILED,
  DOWNLOAD_MEDIA,
  DOWNLOAD_PROGRESS,
  GET_DOWNLOAD_PROGRESS,
  REMOVE_DOWNLOAD,
} from '../../service-worker/messages';

function media(id = 'media-1'): MediaReadModel {
  return {
    id,
    title: `Title ${id}`,
    url: `/api/Media/${id}/file`,
    thumbnailUrl: `/api/Media/${id}/file/thumbnail`,
    mime: 'video/mp4',
    size: 200,
  } as MediaReadModel;
}

function record(id: string, downloadedOn: string): DownloadRecord {
  return { id, media: media(id), keys: [`key-${id}`], size: 1, downloadedOn };
}

class MemoryStore implements DownloadStore {
  records = new Map<string, DownloadRecord>();
  getAll = vi.fn(async () => [...this.records.values()]);
  get = vi.fn(async (id: string) => this.records.get(id));
  put = vi.fn(async (r: DownloadRecord) => void this.records.set(r.id, r));
  delete = vi.fn(async (id: string) => void this.records.delete(id));
  clear = vi.fn(async () => this.records.clear());
}

describe('DownloadService', () => {
  function setup(options: { controller?: boolean } = {}) {
    const listeners: ((event: MessageEvent) => void)[] = [];
    const controller = { postMessage: vi.fn() };
    const container = {
      controller: options.controller === false ? null : controller,
      addEventListener: vi.fn((_: string, l: (event: MessageEvent) => void) => listeners.push(l)),
      removeEventListener: vi.fn(),
    };
    const store = new MemoryStore();
    const cache = { delete: vi.fn(async () => true) };
    const cacheStorage = { open: vi.fn(async () => cache), delete: vi.fn(async () => true) };
    TestBed.configureTestingModule({
      providers: [
        { provide: SERVICE_WORKER_CONTAINER, useValue: container },
        { provide: DOWNLOAD_STORE, useValue: store },
        { provide: CACHE_STORAGE, useValue: cacheStorage },
      ],
    });
    const emit = (data: unknown) =>
      listeners.forEach((l) => l(new MessageEvent('message', { data })));
    return {
      service: TestBed.inject(DownloadService),
      toast: TestBed.inject(ToastService),
      controller,
      store,
      cache,
      cacheStorage,
      emit,
    };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('loads downloads from IndexedDB, most recent first, and asks for running downloads', async () => {
    const store = new MemoryStore();
    store.records.set('a', record('a', '2026-01-01T00:00:00Z'));
    store.records.set('b', record('b', '2026-02-01T00:00:00Z'));
    TestBed.configureTestingModule({
      providers: [
        { provide: SERVICE_WORKER_CONTAINER, useValue: null },
        { provide: DOWNLOAD_STORE, useValue: store },
      ],
    });
    const service = TestBed.inject(DownloadService);

    await service.refresh();

    expect(service.downloads().map((d) => d.id)).toEqual(['b', 'a']);
    expect(service.isDownloaded('a')).toBe(true);
    expect(service.isDownloaded('c')).toBe(false);
  });

  it('shows interrupted downloads as in progress instead of downloaded', async () => {
    const t = setup();
    t.store.records.set('a', {
      ...record('a', ''),
      pending: true,
      file: { key: 'k', contentType: 'video/mp4', chunkSize: 4, size: 50, total: 200 },
    });

    await t.service.refresh();

    expect(t.service.isDownloaded('a')).toBe(false);
    expect(t.service.progressOf('a')).toMatchObject({ received: 50, total: 200, percent: 25 });
  });

  it('requests the progress of running downloads on start', () => {
    const t = setup();
    expect(t.controller.postMessage).toHaveBeenCalledWith({ type: GET_DOWNLOAD_PROGRESS });
  });

  it('asks the service worker to download media and tracks its progress', () => {
    const t = setup();

    t.service.download(media());

    expect(t.controller.postMessage).toHaveBeenCalledWith({ type: DOWNLOAD_MEDIA, media: media() });
    expect(t.service.progressOf('media-1')?.percent).toBe(0);

    t.emit({ type: DOWNLOAD_PROGRESS, media: media(), received: 50, total: 200 });
    expect(t.service.progressOf('media-1')?.percent).toBe(25);
  });

  it('does not download twice', () => {
    const t = setup();
    t.service.download(media());
    t.service.download(media());
    const downloads = t.controller.postMessage.mock.calls.filter(
      ([m]) => m.type === DOWNLOAD_MEDIA,
    );
    expect(downloads).toHaveLength(1);
  });

  it('shows an error when the service worker is not active', () => {
    const t = setup({ controller: false });
    const showError = vi.spyOn(t.toast, 'showError');

    t.service.download(media());

    expect(showError).toHaveBeenCalled();
    expect(t.service.progressOf('media-1')).toBeUndefined();
  });

  it('reloads the list when a download completes', async () => {
    const t = setup();
    t.service.download(media());
    t.store.records.set('media-1', record('media-1', '2026-01-01T00:00:00Z'));

    t.emit({ type: DOWNLOAD_COMPLETE, id: 'media-1' });
    await vi.waitFor(() => expect(t.service.isDownloaded('media-1')).toBe(true));

    expect(t.service.progressOf('media-1')).toBeUndefined();
  });

  it('shows an error when a download fails', () => {
    const t = setup();
    const showError = vi.spyOn(t.toast, 'showError');
    t.service.download(media());

    t.emit({ type: DOWNLOAD_FAILED, id: 'media-1', error: 'HTTP 500' });

    expect(t.service.progressOf('media-1')).toBeUndefined();
    expect(showError).toHaveBeenCalledWith('Download of Title media-1 failed: HTTP 500');
  });

  it('removes a download from the worker, IndexedDB and the cache', async () => {
    const t = setup();
    t.store.records.set('media-1', record('media-1', '2026-01-01T00:00:00Z'));
    await t.service.refresh();

    await t.service.remove('media-1');

    expect(t.controller.postMessage).toHaveBeenCalledWith({ type: REMOVE_DOWNLOAD, id: 'media-1' });
    expect(t.store.records.size).toBe(0);
    expect(t.cache.delete).toHaveBeenCalledWith('key-media-1');
    expect(t.service.downloads()).toEqual([]);
  });

  it('clears every download', async () => {
    const t = setup();
    t.store.records.set('media-1', record('media-1', '2026-01-01T00:00:00Z'));
    await t.service.refresh();
    t.service.download(media('media-2'));

    await t.service.clear();

    expect(t.controller.postMessage).toHaveBeenCalledWith({ type: CLEAR_DOWNLOADS });
    expect(t.store.clear).toHaveBeenCalled();
    expect(t.cacheStorage.delete).toHaveBeenCalledWith('mediabrowser-downloads');
    expect(t.service.downloads()).toEqual([]);
    expect(t.service.inProgress().size).toBe(0);
  });
});
