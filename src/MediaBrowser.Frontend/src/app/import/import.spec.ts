import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { ImportComponent } from './import';
import { ImportFileInfo, ImportService } from '../services/import.service';
import { ReencodeStatus } from '../services/media.service';
import { ToastService } from '../toast/toast.service';

type ImportServiceMock = {
  files: ReturnType<typeof vi.fn>;
  uploadFile: ReturnType<typeof vi.fn>;
  reencode: ReturnType<typeof vi.fn>;
  getReencodeStatus: ReturnType<typeof vi.fn>;
};

type ToastServiceMock = {
  showError: ReturnType<typeof vi.fn>;
  showSuccess: ReturnType<typeof vi.fn>;
};

function getToastServiceMock(): ToastServiceMock {
  return TestBed.inject(ToastService) as unknown as ToastServiceMock;
}

function createReencodeStatus(overrides: Partial<ReencodeStatus> = {}): ReencodeStatus {
  return {
    fileName: 'movie.mkv',
    state: 'Running',
    progress: 0,
    startedOn: '2025-01-01T00:00:00Z',
    expiresOn: '2025-01-01T00:30:00Z',
    ...overrides
  };
}

function getImportServiceMock(): ImportServiceMock {
  return TestBed.inject(ImportService) as unknown as ImportServiceMock;
}

function createImportFileInfo(overrides?: Partial<ImportFileInfo>): ImportFileInfo {
  return {
    createdOn: new Date('2025-01-01T00:00:00.000Z'),
    ctimeMs: 1735689600000,
    mime: 'video/mp4',
    mtimeMs: 1735776000000,
    name: 'movie.mp4',
    size: 1234,
    updatedOn: new Date('2025-01-02T00:00:00.000Z'),
    url: 'https://example.com/movie.mp4',
    ...overrides
  };
}

describe('ImportComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ImportComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: ImportService,
          useValue: {
            files: vi.fn(),
            uploadFile: vi.fn(),
            reencode: vi.fn(),
            getReencodeStatus: vi.fn()
          }
        },
        {
          provide: ToastService,
          useValue: {
            showError: vi.fn(),
            showSuccess: vi.fn()
          }
        }
      ]
    }).compileComponents();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates the component', () => {
    const fixture = TestBed.createComponent(ImportComponent);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('converts ImportFileInfo to MediaReadModel', () => {
    const file = createImportFileInfo({
      name: 'sample.mkv',
      ctimeMs: 100,
      mtimeMs: 200,
      mime: 'video/x-matroska'
    });

    const model = ImportComponent.convertToMediaReadModel(file);

    expect(model.title).toBe('sample.mkv');
    expect(model.originalTitle).toBe('sample.mkv');
    expect(model.mime).toBe('video/x-matroska');
    expect(model.ctimeMs).toBe('100');
    expect(model.mtimeMs).toBe('200');
    expect(model.url).toBe(file.url);
    expect(model.cast).toEqual([]);
    expect(model.directors).toEqual([]);
    expect(model.genres).toEqual([]);
    expect(model.producers).toEqual([]);
    expect(model.writers).toEqual([]);
    expect(model.ffprobe).toEqual({});
  });

  it('loads files on init and maps them to MediaReadModel', async () => {
    const importService = getImportServiceMock();
    const file = createImportFileInfo({ name: 'loaded.mp4' });
    importService.files.mockReturnValue(of([file]));

    const fixture = TestBed.createComponent(ImportComponent);
    const component = fixture.componentInstance;
    const detectChangesSpy = vi.spyOn((component as unknown as { cdr: { detectChanges: () => void } }).cdr, 'detectChanges');

    fixture.detectChanges();
    await fixture.whenStable();

    expect(importService.files).toHaveBeenCalledTimes(1);
    expect(component.files).toHaveLength(1);
    expect(component.files[0].title).toBe('loaded.mp4');
    expect(component.files[0].ctimeMs).toBe(file.ctimeMs.toString());
    expect(detectChangesSpy).toHaveBeenCalled();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelectorAll('tbody tr')).toHaveLength(1);
    expect(compiled.querySelector('.filename')?.textContent).toContain('loaded.mp4');
  });

  it('handles scan errors by clearing files and logging the error', async () => {
    const importService = getImportServiceMock();
    const error = new Error('scan failed');
    importService.files.mockReturnValue(throwError(() => error));

    const fixture = TestBed.createComponent(ImportComponent);
    const component = fixture.componentInstance;
    component.files = [ImportComponent.convertToMediaReadModel(createImportFileInfo())];

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const detectChangesSpy = vi.spyOn((component as unknown as { cdr: { detectChanges: () => void } }).cdr, 'detectChanges');

    fixture.detectChanges();
    await fixture.whenStable();

    expect(importService.files).toHaveBeenCalledTimes(1);
    expect(component.files).toEqual([]);
    expect(consoleErrorSpy).toHaveBeenCalledWith('Error scanning directory:', error);
    expect(detectChangesSpy).toHaveBeenCalled();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.empty-state p')?.textContent).toContain(
      'No media files found in the selected directory.'
    );

    consoleErrorSpy.mockRestore();
  });

  it('uploads a dropped file and refreshes the files list', async () => {
    const importService = getImportServiceMock();
    const initialFiles = [createImportFileInfo({ name: 'initial.mp4' })];
    const uploadedFiles = [createImportFileInfo({ name: 'uploaded.mp4' })];
    importService.files
      .mockReturnValueOnce(of(initialFiles))
      .mockReturnValueOnce(of(uploadedFiles));
    importService.uploadFile.mockReturnValue(of(void 0));

    const fixture = TestBed.createComponent(ImportComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();

    const droppedFile = new File(['video content'], 'uploaded.mp4', { type: 'video/mp4' });
    const preventDefault = vi.fn();
    await component.onDrop({
      preventDefault,
      dataTransfer: {
        files: {
          item: vi.fn().mockReturnValue(droppedFile)
        }
      }
    } as unknown as DragEvent);
    await fixture.whenStable();

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(importService.uploadFile).toHaveBeenCalledWith(droppedFile);
    expect(importService.files).toHaveBeenCalledTimes(2);
    expect(component.files).toHaveLength(1);
    expect(component.files[0].title).toBe('uploaded.mp4');
    expect(component.uploadError).toBeNull();
  });

  it('does not show an inline upload error when dropped file upload fails', async () => {
    const importService = getImportServiceMock();
    const uploadError = new Error('upload failed');
    importService.files.mockReturnValue(of([]));
    importService.uploadFile.mockReturnValue(throwError(() => uploadError));

    const fixture = TestBed.createComponent(ImportComponent);
    const component = fixture.componentInstance;
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    fixture.detectChanges();
    await fixture.whenStable();

    const droppedFile = new File(['video content'], 'uploaded.mp4', { type: 'video/mp4' });
    await component.onDrop({
      preventDefault: vi.fn(),
      dataTransfer: {
        files: {
          item: vi.fn().mockReturnValue(droppedFile)
        }
      }
    } as unknown as DragEvent);
    await fixture.whenStable();

    expect(importService.uploadFile).toHaveBeenCalledWith(droppedFile);
    expect(component.uploadError).toBeNull();
    expect(consoleErrorSpy).toHaveBeenCalledWith('Error uploading file:', uploadError);

    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.upload-error')).toBeNull();

    consoleErrorSpy.mockRestore();
  });

  it('rejects non-media files before upload', async () => {
    const importService = getImportServiceMock();
    importService.files.mockReturnValue(of([]));

    const fixture = TestBed.createComponent(ImportComponent);
    const component = fixture.componentInstance;

    fixture.detectChanges();
    await fixture.whenStable();

    const invalidFile = new File(['not media'], 'notes.txt', { type: 'text/plain' });
    await component.onDrop({
      preventDefault: vi.fn(),
      dataTransfer: {
        files: {
          item: vi.fn().mockReturnValue(invalidFile)
        }
      }
    } as unknown as DragEvent);
    await fixture.whenStable();

    expect(importService.uploadFile).not.toHaveBeenCalled();
    expect(component.uploadError).toBe('Only audio and video files are allowed.');

    fixture.detectChanges();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.upload-error')?.textContent).toContain('Only audio and video files are allowed.');
  });

  describe('re-encode', () => {
    async function createComponent(files: ImportFileInfo[]) {
      getImportServiceMock().files.mockReturnValue(of(files));
      const fixture = TestBed.createComponent(ImportComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      return fixture;
    }

    it('names the re-encoded file after the original', () => {
      expect(ImportComponent.reencodedFileName('movie.mkv')).toBe('movie-re-encoded.mp4');
      expect(ImportComponent.reencodedFileName('my.movie.mp4')).toBe('my.movie-re-encoded.mp4');
    });

    it('shows the re-encode button only for videos', async () => {
      const fixture = await createComponent([
        createImportFileInfo({ name: 'movie.mkv', mime: 'video/x-matroska' }),
        createImportFileInfo({ name: 'song.mp3', mime: 'audio/mpeg' }),
        createImportFileInfo({ name: 'photo.png', mime: 'image/png' })
      ]);

      const rows = (fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr');
      expect(rows[0].querySelector('.reencode-btn')).not.toBeNull();
      expect(rows[1].querySelector('.reencode-btn')).toBeNull();
      expect(rows[2].querySelector('.reencode-btn')).toBeNull();
      rows.forEach(row => expect(row.querySelector('a.import-btn')).not.toBeNull());
    });

    it('opens and closes the confirmation with the new file name', async () => {
      const fixture = await createComponent([createImportFileInfo({ name: 'movie.mkv' })]);
      const compiled = fixture.nativeElement as HTMLElement;

      compiled.querySelector<HTMLButtonElement>('.reencode-btn')!.click();
      fixture.detectChanges();

      expect(fixture.componentInstance.reencodeCandidate()?.title).toBe('movie.mkv');
      expect(compiled.querySelector('.modal-content')?.textContent).toContain('movie-re-encoded.mp4');

      compiled.querySelector<HTMLButtonElement>('.cancel-modal-button')!.click();
      fixture.detectChanges();

      expect(fixture.componentInstance.reencodeCandidate()).toBeNull();
      expect(compiled.querySelector('.modal-content')).toBeNull();
    });

    it('starts a re-encode, polls its progress and refreshes the files when it succeeds', async () => {
      const importService = getImportServiceMock();
      const toastService = getToastServiceMock();
      const fixture = await createComponent([createImportFileInfo({ name: 'movie.mkv' })]);
      const component = fixture.componentInstance;
      vi.useFakeTimers();

      importService.reencode.mockReturnValue(of(createReencodeStatus()));
      importService.getReencodeStatus
        .mockReturnValueOnce(of(createReencodeStatus({ progress: 0.425 })))
        .mockReturnValueOnce(
          of(createReencodeStatus({ state: 'Succeeded', progress: 1, newFileName: 'movie-re-encoded.mp4' }))
        );
      importService.files.mockReturnValue(of([createImportFileInfo({ name: 'movie-re-encoded.mp4' })]));

      component.openReencodeModal(component.files[0]);
      await component.confirmReencode();
      fixture.detectChanges();

      expect(importService.reencode).toHaveBeenCalledWith('movie.mkv');
      expect(component.reencodeCandidate()).toBeNull();
      expect(component.isReencoding('movie.mkv')).toBe(true);
      const compiled = fixture.nativeElement as HTMLElement;
      expect(compiled.querySelector('a.import-btn')).toBeNull();
      expect(compiled.querySelector('.import-btn.disabled')).not.toBeNull();
      expect(compiled.querySelector('.reencode-progress')).not.toBeNull();

      await vi.advanceTimersByTimeAsync(ImportComponent.REENCODE_POLL_INTERVAL_MS);
      expect(importService.getReencodeStatus).toHaveBeenCalledWith('movie.mkv');
      expect(component.reencodeProgressText('movie.mkv')).toBe('42%');

      await vi.advanceTimersByTimeAsync(ImportComponent.REENCODE_POLL_INTERVAL_MS);
      expect(component.isReencoding('movie.mkv')).toBe(false);
      expect(toastService.showSuccess).toHaveBeenCalledWith('movie.mkv was re-encoded to movie-re-encoded.mp4.');
      expect(component.files.map(file => file.title)).toEqual(['movie-re-encoded.mp4']);

      // polling stops once the re-encode finished
      await vi.advanceTimersByTimeAsync(ImportComponent.REENCODE_POLL_INTERVAL_MS * 3);
      expect(importService.getReencodeStatus).toHaveBeenCalledTimes(2);
    });

    it('shows the error when the re-encode fails and keeps the file', async () => {
      const importService = getImportServiceMock();
      const toastService = getToastServiceMock();
      const fixture = await createComponent([createImportFileInfo({ name: 'movie.mkv' })]);
      const component = fixture.componentInstance;
      vi.useFakeTimers();

      importService.reencode.mockReturnValue(of(createReencodeStatus()));
      importService.getReencodeStatus.mockReturnValue(
        of(createReencodeStatus({ state: 'Failed', error: 'ffmpeg exited with code 1.' }))
      );

      component.openReencodeModal(component.files[0]);
      await component.confirmReencode();
      await vi.advanceTimersByTimeAsync(ImportComponent.REENCODE_POLL_INTERVAL_MS);

      expect(toastService.showError).toHaveBeenCalledWith('ffmpeg exited with code 1.');
      expect(component.isReencoding('movie.mkv')).toBe(false);
      expect(importService.files).toHaveBeenCalledTimes(1);
    });

    it('stops polling when the status cannot be read', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const importService = getImportServiceMock();
      const fixture = await createComponent([createImportFileInfo({ name: 'movie.mkv' })]);
      const component = fixture.componentInstance;
      vi.useFakeTimers();

      importService.reencode.mockReturnValue(of(createReencodeStatus()));
      importService.getReencodeStatus.mockReturnValue(throwError(() => new Error('gone')));

      component.openReencodeModal(component.files[0]);
      await component.confirmReencode();
      await vi.advanceTimersByTimeAsync(ImportComponent.REENCODE_POLL_INTERVAL_MS * 3);

      expect(importService.getReencodeStatus).toHaveBeenCalledTimes(1);
      expect(component.isReencoding('movie.mkv')).toBe(false);
      errorSpy.mockRestore();
    });

    it('does not start a re-encode when the start fails', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const importService = getImportServiceMock();
      const fixture = await createComponent([createImportFileInfo({ name: 'movie.mkv' })]);
      const component = fixture.componentInstance;

      importService.reencode.mockReturnValue(throwError(() => new Error('conflict')));

      component.openReencodeModal(component.files[0]);
      await component.confirmReencode();

      expect(component.isReencoding('movie.mkv')).toBe(false);
      expect(importService.getReencodeStatus).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    it('resumes polling re-encodes that are running when the files are loaded', async () => {
      const importService = getImportServiceMock();
      vi.useFakeTimers();
      importService.getReencodeStatus.mockReturnValue(of(createReencodeStatus({ progress: 0.5 })));

      const fixture = await createComponent([
        createImportFileInfo({ name: 'movie.mkv', reencode: createReencodeStatus({ progress: 0.1 }) })
      ]);
      const component = fixture.componentInstance;

      expect(component.isReencoding('movie.mkv')).toBe(true);
      expect(component.reencodeProgressText('movie.mkv')).toBe('10%');

      await vi.advanceTimersByTimeAsync(ImportComponent.REENCODE_POLL_INTERVAL_MS);
      expect(importService.getReencodeStatus).toHaveBeenCalledWith('movie.mkv');
      expect(component.reencodeProgressText('movie.mkv')).toBe('50%');
      fixture.destroy();
    });
  });
});
