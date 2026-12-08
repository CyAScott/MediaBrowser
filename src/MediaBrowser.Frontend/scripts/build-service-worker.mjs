// Bundles the service worker (src/service-worker) into a single classic script at `<out>/sw.js`.
import { build } from 'esbuild';
import { join, resolve } from 'node:path';

const outDir = resolve(process.argv[2] ?? '../MediaBrowser/wwwroot');

await build({
  entryPoints: ['src/service-worker/service-worker.ts'],
  outfile: join(outDir, 'sw.js'),
  bundle: true,
  format: 'iife',
  target: 'es2022',
  minify: true,
  tsconfig: 'tsconfig.sw.json',
  logLevel: 'info',
});
