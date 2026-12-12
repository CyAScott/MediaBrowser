import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

@Injectable({
  providedIn: 'root',
})
export class CorsService {
  private readonly apiService = inject(ApiService);

  /** Origins allowed to call the API; entries may use wildcard subdomains (`https://*.x.com`). */
  getOrigins(): Observable<string[]> {
    return this.apiService.get<string[]>('/cors/origins');
  }
}
