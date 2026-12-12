import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  InjectionToken,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, of } from 'rxjs';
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

  /** undefined while loading, null when the version could not be loaded. */
  protected readonly version = toSignal<VersionReadModel | null | undefined>(
    inject(VersionService)
      .getVersion()
      .pipe(catchError(() => of(null))),
    { initialValue: undefined },
  );
  protected readonly refreshing = signal(false);
  protected readonly error = signal<string | null>(null);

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
