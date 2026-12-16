/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit tests for PR 1 runtime performance fixes:
 *  - F5a: WebGPU/WebGL2 static shadow-map caching (`light.shadow.autoUpdate = false`),
 *    suspension across planar mirror passes & adaptive-exposure metering, and
 *    accurate `shadowBakeCount` / `shadowInvalidationCount`.
 *  - F5b: AO config default `medium` -> `halfRes: true`, `high` -> `halfRes: false`.
 *  - Walkthrough idle sleep (`needsContinuousFrame`), wake-on-input (`requestRender`),
 *    cached headroom probing, and instanced-mesh aggregate AABB rejection.
 *  - Adaptive exposure 250 ms metering cadence & settled idle skip.
 *  - `getPerfStats()` on `ThreeJsView` & `ThreeLiveElement` (including wake-from-idle
 *    gap exclusion and WebGPU `drawCalls` vs WebGL2 `calls`).
 */

import * as assert from 'assert';
import * as THREE from 'three';
import {resolveScreenSpaceAOConfig} from '../src/ao-config';
import {
  ADAPTIVE_EXPOSURE_METER_INTERVAL_MS,
  installLightingRuntime,
} from '../src/lighting-runtime';
import {PlanarMirrorControllerCore} from '../src/planar-mirror-core';
import {getSharedRegistry} from '../src/plugin';
import {
  WalkthroughController,
  raycastWalkthroughScene,
  walkthroughPlugin,
} from '../src/plugins/walkthrough';
import {
  lockLightShadow,
  suspendShadowUpdates,
  syncSceneStaticShadows,
} from '../src/shadow-cache';
import {ThreeJsView} from '../src/three-js-view';
import {ThreeLiveElement} from '../src/three-live-element';
import {createHeadlessFallbackRenderer} from '../src/three-renderer-backend';
import {hydrateGLBDataToThree} from '../src/three-hydrate';

let passed = 0;
function check(cond: unknown, msg: string): void {
  assert.ok(cond, msg);
  console.log(`   ✅ [PASS] ${msg}`);
  passed++;
}

function makeFakeCanvas(): HTMLCanvasElement {
  return {
    width: 640,
    height: 360,
    clientWidth: 640,
    clientHeight: 360,
    style: {},
    getContext: () => null,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 360}),
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;
}

function makeFakeContainer(): HTMLElement {
  return {
    getAttribute: () => null,
    hasAttribute: () => false,
    prepend: () => {},
    querySelector: () => null,
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLElement;
}

/**
 * Simulates Three.js r187 `ShadowNode.updateBefore()` semantics on a scene:
 * `needsUpdate = shadow.needsUpdate || shadow.autoUpdate`, updating & clearing
 * `shadow.needsUpdate = false` when true.
 */
function simulateWebGPUShadowPass(scene: THREE.Scene, onBake: (light: THREE.Light) => void): void {
  scene.traverse((obj) => {
    const l = obj as THREE.Light & {shadow?: {autoUpdate: boolean; needsUpdate: boolean; map: unknown}};
    if (l.isLight && l.castShadow && l.shadow) {
      if (l.shadow.needsUpdate || l.shadow.autoUpdate) {
        onBake(l);
        l.shadow.map = l.shadow.map ?? {isFakeShadowMap: true};
        l.shadow.needsUpdate = false;
      }
    }
  });
}

console.log('=== Testing PR 1: F5a shadows, F5b AO config, walkthrough idle sleep, adaptive exposure, getPerfStats ===');

// ---- 1. F5a: WebGPU static shadow-map caching across 20 static renders, mirrors, & dynamic lights ----
{
  let updateShadowCalls = 0;
  let lastBackendRenderer: any = null;
  let autoResetDuringRender: boolean | undefined;
  let inMirror = false;
  let seenPdbOpt: boolean | undefined;
  const view = new ThreeJsView(makeFakeContainer(), makeFakeCanvas(), {
    shadowIntensity: 1,
    preserveDrawingBuffer: true,
    backendFactory: (canvas, _aa, bOpts) => {
      seenPdbOpt = bOpts?.preserveDrawingBuffer;
      const stub = createHeadlessFallbackRenderer(canvas, null) as any;
      stub.isWebGPURenderer = true;
      stub.info = {
        autoReset: true,
        render: {calls: 999, drawCalls: 0, triangles: 0},
        memory: {textures: 14, geometries: 9},
        reset() {
          this.render.drawCalls = 0;
          this.render.triangles = 0;
        },
      };
      stub.render = (scene: THREE.Scene) => {
        autoResetDuringRender = stub.info.autoReset;
        if (stub.info.autoReset) stub.info.reset();
        // Mirror pass adds 10 draws / 1000 tris; main pass adds 37 draws / 17500 tris -> total 47 / 18500.
        stub.info.render.drawCalls += inMirror ? 10 : 37;
        stub.info.render.triangles += inMirror ? 1000 : 17500;
        simulateWebGPUShadowPass(scene, () => {
          updateShadowCalls++;
        });
      };
      lastBackendRenderer = stub;
      return {
        renderer: stub,
        ready: Promise.resolve(),
        backendType: 'webgpu',
        isAsync: false,
        isWebGPURenderer: true,
      };
    },
  } as any);
  check(seenPdbOpt === true, 'ViewOptions.preserveDrawingBuffer forwards to backendFactory');

  const studioKey = (view as any).studioKeyLight as THREE.DirectionalLight;
  check(studioKey.shadow.autoUpdate === false, 'F5a: studioKeyLight starts with shadow.autoUpdate = false');

  // Attach a mock planar mirror controller using clearNeedsUpdate=false (matching PlanarMirrorControllerCore):
  // pending bake runs ONCE during mirror pass so reflections have fresh shadows; main pass reuses it.
  let mirrorPassCount = 0;
  let mirrorSawFreshMap = false;
  (view as any).planarMirrors = {
    count: 1,
    invalidate() {},
    collectFromScene() {},
    dispose() {},
    render(renderer: any, scene: THREE.Scene) {
      mirrorPassCount++;
      const restore = suspendShadowUpdates(scene, renderer, false);
      inMirror = true;
      try {
        renderer.render(scene, new THREE.PerspectiveCamera());
        mirrorSawFreshMap = studioKey.shadow.map != null && studioKey.shadow.needsUpdate === false;
      } finally {
        inMirror = false;
        restore();
      }
      return 1;
    },
  };

  // Initial render bakes exactly 1x total (mirror pass bakes once; main pass reuses it).
  view.render();
  check(
    updateShadowCalls === 1 && mirrorSawFreshMap,
    `F5a/C1: initial render bakes shadow 1x total across mirror + main pass and mirror sees fresh map (got ${updateShadowCalls})`,
  );
  check(mirrorPassCount === 1, 'F5a: mirror pass executed cleanly');
  check(view.getPerfStats().shadowBakeCount === 1, 'F5a/C1: shadowBakeCount === 1 when mirror consumed the pending bake');
  check(view.getPerfStats().activeMirrors === 1, 'F5a: activeMirrors === 1 reported from planarMirrors.render()');

  // 20 subsequent static renders (simulating orbit/walk camera changes) -> 0 extra shadow bakes!
  for (let i = 0; i < 20; i++) {
    view.setCamera(i * 5, 65, 4);
    view.jumpCameraToGoal();
    view.render();
  }
  check(
    updateShadowCalls === 1 && view.getPerfStats().shadowBakeCount === 1,
    `F5a: 20 static orbit renders + 20 mirror passes cause 0 extra shadow bakes (got ${updateShadowCalls})`,
  );

  // invalidateShadowMap() marks per-light needsUpdate = true and bumps shadowInvalidationCount -> exactly 1 bake.
  const invBefore = view.getPerfStats().shadowInvalidationCount;
  view.invalidateShadowMap();
  check(
    studioKey.shadow.autoUpdate === false && studioKey.shadow.needsUpdate === true,
    'F5a: invalidateShadowMap keeps autoUpdate=false and sets per-light needsUpdate=true',
  );
  view.render();
  view.render();
  check(
    updateShadowCalls === 2 &&
      view.getPerfStats().shadowBakeCount === 2 &&
      view.getPerfStats().shadowInvalidationCount === invBefore + 1,
    'F5a: invalidateShadowMap triggers exactly 1 rebake and tracks shadowInvalidationCount',
  );

  // Dynamically added shadow-casting light (default autoUpdate = true) gets locked automatically and bakes once.
  const dynLight = new THREE.DirectionalLight(0xffffff, 1.2);
  dynLight.castShadow = true;
  assert.strictEqual(dynLight.shadow.autoUpdate, true);
  view.scene.add(dynLight);
  view.render();
  view.render();
  view.render();
  check(
    dynLight.shadow.autoUpdate === false &&
      updateShadowCalls === 3 &&
      view.getPerfStats().shadowBakeCount === 3,
    `F5a: dynamically added light is auto-locked and baked exactly 1x (got ${updateShadowCalls})`,
  );

  // C2: WebGPU getPerfStats accumulates multi-pass drawCalls/triangles, restores autoReset,
  // and retains the snapshot even after an idle WebGPU `_animation` loop calls info.reset()!
  check(
    autoResetDuringRender === false && lastBackendRenderer.info.autoReset === true,
    'C2: render() temporarily disables info.autoReset to accumulate passes and restores it in finally',
  );
  lastBackendRenderer.info.reset(); // mimic idle WebGPU _animation rAF reset -> 0
  const stats = view.getPerfStats();
  check(
    stats.drawCalls === 47 &&
      stats.triangles === 18500 &&
      stats.textures === 14 &&
      stats.geometries === 9 &&
      stats.backend === 'webgpu' &&
      stats.qualityTier === 0 &&
      stats.qualityPreset === 'auto' &&
      stats.shadowCastingLights === 2 &&
      stats.activeLights >= 2,
    'C2/getPerfStats: preserves multi-pass WebGPU drawCalls/triangles across idle info.reset()',
  );
  // Minor #8: shadowCastingLights is 0 when renderer.shadowMap.enabled is false.
  lastBackendRenderer.shadowMap.enabled = false;
  check(
    view.getPerfStats().shadowCastingLights === 0,
    'getPerfStats: gates shadowCastingLights on renderer.shadowMap.enabled',
  );
  lastBackendRenderer.shadowMap.enabled = true;

  // Real PlanarMirrorControllerCore.render():
  // - pending bake (needsUpdate=true): mirrors + main pass together bake ONCE total (mirror gets fresh shadows!).
  // - clean frame (needsUpdate=false, even if autoUpdate=true): mirror triggers 0 bakes & never pollutes shadowMap.
  {
    const mScene = new THREE.Scene();
    const mLight = new THREE.DirectionalLight(0xffffff, 2);
    mLight.castShadow = true;
    lockLightShadow(mLight, true); // pending bake: autoUpdate=false, needsUpdate=true
    mScene.add(mLight);
    const geo = new THREE.PlaneGeometry(4, 4);
    const mat = new THREE.MeshStandardMaterial({roughness: 0.05, metalness: 0.9});
    const mirrorMesh = new THREE.Mesh(geo, mat);
    mirrorMesh.name = 'WallMirror';
    mirrorMesh.position.set(0, 2, -3);
    mirrorMesh.userData = {xr: {planarMirror: {resolution: 128, roughness: 0.05, maxDistance: 20}}};
    mScene.add(mirrorMesh);
    const mgr = new PlanarMirrorControllerCore(THREE as any);
    assert.strictEqual(mgr.collectFromScene(mScene), 1);
    const wgShadowMap: Record<string, unknown> = {enabled: true};
    let mirrorShadowBakes = 0;
    let mirrorRenderCalls = 0;
    const fakeWGRenderer: any = {
      isWebGPURenderer: false,
      shadowMap: wgShadowMap,
      autoClear: true,
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      clear: () => {},
      capabilities: {maxTextureSize: 4096, getMaxAnisotropy: () => 4},
      render: (sc: THREE.Scene) => {
        mirrorRenderCalls++;
        simulateWebGPUShadowPass(sc, () => {
          mirrorShadowBakes++;
        });
      },
    };
    const cam = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
    cam.position.set(0, 2, 2);
    cam.lookAt(0, 2, -3);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    mgr.render(fakeWGRenderer, mScene, cam, false, false);
    // Followed by main pass: must reuse the mirror's bake (still 1 total!).
    fakeWGRenderer.render(mScene, cam);
    check(
      mirrorRenderCalls >= 2 &&
        mirrorShadowBakes === 1 &&
        mLight.shadow.map != null &&
        mLight.shadow.autoUpdate === false &&
        mLight.shadow.needsUpdate === false &&
        !('autoUpdate' in wgShadowMap) &&
        !('needsUpdate' in wgShadowMap),
      `C1: real PlanarMirrorControllerCore.render() + main pass bake 1x total for pending shadow (got ${mirrorShadowBakes}), mirror gets fresh shadows, and shadowMap stays unpolluted`,
    );
    // Clean shadow (even with autoUpdate=true) triggers 0 bakes during mirror pass!
    mLight.shadow.autoUpdate = true;
    mLight.shadow.needsUpdate = false;
    mgr.invalidate();
    const bakesBeforeClean = mirrorShadowBakes;
    mgr.render(fakeWGRenderer, mScene, cam, false, false);
    check(
      mirrorShadowBakes === bakesBeforeClean && mLight.shadow.autoUpdate === true,
      'C1: clean shadow triggers 0 bakes during mirror pass even when light had autoUpdate=true',
    );
    mgr.dispose();
  }

  // Spurious turntableSwing pan when camera is inside room -> no invalidation;
  // M6: when turntableRotation !== 0 (model rotated in world space), still invalidates even if studioKeyLight.castShadow=false!
  {
    (view as any).autoRotate = true;
    (view as any).turntableRotation = 0;
    (view as any).bounds = {min: [-10, 0, -10], max: [10, 4, 10], center: [0, 2, 0], radius: 12};
    (view as any).customTarget = [1, 1.6, 1];
    (view as any).currDistance = 0.5;
    (view as any).currPhi = Math.PI / 2;
    (view as any).currTheta = 0;
    (view as any).lastShadowSwing = {x: 0, z: 0, pad: 0};
    const invBeforePan = view.getPerfStats().shadowInvalidationCount;
    view.render();
    check(
      view.getPerfStats().shadowInvalidationCount === invBeforePan,
      'F5a: panning inside room with autoRotate enabled does not spuriously invalidate shadow maps',
    );
    // M6: rotated turntable + studioKeyLight.castShadow=false still invalidates authored shadow casters.
    studioKey.castShadow = false;
    (view as any).turntableRotation = 0.5;
    (view as any).customTarget = [2, 1.6, 1];
    (view as any).lastShadowSwing = {x: 0, z: 0, pad: 0};
    const invBeforeRot = view.getPerfStats().shadowInvalidationCount;
    view.render();
    check(
      view.getPerfStats().shadowInvalidationCount > invBeforeRot,
      'M6: turntableSwing with turntableRotation !== 0 still invalidates even when studioKeyLight.castShadow=false',
    );
    studioKey.castShadow = true;
  }

  // C2: clearScene resets snapshotted drawCalls/triangles to 0.
  view.clearScene();
  check(
    view.getPerfStats().drawCalls === 0 && view.getPerfStats().triangles === 0,
    'C2: clearScene() resets snapshotted drawCalls and triangles to 0',
  );

  // M5: setAdaptiveExposureConfig requests a render.
  let aeCfgRenderRequested = false;
  const origReq = view.requestRender.bind(view);
  view.requestRender = () => {
    aeCfgRenderRequested = true;
    origReq();
  };
  view.setAdaptiveExposureConfig({targetLuminance: 0.22});
  check(aeCfgRenderRequested, 'M5: ThreeJsView.setAdaptiveExposureConfig() calls requestRender()');

  // Check daylight sun gets shadow.autoUpdate = false, and verify no lingering reference issues.
  assert.ok(lastBackendRenderer);
  view.dispose();
}

// ---- 2. F5a WebGL2: no double-counting shadowBakeCount when both shadow.needsUpdate & shadowMap.needsUpdate clear ----
{
  const view = new ThreeJsView(makeFakeContainer(), makeFakeCanvas(), {
    shadowIntensity: 1,
    backendFactory: (canvas) => {
      const stub = createHeadlessFallbackRenderer(canvas, null) as any;
      stub.info = {
        render: {calls: 19, triangles: 4200},
        memory: {textures: 5, geometries: 3},
      };
      stub.render = (scene: THREE.Scene) => {
        // Mirrors WebGLShadowMap.render(): returns early when lights.length === 0
        // (e.g. PMREM bake scenes), otherwise clears both per-light and renderer needsUpdate.
        if (stub.shadowMap.autoUpdate || stub.shadowMap.needsUpdate) {
          let baked = 0;
          simulateWebGPUShadowPass(scene, () => {
            baked++;
          });
          if (baked > 0) stub.shadowMap.needsUpdate = false;
        }
      };
      return {
        renderer: stub,
        ready: Promise.resolve(),
        backendType: 'webgl2',
      };
    },
  } as any);
  view.render();
  view.render();
  const s = view.getPerfStats();
  check(
    s.shadowBakeCount === 1 && s.drawCalls === 19 && s.backend === 'webgl2',
    `F5a/stats: WebGL2 counts 1 bake (no double-count) and reads info.render.calls (${s.drawCalls})`,
  );
  view.dispose();
}

// ---- 3. Adaptive exposure: 250ms cadence, settled idle skip, lighting/camera wake, & zero shadow bakes ----
{
  installLightingRuntime();
  const host = getSharedRegistry().lightingRuntimeHost!;
  assert.ok(host, 'lightingRuntimeHost installed');
  check(ADAPTIVE_EXPOSURE_METER_INTERVAL_MS === 250, 'adaptive exposure meter interval is 250 ms');

  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight(0xffffff, 2.5);
  sun.castShadow = true;
  lockLightShadow(sun, true); // pending bake must NOT be consumed by metering!
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 1.6, 3);
  camera.updateMatrixWorld(true);

  let meterRenders = 0;
  let meterShadowBakes = 0;
  let shadowInv = 0;
  let exp = 1.0;
  let td: number | null = 12;
  const renderer: any = {
    toneMapping: THREE.NeutralToneMapping,
    toneMappingExposure: 1.0,
    shadowMap: {enabled: true, autoUpdate: false, needsUpdate: true},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    render: (sc: THREE.Scene) => {
      meterRenders++;
      simulateWebGPUShadowPass(sc, () => {
        meterShadowBakes++;
      });
      if (renderer.shadowMap.autoUpdate || renderer.shadowMap.needsUpdate) {
        meterShadowBakes++;
      }
    },
    readRenderTargetPixels: (_rt: any, _x: number, _y: number, w: number, h: number, buf: Uint8Array) => {
      // Mid-grey (~118 sRGB -> ~0.18 linear -> target ~1.0)
      for (let i = 0; i < w * h * 4; i += 4) {
        buf[i] = 118;
        buf[i + 1] = 118;
        buf[i + 2] = 118;
        buf[i + 3] = 255;
      }
    },
  };
  const bridge = {
    d: () => false,
    si: () => shadowInv,
    setMoodExp: () => {},
    setExp: (v: number) => {
      exp = v;
    },
    applyExp: () => {},
    td: () => td,
    sa: () => 145,
    dl: () => 'auto',
    setDlEnv: () => {},
    setStudioVis: () => {},
    applySms: (l: any, sz: number) => {
      l?.shadow?.mapSize?.set?.(sz, sz);
    },
    am: () => null,
    setAm: () => {},
    tr: () => null,
    setTr: () => {},
    setTd: (v: number | null) => {
      td = v;
    },
    setSa: () => {},
    setDl: () => {},
    sc: () => null,
    em: () => null,
    ac: () => null,
    no: () => [],
    reapply: () => {},
    ce: () => false,
    he: () => false,
    cs: () => true,
    applyEnv: () => {},
    sl: () => [],
    sf: () => [],
    oe: () => new Map(),
    gr: () => null,
    mo: () => [],
    pg: () => null,
    es: () => null,
    invMirrors: () => {},
  };
  const fakeViewer: any = {
    renderer,
    scene,
    camera,
    gl: null,
    bounds: {center: [0, 0, 0], radius: 5},
    shadowMaps: 'auto',
    getShadowMapSize: () => 1024,
    getLightingBridge: () => bridge,
  };
  const fakeT: any = {
    ...THREE,
    resolveShadowFilterConfig: () => ({radius: 1.5, blurSamples: 8}),
    computeDirectionalShadowNormalBias: () => 0.015,
  };

  // Daylight rig sun has shadow.autoUpdate = false and needsUpdate = true.
  host.applyDaylight(fakeViewer, fakeT);
  check(
    fakeViewer.daylightSun?.shadow?.autoUpdate === false &&
      fakeViewer.daylightSun?.shadow?.needsUpdate === true,
    'F5a: procedural daylight sun is created with shadow.autoUpdate=false and needsUpdate=true',
  );

  // Stub performance.now for deterministic cadence assertions.
  const origPerfNow = performance.now.bind(performance);
  let fakeNow = 1000;
  (performance as any).now = () => fakeNow;
  try {
    host.setExposure(fakeViewer, 'auto');
    // First call at t=1000 meters immediately.
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(
      meterRenders === 1 &&
        meterShadowBakes === 0 &&
        sun.shadow.autoUpdate === false &&
        sun.shadow.needsUpdate === true &&
        renderer.shadowMap.needsUpdate === true,
      'adaptive exposure: meters on first frame with 0 shadow bakes and preserves pending needsUpdate',
    );
    // At t=1150 (+150ms < 250ms), skips metering!
    fakeNow = 1150;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 1, 'adaptive exposure: skips metering before 250 ms interval');

    // Step controller to settled state.
    const ae = host.getAdaptiveExposure(fakeViewer);
    for (let i = 0; i < 80; i++) ae.step(0.1);
    assert.strictEqual(ae.settled, true);

    // At t=2000 (+1000ms >= 250ms), settled with unchanged camera & lighting -> skips 16x16 render!
    fakeNow = 2000;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    fakeNow = 3000;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 1, 'adaptive exposure: skips 16x16 re-render when settled with unchanged camera/scene');

    // Camera move -> re-meters immediately!
    camera.position.set(2, 1.6, 3);
    camera.updateMatrixWorld(true);
    fakeNow = 3016;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 2, 'adaptive exposure: re-meters immediately when camera moves');

    // Shadow/scene invalidation after 250ms -> re-meters!
    for (let i = 0; i < 80; i++) ae.step(0.1);
    shadowInv++;
    fakeNow = 3300;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 3, 'adaptive exposure: re-meters when scene/shadow revision changes');
    // M6: onShadowMapSizeChanged only dirties sun shadow when mapSize actually changes.
    fakeViewer.daylightSun.shadow.needsUpdate = false;
    host.onShadowMapSizeChanged(fakeViewer, 1024, fakeT);
    const unchangedClean = fakeViewer.daylightSun.shadow.needsUpdate === false;
    host.onShadowMapSizeChanged(fakeViewer, 2048, fakeT);
    check(
      unchangedClean && fakeViewer.daylightSun.shadow.needsUpdate === true,
      'M6: onShadowMapSizeChanged leaves sun shadow clean on same size and dirties on resize',
    );

    // M5: post-invalidation (e.g. setMood / setAdaptiveExposureConfig / setSunAzimuth) bypasses 250ms cooldown.
    for (let i = 0; i < 80; i++) ae.step(0.1);
    check(host.needsAdaptiveExposureFrame(fakeViewer) === false, 'M5: settled with unchanged sig -> needsAdaptiveExposureFrame=false');
    host.setMood(fakeViewer, 'dusk', fakeT);
    check(host.needsAdaptiveExposureFrame(fakeViewer) === true, 'M5: setMood triggers needsAdaptiveExposureFrame=true');
    fakeNow = 3316; // only +16ms < 250ms cooldown!
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 4, 'M5: post-invalidation meter bypasses 250 ms cooldown and runs immediately');

    // M5: scene.environment identity change + camera move inside cooldown keep needsAdaptiveExposureFrame=true until metered.
    for (let i = 0; i < 80; i++) ae.step(0.1);
    (scene as any).environment = {id: 777};
    fakeNow = 3350; // inside 250ms cooldown
    check(host.needsAdaptiveExposureFrame(fakeViewer) === true, 'M5: scene.environment swap wakes needsAdaptiveExposureFrame');
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 4 && host.needsAdaptiveExposureFrame(fakeViewer) === true, 'M5: stays pending during cooldown without early re-render');
    fakeNow = 3600;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 5, 'M5: meters new scene.environment once cooldown elapses');

    // M5: hasRunningClampedAnim keeps adaptive exposure metering active.
    for (let i = 0; i < 80; i++) ae.step(0.1);
    fakeViewer.hasRunningClampedAnim = () => true;
    fakeNow = 3900;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(meterRenders === 6, 'M5: hasRunningClampedAnim() triggers periodic metering');
    fakeViewer.hasRunningClampedAnim = undefined;

    // M5: WebGL2 PBO drain while settled drains fence without issuing a new 16x16 render.
    let pboSignaled = false;
    let fenceSeq = 1;
    const pboGl: any = {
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
      fenceSync: () => ({id: fenceSeq++}),
      deleteSync: () => {},
      clientWaitSync: () => (pboSignaled ? 0x911c : 0x911b),
      getBufferSubData: (_t: number, _o: number, dst: Uint8Array) => {
        for (let i = 0; i < dst.length; i += 4) {
          dst[i] = 118; dst[i + 1] = 118; dst[i + 2] = 118; dst[i + 3] = 255;
        }
      },
    };
    fakeViewer.gl = pboGl;
    for (let i = 0; i < 80; i++) ae.step(0.1);
    host.setSunAzimuth(fakeViewer, 210, fakeT);
    fakeNow = 4000;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT); // enqueues 1 PBO fence (meterRenders = 7)
    for (let i = 0; i < 80; i++) ae.step(0.1);
    check(
      meterRenders === 7 && host.needsAdaptiveExposureFrame(fakeViewer) === true,
      'M5: pending WebGL2 PBO fence keeps needsAdaptiveExposureFrame=true while settled',
    );
    fakeNow = 4300; // even past 250ms, settled + unchanged sig only drains without re-rendering!
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    check(
      meterRenders === 7 && host.needsAdaptiveExposureFrame(fakeViewer) === true,
      'M5: unsignaled PBO poll does not enqueue another 16x16 render',
    );
    pboSignaled = true;
    fakeNow = 4316;
    host.stepAdaptiveExposure(fakeViewer, 0.016, fakeT);
    for (let i = 0; i < 80; i++) ae.step(0.1);
    check(
      meterRenders === 7 && host.needsAdaptiveExposureFrame(fakeViewer) === false,
      'M5: signaled PBO drains cleanly with 0 extra renders and returns to idle',
    );
    assert.ok(Number.isFinite(exp));
  } finally {
    (performance as any).now = origPerfNow;
    host.onDispose(fakeViewer);
  }
}

// ---- 4. F5b: AO config default medium -> halfRes: true, high -> halfRes: false ----
{
  const h = (attrs: Record<string, string>) => ({getAttribute: (k: string) => attrs[k] ?? null});
  check(
    resolveScreenSpaceAOConfig(h({'ambient-occlusion': 'gtao', 'ambient-occlusion-quality': 'low'}), 5).halfRes === true &&
      resolveScreenSpaceAOConfig(h({'ambient-occlusion': 'gtao'}), 5).halfRes === true &&
      resolveScreenSpaceAOConfig(h({'ambient-occlusion': 'gtao', 'ambient-occlusion-quality': 'high'}), 5).halfRes === false,
    'F5b: resolveScreenSpaceAOConfig uses halfRes=true for low/medium and false for high',
  );
}

// ---- 5. Walkthrough idle sleep, wake-on-input, cached headroom, & instanced union AABB ----
{
  const floorPositions = new Float32Array([
    -10, 0, -10, -10, 0, 10, 10, 0, 10,
    -10, 0, -10, 10, 0, 10, 10, 0, -10,
  ]);
  const floorMesh = {
    name: 'Floor',
    visible: true,
    transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    primitives: [{positions: floorPositions}],
  };
  let wakeCount = 0;
  let sceneRev = 0;
  const fakeViewer: any = {
    meshes: [floorMesh],
    bounds: {min: [-10, 0, -10], max: [10, 4, 10], center: [0, 2, 0], radius: 10},
    playingAnimation: false,
    getShadowInvalidationCount: () => sceneRev,
    setCamera: () => {},
    setTarget: () => {},
    jumpCameraToGoal: () => {},
    getCameraOrbit: () => ({theta: 0, phi: Math.PI / 2, radius: 1}),
    requestRender: () => {
      wakeCount++;
    },
    projectPointToScreen: () => ({x: 100, y: 100, visible: true}),
  };
  const fakeHost: any = {
    viewer: fakeViewer,
    getAttribute: (n: string) => (n === 'navigation' ? 'walkthrough' : n === 'camera-start' ? '0 0 0 0 0' : null),
    hasAttribute: (n: string) => n === 'navigation' || n === 'camera-start',
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  const ctrl = new WalkthroughController(fakeHost);
  ctrl.onModelLoaded(fakeViewer);
  // One settle step initializes and settles on the floor.
  ctrl.step(fakeViewer, 0.016);
  ctrl.step(fakeViewer, 0.016);
  check(
    ctrl.needsContinuousFrame(fakeViewer) === false,
    'walkthrough: needsContinuousFrame returns false when settled idle in walkthrough mode',
  );

  // Repeated idle step() reuses cached headroom without re-raycasting.
  let headroomCalls = 0;
  const origMeasure = ctrl.measureHeadroom.bind(ctrl);
  ctrl.measureHeadroom = (...args: any[]) => {
    headroomCalls++;
    return (origMeasure as any)(...args);
  };
  ctrl.step(fakeViewer, 0.016);
  ctrl.step(fakeViewer, 0.016);
  ctrl.step(fakeViewer, 0.016);
  check(headroomCalls === 0, `walkthrough: settled step() reuses cached headroom (got ${headroomCalls} calls)`);
  sceneRev++;
  ctrl.step(fakeViewer, 0.016);
  check(headroomCalls === 1, 'walkthrough: headroom cache invalidates when scene revision changes');

  // KeyDown wakes viewer and activates needsContinuousFrame.
  const wakesBeforeKey = wakeCount;
  (ctrl as any).onKeyDown({code: 'KeyW', defaultPrevented: false, isComposing: false, repeat: false, metaKey: false, ctrlKey: false, altKey: false});
  check(
    ctrl.needsContinuousFrame(fakeViewer) === true && wakeCount > wakesBeforeKey,
    'walkthrough: holding KeyW sets needsContinuousFrame=true and wakes viewer',
  );
  ctrl.step(fakeViewer, 0.1);
  (ctrl as any).onKeyUp({code: 'KeyW', altKey: false});
  check(ctrl.needsContinuousFrame(fakeViewer) === true, 'walkthrough: residual velocity keeps loop active');
  for (let i = 0; i < 60; i++) ctrl.step(fakeViewer, 0.05);
  check(ctrl.needsContinuousFrame(fakeViewer) === false, 'walkthrough: returns to idle after velocity damps');

  // Crouch animation wakes & sleeps once finished.
  const wakesBeforeCrouch = wakeCount;
  ctrl.setCrouching(true);
  check(ctrl.needsContinuousFrame(fakeViewer) === true && wakeCount > wakesBeforeCrouch, 'walkthrough: crouch wakes loop');
  for (let i = 0; i < 60; i++) ctrl.step(fakeViewer, 0.05);
  check(ctrl.needsContinuousFrame(fakeViewer) === false, 'walkthrough: sleeps after crouch eye-height finishes');
  ctrl.setCrouching(false);
  for (let i = 0; i < 60; i++) ctrl.step(fakeViewer, 0.05);

  // Jump (airborne) wakes & sleeps after landing.
  const wakesBeforeJump = wakeCount;
  assert.strictEqual(ctrl.jump(), true);
  check(ctrl.needsContinuousFrame(fakeViewer) === true && wakeCount > wakesBeforeJump, 'walkthrough: jump wakes loop');
  for (let i = 0; i < 80; i++) ctrl.step(fakeViewer, 0.05);
  check(ctrl.needsContinuousFrame(fakeViewer) === false, 'walkthrough: sleeps after landing');

  // Glide / glideRing / bookmarkTransition / dragging / activeTouches / animated platform.
  (ctrl as any).dragging = true;
  check(ctrl.needsContinuousFrame(fakeViewer) === true, 'walkthrough: dragging -> true');
  (ctrl as any).dragging = false;
  (ctrl as any).glideRing = {point: [0, 0, 0], elapsed: 0, duration: 0.45};
  check(ctrl.needsContinuousFrame(fakeViewer) === true, 'walkthrough: glideRing -> true');
  (ctrl as any).glideRing = null;
  ctrl.setBookmarks([{name: 'Entry', position: [3, 0, 0], yawDeg: 45, pitchDeg: 0}]);
  const wakesBeforeBm = wakeCount;
  ctrl.goToBookmark('Entry', {duration: 0.5});
  check(ctrl.needsContinuousFrame(fakeViewer) === true && wakeCount > wakesBeforeBm, 'walkthrough: bookmarkTransition wakes loop');
  for (let i = 0; i < 20; i++) ctrl.step(fakeViewer, 0.05);
  check(ctrl.needsContinuousFrame(fakeViewer) === false, 'walkthrough: sleeps after bookmarkTransition ends');

  // Animated standing platform keeps needsContinuousFrame true.
  fakeViewer.playingAnimation = true;
  check(ctrl.needsContinuousFrame(fakeViewer) === true, 'walkthrough: standing on animated platform -> true');
  fakeViewer.playingAnimation = false;

  // M1: dt === 0 tick must NOT drop pending needsSettleStep.
  ctrl.teleportTo(1, 0, 1, 0, 0);
  check(ctrl.needsContinuousFrame(fakeViewer) === true, 'M1: teleportTo sets needsSettleStep');
  ctrl.step(fakeViewer, 0);
  check(ctrl.needsContinuousFrame(fakeViewer) === true, 'M1: dt===0 preserves pending needsSettleStep');
  ctrl.step(fakeViewer, 0.016);
  check(ctrl.needsContinuousFrame(fakeViewer) === false, 'M1: dt>0 clears needsSettleStep once settled');

  // M2: auto-open doors flushes on settle tick (teleportTo) and motion stop even when dt < 0.12s.
  let autoOpenFlushes = 0;
  const origAutoOpen = (ctrl as any).stepAutoOpenDoors.bind(ctrl);
  (ctrl as any).stepAutoOpenDoors = (...args: any[]) => {
    autoOpenFlushes++;
    return origAutoOpen(...args);
  };
  (ctrl as any).autoOpenRadius = 2.0;
  (ctrl as any).autoOpenAccum = 0;
  ctrl.teleportTo(2, 0, 0, 0, 0);
  ctrl.step(fakeViewer, 0.016); // < 0.12s
  check(autoOpenFlushes === 1, `M2: auto-open doors flushed on teleportTo settle tick (got ${autoOpenFlushes})`);
  (ctrl as any).autoOpenAccum = 0;
  (ctrl as any).velX = 0.005; // damps immediately to 0 -> wasMoving && !isMoving()
  ctrl.step(fakeViewer, 0.016);
  check(autoOpenFlushes === 2, `M2: auto-open doors flushed when motion stops below 0.12s (got ${autoOpenFlushes})`);
  (ctrl as any).autoOpenRadius = 0;

  // M3: onBlur with held crouch-hold key wakes viewer & keeps loop active through eye recovery;
  // ending a 2-finger pinch sets needsSettleStep and wakes viewer.
  (ctrl as any).onKeyDown({code: 'ControlLeft', defaultPrevented: false, isComposing: false, repeat: false, metaKey: false, ctrlKey: true, altKey: false});
  for (let i = 0; i < 60; i++) ctrl.step(fakeViewer, 0.05);
  const wakesBeforeBlur = wakeCount;
  (ctrl as any).onBlur();
  check(
    ctrl.needsContinuousFrame(fakeViewer) === true && wakeCount > wakesBeforeBlur,
    'M3: onBlur clears held keys, queues settle step, and wakes viewer for hold-crouch recovery',
  );
  ctrl.step(fakeViewer, 0.016);
  check(ctrl.needsContinuousFrame(fakeViewer) === true, 'M3: loop stays active while recovering eye height after blur');
  for (let i = 0; i < 60; i++) ctrl.step(fakeViewer, 0.05);
  check(ctrl.needsContinuousFrame(fakeViewer) === false, 'M3: sleeps once eye height recovers after blur');

  (ctrl as any).activeTouches.set(1, {x: 0, y: 0});
  (ctrl as any).activeTouches.set(2, {x: 20, y: 0});
  const wakesBeforePinchEnd = wakeCount;
  (ctrl as any).onPointerUp({pointerType: 'touch', pointerId: 2});
  (ctrl as any).activeTouches.clear();
  check(
    ctrl.needsContinuousFrame(fakeViewer) === true && wakeCount > wakesBeforePinchEnd,
    'M3: ending a 2-finger pinch queues settle step and wakes viewer',
  );
  ctrl.step(fakeViewer, 0.016);

  // Fly mode also sleeps when settled!
  ctrl.setFlightMode(true);
  ctrl.step(fakeViewer, 0.016);
  check(ctrl.needsContinuousFrame(fakeViewer) === false, 'walkthrough: settled fly mode sleeps at 0% GPU');

  // Plugin delegate works cleanly too.
  assert.strictEqual(walkthroughPlugin.needsContinuousFrame?.({}), false);
  ctrl.dispose();
}

// ---- 6. Instanced-mesh aggregate AABB rejection + THREE.InstancedMesh hydration bounds ----
{
  const unitTri = new Float32Array([
    -0.5, 0, 0, 0.5, 0, 0, 0, 1, 0,
  ]);
  const count = 230;
  const raw = new Float32Array(count * 16);
  for (let i = 0; i < count; i++) {
    const o = i * 16;
    raw[o] = 1;
    raw[o + 5] = 1;
    raw[o + 10] = 1;
    raw[o + 15] = 1;
    // Place all 230 "oaks" far away at x = 100..329, z = 100.
    raw[o + 12] = 100 + i;
    raw[o + 13] = 0;
    raw[o + 14] = 100;
  }
  let arrayReads = 0;
  const trackedArr = new Proxy(raw, {
    get(target, prop) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) arrayReads++;
      return Reflect.get(target, prop, target);
    },
  });
  const instMatrix = {array: trackedArr, version: 1};
  const oakMesh = {
    name: 'BackgroundOaks',
    visible: true,
    transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    object3d: {isInstancedMesh: true, count, instanceMatrix: instMatrix},
    primitives: [{positions: unitTri}],
  };

  // First miss builds cached union box once.
  const miss1 = raycastWalkthroughScene([oakMesh], [0, 0.5, 0], [0, 0, -1], 50, 'all');
  assert.strictEqual(miss1, null);
  const readsAfterWarm = arrayReads;
  // Subsequent misses MUST do 0 per-instance reads!
  for (let k = 0; k < 10; k++) {
    const m = raycastWalkthroughScene([oakMesh], [0, 0.5, 0], [0, 0, -1], 50, 'all');
    assert.strictEqual(m, null);
  }
  check(
    arrayReads === readsAfterWarm,
    `walkthrough raycast: union AABB skips all 230 instances on miss (0 extra reads vs ${readsAfterWarm} warm reads)`,
  );

  // Ray aimed straight at instance #42 (x=142, y=0.25, z=100) still hits with instanceId=42!
  const hit = raycastWalkthroughScene([oakMesh], [142, 0.25, 95], [0, 0, 1], 20, 'all');
  check(hit !== null && hit.instanceId === 42, `walkthrough raycast: hits instanced mesh #42 (got ${hit?.instanceId})`);

  // Moving instance #7 to (0, 0, -5) and bumping version invalidates union cache and hits #7!
  raw[7 * 16 + 12] = 0;
  raw[7 * 16 + 13] = 0;
  raw[7 * 16 + 14] = -5;
  instMatrix.version = 2;
  const hitMoved = raycastWalkthroughScene([oakMesh], [0, 0.25, 0], [0, 0, -1], 20, 'all');
  check(hitMoved !== null && hitMoved.instanceId === 7, 'walkthrough raycast: version bump invalidates union AABB cache');

  // Plain-array fallback (no `version`) invalidates when midpoint instance Y translation changes.
  const plainArr = new Float32Array(3 * 16);
  for (let i = 0; i < 3; i++) {
    const o = i * 16;
    plainArr[o] = plainArr[o + 5] = plainArr[o + 10] = plainArr[o + 15] = 1;
    plainArr[o + 12] = 0;
    plainArr[o + 13] = 50;
    plainArr[o + 14] = -5;
  }
  const plainMesh = {
    name: 'PlainInst',
    visible: true,
    transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    object3d: {isInstancedMesh: true, count: 3, instanceMatrix: {array: plainArr}},
    primitives: [{positions: unitTri}],
  };
  assert.strictEqual(raycastWalkthroughScene([plainMesh], [0, 0.25, 0], [0, 0, -1], 20, 'all'), null);
  plainArr[1 * 16 + 13] = 0; // move midpoint instance Y from 50 -> 0
  const plainHit = raycastWalkthroughScene([plainMesh], [0, 0.25, 0], [0, 0, -1], 20, 'all');
  check(plainHit !== null && plainHit.instanceId === 1, 'walkthrough raycast: plain-array fallback detects midpoint Y change');

  // Hydration computes boundingBox and boundingSphere on EXT_mesh_gpu_instancing InstancedMeshes.
  const posBytes = new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0]);
  const transBytes = new Float32Array([10, 0, 0, 30, 0, 0]);
  const bin = new Uint8Array(posBytes.byteLength + transBytes.byteLength);
  bin.set(new Uint8Array(posBytes.buffer), 0);
  bin.set(new Uint8Array(transBytes.buffer), posBytes.byteLength);
  const gltf: any = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0]}],
    nodes: [
      {
        name: 'Trees',
        mesh: 0,
        extensions: {EXT_mesh_gpu_instancing: {attributes: {TRANSLATION: 1}}},
      },
    ],
    meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
    accessors: [
      {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.5, 0, 0], max: [0.5, 1, 0]},
      {bufferView: 1, componentType: 5126, count: 2, type: 'VEC3'},
    ],
    bufferViews: [
      {buffer: 0, byteOffset: 0, byteLength: posBytes.byteLength},
      {buffer: 0, byteOffset: posBytes.byteLength, byteLength: transBytes.byteLength},
    ],
    buffers: [{byteLength: bin.byteLength}],
  };
  const hydrated = hydrateGLBDataToThree({gltf, bin} as any, THREE);
  let foundInst: THREE.InstancedMesh | null = null;
  hydrated.scene.traverse((o: THREE.Object3D) => {
    if ((o as THREE.InstancedMesh).isInstancedMesh) foundInst = o as THREE.InstancedMesh;
  });
  check(
    foundInst !== null &&
      (foundInst as THREE.InstancedMesh).boundingBox !== null &&
      (foundInst as THREE.InstancedMesh).boundingSphere !== null &&
      (foundInst as THREE.InstancedMesh).boundingBox!.max.x >= 30.49,
    'hydrateGLBDataToThree: precomputes boundingBox and boundingSphere on InstancedMesh',
  );
  hydrated.dispose();
}

// ---- 7. getPerfStats(): consecutive-rAF EMA ignores wake-from-idle gaps ----
{
  const g = globalThis as any;
  const prevRaf = g.requestAnimationFrame;
  const prevCaf = g.cancelAnimationFrame;
  let nextId = 1;
  const pending = new Map<number, (t: number) => void>();
  g.requestAnimationFrame = (cb: (t: number) => void) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  };
  g.cancelAnimationFrame = (id: number) => {
    pending.delete(id);
  };
  const flushRaf = (t: number) => {
    const entries = Array.from(pending.entries());
    pending.clear();
    for (const [, cb] of entries) cb(t);
  };

  let keepRunning = true;
  const reg = getSharedRegistry();
  const testPlugin = {
    name: '__perf_test_raf_probe__',
    needsContinuousFrame: () => keepRunning,
  };
  reg.plugins.push(testPlugin);
  const view = new ThreeJsView(makeFakeContainer(), makeFakeCanvas(), {
    backendFactory: (canvas) => {
      const stub = createHeadlessFallbackRenderer(canvas, null) as any;
      return {renderer: stub, ready: Promise.resolve(), backendType: 'webgl2'};
    },
  } as any);
  view.renderer.setPixelRatio(2);
  try {
    view.start();
    // 3 consecutive active ticks spaced by 20 ms -> frameMs = 20, fps = 50.
    flushRaf(100);
    flushRaf(120);
    keepRunning = false; // go idle after t=140
    flushRaf(140);
    assert.strictEqual(view.isIdle(), true);
    const s1 = view.getPerfStats();
    check(
      Math.abs(s1.frameMs - 20) < 1e-6 &&
        Math.abs(s1.fps - 50) < 1e-6 &&
        s1.dpr === 2 &&
        s1.dynamicDprScale === 1 &&
        s1.renderSubmitMs >= 0,
      `getPerfStats: consecutive active rAF gives frameMs=${s1.frameMs}, fps=${s1.fps}, dpr=${s1.dpr}`,
    );

    // Wake after a 10,000 ms idle gap -> MUST NOT pollute frameMs/fps!
    keepRunning = true;
    view.requestRender();
    flushRaf(10140);
    const s2 = view.getPerfStats();
    check(
      Math.abs(s2.frameMs - 20) < 1e-6 && Math.abs(s2.fps - 50) < 1e-6,
      `getPerfStats: ignores 10,000 ms wake-from-idle pause (frameMs=${s2.frameMs})`,
    );

    // M7: consecutive active rAF spike > 2000 ms (tab throttle / OS sleep) is ignored,
    // while genuinely slow 500 ms (2 fps) active frame IS captured.
    flushRaf(15140); // +5000ms > 2000ms -> ignored
    check(
      Math.abs(view.getPerfStats().frameMs - 20) < 1e-6,
      `M7: ignores active rAF spike > 2000 ms (frameMs=${view.getPerfStats().frameMs})`,
    );
    keepRunning = false;
    flushRaf(15640); // +500ms <= 2000ms -> 20*0.8 + 500*0.2 = 116
    check(
      Math.abs(view.getPerfStats().frameMs - 116) < 1e-6,
      `M7: captures slow 500 ms active frame in EMA (frameMs=${view.getPerfStats().frameMs})`,
    );

    // ThreeLiveElement.getPerfStats() delegates to viewer or returns null.
    check(
      ThreeLiveElement.prototype.getPerfStats.call({viewer: null}) === null &&
        ThreeLiveElement.prototype.getPerfStats.call({viewer: view})?.dpr === 2,
      'ThreeLiveElement.getPerfStats() delegates to viewer and returns null when detached',
    );
  } finally {
    view.dispose();
    const idx = reg.plugins.indexOf(testPlugin);
    if (idx >= 0) reg.plugins.splice(idx, 1);
    g.requestAnimationFrame = prevRaf;
    g.cancelAnimationFrame = prevCaf;
  }
}

// ---- 8. Shadow cache helper edge cases ----
{
  const detached = {isLight: true, castShadow: true, shadow: {autoUpdate: true, needsUpdate: false}};
  syncSceneStaticShadows(null, false, [detached]);
  check(
    detached.shadow.autoUpdate === false && detached.shadow.needsUpdate === true,
    'syncSceneStaticShadows: locks extra detached lights and marks dirty on first lock',
  );
  detached.shadow.needsUpdate = false;
  syncSceneStaticShadows(null, false, [detached]);
  check(
    detached.shadow.needsUpdate === false,
    'syncSceneStaticShadows: leaves already-locked light clean when markDirty=false',
  );

  // C1: suspendShadowUpdates(clearNeedsUpdate=true) does NOT re-arm needsUpdate if
  // ShadowNode.setupShadow() freshly initialized and baked shadow.map during the pass.
  const freshShadow: {autoUpdate: boolean; needsUpdate: boolean; map: unknown} = {
    autoUpdate: false,
    needsUpdate: true,
    map: null,
  };
  const freshScene = {
    traverse: (cb: (o: any) => void) => cb({isLight: true, castShadow: true, shadow: freshShadow}),
  };
  const restoreFresh = suspendShadowUpdates(freshScene, null, true);
  assert.strictEqual(freshShadow.needsUpdate, false);
  // Simulate ShadowNode.setupShadow() initializing and baking the map once.
  freshShadow.map = {isFirstMap: true};
  freshShadow.needsUpdate = false;
  restoreFresh();
  check(
    freshShadow.needsUpdate === false && freshShadow.autoUpdate === false,
    'C1: suspendShadowUpdates restore avoids double-bake when map was freshly initialized & baked',
  );
}

console.log(`\n🏆 perf_f5ab_test: ${passed} assertions passed.`);
