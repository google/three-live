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

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildQualityRampSteps,
  createQualityRampController,
  qualityRampSignature,
  STAGE0_MAX_LOCAL_LIGHTS,
} from '../src/lib/quality_ramp.mjs';
import {sctx} from '../src/lib/studio_store.mjs';
import {applyViewerState} from '../src/lib/viewer_state.mjs';

const HEAVY_CFG = {
  exposure: 'auto',
  toneMapping: 'aces',
  shadowMaps: 'auto',
  shadowIntensity: 0.88,
  shadowMapSize: 4096,
  ambientOcclusion: 'gtao',
  ambientOcclusionQuality: 'medium',
  bloom: 0.28,
  maxActiveLocalLights: 44,
};

function makeFakeClock(startMs = 1000) {
  let t = startMs;
  let nextId = 1;
  const rafs = new Map();
  const timers = new Map();
  return {
    now: () => t,
    raf: (cb) => {
      const id = nextId++;
      rafs.set(id, cb);
      return id;
    },
    caf: (id) => {
      rafs.delete(id);
    },
    setTimeout: (cb, ms) => {
      const id = nextId++;
      timers.set(id, {cb, at: t + Math.max(0, ms)});
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    stepRaf(dtMs) {
      t += dtMs;
      const entries = Array.from(rafs.entries());
      rafs.clear();
      for (const [, cb] of entries) cb(t);
      return entries.length;
    },
    advanceTimers(dtMs) {
      t += dtMs;
      const due = [];
      for (const [id, item] of timers.entries()) {
        if (item.at <= t) {
          due.push([id, item.cb]);
        }
      }
      for (const [id] of due) timers.delete(id);
      for (const [, cb] of due) cb();
      return due.length;
    },
    pendingRafCount: () => rafs.size,
    pendingTimerCount: () => timers.size,
  };
}

test('buildQualityRampSteps splits heavy config into 5 deduplicated stages', () => {
  const steps = buildQualityRampSteps(HEAVY_CFG);
  assert.equal(steps.length, 5);
  assert.deepEqual(
    steps.map((s) => s.id),
    ['base', 'shadows-base', 'shadows-mid-ao-low', 'shadows-full-ao-full', 'post-and-lights'],
  );
  // Stage 0: base, no heavy keys, capped lights.
  assert.equal(steps[0].includeHeavy, false);
  assert.equal(steps[0].viewer.maxActiveLocalLights, STAGE0_MAX_LOCAL_LIGHTS);
  assert.equal(steps[0].viewer.shadowMaps, undefined);
  assert.equal(steps[0].viewer.ambientOcclusion, undefined);
  assert.equal(steps[0].viewer.bloom, undefined);
  // Stage 1: shadows @ 1024.
  assert.equal(steps[1].includeHeavy, true);
  assert.equal(steps[1].viewer.shadowMapSize, 1024);
  assert.equal(steps[1].viewer.ambientOcclusion, undefined);
  // Stage 2a: shadows @ 2048 + AO low.
  assert.equal(steps[2].viewer.shadowMapSize, 2048);
  assert.equal(steps[2].viewer.ambientOcclusion, 'gtao');
  assert.equal(steps[2].viewer.ambientOcclusionQuality, 'low');
  // Stage 2b: shadows @ 4096 + AO medium.
  assert.equal(steps[3].viewer.shadowMapSize, 4096);
  assert.equal(steps[3].viewer.ambientOcclusionQuality, 'medium');
  assert.equal(steps[3].viewer.bloom, undefined);
  assert.equal(steps[3].viewer.maxActiveLocalLights, STAGE0_MAX_LOCAL_LIGHTS);
  // Stage 3: full config.
  assert.equal(steps[4].viewer.bloom, 0.28);
  assert.equal(steps[4].viewer.maxActiveLocalLights, 44);
});

test('buildQualityRampSteps deduplicates minimal, low-AO, null, and shadows-off configs', () => {
  const nullSteps = buildQualityRampSteps(null);
  assert.deepEqual(
    nullSteps.map((s) => [s.id, s.includeHeavy, s.viewer]),
    [
      ['base', false, null],
      ['shadows-base', true, {shadowMapSize: 1024}],
      ['shadows-mid-ao-low', true, null],
    ],
  );

  const offSteps = buildQualityRampSteps({shadowMaps: 'off', maxActiveLocalLights: 8});
  assert.deepEqual(
    offSteps.map((s) => s.id),
    ['base', 'post-and-lights'],
  );
  assert.equal(offSteps[0].viewer.maxActiveLocalLights, 8);

  const lowAoSteps = buildQualityRampSteps({
    shadowMapSize: 1024,
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'low',
    maxActiveLocalLights: 12,
  });
  assert.deepEqual(
    lowAoSteps.map((s) => s.id),
    ['base', 'shadows-base', 'shadows-mid-ao-low'],
  );
});

test('fast GPU reveals curtain after Stage 0 (2 rAFs) and promotes to final stage', () => {
  const clock = makeFakeClock();
  const applied = [];
  const states = [];
  let reveals = 0;
  let renders = 0;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    onReveal: () => reveals++,
    requestRender: () => renders++,
    onStateChange: (s) => states.push(s.status),
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  assert.deepEqual(applied, ['base']);
  assert.equal(reveals, 0);

  clock.stepRaf(16); // warmup frame 1
  assert.equal(reveals, 0);
  clock.stepRaf(16); // frame 2 -> reveals curtain!
  assert.equal(reveals, 1);
  assert.deepEqual(applied, ['base']);

  // Drive enough 16ms frames to complete all 5 stages.
  for (let i = 0; i < 20; i++) {
    if (!clock.stepRaf(16)) break;
  }
  assert.equal(reveals, 1);
  assert.deepEqual(applied, [
    'base',
    'shadows-base',
    'shadows-mid-ao-low',
    'shadows-full-ao-full',
    'post-and-lights',
  ]);
  assert.equal(states[states.length - 1], 'completed');
  assert.ok(renders >= 5);
});

test('slow GPU (35ms) reveals curtain after Stage 0 and halts without trying shadows', () => {
  const clock = makeFakeClock();
  const applied = [];
  let reveals = 0;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    onReveal: () => reveals++,
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  clock.stepRaf(35); // warmup
  clock.stepRaf(35); // settled 1 (bad 1) + reveal
  assert.equal(reveals, 1);
  clock.stepRaf(35); // settled 2 (bad 2) -> halt at Stage 0
  assert.deepEqual(applied, ['base']);
  assert.equal(ctrl.getState().halted, true);
  assert.equal(ctrl.getState().activeIndex, 0);
  assert.equal(clock.pendingRafCount(), 0);
});

test('mid-tier GPU promotes Stage 1 then rolls back Stage 2a when frame time exceeds 28ms', () => {
  const clock = makeFakeClock();
  const applied = [];
  let lastEvent = null;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    onStateChange: (s) => { lastEvent = s; },
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  // Stage 0 fast (3 rAFs: warmup + 2 good)
  clock.stepRaf(16);
  clock.stepRaf(16);
  clock.stepRaf(16);
  assert.deepEqual(applied, ['base', 'shadows-base']);

  // Stage 1 fast (3 rAFs)
  clock.stepRaf(20);
  clock.stepRaf(16);
  clock.stepRaf(16);
  assert.deepEqual(applied, ['base', 'shadows-base', 'shadows-mid-ao-low']);

  // Stage 2a slow (warmup + 2 bad settled frames)
  clock.stepRaf(45); // warmup ignored
  clock.stepRaf(34); // bad 1
  clock.stepRaf(34); // bad 2 -> rollback to shadows-base
  assert.deepEqual(applied, ['base', 'shadows-base', 'shadows-mid-ao-low', 'shadows-base']);
  assert.equal(lastEvent.status, 'halted');
  assert.equal(lastEvent.rolledBack, true);
  assert.equal(ctrl.getState().activeIndex, 1);
  assert.equal(clock.pendingRafCount(), 0);
});

test('fast-track stall (> 55ms) rolls back after a single settled frame', () => {
  const clock = makeFakeClock();
  const applied = [];
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  clock.stepRaf(16);
  clock.stepRaf(16);
  clock.stepRaf(16);
  assert.equal(applied[applied.length - 1], 'shadows-base');

  clock.stepRaf(80); // warmup compile spike is ignored
  clock.stepRaf(65); // first settled frame > 55ms -> immediate rollback
  assert.deepEqual(applied, ['base', 'shadows-base', 'base']);
  assert.equal(ctrl.getState().halted, true);
});

test('single GC blip (32ms) does not spuriously halt promotion', () => {
  const clock = makeFakeClock();
  const applied = [];
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  clock.stepRaf(16); // warmup
  clock.stepRaf(32); // single blip (bad=1)
  clock.stepRaf(16); // good=1
  clock.stepRaf(16); // good=2 -> promote!
  assert.deepEqual(applied, ['base', 'shadows-base']);
  assert.equal(ctrl.getState().halted, false);
});

test('notifyInteraction still reveals curtain promptly, defers promotion during drag, and resumes after idle', () => {
  const clock = makeFakeClock();
  const applied = [];
  let reveals = 0;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    onReveal: () => reveals++,
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
    idleResumeMs: 250,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  ctrl.notifyInteraction();
  clock.stepRaf(16); // warmup -> still schedules rAF 2 so curtain isn't delayed
  assert.equal(reveals, 0);
  clock.stepRaf(16); // rAF 2 -> reveals curtain, then defers promotion via timer
  assert.equal(reveals, 1);
  assert.equal(clock.pendingRafCount(), 0);
  assert.equal(clock.pendingTimerCount(), 1);
  assert.deepEqual(applied, ['base']);

  // Advance past idle window
  clock.advanceTimers(260);
  assert.equal(clock.pendingRafCount(), 1);
  clock.stepRaf(16); // re-establish baseline
  clock.stepRaf(16); // good 1
  clock.stepRaf(16); // good 2 -> promote
  assert.deepEqual(applied, ['base', 'shadows-base']);
});

test('isPaused defers promotion during capture/hidden tab without failing on resume', () => {
  const clock = makeFakeClock();
  const applied = [];
  let paused = false;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    isPaused: () => paused,
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
    idleResumeMs: 100,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  clock.stepRaf(16); // warmup
  paused = true;
  clock.stepRaf(500); // paused: huge dt must be ignored
  assert.equal(ctrl.getState().halted, false);
  assert.equal(clock.pendingTimerCount(), 1);

  paused = false;
  clock.advanceTimers(110);
  clock.stepRaf(16); // baseline
  clock.stepRaf(16); // good 1
  clock.stepRaf(16); // good 2 -> promote
  assert.deepEqual(applied, ['base', 'shadows-base']);
});

test('preserveProgress keeps in-flight ramp on matching signature, preserves pending reveal, and respects halted cap', () => {
  const clock = makeFakeClock();
  const applied = [];
  let reveals = 0;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    onReveal: () => reveals++,
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  // Start with null (e.g. before extras.threeLive.viewer merges), reveal pending.
  ctrl.start(null, {reveal: true});
  assert.deepEqual(applied, ['base']);
  // Same signature re-syncs current stage without restarting or promoting.
  ctrl.start(null, {preserveProgress: true});
  assert.deepEqual(applied, ['base', 'base']);
  assert.equal(ctrl.getState().activeIndex, 0);
  // Merged heavy config arrives before reveal fired -> still reveals!
  ctrl.start(HEAVY_CFG, {preserveProgress: true});
  clock.stepRaf(16);
  clock.stepRaf(16);
  assert.equal(reveals, 1);
  // Advance to shadows-base, then halt.
  clock.stepRaf(16);
  assert.equal(ctrl.getState().activeIndex, 1);
  clock.stepRaf(16); // warmup
  clock.stepRaf(70); // fast-track stall -> rollback to base & halt
  assert.equal(ctrl.getState().halted, true);
  assert.equal(ctrl.getState().activeIndex, 0);
  // Subsequent sceneLoaded commit re-syncs halted stage without re-enabling later stages.
  ctrl.start({...HEAVY_CFG, bloom: 0.4}, {preserveProgress: true});
  assert.equal(ctrl.getState().halted, true);
  assert.equal(ctrl.getState().activeIndex, 0);
  assert.equal(applied[applied.length - 1], 'base');
  assert.notEqual(qualityRampSignature(null), qualityRampSignature(HEAVY_CFG));
});

test('applyViewerState(..., false) + preserveProgress keeps Stage 0/halted 16-light cap intact on Web', () => {
  const prevAether = globalThis.Aether;
  const prevPlatform = sctx.platform;
  const prevTouchedView = sctx.userTouchedView;
  const prevTouchedMood = sctx.userTouchedMood;
  const state = new Map();
  globalThis.Aether = {
    read: (k) => state.get(k),
    write: (k, v) => state.set(k, v),
    batch: (fn) => fn(),
  };
  try {
    // 1. On Web, applyViewerState(..., false) caps viewMaxActiveLocalLights at STAGE0_MAX_LOCAL_LIGHTS.
    sctx.platform = 'web';
    sctx.userTouchedView = false;
    sctx.userTouchedMood = false;
    applyViewerState(HEAVY_CFG, false, {skipSolarCoords: true});
    assert.equal(state.get('viewMaxActiveLocalLights'), String(STAGE0_MAX_LOCAL_LIGHTS));

    // Non-web platforms still receive the full configured light count.
    sctx.platform = 'android';
    applyViewerState(HEAVY_CFG, false, {skipSolarCoords: true});
    assert.equal(state.get('viewMaxActiveLocalLights'), '44');

    // 2. Even if StateStore drifted to '44', preserveProgress re-syncs the active Stage 0
    //    and halted stages back to 16 lights without restarting or promoting the ramp.
    sctx.platform = 'web';
    const clock = makeFakeClock();
    const ctrl = createQualityRampController({
      applyStage: (step) => {
        const lights = step.viewer && step.viewer.maxActiveLocalLights;
        state.set('viewMaxActiveLocalLights', lights !== undefined ? String(lights) : '');
      },
      raf: clock.raf,
      caf: clock.caf,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now,
    });

    ctrl.start(HEAVY_CFG, {reveal: true});
    assert.equal(state.get('viewMaxActiveLocalLights'), String(STAGE0_MAX_LOCAL_LIGHTS));

    // Simulate StateStore drift before async sceneLoaded commit with matching signature.
    state.set('viewMaxActiveLocalLights', '44');
    ctrl.start(HEAVY_CFG, {preserveProgress: true});
    assert.equal(state.get('viewMaxActiveLocalLights'), String(STAGE0_MAX_LOCAL_LIGHTS));
    assert.equal(ctrl.getState().activeIndex, 0);

    // Halt at Stage 0 on a slow GPU, then simulate drift + another preserveProgress commit.
    clock.stepRaf(16); // warmup
    clock.stepRaf(70); // fast-track halt at Stage 0
    assert.equal(ctrl.getState().halted, true);
    state.set('viewMaxActiveLocalLights', '44');
    ctrl.start({...HEAVY_CFG, bloom: 0.35}, {preserveProgress: true});
    assert.equal(ctrl.getState().halted, true);
    assert.equal(state.get('viewMaxActiveLocalLights'), String(STAGE0_MAX_LOCAL_LIGHTS));
  } finally {
    globalThis.Aether = prevAether;
    sctx.platform = prevPlatform;
    sctx.userTouchedView = prevTouchedView;
    sctx.userTouchedMood = prevTouchedMood;
  }
});

test('preserveProgress with matching ramp signature updates steps so merged non-ramp GLB viewer keys are preserved', () => {
  const clock = makeFakeClock();
  const appliedViewers = [];
  const ctrl = createQualityRampController({
    applyStage: (step) => appliedViewers.push(step.viewer),
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  // Standalone GLB without sidecar starts ramp with viewer === null.
  ctrl.start(null, {reveal: true});
  assert.deepEqual(appliedViewers, [null]);

  // onSceneLoaded merges non-ramp extras.threeLive.viewer keys (same ramp signature).
  const glbMerged = {daylightLamps: 'all-punctual', sky: 'studio-night', exposure: 1.4};
  assert.equal(qualityRampSignature(glbMerged), qualityRampSignature(null));
  ctrl.start(glbMerged, {preserveProgress: true});

  assert.equal(appliedViewers.length, 2);
  assert.deepEqual(appliedViewers[1], glbMerged);

  // Subsequent stage promotion also carries the merged non-ramp keys.
  clock.stepRaf(16); // warmup
  clock.stepRaf(16); // good 1
  clock.stepRaf(16); // good 2 -> promote to shadows-base
  assert.equal(appliedViewers.length, 3);
  assert.equal(appliedViewers[2].daylightLamps, 'all-punctual');
  assert.equal(appliedViewers[2].sky, 'studio-night');
  assert.equal(appliedViewers[2].exposure, 1.4);
  assert.equal(appliedViewers[2].shadowMapSize, 1024);
});

test('non-rAF environment applies final stage synchronously and reveals immediately', () => {
  const applied = [];
  let reveals = 0;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    onReveal: () => reveals++,
    raf: null,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  assert.deepEqual(applied, ['post-and-lights']);
  assert.equal(reveals, 1);
  assert.equal(ctrl.getState().activeIndex, 4);
});

test('shouldCancel stops ramp without applying further stages', () => {
  const clock = makeFakeClock();
  const applied = [];
  let cancelled = false;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step.id),
    shouldCancel: () => cancelled,
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  clock.stepRaf(16);
  cancelled = true;
  clock.stepRaf(16);
  assert.deepEqual(applied, ['base']);
  assert.equal(clock.pendingRafCount(), 0);
});
