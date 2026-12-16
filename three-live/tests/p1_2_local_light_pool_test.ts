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
 * Simulates Three.js r187 `WebGPURenderer` `NodeFrame` where `lightPosition()`
 * updates per `RENDER` while `AnalyticLightNode` (color/intensity/cone) updates
 * per `FRAME` (`frameId`) unless upgraded to `updateType = 'render'`.
 */
function makeMockWebGpuView(attrs: Record<string, string> = {}) {
  const container = makeFakeContainer(attrs);
  let nodeFrameUpdates = 0;
  const nodeFrame = {
    frameId: 1,
    renderId: 0,
    update() {
      this.frameId++;
      nodeFrameUpdates++;
    },
  };
  // Per-light FRAME-cached AnalyticLightNode state (simulates stock r187 FRAME caching).
  const frameCache = new Map<number, {frameId: number; intensity: number; colorHex: number}>();
  const observedPasses: Array<{
    camera: THREE.Camera;
    frameId: number;
    renderId: number;
    proxies: Array<{id: number; x: number; y: number; z: number; intensity: number; colorHex: number}>;
  }> = [];

  let mockRenderer: any;
  const view = new ThreeJsView(container as any, makeFakeCanvas(), {
    backendFactory: (canvas: HTMLCanvasElement) => {
      mockRenderer = createHeadlessFallbackRenderer(canvas, null);
      mockRenderer.isWebGPURenderer = true;
      mockRenderer._nodes = {nodeFrame};
      mockRenderer.render = (scene: THREE.Object3D, cam: THREE.Camera) => {
        nodeFrame.renderId++;
        const proxies: Array<{id: number; x: number; y: number; z: number; intensity: number; colorHex: number}> = [];
        scene.traverseVisible((obj: any) => {
          if (!obj.isLight || !obj.userData?.__tlPoolProxy) return;
          // Position ALWAYS updates per RENDER (`lightPosition` = NodeUpdateType.RENDER).
          const pos = new THREE.Vector3();
          obj.getWorldPosition(pos);
          // Color/intensity updates per FRAME (`AnalyticLightNode` = NodeUpdateType.FRAME).
          let cached = frameCache.get(obj.id);
          if (!cached || cached.frameId !== nodeFrame.frameId) {
            cached = {
              frameId: nodeFrame.frameId,
              intensity: obj.intensity,
              colorHex: obj.color.getHex(),
            };
            frameCache.set(obj.id, cached);
          }
          proxies.push({
            id: obj.id,
            x: pos.x,
            y: pos.y,
            z: pos.z,
            intensity: cached.intensity,
            colorHex: cached.colorHex,
          });
        });
        observedPasses.push({
          camera: cam,
          frameId: nodeFrame.frameId,
          renderId: nodeFrame.renderId,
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
    getNodeFrameUpdates: () => nodeFrameUpdates,
    resetCounters: () => {
      nodeFrameUpdates = 0;
      observedPasses.length = 0;
    },
  };
}

// ---- 1. WebGPU FRAME vs RENDER mirror-pass slot-reassignment flash regression ----
{
  const {view, observedPasses, getNodeFrameUpdates, resetCounters} = makeMockWebGpuView();
  view.setMaxActiveLocalLights(1);
  const root = new THREE.Group();
  // Main-camera nearby dim handrail accent at (0, 1, -2), intensity 0.3, warm gold.
  const handrail = new THREE.PointLight(0xffaa33, 0.3, 4, 2);
  handrail.position.set(0, 1, -2);
  // Bright bathroom light behind main camera at (0, 1, +4), intensity 6.0, cool white.
  const bath = new THREE.PointLight(0xccddff, 6.0, 5, 2);
  bath.position.set(0, 1, 4);
  root.add(handrail, bath);
  view.scene.add(root);
  root.updateMatrixWorld(true);

  const mainCam = view.camera as THREE.PerspectiveCamera;
  // Pin test camera pose so ThreeJsView's orbit controller doesn't overwrite it during render().
  (view as any).updateCameraTransform = () => {};
  mainCam.position.set(0, 1, 0);
  mainCam.lookAt(0, 1, -10);
  mainCam.updateMatrixWorld();

  (view as any).collectSceneLights(root);
  const pool: LocalLightPool = (view as any).localLightPool;
  assert.strictEqual(pool.isActive, true);
  assert.strictEqual(pool.pointSlotCount, 1);

  // Mirror virtual camera faces +Z into the bathroom!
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

  resetCounters();
  view.render();

  // Pass 0 = mirror pass (must see bath light: pos (0,1,4) AND intensity 6.0, NOT stale 0.3!).
  // Pass 1 = main pass (must see handrail light: pos (0,1,-2) AND intensity 0.3, NOT flashing 6.0!).
  assert.strictEqual(observedPasses.length, 2, 'mirror pass + main pass both rendered');
  const mirrorObs = observedPasses[0]!;
  const mainObs = observedPasses[1]!;
  assert.strictEqual(mirrorObs.camera, mirrorCam);
  assert.strictEqual(mirrorObs.proxies.length, 1);
  assert.strictEqual(mirrorObs.proxies[0]!.z, 4, 'mirror proxy moved to bathroom light position');
  assert.strictEqual(mirrorObs.proxies[0]!.intensity, 6.0, 'mirror proxy rendered fresh intensity 6.0 (not stale 0.3)');
  assert.strictEqual(mirrorObs.proxies[0]!.colorHex, 0xccddff);

  assert.strictEqual(mainObs.camera, mainCam);
  assert.strictEqual(mainObs.proxies.length, 1);
  assert.strictEqual(mainObs.proxies[0]!.z, -2, 'main proxy restored to handrail position');
  assert.strictEqual(mainObs.proxies[0]!.intensity, 0.3, 'main proxy rendered fresh intensity 0.3 (no 6.0 flash!)');
  assert.strictEqual(mainObs.proxies[0]!.colorHex, 0xffaa33);
  assert.ok(mainObs.frameId > mirrorObs.frameId, 'nodeFrame advanced between mirror pass and main pass');
  assert.ok(getNodeFrameUpdates() >= 2, 'nodeFrame refreshed on mirror reassignment and main restore');

  // ---- 2. Zero spurious nodeFrame.update() when mirror pass sees unchanged slots ----
  // Aim mirror camera at the SAME handrail light -> slot owner & uniforms unchanged!
  mirrorCam.position.set(0, 1, 0);
  mirrorCam.lookAt(0, 1, -10);
  mirrorCam.updateMatrixWorld();
  resetCounters();
  view.render();
  assert.strictEqual(observedPasses.length, 2);
  assert.strictEqual(
    getNodeFrameUpdates(),
    0,
    'unchanged mirror pass + steady-state main pass trigger 0 spurious nodeFrame.update() calls',
  );
  assert.strictEqual(observedPasses[0]!.proxies[0]!.intensity, 0.3);
  assert.strictEqual(observedPasses[1]!.proxies[0]!.intensity, 0.3);

  // ---- 3. Synchronous same-tick render() after light mutation & cap change ----
  (view as any).planarMirrors.count = 0;
  resetCounters();
  // Steady frame first -> 0 updates.
  view.render();
  assert.strictEqual(getNodeFrameUpdates(), 0, 'steady-state main render triggers 0 nodeFrame updates');
  // Mutate authored light intensity/color synchronously (same frameId as previous render!)
  handrail.intensity = 1.75;
  handrail.color.setHex(0x55ffcc);
  view.render();
  assert.strictEqual(getNodeFrameUpdates(), 1, 'synchronous light mutation advances nodeFrame once');
  const afterMut = observedPasses[observedPasses.length - 1]!;
  assert.strictEqual(afterMut.proxies[0]!.intensity, 1.75, 'same-tick render sees updated intensity 1.75');
  assert.strictEqual(afterMut.proxies[0]!.colorHex, 0x55ffcc, 'same-tick render sees updated color');

  // Synchronous cap reconfiguration via setMaxActiveLocalLights -> syncLocalLightPool updates pool
  // before render(), leaving sticky dirty flag that render() consumes to refresh nodeFrame!
  resetCounters();
  bath.position.set(0, 1, -1.5);
  bath.updateMatrixWorld(true);
  view.setMaxActiveLocalLights(2); // now both lights fit -> pool deactivates cleanly, then back to 1
  view.setMaxActiveLocalLights(1); // pool re-created with new proxy -> sticky dirty = true!
  assert.strictEqual(getNodeFrameUpdates(), 0, 'setMaxActiveLocalLights alone does not touch nodeFrame');
  view.render();
  assert.strictEqual(getNodeFrameUpdates(), 1, 'subsequent same-tick render consumes sticky dirty & advances nodeFrame');
  const afterCap = observedPasses[observedPasses.length - 1]!;
  assert.strictEqual(afterCap.proxies[0]!.intensity, 6.0, 'new closer bath light renders fresh intensity 6.0');

  view.dispose();
  check(
    true,
    'WebGPU FRAME vs RENDER flash fix: mirror reassignment, zero spurious updates when unchanged, and same-tick mutations',
  );
}

// ---- 4. Per-RENDER _lightNode subclass wrapping on WebGPU proxy lights ----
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

  const scene = new THREE.Scene();
  const lights: THREE.Light[] = [];
  for (let i = 0; i < 4; i++) {
    const p = new WebGpuPointLight(0xffffff, 5, 10, 2);
    p.position.set(i, 1, -3);
    scene.add(p);
    lights.push(p);
  }
  for (let i = 0; i < 4; i++) {
    const s = new WebGpuSpotLight(0xffffff, 5, 10, 0.5, 0.2, 2);
    s.position.set(i, 3, -3);
    s.target.position.set(i, 0, -3);
    scene.add(s, s.target);
    lights.push(s);
  }
  const pool = new LocalLightPool({
    Group: THREE.Group,
    Matrix4: THREE.Matrix4,
    Vector3: THREE.Vector3,
    PointLight: WebGpuPointLight,
    SpotLight: WebGpuSpotLight,
  });
  pool.configure(scene, lights, 4); // 2 point slots + 2 spot slots
  const ptProxies = pool.poolGroup!.children.filter((c: any) => c.isPointLight) as any[];
  const spProxies = pool.poolGroup!.children.filter((c: any) => c.isSpotLight) as any[];
  assert.strictEqual(ptProxies.length, 2);
  assert.strictEqual(spProxies.length, 2);
  // Both point proxies share the exact same cached subclass; base prototype untouched!
  assert.strictEqual(ptProxies[0]._lightNode, ptProxies[1]._lightNode);
  assert.strictEqual(spProxies[0]._lightNode, spProxies[1]._lightNode);
  assert.strictEqual((WebGpuPointLight.prototype as any)._lightNode, FakePointLightNode);
  const ptNode = new ptProxies[0]._lightNode(ptProxies[0]);
  const spNode = new spProxies[0]._lightNode(spProxies[0]);
  assert.ok(ptNode instanceof FakePointLightNode, 'point proxy lightNode inherits PointLightNode');
  assert.ok(spNode instanceof FakeSpotLightNode, 'spot proxy lightNode inherits SpotLightNode');
  assert.strictEqual(ptNode.constructor.type, 'PointLightNode');
  assert.strictEqual(spNode.constructor.type, 'SpotLightNode');
  assert.strictEqual(ptNode.updateType, 'render', 'point proxy AnalyticLightNode updates per RENDER');
  assert.strictEqual(spNode.updateType, 'render', 'spot proxy AnalyticLightNode updates per RENDER');
  pool.dispose();
  check(true, 'LocalLightPool upgrades WebGPU proxy _lightNode subclasses to NodeUpdateType.RENDER (cached per type)');
}

// ---- 5. Forward camera-cone scoring: dusk behind-camera flood vs nearby handrail accent ----
{
  const cam = new THREE.PerspectiveCamera(60, 1, 0.5, 40);
  cam.position.set(0, 0, 0);
  cam.lookAt(0, 0, -10);
  cam.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const planes = extractFrustumPlanes(vp.elements)!;
  const fwd = [0, 0, -1] as const;

  // Exact dusk repro: distant exterior flood behind camera (I=5, d=5m, r=8m, dot=-0.8)
  // vs nearby handrail accent in view (I=0.3, d=1.5m, r=2m, dot=+0.9).
  // Note: exterior flood at (3, 0, 4) has d = 5 m, dot = -4/5 = -0.8, and its 8 m sphere
  // touches the z=-0.5 near plane (distance behind near plane is 4.5 < 8)!
  // Handrail at (0.654, 0, -1.35) has d = 1.5 m, dot = +0.9.
  const duskRepro = [
    {id: 1, position: [3, 0, 4] as const, intensity: 5.0, range: 8.0, isCurrentlyActive: false},
    {id: 2, position: [0.654, 0, -1.35] as const, intensity: 0.3, range: 2.0, isCurrentlyActive: false},
  ];
  // Without cameraForward (backwards-compat raw formula): 5/26=0.192 > 0.3/3.25=0.092 -> id 1 wins.
  assert.deepStrictEqual(
    selectActiveLocalLights(duskRepro, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR),
    [1],
    'cameraForward=undefined preserves backwards-compatible inverse-square ranking',
  );
  // With cameraForward=[0,0,-1]: handrail wins decisively!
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
    {id: 31, position: [0, 0, 0.08] as const, intensity: 0.3, range: 3.0, isCurrentlyActive: false}, // behind camera (dot = -1, weight = 0.15)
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

  // End-to-end LocalLightPool.update(cam) automatically extracts -Z forward from camera.matrixWorld.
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

  check(true, 'Forward camera-cone scoring protects nearby in-view accents from behind-camera floods');
}

// ---- 6. Tight spotlight cone bounding sphere culling (angle < pi/4, >= pi/4, pi/2 collapse) ----
{
  const cam = new THREE.PerspectiveCamera(60, 1, 0.5, 40);
  cam.position.set(0, 0, 0);
  cam.lookAt(0, 0, -10);
  cam.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const planes = extractFrustumPlanes(vp.elements)!;
  const fwd = [0, 0, -1] as const;
  const deg25 = (25 * Math.PI) / 180;

  // Narrow 25° spotlight at (0, 0, 0.2) (0.2 m behind camera) pointing AWAY (+Z), r = 8 m:
  // Full 8 m sphere intersects frustum deeply (-0.2 - 0.5 = -0.7 >= -8),
  // but tight cone sphere has C = (0, 0, 4.6135), R = 4.4135 -> near plane -5.1135 < -4.4135 -> CULLED!
  // Off-axis 25° spotlight at (5, 0, -2) pointing AWAY (+X), r = 8 m -> also CULLED!
  // Behind-camera 25° spotlight at (0, 0, 2) pointing INTO frustum (-Z), r = 8 m -> KEPT (and boosted via cone center)!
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

  // Behind-camera spotlight shining forward into view (dotApex = -1, dotCone = +1 -> viewWeight = 1.0)
  // beats a same-position behind-camera point light of 2x higher intensity (viewWeight = 0.15)!
  const spotVsPointBehind = [
    {id: 10, position: [0, 0, 2] as const, intensity: 4, range: 8, isCurrentlyActive: false}, // point behind: 4/5 * 0.15 = 0.12
    {
      id: 11,
      position: [0, 0, 2] as const,
      intensity: 2,
      range: 8,
      isCurrentlyActive: false,
      direction: [0, 0, -1] as const,
      coneAngleRad: deg25,
    }, // spot shining forward: 2/5 * 1.0 = 0.40
  ];
  assert.deepStrictEqual(
    selectActiveLocalLights(spotVsPointBehind, [0, 0, 0], 1, planes, LOCAL_LIGHT_HYSTERESIS_FACTOR, fwd),
    [11],
    'behind-camera spotlight illuminating the view ahead uses cone center alignment and is not penalized',
  );

  // Continuity across alpha = pi/4 and collapse to full sphere at alpha = pi/2.
  // Spotlight at (0, 0, 2) pointing +Z with r = 8:
  //   At alpha = pi/4: h = 8/sqrt(2) = 5.6569, C.z = 7.6569, R = 5.6569 -> near -8.1569 < -5.6569 -> culled!
  //   At alpha = pi/4 - 1e-6 and pi/4 + 1e-6: both cleanly culled (continuous!).
  //   At alpha = pi/2: collapses to full sphere C = (0,0,2), R = 8 -> near -2.5 >= -8 -> KEPT!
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
  awaySpot.target.position.set(0, 0, 5); // pointing +Z away from camera!
  const intoSpot = new THREE.SpotLight(0x0088ff, 5, 8, deg25, 0.2, 2);
  intoSpot.position.set(0, 0, 2);
  intoSpot.target.position.set(0, 0, -6); // shining -Z into frustum!
  spScene.add(awaySpot, awaySpot.target, intoSpot, intoSpot.target);
  spScene.updateMatrixWorld(true);
  const spPool = new LocalLightPool(THREE);
  spPool.configure(spScene, [awaySpot, intoSpot], 1);
  assert.strictEqual(spPool.update(cam), 1, 'only the into-frustum spotlight is active');
  const spProxy = spPool.poolGroup!.children.find((c: any) => c.isSpotLight) as THREE.SpotLight;
  assert.strictEqual(spProxy.color.getHex(), 0x0088ff, 'LocalLightPool culls away-facing SpotLight and keeps forward-shining SpotLight');
  spPool.dispose();

  check(true, 'Tight spotlight cone bounding sphere culls away-facing spots, stays continuous at pi/4, and collapses at pi/2');
}

console.log(`\nALL ${passed} P1.2 LocalLightPool checks PASSED`);
