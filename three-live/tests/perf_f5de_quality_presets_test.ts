/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit and integration tests for PR 3 (F5d & F5e):
 *  - Pure declarative `quality="auto|low|medium|high|ultra"` preset table & parsers
 *    (`parseQualityPreset`, `resolveQualityPresetConfig`, `parseMaxActiveLocalLights`,
 *    `clampMaxActiveLocalLights`, `splitLocalLightBudget`).
 *  - `ThreeJsView` & `ThreeLiveElement` preset switching, explicit attribute override
 *    precedence & removal fallback, `shadowMapSize` cap, `textureAnisotropy`, AO & bloom
 *    suppression/override, WebGL2 `transmissionResolutionScale` (+ capture override),
 *    `quality-change` (`reason: 'preset-change'`), and `getPerfStats().qualityPreset`.
 *  - Pure `selectActiveLocalLights` & `extractFrustumPlanes` (<= 1e-3 intensity cull,
 *    frustum sphere culling, unbounded lights, 1.25x sticky hysteresis, ascending id tie-break).
 *  - `LocalLightPool` zero-recompile 42-light multi-room interior simulation (30 PointLight + 12 SpotLight,
 *    0.001 daytime lights, __tlAuthoredCastShadow, SpotLight with .map, hidden parent group,
 *    originally invisible light) verifying byte-identical visible `light.id` lists across 20
 *    camera orbits/teleports, live uniform forwarding, `getPerfStats().activeLights`, and
 *    clean restoration on `setCap(null)` / `dispose()` plus small-scene inactivity.
 *  - `PlanarMirrorController` preset `resolutionScale` / `maxSamples` RT resize (incl. 0 MSAA
 *    on `low` and 0 realloc when unchanged) and 5-ray opaque-wall `occlusionCheck` (skips
 *    behind opaque wall, renders when unblocked or behind transparent/transmissive glass).
 */

import * as assert from 'assert';
import * as THREE from 'three';
import {
  clampMaxActiveLocalLights,
  DEFAULT_QUALITY_PRESET,
  installAdaptiveQuality,
  parseMaxActiveLocalLights,
  parseQualityPreset,
  resolveQualityPresetConfig,
  type QualityChangeDetail,
} from '../src/adaptive-quality';
import {resolveScreenSpaceAOConfig} from '../src/ao-config';
import {
  extractFrustumPlanes,
  LOCAL_LIGHT_HYSTERESIS_FACTOR,
  installLocalLightPool,
  LOCAL_LIGHT_MIN_INTENSITY,
  LocalLightPool,
  selectActiveLocalLights,
  splitLocalLightBudget,
} from '../src/local-light-pool';
import {PlanarMirrorController} from '../src/planar-mirror';
import {resolveViewerBloom} from '../src/postprocessing-core';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {createHeadlessFallbackRenderer} from '../src/three-renderer-backend';

// `max-active-local-lights` pooling ships with `three-live/lighting` (and the
// full bundles); the lean viewer core reaches it through the registry host.
installLocalLightPool();
installAdaptiveQuality();

let passed = 0;
function check(cond: boolean, msg: string): void {
  assert.ok(cond, msg);
  passed++;
  console.log(`  PASS: ${msg}`);
}

function makeFakeContainer(initial: Record<string, string> = {}) {
  const attrs = new Map<string, string>(Object.entries(initial));
  const el: any = {
    style: {},
    clientWidth: 640,
    clientHeight: 360,
    getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
    setAttribute: (k: string, v: string) => {
      attrs.set(k, String(v));
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
    hasAttribute: (k: string) => attrs.has(k),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    prepend: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 360}),
    _attrs: attrs,
  };
  return el;
}

function makeFakeCanvas(): HTMLCanvasElement {
  return {
    width: 640,
    height: 360,
    clientWidth: 640,
    clientHeight: 360,
    style: {},
    getContext: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 360}),
  } as unknown as HTMLCanvasElement;
}

function makeView(
  attrs: Record<string, string> = {},
  opts: Record<string, unknown> = {},
) {
  const container = makeFakeContainer(attrs);
  const events: QualityChangeDetail[] = [];
  let fakeRenderer: any;
  const view = new ThreeJsView(container, makeFakeCanvas(), {
    ...opts,
    onQualityChange: (d: QualityChangeDetail) => events.push(d),
    backendFactory: (canvas: HTMLCanvasElement) => {
      fakeRenderer = createHeadlessFallbackRenderer(canvas, null);
      fakeRenderer.transmissionResolutionScale = 1.0;
      fakeRenderer.capabilities = {
        ...fakeRenderer.capabilities,
        maxTextureSize: 4096,
        getMaxAnisotropy: () => 16,
      };
      return {
        renderer: fakeRenderer,
        ready: Promise.resolve(),
        backendType: 'webgl2' as const,
      };
    },
  } as any);
  return {view, container, events, renderer: fakeRenderer};
}

function visibleLightIds(scene: THREE.Object3D): number[] {
  const ids: number[] = [];
  scene.traverseVisible((o) => {
    if ((o as any).isLight) ids.push(o.id);
  });
  return ids;
}

function makeMockWebGL2MirrorRenderer() {
  let curRt: unknown = null;
  let renderCalls = 0;
  const renderer: any = {
    capabilities: {
      isWebGL2: true,
      maxRenderbufferSize: 2048,
      maxSamples: 8,
      getMaxAnisotropy: () => 16,
    },
    extensions: {has: () => true},
    shadowMap: {enabled: false, autoUpdate: false, needsUpdate: false},
    autoClear: true,
    getRenderTarget: () => curRt,
    setRenderTarget: (rt: unknown) => {
      curRt = rt;
    },
    clear: () => {},
    render: () => {
      renderCalls++;
    },
    getRenderCalls: () => renderCalls,
  };
  return renderer;
}

console.log('=== F5d/F5e quality presets & zero-recompile local-light pool tests ===');

// ---- 1. Pure preset table & parsers ----
{
  assert.strictEqual(DEFAULT_QUALITY_PRESET, 'auto');
  assert.strictEqual(parseQualityPreset('  LOW '), 'low');
  assert.strictEqual(parseQualityPreset('Medium'), 'medium');
  assert.strictEqual(parseQualityPreset('HIGH'), 'high');
  assert.strictEqual(parseQualityPreset('ultra'), 'ultra');
  assert.strictEqual(parseQualityPreset('auto'), 'auto');
  assert.strictEqual(parseQualityPreset('invalid'), 'auto');
  assert.strictEqual(parseQualityPreset(null), 'auto');
  assert.strictEqual(parseQualityPreset(undefined), 'auto');

  assert.deepStrictEqual(resolveQualityPresetConfig('auto'), {
    preset: 'auto',
    adaptive: true,
    maxDpr: null,
    shadowMapSize: null,
    aoQuality: null,
    bloom: null,
    mirrorResolutionScale: 1.0,
    mirrorMaxSamples: null,
    mirrorMaxBounces: null,
    textureAnisotropy: null,
    maxActiveLocalLights: 16,
    maxLocalShadowLights: null,
    transmissionScale: 1.0,
  });
  assert.deepStrictEqual(resolveQualityPresetConfig('low'), {
    preset: 'low',
    adaptive: false,
    maxDpr: 1.0,
    shadowMapSize: 1024,
    aoQuality: 'off',
    bloom: false,
    mirrorResolutionScale: 0.5,
    mirrorMaxSamples: 0,
    mirrorMaxBounces: 1,
    textureAnisotropy: 2,
    maxActiveLocalLights: 8,
    maxLocalShadowLights: 1,
    transmissionScale: 0.5,
  });
  assert.deepStrictEqual(resolveQualityPresetConfig('medium'), {
    preset: 'medium',
    adaptive: true,
    maxDpr: 1.5,
    shadowMapSize: 2048,
    aoQuality: 'low',
    bloom: true,
    mirrorResolutionScale: 0.75,
    mirrorMaxSamples: 2,
    mirrorMaxBounces: 1,
    textureAnisotropy: 4,
    maxActiveLocalLights: 16,
    maxLocalShadowLights: 2,
    transmissionScale: 0.75,
  });
  assert.deepStrictEqual(resolveQualityPresetConfig('high'), {
    preset: 'high',
    adaptive: false,
    maxDpr: 2.0,
    shadowMapSize: 2048,
    aoQuality: 'medium',
    bloom: true,
    mirrorResolutionScale: 1.0,
    mirrorMaxSamples: 4,
    mirrorMaxBounces: 2,
    textureAnisotropy: 8,
    maxActiveLocalLights: 24,
    maxLocalShadowLights: 4,
    transmissionScale: 1.0,
  });
  assert.deepStrictEqual(resolveQualityPresetConfig('ultra'), {
    preset: 'ultra',
    adaptive: false,
    maxDpr: null,
    shadowMapSize: 4096,
    aoQuality: 'high',
    bloom: true,
    mirrorResolutionScale: 1.0,
    mirrorMaxSamples: 4,
    mirrorMaxBounces: 2,
    textureAnisotropy: 8,
    maxActiveLocalLights: null,
    maxLocalShadowLights: 8,
    transmissionScale: 1.0,
  });
  check(true, 'All 5 declarative quality presets match exact cross-platform table');

  assert.strictEqual(parseMaxActiveLocalLights(null), undefined);
  assert.strictEqual(parseMaxActiveLocalLights(''), undefined);
  assert.strictEqual(parseMaxActiveLocalLights('auto'), undefined);
  assert.strictEqual(parseMaxActiveLocalLights('bogus'), undefined);
  for (const tok of ['unlimited', 'none', 'all', 'inf', 'infinity', '-1', ' UNLIMITED ']) {
    assert.strictEqual(parseMaxActiveLocalLights(tok), null, `token ${tok}`);
  }
  assert.strictEqual(parseMaxActiveLocalLights('-5'), null);
  assert.strictEqual(parseMaxActiveLocalLights('-0.5'), null);
  assert.strictEqual(parseMaxActiveLocalLights('0'), 0);
  assert.strictEqual(parseMaxActiveLocalLights('12.4'), 12);
  assert.strictEqual(parseMaxActiveLocalLights('999'), 128);
  assert.strictEqual(clampMaxActiveLocalLights(null), null);
  assert.strictEqual(clampMaxActiveLocalLights(Infinity), null);
  assert.strictEqual(clampMaxActiveLocalLights(-3), null);
  assert.strictEqual(clampMaxActiveLocalLights(NaN), 16);
  assert.strictEqual(clampMaxActiveLocalLights(undefined), 16);
  assert.strictEqual(clampMaxActiveLocalLights(0), 0);
  assert.strictEqual(clampMaxActiveLocalLights(200), 128);

  assert.deepStrictEqual(splitLocalLightBudget(30, 12, 16), {pointSlots: 11, spotSlots: 5});
  assert.deepStrictEqual(splitLocalLightBudget(100, 1, 16), {pointSlots: 15, spotSlots: 1});
  assert.deepStrictEqual(splitLocalLightBudget(1, 100, 16), {pointSlots: 1, spotSlots: 15});
  assert.deepStrictEqual(splitLocalLightBudget(5, 5, 1), {pointSlots: 1, spotSlots: 0});
  assert.deepStrictEqual(splitLocalLightBudget(3, 7, 1), {pointSlots: 0, spotSlots: 1});
  assert.deepStrictEqual(splitLocalLightBudget(4, 3, 16), {pointSlots: 4, spotSlots: 3});
  assert.deepStrictEqual(splitLocalLightBudget(10, 0, 6), {pointSlots: 6, spotSlots: 0});
  assert.deepStrictEqual(splitLocalLightBudget(0, 10, 6), {pointSlots: 0, spotSlots: 6});
  assert.deepStrictEqual(splitLocalLightBudget(10, 10, 0), {pointSlots: 0, spotSlots: 0});
  check(true, 'parseMaxActiveLocalLights, clampMaxActiveLocalLights & splitLocalLightBudget cover all edge cases');
}

// ---- 2. AO & Bloom preset precedence ----
{
  const aoHost = makeFakeContainer({'ambient-occlusion': 'gtao'});
  const aoLow = resolveScreenSpaceAOConfig(aoHost, 4, {presetQuality: 'off'});
  assert.strictEqual(aoLow.enabled, false);
  const aoMed = resolveScreenSpaceAOConfig(aoHost, 4, {presetQuality: 'low'});
  assert.strictEqual(aoMed.enabled, true);
  assert.strictEqual(aoMed.quality, 'low');
  assert.strictEqual(aoMed.samples, 8);
  assert.strictEqual(aoMed.halfRes, true);
  const aoUltra = resolveScreenSpaceAOConfig(aoHost, 4, {presetQuality: 'high'});
  assert.strictEqual(aoUltra.enabled, true);
  assert.strictEqual(aoUltra.quality, 'high');
  assert.strictEqual(aoUltra.samples, 16);
  assert.strictEqual(aoUltra.halfRes, false);

  // Explicit ambient-occlusion-quality wins over preset 'off' and 'low'.
  const aoExplicit = makeFakeContainer({
    'ambient-occlusion': 'gtao',
    'ambient-occlusion-quality': 'medium',
  });
  const aoExpRes = resolveScreenSpaceAOConfig(aoExplicit, 4, {presetQuality: 'off'});
  assert.strictEqual(aoExpRes.enabled, true);
  assert.strictEqual(aoExpRes.quality, 'medium');

  // Preset NEVER turns AO on when ambient-occlusion is 'off' or absent.
  assert.strictEqual(
    resolveScreenSpaceAOConfig(makeFakeContainer({'ambient-occlusion': 'off'}), 4, {presetQuality: 'high'}).enabled,
    false,
  );
  assert.strictEqual(
    resolveScreenSpaceAOConfig(makeFakeContainer({}), 4, {presetQuality: 'high'}).enabled,
    false,
  );
  check(true, 'resolveScreenSpaceAOConfig honors presetQuality while preserving explicit attr & opt-in off');

  // Bloom: low preset disables scene/mesh/mood bloom unless explicit host `bloom` attr is set.
  const lowPresetGetter = () => resolveQualityPresetConfig('low');
  const highPresetGetter = () => resolveQualityPresetConfig('high');
  const sceneBloomViewer = {
    container: makeFakeContainer({}),
    gltf: {scene: 0, scenes: [{extras: {xr: {bloom: {strength: 0.6}}}}]},
    moodBloomOverride: {enabled: true, strength: 0.8},
    meshes: [{visible: true, userData: {xr: {bloom: {strength: 0.5}}}}],
    getQualityPresetConfig: lowPresetGetter,
  };
  assert.strictEqual(resolveViewerBloom(sceneBloomViewer), null);
  assert.ok(resolveViewerBloom({...sceneBloomViewer, getQualityPresetConfig: highPresetGetter}) !== null);
  const explicitBloomViewer = {
    ...sceneBloomViewer,
    container: makeFakeContainer({bloom: '0.45'}),
    moodBloomOverride: undefined,
  };
  const bloomRes = resolveViewerBloom(explicitBloomViewer);
  assert.ok(bloomRes && Math.abs(bloomRes.strength - 0.45) < 1e-6);
  check(true, 'resolveViewerBloom suppresses scene/mood/mesh bloom on low preset while explicit host bloom wins');
}

// ---- 3. ThreeJsView + ThreeLiveElement preset switching & override fallback ----
{
  const {view, events, renderer} = makeView();
  // Simulate large architectural scene (radius > 8 m -> auto shadowMapSize = 2048).
  view.bounds.radius = 20;
  // Sync studioKeyLight to 2048 baseline first.
  (view as any).reapplyShadowMapSizes(false);
  const invBefore = view.getShadowInvalidationCount();
  assert.strictEqual(view.getQualityPreset(), 'auto');
  assert.strictEqual(view.getPerfStats().qualityPreset, 'auto');
  assert.strictEqual(view.isAdaptiveQualityEnabled(), true);
  assert.strictEqual(view.getMaxDpr(), 2);
  assert.strictEqual(view.getShadowMapSize(), 2048);
  assert.strictEqual(view.getTextureAnisotropy(), 8);
  assert.strictEqual(view.getMaxLocalShadowLights(), 4);
  assert.strictEqual(view.getMaxActiveLocalLights(), 16);

  // Switch auto -> low.
  view.setQualityPreset('low');
  assert.strictEqual(view.getQualityPreset(), 'low');
  assert.strictEqual(view.getPerfStats().qualityPreset, 'low');
  assert.strictEqual(view.isAdaptiveQualityEnabled(), false);
  assert.strictEqual(view.getMaxDpr(), 1.0);
  assert.strictEqual(view.getShadowMapSize(), 1024);
  assert.strictEqual(view.getShadowInvalidationCount(), invBefore + 1);
  assert.strictEqual(view.getTextureAnisotropy(), 2);
  assert.strictEqual(view.getMaxLocalShadowLights(), 1);
  assert.strictEqual(view.getMaxActiveLocalLights(), 8);
  assert.strictEqual(renderer.transmissionResolutionScale, 0.5);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0]!.preset, 'low');
  assert.strictEqual(events[0]!.reason, 'preset-change');

  // Re-setting same preset is a no-op (no duplicate event).
  view.setQualityPreset('LOW');
  assert.strictEqual(events.length, 1);

  // beginCapture forces WebGL2 transmissionResolutionScale to 1.0, then restores preset 0.5.
  const restore = view.beginCapture();
  assert.ok(restore);
  assert.strictEqual(renderer.transmissionResolutionScale, 1.0);
  restore!();
  assert.strictEqual(renderer.transmissionResolutionScale, 0.5);

  // Switch low -> medium -> high -> ultra.
  view.setQualityPreset('medium');
  assert.strictEqual(view.isAdaptiveQualityEnabled(), true);
  assert.strictEqual(view.getMaxDpr(), 1.5);
  assert.strictEqual(view.getShadowMapSize(), 2048);
  assert.strictEqual(view.getTextureAnisotropy(), 4);
  assert.strictEqual(view.getMaxLocalShadowLights(), 2);
  assert.strictEqual(view.getMaxActiveLocalLights(), 16);
  assert.strictEqual(renderer.transmissionResolutionScale, 0.75);

  // Switching medium -> high does NOT invalidate shadow maps since 2048 == 2048.
  const invMed = view.getShadowInvalidationCount();
  view.setQualityPreset('high');
  assert.strictEqual(view.getShadowInvalidationCount(), invMed);
  assert.strictEqual(view.isAdaptiveQualityEnabled(), false);
  assert.strictEqual(view.getMaxDpr(), 2.0);
  assert.strictEqual(view.getMaxActiveLocalLights(), 24);
  assert.strictEqual(view.getMaxLocalShadowLights(), 4);
  assert.strictEqual(renderer.transmissionResolutionScale, 1.0);
  assert.strictEqual((view as any).resolveShadowMapSize(4096), 2048);

  view.setQualityPreset('ultra');
  assert.strictEqual(view.getMaxDpr(), 2);
  assert.strictEqual((view as any).resolveShadowMapSize(4096), 4096);
  assert.strictEqual(view.getShadowMapSize(), 2048); // preserves auto/authored 2048
  assert.strictEqual(view.getMaxActiveLocalLights(), null);
  assert.strictEqual(view.getMaxLocalShadowLights(), 8);

  // Explicit overrides survive preset change and fall back when cleared with null/undefined.
  view.setMaxDpr(2.5);
  view.setShadowMapSize(2048);
  view.setTextureAnisotropy(16);
  view.setMaxLocalShadowLights(6);
  view.setMaxActiveLocalLights(12);
  view.setQualityPreset('low');
  assert.strictEqual(view.getMaxDpr(), 2.5);
  assert.strictEqual(view.getShadowMapSize(), 2048);
  assert.strictEqual(view.getTextureAnisotropy(), 16);
  assert.strictEqual(view.getMaxLocalShadowLights(), 6);
  assert.strictEqual(view.getMaxActiveLocalLights(), 12);

  view.setMaxDpr(null);
  view.setShadowMapSize(null);
  view.setTextureAnisotropy(null);
  view.setMaxLocalShadowLights(null);
  view.setMaxActiveLocalLights(undefined);
  assert.strictEqual(view.getMaxDpr(), 1.0);
  assert.strictEqual(view.getShadowMapSize(), 1024);
  assert.strictEqual(view.getTextureAnisotropy(), 2);
  assert.strictEqual(view.getMaxLocalShadowLights(), 1);
  assert.strictEqual(view.getMaxActiveLocalLights(), 8);

  // Verify ThreeLiveElement observes 'quality' & 'max-active-local-lights' and forwards attribute removal.
  const obs = ThreeLiveElement.observedAttributes;
  assert.ok(obs.includes('quality') && obs.includes('max-active-local-lights'));
  const elAttrs = new Map<string, string>();
  const fakeEl: any = Object.create(ThreeLiveElement.prototype);
  fakeEl.viewer = view;
  fakeEl.getAttr = (k: string) => (elAttrs.has(k) ? elAttrs.get(k)! : null);
  fakeEl.setAttr = (k: string, v: string | null) => {
    const old = elAttrs.get(k) ?? null;
    if (v === null) elAttrs.delete(k);
    else elAttrs.set(k, String(v));
    ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, k, old, v);
  };
  fakeEl.getFloatAttr = (k: string, fb: number) => {
    const raw = elAttrs.get(k);
    const n = raw != null ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : fb;
  };
  fakeEl.quality = 'medium';
  assert.strictEqual(fakeEl.quality, 'medium');
  assert.strictEqual(view.getQualityPreset(), 'medium');
  assert.strictEqual(fakeEl.maxActiveLocalLights, 16);
  fakeEl.setAttr('max-dpr', '3');
  assert.strictEqual(view.getMaxDpr(), 3);
  fakeEl.setAttr('max-dpr', null);
  assert.strictEqual(view.getMaxDpr(), 1.5);
  fakeEl.setAttr('max-active-local-lights', 'unlimited');
  assert.strictEqual(fakeEl.maxActiveLocalLights, null);
  assert.strictEqual(view.getMaxActiveLocalLights(), null);
  fakeEl.setAttr('max-active-local-lights', null);
  assert.strictEqual(view.getMaxActiveLocalLights(), 16);
  fakeEl.setAttr('max-local-shadow-lights', '5');
  assert.strictEqual(view.getMaxLocalShadowLights(), 5);
  fakeEl.setAttr('max-local-shadow-lights', null);
  assert.strictEqual(view.getMaxLocalShadowLights(), 2);

  view.dispose();
  check(true, 'ThreeJsView & ThreeLiveElement preset switching, explicit override precedence, removal fallback & quality-change events');
}

// ---- 4. Pure selectActiveLocalLights & extractFrustumPlanes ----
{
  const cam = new THREE.PerspectiveCamera(60, 1, 0.5, 40);
  cam.position.set(0, 0, 0);
  cam.lookAt(0, 0, -10);
  cam.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const planesTuple = extractFrustumPlanes(vp.elements)!;
  const planesFlat = new Float64Array(24);
  assert.ok(planesTuple && planesTuple.length === 6);
  assert.strictEqual(extractFrustumPlanes(vp.elements, planesFlat), planesFlat);

  const cands = [
    {id: 1, position: [0, 0, -2] as const, intensity: LOCAL_LIGHT_MIN_INTENSITY, range: 5, isCurrentlyActive: false}, // <= 1e-3 dropped
    {id: 2, position: [0, 0, -2] as const, intensity: 0, range: 5, isCurrentlyActive: false}, // 0 dropped
    {id: 3, position: [0, 0, 10] as const, intensity: 500, range: 4, isCurrentlyActive: false}, // behind near plane beyond range -> dropped
    {id: 4, position: [0, 0, 3] as const, intensity: 20, range: 4, isCurrentlyActive: false}, // behind near (0.5) by 3.5 <= range 4 -> intersecting, kept!
    {id: 5, position: [0, 0, 20] as const, intensity: 10, range: 0, isCurrentlyActive: false}, // unbounded -> kept!
    {id: 6, position: [0, 0, -3] as const, intensity: 10, range: 5, isCurrentlyActive: true}, // base=1.0 * 1.25 = 1.25
    {id: 7, position: [0, 0, -3] as const, intensity: 11, range: 5, isCurrentlyActive: false}, // base=1.1 -> loses to sticky 6
    {id: 10, position: [0, 0, -4] as const, intensity: 17, range: 5, isCurrentlyActive: false}, // base=1.0 tie
    {id: 8, position: [0, 0, -4] as const, intensity: 17, range: 5, isCurrentlyActive: false}, // base=1.0 tie -> id 8 before 10
    {id: 9, position: [NaN, 0, -2] as const, intensity: 100, range: 0, isCurrentlyActive: false}, // non-finite pos dropped
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(cands, [0, 0, 0], 5, planesTuple, LOCAL_LIGHT_HYSTERESIS_FACTOR),
    [4, 6, 7, 8, 10], // id 4: 20/10=2.0, id 6: 1.25, id 7: 1.1, id 8: 1.0, id 10: 1.0
  );
  assert.deepStrictEqual(
    selectActiveLocalLights(cands, [0, 0, 0], 10, planesFlat, LOCAL_LIGHT_HYSTERESIS_FACTOR),
    [4, 6, 7, 8, 10, 5],
  );
  assert.deepStrictEqual(selectActiveLocalLights(cands, [0, 0, 0], 0, planesFlat), []);
  check(true, 'selectActiveLocalLights & extractFrustumPlanes enforce <=1e-3 cull, frustum sphere cull, 1.25x hysteresis & id tie-break');
}

// ---- 5. LocalLightPool zero-recompile 42-light multi-room interior simulation ----
{
  const {view} = makeView();
  const scene = view.scene;
  // Disable studio lights so getPerfStats().activeLights counts only scene local lights.
  (view as any).studioLights.visible = false;
  const modelGroup = new THREE.Group();
  const hiddenRoom = new THREE.Group();
  hiddenRoom.visible = false;
  modelGroup.add(hiddenRoom);
  scene.add(modelGroup);

  const allAuthored: Array<THREE.PointLight | THREE.SpotLight> = [];
  // 30 PointLights:
  //   0..19: active interior lights distributed along X = -20..18, distance 8
  //   20..26: daytime dimmed lights (intensity = 0.001 <= 1e-3)
  //   27: __tlAuthoredCastShadow (unmanaged!)
  //   28: inside hiddenRoom parent group
  //   29: originally visible = false
  for (let i = 0; i < 30; i++) {
    const p = new THREE.PointLight(0xffeedd, i >= 20 && i <= 26 ? 0.001 : 5 + (i % 7), 8, 2);
    p.position.set(-20 + i * 1.5, 2.4, (i % 3) * 2 - 2);
    if (i === 27) {
      p.userData.__tlAuthoredCastShadow = true;
      p.castShadow = true;
      p.position.set(0, 2.5, 0);
    }
    if (i === 29) p.visible = false;
    if (i === 28) hiddenRoom.add(p);
    else modelGroup.add(p);
    allAuthored.push(p);
  }
  // 12 SpotLights:
  //   0..10: eligible spots (9..10 dimmed to 0.001)
  //   11: textured cookie spot with `.map` (unmanaged!)
  for (let i = 0; i < 12; i++) {
    const s = new THREE.SpotLight(0xffe0b0, i >= 9 && i <= 10 ? 0.001 : 8 + i, 10, 0.5, 0.3, 2);
    s.position.set(-12 + i * 2.5, 3.0, -3);
    s.target.position.set(-12 + i * 2.5, 0, -4);
    if (i === 11) {
      s.map = new THREE.Texture();
      s.position.set(1, 3, -1);
    }
    modelGroup.add(s);
    modelGroup.add(s.target);
    allAuthored.push(s);
  }

  // Wire through ThreeJsView.collectSceneLights (default cap = 16).
  (view as any).collectSceneLights(modelGroup);
  const pool: LocalLightPool = (view as any).localLightPool;
  assert.strictEqual(pool.isActive, true);
  assert.strictEqual(pool.managedCount, 40); // 42 minus 1 shadow point & 1 cookie spot
  assert.strictEqual(pool.pointSlotCount + pool.spotSlotCount, 14); // 16 - 2 unmanaged = 14
  assert.strictEqual(allAuthored[27]!.visible, true, 'shadow light stays unmanaged');
  assert.strictEqual(allAuthored[41]!.visible, true, 'cookie spot stays unmanaged');
  assert.strictEqual(allAuthored[0]!.userData.__tlPooledHidden, true);

  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
  cam.position.set(0, 1.6, 12);
  cam.lookAt(0, 1.6, 0);
  cam.updateMatrixWorld();
  pool.update(cam);

  const baselineIds = visibleLightIds(scene);
  // 2 unmanaged + 14 permanently visible proxy slots = 16 visible lights total.
  assert.strictEqual(baselineIds.length, 16);

  // Orbit and teleport across 20 camera poses (indoors, close-ups, looking away outdoors).
  let outdoorActive = Infinity;
  let indoorMaxActive = 0;
  for (let step = 0; step < 20; step++) {
    if (step === 15) {
      // Outdoors looking away from all bounded interior lights!
      cam.position.set(0, 2, 40);
      cam.lookAt(0, 2, 80);
    } else {
      const a = (step / 19) * Math.PI * 2;
      cam.position.set(Math.cos(a) * 14, 1.6 + (step % 3) * 0.5, Math.sin(a) * 14);
      cam.lookAt(Math.sin(a * 0.5) * 6, 1.5, 0);
    }
    cam.updateMatrixWorld();
    pool.update(cam);
    const ids = visibleLightIds(scene);
    assert.deepStrictEqual(ids, baselineIds, `pose ${step}: visible light.id list must be identical (0 recompiles)`);
    const stats = view.getPerfStats();
    assert.ok(stats.activeLights <= 16, `pose ${step}: activeLights=${stats.activeLights} <= 16`);
    if (step === 15) outdoorActive = stats.activeLights;
    else indoorMaxActive = Math.max(indoorMaxActive, stats.activeLights);
  }
  assert.strictEqual(outdoorActive, 2, 'outdoors looking away: only 2 unmanaged lights active, 0 pooled slots lit');
  assert.ok(indoorMaxActive > outdoorActive && indoorMaxActive <= 16);

  // Verify every unused proxy slot still has visible === true and intensity === 0.
  const grp = pool.poolGroup!;
  assert.strictEqual(grp.name, '__tlLocalLightPool');
  for (const ch of grp.children) {
    if ((ch as any).isLight) {
      assert.strictEqual(ch.visible, true);
      // Last pose wasn't outdoor; move outdoors and check all 14 are 0.
    }
  }
  cam.position.set(0, 2, 50);
  cam.lookAt(0, 2, 90);
  cam.updateMatrixWorld();
  assert.strictEqual(pool.update(cam), 0);
  for (const ch of grp.children) {
    if ((ch as any).isLight) {
      assert.strictEqual(ch.visible, true);
      assert.strictEqual((ch as THREE.Light).intensity, 0);
    }
  }

  // Verify dimmed (0.001), hidden-parent (28), and origVisible=false (29) NEVER take a slot,
  // while live mood/daylight/animation mutations flow into proxy slots!
  for (const l of allAuthored) l.intensity = 0.001;
  allAuthored[28]!.intensity = 999; // hidden parent
  allAuthored[29]!.intensity = 999; // originally visible=false
  const heroPt = allAuthored[20] as THREE.PointLight; // previously dimmed daytime lamp -> turns on at dusk!
  heroPt.intensity = 42;
  heroPt.color.setHex(0xff5500);
  heroPt.position.set(2, 3, -5);
  const heroSp = allAuthored[39] as THREE.SpotLight; // previously dimmed spot -> turns on & moves target!
  heroSp.intensity = 77;
  heroSp.color.setHex(0x33aaff);
  heroSp.position.set(-1, 4, -5);
  heroSp.target.position.set(3, 0.5, -7);
  heroSp.angle = 0.42;
  heroSp.penumbra = 0.65;

  cam.position.set(0, 2, 2);
  cam.lookAt(0, 2, -6);
  cam.updateMatrixWorld();
  assert.strictEqual(pool.update(cam), 2, 'only the 2 live visible lights consume slots');
  const litPt = grp.children.find((c) => (c as any).isPointLight && (c as THREE.Light).intensity > 0) as THREE.PointLight;
  const litSp = grp.children.find((c) => (c as any).isSpotLight && (c as THREE.Light).intensity > 0) as THREE.SpotLight;
  assert.ok(litPt && litSp);
  assert.strictEqual(litPt.intensity, 42);
  assert.strictEqual(litPt.color.getHex(), 0xff5500);
  assert.deepStrictEqual([litPt.position.x, litPt.position.y, litPt.position.z], [2, 3, -5]);
  assert.strictEqual(litSp.intensity, 77);
  assert.strictEqual(litSp.color.getHex(), 0x33aaff);
  assert.strictEqual(litSp.angle, 0.42);
  assert.strictEqual(litSp.penumbra, 0.65);
  assert.deepStrictEqual([litSp.target.position.x, litSp.target.position.y, litSp.target.position.z], [3, 0.5, -7]);

  // Verify switching to quality="ultra" (cap = null) restores original visibility without resurrecting #29!
  view.setQualityPreset('ultra');
  assert.strictEqual(pool.isActive, false);
  assert.strictEqual(scene.getObjectByName('__tlLocalLightPool'), undefined);
  assert.strictEqual(allAuthored[0]!.visible, true);
  assert.strictEqual(allAuthored[0]!.userData.__tlPooledHidden, undefined);
  assert.strictEqual(allAuthored[29]!.visible, false, 'originally hidden light stays hidden');

  // Verify cap = 0 hides all eligible lights cleanly and dispose() restores them.
  pool.setCap(0);
  assert.strictEqual(pool.isActive, true);
  assert.strictEqual(allAuthored[0]!.visible, false);
  assert.strictEqual(pool.pointSlotCount + pool.spotSlotCount, 0);
  pool.dispose();
  assert.strictEqual(allAuthored[0]!.visible, true);
  assert.strictEqual(allAuthored[29]!.visible, false);

  // Verify small scene (<= cap) leaves pool inactive with zero touch.
  const smallScene = new THREE.Scene();
  const smallLights = Array.from({length: 10}, (_, i) => {
    const l = new THREE.PointLight(0xffffff, 5);
    l.position.set(i, 1, 0);
    smallScene.add(l);
    return l;
  });
  const smallPool = new LocalLightPool(THREE);
  smallPool.configure(smallScene, smallLights, 16);
  assert.strictEqual(smallPool.isActive, false);
  assert.strictEqual(smallScene.getObjectByName('__tlLocalLightPool'), undefined);
  assert.ok(smallLights.every((l) => l.visible && !l.userData.__tlPooledHidden));
  smallPool.dispose();

  view.dispose();
  check(true, 'LocalLightPool 42-light simulation: 0 light.id changes across 20 camera poses, live forwarding, activeLights & clean restore');
}

// ---- 6. PlanarMirrorController preset resolutionScale / maxSamples & occlusionCheck ----
{
  const scene = new THREE.Scene();
  const mirror = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  mirror.position.set(0, 1.5, 0);
  mirror.userData = {xr: {planarMirror: {resolution: 512, samples: 4, maxDistance: 12}}};
  scene.add(mirror);
  scene.updateMatrixWorld(true);

  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 50);
  cam.position.set(0, 1.5, 4);
  cam.lookAt(0, 1.5, 0);
  cam.updateMatrixWorld();

  const renderer = makeMockWebGL2MirrorRenderer();
  const ctrl = new PlanarMirrorController();
  assert.strictEqual(ctrl.collectFromScene(scene), 1);

  // High preset (1.0x, 4 samples).
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {resolutionScale: 1.0, maxSamples: 4}), 1);
  const rec = (ctrl as any).mirrors[0];
  const rtHigh = rec.renderTarget;
  assert.strictEqual(rtHigh.width, 512);
  assert.strictEqual(rtHigh.height, 512);
  assert.strictEqual(rtHigh.samples, 4);

  // Same preset on next frame -> 0 RT reallocation!
  cam.position.set(0.2, 1.5, 4);
  cam.updateMatrixWorld();
  ctrl.render(renderer, scene, cam, false, false, {resolutionScale: 1.0, maxSamples: 4});
  assert.strictEqual(rec.renderTarget, rtHigh, 'unchanged preset performs 0 RT reallocation');

  // Low preset (0.5x, 0 MSAA) -> reallocates to 256x256 with samples === 0.
  ctrl.render(renderer, scene, cam, false, false, {resolutionScale: 0.5, maxSamples: 0});
  const rtLow = rec.renderTarget;
  assert.notStrictEqual(rtLow, rtHigh);
  assert.strictEqual(rtLow.width, 256);
  assert.strictEqual(rtLow.height, 256);
  assert.strictEqual(rtLow.samples, 0);

  // Medium preset (0.75x, 2 samples) -> reallocates to 384x384 with samples === 2.
  ctrl.render(renderer, scene, cam, false, false, {resolutionScale: 0.75, maxSamples: 2});
  assert.strictEqual(rec.renderTarget.width, 384);
  assert.strictEqual(rec.renderTarget.samples, 2);

  // Upgrade samples-only (0.75x, 4 samples) -> reallocates to upgrade MSAA cleanly.
  ctrl.render(renderer, scene, cam, false, false, {resolutionScale: 0.75, maxSamples: 4});
  assert.strictEqual(rec.renderTarget.width, 384);
  assert.strictEqual(rec.renderTarget.samples, 4);

  // Unblocked mirror with occlusionCheck: true still renders.
  cam.position.set(0, 1.5, 4);
  cam.updateMatrixWorld();
  const callsBeforeUnblocked = renderer.getRenderCalls();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 1);
  assert.strictEqual(renderer.getRenderCalls(), callsBeforeUnblocked + 1);

  // Opaque interior wall completely blocking all 5 rays -> skipped ('occluded').
  const wallMat = new THREE.MeshStandardMaterial({color: 0x888888});
  const wall = new THREE.Mesh(new THREE.BoxGeometry(6, 4, 0.2), wallMat);
  wall.position.set(0, 1.5, 2);
  scene.add(wall);
  scene.updateMatrixWorld(true);
  cam.position.set(0.1, 1.5, 4);
  cam.updateMatrixWorld();
  const callsBeforeBlocked = renderer.getRenderCalls();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 0);
  assert.strictEqual(rec.fFb, 'occluded');
  assert.strictEqual(renderer.getRenderCalls(), callsBeforeBlocked);

  // Transparent glass partition does NOT occlude mirror.
  wall.material = new THREE.MeshStandardMaterial({transparent: true, opacity: 0.25});
  cam.position.set(0.2, 1.5, 4);
  cam.updateMatrixWorld();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 1);

  // Transmissive glass partition does NOT occlude mirror.
  wall.material = new THREE.MeshPhysicalMaterial({transmission: 0.9, roughness: 0.05});
  cam.position.set(0.3, 1.5, 4);
  cam.updateMatrixWorld();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 1);

  // Opaque wall with userData.noOcclusion = true does NOT occlude mirror.
  wall.material = wallMat;
  wall.userData.noOcclusion = true;
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 1);

  // Narrow opaque pillar blocking only center ray (corners remain visible) -> early-out renders!
  wall.userData.noOcclusion = false;
  wall.scale.set(0.05, 1, 1); // 0.3 m wide at z=2, mirror corners at +-0.75 m
  scene.updateMatrixWorld(true);
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 1);

  // Per-mirror userData.xr.planarMirror.occlusionCheck = true opt-in.
  wall.scale.set(1, 1, 1);
  scene.updateMatrixWorld(true);
  mirror.userData.xr.planarMirror.occlusionCheck = true;
  ctrl.collectFromScene(scene);
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 0);

  ctrl.dispose();
  check(true, 'PlanarMirrorController preset resolutionScale/maxSamples (0 MSAA on low, 0 realloc unchanged) & 5-ray occlusionCheck');
}

// ---- 7. Regression tests for audit findings (C1, C2, M6, M7, #10-#13) ----
{
  // C1 + #10: Sprite (no crash), hidden subtree, noOcclusion subtree, visible:false/colorWrite:false,
  // and multi-material [transparentGlass, opaqueFrame] window face-material check.
  const scene = new THREE.Scene();
  const mirror = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  mirror.position.set(0, 1.5, 0);
  mirror.userData = {xr: {planarMirror: {resolution: 256, samples: 0, maxDistance: 12}}};
  scene.add(mirror);

  // Sprite right between camera and mirror (previously threw when Raycaster.camera was null).
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({color: 0xff0000}));
  sprite.position.set(0, 1.5, 2);
  sprite.scale.set(4, 4, 1);
  scene.add(sprite);

  // Hidden group containing opaque wall -> pruned.
  const hiddenGrp = new THREE.Group();
  hiddenGrp.visible = false;
  const hiddenWall = new THREE.Mesh(new THREE.BoxGeometry(6, 4, 0.2), new THREE.MeshStandardMaterial());
  hiddenWall.position.set(0, 1.5, 2);
  hiddenGrp.add(hiddenWall);
  scene.add(hiddenGrp);

  // noOcclusion parent group containing opaque wall -> entire subtree pruned.
  const noOccGrp = new THREE.Group();
  noOccGrp.userData.noOcclusion = true;
  const noOccWall = new THREE.Mesh(new THREE.BoxGeometry(6, 4, 0.2), new THREE.MeshStandardMaterial());
  noOccWall.position.set(0, 1.5, 2);
  noOccGrp.add(noOccWall);
  scene.add(noOccGrp);

  // Invisible material & colorWrite:false material -> non-occluding.
  const cwWall = new THREE.Mesh(
    new THREE.BoxGeometry(6, 4, 0.2),
    new THREE.MeshStandardMaterial({colorWrite: false}),
  );
  cwWall.position.set(0, 1.5, 2.2);
  scene.add(cwWall);

  // Multi-material BoxGeometry: +Z face (group 4, facing camera) is glass, -Z face (group 5) is glass,
  // side frame faces (0..3) are opaque -> all 5 rays hit glass face -> NOT occluded!
  const glassMat = new THREE.MeshStandardMaterial({transparent: true, opacity: 0.2});
  const frameMat = new THREE.MeshStandardMaterial({color: 0x333333});
  const winMats = [frameMat, frameMat, frameMat, frameMat, glassMat, glassMat];
  const windowMesh = new THREE.Mesh(new THREE.BoxGeometry(6, 4, 0.1), winMats);
  windowMesh.position.set(0, 1.5, 1.8);
  scene.add(windowMesh);
  scene.updateMatrixWorld(true);

  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 50);
  cam.position.set(0, 1.5, 4);
  cam.lookAt(0, 1.5, 0);
  cam.updateMatrixWorld();
  const ctrl = new PlanarMirrorController();
  const renderer = makeMockWebGL2MirrorRenderer();
  ctrl.collectFromScene(scene);
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 1);
  // Swap +Z hit face to opaque frame -> now all 5 rays hit opaque materialIndex 4 -> occluded!
  winMats[4] = frameMat;
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false, {occlusionCheck: true}), 0);
  ctrl.dispose();
  check(true, 'C1/#10: isMirrorOccluded handles Sprite, pruned subtrees, colorWrite:false & multi-material glass faces');

  // C2: commitHysteresis=false preserves main-camera 1.25x sticky hysteresis; render() skips restore when 0 mirrors ran.
  const hScene = new THREE.Scene();
  const lA = new THREE.PointLight(0xff0000, 10, 0, 2);
  lA.position.set(0, 0, -3);
  const lB = new THREE.PointLight(0x00ff00, 11, 0, 2);
  lB.position.set(0, 0, -3);
  const lC = new THREE.PointLight(0x0000ff, 0.5, 0, 2);
  lC.position.set(0, 0, -30);
  hScene.add(lA, lB, lC);
  hScene.updateMatrixWorld(true);
  const hPool = new LocalLightPool(THREE);
  hPool.configure(hScene, [lA, lB, lC], 1);
  const mainCam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  mainCam.position.set(0, 0, 0);
  mainCam.lookAt(0, 0, -10);
  mainCam.updateMatrixWorld();
  // First make lA win cleanly, then raise lB to 11 (loses to sticky lA: 10*1.25=12.5 > 11).
  lB.intensity = 5;
  hPool.update(mainCam, true);
  lB.intensity = 11;
  // Move mirror camera so lB would strongly win without sticky lA (actually place lB closer to mirrorCam).
  lA.position.set(-2, 0, -3); // dist from (0,0,0) = sqrt(13)
  lB.position.set(2, 0, -3);  // dist from (0,0,0) = sqrt(13), equal dist!
  const mirrorCam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  mirrorCam.position.set(2, 0, -2.5); // right next to lB!
  mirrorCam.lookAt(2, 0, -10);
  mirrorCam.updateMatrixWorld();
  hPool.update(mirrorCam, false); // auxiliary pass must NOT mutate sticky IDs!
  const proxy = hPool.poolGroup!.children[0] as THREE.PointLight;
  assert.strictEqual(proxy.color.getHex(), 0x00ff00, 'mirror pass renders lB');
  // Restoring main camera still picks sticky lA (10*1.25 > 11)!
  hPool.update(mainCam, true);
  assert.strictEqual(proxy.color.getHex(), 0xff0000, 'main camera keeps sticky lA after mirror pass');

  // Verify ThreeJsView.render() skips finally restore when onBeforeRenderCamera never fired.
  const {view: mv} = makeView();
  let updateCalls: Array<boolean | undefined> = [];
  (mv as any).localLightPool = {
    isActive: true,
    update: (_c: unknown, commit?: boolean) => { updateCalls.push(commit); return 1; },
    dispose: () => {},
  };
  (mv as any).planarMirrors = {
    count: 1,
    invalidate: () => {},
    dispose: () => {},
    render: (_r: unknown, _s: unknown, _c: unknown, _xr: boolean, _d01: boolean, _o: any) => 0, // cached: no callback
  };
  mv.render();
  assert.strictEqual(updateCalls.length, 1, 'no redundant finally restore when mirror did not re-render');
  updateCalls = [];
  (mv as any).planarMirrors.render = (_r: unknown, _s: unknown, c: unknown, _xr: boolean, _d01: boolean, o: any) => {
    o?.onBeforeRenderCamera?.(c);
    return 1;
  };
  mv.render();
  assert.deepStrictEqual(updateCalls, [undefined, false, true], 'mirror pass uses commitHysteresis=false then restores with true');
  mv.dispose();
  hPool.dispose();
  check(true, 'C2: mirror onBeforeRenderCamera preserves main-camera 1.25x hysteresis & skips redundant restore');

  // #12: LocalLightPool.configure sanitizes NaN / negative / Infinity caps, respects matrixWorldAutoUpdate=false,
  // and keeps hysteresis warm on identical-slot reconfigure.
  const sScene = new THREE.Scene();
  const sLights = Array.from({length: 20}, (_, i) => {
    const l = new THREE.PointLight(0xffffff, 5);
    l.position.set(i, 0, -3);
    sScene.add(l);
    return l;
  });
  const sPool = new LocalLightPool(THREE);
  sPool.configure(sScene, sLights, NaN);
  assert.strictEqual(sPool.isActive, true);
  assert.strictEqual(sPool.pointSlotCount, 16, 'NaN cap defaults to 16');
  const manualCam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  manualCam.updateMatrixWorld();
  manualCam.matrixWorldAutoUpdate = false;
  let camUpdateCalled = false;
  manualCam.updateMatrixWorld = () => { camUpdateCalled = true; };
  sPool.update(manualCam);
  assert.strictEqual(camUpdateCalled, false, 'matrixWorldAutoUpdate=false skips camera.updateMatrixWorld');
  const idsBeforeReconf = [...(sPool as any).bk[0].ids];
  sPool.configure(sScene, sLights, 16);
  assert.deepStrictEqual((sPool as any).bk[0].ids, idsBeforeReconf, 'identical-slot reconfigure keeps warm hysteresis ids');
  sPool.configure(sScene, sLights, -5);
  assert.strictEqual(sPool.isActive, false, 'negative cap treated as unlimited');
  sPool.configure(sScene, sLights, Infinity);
  assert.strictEqual(sPool.isActive, false, 'Infinity cap treated as unlimited');
  sPool.dispose();
  check(true, '#12: LocalLightPool sanitizes NaN/negative/Infinity caps, respects matrixWorldAutoUpdate=false & preserves warm IDs');

  // M6: Authored 4096 DirectionalLight shadow mapSize survives auto -> low -> high -> ultra -> auto roundtrip,
  // and WebGPU fitShadowCastingLight does not dispose shadow.map!
  const {view: sv} = makeView({}, {shadowMaps: 'pcf'});
  sv.bounds.radius = 20;
  const sunRoot = new THREE.Group();
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.position.set(10, 20, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sunRoot.add(sun);
  sv.scene.add(sunRoot);
  (sv as any).hasSceneLights = true;
  (sv as any).collectSceneLights(sunRoot);
  (sv as any).fitShadowCastingLight();
  assert.strictEqual(sun.shadow.mapSize.x, 4096);
  sv.setQualityPreset('low');
  assert.strictEqual(sun.shadow.mapSize.x, 1024);
  sv.setQualityPreset('high');
  assert.strictEqual(sun.shadow.mapSize.x, 2048);
  sv.setQualityPreset('ultra');
  assert.strictEqual(sun.shadow.mapSize.x, 4096);
  sv.setQualityPreset('auto');
  assert.strictEqual(sun.shadow.mapSize.x, 4096);
  let disposedOnWebGPU = false;
  (sv as any).isWebGPURenderer = true;
  (sun.shadow as any).map = {dispose: () => { disposedOnWebGPU = true; }};
  (sv as any).fitShadowCastingLight();
  assert.strictEqual(disposedOnWebGPU, false, 'WebGPU fitShadowCastingLight must not dispose shadow.map');
  sv.dispose();
  check(true, 'M6: authored 4096 DirectionalLight survives auto->low->high->ultra->auto & WebGPU shadow.map not disposed');

  // M7 + #11 + #13: Strict numeric attr parsing, preset-aware el.maxDpr/el.textureAnisotropy,
  // auto(Tier 3) -> medium resets to Tier 0, and initial quality='low' sets transmissionResolutionScale=0.5.
  const {view: lowInitV, renderer: lowInitR} = makeView({}, {quality: 'low'});
  assert.strictEqual(lowInitR.transmissionResolutionScale, 0.5, 'initial quality=low sets transmissionResolutionScale=0.5');
  lowInitV.dispose();

  const {view: av, events: aEvents} = makeView();
  // Degrade auto to Tier 3 (no throttleable/skippable effects -> skips 1 & 2 straight to Tier 3).
  for (let i = 0; i < 4; i++) {
    av.recordRenderDurationForDpr(40, true, {hasThrottleable: false, hasSkippable: false});
  }
  assert.strictEqual(av.getPerfStats().qualityTier, 3);
  av.setQualityPreset('medium');
  assert.strictEqual(av.getPerfStats().qualityTier, 0, 'auto Tier 3 -> medium resets to Tier 0');
  assert.strictEqual(av.getPerfStats().dynamicDprScale, 1, 'dynamicDprScale restored to 1');
  assert.strictEqual((av as any).adaptiveQuality.emaMs, 0, 'EMA cleared on preset change');
  assert.strictEqual(aEvents[aEvents.length - 1]!.reason, 'preset-change');
  assert.strictEqual(aEvents[aEvents.length - 1]!.previousTier, 3);

  // Strict attribute parsing & preset-aware getters on ThreeLiveElement.
  const attrs = new Map<string, string>();
  const el: any = Object.create(ThreeLiveElement.prototype);
  el.viewer = av;
  el.getAttr = (k: string) => (attrs.has(k) ? attrs.get(k)! : null);
  el.setAttr = (k: string, v: string | null) => {
    const old = attrs.get(k) ?? null;
    if (v === null) attrs.delete(k);
    else attrs.set(k, String(v));
    ThreeLiveElement.prototype.attributeChangedCallback.call(el, k, old, v);
  };
  el.quality = 'low';
  assert.strictEqual(el.maxDpr, 1);
  assert.strictEqual(el.textureAnisotropy, 2);
  assert.strictEqual(el.maxLocalShadowLights, 1);
  for (const bad of ['', 'auto', 'bogus', '-2', '0']) {
    el.setAttr('max-dpr', bad);
    assert.strictEqual(av.getMaxDpr(), 1, `max-dpr="${bad}" inherits low preset`);
    assert.strictEqual(el.maxDpr, 1);
    el.setAttr('texture-anisotropy', bad);
    assert.strictEqual(av.getTextureAnisotropy(), 2, `texture-anisotropy="${bad}" inherits low preset`);
    assert.strictEqual(el.textureAnisotropy, 2);
  }
  for (const bad of ['', 'auto', 'bogus']) {
    el.setAttr('max-local-shadow-lights', bad);
    assert.strictEqual(av.getMaxLocalShadowLights(), 1, `max-local-shadow-lights="${bad}" inherits low preset`);
  }
  el.setAttr('max-local-shadow-lights', '0');
  assert.strictEqual(av.getMaxLocalShadowLights(), 0, 'max-local-shadow-lights="0" is a valid explicit override');
  av.dispose();
  check(true, 'M7/#11/#13: strict numeric attr parsing, preset-aware getters, auto(T3)->medium reset & initial transmissionScale');
}

// ---- 8. Accelerated mirror occlusion: dirty cache, last-blocker, last-open-ray, SAH TLAS/BLAS & edge cases ----
{
  const scene = new THREE.Scene();
  const mirror = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  mirror.position.set(0, 1.5, 0);
  mirror.userData = {
    xr: {planarMirror: {resolution: 256, samples: 0, maxDistance: 12, dirtyThreshold: 0.005, occlusionCheck: true}},
  };
  // Opaque decorative child of mirror (explicitly not a mirror itself) must not occlude its parent mirror.
  const childFrame = new THREE.Mesh(
    new THREE.PlaneGeometry(4, 4),
    new THREE.MeshStandardMaterial({color: 0x222222}),
  );
  childFrame.userData = {xr: {planarMirror: false}};
  childFrame.position.set(0, 0, 0.5);
  mirror.add(childFrame);
  scene.add(mirror);

  // 200 opaque distractor props (> TLAS_MIN_MESHES) + 1 dense 5,000-tri Batch_*-style wall.
  const propGeom = new THREE.BoxGeometry(0.4, 0.4, 0.4);
  const propMat = new THREE.MeshStandardMaterial({color: 0x777777});
  for (let i = 0; i < 200; i++) {
    const p = new THREE.Mesh(propGeom, propMat);
    p.position.set(20 + (i % 20) * 2, 1.5, -10 + Math.floor(i / 20) * 2);
    scene.add(p);
  }
  const denseWallGeom = new THREE.PlaneGeometry(20, 8, 50, 50); // 5,000 tris
  const denseWallMat = new THREE.MeshStandardMaterial({color: 0x999999, side: THREE.FrontSide});
  const denseWall = new THREE.Mesh(denseWallGeom, denseWallMat);
  denseWall.position.set(0, 1.5, 2);
  scene.add(denseWall);
  scene.updateMatrixWorld(true);

  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 50);
  cam.position.set(0, 1.5, 4);
  cam.lookAt(0, 1.5, 0);
  cam.updateMatrixWorld();

  const ctrl = new PlanarMirrorController();
  const renderer = makeMockWebGL2MirrorRenderer();
  assert.strictEqual(ctrl.collectFromScene(scene), 1);

  // Cold frame: occluded by denseWall; TLAS built once, BLAS only built for denseWall, tiny tri count.
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 0);
  const s1 = {...ctrl.occlusionStats};
  assert.strictEqual(s1.tlasBuilds, 1, 'TLAS built once');
  assert.strictEqual(s1.bvhBuilds, 1, 'BLAS built lazily only for AABB-hit wall');
  assert.strictEqual(s1.raysCast, 5);
  assert.ok(s1.blockerHits >= 4, `rays 1..4 should reuse mirror-wide blocker (got ${s1.blockerHits})`);
  assert.ok(s1.triTests < 250, `SAH BLAS should test <1% of 25k ray-tris (got ${s1.triTests})`);

  // Stationary / sub-threshold move / pure look-around -> dirty cache hit, 0 rays cast!
  cam.position.set(0.002, 1.5, 4);
  cam.lookAt(0.5, 1.6, 0);
  cam.updateMatrixWorld();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 0);
  const s2 = {...ctrl.occlusionStats};
  assert.strictEqual(s2.cacheHits, 1, 'sub-threshold eye move hits dirty cache');
  assert.strictEqual(s2.raysCast, s1.raysCast, 'dirty cache casts 0 rays');

  // Drag past dirtyThreshold -> all 5 rays hit cached per-ray blocker in 1 meshTest each, 0 rebuilds!
  cam.position.set(0.4, 1.5, 4);
  cam.updateMatrixWorld();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 0);
  const s3 = {...ctrl.occlusionStats};
  assert.strictEqual(s3.blockerHits - s2.blockerHits, 5, 'all 5 rays hit cached blocker');
  assert.strictEqual(s3.meshTests - s2.meshTests, 5, 'exactly 1 mesh test per ray');
  assert.strictEqual(s3.tlasBuilds, 1, 'no TLAS rebuild on static scene');
  assert.strictEqual(s3.bvhBuilds, 1, 'no BLAS rebuild on static scene');

  // BackSide wall culled from +Z camera without moving camera or calling invalidate(); childFrame ignored!
  denseWallMat.side = THREE.BackSide;
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 1);

  // DoubleSide wall blocks again without moving camera.
  denseWallMat.side = THREE.DoubleSide;
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 0);

  // Quantized normalized INT16 POSITION + non-uniform scale (matches KHR_mesh_quantization output).
  denseWall.visible = false;
  const qGeom = new THREE.BufferGeometry();
  const qPos = new Int16Array([
    -32767, -32767, 0,
     32767, -32767, 0,
     32767,  32767, 0,
    -32767,  32767, 0,
  ]);
  qGeom.setAttribute('position', new THREE.BufferAttribute(qPos, 3, true));
  qGeom.setIndex([0, 1, 2, 0, 2, 3]);
  const qWall = new THREE.Mesh(qGeom, new THREE.MeshStandardMaterial({color: 0x555555}));
  qWall.position.set(0, 1.5, 2.2);
  qWall.scale.set(4, 3, 1);
  scene.add(qWall);
  scene.updateMatrixWorld(true);
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 0, 'normalized INT16 wall occludes');

  // Narrow pillar: second frame after eye move exits on lastOpenRay after 1 ray instead of 2!
  qWall.scale.set(0.05, 3, 1); // blocks only center ray at x=0
  cam.position.set(0, 1.5, 4);
  scene.updateMatrixWorld(true);
  cam.updateMatrixWorld();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 1);
  const raysBeforeOpen = ctrl.occlusionStats.raysCast;
  cam.position.set(0.01, 1.5, 4);
  cam.updateMatrixWorld();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 1);
  assert.strictEqual(
    ctrl.occlusionStats.raysCast - raysBeforeOpen,
    1,
    'last-open-ray exits after 1 ray on partially blocked mirror',
  );

  // InstancedMesh fallback still occludes and observes instanceMatrix updates.
  qWall.visible = false;
  const inst = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(6, 4),
    new THREE.MeshStandardMaterial({color: 0x444444}),
    1,
  );
  const m4 = new THREE.Matrix4().makeTranslation(0, 1.5, 2.1);
  inst.setMatrixAt(0, m4);
  inst.instanceMatrix.needsUpdate = true;
  scene.add(inst);
  scene.updateMatrixWorld(true);
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 0, 'InstancedMesh fallback occludes');
  // Move instance aside -> unoccluded without calling invalidate().
  inst.setMatrixAt(0, m4.makeTranslation(50, 1.5, 2.1));
  inst.instanceMatrix.needsUpdate = true;
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 1, 'moved InstancedMesh stops occluding');

  // Explicit invalidate() forces re-query at identical eye position.
  const qBeforeInv = ctrl.occlusionStats.raysCast;
  ctrl.invalidate();
  assert.strictEqual(ctrl.render(renderer, scene, cam, false, false), 1);
  assert.ok(ctrl.occlusionStats.raysCast > qBeforeInv, 'invalidate() busts occlusion dirty cache');

  // R1: ancestor `userData.xr.noOcclusion = true`, explicit child `noOcclusion = false` override,
  // and InstancedMesh foliage/cutout/translucent/alphaMap/high-count guards.
  scene.remove(inst);
  const xrTreeGrp = new THREE.Group();
  xrTreeGrp.userData = {xr: {noOcclusion: true}};
  const xrTreeSub = new THREE.Group();
  const inheritedWall = new THREE.Mesh(
    new THREE.BoxGeometry(6, 4, 0.2),
    new THREE.MeshStandardMaterial({color: 0x336633}),
  );
  inheritedWall.position.set(0, 1.5, 2.0);
  xrTreeSub.add(inheritedWall);
  xrTreeGrp.add(xrTreeSub);
  scene.add(xrTreeGrp);
  scene.updateMatrixWorld(true);
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'ancestor userData.xr.noOcclusion=true excludes nested descendant mesh',
  );
  // Explicit child noOcclusion=false overrides ancestor noOcclusion=true -> occludes!
  inheritedWall.userData.noOcclusion = false;
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    0,
    'explicit child userData.noOcclusion=false overrides ancestor true',
  );
  inheritedWall.userData = {xr: {noOcclusion: true}};
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'direct userData.xr.noOcclusion=true excludes mesh',
  );
  scene.remove(xrTreeGrp);

  // InstancedMesh cutout foliage (alphaTest > 0) does NOT occlude mirror.
  const instCutout = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(6, 4),
    new THREE.MeshStandardMaterial({color: 0x2f6b2f, alphaTest: 0.5}),
    2,
  );
  instCutout.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 1.5, 2.0));
  instCutout.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0.1, 1.5, 2.05));
  instCutout.instanceMatrix.needsUpdate = true;
  scene.add(instCutout);
  scene.updateMatrixWorld(true);
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'InstancedMesh with alphaTest > 0 foliage material does not occlude mirror',
  );

  // InstancedMesh with transparent=true (even opacity=1) or alphaMap or array material containing foliage does NOT occlude.
  instCutout.material = new THREE.MeshStandardMaterial({color: 0x2f6b2f, transparent: true, opacity: 1.0});
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'InstancedMesh with transparent material does not occlude mirror',
  );
  instCutout.material = new THREE.MeshStandardMaterial({color: 0x2f6b2f, alphaMap: new THREE.Texture()});
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'InstancedMesh with alphaMap does not occlude mirror',
  );
  instCutout.material = [
    new THREE.MeshStandardMaterial({color: 0x555555}),
    new THREE.MeshStandardMaterial({color: 0x2f6b2f, alphaTest: 0.4}),
  ];
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'InstancedMesh with array material containing alphaTest foliage does not occlude mirror',
  );
  scene.remove(instCutout);

  // Dense opaque InstancedMesh scatter (> 64 instances, e.g. landscape tree leaf sprigs) is guarded.
  const denseLeaves = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(6, 4),
    new THREE.MeshStandardMaterial({color: 0x3b6e3b}),
    120,
  );
  for (let i = 0; i < 120; i++) {
    denseLeaves.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 1.5, 2.0));
  }
  denseLeaves.instanceMatrix.needsUpdate = true;
  scene.add(denseLeaves);
  scene.updateMatrixWorld(true);
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'dense opaque InstancedMesh (> 64 instances) skips per-instance triangle blowup',
  );
  scene.remove(denseLeaves);

  // Ancestor noOcclusion=true on parent group of solid opaque InstancedMesh excludes it cleanly.
  const instParent = new THREE.Group();
  instParent.userData.noOcclusion = true;
  const solidInst = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(6, 4),
    new THREE.MeshStandardMaterial({color: 0x444444}),
    1,
  );
  solidInst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 1.5, 2.0));
  solidInst.instanceMatrix.needsUpdate = true;
  instParent.add(solidInst);
  scene.add(instParent);
  scene.updateMatrixWorld(true);
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'ancestor noOcclusion=true excludes solid InstancedMesh',
  );
  instParent.userData.noOcclusion = false;
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    0,
    'clearing ancestor noOcclusion restores solid InstancedMesh occlusion',
  );
  scene.remove(instParent);

  // P1-1 regressions: InstancedMesh geometry swap (0.1m -> 6m), in-place position mutation, and custom raycast.
  const swapInst = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.1, 0.1, 0.1),
    new THREE.MeshStandardMaterial({color: 0x444444}),
    1,
  );
  swapInst.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 1.5, 2.0));
  swapInst.instanceMatrix.needsUpdate = true;
  scene.add(swapInst);
  scene.updateMatrixWorld(true);
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'tiny 0.1m InstancedMesh does not occlude full mirror quad',
  );
  // Swap geometry in-place to 6m wall without changing instanceMatrix version.
  swapInst.geometry = new THREE.BoxGeometry(6, 4, 0.2);
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    0,
    'P1-1: InstancedMesh geometry swap (0.1m -> 6m) recomputes bounding box and occludes',
  );
  // Swap back to 0.1m geometry, render (caches tight 0.1m AABB), then mutate position buffer in-place to 6m.
  const mutGeo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
  swapInst.geometry = mutGeo;
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    1,
    'swapping back to 0.1m InstancedMesh unoccludes mirror',
  );
  const posAttr = mutGeo.attributes.position as THREE.BufferAttribute;
  for (let vi = 0; vi < posAttr.count; vi++) {
    posAttr.setXYZ(vi, posAttr.getX(vi) * 60, posAttr.getY(vi) * 40, posAttr.getZ(vi) * 2);
  }
  posAttr.needsUpdate = true;
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    0,
    'P1-1: InstancedMesh in-place position buffer mutation refreshes geometry & instance AABB and occludes',
  );
  // Custom own-property raycast on InstancedMesh falls into unbounded fallback (not pruned by stale AABB).
  const tinyCustom = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.1, 0.1, 0.1),
    new THREE.MeshStandardMaterial({color: 0x444444}),
    1,
  );
  tinyCustom.setMatrixAt(0, new THREE.Matrix4().makeTranslation(50, 1.5, 2.0));
  tinyCustom.instanceMatrix.needsUpdate = true;
  let customRcCalls = 0;
  // tslint:disable-next-line:no-any
  (tinyCustom as any).raycast = (_rc: any, hits: any[]) => {
    customRcCalls++;
    hits.push({distance: 2.0, object: tinyCustom});
  };
  scene.remove(swapInst);
  scene.add(tinyCustom);
  scene.updateMatrixWorld(true);
  assert.strictEqual(
    ctrl.render(renderer, scene, cam, false, false),
    0,
    'P1-1: InstancedMesh with custom own-property raycast routes through unbounded fallback and occludes',
  );
  assert.ok(customRcCalls > 0, 'P1-1: custom InstancedMesh raycast was invoked');
  scene.remove(tinyCustom);

  ctrl.dispose();
  check(true, 'Accelerated mirror occlusion: dirty cache, last-blocker, last-open-ray, SAH TLAS/BLAS, INT16, cull sides, child prune, ancestor noOcclusion & InstancedMesh foliage guard');
}

console.log(`=== F5d/F5e quality presets & light pool tests: ${passed} passed, 0 failed ===`);
