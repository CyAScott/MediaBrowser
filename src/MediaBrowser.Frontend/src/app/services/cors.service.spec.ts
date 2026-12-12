import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { ApiService } from './api.service';
import { CorsService } from './cors.service';

describe('CorsService', () => {
  it('gets the configured origins from the API', async () => {
    const origins = ['https://a.example.com', 'https://*.example.org'];
    const api = { get: vi.fn().mockReturnValue(of(origins)) };
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: api }] });

    const result = await firstValueFrom(TestBed.inject(CorsService).getOrigins());

    expect(api.get).toHaveBeenCalledWith('/cors/origins');
    expect(result).toEqual(origins);
    TestBed.resetTestingModule();
  });
});
