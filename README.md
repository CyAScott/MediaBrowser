# MediaBrowser

# Schema Updates

After making changes, run these commands from the root of the repo:
```sh
export NAME=InitialCreate
cd src/MediaBrowser

export db__type=sqlite
dotnet ef migrations add $NAME --project ../Migrations/MediaBrowser.Sqlite/MediaBrowser.Sqlite.csproj
dotnet ef migrations script --output ../Migrations/MediaBrowser.Sqlite/schema.sql

export db__type=mySql
dotnet ef migrations add $NAME --project ../Migrations/MediaBrowser.MySql/MediaBrowser.MySql.csproj
dotnet ef migrations script --output ../Migrations/MediaBrowser.MySql/schema.sql --idempotent

export db__type=postgres
dotnet ef migrations add $NAME --project ../Migrations/MediaBrowser.Postgres/MediaBrowser.Postgres.csproj
dotnet ef migrations script --output ../Migrations/MediaBrowser.Postgres/schema.sql --idempotent

export db__type=sqlServer
dotnet ef migrations add $NAME --project ../Migrations/MediaBrowser.SqlServer/MediaBrowser.SqlServer.csproj
dotnet ef migrations script --output ../Migrations/MediaBrowser.SqlServer/schema.sql --idempotent
```

# Docker

To build the docker image run the following from the root of the repository:
```sh
export FULL_SEM_VER=1.0.0
cd src
docker build -t mediabrowser:$FULL_SEM_VER \
  --build-arg FULL_SEM_VER_ARG=$FULL_SEM_VER \
  --build-arg ASSEMBLY_SEM_VER_ARG=$FULL_SEM_VER.0 \
  --build-arg ASSEMBLY_SEM_FILE_VER_ARG=$FULL_SEM_VER.0 \
  --build-arg INFORMATIONAL_VERSION_ARG=$FULL_SEM_VER.0 \
  .
```

To run the docker image run the following command:
```sh
docker run -d -p 5050:5050 --name mediabrowser-test mediabrowser
```

# Config

The best way to configure the service is through environment variables. Here are the variables:

* `cookies__domain` (string) - optional domain for the authentication cookie. Set it to a parent domain (i.e. `example.com`) to share the cookie with all of its subdomains (i.e. `media.example.com` and `app.example.com`). The default is empty, which makes the cookie host-only.
* `cookies__secure` (boolean) - set to true when the cookie should only be set to "secure" (meaning https only cookie). The default is true.
* `cors__allowedOrigins` (string) - comma separated list of origins allowed to call the API from browser JavaScript (i.e. `https://app.example.com,https://other.example.org`). Wildcard subdomains are supported (i.e. `https://*.example.com`). Credentials (cookies) are allowed for these origins. The default is empty, which disables cross-origin requests. These origins are also offered in the About page's server selector (see [Switching servers](#switching-servers-remote-and-local-instances)).
* `db__migrateOnBoot` (boolean) - set to true to automatically update the DB schema on boot. The default is true.
* `db__type` (enum / string) - the type of DB: `mySql`, `postgres`, `sqlite`, and `sqlServer`. The default is `sqlite`.
* `db__mySqlConnectionString` (string) - required if `db__type` is `mySql`.
* `db__postgresConnectionString` (string) - required if `db__type` is `postgres`.
* `db__sqliteConnectionString` (string) - required if `db__type` is `sqlite`. The default is to use an in memory SQLite DB file which means if the process restarts then the DB contents are gone.
* `db__sqlServerConnectionString` (string) - required if `db__type` is `sqlServer`.
* `jwt__audience` (string) - this is the audience value for the authentication JWT. The default is `mediaBrowserAudience`.
* `jwt__expiryMinutes` (integer) - this is the number of minutes that the authentication JWT is set to expire and is also used to set the expiration for the cookie that contains the JWT. The default is `60`.
* `jwt__issuer` (string) - this is the issuer value for the authentication JWT. The default is `mediaBrowserIssuer`.
* `jwt__secretKey` (string) - it is important to set this value to a randomized long string (like a password). It is used for the JWT signing algorithm `HS256`. The default is `mediaBrowserSecretKey`.
* `initial__username` (string) - when the system boots it will create a user with this name (if the user doesn't already exists). The default is `admin`.
* `initial__password` (string) - the password to give for `initial__username`. The default is `admin`.
* `media__castDirectory` (string) - the directory path where cast member JPG files are stored. The file name should match name in the DB (i.e. `John Doe.jpg` should match `John Doe`). The default is `/cast`.
* `media__directorsDirectory` (string) - the directory path where director JPG files are stored. The file name should match name in the DB (i.e. `John Doe.jpg` should match `John Doe`). The default is `/directors`.
* `media__genresDirectory` (string) - the directory path where genre  JPG files are stored. The file name should match name in the DB (i.e. `Horror.jpg` should match `Horror`). The default is `/genres`.
* `media__producersDirectory` (string) - the directory path where producer JPG files are stored. The file name should match name in the DB (i.e. `John Doe.jpg` should match `John Doe`). The default is `/producers`.
* `media__writersDirectory` (string) - the directory path where writer JPG files are stored. The file name should match name in the DB (i.e. `John Doe.jpg` should match `John Doe`). The default is `/writers`.
* `media__mediaDirectory` (string) - the directory path where media files are stored with their thumbnails and NFO files. The file name should be the MD5 hash (lowercase) of the media file followed by the file extension (i.e. `1a79a4d60de6718e8e5b326e338ae533.mp4`). The thumbnail file should be `1a79a4d60de6718e8e5b326e338ae533.jpg` and optionally the fanart thumbnail should be `1a79a4d60de6718e8e5b326e338ae533-fanart.jpg`. The [NFO file](https://en.wikipedia.org/wiki/.nfo) should be `1a79a4d60de6718e8e5b326e338ae533.nfo`. The default is `/media`.
* `media__syncOnBoot` (boolean) - when true this will scan the media directory for NFO files and import the data from those files into the DB. After the import the service will terminate.
* `stopAfterSync` (boolean) - when true and `media__syncOnBoot` is true then the application will shutdown after importing the files.
* `media__importExtensions` (dictionary) - a dictionary of file extensions and `order`, `mime`, and `ext`. The `order` is used to sort the dictionary so that using the mine for a file can be used to find a corresponding file extension (since it is possible to find multiple file extensions). The `mime` is the corresponding mime type for the file extension. The `ext` is the normalized file extension (i.e. `wave` is normalized to `wav`).
* `media__importDirectory` (string) - a directory where files can be dumped so that they can be imported into the `media__mediaDirectory`.
* `media__reencodeTtlMinutes` (number) - how long a re-encode (see [Re-encoding videos for iOS](#re-encoding-videos-for-ios)) may run before it is stopped, and how long the status of a finished re-encode is kept for polling. The default is `30`.

# Features

## Cast, director, genre, producer, and writer management

Media can be tagged with cast members, directors, genres, producers, and writers.

* **Editing tags** - the media editor (`/edit/:id`, also used when importing a file) has a *People* section with lists for cast, directors, genres, producers, and writers. Each entry is a typeahead input that suggests names already in the library, so the same person or genre is reused across media. Changes are saved to the DB and written back to the media's NFO file.
* **Name rules** - names must be letters/numbers separated by single spaces and be at most 50 characters. Invalid names are rejected with HTTP `417`.
* **Browsing** - the navigation bar has a page for each tag type (`/meta/cast`, `/meta/directors`, `/meta/genres`, `/meta/producers`, `/meta/writers`; grouped in a dropdown on mobile). Each page shows every distinct name as a card with its thumbnail. Clicking a card opens a search filtered to that tag.
* **Thumbnails** - each card has an upload button to set or replace the tag's image. The image is stored as `<Name>.jpg` in the matching `media__*Directory` (see [Config](#config)), and those files can also be placed there directly.
* **API** - `tagType` is `cast`, `director`, `genre`, `producer`, or `writer` (the plural form works too):
  * `GET /api/media/{tagType}` - list every distinct name for the tag type.
  * `GET /api/media/{tagType}/{name}/thumbnail` - get the tag's thumbnail (supports `If-Modified-Since`).
  * `POST /api/media/{tagType}/{name}/thumbnail` - upload a thumbnail (`multipart/form-data`, field `thumbnail`).

## Re-encoding videos for iOS

iOS devices will not play some videos: files with the `moov` atom at the end, files with more than one video and one audio stream (extra audio, subtitle, data, chapter or timecode tracks), and H.264 video at level 6.0 or higher. New imports are validated for these. Videos waiting in the import directory can be fixed with the **Re-encode** button (film icon) next to the import button on the import page (`/import`), and videos that were imported before can be fixed with the **Re-encode** button in the media editor (`/edit/:id`; only for videos that are not chapters).

* **What ffmpeg does** - the output is always an MP4 with only the first video and the first audio stream, and the `moov` atom at the start (`-movflags +faststart`). H.264 video at level 5.2 or lower in 8-bit 4:2:0 is copied as is (fast and lossless); any other video is re-encoded to H.264 (`libx264`, CRF 20, scaled down to fit in 4K so the level stays below 6.0). AAC audio is copied; other audio is re-encoded to AAC.
* **Replacing the media** - the new file is written to a temporary directory (the system temp directory; set `TMPDIR` to move it, e.g. to a mounted volume for very large files). When it is done, the media record and its chapters are cloned for the new file: same metadata, tags and thumbnails, with a new ID, MD5, size, ffprobe info (and MIME type/dimensions if they changed). New NFO files are written, then the old records are deleted and their files are moved to `media__deletedDirectory`. Metadata edits made while the re-encode runs are kept. If anything fails, the original media is left untouched.
* **Re-encoding an import file** - the new file is written to the temporary directory too. When it is done, it is moved into the import directory as `<name>-re-encoded.mp4` (e.g. `movie.mkv` becomes `movie-re-encoded.mp4`) and the original file is moved to `media__deletedDirectory` (with a timestamp added to its name if a file with that name was deleted before). The file cannot be imported while it is being re-encoded. If anything fails, the original file is left untouched.
* **Background job** - the re-encode runs in the background and the editor (or import page) polls its progress. It is stopped if it runs longer than `media__reencodeTtlMinutes`. Job status is kept in memory, which assumes a single instance of the service; a restart stops running re-encodes.
* **API**:
  * `POST /api/media/{id}/reencode` - start a re-encode (`202 Accepted` with the status). If one is already running for the media, its status is returned. `404` if the media does not exist; `406` for images, audio, and chapters.
  * `GET /api/media/{id}/reencode` - the status: `state` (`Running`, `Succeeded`, `Failed`), `progress` (0 to 1), `newMediaId` (once it succeeded), `error`, `startedOn`, `completedOn`, `expiresOn`. `404` if there is no re-encode for the media, or its status expired.
  * `POST /api/import/file/{name}/reencode` - start re-encoding a file in the import directory (`202 Accepted` with the status, which has `fileName` instead of `mediaId`). If one is already running for the file, its status is returned. `404` if the file is not in the import directory; `406` for images and audio; `409` if `<name>-re-encoded.mp4` already exists. While it runs, `POST /api/import/file/{name}` (import) returns `409`.
  * `GET /api/import/file/{name}/reencode` - the status, as above, with `newFileName` instead of `newMediaId` once it succeeded. `GET /api/import/files` also includes each file's status as `reencode` while it is kept.

## Switching servers (remote and local instances)

The app can send its API requests to a different MediaBrowser server than the one it was loaded from. For example, you can open the app from a remote instance at `https://media.example.com` and, when you are at home, switch to a local instance at `https://home.example.com` to stream over the local network.

* **Selecting a server** - the **About** page has an **API domain** dropdown. It lists *Current host* (the server the app was loaded from) and every origin in `cors__allowedOrigins` (from `GET /api/cors/origins`, which requires sign-in). Wildcard entries such as `https://*.example.com` are not listed because they do not name a single server.
* **How it works** - the selection is saved in the browser's local storage and handed to the service worker, which rewrites the app's `/api/...` requests (API calls, video and image streams, uploads and offline downloads) to the selected server. The app's static files still come from the current host. Without a selection, requests go to the current host. Opening an API URL directly (e.g. in a new tab) is not rewritten.
* **Logging out** clears the selection, so the next sign-in uses the current host again.
* **Requirements** - the service worker must be running (production build over HTTPS or `localhost`), and both servers must be configured to trust each other:
  * **Same parent domain** - both servers must be subdomains of the same parent domain (e.g. `media.example.com` and `home.example.com` under `example.com`), and both must set `cookies__domain` to that parent domain (`example.com`). The auth cookie is `SameSite=Strict`, so the browser only sends it to servers on the same site; servers on unrelated domains (e.g. `example.com` and `example.org`) will not receive it and requests will fail with `401`.
  * **Same scheme** - both servers must use HTTPS, or both HTTP. An app loaded over HTTPS cannot call an HTTP server (the browser blocks it as *mixed content*), and an HTTP app does not get a secure cookie that an HTTPS server requires (`cookies__secure`). In practice, give the local instance a certificate for its subdomain (e.g. via a local DNS entry and a Let's Encrypt DNS challenge) rather than using a bare IP address.
  * **Allowed origins** - each server's `cors__allowedOrigins` must list the other server's origin, including the scheme and any non-default port. The rewritten requests come from the origin the app was loaded from, so the selected server must allow it.
  * **Local network permission** - if the current host is public (e.g. behind Cloudflare) and the selected server resolves to a private LAN address, the browser treats the requests as *local network access* and needs your permission. The service worker cannot ask for it, so when you pick a server the page first calls its `GET /api/cors/origins`, which shows the browser's prompt. If that call fails, the selection is not changed and the About page shows the error: allow local network access for the site (in Chrome, the site settings icon in the address bar) and select the server again.
  * **Same JWT settings** - both servers must use the same `jwt__secretKey`, `jwt__issuer`, and `jwt__audience`, so a token issued by one is accepted by the other. The user's account must also exist on the selected server.

Example configuration for both instances:

```sh
-e cookies__domain=example.com \
-e cors__allowedOrigins=https://media.example.com,https://home.example.com \
-e jwt__secretKey=<the same long random secret on both servers>
```

# TODO - Features

* M3u playlist support.
## Progressive Web App and offline static files

The frontend is a Progressive Web App: it has a web app manifest (`/manifest.webmanifest`) and icons, so browsers offer to install it, and a service worker (`/sw.js`) that keeps the app's static files in the browser cache. Media is only cached when you download it for offline viewing (see below); other `/api` calls are never cached.

* **Static file manifest** - `npm run build` (in `src/MediaBrowser.Frontend`) writes `static-files.csv` to the web root after the Angular build. It has the columns `MD5` (hash of the file contents) and `Route` (the URL to download the file from) for every static file except `sw.js`, source maps and the CSV itself.
* **Cache by hash** - the service worker downloads the CSV and stores each file in Cache Storage once per MD5, with a reference count of the routes that point at it. The route → MD5 map, the reference counts and the CSV's `Last-Modified` are kept in IndexedDB (`mediabrowser-static-files`). When a file's reference count drops to zero it is purged from the cache.
* **Updates** - every page load (including a refresh) sends the service worker a message to check the CSV with `If-Modified-Since`. If it changed, new files are downloaded, unreferenced ones are purged, and the app shows a toast asking to refresh to load the new version. If a download fails nothing is saved and the next page load tries again.
* **Manual refresh** - installed PWAs (notably on iOS) have no browser refresh button. The **About** page (code-branch icon in the sidebar; under the account menu on mobile) shows the running version (`GET /api/version`) and has a **Refresh** button that asks the service worker to check for a new `sw.js`, download the CSV and every file it lists again (ignoring `If-Modified-Since`), and then reloads the page. If the refresh fails the error is shown and the page is not reloaded; without a service worker the button just reloads the page.
* **Development** - the service worker is only registered in production builds; `ng serve` does not use it.

### Offline downloads

Media can be downloaded to watch offline. The **Downloads** tab works without a connection; the other tabs (search, metadata, import) still need the server.

* **Download** - the download icon on a search result asks the service worker to fetch the media file and its thumbnail into Cache Storage (`mediabrowser-downloads`). The media file is stored in 8 MiB chunks, one cache entry each, so memory use stays flat however large the file is (a single large entry makes Safari buffer the whole file in memory). Progress shows on the card and in the Downloads tab. The full media record (title, description, cast, genres and the other NFO fields) is saved in IndexedDB (`mediabrowser-downloads`), marked pending until the download finishes.
* **Resume** - if the connection drops, the worker retries with a `Range` request from the last stored chunk. If the browser kills the worker (e.g. iOS suspending the app), the next page load or keep-alive ping restarts it and the download continues where it stopped. If the file changed on the server in the meantime (`If-Range`), the download starts over. If the download fails, nothing is kept.
* **Playback** - a downloaded item opens in the player at the usual `/player/:id` route. The service worker answers the media file and thumbnail URLs from the cache, including byte-range requests so seeking works. If `GET /api/media/{id}` fails because the device is offline, the worker returns the saved record instead.
* **Removal** - remove a download, or cancel one in progress, with the button on its card in the Downloads tab. **Logging out deletes every download.**
* **Limits** - downloads need the service worker, so they are not available in development (`ng serve`) or over plain HTTP other than `localhost`. The app asks the browser for persistent storage, but the browser can still limit how much it stores. Keep the app open while a large file downloads: browsers may stop a service worker that runs for a long time.
