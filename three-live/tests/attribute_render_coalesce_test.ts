/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Regression test for `<three-live>` attribute render coalescing (R4):
 * synchronous bursts of `attributeChangedCallback` mutations update viewer state
 * immediately and coalesce redraws onto a single demand-driven frame via
 * `requestRender()`, rather than firing N back-to-back synchronous `render()`
 * passes. Explicit `view.render()`, `updateFraming()`, and capture APIs stay
 * synchronous.
 */

import {ThreeLiveElement} from '../src/three-live-element';
import {ThreeJsView} from '../src/three-js-view';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`FAIL: ${msg}`);
  }
}

function makeMockElement(): any {
  const el = new ThreeLiveElement() as any;
  const attrs = new Map<string, string>();
  el.hasAttribute = (k: string) => attrs.has(k);
  el.getAttribute = (k: string) => (attrs.has(k) ? attrs.get(k)! : null);
  el.setAttribute = (k: string, v: string) => {
    const prev = attrs.has(k) ? attrs.get(k)! : null;
    const next = String(v);
    attrs.set(k, next);
    el.attributeChangedCallback(k, prev, next);
  };
  el.removeAttribute = (k: string) => {
    if (!attrs.has(k)) return;
    const prev = attrs.get(k)!;
    attrs.delete(k);
    el.attributeChangedCallback(k, prev, null);
  };
  return el;
}

console.log('=== Starting Attribute Render Coalescing Tests ===');

// 1. Synchronous multi-attribute burst updates viewer state immediately and
//    calls requestRender() with 0 synchronous render() calls.
{
  const el = makeMockElement();
  let syncRenders = 0;
  let requestRenders = 0;
  let scheduledFrames = 0;
  let pendingFrame: (() => void) | null = null;

  const state: Record<string, unknown> = {
    selectedMeshes: [] as string[],
    exposure: null,
    adaptiveCfg: null,
    maxDpr: null,
    textureAnisotropy: null,
    timeOfDay: null,
    mood: null,
    sunAzimuth: null,
    daylightLamps: null,
    skyPatches: [] as Array<Record<string, unknown>>,
    fog: null,
    shadowMaps: undefined as unknown,
    cutawayEnabled: true,
  };

  el.viewer = {
    setSelectedMeshes(names: readonly string[]) {
      state.selectedMeshes = [...names];
    },
    setExposure(val: number | 'auto') {
      state.exposure = val;
    },
    setAdaptiveExposureConfig(cfg: unknown) {
      state.adaptiveCfg = cfg;
    },
    setMaxDpr(val: number | null) {
      state.maxDpr = val;
    },
    setTextureAnisotropy(val: number | null) {
      state.textureAnisotropy = val;
    },
    setTimeOfDay(val: string | null) {
      state.timeOfDay = val;
    },
    setMood(val: string | null) {
      state.mood = val;
    },
    setSunAzimuth(val: number) {
      state.sunAzimuth = val;
    },
    setDaylightLamps(val: string) {
      state.daylightLamps = val;
    },
    setSkyConfig(patch: Record<string, unknown>) {
      (state.skyPatches as Array<Record<string, unknown>>).push(patch);
    },
    setFog(val: string | null) {
      state.fog = val;
    },
    resize() {},
    get shadowMaps() {
      return state.shadowMaps;
    },
    set shadowMaps(v: unknown) {
      state.shadowMaps = v;
    },
    get cutawayEnabled() {
      return state.cutawayEnabled;
    },
    set cutawayEnabled(v: boolean) {
      state.cutawayEnabled = v;
    },
    requestRender() {
      requestRenders++;
      if (!pendingFrame) {
        scheduledFrames++;
        pendingFrame = () => {
          pendingFrame = null;
          this.render();
        };
      }
    },
    render() {
      syncRenders++;
    },
  };

  // Mutate 16 distinct attributes synchronously in one tick.
  el.setAttribute('time-of-day', '16.5');
  el.setAttribute('solar-date', '2026-06-21');
  el.setAttribute('solar-latitude', '37.8');
  el.setAttribute('solar-longitude', '-122.27');
  el.setAttribute('solar-tz', '-7');
  el.setAttribute('fog', 'exp2');
  el.setAttribute('exposure', '1.25');
  el.setAttribute('exposure-min', '0.5');
  el.setAttribute('max-dpr', '1.5');
  el.setAttribute('texture-anisotropy', '8');
  el.setAttribute('mood', 'golden-hour');
  el.setAttribute('sun-azimuth', '210');
  el.setAttribute('daylight-lamps', 'on');
  el.setAttribute('selected-meshes', '["Roof","Door"]');
  el.setAttribute('bloom', '0.8');
  el.setAttribute('shadow-maps', 'pcf');
  el.setAttribute('section-plane', 'y 1.2');
  el.setAttribute('cutaway', 'off');
  el.setAttribute('renderer', 'webgl2');

  // All state mutations applied synchronously.
  assert(state.timeOfDay === '16.5', 'time-of-day updated synchronously');
  assert(state.fog === 'exp2', 'fog updated synchronously');
  assert(state.exposure === 1.25, 'exposure updated synchronously');
  assert(state.maxDpr === 1.5, 'max-dpr updated synchronously');
  assert(state.textureAnisotropy === 8, 'texture-anisotropy updated synchronously');
  assert(state.mood === 'golden-hour', 'mood updated synchronously');
  assert(state.sunAzimuth === 210, 'sun-azimuth updated synchronously');
  assert(state.daylightLamps === 'on', 'daylight-lamps updated synchronously');
  assert(
    (state.selectedMeshes as string[]).join(',') === 'Roof,Door',
    'selected-meshes updated synchronously',
  );
  assert(state.shadowMaps === 'pcf', 'shadow-maps updated synchronously');
  assert(state.cutawayEnabled === false, 'cutaway updated synchronously');
  assert(
    (state.skyPatches as Array<Record<string, unknown>>).length === 4,
    'solar-* sky config patches forwarded synchronously',
  );

  // Zero synchronous renders during the attribute burst; coalesced into 1 scheduled frame.
  assert(
    syncRenders === 0,
    `expected 0 synchronous render() calls across 19 attribute mutations, got ${syncRenders}`,
  );
  assert(
    requestRenders === 19,
    `expected 19 requestRender() calls, got ${requestRenders}`,
  );
  assert(
    scheduledFrames === 1 && pendingFrame !== null,
    `expected 1 coalesced frame scheduled, got ${scheduledFrames}`,
  );

  // Flushing the single RAF tick performs exactly 1 render.
  pendingFrame!();
  assert(syncRenders === 1, `expected 1 render on RAF flush, got ${syncRenders}`);

  // Explicit viewer.render() remains synchronous.
  el.viewer.render();
  assert(syncRenders === 2, 'explicit viewer.render() remains synchronous');

  // Explicit capture (`toDataURL`) still renders synchronously before reading canvas.
  el.canvas = {toDataURL: () => 'data:image/png;base64,AA=='};
  const dataUrl = el.toDataURL();
  assert(
    dataUrl === 'data:image/png;base64,AA==' && syncRenders === 3,
    'toDataURL() still renders synchronously before capture',
  );
}

// 2. Real ThreeJsView.prototype.requestRender coalesces multiple calls into one RAF.
{
  const origRaf = (globalThis as any).requestAnimationFrame;
  const rafQueue: Array<() => void> = [];
  (globalThis as any).requestAnimationFrame = (cb: () => void) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  try {
    const fakeView = Object.create(ThreeJsView.prototype) as any;
    fakeView.destroyed = false;
    fakeView.running = true;
    fakeView.paused = false;
    fakeView.cancelPendingCompile = false;
    fakeView.inRafTick = false;
    fakeView.rafId = null;
    fakeView.renderDirty = false;
    fakeView.scheduleNextRaf = function () {
      this.rafId = (globalThis as any).requestAnimationFrame(() => {
        this.rafId = null;
        this.renderDirty = false;
        this.render();
      });
    };
    let renderCalls = 0;
    fakeView.render = () => {
      renderCalls++;
    };
    fakeView.setFog = function () {
      this.requestRender();
    };
    fakeView.setTimeOfDay = function () {
      this.requestRender();
    };
    fakeView.setSkyConfig = function () {
      this.requestRender();
    };

    const el = makeMockElement();
    el.viewer = fakeView;
    el.setAttribute('time-of-day', '12');
    el.setAttribute('solar-date', '2026-06-21');
    el.setAttribute('solar-latitude', '37.8');
    el.setAttribute('fog', 'exp2');
    el.setAttribute('cutaway', 'off');
    el.setAttribute('section-plane', 'y 1.5');

    assert(fakeView.renderDirty === true, 'ThreeJsView marked renderDirty');
    assert(renderCalls === 0, `expected 0 sync renders on ThreeJsView, got ${renderCalls}`);
    assert(
      rafQueue.length === 1,
      `expected exactly 1 RAF scheduled across 6 attribute changes, got ${rafQueue.length}`,
    );

    rafQueue.shift()!();
    assert(renderCalls === 1, `expected 1 render when RAF fires, got ${renderCalls}`);
    assert(fakeView.renderDirty === false, 'renderDirty cleared after RAF render');
  } finally {
    if (origRaf === undefined) delete (globalThis as any).requestAnimationFrame;
    else (globalThis as any).requestAnimationFrame = origRaf;
  }
}

// 3. Custom WebSceneRenderer omitting optional requestRender() falls back cleanly to render().
{
  const el = makeMockElement();
  let fallbackRenders = 0;
  let lastExposure: unknown = null;
  let lastCutaway = true;
  el.viewer = {
    setExposure(val: number | 'auto') {
      lastExposure = val;
    },
    get cutawayEnabled() {
      return lastCutaway;
    },
    set cutawayEnabled(v: boolean) {
      lastCutaway = v;
    },
    render() {
      fallbackRenders++;
    },
  };

  el.setAttribute('exposure', '1.4');
  el.setAttribute('section-plane', 'y 1.0');
  el.setAttribute('cutaway', 'off');
  assert(
    lastExposure === 1.4 && lastCutaway === false && fallbackRenders === 3,
    `custom WebSceneRenderer without requestRender should fall back to render() (got ${fallbackRenders})`,
  );
}

console.log(
  '   [PASS] Attribute render coalescing verified (mock + real ThreeJsView RAF + custom renderer fallback)',
);
