import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  OnInit,
  viewChild,
} from '@angular/core';
import { RouterModule } from '@angular/router';
import { DownloadService, DownloadedMedia, DownloadProgress } from '../services/download.service';
import { PlayerNavigationState } from '../player/player';

@Component({
  selector: 'app-downloads',
  imports: [RouterModule],
  templateUrl: './downloads.html',
  styleUrls: ['../meta/meta.css', './downloads.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DownloadsComponent implements OnInit {
  static readonly SCROLL_KEY = 'downloads-scroll-position';

  protected readonly downloadService = inject(DownloadService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');

  protected readonly downloads = this.downloadService.downloads;
  protected readonly inProgress = computed(() => [...this.downloadService.inProgress().values()]);
  protected readonly isEmpty = computed(
    () => this.downloads().length === 0 && this.inProgress().length === 0,
  );

  async ngOnInit(): Promise<void> {
    const scrollPosition = Number(sessionStorage.getItem(DownloadsComponent.SCROLL_KEY));
    await this.downloadService.refresh();
    if (scrollPosition > 0 && !this.destroyRef.destroyed) {
      // The list must be rendered before it can be scrolled.
      afterNextRender(
        { write: () => (this.content().nativeElement.scrollTop = scrollPosition) },
        { injector: this.injector },
      );
    }
  }

  onScroll(): void {
    sessionStorage.setItem(
      DownloadsComponent.SCROLL_KEY,
      this.content().nativeElement.scrollTop.toString(),
    );
  }

  playerState(download: DownloadedMedia): PlayerNavigationState {
    return { mediaData: download.media };
  }

  backgroundImage(url?: string | null): string | null {
    return url ? `url(${url})` : null;
  }

  progressLabel(progress: DownloadProgress): string {
    return progress.percent === undefined ? 'Downloading...' : `${progress.percent}%`;
  }

  tooltip(download: DownloadedMedia): string {
    const size = (download.size / (1024 * 1024)).toFixed(1);
    const date = new Date(download.downloadedOn).toLocaleString();
    return `${download.media.title}\nSize: ${size} MB\nDownloaded: ${date}`;
  }

  async remove(event: MouseEvent, id: string): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    await this.downloadService.remove(id);
  }
}
