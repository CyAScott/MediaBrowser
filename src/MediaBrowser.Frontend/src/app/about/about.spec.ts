import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { AboutComponent, RELOAD_PAGE } from './about';
import { VersionReadModel, VersionService } from '../services/version.service';
import { ServiceWorkerService, StaticFilesRefreshResult } from '../services/service-worker.service';
import { CorsService } from '../services/cors.service';
import { ApiOriginService, ApiOriginUnreachableError } from '../services/api-origin.service';

describe('AboutComponent', () => {
  const reload = vi.fn();
  const serviceWorker = {
    refreshStaticFiles: vi.fn<() => Promise<StaticFilesRefreshResult>>(),
  };

  const CURRENT = 'https://media.example.com';
  const apiOrigin = {
    currentOrigin: CURRENT,
    selected: signal<string | null>(null),
    select: vi.fn(async (origin: string | null) => apiOrigin.selected.set(origin)),
  };

  function create(version: Observable<VersionReadModel>, origins: Observable<string[]> = of([])) {
    TestBed.configureTestingModule({
      imports: [AboutComponent],
      providers: [
        { provide: VersionService, useValue: { getVersion: () => version } },
        { provide: CorsService, useValue: { getOrigins: () => origins } },
        { provide: ApiOriginService, useValue: apiOrigin },
        { provide: ServiceWorkerService, useValue: serviceWorker },
        { provide: RELOAD_PAGE, useValue: reload },
      ],
    });
    const fixture = TestBed.createComponent(AboutComponent);
    fixture.detectChanges();
    return fixture;
  }

  const element = (fixture: { nativeElement: HTMLElement }, selector: string) =>
    fixture.nativeElement.querySelector(selector) as HTMLElement | null;

  beforeEach(() => {
    reload.mockReset();
    serviceWorker.refreshStaticFiles.mockReset();
    apiOrigin.selected.set(null);
    apiOrigin.select.mockClear();
  });

  afterEach(() => TestBed.resetTestingModule());

  it('shows the version, with the full version as a tooltip', () => {
    const fixture = create(of({ version: '1.2.3', informationalVersion: '1.2.3+Sha.abc' }));

    const version = element(fixture, '.version');
    expect(version?.textContent?.trim()).toBe('1.2.3');
    expect(version?.title).toBe('1.2.3+Sha.abc');
  });

  it('shows an unknown version when it cannot be loaded', () => {
    const fixture = create(throwError(() => new Error('offline')));

    expect(element(fixture, '.version')?.textContent?.trim()).toBe('Unknown');
  });

  it('refreshes the static files and reloads the page', async () => {
    serviceWorker.refreshStaticFiles.mockResolvedValue({ status: 'refreshed', downloaded: 3 });
    const fixture = create(of({ version: '1.2.3', informationalVersion: '1.2.3' }));

    element(fixture, '.refresh-btn')?.click();
    await fixture.whenStable();

    expect(serviceWorker.refreshStaticFiles).toHaveBeenCalled();
    expect(reload).toHaveBeenCalled();
  });

  it('reloads the page when no service worker is available', async () => {
    serviceWorker.refreshStaticFiles.mockResolvedValue({ status: 'unavailable' });
    const fixture = create(of({ version: '1.2.3', informationalVersion: '1.2.3' }));

    element(fixture, '.refresh-btn')?.click();
    await fixture.whenStable();

    expect(reload).toHaveBeenCalled();
  });

  it('shows the error and does not reload when the refresh fails', async () => {
    serviceWorker.refreshStaticFiles.mockResolvedValue({ status: 'failed', error: 'HTTP 500' });
    const fixture = create(of({ version: '1.2.3', informationalVersion: '1.2.3' }));

    element(fixture, '.refresh-btn')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(reload).not.toHaveBeenCalled();
    expect(element(fixture, '.refresh-error')?.textContent).toContain('HTTP 500');
    expect((element(fixture, '.refresh-btn') as HTMLButtonElement).disabled).toBe(false);
  });

  describe('API domain', () => {
    const VERSION = of({ version: '1.2.3', informationalVersion: '1.2.3' });
    const select = (fixture: { nativeElement: HTMLElement }) =>
      element(fixture, '#api-origin') as HTMLSelectElement;
    const options = (fixture: { nativeElement: HTMLElement }) =>
      Array.from(select(fixture).options).map((o) => o.value);

    it('lists the current host and the configured origins, without wildcards or this host', () => {
      const fixture = create(
        VERSION,
        of(['https://a.example.com', 'https://*.example.com', CURRENT, 'https://b.example.org']),
      );

      expect(options(fixture)).toEqual(['', 'https://a.example.com', 'https://b.example.org']);
      expect(select(fixture).options[0].textContent).toContain(CURRENT);
      expect(select(fixture).value).toBe('');
    });

    it('shows the stored selection, even when it is no longer configured', () => {
      apiOrigin.selected.set('https://old.example.com');
      const fixture = create(VERSION, of(['https://a.example.com']));

      expect(options(fixture)).toEqual(['', 'https://a.example.com', 'https://old.example.com']);
      expect(select(fixture).value).toBe('https://old.example.com');
    });

    it('only offers the current host when the origins cannot be loaded', () => {
      const fixture = create(
        VERSION,
        throwError(() => new Error('offline')),
      );

      expect(options(fixture)).toEqual(['']);
    });

    it('selects an origin', async () => {
      const fixture = create(VERSION, of(['https://a.example.com']));

      select(fixture).value = 'https://a.example.com';
      select(fixture).dispatchEvent(new Event('change'));
      await fixture.whenStable();

      expect(apiOrigin.select).toHaveBeenCalledWith('https://a.example.com');
    });

    it('selects the current host by clearing the selection', async () => {
      apiOrigin.selected.set('https://a.example.com');
      const fixture = create(VERSION, of(['https://a.example.com']));

      select(fixture).value = '';
      select(fixture).dispatchEvent(new Event('change'));
      await fixture.whenStable();

      expect(apiOrigin.select).toHaveBeenCalledWith(null);
    });

    it('shows the error and the kept selection when the origin cannot be reached', async () => {
      apiOrigin.select.mockRejectedValueOnce(
        new ApiOriginUnreachableError('https://a.example.com', null),
      );
      const fixture = create(VERSION, of(['https://a.example.com']));

      select(fixture).value = 'https://a.example.com';
      select(fixture).dispatchEvent(new Event('change'));
      await fixture.whenStable();
      fixture.detectChanges();

      expect(element(fixture, '.origin-error')?.textContent).toContain(
        'Could not reach https://a.example.com',
      );
      expect(select(fixture).value).toBe('');
      expect(select(fixture).disabled).toBe(false);
    });

    it('clears the error after a successful selection', async () => {
      apiOrigin.select.mockRejectedValueOnce(
        new ApiOriginUnreachableError('https://a.example.com', 500),
      );
      const fixture = create(VERSION, of(['https://a.example.com']));
      select(fixture).value = 'https://a.example.com';
      select(fixture).dispatchEvent(new Event('change'));
      await fixture.whenStable();

      select(fixture).value = 'https://a.example.com';
      select(fixture).dispatchEvent(new Event('change'));
      await fixture.whenStable();
      fixture.detectChanges();

      expect(element(fixture, '.origin-error')).toBeNull();
    });
  });
});
