import { TestBed } from '@angular/core/testing';
import { SERVICE_WORKER_CONTAINER, ServiceWorkerService } from './service-worker.service';
import { ToastService } from '../toast/toast.service';
import {
  API_ORIGIN_SET,
  CHECK_STATIC_FILES,
  REFRESH_STATIC_FILES,
  SET_API_ORIGIN,
  STATIC_FILES_REFRESHED,
  STATIC_FILES_UPDATED,
} from '../../service-worker/messages';

describe('ServiceWorkerService', () => {
  function setup(container: Partial<ServiceWorkerContainer> | null) {
    TestBed.configureTestingModule({
      providers: [{ provide: SERVICE_WORKER_CONTAINER, useValue: container }],
    });
    return {
      service: TestBed.inject(ServiceWorkerService),
      toast: TestBed.inject(ToastService),
    };
  }

  function fakeContainer() {
    const listeners: ((event: MessageEvent) => void)[] = [];
    const active = { postMessage: vi.fn() };
    const container = {
      register: vi.fn().mockResolvedValue({}),
      ready: Promise.resolve({ active } as unknown as ServiceWorkerRegistration),
      addEventListener: vi.fn((_: string, listener: (event: MessageEvent) => void) =>
        listeners.push(listener),
      ),
    };
    const emit = (data: unknown) =>
      listeners.forEach((listener) => listener(new MessageEvent('message', { data })));
    return { container, active, emit };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('does nothing when service workers are not supported', async () => {
    const { service } = setup(null);
    await expect(service.register()).resolves.toBeUndefined();
  });

  it('registers the worker and asks it to check for static file changes', async () => {
    const fake = fakeContainer();
    const { service } = setup(fake.container as unknown as ServiceWorkerContainer);

    await service.register();

    expect(fake.container.register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(fake.active.postMessage).toHaveBeenCalledWith({ type: CHECK_STATIC_FILES });
  });

  it('flags an update and shows a toast when the worker cached a new version', async () => {
    const fake = fakeContainer();
    const { service, toast } = setup(fake.container as unknown as ServiceWorkerContainer);
    await service.register();

    fake.emit({ type: STATIC_FILES_UPDATED });

    expect(service.updateAvailable()).toBe(true);
    expect(toast.toast()?.message).toContain('new version');
  });

  it('logs and swallows registration errors', async () => {
    const fake = fakeContainer();
    fake.container.register.mockRejectedValue(new Error('boom'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { service } = setup(fake.container as unknown as ServiceWorkerContainer);

    await expect(service.register()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  describe('refreshStaticFiles', () => {
    /** A registration whose active worker answers refresh requests with `reply`. */
    function fakeRegistration(reply: unknown | undefined) {
      const active = {
        postMessage: vi.fn((message: unknown, transfer: MessagePort[]) => {
          if (reply !== undefined) {
            transfer[0].postMessage(reply);
          }
        }),
      };
      const registration = { active, update: vi.fn().mockResolvedValue(undefined) };
      const container = { getRegistration: vi.fn().mockResolvedValue(registration) };
      return { active, registration, container };
    }

    it('is unavailable when service workers are not supported', async () => {
      const { service } = setup(null);
      await expect(service.refreshStaticFiles()).resolves.toEqual({ status: 'unavailable' });
    });

    it('is unavailable when no worker is registered', async () => {
      const { service } = setup({
        getRegistration: vi.fn().mockResolvedValue(undefined),
      } as unknown as ServiceWorkerContainer);
      await expect(service.refreshStaticFiles()).resolves.toEqual({ status: 'unavailable' });
    });

    it('checks for a new worker and asks the active worker to refresh the files', async () => {
      const fake = fakeRegistration({ type: STATIC_FILES_REFRESHED, ok: true, downloaded: 7 });
      const { service } = setup(fake.container as unknown as ServiceWorkerContainer);

      const result = await service.refreshStaticFiles();

      expect(fake.registration.update).toHaveBeenCalled();
      expect(fake.active.postMessage).toHaveBeenCalledWith({ type: REFRESH_STATIC_FILES }, [
        expect.any(MessagePort),
      ]);
      expect(result).toEqual({ status: 'refreshed', downloaded: 7 });
    });

    it('still refreshes when the worker update check fails', async () => {
      const fake = fakeRegistration({ type: STATIC_FILES_REFRESHED, ok: true, downloaded: 1 });
      fake.registration.update.mockRejectedValue(new Error('offline'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { service } = setup(fake.container as unknown as ServiceWorkerContainer);

      await expect(service.refreshStaticFiles()).resolves.toEqual({
        status: 'refreshed',
        downloaded: 1,
      });
      warn.mockRestore();
    });

    it('reports a failure from the worker', async () => {
      const fake = fakeRegistration({ type: STATIC_FILES_REFRESHED, ok: false, error: 'HTTP 500' });
      const { service } = setup(fake.container as unknown as ServiceWorkerContainer);

      await expect(service.refreshStaticFiles()).resolves.toEqual({
        status: 'failed',
        error: 'HTTP 500',
      });
    });

    it('fails when the worker does not answer in time', async () => {
      const fake = fakeRegistration(undefined);
      const { service } = setup(fake.container as unknown as ServiceWorkerContainer);

      const result = await service.refreshStaticFiles(10);

      expect(result.status).toBe('failed');
    });
  });

  describe('setApiOrigin', () => {
    function fakeContainer(reply: unknown | undefined, active = true) {
      const worker = {
        postMessage: vi.fn((message: unknown, transfer: MessagePort[]) => {
          if (reply !== undefined) {
            transfer[0].postMessage(reply);
          }
        }),
      };
      const container = {
        getRegistration: vi.fn().mockResolvedValue({ active: active ? worker : null }),
      };
      return { worker, container };
    }

    it('is false when service workers are not supported', async () => {
      const { service } = setup(null);
      await expect(service.setApiOrigin('https://api.example.com')).resolves.toBe(false);
    });

    it('is false when no worker is active', async () => {
      const fake = fakeContainer({ type: API_ORIGIN_SET }, false);
      const { service } = setup(fake.container as unknown as ServiceWorkerContainer);
      await expect(service.setApiOrigin('https://api.example.com')).resolves.toBe(false);
    });

    it('sends the origin to the worker and waits for it to be stored', async () => {
      const fake = fakeContainer({ type: API_ORIGIN_SET });
      const { service } = setup(fake.container as unknown as ServiceWorkerContainer);

      await expect(service.setApiOrigin('https://api.example.com')).resolves.toBe(true);
      expect(fake.worker.postMessage).toHaveBeenCalledWith(
        { type: SET_API_ORIGIN, origin: 'https://api.example.com' },
        [expect.any(MessagePort)],
      );
    });

    it('is false when the worker does not answer in time', async () => {
      const fake = fakeContainer(undefined);
      const { service } = setup(fake.container as unknown as ServiceWorkerContainer);
      await expect(service.setApiOrigin(null, 10)).resolves.toBe(false);
    });
  });
});
