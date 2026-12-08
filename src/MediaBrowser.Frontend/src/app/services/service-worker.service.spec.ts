import { TestBed } from '@angular/core/testing';
import { SERVICE_WORKER_CONTAINER, ServiceWorkerService } from './service-worker.service';
import { ToastService } from '../toast/toast.service';
import { CHECK_STATIC_FILES, STATIC_FILES_UPDATED } from '../../service-worker/messages';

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
});
