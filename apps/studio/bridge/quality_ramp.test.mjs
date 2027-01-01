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
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildQualityRampSteps,
  createQualityRampController,
  qualityRampSignature,
  RAMP_BASE_SHADOW_MAP_SIZE,
  RAMP_WARMUP_FRAMES,
} from '../src/lib/quality_ramp.mjs';
import {sctx} from '../src/lib/studio_store.mjs';
import {applyViewerState} from '../src/lib/viewer_state.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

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
    stepRafs(dts) {
      for (const dt of dts) this.stepRaf(dt);
    },
    advanceTimers(dtMs) {
      t += dtMs;
      const due = [];
      for (const [id, item] of timers.entries()) {
        if (item.at <= t) due.push([id, item.cb]);
      }
      for (const [id] of due) timers.delete(id);
      for (const [, cb] of due) cb();
      return due.length;
    },
    pendingRafCount: () => rafs.size,
    pendingTimerCount: () => timers.size,
  };
}

test('buildQualityRampSteps keeps 1024 base shadows in Stage 0 and splits heavy config into 4 stages', () => {
  const steps = buildQualityRampSteps(HEAVY_CFG);
  assert.equal(steps.length, 4);
  assert.deepEqual(
    steps.map((s) => s.id),
    ['base', 'shadows-mid-ao-low', 'shadows-full-ao-full', 'post'],
  );
  // Stage 0: base with 1024 cached shadows enabled, no AO/bloom, requested local lights kept stable.
  assert.equal(steps[0].includeHeavy, true);
  assert.equal(steps[0].viewer.shadowMaps, 'auto');
  assert.equal(steps[0].viewer.shadowIntensity, 0.88);
  assert.equal(steps[0].viewer.shadowMapSize, RAMP_BASE_SHADOW_MAP_SIZE);
  assert.equal(steps[0].viewer.maxActiveLocalLights, 44);
  assert.equal(steps[0].viewer.ambientOcclusion, undefined);
  assert.equal(steps[0].viewer.bloom, undefined);
  // Stage 1: shadows @ 2048 + AO low.
  assert.equal(steps[1].viewer.shadowMapSize, 2048);
  assert.equal(steps[1].viewer.ambientOcclusion, 'gtao');
  assert.equal(steps[1].viewer.ambientOcclusionQuality, 'low');
  // Stage 2: shadows @ 4096 + AO medium.
  assert.equal(steps[2].viewer.shadowMapSize, 4096);
  assert.equal(steps[2].viewer.ambientOcclusionQuality, 'medium');
  assert.equal(steps[2].viewer.bloom, undefined);
  assert.equal(steps[2].viewer.maxActiveLocalLights, 44);
  // Stage 3: bloom and contact shadows (full config).
  assert.equal(steps[3].viewer.bloom, 0.28);
  assert.equal(steps[3].viewer.maxActiveLocalLights, 44);
});

test('buildQualityRampSteps deduplicates null, shadows-off, shadowIntensity-0, and low-AO configs', () => {
  const nullSteps = buildQualityRampSteps(null);
  assert.deepEqual(
    nullSteps.map((s) => [s.id, s.includeHeavy, s.viewer]),
    [
      ['base', true, {shadowMapSize: RAMP_BASE_SHADOW_MAP_SIZE}],
      ['shadows-mid-ao-low', true, null],
    ],
  );

  const offSteps = buildQualityRampSteps({shadowMaps: 'off', maxActiveLocalLights: 8});
  assert.deepEqual(
    offSteps.map((s) => s.id),
    ['base'],
  );
  assert.equal(offSteps[0].viewer.shadowMaps, 'off');
  assert.equal(offSteps[0].viewer.maxActiveLocalLights, 8);

  const zeroSteps = buildQualityRampSteps({shadowIntensity: 0, maxActiveLocalLights: 12});
  assert.deepEqual(
    zeroSteps.map((s) => s.id),
    ['base'],
  );
  assert.equal(zeroSteps[0].viewer.shadowIntensity, 0);

  const lowAoSteps = buildQualityRampSteps({
    shadowMapSize: 1024,
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'low',
    maxActiveLocalLights: 12,
  });
  assert.deepEqual(
    lowAoSteps.map((s) => s.id),
    ['base', 'shadows-mid-ao-low'],
  );
});

test('fast GPU reveals curtain on Stage 0 2nd rAF (despite 3-frame warmup) and promotes to final stage', () => {
  assert.equal(RAMP_WARMUP_FRAMES, 3);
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

  clock.stepRaf(16); // warmup 1
  assert.equal(reveals, 0);
  clock.stepRaf(16); // warmup 2 -> reveals curtain immediately!
  assert.equal(reveals, 1);
  assert.deepEqual(applied, ['base']);

  // Drive enough 16ms frames to complete all 4 stages.
  for (let i = 0; i < 30; i++) {
    if (!clock.stepRaf(16)) break;
  }
  assert.equal(reveals, 1);
  assert.deepEqual(applied, ['base', 'shadows-mid-ao-low', 'shadows-full-ao-full', 'post']);
  assert.equal(states[states.length - 1], 'completed');
  assert.ok(renders >= 4);
});

test('slow GPU (40ms) reveals on 2nd rAF, halts at Stage 0, and keeps 1024 base shadows enabled', () => {
  const clock = makeFakeClock();
  const applied = [];
  let reveals = 0;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step),
    onReveal: () => reveals++,
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  clock.stepRaf(40); // warmup 1
  clock.stepRaf(40); // warmup 2 + reveal
  assert.equal(reveals, 1);
  clock.stepRaf(40); // warmup 3
  clock.stepRaf(40); // bad 1
  assert.equal(ctrl.getState().halted, false);
  clock.stepRaf(40); // bad 2 -> halt at Stage 0 (still with 1024 shadows!)
  assert.deepEqual(
    applied.map((s) => s.id),
    ['base'],
  );
  assert.equal(applied[0].viewer.shadowMapSize, RAMP_BASE_SHADOW_MAP_SIZE);
  assert.equal(applied[0].viewer.shadowMaps, 'auto');
  assert.equal(ctrl.getState().halted, true);
  assert.equal(ctrl.getState().activeIndex, 0);
  assert.equal(clock.pendingRafCount(), 0);
});

test('mid-tier GPU promotes Stage 1 then rolls back to Stage 0 (1024 shadows) after 2 consecutive slow frames', () => {
  const clock = makeFakeClock();
  const applied = [];
  let lastEvent = null;
  const ctrl = createQualityRampController({
    applyStage: (step) => applied.push(step),
    onStateChange: (s) => { lastEvent = s; },
    raf: clock.raf,
    caf: clock.caf,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
  });

  ctrl.start(HEAVY_CFG, {reveal: true});
  // Stage 0 fast: 3 warmup + 2 good
  clock.stepRafs([16, 16, 16, 16, 16]);
  assert.deepEqual(applied.map((s) => s.id), ['base', 'shadows-mid-ao-low']);

  // Stage 1 slow: 3 warmup (ignored) + 2 consecutive bad -> rollback to base (1024 shadows)
  clock.stepRafs([120, 90, 75, 34, 34]);
  assert.deepEqual(applied.map((s) => s.id), ['base', 'shadows-mid-ao-low', 'base']);
  assert.equal(applied[2].viewer.shadowMapSize, RAMP_BASE_SHADOW_MAP_SIZE);
  assert.equal(lastEvent.status, 'halted');
  assert.equal(lastEvent.rolledBack, true);
  assert.equal(ctrl.getState().activeIndex, 0);
  assert.equal(clock.pendingRafCount(), 0);
});

test('warmup spikes, single >55ms spike, and non-consecutive slow frames do not trigger rollback', () => {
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
  // 3 huge warmup spikes (shader compile / shadow bake)
  clock.stepRafs([200, 150, 110]);
  assert.equal(ctrl.getState().halted, false);
  // Single >55ms spike, followed by 1 good frame (resets bad), another slow frame, then 2 good frames
  clock.stepRafs([95, 16, 40, 16, 16]);
  assert.equal(ctrl.getState().halted, false);
  assert.deepEqual(applied, ['base', 'shadows-mid-ao-low']);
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
  clock.stepRaf(16); // warmup 1 -> still schedules rAF 2 so curtain isn't delayed
  assert.equal(reveals, 0);
  clock.stepRaf(16); // warmup 2 -> reveals curtain, then defers warmup 3 via timer
  assert.equal(reveals, 1);
  assert.equal(clock.pendingRafCount(), 0);
  assert.equal(clock.pendingTimerCount(), 1);
  assert.deepEqual(applied, ['base']);

  // Advance past idle window
  clock.advanceTimers(260);
  assert.equal(clock.pendingRafCount(), 1);
  clock.stepRafs([16, 16, 16]); // warmup 3 + 2 good -> promote
  assert.deepEqual(applied, ['base', 'shadows-mid-ao-low']);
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
  clock.stepRafs([16, 16, 16]); // 3 warmup
  paused = true;
  clock.stepRaf(500); // paused: huge dt must be ignored
  assert.equal(ctrl.getState().halted, false);
  assert.equal(clock.pendingTimerCount(), 1);

  paused = false;
  clock.advanceTimers(110);
  clock.stepRafs([16, 16, 16]); // baseline + 2 good -> promote
  assert.deepEqual(applied, ['base', 'shadows-mid-ao-low']);
});

test('preserveProgress re-syncs current stage, preserves pending reveal, and respects halted cap', () => {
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
  // Merged heavy config arrives before reveal fired -> still reveals on 2nd rAF!
  ctrl.start(HEAVY_CFG, {preserveProgress: true});
  clock.stepRafs([16, 16]);
  assert.equal(reveals, 1);
  // Advance to shadows-mid-ao-low, then halt after warmup + 2 consecutive slow frames.
  clock.stepRafs([16, 16, 16]);
  assert.equal(ctrl.getState().activeIndex, 1);
  clock.stepRafs([16, 16, 16, 70, 70]);
  assert.equal(ctrl.getState().halted, true);
  assert.equal(ctrl.getState().activeIndex, 0);
  // Subsequent sceneLoaded commit re-syncs halted stage without re-enabling later stages.
  ctrl.start({...HEAVY_CFG, bloom: 0.4}, {preserveProgress: true});
  assert.equal(ctrl.getState().halted, true);
  assert.equal(ctrl.getState().activeIndex, 0);
  assert.equal(applied[applied.length - 1], 'base');
  assert.notEqual(qualityRampSignature(null), qualityRampSignature(HEAVY_CFG));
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

  // Standalone GLB without sidecar starts ramp with viewer === null (base 1024 shadow size).
  ctrl.start(null, {reveal: true});
  assert.deepEqual(appliedViewers, [{shadowMapSize: RAMP_BASE_SHADOW_MAP_SIZE}]);

  // onSceneLoaded merges non-ramp extras.threeLive.viewer keys (same ramp signature).
  const glbMerged = {daylightLamps: 'all-punctual', sky: 'studio-night', exposure: 1.4};
  assert.equal(qualityRampSignature(glbMerged), qualityRampSignature(null));
  ctrl.start(glbMerged, {preserveProgress: true});

  assert.equal(appliedViewers.length, 2);
  assert.deepEqual(appliedViewers[1], {...glbMerged, shadowMapSize: RAMP_BASE_SHADOW_MAP_SIZE});

  // Subsequent stage promotion also carries the merged non-ramp keys.
  clock.stepRafs([16, 16, 16, 16, 16]);
  assert.equal(appliedViewers.length, 3);
  assert.deepEqual(appliedViewers[2], glbMerged);
});

test('applyViewerState(..., false) + preserveProgress keeps Stage 0/halted 1024-shadow cap and stable local lights on Web', () => {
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
    // 1. On Web, applyViewerState(..., false) keeps base 1024 shadows and leaves maxActiveLocalLights
    //    uncapped so LightsNode.getCacheKey() does not trigger a second WebGPU shader recompile.
    sctx.platform = 'web';
    sctx.userTouchedView = false;
    sctx.userTouchedMood = false;
    applyViewerState(HEAVY_CFG, false, {skipSolarCoords: true});
    assert.equal(state.get('viewMaxActiveLocalLights'), '44');
    assert.equal(state.get('viewShadowMaps'), 'auto');
    assert.equal(state.get('viewShadowMapSize'), String(RAMP_BASE_SHADOW_MAP_SIZE));

    // Non-web platforms keep full local lights and defer heavy shadow state until includeHeavy=true.
    sctx.platform = 'android';
    applyViewerState(HEAVY_CFG, false, {skipSolarCoords: true});
    assert.equal(state.get('viewMaxActiveLocalLights'), '44');

    // 2. Even if StateStore drifted to '4096', preserveProgress re-syncs Stage 0 and halted stages back to 1024.
    sctx.platform = 'web';
    const clock = makeFakeClock();
    const ctrl = createQualityRampController({
      applyStage: (step) => {
        const smSize = step.viewer && step.viewer.shadowMapSize;
        state.set('viewShadowMapSize', smSize !== undefined ? String(smSize) : '');
      },
      raf: clock.raf,
      caf: clock.caf,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
      now: clock.now,
    });

    ctrl.start(HEAVY_CFG, {reveal: true});
    assert.equal(state.get('viewShadowMapSize'), String(RAMP_BASE_SHADOW_MAP_SIZE));

    state.set('viewShadowMapSize', '4096');
    ctrl.start(HEAVY_CFG, {preserveProgress: true});
    assert.equal(state.get('viewShadowMapSize'), String(RAMP_BASE_SHADOW_MAP_SIZE));
    assert.equal(ctrl.getState().activeIndex, 0);

    // Halt at Stage 0 on a slow GPU (3 warmup + 2 consecutive slow frames), then simulate drift.
    clock.stepRafs([16, 16, 16, 70, 70]);
    assert.equal(ctrl.getState().halted, true);
    state.set('viewShadowMapSize', '4096');
    ctrl.start({...HEAVY_CFG, bloom: 0.35}, {preserveProgress: true});
    assert.equal(ctrl.getState().halted, true);
    assert.equal(state.get('viewShadowMapSize'), String(RAMP_BASE_SHADOW_MAP_SIZE));
  } finally {
    globalThis.Aether = prevAether;
    sctx.platform = prevPlatform;
    sctx.userTouchedView = prevTouchedView;
    sctx.userTouchedMood = prevTouchedMood;
  }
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
  assert.deepEqual(applied, ['post']);
  assert.equal(reveals, 1);
  assert.equal(ctrl.getState().activeIndex, 3);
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

test('cross-platform shadow parity: Android/iOS default to auto shadows and Web only disables in safeMode or opt-out', () => {
  const androidRenderer = fs.readFileSync(
    path.join(REPO_ROOT, 'mobile/android-filament/src/main/java/com/google/threelive/filament/ThreeLiveFilamentRenderer.kt'),
    'utf8',
  );
  const iosSession = fs.readFileSync(
    path.join(REPO_ROOT, 'mobile/ios/Sources/ThreeLiveRuntime/XRLiveRealityKitSession.swift'),
    'utf8',
  );
  const lifecycle = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/lib/project_lifecycle.mjs'),
    'utf8',
  );
  assert.match(androidRenderer, /var shadowMapsMode: String = "auto"/);
  assert.match(iosSession, /var shadowMapsMode: XRShadowMapsMode = \.auto/);
  assert.match(lifecycle, /applyViewerState\(sctx\.lastViewerConfig,\s*sctx\.platform !== 'web'/);
  // Early userTouchedView cancellation during Stage 0 lifts the temporary 1024 shadow cap
  // unless safeMode or a prior frame-budget halt is active.
  const viewportHandler = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/host_functions/web/viewport_handler.ts'),
    'utf8',
  );
  assert.match(viewportHandler, /function cancelRampAndLiftBaseCap/);
  assert.match(viewportHandler, /!ctx\.safeMode[\s\S]*?!st\.halted/);
  assert.match(viewportHandler, /applyViewerAttrs\(ctx\.lastViewerConfig,\s*tl,\s*true,\s*\{preserveSolar:\s*true\}\)/);
});

test('silent WebGPU init fallback enables safeMode, persists max-dpr=1, and optimizes mobile bookmark strip scroll', () => {
  const boot = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/host_functions/web/boot.ts'),
    'utf8',
  );
  const viewport = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/host_functions/web/viewport.ts'),
    'utf8',
  );
  const webCss = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/styles/global.web.css'),
    'utf8',
  );
  assert.match(boot, /addEventListener\('three-renderer-fallback'/);
  assert.match(boot, /detail\.to !== 'webgl2'[\s\S]*?ctx\.safeMode = true/);
  assert.match(viewport, /if \(ctx\.safeMode\)\s*\{[\s\S]*?setAttrIfChanged\(target,\s*'max-dpr',\s*'1'\)/);
  assert.match(webCss, /\.studio-scroll-x\s*\{[\s\S]*?touch-action:\s*pan-x/);
  assert.match(webCss, /\.studio-bookmark-strip\.studio-pill\s*\{[\s\S]*?backdrop-filter:\s*none/);
});

test('mobile baseline defaults cap DPR/lights and keep loading curtain during WebGPU device-lost recovery', () => {
  const boot = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/host_functions/web/boot.ts'),
    'utf8',
  );
  const viewport = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/host_functions/web/viewport.ts'),
    'utf8',
  );
  const backend = fs.readFileSync(
    path.join(REPO_ROOT, 'three-live/src/three-renderer-backend-webgpu.ts'),
    'utf8',
  );
  assert.match(boot, /ctx\.isMobile\s*=\s*Boolean\(isMobileUa && !isHeadsetUa\)/);
  assert.match(boot, /loadingLabel',\s*'Restoring view…'/);
  assert.match(viewport, /ctx\.isMobile && !target\.hasAttribute\('max-dpr'\)[\s\S]*?setAttrIfChanged\(target,\s*'max-dpr',\s*'1\.5'\)/);
  assert.match(viewport, /ctx\.isMobile \? '8' : ''/);
  assert.match(viewport, /ctx\.isMobile \? '1' : ''/);
  assert.match(backend, /defaultAntialias\s*=[\s\S]*?!isMobileUa/);
});

test('Studio listens to flight-change for toast and exits fly mode when Walk is selected', () => {
  const boot = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/host_functions/web/boot.ts'),
    'utf8',
  );
  const vh = fs.readFileSync(
    path.join(REPO_ROOT, 'apps/studio/src/host_functions/web/viewport_handler.ts'),
    'utf8',
  );
  assert.match(boot, /addEventListener\('flight-change'/);
  assert.match(boot, /Fly mode — press Shift\+F or click Walk to walk/);
  assert.match(vh, /a\.mode === 'walkthrough'[\s\S]*?setNavigationMode\(String\(a\.mode\)\)/);
});
