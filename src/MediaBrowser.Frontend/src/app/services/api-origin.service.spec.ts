import { TestBed } from '@angular/core/testing';
import { API_ORIGIN_STORAGE_KEY, ApiOriginService } from './api-origin.service';
import { ServiceWorkerService } from './service-worker.service';

describe('ApiOriginService', () => {
  const OTHER = 'https://api.example.com';
  const serviceWorker = { setApiOrigin: vi.fn(async () => true) };

  function create() {
    TestBed.configureTestingModule({
      providers: [{ provide: ServiceWorkerService, useValue: serviceWorker }],
    });
    return TestBed.inject(ApiOriginService);
  }

  beforeEach(() => {
    localStorage.clear();
    serviceWorker.setApiOrigin.mockClear();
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
