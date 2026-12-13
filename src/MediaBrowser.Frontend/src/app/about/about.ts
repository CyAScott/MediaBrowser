import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  InjectionToken,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, of } from 'rxjs';
import { ApiOriginService, ApiOriginUnreachableError } from '../services/api-origin.service';
import { CorsService } from '../services/cors.service';
import { ServiceWorkerService } from '../services/service-worker.service';
import { VersionReadModel, VersionService } from '../services/version.service';

/** Reloads the page; replaced in tests. */
export const RELOAD_PAGE = new InjectionToken<() => void>('RELOAD_PAGE', {
  providedIn: 'root',
  factory: () => {
    const document = inject(DOCUMENT);
    return () => document.location.reload();
  },
});

@Component({
  selector: 'app-about',
  templateUrl: './about.html',
  styleUrls: ['./about.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AboutComponent {
  private readonly serviceWorkerService = inject(ServiceWorkerService);
  private readonly reloadPage = inject(RELOAD_PAGE);
  private readonly apiOriginService = inject(ApiOriginService);

  /** undefined while loading, null when the version could not be loaded. */
  protected readonly version = toSignal<VersionReadModel | null | undefined>(
    inject(VersionService)
      .getVersion()
      .pipe(catchError(() => of(null))),
    { initialValue: undefined },
  );
  /** undefined while loading; empty when none are configured or they could not be loaded. */
  private readonly origins = toSignal<string[] | undefined>(
    inject(CorsService)
      .getOrigins()
      .pipe(catchError(() => of([]))),
    { initialValue: undefined },
  );
  protected readonly currentOrigin = this.apiOriginService.currentOrigin;
  protected readonly selectedOrigin = this.apiOriginService.selected;
  protected readonly originsLoading = computed(() => this.origins() === undefined);
  /** Configured origins that can be selected: wildcard entries and this host are left out. */
  protected readonly selectableOrigins = computed(() => {
    const origins = (this.origins() ?? []).filter(
      (origin) => !origin.includes('*') && origin !== this.currentOrigin,
    );
    const selected = this.selectedOrigin();
    // Keep showing a stored selection that is no longer configured, so it can be changed.
    return selected && !origins.includes(selected) ? [...origins, selected] : origins;
  });
  protected readonly savingOrigin = signal(false);
  protected readonly refreshing = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly originError = signal<string | null>(null);

  async selectOrigin(event: Event): Promise<void> {
    const select = event.target as HTMLSelectElement;
    this.savingOrigin.set(true);
    this.originError.set(null);
    try {
      await this.apiOriginService.select(select.value || null);
    } catch (error) {
      this.originError.set(
        error instanceof ApiOriginUnreachableError ? error.message : String(error),
      );
      // The selection was kept: show it again.
      select.value = this.selectedOrigin() ?? '';
    } finally {
      this.savingOrigin.set(false);
    }
  }

  async refresh(): Promise<void> {
    this.refreshing.set(true);
    this.error.set(null);
    const result = await this.serviceWorkerService.refreshStaticFiles();
    if (result.status === 'failed') {
      this.refreshing.set(false);
      this.error.set(result.error);
      return;
    }
    this.reloadPage();
  }
}
