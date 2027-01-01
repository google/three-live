#!/usr/bin/env node
// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0

import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(pkgDir, '../..');

const esbuildMod = await import(
  pathToFileURL(path.join(repoRoot, 'node_modules/esbuild/lib/main.js')).href
);
const tscJs = path.join(repoRoot, 'node_modules/typescript/bin/tsc');

fs.rmSync(path.join(pkgDir, 'dist'), {recursive: true, force: true});
fs.mkdirSync(path.join(pkgDir, 'dist'), {recursive: true});

await esbuildMod.build({
  entryPoints: [path.join(pkgDir, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  outfile: path.join(pkgDir, 'dist/index.mjs'),
});

await esbuildMod.build({
  entryPoints: [path.join(pkgDir, 'src/cli.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  outfile: path.join(pkgDir, 'dist/cli.mjs'),
});

if (process.platform !== 'win32') {
  fs.chmodSync(path.join(pkgDir, 'dist/cli.mjs'), 0o755);
}

execFileSync(process.execPath, [tscJs, '-p', path.join(pkgDir, 'tsconfig.json')], {
  stdio: 'inherit',
});
console.log('Built three-live-urdf -> robotics/converter/dist/{index.mjs,cli.mjs,*.d.ts}');
