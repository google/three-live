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
 * @fileoverview Viewer Slim Tier 2 regression suite.
 *
 *  1. Import-graph lint: the lean `three-live-viewer` entry (`viewer.ts`) must
 *     not bundle any opt-in host module (Tier 1: `khr-animation-pointer.ts`,
 *     `lightmap-shadows.ts`, `usdz-anim-ext.ts`; Tier 2: `local-light-pool.ts`,
 *     `mesh-hover.ts`, `procedural-view.ts`), `three-convert.ts` must stay
 *     under its byte ceiling, and the full entries / plugins must keep them.
 *  2. Dist smoke: built bundles install the new registry hosts at init.
 *  3. `LocalLightPool` (`max-active-local-lights`): absent host keeps every
 *     authored light as authored; a late `three-live/lighting` configures the
 *     pool on live viewers.
 *  4. `onMeshHover`: absent host never raycasts; a late host dispatches.
 *  5. Deferred procedural hydration: absent view host resolves
 *     `deferredProceduralPromise` to `0`; a late host hydrates.
 */

import * as THREE from 'three';
import {resolveQualityPresetConfig} from '../src/adaptive-quality';
import {installLocalLightPool} from '../src/local-light-pool';
import {installMeshHover} from '../src/mesh-hover';
import {getSharedRegistry} from '../src/plugin';
import {installProceduralExtension} from '../src/plugins/procedural';
import {installProceduralView} from '../src/procedural-view';
import {ThreeJsView} from '../src/three-js-view';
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
// tslint:disable-next-line:no-any
const proto = ThreeJsView.prototype as any;

function findSrcDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const cand = path.join(dir, 'src', 'viewer.ts');
    if (fs.existsSync(cand)) return path.join(dir, 'src');
    const cand2 = path.join(dir, 'three-live', 'src', 'viewer.ts');
    if (fs.existsSync(cand2)) return path.join(dir, 'three-live', 'src');
    dir = path.dirname(dir);
  }
  return path.resolve(__dirname, '../../src');
}

/** Returns `{module basename -> minified bytes}` for an entry via esbuild metafile (child process). */
function moduleBytes(srcDir: string, entry: string): Record<string, number> {
  const script =
    `const r=require('esbuild').buildSync({entryPoints:[${JSON.stringify(path.join(srcDir, entry))}],` +
    `bundle:true,format:'esm',write:false,metafile:true,minify:true,logLevel:'silent',outfile:'/tmp/tl-slim2.js',` +
    `external:['three','three/*'],define:{IS_DEV:'false',ENABLE_NATIVE_HOOKS:'false',ENABLE_SERVER_EXTRACT:'false'}});` +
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

/** Evaluates built dist bundles (in order) in one `vm` context; returns the shared registry. */
// tslint:disable-next-line:no-any
function loadDistRegistry(distDir: string, files: string[]): any {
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
  for (const f of files) {
    const mod = {exports: {}};
    sb.module = mod;
    sb.exports = mod.exports;
    sb.require = require;
    vm.runInNewContext(fs.readFileSync(path.join(distDir, f), 'utf8'), sb, {filename: f});
  }
  return sb.__THREE_LIVE_REGISTRY__;
}

/** Opt-in modules that must never enter the lean viewer graph (Tier 1 + Tier 2). */
const SLIM_MODULES = [
  'khr-animation-pointer.ts',
  'lightmap-shadows.ts',
  'usdz-anim-ext.ts',
  'local-light-pool.ts',
  'mesh-hover.ts',
  'procedural-view.ts',
];

/**
 * `three-convert.ts` minified bytes in the viewer graph (static USDZ writer)
 * measured after Tier 2 (on #370 + Tier 1), plus 5% headroom. Growth past this means animated /
 * compiler-only USD code leaked back into `glbToUSDZ`'s static path.
 */
const THREE_CONVERT_VIEWER_BYTES = 38836;
const THREE_CONVERT_VIEWER_CEILING = Math.ceil(THREE_CONVERT_VIEWER_BYTES * 1.05);

const T2_HOSTS = ['localLightPool', 'meshHover', 'proceduralViewHost'];

/**
 * Imports an ESM dist bundle in a child Node process (minimal DOM stubs) and
 * returns the registry keys whose values are set after module init.
 */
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

function makeFakeContainer() {
  const attrs = new Map<string, string>();
  // tslint:disable-next-line:no-any
  const el: any = {
    style: {},
    clientWidth: 640,
    clientHeight: 360,
    getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
    setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
    removeAttribute: (k: string) => attrs.delete(k),
    hasAttribute: (k: string) => attrs.has(k),
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    querySelector: () => null,
    prepend: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 360}),
  };
  return el;
}

// tslint:disable-next-line:no-any
function makeCanvas(listeners?: Record<string, Array<(e: any) => void>>): any {
  return {
    width: 640,
    height: 360,
    clientWidth: 640,
    clientHeight: 360,
    style: {},
    getContext: () => null,
    // tslint:disable-next-line:no-any
    addEventListener: (type: string, fn: (e: any) => void) => {
      if (listeners) (listeners[type] ||= []).push(fn);
    },
    removeEventListener: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 360}),
  };
}

// tslint:disable-next-line:no-any
function makeView(): any {
  return new ThreeJsView(makeFakeContainer(), makeCanvas(), {
    autoStart: false,
    backendFactory: (canvas: HTMLCanvasElement) => {
      // tslint:disable-next-line:no-any
      const r: any = createHeadlessFallbackRenderer(canvas, null);
      r.capabilities = {...r.capabilities, maxTextureSize: 4096, getMaxAnisotropy: () => 16};
      return {renderer: r, ready: Promise.resolve(), backendType: 'webgl2' as const};
    },
    // tslint:disable-next-line:no-any
  } as any);
}

async function run(): Promise<void> {
  console.log('=== Viewer Slim Tier 2: light pool, hover, deferred procedural hosts ===');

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
      for (const mod of SLIM_MODULES) {
        assert(!viewer[mod], `three-live-viewer graph excludes ${mod} (${viewer[mod] ?? 0} B)`);
      }
      const tc = viewer['three-convert.ts'] ?? 0;
      assert(
        tc > 0 && tc <= THREE_CONVERT_VIEWER_CEILING,
        `three-convert.ts in the viewer stays <= ${THREE_CONVERT_VIEWER_CEILING} B minified (got ${tc})`,
      );
      const need: Record<string, string[]> = {
        'index.ts': ['local-light-pool.ts', 'mesh-hover.ts'],
        'full.ts': ['local-light-pool.ts', 'mesh-hover.ts', 'procedural-view.ts'],
        'webgpu-viewer.ts': ['local-light-pool.ts', 'mesh-hover.ts'],
        'three-view-entry.ts': ['local-light-pool.ts', 'mesh-hover.ts', 'procedural-view.ts'],
        'lighting.ts': ['local-light-pool.ts'],
        'interactivity.ts': ['mesh-hover.ts'],
        'procedural.ts': ['procedural-view.ts'],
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
      console.log('   ℹ️  dist/ not built; skipping dist host smoke test (run `npm run build`)');
    } else {
      const expect: Record<string, string[]> = {
        'three-live.min.js': ['localLightPool', 'meshHover'],
        'three-live-full.min.js': T2_HOSTS,
        'three-live-webgpu.min.js': ['localLightPool', 'meshHover'],
        'three-view.cjs': T2_HOSTS,
        'three-live.cjs': ['localLightPool', 'meshHover'],
        'three-live-full.cjs': T2_HOSTS,
        'three-live-webgpu.cjs': ['localLightPool', 'meshHover'],
      };
      for (const [f, hosts] of Object.entries(expect)) {
        if (!fs.existsSync(path.join(distDir, f))) continue;
        // tslint:disable-next-line:no-any
        let r: any = null;
        try {
          r = loadDistRegistry(distDir, [f]);
        } catch (e) {
          assert(false, `${f} evaluates with a minimal DOM stub (${String(e).slice(0, 160)})`);
          continue;
        }
        for (const h of hosts) assert(Boolean(r?.[h]), `dist/${f} installs registry.${h} at init`);
      }
      const bare = loadDistRegistry(distDir, ['three-live-viewer.min.js']);
      for (const h of T2_HOSTS) assert(!bare?.[h], `dist/three-live-viewer.min.js leaves registry.${h} unset`);
      // ESM `three-view.js` (direct `ThreeJsView` users) via a child-process import.
      if (fs.existsSync(path.join(distDir, 'three-view.js'))) {
        let hosts: string[] = [];
        try {
          hosts = esmRegistryHosts(path.join(distDir, 'three-view.js'));
        } catch (e) {
          assert(false, `three-view.js imports with minimal DOM stubs (${String(e).slice(0, 160)})`);
        }
        for (const h of [...T2_HOSTS, 'animationPointer', 'lightmapShadows']) {
          assert(hosts.includes(h), `dist/three-view.js installs registry.${h} at init`);
        }
      }
      const plugins: Array<[string, string]> = [
        ['three-live-lighting.min.js', 'localLightPool'],
        ['three-live-interactivity.min.js', 'meshHover'],
        ['three-live-procedural.min.js', 'proceduralViewHost'],
      ];
      for (const [f, h] of plugins) {
        if (!fs.existsSync(path.join(distDir, f))) continue;
        const r = loadDistRegistry(distDir, ['three-live-viewer.min.js', f]);
        assert(Boolean(r?.[h]), `viewer + ${f} installs registry.${h}`);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 3. LocalLightPool: absent host keeps authored lights; late host configures.
  // ---------------------------------------------------------------------------
  {
    assert(!reg.localLightPool, 'local light pool host absent before three-live/lighting loads');
    const view = makeView();
    view.studioLights.visible = false;
    const group = new THREE.Group();
    const lights: THREE.PointLight[] = [];
    for (let i = 0; i < 24; i++) {
      const l = new THREE.PointLight(0xffffff, 5, 8, 2);
      l.position.set(i * 2, 2, 0);
      group.add(l);
      lights.push(l);
    }
    view.scene.add(group);
    const presetCap = resolveQualityPresetConfig(view.getQualityPreset?.() ?? 'high').maxActiveLocalLights;
    view.collectSceneLights(group);
    assert(view.localLightPool === null, 'bare viewer: no LocalLightPool without the host');
    assert(lights.every((l) => l.visible && !l.userData.__tlPooledHidden), 'bare viewer: every authored light stays visible');
    assert(
      view.getMaxActiveLocalLights() === view.getQualityPresetConfig().maxActiveLocalLights,
      `getMaxActiveLocalLights() still reports the preset cap (${view.getMaxActiveLocalLights()} / ${presetCap})`,
    );
    view.setMaxActiveLocalLights(4);
    assert(view.getMaxActiveLocalLights() === 4, 'setMaxActiveLocalLights() stored while the host is absent');
    assert(lights.every((l) => l.visible), 'bare viewer: explicit cap is inert without the host');

    // Late `three-live/lighting`: hydration configures the pool for the live viewer.
    view.gltf = {nodes: []};
    view.gltfRoot = group;
    view.modelRoot = group;
    view.modelReady = true;
    view.procHydrateDone = true;
    if (!reg.liveViewerWakers) reg.liveViewerWakers = new Set();
    const waker = () => view.hydrateLateInteractivity();
    reg.liveViewerWakers.add(waker);
    installLocalLightPool();
    reg.liveViewerWakers.delete(waker);
    assert(Boolean(reg.localLightPool), 'installLocalLightPool() registers the host');
    const pool = view.localLightPool;
    assert(pool !== null && pool.isActive, 'late three-live/lighting configures an active pool');
    assert(pool?.pointSlotCount + pool?.spotSlotCount === 4, `late pool honors the stored cap (slots=${pool?.pointSlotCount + pool?.spotSlotCount})`);
    assert(lights.every((l) => l.userData.__tlPooledHidden === true), 'late pool takes over authored point lights');
    view.dispose();
    assert(lights.every((l) => l.visible && !l.userData.__tlPooledHidden), 'dispose() restores authored visibility');
  }

  // ---------------------------------------------------------------------------
  // 4. onMeshHover: absent host never raycasts; late host dispatches.
  // ---------------------------------------------------------------------------
  {
    assert(!reg.meshHover, 'mesh hover host absent before three-live/interactivity loads');
    // tslint:disable-next-line:no-any
    const listeners: Record<string, Array<(e: any) => void>> = {};
    const canvas = makeCanvas(listeners);
    // tslint:disable-next-line:no-any
    const view = new ThreeJsView(canvas, canvas, {autoStart: false}) as any;
    let raycasts = 0;
    view.raycastFromScreenPoint = (x: number) => {
      raycasts++;
      return x < 150 ? {nodeIndex: 1} : null;
    };
    view.gltf = {nodes: [{name: 'Root'}, {name: 'Button'}]};
    const hoverLog: number[] = [];
    const spy = {name: '__t2_hover_spy', onMeshHover: (_v: unknown, n: number) => hoverLog.push(n)};
    const saved = reg.plugins.slice();
    reg.plugins.splice(0, reg.plugins.length, spy);
    const perf = globalThis.performance as any;
    const origNow = perf.now;
    let clock = 1000;
    perf.now = () => clock;
    try {
      const move = (x: number) => {
        clock += 100;
        for (const fn of listeners['pointermove'] || []) {
          fn({clientX: x, clientY: 10, pointerId: 1, pointerType: 'mouse', buttons: 0});
        }
      };
      move(50);
      for (const fn of listeners['pointerleave'] || []) fn({pointerId: 1});
      assert(raycasts === 0 && hoverLog.length === 0, 'bare viewer: no hover raycast without the host');
      installMeshHover();
      assert(Boolean(reg.meshHover), 'installMeshHover() registers the host');
      move(50);
      move(250);
      assert(hoverLog.join(',') === '1,-1', `late host dispatches onMeshHover (got ${hoverLog.join(',')})`);
    } finally {
      perf.now = origNow;
      reg.plugins.splice(0, reg.plugins.length, ...saved);
      view.dispose();
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Deferred procedural: absent view host -> 0; late host hydrates.
  // ---------------------------------------------------------------------------
  {
    installProceduralExtension(THREE, reg);
    assert(Boolean(reg.proceduralMaterialHost), 'procedural material host installed');
    assert(!reg.proceduralViewHost, 'procedural view host absent before three-live/procedural registers');
    const mat = new THREE.MeshStandardMaterial({color: 0x334455, roughness: 0.77});
    mat.userData = {xr: {material: {preset: 'turf', size: 16, seed: 9, deferred: true, baseRoughness: 1}}};
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), mat));
    const createdTextures = new Set<unknown>();
    let renders = 0;
    // tslint:disable-next-line:no-any
    const fakeView: any = {
      destroyed: false,
      modelReady: true,
      gltfRoot: root,
      gltf: {materials: [{extras: mat.userData}]},
      procHydrateDone: false,
      deferredProceduralPromise: Promise.resolve(0),
      createdTextures,
      textureAnisotropy: 4,
      renderer: {capabilities: {getMaxAnisotropy: () => 4}},
      loadedModelPlugins: new WeakSet(),
      lmHost: reg.lightmapShadows ?? null,
      requestRender: () => {
        renders++;
      },
      procHydrate: proto.procHydrate,
      procAbort: proto.procAbort,
      kickDeferredProcedural: proto.kickDeferredProcedural,
      hydrateLateInteractivity: proto.hydrateLateInteractivity,
      syncLocalLightPool: () => {},
      localLightPool: {},
    };
    const n0 = await fakeView.kickDeferredProcedural();
    assert(
      n0 === 0 && (await fakeView.deferredProceduralPromise) === 0 && mat.map === null,
      'bare viewer: deferredProceduralPromise resolves 0 without the view host',
    );
    assert(fakeView.procHydrateDone === false, 'bare viewer keeps deferred hydration pending for a late host');
    proto.procAbort.call(fakeView, 'm');
    assert(true, 'procAbort() is a no-op without the view host');
    installProceduralView();
    fakeView.hydrateLateInteractivity();
    const n1 = await fakeView.deferredProceduralPromise;
    assert(
      n1 === 1 && mat.map instanceof THREE.DataTexture && renders >= 1 && createdTextures.size >= 1,
      `late three-live/procedural hydrates deferred presets (count=${n1}, textures=${createdTextures.size})`,
    );
  }

  // ---------------------------------------------------------------------------
  // 6. Lean local shadow-light fallback (no `three-live/lighting`): first `cap`
  //    lit + visible lights, WebGL map disposal, camera-still skip, invalidate.
  // ---------------------------------------------------------------------------
  {
    assert(!reg.lightmapShadows, 'lightmap/shadow host absent for the lean fallback test');
    const group = new THREE.Group();
    const hidden = new THREE.Group();
    hidden.visible = false;
    group.add(hidden);
    const mk = (intensity: number, parent: THREE.Object3D) => {
      const l = new THREE.PointLight(0xffffff, intensity, 10, 2);
      parent.add(l);
      return l;
    };
    const dark = mk(0, group);
    const inHidden = mk(5, hidden);
    const a = mk(5, group);
    const b = mk(5, group);
    const c = mk(5, group);
    const list = [dark, inHidden, a, b, c];
    let invalidations = 0;
    // tslint:disable-next-line:no-any
    const fake: any = {
      localShadowLights: list,
      renderer: {shadowMap: {enabled: true}},
      maxLocalShadowLights: 2,
      camera: {position: new THREE.Vector3(0, 0, 0)},
      lastLocalShadowCamPos: null,
      localShadowTmpPos: new THREE.Vector3(),
      isWebGPURenderer: false,
      invalidateShadowMap: () => {
        invalidations++;
      },
    };
    proto.updateLocalShadowLights.call(fake, true);
    assert(
      !dark.castShadow && !inHidden.castShadow && a.castShadow && b.castShadow && !c.castShadow,
      'lean fallback skips zero-intensity / hidden lights, then takes the first cap',
    );
    assert(invalidations === 1, 'lean fallback invalidates the shadow map when casters change');
    proto.updateLocalShadowLights.call(fake, false);
    assert(invalidations === 1, 'lean fallback skips the update while the camera is still');
    // Turning a caster off releases its WebGL shadow map.
    let disposed = 0;
    // tslint:disable-next-line:no-any
    (a.shadow as any).map = {dispose: () => disposed++};
    a.intensity = 0;
    proto.updateLocalShadowLights.call(fake, false);
    assert(
      !a.castShadow && b.castShadow && c.castShadow && disposed === 1 && a.shadow.map === null,
      `dimmed caster hands its slot on and disposes its WebGL map (disposed=${disposed})`,
    );
    assert(invalidations === 2, 'slot hand-off invalidates the shadow map');
    fake.isWebGPURenderer = true;
    // tslint:disable-next-line:no-any
    (b.shadow as any).map = {dispose: () => disposed++};
    b.visible = false;
    proto.updateLocalShadowLights.call(fake, false);
    assert(!b.castShadow && disposed === 1, 'WebGPU keeps shadow maps (no dispose) when a caster turns off');
  }

  // ---------------------------------------------------------------------------
  // 7. Version skew: an older plugin host without the Tier 2 methods is inert.
  // ---------------------------------------------------------------------------
  {
    const savedPtr = reg.animationPointer;
    const savedTrs = reg.interactivityTrsSync;
    try {
      reg.animationPointer = {parse: () => [], Player: class {}};
      const bin = new ArrayBuffer(4);
      // tslint:disable-next-line:no-any
      const fv: any = {gltf: {animations: []}, pointerAnimBin: bin, pointerAnimPlayer: null};
      let threw = false;
      try {
        proto.initPointerAnim.call(fv, null, true);
      } catch {
        threw = true;
      }
      assert(!threw && fv.pointerAnimPlayer === null, 'animationPointer host without setup() is inert (no throw)');
      assert(fv.pointerAnimBin === bin, 'BIN is kept for a newer pointer host');
      let synced = 0;
      reg.interactivityTrsSync = {collectActiveClips: () => [], syncClips: () => synced++};
      threw = false;
      try {
        proto.syncAllPosedClipsToGltf.call({
          activeAction: null,
          clampedAnims: new Map(),
          collectActiveMixerClips: proto.collectActiveMixerClips,
          syncClipsToGltf: proto.syncClipsToGltf,
        });
      } catch {
        threw = true;
      }
      assert(!threw && synced === 0, 'interactivityTrsSync host without posed() is inert (no throw)');
      threw = false;
      try {
        const prim = {_matDirty: true};
        reg.interactivityTrsSync?.mat?.(prim, {});
      } catch {
        threw = true;
      }
      assert(!threw, 'interactivityTrsSync host without mat() is skipped by the optional call');
    } finally {
      reg.animationPointer = savedPtr;
      reg.interactivityTrsSync = savedTrs;
    }
  }

  console.log(`\nViewer Slim Tier 2 tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
