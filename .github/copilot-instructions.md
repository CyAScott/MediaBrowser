# MediaBrowser – Repository Instructions

MediaBrowser is a self-hosted media library: a **.NET 10 (ASP.NET Core) API** that also serves an **Angular 21 SPA**, shipped as a single **Docker image**.

## Repository layout

All source lives under `src/` (`src/MediaBrowser.slnx` is the solution).

| Path | Purpose |
| --- | --- |
| `src/MediaBrowser` | Web host / entry point (`Program.cs`, `Installer.cs`, `appsettings.json`). Serves the SPA from `wwwroot`. |
| `src/MediaBrowser.Common` | Domain code: controllers, EF Core entities, `MediaDbContext`, config classes, import/NFO/ffmpeg logic, users & JWT auth. |
| `src/Migrations/MediaBrowser.{Sqlite,MySql,Postgres,SqlServer}` | One EF Core migrations project + `schema.sql` per supported database. |
| `src/MediaBrowser.Tests` | NUnit + Shouldly integration/unit tests using `WebApplicationFactory`. |
| `src/MediaBrowser.Frontend` | Angular SPA. Builds into `src/MediaBrowser/wwwroot`. Has its own Angular rules in `src/MediaBrowser.Frontend/.github/copilot-instructions.md` – follow them for all frontend work. |
| `src/Dockerfile` | Multi-stage build (Node → .NET SDK → ASP.NET runtime with ffmpeg). |
| `.github/workflows` | `pull-requests.yml` (tests) and `docker-publish.yml` (multi-arch image push + GitVersion tag/release on `main`). |

## Backend (.NET 10)

- Target `net10.0` with `Nullable` and `ImplicitUsings` enabled. Shared usings live in each project's `Properties/GlobalUsing(s).cs` – add new common namespaces there instead of per file.
- Composition happens in "installer" classes (`Installer`, `MediaInstaller`, `ImportInstaller`, `UserInstaller`) with `ConfigureServices` / `ConfigureApp` / `OnStartup` static methods. Register new features the same way rather than adding code to `Program.cs`.
- Controllers use `[ApiController, Route("api/[controller]")]` and primary constructors for DI. Large controllers are split into `partial` files (e.g. `MediaController.Tags.cs`).
- **Authentication is required by default** (fallback policy). Mark public endpoints explicitly with `[AllowAnonymous]`. The JWT is read from a bearer header or a cookie (`JwtCookieMiddleware`).
- Validation failures return **HTTP 417** (`ValidationStatus417Filter`); keep that convention. Tag names (cast, directors, genres, producers, writers) must pass `ValidationTools.IsNameValid` (alphanumeric words separated by single spaces, max 50 chars).
- Configuration is bound from `appsettings.json` + environment variables (`section__key`, e.g. `db__type`). When adding a setting: add it to the config class, `appsettings.json`, the test factory if needed, and document it in the README **Config** section.
- Entities use data annotations for table/column names (snake_case), `Generator.Equals` (`[Equatable]`), and an `IEntityTypeConfiguration<T>` in the same file. POCOs are marked `[ExcludeFromCodeCoverage(Justification = "POCO")]`.
- Media files are stored by lowercase MD5 hash (`<hash>.<ext>`, `<hash>.jpg`, `<hash>.nfo`); tag thumbnails are `<Name>.jpg` in the matching tag directory. Metadata changes must also be written back to the NFO file.
- ffmpeg/ffprobe must be on the PATH for imports, thumbnails and tests.

### Database / migrations

Four providers are supported: `sqlite` (default), `mySql`, `postgres`, `sqlServer`. Any change to entities or `MediaDbContext` **must** include a migration and regenerated `schema.sql` for **all four** providers – use the commands in the README **Schema Updates** section. Never hand-edit generated migrations or snapshots.

### Tests

```sh
cd src
mkdir -p MediaBrowser/wwwroot && [ -f MediaBrowser/wwwroot/index.html ] || echo '<!DOCTYPE html><html lang="en"><body></body></html>' > MediaBrowser/wwwroot/index.html
dotnet test MediaBrowser.Tests/MediaBrowser.Tests.csproj
```

- Use NUnit `[Test(Description = ...)]` and Shouldly assertions with a message explaining the expectation.
- Spin up the app with `MediaBrowserWebApplicationFactory` (defaults to SQLite in a temp dir; pass a `DbType` to test other providers – they need `DB__MYSQLCONNECTIONSTRING`, `DB__POSTGRESCONNECTIONSTRING`, `DB__SQLSERVERCONNECTIONSTRING`).
- Call APIs through the typed test clients (`MediaClient`, `ImportClient`, `UsersClient`); extend them when adding endpoints.

## Frontend (Angular 21)

- Located in `src/MediaBrowser.Frontend`. Standalone components, lazy-loaded routes in `app.routes.ts`, guarded with `authGuard`.
- All HTTP calls go through `ApiService` (base URL `/api`) via feature services in `src/app/services` (exported from `services/index.ts`). Do not call `HttpClient` directly from components.
- Use signals, `input()`/`output()`, `inject()`, native control flow (`@if`, `@for`) and `OnPush` for new or touched code (see the frontend instruction file).
- Formatting: Prettier, `printWidth: 100`, single quotes.
- Commands (run in `src/MediaBrowser.Frontend`):
  - `npm ci` – install
  - `npm run build` – production build into `../MediaBrowser/wwwroot`
  - `npm test` / `npm run coverage` – Vitest unit tests (every component/service has a `*.spec.ts`; keep them updated)
  - `npm run e2e` – Playwright

## Docker deployment

The app is deployed **only as a Docker image**; keep `src/Dockerfile` working whenever you add projects or build steps.

- Build context is `src/`. Stages: `node:20-alpine` builds the SPA → `dotnet/sdk:10.0` restores and publishes `MediaBrowser.csproj` → `dotnet/aspnet:10.0` runtime with ffmpeg, running as non-root `appuser` on port **5050**.
- When adding a new `.csproj` referenced by `MediaBrowser`, add a matching `COPY …csproj` line before `dotnet restore` so layer caching keeps working.
- Version info is injected with build args `FULL_SEM_VER_ARG`, `ASSEMBLY_SEM_VER_ARG`, `ASSEMBLY_SEM_FILE_VER_ARG`, `INFORMATIONAL_VERSION_ARG` (GitVersion in CI).
- Images are built for `linux/amd64` and `linux/arm64`; avoid architecture-specific dependencies.
- Runtime data lives in mounted directories (`/media`, `/cast`, `/directors`, `/genres`, `/producers`, `/writers`, `/deleted`, optional import dir) and an external or file-based database. Never rely on the container filesystem for persistence.

Local build/run:

```sh
cd src
docker build -t mediabrowser:dev .
docker run -d -p 5050:5050 -e cookies__secure=false mediabrowser:dev
```

## General conventions

- Keep changes small and focused; update tests (backend and frontend) alongside code.
- Update `README.md` when behavior, configuration or features change.
- Commit messages use conventional prefixes (`feat:`, `fix:`, `refactor:`); versions are derived by GitVersion from `main`.
- Do not commit secrets; `jwt__secretKey` and initial credentials must be overridden in real deployments.
