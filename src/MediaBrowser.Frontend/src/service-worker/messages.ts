/** Messages exchanged between the app and the service worker. */
export const CHECK_STATIC_FILES = 'check-static-files';
export const STATIC_FILES_UPDATED = 'static-files-updated';

export interface CheckStaticFilesMessage {
  type: typeof CHECK_STATIC_FILES;
}

export interface StaticFilesUpdatedMessage {
  type: typeof STATIC_FILES_UPDATED;
}
