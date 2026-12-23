#!/usr/bin/env node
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
 * @fileoverview Informational size report for the lean `three-live-viewer`
 * IIFE bundle: builds `three-live/src/viewer.ts` with esbuild (minify only,
 * no terser / private-mangle post-pass, so gzip runs ~5% above the shipped
 * `dist/three-live-viewer.min.js`) and prints per-module minified bytes from
 * the metafile, optionally diffed against a saved baseline.
 *
 * Usage:
 *   node scripts/viewer-size-report.mjs [--top=N] [--json=out.json]
 *       [--baseline=baseline.json] [--markdown]
 *
 * `--json` saves `{raw, gz, modules}` for a later `--baseline` diff.
 * `--markdown` emits a GitHub-flavored table (appended to
 * `$GITHUB_STEP_SUMMARY` when that variable is set). Never exits non-zero on
 * size changes; it exists to make viewer growth visible in CI, while the hard
 * budgets stay in `scripts/build.js` and `three-live/tests/viewer_slim_*`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TL = path.join(ROOT, 'three-live');
const require = createRequire(import.meta.url);

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);
const TOP = Math.max(1, Number(args.top) || 25);

function kb(n) {
  return (n / 1024).toFixed(2);
}

/** Generated KTX2Loader copy without the zstd WASM decoder (mirrors build.js). */
function ktx2NoZstd(examplesDir) {
  const loadersDir = path.join(examplesDir, 'jsm/loaders');
  const src = path.join(loadersDir, 'KTX2Loader.js');
  const stub = path.join(TL, 'src/zstd-stub.ts');
  if (!fs.existsSync(src) || !fs.existsSync(stub)) return null;
  const code = fs
    .readFileSync(src, 'utf8')
    .replace(/from\s*(['"])\.\.\/libs\/zstddec\.module\.js\1/, `from ${JSON.stringify(stub)}`)
    .replace(/from\s*(['"])(\.\.?\/[^'"]+)\1/g, (_, _q, rel) =>
      `from ${JSON.stringify(path.join(loadersDir, rel))}`,
    );
  const out = path.join(os.tmpdir(), `three-live-size-report-ktx2-${process.pid}.js`);
  fs.writeFileSync(out, code);
  return out;
}

function measure() {
  let esbuild;
  try {
    esbuild = require('esbuild');
  } catch {
    return null;
  }
  const threePkg = path.join(ROOT, 'node_modules/three');
  if (!fs.existsSync(path.join(threePkg, 'build/three.module.js'))) return null;
  const examples = path.join(threePkg, 'examples');
  const alias = {
    'three': path.join(TL, 'src/three-web.ts'),
    'three-module-entry': path.join(threePkg, 'build/three.module.js'),
    'three/src': path.join(threePkg, 'src'),
    'three/examples': examples,
  };
  const ktx2 = ktx2NoZstd(examples);
  if (ktx2) alias['three/examples/jsm/loaders/KTX2Loader.js'] = ktx2;
  const define = {
    IS_DEV: 'false',
    ENABLE_NATIVE_HOOKS: 'false',
    ENABLE_SERVER_EXTRACT: 'false',
    SECURITY_3D_EXECUTION_CEILING_MS: '250',
    SECURITY_3D_INTERRUPT_CHECK_OPCODES: '100000',
    SECURITY_3D_MAX_HEAP_BYTES: '16777216',
    SECURITY_3D_MAX_VERTICES: '100000',
    SECURITY_3D_MAX_MESHES: '1000',
    SECURITY_3D_MAX_INDICES: '300000',
    SECURITY_3D_MAX_TEXTURES: '16',
    SECURITY_3D_MAX_TEXTURE_DIMENSION: '2048',
    SECURITY_3D_SANDBOX_TIMEOUT_MS: '3000',
    SECURITY_3D_MAX_SCRIPT_BYTES: '1048576',
    SECURITY_3D_MAX_CONCURRENT_TASKS: '32',
    THREE_LIVE_DEFAULT_DECODER_LOCATIONS: 'true',
    THREE_LIVE_LAZY_KTX2: 'false',
    THREE_LIVE_WEBGPU: 'false',
  };
  try {
    const res = esbuild.buildSync({
      entryPoints: [path.join(TL, 'src/viewer.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'ThreeLiveViewer',
      minify: true,
      target: 'es2020',
      define,
      alias,
      legalComments: 'none',
      write: false,
      metafile: true,
      outfile: path.join(os.tmpdir(), 'three-live-size-report.js'),
      logLevel: 'silent',
    });
    const code = res.outputFiles.find((f) => f.path.endsWith('.js')).contents;
    const inputs = res.metafile.outputs[Object.keys(res.metafile.outputs).find((k) => k.endsWith('.js'))].inputs;
    const modules = {};
    for (const [k, v] of Object.entries(inputs)) {
      const p = k.replace(/\\/g, '/');
      const key = /three-live-size-report-ktx2-/.test(p)
        ? 'three/examples/jsm/loaders/KTX2Loader.js (no zstd)'
        : p.includes('node_modules/three/')
        ? 'three/' + p.split('node_modules/three/')[1]
        : p.includes('three-live/src/')
          ? 'src/' + p.split('three-live/src/')[1]
          : path.basename(p);
      modules[key] = (modules[key] || 0) + v.bytesInOutput;
    }
    return {raw: code.length, gz: zlib.gzipSync(code, {level: 9}).length, modules};
  } finally {
    if (ktx2) fs.rmSync(ktx2, {force: true});
  }
}

function main() {
  const cur = measure();
  if (!cur) {
    console.log('viewer-size-report: esbuild unavailable; skipping.');
    return;
  }
  if (typeof args.json === 'string') fs.writeFileSync(args.json, JSON.stringify(cur, null, 1));
  let base = null;
  if (typeof args.baseline === 'string' && fs.existsSync(args.baseline)) {
    try {
      base = JSON.parse(fs.readFileSync(args.baseline, 'utf8'));
    } catch {
      base = null;
    }
  }
  const md = Boolean(args.markdown);
  const lines = [];
  const delta = (a, b) => (b === undefined ? '' : `${a - b >= 0 ? '+' : ''}${a - b}`);
  if (md) {
    lines.push('### three-live-viewer size report (esbuild minify, pre-terser)', '');
    lines.push(
      `Approx gzip **${kb(cur.gz)} KB** (raw ${kb(cur.raw)} KB)` +
        (base ? ` · Δ gz ${delta(cur.gz, base.gz)} B vs baseline` : '') +
        ' · real dist runs ~5% smaller (terser + private mangling).',
      '',
    );
    lines.push(`| Module | Minified bytes |${base ? ' Δ |' : ''}`);
    lines.push(`| --- | ---: |${base ? ' ---: |' : ''}`);
  } else {
    lines.push(
      `three-live-viewer (esbuild minify, pre-terser): raw ${kb(cur.raw)} KB, approx gz ${kb(cur.gz)} KB` +
        (base ? ` (Δ gz ${delta(cur.gz, base.gz)} B)` : ''),
    );
  }
  const rows = Object.entries(cur.modules).sort((a, b) => b[1] - a[1]).slice(0, TOP);
  for (const [name, bytes] of rows) {
    const d = base ? delta(bytes, base.modules?.[name] ?? 0) : '';
    lines.push(md ? `| \`${name}\` | ${bytes} |${base ? ` ${d} |` : ''}` : `${String(bytes).padStart(9)}  ${name}${d ? `  (${d})` : ''}`);
  }
  if (base) {
    const added = Object.keys(cur.modules).filter((k) => !(k in (base.modules ?? {})));
    const removed = Object.keys(base.modules ?? {}).filter((k) => !(k in cur.modules));
    if (md && (added.length || removed.length)) lines.push('');
    if (added.length) lines.push(`New modules: ${added.join(', ')}`);
    if (removed.length) lines.push(`Removed modules: ${removed.join(', ')}`);
  }
  const text = lines.join('\n') + '\n';
  process.stdout.write(text);
  if (md && process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    } catch {
      // Informational only.
    }
  }
}

try {
  main();
} catch (e) {
  console.log(`viewer-size-report: skipped (${e && e.message ? e.message : e})`);
}
