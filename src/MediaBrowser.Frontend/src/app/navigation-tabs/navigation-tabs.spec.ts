import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { NavigationTabsComponent } from './navigation-tabs';
import { UsersService } from '../services/users.service';
import { DownloadService } from '../services/download.service';
import { ApiOriginService } from '../services/api-origin.service';
import { SearchQueryParams } from '../search/search-query-params';

describe('NavigationTabsComponent', () => {
  let component: NavigationTabsComponent;

  const routerMock = {
    url: '/search',
    navigate: vi.fn()
  };

  const usersServiceMock = {
    logout: vi.fn(() => of(void 0)),
    isAuthenticated: vi.fn(() => true)
  };

  const downloadServiceMock = {
    clear: vi.fn(async () => undefined)
  };

  const apiOriginServiceMock = {
    clear: vi.fn(async () => undefined)
  };

  beforeEach(() => {
    downloadServiceMock.clear.mockClear();
    apiOriginServiceMock.clear.mockClear();
    routerMock.url = '/search';
    routerMock.navigate.mockReset();
    usersServiceMock.logout.mockClear();
    usersServiceMock.isAuthenticated.mockClear();

    TestBed.configureTestingModule({
      imports: [NavigationTabsComponent],
      providers: [
        { provide: Router, useValue: routerMock },
        { provide: UsersService, useValue: usersServiceMock },
        { provide: DownloadService, useValue: downloadServiceMock },
        { provide: ApiOriginService, useValue: apiOriginServiceMock }
      ]
    });

    const fixture = TestBed.createComponent(NavigationTabsComponent);
    component = fixture.componentInstance;
  });

  it('renders desktop links and mobile dropdown links for downloads, import, about, users and logout', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [NavigationTabsComponent],
      providers: [
        provideRouter([]),
        { provide: UsersService, useValue: usersServiceMock },
        { provide: DownloadService, useValue: downloadServiceMock },
        { provide: ApiOriginService, useValue: apiOriginServiceMock }
      ]
    });
    const fixture = TestBed.createComponent(NavigationTabsComponent);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    for (const [title, href] of [
      ['Downloads', '/downloads'],
      ['Import', '/import'],
      ['About', '/about'],
      ['User Management', '/user-management'],
    ]) {
      expect(element.querySelector(`a.tab-button.desktop-only[title="${title}"]`)?.getAttribute('href')).toBe(href);
      expect(element.querySelector(`.mobile-only a.dropdown-item[title="${title}"]`)?.getAttribute('href')).toBe(href);
    }
    expect(element.querySelector('a.tab-button.desktop-only[title="Logout"]')).toBeTruthy();
    expect(element.querySelector('.mobile-only a.dropdown-item[title="Logout"]')).toBeTruthy();
    expect(element.querySelectorAll('.mobile-only .dropdown-toggle').length).toBe(3);
  });

  it('uses SearchComponent default sort', () => {
    expect(component.defaultSort).toBe(SearchQueryParams.DEFAULT_SORT);
  });

  it('returns true only for the exact active route', () => {
    routerMock.url = '/search';
    expect(component.isActiveRoute('/search')).toBe(true);
    expect(component.isActiveRoute('/import')).toBe(false);
  });

  it('clears downloads, logs out and navigates to login', async () => {
    await component.logout();

    expect(downloadServiceMock.clear).toHaveBeenCalledTimes(1);
    expect(downloadServiceMock.clear.mock.invocationCallOrder[0])
      .toBeLessThan(usersServiceMock.logout.mock.invocationCallOrder[0]);

    expect(usersServiceMock.logout).toHaveBeenCalledTimes(1);
    expect(routerMock.navigate).toHaveBeenCalledWith(['/login']);
  });

  it('clears the selected API domain after logging out', async () => {
    await component.logout();

    expect(apiOriginServiceMock.clear).toHaveBeenCalledTimes(1);
    expect(usersServiceMock.logout.mock.invocationCallOrder[0])
      .toBeLessThan(apiOriginServiceMock.clear.mock.invocationCallOrder[0]);
  });

  it('clears the selected API domain even when the logout request fails', async () => {
    usersServiceMock.logout.mockReturnValueOnce(throwError(() => new Error('offline')));

    await expect(component.logout()).rejects.toThrow('offline');

    expect(apiOriginServiceMock.clear).toHaveBeenCalledTimes(1);
  });

  it('toggles a dropdown and keeps only one open at a time', () => {
    expect(component.openDropdown()).toBeNull();

    component.toggleDropdown('meta');
    expect(component.isDropdownOpen('meta')).toBe(true);

    component.toggleDropdown('account');
    expect(component.isDropdownOpen('meta')).toBe(false);
    expect(component.isDropdownOpen('account')).toBe(true);

    component.toggleDropdown('account');
    expect(component.openDropdown()).toBeNull();
  });

  it('navigates to selected metadata section and closes dropdown', () => {
    component.toggleDropdown('meta');

    component.navigateToMeta('genres');

    expect(component.openDropdown()).toBeNull();
    expect(routerMock.navigate).toHaveBeenCalledWith(['/meta/genres']);
  });

  it('closes the dropdown when logging out', async () => {
    component.toggleDropdown('account');

    await component.logout();

    expect(component.openDropdown()).toBeNull();
  });

  it('detects metadata route activity based on /meta/ prefix', () => {
    routerMock.url = '/meta/cast';
    expect(component.isMetaRouteActive()).toBe(true);

    routerMock.url = '/search';
    expect(component.isMetaRouteActive()).toBe(false);
  });

  it('detects downloads and import route activity', () => {
    routerMock.url = '/downloads';
    expect(component.isFilesRouteActive()).toBe(true);
    routerMock.url = '/import/movie.mp4';
    expect(component.isFilesRouteActive()).toBe(true);
    routerMock.url = '/search';
    expect(component.isFilesRouteActive()).toBe(false);
  });

  it('detects about and user management route activity', () => {
    routerMock.url = '/about';
    expect(component.isAccountRouteActive()).toBe(true);
    routerMock.url = '/user-management';
    expect(component.isAccountRouteActive()).toBe(true);
    routerMock.url = '/downloads';
    expect(component.isAccountRouteActive()).toBe(false);
  });

  it('closes dropdown on outside document click', () => {
    component.toggleDropdown('files');

    const outsideElement = document.createElement('div');
    component.onDocumentClick({ target: outsideElement } as unknown as Event);

    expect(component.openDropdown()).toBeNull();
  });

  it('keeps dropdown open when clicking inside dropdown container', () => {
    component.toggleDropdown('files');

    const container = document.createElement('div');
    container.className = 'dropdown-container';

    const insideElement = document.createElement('span');
    container.appendChild(insideElement);

    component.onDocumentClick({ target: insideElement } as unknown as Event);

    expect(component.isDropdownOpen('files')).toBe(true);
  });
});
