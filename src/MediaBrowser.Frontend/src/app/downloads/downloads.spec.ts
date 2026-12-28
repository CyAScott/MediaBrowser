import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { DownloadsComponent } from './downloads';
import { DownloadedMedia, DownloadProgress, DownloadService } from '../services/download.service';
import { MediaReadModel } from '../services/media.service';

function media(id: string): MediaReadModel {
  return {
    id,
    title: `Title ${id}`,
    url: `/api/Media/${id}/file`,
    thumbnailUrl: `/api/Media/${id}/file/thumbnail`,
    mime: 'video/mp4',
  } as MediaReadModel;
}

describe('DownloadsComponent', () => {
  const downloads = signal<DownloadedMedia[]>([]);
  const inProgress = signal<ReadonlyMap<string, DownloadProgress>>(new Map());
  const serviceMock = {
    downloads,
    inProgress,
    refresh: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  };

  beforeEach(() => {
    sessionStorage.removeItem(DownloadsComponent.SCROLL_KEY);
    downloads.set([]);
    inProgress.set(new Map());
    serviceMock.refresh.mockClear();
    serviceMock.remove.mockClear();
    TestBed.configureTestingModule({
      imports: [DownloadsComponent],
      providers: [provideRouter([]), { provide: DownloadService, useValue: serviceMock }],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it('refreshes the downloads and shows an empty state', async () => {
    const fixture = TestBed.createComponent(DownloadsComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(serviceMock.refresh).toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.empty-state')).toBeTruthy();
  });

  it('shows a card per download linking to the player', async () => {
    downloads.set([
      { id: 'a', media: media('a'), keys: [], size: 1048576, downloadedOn: '2026-01-01T00:00:00Z' },
    ]);
    const fixture = TestBed.createComponent(DownloadsComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    const link = fixture.nativeElement.querySelector('a.result-link') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/player/a');
    expect(link.textContent).toContain('Title a');
    expect(link.title).toContain('Size: 1.0 MB');
    const card = fixture.nativeElement.querySelector('.result-card') as HTMLElement;
    expect(card.style.backgroundImage).toContain('/api/Media/a/file/thumbnail');
  });

  it('shows downloads in progress with their percentage', async () => {
    inProgress.set(new Map([['b', { media: media('b'), received: 1, total: 4, percent: 25 }]]));
    const fixture = TestBed.createComponent(DownloadsComponent);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('.downloading').textContent).toContain('25%');
  });

  it('saves the scroll position', () => {
    const fixture = TestBed.createComponent(DownloadsComponent);
    fixture.detectChanges();
    const content = fixture.nativeElement.querySelector('.meta-content') as HTMLElement;

    content.scrollTop = 120;
    content.dispatchEvent(new Event('scroll'));

    expect(sessionStorage.getItem(DownloadsComponent.SCROLL_KEY)).toBe('120');
  });

  it('restores the scroll position once the refreshed downloads are rendered', async () => {
    sessionStorage.setItem(DownloadsComponent.SCROLL_KEY, '120');
    let finishRefresh!: () => void;
    serviceMock.refresh.mockReturnValueOnce(
      new Promise<undefined>((resolve) => (finishRefresh = () => resolve(undefined))),
    );
    const fixture = TestBed.createComponent(DownloadsComponent);
    fixture.detectChanges();
    const content = fixture.nativeElement.querySelector('.meta-content') as HTMLElement;
    let cardsWhenScrolled = -1;
    let scrollTop = 0;
    Object.defineProperty(content, 'scrollTop', {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
        cardsWhenScrolled = content.querySelectorAll('.result-card').length;
      },
    });

    downloads.set([{ id: 'a', media: media('a'), keys: [], size: 1, downloadedOn: '' }]);
    finishRefresh();

    await vi.waitFor(() => expect(scrollTop).toBe(120));
    expect(cardsWhenScrolled).toBe(1);
  });

  it('removes a download', async () => {
    const fixture = TestBed.createComponent(DownloadsComponent);
    const event = new MouseEvent('click');

    await fixture.componentInstance.remove(event, 'a');

    expect(serviceMock.remove).toHaveBeenCalledWith('a');
  });

  it('passes the stored media record to the player', () => {
    const fixture = TestBed.createComponent(DownloadsComponent);
    const download = { id: 'a', media: media('a'), keys: [], size: 1, downloadedOn: '' };
    expect(fixture.componentInstance.playerState(download)).toEqual({ mediaData: media('a') });
  });
});
