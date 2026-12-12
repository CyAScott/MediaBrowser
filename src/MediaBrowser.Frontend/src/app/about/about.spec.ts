import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { AboutComponent, RELOAD_PAGE } from './about';
import { VersionReadModel, VersionService } from '../services/version.service';
import { ServiceWorkerService, StaticFilesRefreshResult } from '../services/service-worker.service';

describe('AboutComponent', () => {
  const reload = vi.fn();
  const serviceWorker = {
    refreshStaticFiles: vi.fn<() => Promise<StaticFilesRefreshResult>>(),
  };

  function create(version: Observable<VersionReadModel>) {
    TestBed.configureTestingModule({
      imports: [AboutComponent],
      providers: [
        { provide: VersionService, useValue: { getVersion: () => version } },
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
});
