import { Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';
import { MediaReadModel, ReencodeStatus, UpdateMediaRequest } from './media.service';

export interface ImportFileInfo {
  createdOn: Date;
  ctimeMs: number;
  mime: string;
  mtimeMs: number;
  name: string;
  size: number;
  updatedOn: Date;
  url: string;
  /** The status of the file's re-encode, if it was re-encoded recently. */
  reencode?: ReencodeStatus;
}

export interface ImportMediaRequest extends UpdateMediaRequest {
  thumbnail?: number;
}

@Injectable({
  providedIn: 'root'
})
export class ImportService {

  constructor(private apiService: ApiService) {}

  uploadFile(file: File): Observable<void> {
    const formData = new FormData();
    formData.append('file', file, file.name);
    return this.apiService.post<void>('/import/files', formData);
  }

  files(): Observable<ImportFileInfo[]> {
    return this.apiService.get<ImportFileInfo[]>('/import/files');
  }

  readFileInfo(fileName: string): Observable<ImportFileInfo> {
    return this.apiService.get<ImportFileInfo>(`/import/file/${encodeURIComponent(fileName)}/info`);
  }

  import(name: string, request: ImportMediaRequest): Observable<MediaReadModel> {
    return this.apiService.post<MediaReadModel>(`/import/file/${encodeURIComponent(name)}`, request);
  }

  /**
   * Starts re-encoding a video in the import directory into `<name>-re-encoded.mp4` (the original is moved to the
   * deleted directory), or returns the status of the re-encode already running.
   */
  reencode(name: string): Observable<ReencodeStatus> {
    return this.apiService.post<ReencodeStatus>(`/import/file/${encodeURIComponent(name)}/reencode`, null);
  }

  getReencodeStatus(name: string): Observable<ReencodeStatus> {
    return this.apiService.get<ReencodeStatus>(`/import/file/${encodeURIComponent(name)}/reencode`);
  }
}
