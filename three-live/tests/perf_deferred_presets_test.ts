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
 * @fileoverview Zero-rasterize deferred procedural presets: in
 * `proceduralTextures: 'defer'` mode (or `ProceduralTexture.<preset>({deferred:
 * true})`) `makePreset()` never runs full-res `presetPixels()`; fallback
 * averages come from a point-sampled lattice that is bit-identical to the
 * full-res stride average, deferred GLBs stay byte-identical, and lazily
 * materialized pixels (embed export / canvas reads) stay bit-identical.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {performance} from 'perf_hooks';
import {registerPlugin} from '../src/plugin';
import {installProceduralExtension, proceduralPlugin} from '../src/plugins/procedural';
import {configureSecurityLimits} from '../src/security-limits';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';

registerPlugin(proceduralPlugin);
configureSecurityLimits({maxTextures: 4096, maxHeapBytes: 256 * 1024 * 1024});

let passed = 0;
let failed = 0;
function assert(cond: unknown, label: string): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${label}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${label}`);
    failed++;
  }
}

// tslint:disable-next-line:no-any
type AnyRec = Record<string, any>;

/** 31 presets (24 kinds + 7 knob variants), mirroring the house_model_v2 material mix. */
const SPECS: Array<[string, AnyRec]> = [
  ['checkerboard', {}], ['grid', {}], ['wood', {}], ['marble', {}], ['brushedMetal', {}],
  ['carbonFiber', {}], ['concrete', {}], ['brick', {}], ['fabric', {}], ['leather', {}],
  ['rust', {}], ['clapboard', {}], ['shiplap', {}], ['stucco', {}], ['shingle', {}],
  ['subwayTile', {}], ['stackedTile', {}], ['herringbone', {}], ['hexTile', {}],
  ['terrazzo', {}], ['bark', {}], ['asphalt', {}], ['soil', {}], ['turf', {}],
  ['wood', {grain: 'straight', seed: 7, color: '#a0522d'}],
  ['subwayTile', {groutWidth: 0.05, bevel: 0.2, variation: 0.8}],
  ['fabric', {weave: 'twill', variation: 0.3}],
  ['asphalt', {variation: 0.9, seed: 3}],
  ['shiplap', {buttJoints: 3, repeat: [1, 4]}],
  ['concrete', {seed: 11, normalStrength: 0}],
  ['brick', {seed: 5, aoStrength: 0.6, repeat: 2}],
];

function freshInstall(mode?: 'embed' | 'defer'): {PT: AnyRec; reg: AnyRec} {
  const reg: AnyRec = {__tlProceduralStats: true};
  installProceduralExtension(THREE, reg);
  if (mode) reg.proceduralRun.proceduralTexturesMode = mode;
  return {PT: reg.authorNamespace.ProceduralTexture, reg};
}

function buildScene(PT: AnyRec, extra: AnyRec = {}): {scene: AnyRec; sets: AnyRec[]} {
  // tslint:disable-next-line:no-any
  const T = THREE as any;
  const scene = new T.Scene();
  const geo = new T.BoxGeometry(1, 1, 1);
  const sets: AnyRec[] = [];
  SPECS.forEach(([name, opts], i) => {
    const set = PT[name]({size: 256, ...opts, ...extra});
    sets.push(set);
    const m = new T.Mesh(geo, new T.MeshStandardMaterial({...set, name: `m${i}`}));
    m.name = `n${i}`;
    m.position.set(i, 0, 0);
    scene.add(m);
  });
  return {scene, sets};
}

/** Small fixed scene for golden hashes (mirrors scripts used on main to make the fixture). */
function buildGoldenScene(PT: AnyRec): AnyRec {
  // tslint:disable-next-line:no-any
  const T = THREE as any;
  const scene = new T.Scene();
  const geo = new T.BoxGeometry(1, 1, 1);
  GOLDEN_SPECS.forEach(([name, opts], i) => {
    const m = new T.Mesh(geo, new T.MeshStandardMaterial({...PT[name]({size: 64, ...opts}), name: `g${i}`}));
    m.name = `g${i}`;
    m.position.set(i, 0, 0);
    scene.add(m);
  });
  return scene;
}
const GOLDEN_SPECS: Array<[string, AnyRec]> = [
  ['wood', {seed: 3}], ['brick', {aoStrength: 0.5}], ['subwayTile', {groutWidth: 0.04}],
  ['fabric', {weave: 'twill'}], ['concrete', {normalStrength: 0}], ['turf', {repeat: [2, 3]}],
];

function eqBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function main(): Promise<void> {
  console.log('\n🧪 Zero-rasterize deferred procedural presets\n');

  // 1. Eager (embed) cold baseline: one full-res raster per unique preset.
  const eager = freshInstall();
  let t0 = performance.now();
  const eagerBuilt = buildScene(eager.PT);
  const eagerBuildMs = performance.now() - t0;
  assert(eager.reg.proceduralPresetStats.rasters === SPECS.length,
    `embed mode rasterizes all ${SPECS.length} presets eagerly (${eager.reg.proceduralPresetStats.rasters})`);
  t0 = performance.now();
  const eagerDeferGlb = eagerBuilt.scene.toGLB({proceduralTextures: 'defer'});
  const eagerDeferMs = performance.now() - t0;

  // 2. Defer cold: zero presetPixels() calls end to end.
  const lazy = freshInstall('defer');
  t0 = performance.now();
  const lazyBuilt = buildScene(lazy.PT);
  const lazyBuildMs = performance.now() - t0;
  assert(lazy.reg.proceduralPresetStats.rasters === 0, 'defer mode: makePreset() performs 0 full-res rasters');
  t0 = performance.now();
  // Scene.toGLB() runs SceneQuotaValidator too (must not touch pixels).
  const lazyDeferGlb = lazyBuilt.scene.toGLB({proceduralTextures: 'defer'});
  const lazyDeferMs = performance.now() - t0;
  assert(lazy.reg.proceduralPresetStats.rasters === 0, 'defer mode: deferred GLB export performs 0 full-res rasters');
  assert(lazy.reg.proceduralPresetStats.samples === SPECS.length,
    `defer mode: ${SPECS.length} coarse average samples (${lazy.reg.proceduralPresetStats.samples})`);
  const eagerTotal = eagerBuildMs + eagerDeferMs;
  const lazyTotal = lazyBuildMs + lazyDeferMs;
  console.log(`   ⏱  cold ${SPECS.length}-preset build+defer export: eager ${eagerTotal.toFixed(1)} ms ` +
    `(build ${eagerBuildMs.toFixed(1)}) -> zero-rasterize ${lazyTotal.toFixed(1)} ms (build ${lazyBuildMs.toFixed(1)}), ` +
    `${(eagerTotal / Math.max(lazyTotal, 0.01)).toFixed(1)}x`);
  assert(lazyTotal * 4 < eagerTotal, 'zero-rasterize cold compile is >= 4x faster than eager rasterization');

  // 3. Deferred GLB output is byte-identical to today's (eager) defer output.
  assert(eqBytes(lazyDeferGlb, eagerDeferGlb),
    `deferred GLB byte-identical to eager defer export (${lazyDeferGlb.byteLength} bytes)`);

  // 4. Fallback averages: tolerance 0 (bit-identical) vs the full-res stride average.
  let avgOk = true;
  let maxDelta = 0;
  lazyBuilt.sets.forEach((set, i) => {
    const a = set.map.userData.__tlProceduralAvg;
    const b = eagerBuilt.sets[i].map.userData.__tlProceduralAvg;
    const da = [a.albedo[0] - b.albedo[0], a.albedo[1] - b.albedo[1], a.albedo[2] - b.albedo[2],
      a.roughness - b.roughness, a.metalness - b.metalness].map(Math.abs);
    maxDelta = Math.max(maxDelta, ...da);
    if (da.some((d) => d !== 0)) avgOk = false;
  });
  assert(avgOk, `coarse-sampled averages bit-identical to full-res averages (max |Δ| = ${maxDelta})`);
  assert(Object.isFrozen(lazyBuilt.sets[0].map.userData.__tlProceduralAvg), 'shared fallback averages are frozen');

  // 5. Lazily materialized pixels are bit-identical (ΔE = 0) to eager pixels.
  let pxOk = true;
  lazyBuilt.sets.forEach((set, i) => {
    for (const slot of ['map', 'normalMap', 'roughnessMap']) {
      if (!set[slot]) continue;
      if (!eqBytes(set[slot].image._data, eagerBuilt.sets[i][slot].image._data)) pxOk = false;
    }
  });
  assert(pxOk, 'lazy canvas pixels (first _data read) bit-identical to eager presetPixels()');
  assert(lazy.reg.proceduralPresetStats.rasters === SPECS.length, 'first real pixel access materializes each preset exactly once');

  // 6. Embed export from a lazy scene is byte-identical to the eager embed export.
  const lazy2 = freshInstall('defer');
  const lazy2Built = buildScene(lazy2.PT);
  const eagerEmbedGlb = sceneToGLB(eagerBuilt.scene as never);
  const lazyEmbedGlb = sceneToGLB(lazy2Built.scene as never);
  assert(eqBytes(lazyEmbedGlb, eagerEmbedGlb), 'embed export of lazy presets byte-identical to eager embed export');
  assert(lazy2.reg.proceduralPresetStats.rasters === SPECS.length, 'embed export materializes lazily (once per preset)');

  // 7. Hydration synthesize() is bit-identical to lazily materialized canvases.
  {
    const host = lazy2.reg.proceduralMaterialHost;
    const set = lazy2Built.sets[2];
    const syn = host.synthesize(set.map.userData.__tlProceduralRecipe);
    assert(syn && eqBytes(syn.albedo, set.map.image._data) && eqBytes(syn.orm, set.roughnessMap.image._data),
      'proceduralMaterialHost.synthesize() (runtime hydration) matches materialized pixels (ΔE = 0)');
  }

  // 8. Per-preset `deferred` option overrides the worker/compile-level mode.
  {
    const e = freshInstall();
    e.PT.wood({size: 128, deferred: true});
    assert(e.reg.proceduralPresetStats.rasters === 0, 'ProceduralTexture.wood({deferred: true}) skips rasterization in embed mode');
    const d = freshInstall('defer');
    d.PT.marble({size: 128, deferred: false});
    assert(d.reg.proceduralPresetStats.rasters === 1, 'ProceduralTexture.marble({deferred: false}) rasterizes eagerly in defer mode');
  }

  // 9. Run epochs (warm reusable workers): fresh Texture objects per run, private pixel memo hit,
  //    and a previous run's pixel/average tampering never leaks into the next run.
  {
    const w = freshInstall('defer');
    w.reg.proceduralRun.retainPixels = true; // warm realm (Node/Boa compiler, reused engine)
    const a = w.PT.brick({size: 128});
    const a2 = w.PT.brick({size: 128});
    assert(a.map === a2.map, 'same run: identical options share Texture objects (quota semantics unchanged)');
    a.map.image._data.fill(7);
    w.reg.proceduralRun.proceduralRunEpoch = 1;
    const b = w.PT.brick({size: 128});
    assert(b.map !== a.map && b.map.image !== a.map.image, 'new run epoch: fresh Texture/canvas objects');
    assert(w.reg.proceduralPresetStats.rasters === 1, 'new run epoch: private pixel memo hit (no re-raster)');
    assert(b.map.image._data[0] !== 7 || b.map.image._data[1] !== 7, 'previous run pixel tampering does not leak');
  }

  // 10. Averages stay bit-identical at every stride (16/64 exact, 100 -> 3, 128 -> 3, 512 -> 7).
  for (const size of [16, 64, 100, 128, 512]) {
    const e = freshInstall();
    const d = freshInstall('defer');
    let same = true;
    for (const [name, opts] of SPECS.slice(0, size === 512 ? 6 : SPECS.length)) {
      const a = e.PT[name]({...opts, size}).map.userData.__tlProceduralAvg;
      const b = d.PT[name]({...opts, size}).map.userData.__tlProceduralAvg;
      if (JSON.stringify(a) !== JSON.stringify(b)) same = false;
    }
    assert(same && d.reg.proceduralPresetStats.rasters === 0,
      `size ${size}: coarse-lattice averages bit-identical with 0 rasters`);
  }

  // 11. Memory: one-shot realms drop memo pixels after copy-out; warm realms keep them under budget.
  {
    const one = freshInstall();
    one.PT.wood({size: 256});
    one.PT.brick({size: 256});
    assert(one.reg.proceduralPresetStats.memoBytes === 0, 'one-shot eager: no pixels retained after canvases copy out');
    const lazyOne = freshInstall('defer');
    const set = lazyOne.PT.marble({size: 256});
    void set.map.image._data;
    void set.normalMap.image._data;
    assert(lazyOne.reg.proceduralPresetStats.memoBytes > 0, 'one-shot lazy: pixels kept until every canvas copied out');
    void set.roughnessMap.image._data;
    assert(lazyOne.reg.proceduralPresetStats.memoBytes === 0, 'one-shot lazy: pixels dropped once all canvases materialized');
    const warm = freshInstall();
    warm.reg.proceduralRun.retainPixels = true;
    for (let i = 0; i < 120; i++) warm.PT.concrete({size: 256, seed: i + 1});
    const st = warm.reg.proceduralPresetStats;
    assert(st.memoBytes > 0 && st.memoBytes <= 64 * 1024 * 1024 + 3 * 256 * 256 * 4,
      `warm realm: pixel memo bounded by the 64 MiB byte budget (${(st.memoBytes / 1048576).toFixed(1)} MiB)`);
  }

  // 11b. LRU accounting stays exact when evicted entries are re-rasterized by
  //      their still-live textures (warm realm, repeated compiles).
  {
    const reg: AnyRec = {__tlProceduralStats: true, __tlProceduralMemoBudget: 4 * 3 * 64 * 64 * 4};
    installProceduralExtension(THREE, reg);
    reg.proceduralRun.retainPixels = true;
    reg.proceduralRun.proceduralTexturesMode = 'defer';
    const PT = reg.authorNamespace.ProceduralTexture;
    let okBudget = true;
    for (let run = 0; run < 3; run++) {
      reg.proceduralRun.proceduralRunEpoch = run + 1;
      const sets = Array.from({length: 10}, (_, i) => PT.concrete({size: 64, seed: i + 1}));
      for (const s of sets) void s.map.image._data;
      // Re-read every set: early ones were evicted from the memo meanwhile.
      for (const s of sets) {
        void s.normalMap.image._data;
        void s.roughnessMap.image._data;
      }
      const st = reg.proceduralPresetStats;
      if (st.memoBytes !== 4 * 3 * 64 * 64 * 4 || st.memo !== 4) okBudget = false;
    }
    assert(okBudget, 'warm LRU byte accounting stays within budget across re-rasters of evicted entries');
  }

  // 11c. A canvas replaced via the `_data` setter before its first read releases its claim.
  {
    const one = freshInstall('defer');
    const set = one.PT.brick({size: 64});
    set.map.image._data = new Uint8ClampedArray(64 * 64 * 4);
    void set.normalMap.image._data;
    void set.roughnessMap.image._data;
    assert(one.reg.proceduralPresetStats.memoBytes === 0, 'setter-replaced lazy canvas still lets one-shot pixels drop');
  }

  // 12. Stats are test-only: production registries never expose them.
  {
    const reg: AnyRec = {};
    installProceduralExtension(THREE, reg);
    assert(!('proceduralPresetStats' in reg), 'proceduralPresetStats not exposed on production registries');
  }

  // 13. Golden hashes (fixture generated from pre-PR main): deferred and embedded GLBs.
  {
    const golden = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../tests/fixtures/procedural_presets_golden.json'), 'utf8'),
    );
    const sha = (u8: Uint8Array) => crypto.createHash('sha256').update(u8).digest('hex');
    const lazyG = freshInstall('defer');
    const g1 = buildGoldenScene(lazyG.PT);
    const deferHash = sha(sceneToGLB(g1 as never, {proceduralTextures: 'defer'}));
    const embedHash = sha(sceneToGLB(g1 as never));
    assert(deferHash === golden.defer, `golden defer GLB sha256 matches main (${deferHash.slice(0, 12)})`);
    assert(embedHash === golden.embed, `golden embed GLB sha256 matches main (${embedHash.slice(0, 12)})`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
