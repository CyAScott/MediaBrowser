import { Injectable, InjectionToken, inject, signal } from '@angular/core';
import { ToastService } from '../toast/toast.service';
import {
  CHECK_STATIC_FILES,
  CheckStaticFilesMessage,
  STATIC_FILES_UPDATED,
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
}
