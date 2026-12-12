import { DOCUMENT, Injectable, inject, signal } from '@angular/core';
import { ServiceWorkerService } from './service-worker.service';

/** localStorage key of the origin API requests are sent to. */
export const API_ORIGIN_STORAGE_KEY = 'mb_api_origin';

/**
 * The origin the app's API requests go to. The selection is kept in localStorage and handed to the
 * service worker, which rewrites `/api/...` requests; without a selection they go to this host.
 */
@Injectable({
  providedIn: 'root',
})
export class ApiOriginService {
  private readonly serviceWorkerService = inject(ServiceWorkerService);
  private readonly storage = inject(DOCUMENT).defaultView?.localStorage ?? null;

  /** The origin of the page, used when no other origin is selected. */
  readonly currentOrigin = inject(DOCUMENT).location.origin;

  /** The selected origin, or null for the current host. */
  readonly selected = signal<string | null>(this.read());

  /** Selects the origin for API requests; null, or the current host, clears the selection. */
  async select(origin: string | null): Promise<void> {
    const value = origin && origin !== this.currentOrigin ? origin : null;
    if (value) {
      this.storage?.setItem(API_ORIGIN_STORAGE_KEY, value);
    } else {
      this.storage?.removeItem(API_ORIGIN_STORAGE_KEY);
    }
    this.selected.set(value);
    await this.serviceWorkerService.setApiOrigin(value);
  }

  /** Clears the selection, e.g. on logout. */
  clear(): Promise<void> {
    return this.select(null);
  }

  /** Hands the stored selection to the service worker, e.g. after it was (re)installed. */
  async sync(): Promise<void> {
    await this.serviceWorkerService.setApiOrigin(this.selected());
  }

  private read(): string | null {
    try {
      return this.storage?.getItem(API_ORIGIN_STORAGE_KEY) || null;
    } catch {
      return null;
    }
  }
}
