import {
  ApplicationConfig,
  inject,
  isDevMode,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';

import { routes } from './app.routes';
import { ServiceWorkerService } from './services/service-worker.service';
import { ApiOriginService } from './services/api-origin.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideZonelessChangeDetection(),
    provideRouter(routes),
    provideHttpClient(withInterceptorsFromDi()),
    // The service worker is only built by `npm run build`, so skip it for `ng serve`.
    provideAppInitializer(() => {
      if (!isDevMode()) {
        const apiOriginService = inject(ApiOriginService);
        void inject(ServiceWorkerService)
          .register()
          .then(() => apiOriginService.sync());
      }
    }),
  ],
};
