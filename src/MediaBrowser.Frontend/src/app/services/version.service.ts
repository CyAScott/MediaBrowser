import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

export interface VersionReadModel {
  /** Semantic version without build metadata, e.g. `1.2.3`. */
  version: string;
  /** Full informational version, including build metadata such as the commit. */
  informationalVersion: string;
}

@Injectable({
  providedIn: 'root',
})
export class VersionService {
  private readonly apiService = inject(ApiService);

  getVersion(): Observable<VersionReadModel> {
    return this.apiService.get<VersionReadModel>('/version');
  }
}
