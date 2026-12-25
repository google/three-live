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

import {
  AUTO_REFLECTION_PROBE_RADIUS,
  AUTO_REFLECTION_PROBE_RESOLUTION,
  clampReflectionProbeResolution,
  DEFAULT_REFLECTION_PROBE_RADIUS,
  DEFAULT_REFLECTION_PROBE_RESOLUTION,
  MAX_REFLECTION_PROBES,
  parseReflectionProbesFromGltf,
  resolveActiveReflectionProbe,
} from '../src/reflection-probes';
import {installLightingRuntime} from '../src/lighting-runtime';
import {getSharedRegistry} from '../src/plugin';

let passed = 0;
let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

console.log('=== Testing Per-Room Reflection Probes ===');

assert(clampReflectionProbeResolution(10) === 32, 'res < 48 -> 32');
assert(clampReflectionProbeResolution(60) === 64, 'res 60 -> 64');
assert(clampReflectionProbeResolution(128) === 128, 'res 128 -> 128');
assert(clampReflectionProbeResolution(512) === 256, 'res 512 -> 256');
assert(clampReflectionProbeResolution(undefined) === DEFAULT_REFLECTION_PROBE_RESOLUTION, 'default res 128');

const gltf = {
  scene: 0,
  scenes: [{
    extras: {
      xr: {
        reflectionProbes: [
          {id: 'hall', position: [0, 1.5, 0], radius: 8, resolution: 1000, priority: 10},
          {id: 'bath', position: [1, 1.5, 1], bounds: {min: [2, 0, 2], max: [0, 3, 0]}, resolution: 50, update: 'ONCE'},
          {id: 'bath_hi', position: [1, 1.5, 1], bounds: {min: [0, 0, 0], max: [2, 3, 2]}, priority: 2},
          {position: [10, 1.5, 0]},
          {id: 'invalid_no_pos'},
          {id: 'invalid_nan', position: [NaN, 0, 0]},
        ],
      },
    },
  }],
};

const probes = parseReflectionProbesFromGltf(gltf);
assert(probes.length === 4, `parsed 4 valid probes (got ${probes.length})`);
assert(probes[0].resolution === 256 && probes[0].update === 'mood', 'hall res=256 mood');
assert(probes[1].resolution === 64 && probes[1].update === 'once', 'bath res=64 once');
assert(probes[1].bounds!.min[0] === 0 && probes[1].bounds!.max[0] === 2, 'bounds normalized');
assert(probes[3].id === 'probe_3' && probes[3].radius === DEFAULT_REFLECTION_PROBE_RADIUS, 'default id & radius');

assert(resolveActiveReflectionProbe(probes, [1.5, 1.5, 1.5]) === 2, 'higher priority bounded probe wins over lower bounded & radial');
assert(resolveActiveReflectionProbe(probes, [-2, 1.5, 0]) === 0, 'radial hall matches outside bath');
assert(resolveActiveReflectionProbe(probes, [10.5, 1.5, 0]) === 3, 'default-radius probe_3 matches');
assert(resolveActiveReflectionProbe(probes, [50, 1.5, 0]) === -1, 'outside all probes -> -1');
assert(resolveActiveReflectionProbe(probes, [NaN, 0, 0]) === -1, 'NaN camera -> -1');

const autoGltf = {
  scenes: [{
    extras: {
      xr: {reflectionProbes: ' auto '},
      bookmarks: [
        {name: 'Kitchen', eyePosition: [2, 1.3, -1]},
        {name: 'Living', position: [0, 0, 4]},
      ],
    },
  }],
};
const autoProbes = parseReflectionProbesFromGltf(autoGltf);
assert(autoProbes.length === 2, 'auto derives 2 probes from bookmarks');
assert(autoProbes[0].id === 'Kitchen' && autoProbes[0].position[1] === 1.3, 'eyePosition preserved');
assert(autoProbes[1].position[1] === 1.65, 'foot position adds default eye height');
assert(autoProbes[0].radius === AUTO_REFLECTION_PROBE_RADIUS && autoProbes[0].resolution === AUTO_REFLECTION_PROBE_RESOLUTION, 'auto defaults');

const capGltf = {
  asset: {
    extras: {
      xr: {
        reflectionProbes: Array.from({length: 50}, (_, i) => ({id: `p${i}`, position: [i, 1, 0]})),
      },
    },
  },
};
assert(parseReflectionProbesFromGltf(capGltf).length === MAX_REFLECTION_PROBES, 'capped at 32 probes');

// Tie-break by nearest distance then ascending index.
const tie = parseReflectionProbesFromGltf({
  asset: {extras: {xr: {reflectionProbes: [
    {id: 'a', position: [0, 0, 0], radius: 5},
    {id: 'b', position: [2, 0, 0], radius: 5},
  ]}}},
});
assert(resolveActiveReflectionProbe(tie, [1.5, 0, 0]) === 1, 'closer probe wins tie');
assert(resolveActiveReflectionProbe(tie, [1.0, 0, 0]) === 0, 'lower index wins exact distance tie');

// End-to-end runtime bake, cache, mood invalidation, exit-to-global, and disposal.
installLightingRuntime();
const host = getSharedRegistry().lightingRuntimeHost!;
let bakeCount = 0;
let disposeCount = 0;
const bakedEnvsSeen: unknown[] = [];
const globalTex = {id: 'global'};
const mockPg = {
  fromScene(scene: {environment: unknown}, _s: number, _n: number, _f: number, opts: {size: number; position: {x: number; y: number; z: number}}) {
    bakeCount++;
    bakedEnvsSeen.push(scene.environment);
    return {
      texture: {id: `probe_${bakeCount}`, size: opts.size, pos: [opts.position.x, opts.position.y, opts.position.z]},
      dispose() { disposeCount++; },
    };
  },
};
const mockT = {
  Vector3: class { constructor(public x: number, public y: number, public z: number) {} },
};
let envApplied = 0;
let lastDielec: unknown = undefined;
const mockViewer = {
  scene: {environment: globalTex, traverse() {}},
  environmentTexture: globalTex,
  camera: {position: {x: 1, y: 1.5, z: 1}},
  gltf: {
    scenes: [{
      extras: {
        xr: {
          reflectionProbes: [
            {id: 'bath', position: [1, 1.5, 1], bounds: {min: [0, 0, 0], max: [2, 3, 2]}, resolution: 64, update: 'mood'},
            {id: 'closet', position: [5, 1.5, 1], bounds: {min: [4, 0, 0], max: [6, 3, 2]}, resolution: 32, update: 'once'},
          ],
        },
      },
    }],
  },
  requestRender() {},
  getActiveDefaultEnvTexture() { return globalTex; },
  getLightingBridge() {
    return {
      d: () => false, pg: () => mockPg, ce: () => false, he: () => false, cs: () => false,
      gr: () => null, mo: () => [], no: () => [], sl: () => [], sf: () => [], oe: () => new Map(),
      td: () => null, setTd() {}, tr: () => null, setTr() {}, sa: () => 145, setSa() {},
      dl: () => 'auto', setDl() {}, sc: () => null, am: () => null, setAm() {},
      es: () => null, ed: () => 0.56, em: () => 1.0, ac: () => null, setExp() {}, setMoodExp() {},
      setStudioVis() {}, setDlEnv() {}, applyExp() {},
      applyEnv(d: unknown) { envApplied++; lastDielec = d; }, applySms() {}, invMirrors() {}, si: () => 0, reapply() {},
    };
  },
};
host.onLoadModel(mockViewer, {traverse() {}}, mockT);
host.stepAdaptiveExposure(mockViewer, 0.016, mockT);
assert(bakeCount === 1, `entering bath triggers 1 bake (got ${bakeCount})`);
assert((mockViewer.scene.environment as {id: string}).id === 'probe_1', 'bath probe applied to scene.environment');
assert(bakedEnvsSeen[0] === globalTex, 'probe bakes with globalTex to prevent self-feedback');
// Stationary second frame hits cache.
host.stepAdaptiveExposure(mockViewer, 0.016, mockT);
assert(bakeCount === 1, 'second frame inside bath uses cached probe');
// Mood change invalidates update='mood' bath probe and disposes previous target.
host.setMood(mockViewer, 'dusk', mockT);
host.stepAdaptiveExposure(mockViewer, 0.016, mockT);
assert(bakeCount === 2 && disposeCount === 1, `mood invalidates bath probe (bakes=${bakeCount}, disposed=${disposeCount})`);
// Enter update='once' closet probe; subsequent mood change does NOT rebake closet.
mockViewer.camera.position = {x: 5, y: 1.5, z: 1};
host.stepAdaptiveExposure(mockViewer, 0.016, mockT);
assert(bakeCount === 3 && bakedEnvsSeen[2] === globalTex, 'closet bakes with globalTex (not bath probe)');
host.setMood(mockViewer, 'noon', mockT);
host.stepAdaptiveExposure(mockViewer, 0.016, mockT);
assert(bakeCount === 3, 'update=once closet probe skips mood rebake');
// Leaving all probes restores global environment.
mockViewer.camera.position = {x: 20, y: 1.5, z: 20};
host.stepAdaptiveExposure(mockViewer, 0.016, mockT);
assert(mockViewer.scene.environment === globalTex, 'exiting all probes restores globalTex');
// Clear scene disposes remaining cached targets (bath + closet = 2 more -> total 3).
host.onClearScene(mockViewer);
assert(disposeCount === 3, `onClearScene disposes all cached probes (disposed=${disposeCount})`);
assert(envApplied > 0 && lastDielec === 0.56, `applyEnv notified and preserved envDielec=0.56 (got ${lastDielec})`);

console.log(`Reflection Probe tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
