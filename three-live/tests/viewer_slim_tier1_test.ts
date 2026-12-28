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
 * @fileoverview Viewer Slim Tier 1 regression suite.
 *
 *  1. Import graph: the lean `three-live-viewer` entry (`viewer.ts`) must not
 *     bundle `khr-animation-pointer.ts`, `lightmap-shadows.ts`, or
 *     `usdz-anim-ext.ts`; `index.ts` / `full.ts` / `webgpu-viewer.ts` and the
 *     `three-live/animation` + `three-live/lighting` plugins must.
 *  2. USDZ goldens: static output is byte-identical with and without the
 *     animated USD writer extension; animated / skinned / morph output with the
 *     extension is byte-identical to the pre-split writer; without it the
 *     bare viewer exports static USDZ (no UsdSkel / BlendShape / timeSamples).
 *  3. Late plugin load: `KHR_animation_pointer` clips and `MOZ_lightmap` moods
 *     hydrate on already-loaded viewers when the plugin registers afterwards.
 *  4. Pointer playback works once `three-live/animation` is installed.
 *  5. `max-local-shadow-lights` stays observed / forwarded and nearest-N local
 *     shadows engage when `three-live/lighting` loads late.
 */

import * as THREE_NS from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {buildUsdzFixtures, fnv1a} from './fixtures/usdz_anim_fixtures';
import {packGLBDataToArrayBuffer, parseGLB} from '../src/glb-utils';
import {installAnimationPointer} from '../src/khr-animation-pointer';
import {installLightmapShadows} from '../src/lightmap-shadows';
import {getSharedRegistry} from '../src/plugin';
import {generateUSDA, glbToUSDZ} from '../src/three-convert';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {installUsdzAnimExt} from '../src/usdz-anim-ext';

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
    `bundle:true,format:'esm',write:false,metafile:true,minify:true,logLevel:'silent',outfile:'/tmp/tl-slim.js',` +
    `external:['three','three/*'],define:{IS_DEV:'false',ENABLE_NATIVE_HOOKS:'false',ENABLE_SERVER_EXTRACT:'false'}});` +
    `const o=r.metafile.outputs[Object.keys(r.metafile.outputs).find((k)=>k.endsWith('.js'))].inputs;` +
    `const m={};for(const[k,v]of Object.entries(o)){const b=k.split('/').pop();m[b]=(m[b]||0)+v.bytesInOutput;}` +
    `process.stdout.write(JSON.stringify(m));`;
  const out = execFileSync(process.execPath, ['-e', script], {
    cwd: path.dirname(srcDir),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out);
}

/**
 * Evaluates built dist bundles (in order) in one fresh `vm` context with a
 * minimal DOM stub and returns the shared registry they populated.
 */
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

const HOSTS = ['lightmapShadows', 'animationPointer', 'usdzAnimExt'];

// Pre-split writer goldens (`fnv1a` of GLB input / USDA / USDZ), captured on
// `origin/main` @ fd838f1a. Byte comparisons only run while the fixture GLB is
// unchanged (an unrelated `sceneToGLB` change re-baselines the GLB hash).
const PRE_SPLIT_GOLDENS: Record<string, {glb: string; usda: string; usdz: string}> = {
  static_scene: {glb: '3d589bcb:12336', usda: '815bc3ef:14068', usdz: 'dad1946b:14431'},
  skinned_arm: {glb: 'cf9ea8cc:6244', usda: '0655993b:9347', usdz: 'f836afed:9489'},
  morph_face: {glb: '87f86277:6000', usda: 'a0a1dc17:6840', usdz: '0a362502:6982'},
  trs_material_vis: {glb: '09aa27dc:9952', usda: '38b16daf:8434', usdz: 'f8883bb1:8576'},
  multi_prim: {glb: 'f97b9115:2316', usda: 'fbda5a27:3692', usdz: '1e71783e:3834'},
  instanced: {glb: '448f6539:2816', usda: '61d623a7:2930', usdz: '9708705f:3072'},
  lightmap: {glb: '1e3105f5:2132', usda: '8f817a53:1918', usdz: '48c9d706:2522'},
  lights_rect_point: {glb: 'e92f26bd:3668', usda: '3794470d:2924', usdz: '201bd6ef:3066'},
  invisible_static: {glb: '92612628:4312', usda: '07c8cb26:5151', usdz: '3da8fd90:5293'},
  skinned_morph_2skins: {glb: '2640a3db:12624', usda: 'a801df76:17324', usdz: 'fa03f62c:17466'},
  two_clips: {glb: '054e01ee:2856', usda: 'e5d1e5d3:2383', usdz: 'ac28337c:2525'},
  light_anim: {glb: '212395a2:3368', usda: 'f3bc8148:2005', usdz: '41a598ac:2147'},
};

const ANIM_USD_RE = /timeSamples|SkelAnimation|BlendShape|skel:|def SkelRoot|def Skeleton/;

async function run(): Promise<void> {
  console.log('=== Viewer Slim Tier 1: static/animated USD split, pointer + lightmap plugins ===');

  // ---------------------------------------------------------------------------
  // 1. Import graph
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
      const SLIM = ['khr-animation-pointer.ts', 'lightmap-shadows.ts', 'usdz-anim-ext.ts'];
      const viewer = moduleBytes(srcDir, 'viewer.ts');
      for (const mod of SLIM) {
        assert(!viewer[mod], `three-live-viewer graph excludes ${mod} (${viewer[mod] ?? 0} B)`);
      }
      assert(!viewer['three-author.ts'], 'three-live-viewer graph excludes three-author.ts');
      assert(!viewer['lighting-runtime.ts'], 'three-live-viewer graph excludes lighting-runtime.ts');
      assert((viewer['three-convert.ts'] ?? 0) > 0, 'three-live-viewer keeps static glbToUSDZ (three-convert.ts)');
      assert(
        (viewer['three-convert.ts'] ?? 0) < 46000,
        `three-convert.ts stays lean in the viewer (< 46000 B minified, got ${viewer['three-convert.ts']})`,
      );
      for (const entry of ['index.ts', 'full.ts', 'webgpu-viewer.ts']) {
        const g = moduleBytes(srcDir, entry);
        for (const mod of SLIM) {
          assert((g[mod] ?? 0) > 0, `${entry} graph keeps ${mod}`);
        }
      }
      const anim = moduleBytes(srcDir, 'animation.ts');
      assert((anim['khr-animation-pointer.ts'] ?? 0) > 0, 'three-live/animation bundles the KHR_animation_pointer runtime');
      assert((anim['usdz-anim-ext.ts'] ?? 0) > 0, 'three-live/animation bundles the animated USD writer');
      assert(!anim['three-convert.ts'], 'three-live/animation does not re-bundle three-convert.ts');
      const lighting = moduleBytes(srcDir, 'lighting.ts');
      assert((lighting['lightmap-shadows.ts'] ?? 0) > 0, 'three-live/lighting bundles MOZ_lightmap + local shadow selection');
      for (const entry of ['compiler-bundle.ts', 'three-author.ts', 'three-convert-bundle.ts', 'three-xr.ts']) {
        const g = moduleBytes(srcDir, entry);
        assert((g['usdz-anim-ext.ts'] ?? 0) > 0, `${entry} keeps the animated USD writer (headless/compiler USDZ)`);
      }
      const view = moduleBytes(srcDir, 'three-view-entry.ts');
      assert(
        (view['khr-animation-pointer.ts'] ?? 0) > 0 && (view['lightmap-shadows.ts'] ?? 0) > 0,
        'three-view.js entry keeps pointer + lightmap hosts',
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 1b. Dist smoke: bundles compiled with THREE_LIVE_BUNDLED_HOSTS=true must
  //     actually install every host at init; the lean viewer must not, and the
  //     opt-in plugin bundles must install theirs on top of it.
  // ---------------------------------------------------------------------------
  {
    const distDir = path.join(path.dirname(findSrcDir()), 'dist');
    if (!fs.existsSync(path.join(distDir, 'three-live-viewer.min.js'))) {
      console.log('   ℹ️  dist/ not built; skipping dist host smoke test (run `npm run build`)');
    } else {
      for (const f of ['three-live.min.js', 'three-live-full.min.js', 'three-live-webgpu.min.js', 'three-view.cjs']) {
        if (!fs.existsSync(path.join(distDir, f))) continue;
        let r: any = null;
        try {
          r = loadDistRegistry(distDir, [f]);
        } catch (e) {
          assert(false, `${f} evaluates with a minimal DOM stub (${String(e).slice(0, 160)})`);
          continue;
        }
        // `three-view.js` is ThreeJsView only (no USDZ export), so no USD writer.
        for (const h of f === 'three-view.cjs' ? HOSTS.slice(0, 2) : HOSTS) {
          assert(Boolean(r?.[h]), `dist/${f} installs registry.${h} at init`);
        }
      }
      const bare = loadDistRegistry(distDir, ['three-live-viewer.min.js']);
      for (const h of HOSTS) assert(!bare?.[h], `dist/three-live-viewer.min.js leaves registry.${h} unset`);
      const withPlugins = loadDistRegistry(distDir, [
        'three-live-viewer.min.js',
        'three-live-animation.min.js',
        'three-live-lighting.min.js',
      ]);
      for (const h of HOSTS) {
        assert(Boolean(withPlugins?.[h]), `viewer + animation + lighting plugin bundles install registry.${h}`);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. USDZ goldens (three-author import installs the extension by default)
  // ---------------------------------------------------------------------------
  const fixtures = buildUsdzFixtures();
  {
    assert(Boolean(reg.usdzAnimExt), 'three-author installs the animated USD writer extension');
    const ext = reg.usdzAnimExt;
    for (const [name, glb, kind] of fixtures) {
      const golden = PRE_SPLIT_GOLDENS[name]!;
      reg.usdzAnimExt = ext;
      const withUsda = generateUSDA(glb);
      const withUsdz = glbToUSDZ(glb);
      reg.usdzAnimExt = undefined;
      const noUsda = generateUSDA(glb);
      const noUsdz = glbToUSDZ(glb);
      reg.usdzAnimExt = ext;
      // A changed fixture GLB means `sceneToGLB` output moved: re-baseline the
      // goldens from a pre-split writer (origin/main @ fd838f1a) rather than skip.
      assert(
        fnv1a(glb) === golden.glb,
        `${name}: fixture GLB matches golden input (got ${fnv1a(glb)}; re-baseline PRE_SPLIT_GOLDENS if sceneToGLB changed)`,
      );
      assert(fnv1a(withUsdz) === golden.usdz, `${name}: USDZ with extension byte-identical to pre-split writer`);
      assert(fnv1a(withUsda) === golden.usda, `${name}: USDA with extension byte-identical to pre-split writer`);
      if (kind === 'static') {
        assert(
          noUsdz.length === withUsdz.length && noUsdz.every((b, i) => b === withUsdz[i]),
          `${name}: static USDZ byte-identical with and without the extension`,
        );
        assert(fnv1a(noUsdz) === golden.usdz, `${name}: bare-viewer static USDZ byte-identical to pre-split writer`);
        assert(noUsda === withUsda, `${name}: static USDA identical with and without the extension`);
      } else {
        assert(ANIM_USD_RE.test(withUsda), `${name}: extension emits UsdSkel / BlendShape / timeSamples`);
        assert(!ANIM_USD_RE.test(noUsda), `${name}: bare viewer emits static USDA (no skel / blendshape / timeSamples)`);
        assert(noUsda.includes('def Xform "Root"'), `${name}: bare viewer root is a plain Xform`);
        assert(noUsdz.length > 0 && noUsdz[0] === 0x50 && noUsdz[1] === 0x4b, `${name}: bare viewer still packs a valid USDZ`);
      }
    }
    // installUsdzAnimExt is idempotent and restores the extension.
    reg.usdzAnimExt = undefined;
    installUsdzAnimExt();
    installUsdzAnimExt();
    assert(Boolean(reg.usdzAnimExt), 'installUsdzAnimExt() (re)installs the extension idempotently');
  }

  // ---------------------------------------------------------------------------
  // 3a/4. KHR_animation_pointer: absent -> no-op; late install -> hydrate + play
  // ---------------------------------------------------------------------------
  {
    assert(!reg.animationPointer, 'KHR_animation_pointer runtime absent before three-live/animation loads');
    const glb = fixtures.find(([n]) => n === 'trs_material_vis')![1];
    const {gltf, bin} = parseGLB(glb);
    const hasPointer = (gltf.animations ?? []).some((a: any) =>
      (a.channels ?? []).some((c: any) => c?.target?.path === 'pointer'),
    );
    assert(hasPointer, 'fixture carries KHR_animation_pointer material channels');
    const boxMeshIdx = gltf.nodes.find((n: any) => n.name === 'Box').mesh;
    const boxMatIdx = gltf.meshes[boxMeshIdx].primitives[0].material;
    const liveMat = new THREE_NS.MeshStandardMaterial({color: 0xff0000});
    const assoc = new Map<any, any>([[liveMat, {materials: boxMatIdx}]]);
    let renders = 0;
    const events: string[] = [];
    const fakeView: any = {
      destroyed: false,
      procHydrateDone: true,
      modelReady: true,
      gltf,
      gltfRoot: {},
      gltfParser: {associations: assoc},
      pointerAnimBin: bin,
      pointerAnimPlayer: null,
      pointerAnimTimeSec: 0,
      animationCurrentTimeSec: 0,
      threeClips: [],
      animations: [],
      autoplay: true,
      playingAnimation: false,
      animationName: null,
      activeAction: null,
      nodeObjects: [],
      loadedModelPlugins: new Set(),
      lmHost: reg.lightmapShadows ?? null,
      container: {dispatchEvent: (e: any) => events.push(e.type)},
      getAvailableAnimations(): string[] {
        return this.animations.map((a: any) => a.name);
      },
      requestRender: () => { renders++; },
      hasActiveInteractivityPlugin: proto.hasActiveInteractivityPlugin,
      defaultPointerAnimIndex: proto.defaultPointerAnimIndex,
      pointerAnimKey: proto.pointerAnimKey,
      initPointerAnim: proto.initPointerAnim,
      kickDeferredProcedural: () => Promise.resolve(0),
      syncAllPosedClipsToGltf: () => {},
    };
    proto.hydrateLateInteractivity.call(fakeView);
    assert(fakeView.pointerAnimPlayer === null, 'bare viewer: pointer clips stay inert without the plugin');
    assert(fakeView.pointerAnimBin === bin, 'bare viewer retains the BIN for pointer assets awaiting a late plugin');
    assert(fv(liveMat) === 'ff0000', 'bare viewer leaves material color untouched');

    // Late registration wakes live viewers (`wakeLiveViewers`) which re-run hydration.
    if (!reg.liveViewerWakers) reg.liveViewerWakers = new Set();
    const waker = () => proto.hydrateLateInteractivity.call(fakeView);
    reg.liveViewerWakers.add(waker);
    installAnimationPointer();
    reg.liveViewerWakers.delete(waker);
    assert(Boolean(reg.animationPointer), 'installAnimationPointer() registers the runtime');
    assert(fakeView.pointerAnimPlayer !== null, 'late three-live/animation hydrates pointer clips on a loaded viewer');
    assert(fakeView.pointerAnimBin === null, 'BIN released after late hydration');
    assert(renders > 0, 'late hydration requests a render');
    assert(
      fakeView.animations.some((a: any) => a.name === 'Jumps' && a.duration >= 2 - 1e-6),
      'late hydration lists the pointer clip with its full duration',
    );
    assert(fakeView.playingAnimation === true, 'late hydration resumes pointer-only autoplay');
    assert(
      events.includes('animations-change') && events.includes('play'),
      `late hydration dispatches animations-change + play (got ${JSON.stringify(events)})`,
    );
    // 4. Playback: pointer material track lerps red -> blue over 2 s.
    const player = fakeView.pointerAnimPlayer;
    player.apply(2, 'Jumps', false);
    assert(liveMat.color.b > 0.9 && liveMat.color.r < 0.1, `pointer playback drives material color (got #${fv(liveMat)})`);
    player.apply(1, 'Jumps', false);
    assert(liveMat.color.r > 0.1 && liveMat.color.b > 0.1, 'pointer playback interpolates mid-clip');

    // Load-time path: with the runtime present, initPointerAnim builds the player immediately.
    events.length = 0;
    const fresh: any = {...fakeView, pointerAnimBin: bin, pointerAnimPlayer: null, animations: [], playingAnimation: false};
    proto.initPointerAnim.call(fresh, assoc);
    assert(events.length === 0, 'load-time pointer init dispatches no extra events (load covers it)');
    assert(fresh.pointerAnimPlayer !== null && fresh.playingAnimation === true, 'load-time pointer player + autoplay with plugin installed');
  }

  // ---------------------------------------------------------------------------
  // 3b. MOZ_lightmap late hydration
  // ---------------------------------------------------------------------------
  {
    assert(!reg.lightmapShadows, 'MOZ_lightmap host absent before three-live/lighting loads');
    const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const uv1 = new Float32Array([0.1, 0.1, 0.9, 0.1, 0.1, 0.9]);
    const binU8 = new Uint8Array(pos.byteLength + nrm.byteLength + uv1.byteLength);
    binU8.set(new Uint8Array(pos.buffer), 0);
    binU8.set(new Uint8Array(nrm.buffer), pos.byteLength);
    binU8.set(new Uint8Array(uv1.buffer), pos.byteLength + nrm.byteLength);
    const lmGltf = {
      asset: {version: '2.0'},
      extensionsUsed: ['MOZ_lightmap'],
      buffers: [{byteLength: binU8.byteLength}],
      bufferViews: [
        {buffer: 0, byteOffset: 0, byteLength: pos.byteLength},
        {buffer: 0, byteOffset: pos.byteLength, byteLength: nrm.byteLength},
        {buffer: 0, byteOffset: pos.byteLength + nrm.byteLength, byteLength: uv1.byteLength},
      ],
      accessors: [
        {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0]},
        {bufferView: 1, componentType: 5126, count: 3, type: 'VEC3'},
        {bufferView: 2, componentType: 5126, count: 3, type: 'VEC2'},
      ],
      images: [{name: 'base_lm'}, {name: 'dusk_lm'}],
      textures: [{source: 0}, {source: 1}],
      materials: [
        {
          name: 'Baked',
          extensions: {MOZ_lightmap: {index: 0, texCoord: 1, intensity: 1.5}},
          extras: {xr: {lightMapMoods: {dusk: {index: 1, texCoord: 1, intensity: 0.5}}}},
        },
      ],
      meshes: [{primitives: [{attributes: {POSITION: 0, NORMAL: 1, TEXCOORD_1: 2}, material: 0}]}],
      nodes: [{name: 'Tri', mesh: 0}],
      scenes: [{nodes: [0]}],
      scene: 0,
    };
    const glbBuf = packGLBDataToArrayBuffer({gltf: lmGltf, bin: binU8.buffer});
    const loader = new GLTFLoader();
    loader.register(() => ({
      name: 'TEST_mock_texture',
      loadTexture(texIdx: number) {
        const t = new THREE_NS.Texture();
        t.name = ['baseTex', 'duskTex'][texIdx] ?? `t${texIdx}`;
        (t as any).image = {width: 4, height: 4, complete: true};
        return Promise.resolve(t);
      },
    }));
    // Bare-viewer loader: ThreeJsView's forwarder registers no MOZ_lightmap plugin without the host.
    const ctorSrc = String(ThreeJsView);
    assert(ctorSrc.includes('__tlLm'), 'ThreeJsView registers a host-forwarding MOZ_lightmap GLTFLoader plugin');
    const gltfRes = await new Promise<any>((resolve, reject) => loader.parse(glbBuf, '', resolve, reject));
    const mesh = gltfRes.scene.getObjectByName('Tri') as THREE_NS.Mesh;
    const mat = mesh.material as THREE_NS.MeshStandardMaterial;
    assert(!mat.lightMap, 'bare viewer: MOZ_lightmap ignored without three-live/lighting');

    const created = new Set<any>();
    let rerenders = 0;
    const lmView: any = {
      destroyed: false,
      procHydrateDone: true,
      modelReady: true,
      gltf: lmGltf,
      gltfRoot: gltfRes.scene,
      gltfParser: gltfRes.parser,
      pointerAnimBin: null,
      loadedModelPlugins: new Set(),
      lmHost: null,
      activeMoodRaw: null,
      timeOfDayRaw: null,
      meshObjects: [mesh],
      createdTextures: created,
      localShadowLights: [],
      requestRender: () => { rerenders++; },
      render: () => {},
      applyTextureAnisotropy: () => {},
      registerLightMapTextures: proto.registerLightMapTextures,
      applyLightMapMoods: proto.applyLightMapMoods,
      syncLightMapsForRoot: proto.syncLightMapsForRoot,
      updateLocalShadowLights: proto.updateLocalShadowLights,
      kickDeferredProcedural: () => Promise.resolve(0),
    };
    proto.hydrateLateInteractivity.call(lmView);
    assert(!mat.lightMap && lmView.lmHost === null, 'no lightmap hydration while the host is absent');
    proto.applyLightMapMoods.call(lmView, 'dusk');
    assert(!mat.lightMap, 'applyLightMapMoods is a no-op without the host');

    if (!reg.liveViewerWakers) reg.liveViewerWakers = new Set();
    const waker = () => proto.hydrateLateInteractivity.call(lmView);
    reg.liveViewerWakers.add(waker);
    installLightmapShadows();
    reg.liveViewerWakers.delete(waker);
    assert(Boolean(reg.lightmapShadows), 'installLightmapShadows() registers the host');
    assert(lmView.lmHost === reg.lightmapShadows, 'late host marks the viewer hydrated');
    for (let i = 0; i < 20 && !mat.lightMap; i++) await new Promise((r) => setTimeout(r, 5));
    assert(mat.lightMap?.name === 'baseTex', 'late three-live/lighting hydrates the base MOZ_lightmap');
    assert(Math.abs(mat.lightMapIntensity - 1.5) < 1e-6, 'late lightmap keeps authored intensity');
    assert(created.size >= 2, 'late lightmap textures registered for disposal');
    assert(rerenders > 0, 'late lightmap hydration re-renders');
    proto.applyLightMapMoods.call(lmView, 'dusk');
    assert(mat.lightMap?.name === 'duskTex' && Math.abs(mat.lightMapIntensity - 0.5) < 1e-6, 'late lightmap moods swap');
    proto.applyLightMapMoods.call(lmView, JSON.stringify({name: 'off'}));
    assert(mat.lightMap?.name === 'baseTex', 'JSON mood input restores the base lightmap');

    // A material upgraded through the scene-graph API before the host arrives
    // (SceneGraphModel copies parser.associations onto the upgraded material)
    // still receives its lightmap on late hydration.
    const res2 = await new Promise<any>((resolve, reject) => loader.parse(glbBuf, '', resolve, reject));
    const mesh2 = res2.scene.getObjectByName('Tri') as THREE_NS.Mesh;
    const orig = mesh2.material as THREE_NS.MeshStandardMaterial;
    const phys = new THREE_NS.MeshPhysicalMaterial();
    THREE_NS.MeshStandardMaterial.prototype.copy.call(phys, orig);
    res2.parser.associations.set(phys, res2.parser.associations.get(orig));
    mesh2.material = phys;
    const lmView2: any = {...lmView, gltfRoot: res2.scene, gltfParser: res2.parser, meshObjects: [mesh2], lmHost: null};
    proto.hydrateLateInteractivity.call(lmView2);
    for (let i = 0; i < 20 && !phys.lightMap; i++) await new Promise((r) => setTimeout(r, 5));
    assert(phys.lightMap?.name === 'baseTex', 'late lightmap hydrates a scene-graph-upgraded material');
  }

  // ---------------------------------------------------------------------------
  // 5. max-local-shadow-lights forwarding + nearest-N engaging late
  // ---------------------------------------------------------------------------
  {
    assert(
      ThreeLiveElement.observedAttributes.includes('max-local-shadow-lights'),
      '<three-live> still observes max-local-shadow-lights',
    );
    const attrs = new Map<string, string>();
    let forwarded: number | null = null;
    const fakeEl: any = {
      getAttr: (k: string) => attrs.get(k) ?? null,
      setAttr: (k: string, v: string | null) => {
        const prev = attrs.get(k) ?? null;
        if (v === null) attrs.delete(k);
        else attrs.set(k, v);
        ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, k, prev, v);
      },
      viewer: {setMaxLocalShadowLights: (n: number) => { forwarded = n; }},
    };
    const desc = Object.getOwnPropertyDescriptor(ThreeLiveElement.prototype, 'maxLocalShadowLights')!;
    desc.set!.call(fakeEl, 2);
    assert(forwarded === 2, 'max-local-shadow-lights forwards to the viewer');
    desc.set!.call(fakeEl, 99);
    assert(forwarded === 16, 'max-local-shadow-lights clamps to 16');

    // Simulate a bare viewer (host temporarily removed), then the lighting plugin arriving late.
    const host = reg.lightmapShadows;
    reg.lightmapShadows = undefined;
    const root = new THREE_NS.Group();
    const lights: THREE_NS.PointLight[] = [];
    for (const x of [10, 1, 3, 2]) {
      const l = new THREE_NS.PointLight(0xffffff, 100, 0);
      l.position.set(x, 0, 0);
      l.userData = {shadow: {cast: true}};
      lights.push(l);
      root.add(l);
    }
    root.updateMatrixWorld(true);
    const view: any = {
      gltf: null,
      nodeObjects: [],
      shadowMapsMode: 'auto',
      maxLocalShadowLights: 4,
      maxLocalShadowLightsOverride: null,
      sceneLightEntries: [],
      localShadowLights: [],
      lastLocalShadowCamPos: null,
      localShadowTmpPos: new THREE_NS.Vector3(),
      selfTaggedFixtureEntries: [],
      originalEmissiveIntensities: new Map(),
      renderer: {shadowMap: {enabled: true}, capabilities: {maxTextureSize: 4096}},
      camera: {position: new THREE_NS.Vector3(0, 0, 0)},
      resolveShadowMapSize: (b: number) => b,
      applyShadowMapSize: () => {},
      invalidateShadowMap: () => {},
      requestRender: () => {},
      updateLocalShadowLights: proto.updateLocalShadowLights,
      getQualityPresetConfig: () => ({}),
      // hydrateLateInteractivity requirements
      destroyed: false,
      procHydrateDone: true,
      modelReady: true,
      gltfRoot: root,
      gltfParser: null,
      pointerAnimBin: null,
      loadedModelPlugins: new Set(),
      lmHost: null,
      kickDeferredProcedural: () => Promise.resolve(0),
    };
    view.gltf = {};
    proto.collectSceneLights.call(view, root);
    ThreeJsView.prototype.setMaxLocalShadowLights.call(view, 2);
    const activeBare = lights.map((l, i) => (l.castShadow ? i : -1)).filter((i) => i >= 0);
    assert(
      JSON.stringify(activeBare) === '[0,1]',
      `bare viewer keeps the first max-local-shadow-lights authored shadow lights (got ${JSON.stringify(activeBare)})`,
    );
    reg.lightmapShadows = host;
    proto.hydrateLateInteractivity.call(view);
    const activeLate = lights.map((l, i) => (l.castShadow ? i : -1)).filter((i) => i >= 0);
    assert(
      JSON.stringify(activeLate) === '[1,3]',
      `late three-live/lighting engages nearest-N (cap=2 -> x=1, x=2; got ${JSON.stringify(activeLate)})`,
    );
    assert(view.lmHost === host, 'late lighting host recorded on the viewer');
  }

  console.log(`\nViewer Slim Tier 1 tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

function fv(m: THREE_NS.MeshStandardMaterial): string {
  return m.color.getHexString();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
