import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

export interface SearchMediaRequest {
  cast?: string[];
  descending?: boolean;
  directors?: string[];
  genres?: string[];
  keywords?: string;
  producers?: string[];
  seed?: number;
  sort: 'title' | 'createdOn' | 'duration' | 'userStarRating' | 'random';
  skip?: number;
  take?: number;
  writers?: string[];
}

export interface MediaReadModel {
  id: string;
  path: string;
  title: string;
  originalTitle: string;
  description: string;
  mime: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number;
  md5: string;
  rating?: number;
  userStarRating?: number;
  published: string;
  ctimeMs: string;
  mtimeMs: string;
  createdOn: Date;
  updatedOn: Date;
  ffprobe: any;
  cast: string[];
  directors: string[];
  genres: string[];
  producers: string[];
  writers: string[];
  url: string;
  thumbnail?: number;
  thumbnailUrl?: string;
  fanartUrl?: string;
  start?: number;
  parentId?: string;
}

export interface SearchResponse {
  results: MediaReadModel[];
  count: number;
}

export interface UpdateMediaRequest {
  title: string;
  originalTitle: string;
  description: string;
  rating?: number;
  userStarRating?: number;
  cast: string[];
  directors: string[];
  genres: string[];
  producers: string[];
  writers: string[];
}

export interface AddChapterRequest extends UpdateMediaRequest {
  thumbnail?: number;
  duration: number;
  start: number;
};

export interface UpdateThumbnailRequest {
  at: number;
}

export type ReencodeState = 'Running' | 'Succeeded' | 'Failed';

export interface ReencodeStatus {
  /** The media that is re-encoded, when re-encoding media. */
  mediaId?: string;
  /** The import file that is re-encoded, when re-encoding an import file. */
  fileName?: string;
  state: ReencodeState;
  /** From 0 to 1, when ffmpeg reports it. */
  progress?: number;
  /** The media that replaced `mediaId` once the re-encode succeeded. */
  newMediaId?: string;
  /** The import file written next to `fileName` once the re-encode succeeded. */
  newFileName?: string;
  error?: string;
  startedOn: string;
  completedOn?: string;
  expiresOn: string;
}

export type MediaTagType = 'cast' | 'directors' | 'genres' | 'producers' | 'writers';

@Injectable({
  providedIn: 'root'
})
export class MediaService {

  constructor(private apiService: ApiService) {}

  get(id: string): Observable<MediaReadModel> {
    return this.apiService.get<MediaReadModel>(`/media/${id}`);
  }

  delete(id: string): Observable<void> {
    return this.apiService.delete<void>(`/media/${id}`);
  }

  update(id: string, request: UpdateMediaRequest): Observable<MediaReadModel> {
    return this.apiService.put<MediaReadModel>(`/media/${id}`, request);
  }

  addChapter(id: string, request: AddChapterRequest): Observable<MediaReadModel> {
    return this.apiService.post<MediaReadModel>(`/media/${id}/chapters`, request);
  }

  /** Starts re-encoding a video for mobile browsers, or returns the status of the re-encode already running. */
  reencode(id: string): Observable<ReencodeStatus> {
    return this.apiService.post<ReencodeStatus>(`/media/${id}/reencode`, null);
  }

  getReencodeStatus(id: string): Observable<ReencodeStatus> {
    return this.apiService.get<ReencodeStatus>(`/media/${id}/reencode`);
  }

  private readonly seed: number = (Math.random() * 0x100000000 | 0);
  search(request: SearchMediaRequest): Observable<SearchResponse> {    
    request.seed ??= this.seed;
    return this.apiService.get<SearchResponse>('/media/search', request);
  }

  getAllTags(tagType: MediaTagType): Observable<string[]> {
    return this.apiService.get<string[]>(`/media/${tagType}`);
  }

  setThumbnailForTag(tagType: MediaTagType, name: string, file: File): Observable<void> {
    const formData = new FormData();
    formData.append('thumbnail', file, file.name);
    return this.apiService.post<void>(`/media/${tagType}/${name}/thumbnail`, formData);
  }

  updateFanartThumbnail(id: string, request: UpdateThumbnailRequest): Observable<void> {
    return this.apiService.post<void>(`/media/${id}/file/thumbnail-fanart`, request);
  }

  updateThumbnail(id: string, request: UpdateThumbnailRequest | File): Observable<void> {
    if (request instanceof File) {
      const formData = new FormData();
      formData.append('thumbnail', request);
      formData.append('is_primary', 'true');
      return this.apiService.post<void>(`/media/${id}/file/thumbnail/file`, formData);
    } else {
      return this.apiService.post<void>(`/media/${id}/file/thumbnail`, request);
    }
  }
}