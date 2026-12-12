import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { firstValueFrom } from 'rxjs';
import { ApiService } from './api.service';
import { VersionService } from './version.service';

describe('VersionService', () => {
  it('gets the version from the API', async () => {
    const version = { version: '1.2.3', informationalVersion: '1.2.3+Sha.abc' };
    const api = { get: vi.fn().mockReturnValue(of(version)) };
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: api }] });

    const result = await firstValueFrom(TestBed.inject(VersionService).getVersion());

    expect(api.get).toHaveBeenCalledWith('/version');
    expect(result).toEqual(version);
    TestBed.resetTestingModule();
  });
});
