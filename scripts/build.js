#!/usr/bin/env node
/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const THREE_LIVE_DIR = path.join(ROOT_DIR, 'three-live');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

let esbuild;
try {
  esbuild = require('esbuild');
} catch (e) {
  // esbuild not available as node module, fallback to binary
}

function resolveEsbuildBinary() {
  if (process.env.ESBUILD_BINARY && fs.existsSync(process.env.ESBUILD_BINARY)) {
    return process.env.ESBUILD_BINARY;
  }
  return 'esbuild';
}
const ESBUILD_BIN = resolveEsbuildBinary();

const FULL_LICENSE_BANNER = `/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */`;

const SPDX_SHORT_BANNER = [
  '/**',
  ' * @license',
  ' * Copyright 2026 Google LLC',
  ' * SPDX-License-' + 'Identifier: Apache-2.0',
  ' */',
].join('\n');

const PROCEDURAL_PRESET_ALGO_TAG = (() => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(THREE_LIVE_DIR, 'package.json'), 'utf8'),
  );
  const src = fs.readFileSync(
    path.join(THREE_LIVE_DIR, 'src/plugins/procedural.ts'),
  );
  return crypto
    .createHash('sha256')
    .update(String(pkg.version || ''))
    .update('\0')
    .update(src)
    .digest('hex')
    .slice(0, 8);
})();

const DEFAULT_DEFINES = {
  'IS_DEV': 'false',
  'ENABLE_NATIVE_HOOKS': 'false',
  'ENABLE_SERVER_EXTRACT': 'false',
  'ENABLE_SANDBOX_HOST': 'true',
  'PROCEDURAL_PRESET_ALGO_TAG': JSON.stringify(PROCEDURAL_PRESET_ALGO_TAG),
  'SECURITY_3D_EXECUTION_CEILING_MS': '250',
  'SECURITY_3D_INTERRUPT_CHECK_OPCODES': '100000',
  'SECURITY_3D_MAX_HEAP_BYTES': '16777216',
  'SECURITY_3D_MAX_VERTICES': '100000',
  'SECURITY_3D_MAX_MESHES': '1000',
  'SECURITY_3D_MAX_INDICES': '300000',
  'SECURITY_3D_MAX_TEXTURES': '16',
  'SECURITY_3D_MAX_TEXTURE_DIMENSION': '2048',
  'SECURITY_3D_SANDBOX_TIMEOUT_MS': '3000',
  'SECURITY_3D_MAX_SCRIPT_BYTES': '1048576',
  'SECURITY_3D_MAX_CONCURRENT_TASKS': '32',
  // `<model-viewer>`-matching CDN decoder defaults (gstatic Draco / Basis,
  // jsDelivr Lottie). Builds that must never contact a third-party CDN run
  // with THREE_LIVE_DEFAULT_DECODER_LOCATIONS=false to compile them out.
  'THREE_LIVE_DEFAULT_DECODER_LOCATIONS':
    process.env.THREE_LIVE_DEFAULT_DECODER_LOCATIONS === 'false' ? 'false' : 'true',
};

/**
 * Writes a copy of `KTX2Loader.js` that imports `src/zstd-stub.ts` instead of
 * the ~17 KB gzip `zstddec` WASM decoder, which is only used for raw
 * (non-Basis) vkFormat textures, and returns its path (cached per build).
 *
 * `esbuild.buildSync` cannot run plugins, so the rewrite is a generated file.
 * It lives in `node_modules/.cache/three-live/` (never under the published
 * `dist/`), and the build fails if the zstddec import was not replaced.
 */
let ktx2LoaderNoZstdPath = null;
function getKtx2LoaderNoZstd(threeExamplesDir) {
  if (ktx2LoaderNoZstdPath) return ktx2LoaderNoZstdPath;
  const loadersDir = path.join(threeExamplesDir, 'jsm/loaders');
  const src = path.join(loadersDir, 'KTX2Loader.js');
  if (!fs.existsSync(src)) return null;
  const stub = path.join(THREE_LIVE_DIR, 'src/zstd-stub.ts');
  const original = fs.readFileSync(src, 'utf8');
  const zstdImport = /from\s*(['"])\.\.\/libs\/zstddec\.module\.js\1/;
  if (!zstdImport.test(original)) {
    throw new Error(
        'KTX2Loader.js no longer imports ../libs/zstddec.module.js; update ' +
        'getKtx2LoaderNoZstd() in scripts/build.js so zstd stays stubbed.');
  }
  const code = original.replace(zstdImport, `from ${JSON.stringify(stub)}`)
      .replace(/from\s*(['"])(\.\.?\/[^'"]+)\1/g, (_, _q, rel) =>
        `from ${JSON.stringify(path.join(loadersDir, rel))}`);
  const outDir = path.join(ROOT_DIR, 'node_modules/.cache/three-live');
  fs.mkdirSync(outDir, {recursive: true});
  const key = require('crypto').createHash('sha1').update(stub).digest('hex').slice(0, 8);
  ktx2LoaderNoZstdPath = path.join(outDir, `KTX2Loader.no-zstd.${key}.js`);
  fs.writeFileSync(ktx2LoaderNoZstdPath, code);
  return ktx2LoaderNoZstdPath;
}

/**
 * Post-esbuild minification pass for `minify: true` outputs, run on a
 * worker_threads pool (`scripts/post-minify-worker.js`) in parallel with the
 * remaining esbuild builds:
 *   1. Compacts three-live's inline GLSL (`scripts/glsl-minify.js`).
 *   2. Re-minifies with terser (safe options: `compress.passes: 2`, `mangle`,
 *      no `unsafe*`), which saves ~9 KB gz on `three-live-viewer.min.js`
 *      over esbuild alone.
 * Each step is skipped (with a warning) when its tool (`terser` /
 * `typescript`) cannot be resolved, so builds never break without them.
 * Debug switches: THREE_LIVE_NO_TERSER=1, THREE_LIVE_NO_GLSL_MINIFY=1,
 * THREE_LIVE_POST_MINIFY_JOBS=<n>.
 * Targets passed with `postMinify: false` (bundles embedded in the Rust
 * compiler's Boa engine) are left exactly as esbuild emits them.
 */
const postMinify = {
  pool: null,
  pending: [],
  startedAt: 0,
  nextJobId: 1,
  // Set once terser has re-minified the bundles (selects size budgets).
  terserApplied: false,
  // Set when AST-verified private property mangling ran (selects size budgets).
  privatesMangled: false,
};

let privateManglePlan = undefined;
let privateMangleCacheFile = undefined;
function getPrivateManglePlan() {
  if (privateManglePlan !== undefined) return privateManglePlan;
  if (process.env.THREE_LIVE_NO_MANGLE_PRIVATES === '1') {
    privateManglePlan = null;
    return null;
  }
  const {collectPrivateManglePlan} = require('./mangle-privates');
  const plan = collectPrivateManglePlan(ROOT_DIR);
  if (!plan) {
    console.warn(
        'WARNING: `typescript` or `three` symbols not found; skipping ' +
        'AST-verified private property mangling.');
    privateManglePlan = null;
    return null;
  }
  privateManglePlan = plan;
  console.log(
      `--> Private property mangling: ${plan.stats.allowed} allowlisted ` +
      `(${plan.stats.excluded} excluded, ${(plan.stats.elapsedMs / 1000).toFixed(1)} s)`);
  return privateManglePlan;
}

function cleanupMangleCacheFile() {
  if (privateMangleCacheFile) {
    try { fs.unlinkSync(privateMangleCacheFile); } catch (e) {}
    privateMangleCacheFile = undefined;
  }
}

function failPostMinifyEntry(entry, error) {
  entry.dead = true;
  for (const {file, resolve} of entry.callbacks.values()) {
    resolve({ok: false, file, error});
  }
  entry.callbacks.clear();
}

async function abortPostMinify() {
  cleanupMangleCacheFile();
  const pool = postMinify.pool;
  postMinify.pool = null;
  postMinify.pending = [];
  if (!pool) return;
  await Promise.allSettled(pool.workers.map((w) => w.worker.terminate()));
}

function initPostMinify() {
  if (postMinify.pool !== null) return postMinify.pool;
  postMinify.pool = false;
  let terserPath = null;
  if (process.env.THREE_LIVE_NO_TERSER !== '1') {
    try {
      terserPath = require.resolve('terser', {paths: [ROOT_DIR]});
    } catch (e) {
      console.warn('WARNING: `terser` not found; skipping the terser post-minify pass ' +
          '(run `npm install` for smaller bundles).');
    }
  }
  let glslPairs = [];
  if (process.env.THREE_LIVE_NO_GLSL_MINIFY !== '1') {
    const pairs = require('./glsl-minify').collectGlslTemplates(
        path.join(THREE_LIVE_DIR, 'src'), ROOT_DIR);
    if (pairs === null) {
      console.warn('WARNING: `typescript` not found; skipping inline GLSL compaction.');
    } else {
      glslPairs = pairs;
    }
  }
  if (!terserPath && glslPairs.length === 0) return false;
  let Worker;
  try {
    ({Worker} = require('worker_threads'));
  } catch (e) {
    console.warn('WARNING: worker_threads unavailable; skipping post-minify pass.');
    return false;
  }
  const os = require('os');
  const cpus = typeof os.availableParallelism === 'function' ?
      os.availableParallelism() : os.cpus().length;
  const jobs = Math.max(1,
      parseInt(process.env.THREE_LIVE_POST_MINIFY_JOBS, 10) || Math.min(cpus, 8));
  const workerFile = path.join(__dirname, 'post-minify-worker.js');
  const workers = [];
  for (let i = 0; i < jobs; i++) {
    const worker = new Worker(workerFile, {workerData: {terserPath, glslPairs}});
    const entry = {worker, load: 0, dead: false, callbacks: new Map()};
    worker.on('message', (msg) => {
      const pending = entry.callbacks.get(msg.id);
      entry.callbacks.delete(msg.id);
      if (pending) pending.resolve(msg);
    });
    worker.on('error', (err) => {
      failPostMinifyEntry(entry, String(err && err.stack || err));
    });
    worker.on('exit', (code) => {
      if (code !== 0 || entry.callbacks.size > 0) {
        failPostMinifyEntry(entry, `post-minify worker exited unexpectedly (code ${code})`);
      } else {
        entry.dead = true;
      }
    });
    workers.push(entry);
  }
  postMinify.pool = {workers, terser: Boolean(terserPath), glsl: glslPairs.length > 0};
  postMinify.startedAt = Date.now();
  return postMinify.pool;
}

function schedulePostMinify(options) {
  const pool = initPostMinify();
  if (!pool) return;
  const file = path.resolve(options.outfile);
  const size = fs.statSync(file).size;
  const alive = pool.workers.filter((w) => !w.dead);
  if (alive.length === 0) {
    postMinify.pending.push(
        Promise.resolve({ok: false, file, error: 'post-minify worker pool crashed'}));
    return;
  }
  // Jobs are handed out eagerly (least-loaded worker by bytes) so workers keep
  // going while the main thread is blocked in esbuild.buildSync.
  const entry = alive.reduce((a, b) => (b.load < a.load ? b : a));
  entry.load += size;
  const id = postMinify.nextJobId++;
  const banner = options.banner && options.banner.js ? options.banner.js : '';
  const leadingComment = /^\/\*[\s\S]*?\*\//.exec(banner);
  postMinify.pending.push(new Promise((resolve) => {
    entry.callbacks.set(id, {file, resolve});
    entry.worker.postMessage({
      id,
      file,
      format: options.format || 'iife',
      preamble: leadingComment ? leadingComment[0] : '',
      terser: pool.terser,
    });
  }));
}

/** Waits for all scheduled post-minify jobs; must run before dist/ copies. */
async function flushPostMinify() {
  cleanupMangleCacheFile();
  const pool = postMinify.pool;
  if (!pool) return;
  const pending = postMinify.pending;
  postMinify.pending = [];
  postMinify.pool = null;
  let results;
  try {
    results = await Promise.all(pending);
  } finally {
    await Promise.allSettled(pool.workers.map((w) => w.worker.terminate()));
  }
  const failures = results.filter((r) => !r.ok);
  if (failures.length > 0) {
    for (const f of failures) console.error(`post-minify failed for ${f.file}:\n${f.error}`);
    throw new Error(`post-minify pass failed for ${failures.length} file(s)`);
  }
  postMinify.terserApplied = pool.terser;
  const before = results.reduce((a, r) => a + r.before, 0);
  const after = results.reduce((a, r) => a + r.after, 0);
  const passes = [pool.terser && 'terser', pool.glsl && 'GLSL'].filter(Boolean).join(' + ');
  console.log(`--> Post-minify (${passes}): ` +
      `${results.length} files, ${(before / 1024).toFixed(0)} -> ${(after / 1024).toFixed(0)} KB raw ` +
      `(${pool.workers.length} workers, ${((Date.now() - postMinify.startedAt) / 1000).toFixed(1)} s)`);
}

function buildTarget(options) {
  const runPostMinify = options.minify && options.postMinify !== false;
  delete options.postMinify;
  const outDir = path.dirname(options.outfile);
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const entryPath = options.entryPoints && options.entryPoints[0] ? String(options.entryPoints[0]) : '';
  const threePkgDir = path.join(ROOT_DIR, 'node_modules/three');
  const threeHeadlessPath = path.join(THREE_LIVE_DIR, 'src/three-headless.ts');
  const threeFullPath = path.join(THREE_LIVE_DIR, 'src/three-full.ts');
  const threeWebPath = path.join(THREE_LIVE_DIR, 'src/three-web.ts');
  const threeWebgpuPath = path.join(THREE_LIVE_DIR, 'src/three-webgpu.ts');
  const threeModuleEntry = path.join(threePkgDir, 'build/three.module.js');
  const threeWebgpuEntry = path.join(threePkgDir, 'build/three.webgpu.js');
  const threeTslEntry = path.join(threePkgDir, 'build/three.tsl.js');
  const threeSrcDir = process.env.THREE_SRC_DIR
    ? path.resolve(process.env.THREE_SRC_DIR)
    : path.join(threePkgDir, 'src');
  const threeExamplesDir = path.join(threePkgDir, 'examples');
  const isHeadlessOnly =
    /compiler-bundle\.ts$|three-author\.ts$|three-convert\.ts$|three-convert-bundle\.ts$|three-headless\.ts$|three-sandbox-wrappers\.ts$|three-diagnostics\.ts$|three_headless_compat_test\.ts$|\/kit-/.test(entryPath);
  const isWebGPUEntry =
    /(?:webgpu-viewer|full-webgpu)\.ts$|three_webgpu_.*_test\.ts$/.test(entryPath) &&
    !process.env.THREE_SRC_DIR &&
    fs.existsSync(threeWebgpuEntry);
  const keepsThreeExternal =
    Array.isArray(options.external) && options.external.includes('three');
  options.define = {
    ...DEFAULT_DEFINES,
    // Viewer bundles that keep `three` external import the default
    // KTX2Loader lazily instead of bundling it.
    'THREE_LIVE_LAZY_KTX2': keepsThreeExternal ? 'true' : 'false',
    // Bundles that install the KHR_animation_pointer / MOZ_lightmap hosts at
    // init compile out ThreeJsView's late plugin re-hydration paths.
    'THREE_LIVE_BUNDLED_HOSTS':
        /[\\/]src[\\/](?:index|full|full-webgpu|webgpu-viewer|three-view-entry)\.ts$/.test(
            entryPath) ? 'true' : 'false',
    // Compile out WebGPU-only branches in WebGL2-only bundles (keep enabled in
    // WebGPU entries and unit tests that mock `isWebGPURenderer`).
    'THREE_LIVE_WEBGPU':
        isWebGPUEntry || /_test\.ts$/.test(entryPath) ? 'true' : 'false',
    ...(options.format !== 'esm'
      ? {'import.meta.url': '"https://three-live.local/"'}
      : {}),
    ...(options.define || {}),
  };
  const useOfficialWebModule =
    !isHeadlessOnly && !isWebGPUEntry && !process.env.THREE_SRC_DIR && fs.existsSync(threeModuleEntry);
  const externalizesThree =
    Array.isArray(options.external) && options.external.includes('three');
  if (!externalizesThree && fs.existsSync(threeSrcDir)) {
    const legacySourceFile = path.join(threeSrcDir, 'textures/Source.js');
    const textureSourceFile = path.join(threeSrcDir, 'textures/TextureSource.js');
    options.alias = {
      'three': isHeadlessOnly
        ? threeHeadlessPath
        : isWebGPUEntry
          ? threeWebgpuPath
          : useOfficialWebModule
            ? threeWebPath
            : threeFullPath,
      ...(isWebGPUEntry
        ? {
            'three-webgpu-entry': threeWebgpuEntry,
            'three/webgpu': threeWebgpuEntry,
            ...(fs.existsSync(threeTslEntry) ? {'three/tsl': threeTslEntry} : {}),
          }
        : {}),
      ...(useOfficialWebModule ? {'three-module-entry': threeModuleEntry} : {}),
      ...(!fs.existsSync(legacySourceFile) && fs.existsSync(textureSourceFile)
        ? {'three/src/textures/Source.js': textureSourceFile}
        : {}),
      'three/src': threeSrcDir,
      ...(fs.existsSync(threeExamplesDir)
        ? {'three/examples': threeExamplesDir}
        : {}),
      ...(getKtx2LoaderNoZstd(threeExamplesDir)
        ? {'three/examples/jsm/loaders/KTX2Loader.js': getKtx2LoaderNoZstd(threeExamplesDir)}
        : {}),
      ...(options.alias || {}),
    };
  }

  if (!options.banner) {
    options.banner = {js: FULL_LICENSE_BANNER};
  }
  const legalComments = 'none';
  options.legalComments = legalComments;

  const manglePlan = runPostMinify ? getPrivateManglePlan() : null;

  if (esbuild) {
    if (manglePlan) postMinify.privatesMangled = true;
    const buildOpts = manglePlan
      ? {
          ...options,
          mangleProps: manglePlan.mangleProps,
          reserveProps: manglePlan.reserveProps,
          mangleCache: {...manglePlan.mangleCache},
        }
      : options;
    esbuild.buildSync(buildOpts);
  } else {
    const args = [options.entryPoints[0]];
    if (options.bundle) args.push('--bundle', '--tree-shaking=true');
    if (options.format) args.push(`--format=${options.format}`);
    if (options.globalName) args.push(`--global-name=${options.globalName}`);
    if (options.minify) args.push('--minify');
    if (manglePlan) {
      if (privateMangleCacheFile === undefined) {
        privateMangleCacheFile =
            require('./mangle-privates').writeMangleCacheFile(ROOT_DIR, manglePlan);
      }
      if (privateMangleCacheFile) {
        postMinify.privatesMangled = true;
        args.push(`--mangle-props=${manglePlan.manglePropsSource}`);
        args.push('--reserve-props=^__');
        args.push(`--mangle-cache=${privateMangleCacheFile}`);
      }
    }
    if (options.target) args.push(`--target=${options.target}`);
    if (options.platform) args.push(`--platform=${options.platform}`);
    if (Array.isArray(options.external)) {
      for (const ext of options.external) args.push(`--external:${ext}`);
    }
    if (options.outfile) args.push(`--outfile=${options.outfile}`);
    args.push(`--legal-comments=${legalComments}`);
    if (options.banner && options.banner.js) {
      args.push(`--banner:js=${options.banner.js}`);
    }
    if (options.footer && options.footer.js) {
      args.push(`--footer:js=${options.footer.js}`);
    }
    if (options.alias) {
      for (const [k, v] of Object.entries(options.alias)) {
        args.push(`--alias:${k}=${v}`);
      }
    }
    if (options.define) {
      for (const [k, v] of Object.entries(options.define)) {
        args.push(`--define:${k}=${v}`);
      }
    }
    execFileSync(ESBUILD_BIN, args, { stdio: 'inherit' });
  }
  if (runPostMinify) schedulePostMinify(options);
}

/**
 * Emits real declarations for the standalone `three-live/sandbox` and
 * `three-live/r3f` entry points (their closure is small and type-clean), so
 * Three.js / R3F users get accurate types. Falls back to the shared root
 * declarations if `tsc` is unavailable.
 */
function writeSandboxDeclarations(tlDist, fallbackDts) {
  const typesDir = path.join(tlDist, 'types-sandbox');
  try {
    const tsc = require.resolve('typescript/bin/tsc', {paths: [ROOT_DIR]});
    execFileSync(process.execPath, [
      tsc,
      path.join(THREE_LIVE_DIR, 'src/sandbox.ts'),
      path.join(THREE_LIVE_DIR, 'src/r3f.ts'),
      path.join(THREE_LIVE_DIR, 'src/sandbox-edits.ts'),
      path.join(THREE_LIVE_DIR, 'src/sandbox-ai.ts'),
      '--declaration', '--emitDeclarationOnly', '--skipLibCheck',
      '--target', 'es2020', '--module', 'esnext',
      '--moduleResolution', 'bundler', '--lib', 'es2022,dom',
      '--outDir', typesDir,
    ], {stdio: 'pipe'});
  } catch (e) {
    // tsc exits non-zero on unrelated type errors but still emits.
  }
  for (const [name, mod] of [
    ['three-live-sandbox.d.ts', 'sandbox'],
    ['three-live-r3f.d.ts', 'r3f'],
    ['three-live-sandbox-edits.d.ts', 'sandbox-edits'],
    ['three-live-sandbox-ai.d.ts', 'sandbox-ai'],
  ]) {
    const emitted = path.join(typesDir, `${mod}.d.ts`);
    fs.writeFileSync(
        path.join(tlDist, name),
        fs.existsSync(emitted) ? `export * from './types-sandbox/${mod}';\n` :
                                 fallbackDts);
  }
}

async function buildThreeLive() {
  console.log('--> Building three-live...');
  const tlDist = path.join(THREE_LIVE_DIR, 'dist');

  // 1. three-live standard (ESM, CJS, IIFE min)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/index.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-live.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/index.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-live.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/index.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLive',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-live.min.js'),
  });

  // 2. ThreeView / ThreeJsView (ESM & CJS)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-view-entry.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-view.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-view-entry.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-view.cjs'),
  });

  // 3. ThreeAuthor (ESM & CJS)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-author.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-author.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-author.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-author.cjs'),
  });

  // 4. ThreeXR (ESM & CJS)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-xr.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-xr.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-xr.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-xr.cjs'),
  });

  // 5. ThreeConvert (ESM & CJS) — full converter incl. animated USD writer
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-convert-bundle.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false', 'ENABLE_NATIVE_HOOKS': 'false'},
    outfile: path.join(tlDist, 'three-convert.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-convert-bundle.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false', 'ENABLE_NATIVE_HOOKS': 'false'},
    outfile: path.join(tlDist, 'three-convert.cjs'),
  });

  // 6. Hosted Compiler Bundle (ESM, CJS, IIFE min) & Embedded Engine for Rust
  // compiler
  const compilerDefines = {
    'IS_DEV': 'false',
    'ENABLE_NATIVE_HOOKS': 'true',
    'ENABLE_SERVER_EXTRACT': 'true',
    'ENABLE_SANDBOX_HOST': 'false',
  };
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/compiler-bundle.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    banner: {js: FULL_LICENSE_BANNER},
    define: compilerDefines,
    // Embedded in the Rust compiler (Boa): keep esbuild's output as-is.
    postMinify: false,
    outfile: path.join(tlDist, 'three-live-compiler-bundle.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/compiler-bundle.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    banner: {js: FULL_LICENSE_BANNER},
    define: compilerDefines,
    // Embedded in the Rust compiler (Boa): keep esbuild's output as-is.
    postMinify: false,
    outfile: path.join(tlDist, 'three-live-compiler-bundle.cjs'),
  });
  const compilerBundleMin =
      path.join(tlDist, 'three-live-compiler-bundle.min.js');
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/compiler-bundle.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeEngine',
    minify: true,
    target: 'es2020',
    banner: {js: FULL_LICENSE_BANNER},
    define: compilerDefines,
    // Embedded in the Rust compiler (Boa): keep esbuild's output as-is.
    postMinify: false,
    outfile: compilerBundleMin,
  });
  const badBoaClassMatch = /\bclass\s+(of|async)\s*(?:extends\b|\{)/.exec(
      fs.readFileSync(compilerBundleMin, 'utf8'));
  if (badBoaClassMatch) {
    throw new Error(
        `three-live-compiler-bundle.min.js emitted \`${badBoaClassMatch[0]}\`, ` +
        `which boa_parser 0.21.1 rejects in ClassExpression.`);
  }
  const engineJs = path.join(tlDist, 'three-author-engine.js');
  fs.copyFileSync(compilerBundleMin, engineJs);

  const compilerAssetsDir = path.join(ROOT_DIR, 'compiler/assets');
  if (!fs.existsSync(compilerAssetsDir)) {
    fs.mkdirSync(compilerAssetsDir, { recursive: true });
  }
  fs.copyFileSync(
      compilerBundleMin,
      path.join(compilerAssetsDir, 'three-author-engine.min.js'));

  const engineRequirements = {
    schemaVersion: 1,
    bundle: 'three-live-compiler-bundle.min.js',
    globalName: 'ThreeEngine',
    hostContractGlobal: '__three_live_host__',
    hostContractVersion: 1,
    kernelsAbiVersion: 1,
    runtimeLimits: {
      loopIterationLimit: 250000,
      recursionLimit: 256,
      stackSizeLimit: 262144,
    },
    quotas: {
      maxArrayBufferBytes: Number(DEFAULT_DEFINES.SECURITY_3D_MAX_HEAP_BYTES),
      maxStringRepeatChars: 4194304,
      maxScriptBytes: Number(DEFAULT_DEFINES.SECURITY_3D_MAX_SCRIPT_BYTES),
      maxVertices: Number(DEFAULT_DEFINES.SECURITY_3D_MAX_VERTICES),
      maxMeshes: Number(DEFAULT_DEFINES.SECURITY_3D_MAX_MESHES),
      maxSceneNodes: Number(DEFAULT_DEFINES.SECURITY_3D_MAX_MESHES) * 4,
      maxIndices: Number(DEFAULT_DEFINES.SECURITY_3D_MAX_INDICES),
      maxTextures: Number(DEFAULT_DEFINES.SECURITY_3D_MAX_TEXTURES),
      maxTextureDimension:
          Number(DEFAULT_DEFINES.SECURITY_3D_MAX_TEXTURE_DIMENSION),
    },
    executionModel: {
      executionCeilingMs:
          Number(DEFAULT_DEFINES.SECURITY_3D_EXECUTION_CEILING_MS),
      transcodeCeilingMs: 750,
      interruptCheckOpcodes:
          Number(DEFAULT_DEFINES.SECURITY_3D_INTERRUPT_CHECK_OPCODES),
      requireBudgetedAsyncEvaluation: true,
      boaBudgetEvaluator: 'Script::evaluate_async_with_budget',
      forbidDynamicCodeEvaluation: true,
      lockdownEntrypoint: 'ThreeEngine.installSandboxHardening()',
      lockdownTargets: [
        'globalThis.eval',
        'globalThis.Function',
        'Function.prototype.constructor',
        'GeneratorFunction.prototype.constructor',
        'AsyncFunction.prototype.constructor',
        'AsyncGeneratorFunction.prototype.constructor',
      ],
      notes:
          'Boa resets loop_iteration_limit per CallFrame and executes eval/Function synchronously without yielding. Hosts running untrusted scripts must call ThreeEngine.installSandboxHardening() prior to user code and evaluate ThreeEngine.wrapIsolatedScript(script) (or supply __three_live_host__.evalScript) via Script::evaluate_async_with_budget.',
    },
    threading: {
      minNativeStackBytes: 8388608,
      concurrentCallsPerRealm: false,
    },
    extensions: {
      registerEntrypoint: 'ThreeEngine.registerExtension(installer, name?)',
      pluginEntrypoint: 'ThreeEngine.registerPlugin(plugin)',
      standardKitsBundle: 'three-live-kits.min.js',
      mustRegisterBefore: 'ThreeEngine.installSandboxHardening()',
      notes:
          'three-live-compiler-bundle.min.js contains pure Layer 3 core authoring (no domain kits). Load three-live-kits.min.js, individual three-live-kit-<domain>.min.js bundles, or custom scripts invoking ThreeEngine.registerExtension() before installSandboxHardening().',
    },
  };
  const engineReqJson = JSON.stringify(engineRequirements, null, 2) + '\n';
  fs.writeFileSync(
      path.join(THREE_LIVE_DIR, 'engine-requirements.json'), engineReqJson,
      'utf8');
  fs.writeFileSync(
      path.join(tlDist, 'engine-requirements.json'), engineReqJson, 'utf8');

  // 7. three-live-element (ESM & CJS)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-live-element.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-element.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-live-element.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-element.cjs'),
  });

  // 8. three-live-full (ESM, CJS, IIFE min)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/full.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-live-full.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/full.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-live-full.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/full.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveBundle',
    minify: true,
    target: 'es2020',
    banner: {js: `${FULL_LICENSE_BANNER}\nfunction __tl_iife(){`},
    footer: {
      js: ';return ThreeLiveBundle;}var ThreeLiveBundle=__tl_iife();if(typeof globalThis!=="undefined")globalThis.ThreeLiveBundle=ThreeLiveBundle;ThreeLiveBundle&&ThreeLiveBundle.setSandboxEngineSource&&ThreeLiveBundle.setSandboxEngineSource("("+__tl_iife.toString()+")();");',
    },
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
    },
    outfile: path.join(tlDist, 'three-live-full.min.js'),
  });

  // 9. three-live-viewer (ESM, CJS, IIFE min - ultra-lean without three-xr)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/viewer.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-viewer.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/viewer.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-viewer.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/viewer.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveViewer',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-viewer.min.js'),
  });
  // 9a. Bundler-friendly ESM entry (`three-live/viewer/bundler`) keeping
  // `three` and `three/*` external so Vite/Webpack/Next.js deduplicate Three.js.
  // Uses `.mjs` so Node 20+ SSR/tests recognize it as ESM without warnings.
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/viewer.ts')],
    bundle: true,
    format: 'esm',
    external: ['three', 'three/*'],
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-viewer.bundler.mjs'),
  });

  // 9b. three-live-webgpu (opt-in WebGPURenderer + WebGLBackend fallback bundle;
  // built whenever OSS `three/build/three.webgpu.js` is available and THREE_SRC_DIR is unset)
  const webgpuModulePath = path.join(ROOT_DIR, 'node_modules/three/build/three.webgpu.js');
  if (!process.env.THREE_SRC_DIR && fs.existsSync(webgpuModulePath)) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/webgpu-viewer.ts')],
      bundle: true,
      format: 'esm',
      minify: true,
      target: 'es2022',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, 'three-live-webgpu.js'),
    });
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/webgpu-viewer.ts')],
      bundle: true,
      format: 'cjs',
      minify: true,
      target: 'es2022',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, 'three-live-webgpu.cjs'),
    });
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/webgpu-viewer.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'ThreeLiveWebGPU',
      minify: true,
      target: 'es2022',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, 'three-live-webgpu.min.js'),
    });

    // 9c. three-live-full-webgpu (single-bundle full replacement using
    // WebGPURenderer + WebGLBackend fallback, zero duplicate three.module.js)
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/full-webgpu.ts')],
      bundle: true,
      format: 'esm',
      minify: true,
      target: 'es2022',
      define: {
        'IS_DEV': 'false',
        'ENABLE_NATIVE_HOOKS': 'false',
        'ENABLE_SERVER_EXTRACT': 'false',
      },
      outfile: path.join(tlDist, 'three-live-full-webgpu.js'),
    });
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/full-webgpu.ts')],
      bundle: true,
      format: 'cjs',
      minify: true,
      target: 'es2022',
      define: {
        'IS_DEV': 'false',
        'ENABLE_NATIVE_HOOKS': 'false',
        'ENABLE_SERVER_EXTRACT': 'false',
      },
      outfile: path.join(tlDist, 'three-live-full-webgpu.cjs'),
    });
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/full-webgpu.ts')],
      bundle: true,
      format: 'iife',
      globalName: 'ThreeLiveBundle',
      minify: true,
      target: 'es2022',
      banner: {js: `${FULL_LICENSE_BANNER}\nfunction __tl_iife(){`},
      footer: {
        js: ';return ThreeLiveBundle;}var ThreeLiveBundle=__tl_iife();if(typeof globalThis!=="undefined")globalThis.ThreeLiveBundle=ThreeLiveBundle;ThreeLiveBundle&&ThreeLiveBundle.setSandboxEngineSource&&ThreeLiveBundle.setSandboxEngineSource("("+__tl_iife.toString()+")();");',
      },
      define: {
        'IS_DEV': 'false',
        'ENABLE_NATIVE_HOOKS': 'false',
        'ENABLE_SERVER_EXTRACT': 'false',
      },
      outfile: path.join(tlDist, 'three-live-full-webgpu.min.js'),
    });
  }

  // 10. three-live-studio (ESM, CJS, IIFE min)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/studio.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-studio.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/studio.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-studio.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/studio.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveStudio',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-studio.min.js'),
  });

  // 10b. three-live-cad (ESM, CJS, IIFE min)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/cad.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-cad.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/cad.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-cad.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/cad.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveCAD',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-cad.min.js'),
  });

  // 10c. three-live-procedural (ESM, CJS, IIFE min)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/procedural.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-procedural.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/procedural.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-procedural.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/procedural.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveProcedural',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-procedural.min.js'),
  });

  // 10d. three-live-ai (ESM, CJS, IIFE min): opt-in bring-your-own-LLM editing
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/ai.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-ai.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/ai.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-ai.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/ai.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveAI',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-ai.min.js'),
  });

  // 10d. Renderer-independent sandbox for any Three.js / React Three Fiber
  // app. `three-live-sandbox` and `three-live-r3f` run on the main thread and
  // never bundle `three`, `ThreeJsView`, or `<three-live>` (the host passes its
  // own `THREE`). `three-live-sandbox-engine.min.js` is the headless authoring
  // engine the sandbox Worker loads (`sandboxEngineSrc`).
  for (const [entry, outBase, globalName] of [
    ['src/sandbox.ts', 'three-live-sandbox', 'ThreeLiveSandbox'],
    ['src/r3f.ts', 'three-live-r3f', 'ThreeLiveR3F'],
    ['src/sandbox-edits.ts', 'three-live-sandbox-edits', 'ThreeLiveSandboxEdits'],
    ['src/sandbox-ai.ts', 'three-live-sandbox-ai', 'ThreeLiveSandboxAI'],
  ]) {
    for (const [format, ext] of [['esm', 'js'], ['cjs', 'cjs'], ['iife', 'min.js']]) {
      buildTarget({
        entryPoints: [path.join(THREE_LIVE_DIR, entry)],
        bundle: true,
        format,
        ...(format === 'iife' ? {globalName} : {}),
        minify: true,
        target: 'es2020',
        define: {'IS_DEV': 'false'},
        outfile: path.join(tlDist, `${outBase}.${ext}`),
      });
    }
  }
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/three-author.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveSandboxEngine',
    minify: true,
    target: 'es2020',
    define: {
      'IS_DEV': 'false',
      'ENABLE_NATIVE_HOOKS': 'false',
      'ENABLE_SERVER_EXTRACT': 'false',
      'ENABLE_SANDBOX_HOST': 'false',
    },
    outfile: path.join(tlDist, 'three-live-sandbox-engine.min.js'),
  });

  // 10d2. three-live-assets (ESM, CJS, IIFE min): opt-in host GLB placeholder resolver (userData.asset)
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveAssets'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/assets.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-assets.${ext}`),
    });
  }

  // 10e. three-live-edits (ESM, CJS, IIFE min): a la carte sub-node editing & constraint receipts
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveEdits'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/edits.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-edits.${ext}`),
    });
  }

  // 10f. three-live-walkthrough (ESM, CJS, IIFE min): a la carte first-person
  // walkthrough navigation plugin (NOT included in core or full bundles).
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveWalkthrough'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/walkthrough.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-walkthrough.${ext}`),
    });
  }

  // 10f. three-live-layers, three-live-section, three-live-explode &
  // three-live-measure (ESM, CJS, IIFE min): a la carte domain-agnostic
  // inspection/measurement add-ons (NOT included in core or full bundles).
  for (const [entry, outBase, iifeGlobal] of [
    ['src/layers.ts', 'three-live-layers', 'ThreeLiveLayers'],
    ['src/section.ts', 'three-live-section', 'ThreeLiveSection'],
    ['src/explode.ts', 'three-live-explode', 'ThreeLiveExplode'],
    ['src/measure.ts', 'three-live-measure', 'ThreeLiveMeasure'],
  ]) {
    for (const [format, ext, globalName] of [
      ['esm', 'js', undefined],
      ['cjs', 'cjs', undefined],
      ['iife', 'min.js', iifeGlobal],
    ]) {
      buildTarget({
        entryPoints: [path.join(THREE_LIVE_DIR, entry)],
        bundle: true,
        format,
        globalName,
        minify: true,
        target: 'es2020',
        define: {'IS_DEV': 'false'},
        outfile: path.join(tlDist, `${outBase}.${ext}`),
      });
    }
  }

  // 10g. three-live-lighting (ESM, CJS, IIFE min): a la carte studio lighting
  // (WebGL2/WebGPU GTAO + cross-platform BVH vertex AO baker)
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveLighting'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/lighting.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-lighting.${ext}`),
    });
  }

  // 10g2. three-live-meshopt (ESM, CJS, IIFE min): optional self-contained
  // offline EXT_meshopt_compression / KHR_meshopt_compression Web decoder
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveMeshopt'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/meshopt.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-meshopt.${ext}`),
    });
  }

  // 10g3. three-live-mirrors (ESM, CJS, IIFE min): opt-in real-time planar
  // reflection mirrors (bundled in three-live/full/webgpu; opt-in for viewer)
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveMirrors'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/mirrors.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-mirrors.${ext}`),
    });
  }

  // 10g4. three-live-postprocessing (ESM, CJS, IIFE min): opt-in Dual-Kawase
  // bloom + inverted-hull silhouette outline controller (zero bundled three;
  // bundled in three-live/full/webgpu; opt-in for three-live-viewer)
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLivePostProcessing'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/postprocessing-plugin.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-postprocessing.${ext}`),
    });
  }

  // 10g5. three-live-interactivity (ESM, CJS, IIFE min): standalone,
  // zero-Three.js KHR_interactivity Behavior Graph VM plugin + Three.js
  // adapter (bundled in webgpu/studio/full; opt-in for viewer & three-live)
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveInteractivity'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/interactivity.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-interactivity.${ext}`),
    });
  }

  // 10g6. three-live-extra-model (ESM, CJS, IIFE min): opt-in `<extra-model>`
  // multi-model composition & GLB merger (zero bundled Three.js; bundled in
  // three-live/full/webgpu/view; opt-in for three-live-viewer)
  for (const [format, ext, globalName] of [
    ['esm', 'js', undefined],
    ['cjs', 'cjs', undefined],
    ['iife', 'min.js', 'ThreeLiveExtraModel'],
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/extra-model-plugin.ts')],
      bundle: true,
      format,
      globalName,
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-extra-model.${ext}`),
    });
  }

  // 11. three-live-animation (ESM, CJS, IIFE min)
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/animation.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-animation.js'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/animation.ts')],
    bundle: true,
    format: 'cjs',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-animation.cjs'),
  });
  buildTarget({
    entryPoints: [path.join(THREE_LIVE_DIR, 'src/animation.ts')],
    bundle: true,
    format: 'iife',
    globalName: 'ThreeLiveAnimation',
    minify: true,
    target: 'es2020',
    define: {'IS_DEV': 'false'},
    outfile: path.join(tlDist, 'three-live-animation.min.js'),
  });

  // 11c. three-live-tsl (ESM, CJS, IIFE min): opt-in Loop-Free THREE.TSL &
  // MeshStandardNodeMaterial compiler across WebGL2, WebGPU, and USDZ
  for (const [format, ext] of [
           ['esm', 'js'], ['cjs', 'cjs'], ['iife', 'min.js']]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, 'src/tsl.ts')],
      bundle: true,
      format,
      ...(format === 'iife' ? {globalName: 'ThreeLiveTSL'} : {}),
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      outfile: path.join(tlDist, `three-live-tsl.${ext}`),
    });
  }

  // 11d. Domain Kits (a la carte, NOT included in three-live-full):
  // - three-live-kit-{mechanical,architecture,industrial,science,interior}
  // (ESM, CJS, IIFE min)
  // - three-live-kits roll-up bundle (ESM, CJS, IIFE min)
  const kitTargets = [
    [
      'src/kit-mechanical.ts', 'three-live-kit-mechanical',
      'ThreeLiveKitMechanical'
    ],
    [
      'src/kit-architecture.ts', 'three-live-kit-architecture',
      'ThreeLiveKitArchitecture'
    ],
    [
      'src/kit-industrial.ts', 'three-live-kit-industrial',
      'ThreeLiveKitIndustrial'
    ],
    ['src/kit-science.ts', 'three-live-kit-science', 'ThreeLiveKitScience'],
    [
      'src/kit-interior.ts', 'three-live-kit-interior',
      'ThreeLiveKitInterior'
    ],
    [
      'src/kit-landscape.ts', 'three-live-kit-landscape',
      'ThreeLiveKitLandscape'
    ],
    [
      'src/kit-furniture.ts', 'three-live-kit-furniture',
      'ThreeLiveKitFurniture'
    ],
    ['src/kits.ts', 'three-live-kits', 'ThreeLiveKits'],
  ];
  for (const [entry, outBase, globalName] of kitTargets) {
    for (const [format, ext] of [
             ['esm', 'js'], ['cjs', 'cjs'], ['iife', 'min.js']]) {
      buildTarget({
        entryPoints: [path.join(THREE_LIVE_DIR, entry)],
        bundle: true,
        format,
        ...(format === 'iife' ? {globalName} : {}),
        minify: true,
        target: 'es2020',
        define: {'IS_DEV': 'false'},
        // Kits also run inside the Rust compiler (Boa) and are serialized via
        // Function.prototype.toString(): keep esbuild's output as-is.
        postMinify: false,
        outfile: path.join(tlDist, `${outBase}.${ext}`),
      });
    }
  }
  fs.copyFileSync(
      path.join(tlDist, 'three-live-kits.min.js'),
      path.join(compilerAssetsDir, 'three-live-kits.min.js'));
  // Per-namespace pure-installer bundles (no top-level registerPlugin call) for
  // on-demand Layer 4 kit loading inside the Rust Boa compiler after hardening.
  for (const slug of [
    'frames',
    'mechanical',
    'architecture',
    'industrial',
    'science',
    'interior',
    'landscape',
    'furniture',
  ]) {
    buildTarget({
      entryPoints: [path.join(THREE_LIVE_DIR, `src/kits/${slug}.ts`)],
      bundle: true,
      format: 'iife',
      globalName: '__tl_kit',
      minify: true,
      target: 'es2020',
      define: {'IS_DEV': 'false'},
      postMinify: false,
      outfile: path.join(compilerAssetsDir, `lazy-kit-${slug}.min.js`),
    });
  }

  // 11e. Opt-in XR, Spatial, Sensors, Sim & WebGPU Splat plugin bundles
  // attaching directly to <three-live> / <model-viewer> (breaking 2.0
  // consolidation replacing the standalone xr-live package).
  const xrPluginTargets = [
    ['src/xr.ts', 'three-live-xr', 'ThreeLiveXR'],
    ['src/xr-sensors.ts', 'three-live-xr-sensors', 'ThreeLiveXRSensors'],
    ['src/xr-spatial.ts', 'three-live-spatial', 'ThreeLiveSpatial'],
    ['src/xr-sim.ts', 'three-live-sim', 'ThreeLiveSim'],
    ['src/xr-webgpu.ts', 'three-live-splat-webgpu', 'ThreeLiveSplatWebGPU'],
  ];
  for (const [entry, outBase, globalName] of xrPluginTargets) {
    for (const [format, ext] of [
             ['esm', 'js'], ['cjs', 'cjs'], ['iife', 'min.js']]) {
      buildTarget({
        entryPoints: [path.join(THREE_LIVE_DIR, entry)],
        bundle: true,
        format,
        ...(format === 'iife' ? {globalName} : {}),
        minify: true,
        target: 'es2020',
        define: {'IS_DEV': 'false'},
        outfile: path.join(tlDist, `${outBase}.${ext}`),
      });
    }
  }

  // Generate type definition stubs in dist
  const rootDts = fs.readFileSync(path.join(ROOT_DIR, 'three-live.d.ts'), 'utf8');
  fs.writeFileSync(path.join(tlDist, 'index.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-view.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-author.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-xr.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-convert.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-element.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-viewer.d.ts'), rootDts);
  // Self-contained declaration for `three-live/viewer/bundler` with zero
  // broken relative `./three-live/src/*` imports for published npm consumers.
  fs.writeFileSync(
      path.join(tlDist, 'three-live-viewer.bundler.d.mts'),
      [
        'export type RevealMode = \'auto\' | \'interaction\' | \'manual\';',
        'export type TouchActionMode = \'pan-y\' | \'pan-x\' | \'none\' | \'auto\';',
        'export type ARMode = \'quick-look\' | \'webxr\' | \'scene-viewer\';',
        'export type ToneMappingMode = \'aces\' | \'agx\' | \'neutral\' | \'commerce\' | \'linear\';',
        '',
        'export interface InteractPath {',
        '  initialValue: number;',
        '  keyframes: Array<{value: number; frames: number; ease?: (t: number) => number}>;',
        '}',
        'export interface InteractFinger {',
        '  x: InteractPath;',
        '  y: InteractPath;',
        '}',
        'export interface AppendAnimationOptions {',
        '  pingpong?: boolean;',
        '  pingPong?: boolean;',
        '  repetitions?: number | string | null;',
        '  weight?: number | string;',
        '  timeScale?: number | string;',
        '  fade?: boolean | number | string;',
        '  warp?: boolean | number | string;',
        '  relativeWarp?: boolean;',
        '  time?: number | string | null;',
        '  stop?: boolean;',
        '  clampWhenFinished?: boolean;',
        '  modelIndex?: number;',
        '}',
        'export interface DetachAnimationOptions {',
        '  fade?: boolean | number | string;',
        '  modelIndex?: number;',
        '}',
        'export interface HotspotData {',
        '  name: string;',
        '  position: {x: number; y: number; z: number; toString(): string};',
        '  normal: {x: number; y: number; z: number; toString(): string};',
        '  canvasPosition: {x: number; y: number; z: number; toString(): string};',
        '  facingCamera: boolean;',
        '}',
        'export interface ThreeLiveAttributes {',
        '  src?: string;',
        '  alt?: string;',
        '  poster?: string;',
        '  loading?: \'auto\' | \'lazy\' | \'eager\';',
        '  reveal?: RevealMode;',
        '  \'camera-controls\'?: boolean | string;',
        '  \'auto-rotate\'?: boolean | string;',
        '  \'auto-rotate-delay\'?: number | string;',
        '  \'rotation-per-second\'?: string;',
        '  \'camera-orbit\'?: string;',
        '  \'camera-target\'?: string;',
        '  \'field-of-view\'?: string;',
        '  \'min-camera-orbit\'?: string;',
        '  \'max-camera-orbit\'?: string;',
        '  \'min-field-of-view\'?: string;',
        '  \'max-field-of-view\'?: string;',
        '  \'disable-zoom\'?: boolean | string;',
        '  \'disable-pan\'?: boolean | string;',
        '  \'disable-tap\'?: boolean | string;',
        '  \'orbit-sensitivity\'?: number | string;',
        '  \'zoom-sensitivity\'?: number | string;',
        '  \'pan-sensitivity\'?: number | string;',
        '  \'touch-action\'?: TouchActionMode;',
        '  \'interaction-prompt\'?: \'auto\' | \'none\';',
        '  \'interaction-prompt-style\'?: \'wiggle\' | \'basic\';',
        '  \'interaction-prompt-threshold\'?: number | string;',
        '  a11y?: string;',
        '  \'with-credentials\'?: boolean | string;',
        '  \'generate-schema\'?: boolean | string;',
        '  orientation?: string;',
        '  scale?: string;',
        '  \'skybox-height\'?: string;',
        '  \'animation-crossfade-duration\'?: number | string;',
        '  bounds?: \'legacy\' | \'tight\';',
        '  \'environment-image\'?: string;',
        '  \'skybox-image\'?: string;',
        '  exposure?: number | string;',
        '  \'tone-mapping\'?: ToneMappingMode;',
        '  \'shadow-intensity\'?: number | string;',
        '  \'shadow-softness\'?: number | string;',
        '  ar?: boolean | string;',
        '  \'ar-modes\'?: string;',
        '  \'ar-scale\'?: \'auto\' | \'fixed\';',
        '  \'ar-placement\'?: \'floor\' | \'wall\';',
        '  \'ar-usdz-max-texture-size\'?: number | string;',
        '  \'xr-environment\'?: boolean | string;',
        '  \'ios-src\'?: string;',
        '  autoplay?: boolean | string;',
        '  \'animation-name\'?: string;',
        '  \'variant-name\'?: string;',
        '  capabilities?: string;',
        '  style?: unknown;',
        '  className?: string;',
        '  id?: string;',
        '  children?: unknown;',
        '}',
        '',
        'export type AlphaMode = \'OPAQUE\' | \'MASK\' | \'BLEND\';',
        'export type MinFilter = 9728 | 9729 | 9984 | 9985 | 9986 | 9987;',
        'export type MagFilter = 9728 | 9729;',
        'export type WrapMode = 33071 | 33648 | 10497;',
        'export interface Vector2DInterface { u: number; v: number; }',
        'export interface Vector2D extends Vector2DInterface { toString(): string; }',
        'export declare class Sampler {',
        '  readonly name: string;',
        '  readonly minFilter: MinFilter;',
        '  readonly magFilter: MagFilter;',
        '  readonly wrapS: WrapMode;',
        '  readonly wrapT: WrapMode;',
        '  readonly rotation: number;',
        '  readonly scale: Vector2D;',
        '  readonly offset: Vector2D;',
        '  setMinFilter(filter: MinFilter): void;',
        '  setMagFilter(filter: MagFilter): void;',
        '  setWrapS(mode: WrapMode): void;',
        '  setWrapT(mode: WrapMode): void;',
        '  setRotation(rotation: number | null): void;',
        '  setScale(scale: Vector2DInterface | null): void;',
        '  setOffset(offset: Vector2DInterface | null): void;',
        '}',
        'export declare class Image {',
        '  name: string;',
        '  readonly type: \'embedded\' | \'external\';',
        '  readonly uri?: string;',
        '  readonly bufferView?: number;',
        '  readonly element?: HTMLVideoElement | HTMLCanvasElement;',
        '  readonly animation?: unknown;',
        '  createThumbnail(width: number, height: number): Promise<string>;',
        '  update(): void;',
        '}',
        'export declare class Texture {',
        '  name: string;',
        '  readonly sampler: Sampler;',
        '  readonly source: Image;',
        '}',
        'export declare class TextureInfo {',
        '  readonly texture: Texture | null;',
        '  setTexture(texture: Texture | null): void;',
        '}',
        'export declare class PBRMetallicRoughness {',
        '  readonly baseColorFactor: [number, number, number, number];',
        '  readonly metallicFactor: number;',
        '  readonly roughnessFactor: number;',
        '  readonly baseColorTexture: TextureInfo;',
        '  readonly metallicRoughnessTexture: TextureInfo;',
        '  setBaseColorFactor(rgba: [number, number, number, number] | number[] | string): void;',
        '  setMetallicFactor(value: number): void;',
        '  setRoughnessFactor(value: number): void;',
        '}',
        'export type RGB = [number, number, number];',
        'export type RGBA = [number, number, number, number];',
        'export declare class Material {',
        '  name: string;',
        '  readonly index: number;',
        '  readonly isLoaded: boolean;',
        '  readonly isActive: boolean;',
        '  readonly pbrMetallicRoughness: PBRMetallicRoughness;',
        '  readonly normalTexture: TextureInfo;',
        '  readonly occlusionTexture: TextureInfo;',
        '  readonly emissiveTexture: TextureInfo;',
        '  readonly emissiveFactor: RGB;',
        '  readonly emissiveStrength: number;',
        '  readonly clearcoatFactor: number;',
        '  readonly clearcoatRoughnessFactor: number;',
        '  readonly clearcoatTexture: TextureInfo;',
        '  readonly clearcoatRoughnessTexture: TextureInfo;',
        '  readonly clearcoatNormalTexture: TextureInfo;',
        '  readonly clearcoatNormalScale: number;',
        '  readonly ior: number;',
        '  readonly sheenColorFactor: RGB;',
        '  readonly sheenColorTexture: TextureInfo;',
        '  readonly sheenRoughnessFactor: number;',
        '  readonly sheenRoughnessTexture: TextureInfo;',
        '  readonly transmissionFactor: number;',
        '  readonly transmissionTexture: TextureInfo;',
        '  readonly thicknessFactor: number;',
        '  readonly thicknessTexture: TextureInfo;',
        '  readonly attenuationDistance: number;',
        '  readonly attenuationColor: RGB;',
        '  readonly specularFactor: number;',
        '  readonly specularTexture: TextureInfo;',
        '  readonly specularColorFactor: RGB;',
        '  readonly specularColorTexture: TextureInfo;',
        '  readonly iridescenceFactor: number;',
        '  readonly iridescenceTexture: TextureInfo;',
        '  readonly iridescenceIor: number;',
        '  readonly iridescenceThicknessMinimum: number;',
        '  readonly iridescenceThicknessMaximum: number;',
        '  readonly iridescenceThicknessTexture: TextureInfo;',
        '  readonly anisotropyStrength: number;',
        '  readonly anisotropyRotation: number;',
        '  readonly anisotropyTexture: TextureInfo;',
        '  readonly alphaMode: AlphaMode;',
        '  readonly alphaCutoff: number;',
        '  readonly doubleSided: boolean;',
        '  ensureLoaded(): Promise<void>;',
        '  hasVariant(name: string): boolean;',
        '  setEmissiveFactor(rgb: RGB | number[] | string): void;',
        '  setEmissiveStrength(emissiveStrength: number): void;',
        '  setClearcoatFactor(clearcoatFactor: number): void;',
        '  setClearcoatRoughnessFactor(clearcoatRoughnessFactor: number): void;',
        '  setClearcoatNormalScale(clearcoatNormalScale: number): void;',
        '  setIor(ior: number): void;',
        '  setSheenColorFactor(rgb: RGB | number[] | string): void;',
        '  setSheenRoughnessFactor(roughness: number): void;',
        '  setTransmissionFactor(transmission: number): void;',
        '  setThicknessFactor(thickness: number): void;',
        '  setAttenuationDistance(attenuationDistance: number): void;',
        '  setAttenuationColor(rgb: RGB | number[] | string): void;',
        '  setSpecularFactor(specularFactor: number): void;',
        '  setSpecularColorFactor(rgb: RGB | number[] | string): void;',
        '  setIridescenceFactor(iridescence: number): void;',
        '  setIridescenceIor(ior: number): void;',
        '  setIridescenceThicknessMinimum(thicknessMin: number): void;',
        '  setIridescenceThicknessMaximum(thicknessMax: number): void;',
        '  setAnisotropyStrength(strength: number): void;',
        '  setAnisotropyRotation(rotation: number): void;',
        '  getAlphaMode(): AlphaMode;',
        '  setAlphaMode(mode: AlphaMode): void;',
        '  getAlphaCutoff(): number;',
        '  setAlphaCutoff(cutoff: number): void;',
        '  getDoubleSided(): boolean;',
        '  setDoubleSided(doubleSided: boolean): void;',
        '}',
        'export declare class Model {',
        '  readonly materials: Material[];',
        '  getMaterialByName(name: string): Material | null;',
        '  hasVariant(variantName: string): boolean;',
        '  createVariant(variantName: string): void;',
        '  setMaterialToVariant(materialIndex: number, targetVariantName: string): void;',
        '  updateVariantName(currentName: string, newName: string): void;',
        '  deleteVariant(variantName: string): void;',
        '  createMaterialInstanceForVariant(originalMaterialIndex: number, newMaterialName: string, variantName: string, activateVariant?: boolean): Material | null;',
        '}',
        '',
        'export interface ExtraModelChangedDetail {',
        '  srcChanged: boolean;',
        '  src: string | null;',
        '  offset: string;',
        '  orientation: string;',
        '  scale: string;',
        '  animationName: string | null;',
        '  background: boolean;',
        '}',
        'export interface ExtraModelAttributes {',
        '  src?: string;',
        '  offset?: string;',
        '  orientation?: string;',
        '  scale?: string;',
        '  \'animation-name\'?: string;',
        '  background?: boolean | string;',
        '}',
        'export declare class ExtraModelElement extends HTMLElement {',
        '  static readonly is: string;',
        '  static readonly observedAttributes: string[];',
        '  src: string | null;',
        '  offset: string;',
        '  orientation: string;',
        '  scale: string;',
        '  animationName: string | null;',
        '  background: boolean;',
        '  model?: Model;',
        '}',
        'export interface EffectComposerInterface {',
        '  setRenderer?(renderer: unknown): void;',
        '  setMainScene?(scene: unknown): void;',
        '  setMainCamera?(camera: unknown): void;',
        '  setSize?(width: number, height: number): void;',
        '  beforeRender?(time: number, delta: number): void;',
        '  render(deltaTime?: number): void;',
        '}',
        'export interface ExternalRendererFramingInfo {',
        '  framedRadius: number;',
        '  fieldOfViewAspect: number;',
        '}',
        'export interface ExternalRendererCamera {',
        '  viewMatrix: number[];',
        '  projectionMatrix: number[];',
        '}',
        'export interface RendererInterface {',
        '  load(progressCallback: (progress: number) => void): Promise<ExternalRendererFramingInfo>;',
        '  render(camera: ExternalRendererCamera): void;',
        '  resize(width: number, height: number): void;',
        '  dispose?(): void;',
        '}',
        '',
        'export declare class ThreeLiveElement extends HTMLElement {',
        '  static readonly observedAttributes: readonly string[];',
        '  static dracoDecoderPath: string | null;',
        '  static ktx2Loader: unknown;',
        '  static meshoptDecoder: unknown;',
        '  static dracoDecoderLocation: string;',
        '  static ktx2TranscoderLocation: string;',
        '  static meshoptDecoderLocation: string | null;',
        '  static lottieLoaderLocation: string;',
        '  static minimumRenderScale: number;',
        '  static modelCacheSize: number;',
        '  static clearModelCache(): void;',
        '  static clearEnvironmentCache(): void;',
        '  static mapURLs(callback: ((url: string) => string) | null): void;',
        '  static readonly Model: typeof Model;',
        '  static readonly Material: typeof Material;',
        '  static readonly PBRMetallicRoughness: typeof PBRMetallicRoughness;',
        '  static readonly Sampler: typeof Sampler;',
        '  static readonly Texture: typeof Texture;',
        '  static readonly TextureInfo: typeof TextureInfo;',
        '  static readonly Image: typeof Image;',
        '  static defineModelViewer(tagName?: string): boolean;',
        '  src: string | null;',
        '  alt: string | null;',
        '  poster: string | null;',
        '  loading: \'auto\' | \'lazy\' | \'eager\';',
        '  reveal: RevealMode;',
        '  cameraControls: boolean;',
        '  autoRotate: boolean;',
        '  autoRotateDelay: number;',
        '  rotationPerSecond: string;',
        '  cameraOrbit: string | null;',
        '  cameraTarget: string | null;',
        '  fieldOfView: string;',
        '  minFieldOfView: string;',
        '  maxFieldOfView: string;',
        '  disableZoom: boolean;',
        '  disablePan: boolean;',
        '  disableTap: boolean;',
        '  orbitSensitivity: number;',
        '  zoomSensitivity: number;',
        '  panSensitivity: number;',
        '  inputSensitivity: number;',
        '  withCredentials: boolean;',
        '  interactionPromptThreshold: number;',
        '  animationCrossfadeDuration: number;',
        '  orientation: string;',
        '  scale: string;',
        '  skyboxHeight: string;',
        '  generateSchema: boolean;',
        '  a11y: Record<string, string> | string | null;',
        '  readonly updateComplete: Promise<boolean>;',
        '  touchAction: TouchActionMode;',
        '  interactionPrompt: \'auto\' | \'none\';',
        '  interactionPromptStyle: \'wiggle\' | \'basic\';',
        '  bounds: \'legacy\' | \'tight\';',
        '  environmentImage: string | null;',
        '  skyboxImage: string | null;',
        '  exposure: number;',
        '  toneMapping: ToneMappingMode;',
        '  shadowIntensity: number;',
        '  shadowSoftness: number;',
        '  ar: boolean;',
        '  arModes: string;',
        '  arScale: \'auto\' | \'fixed\';',
        '  arPlacement: \'floor\' | \'wall\';',
        '  get arUsdzMaxTextureSize(): string;',
        '  set arUsdzMaxTextureSize(value: string | number | null | undefined);',
        '  readonly arStatus: \'not-presenting\' | \'session-started\' | \'object-placed\' | \'failed\';',
        '  iosSrc: string | null;',
        '  autoplay: boolean;',
        '  animationName: string | null;',
        '  readonly availableAnimations: string[];',
        '  readonly appendedAnimations: string[];',
        '  readonly paused: boolean;',
        '  currentTime: number;',
        '  timeScale: number;',
        '  variantName: string | null;',
        '  readonly availableVariants: string[];',
        '  readonly loaded: boolean;',
        '  readonly modelIsVisible: boolean;',
        '  readonly turntableRotation: number;',
        '  readonly model: Model;',
        '  readonly extraModels: Model[];',
        '  readonly originalGltfJson: Record<string, unknown> | null;',
        '  createTexture(uri: string, type?: string): Promise<Texture | null>;',
        '  createVideoTexture(uri: string): Texture;',
        '  createCanvasTexture(): Texture;',
        '  createLottieTexture(uri: string, quality?: number): Promise<Texture | null>;',
        '  play(options?: {repetitions?: number; pingpong?: boolean; modelIndex?: number}): void;',
        '  pause(): void;',
        '  appendAnimation(animationName: string, options?: AppendAnimationOptions): void;',
        '  detachAnimation(animationName: string, options?: DetachAnimationOptions): void;',
        '  dismissPoster(): void;',
        '  showPoster(): void;',
        '  resetTurntableRotation(theta?: number): void;',
        '  jumpCameraToGoal(): void;',
        '  getCameraOrbit(): {theta: number; phi: number; radius: number};',
        '  getCameraTarget(): {x: number; y: number; z: number};',
        '  getFieldOfView(): number;',
        '  getMinimumFieldOfView(): number;',
        '  getMaximumFieldOfView(): number;',
        '  getIdealAspect(): number;',
        '  updateFraming(): Promise<void>;',
        '  zoom(keyPresses: number): void;',
        '  hasBakedShadow(): boolean;',
        '  interact(duration: number, finger0: InteractFinger, finger1?: InteractFinger): void;',
        '  resetInteractionPrompt(): void;',
        '  getDimensions(): {x: number; y: number; z: number};',
        '  getBoundingBoxCenter(): {x: number; y: number; z: number};',
        '  updateHotspot(config: {name: string; position?: string; normal?: string; surface?: string}): void;',
        '  queryHotspot(name: string): HotspotData | null;',
        '  positionAndNormalFromPoint(pixelX: number, pixelY: number): {position: {x: number; y: number; z: number; toString(): string}; normal: {x: number; y: number; z: number; toString(): string}; uv: {u: number; v: number; toString(): string} | null; modelIndex?: number} | null;',
        '  surfaceFromPoint(pixelX: number, pixelY: number): string | null;',
        '  materialFromPoint(pixelX: number, pixelY: number): Material | null;',
        '  toDataURL(type?: string | CaptureOptions, encoderOptions?: number): string;',
        '  toBlob(options?: CaptureOptions): Promise<Blob>;',
        '  exportScene(options?: {binary?: boolean; trs?: boolean; onlyVisible?: boolean; maxTextureSize?: number}): Promise<Blob>;',
        '  prepareUSDZ(): Promise<string>;',
        '  registerEffectComposer(effectComposer: EffectComposerInterface): void;',
        '  unregisterEffectComposer(): void;',
        '  registerRenderer(renderer: RendererInterface): void;',
        '  unregisterRenderer(): void;',
        '  activateAR(): Promise<{mode: ARMode | \'fallback-download\' | null; success: boolean; error?: Error}>;',
        '}',
        '',
        'export interface CaptureOptions { scale?: number; width?: number; height?: number; maxDimension?: number; mimeType?: string; quality?: number; qualityArgument?: number; idealAspect?: boolean; }',
        '',
        'export declare function defineModelViewer(tagName?: string): boolean;',
        '',
        'export type ModelViewerElement = ThreeLiveElement;',
        'export type ModelViewerAttributes = ThreeLiveAttributes;',
        '',
        'declare global {',
        '  namespace JSX {',
        '    interface IntrinsicElements {',
        '      \'three-live\': ThreeLiveAttributes;',
        '      \'model-viewer\': ModelViewerAttributes;',
        '      \'extra-model\': ExtraModelAttributes;',
        '    }',
        '  }',
        '  interface HTMLElementTagNameMap {',
        '    \'three-live\': ThreeLiveElement;',
        '    \'model-viewer\': ModelViewerElement;',
        '    \'extra-model\': ExtraModelElement;',
        '  }',
        '}',
        '',
      ].join('\n'));
  fs.writeFileSync(path.join(tlDist, 'three-live-studio.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-cad.d.ts'), rootDts);
  for (const [, outBase] of kitTargets) {
    fs.writeFileSync(path.join(tlDist, `${outBase}.d.ts`), rootDts);
  }
  fs.writeFileSync(
      path.join(tlDist, 'three-live-procedural.d.ts'),
      rootDts + '\nexport declare function installProceduralView(): void;\n');
  fs.writeFileSync(path.join(tlDist, 'three-live-animation.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-ai.d.ts'), rootDts);
  fs.writeFileSync(
      path.join(tlDist, 'three-live-assets.d.ts'),
      [
        '// Copyright 2026 Google LLC',
        '// SPDX-License-Identifier: Apache-2.0',
        '',
        'import type {GLBData} from \'./types-sandbox/glb-utils\';',
        'import type {ThreeLivePlugin} from \'./three-live-edits\';',
        '',
        'export type AssetFitMode = \'none\' | \'contain\' | \'cover\' | \'stretch\';',
        'export type AssetAnchorMode = \'bottom\' | \'center\' | \'origin\';',
        'export type AssetDiagnosticCode =',
        '  | \'ASSET_MISSING\'',
        '  | \'ASSET_INVALID_ID\'',
        '  | \'ASSET_LIMIT_EXCEEDED\'',
        '  | \'ASSET_INVALID_GLB\'',
        '  | \'ASSET_SPLICE_FAILED\'',
        '  | \'ASSET_VARIANT_NOT_FOUND\';',
        'export interface AssetMaterialOverride {',
        '  readonly color?: string | number | readonly number[];',
        '  readonly baseColorFactor?: readonly number[];',
        '  readonly roughness?: number;',
        '  readonly metalness?: number;',
        '  readonly emissive?: string | number | readonly number[];',
        '  readonly opacity?: number;',
        '}',
        'export interface AssetPlaceholderSpec {',
        '  readonly id: string;',
        '  readonly fit: AssetFitMode;',
        '  readonly anchor: AssetAnchorMode;',
        '  readonly provenance?: string;',
        '  readonly license?: string;',
        '  readonly variant?: string;',
        '  readonly materialOverrides?: Readonly<Record<string, AssetMaterialOverride>>;',
        '}',
        'export interface AssetPlaceholderRef {',
        '  readonly nodeIndex: number;',
        '  readonly nodeName: string;',
        '  readonly spec: AssetPlaceholderSpec;',
        '}',
        'export interface AssetResolverLimits {',
        '  readonly maxAssetBytes?: number;',
        '  readonly maxTotalBytes?: number;',
        '  readonly maxTriangles?: number;',
        '  readonly maxTotalTriangles?: number;',
        '  readonly maxAssetRefs?: number;',
        '  readonly skipPackGlb?: boolean;',
        '  readonly signal?: AbortSignal;',
        '}',
        'export interface AssetResolveDiagnostic {',
        '  readonly code: AssetDiagnosticCode;',
        '  readonly id: string;',
        '  readonly nodeName: string;',
        '  readonly message: string;',
        '}',
        'export interface AssetResolutionRecord {',
        '  readonly id: string;',
        '  readonly nodeName: string;',
        '  readonly bytes: number;',
        '  readonly triangles: number;',
        '  readonly deduped: boolean;',
        '  readonly provenance?: string;',
        '  readonly license?: string;',
        '  readonly variant?: string;',
        '}',
        'export interface AssetResolveResult {',
        '  readonly model: GLBData;',
        '  readonly glb: ArrayBuffer;',
        '  readonly resolved: readonly AssetResolutionRecord[];',
        '  readonly diagnostics: readonly AssetResolveDiagnostic[];',
        '}',
        'export type AssetBytesResolver = (',
        '  id: string,',
        '  spec: AssetPlaceholderSpec,',
        '  context?: {readonly signal?: AbortSignal},',
        ') => ArrayBuffer | Uint8Array | null | undefined | Promise<ArrayBuffer | Uint8Array | null | undefined>;',
        'export interface AssetCatalogEntry {',
        '  readonly id: string;',
        '  readonly file?: string;',
        '  readonly title?: string;',
        '  readonly category?: string;',
        '  readonly tags?: readonly string[];',
        '  readonly size?: readonly [number, number, number];',
        '  readonly frontAxis?: \'+z\' | \'-z\' | \'+x\' | \'-x\';',
        '  readonly defaultFit?: AssetFitMode;',
        '  readonly defaultAnchor?: AssetAnchorMode;',
        '  readonly license?: string;',
        '  readonly provenance?: string;',
        '  readonly variants?: readonly string[];',
        '  readonly materials?: readonly string[];',
        '  readonly triangles?: number;',
        '  readonly bytes?: number;',
        '  readonly notes?: string;',
        '}',
        'export interface AssetCatalog {',
        '  readonly version: number;',
        '  readonly assets: readonly AssetCatalogEntry[];',
        '  readonly byId: ReadonlyMap<string, AssetCatalogEntry>;',
        '}',
        'export interface UrlAssetResolverOptions {',
        '  readonly fetch?: typeof globalThis.fetch;',
        '  readonly maxBytes?: number;',
        '  readonly headers?: Readonly<Record<string, string>>;',
        '  readonly signal?: AbortSignal;',
        '  readonly timeoutMs?: number;',
        '  readonly catalog?: AssetCatalog | null;',
        '}',
        'export interface CachedAssetResolverOptions {',
        '  readonly maxEntries?: number;',
        '  readonly maxTotalBytes?: number;',
        '  readonly cacheMissing?: boolean;',
        '}',
        'export interface CachedAssetResolver extends AssetBytesResolver {',
        '  clear(): void;',
        '  delete(id: string): boolean;',
        '  readonly size: number;',
        '}',
        'export declare const DEFAULT_MAX_ASSET_BYTES: number;',
        'export declare const DEFAULT_MAX_ASSET_TRIANGLES: number;',
        'export declare const DEFAULT_MAX_ASSET_REFS: number;',
        'export declare const assetsPlugin: ThreeLivePlugin;',
        'export declare function isSafeAssetId(id: unknown): id is string;',
        'export declare function parseAssetPlaceholder(raw: unknown): AssetPlaceholderSpec | null;',
        'export declare function parseAssetCatalog(raw: unknown): AssetCatalog;',
        'export declare function createUrlAssetResolver(baseUrl: string, options?: UrlAssetResolverOptions): AssetBytesResolver;',
        'export declare function createCachedAssetResolver(inner: AssetBytesResolver, maxEntriesOrOptions?: number | CachedAssetResolverOptions): CachedAssetResolver;',
        'export declare function findAssetPlaceholders(sceneInput: ArrayBuffer | Uint8Array | GLBData): AssetPlaceholderRef[];',
        'export declare function resolveAssetsInGlb(sceneInput: ArrayBuffer | Uint8Array | GLBData, resolver: AssetBytesResolver, limits?: AssetResolverLimits): Promise<AssetResolveResult>;',
        'export declare function setAssetResolver(resolver: AssetBytesResolver | null, limits?: AssetResolverLimits | null): void;',
        'export declare function getAssetResolver(): AssetBytesResolver | null;',
        'export declare function setAssetResolverLimits(limits: AssetResolverLimits | null): void;',
        'export declare function getAssetResolverLimits(): AssetResolverLimits | null;',
        '',
      ].join('\n'),
  );
  fs.writeFileSync(
      path.join(tlDist, 'three-live-edits.d.ts'),
      [
        '// Copyright 2026 Google LLC',
        '// SPDX-License-Identifier: Apache-2.0',
        '',
        'export interface GLBData {',
        '  gltf: any;',
        '  bin: ArrayBuffer;',
        '  lights?: any[];',
        '  animations?: any[];',
        '  animationsParsed?: boolean;',
        '  exposure?: number;',
        '  environmentIntensity?: number;',
        '}',
        '',
        'export interface ThreeLivePlugin {',
        '  readonly name: string;',
        '  onRegister?(): void;',
        '  onElementConnected?(element: any): void;',
        '  onElementDisconnected?(element: any): void;',
        '  [hook: string]: unknown;',
        '}',
        '',
        'export type SceneEditPayload =',
        '  | GLBData',
        '  | ArrayBuffer',
        '  | ArrayBufferView',
        '  | string;',
        '',
        'export interface SceneEditHost {',
        '  readonly sceneRevision?: number;',
        '  getLoadedModel(): unknown;',
        '  loadModel(model: GLBData): Promise<void>;',
        '  executeScript?(code: string, options?: unknown): unknown;',
        '  loadScriptFromSrc?(url: string, options?: unknown): unknown;',
        '  checkCapability?(',
        '    capability: string,',
        '    feature: string,',
        '    options?: {readonly url?: string; readonly dedup?: boolean},',
        '  ): boolean;',
        '}',
        '',
        'export interface SceneEditConstraints {',
        '  preserveHeight?: boolean | {tolerance?: number};',
        '  preserveBounds?: boolean | {tolerance?: number};',
        '  preserveFootprint?: boolean | {tolerance?: number};',
        '  maxBounds?: [number, number, number];',
        '  matchMaterialOf?: string;',
        '}',
        '',
        'export type SceneEditOp = \'replace\' | \'append\' | \'remove\';',
        '',
        'export type SceneEditTransform =',
        '  | {',
        '      translation?: [number, number, number];',
        '      rotation?: [number, number, number, number];',
        '      scale?: [number, number, number];',
        '      matrix?: undefined;',
        '    }',
        '  | {',
        '      matrix: number[];',
        '      translation?: undefined;',
        '      rotation?: undefined;',
        '      scale?: undefined;',
        '    };',
        '',
        'interface SceneEditCommonOptions {',
        '  replacementTarget?: string | string[];',
        '  copyMaterialFrom?: string;',
        '  constraints?: SceneEditConstraints;',
        '  warnings?: string[];',
        '}',
        '',
        'export interface SceneReplaceEditOptions extends SceneEditCommonOptions {',
        '  op?: \'replace\';',
        '  target: string | string[];',
        '  replacement: SceneEditPayload | Promise<SceneEditPayload>;',
        '  preserveTransform?: boolean;',
        '  preserveTargetName?: boolean;',
        '  parent?: undefined;',
        '  transform?: undefined;',
        '}',
        '',
        'export interface SceneAppendEditOptions extends SceneEditCommonOptions {',
        '  op: \'append\';',
        '  replacement: SceneEditPayload | Promise<SceneEditPayload>;',
        '  parent?: string;',
        '  target?: string;',
        '  transform?: SceneEditTransform;',
        '  preserveTransform?: undefined;',
        '  preserveTargetName?: undefined;',
        '}',
        '',
        'export interface SceneRemoveEditOptions {',
        '  op: \'remove\';',
        '  target: string | string[];',
        '  replacement?: undefined;',
        '  warnings?: string[];',
        '}',
        '',
        'export interface SceneEditOptionsBase {',
        '  op?: SceneEditOp;',
        '  target?: string | string[];',
        '  replacement?: SceneEditPayload | Promise<SceneEditPayload>;',
        '  replacementTarget?: string | string[];',
        '  preserveTransform?: boolean;',
        '  preserveTargetName?: boolean;',
        '  copyMaterialFrom?: string;',
        '  constraints?: SceneEditConstraints;',
        '  warnings?: string[];',
        '  parent?: string;',
        '  transform?: SceneEditTransform;',
        '}',
        '',
        'export type SceneEditOptions =',
        '  | SceneReplaceEditOptions',
        '  | SceneAppendEditOptions',
        '  | SceneRemoveEditOptions;',
        '',
        'export interface SceneEditReceipt {',
        '  editId: number;',
        '  revision: number;',
        '  status: \'preview\' | \'accepted\' | \'rejected\' | \'undone\';',
        '  applied: boolean;',
        '  op?: SceneEditOp;',
        '  targets: string[];',
        '  constraints: Array<{name: string; passed: boolean}>;',
        '  errors: string[];',
        '  warnings: string[];',
        '  undoDepth: number;',
        '}',
        '',
        'export interface SceneEditableElement extends SceneEditHost {',
        '  sceneEditor?: SceneEditor;',
        '  previewNodeEdit?: (options: SceneEditOptions) => Promise<SceneEditReceipt>;',
        '  acceptNodeEdit?: () => SceneEditReceipt;',
        '  rejectNodeEdit?: () => Promise<SceneEditReceipt>;',
        '  undoNodeEdit?: () => Promise<SceneEditReceipt>;',
        '  __tlEditsInstalled?: boolean;',
        '}',
        '',
        'export interface SubtreeBounds {',
        '  min: [number, number, number];',
        '  max: [number, number, number];',
        '  size: [number, number, number];',
        '}',
        '',
        'export declare function computeSubtreeBounds(',
        '  data: GLBData,',
        '  roots: number[],',
        '): SubtreeBounds;',
        'export declare function computeSubtreeBoundsSize(',
        '  data: GLBData,',
        '  roots: number[],',
        '): [number, number, number];',
        'export interface PreparedSceneEdit {',
        '  model: GLBData;',
        '  constraints: SceneEditReceipt[\'constraints\'];',
        '  warnings: string[];',
        '}',
        'export declare function prepareSceneEdit(',
        '  input: GLBData,',
        '  replacement: GLBData | null | undefined,',
        '  options: SceneEditOptions,',
        '): PreparedSceneEdit;',
        'export declare function editTargets(options: SceneEditOptions): string[];',
        '',
        'export declare class SceneEditor {',
        '  previewEdit: (options: SceneEditOptions) => Promise<SceneEditReceipt>;',
        '  acceptEdit: () => SceneEditReceipt;',
        '  rejectEdit: () => Promise<SceneEditReceipt>;',
        '  undoEdit: () => Promise<SceneEditReceipt>;',
        '  dispose: (options?: {restorePreview?: boolean}) => Promise<void>;',
        '  constructor(host: SceneEditHost, maxUndoSteps?: number);',
        '}',
        '',
        'export declare const sceneEditsPlugin: ThreeLivePlugin;',
        '',
      ].join('\n'));
  fs.writeFileSync(path.join(tlDist, 'three-live-walkthrough.d.ts'), rootDts);
  writeSandboxDeclarations(tlDist, rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-layers.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-section.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-explode.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-measure.d.ts'), rootDts);
  fs.writeFileSync(path.join(tlDist, 'three-live-tsl.d.ts'), rootDts);
  fs.writeFileSync(
    path.join(tlDist, 'three-live-lighting.d.ts'),
    [
      '// Copyright 2026 Google LLC',
      '// SPDX-License-Identifier: Apache-2.0',
      '',
      'export interface AOBakeOptions {',
      '  samples?: number;',
      '  radius?: number;',
      '  intensity?: number;',
      '  bias?: number;',
      '  maxEdgeLength?: number;',
      '  maxSubdivisionLevels?: number;',
      '  maxTotalVertices?: number;',
      '  maxTriangles?: number;',
      '  includeDynamic?: boolean;',
      '  target?: \'vertex\';',
      '  bounce?: boolean;',
      '  bounceIntensity?: number;',
      '  sunDirection?: readonly [number, number, number];',
      '  sunColor?: readonly [number, number, number];',
      '  skyColor?: readonly [number, number, number];',
      '  emissiveBoost?: number;',
      '}',
      '',
      'export interface AOBakeResult {',
      '  readonly meshCount: number;',
      '  readonly vertexCount: number;',
      '  readonly triangleCount: number;',
      '  readonly subdividedMeshes: number;',
      '  readonly usedNativeKernel: boolean;',
      '  readonly averageAO: number;',
      '  readonly bakeMs?: number;',
      '  readonly bounceEnabled?: boolean;',
      '  readonly averageIrradiance?: [number, number, number];',
      '}',
      '',
      'export type DaylightLampsMode = \'auto\' | \'all-punctual\' | \'on\' | \'off\';',
      'export type SkyMode = \'gradient\' | \'atmospheric\' | \'twilight\';',
      'export type FogType = \'linear\' | \'exp2\';',
      'export interface SkyOptions { readonly mode: SkyMode; readonly clouds?: number; readonly iblNeutrality?: number; readonly iblGroundLift?: number; }',
      'export type SkyOverride = Partial<SkyOptions>;',
      'export interface FogOptions { readonly type: FogType; readonly color: string; readonly near?: number; readonly far?: number; readonly density?: number; readonly autoMatchHorizon?: boolean; }',
      'export interface FogOverride { readonly type?: FogType; readonly color?: string; readonly near?: number; readonly far?: number; readonly density?: number; readonly autoMatchHorizon?: boolean; }',
      'export interface MoodLightOverride { readonly intensity?: number; readonly intensityScale?: number; readonly color?: readonly [number, number, number]; readonly decay?: number; }',
      'export interface MoodLightOverrideInput { intensity?: number; intensityScale?: number; intensity_scale?: number; color?: readonly [number, number, number] | string; decay?: number; }',
      'export interface MoodBloomOverride { readonly enabled?: boolean; readonly strength?: number; readonly threshold?: number; readonly radius?: number; }',
      'export interface ResolvedBloomOptions { readonly enabled: true; readonly strength: number; readonly threshold: number; readonly radius: number; }',
      'export interface LightBaseline { readonly intensity: number; readonly color: readonly [number, number, number]; readonly decay: number | null; }',
      'export interface ResolvedLightState { readonly intensity: number; readonly color: [number, number, number]; readonly decay: number | null; }',
      '',
      'export interface MoodPreset {',
      '  readonly name?: string;',
      '  readonly timeOfDay?: number | null;',
      '  readonly sunAzimuth?: number;',
      '  readonly daylightLamps?: DaylightLampsMode;',
      '  readonly sunColor?: readonly [number, number, number];',
      '  readonly skyZenithColor?: readonly [number, number, number];',
      '  readonly skyHorizonColor?: readonly [number, number, number];',
      '  readonly groundColor?: readonly [number, number, number];',
      '  readonly sunIntensity?: number;',
      '  readonly sunIntensityScale?: number;',
      '  readonly ambientIntensity?: number;',
      '  readonly ambientScale?: number;',
      '  readonly hemisphereIntensity?: number;',
      '  readonly bounceOff?: boolean;',
      '  readonly lightDecay?: number;',
      '  readonly lampIntensityScale?: number;',
      '  readonly emissiveScale?: number;',
      '  readonly glassEnvAttenuation?: number;',
      '  readonly exposure?: number;',
      '  readonly roleOverrides?: Readonly<Record<string, MoodLightOverride>>;',
      '  readonly bloom?: MoodBloomOverride | null;',
      '  readonly sky?: SkyOverride;',
      '  readonly timeOfDayEvent?: string;',
      '  readonly lightMapIntensityScale?: number;',
      '  readonly fog?: FogOverride | null;',
      '}',
      '',
      'export interface MoodPresetInput {',
      '  name?: string;',
      '  timeOfDay?: string | number | null;',
      '  sunAzimuth?: number;',
      '  daylightLamps?: DaylightLampsMode | string;',
      '  sunColor?: readonly [number, number, number] | string;',
      '  skyZenithColor?: readonly [number, number, number] | string;',
      '  skyHorizonColor?: readonly [number, number, number] | string;',
      '  groundColor?: readonly [number, number, number] | string;',
      '  sunIntensity?: number;',
      '  sunIntensityScale?: number;',
      '  ambientIntensity?: number;',
      '  ambientScale?: number;',
      '  hemisphereIntensity?: number;',
      '  bounceOff?: boolean;',
      '  lightDecay?: number;',
      '  lampIntensityScale?: number;',
      '  emissiveScale?: number;',
      '  glassEnvAttenuation?: number;',
      '  exposure?: number;',
      '  lightMapIntensityScale?: number;',
      '  light_map_intensity_scale?: number;',
      '  roleOverrides?: Record<string, MoodLightOverrideInput>;',
      '  bloom?: MoodBloomOverride | boolean | number | null;',
      '  sky?: SkyOverride | SkyMode | string;',
      '  fog?: FogOverride | string | false | null;',
      '}',
      '',
      'export type MoodCatalog = Readonly<Record<string, MoodPreset>>;',
      '',
      'export type LightMapRole = \'sky-ambient\' | \'electric\' | \'combined\';',
      'export type PolarState = \'normal\' | \'polar-day\' | \'polar-night\';',
      'export type DaylightControlsMode = \'full\' | \'compact\';',
      '',
      'export interface SolarOptions {',
      '  readonly latitude: number;',
      '  readonly longitude?: number;',
      '  readonly date?: string | number;',
      '  readonly timeOfDay?: number;',
      '  readonly timeOfDayEvent?: string;',
      '  readonly tzOffsetHours?: number;',
      '  readonly northYawDeg?: number;',
      '}',
      '',
      'export interface SolarPosition {',
      '  readonly elevationDeg: number;',
      '  readonly azimuthDeg: number;',
      '  readonly declinationDeg: number;',
      '  readonly eqTimeMinutes: number;',
      '  readonly dayOfYear: number;',
      '  readonly unitDir: readonly [number, number, number];',
      '}',
      '',
      'export interface SolarEvents {',
      '  readonly polarState: PolarState;',
      '  readonly dayLengthHours: number;',
      '  readonly minElevationDeg: number;',
      '  readonly maxElevationDeg: number;',
      '  readonly solarNoonHours: number;',
      '  readonly solarMidnightHours: number;',
      '  readonly declinationDeg: number;',
      '  readonly eqTimeMinutes: number;',
      '  readonly dayOfYear: number;',
      '  readonly northYawDeg: number;',
      '  readonly dawn: number | null;',
      '  readonly blueHourMorning: number | null;',
      '  readonly sunrise: number | null;',
      '  readonly goldenHourMorning: number | null;',
      '  readonly morning: number | null;',
      '  readonly midday: number;',
      '  readonly afternoon: number | null;',
      '  readonly goldenHour: number | null;',
      '  readonly sunset: number | null;',
      '  readonly blueHour: number | null;',
      '  readonly dusk: number | null;',
      '  readonly night: number | null;',
      '}',
      '',
      'export interface SolarElevationLighting {',
      '  readonly elevationDeg: number;',
      '  readonly skyZenith: readonly [number, number, number];',
      '  readonly skyHorizon: readonly [number, number, number];',
      '  readonly groundColor: readonly [number, number, number];',
      '  readonly fogHorizonColor: readonly [number, number, number];',
      '  readonly sunColorTempK: number;',
      '  readonly sunColor: readonly [number, number, number];',
      '  readonly sunIntensity: number;',
      '  readonly sunsetGlow: number;',
      '  readonly ambientIntensity: number;',
      '  readonly hemisphereIntensity: number;',
      '  readonly skyAmbientFactor: number;',
      '  readonly autoLampFactor: number;',
      '}',
      '',
      'export interface DaylightState {',
      '  readonly hour: number;',
      '  readonly sunAzimuthDeg: number;',
      '  readonly elevationDeg: number;',
      '  readonly lightDirection: readonly [number, number, number];',
      '  readonly isNight: boolean;',
      '  readonly sunColor: readonly [number, number, number];',
      '  readonly sunIntensity: number;',
      '  readonly skyZenithColor: readonly [number, number, number];',
      '  readonly skyHorizonColor: readonly [number, number, number];',
      '  readonly groundColor: readonly [number, number, number];',
      '  readonly ambientIntensity: number;',
      '  readonly hemisphereIntensity: number;',
      '  readonly bounceOff: boolean;',
      '  readonly lightDecay: number | null;',
      '  readonly lampIntensityScale: number;',
      '  readonly emissiveScale: number;',
      '  readonly glassEnvAttenuation: number;',
      '  readonly exposure: number | null;',
      '  readonly solarElevationDeg: number;',
      '  readonly solarAzimuthDeg: number;',
      '  readonly sunDirection: readonly [number, number, number];',
      '  readonly sunColorTempK: number;',
      '  readonly sunsetGlow: number;',
      '  readonly fogHorizonColor: readonly [number, number, number];',
      '  readonly autoLampFactor: number;',
      '  readonly skyAmbientFactor: number;',
      '  readonly lightMapIntensityScale: number;',
      '}',
      '',
      'export interface AdaptiveExposureConfig {',
      '  min?: number;',
      '  max?: number;',
      '  speed?: number;',
      '}',
      '',
      'export interface AdaptiveExposureStepResult {',
      '  readonly exposure: number;',
      '  readonly settled: boolean;',
      '}',
      '',
      'export declare class AdaptiveExposureController {',
      '  enabled: boolean;',
      '  minExposure: number;',
      '  maxExposure: number;',
      '  speed: number;',
      '  currentExposure: number;',
      '  targetExposure: number;',
      '  settled: boolean;',
      '  constructor(config?: AdaptiveExposureConfig);',
      '  configure(config: AdaptiveExposureConfig): void;',
      '  setMode(value: number | \'auto\'): void;',
      '  updateFromLuminance(keyLuminance: number): number;',
      '  updateFromRgba(rgba: Uint8Array | Uint8ClampedArray | Float32Array, isFloat?: boolean): number | null;',
      '  updateAnalytic(ambientIntensity: number, skyVisibility?: number): number;',
      '  step(dtSec: number): AdaptiveExposureStepResult;',
      '}',
      '',
      'export declare const AOBaker: {',
      '  bake(scene: any, options?: AOBakeOptions): AOBakeResult;',
      '  computeVertexAO(positions: Float32Array, normals: Float32Array, indices: Uint32Array | Uint16Array | null, options?: AOBakeOptions): Float32Array;',
      '  computeVertexIrradiance(positions: Float32Array, normals: Float32Array, indices: Uint32Array | Uint16Array | null, options?: AOBakeOptions): Float32Array;',
      '  subdivideGeometryAdaptive(geometry: any, options?: AOBakeOptions): any;',
      '};',
      '',
      'export declare const LIGHTING_BAKE_PRESETS: {',
      '  readonly daylight: Readonly<AOBakeOptions>;',
      '  readonly \'golden-hour\': Readonly<AOBakeOptions>;',
      '  readonly \'night-cove\': Readonly<AOBakeOptions>;',
      '  readonly studio: Readonly<AOBakeOptions>;',
      '};',
      '',
      'export declare function installLightingRuntime(): void;',
      'export declare function installLightmapShadows(): void;',
      'export declare function installLocalLightPool(): void;',
      'export declare function installAOBakerExtension(threeNs?: any, registry?: any): void;',
      'export declare function bakeUsdzMeshesAO(meshes: any[], options?: {intensity?: number; radius?: number | \'auto\'}): void;',
      'export declare const DAYLIGHT_PMREM_SCRUB_INTERVAL_MS: number;',
      'export declare function parseTimeOfDay(raw: unknown, solar?: SolarOptions | null): number | null;',
      'export declare function kelvinToLinearRgb(kelvin: number): [number, number, number];',
      'export declare function evaluateSolarElevationLighting(elevationDeg: number): SolarElevationLighting;',
      'export declare function solveSolarEvents(latitudeDeg: number, date?: string | number | null, northYawDeg?: number, longitudeDeg?: number, tzOffsetHours?: number): SolarEvents;',
      'export declare function isSolarEventName(raw: unknown): string | null;',
      'export declare function resolveSolarEventTime(name: string, solar?: SolarOptions | null): number | null;',
      'export declare function computeSolarPosition(opts: SolarOptions & {readonly timeOfDay: number}): SolarPosition;',
      'export declare function dayOfYearFromIsoDate(date?: string | number | null): number;',
      'export declare function isoDateFromDayOfYear(dayOfYear: number, year?: number): string;',
      'export declare function parseLightMapRole(raw: unknown): LightMapRole;',
      'export declare function tryParseLightMapRole(raw: unknown): LightMapRole | null;',
      'export declare function computeEffectiveLightmapIntensity(baseIntensity: number, role: LightMapRole | string | null | undefined, skyAmbientFactor: number, autoLampFactor: number, daylightLampsMode?: DaylightLampsMode, moodScale?: number | null): number;',
      'export declare function parseDaylightControlsMode(raw: unknown): DaylightControlsMode | null;',
      'export declare function formatHourHHMM(hour: number): string;',
      'export declare function formatCompassDirection(azimuthDeg: number): string;',
      'export declare function formatSolarSeason(dayOfYear: number, latitudeDeg?: number): string;',
      'export declare function createDaylightControls(mount: any, callbacks: Record<string, any>, initialMode?: DaylightControlsMode): {readonly root: any; readonly mount: any; sync(snap: any): void; dispose(): void} | null;',
      'export declare function parseMoodCatalog(raw: unknown): MoodCatalog;',
      'export declare function parseMoodPreset(raw: unknown, catalog?: MoodCatalog): MoodPreset | null;',
      'export declare function parseMoodLightOverride(raw: unknown): MoodLightOverride | undefined;',
      'export declare function parseRoleOverrides(raw: unknown): Record<string, MoodLightOverride> | undefined;',
      'export declare function parseLightMoodOverrides(raw: unknown): Record<string, MoodLightOverride>;',
      'export declare function parseLightMoodOverridesFromXR(xrRaw: unknown): Record<string, MoodLightOverride>;',
      'export declare function parseLightRoleFromXR(xrRaw: unknown): string | null;',
      'export declare function parseMoodBloomOverride(raw: unknown): MoodBloomOverride | null | undefined;',
      'export declare function parseMoodSkyOverride(raw: unknown): SkyOverride | undefined;',
      'export declare function parseMoodFogOverride(raw: unknown): FogOverride | null | undefined;',
      'export declare function mergeMoodSky(base: SkyOptions | null | undefined, override: SkyOverride | null | undefined): SkyOptions | null;',
      'export declare function mergeMoodFog(base: FogOptions | null | undefined, override: FogOverride | null | undefined): FogOptions | null;',
      'export declare function resolveMoodBloom(baseline: MoodBloomOverride | null | undefined, override: MoodBloomOverride | null | undefined): ResolvedBloomOptions | null;',
      'export declare function hasExplicitLightMoodOverride(role: string | null | undefined, perLightMoods: Readonly<Record<string, MoodLightOverride>> | null | undefined, moodName: string | null | undefined, preset: MoodPreset | null | undefined): boolean;',
      'export declare function shouldMuteAuthoredDirectionalLight(isDirectional: boolean, role: string | null | undefined, perLightMoods: Readonly<Record<string, MoodLightOverride>> | null | undefined, moodName: string | null | undefined, preset: MoodPreset | null | undefined): boolean;',
      'export declare function resolveEffectiveLightForMood(baseline: LightBaseline, role: string | null | undefined, perLightMoods: Readonly<Record<string, MoodLightOverride>> | null | undefined, moodName: string | null | undefined, preset: MoodPreset | null | undefined, globalLampFactor?: number, globalDecay?: number | null): ResolvedLightState;',
      'export declare const SUN_ACTIVE_EPS: number;',
      'export declare function isDirectionalSunActive(sunIntensity: number): boolean;',
      'export declare function evaluateDaylightState(rawHour: number, rawAzimuthDeg?: number, preset?: MoodPreset | null, solar?: SolarOptions | null): DaylightState;',
      'export declare function evaluateLampFactor(elevationDeg: number, mode: DaylightLampsMode, trait?: Record<string, any> | null): number;',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(tlDist, 'three-live-meshopt.d.ts'),
    [
      'export type MeshoptMode = "ATTRIBUTES" | "TRIANGLES" | "INDICES";',
      'export type MeshoptFilter = "NONE" | "OCTAHEDRAL" | "QUATERNION" | "EXPONENTIAL" | "COLOR";',
      'export interface MeshoptGLBContainer { bin: ArrayBuffer | ArrayBufferView; }',
      'export interface OfflineMeshoptDecoder {',
      '  readonly ready: Promise<void>;',
      '  readonly supported: boolean;',
      '  readonly isReady: boolean;',
      '  useWorkers(count: number): void;',
      '  decodeVertexBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array, filter?: MeshoptFilter): void;',
      '  decodeIndexBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array): void;',
      '  decodeIndexSequence(target: Uint8Array, count: number, size: number, source: Uint8Array): void;',
      '  decodeGltfBuffer(target: Uint8Array, count: number, size: number, source: Uint8Array, mode: MeshoptMode, filter?: MeshoptFilter): void;',
      '  decodeGltfBufferAsync(count: number, size: number, source: Uint8Array, mode: MeshoptMode, filter?: MeshoptFilter): Promise<Uint8Array>;',
      '  decodeBufferViews(gltf: any, glb: MeshoptGLBContainer): boolean;',
      '  decodePrimitive(gltf: unknown, primitive: unknown, bin: ArrayBuffer): void;',
      '}',
      'export interface EnableOfflineMeshoptOptions { force?: boolean; workers?: number; }',
      'export declare const MeshoptDecoder: any;',
      'export declare const offlineMeshoptDecoder: OfflineMeshoptDecoder;',
      'export declare function decodeMeshoptBufferViews(gltf: any, glb: MeshoptGLBContainer): boolean;',
      'export declare function enableOfflineMeshoptDecoder(options?: EnableOfflineMeshoptOptions): Promise<OfflineMeshoptDecoder>;',
      'export declare function disableOfflineMeshoptDecoder(): void;',
      'export declare function isOfflineMeshoptDecoderEnabled(): boolean;',
      'export default offlineMeshoptDecoder;',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
      path.join(tlDist, 'three-live-mirrors.d.ts'),
      [
        '// Copyright 2026 Google LLC',
        '// SPDX-License-Identifier: Apache-2.0',
        '',
        'export type PlanarMirrorFallbackReason =',
        '  | \'hidden\'',
        '  | \'xr-stereo\'',
        '  | \'back-facing\'',
        '  | \'out-of-range\'',
        '  | \'degenerate\'',
        '  | \'vram-budget\';',
        '',
        'export interface PlanarMirrorControllerConfig {',
        '  readonly maxVramBytes?: number;',
        '  readonly maxInactiveFrames?: number;',
        '  readonly webgpuShaderProvider?: {',
        '    createPlanarMirrorMaterial?(initialTexture: unknown, side: number): { material: unknown; setParams(texture: unknown, textureMatrixElements: ArrayLike<number>, tint: { readonly r: number; readonly g: number; readonly b: number }, fallbackColor: { readonly r: number; readonly g: number; readonly b: number }, worldNormal: { readonly x: number; readonly y: number; readonly z: number }, roughness: number, distFade: number, texelSizeX: number, texelSizeY: number, side: number): void; dispose(): void };',
        '    createPlanarMirrorFallbackMaterial?(initialColor: { readonly r: number; readonly g: number; readonly b: number }, side: number): { material: unknown; setColor(color: { readonly r: number; readonly g: number; readonly b: number }, side: number): void; dispose(): void };',
        '  };',
        '}',
        '',
        'export interface PlanarMirrorRendererCaps {',
        '  readonly isWebGPU: boolean;',
        '  readonly isWebGPUBackend: boolean;',
        '  readonly supportsMipmapsAndMsaa: boolean;',
        '  readonly hasHalfFloat: boolean;',
        '  readonly maxRenderbufferSize: number;',
        '  readonly maxAnisotropy: number;',
        '  readonly maxSamples: number;',
        '  readonly needsPostResolveMipmaps: boolean;',
        '}',
        '',
        'export interface PlanarMirrorGateResult {',
        '  readonly active: boolean;',
        '  readonly distance: number;',
        '  readonly signedDistance: number;',
        '  readonly reflectionWeight: number;',
        '  readonly fallbackReason?: PlanarMirrorFallbackReason;',
        '}',
        '',
        'export interface ReflectedCameraPose {',
        '  readonly position: [number, number, number];',
        '  readonly target: [number, number, number];',
        '  readonly up: [number, number, number];',
        '}',
        '',
        'export interface KooimaMirrorQuad {',
        '  readonly pa: [number, number, number];',
        '  readonly pb: [number, number, number];',
        '  readonly pc: [number, number, number];',
        '}',
        '',
        'export interface KooimaMirrorCameraResult {',
        '  readonly eye: [number, number, number];',
        '  readonly viewMatrix: Float32Array;',
        '  readonly projectionMatrix: Float32Array;',
        '  readonly textureMatrix: Float32Array;',
        '  readonly near: number;',
        '  readonly far: number;',
        '  readonly distanceToPlane: number;',
        '}',
        '',
        'export interface PlanarMirrorOptions {',
        '  readonly resolution: number;',
        '  readonly roughness: number;',
        '  readonly maxDistance: number;',
        '  readonly normal: [number, number, number];',
        '  readonly tint: string;',
        '  readonly samples: number;',
        '  readonly clipBias: number;',
        '  readonly maxBounces: 1 | 2;',
        '  readonly dirtyThreshold: number;',
        '  readonly anisotropy: number;',
        '  readonly fallbackColor?: string;',
        '}',
        '',
        'export interface PlanarMirrorThreeDeps {',
        '  readonly Color: new (...args: any[]) => any;',
        '  readonly FrontSide: number;',
        '  readonly HalfFloatType: number;',
        '  readonly LinearFilter: number;',
        '  readonly LinearMipmapLinearFilter: number;',
        '  readonly Matrix4: new (...args: any[]) => any;',
        '  readonly PerspectiveCamera: new (...args: any[]) => any;',
        '  readonly ShaderMaterial: new (...args: any[]) => any;',
        '  readonly UnsignedByteType: number;',
        '  readonly Vector3: new (...args: any[]) => any;',
        '  readonly WebGLRenderTarget: new (...args: any[]) => any;',
        '}',
        '',
        'export declare const MAX_PLANAR_MIRRORS_PER_SCENE: number;',
        'export declare const MAX_PLANAR_MIRROR_VRAM_BYTES: number;',
        'export declare const DEFAULT_MAX_INACTIVE_MIRROR_FRAMES: number;',
        'export declare function installPlanarMirrors(): void;',
        'export declare function resolvePlanarMirrorRendererCaps(renderer: any): PlanarMirrorRendererCaps;',
        'export declare function computeMirrorRenderTargetSize(',
        '  resolution: number,',
        '  worldWidth: number,',
        '  worldHeight: number,',
        '  maxRenderbufferSize?: number,',
        '  minDim?: number,',
        '): [number, number];',
        'export declare function halveMirrorRenderTargetSize(',
        '  width: number,',
        '  height: number,',
        '  minDim?: number,',
        '): [number, number];',
        'export declare function estimateMirrorRenderTargetBytes(',
        '  width: number,',
        '  height: number,',
        '  samples: number,',
        '  hasMipmaps?: boolean,',
        '  hasHalfFloat?: boolean,',
        '): number;',
        'export declare function isQuadVisibleInMirrorFrustum(',
        '  parentQuad: KooimaMirrorQuad,',
        '  parentKooima: KooimaMirrorCameraResult,',
        '  siblingQuad: KooimaMirrorQuad,',
        '  depthZeroToOne?: boolean,',
        '): boolean;',
        'export declare function computeDepth2SiblingKooimaCamera(',
        '  parentKooima: KooimaMirrorCameraResult,',
        '  parentQuad: KooimaMirrorQuad,',
        '  siblingQuad: KooimaMirrorQuad,',
        '  siblingClipBias?: number,',
        '  far?: number,',
        '  depthZeroToOne?: boolean,',
        '): KooimaMirrorCameraResult | null;',
        'export declare function computeDepth2ReflectedCameraTransform(',
        '  parentPose: ReflectedCameraPose,',
        '  siblingCenter: readonly [number, number, number],',
        '  siblingNormal: readonly [number, number, number],',
        '): ReflectedCameraPose;',
        'export declare function computeKooimaMirrorCamera(',
        '  eyePos: readonly [number, number, number],',
        '  pa: readonly [number, number, number],',
        '  pb: readonly [number, number, number],',
        '  pc: readonly [number, number, number],',
        '  clipBias?: number,',
        '  far?: number,',
        '  depthZeroToOne?: boolean,',
        '): KooimaMirrorCameraResult | null;',
        'export declare function buildPlanarReflectionMatrix(',
        '  planePoint: readonly [number, number, number],',
        '  planeNormal: readonly [number, number, number],',
        '): Float32Array;',
        'export declare function computeReflectedCameraTransform(',
        '  cameraPos: readonly [number, number, number],',
        '  cameraForward: readonly [number, number, number],',
        '  cameraUp: readonly [number, number, number],',
        '  planePoint: readonly [number, number, number],',
        '  planeNormal: readonly [number, number, number],',
        '): ReflectedCameraPose;',
        'export declare function applyObliqueClipPlane(',
        '  projElements: ArrayLike<number>,',
        '  viewElements: ArrayLike<number>,',
        '  planePoint: readonly [number, number, number],',
        '  planeNormal: readonly [number, number, number],',
        '  clipBias?: number,',
        '  depthZeroToOne?: boolean,',
        '): Float32Array;',
        'export declare function evaluatePlanarMirrorGate(',
        '  cameraPos: readonly [number, number, number],',
        '  mirrorCenter: readonly [number, number, number],',
        '  mirrorNormal: readonly [number, number, number],',
        '  options: PlanarMirrorOptions,',
        '  visible: boolean,',
        '  isStereoXR: boolean,',
        '): PlanarMirrorGateResult;',
        '',
        'export declare class PlanarMirrorControllerCore {',
        '  readonly count: number;',
        '  readonly isDormant: boolean;',
        '  readonly lastActiveCount: number;',
        '  readonly lastRenderedCount: number;',
        '  readonly vramUsageBytes: number;',
        '  readonly maxVramBytes: number;',
        '  readonly evictionCount: number;',
        '  constructor(threeDeps: PlanarMirrorThreeDeps, config?: PlanarMirrorControllerConfig);',
        '  invalidate(): void;',
        '  releaseInactiveTargets(): number;',
        '  collectFromScene(root: any, gltf?: any): number;',
        '  render(',
        '    renderer: any,',
        '    scene: any,',
        '    camera: any,',
        '    isStereoOrXR?: boolean,',
        '    depthZeroToOne?: boolean,',
        '  ): number;',
        '  dispose(): void;',
        '}',
        '',
      ].join('\n'),
  );
  fs.writeFileSync(
      path.join(tlDist, 'three-live-postprocessing.d.ts'),
      [
        '// Copyright 2026 Google LLC',
        '// SPDX-License-Identifier: Apache-2.0',
        '',
        'export interface BloomTraitOptions {',
        '  readonly strength: number;',
        '  readonly threshold: number;',
        '  readonly radius: number;',
        '}',
        'export interface OutlineTraitOptions {',
        '  readonly color: string;',
        '  readonly thickness: number;',
        '  readonly pulse: boolean;',
        '}',
        'export interface PostProcessingViewerLike {',
        '  container?: HTMLElement | null;',
        '  meshes?: Array<any>;',
        '  getSelectedMeshes?: () => string[];',
        '}',
        'export interface PostProcessingThreeDeps {',
        '  readonly AddEquation: number;',
        '  readonly BackSide: number;',
        '  readonly ClampToEdgeWrapping: number;',
        '  readonly CustomBlending: number;',
        '  readonly FramebufferTexture: new (w: number, h: number) => any;',
        '  readonly InstancedMesh: new (geo: any, mat: any, count: number) => any;',
        '  readonly LessEqualDepth: number;',
        '  readonly LinearFilter: number;',
        '  readonly Mesh: new (geo: any, mat?: any) => any;',
        '  readonly NoBlending: number;',
        '  readonly NoColorSpace: string;',
        '  readonly OneFactor: number;',
        '  readonly OneMinusSrcAlphaFactor: number;',
        '  readonly OrthographicCamera: new (l: number, r: number, t: number, b: number, n: number, f: number) => any;',
        '  readonly PlaneGeometry: new (w: number, h: number) => any;',
        '  readonly Scene: new () => any;',
        '  readonly ShaderMaterial: new (params: any) => any;',
        '  readonly SkinnedMesh: new (geo: any, mat: any) => any;',
        '  readonly Vector2: new (x?: number, y?: number) => any;',
        '  readonly Vector4: new (x?: number, y?: number, z?: number, w?: number) => any;',
        '  readonly WebGLRenderTarget: new (w: number, h: number, opts?: any) => any;',
        '}',
        'export declare function installPostProcessing(): void;',
        'export declare function parseHexRgb(',
        '  hex: string,',
        '  fallback?: readonly [number, number, number],',
        '): [number, number, number];',
        'export declare function evaluateKawaseBloom(',
        '  rgb: readonly [number, number, number],',
        '  strength: number,',
        '  threshold?: number,',
        '  softKnee?: number,',
        '): [number, number, number];',
        'export declare function computeOutlineClipOffset(',
        '  clipNormalXY: readonly [number, number],',
        '  clipW: number,',
        '  thicknessPx: number,',
        '  viewportSize: readonly [number, number],',
        '): [number, number];',
        'export declare function resolveViewerBloom(',
        '  viewer: PostProcessingViewerLike,',
        '): BloomTraitOptions | null;',
        'export declare function parseHostOutlineAttribute(',
        '  rawOutline: string | null,',
        '  fallbackColor: string,',
        '): OutlineTraitOptions | null;',
        'export declare function isHostOutlineStagingMesh(name: string): boolean;',
        'export declare function resolveMeshOutline(',
        '  viewer: PostProcessingViewerLike,',
        '  mesh: any,',
        '): OutlineTraitOptions | null;',
        'export declare class ThreePostProcessingControllerCore {',
        '  readonly activeOutlineCount: number;',
        '  readonly hasPulsingOutline: boolean;',
        '  readonly activeBloom: BloomTraitOptions | null;',
        '  constructor(threeDeps: PostProcessingThreeDeps);',
        '  renderOutlines(',
        '    viewer: PostProcessingViewerLike,',
        '    renderer: any,',
        '    camera: any,',
        '    vpWidth: number,',
        '    vpHeight: number,',
        '    resolveSourceObject: (entry: any) => any,',
        '    clippingPlanes: any[] | null,',
        '  ): number;',
        '  renderBloom(',
        '    viewer: PostProcessingViewerLike,',
        '    renderer: any,',
        '    width: number,',
        '    height: number,',
        '    bypass: boolean,',
        '  ): BloomTraitOptions | null;',
        '  clearScene(): void;',
        '  dispose(): void;',
        '}',
        '',
      ].join('\n'),
  );
  fs.writeFileSync(
      path.join(tlDist, 'three-live-extra-model.d.ts'),
      [
        '// Copyright 2026 Google LLC',
        '// SPDX-License-Identifier: Apache-2.0',
        '',
        'import type {GLBData} from \'./types-sandbox/glb-utils\';',
        '',
        'export interface ExtraModelChangedDetail {',
        '  srcChanged: boolean;',
        '  src: string | null;',
        '  offset: string;',
        '  orientation: string;',
        '  scale: string;',
        '  animationName: string | null;',
        '  background: boolean;',
        '}',
        'export declare class ExtraModelElement extends HTMLElement {',
        '  static get is(): string;',
        '  static get observedAttributes(): string[];',
        '  model?: any;',
        '  src: string | null;',
        '  offset: string;',
        '  orientation: string;',
        '  scale: string;',
        '  animationName: string | null;',
        '  background: boolean;',
        '  attributeChangedCallback(name: string, oldVal: string | null, newVal: string | null): void;',
        '}',
        'export declare function parseExtraVec3(',
        '  raw: string | null | undefined,',
        '  def: number,',
        '  allowScalar?: boolean,',
        '): [number, number, number];',
        'export declare function eulerYXZToQuat(',
        '  rx: number,',
        '  ry: number,',
        '  rz: number,',
        '): [number, number, number, number];',
        'export declare function defineExtraModel(): void;',
        'export declare function installExtraModel(): void;',
        'export declare function mergeGLBModels(',
        '  entries: Array<{',
        '    glb: GLBData;',
        '    offset?: [number, number, number];',
        '    orientation?: [number, number, number];',
        '    scale?: [number, number, number];',
        '  }>,',
        '): GLBData;',
        '',
      ].join('\n'),
  );
  fs.writeFileSync(
      path.join(tlDist, 'three-live-interactivity.d.ts'),
      [
        '// Copyright 2026 Google LLC',
        '// SPDX-License-Identifier: Apache-2.0',
        '',
        'export declare const MAX_GRAPH_NODES: number;',
        'export declare const MAX_VARIABLES: number;',
        'export declare const MAX_STEPS_PER_INVOCATION: number;',
        'export declare const MAX_ACTIVE_TWEENS: number;',
        'export declare const MAX_ACTIVE_DELAYS: number;',
        'export type InteractivityValue = boolean | number | string | number[] | undefined;',
        'export interface InteractivityFlowTarget { readonly node: number; readonly socket?: string; }',
        'export interface InteractivityValueSocket { readonly node?: number; readonly socket?: string; readonly value?: InteractivityValue; readonly type?: number; }',
        'export interface InteractivityNode { readonly declaration?: number; readonly op?: string; readonly configuration?: Record<string, unknown>; readonly values?: Record<string, InteractivityValueSocket | InteractivityValue>; readonly flows?: Record<string, InteractivityFlowTarget>; }',
        'export interface InteractivityDeclaration { readonly op: string; readonly inputValueSockets?: Record<string, unknown>; readonly outputValueSockets?: Record<string, unknown>; }',
        'export interface InteractivityVariableDef { readonly id?: string; readonly name?: string; readonly type?: number | string; readonly value?: InteractivityValue; }',
        'export interface InteractivityEventDef { readonly id: string; readonly values?: Record<string, unknown>; }',
        'export interface InteractivityGraph { readonly declarations?: readonly InteractivityDeclaration[]; readonly nodes?: readonly InteractivityNode[]; readonly variables?: readonly InteractivityVariableDef[]; readonly events?: readonly InteractivityEventDef[]; readonly types?: readonly unknown[]; }',
        'export interface InteractivityVMState { readonly v: 1; readonly vars: Array<[string | number, InteractivityValue]>; readonly outputs: Array<[number, Record<string, InteractivityValue>]>; readonly doN: Array<[number, number]>; readonly waitAll: Array<[number, string[]]>; readonly throttles: Array<[number, number]>; readonly multiGates: Array<[number, number]>; readonly tweens: unknown[]; readonly delays: unknown[]; readonly nextDelayId: number; readonly elapsed: number; readonly writes: Array<[string, InteractivityValue]>; readonly graphKey: string; }',
        'export declare function parseSafeGltfPointer(pointer: string): { readonly segments: readonly string[]; } | null;',
        'export declare class InteractivityVM {',
        '  readonly fireOnStart: () => void;',
        '  readonly fireOnSelect: (hit: any) => void;',
        '  readonly receiveCustomEvent: (eventIdOrIndex: string | number, payload?: Record<string, InteractivityValue>) => void;',
        '  readonly tick: (dt: number) => void;',
        '  readonly dispose: () => void;',
        '  readonly exportState: () => InteractivityVMState;',
        '  readonly importState: (state: InteractivityVMState) => void;',
        '  readonly readScenePointer: (pointer: string) => InteractivityValue;',
        '  readonly writeScenePointer: (pointer: string, value: InteractivityValue) => boolean;',
        '  onNodeTransformChange?: (nodeIndex: number, trs: { translation: number[]; rotation: number[]; scale: number[]; worldMatrix?: Float32Array }) => void;',
        '  constructor(viewer: any, gltf: any, graph: InteractivityGraph);',
        '}',
        'export declare function installInteractivity(): void;',
        'export declare function installInteractivityTrsSync(): void;',
        'export declare function installMeshHover(): void;',
        'export declare function getInteractivityVM(viewerOrElement: any): InteractivityVM | undefined;',
        'export declare function sendInteractivityEvent(viewerOrElement: any, eventIdOrIndex: string | number, values?: Record<string, InteractivityValue>): boolean;',
        'export declare const interactivityPlugin: { readonly name: string; sendInteractivityEvent: typeof sendInteractivityEvent; getInteractivityVM: typeof getInteractivityVM; onRegister?(): void; onLoadModel?(viewer: any, gltf: any): void; captureViewerState?(viewer: any): unknown; restoreViewerState?(viewer: any, state: unknown): void; onClearScene?(viewer: any): void; onMeshSelect?(viewer: any, hit: any): void; onUpdate?(viewer: any, dt: number): void; needsContinuousFrame?(viewer: any): boolean; onDestroy?(gl: any, viewer: any): void; };',
        'export interface ThreeInteractivityEvent { readonly id: string; readonly values: Readonly<Record<string, InteractivityValue>>; }',
        'export type ThreeInteractivityEventListener = (event: ThreeInteractivityEvent) => void;',
        'export interface ThreeSelectHitLike { readonly object?: { name?: string; userData?: Record<string, unknown>; parent?: unknown }; readonly point?: { x: number; y: number; z: number } | readonly number[]; readonly face?: { normal?: { x: number; y: number; z: number } } | null; readonly distance?: number; readonly nodeIndex?: number; readonly meshIndex?: number; readonly meshName?: string; }',
        'export interface ThreeInteractivityBinding { readonly gltf: any; readonly nodes: readonly any[]; readonly materials: readonly any[]; readonly root: any; readonly animations?: readonly any[]; readonly THREE?: any; }',
        'export declare class ThreeInteractivityRuntime {',
        '  constructor(binding: ThreeInteractivityBinding, graph: InteractivityGraph);',
        '  start(): void;',
        '  tick(dt: number): void;',
        '  select(target: string | ThreeSelectHitLike | { isObject3D?: boolean; name?: string; userData?: Record<string, any> }): void;',
        '  sendEvent(eventIdOrIndex: string | number, values?: Record<string, InteractivityValue>): void;',
        '  onEvent(listener: ThreeInteractivityEventListener): () => void;',
        '  readPointer(pointer: string): InteractivityValue;',
        '  syncToThree(): void;',
        '  dispose(): void;',
        '}',
        'export declare function createThreeInteractivityRuntime(binding: ThreeInteractivityBinding): ThreeInteractivityRuntime | null;',
        '',
      ].join('\n'),
  );
  for (const [, outBase] of xrPluginTargets) {
    fs.writeFileSync(path.join(tlDist, `${outBase}.d.ts`), rootDts);
  }
  fs.writeFileSync(
      path.join(tlDist, 'three-live-compiler-bundle.d.ts'), rootDts);

  // Every bundle must be final before post-build assertions or dist/ copies.
  await flushPostMinify();

  // Sync to root dist/ and examples
  if (!fs.existsSync(DIST_DIR)) {
    fs.mkdirSync(DIST_DIR, { recursive: true });
  }
  fs.copyFileSync(
      path.join(tlDist, 'three-live-compiler-bundle.min.js'),
      path.join(DIST_DIR, 'three-live-compiler-bundle.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'engine-requirements.json'),
      path.join(DIST_DIR, 'engine-requirements.json'));
  const sandboxHtmlSrc =
      path.join(THREE_LIVE_DIR, 'src/three-live-sandbox.html');
  fs.copyFileSync(sandboxHtmlSrc, path.join(tlDist, 'three-live-sandbox.html'));
  fs.copyFileSync(
      sandboxHtmlSrc, path.join(DIST_DIR, 'three-live-sandbox.html'));
  const cliLauncherSrc = path.join(ROOT_DIR, 'bin/three-live-cli.js');
  if (fs.existsSync(cliLauncherSrc)) {
    const cliLauncherDst = path.join(tlDist, 'three-live-cli.js');
    fs.copyFileSync(cliLauncherSrc, cliLauncherDst);
    try {
      fs.chmodSync(cliLauncherDst, 0o755);
    } catch (_) {
    }
  }
  fs.copyFileSync(
      path.join(tlDist, 'three-live.min.js'),
      path.join(DIST_DIR, 'three-live.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-viewer.min.js'),
      path.join(DIST_DIR, 'three-live-viewer.min.js'));
  if (fs.existsSync(path.join(tlDist, 'three-live-webgpu.min.js'))) {
    fs.copyFileSync(
        path.join(tlDist, 'three-live-webgpu.min.js'),
        path.join(DIST_DIR, 'three-live-webgpu.min.js'));
  }
  fs.copyFileSync(
      path.join(tlDist, 'three-live-studio.min.js'),
      path.join(DIST_DIR, 'three-live-studio.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-cad.min.js'),
      path.join(DIST_DIR, 'three-live-cad.min.js'));
  for (const [, outBase] of kitTargets) {
    fs.copyFileSync(
        path.join(tlDist, `${outBase}.min.js`),
        path.join(DIST_DIR, `${outBase}.min.js`));
  }
  fs.copyFileSync(
      path.join(tlDist, 'three-live-procedural.min.js'),
      path.join(DIST_DIR, 'three-live-procedural.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-animation.min.js'),
      path.join(DIST_DIR, 'three-live-animation.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-ai.min.js'),
      path.join(DIST_DIR, 'three-live-ai.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-assets.min.js'),
      path.join(DIST_DIR, 'three-live-assets.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-edits.min.js'),
      path.join(DIST_DIR, 'three-live-edits.min.js'));
  for (const name of [
    'three-live-sandbox.min.js',
    'three-live-r3f.min.js',
    'three-live-sandbox-edits.min.js',
    'three-live-sandbox-ai.min.js',
    'three-live-sandbox-engine.min.js',
  ]) {
    fs.copyFileSync(path.join(tlDist, name), path.join(DIST_DIR, name));
  }
  fs.copyFileSync(
      path.join(tlDist, 'three-live-walkthrough.min.js'),
      path.join(DIST_DIR, 'three-live-walkthrough.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-lighting.min.js'),
      path.join(DIST_DIR, 'three-live-lighting.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-meshopt.min.js'),
      path.join(DIST_DIR, 'three-live-meshopt.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-mirrors.min.js'),
      path.join(DIST_DIR, 'three-live-mirrors.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-postprocessing.min.js'),
      path.join(DIST_DIR, 'three-live-postprocessing.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-interactivity.min.js'),
      path.join(DIST_DIR, 'three-live-interactivity.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-extra-model.min.js'),
      path.join(DIST_DIR, 'three-live-extra-model.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-layers.min.js'),
      path.join(DIST_DIR, 'three-live-layers.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-section.min.js'),
      path.join(DIST_DIR, 'three-live-section.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-explode.min.js'),
      path.join(DIST_DIR, 'three-live-explode.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-measure.min.js'),
      path.join(DIST_DIR, 'three-live-measure.min.js'));
  fs.copyFileSync(
      path.join(tlDist, 'three-live-tsl.min.js'),
      path.join(DIST_DIR, 'three-live-tsl.min.js'));
  for (const [, outBase] of xrPluginTargets) {
    fs.copyFileSync(
        path.join(tlDist, `${outBase}.min.js`),
        path.join(DIST_DIR, `${outBase}.min.js`));
  }
  fs.copyFileSync(
      path.join(tlDist, 'three-live-full.min.js'),
      path.join(DIST_DIR, 'three-live-full.min.js'));
  if (fs.existsSync(path.join(tlDist, 'three-live-full-webgpu.min.js'))) {
    fs.copyFileSync(
        path.join(tlDist, 'three-live-full-webgpu.min.js'),
        path.join(DIST_DIR, 'three-live-full-webgpu.min.js'));
  }

  try {
    fs.mkdirSync('/tmp/three-live-cache', { recursive: true });
    fs.copyFileSync(
        path.join(tlDist, 'three-live.min.js'),
        '/tmp/three-live-cache/three-live.js');
  } catch (e) {
    // Ignore /tmp write errors if any
  }
}

/**
 * Prints raw and gzipped sizes for every published bundle and enforces internal
 * CI gzip ceilings to catch accidental bundle regressions.
 */
function reportSizes() {
  const zlib = require('zlib');
  console.log('\n============================= Bundle Size Report =============================');
  console.log('Asset                                      Raw Size     Gzip Size     Budget');
  console.log('------------------------------------------------------------------------------');
  const files = [
    // Ratcheted to actual + ~1 KB after Viewer Slim Tier 3 (278.9 KB gz; moved
    // resource-lru-cache, adaptive-quality, extra-model, section-plane, and
    // raw-image behind shared-registry hosts while keeping glbToUSDZ, and
    // compiled out WebGPU-only branches in WebGL2 bundles via THREE_LIVE_WEBGPU).
    // Strictly below the <model-viewer> 284.3 KB gz ceiling (enforced below
    // without integer rounding). Raising it needs an explicit "viewer budget"
    // note in the PR; `node scripts/viewer-size-report.mjs` shows per-module bytes.
    // +0.7 KB gz for Orbit keyboard WASD+Q/E smooth pan/dolly, Shift+Arrows pan, modifier guard, & single-viewer focus routing (280.4 KB gz, still 3.9 KB below 284.3 KB <model-viewer> ceiling).
    {name: 'three-live-viewer.min.js', budgetKb: '283', noMangleBudgetKb: '285', noTerserBudgetKb: '292'},
    // Viewer Slim Tier 1 & Tier 3: the plugin-host seam (registry hooks for the
    // animated USD writer, KHR_animation_pointer, MOZ_lightmap, resource LRU,
    // adaptive quality, <extra-model>, section-plane, and raw-image) costs
    // ~0.4–0.7 KB gz in bundles that ship every host, in exchange for −12 KB
    // (Tier 1) and −5.7 KB (Tier 3) gz in three-live-viewer.min.js.
    // +1.5 KB gz for per-room reflection probes + ~1.5 KB gz for dual additive lightmaps
    // (`three-live/lighting`; 0 B in `three-live-viewer.min.js`).
    // +1.5 KB gz for persistent WebGPU scene.environmentNode, observer epoch hook, & shared dual-lightmap refs.
    // +0.7 KB gz for Orbit keyboard pan/dolly & modifier guard.
    // +0.4 KB gz for WebGPU GPUDevice.lost -> WebGL2 recovery, pre-render size sync, & visualViewport resize listener.
    {name: 'three-live-webgpu.min.js', budgetKb: '460', noMangleBudgetKb: '462', noTerserBudgetKb: '473'},
    {name: 'three-live.min.js', budgetKb: '510', noMangleBudgetKb: '513', noTerserBudgetKb: '524'},
    {name: 'three-live-studio.min.js', budgetKb: '28'},
    {name: 'three-live-cad.min.js', budgetKb: '22'},
    {name: 'three-live-kit-mechanical.min.js', budgetKb: '20'},
    {name: 'three-live-kit-architecture.min.js', budgetKb: '69'},
    {name: 'three-live-kit-industrial.min.js', budgetKb: '18'},
    {name: 'three-live-kit-science.min.js', budgetKb: '38'},
    {name: 'three-live-kit-interior.min.js', budgetKb: '59'},
    {name: 'three-live-kit-landscape.min.js', budgetKb: '35'},
    {name: 'three-live-kit-furniture.min.js', budgetKb: '30'},
    {name: 'three-live-kits.min.js', budgetKb: '263'},
    {name: 'three-live-procedural.min.js', budgetKb: '40'},
    {name: 'three-live-animation.min.js', budgetKb: '17'},
    {name: 'three-live-ai.min.js', budgetKb: '35'},
    {name: 'three-live-assets.min.js', budgetKb: '18'},
    {name: 'three-live-edits.min.js', budgetKb: '14'},
    {name: 'three-live-sandbox.min.js', budgetKb: '38', noTerserBudgetKb: '40'},
    // +0.1 KB gz for separate engine-load and script time limits.
    {name: 'three-live-r3f.min.js', budgetKb: '39', noTerserBudgetKb: '40'},
    {name: 'three-live-sandbox-edits.min.js', budgetKb: '14'},
    {name: 'three-live-sandbox-ai.min.js', budgetKb: '8'},
    {name: 'three-live-sandbox-engine.min.js', budgetKb: '219', noTerserBudgetKb: '222'},
    {name: 'three-live-walkthrough.min.js', budgetKb: '25', noMangleBudgetKb: '26', noTerserBudgetKb: '26'},
    {name: 'three-live-lighting.min.js', budgetKb: '50', noTerserBudgetKb: '52'},
    {name: 'three-live-meshopt.min.js', budgetKb: '12'},
    {name: 'three-live-mirrors.min.js', budgetKb: '17', noTerserBudgetKb: '19'},
    {name: 'three-live-postprocessing.min.js', budgetKb: '7'},
    // Viewer Slim Tier 2: hover raycasting (mesh-hover), _matDirty material
    // mirroring, posed-clip sync, and onTick supersede checks moved here from the
    // viewer core (+0.8 KB gz).
    {name: 'three-live-interactivity.min.js', budgetKb: '16', noMangleBudgetKb: '17', noTerserBudgetKb: '17'},
    {name: 'three-live-extra-model.min.js', budgetKb: '6'},
    {name: 'three-live-layers.min.js', budgetKb: '9'},
    {name: 'three-live-section.min.js', budgetKb: '4'},
    {name: 'three-live-explode.min.js', budgetKb: '12'},
    {name: 'three-live-measure.min.js', budgetKb: '16'},
    {name: 'three-live-tsl.min.js', budgetKb: '40'},
    // Viewer Slim Tier 3: +0.35 KB gz for the 5 shared-registry host wrappers
    // (main had 0.13 KB headroom at 649.87 KB gz).
    // +1.5 KB gz for per-room reflection probes + ~1.5 KB gz for dual additive lightmaps
    // (`three-live/lighting`; 0 B in `three-live-viewer.min.js`).
    // +0.3 KB gz in full (lightmap clone deduplication + probe pool camera fix) and +1.5 KB gz in full-webgpu.
    // +0.7 KB gz for Orbit keyboard pan/dolly & modifier guard.
    // +0.6 KB gz for robust batched/instanced solid section caps (opposing-seam cancellation, open-hair peel, corner split).
    // +0.3 KB gz for WebXR rendering into the session's own framebuffer and the WebGL swap during sessions.
    // +1.4 KB gz for self-contained scenes[0].extras.threeLive defaults, strict allowlist sanitizer, and FOV reset parity.
    {name: 'three-live-full.min.js', budgetKb: '661', noMangleBudgetKb: '664', noTerserBudgetKb: '683'},
    // +0.1 KB gz for antialias opt-out on low quality/fallback & pausing adaptive exposure on low quality (778.0 KB gz).
    {name: 'three-live-full-webgpu.min.js', budgetKb: '779', noMangleBudgetKb: '784', noTerserBudgetKb: '804'},
    {name: 'three-live-compiler-bundle.min.js', budgetKb: '407'},
    {name: 'three-live-xr.min.js', budgetKb: '47', noTerserBudgetKb: '48'},
    // +0.7 KB gz: XRHeightfieldPhysics extends XRPhysics, which now collides with scene meshes and tosses on tap.
    // Main sits at ~10.98 KB gz, so the near-touch occluder / look-back expiry
    // fixes have no headroom left under 11; 12 is the next integer budget.
    {name: 'three-live-xr-sensors.min.js', budgetKb: '12'},
    {name: 'three-live-spatial.min.js', budgetKb: '73', noMangleBudgetKb: '74', noTerserBudgetKb: '76'},
    {name: 'three-live-sim.min.js', budgetKb: '32', noTerserBudgetKb: '33'},
    {name: 'three-live-splat-webgpu.min.js', budgetKb: '14', noTerserBudgetKb: '15'},
  ];
  const failures = [];
  if (!postMinify.terserApplied) {
    console.log('(terser post-pass did not run: using the esbuild-only budgets)');
  } else if (!postMinify.privatesMangled) {
    console.log('(private property mangling did not run: using the unmangled budgets)');
  }
  for (const f of files) {
    const filePath = path.join(DIST_DIR, f.name);
    const label = `dist/${f.name}`;
    const budgetKb = !postMinify.terserApplied && f.noTerserBudgetKb ?
        f.noTerserBudgetKb :
        (!postMinify.privatesMangled && f.noMangleBudgetKb ?
            f.noMangleBudgetKb : f.budgetKb);
    // Kept as a string so the label matches the README text exactly.
    const budgetLabel = `< ${budgetKb} KB gz`;
    if (!fs.existsSync(filePath)) {
      console.log(`${label.padEnd(42)} ${'MISSING'.padStart(9)}     ${''.padStart(9)}     ${budgetLabel}`);
      failures.push(`${label} was not built`);
      continue;
    }
    const raw = fs.readFileSync(filePath);
    const gz = zlib.gzipSync(raw, {level: 9});
    const gzKbValue = gz.length / 1024;
    const rawKb = (raw.length / 1024).toFixed(1).padStart(6) + ' KB';
    const gzKb = gzKbValue.toFixed(1).padStart(6) + ' KB';
    const overBudget = gzKbValue >= parseFloat(budgetKb);
    console.log(
        `${label.padEnd(42)} ${rawKb}     ${gzKb}     ${budgetLabel}` +
        (overBudget ? '  OVER BUDGET' : ''));
    if (overBudget) {
      failures.push(
          `${label} is ${gzKbValue.toFixed(1)} KB gz (budget ${budgetLabel})`);
    }
    if (f.name === 'three-live-viewer.min.js' &&
        postMinify.terserApplied && postMinify.privatesMangled) {
      const MODEL_VIEWER_CEILING_KB = 284.3;
      if (parseFloat(f.budgetKb) > MODEL_VIEWER_CEILING_KB) {
        failures.push(
            `${label} configured budget (${f.budgetKb} KB) exceeds the ` +
            `<model-viewer> ceiling (${MODEL_VIEWER_CEILING_KB} KB gz)`);
      }
      if (gzKbValue >= MODEL_VIEWER_CEILING_KB) {
        failures.push(
            `${label} is ${gzKbValue.toFixed(2)} KB gz (must stay < ` +
            `<model-viewer> ceiling ${MODEL_VIEWER_CEILING_KB} KB gz)`);
      }
    }
  }
  console.log('==============================================================================\n');
  // <three-live> never requests WebXR depth, so its bundles must not carry the
  // depth-occlusion shader (installed only by three-live-xr-sensors).
  for (const name
           of ['three-live-viewer.min.js',
               'three-live.min.js',
               'three-live-full.min.js',
  ]) {
    const filePath = path.join(DIST_DIR, name);
    if (fs.existsSync(filePath) &&
        fs.readFileSync(filePath, 'utf8').includes('uXrDepthTex')) {
      failures.push(`dist/${name} unexpectedly bundles WebXR depth occlusion`);
    }
  }
  // Core <three-live> viewer/author bundles must not carry
  // shadowMapsPlugin unless studio, webgpu, or full is loaded.
  for (const name
           of ['three-live-viewer.min.js',
               'three-live.min.js',
  ]) {
    const filePath = path.join(DIST_DIR, name);
    if (fs.existsSync(filePath) &&
        fs.readFileSync(filePath, 'utf8').includes('uShadowMap')) {
      failures.push(`dist/${name} unexpectedly bundles shadowMapsPlugin`);
    }
  }
  // Lean three-live-viewer must not bundle planar mirrors or XR/script-host code
  // moved behind getSharedRegistry() hooks.
  {
    const viewerPath = path.join(DIST_DIR, 'three-live-viewer.min.js');
    if (fs.existsSync(viewerPath)) {
      const vText = fs.readFileSync(viewerPath, 'utf8');
      for (const [sentinel, label] of [
        ['uDistFade', 'planar mirrors (three-live-mirrors)'],
        ['__three_live_world_space__', 'XR synthetic mesh host'],
        ['xrEstimateDirLight', 'WebXR light probe host'],
        ['CLIENT_SCRIPTS_DISABLED', 'script-host error strings'],
        ['uOutlineThickness', 'postprocessing outline shader (three-live-postprocessing)'],
        ['uBloomTex', 'postprocessing bloom shader (three-live-postprocessing)'],
        ['__three_live_daylight_sky__', 'procedural daylight sky dome (three-live-lighting)'],
        ['eqTimeMinutes', 'geographic solar ephemeris (three-live-lighting)'],
        ['solveSolarEvents', 'analytical solar event solver (three-live-lighting)'],
        ['evaluateSolarElevationLighting', 'continuous solar elevation curves (three-live-lighting)'],
        ['kelvinToLinearRgb', 'Planckian solar color temperature curve (three-live-lighting)'],
        ['tl-daylight-controls', 'floating daylight scrubber UI (three-live-lighting)'],
        ['skyHorizonColor', 'declarative mood preset parser (three-live-lighting)'],
        ['glassEnvAttenuation', 'declarative mood preset evaluator (three-live-lighting)'],
        ['updateFromRgba', 'adaptive exposure controller (three-live-lighting)'],
        ['MAX_GRAPH_NODES', 'KHR_interactivity VM (three-live-interactivity)'],
        ['__three_live_native_material_preset__', 'procedural preset kernels (three-live-procedural)'],
        ['ProceduralTexture: unknown preset', 'procedural material presets (three-live-procedural)'],
        ['__tlProceduralRecipe', 'procedural recipe tagger (three-live-procedural)'],
        ['herringbone', 'procedural preset table (three-live-procedural)'],
        ['subwayTile', 'procedural preset table (three-live-procedural)'],
        ['brushedMetal', 'procedural preset table (three-live-procedural)'],
        ['modelByteCache', 'model/env LRU cache host (resource-lru-cache)'],
        ['AdaptiveQualityController', 'adaptive quality controller (adaptive-quality)'],
        ['ExtraModelElement', '<extra-model> custom element (extra-model)'],
        ['defineExtraModel', '<extra-model> registration (extra-model)'],
        ['data:image/png;base64,', 'raw-image PNG encoder (raw-image)'],
      ]) {
        if (vText.includes(sentinel)) {
          failures.push(`dist/three-live-viewer.min.js unexpectedly bundles ${label} (${sentinel})`);
        }
      }
    }
    const bundlerPath = path.join(THREE_LIVE_DIR, 'dist/three-live-viewer.bundler.mjs');
    if (fs.existsSync(bundlerPath)) {
      const bText = fs.readFileSync(bundlerPath, 'utf8');
      for (const [sentinel, label] of [
        ['uOutlineThickness', 'postprocessing outline shader (three-live-postprocessing)'],
        ['uBloomTex', 'postprocessing bloom shader (three-live-postprocessing)'],
        ['__three_live_daylight_sky__', 'procedural daylight sky dome (three-live-lighting)'],
        ['solveSolarEvents', 'analytical solar event solver (three-live-lighting)'],
        ['evaluateSolarElevationLighting', 'continuous solar elevation curves (three-live-lighting)'],
        ['kelvinToLinearRgb', 'Planckian solar color temperature curve (three-live-lighting)'],
        ['tl-daylight-controls', 'floating daylight scrubber UI (three-live-lighting)'],
        ['skyHorizonColor', 'declarative mood preset parser (three-live-lighting)'],
        ['PIXEL_PACK_BUFFER', 'adaptive exposure GPU readback (three-live-lighting)'],
        ['parseTrackName', 'interactivity TRS sync (three-live-interactivity / three-live-studio)'],
        ['MAX_GRAPH_NODES', 'KHR_interactivity VM (three-live-interactivity)'],
        ['__three_live_native_material_preset__', 'procedural preset kernels (three-live-procedural)'],
        ['ProceduralTexture: unknown preset', 'procedural material presets (three-live-procedural)'],
        ['__tlProceduralRecipe', 'procedural recipe tagger (three-live-procedural)'],
        ['herringbone', 'procedural preset table (three-live-procedural)'],
        ['subwayTile', 'procedural preset table (three-live-procedural)'],
        ['brushedMetal', 'procedural preset table (three-live-procedural)'],
        ['modelByteCache', 'model/env LRU cache host (resource-lru-cache)'],
        ['AdaptiveQualityController', 'adaptive quality controller (adaptive-quality)'],
        ['ExtraModelElement', '<extra-model> custom element (extra-model)'],
        ['defineExtraModel', '<extra-model> registration (extra-model)'],
        ['data:image/png;base64,', 'raw-image PNG encoder (raw-image)'],
      ]) {
        if (bText.includes(sentinel)) {
          failures.push(`three-live-viewer.bundler.mjs unexpectedly bundles ${label} (${sentinel})`);
        }
      }
    }
    const procSentinels = [
      ['ProceduralTexture: unknown preset', 'procedural material presets (three-live-procedural)'],
      ['__tlProceduralRecipe', 'procedural recipe tagger (three-live-procedural)'],
      ['herringbone', 'procedural preset table (three-live-procedural)'],
      ['subwayTile', 'procedural preset table (three-live-procedural)'],
      ['brushedMetal', 'procedural preset table (three-live-procedural)'],
    ];
    const webgpuPath = path.join(DIST_DIR, 'three-live-webgpu.min.js');
    if (fs.existsSync(webgpuPath)) {
      const wText = fs.readFileSync(webgpuPath, 'utf8');
      for (const [sentinel, label] of procSentinels) {
        if (wText.includes(sentinel)) {
          failures.push(`dist/three-live-webgpu.min.js unexpectedly bundles ${label} (${sentinel})`);
        }
      }
    }
    // Positive check: ensure every procedural sentinel survives minification in three-live-procedural.
    const procPath = path.join(DIST_DIR, 'three-live-procedural.min.js');
    if (fs.existsSync(procPath)) {
      const pText = fs.readFileSync(procPath, 'utf8');
      for (const [sentinel] of procSentinels) {
        if (!pText.includes(sentinel)) {
          failures.push(`dist/three-live-procedural.min.js is missing procedural sentinel (${sentinel}); update negative checks`);
        }
      }
    }
    // Positive check: ensure F3 continuous solar & controls sentinels live in three-live-lighting.
    const lightingPath = path.join(DIST_DIR, 'three-live-lighting.min.js');
    if (fs.existsSync(lightingPath)) {
      const lText = fs.readFileSync(lightingPath, 'utf8');
      for (const sentinel of [
        'solveSolarEvents',
        'evaluateSolarElevationLighting',
        'kelvinToLinearRgb',
        'tl-daylight-controls',
      ]) {
        if (!lText.includes(sentinel)) {
          failures.push(`dist/three-live-lighting.min.js is missing continuous solar sentinel (${sentinel})`);
        }
      }
    }
  }
  // Core & WebGL bundles must never accidentally pull in three/webgpu
  // (WGSLNodeBuilder / WebGPUBackend) — that stays isolated to three-live-webgpu.
  for (const name
           of ['three-live-viewer.min.js',
               'three-live.min.js',
               'three-live-full.min.js',
  ]) {
    const filePath = path.join(DIST_DIR, name);
    if (fs.existsSync(filePath) &&
        fs.readFileSync(filePath, 'utf8').includes('WGSLNodeBuilder')) {
      failures.push(`dist/${name} unexpectedly bundles three/webgpu (WGSLNodeBuilder)`);
    }
  }
  // Core & studio bundles must not carry TSL node-material runtime unless
  // three-live-tsl or full is loaded.
  for (const name
           of ['three-live-viewer.min.js',
               'three-live.min.js',
               'three-live-studio.min.js',
  ]) {
    const filePath = path.join(DIST_DIR, name);
    if (fs.existsSync(filePath) &&
        fs.readFileSync(filePath, 'utf8')
            .includes('isMeshStandardNodeMaterial')) {
      failures.push(`dist/${name} unexpectedly bundles three-live-tsl`);
    }
  }
  // Domain kits are strictly a la carte: core, studio, CAD, AND full bundles
  // must NOT bundle domain kit classes unless three-live-kits /
  // three-live-kit-* is loaded.
  for (const name
           of ['three-live-viewer.min.js',
               'three-live.min.js',
               'three-live-studio.min.js',
               'three-live-cad.min.js',
               'three-live-full.min.js',
               'three-live-compiler-bundle.min.js',
  ]) {
    const filePath = path.join(DIST_DIR, name);
    if (!fs.existsSync(filePath)) continue;
    const text = fs.readFileSync(filePath, 'utf8');
    for (const sentinel
             of ['MAX_PART_TEETH',
                 'MAX_ARCH_STEPS',
                 'MAX_IND_WAYPOINTS',
                 'MAX_SCI_ATOMS',
                 'MAX_ECAD_PINS',
                 'MAX_INT_MODULES',
                 'MAX_LAND_POINTS',
    ]) {
      if (text.includes(sentinel)) {
        failures.push(`dist/${name} unexpectedly bundles domain kit classes (${
            sentinel})`);
      }
    }
    if (text.includes('__tlEditsInstalled')) {
      failures.push(
          `dist/${name} unexpectedly bundles three-live-edits (__tlEditsInstalled)`);
    }
    if (text.includes('__tlWalkthroughInstalled')) {
      failures.push(
          `dist/${name} unexpectedly bundles three-live-walkthrough (__tlWalkthroughInstalled)`);
    }
    if (text.includes('__tlLightingInstalled')) {
      failures.push(
          `dist/${name} unexpectedly bundles three-live-lighting (__tlLightingInstalled)`);
    }
    if (text.includes('__tlLayersInstalled')) {
      failures.push(
          `dist/${name} unexpectedly bundles three-live-layers (__tlLayersInstalled)`);
    }
    if (text.includes('__tlSectionInstalled')) {
      failures.push(
          `dist/${name} unexpectedly bundles three-live-section (__tlSectionInstalled)`);
    }
    if (text.includes('__tlAssetsInstalled')) {
      failures.push(
          `dist/${name} unexpectedly bundles three-live-assets (__tlAssetsInstalled)`);
    }
  }
  if (failures.length > 0) {
    console.error('Bundle size budget check failed:');
    for (const failure of failures) {
      console.error(`  - ${failure}`);
    }
    console.error(
        'Reduce the bundle size, or raise the budget in scripts/build.js ' +
        'and the README bundle tables together.');
    process.exit(1);
  }
}

function runTestFile(entryPoint, outfile) {
  buildTarget({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    minify: false,
    ...(entryPoint.endsWith('three_headless_compat_test.ts')
      ? { define: { 'ENABLE_NATIVE_HOOKS': 'true' } }
      : {}),
    outfile,
  });
  console.log(`--> Running test: ${path.relative(ROOT_DIR, entryPoint)}`);
  execFileSync(process.execPath, [outfile], { stdio: 'inherit' });
}

function testThreeLive() {
  console.log('--> Testing three-live...');
  const testDir = path.join(THREE_LIVE_DIR, 'tests');
  const outDir = path.join(THREE_LIVE_DIR, 'dist/tests');
  const hasThreeWebGPU =
      !process.env.THREE_SRC_DIR &&
      fs.existsSync(path.join(ROOT_DIR, 'node_modules/three/build/three.webgpu.js'));
  const testFilter = process.env.THREE_LIVE_TEST_FILTER
      ? new RegExp(process.env.THREE_LIVE_TEST_FILTER)
      : null;
  const testFiles = fs.readdirSync(testDir).filter((f) => {
    if (!f.endsWith('_test.ts')) return false;
    if (testFilter && !testFilter.test(f)) return false;
    if (/^three_webgpu_.*_test\.ts$/.test(f) && !hasThreeWebGPU) return false;
    return true;
  });
  for (const file of testFiles) {
    runTestFile(
      path.join(testDir, file),
      path.join(outDir, file.replace(/\.ts$/, '.cjs'))
    );
  }
}

function testEvals() {
  const testDir = path.join(ROOT_DIR, 'evals', 'tests');
  if (!fs.existsSync(testDir)) return;
  console.log('--> Testing evals...');
  const outDir = path.join(THREE_LIVE_DIR, 'dist/tests');
  const testFiles =
      fs.readdirSync(testDir).filter((f) => f.endsWith('_test.ts'));
  for (const file of testFiles) {
    runTestFile(
        path.join(testDir, file),
        path.join(outDir, file.replace(/\.ts$/, '.cjs')));
  }
}

const args = process.argv.slice(2);
if (args.includes('--test-three-live') || args.includes('--test-core')) {
  testThreeLive();
} else if (args.includes('--test-evals')) {
  testEvals();
} else if (args.includes('--test')) {
  testThreeLive();
  testEvals();
} else if (args.includes('--three-live') || args.includes('--core')) {
  buildThreeLive().catch(async (e) => {
    await abortPostMinify();
    console.error(e);
    process.exit(1);
  });
} else {
  buildThreeLive().then(() => {
    if (fs.existsSync(path.join(ROOT_DIR, 'scripts', 'build_llms_txt.js'))) {
      require('./build_llms_txt').generateLlmsFiles();
    }
    reportSizes();
    console.log(
        '=== Successfully built all three-live JS/TS packages! ===');
  }).catch(async (e) => {
    await abortPostMinify();
    console.error(e);
    process.exit(1);
  });
}
