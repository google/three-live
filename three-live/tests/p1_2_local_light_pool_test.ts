/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Unit and regression tests for P1.2 (`LocalLightPool` WebGPU
 * `FRAME` vs `RENDER` flash fix + forward camera-cone weighting + tight
 * spotlight cone bounding-sphere culling).
 */

import * as assert from 'assert';
import * as THREE from 'three';
import {
  extractFrustumPlanes,
  installLocalLightPool,
  LOCAL_LIGHT_HYSTERESIS_FACTOR,
  LOCAL_LIGHT_REAR_WEIGHT,
  LocalLightPool,
  selectActiveLocalLights,
} from '../src/local-light-pool';
import {ThreeJsView} from '../src/three-js-view';
import {createHeadlessFallbackRenderer} from '../src/three-renderer-backend';

installLocalLightPool();

let passed = 0;
function check(cond: boolean, msg: string): void {
  assert.ok(cond, msg);
  passed++;
  console.log(`  PASS: ${msg}`);
}

function makeFakeContainer(initial: Record<string, string> = {}) {
  const attrs = new Map<string, string>(Object.entries(initial));
  return {
    style: {},
    clientWidth: 640,
    clientHeight: 360,
    getAttribute: (k: string) => (attrs.has(k) ? attrs.get(k)! : null),
    setAttribute: (k: string, v: string) => { attrs.set(k, String(v)); },
    removeAttribute: (k: string) => { attrs.delete(k); },
    hasAttribute: (k: string) => attrs.has(k),
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    prepend: () => {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 640, height: 360}),
  };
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

/**
 * Simulates Three.js r187 `WebGPURenderer` `NodeFrame`:
 *  - `lightPosition()` updates per `RENDER` (`renderId`).
 *  - `AnalyticLightNode` updates per `RENDER` when `obj._lightNode` yields
 *    `updateType === 'render'` (r187 per-render subclass path), and otherwise
 *    caches per `FRAME` (`frameId`, pre-r187 / fallback path).
 */
function makeMockWebGpuView(attrs: Record<string, string> = {}) {
  const container = makeFakeContainer(attrs);
  let nodeFrameUpdateMethodCalls = 0;
  const nodeFrame = {
    frameId: 1,
    renderId: 0,
    deltaTime: 0.016,
    lastTime: 1000,
    update() {
      this.frameId++;
      this.deltaTime = 0.0001;
      this.lastTime = 9999;
      nodeFrameUpdateMethodCalls++;
    },
  };
  const lightNodes = new Map<number, {updateType: string}>();
  const nodeCache = new Map<
    number,
    {frameId: number; renderId: number; intensity: number; colorHex: number}
  >();
  const observedPasses: Array<{
    camera: THREE.Camera;
    frameId: number;
    renderId: number;
    infoFrame: number;
    proxies: Array<{id: number; x: number; y: number; z: number; intensity: number; colorHex: number}>;
  }> = [];

  let mockRenderer: any;
  const view = new ThreeJsView(container as any, makeFakeCanvas(), {
    backendFactory: (canvas: HTMLCanvasElement) => {
      mockRenderer = createHeadlessFallbackRenderer(canvas, null);
      mockRenderer.isWebGPURenderer = true;
      mockRenderer.info = {frame: nodeFrame.frameId, reset: () => {}};
      mockRenderer._nodes = {nodeFrame};
      mockRenderer.render = (scene: THREE.Object3D, cam: THREE.Camera) => {
        nodeFrame.renderId++;
        const proxies: Array<{id: number; x: number; y: number; z: number; intensity: number; colorHex: number}> = [];
        scene.traverseVisible((obj: any) => {
          if (!obj.isLight || !obj.userData?.__tlPoolProxy) return;
          // Position ALWAYS updates per RENDER (`lightPosition` = NodeUpdateType.RENDER).
          const pos = new THREE.Vector3();
          obj.getWorldPosition(pos);
          // Instantiate _lightNode once per proxy (mirrors LightsNode.setupLightsNode).
          let ln = lightNodes.get(obj.id);
          if (!ln) {
            ln = typeof obj._lightNode === 'function' ? new obj._lightNode(obj) : {updateType: 'frame'};
            lightNodes.set(obj.id, ln!);
          }
          const perRender = ln!.updateType === 'render';
          let cached = nodeCache.get(obj.id);
          const stale = !cached || (perRender ? cached.renderId !== nodeFrame.renderId : cached.frameId !== nodeFrame.frameId);
          if (stale) {
            cached = {
              frameId: nodeFrame.frameId,
              renderId: nodeFrame.renderId,
              intensity: obj.intensity,
              colorHex: obj.color.getHex(),
            };
            nodeCache.set(obj.id, cached);
          }
          proxies.push({
            id: obj.id,
            x: pos.x,
            y: pos.y,
            z: pos.z,
            intensity: cached!.intensity,
            colorHex: cached!.colorHex,
          });
        });
        observedPasses.push({
          camera: cam,
          frameId: nodeFrame.frameId,
          renderId: nodeFrame.renderId,
          infoFrame: mockRenderer.info.frame,
          proxies,
        });
      };
      return {
        renderer: mockRenderer,
        ready: Promise.resolve(),
        backendType: 'webgpu' as const,
        isWebGPURenderer: true,
      };
    },
  } as any);
  return {
    view,
    renderer: mockRenderer,
    nodeFrame,
    observedPasses,
    getNodeFrameUpdateMethodCalls: () => nodeFrameUpdateMethodCalls,
    resetPasses: () => {
      observedPasses.length = 0;
    },
  };
}

// ---- 1. Pre-r187 / fallback path (usesPerRenderNodes === false): mirror swap, 2-mirror swap,
//         unchanged mirror (0 bumps), deltaTime preservation, info.frame sync & same-tick mutations ----
{
  const {view, renderer, nodeFrame, observedPasses, getNodeFrameUpdateMethodCalls, resetPasses} =
    makeMockWebGpuView();
  view.setMaxActiveLocalLights(1);
  const root = new THREE.Group();
  // Main-camera nearby dim handrail accent at (0, 1, -2), intensity 0.3, warm gold.
  const handrail = new THREE.PointLight(0xffaa33, 0.3, 4, 2);
  handrail.position.set(0, 1, -2);
  // Bright bathroom light behind main camera at (0, 1, +4), intensity 6.0, cool white.
  const bath = new THREE.PointLight(0xccddff, 6.0, 5, 2);
  bath.position.set(0, 1, 4);
  // Second mirror room (hallway) light at (+6, 1, 0), intensity 3.5, range 4.5 (outside mainCam frustum).
  const hall = new THREE.PointLight(0x66ff88, 3.5, 4.5, 2);
  hall.position.set(6, 1, 0);
  root.add(handrail, bath, hall);
  view.scene.add(root);
  root.updateMatrixWorld(true);

  const mainCam = view.camera as THREE.PerspectiveCamera;
  (view as any).updateCameraTransform = () => {};
  mainCam.position.set(0, 1, 0);
  mainCam.lookAt(0, 1, -10);
  mainCam.updateMatrixWorld();

  (view as any).collectSceneLights(root);
  const pool: LocalLightPool = (view as any).localLightPool;
  assert.strictEqual(pool.isActive, true);
  assert.strictEqual(pool.pointSlotCount, 1);
  assert.strictEqual(pool.usesPerRenderNodes, false, 'standard THREE.PointLight without _lightNode uses fallback path');

  // Prime frame 1 cleanly (consumes initial configure dirty flag).
  (view as any).planarMirrors = {count: 0, invalidate: () => {}, dispose: () => {}, render: () => 0};
  view.render();

  // Mirror 1 faces +Z into the bathroom; Mirror 2 faces +X into the hallway!
  const mirrorCam1 = new THREE.PerspectiveCamera(60, 1, 0.1, 40);
  mirrorCam1.position.set(0, 1, 1);
  mirrorCam1.lookAt(0, 1, 10);
  mirrorCam1.updateMatrixWorld();

  const mirrorCam2 = new THREE.PerspectiveCamera(60, 1, 0.1, 40);
  mirrorCam2.position.set(2, 1, 0);
  mirrorCam2.lookAt(10, 1, 0);
  mirrorCam2.updateMatrixWorld();

  // Single mirror pass (Mirror 1 -> Main restore) in one rAF frame.
  (view as any).planarMirrors = {
    count: 1,
    invalidate: () => {},
    dispose: () => {},
    render: (r: any, s: any, _c: any, _xr: boolean, _d01: boolean, o: any) => {
      o?.onBeforeRenderCamera?.(mirrorCam1);
      r.render(s, mirrorCam1);
      return 1;
    },
  };
  resetPasses();
  // Simulate WebGPURenderer Animation advancing frameId for the next rAF frame.
  nodeFrame.frameId++;
  renderer.info.frame = nodeFrame.frameId;
  const baseFrameId = nodeFrame.frameId;
  view.render();

  assert.strictEqual(observedPasses.length, 2, 'mirror pass + main pass both rendered');
  const mirrorObs = observedPasses[0]!;
  const mainObs = observedPasses[1]!;
  assert.strictEqual(mirrorObs.camera, mirrorCam1);
  assert.strictEqual(mirrorObs.proxies[0]!.z, 4, 'mirror proxy moved to bathroom light position');
  assert.strictEqual(mirrorObs.proxies[0]!.intensity, 6.0, 'mirror proxy rendered fresh intensity 6.0 (not stale 0.3)');
  assert.strictEqual(mirrorObs.proxies[0]!.colorHex, 0xccddff);
  assert.strictEqual(mirrorObs.frameId, baseFrameId + 1, 'mirror swap bumps frameId by exactly 1');
  assert.strictEqual(mirrorObs.infoFrame, mirrorObs.frameId, 'renderer.info.frame stays synced with frameId');

  assert.strictEqual(mainObs.camera, mainCam);
  assert.strictEqual(mainObs.proxies[0]!.z, -2, 'main proxy restored to handrail position');
  assert.strictEqual(mainObs.proxies[0]!.intensity, 0.3, 'main proxy rendered fresh intensity 0.3 (no 6.0 flash!)');
  assert.strictEqual(mainObs.proxies[0]!.colorHex, 0xffaa33);
  assert.strictEqual(mainObs.frameId, baseFrameId + 2, 'main restore bumps frameId by exactly 1');
  assert.strictEqual(mainObs.infoFrame, mainObs.frameId, 'renderer.info.frame synced on main pass');
  assert.strictEqual(renderer.info.frame, nodeFrame.frameId);
  assert.strictEqual(nodeFrame.deltaTime, 0.016, 'deltaTime is preserved (never clobbered by nodeFrame.update())');
  assert.strictEqual(nodeFrame.lastTime, 1000, 'lastTime is preserved (never clobbered by nodeFrame.update())');
  assert.strictEqual(getNodeFrameUpdateMethodCalls(), 0, 'nodeFrame.update() is never called when frameId is numeric');

  // P2-2(a): 2 mirrors in ONE rAF frame selecting different slot owners (Mirror 1 -> Mirror 2 -> Main restore).
  (view as any).planarMirrors = {
    count: 2,
    invalidate: () => {},
    dispose: () => {},
    render: (r: any, s: any, _c: any, _xr: boolean, _d01: boolean, o: any) => {
      o?.onBeforeRenderCamera?.(mirrorCam1);
      r.render(s, mirrorCam1);
      o?.onBeforeRenderCamera?.(mirrorCam2);
      r.render(s, mirrorCam2);
      return 2;
    },
  };
  resetPasses();
  nodeFrame.frameId++;
  renderer.info.frame = nodeFrame.frameId;
  const before2Mirrors = nodeFrame.frameId;
  view.render();
  assert.strictEqual(observedPasses.length, 3, '2 mirrors + main pass rendered');
  assert.strictEqual(observedPasses[0]!.proxies[0]!.z, 4);
  assert.strictEqual(observedPasses[0]!.proxies[0]!.intensity, 6.0, 'Mirror 1 gets fresh bath intensity');
  assert.strictEqual(observedPasses[0]!.frameId, before2Mirrors + 1);
  assert.strictEqual(observedPasses[1]!.proxies[0]!.x, 6);
  assert.strictEqual(observedPasses[1]!.proxies[0]!.intensity, 3.5, 'Mirror 2 gets fresh hall intensity (no bath flash!)');
  assert.strictEqual(observedPasses[1]!.proxies[0]!.colorHex, 0x66ff88);
  assert.strictEqual(observedPasses[1]!.frameId, before2Mirrors + 2);
  assert.strictEqual(observedPasses[2]!.proxies[0]!.z, -2);
  assert.strictEqual(observedPasses[2]!.proxies[0]!.intensity, 0.3, 'Main pass restores fresh handrail intensity (no hall flash!)');
  assert.strictEqual(observedPasses[2]!.frameId, before2Mirrors + 3);

  // Zero spurious frameId bumps when mirror pass sees unchanged slots on a new rAF frame!
  const sameMirrorCam = new THREE.PerspectiveCamera(60, 1, 0.1, 40);
  sameMirrorCam.position.set(0, 1, 0);
  sameMirrorCam.lookAt(0, 1, -10);
  sameMirrorCam.updateMatrixWorld();
  (view as any).planarMirrors = {
    count: 1,
    invalidate: () => {},
    dispose: () => {},
    render: (r: any, s: any, _c: any, _xr: boolean, _d01: boolean, o: any) => {
      o?.onBeforeRenderCamera?.(sameMirrorCam);
      r.render(s, sameMirrorCam);
      return 1;
    },
  };
  resetPasses();
  nodeFrame.frameId++;
  renderer.info.frame = nodeFrame.frameId;
  const beforeUnchanged = nodeFrame.frameId;
  view.render();
  assert.strictEqual(observedPasses.length, 2);
  assert.strictEqual(
    nodeFrame.frameId,
    beforeUnchanged,
    'unchanged mirror pass + steady-state main pass trigger 0 spurious frameId bumps',
  );
  assert.strictEqual(observedPasses[0]!.proxies[0]!.intensity, 0.3);
  assert.strictEqual(observedPasses[1]!.proxies[0]!.intensity, 0.3);

  // Steady-state rAF frame triggers 0 frameId bumps & preserves deltaTime; subsequent
  // synchronous same-tick render() calls after light mutation & cap change advance frameId
  // by exactly 1 (never double-bumping with #376's top-of-render same-tick frame advance!).
  (view as any).planarMirrors.count = 0;
  resetPasses();
  nodeFrame.frameId++;
  renderer.info.frame = nodeFrame.frameId;
  const beforeSteady = nodeFrame.frameId;
  view.render();
  assert.strictEqual(nodeFrame.frameId, beforeSteady, 'steady-state main render triggers 0 frameId bumps');
  assert.strictEqual(nodeFrame.deltaTime, 0.016, 'deltaTime still untouched across all rAF/mirror fallback refreshes');
  assert.strictEqual(getNodeFrameUpdateMethodCalls(), 0, 'nodeFrame.update() not called across normal rAF frames');

  handrail.intensity = 1.75;
  handrail.color.setHex(0x55ffcc);
  view.render();
  assert.strictEqual(nodeFrame.frameId, beforeSteady + 1, 'synchronous light mutation advances frameId by exactly 1 (no double-bump)');
  const afterMut = observedPasses[observedPasses.length - 1]!;
  assert.strictEqual(afterMut.proxies[0]!.intensity, 1.75, 'same-tick render sees updated intensity 1.75');
  assert.strictEqual(afterMut.proxies[0]!.colorHex, 0x55ffcc, 'same-tick render sees updated color');

  // Synchronous cap reconfiguration via setMaxActiveLocalLights -> sticky dirty consumed on render() without double-bump.
  const beforeCap = nodeFrame.frameId;
  bath.position.set(0, 1, -1.5);
  bath.updateMatrixWorld(true);
  view.setMaxActiveLocalLights(3);
  view.setMaxActiveLocalLights(1);
  assert.strictEqual(nodeFrame.frameId, beforeCap, 'setMaxActiveLocalLights alone does not bump frameId');
  view.render();
  assert.strictEqual(nodeFrame.frameId, beforeCap + 1, 'subsequent same-tick render advances frameId by exactly 1 (no double-bump)');
  const afterCap = observedPasses[observedPasses.length - 1]!;
  assert.strictEqual(afterCap.proxies[0]!.intensity, 6.0, 'new closer bath light renders fresh intensity 6.0');
  assert.strictEqual(getNodeFrameUpdateMethodCalls(), 2, 'top-of-render same-tick update fired once per synchronous render');

  view.dispose();
  check(
    true,
    'Pre-r187 fallback path: mirror/2-mirror/same-tick swaps bump frameId cleanly without clobbering deltaTime & sync info.frame',
  );
}

// ---- 2. r187 WebGPU _lightNode per-RENDER path (usesPerRenderNodes === true):
//         0 mid-frame frameId bumps, deltaTime untouched, mirror/main both render fresh uniforms! ----
{
  class FakePointLightNode {
    static get type() { return 'PointLightNode'; }
    public updateType = 'frame';
    public light: unknown;
    constructor(light: unknown) { this.light = light; }
  }
  class FakeSpotLightNode {
    static get type() { return 'SpotLightNode'; }
    public updateType = 'frame';
    public light: unknown;
    constructor(light: unknown) { this.light = light; }
  }
  class WebGpuPointLight extends THREE.PointLight {}
  class WebGpuSpotLight extends THREE.SpotLight {}
  (WebGpuPointLight.prototype as any)._lightNode = FakePointLightNode;
  (WebGpuSpotLight.prototype as any)._lightNode = FakeSpotLightNode;

  const {view, renderer, nodeFrame, observedPasses, getNodeFrameUpdateMethodCalls, resetPasses} =
    makeMockWebGpuView();
  const root = new THREE.Group();
  const handrail = new WebGpuPointLight(0xffaa33, 0.3, 4, 2);
  handrail.position.set(0, 1, -2);
  const bath = new WebGpuPointLight(0xccddff, 6.0, 5, 2);
  bath.position.set(0, 1, 4);
  const spotA = new WebGpuSpotLight(0xffe080, 4.0, 8, 0.4, 0.2, 2);
  spotA.position.set(0, 3, -3);
  spotA.target.position.set(0, 0, -3);
  const spotB = new WebGpuSpotLight(0x80d0ff, 9.0, 8, 0.4, 0.2, 2);
  spotB.position.set(0, 3, 4);
  spotB.target.position.set(0, 0, 4);
  root.add(handrail, bath, spotA, spotA.target, spotB, spotB.target);
  view.scene.add(root);
  root.updateMatrixWorld(true);

  const mainCam = view.camera as THREE.PerspectiveCamera;
  (view as any).updateCameraTransform = () => {};
  mainCam.position.set(0, 1, 0);
  mainCam.lookAt(0, 1, -10);
  mainCam.updateMatrixWorld();

  // Inject WebGPU-enabled LocalLightPool (mimicking HOST_THREE from three/webgpu).
  const webGpuPool = new LocalLightPool({
    Group: THREE.Group,
    Matrix4: THREE.Matrix4,
    Vector3: THREE.Vector3,
    PointLight: WebGpuPointLight,
    SpotLight: WebGpuSpotLight,
  });
  webGpuPool.configure(view.scene, [handrail, bath, spotA, spotB], 2); // 1 point + 1 spot
  assert.strictEqual(webGpuPool.usesPerRenderNodes, true, 'all WebGPU proxies upgraded to per-RENDER _lightNode');
  (view as any).localLightPool = webGpuPool;

  const ptProxies = webGpuPool.poolGroup!.children.filter((c: any) => c.isPointLight) as any[];
  const spProxies = webGpuPool.poolGroup!.children.filter((c: any) => c.isSpotLight) as any[];
  assert.strictEqual(ptProxies.length, 1);
  assert.strictEqual(spProxies.length, 1);
  const ptNode = new ptProxies[0]._lightNode(ptProxies[0]);
  const spNode = new spProxies[0]._lightNode(spProxies[0]);
  assert.ok(ptNode instanceof FakePointLightNode);
  assert.ok(spNode instanceof FakeSpotLightNode);
  assert.strictEqual(ptNode.constructor.type, 'PointLightNode');
  assert.strictEqual(spNode.constructor.type, 'SpotLightNode');
  assert.strictEqual(ptNode.updateType, 'render');
  assert.strictEqual(spNode.updateType, 'render');
  assert.strictEqual((WebGpuPointLight.prototype as any)._lightNode, FakePointLightNode);

  // Verify two proxies of the same type reuse the single cached subclass.
  const cachePool = new LocalLightPool({
    Group: THREE.Group,
    Matrix4: THREE.Matrix4,
    Vector3: THREE.Vector3,
    PointLight: WebGpuPointLight,
    SpotLight: WebGpuSpotLight,
  });
  const tmpScene = new THREE.Scene();
  const tmpPts = Array.from({length: 4}, () => new WebGpuPointLight(0xffffff, 5));
  cachePool.configure(tmpScene, tmpPts, 2);
  assert.strictEqual(cachePool.usesPerRenderNodes, true);
  assert.strictEqual(
    (cachePool.poolGroup!.children[0] as any)._lightNode,
    (cachePool.poolGroup!.children[1] as any)._lightNode,
    'multiple proxies share one cached per-RENDER _lightNode subclass',
  );
  cachePool.dispose();
  assert.strictEqual(cachePool.usesPerRenderNodes, false, 'dispose() resets usesPerRenderNodes');

  // Render with mirror pass swapping BOTH point & spot slots -> 0 frameId bumps, 0 deltaTime clobber,
  // yet BOTH mirror pass and main pass observe exact fresh uniforms!
  const mirrorCam = new THREE.PerspectiveCamera(60, 1, 0.1, 40);
  mirrorCam.position.set(0, 1, 1);
  mirrorCam.lookAt(0, 1, 10);
  mirrorCam.updateMatrixWorld();
  (view as any).planarMirrors = {
    count: 1,
    invalidate: () => {},
    dispose: () => {},
    render: (r: any, s: any, _c: any, _xr: boolean, _d01: boolean, o: any) => {
      o?.onBeforeRenderCamera?.(mirrorCam);
      r.render(s, mirrorCam);
      return 1;
    },
  };
  resetPasses();
  const startFrameId = nodeFrame.frameId;
  view.render();

  assert.strictEqual(nodeFrame.frameId, startFrameId, 'r187 per-RENDER path performs ZERO mid-frame frameId bumps');
  assert.strictEqual(renderer.info.frame, startFrameId, 'renderer.info.frame untouched');
  assert.strictEqual(nodeFrame.deltaTime, 0.016, 'deltaTime completely untouched');
  assert.strictEqual(nodeFrame.lastTime, 1000, 'lastTime completely untouched');
  assert.strictEqual(getNodeFrameUpdateMethodCalls(), 0);
  assert.strictEqual(observedPasses.length, 2);
  const mPt = observedPasses[0]!.proxies.find((p) => p.id === ptProxies[0].id)!;
  const mSp = observedPasses[0]!.proxies.find((p) => p.id === spProxies[0].id)!;
  assert.strictEqual(mPt.z, 4);
  assert.strictEqual(mPt.intensity, 6.0, 'mirror point proxy renders fresh 6.0 via per-RENDER node');
  assert.strictEqual(mSp.z, 4);
  assert.strictEqual(mSp.intensity, 9.0, 'mirror spot proxy renders fresh 9.0 via per-RENDER node');
  const mainPt = observedPasses[1]!.proxies.find((p) => p.id === ptProxies[0].id)!;
  const mainSp = observedPasses[1]!.proxies.find((p) => p.id === spProxies[0].id)!;
  assert.strictEqual(mainPt.z, -2);
  assert.strictEqual(mainPt.intensity, 0.3, 'main point proxy restores fresh 0.3 with 0 frameId bump');
  assert.strictEqual(mainSp.z, -3);
  assert.strictEqual(mainSp.intensity, 4.0, 'main spot proxy restores fresh 4.0 with 0 frameId bump');

  view.dispose();
  check(true, 'r187 WebGPU _lightNode per-RENDER path: usesPerRenderNodes=true skips mid-frame frameId bumps with zero flashes');
}

// ---- 3. Forward camera-cone scoring: dusk behind-camera flood vs nearby handrail accent + edge cases ----
{
  const cam = new THREE.PerspectiveCamera(60, 1, 0.5, 40);
  cam.position.set(0, 0, 0);
  cam.lookAt(0, 0, -10);
  cam.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const planes = extractFrustumPlanes(vp.elements)!;
  const fwd = [0, 0, -1] as const;

  // Equal-distance behind-vs-forward check isolates cameraForward weighting and invalid-forward fallbacks.
  const fwdSplit = [
    {id: 1, position: [0, 0, 3] as const, intensity: 12.0, range: 8.0, isCurrentlyActive: false},
    {id: 2, position: [0, 0, -3] as const, intensity: 5.0, range: 8.0, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(fwdSplit, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR),
    [1],
    'cameraForward=undefined uses viewWeight = 1.0',
  );
  assert.deepStrictEqual(
    selectActiveLocalLights(fwdSplit, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [2],
    'cameraForward=fwd prefers in-front light over brighter equal-distance behind-camera light',
  );

  // P2-2(c): NaN / [0, 0, 0] cameraForward gracefully falls back to unweighted scoring (viewWeight = 1.0).
  assert.deepStrictEqual(
    selectActiveLocalLights(fwdSplit, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, [0, 0, 0]),
    [1],
    'zero cameraForward [0,0,0] falls back cleanly to viewWeight = 1.0',
  );
  assert.deepStrictEqual(
    selectActiveLocalLights(fwdSplit, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, [NaN, 0, -1]),
    [1],
    'NaN cameraForward falls back cleanly to viewWeight = 1.0',
  );

  const duskRepro = [
    {id: 1, position: [3, 0, 4] as const, intensity: 5.0, range: 8.0, isCurrentlyActive: false},
    {id: 2, position: [0.654, 0, -1.35] as const, intensity: 0.3, range: 2.0, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(duskRepro, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [2],
    'dusk repro: nearby in-view handrail accent beats distant behind-camera exterior flood',
  );

  // Extreme behind-camera flood (I=6, d=4m, dot=-0.9) vs dim nearby accent (I=0.25, d=1.2m, dot=+0.9).
  const extremeRepro = [
    {id: 10, position: [1.744, 0, 3.6] as const, intensity: 6.0, range: 8.0, isCurrentlyActive: false},
    {id: 20, position: [0.523, 0, -1.08] as const, intensity: 0.25, range: 2.0, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(extremeRepro, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [20],
    'extreme repro: I=0.25 d=1.2m in-view accent beats I=6 d=4m behind-camera flood',
  );

  // At-camera / overhead light (d = 0) gets full forwardDot = +1 (viewWeight = 1.0).
  const overheadCheck = [
    {id: 30, position: [0, 0, 0] as const, intensity: 0.2, range: 3.0, isCurrentlyActive: false},
    {id: 31, position: [0, 0, 0.08] as const, intensity: 0.3, range: 3.0, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(overheadCheck, [0, 0, 0], 1, null, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [30],
    'at-camera light (d <= 1e-4) keeps full forward weight = 1.0',
  );

  // Symmetric in-front lights preserve 1.25x sticky hysteresis.
  const hystPair = [
    {id: 40, position: [-2, 0, -3] as const, intensity: 10, range: 6, isCurrentlyActive: true},
    {id: 41, position: [2, 0, -3] as const, intensity: 11, range: 6, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(hystPair, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [40],
    'in-front symmetric lights preserve 1.25x sticky hysteresis',
  );
  assert.strictEqual(LOCAL_LIGHT_REAR_WEIGHT, 0.15);

  // End-to-end LocalLightPool.update(cam) extracts -Z forward from camera.matrixWorld.
  const scene = new THREE.Scene();
  const floodPt = new THREE.PointLight(0xff0000, 5.0, 8.0, 2);
  floodPt.position.set(3, 0, 4);
  const railPt = new THREE.PointLight(0x00ff00, 0.3, 2.0, 2);
  railPt.position.set(0.654, 0, -1.35);
  scene.add(floodPt, railPt);
  scene.updateMatrixWorld(true);
  const pool = new LocalLightPool(THREE);
  pool.configure(scene, [floodPt, railPt], 1);
  pool.update(cam);
  const proxy = pool.poolGroup!.children[0] as THREE.PointLight;
  assert.strictEqual(proxy.color.getHex(), 0x00ff00, 'LocalLightPool.update(cam) picks in-view handrail over behind-camera flood');
  pool.dispose();

  check(true, 'Forward camera-cone scoring protects nearby in-view accents & handles NaN/[0,0,0] cameraForward fallbacks');
}

// ---- 4. Tight spotlight cone bounding sphere culling + camPos == coneCenter & degenerate direction ----
{
  const cam = new THREE.PerspectiveCamera(60, 1, 0.5, 40);
  cam.position.set(0, 0, 0);
  cam.lookAt(0, 0, -10);
  cam.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const planes = extractFrustumPlanes(vp.elements)!;
  const fwd = [0, 0, -1] as const;
  const deg25 = (25 * Math.PI) / 180;

  const spotCands = [
    {
      id: 1,
      position: [0, 0, 0.2] as const,
      intensity: 50,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, 1] as const,
      coneAngleRad: deg25,
    },
    {
      id: 2,
      position: [5, 0, -2] as const,
      intensity: 50,
      range: 8,
      isCurrentlyActive: false,
      direction: [1, 0, 0] as const,
      coneAngleRad: deg25,
    },
    {
      id: 3,
      position: [0, 0, 2] as const,
      intensity: 5,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, -1] as const,
      coneAngleRad: deg25,
    },
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(spotCands, [0, 0, 0], 10, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [3],
    'away-facing 25° spotlights behind & off-axis are frustum-culled by tight cone sphere while into-frustum spot is kept',
  );

  // P2-2(b): camPos == coneCenter (sd <= 1e-4 -> cDot = 1.0, full viewWeight = 1.0).
  // For alpha = pi/3 (>= pi/4), h = r * cos(pi/3) = r * 0.5. With r = 8, h = 4.
  // Place spotlight behind camera at (0, 0, 4) shining -Z -> coneCenter = (0, 0, 0) === camPos!
  // Compare against a behind-camera point light at (0, 0, 4) with 2x higher intensity (viewWeight = 0.15):
  //   spot score = (2 / 17) * 1.0 = 0.1176 > point score = (4 / 17) * 0.15 = 0.0353!
  const camAtConeCenter = [
    {id: 20, position: [0, 0, 4] as const, intensity: 4, range: 8, isCurrentlyActive: false},
    {
      id: 21,
      position: [0, 0, 4] as const,
      intensity: 2,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, -1] as const,
      coneAngleRad: Math.PI / 3,
    },
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(camAtConeCenter, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [21],
    'camPos == coneCenter (sd <= 1e-4) yields cDot = 1.0 and full viewWeight = 1.0',
  );

  // P2-2(c): degenerate spotlight directions ([0, 0, 0] and [NaN, 0, 0]) fall back cleanly to full-sphere test.
  const degenerateSpots = [
    {
      id: 30,
      position: [0, 0, 2] as const,
      intensity: 10,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, 0] as const,
      coneAngleRad: deg25,
    },
    {
      id: 31,
      position: [0, 0, 2] as const,
      intensity: 12,
      range: 8,
      isCurrentlyActive: false,
      direction: [NaN, 0, 0] as const,
      coneAngleRad: deg25,
    },
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(degenerateSpots, [0, 0, 0], 10, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [31, 30],
    'zero and NaN spotlight directions fall back cleanly to full-sphere frustum test',
  );

  // Continuity across alpha = pi/4 and collapse to full sphere at alpha = pi/2.
  const boundarySpots = [
    {
      id: 100,
      position: [0, 0, 2] as const,
      intensity: 10,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, 1] as const,
      coneAngleRad: Math.PI / 4 - 1e-6,
    },
    {
      id: 101,
      position: [0, 0, 2] as const,
      intensity: 10,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, 1] as const,
      coneAngleRad: Math.PI / 4 + 1e-6,
    },
    {
      id: 102,
      position: [0, 0, 2] as const,
      intensity: 10,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, 1] as const,
      coneAngleRad: Math.PI / 2,
    },
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(boundarySpots, [0, 0, 0], 10, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [102],
    'pi/4 boundary is continuous (both sides culled) and pi/2 collapses cleanly to full sphere',
  );

  // End-to-end LocalLightPool with THREE.SpotLight + target!
  const spScene = new THREE.Scene();
  const awaySpot = new THREE.SpotLight(0xff0000, 50, 8, deg25, 0.2, 2);
  awaySpot.position.set(0, 0, 0.2);
  awaySpot.target.position.set(0, 0, 5);
  const intoSpot = new THREE.SpotLight(0x0088ff, 5, 8, deg25, 0.2, 2);
  intoSpot.position.set(0, 0, 2);
  intoSpot.target.position.set(0, 0, -6);
  spScene.add(awaySpot, awaySpot.target, intoSpot, intoSpot.target);
  spScene.updateMatrixWorld(true);
  const spPool = new LocalLightPool(THREE);
  spPool.configure(spScene, [awaySpot, intoSpot], 1);
  assert.strictEqual(spPool.update(cam), 1, 'only the into-frustum spotlight is active');
  const spProxy = spPool.poolGroup!.children.find((c: any) => c.isSpotLight) as THREE.SpotLight;
  assert.strictEqual(spProxy.color.getHex(), 0x0088ff, 'LocalLightPool culls away-facing SpotLight and keeps forward-shining SpotLight');
  spPool.dispose();

  check(true, 'Tight spotlight cone bounding sphere handles away-facing cull, camPos==coneCenter, degenerate dirs, pi/4 & pi/2');
}

// ---- 5. Perceptual (sqrt) + lit-volume-aware (dEdge) scoring ----
{
  const fwd = [0, 0, -1] as const;

  // 1. Nearby low-intensity short-range accent beats distant high-intensity floodlight (both in front).
  const accentVsFlood = [
    {id: 101, position: [0, 0, -8] as const, intensity: 6.0, range: 6.0, isCurrentlyActive: false},
    {id: 102, position: [0, 0, -2] as const, intensity: 0.4, range: 2.0, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(accentVsFlood, [0, 0, 0], 1, null, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [102],
    'nearby accent (I=0.4, r=2m, d=2m) beats distant floodlight (I=6, r=6m, d=8m)',
  );

  // Real-world handrail LED (I=0.44, r=2.1m, d=2m) vs distant flood (I=5.8, r=6.6m, d=8m).
  const handrailVsFlood = [
    {id: 111, position: [0, 0, -8] as const, intensity: 5.8, range: 6.6, isCurrentlyActive: false},
    {id: 112, position: [0, 0, -2] as const, intensity: 0.44, range: 2.1, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(handrailVsFlood, [0, 0, 0], 1, null, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [112],
    'handrail LED (I=0.44, r=2.1m, d=2m) beats distant exterior flood (I=5.8, r=6.6m, d=8m)',
  );

  // 2. Equal-distance / equal-range lights still rank by brightness.
  const equalDist = [
    {id: 201, position: [0, 0, -3] as const, intensity: 0.5, range: 5.0, isCurrentlyActive: false},
    {id: 202, position: [0, 0, -3] as const, intensity: 5.0, range: 5.0, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(equalDist, [0, 0, 0], 2, null, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [202, 201],
    'equal-distance / equal-range lights still rank by brightness (I=5.0 beats I=0.5)',
  );

  // 3. Infinite-range (range = 0) light does not unfairly beat a nearby bounded light containing the camera.
  const unboundedVsBounded = [
    {id: 301, position: [0, 0, -2] as const, intensity: 2.0, range: 0.0, isCurrentlyActive: false},
    {id: 302, position: [0, 0, -2] as const, intensity: 0.5, range: 3.0, isCurrentlyActive: false},
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(unboundedVsBounded, [0, 0, 0], 2, null, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [302, 301],
    'infinite-range light (range=0) does not unfairly outscore a nearby bounded light containing the camera',
  );

  check(true, 'Perceptual (sqrt) + lit-volume-aware (dEdge) scoring protects nearby accents across bounded/unbounded lights');
}

console.log(`\nALL ${passed} P1.2 LocalLightPool checks PASSED`);
