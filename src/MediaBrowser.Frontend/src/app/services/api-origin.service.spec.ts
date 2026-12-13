import { TestBed } from '@angular/core/testing';
import {
  API_ORIGIN_STORAGE_KEY,
  ApiOriginService,
  ApiOriginUnreachableError,
  PAGE_FETCH,
} from './api-origin.service';
import { ServiceWorkerService } from './service-worker.service';

describe('ApiOriginService', () => {
  const OTHER = 'https://api.example.com';
  const serviceWorker = { setApiOrigin: vi.fn(async () => true) };
  const pageFetch = vi.fn<typeof fetch>();

  function create() {
    TestBed.configureTestingModule({
      providers: [
        { provide: ServiceWorkerService, useValue: serviceWorker },
        { provide: PAGE_FETCH, useValue: pageFetch },
      ],
    });
    return TestBed.inject(ApiOriginService);
  }

  beforeEach(() => {
    localStorage.clear();
    serviceWorker.setApiOrigin.mockClear();
    pageFetch.mockReset();
    pageFetch.mockResolvedValue(new Response('[]', { status: 200 }));
  });

  afterEach(() => TestBed.resetTestingModule());

  it('has no selection by default', () => {
    const service = create();
    expect(service.selected()).toBeNull();
    expect(service.currentOrigin).toBe(location.origin);
  });

  it('reads the stored selection', () => {
    localStorage.setItem(API_ORIGIN_STORAGE_KEY, OTHER);
    expect(create().selected()).toBe(OTHER);
  });

  it('stores a selection and hands it to the service worker', async () => {
    const service = create();

    await service.select(OTHER);

    expect(localStorage.getItem(API_ORIGIN_STORAGE_KEY)).toBe(OTHER);
    expect(service.selected()).toBe(OTHER);
    expect(serviceWorker.setApiOrigin).toHaveBeenCalledWith(OTHER);
  });

  it('calls the origin from the page before selecting it', async () => {
    await create().select(OTHER);

    expect(pageFetch).toHaveBeenCalledWith(`${OTHER}/api/cors/origins`, {
      credentials: 'include',
      cache: 'no-store',
    });
  });

  it('keeps the selection when the origin cannot be reached', async () => {
    pageFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const service = create();

    const error = await service.select(OTHER).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiOriginUnreachableError);
    expect((error as ApiOriginUnreachableError).status).toBeNull();
    expect((error as Error).message).toContain('local network');
    expect(localStorage.getItem(API_ORIGIN_STORAGE_KEY)).toBeNull();
    expect(service.selected()).toBeNull();
    expect(serviceWorker.setApiOrigin).not.toHaveBeenCalled();
  });

  it('keeps the selection when the origin answers with an error', async () => {
    pageFetch.mockResolvedValue(new Response('', { status: 401 }));
    const service = create();

    const error = await service.select(OTHER).catch((e: unknown) => e);

    expect((error as ApiOriginUnreachableError).status).toBe(401);
    expect((error as Error).message).toContain('HTTP 401');
    expect(service.selected()).toBeNull();
    expect(serviceWorker.setApiOrigin).not.toHaveBeenCalled();
  });

  it('does not call the current host', async () => {
    await create().select(null);

    expect(pageFetch).not.toHaveBeenCalled();
  });

  it('treats the current host as no selection', async () => {
    localStorage.setItem(API_ORIGIN_STORAGE_KEY, OTHER);
    const service = create();

    await service.select(location.origin);

    expect(localStorage.getItem(API_ORIGIN_STORAGE_KEY)).toBeNull();
    expect(service.selected()).toBeNull();
    expect(serviceWorker.setApiOrigin).toHaveBeenCalledWith(null);
  });

  it('clears the selection', async () => {
    localStorage.setItem(API_ORIGIN_STORAGE_KEY, OTHER);
    const service = create();

    await service.clear();

    expect(localStorage.getItem(API_ORIGIN_STORAGE_KEY)).toBeNull();
    expect(serviceWorker.setApiOrigin).toHaveBeenCalledWith(null);
  });

  it('syncs the stored selection to the service worker', async () => {
    localStorage.setItem(API_ORIGIN_STORAGE_KEY, OTHER);

    await create().sync();

    expect(serviceWorker.setApiOrigin).toHaveBeenCalledWith(OTHER);
  });
});
