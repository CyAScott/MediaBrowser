/** Messages exchanged between the app and the service worker. */
export const CHECK_STATIC_FILES = 'check-static-files';
export const STATIC_FILES_UPDATED = 'static-files-updated';

export interface CheckStaticFilesMessage {
  type: typeof CHECK_STATIC_FILES;
}

export interface StaticFilesUpdatedMessage {
  type: typeof STATIC_FILES_UPDATED;
}

/**
 * Asks the worker to download every static file again. Sent with a MessagePort, on which the
 * worker answers with a StaticFilesRefreshedMessage once it is done.
 */
export const REFRESH_STATIC_FILES = 'refresh-static-files';
export const STATIC_FILES_REFRESHED = 'static-files-refreshed';

export interface RefreshStaticFilesMessage {
  type: typeof REFRESH_STATIC_FILES;
}

export interface StaticFilesRefreshedMessage {
  type: typeof STATIC_FILES_REFRESHED;
  ok: boolean;
  /** Number of files downloaded, when the refresh succeeded. */
  downloaded?: number;
  error?: string;
}

// Offline downloads (see downloads.ts). App -> service worker:
export const DOWNLOAD_MEDIA = 'download-media';
export const REMOVE_DOWNLOAD = 'remove-download';
export const CLEAR_DOWNLOADS = 'clear-downloads';
/** Asks the worker to report the downloads in progress, e.g. after a page reload. */
export const GET_DOWNLOAD_PROGRESS = 'get-download-progress';
/** Sent while downloads run so the browser does not stop the idle worker. */
export const KEEP_ALIVE = 'keep-alive';

// Service worker -> app:
export const DOWNLOAD_PROGRESS = 'download-progress';
export const DOWNLOAD_COMPLETE = 'download-complete';
export const DOWNLOAD_FAILED = 'download-failed';

/** The fields of a media record the worker needs; the whole record is stored. */
export interface DownloadableMedia {
  id: string;
  url: string;
  thumbnailUrl?: string | null;
  size?: number;
}

export interface DownloadMediaMessage<T extends DownloadableMedia = DownloadableMedia> {
  type: typeof DOWNLOAD_MEDIA;
  media: T;
}

export interface RemoveDownloadMessage {
  type: typeof REMOVE_DOWNLOAD;
  id: string;
}

export interface ClearDownloadsMessage {
  type: typeof CLEAR_DOWNLOADS;
}

export interface GetDownloadProgressMessage {
  type: typeof GET_DOWNLOAD_PROGRESS;
}

export interface KeepAliveMessage {
  type: typeof KEEP_ALIVE;
}

export interface DownloadProgressMessage<T extends DownloadableMedia = DownloadableMedia> {
  type: typeof DOWNLOAD_PROGRESS;
  media: T;
  received: number;
  /** Total bytes, when known. */
  total?: number;
}

export interface DownloadCompleteMessage {
  type: typeof DOWNLOAD_COMPLETE;
  id: string;
}

export interface DownloadFailedMessage {
  type: typeof DOWNLOAD_FAILED;
  id: string;
  error: string;
}

export type DownloadWorkerMessage =
  | DownloadProgressMessage
  | DownloadCompleteMessage
  | DownloadFailedMessage;

/**
 * Sets the origin API requests are sent to (null for the app's own origin). Sent with a
 * MessagePort, on which the worker answers with an ApiOriginSetMessage once the origin is stored.
 */
export const SET_API_ORIGIN = 'set-api-origin';
export const API_ORIGIN_SET = 'api-origin-set';

export interface SetApiOriginMessage {
  type: typeof SET_API_ORIGIN;
  origin: string | null;
}

export interface ApiOriginSetMessage {
  type: typeof API_ORIGIN_SET;
}
