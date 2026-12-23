import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { transformSync } from '@babel/core';

// Next's Browserslist target does not transpile every third-party client chunk.
// Rewrite the emitted browser files so Safari 12 can parse dashboard dependencies.
const staticDirectory = join(process.cwd(), '.next', 'static');

async function javascriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return javascriptFiles(path);
    return entry.isFile() && entry.name.endsWith('.js') ? [path] : [];
  }));
  return nested.flat();
}

const files = await javascriptFiles(staticDirectory);
for (const path of files) {
  const source = await readFile(path, 'utf8');
  const result = transformSync(source, {
    babelrc: false,
    configFile: false,
    compact: true,
    comments: false,
    sourceMaps: false,
    presets: [['@babel/preset-env', { targets: { safari: '12' }, modules: false }]],
  });
  if (!result?.code) throw new Error(`Could not transpile ${path}`);
  await writeFile(path, result.code);
}

console.log(`Transpiled ${files.length} browser bundles for Safari 12.`);
