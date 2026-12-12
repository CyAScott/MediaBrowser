import { Injectable, InjectionToken, inject, signal } from '@angular/core';
import { ToastService } from '../toast/toast.service';
import {
  CHECK_STATIC_FILES,
  CheckStaticFilesMessage,
  REFRESH_STATIC_FILES,
  RefreshStaticFilesMessage,
  STATIC_FILES_REFRESHED,
  STATIC_FILES_UPDATED,
  StaticFilesRefreshedMessage,
} from '../../service-worker/messages';

/** The browser's service worker container, or null where service workers are unavailable. */
export const SERVICE_WORKER_CONTAINER = new InjectionToken<ServiceWorkerContainer | null>(
  'SERVICE_WORKER_CONTAINER',
  {
    providedIn: 'root',
    factory: () =>
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? navigator.serviceWorker
        : null,
  },
);

export const SERVICE_WORKER_URL = '/sw.js';

/** How long to wait for the worker to download the static files again. */
export const REFRESH_TIMEOUT_MS = 120_000;

export type StaticFilesRefreshResult =
  /** The worker downloaded the static files again. */
  | { status: 'refreshed'; downloaded: number }
  /** No service worker controls the app, so a page reload fetches the files from the server. */
  | { status: 'unavailable' }
  | { status: 'failed'; error: string };

@Injectable({
  providedIn: 'root',
})
export class ServiceWorkerService {
  private readonly container = inject(SERVICE_WORKER_CONTAINER);
  private readonly toastService = inject(ToastService);

  /** True once the service worker has cached a newer version of the app. */
  readonly updateAvailable = signal(false);

  /**
   * Registers the service worker and asks it to check the static file manifest for changes.
   * Runs on every page load, so refreshing the page triggers a check.
   */
  async register(): Promise<void> {
    if (!this.container) {
      return;
    }
    this.container.addEventListener('message', (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === STATIC_FILES_UPDATED) {
        this.updateAvailable.set(true);
        this.toastService.showSuccess('A new version is available. Refresh to update.', 10000);
      }
    });

    try {
      await this.container.register(SERVICE_WORKER_URL, { scope: '/' });
      const registration = await this.container.ready;
      const message: CheckStaticFilesMessage = { type: CHECK_STATIC_FILES };
      registration.active?.postMessage(message);
    } catch (error) {
      console.warn('Service worker registration failed', error);
    }
  }

  /**
   * Checks for a new service worker script, then asks the active worker to download every static
   * file again. Reload the page afterwards to use the refreshed files.
   */
  async refreshStaticFiles(timeoutMs = REFRESH_TIMEOUT_MS): Promise<StaticFilesRefreshResult> {
    const registration = await this.container?.getRegistration().catch(() => undefined);
    if (!registration) {
      return { status: 'unavailable' };
    }
    try {
      await registration.update();
    } catch (error) {
      // An unreachable or unchanged worker script must not prevent refreshing the files.
      console.warn('Service worker update check failed', error);
    }
    const worker = registration.active;
    if (!worker) {
      return { status: 'unavailable' };
    }

    const reply = await this.request(worker, timeoutMs);
    if (!reply) {
      return { status: 'failed', error: 'The service worker did not respond.' };
    }
    return reply.ok
      ? { status: 'refreshed', downloaded: reply.downloaded ?? 0 }
      : { status: 'failed', error: reply.error ?? 'Unknown error' };
  }

  /** Sends a refresh request on a dedicated channel; resolves to null on timeout. */
  private request(
    worker: ServiceWorker,
    timeoutMs: number,
  ): Promise<StaticFilesRefreshedMessage | null> {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => finish(null), timeoutMs);
      const finish = (message: StaticFilesRefreshedMessage | null) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(message);
      };
      channel.port1.onmessage = (event: MessageEvent) => {
        const data = event.data as StaticFilesRefreshedMessage | null;
        if (data?.type === STATIC_FILES_REFRESHED) {
          finish(data);
        }
      };
      const message: RefreshStaticFilesMessage = { type: REFRESH_STATIC_FILES };
      worker.postMessage(message, [channel.port2]);
    });
  }
}
