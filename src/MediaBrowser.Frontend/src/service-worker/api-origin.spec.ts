// @vitest-environment node
import { ApiOrigin, ApiOriginStore, normalizeOrigin } from './api-origin';

const SCOPE = 'https://media.test/';
const OTHER = 'https://api.example.com';

class MemoryStore implements ApiOriginStore {
  constructor(public value: string | null = null) {}
  get = vi.fn(async () => this.value);
  set = vi.fn(async (origin: string | null) => {
    this.value = origin;
  });
}

function setup(stored: string | null = null) {
  const store = new MemoryStore(stored);
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    void input;
    return new Response('ok');
  });
  const apiOrigin = new ApiOrigin({ fetch, store, scope: SCOPE });
  const sent = () => fetch.mock.calls[0][0] as Request;
  return { store, fetch, apiOrigin, sent };
}

describe('normalizeOrigin', () => {
  it('keeps only the origin of http(s) URLs', () => {
    expect(normalizeOrigin('https://api.example.com/some/path?x=1', 'https://media.test')).toBe(
      OTHER,
    );
    expect(normalizeOrigin('http://localhost:5050', 'https://media.test')).toBe(
      'http://localhost:5050',
    );
  });

  it('ignores empty, invalid, non-http and own origins', () => {
    expect(normalizeOrigin(null, 'https://media.test')).toBeNull();
    expect(normalizeOrigin('', 'https://media.test')).toBeNull();
    expect(normalizeOrigin('not a url', 'https://media.test')).toBeNull();
    expect(normalizeOrigin('ftp://api.example.com', 'https://media.test')).toBeNull();
    expect(normalizeOrigin('https://media.test/', 'https://media.test')).toBeNull();
  });
});

describe('ApiOrigin', () => {
  it('sends API requests to the stored origin with credentials', async () => {
    const { apiOrigin, sent } = setup(OTHER);

    await apiOrigin.fetch(
      new Request(`${SCOPE}api/media/1/file?v=2`, { headers: { Range: 'bytes=0-' } }),
    );

    expect(sent().url).toBe(`${OTHER}/api/media/1/file?v=2`);
    expect(sent().mode).toBe('cors');
    expect(sent().credentials).toBe('include');
    expect(sent().headers.get('Range')).toBe('bytes=0-');
  });

  it('copies the method and body of API requests', async () => {
    const { apiOrigin, sent } = setup(OTHER);

    await apiOrigin.fetch(`${SCOPE}api/users/login`, {
      method: 'POST',
      body: '{"username":"a"}',
      headers: { 'Content-Type': 'application/json' },
    });

    expect(sent().method).toBe('POST');
    expect(sent().headers.get('Content-Type')).toBe('application/json');
    expect(await sent().text()).toBe('{"username":"a"}');
  });

  it('leaves requests unchanged when no origin is selected', async () => {
    const { apiOrigin, sent } = setup(null);
    const request = new Request(`${SCOPE}api/version`);

    await apiOrigin.fetch(request);

    expect(sent()).toBe(request);
  });

  it('leaves non-API and other-origin requests unchanged', async () => {
    const { apiOrigin, fetch } = setup(OTHER);

    await apiOrigin.fetch(`${SCOPE}index.html`);
    await apiOrigin.fetch('https://cdn.example.com/api/x');

    expect((fetch.mock.calls[0][0] as Request).url).toBe(`${SCOPE}index.html`);
    expect((fetch.mock.calls[1][0] as Request).url).toBe('https://cdn.example.com/api/x');
  });

  it('intercepts API requests until the store says no origin is selected', async () => {
    const { apiOrigin } = setup(null);
    const request = new Request(`${SCOPE}api/version`);

    expect(apiOrigin.intercepts(request)).toBe(true);
    await apiOrigin.current();
    expect(apiOrigin.intercepts(request)).toBe(false);
    expect(apiOrigin.intercepts(new Request(`${SCOPE}main.js`))).toBe(false);
  });

  it('stores a new selection and uses it right away', async () => {
    const { apiOrigin, store, sent } = setup(null);

    await apiOrigin.set(`${OTHER}/`);
    await apiOrigin.fetch(`${SCOPE}api/version`);

    expect(store.set).toHaveBeenCalledWith(OTHER);
    expect(sent().url).toBe(`${OTHER}/api/version`);
    expect(apiOrigin.intercepts(new Request(`${SCOPE}api/version`))).toBe(true);
  });

  it('clears the selection for null or the own origin', async () => {
    const { apiOrigin, store } = setup(OTHER);

    await apiOrigin.set('https://media.test');

    expect(store.set).toHaveBeenCalledWith(null);
    await expect(apiOrigin.current()).resolves.toBeNull();
  });

  it('falls back to the own origin when the store cannot be read', async () => {
    const { apiOrigin, store } = setup(OTHER);
    store.get.mockRejectedValue(new Error('blocked'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(apiOrigin.current()).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
