import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(rootDir, 'dist');
const downloaderDist = join(distDir, 'downloader');
const extensionDist = join(distDir, 'extension');

await rm(distDir, { recursive: true, force: true });
await mkdir(downloaderDist, { recursive: true });

await build({
  entryPoints: [join(rootDir, 'downloader/src/index.js')],
  outfile: join(downloaderDist, 'youku-downloader.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: ['node18'],
  banner: {
    js: '#!/usr/bin/env node',
  },
  sourcemap: true,
});

await writeFile(
  join(downloaderDist, 'README.txt'),
  [
    'Youku downloader service',
    '',
    'Run:',
    '  node youku-downloader.js',
    '',
    'Optional:',
    '  set YOUKU_DOWNLOADER_OUTPUT_DIR=D:\\Videos\\youku',
    '  node youku-downloader.js --port 9210',
    '',
  ].join('\n'),
  'utf8',
);

await cp(join(rootDir, 'extension'), extensionDist, {
  recursive: true,
  filter: (src) => !src.includes('node_modules'),
});

console.log(`Built downloader bundle: ${join(downloaderDist, 'youku-downloader.js')}`);
console.log(`Copied extension: ${extensionDist}`);
