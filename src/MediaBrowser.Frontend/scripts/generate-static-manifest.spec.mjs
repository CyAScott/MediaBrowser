import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateStaticManifest, MANIFEST_FILE, toCsv } from './generate-static-manifest.mjs';

const md5 = (text) => createHash('md5').update(text).digest('hex');

describe('generate-static-manifest', () => {
  let root;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'static-manifest-'));
    await mkdir(join(root, 'media'));
    await writeFile(join(root, 'index.html'), '<html></html>');
    await writeFile(join(root, 'main.js'), 'console.log(1);');
    await writeFile(join(root, 'main.js.map'), '{}');
    await writeFile(join(root, 'sw.js'), 'worker');
    await writeFile(join(root, 'media', 'my font.woff2'), 'font');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes MD5 and route for every static file, sorted by route', async () => {
    await generateStaticManifest(root);
    const csv = await readFile(join(root, MANIFEST_FILE), 'utf8');

    expect(csv).toBe(
      [
        'MD5,Route',
        `${md5('<html></html>')},/index.html`,
        `${md5('console.log(1);')},/main.js`,
        `${md5('font')},/media/my%20font.woff2`,
        '',
      ].join('\n'),
    );
  });

  it('excludes the service worker, source maps and the manifest itself', async () => {
    await writeFile(join(root, MANIFEST_FILE), 'stale');
    const entries = await generateStaticManifest(root);
    const routes = entries.map((e) => e.route);

    expect(routes).not.toContain('/sw.js');
    expect(routes).not.toContain('/main.js.map');
    expect(routes).not.toContain(`/${MANIFEST_FILE}`);
  });

  it('quotes fields that contain CSV special characters', () => {
    expect(toCsv([{ md5: 'abc', route: '/a,"b"' }])).toBe('MD5,Route\nabc,"/a,""b"""\n');
  });
});
