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
 * @fileoverview Viewer Slim Tier 3 regression suite.
 *
 *  1. Import-graph lint: the lean `three-live-viewer` entry (`viewer.ts`) must
 *     exclude `resource-lru-cache.ts`, `adaptive-quality.ts`, `extra-model.ts`,
 *     `section-plane.ts`, and `raw-image.ts` while retaining `three-convert.ts`
 *     (`glbToUSDZ` stays in the viewer). Full entries / `three-view-entry.ts` /
 *     `webgpu-viewer.ts` keep all 5; `section.ts` and `studio.ts` keep
 *     `section-plane.ts`; `sandbox-edits.ts` keeps `raw-image.ts`.
 *  2. Dist smoke: `three-live-viewer.min.js` leaves all 5 Tier 3 registry keys
 *     unset (and keeps `glbToUSDZ`), while full/author/webgpu/`three-view`
 *     bundles install them at init and `three-live-section`/`three-live-studio`
 *     install `resolveSectionPlane` when loaded after `three-live-viewer`.
 *  3. Graceful absent-host fallback and installed-host activation for each Tier
 *     3 seam (`resourceCacheHost`, `adaptiveQualityHost`, `extraModelHost`,
 *     `resolveSectionPlane`, `materializeRawImages`).
 */

import {
  FULL_QUALITY_STATE,
  resolveQualityPresetConfig,
} from '../src/adaptive-quality-core';
import {installAdaptiveQuality} from '../src/adaptive-quality';
import {installExtraModel} from '../src/extra-model';
import {packGLBDataToArrayBuffer, parseGLB, type GLBData} from '../src/glb-utils';
import {getSharedRegistry} from '../src/plugin';
import {installRawImages} from '../src/raw-image';
import {installResourceCache} from '../src/resource-lru-cache';
import {installSectionPlane} from '../src/section-plane';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {createHeadlessFallbackRenderer} from '../src/three-renderer-backend';

declare const require: (m: string) => any;
declare const process: any;
declare const __dirname: string;

const path = require('path');
const fs = require('fs');
const {execFileSync} = require('child_process');

let passed = 0;
let failed = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

// tslint:disable-next-line:no-any
const reg = getSharedRegistry() as any;

const T3_MODULES = [
  'resource-lru-cache.ts',
  'adaptive-quality.ts',
  'extra-model.ts',
  'section-plane.ts',
  'raw-image.ts',
];

const T3_HOSTS = [
  'resourceCacheHost',
  'adaptiveQualityHost',
  'extraModelHost',
  'resolveSectionPlane',
  'materializeRawImages',
];

function findSrcDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'src', 'viewer.ts'))) return path.join(dir, 'src');
    if (fs.existsSync(path.join(dir, 'three-live', 'src', 'viewer.ts'))) {
      return path.join(dir, 'three-live', 'src');
    }
    dir = path.dirname(dir);
  }
  return path.resolve(__dirname, '../../src');
}

function moduleBytes(srcDir: string, entry: string): Record<string, number> {
  const isWebGpu = /(?:webgpu-viewer|full-webgpu)\.ts$/.test(entry);
  const script =
    `const r=require('esbuild').buildSync({entryPoints:[${JSON.stringify(path.join(srcDir, entry))}],` +
    `bundle:true,format:'esm',write:false,metafile:true,minify:true,logLevel:'silent',outfile:'/tmp/tl-slim3.js',` +
    `external:['three','three/*'],define:{IS_DEV:'false',ENABLE_NATIVE_HOOKS:'false',ENABLE_SERVER_EXTRACT:'false',THREE_LIVE_WEBGPU:${JSON.stringify(isWebGpu ? 'true' : 'false')}}});` +
    `const o=r.metafile.outputs[Object.keys(r.metafile.outputs).find((k)=>k.endsWith('.js'))].inputs;` +
    `const m={};for(const[k,v]of Object.entries(o)){const b=k.split(/[\\\\/]/).pop();m[b]=(m[b]||0)+v.bytesInOutput;}` +
    `process.stdout.write(JSON.stringify(m));`;
  const out = execFileSync(process.execPath, ['-e', script], {
    cwd: path.dirname(srcDir),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out);
}

// tslint:disable-next-line:no-any
function loadDistSandbox(distDir: string, files: string[]): {reg: any; registered: Set<string>; exports: any} {
  const vm = require('vm');
  const registered = new Map<string, unknown>();
  // tslint:disable-next-line:no-any
  const sb: any = {
    console, setTimeout, clearTimeout, queueMicrotask, URL, TextEncoder, TextDecoder,
    Blob: class {},
    HTMLElement: class {},
    customElements: {
      get: (t: string) => registered.get(t),
      define: (t: string, c: unknown) => registered.set(t, c),
    },
    document: {
      querySelectorAll: () => [],
      createElement: () => ({getContext: () => null, style: {}}),
      addEventListener() {},
      head: {appendChild() {}},
    },
    navigator: {userAgent: 'node'},
    addEventListener() {},
  };
  sb.globalThis = sb;
  sb.window = sb;
  sb.self = sb;
  let lastExports: unknown = {};
  for (const f of files) {
    const mod = {exports: {}};
    sb.module = mod;
    sb.exports = mod.exports;
    sb.require = require;
    vm.runInNewContext(fs.readFileSync(path.join(distDir, f), 'utf8'), sb, {filename: f});
    lastExports = mod.exports;
  }
  return {reg: sb.__THREE_LIVE_REGISTRY__, registered: new Set(registered.keys()), exports: lastExports};
}

function esmRegistryHosts(file: string): string[] {
  const url = require('url').pathToFileURL(file).href;
  const script =
    `globalThis.HTMLElement=class{};globalThis.customElements={get(){},define(){}};` +
    `globalThis.document={querySelectorAll:()=>[],createElement:()=>({getContext:()=>null,style:{}}),addEventListener(){},head:{appendChild(){}}};` +
    `globalThis.addEventListener=()=>{};globalThis.window=globalThis;globalThis.self=globalThis;` +
    `await import(${JSON.stringify(url)});const r=globalThis.__THREE_LIVE_REGISTRY__||{};` +
    `process.stdout.write(JSON.stringify(Object.keys(r).filter((k)=>Boolean(r[k]))));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return JSON.parse(out);
}

// tslint:disable-next-line:no-any
function makeView(): any {
  const attrs = new Map<string, string>();
  // tslint:disable-next-line:no-any
  const container: any = {
    style: {},
    clientWidth: 320,
    clientHeight: 240,
    getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
    setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
    removeAttribute: (k: string) => attrs.delete(k),
    hasAttribute: (k: string) => attrs.has(k),
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    querySelector: () => null,
    prepend: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 320, height: 240}),
  };
  // tslint:disable-next-line:no-any
  const canvas: any = {
    width: 320,
    height: 240,
    clientWidth: 320,
    clientHeight: 240,
    style: {},
    getContext: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 320, height: 240}),
  };
  return new ThreeJsView(container, canvas, {
    autoStart: false,
    backendFactory: (c: HTMLCanvasElement) => {
      // tslint:disable-next-line:no-any
      const r: any = createHeadlessFallbackRenderer(c, null);
      r.capabilities = {...r.capabilities, maxTextureSize: 4096, getMaxAnisotropy: () => 16};
      return {renderer: r, ready: Promise.resolve(), backendType: 'webgl2' as const};
    },
    // tslint:disable-next-line:no-any
  } as any);
}

async function run(): Promise<void> {
  console.log('=== Viewer Slim Tier 3: LRU cache, adaptive quality, extra-model, section-plane, raw-image ===');

  // ---------------------------------------------------------------------------
  // 1. Import-graph lint
  // ---------------------------------------------------------------------------
  {
    const srcDir = findSrcDir();
    let esbuildOk = true;
    try {
      require.call(null, 'esbuild');
    } catch {
      esbuildOk = false;
    }
    if (!esbuildOk) {
      console.log('   ℹ️  esbuild unavailable; skipping import-graph assertions');
    } else {
      const viewer = moduleBytes(srcDir, 'viewer.ts');
      for (const mod of T3_MODULES) {
        assert(!viewer[mod], `three-live-viewer graph excludes ${mod} (${viewer[mod] ?? 0} B)`);
      }
      assert(
        (viewer['three-convert.ts'] ?? 0) > 0,
        `three-live-viewer graph retains three-convert.ts for glbToUSDZ (${viewer['three-convert.ts'] ?? 0} B)`,
      );
      const need: Record<string, string[]> = {
        'index.ts': T3_MODULES,
        'full.ts': T3_MODULES,
        'webgpu-viewer.ts': T3_MODULES,
        'three-view-entry.ts': T3_MODULES,
        'section.ts': ['section-plane.ts'],
        'studio.ts': ['section-plane.ts'],
        'assets.ts': ['raw-image.ts'],
        'sandbox-edits.ts': ['raw-image.ts'],
      };
      for (const [entry, mods] of Object.entries(need)) {
        const g = moduleBytes(srcDir, entry);
        for (const mod of mods) assert((g[mod] ?? 0) > 0, `${entry} graph keeps ${mod}`);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Dist smoke
  // ---------------------------------------------------------------------------
  {
    const distDir = path.join(path.dirname(findSrcDir()), 'dist');
    if (!fs.existsSync(path.join(distDir, 'three-live-viewer.min.js'))) {
      console.log('   ℹ️  dist/ not built; skipping dist host smoke test');
    } else {
      const bare = loadDistSandbox(distDir, ['three-live-viewer.min.js']);
      for (const h of T3_HOSTS) {
        assert(!bare.reg?.[h], `dist/three-live-viewer.min.js leaves registry.${h} unset`);
      }
      assert(
        !bare.registered.has('extra-model'),
        'dist/three-live-viewer.min.js does not register <extra-model>',
      );
      const viewerSrc = fs.readFileSync(path.join(distDir, 'three-live-viewer.min.js'), 'utf8');
      assert(
        viewerSrc.includes('glbToUSDZ') || viewerSrc.includes('createGLBUSDZBlob') || viewerSrc.includes('model/vnd.usdz+zip'),
        'dist/three-live-viewer.min.js retains USDZ export runtime (glbToUSDZ)',
      );
      if (fs.existsSync(path.join(distDir, 'three-live-viewer.cjs'))) {
        const cjs = loadDistSandbox(distDir, ['three-live-viewer.cjs']);
        assert(
          typeof cjs.exports?.glbToUSDZ === 'function',
          'dist/three-live-viewer.cjs exports glbToUSDZ',
        );
      }

      const fullBundles = [
        'three-live.min.js',
        'three-live-full.min.js',
        'three-live-webgpu.min.js',
        'three-live-full-webgpu.min.js',
        'three-view.cjs',
        'three-live.cjs',
        'three-live-full.cjs',
        'three-live-webgpu.cjs',
      ];
      for (const f of fullBundles) {
        if (!fs.existsSync(path.join(distDir, f))) continue;
        // tslint:disable-next-line:no-any
        let sb: any = null;
        try {
          sb = loadDistSandbox(distDir, [f]);
        } catch (e) {
          assert(false, `${f} evaluates with a minimal DOM stub (${String(e).slice(0, 160)})`);
          continue;
        }
        for (const h of T3_HOSTS) assert(Boolean(sb.reg?.[h]), `dist/${f} installs registry.${h} at init`);
      }

      if (fs.existsSync(path.join(distDir, 'three-view.js'))) {
        const hosts = esmRegistryHosts(path.join(distDir, 'three-view.js'));
        for (const h of T3_HOSTS) {
          assert(hosts.includes(h), `dist/three-view.js installs registry.${h} at init`);
        }
      }

      for (const plugin of ['three-live-section.min.js', 'three-live-studio.min.js']) {
        if (!fs.existsSync(path.join(distDir, plugin))) continue;
        const sb = loadDistSandbox(distDir, ['three-live-viewer.min.js', plugin]);
        assert(
          Boolean(sb.reg?.resolveSectionPlane),
          `viewer + ${plugin} installs registry.resolveSectionPlane`,
        );
      }

      if (fs.existsSync(path.join(distDir, 'three-live-extra-model.min.js'))) {
        const sb = loadDistSandbox(distDir, ['three-live-viewer.min.js', 'three-live-extra-model.min.js']);
        assert(
          Boolean(sb.reg?.extraModelHost?.parseVec3) &&
            Boolean(sb.reg?.extraModelHost?.mergeGLBModels) &&
            Boolean(sb.reg?.materializeRawImages) &&
            sb.registered.has('extra-model'),
          'viewer + three-live-extra-model.min.js installs extraModelHost, materializeRawImages, and defines <extra-model>',
        );
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Absent-host fallbacks and installed-host activation
  // ---------------------------------------------------------------------------
  const saved: Record<string, unknown> = {};
  for (const h of T3_HOSTS) {
    saved[h] = reg[h];
    delete reg[h];
  }
  const savedCacheSize = reg.modelCacheSize;
  delete reg.modelCacheSize;

  try {
    // 3a. adaptiveQualityHost
    assert(resolveQualityPresetConfig('low').shadowMapSize === 1024, 'adaptive-quality-core preset parser works without host');
    const view = makeView();
    const stats = view.getPerfStats();
    assert(
      stats.qualityTier === FULL_QUALITY_STATE.tier && stats.dynamicDprScale === 1,
      `bare viewer stays at FULL_QUALITY_STATE without adaptiveQualityHost (tier=${stats.qualityTier})`,
    );
    installAdaptiveQuality();
    assert(typeof reg.adaptiveQualityHost?.create === 'function', 'installAdaptiveQuality() registers adaptiveQualityHost');

    // 3b. resourceCacheHost
    assert(ThreeLiveElement.modelCacheSize === 5, 'modelCacheSize returns default 5 without resourceCacheHost');
    ThreeLiveElement.modelCacheSize = 9;
    assert(ThreeLiveElement.modelCacheSize === 9, 'modelCacheSize setter persists pending value without resourceCacheHost');
    let threw = false;
    try {
      ThreeLiveElement.clearModelCache();
    } catch {
      threw = true;
    }
    assert(!threw, 'clearModelCache() is a safe no-op without resourceCacheHost');
    installResourceCache();
    assert(typeof reg.resourceCacheHost?.fetchModelBuffer === 'function', 'installResourceCache() registers resourceCacheHost');
    assert(ThreeLiveElement.modelCacheSize === 9, 'installResourceCache() preserves pre-configured modelCacheSize');

    // 3c. resolveSectionPlane
    assert(!reg.resolveSectionPlane, 'resolveSectionPlane absent before installSectionPlane()');
    installSectionPlane();
    assert(typeof reg.resolveSectionPlane === 'function', 'installSectionPlane() registers resolveSectionPlane');

    // 3d. materializeRawImages
    const rawGlb: GLBData = {
      gltf: {asset: {version: '2.0'}, images: [{mimeType: 'image/png'}]},
      bin: new ArrayBuffer(0),
      rawImages: [{width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255])}],
    };
    const unpacked = parseGLB(packGLBDataToArrayBuffer(rawGlb));
    assert(
      !unpacked.gltf.images?.[0]?.uri,
      'packGLBDataToArrayBuffer() skips PNG encoding without throwing when materializeRawImages is absent',
    );
    installRawImages();
    const packed = parseGLB(packGLBDataToArrayBuffer(rawGlb));
    assert(
      typeof packed.gltf.images?.[0]?.uri === 'string' &&
        packed.gltf.images[0].uri.startsWith('data:image/png;base64,'),
      'packGLBDataToArrayBuffer() materializes rawImages to PNG data URI after installRawImages()',
    );

    // 3e. extraModelHost
    delete reg.materializeRawImages;
    const prevCe = (globalThis as Record<string, unknown>).customElements;
    const tags = new Map<string, unknown>();
    (globalThis as Record<string, unknown>).customElements = {
      get: (t: string) => tags.get(t),
      define: (t: string, c: unknown) => tags.set(t, c),
    };
    try {
      assert(!reg.extraModelHost, 'extraModelHost absent before installExtraModel()');
      assert(
        Array.isArray(view.getExtraModels()) && view.getExtraModels().length === 0,
        'view.getExtraModels() returns [] when extraModelHost is absent',
      );
      installExtraModel();
      assert(
        typeof reg.extraModelHost?.parseVec3 === 'function' &&
          typeof reg.extraModelHost?.mergeGLBModels === 'function' &&
          typeof reg.materializeRawImages === 'function' &&
          tags.has('extra-model'),
        'installExtraModel() installs extraModelHost, materializeRawImages, and defines <extra-model>',
      );
      const v = reg.extraModelHost.parseVec3('1m 2m 3m', 0);
      assert(
        v[0] === 1 && v[1] === 2 && v[2] === 3,
        `extraModelHost.parseVec3 parses CSS vec3 after installExtraModel() (${v.join(',')})`,
      );
    } finally {
      (globalThis as Record<string, unknown>).customElements = prevCe;
    }

    view.dispose?.();
  } finally {
    for (const h of T3_HOSTS) {
      if (saved[h] === undefined) delete reg[h];
      else reg[h] = saved[h];
    }
    if (savedCacheSize === undefined) delete reg.modelCacheSize;
    else reg.modelCacheSize = savedCacheSize;
  }

  console.log(`\nViewer Slim Tier 3 tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
