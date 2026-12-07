import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImportService } from '../services/import.service';
import { MediaReadModel, MediaService, ReencodeStatus } from '../services/media.service';
import { ToastService } from '../toast/toast.service';
import { ImportComponent } from '../import/import';
import { SearchComponent } from '../search/search';
import { PeopleData, PeopleSectionComponent } from './people-section/people-section.component';
import { ThumbnailData } from './thumbnail-section/thumbnail-section.component';
import { MediaEditorComponent, MediaEditorMode } from './media-editor';

function createMedia(overrides: Partial<MediaReadModel> = {}): MediaReadModel {
  return {
    id: 'media-1',
    path: '/tmp/media-1.mp4',
    title: 'Title One',
    originalTitle: 'Original One',
    description: 'Description One',
    mime: 'video/mp4',
    size: 1024,
    width: 1920,
    height: 1080,
    duration: 3661.125,
    md5: 'md5',
    rating: 4,
    userStarRating: 5,
    published: '2024',
    ctimeMs: '1000',
    mtimeMs: '2000',
    createdOn: new Date('2024-01-01T00:00:00.000Z'),
    updatedOn: new Date('2024-01-02T00:00:00.000Z'),
    ffprobe: {},
    cast: ['Cast A'],
    directors: ['Director A'],
    genres: ['Genre A'],
    producers: ['Producer A'],
    writers: ['Writer A'],
    url: 'https://example.test/media-1.mp4',
    thumbnail: 10,
    thumbnailUrl: 'https://example.test/thumb.jpg',
    fanartUrl: '',
    ...overrides
  };
}

function createReencodeStatus(overrides: Partial<ReencodeStatus> = {}): ReencodeStatus {
  return {
    mediaId: 'media-1',
    state: 'Running',
    progress: 0,
    startedOn: '2024-01-01T00:00:00.000Z',
    expiresOn: '2024-01-01T00:30:00.000Z',
    ...overrides
  };
}

describe('MediaEditorComponent', () => {
  let routeParams: Record<string, string | null>;
  let queryParams: Record<string, string | null>;
  let routePath: string | undefined;
  let currentNavigation: { extras?: { state?: Record<string, unknown> }; previousNavigation?: unknown } | null;

  let mediaServiceMock: {
    get: ReturnType<typeof vi.fn>;
    getAllTags: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    addChapter: ReturnType<typeof vi.fn>;
    updateThumbnail: ReturnType<typeof vi.fn>;
    reencode: ReturnType<typeof vi.fn>;
    getReencodeStatus: ReturnType<typeof vi.fn>;
  };

  let toastServiceMock: {
    showError: ReturnType<typeof vi.fn>;
    showSuccess: ReturnType<typeof vi.fn>;
  };

  let importServiceMock: {
    readFileInfo: ReturnType<typeof vi.fn>;
    import: ReturnType<typeof vi.fn>;
  };

  let locationMock: {
    back: ReturnType<typeof vi.fn>;
  };
  let routerMock: {
    currentNavigation: ReturnType<typeof vi.fn>;
    navigate: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    routeParams = {};
    queryParams = {};
    routePath = undefined;
    currentNavigation = {
      extras: { state: {} },
      previousNavigation: {}
    };

    mediaServiceMock = {
      get: vi.fn().mockReturnValue(of(createMedia())),
      getAllTags: vi.fn().mockReturnValue(of([])),
      update: vi.fn().mockReturnValue(of(createMedia())),
      addChapter: vi.fn().mockReturnValue(of(createMedia({ id: 'chapter-id' }))),
      updateThumbnail: vi.fn().mockReturnValue(of(void 0)),
      reencode: vi.fn().mockReturnValue(of(createReencodeStatus())),
      getReencodeStatus: vi.fn().mockReturnValue(of(createReencodeStatus()))
    };

    toastServiceMock = {
      showError: vi.fn(),
      showSuccess: vi.fn()
    };

    importServiceMock = {
      readFileInfo: vi.fn().mockReturnValue(of({
        createdOn: new Date('2024-01-01T00:00:00.000Z'),
        ctimeMs: 1000,
        mime: 'video/mp4',
        mtimeMs: 2000,
        name: 'import-file.mp4',
        size: 2048,
        updatedOn: new Date('2024-01-02T00:00:00.000Z'),
        url: 'https://example.test/import.mp4'
      })),
      import: vi.fn().mockReturnValue(of(createMedia({ id: 'imported-id' })))
    };

    locationMock = {
      back: vi.fn()
    };

    routerMock = {
      currentNavigation: vi.fn(() => currentNavigation),
      navigate: vi.fn().mockResolvedValue(true)
    };

    await TestBed.configureTestingModule({
      imports: [MediaEditorComponent],
      providers: [
        { provide: MediaService, useValue: mediaServiceMock },
        { provide: ImportService, useValue: importServiceMock },
        { provide: Location, useValue: locationMock },
        { provide: ToastService, useValue: toastServiceMock },
        {
          provide: Router,
          useValue: routerMock
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              routeConfig: {
                get path() {
                  return routePath;
                }
              },
              paramMap: {
                get: (key: string) => routeParams[key] ?? null,
                has: (key: string) => Object.prototype.hasOwnProperty.call(routeParams, key),
                getAll: (key: string) => routeParams[key] ? [routeParams[key]!] : [],
                keys: Object.keys(routeParams)
              },
              queryParamMap: {
                get: (key: string) => queryParams[key] ?? null,
                has: (key: string) => Object.prototype.hasOwnProperty.call(queryParams, key),
                getAll: (key: string) => queryParams[key] ? [queryParams[key]!] : [],
                keys: Object.keys(queryParams)
              }
            }
          }
        }
      ]
    }).compileComponents();
  });

  it('creates the component', () => {
    const fixture = TestBed.createComponent(MediaEditorComponent);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('loads media by id on init and sets editable data', async () => {
    routeParams['id'] = 'media-1';

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;
    const detectSpy = vi.spyOn((component as any).cdr, 'detectChanges');

    await component.ngOnInit();

    expect(mediaServiceMock.get).toHaveBeenCalledWith('media-1');
    expect(component.mediaId).toBe('media-1');
    expect(component.filename).toBeUndefined();
    expect(component.editableData.title).toBe('Title One');
    expect(component.thumbnail).toEqual({
      selectedImageFile: null,
      thumbnail: 10,
      thumbnailPreviewUrl: 'https://example.test/thumb.jpg'
    });
    expect(component.isLoading).toBe(false);
    expect(detectSpy).toHaveBeenCalledTimes(1);
  });

  it('loads media from navigation state for edit flow', async () => {
    routeParams['id'] = 'media-1';
    currentNavigation = {
      extras: {
        state: {
          mediaData: createMedia({ title: 'State Title', thumbnailUrl: '' })
        }
      }
    };

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    component.mediaId = 'media-1';
    await component.loadMedia();
    component.setThumbnail();

    expect(mediaServiceMock.get).not.toHaveBeenCalled();
    expect(component.mediaData?.title).toBe('State Title');
    expect(component.thumbnail?.thumbnailPreviewUrl).toBe('');
  });

  it('loads import media data on init when id is not present', async () => {
    routeParams['fileName'] = 'movie.mp4';

    const convertSpy = vi.spyOn(ImportComponent, 'convertToMediaReadModel');

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    await component.ngOnInit();

    expect(importServiceMock.readFileInfo).toHaveBeenCalledWith('movie.mp4');
    expect(convertSpy).toHaveBeenCalledTimes(1);
    expect(component.filename).toBe('movie.mp4');
    expect(component.thumbnail).toEqual({
      selectedImageFile: null,
      thumbnail: 0,
      thumbnailPreviewUrl: ''
    });
    expect(component.mediaData?.title).toBe('import-file.mp4');

    convertSpy.mockRestore();
  });

  it('logs initialization errors and exits loading state', async () => {
    routeParams['fileName'] = 'movie.mp4';
    importServiceMock.readFileInfo.mockReturnValue(throwError(() => new Error('read failed')));

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;
    const detectSpy = vi.spyOn((component as any).cdr, 'detectChanges');

    await component.ngOnInit();

    expect(errorSpy).toHaveBeenCalledWith('Error during initialization:', expect.any(Error));
    expect(component.isLoading).toBe(false);
    expect(detectSpy).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });

  it('returns early from saveChanges when mediaData is missing', async () => {
    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    component.mediaData = undefined;

    await component.saveChanges();

    expect(importServiceMock.import).not.toHaveBeenCalled();
    expect(mediaServiceMock.update).not.toHaveBeenCalled();
    expect(locationMock.back).not.toHaveBeenCalled();
  });

  it('imports media and uses thumbnail fallback for videos', async () => {
    const searchCacheSpy = vi.spyOn(SearchComponent, 'clearCachedResults').mockImplementation(() => undefined);
    const peopleCacheSpy = vi.spyOn(PeopleSectionComponent, 'clearCacheIfStale').mockImplementation(() => undefined);

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    routeParams['fileName'] = 'movie.mp4';
    component.filename = 'movie.mp4';
    component.mode = MediaEditorMode.Import;
    component.mediaData = createMedia({ mime: 'video/mp4' });
    component.thumbnail = {
      selectedImageFile: null,
      thumbnail: null,
      thumbnailPreviewUrl: ''
    };

    await component.saveChanges();

    expect(importServiceMock.import).toHaveBeenCalledWith('movie.mp4', {
      ...component.editableData,
      thumbnail: 0
    });
    expect(mediaServiceMock.updateThumbnail).not.toHaveBeenCalled();
    expect(searchCacheSpy).toHaveBeenCalledTimes(1);
    expect(peopleCacheSpy).toHaveBeenCalledWith(component.peopleData);
    expect(locationMock.back).toHaveBeenCalledTimes(1);

    searchCacheSpy.mockRestore();
    peopleCacheSpy.mockRestore();
  });

  it('imports media and uploads selected thumbnail file', async () => {
    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    routeParams['fileName'] = 'movie.mp4';
    component.filename = 'movie.mp4';
    component.mode = MediaEditorMode.Import;
    component.mediaData = createMedia();
    component.thumbnail = {
      selectedImageFile: { name: 'thumb.jpg' } as File,
      thumbnail: null,
      thumbnailPreviewUrl: 'data:image/jpeg;base64,new'
    };

    await component.saveChanges();

    expect(importServiceMock.import).toHaveBeenCalledTimes(1);
    expect(mediaServiceMock.updateThumbnail).toHaveBeenCalledWith('imported-id', component.thumbnail.selectedImageFile);
  });

  it('updates existing media when editing by id', async () => {
    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    component.mediaId = 'media-77';
    component.mediaData = createMedia({ id: 'media-77' });
    component.mode = MediaEditorMode.Edit;

    await component.saveChanges();

    expect(mediaServiceMock.update).toHaveBeenCalledWith('media-77', {
      ...component.editableData
    });
    expect(importServiceMock.import).not.toHaveBeenCalled();
    expect(locationMock.back).toHaveBeenCalledTimes(1);
  });

  it('adds chapter when route is chapter mode and id exists', async () => {
    routePath = 'edit/:id/chapter';
    routeParams['id'] = 'media-parent';
    routeParams['start'] = '12.5';
    routeParams['end'] = '40.5';

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    await component.ngOnInit();
    await component.saveChanges();

    expect(component.mode).toBe(MediaEditorMode.AddChapter);
    expect(component.chapterStart).toBe(12.5);
    expect(component.chapterDuration).toBe(28);
    expect(mediaServiceMock.addChapter).toHaveBeenCalledWith('media-parent', {
      ...component.editableData,
      duration: 28,
      start: 12.5,
      thumbnail: 12.5
    });
    expect(mediaServiceMock.update).not.toHaveBeenCalled();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/player', 'chapter-id'], {
      state: {
        mediaData: expect.objectContaining({ id: 'chapter-id' })
      }
    });
    expect(locationMock.back).not.toHaveBeenCalled();
  });

  it('handles saveChanges errors and always resets saving flag', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;
    const detectSpy = vi.spyOn((component as any).cdr, 'detectChanges');

    component.mediaId = 'media-88';
    component.mediaData = createMedia({ id: 'media-88' });
    mediaServiceMock.update.mockReturnValue(throwError(() => new Error('save failed')));

    await component.saveChanges();

    expect(component.isSaving).toBe(false);
    expect(errorSpy).toHaveBeenCalledWith('Error saving media changes:', expect.any(Error));
    expect(detectSpy).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
  });

  it('supports cancel, getters and event handlers', () => {
    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    component.mediaData = createMedia();
    component.setEditableData();

    component.cancel();
    expect(locationMock.back).toHaveBeenCalledTimes(1);

    expect(component.titleData).toEqual({
      title: component.editableData.title,
      originalTitle: component.editableData.originalTitle,
      description: component.editableData.description
    });

    expect(component.readOnlyData).toEqual({
      id: component.mediaData.id,
      duration: component.mediaData.duration,
      size: component.mediaData.size,
      md5: component.mediaData.md5,
      ctimeMs: component.mediaData.ctimeMs,
      mtimeMs: component.mediaData.mtimeMs,
      width: component.mediaData.width,
      height: component.mediaData.height,
      mime: component.mediaData.mime,
      published: component.mediaData.published,
      start: component.mediaData.start,
      parentId: component.mediaData.parentId
    });

    expect(component.thumbnailMediaData ).toEqual({
      mime: component.mediaData.mime,
      url: component.mediaData.url,
      start: component.mediaData.start
    });

    component.onTitleDataChange({ title: 'T2', originalTitle: 'O2', description: 'D2' });
    component.onRatingChange(2);

    const people: PeopleData = {
      cast: ['Cast X'],
      directors: ['Director X'],
      genres: ['Genre X'],
      producers: ['Producer X'],
      writers: ['Writer X']
    };

    component.onPeopleDataChange(people);
    expect(component.peopleData).toEqual(people);

    const thumbnail: ThumbnailData = {
      selectedImageFile: null,
      thumbnail: 12,
      thumbnailPreviewUrl: 'preview'
    };

    component.onThumbnailChange(thumbnail);
    component.onSetThumbnailPreview();

    expect(component.thumbnail).toEqual(thumbnail);
    expect(component.editableData.title).toBe('T2');
    expect(component.editableData.userStarRating).toBe(2);
  });

  it('returns early when onSaveThumbnail has no media id', async () => {
    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    component.mediaId = undefined;

    await component.onSaveThumbnail();

    expect(mediaServiceMock.updateThumbnail).not.toHaveBeenCalled();
  });

  it('saves thumbnail from selected file and resets creating state', async () => {
    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;
    const detectSpy = vi.spyOn((component as any).cdr, 'detectChanges');

    component.mediaId = 'media-1';
    component.thumbnail = {
      selectedImageFile: { name: 'new-thumb.jpg' } as File,
      thumbnail: 33,
      thumbnailPreviewUrl: 'preview'
    };

    await component.onSaveThumbnail();

    expect(mediaServiceMock.updateThumbnail).toHaveBeenCalledWith('media-1', component.thumbnail.selectedImageFile);
    expect(component.isCreatingThumbnail).toBe(false);
    expect(detectSpy).toHaveBeenCalledTimes(1);
  });

  it('saves thumbnail at timestamp and handles errors', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const fixture = TestBed.createComponent(MediaEditorComponent);
    const component = fixture.componentInstance;

    component.mediaId = 'media-2';
    component.thumbnail = {
      selectedImageFile: null,
      thumbnail: 44,
      thumbnailPreviewUrl: 'preview'
    };

    await component.onSaveThumbnail();

    expect(mediaServiceMock.updateThumbnail).toHaveBeenCalledWith('media-2', { at: 44 });

    mediaServiceMock.updateThumbnail.mockReturnValue(throwError(() => new Error('thumb failed')));
    await component.onSaveThumbnail();

    expect(errorSpy).toHaveBeenCalledWith('Error creating thumbnail:', expect.any(Error));
    expect(component.isCreatingThumbnail).toBe(false);

    errorSpy.mockRestore();
  });

  describe('re-encode', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function createEditComponent(media: MediaReadModel = createMedia()) {
      routeParams['id'] = media.id;
      mediaServiceMock.get.mockReturnValue(of(media));
      const fixture = TestBed.createComponent(MediaEditorComponent);
      const component = fixture.componentInstance;
      await component.ngOnInit();
      return component;
    }

    it('is only offered for videos that are not chapters in edit mode', async () => {
      expect((await createEditComponent()).canReencode).toBe(true);
      expect((await createEditComponent(createMedia({ parentId: 'parent' }))).canReencode).toBe(false);
      expect((await createEditComponent(createMedia({ mime: 'image/png' }))).canReencode).toBe(false);

      const component = await createEditComponent();
      component.mode = MediaEditorMode.Import;
      expect(component.canReencode).toBe(false);
    });

    it('opens and closes the confirmation modal', async () => {
      const component = await createEditComponent();

      component.openReencodeModal();
      expect(component.isReencodeModalOpen()).toBe(true);

      component.closeReencodeModal();
      expect(component.isReencodeModalOpen()).toBe(false);
    });

    it('starts a re-encode, polls its progress and switches to the new media when it succeeds', async () => {
      const component = await createEditComponent();
      vi.useFakeTimers();

      const newMedia = createMedia({ id: 'media-new', md5: 'new-md5' });
      mediaServiceMock.get.mockReturnValue(of(newMedia));
      mediaServiceMock.getReencodeStatus
        .mockReturnValueOnce(of(createReencodeStatus({ progress: 0.425 })))
        .mockReturnValueOnce(of(createReencodeStatus({ state: 'Succeeded', progress: 1, newMediaId: 'media-new' })));
      const clearSpy = vi.spyOn(SearchComponent, 'clearCachedResults').mockImplementation(() => undefined);

      component.openReencodeModal();
      await component.confirmReencode();

      expect(mediaServiceMock.reencode).toHaveBeenCalledWith('media-1');
      expect(component.isReencodeModalOpen()).toBe(false);
      expect(component.isReencoding()).toBe(true);
      expect(component.controlsDisabled).toBe(true);

      await vi.advanceTimersByTimeAsync(MediaEditorComponent.REENCODE_POLL_INTERVAL_MS);
      expect(mediaServiceMock.getReencodeStatus).toHaveBeenCalledWith('media-1');
      expect(component.reencodeProgressText()).toBe('42%');

      await vi.advanceTimersByTimeAsync(MediaEditorComponent.REENCODE_POLL_INTERVAL_MS);
      expect(component.isReencoding()).toBe(false);
      expect(mediaServiceMock.get).toHaveBeenCalledWith('media-new');
      expect(component.mediaId).toBe('media-new');
      expect(component.mediaData).toEqual(newMedia);
      expect(clearSpy).toHaveBeenCalled();
      expect(toastServiceMock.showSuccess).toHaveBeenCalled();
      expect(routerMock.navigate).toHaveBeenCalledWith(['/edit', 'media-new'], {
        replaceUrl: true,
        state: { mediaData: newMedia }
      });

      // polling stops once the re-encode finished
      await vi.advanceTimersByTimeAsync(MediaEditorComponent.REENCODE_POLL_INTERVAL_MS * 3);
      expect(mediaServiceMock.getReencodeStatus).toHaveBeenCalledTimes(2);

      clearSpy.mockRestore();
    });

    it('shows the error when the re-encode fails and keeps the media', async () => {
      const component = await createEditComponent();
      vi.useFakeTimers();

      mediaServiceMock.getReencodeStatus.mockReturnValue(
        of(createReencodeStatus({ state: 'Failed', error: 'ffmpeg exited with code 1.' }))
      );

      await component.confirmReencode();
      await vi.advanceTimersByTimeAsync(MediaEditorComponent.REENCODE_POLL_INTERVAL_MS);

      expect(toastServiceMock.showError).toHaveBeenCalledWith('ffmpeg exited with code 1.');
      expect(component.isReencoding()).toBe(false);
      expect(component.mediaId).toBe('media-1');
      expect(routerMock.navigate).not.toHaveBeenCalled();
    });

    it('stops polling when the status cannot be read', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const component = await createEditComponent();
      vi.useFakeTimers();

      mediaServiceMock.getReencodeStatus.mockReturnValue(throwError(() => new Error('not found')));

      await component.confirmReencode();
      await vi.advanceTimersByTimeAsync(MediaEditorComponent.REENCODE_POLL_INTERVAL_MS * 3);

      expect(mediaServiceMock.getReencodeStatus).toHaveBeenCalledTimes(1);
      expect(component.reencodeStatus()).toBeNull();
      expect(component.controlsDisabled).toBe(false);

      errorSpy.mockRestore();
    });

    it('does not poll when the start request fails', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const component = await createEditComponent();

      mediaServiceMock.reencode.mockReturnValue(throwError(() => new Error('not acceptable')));
      await component.confirmReencode();

      expect(errorSpy).toHaveBeenCalledWith('Error starting re-encode:', expect.any(Error));
      expect(component.reencodeStatus()).toBeNull();
      expect(mediaServiceMock.getReencodeStatus).not.toHaveBeenCalled();

      errorSpy.mockRestore();
    });
  });
});
