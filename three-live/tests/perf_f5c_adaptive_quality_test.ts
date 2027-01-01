/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit and integration tests for PR 2 (F5c):
 *  - Pure zero-`three` `AdaptiveQualityController` (tiers 0–4, zero-realloc cuts
 *    before DPR swapchain resize, empty-tier skipping, severe-stall fast-track,
 *    3x Retina Tier 3 cap, `minRenderScale` floor, 1-frame post-resize grace,
 *    sleep/wake spike exclusion, 60 Hz & 120 Hz step-up hysteresis, anti-oscillation
 *    backoff, `enabled=false` lock, capture override, `settleIfDue`).
 *  - `ThreeJsView` GPU-paced rAF timing (60 ms rAF delta with ~1 ms CPU submit)
 *    across orbit drag, walkthrough camera movement, and plugin `isInteracting`,
 *    plus wake-from-idle and `document.hidden` exclusion.
 *  - Tier 1 throttle & Tier 2 skip hooks (AO `forceHalfRes` / skip without dispose,
 *    planar mirror throttle / skip, bloom skip, WebGL2 `transmissionResolutionScale`,
 *    adaptive exposure meter pause with PBO fence draining).
 *  - 250 ms debounced crisp idle settle (no 60 Hz spin while waiting, flick cancel,
 *    `quality-change` & enriched `render-scale` emission, `flushAdaptiveSettle`).
 *  - `beginCapture()` Tier 0 override (both unsized and supersampled) without
 *    polluting adaptive EMA.
 *  - Lifecycle cleanup: `setPaused(true/false)`, `clearScene()`, `dispose()`.
 *  - `PlanarMirrorControllerCore.render()` zero-realloc `maxBouncesCap`,
 *    `dirtyThresholdMin`, and round-robin `maxUpdatesPerFrame`.
 *  - `webglScreenSpaceAO` `forceHalfRes: true` without changing compiled `samples`.
 */

import * as assert from 'assert';
import * as THREE from 'three';
import {
  ADAPTIVE_FAST_STREAK,
  ADAPTIVE_MAX_FAST_STREAK,
  ADAPTIVE_SETTLE_DEBOUNCE_MS,
  AdaptiveQualityController,
  installAdaptiveQuality,
  type QualityChangeDetail,
} from '../src/adaptive-quality';
import type {RenderScaleDetail} from '../src/glb-utils';
import {getWebGLAOState, webglScreenSpaceAO} from '../src/gtao';
import {installLightingRuntime} from '../src/lighting-runtime';
import {PlanarMirrorControllerCore} from '../src/planar-mirror-core';
import {
  getSharedRegistry,
  type PlanarMirrorRenderOptions,
  type ThreeLivePlugin,
} from '../src/plugin';
import {walkthroughPlugin} from '../src/plugins/walkthrough';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {createHeadlessFallbackRenderer} from '../src/three-renderer-backend';

installAdaptiveQuality();

let passed = 0;
function check(cond: unknown, msg: string): void {
  assert.ok(cond, msg);
  console.log(`   ✅ [PASS] ${msg}`);
  passed++;
}

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function makeFakeCanvas(): HTMLCanvasElement {
  return {
    width: 640,
    height: 360,
    clientWidth: 640,
    clientHeight: 360,
    style: {cssText: ''},
    getContext: () => null,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 360}),
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;
}

function makeFakeContainer(attrs: Record<string, string> = {}): HTMLElement {
  const map = new Map<string, string>(Object.entries(attrs));
  return {
    getAttribute: (k: string) => (map.has(k) ? map.get(k)! : null),
    hasAttribute: (k: string) => map.has(k),
    setAttribute: (k: string, v: string) => map.set(k, v),
    removeAttribute: (k: string) => map.delete(k),
    prepend: () => {},
    querySelector: () => null,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLElement;
}

console.log('=== Testing PR 2 (F5c): Adaptive Quality Ladder & Debounced Crisp Idle Settle ===');

// ---- 1. Pure AdaptiveQualityController state machine ----
{
  const heavy = {hasThrottleable: true, hasSkippable: true};
  const c = new AdaptiveQualityController();
  check(c.tier === 0 && c.dprScale === 1 && c.enabled === true, 'starts at Tier 0 full quality');

  // 0 -> 1 -> 2 -> 3 -> 4 order with zero-realloc cuts before DPR resize.
  let t = 1000;
  let res = c.recordFrame(35, true, 2, 0.5, heavy, t);
  for (let i = 0; i < 3; i++) res = c.recordFrame(35, true, 2, 0.5, heavy, (t += 35));
  check(
    res.changed &&
      !res.dprChanged &&
      res.previousTier === 0 &&
      res.state.tier === 1 &&
      res.state.dprScale === 1 &&
      res.state.aoMode === 'half' &&
      res.state.mirrorMode === 'throttle' &&
      res.state.skipBloom === false &&
      res.state.pauseExposureMeter === true &&
      res.state.transmissionScale === 0.5,
    'Tier 0 -> 1: zero-realloc throttle (half AO, mirror throttle, pause exposure, tx 0.5, DPR 1.0)',
  );

  for (let i = 0; i < 4; i++) res = c.recordFrame(35, true, 2, 0.5, heavy, (t += 35));
  check(
    res.changed &&
      !res.dprChanged &&
      res.previousTier === 1 &&
      res.state.tier === 2 &&
      res.state.dprScale === 1 &&
      res.state.aoMode === 'quarter' &&
      res.state.mirrorMode === 'skip' &&
      res.state.skipBloom === true &&
      res.state.pauseExposureMeter === true,
    'Tier 1 -> 2: quarter-res AO + skip mirrors/bloom (DPR still 1.0)',
  );

  for (let i = 0; i < 4; i++) res = c.recordFrame(35, true, 2, 0.5, heavy, (t += 35));
  check(
    res.changed &&
      res.dprChanged &&
      res.state.tier === 3 &&
      res.state.aoMode === 'quarter' &&
      approx(res.state.dprScale, 0.75),
    'Tier 2 -> 3: first swapchain DPR resize (0.75 on 2x Retina, keeps quarter-res AO)',
  );

  // Post-DPR-resize 1-frame grace period: a huge spike on the resize frame is ignored.
  const emaBeforeGrace = c.emaMs;
  const graceRes = c.recordFrame(120, true, 2, 0.5, heavy, (t += 120));
  check(
    !graceRes.changed && approx(c.emaMs, emaBeforeGrace),
    'post-DPR-resize 1-frame grace skips realloc frame without inflating EMA',
  );

  // 3 slow frames stay at Tier 3; 4th steps to Tier 4 (0.5).
  for (let i = 0; i < 3; i++) res = c.recordFrame(35, true, 2, 0.5, heavy, (t += 35));
  check(c.tier === 3, 'stays at Tier 3 during slow streak < 4 after grace frame');
  const lastInteractiveT = (t += 35);
  res = c.recordFrame(35, true, 2, 0.5, heavy, lastInteractiveT);
  check(
    res.changed &&
      res.dprChanged &&
      res.state.tier === 4 &&
      res.state.aoMode === 'skip' &&
      approx(res.state.dprScale, 0.5),
    'Tier 3 -> 4: second swapchain DPR resize (0.5 on 2x Retina, skips AO as last resort)',
  );

  // Capture override returns Tier 0 without mutating live tier.
  const cap = c.getEffectiveState(true);
  check(
    cap.tier === 0 && cap.dprScale === 1 && cap.aoMode === 'full' && cap.mirrorMode === 'full' && !cap.skipBloom && c.tier === 4,
    'getEffectiveState(true) returns Tier 0 while preserving live Tier 4',
  );

  // settleIfDue honors 250 ms debounce.
  check(!c.settleIfDue(lastInteractiveT + 100, false).changed && c.tier === 4, 'settleIfDue waits before 250 ms');
  const settled = c.settleIfDue(lastInteractiveT + ADAPTIVE_SETTLE_DEBOUNCE_MS, false);
  check(
    settled.changed && settled.settled && settled.state.tier === 0 && c.emaMs === 0,
    'settleIfDue restores Tier 0 and resets EMA at 250 ms',
  );

  // Non-interactive slow frames do NOT downshift.
  for (let i = 0; i < 8; i++) c.recordFrame(60, false, 2, 0.5, heavy, 5000 + i * 60);
  check(c.tier === 0, 'non-interactive slow frames never trigger downshift');

  // Resuming interaction after an idle settle returns immediately to the previously
  // learned degraded tier instead of spending 4-9 frames re-learning at Tier 0.
  const resumed = c.recordFrame(40, true, 2, 0.5, heavy, 5600);
  check(
    resumed.changed && resumed.previousTier === 0 && resumed.state.tier === 4 && c.tier === 4,
    'first interactive frame after settleIfDue resumes previous degraded tier',
  );

  // > 2000 ms spikes, negative, NaN, Infinity are ignored.
  c.resetToFull();
  for (const bad of [2001, 5000, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    for (let i = 0; i < 5; i++) c.recordFrame(bad, true, 2, 0.5, heavy, 6000);
  }
  check(c.tier === 0 && c.emaMs === 0, 'ignores >2000 ms wake/sleep spikes, negatives, NaN, and Infinity');

  // Severe stall fast-track (> 55 ms): Tier 0 -> Tier 2 straight, and C2: resets EMA so 6x 16.7 ms stays at Tier 2!
  for (let i = 0; i < 4; i++) res = c.recordFrame(65, true, 2, 0.5, heavy, 7000 + i * 65);
  check(
    res.changed && !res.dprChanged && res.state.tier === 2 && approx(res.emaMs, 65) && c.emaMs === 0,
    'C2: severe stall (>55 ms) fast-tracks Tier 0 -> Tier 2, reports pre-reset emaMs=65, and resets live EMA to 0',
  );
  for (let i = 0; i < 6; i++) res = c.recordFrame(16.7, true, 2, 0.5, heavy, 7300 + i * 16.7);
  check(
    c.tier === 2 && approx(c.dprScale, 1.0),
    'C2: fast-track 0 -> 2 followed by 6x 16.7 ms (60 Hz) frames stays at Tier 2 with zero DPR resize',
  );

  // Empty-tier skipping: bare scene skips 1 & 2 (0 -> 3 -> 4 -> 3 -> 0).
  const bare = new AdaptiveQualityController();
  for (let i = 0; i < 4; i++) bare.recordFrame(35, true, 2, 0.5, {}, i * 35);
  check(bare.tier === 3 && approx(bare.dprScale, 0.75), 'bare scene skips empty Tiers 1 & 2 directly to Tier 3 (0.75)');
  for (let i = 0; i < 5; i++) bare.recordFrame(35, true, 2, 0.5, {}, 200 + i * 35); // 1 grace + 4 slow
  check(bare.tier === 4 && approx(bare.dprScale, 0.5), 'bare scene steps Tier 3 -> Tier 4 (0.5)');
  // Step-up skips empty Tiers 2 & 1 (4 -> 3 -> 0) at 120 Hz (8.3 ms).
  bare.setTier(4, 2, 0.5);
  (bare as any)._graceFrames = 0;
  (bare as any)._emaMs = 0;
  for (let i = 0; i < ADAPTIVE_FAST_STREAK; i++) bare.recordFrame(8.3, true, 2, 0.5, {}, 1000 + i * 8);
  check(bare.tier === 3, '120 Hz (8.3 ms) steps bare scene up Tier 4 -> Tier 3');
  for (let i = 0; i < ADAPTIVE_FAST_STREAK + 1; i++) bare.recordFrame(8.3, true, 2, 0.5, {}, 1500 + i * 8);
  check(bare.tier === 0, 'bare scene step-up skips empty Tiers 2 & 1 (Tier 3 -> Tier 0)');

  // Only skippable (e.g. half-res AO only) skips Tier 1: 0 -> 2 -> 3.
  const skipOnly = new AdaptiveQualityController();
  for (let i = 0; i < 4; i++) skipOnly.recordFrame(35, true, 2, 0.5, {hasThrottleable: false, hasSkippable: true});
  check(skipOnly.tier === 2, 'skippable-only scene skips empty Tier 1 (0 -> 2)');

  // Only throttleable (e.g. exposure only) skips Tier 2: 0 -> 1 -> 3.
  const thrOnly = new AdaptiveQualityController();
  for (let i = 0; i < 4; i++) thrOnly.recordFrame(35, true, 2, 0.5, {hasThrottleable: true, hasSkippable: false});
  check(thrOnly.tier === 1, 'throttleable-only scene enters Tier 1');
  for (let i = 0; i < 4; i++) thrOnly.recordFrame(35, true, 2, 0.5, {hasThrottleable: true, hasSkippable: false});
  check(thrOnly.tier === 3, 'throttleable-only scene skips empty Tier 2 (1 -> 3)');

  // 3x Retina caps Tier 3 at 1.5 / 3 = 0.5 and skips redundant Tier 4.
  const r3 = new AdaptiveQualityController();
  for (let i = 0; i < 4; i++) r3.recordFrame(35, true, 3.0, 0.5, {});
  check(r3.tier === 3 && approx(r3.dprScale, 0.5), '3x Retina caps Tier 3 dprScale at 1.5/3 = 0.5');
  for (let i = 0; i < 6; i++) r3.recordFrame(35, true, 3.0, 0.5, {});
  check(r3.tier === 3 && approx(r3.dprScale, 0.5), '3x Retina skips redundant Tier 4 when Tier 3 is already 0.5');

  // 1.5x display uses 0.75 at Tier 3.
  const r15 = new AdaptiveQualityController();
  for (let i = 0; i < 4; i++) r15.recordFrame(35, true, 1.5, 0.5, {});
  check(r15.tier === 3 && approx(r15.dprScale, 0.75), '1.5x DPR uses 0.75 at Tier 3');

  // minRenderScale floor (1.0 blocks DPR resize, still allows Tiers 1 & 2; 0.75 caps at 0.75).
  const min1 = new AdaptiveQualityController();
  for (let i = 0; i < 20; i++) min1.recordFrame(35, true, 2.0, 1.0, heavy);
  check(min1.tier === 2 && approx(min1.dprScale, 1.0), 'minRenderScale=1.0 allows Tiers 1–2 and never drops DPR');
  const min75 = new AdaptiveQualityController();
  for (let i = 0; i < 20; i++) min75.recordFrame(35, true, 2.0, 0.75, {});
  check(min75.tier === 3 && approx(min75.dprScale, 0.75), 'minRenderScale=0.75 stops at Tier 3 (0.75)');

  // 60 Hz (16.7 ms) step-up, hysteresis band (22 ms holds steady), and anti-oscillation backoff (24 -> 48 -> 96 -> reset 24).
  const osc = new AdaptiveQualityController();
  osc.setTier(2, 2, 0.5);
  for (let i = 0; i < 40; i++) osc.recordFrame(22, true, 2, 0.5, heavy, i * 22);
  check(osc.tier === 2, '22 ms inside hysteresis band [18, 28] neither steps up nor down');
  osc.resetToFull();
  osc.setTier(2, 2, 0.5);
  for (let i = 0; i < 24; i++) osc.recordFrame(16.7, true, 2, 0.5, heavy, 1000 + i * 16);
  check(osc.tier === 1, '60 Hz (16.7 ms) steps up Tier 2 -> Tier 1 after 24 frames');
  for (let i = 0; i < 4; i++) osc.recordFrame(70, true, 2, 0.5, heavy, 1500 + i * 70);
  check(
    osc.tier === 2 && osc.fastStreakRequired === 48,
    `rapid step-down within 2s doubles fastStreakRequired 24 -> 48 (got ${osc.fastStreakRequired})`,
  );
  // Bounce again: 48 -> 96, capped at 96.
  (osc as any)._emaMs = 0;
  for (let i = 0; i < 48; i++) osc.recordFrame(16.7, true, 2, 0.5, heavy, 2000 + i * 16);
  check(osc.tier === 1, 'respects doubled fastStreakRequired=48 before stepping up');
  for (let i = 0; i < 4; i++) osc.recordFrame(70, true, 2, 0.5, heavy, 2900 + i * 70);
  check(osc.tier === 2 && osc.fastStreakRequired === ADAPTIVE_MAX_FAST_STREAK, 'doubles backoff up to cap 96');
  (osc as any)._emaMs = 0;
  for (let i = 0; i < 96; i++) osc.recordFrame(16.7, true, 2, 0.5, heavy, 3500 + i * 16);
  for (let i = 0; i < 4; i++) osc.recordFrame(70, true, 2, 0.5, heavy, 5200 + i * 70);
  check(osc.fastStreakRequired === ADAPTIVE_MAX_FAST_STREAK, 'fastStreakRequired stays capped at 96');
  osc.resetToFull(true);
  check(osc.fastStreakRequired === ADAPTIVE_FAST_STREAK, 'resetToFull restores fastStreakRequired to 24');

  // enabled = false restores Tier 0 and locks out further downshift (including setTier).
  const locked = new AdaptiveQualityController();
  locked.setTier(3, 2, 0.5);
  const dis = locked.setEnabled(false);
  check(dis.changed && dis.dprChanged && locked.tier === 0 && locked.dprScale === 1, 'setEnabled(false) restores Tier 0');
  for (let i = 0; i < 10; i++) locked.recordFrame(80, true, 2, 0.5, heavy, i * 80);
  locked.setTier(4, 2, 0.5);
  check(locked.tier === 0 && locked.dprScale === 1, 'M8: enabled=false locks controller at Tier 0 for both recordFrame and setTier');

  // M8: setTier(NaN) falls back safely to 0; non-monotonic nowMs doesn't double backoff; resetToFull clears lastInteractiveMs.
  const m8 = new AdaptiveQualityController();
  m8.setTier(2, 2, 0.5);
  m8.setTier(Number.NaN as any, 2, 0.5);
  check(m8.tier === 0 && Number.isFinite(m8.dprScale), 'M8: setTier(NaN) falls back to Tier 0 instead of wedging');
  m8.setTier(2, 2, 0.5);
  for (let i = 0; i < 24; i++) m8.recordFrame(16.7, true, 2, 0.5, heavy, 10000 + i * 16);
  assert.strictEqual(m8.tier, 1);
  // Decreasing timestamp (< 10368) must NOT trigger anti-oscillation doubling.
  for (let i = 0; i < 4; i++) m8.recordFrame(70, true, 2, 0.5, heavy, 5000 + i * 70);
  check(
    m8.tier === 2 && m8.fastStreakRequired === ADAPTIVE_FAST_STREAK,
    `M8: non-monotonic timestamp does not falsely double fastStreakRequired (got ${m8.fastStreakRequired})`,
  );
  m8.recordFrame(35, true, 2, 0.5, heavy, 100000);
  const rf = m8.resetToFull();
  m8.setTier(2, 2, 0.5);
  const postResetSettle = m8.settleIfDue(1000, false);
  check(
    rf.emaMs === 0 && postResetSettle.settled && m8.tier === 0,
    'M8: resetToFull returns emaMs=0 and clears lastInteractiveMs',
  );
}

// ---- 2. ThreeJsView integration: GPU-paced rAF, walkthrough, Tier 1/2/3/4 hooks, settle debounce, capture, lifecycle ----
{
  const origWin = (globalThis as any).window;
  const origDoc = (globalThis as any).document;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origPerfNow = performance.now.bind(performance);
  const reg = getSharedRegistry();
  const prevAo = reg.screenSpaceAO;

  let fakeNow = 1000;
  let nextRaf = 1;
  const rafs = new Map<number, (now: number) => void>();
  let nextTimer = 1;
  const timers = new Map<number, {fn: () => void; delay: number}>();
  const fakeDoc = {hidden: false};

  (globalThis as any).window = {devicePixelRatio: 2};
  (globalThis as any).document = fakeDoc;
  (performance as any).now = () => fakeNow;
  (globalThis as any).requestAnimationFrame = (cb: (now: number) => void) => {
    const id = nextRaf++;
    rafs.set(id, cb);
    return id;
  };
  (globalThis as any).cancelAnimationFrame = (id: number) => {
    rafs.delete(id);
  };
  (globalThis as any).setTimeout = (fn: () => void, delay = 0) => {
    const id = nextTimer++;
    timers.set(id, {fn, delay});
    return id;
  };
  (globalThis as any).clearTimeout = (id: number) => {
    timers.delete(id);
  };

  const flushRaf = (nowMs: number) => {
    fakeNow = nowMs;
    const entries = [...rafs.entries()];
    rafs.clear();
    for (const [, cb] of entries) cb(nowMs);
    return entries.length;
  };

  try {
    // (a) Full Tier 0 -> 1 -> 2 -> 3 -> 4 effect hooks, 0 resizes on Tiers 1–2, capture Tier 0, debounced settle, pause/resume/clear/dispose.
    let aoCalls = 0;
    let aoDisposeCalls = 0;
    let lastAoHalfRes: boolean | undefined;
    let lastAoResScale: number | undefined;
    let lastAoIntScale: number | undefined;
    reg.screenSpaceAO = {
      render(p) {
        aoCalls++;
        lastAoHalfRes = p.forceHalfRes;
        lastAoResScale = p.resolutionScale;
        lastAoIntScale = p.intensityScale;
        return true;
      },
      dispose() {
        aoDisposeCalls++;
      },
    };

    let mirrorCalls = 0;
    let mirrorInvalidates = 0;
    let lastMirrorOpts: PlanarMirrorRenderOptions | undefined;
    let bloomCalls = 0;
    let bloomDisposeCalls = 0;
    let setPixelRatioCalls = 0;
    let setSizeCalls = 0;
    let currentRendererDpr = 2;
    let fakeRenderer: any = null;
    const qualityEvents: QualityChangeDetail[] = [];
    const scaleEvents: RenderScaleDetail[] = [];

    const container = makeFakeContainer({
      'ambient-occlusion': 'gtao',
      'ambient-occlusion-quality': 'high',
      bloom: '0.4',
    });
    const view = new ThreeJsView(container, makeFakeCanvas(), {
      maxDpr: 2,
      onQualityChange: (d) => qualityEvents.push(d),
      onRenderScale: (d) => scaleEvents.push(d),
      backendFactory: (canvas) => {
        const stub = createHeadlessFallbackRenderer(canvas, null) as any;
        stub.transmissionResolutionScale = 1.0;
        stub.setPixelRatio = (d: number) => {
          setPixelRatioCalls++;
          currentRendererDpr = d;
        };
        stub.getPixelRatio = () => currentRendererDpr;
        stub.setSize = (w: number, h: number) => {
          setSizeCalls++;
          canvas.width = Math.ceil(w * currentRendererDpr);
          canvas.height = Math.ceil(h * currentRendererDpr);
        };
        stub.render = () => {
          // Simulate fast ~1 ms CPU submit even when GPU-paced rAF delta is slow!
          fakeNow += 1;
        };
        fakeRenderer = stub;
        return {renderer: stub, ready: Promise.resolve(), backendType: 'webgl2'};
      },
    } as any);

    (view as any).hasTransmissiveMesh = true;
    (view as any).planarMirrors = {
      count: 2,
      invalidate() {
        mirrorInvalidates++;
      },
      collectFromScene() {},
      dispose() {},
      render(
        _r: unknown,
        _s: unknown,
        _c: unknown,
        _xr: boolean,
        _d01: boolean,
        opts?: PlanarMirrorRenderOptions,
      ) {
        mirrorCalls++;
        lastMirrorOpts = opts;
        return 2;
      },
    };
    (view as any).postProcessing = {
      activeOutlineCount: 0,
      hasPulsingOutline: false,
      activeBloom: {enabled: true, strength: 0.4},
      renderOutlines: () => 0,
      renderBloom: () => {
        bloomCalls++;
        return {enabled: true, strength: 0.4};
      },
      clearScene() {},
      dispose() {
        bloomDisposeCalls++;
      },
    };

    // Baseline Tier 0 render
    view.render();
    check(
      aoCalls === 1 &&
        !lastAoHalfRes &&
        mirrorCalls === 1 &&
        lastMirrorOpts === undefined &&
        bloomCalls === 1 &&
        fakeRenderer.transmissionResolutionScale === 1.0,
      'Tier 0 render executes full AO, unthrottled mirrors, bloom, and transmissionScale=1.0',
    );

    const prBefore = setPixelRatioCalls;
    const szBefore = setSizeCalls;

    // Drive Tier 0 -> Tier 1 with 4 slow interactive frames (35 ms, <= 55 ms fast-track).
    for (let i = 0; i < 4; i++) view.recordRenderDurationForDpr(35, true, undefined, 1000 + i * 35);
    check(
      view.getPerfStats().qualityTier === 1 &&
        setPixelRatioCalls === prBefore &&
        setSizeCalls === szBefore &&
        fakeRenderer.transmissionResolutionScale === 0.5 &&
        qualityEvents.at(-1)?.tier === 1 &&
        qualityEvents.at(-1)?.previousTier === 0 &&
        qualityEvents.at(-1)?.settled === false &&
        qualityEvents.at(-1)?.preset === 'auto' &&
        scaleEvents.at(-1)?.reason === 'GPU throttling' &&
        scaleEvents.at(-1)?.qualityTier === 1,
      'Tier 1: 0 swapchain resizes, transmissionScale=0.5, emits quality-change + render-scale, updates getPerfStats().qualityTier',
    );
    view.render();
    check(
      aoCalls === 2 &&
        lastAoHalfRes === true &&
        mirrorCalls === 2 &&
        lastMirrorOpts?.maxBouncesCap === 1 &&
        lastMirrorOpts?.maxUpdatesPerFrame === 1 &&
        lastMirrorOpts?.dirtyThresholdMin === 0.05 &&
        bloomCalls === 2,
      'Tier 1 render passes forceHalfRes=true to AO, throttle opts to mirrors, and keeps bloom',
    );

    // Drive Tier 1 -> Tier 2 (still 0 swapchain resizes!).
    for (let i = 0; i < 4; i++) view.recordRenderDurationForDpr(35, true, undefined, 1200 + i * 35);
    check(
      view.getPerfStats().qualityTier === 2 &&
        setPixelRatioCalls === prBefore &&
        setSizeCalls === szBefore,
      'Tier 2: 0 swapchain resizes, getPerfStats().qualityTier === 2',
    );
    view.render();
    check(
      aoCalls === 3 &&
        lastAoResScale === 0.25 &&
        lastAoIntScale === undefined &&
        aoDisposeCalls === 0 &&
        mirrorCalls === 2 &&
        bloomCalls === 2 &&
        bloomDisposeCalls === 0,
      'Tier 2 render keeps AO at quarter-res (0.25x, full intensity, no dispose!), skips mirrors & bloom',
    );

    // Drive Tier 2 -> Tier 3 (DPR 2.0 -> 1.5) -> Tier 4 (DPR 1.5 -> 1.0, 1 grace + 4 slow).
    // Swapchain setPixelRatio/setSize MUST be deferred until the start of the next
    // render() (immediately before drawing) so neither WebGL2 nor WebGPU presents a
    // blank cleared canvas frame between recordRenderDurationForDpr() and render().
    for (let i = 0; i < 4; i++) view.recordRenderDurationForDpr(35, true, undefined, 1400 + i * 35);
    const canvasRef = (view as any).canvas as HTMLCanvasElement;
    check(
      view.getPerfStats().qualityTier === 3 &&
        approx(view.getEffectiveDpr(), 1.5) &&
        setPixelRatioCalls === prBefore &&
        setSizeCalls === szBefore &&
        canvasRef.width === 640 * 2 &&
        canvasRef.height === 360 * 2,
      'Tier 3: updates DPR 2.0 -> 1.5 logically without wiping canvas before next render()',
    );
    const orderEvents: string[] = [];
    const origSetSize = fakeRenderer.setSize;
    const origRenderTrack = fakeRenderer.render;
    fakeRenderer.setSize = (w: number, h: number) => {
      orderEvents.push(`setSize:${Math.ceil(w * currentRendererDpr)}x${Math.ceil(h * currentRendererDpr)}`);
      origSetSize(w, h);
    };
    fakeRenderer.render = () => {
      orderEvents.push(`render:${canvasRef.width}x${canvasRef.height}`);
      origRenderTrack();
    };
    view.render();
    check(
      setPixelRatioCalls === prBefore + 1 &&
        setSizeCalls === szBefore + 1 &&
        orderEvents.length >= 2 &&
        orderEvents[0] === 'setSize:960x540' &&
        orderEvents[1] === 'render:960x540',
      'Tier 3: next render() applies setSize(960x540) immediately before drawing',
    );
    orderEvents.length = 0;
    for (let i = 0; i < 5; i++) view.recordRenderDurationForDpr(35, true, undefined, 1600 + i * 35);
    check(
      view.getPerfStats().qualityTier === 4 &&
        approx(view.getEffectiveDpr(), 1.0) &&
        setPixelRatioCalls === prBefore + 1 &&
        setSizeCalls === szBefore + 1 &&
        canvasRef.width === 960 &&
        canvasRef.height === 540,
      'Tier 4: defers DPR 1.5 -> 1.0 canvas resize until next render() after grace frame',
    );
    view.render();
    fakeRenderer.setSize = origSetSize;
    fakeRenderer.render = origRenderTrack;
    check(
      setPixelRatioCalls === prBefore + 2 &&
        setSizeCalls === szBefore + 2 &&
        orderEvents[0] === 'setSize:640x360' &&
        orderEvents[1] === 'render:640x360' &&
        lastAoResScale === 0.25 &&
        typeof lastAoIntScale === 'number' &&
        lastAoIntScale > 0 &&
        lastAoIntScale < 1,
      'Tier 4: applies setSize(640x360) before drawing and starts smooth AO fade-out at 0.25x',
    );
    // Finish the 180 ms AO fade-out (2 x 100 ms clamped ticks) and verify AO is skipped once at 0.
    for (let i = 0; i < 3; i++) {
      (view as any).aoRampLastMs = performance.now() - 100;
      view.render();
    }
    const aoCallsAfterFadeOut = aoCalls;
    view.render();
    check(
      aoCalls === aoCallsAfterFadeOut && (view as any).aoIntensityFactor === 0 && aoDisposeCalls === 0,
      'Tier 4: skips AO pass (without disposing) once 180 ms fade-out reaches 0',
    );

    // Unsized beginCapture() while at Tier 4 forces full Tier 0 + full DPR 2.0 without polluting EMA!
    // Feed 1 grace + 1 slow frame so live EMA is non-zero (35 ms) before capture.
    view.recordRenderDurationForDpr(35, true, undefined, 1800);
    view.recordRenderDurationForDpr(35, true, undefined, 1835);
    const emaPreCap = (view as any).adaptiveQuality.emaMs;
    assert.ok(approx(emaPreCap, 35), 'live EMA seeded to 35 ms prior to capture');
    const invPreCap = mirrorInvalidates;
    let sawDprInCap = 0;
    let sawTxInCap = 0;
    let sawStateInCap: any = null;
    const origStubRender = fakeRenderer.render;
    fakeRenderer.render = () => {
      if (sawDprInCap === 0) {
        sawDprInCap = currentRendererDpr;
        sawTxInCap = fakeRenderer.transmissionResolutionScale;
        sawStateInCap = view.getAdaptiveQualityState();
      }
      origStubRender();
    };
    const restoreCap = view.beginCapture();
    assert.ok(restoreCap, 'beginCapture() returns restore callback');
    // Feed bogus slow frame during capture -> must be ignored.
    view.recordRenderDurationForDpr(999, true, undefined, 1900);
    check(
      approx(sawDprInCap, 2.0) &&
        approx(sawTxInCap, 1.0) &&
        sawStateInCap?.tier === 0 &&
        aoCalls === aoCallsAfterFadeOut + 1 &&
        !lastAoHalfRes &&
        lastAoResScale === undefined &&
        lastAoIntScale === undefined &&
        mirrorCalls === 3 &&
        lastMirrorOpts === undefined &&
        mirrorInvalidates > invPreCap &&
        bloomCalls === 3 &&
        approx((view as any).adaptiveQuality.emaMs, emaPreCap),
      'beginCapture() forces Tier 0 (full DPR, full AO, unthrottled fresh mirrors, bloom, tx=1.0) without polluting EMA',
    );
    fakeRenderer.render = origStubRender;
    restoreCap!();
    check(
      view.getAdaptiveQualityState().tier === 4 &&
        approx(currentRendererDpr, 1.0) &&
        approx(fakeRenderer.transmissionResolutionScale, 0.5),
      'beginCapture() restore recovers live Tier 4, reduced DPR, and tx=0.5',
    );

    // Debounced crisp idle settle (250 ms):
    // Stopping motion arms timer, does NOT immediately restore DPR, and sleeps RAF (shouldContinueLoop=false).
    timers.clear();
    view.start();
    flushRaf(2000);
    check(
      view.getPerfStats().qualityTier === 4 &&
        approx(view.getEffectiveDpr(), 1.0) &&
        view.shouldContinueLoop() === false &&
        view.isIdle() &&
        timers.size === 1 &&
        [...timers.values()][0]!.delay === ADAPTIVE_SETTLE_DEBOUNCE_MS,
      'idle after degradation arms 250 ms settle timer without spinning RAF or prematurely resizing DPR',
    );

    // Second flick after 100 ms cancels pending settle timer (zero swapchain churn between flicks!).
    const prMidFlick = setPixelRatioCalls;
    (view as any).dragging = true;
    view.requestRender();
    flushRaf(2100);
    check(
      timers.size === 0 &&
        view.getPerfStats().qualityTier === 4 &&
        setPixelRatioCalls === prMidFlick,
      'subsequent flick within 250 ms cancels settle timer with 0 swapchain realloc churn',
    );

    // Stop dragging -> re-arms 250 ms timer; pause cancels timer; resume re-arms timer!
    (view as any).dragging = false;
    flushRaf(2120);
    check(timers.size === 1 && view.isIdle(), 'stopping second flick re-arms settle timer and sleeps');
    view.setPaused(true);
    check(timers.size === 0, 'setPaused(true) cancels pending settle timer');
    view.setPaused(false);
    check(timers.size === 1, 'setPaused(false) re-arms settle timer so viewer never stays stuck degraded');
    // Drain the resume render so the viewer is idle before the settle timer fires.
    flushRaf(2140);
    assert.ok(view.isIdle() && rafs.size === 0 && timers.size === 1);

    // flushAdaptiveSettle(nowMs) rejects before 250 ms!
    check(
      view.flushAdaptiveSettle(fakeNow + 100) === false && view.getPerfStats().qualityTier === 4,
      'flushAdaptiveSettle(nowMs) does not settle early before 250 ms',
    );

    // Fire 250 ms settle timer -> restores Tier 0, DPR 2.0, tx=1.0, invalidates mirrors (M7), emits quality-change(settled:true) + render-scale, queues 1 crisp frame WITHOUT resizing canvas yet.
    const invBeforeSettle = mirrorInvalidates;
    const szBeforeSettle = setSizeCalls;
    const wBeforeSettle = canvasRef.width;
    for (const entry of [...timers.values()]) entry.fn();
    timers.clear();
    const lastQc = qualityEvents.at(-1);
    const lastRs = scaleEvents.at(-1);
    check(
      view.getPerfStats().qualityTier === 0 &&
        approx(view.getEffectiveDpr(), 2.0) &&
        approx(fakeRenderer.transmissionResolutionScale, 1.0) &&
        mirrorInvalidates > invBeforeSettle &&
        setSizeCalls === szBeforeSettle &&
        canvasRef.width === wBeforeSettle &&
        lastQc?.tier === 0 &&
        lastQc?.previousTier === 4 &&
        lastQc?.settled === true &&
        lastQc?.reason === 'idle-settle' &&
        lastRs?.reason === '' &&
        lastRs?.qualityTier === 0 &&
        rafs.size === 1,
      '250 ms settle timer restores Tier 0, full DPR, tx=1.0, invalidates mirrors, emits quality-change(settled:true) & render-scale, and schedules 1 crisp frame without wiping canvas prematurely',
    );
    flushRaf(2400);
    const fadeInFirst = lastAoIntScale;
    for (let i = 0; i < 3 && (view as any).aoIntensityFactor < 1; i++) {
      (view as any).aoRampLastMs = performance.now() - 100;
      flushRaf(2400 + (i + 1) * 16);
    }
    check(
      setSizeCalls === szBeforeSettle + 1 &&
        canvasRef.width === 640 * 2 &&
        typeof fadeInFirst === 'number' &&
        fadeInFirst > 0 &&
        fadeInFirst < 1 &&
        (view as any).aoIntensityFactor === 1 &&
        view.isIdle() &&
        !lastAoHalfRes &&
        lastAoResScale === undefined &&
        lastAoIntScale === undefined &&
        mirrorCalls >= 4 &&
        lastMirrorOpts === undefined &&
        bloomCalls >= 4,
      'settle render applies full-DPR setSize before drawing, smoothly ramps AO intensity back to 1.0, and returns to 0% idle GPU',
    );

    // clearScene() & dispose() cancel pending settle timer and reset cleanly.
    // Reset EMA seeded by the 16 ms idle fade-in frames above so 4 x 35 ms steps cleanly to Tier 1.
    (view as any).adaptiveQuality.resetToFull(false);
    for (let i = 0; i < 4; i++) view.recordRenderDurationForDpr(35, true, undefined, 2500 + i * 35);
    assert.strictEqual(view.getPerfStats().qualityTier, 1);
    view.stepFrame(0.016);
    check(timers.size === 1, 'non-interactive stepFrame at Tier 1 arms settle timer');
    view.clearScene();
    check(timers.size === 0 && view.getPerfStats().qualityTier === 0, 'clearScene() cancels settle timer and resets to Tier 0');

    // Distance-culled mirrors (count=7, render()=0) do not trigger empty Tiers 1–2.
    reg.screenSpaceAO = undefined;
    const bareView = new ThreeJsView(makeFakeContainer({}), makeFakeCanvas(), {
      maxDpr: 2,
      backendFactory: (canvas) => ({
        renderer: createHeadlessFallbackRenderer(canvas, null),
        ready: Promise.resolve(),
        backendType: 'webgpu',
        isWebGPURenderer: true,
      }),
    } as any);
    (bareView as any).planarMirrors = {
      count: 7,
      invalidate() {},
      collectFromScene() {},
      dispose() {},
      render: () => 0,
    };
    bareView.render();
    for (let i = 0; i < 4; i++) bareView.recordRenderDurationForDpr(35, true, undefined, 3000 + i * 35);
    check(
      bareView.getPerfStats().qualityTier === 3,
      'distance-culled mirrors (count=7, active=0) are not counted as throttleable/skippable',
    );
    bareView.stepFrame(0.016);
    assert.ok(timers.size >= 1);
    bareView.dispose();
    check(timers.size === 0, 'dispose() cancels pending settle timer cleanly');
    view.dispose();

    // (b) 60 ms consecutive rAF deltas with ~1 ms CPU submit trigger adaptive ladder in:
    //     (1) orbit drag, (2) walkthrough camera move (dragging=false, target===curr), (3) plugin isInteracting.
    //     AND 5 s wake-from-idle + document.hidden NEVER falsely trigger downshift!
    const runRafScenario = (
      mode: 'orbit' | 'walkthrough-move' | 'plugin-interacting' | 'wake-idle' | 'hidden',
    ): number => {
      let stepIdx = 0;
      const testPlugin: ThreeLivePlugin = {
        name: `__f5c_${mode}__`,
        onUpdate(v: ThreeJsView, dt: number) {
          if (mode === 'walkthrough-move' && dt > 0) {
            stepIdx++;
            v.setCamera(stepIdx * 4, 70, 3);
            v.jumpCameraToGoal(); // target === curr, dragging === false (exact walkthrough behavior!)
          }
        },
        needsContinuousFrame: () => mode === 'walkthrough-move' || mode === 'plugin-interacting',
        isInteracting: () => mode === 'plugin-interacting',
      };
      reg.plugins.push(testPlugin);
      const prevAoLocal = reg.screenSpaceAO;
      reg.screenSpaceAO = {render: () => true};
      try {
        rafs.clear();
        timers.clear();
        fakeDoc.hidden = mode === 'hidden';
        const v = new ThreeJsView(
          makeFakeContainer({'ambient-occlusion': 'gtao', 'ambient-occlusion-quality': 'high'}),
          makeFakeCanvas(),
          {
            maxDpr: 2,
            backendFactory: (canvas) => {
              const stub = createHeadlessFallbackRenderer(canvas, null) as any;
              stub.isWebGPURenderer = true;
              stub.render = () => {
                fakeNow += 1; // 1 ms CPU submit (async WebGPU!)
              };
              return {renderer: stub, ready: Promise.resolve(), backendType: 'webgpu', isWebGPURenderer: true};
            },
          } as any,
        );
        v.jumpCameraToGoal();
        if (mode === 'orbit' || mode === 'hidden') (v as any).dragging = true;
        v.start();

        if (mode === 'wake-idle') {
          // Repeated 5-second idle wakes (both from sleep and with active gap > 2000 ms).
          let ts = 1000;
          for (let i = 0; i < 6; i++) {
            (v as any).dragging = true;
            v.requestRender();
            flushRaf(ts);
            (v as any).lastActiveRafMs = ts; // simulate sudden 5 s OS sleep while loop was running
            ts += 5000;
          }
          const tier = v.getPerfStats().qualityTier;
          v.dispose();
          return tier;
        }

        // Frame 0 wakes from idle (no delta); frames 1..4 are 60 ms GPU-paced rAF deltas -> fast-track Tier 0 -> 2!
        let ts = 1000;
        flushRaf(ts);
        for (let i = 0; i < 4; i++) {
          ts += 60;
          flushRaf(ts);
        }
        const tier = v.getPerfStats().qualityTier;
        v.dispose();
        return tier;
      } finally {
        fakeDoc.hidden = false;
        reg.screenSpaceAO = prevAoLocal;
        const idx = reg.plugins.indexOf(testPlugin);
        if (idx !== -1) reg.plugins.splice(idx, 1);
      }
    };

    check(
      runRafScenario('orbit') === 2,
      'GPU-paced 60 ms rAF delta (1 ms CPU submit) triggers ladder in orbit drag (0 -> 2 fast-track)',
    );
    check(
      runRafScenario('walkthrough-move') === 2,
      'GPU-paced 60 ms rAF delta triggers ladder on walkthrough camera move (dragging=false, target===curr)',
    );
    check(
      runRafScenario('plugin-interacting') === 2,
      'GPU-paced 60 ms rAF delta triggers ladder via plugin.isInteracting() even with stationary camera',
    );
    check(
      runRafScenario('wake-idle') === 0,
      '5 s wake-from-idle / sleep gaps never falsely trigger downshift',
    );
    check(
      runRafScenario('hidden') === 0,
      'document.hidden=true never falsely triggers downshift',
    );
    check(
      typeof walkthroughPlugin.isInteracting === 'function' &&
        walkthroughPlugin.isInteracting === walkthroughPlugin.needsContinuousFrame,
      'walkthroughPlugin exposes isInteracting sharing needsContinuousFrame',
    );

    // (b2) Audit regressions: C1 (final moving frame sleeping arms settle), C3 (requestRender on DPR change & Tier->0),
    //      M4 (document.hidden clears lastActiveRafMs), M5 (latches overwrite at Tier 0), M6 (bloom precedence),
    //      M7 (mirror invalidate on Tier->0 & isStereoXR bypasses mirror skip), setMaxDpr re-sync, Minor #6.
    {
      // C1a: Orbit damping at d=20 m — final moving frame crosses 1e-4 threshold so cameraMoved=true (>1e-4 world delta!)
      //      while shouldContinueLoop() returns false -> MUST still arm 250 ms settle timer!
      rafs.clear();
      timers.clear();
      const c1Orbit = new ThreeJsView(makeFakeContainer({}), makeFakeCanvas(), {
        maxDpr: 2,
        backendFactory: (canvas) => ({
          renderer: createHeadlessFallbackRenderer(canvas, null),
          ready: Promise.resolve(),
          backendType: 'webgpu',
          isWebGPURenderer: true,
        }),
      } as any);
      c1Orbit.setCamera(0, 70, 20);
      c1Orbit.jumpCameraToGoal();
      c1Orbit.start();
      flushRaf(1000); // seed prevCamMatrix
      for (let i = 0; i < 4; i++) c1Orbit.recordRenderDurationForDpr(35, true, {}, 1010 + i * 35);
      assert.strictEqual(c1Orbit.getPerfStats().qualityTier, 3);
      // Set sub-threshold residual after damping (0.00011 * 0.88 = 0.0000968 < 1e-4 -> loop sleeps,
      // while 20 * 0.0000132 = 0.000264 > 1e-4 -> cameraMoved=true!).
      (c1Orbit as any).currTheta = (c1Orbit as any).targetTheta - 0.00011;
      timers.clear();
      c1Orbit.requestRender();
      flushRaf(1160);
      check(
        c1Orbit.isIdle() && timers.size === 1,
        'C1: orbit final moving frame at d=20 m that puts RAF to sleep still arms 250 ms settle timer',
      );
      // Minor #6: if timer fires while isCurrentlyInteracting() is true and rafId === null, it re-arms!
      (c1Orbit as any).dragging = true;
      const firedC1 = [...timers.values()];
      timers.clear();
      for (const entry of firedC1) entry.fn();
      check(timers.size === 1, 'C1/Minor #6: settle timer re-arms when interacting with rafId === null');
      (c1Orbit as any).dragging = false;
      // C1 manual stepFrame() outside RAF with single-frame camera move also arms settle timer.
      timers.clear();
      c1Orbit.setCamera(15, 70, 20);
      c1Orbit.jumpCameraToGoal();
      c1Orbit.stepFrame(0.016);
      check(timers.size === 1, 'C1: manual stepFrame() on a discrete camera jump arms settle timer');
      c1Orbit.dispose();

      // C1b: Walkthrough final step moves camera then needsContinuousFrame flips to false -> arms settle timer!
      let wtSteps = 0;
      const wtPlug: ThreeLivePlugin = {
        name: '__f5c_c1_wt__',
        onUpdate(v: ThreeJsView, dt: number) {
          if (dt > 0 && wtSteps === 0) {
            wtSteps++;
            // Advance camera without re-dirtying renderDirty so this final moving frame puts RAF to sleep.
            (v as any).currTheta += 0.25;
            (v as any).targetTheta = (v as any).currTheta;
          }
        },
        needsContinuousFrame: () => false,
        isInteracting: () => false,
      };
      reg.plugins.push(wtPlug);
      try {
        rafs.clear();
        timers.clear();
        const c1Wt = new ThreeJsView(makeFakeContainer({}), makeFakeCanvas(), {
          maxDpr: 2,
          backendFactory: (canvas) => ({
            renderer: createHeadlessFallbackRenderer(canvas, null),
            ready: Promise.resolve(),
            backendType: 'webgpu',
            isWebGPURenderer: true,
          }),
        } as any);
        c1Wt.jumpCameraToGoal();
        c1Wt.start();
        flushRaf(2000);
        for (let i = 0; i < 4; i++) c1Wt.recordRenderDurationForDpr(35, true, {}, 2010 + i * 35);
        timers.clear();
        wtSteps = 0;
        c1Wt.requestRender();
        flushRaf(2050);
        check(
          c1Wt.isIdle() && timers.size === 1,
          'C1: walkthrough final moving frame that sleeps RAF still arms 250 ms settle timer',
        );
        c1Wt.dispose();
      } finally {
        const i = reg.plugins.indexOf(wtPlug);
        if (i !== -1) reg.plugins.splice(i, 1);
      }

      // C3 & M7: recordRenderDurationForDpr() calls requestRender() on DPR change & natural Tier -> 0,
      //          and invalidates planarMirrors on natural Tier -> 0 and setAdaptiveQualityEnabled(false);
      //          isStereoXR bypasses mirror skip so PBR materials restore cleanly!
      let reqRenderCalls = 0;
      let m7Invs = 0;
      let m7StereoMirrorCalls = 0;
      let m7VisibleCount = 2;
      const m7Container = makeFakeContainer({});
      const m7Qc: QualityChangeDetail[] = [];
      const m7View = new ThreeJsView(m7Container, makeFakeCanvas(), {
        maxDpr: 2,
        onQualityChange: (d) => m7Qc.push(d),
        backendFactory: (canvas) => ({
          renderer: createHeadlessFallbackRenderer(canvas, null),
          ready: Promise.resolve(),
          backendType: 'webgl2',
        }),
      } as any);
      const origReq = m7View.requestRender.bind(m7View);
      m7View.requestRender = () => {
        reqRenderCalls++;
        origReq();
      };
      (m7View as any).planarMirrors = {
        count: 2,
        invalidate() {
          m7Invs++;
        },
        collectFromScene() {},
        dispose() {},
        render(_r: unknown, _s: unknown, _c: unknown, isStereoXR: boolean) {
          if (isStereoXR) m7StereoMirrorCalls++;
          return isStereoXR ? 0 : m7VisibleCount;
        },
      };
      // Step 0 -> 3 (DPR change) must call requestRender().
      reqRenderCalls = 0;
      for (let i = 0; i < 4; i++) m7View.recordRenderDurationForDpr(35, true, {}, 3000 + i * 35);
      const reqAfterDprDown = reqRenderCalls;
      // M7: entering stereoSBS while at Tier 3 (mirrorMode='skip') still calls planarMirrors.render(..., true)!
      (m7View as any).stereoSBS = true;
      m7View.render({
        viewMatrix: new Float32Array(16),
        projMatrix: new Float32Array(16),
        eyePos: [0, 0, 2],
        eye: 'left',
      });
      (m7View as any).stereoSBS = false;
      check(
        m7StereoMirrorCalls === 1,
        'M7: isStereoXR bypasses adaptive mirror skip so original PBR materials restore cleanly',
      );
      // setMaxDpr re-syncs Tier 3 dprScale when baseDpr changes (2 -> 3 => 0.75 -> 0.5, reason='gpu-throttling').
      (globalThis as any).window.devicePixelRatio = 3;
      m7View.setMaxDpr(3);
      const maxDprQc = m7Qc.at(-1);
      check(
        approx(m7View.getAdaptiveQualityState().dprScale, 0.5) &&
          maxDprQc?.reason === 'gpu-throttling',
        'Minor: setMaxDpr() re-syncs active Tier 3 dprScale (0.75 -> 0.5 on 3x) with reason="gpu-throttling"',
      );
      (globalThis as any).window.devicePixelRatio = 2;
      m7View.setMaxDpr(2);
      // Natural recovery Tier 3 -> 0 (1 grace + 24 fast frames) must call requestRender() and invalidate mirrors!
      reqRenderCalls = 0;
      const invBeforeRec = m7Invs;
      for (let i = 0; i < 25; i++) m7View.recordRenderDurationForDpr(10, true, {}, 4000 + i * 10);
      check(
        reqAfterDprDown >= 1 &&
          m7View.getPerfStats().qualityTier === 0 &&
          reqRenderCalls >= 1 &&
          m7Invs > invBeforeRec,
        'C3/M7: DPR resize and natural Tier 3 -> 0 recovery call requestRender() and invalidate planar mirrors',
      );
      // M7: setAdaptiveQualityEnabled(false) from Tier 1 also invalidates mirrors (1 post-recovery grace + 4 slow).
      for (let i = 0; i < 5; i++) m7View.recordRenderDurationForDpr(35, true, {hasThrottleable: true}, 5000 + i * 35);
      assert.strictEqual(m7View.getPerfStats().qualityTier, 1);
      const invBeforeDis = m7Invs;
      m7View.setAdaptiveQualityEnabled(false);
      check(m7Invs > invBeforeDis, 'M7: setAdaptiveQualityEnabled(false) invalidates planar mirrors');
      m7View.setAdaptiveQualityEnabled(true);

      // M5: Walking indoors (mirrors visible -> latched) then back outdoors (mirrors=0 at Tier 0) clears latch!
      m7VisibleCount = 2;
      m7View.render();
      assert.strictEqual((m7View as any).getAdaptiveEffectHints().hasThrottleable, true);
      m7VisibleCount = 0;
      m7View.render();
      check(
        (m7View as any).getAdaptiveEffectHints().hasThrottleable === false &&
          (m7View as any).getAdaptiveEffectHints().hasSkippable === false,
        'M5: Tier 0 full render overwrites hadVisibleMirrors latch when returning outdoors',
      );

      // M6: isBloomLikelyActive() matches resolveViewerBloom() precedence.
      (m7View as any).postProcessing = {
        activeOutlineCount: 0,
        hasPulsingOutline: false,
        activeBloom: {enabled: true, strength: 0.4},
        renderOutlines: () => 0,
        renderBloom: () => null,
        clearScene() {},
        dispose() {},
      };
      m7Container.setAttribute('bloom', 'false');
      m7View.moodBloomOverride = {enabled: true, strength: 0.6};
      const hostDisableWins = (m7View as any).isBloomLikelyActive() === false;
      m7Container.setAttribute('bloom', '0.4');
      m7View.moodBloomOverride = null;
      const moodNullWins = (m7View as any).isBloomLikelyActive() === false;
      m7View.moodBloomOverride = undefined;
      const hostPositiveWins = (m7View as any).isBloomLikelyActive() === true;
      (m7View as any).xrSessionActive = true;
      const xrDisablesBloom = (m7View as any).isBloomLikelyActive() === false;
      (m7View as any).xrSessionActive = false;
      check(
        hostDisableWins && moodNullWins && hostPositiveWins && xrDisablesBloom,
        'M6/M5: isBloomLikelyActive respects bloom="false" > moodBloomOverride=null > host positive, and false in XR',
      );
      m7View.dispose();

      // M4: document.hidden clears lastActiveRafMs so returning with a 1000 ms background-throttled delta is a cold wake!
      rafs.clear();
      timers.clear();
      const prevAoM4 = reg.screenSpaceAO;
      reg.screenSpaceAO = {render: () => true};
      try {
        const m4View = new ThreeJsView(
          makeFakeContainer({'ambient-occlusion': 'gtao', 'ambient-occlusion-quality': 'high'}),
          makeFakeCanvas(),
          {
            maxDpr: 2,
            backendFactory: (canvas) => ({
              renderer: createHeadlessFallbackRenderer(canvas, null),
              ready: Promise.resolve(),
              backendType: 'webgpu',
              isWebGPURenderer: true,
            }),
          } as any,
        );
        (m4View as any).dragging = true;
        m4View.start();
        // Repeat hidden -> visible (1000 ms delta <= 2000 ms!) 6 times; must never spike EMA or downshift!
        let ts = 1000;
        for (let i = 0; i < 6; i++) {
          fakeDoc.hidden = true;
          flushRaf(ts);
          assert.strictEqual((m4View as any).lastActiveRafMs, null, 'lastActiveRafMs cleared while hidden');
          fakeDoc.hidden = false;
          ts += 1000;
          flushRaf(ts);
          ts += 16;
        }
        check(
          m4View.getPerfStats().qualityTier === 0 && (m4View as any).adaptiveQuality.emaMs === 0,
          'M4: document.hidden clears lastActiveRafMs so returning with 1000 ms delta never spikes EMA or downshifts',
        );
        m4View.dispose();
      } finally {
        fakeDoc.hidden = false;
        reg.screenSpaceAO = prevAoM4;
      }
    }

    // (c) Adaptive exposure pauseExposureMeter skips new 16x16 renders while draining WebGL2 PBO fence.
    installLightingRuntime();
    const lHost = reg.lightingRuntimeHost!;
    let meterRenders = 0;
    let pboSignaled = false;
    let pauseMeter = false;
    const aeCam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    aeCam.position.set(0, 1.6, 3);
    aeCam.updateMatrixWorld(true);
    const aeViewer: any = {
      renderer: {
        toneMapping: THREE.NeutralToneMapping,
        toneMappingExposure: 1,
        getRenderTarget: () => null,
        setRenderTarget: () => {},
        readRenderTargetPixels: () => {},
        render: () => {
          meterRenders++;
        },
      },
      scene: new THREE.Scene(),
      camera: aeCam,
      gl: {
        PIXEL_PACK_BUFFER: 0x88eb,
        STREAM_READ: 0x88e1,
        SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
        ALREADY_SIGNALED: 0x911a,
        CONDITION_SATISFIED: 0x911c,
        TIMEOUT_EXPIRED: 0x911b,
        WAIT_FAILED: 0x911d,
        RGBA: 0x1908,
        UNSIGNED_BYTE: 0x1401,
        createBuffer: () => ({}),
        deleteBuffer: () => {},
        bindBuffer: () => {},
        bufferData: () => {},
        readPixels: () => {},
        fenceSync: () => ({fence: 1}),
        deleteSync: () => {},
        clientWaitSync: () => (pboSignaled ? 0x911c : 0x911b),
        getBufferSubData: (_t: number, _o: number, dst: Uint8Array) => {
          for (let i = 0; i < dst.length; i += 4) {
            dst[i] = dst[i + 1] = dst[i + 2] = 118;
            dst[i + 3] = 255;
          }
        },
      },
      getAdaptiveQualityState: () => ({pauseExposureMeter: pauseMeter}),
      getLightingBridge: () => ({
        d: () => false,
        si: () => 0,
        setMoodExp: () => {},
        setExp: () => {},
        applyExp: () => {},
      }),
    };
    fakeNow = 10000;
    lHost.setExposure(aeViewer, 'auto');
    lHost.stepAdaptiveExposure(aeViewer, 0.016, THREE as any);
    assert.strictEqual(meterRenders, 1);
    const aeCtrl = lHost.getAdaptiveExposure(aeViewer);
    for (let i = 0; i < 80; i++) aeCtrl.step(0.1);

    // Pause metering (Tier 1+), move camera, advance > 250 ms: must NOT start new render, must drain PBO when signaled!
    pauseMeter = true;
    aeCam.position.set(4, 1.6, 3);
    aeCam.updateMatrixWorld(true);
    fakeNow = 10500;
    lHost.stepAdaptiveExposure(aeViewer, 0.016, THREE as any);
    check(
      meterRenders === 1 && lHost.needsAdaptiveExposureFrame(aeViewer) === true,
      'adaptive exposure: pauseExposureMeter skips new 16x16 render while keeping pending PBO drain active',
    );
    pboSignaled = true;
    fakeNow = 10520;
    lHost.stepAdaptiveExposure(aeViewer, 0.016, THREE as any);
    for (let i = 0; i < 80; i++) aeCtrl.step(0.1);
    check(
      meterRenders === 1 && lHost.needsAdaptiveExposureFrame(aeViewer) === false,
      'adaptive exposure: drains signaled PBO with 0 extra renders and allows idle settle while paused',
    );
    // Unpause (Tier 0 settle) -> immediately wakes and re-meters final camera view!
    pauseMeter = false;
    check(
      lHost.needsAdaptiveExposureFrame(aeViewer) === true,
      'adaptive exposure: unpausing on settle detects moved camera signature',
    );
    fakeNow = 10800;
    lHost.stepAdaptiveExposure(aeViewer, 0.016, THREE as any);
    check(meterRenders === 2, 'adaptive exposure: re-meters promptly once Tier 0 restores');
    lHost.onDispose(aeViewer);
  } finally {
    reg.screenSpaceAO = prevAo;
    (globalThis as any).window = origWin;
    (globalThis as any).document = origDoc;
    (performance as any).now = origPerfNow;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
}

// ---- 3. PlanarMirrorControllerCore.render() zero-realloc throttling (maxBouncesCap, dirtyThresholdMin, round-robin maxUpdatesPerFrame) ----
{
  const scene = new THREE.Scene();
  // Two side-by-side angled front-facing mirrors (both visible to camera, facing each other enough for depth-2).
  const geo = new THREE.PlaneGeometry(4, 4);
  const m0 = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({roughness: 0.02, metalness: 1}));
  m0.name = 'MirrorA';
  m0.position.set(-2, 2, -2);
  m0.rotation.y = Math.PI / 4; // faces (+1, 0, +1) -> sees MirrorB and camera at (0, 2, 2)
  m0.userData = {
    xr: {planarMirror: {resolution: 128, maxDistance: 20, maxBounces: 2, dirtyThreshold: 0.002}},
  };
  const m1 = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({roughness: 0.02, metalness: 1}));
  m1.name = 'MirrorB';
  m1.position.set(2, 2, -2);
  m1.rotation.y = -Math.PI / 4; // faces (-1, 0, +1) -> sees MirrorA and camera at (0, 2, 2)
  m1.userData = {
    xr: {planarMirror: {resolution: 128, maxDistance: 20, maxBounces: 2, dirtyThreshold: 0.002}},
  };
  scene.add(m0, m1);

  const mgr = new PlanarMirrorControllerCore(THREE as any);
  assert.strictEqual(mgr.collectFromScene(scene), 2);
  const renderedTargets: unknown[] = [];
  let activeRt: unknown = null;
  const fakeRenderer: any = {
    isWebGPURenderer: false,
    autoClear: true,
    getRenderTarget: () => activeRt,
    setRenderTarget: (rt: unknown) => {
      activeRt = rt;
    },
    clear: () => {},
    capabilities: {isWebGL2: true, maxRenderbufferSize: 2048, maxSamples: 4, getMaxAnisotropy: () => 4},
    extensions: {has: () => true},
    render: () => {
      renderedTargets.push(activeRt);
    },
  };
  const cam = new THREE.PerspectiveCamera(60, 1.5, 0.1, 100);
  cam.position.set(0, 2, 2);
  cam.lookAt(0, 2, -2);
  cam.updateMatrixWorld(true);

  // Full render: both mirrors + depth-2 sibling passes (> 2 passes).
  const activeFull = mgr.render(fakeRenderer, scene, cam, false, false);
  const recs = (mgr as any).mirrors as Array<{renderTarget: any; usingMirrorMat: boolean}>;
  const rt0 = recs[0]!.renderTarget;
  const rt1 = recs[1]!.renderTarget;
  const rt0Spec = `${rt0.width}x${rt0.height}x${rt0.samples}`;
  const rt1Spec = `${rt1.width}x${rt1.height}x${rt1.samples}`;
  check(
    activeFull === 2 && mgr.lastRenderedCount === 4,
    `PlanarMirror full render renders 2 primary + 2 depth-2 passes (got ${mgr.lastRenderedCount})`,
  );

  const throttleOpts: PlanarMirrorRenderOptions = {
    maxBouncesCap: 1,
    maxUpdatesPerFrame: 1,
    dirtyThresholdMin: 0.05,
  };
  // Small move (0.02 m < 0.05 m dirtyThresholdMin) -> 0 passes, both remain active.
  renderedTargets.length = 0;
  cam.position.set(0.02, 2, 2);
  cam.updateMatrixWorld(true);
  const actSmall = mgr.render(fakeRenderer, scene, cam, false, false, throttleOpts);
  check(
    actSmall === 2 && mgr.lastRenderedCount === 0,
    'PlanarMirror throttle dirtyThresholdMin=0.05 skips 0.02 m eye move while preserving activeCount=2',
  );

  // Large move (0.1 m) -> Frame A renders ONLY rt0 (no depth-2 bounce!); Frame B renders ONLY rt1 (round-robin!); Frame C renders ONLY rt0!
  const picks: string[] = [];
  for (let f = 1; f <= 3; f++) {
    renderedTargets.length = 0;
    cam.position.set(0.1 * f, 2, 2);
    cam.updateMatrixWorld(true);
    mgr.render(fakeRenderer, scene, cam, false, false, throttleOpts);
    assert.strictEqual(mgr.lastRenderedCount, 1, `throttled frame ${f} renders exactly 1 pass (maxBouncesCap=1, maxUpdatesPerFrame=1)`);
    assert.ok(recs[0]!.usingMirrorMat && recs[1]!.usingMirrorMat, 'skipped mirror keeps cached reflection material');
    picks.push(renderedTargets[0] === rt0 ? 'A' : renderedTargets[0] === rt1 ? 'B' : 'other');
  }
  check(
    picks.join(',') === 'A,B,A' &&
      recs[0]!.renderTarget === rt0 &&
      recs[1]!.renderTarget === rt1 &&
      `${rt0.width}x${rt0.height}x${rt0.samples}` === rt0Spec &&
      `${rt1.width}x${rt1.height}x${rt1.samples}` === rt1Spec,
    `PlanarMirror throttle round-robins [${picks.join(',')}] with 0 RT reallocation/resize`,
  );

  // Unthrottled settle with stationary camera re-renders depth-2 reflections automatically.
  mgr.render(fakeRenderer, scene, cam, false, false);
  check(
    mgr.lastRenderedCount === 4,
    `PlanarMirror unthrottled settle restores depth-2 passes without camera move (got ${mgr.lastRenderedCount})`,
  );
  mgr.dispose();
}

// ---- 4. webglScreenSpaceAO forceHalfRes honors half-res without changing compiled samples ----
{
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(50, 2, 0.1, 100);
  const viewer = {
    container: makeFakeContainer({
      'ambient-occlusion': 'gtao',
      'ambient-occlusion-quality': 'high',
    }),
    bounds: {radius: 2},
  };
  let curRt: unknown = null;
  let clearAlpha = 1;
  const clearColor = new THREE.Color();
  const fakeGLRenderer: any = {
    autoClear: true,
    shadowMap: {enabled: false},
    getRenderTarget: () => curRt,
    setRenderTarget: (rt: unknown) => {
      curRt = rt;
    },
    getClearColor: (out: THREE.Color) => out.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: () => {},
    setClearAlpha: (a: number) => {
      clearAlpha = a;
    },
    clear: () => {},
    render: () => {},
  };
  const ok1 = webglScreenSpaceAO.render({
    viewer,
    renderer: fakeGLRenderer,
    scene,
    camera: cam,
    width: 400,
    height: 200,
  });
  const st = getWebGLAOState(viewer)!;
  assert.ok(ok1 && st);
  const fullSpec = {w: st.width, h: st.height, s: st.samples, ds: st.denoiseSamples};
  let gtaoSampleUpdates = 0;
  let pdSampleUpdates = 0;
  const origUpdGtao = st.pass.updateGtaoMaterial.bind(st.pass);
  st.pass.updateGtaoMaterial = (params: any) => {
    if (params && 'samples' in params) gtaoSampleUpdates++;
    return origUpdGtao(params);
  };
  const origUpdPd = st.pass.updatePdMaterial.bind(st.pass);
  st.pass.updatePdMaterial = (params: any) => {
    if (params && 'samples' in params) pdSampleUpdates++;
    return origUpdPd(params);
  };
  webglScreenSpaceAO.render({
    viewer,
    renderer: fakeGLRenderer,
    scene,
    camera: cam,
    width: 400,
    height: 200,
    forceHalfRes: true,
  });
  const halfSpec = {w: st.width, h: st.height, s: st.samples, ds: st.denoiseSamples};
  webglScreenSpaceAO.render({
    viewer,
    renderer: fakeGLRenderer,
    scene,
    camera: cam,
    width: 400,
    height: 200,
    resolutionScale: 0.25,
    intensityScale: 0.5,
  });
  const quarterSpec = {
    w: st.width,
    h: st.height,
    s: st.samples,
    ds: st.denoiseSamples,
    intensity: st.blend.uniforms['intensity'].value,
  };
  webglScreenSpaceAO.render({
    viewer,
    renderer: fakeGLRenderer,
    scene,
    camera: cam,
    width: 400,
    height: 200,
    forceHalfRes: false,
  });
  check(
    fullSpec.w === 400 &&
      fullSpec.h === 200 &&
      fullSpec.s === 16 &&
      halfSpec.w === 200 &&
      halfSpec.h === 100 &&
      halfSpec.s === 16 &&
      halfSpec.ds === 16 &&
      quarterSpec.w === 100 &&
      quarterSpec.h === 50 &&
      quarterSpec.s === 16 &&
      quarterSpec.ds === 16 &&
      approx(quarterSpec.intensity, 0.5) &&
      st.width === 400 &&
      st.height === 200 &&
      gtaoSampleUpdates === 0 &&
      pdSampleUpdates === 0,
    'webglScreenSpaceAO resolutionScale toggles 400x200 <-> 200x100 <-> 100x50 and intensityScale with 0 sample-count recompiles (samples stays 16)',
  );
  // Verify ThreeJsView.setAdaptiveQualityEnabled(false) and ThreeLiveElement quality-change forwarding.
  const qcElEvents: QualityChangeDetail[] = [];
  const fakeEl = Object.create(ThreeLiveElement.prototype);
  fakeEl.fireEvent = (type: string, detail: QualityChangeDetail) => {
    if (type === 'quality-change') qcElEvents.push(detail);
  };
  const vDis = new ThreeJsView(makeFakeContainer({}), makeFakeCanvas(), {
    maxDpr: 2,
    onQualityChange: (d) => fakeEl.fireEvent('quality-change', d),
    backendFactory: (canvas) => ({
      renderer: createHeadlessFallbackRenderer(canvas, null),
      ready: Promise.resolve(),
      backendType: 'webgl2',
    }),
  } as any);
  for (let i = 0; i < 4; i++) vDis.recordRenderDurationForDpr(35, true, {hasThrottleable: true, hasSkippable: true});
  assert.strictEqual(vDis.isAdaptiveQualityEnabled(), true);
  assert.strictEqual(vDis.getPerfStats().qualityTier, 1);
  vDis.setAdaptiveQualityEnabled(false);
  check(
    vDis.isAdaptiveQualityEnabled() === false &&
      vDis.getPerfStats().qualityTier === 0 &&
      qcElEvents.length === 2 &&
      qcElEvents[1]!.reason === 'disabled',
    'ThreeJsView.setAdaptiveQualityEnabled(false) restores Tier 0 and emits quality-change(reason="disabled")',
  );
  vDis.dispose();
  webglScreenSpaceAO.dispose?.(viewer);
}

console.log(`=== F5c adaptive quality tests: ${passed} passed, 0 failed ===`);
