// Sends the app's API requests (`/api/...`) to the origin selected in the About view.

export interface ApiOriginStore {
  get(): Promise<string | null>;
  set(origin: string | null): Promise<void>;
}

export interface ApiOriginDeps {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  store: ApiOriginStore;
  /** Origin and base path the worker serves, normally `registration.scope`. */
  scope: string;
}

const API_PREFIX = '/api/';

/**
 * The origin (`scheme://host[:port]`) of an http(s) URL, or null when it is empty, invalid or the
 * same as `own`, in which case requests are not rewritten.
 */
export function normalizeOrigin(origin: string | null | undefined, own: string): string | null {
  if (!origin) {
    return null;
  }
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.origin === own ? null : url.origin;
  } catch {
    return null;
  }
}

export class ApiOrigin {
  private readonly ownOrigin: string;
  /** The selected origin once read from the store; undefined until then. */
  private origin: string | null | undefined;
  private loading: Promise<string | null> | null = null;

  constructor(private readonly deps: ApiOriginDeps) {
    this.ownOrigin = new URL(deps.scope).origin;
  }

  /** True for the app's own API requests, which go to the selected origin. */
  isApiRequest(request: Request): boolean {
    if (request.mode === 'navigate') {
      // A navigation cannot be answered with another origin's response.
      return false;
    }
    const url = new URL(request.url);
    return url.origin === this.ownOrigin && url.pathname.toLowerCase().startsWith(API_PREFIX);
  }

  /**
   * True when the worker should answer the request with `fetch`: an API request while an origin is
   * selected, or before the selection has been read from the store.
   */
  intercepts(request: Request): boolean {
    return this.origin !== null && this.isApiRequest(request);
  }

  /** The selected origin, or null when requests go to the app's own origin. */
  current(): Promise<string | null> {
    if (this.origin !== undefined) {
      return Promise.resolve(this.origin);
    }
    this.loading ??= this.deps.store
      .get()
      .catch((error: unknown) => {
        console.warn('Reading the API origin failed', error);
        return null;
      })
      .then((origin) => {
        // A selection stored meanwhile wins over the value read.
        if (this.origin === undefined) {
          this.origin = normalizeOrigin(origin, this.ownOrigin);
        }
        this.loading = null;
        return this.origin;
      });
    return this.loading;
  }

  /** Stores the selected origin; null, or the app's own origin, clears the selection. */
  async set(origin: string | null): Promise<void> {
    const normalized = normalizeOrigin(origin, this.ownOrigin);
    this.origin = normalized;
    await this.deps.store.set(normalized);
  }

  /** The request to send: API requests are copied to the selected origin, others are kept. */
  async rewrite(request: Request): Promise<Request> {
    if (!this.isApiRequest(request)) {
      return request;
    }
    const origin = await this.current();
    if (!origin) {
      return request;
    }
    const url = new URL(request.url);
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    return new Request(new URL(url.pathname + url.search, origin).href, {
      method: request.method,
      headers: new Headers(request.headers),
      // A Blob keeps large uploads working where streamed request bodies are unsupported.
      body: hasBody ? await request.blob() : undefined,
      mode: 'cors',
      // Sends the auth cookie, which `cookies:domain` shares between the API's domains.
      credentials: 'include',
      cache: request.cache === 'only-if-cached' ? 'default' : request.cache,
      redirect: request.redirect,
      signal: request.signal,
    });
  }

  /** `fetch` that sends API requests to the selected origin. */
  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    this.deps.fetch(
      await this.rewrite(input instanceof Request && !init ? input : new Request(input, init)),
    );
}
