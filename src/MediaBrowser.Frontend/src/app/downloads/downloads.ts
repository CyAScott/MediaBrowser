import { ChangeDetectionStrategy, Component, computed, inject, OnInit } from '@angular/core';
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
  protected readonly downloadService = inject(DownloadService);

  protected readonly downloads = this.downloadService.downloads;
  protected readonly inProgress = computed(() => [...this.downloadService.inProgress().values()]);
  protected readonly isEmpty = computed(
    () => this.downloads().length === 0 && this.inProgress().length === 0,
  );

  ngOnInit(): void {
    void this.downloadService.refresh();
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
