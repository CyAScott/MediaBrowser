import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { UsersService } from '../services/users.service';
import { DownloadService } from '../services/download.service';
import { ApiOriginService } from '../services/api-origin.service';
import { firstValueFrom } from 'rxjs';
import { SearchQueryParams } from '../search/search-query-params';

/** The mobile dropdown menus: metadata, downloads/import, and about/users/logout. */
export type NavigationDropdown = 'meta' | 'files' | 'account';

@Component({
  selector: 'app-navigation-tabs',
  imports: [RouterModule],
  templateUrl: './navigation-tabs.html',
  styleUrls: ['./navigation-tabs.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:click)': 'onDocumentClick($event)',
  },
})
export class NavigationTabsComponent {
  private router = inject(Router);
  protected usersService = inject(UsersService);
  private downloadService = inject(DownloadService);
  private apiOriginService = inject(ApiOriginService);

  defaultSort = SearchQueryParams.DEFAULT_SORT;
  /** The open mobile dropdown, if any. Only one is open at a time. */
  readonly openDropdown = signal<NavigationDropdown | null>(null);

  isActiveRoute(route: string): boolean {
    return this.router.url === route;
  }

  async logout(): Promise<void> {
    this.closeDropdown();
    // Downloads belong to the signed-in user, so remove them before signing out.
    await this.downloadService.clear();
    try {
      await firstValueFrom(this.usersService.logout());
    } finally {
      // The selected API domain belongs to the session; the next login uses the current host.
      await this.apiOriginService.clear();
    }
    this.router.navigate(['/login']);
  }

  isDropdownOpen(dropdown: NavigationDropdown): boolean {
    return this.openDropdown() === dropdown;
  }

  toggleDropdown(dropdown: NavigationDropdown): void {
    this.openDropdown.update((open) => (open === dropdown ? null : dropdown));
  }

  closeDropdown(): void {
    this.openDropdown.set(null);
  }

  navigateToMeta(option: string): void {
    this.closeDropdown();
    this.router.navigate([`/meta/${option}`]);
  }

  isMetaRouteActive(): boolean {
    return this.router.url.startsWith('/meta/');
  }

  isFilesRouteActive(): boolean {
    return this.router.url.startsWith('/downloads') || this.router.url.startsWith('/import');
  }

  isAccountRouteActive(): boolean {
    return this.router.url.startsWith('/about') || this.router.url.startsWith('/user-management');
  }

  onDocumentClick(event: Event): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.dropdown-container')) {
      this.closeDropdown();
    }
  }
}
