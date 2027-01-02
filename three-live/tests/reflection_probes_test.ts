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
import {
  ADAPTIVE_EXPOSURE_METER_INTERVAL_MS,
  installLightingRuntime,
} from '../src/lighting-runtime';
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
      threeLive: {
        bookmarks: [
          {name: 'Kitchen', mode: 'walk', eye: [2, 1.3, -1]},
          {name: 'Living', mode: 'orbit', eye: [0, 1.65, 4]},
        ],
      },
      bookmarks: [{name: 'LegacyIgnored', eyePosition: [9, 9, 9]}],
    },
  }],
};
const autoProbes = parseReflectionProbesFromGltf(autoGltf);
assert(autoProbes.length === 2, 'auto derives 2 probes from threeLive.bookmarks only');
assert(autoProbes[0].id === 'Kitchen' && autoProbes[0].position[1] === 1.3, 'eye preserved');
assert(autoProbes[1].id === 'Living' && autoProbes[1].position[1] === 1.65, 'second bookmark eye preserved');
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

// Deferral while camera is moving (bookmark transitions / drags) + settle timer + flushIbl bypass.
{
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const timers = new Map<number, {fn: () => void; ms: number}>();
  let nextTimerId = 1;
  (globalThis as unknown as Record<string, unknown>).setTimeout = (fn: () => void, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, {fn, ms});
    return id;
  };
  (globalThis as unknown as Record<string, unknown>).clearTimeout = (id: number) => {
    timers.delete(id);
  };
  try {
    let moving = false;
    let inCapture = false;
    let reqRenders = 0;
    let moveBakes = 0;
    let meterRenders = 0;
    const movePg = {
      fromScene(_s: unknown, _sig: number, _n: number, _f: number) {
        moveBakes++;
        return {texture: {id: `mp_${moveBakes}`, mapping: 306}, dispose() {}};
      },
    };
    const moveViewer: Record<string, unknown> = {
      scene: {environment: globalTex, traverse() {}},
      environmentTexture: globalTex,
      camera: {position: {x: 1, y: 1.5, z: 1}, quaternion: {x: 0, y: 0, z: 0, w: 1}},
      renderer: {
        toneMapping: 1,
        toneMappingExposure: 1,
        getRenderTarget: () => null,
        setRenderTarget() {},
        render() { meterRenders++; },
        readRenderTargetPixels(_t: unknown, _x: number, _y: number, _w: number, _h: number, out: Uint8Array) {
          out.fill(128);
        },
      },
      gl: null,
      get inCapture() { return inCapture; },
      requestRender() { reqRenders++; },
      getActiveDefaultEnvTexture() { return globalTex; },
      gltf: mockViewer.gltf,
      getLightingBridge() {
        return {
          ...mockViewer.getLightingBridge(),
          pg: () => movePg,
          cm: () => moving,
          em: () => 'auto',
          ac: () => ({min: 0.5, max: 2.0, speed: 2.0}),
        };
      },
    };
    const moveT = {
      ...mockT,
      NoToneMapping: 0,
      WebGLRenderTarget: class { dispose() {} },
    };
    host.onLoadModel(moveViewer, {traverse() {}}, moveT);
    host.setExposure(moveViewer, 'auto');

    // While moving on frame 1, probe bake is deferred while initial exposure meters once.
    moving = true;
    host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
    assert(moveBakes === 0, `probe bake deferred while moving (got ${moveBakes})`);
    assert(meterRenders === 1, `initial exposure meter runs once even if moving (got ${meterRenders})`);

    // Fly through closet and back to closet while moving: zero probe bakes, zero extra meter renders.
    const origPerfNow = performance.now.bind(performance);
    let fakeNow = origPerfNow();
    (performance as unknown as {now: () => number}).now = () => fakeNow;
    try {
      (moveViewer.camera as {position: {x: number; y: number; z: number}}).position = {x: 5, y: 1.5, z: 1};
      fakeNow += ADAPTIVE_EXPOSURE_METER_INTERVAL_MS + 50;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(moveBakes === 0, 'no mid-flight probe bake when entering closet');
      assert(meterRenders === 1, 'no extra 16x16 exposure render while camera moving');
      assert(timers.size === 0, 'no settle timer armed while camera is still moving');

      // Stop moving inside closet: exposure meters once immediately; probe arms settle timer.
      moving = false;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(meterRenders === 2, `exposure meters once upon settling (got ${meterRenders})`);
      assert(moveBakes === 0, 'probe waits for settle debounce before baking');
      assert(timers.size === 1, 'one probe settle timer armed after stopping');
      const [[tid, entry]] = [...timers.entries()];
      assert(entry.ms === 120, `timer uses 120ms settle debounce (${entry.ms})`);

      // Resuming motion cancels the pending settle timer without baking.
      moving = true;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(timers.size === 0, 'resuming motion cancels pending probe settle timer');

      // Stop again, fire settle timer -> requestRender(), next stepAdaptiveExposure bakes closet once.
      moving = false;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(timers.size === 1, 'settle timer re-armed after stopping again');
      const [[tid2, entry2]] = [...timers.entries()];
      timers.delete(tid2);
      const prevReq = reqRenders;
      entry2.fn();
      assert(reqRenders === prevReq + 1, 'settle timer fires requestRender()');
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(moveBakes === 1, `settled step bakes closet probe once (got ${moveBakes})`);
      assert((moveViewer.scene as {environment: {id: string}}).environment.id === 'mp_1', 'closet probe active after settle');

      // Moving and stopping inside the same probe with unchanged scene.environment does NOT arm a timer.
      moving = true;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      moving = false;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(timers.size === 0 && moveBakes === 1, 'same-room motion leaves no pending timer');

      // If scene.environment was overwritten mid-motion inside the same probe, stopping restores it after settle.
      moving = true;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      (moveViewer.scene as {environment: unknown}).environment = globalTex;
      moving = false;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(timers.size === 1, 'overwritten scene.environment mid-motion arms settle timer in same room');
      const [[tid3, entry3]] = [...timers.entries()];
      timers.delete(tid3);
      entry3.fn();
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert((moveViewer.scene as {environment: {id: string}}).environment.id === 'mp_1' && moveBakes === 1, 'cached closet probe restored after env overwrite without rebaking');

      // Moving into bath and calling flushIbl or inCapture bypasses deferral and bakes immediately.
      moving = true;
      (moveViewer.camera as {position: {x: number; y: number; z: number}}).position = {x: 1, y: 1.5, z: 1};
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      moving = false;
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert(timers.size === 1, 'bath settle timer armed');
      host.flushIbl?.(moveViewer, moveT);
      assert(timers.size === 0 && moveBakes === 2, `flushIbl clears timer and bakes bath immediately (bakes=${moveBakes})`);

      inCapture = true;
      moving = true;
      (moveViewer.camera as {position: {x: number; y: number; z: number}}).position = {x: 20, y: 1.5, z: 20};
      host.stepAdaptiveExposure(moveViewer, 0.016, moveT);
      assert((moveViewer.scene as {environment: unknown}).environment === globalTex, 'inCapture bypasses deferral');
      void tid;
    } finally {
      (performance as unknown as {now: () => number}).now = origPerfNow;
    }
    host.onClearScene(moveViewer);
    assert(timers.size === 0, 'onClearScene clears any probe settle timer');
  } finally {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
}

// Probe bake passes a camera-like object (not raw Vector3) to localLightPool.update and restores
// viewer.camera; clearProbeCache restores env via applyEnv before disposing cached probe targets.
{
  const order: string[] = [];
  const poolCalls: Array<{hasPos: boolean; x?: number; commit?: boolean}> = [];
  const globalTex = {id: 'g_order', mapping: 306};
  const cam = {position: {x: 1, y: 1.5, z: 1}, isMainCam: true};
  const ordViewer = {
    gltf: {
      scene: 0,
      scenes: [{extras: {xr: {reflectionProbes: [{id: 'p0', position: [1, 1.5, 1], radius: 4}]}}}],
    },
    camera: cam,
    scene: {environment: globalTex, background: null, traverse() {}},
    environmentTexture: globalTex,
    renderer: {},
    localLightPool: {
      update(c: {position?: {x: number}; getWorldPosition?: unknown}, commit?: boolean) {
        if (!c?.position && !c?.getWorldPosition) throw new TypeError('expected camera-like object with position');
        poolCalls.push({hasPos: Boolean(c.position), x: c.position?.x, commit});
      },
    },
    requestRender() {},
    getActiveDefaultEnvTexture: () => globalTex,
    getLightingBridge: () => ({
      d: () => false,
      ce: () => false,
      he: () => false,
      ed: () => null,
      es: () => 1,
      applyEnv: () => { order.push('applyEnv'); },
      invMirrors: () => {},
      pg: () => ({
        fromScene: () => ({
          texture: {id: 'p0_tex', mapping: 306},
          dispose: () => { order.push('dispose'); },
        }),
      }),
      sl: () => [],
      sf: () => [],
      td: () => null,
      tr: () => null,
      sa: () => 145,
      dl: () => 'auto',
      sc: () => ({}),
      am: () => null,
      em: () => 1,
      ac: () => null,
      mo: () => [],
      no: () => [],
      cs: () => false,
      gr: () => null,
      oe: () => new Map(),
      setTd() {},
      setTr() {},
      setSa() {},
      setDl() {},
      setAm() {},
      setExp() {},
      setMoodExp() {},
      setStudioVis() {},
      setDlEnv() {},
      applyExp() {},
      applySms() {},
      cm: () => null,
      si: () => 0,
      reapply() {},
    }),
  };
  const ordT = {
    Vector3: class { constructor(public x: number, public y: number, public z: number) {} },
  };
  host.onLoadModel(ordViewer, {traverse() {}}, ordT);
  host.stepAdaptiveExposure(ordViewer, 0.016, ordT);
  assert(
    poolCalls.length === 2 && poolCalls[0].hasPos && poolCalls[0].x === 1 && poolCalls[0].commit === false && poolCalls[1].commit === false,
    `probe bake passes camera-like probe pos & restores main camera with commitHysteresis=false (got ${JSON.stringify(poolCalls)})`,
  );
  assert((ordViewer.scene.environment as {id: string}).id === 'p0_tex', 'probe texture applied after localLightPool.update');
  order.length = 0;
  host.onClearScene(ordViewer);
  const applyIdx = order.indexOf('applyEnv');
  const dispIdx = order.indexOf('dispose');
  assert(applyIdx >= 0 && dispIdx > applyIdx, `clearProbeCache calls applyEnv before disposing probe target (order=${JSON.stringify(order)})`);
}

console.log(`Reflection Probe tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
