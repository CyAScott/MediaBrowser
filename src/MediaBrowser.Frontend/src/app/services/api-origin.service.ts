import { DOCUMENT, Injectable, InjectionToken, inject, signal } from '@angular/core';
import { ServiceWorkerService } from './service-worker.service';

/** localStorage key of the origin API requests are sent to. */
export const API_ORIGIN_STORAGE_KEY = 'mb_api_origin';

/** The page's `fetch`, used to check a server before selecting it; replaced in tests. */
export const PAGE_FETCH = new InjectionToken<typeof fetch>('PAGE_FETCH', {
  providedIn: 'root',
  factory: () => {
    const window = inject(DOCUMENT).defaultView;
    return (input, init) =>
      window ? window.fetch(input, init) : Promise.reject(new Error('fetch is unavailable'));
  },
});

/** Thrown by `select` when the page cannot call the chosen server; the selection is kept. */
export class ApiOriginUnreachableError extends Error {
  constructor(
    readonly origin: string,
    /** The HTTP status the server answered with, or null when the request failed. */
    readonly status: number | null,
  ) {
    super(
      status === null
        ? `Could not reach ${origin}. If the browser asks for permission to access devices on ` +
            `your local network, allow it and try again.`
        : `${origin} answered with HTTP ${status}.`,
    );
    this.name = 'ApiOriginUnreachableError';
  }
}

/**
 * The origin the app's API requests go to. The selection is kept in localStorage and handed to the
 * service worker, which rewrites `/api/...` requests; without a selection they go to this host.
 */
@Injectable({
  providedIn: 'root',
})
export class ApiOriginService {
  private readonly serviceWorkerService = inject(ServiceWorkerService);
  private readonly pageFetch = inject(PAGE_FETCH);
  private readonly storage = inject(DOCUMENT).defaultView?.localStorage ?? null;

  /** The origin of the page, used when no other origin is selected. */
  readonly currentOrigin = inject(DOCUMENT).location.origin;

  /** The selected origin, or null for the current host. */
  readonly selected = signal<string | null>(this.read());

  /**
   * Selects the origin for API requests; null, or the current host, clears the selection. Another
   * origin is first called from the page: throws `ApiOriginUnreachableError` if that fails.
   */
  async select(origin: string | null): Promise<void> {
    const value = origin && origin !== this.currentOrigin ? origin : null;
    if (value) {
      await this.check(value);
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

  /**
   * Calls the origin from the page. The service worker cannot ask for the browser's local network
   * access permission (needed when this host is public and the origin is on the local network),
   * so the page's request is what shows the prompt. The worker does not intercept cross-origin
   * requests, so this one goes straight to the network.
   */
  private async check(origin: string): Promise<void> {
    let response: Response;
    try {
      response = await this.pageFetch(`${origin}/api/cors/origins`, {
        credentials: 'include',
        cache: 'no-store',
      });
    } catch {
      throw new ApiOriginUnreachableError(origin, null);
    }
    if (!response.ok) {
      throw new ApiOriginUnreachableError(origin, response.status);
    }
  }

  private read(): string | null {
    try {
      return this.storage?.getItem(API_ORIGIN_STORAGE_KEY) || null;
    } catch {
      return null;
    }
  }
}
