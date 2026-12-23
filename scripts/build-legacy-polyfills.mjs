import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

const directory = join(process.cwd(), 'public', 'polyfills');
await mkdir(directory, { recursive: true });
await build({
  entryPoints: [join(process.cwd(), 'scripts', 'legacy-polyfills-entry.js')],
  outfile: join(directory, 'legacy.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2017',
  minify: true,
  legalComments: 'inline',
});
