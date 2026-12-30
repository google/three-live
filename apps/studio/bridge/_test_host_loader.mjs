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
import {fileURLToPath, pathToFileURL} from 'node:url';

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
    libDir: libDst,
    entryPath,
    cleanup() {
      fs.rmSync(tmpDir, {recursive: true, force: true});
    },
  };
}

export const S4A_MIGRATED_HANDLERS = [
  'studio.init',
  'studio.connect',
  'studio.setBridgeUrl',
  'studio.selectBridgeRunner',
  'studio.setBackendMode',
  'studio.setEditSpeedMode',
  'studio.onMeshClick',
  'studio.clearSelection',
  'studio.removeSelection',
  'studio.hideSelectedMeshes',
  'studio.onSceneLoaded',
  'studio.onSceneError',
  'studio.loadDemo',
  'studio.closeProject',
  'studio.reopenBridgeProject',
  'studio.openFromUrl',
];

export const S4A_HOST_PRIMITIVES = [
  'studio.host.init',
  'studio.host.drainEvents',
  'studio.host.savePref',
  'studio.host.setBridgeMeta',
  'studio.host.getBridgeContextMeta',
  'studio.host.handleBridgeEvent',
  'studio.host.dispatchSceneEdit',
  'studio.host.consumePointerMods',
  'studio.host.applySelectionDom',
  'studio.host.syncTitle',
  'studio.host.prepareLoad',
  'studio.host.sceneLoaded',
  'studio.host.snapshot',
  'studio.host.openScene',
];

/**
 * Builds an in-memory `Aether.router` facade backed by a test harness's `loc`,
 * optional `hist` (`pushState`/`replaceState`/`state`), and optional `winListeners`
 * (`'popstate'` / `'hashchange'`). Mirrors AetherUX `A8` web router semantics.
 */
export function createMockAetherRouter({loc, hist = null, doc = null, addWindowListener = null} = {}) {
  const listeners = new Set();
  let curState = hist && 'state' in hist ? hist.state : null;

  const currentLoc = () => {
    const pathname = (loc && typeof loc.pathname === 'string' && loc.pathname) || '/';
    const search = (loc && typeof loc.search === 'string') ? loc.search : '';
    const hash = (loc && typeof loc.hash === 'string') ? loc.hash : '';
    const origin = (loc && typeof loc.origin === 'string') ? loc.origin : '';
    const href = (loc && typeof loc.href === 'string') ? loc.href : origin + pathname + search + hash;
    const state = hist && 'state' in hist ? hist.state : curState;
    return {pathname, search, hash, origin, href, state: state ? JSON.parse(JSON.stringify(state)) : null};
  };

  const applyUpdate = (opts, push) => {
    const o = opts || {};
    const cur = currentLoc();
    const base = cur.href || 'http://127.0.0.1/';
    let nextUrl;
    try {
      const u = new URL(base);
      if (o.query && typeof o.query === 'object') {
        for (const [k, v] of Object.entries(o.query)) {
          if (v === null) u.searchParams.delete(k);
          else if (v !== undefined) u.searchParams.set(k, String(v));
        }
      }
      if (o.hash !== undefined) {
        if (o.hash === null || o.hash === '') u.hash = '';
        else u.hash = String(o.hash).startsWith('#') ? String(o.hash) : '#' + String(o.hash);
      }
      nextUrl = u.pathname + u.search + u.hash;
      if (loc && !hist) {
        loc.href = u.href;
        loc.pathname = u.pathname;
        loc.search = u.search;
        loc.hash = u.hash;
      }
    } catch {
      return;
    }
    const nextState = o.state === undefined ? cur.state : (o.state === null ? null : JSON.parse(JSON.stringify(o.state)));
    curState = nextState;
    const title = typeof o.title === 'string' ? o.title : '';
    if (doc && title) {
      try { doc.title = title; } catch { /* ignore */ }
    }
    if (hist) {
      if (push && typeof hist.pushState === 'function') {
        hist.pushState(nextState, title, nextUrl);
      } else if (typeof hist.replaceState === 'function') {
        hist.replaceState(nextState, title, nextUrl);
      }
    }
    const updated = currentLoc();
    const source = push ? 'push' : 'replace';
    for (const fn of listeners) fn(updated, {source});
  };

  const notifyPop = () => {
    const updated = currentLoc();
    for (const fn of listeners) fn(updated, {source: 'pop'});
  };
  if (typeof addWindowListener === 'function') {
    addWindowListener('popstate', notifyPop);
  }

  return {
    location: currentLoc,
    pushLocation: (opts) => applyUpdate(opts, true),
    replaceLocation: (opts) => applyUpdate(opts, false),
    onLocationChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emitPop: notifyPop,
  };
}

/**
 * Loads the isolated `src/lib/studio_runtime.mjs` controller from `staged.tmpDir`
 * and returns a combined `handlers` map where the 16 migrated `studio.*` keys
 * delegate to the real shared controller backed by `rawHosts['studio.host.*']`.
 */
export async function attachStudioController({
  staged,
  aetherApi,
  rawHosts,
  router = null,
  getFetch = null,
  subscribe = null,
  setHostsRef = null,
}) {
  const storeMod = await import(pathToFileURL(path.join(staged.libDir, 'studio_store.mjs')).href);
  const runtimeMod = await import(pathToFileURL(path.join(staged.libDir, 'studio_runtime.mjs')).href);
  const navMod = await import(pathToFileURL(path.join(staged.libDir, 'navigation.mjs')).href);
  storeMod.resetStudioControllerState();
  navMod.clearNavSessionCache();

  if (router && !aetherApi.router) aetherApi.router = router;
  storeMod.setStudioRuntimeAdapter({
    aether: aetherApi,
    router: router || aetherApi.router || null,
    read: (k) => aetherApi.read(k),
    write: (k, v) => aetherApi.write(k, v),
    batch: (fn) => (typeof aetherApi.batch === 'function' ? aetherApi.batch(fn) : fn()),
    host: (name, args) => {
      if (!rawHosts[name]) throw new Error(`Unknown host function: ${name}`);
      return rawHosts[name].run({args: args || {}});
    },
    fetch: (url, init) => (getFetch ? getFetch()(url, init) : globalThis.fetch(url, init)),
    subscribe: (a, b) => {
      if (typeof subscribe === 'function') return subscribe(a, b);
      if (typeof aetherApi.subscribe === 'function') return aetherApi.subscribe(a, b);
      return () => {};
    },
  });
  runtimeMod.ensureStudioRuntimeWired();

  const drainIfNotLooping = async () => {
    if (!storeMod.sctx.drainingEvents) {
      await runtimeMod.drainHostEvents();
    } else {
      await Promise.resolve();
      await Promise.resolve();
    }
  };

  const merged = {};
  for (const [k, v] of Object.entries(rawHosts)) {
    if (k.startsWith('studio.host.')) {
      merged[k] = v;
    } else {
      merged[k] = {
        run: async (ctx) => {
          const r = await v.run(ctx || {});
          await drainIfNotLooping();
          return r;
        },
      };
    }
  }

  const migrated = {
    'studio.init': {run: () => runtimeMod.bootStudio()},
    'studio.connect': {
      run: ({args} = {}) =>
        runtimeMod.connectBridge(args && args.url !== undefined ? args.url : aetherApi.read('bridgeUrl'), false),
    },
    'studio.setBridgeUrl': {
      run: ({args} = {}) => runtimeMod.setBridgeUrl(args && args.url !== undefined ? args.url : ''),
    },
    'studio.selectBridgeRunner': {
      run: ({args} = {}) => runtimeMod.selectBridgeRunner(args && args.runner !== undefined ? args.runner : 'antigravity'),
    },
    'studio.setBackendMode': {
      run: ({args} = {}) => runtimeMod.setBackendMode(args && args.mode !== undefined ? args.mode : 'bridge'),
    },
    'studio.setEditSpeedMode': {
      run: ({args} = {}) => runtimeMod.setEditSpeedMode(args && args.mode !== undefined ? args.mode : 'auto'),
    },
    'studio.onMeshClick': {run: ({args} = {}) => runtimeMod.onMeshClick(args || {})},
    'studio.clearSelection': {run: () => runtimeMod.clearSelection()},
    'studio.removeSelection': {
      run: ({args} = {}) => runtimeMod.removeSelection(args && args.mesh !== undefined ? args.mesh : ''),
    },
    'studio.hideSelectedMeshes': {run: () => runtimeMod.hideSelectedMeshes()},
    'studio.onSceneLoaded': {run: ({args} = {}) => runtimeMod.onSceneLoaded(args || {})},
    'studio.onSceneError': {run: ({args} = {}) => runtimeMod.onSceneError(args || {})},
    'studio.loadDemo': {run: ({args} = {}) => runtimeMod.loadDemoById(args && args.id, true)},
    'studio.closeProject': {run: () => runtimeMod.closeProject()},
    'studio.reopenBridgeProject': {run: () => runtimeMod.reopenBridgeProject()},
    'studio.openFromUrl': {
      run: ({args} = {}) => runtimeMod.openFromUrl(args && args.url !== undefined ? args.url : ''),
    },
  };
  Object.assign(merged, migrated);
  if (typeof setHostsRef === 'function') setHostsRef(merged);

  return {
    hosts: merged,
    rawHosts,
    runtime: runtimeMod,
    store: storeMod,
    nav: navMod,
    drain: drainIfNotLooping,
    dispose() {
      try { rawHosts['studio.host.drainEvents']?.run({args: {cancel: true}}); } catch { /* ignore */ }
      try { storeMod.sctx.navUnsub?.(); } catch { /* ignore */ }
      try { storeMod.sctx.activeProjectUnsub?.(); } catch { /* ignore */ }
      try { storeMod.sctx.activeEditUnsub?.(); } catch { /* ignore */ }
      storeMod.resetStudioControllerState();
      navMod.clearNavSessionCache();
      storeMod.setStudioRuntimeAdapter(null);
    },
  };
}

/**
 * Concatenates all `.mjs` files under `src/lib/` for parity source checks.
 */
export function readSharedLibSource(studioRoot = DEFAULT_STUDIO_ROOT) {
  const libRoot = path.join(studioRoot, 'src', 'lib');
  if (!fs.existsSync(libRoot)) return '';
  return fs
    .readdirSync(libRoot)
    .filter((n) => n.endsWith('.mjs'))
    .sort()
    .map((n) => `// --- lib/${n} ---\n${fs.readFileSync(path.join(libRoot, n), 'utf8')}`)
    .join('\n');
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
