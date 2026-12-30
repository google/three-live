// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * Shared zero-dependency test helper for staging the split Web host module tree
 * (`src/host_functions/web.ts`, `src/host_functions/web/*.ts`, and `src/lib/*.mjs`)
 * into an isolated temporary directory as native ESM (Node 20/22/24), and for
 * reading concatenated host source text across `web`, `android`, and `ios`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_STUDIO_ROOT = path.resolve(__dirname, '..');

function stripHostTsSyntax(src) {
  return src
    .replace(/^import type\b[^\n]*;\s*$/gm, '')
    .replace(/^export type\b[^\n]*;\s*$/gm, '')
    .replace(/^\}\s*satisfies\s+HostFunctions;\s*$/m, '};')
    .replace(
      /(from\s+['"])(\.\.?\/[^'"]+)\.ts(['"])/g,
      '$1$2.mjs$3',
    );
}

/**
 * Inserts `preamble` immediately after the leading block of comments and
 * `import` declarations so ESM imports remain at the top level while every
 * staged host module receives lexically scoped test globals.
 */
function insertAfterImports(src, preamble) {
  if (!preamble) return src;
  const lines = src.split('\n');
  let i = 0;
  let inBlockComment = false;
  let inImport = false;
  let lastImportEnd = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      i += 1;
      continue;
    }
    if (inImport) {
      if (/from\s+['"][^'"]+['"]\s*;?\s*$/.test(trimmed)) {
        inImport = false;
        lastImportEnd = i + 1;
      }
      i += 1;
      continue;
    }
    if (trimmed === '' || trimmed.startsWith('//')) {
      i += 1;
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      i += 1;
      continue;
    }
    if (/^import\b/.test(trimmed)) {
      if (/;\s*$/.test(trimmed)) {
        lastImportEnd = i + 1;
      } else {
        inImport = true;
      }
      i += 1;
      continue;
    }
    break;
  }
  lines.splice(lastImportEnd, 0, preamble);
  return lines.join('\n');
}

function copyTree(srcDir, dstDir, transform) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, {recursive: true});
  for (const entry of fs.readdirSync(srcDir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    const srcPath = path.join(srcDir, entry.name);
    if (entry.isDirectory()) {
      copyTree(srcPath, path.join(dstDir, entry.name), transform);
    } else if (entry.isFile()) {
      transform(srcPath, dstDir, entry.name);
    }
  }
}

/**
 * Stages `src/lib/*.mjs`, `src/host_functions/web.ts`, and
 * `src/host_functions/web/*.ts` into a fresh temp directory as `.mjs` files so
 * each test harness gets an isolated ES module graph with zero npm packages.
 */
export function stageWebHostModule({
  studioRoot = DEFAULT_STUDIO_ROOT,
  prefix = 'studio-web-host-test-',
  modulePreamble = '',
  entrySuffix = '',
} = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const libSrc = path.join(studioRoot, 'src', 'lib');
  const libDst = path.join(tmpDir, 'lib');
  copyTree(libSrc, libDst, (srcPath, dstDir, name) => {
    if (name.endsWith('.mjs') || name.endsWith('.js')) {
      fs.copyFileSync(srcPath, path.join(dstDir, name));
    }
  });

  const hostSrc = path.join(studioRoot, 'src', 'host_functions');
  const hostDst = path.join(tmpDir, 'host_functions');
  fs.mkdirSync(hostDst, {recursive: true});

  const webSubSrc = path.join(hostSrc, 'web');
  const webSubDst = path.join(hostDst, 'web');
  copyTree(webSubSrc, webSubDst, (srcPath, dstDir, name) => {
    if (!/\.(?:ts|mjs|js)$/.test(name)) return;
    const raw = fs.readFileSync(srcPath, 'utf8');
    const converted = insertAfterImports(stripHostTsSyntax(raw), modulePreamble);
    const outName = name.endsWith('.ts') ? name.slice(0, -3) + '.mjs' : name;
    fs.writeFileSync(path.join(dstDir, outName), converted, 'utf8');
  });

  const entryRaw = fs.readFileSync(path.join(hostSrc, 'web.ts'), 'utf8');
  const entryConverted =
    insertAfterImports(stripHostTsSyntax(entryRaw), modulePreamble) +
    (entrySuffix ? '\n' + entrySuffix + '\n' : '');
  const entryPath = path.join(hostDst, 'web.mjs');
  fs.writeFileSync(entryPath, entryConverted, 'utf8');

  return {
    tmpDir,
    hostDir: hostDst,
    entryPath,
    cleanup() {
      fs.rmSync(tmpDir, {recursive: true, force: true});
    },
  };
}

/**
 * Concatenates the entry file and sorted companion-directory modules for a host
 * platform (`'web'`, `'android'`, or `'ios'`), mirroring `readStudioJsx()`.
 */
export function readHostSource(platform, studioRoot = DEFAULT_STUDIO_ROOT) {
  const spec = {
    web: {entry: 'web.ts', dir: 'web', ext: '.ts'},
    android: {entry: 'android.kt', dir: 'android', ext: '.kt'},
    ios: {entry: 'ios.swift', dir: 'ios', ext: '.swift'},
  }[platform];
  if (!spec) {
    throw new Error(`Unknown host platform: ${platform}`);
  }
  const hostRoot = path.join(studioRoot, 'src', 'host_functions');
  const parts = [`// --- ${spec.entry} ---\n${fs.readFileSync(path.join(hostRoot, spec.entry), 'utf8')}`];
  const subDir = path.join(hostRoot, spec.dir);
  if (fs.existsSync(subDir)) {
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && entry.name.endsWith(spec.ext)) {
          const rel = path.relative(hostRoot, full).replace(/\\/g, '/');
          parts.push(`// --- ${rel} ---\n${fs.readFileSync(full, 'utf8')}`);
        }
      }
    };
    walk(subDir);
  }
  return parts.join('\n');
}
