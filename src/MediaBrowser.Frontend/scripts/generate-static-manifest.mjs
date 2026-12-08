// Generates `static-files.csv` in the build output directory. Every row maps the MD5 hash of a
// static file's contents to the route it is downloaded from. The service worker reads this file
// to decide which files to cache (see src/service-worker).
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_FILE = 'static-files.csv';
export const SERVICE_WORKER_FILE = 'sw.js';

/** Files the service worker must never cache: the manifest itself and the worker script. */
const EXCLUDED_FILES = new Set([MANIFEST_FILE, SERVICE_WORKER_FILE]);
const EXCLUDED_EXTENSIONS = ['.map'];

function isExcluded(route) {
  const name = route.slice(1);
  return EXCLUDED_FILES.has(name) || EXCLUDED_EXTENSIONS.some((ext) => name.endsWith(ext));
}

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(path);
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

/** Builds the URL route for a file relative to the web root, e.g. `/media/font.woff2`. */
export function toRoute(root, file) {
  return '/' + relative(root, file).split(sep).map(encodeURIComponent).join('/');
}

/** Hashes every static file under `root` and returns the entries sorted by route. */
export async function collectStaticFiles(root) {
  const entries = [];
  for await (const file of walk(root)) {
    const route = toRoute(root, file);
    if (isExcluded(route)) {
      continue;
    }
    const md5 = createHash('md5')
      .update(await readFile(file))
      .digest('hex');
    entries.push({ md5, route });
  }
  return entries.sort((a, b) => (a.route < b.route ? -1 : a.route > b.route ? 1 : 0));
}

function csvField(value) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function toCsv(entries) {
  const lines = ['MD5,Route', ...entries.map((e) => `${csvField(e.md5)},${csvField(e.route)}`)];
  return lines.join('\n') + '\n';
}

export async function generateStaticManifest(root) {
  const entries = await collectStaticFiles(root);
  await writeFile(join(root, MANIFEST_FILE), toCsv(entries));
  return entries;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? '../MediaBrowser/wwwroot');
  const entries = await generateStaticManifest(root);
  console.log(`Wrote ${entries.length} entries to ${join(root, MANIFEST_FILE)}`);
}
