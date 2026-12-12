import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit,
  signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterModule } from '@angular/router';
import { ImportFileInfo, ImportService } from '../services/import.service';
import { exhaustMap, firstValueFrom, Subscription, takeWhile, timer } from 'rxjs';
import { MediaReadModel, ReencodeStatus, ToastService } from '../services';

@Component({
  selector: 'app-import',
  imports: [CommonModule, RouterModule],
  templateUrl: './import.html',
  styleUrls: ['./import.css'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ImportComponent implements OnInit {
  /** How often the status of a running re-encode is polled. */
  static readonly REENCODE_POLL_INTERVAL_MS = 2000;
  /** Appended to the name of a re-encoded file, before its extension (matches the API). */
  static readonly REENCODE_SUFFIX = '-re-encoded';

  private cdr = inject(ChangeDetectorRef);
  private destroyRef = inject(DestroyRef);
  private importService = inject(ImportService);
  private toastService = inject(ToastService);
  private reencodePolls = new Map<string, Subscription>();
  private readonly allowedExtensions = new Set([
    '.aac',
    '.adts',
    '.aif',
    '.aifc',
    '.aiff',
    '.bmp',
    '.cdda',
    '.f4v',
    '.flac',
    '.gif',
    '.jpg',
    '.jpge',
    '.m1v',
    '.m2v',
    '.mod',
    '.mov',
    '.mp2',
    '.mp2v',
    '.mp3',
    '.mp4',
    '.mp4v',
    '.mpa',
    '.mpe',
    '.mpeg',
    '.mpg',
    '.mpv2',
    '.mqv',
    '.oga',
    '.ogg',
    '.ogv',
    '.opus',
    '.png',
    '.qt',
    '.spx',
    '.tif',
    '.tiff',
    '.vbk',
    '.wav',
    '.wave',
    '.webm',
    '.webp'
  ]);

  files: MediaReadModel[] = [];
  isDragOver = false;
  isUploading = false;
  uploadError: string | null = null;
  /** The file the re-encode confirmation is open for. */
  reencodeCandidate = signal<MediaReadModel | null>(null);
  /** Running re-encodes, by file name. */
  reencodeStatuses = signal<ReadonlyMap<string, ReencodeStatus>>(new Map());

  /** The name the API gives a re-encoded file: `movie.mkv` becomes `movie-re-encoded.mp4`. */
  static reencodedFileName(name: string): string {
    const lastDot = name.lastIndexOf('.');
    return `${lastDot > 0 ? name.slice(0, lastDot) : name}${ImportComponent.REENCODE_SUFFIX}.mp4`;
  }

  static convertToMediaReadModel(file: ImportFileInfo): MediaReadModel {
    return {
      cast: [],
      createdOn: file.createdOn,
      ctimeMs: file.ctimeMs.toString(),
      description: '',
      directors: [],
      ffprobe: {},
      genres: [],
      id: '',
      md5: '',
      mime: file.mime,
      mtimeMs: file.mtimeMs.toString(),
      originalTitle: file.name,
      path: '',
      producers: [],
      published: '',
      rating: 0,
      title: file.name,
      updatedOn: file.updatedOn,
      url: file.url,
      userStarRating: 0,
      writers: [],
    };
  }

  private async scanDirectory(): Promise<void> {
    try {
      const files = await firstValueFrom(this.importService.files());
      this.files = files.map(ImportComponent.convertToMediaReadModel);

      // Resume following re-encodes that were started before the page was (re)loaded
      for (const file of files) {
        if (file.reencode?.state === 'Running') {
          this.setReencodeStatus(file.name, file.reencode);
          this.pollReencode(file.name);
        }
      }
    } catch (error) {
      console.error('Error scanning directory:', error);
      this.files = [];
    } finally {
      this.cdr.detectChanges();
    }
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver = true;
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDragOver = false;
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isDragOver = false;
    const file = event.dataTransfer?.files.item(0);
    if (!file) {
      return;
    }

    await this.uploadMediaFile(file);
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.item(0);
    input.value = '';

    if (!file) {
      return;
    }

    await this.uploadMediaFile(file);
  }

  private async uploadMediaFile(file: File): Promise<void> {
    this.uploadError = null;

    if (!this.isSupportedMediaFile(file)) {
      this.uploadError = 'Only audio and video files are allowed.';
      this.cdr.detectChanges();
      return;
    }

    this.isUploading = true;

    try {
      await firstValueFrom(this.importService.uploadFile(file));
      await this.scanDirectory();
    } catch (error) {
      console.error('Error uploading file:', error);
      this.cdr.detectChanges();
    } finally {
      this.isUploading = false;
      this.cdr.detectChanges();
    }
  }

  private isSupportedMediaFile(file: File): boolean {
    if (file.type.startsWith('video/') || file.type.startsWith('audio/')) {
      return true;
    }

    const lastDot = file.name.lastIndexOf('.');
    if (lastDot < 0) {
      return false;
    }

    const extension = file.name.slice(lastDot).toLowerCase();
    return this.allowedExtensions.has(extension);
  }

  reencodedFileName(name: string): string {
    return ImportComponent.reencodedFileName(name);
  }

  /** Only videos can be re-encoded. */
  canReencode(file: MediaReadModel): boolean {
    return file.mime.startsWith('video/');
  }

  isReencoding(name: string): boolean {
    return this.reencodeStatuses().get(name)?.state === 'Running';
  }

  reencodeProgressText(name: string): string {
    const progress = this.reencodeStatuses().get(name)?.progress;
    return typeof progress === 'number' ? `${Math.floor(progress * 100)}%` : '';
  }

  openReencodeModal(file: MediaReadModel): void {
    this.reencodeCandidate.set(file);
  }

  closeReencodeModal(): void {
    this.reencodeCandidate.set(null);
  }

  onReencodeModalBackdropClick(event: Event): void {
    if (event.target === event.currentTarget) {
      this.closeReencodeModal();
    }
  }

  /**
   * Starts the re-encode (the API returns the running one if it was already started) and polls its status until it
   * finishes.
   */
  async confirmReencode(): Promise<void> {
    const file = this.reencodeCandidate();
    if (!file || !this.canReencode(file)) {
      return;
    }

    this.closeReencodeModal();
    const name = file.title;

    try {
      const status = await firstValueFrom(this.importService.reencode(name));

      if (status.state === 'Running') {
        this.setReencodeStatus(name, status);
        this.pollReencode(name);
      } else {
        await this.onReencodeFinished(name, status);
      }
    } catch (error) {
      console.error('Error starting re-encode:', error);
    }
  }

  private setReencodeStatus(name: string, status: ReencodeStatus | null): void {
    this.reencodeStatuses.update(statuses => {
      const next = new Map(statuses);
      if (status) {
        next.set(name, status);
      } else {
        next.delete(name);
      }
      return next;
    });
  }

  private pollReencode(name: string): void {
    if (this.reencodePolls.has(name)) {
      return;
    }

    const subscription = timer(ImportComponent.REENCODE_POLL_INTERVAL_MS, ImportComponent.REENCODE_POLL_INTERVAL_MS)
      .pipe(
        exhaustMap(() => this.importService.getReencodeStatus(name)),
        takeWhile(status => status.state === 'Running', true),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe({
        next: status => {
          if (status.state === 'Running') {
            this.setReencodeStatus(name, status);
          } else {
            this.reencodePolls.delete(name);
            void this.onReencodeFinished(name, status);
          }
        },
        error: error => {
          // The API service already shows the error
          console.error('Error polling re-encode status:', error);
          this.reencodePolls.delete(name);
          this.setReencodeStatus(name, null);
        }
      });
    this.reencodePolls.set(name, subscription);
  }

  private async onReencodeFinished(name: string, status: ReencodeStatus): Promise<void> {
    this.setReencodeStatus(name, null);

    if (status.state === 'Failed' || !status.newFileName) {
      this.toastService.showError(status.error ?? 'The re-encode failed.');
      return;
    }

    this.toastService.showSuccess(`${name} was re-encoded to ${status.newFileName}.`);
    await this.scanDirectory();
  }

  ngOnInit(): Promise<void> {
    return this.scanDirectory();
  }
}