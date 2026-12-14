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

import * as THREE from 'three';
import {evaluateDaylightState} from '../src/daylight';
import {
  registerPathTracerBVHWorker,
  registerWebGPUPathTracerBackend,
  resolveWebGPUPathTracerBackend,
} from '../src/pathtracer-core/backend-registry';
import {canUseBVHWorker, createBVHWorker} from '../src/pathtracer-core/bvh-workers';
import {
  daylightSkyRadiance,
  fillEquirect,
  makeFloatDataTexture,
  studioRadiance,
} from '../src/pathtracer-core/environment';
import {
  compositeLinearToSrgb8,
  computeAutoExposure,
  linearToSrgb,
  toneMapRGB,
  TONE_ACES,
  TONE_AGX,
  TONE_LINEAR,
  TONE_NEUTRAL,
} from '../src/pathtracer-core/exposure';
import {isPhotoActive} from '../src/pathtracer-core/coordination';
import {createOidnWeightsLoader, DEFAULT_OIDN_WEIGHTS_URL, OIDN_WEIGHTS_SHA256} from '../src/pathtracer-core/oidn-weights';
import {disposeWebGLPathTracer, halfToFloat32, isViewerContextLost, PathTracerContextLostError, renderPhotoResult} from '../src/pathtracer-core/photo';
import {beginSceneSession} from '../src/pathtracer-core/scene-session';
import {
  MAX_PT_BOUNCES,
  MAX_PT_RESOLUTION,
  MAX_PT_SAMPLES,
  parsePathTraceMode,
  pathTracerPlugin,
  readPathTracerConfig,
  registerPathTracerBackend,
  renderPhoto,
  resetPathTracer,
  stepPathTracer,
  syncPathTracerScene,
  type PathTraceProgressDetail,
  type WebGLPathTracerLike,
} from '../src/plugins/pathtracer';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

function approx(a: number, b: number, eps = 1e-3): boolean {
  return Math.abs(a - b) <= eps;
}

console.log('=== Testing three-live-pathtracer v2 (orchestrator, session, exposure, backends) ===');

// 1. Mode & config parsing + TDR clamping
assert(parsePathTraceMode('off') === 'off', 'mode off');
assert(parsePathTraceMode('idle') === 'idle', 'mode idle');
assert(parsePathTraceMode('always') === 'always', 'mode always');
assert(parsePathTraceMode('invalid') === 'off', 'invalid -> off');

const attrs = new Map<string, string>([
  ['pathtrace', 'idle'],
  ['pathtrace-samples', '99999'],
  ['pathtrace-bounces', '99'],
  ['pathtrace-idle-ms', '200'],
  ['pathtrace-scale', '0.5'],
]);
const mockHost = {
  getAttribute: (k: string) => attrs.get(k) ?? null,
  dispatchEvent: (_ev: unknown) => true,
} as unknown as HTMLElement;

const cfg = readPathTracerConfig(mockHost);
assert(cfg.mode === 'idle', 'cfg.mode === idle');
assert(cfg.samples === MAX_PT_SAMPLES, 'samples clamped to MAX_PT_SAMPLES');
assert(cfg.bounces === MAX_PT_BOUNCES, 'bounces clamped to MAX_PT_BOUNCES');
assert(cfg.idleMs === 200, 'idleMs parsed');
assert(cfg.scale === 0.5, 'scale parsed');

// 2. Pure exposure / tone mapping math (shared by GPU + CPU composites)
{
  const flat = (v: number, n = 16) => {
    const a = new Float32Array(n * n * 4);
    for (let i = 0; i < n * n; i++) a.set([v, v, v, 1], i * 4);
    return a;
  };
  assert(approx(computeAutoExposure(flat(0.18), 16, 16), 1, 1e-3), 'auto-exposure maps middle grey to 1.0');
  assert(approx(computeAutoExposure(flat(0.045), 16, 16), 4, 1e-2), 'dark interior (0.045) gets +2 stops');
  assert(computeAutoExposure(flat(0), 16, 16) === 16, 'black image clamps to max exposure');
  assert(computeAutoExposure(flat(1e6), 16, 16) === 1 / 16, 'blown-out image clamps to min exposure');
  const withSun = flat(0.045);
  withSun.set([5000, 5000, 5000, 1], 0);
  assert(computeAutoExposure(withSun, 16, 16) > 3.5, 'a single sun pixel cannot crush interior exposure');
  const nan = flat(0.18);
  nan[0] = NaN;
  assert(Number.isFinite(computeAutoExposure(nan, 16, 16)), 'NaN pixels are ignored');
  assert(computeAutoExposure(new Float32Array(3), 4, 4) === 1, 'short buffers fall back to 1.0');

  const c: [number, number, number] = [0.5, 0.5, 0.5];
  toneMapRGB(TONE_NEUTRAL, c);
  assert(approx(c[0], 0.46), 'Neutral tone curve matches three.js below compression');
  const hi: [number, number, number] = [10, 10, 10];
  toneMapRGB(TONE_NEUTRAL, hi);
  assert(hi[0] < 1 && hi[0] > 0.95, 'Neutral compresses highlights below 1');
  const lin: [number, number, number] = [2, -1, 0.5];
  toneMapRGB(TONE_LINEAR, lin);
  assert(lin[0] === 1 && lin[1] === 0 && lin[2] === 0.5, 'Linear tone mapping clamps');
  const aces: [number, number, number] = [0.18, 0.18, 0.18];
  toneMapRGB(TONE_ACES, aces);
  assert(aces[0] > 0.1 && aces[0] < 0.4, 'ACES maps middle grey into a plausible range');
  const agx: [number, number, number] = [0.18, 0.18, 0.18];
  toneMapRGB(TONE_AGX, agx);
  assert(agx[0] > 0.1 && agx[0] < 0.5 && approx(agx[0], agx[2], 0.02), 'AgX keeps neutral grey neutral');
  assert(approx(linearToSrgb(0.5), 0.7354, 1e-3) && linearToSrgb(-1) === 0, 'sRGB OETF');

  const img = new Float32Array([0, 0, 0, 1, 1, 1, 1, 1]); // 1x2: top black, bottom white
  const td = compositeLinearToSrgb8(img, 1, 2, 1, TONE_LINEAR, true);
  assert(td[0] === 0 && td[4] === 255 && td[3] === 255, 'CPU composite keeps top-down rows');
  const bu = compositeLinearToSrgb8(img, 1, 2, 1, TONE_LINEAR, false);
  assert(bu[0] === 255 && bu[4] === 0, 'CPU composite flips bottom-up rows');
  const ex = compositeLinearToSrgb8(new Float32Array([0.25, 0.25, 0.25, 1]), 1, 1, 2, TONE_LINEAR, true);
  assert(ex[0] === Math.round(255 * linearToSrgb(0.5)), 'CPU composite applies exposure before the curve');
}

// 3. Equirect environments
{
  const eq = fillEquirect(8, 4, (x, y, z) => [x, y, z]);
  assert(eq[1] < -0.8 && eq[(3 * 8) * 4 + 1] > 0.8, 'equirect row 0 looks down, last row looks up (three.js convention)');
  const noon = evaluateDaylightState(12, 145);
  const zen = daylightSkyRadiance(0, 1, 0, noon);
  const gnd = daylightSkyRadiance(0, -1, 0, noon);
  assert(zen[2] > zen[0] && zen[2] > gnd[2], 'noon sky: blue zenith brighter than ground');
  const ld = noon.lightDirection;
  const toSun = daylightSkyRadiance(ld[0], ld[1], ld[2], noon);
  assert(toSun[0] < 3, 'sky env excludes the sun disc (analytic sun light provides it)');
  assert(studioRadiance(0, 1, 0)[0] > studioRadiance(0, -1, 0)[0], 'studio: overhead softbox brighter than floor');
}

// 4. Reversible scene session on a real three.js scene
{
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
  camera.position.set(0, 1.6, 4);
  camera.lookAt(0, 1, 0);
  const pmrem = new THREE.Texture();
  pmrem.mapping = 306; // CubeUVReflectionMapping (not exported by three)
  scene.environment = pmrem;
  scene.environmentIntensity = 0.56;
  const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  scene.add(sun);
  for (let i = 0; i < 40; i++) {
    const pl = new THREE.PointLight(0xffffff, 1 + i, 0, 2);
    pl.position.set(i - 20, 2.5, i % 2 ? -1 : -30);
    scene.add(pl);
  }
  const sky = new THREE.Mesh(new THREE.SphereGeometry(50), new THREE.ShaderMaterial());
  sky.name = '__three_live_daylight_sky__';
  scene.add(sky);
  const overlay = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.ShaderMaterial());
  scene.add(overlay);
  const line = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  scene.add(line);
  const envMapMat = new THREE.MeshStandardMaterial({vertexColors: true});
  envMapMat.envMap = pmrem;
  const walls = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 4), envMapMat);
  scene.add(walls);
  const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial(), 3);
  for (let i = 0; i < 3; i++) inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(i, 0.5, 0));
  scene.add(inst);
  const ledMat = new THREE.MeshStandardMaterial({color: 0x111111, emissive: 0xffffff, emissiveIntensity: 5});
  const led = new THREE.Mesh(new THREE.BoxGeometry(1, 0.02, 0.05), ledMat);
  led.position.set(0, 2.9, 0);
  scene.add(led);
  const chrome = new THREE.MeshStandardMaterial({metalness: 1, roughness: 0});
  const mirrorMesh = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShaderMaterial());
  scene.add(mirrorMesh);
  scene.updateMatrixWorld(true);

  const sizes: Array<[number, number]> = [];
  const origRender = () => {};
  const viewer: Record<string, unknown> = {
    scene,
    camera,
    canvas: {width: 800, height: 600},
    renderer: {
      setSize: (w: number, h: number) => sizes.push([w, h]),
      setPixelRatio: () => {},
      getPixelRatio: () => 1,
    },
    three: THREE,
    timeOfDay: null,
    gltf: {asset: {extras: {threeLiveAOBaked: true}}},
    planarMirrors: {mirrors: [{mesh: mirrorMesh, originalMaterial: chrome}]},
    render: origRender,
    requestRender: () => {},
  };
  const childCount = scene.children.length;
  const s = beginSceneSession(viewer, {
    width: 640,
    height: 360,
    backend: 'webgl',
    maxLights: 8,
    emissiveLights: true,
    flattenInstances: true,
    resize: true,
    PointLight: THREE.PointLight,
  });
  assert(!hemi.visible, 'session hides raster-only hemisphere fill');
  assert(!sky.visible && !overlay.visible && !line.visible, 'session hides sky dome, ShaderMaterial overlays and lines');
  assert(envMapMat.envMap === null && envMapMat.vertexColors === false, 'session strips PMREM envMap + baked vertex AO');
  assert(mirrorMesh.material === chrome, 'session restores planar mirror physical material');
  assert(!inst.visible && s.stats.flattenedInstances === 3, 'session flattens InstancedMesh for the WebGL backend');
  assert(sun.visible, 'directional sun is always kept');
  const visiblePoints = scene.children.filter((o) => (o as THREE.PointLight).isPointLight && o.visible && !o.name.startsWith('__tl_pt_emissive'));
  assert(visiblePoints.length === 7 && s.stats.culledLights === 33, `light budget keeps 7 point lights + sun (got ${visiblePoints.length})`);
  assert(visiblePoints.every((l) => l.position.z === -1), 'light budget keeps nearby lights over distant brighter ones');
  assert(visiblePoints.some((l) => (l as THREE.PointLight).intensity === 22), 'light budget keeps the nearest strong light');
  assert(s.stats.emissiveProxies === 1 && scene.children.some((o) => o.name.startsWith('__tl_pt_emissive')), 'emissive LED proxied as a point light');
  const env = scene.environment as THREE.Texture & {isDataTexture?: boolean};
  assert(env !== pmrem && env.isDataTexture === true && env.mapping === THREE.EquirectangularReflectionMapping, 'PMREM env replaced by a float equirect');
  assert(scene.background === env && s.stats.environment === 'studio', 'null background shows the studio environment');
  assert(scene.environmentIntensity === 1, 'studio env intensity is physical (1.0)');
  assert(camera.aspect === 640 / 360 && sizes[0][0] === 640 && sizes[0][1] === 360, 'renderer + camera sized for the photo');
  assert(viewer['render'] !== origRender, 'raster render paused while the session is active');

  // Upstream tracers decorate geometries in place; the session must undo it.
  walls.geometry.setAttribute('tangent', new THREE.BufferAttribute(new Float32Array(4 * 24), 4));
  (walls.geometry as unknown as Record<string, unknown>)['boundsTree'] = {};
  s.restore();
  s.restore(); // idempotent
  assert(
    !walls.geometry.getAttribute('tangent') && !('boundsTree' in walls.geometry),
    'restore removes tracer-added tangents + boundsTree',
  );
  assert(hemi.visible && sky.visible && overlay.visible && line.visible && inst.visible, 'restore re-shows hidden objects');
  assert(envMapMat.envMap === pmrem && envMapMat.vertexColors === true, 'restore puts envMap + vertexColors back');
  assert(mirrorMesh.material instanceof THREE.ShaderMaterial, 'restore puts the live mirror material back');
  assert(scene.children.length === childCount, 'restore removes temp instance meshes + emissive proxies');
  assert(scene.children.every((o) => o.visible), 'restore re-shows culled lights');
  assert(scene.environment === pmrem && scene.background === null && scene.environmentIntensity === 0.56, 'restore puts env/background/intensity back');
  assert(camera.aspect === 1.5 && viewer['render'] === origRender, 'restore resets aspect + raster loop');

  viewer['timeOfDay'] = 12;
  const day = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgpu'});
  assert(day.stats.environment === 'daylight' && scene.background === scene.environment, 'daylight session uses the sky as env + background');
  assert(day.stats.culledLights === 0 && inst.visible, 'WebGPU session keeps all lights and native instancing');
  day.restore();
  viewer['timeOfDay'] = null;
  viewer['hasCustomEnv'] = true;
  const hdr = {image: {data: new Float32Array(16), width: 2, height: 2}, mapping: 0, needsUpdate: false};
  viewer['customEnvSource'] = hdr;
  const h = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgpu'});
  assert(h.stats.environment === 'hdr' && scene.environment === (hdr as unknown), 'custom HDR equirect source is traced directly');
  h.restore();
  viewer['hasCustomEnv'] = false;
  viewer['customEnvSource'] = null;
  const cubeBg = new THREE.Texture();
  cubeBg.mapping = 301; // CubeReflectionMapping
  scene.environment = null;
  scene.background = cubeBg;
  const n = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgl'});
  assert(n.stats.environment === 'none' && scene.background === null, 'untraceable cube background is dropped when no env replaces it');
  n.restore();
  assert(scene.background === cubeBg, 'restore puts the cube background back');
  scene.environment = pmrem;
  scene.background = null;

  // Host edits made mid-session survive restore (only owned values revert).
  const hostEnv = new THREE.Texture();
  const e1 = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgl'});
  scene.environment = hostEnv; // e.g. time-of-day / environment-image swap
  e1.restore();
  assert(scene.environment === hostEnv, 'restore keeps an environment the host swapped in mid-session');
  scene.environment = pmrem;

  // The WebGPU tracer flips the camera to WebGPU clip space; restore undoes it.
  const e2 = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgpu', cameraAspect: true});
  (camera as unknown as {coordinateSystem: number}).coordinateSystem = 2001;
  e2.restore();
  assert((camera as unknown as {coordinateSystem: number}).coordinateSystem === 2000, 'restore resets camera.coordinateSystem to WebGL');
  assert(camera.aspect === 1.5, 'WebGPU session restores the aspect');

  // Token-based raster pause: nested/out-of-order restores never strand a no-op render.
  const a1 = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgl', pauseRaster: 'render'});
  const a2 = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgl', pauseRaster: 'all'});
  a1.restore();
  a2.restore();
  assert(viewer['render'] === origRender, 'out-of-order session restores leave the real render');

  // Non-indexed geometry gaining an index (upstream BVH) is undone.
  const tri = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)), new THREE.MeshStandardMaterial());
  scene.add(tri);
  const e3 = beginSceneSession(viewer, {width: 64, height: 64, backend: 'webgpu'});
  tri.geometry.setIndex([0, 1, 2]);
  e3.restore();
  assert(tri.geometry.index === null, 'restore drops an index the tracer added');
  scene.remove(tri);
}

// 4b. InstancedMesh flattening: instanceColor, mirrored winding, cache staleness
{
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  const mat = new THREE.MeshStandardMaterial();
  const im = new THREE.InstancedMesh(geo, mat, 2);
  im.setMatrixAt(0, new THREE.Matrix4());
  im.setMatrixAt(1, new THREE.Matrix4().makeScale(-1, 1, 1));
  im.setColorAt(0, new THREE.Color(1, 0, 0));
  im.setColorAt(1, new THREE.Color(0, 0, 1));
  scene.add(im);
  scene.updateMatrixWorld(true);
  const v: Record<string, unknown> = {scene, camera, three: THREE, renderer: {}};
  const s1 = beginSceneSession(v, {width: 64, height: 64, backend: 'webgl', flattenInstances: true});
  const flat = scene.children.find((o) => o.name.startsWith('__tl_pt_inst_')) as THREE.Mesh;
  const fg = flat.geometry;
  const col = fg.getAttribute('color');
  assert(Boolean(col) && col.getX(0) === 1 && col.getZ(3) === 1, 'instanceColor baked into flattened vertex colors');
  assert((flat.material as THREE.MeshStandardMaterial).vertexColors === true && flat.material !== mat, 'flattened instanceColor uses a vertex-color material clone');
  const idx = fg.index!;
  assert(idx.getX(3) === 3 && idx.getX(4) === 5 && idx.getX(5) === 4, 'mirrored non-indexed instance flips winding');
  s1.restore();
  const mat2 = new THREE.MeshStandardMaterial({color: 0x00ff00});
  im.material = mat2;
  const s2 = beginSceneSession(v, {width: 64, height: 64, backend: 'webgl', flattenInstances: true});
  const flat2 = scene.children.find((o) => o.name.startsWith('__tl_pt_inst_')) as THREE.Mesh;
  assert(flat2 !== flat && (flat2.material as THREE.MeshStandardMaterial).color.g === 1, 'material swap invalidates the flatten cache');
  s2.restore();
  assert(!scene.children.some((o) => o.name.startsWith('__tl_pt_inst_')) && im.visible, 'flatten restore');

  // envMap stripping bumps material.version; the flatten cache must still hit.
  mat2.envMap = new THREE.Texture();
  const s3 = beginSceneSession(v, {width: 64, height: 64, backend: 'webgl', flattenInstances: true});
  const f3 = scene.children.find((o) => o.name.startsWith('__tl_pt_inst_'));
  s3.restore();
  const s4 = beginSceneSession(v, {width: 64, height: 64, backend: 'webgl', flattenInstances: true});
  const f4 = scene.children.find((o) => o.name.startsWith('__tl_pt_inst_'));
  s4.restore();
  assert(Boolean(f3) && f3 === f4, 'flatten cache hits across sessions despite envMap stripping');
}

// 4d. Legacy tracer disposal frees owned uniforms but never shared textures
{
  const shared = new THREE.Texture();
  const owned = new THREE.Texture();
  const envSrc = new THREE.Texture();
  let sharedDisposed = false, ownedDisposed = false, envSrcDisposed = false, infoDisposed = false;
  shared.addEventListener('dispose', () => (sharedDisposed = true));
  owned.addEventListener('dispose', () => (ownedDisposed = true));
  envSrc.addEventListener('dispose', () => (envSrcDisposed = true));
  const envInfo = {map: envSrc as unknown, dispose() { infoDisposed = true; (this.map as {dispose(): void}).dispose(); }};
  const material = new THREE.ShaderMaterial({uniforms: {backgroundMap: {value: shared}, owned: {value: owned}, envMapInfo: {value: envInfo}}});
  disposeWebGLPathTracer({_pathTracer: {material}, dispose() {}}, [envSrc]);
  assert(ownedDisposed && infoDisposed, 'tracer disposal frees owned uniform textures');
  assert(!sharedDisposed && !envSrcDisposed, 'tracer disposal never frees backgroundMap / shared env sources');
}

// 4c. Half-float decode + transparent CPU composite
{
  const h = halfToFloat32(new Uint16Array([0x3c00, 0xc000, 0x0000, 0x7c00, 0x3800]));
  assert(h[0] === 1 && h[1] === -2 && h[2] === 0 && h[3] === Infinity && h[4] === 0.5, 'halfToFloat32 decodes binary16');
  const t = compositeLinearToSrgb8(new Float32Array([1, 1, 1, 0]), 1, 1, 1, TONE_LINEAR, true, true);
  const o = compositeLinearToSrgb8(new Float32Array([1, 1, 1, 0]), 1, 1, 1, TONE_LINEAR, true, false);
  assert(t[3] === 0 && o[3] === 255, 'transparent composite keeps tracer alpha; opaque forces 255');
  const half = compositeLinearToSrgb8(new Float32Array([0.5, 0.5, 0.5, 0.5]), 1, 1, 1, TONE_LINEAR, true, true);
  assert(half[0] === 255 && half[3] === 128, 'transparent composite un-premultiplies edge pixels');
  const bg = new Float32Array(16 * 16 * 4);
  for (let i = 0; i < 256; i++) bg.set(i < 128 ? [0.045, 0.045, 0.045, 1] : [0, 0, 0, 0], i * 4);
  assert(approx(computeAutoExposure(bg, 16, 16), 4, 0.05), 'auto-exposure ignores alpha-0 background pixels');

  // 4d. makeFloatDataTexture preserves isDataTexture on .clone() (three-gpu-pathtracer preprocessEnvMap)
  const floatTex = makeFloatDataTexture(THREE.Texture, new Float32Array(4 * 4 * 4), 4, 4, true);
  const clonedTex = floatTex.clone();
  const floatTex2 = makeFloatDataTexture(THREE.Texture, new Float32Array(4 * 4 * 4), 4, 4, false);
  assert(
    floatTex.isDataTexture === true &&
      clonedTex.isDataTexture === true &&
      clonedTex instanceof THREE.Texture &&
      floatTex.constructor === floatTex2.constructor &&
      floatTex.constructor !== THREE.Texture,
    'makeFloatDataTexture preserves isDataTexture across .clone() via cached subclass prototype',
  );
}

// 5. Backend registry validation
registerWebGPUPathTracerBackend({} as never);
assert(resolveWebGPUPathTracerBackend() === null, 'incomplete WebGPU backends are rejected');

// 6. Idle mode lifecycle with a mock WebGLPathTracer
let sampleCalls = 0;
let resetCalls = 0;
let disposeCalls = 0;
let lightsSyncCalls = 0;
let lastTiles: [number, number] = [0, 0];
let lastBounces = 0;

class MockWebGLPathTracer implements WebGLPathTracerLike {
  public bounces = 5;
  public renderScale = 1;
  public samples = 0;
  public tiles = {
    set: (x: number, y: number) => {
      lastTiles = [x, y];
    },
  };
  constructor(_renderer: unknown) {}
  setScene(_scene: unknown, _camera: unknown): void {
    this.samples = 0;
  }
  updateCamera(): void {}
  updateLights(): void {
    lightsSyncCalls++;
  }
  reset(): void {
    this.samples = 0;
    resetCalls++;
  }
  renderSample(): void {
    lastBounces = this.bounces;
    this.samples++;
    sampleCalls++;
  }
  dispose(): void {
    disposeCalls++;
  }
}

registerPathTracerBackend(MockWebGLPathTracer);
attrs.set('pathtrace-samples', '3');
attrs.set('pathtrace-bounces', '6');

const mockViewer = {
  backendName: 'threejs',
  renderer: {setSize: (_w: number, _h: number) => {}, toneMappingExposure: 1.25, toneMapping: 7},
  scene: new THREE.Scene(),
  camera: {
    position: {x: 0, y: 1, z: 3},
    quaternion: {x: 0, y: 0, z: 0, w: 1},
    fov: 45,
    aspect: 1,
    updateProjectionMatrix: () => {},
  },
  container: {parentElement: mockHost},
  canvas: {width: 800, height: 600},
  xrSessionActive: false,
  playingAnimation: false,
  resize: () => {},
  render: () => {},
};

assert(stepPathTracer(mockViewer, 1000) === null, 'waits during initial camera sig');
assert(stepPathTracer(mockViewer, 1100) === null, 'waits before idleMs elapses');
assert(sampleCalls === 0, 'no samples rendered before idleMs');

const d1 = stepPathTracer(mockViewer, 1250)!;
assert(d1.sample === 1 && !d1.converged && d1.backend === 'webgl', 'sample 1/3');
assert(lastBounces === 6 && lastTiles[0] === 2 && lastTiles[1] === 2, 'applies bounces & 2x2 tiles');
const d2 = stepPathTracer(mockViewer, 1266)!;
assert(d2.sample === 2 && !d2.converged, 'sample 2/3');
const d3 = stepPathTracer(mockViewer, 1282)!;
assert(d3.sample === 3 && d3.converged, 'sample 3/3 converged');

const d4 = stepPathTracer(mockViewer, 1300)!;
assert(d4.converged && sampleCalls === 3, '0% idle GPU: no extra renderSample after convergence');

syncPathTracerScene(mockViewer, 'lights');
assert(lightsSyncCalls === 1 && resetCalls >= 1, 'syncPathTracerScene calls updateLights & reset');

mockViewer.camera.position.x = 1.5;
assert(stepPathTracer(mockViewer, 1600) === null, 'camera move cancels tracing in idle mode');

mockViewer.xrSessionActive = true;
assert(stepPathTracer(mockViewer, 2000) === null, 'WebXR stereo stays on rasterizer');
mockViewer.xrSessionActive = false;

assert(stepPathTracer({...mockViewer, isWebGPURenderer: true}, 2100) === null, 'idle mode skips WebGPU viewers');

// 7. renderPhoto() / renderPhotoResult(): clamping, progress, fallbacks, abort
const progressLog: PathTraceProgressDetail[] = [];
const resizedTo: Array<[number, number]> = [];
mockViewer.renderer.setSize = (w: number, h: number) => resizedTo.push([w, h]);

async function runAsyncTests() {
  const blob = await renderPhoto(mockViewer, {
    width: 9999,
    height: 9999,
    samples: 4,
    bounces: 12,
    format: 'webp',
    onProgress: (p) => progressLog.push(p),
  });
  assert(blob instanceof Blob && blob.type === 'image/webp', 'renderPhoto returns webp Blob');
  assert(
    resizedTo[0][0] === MAX_PT_RESOLUTION && resizedTo[0][1] === MAX_PT_RESOLUTION,
    'renderPhoto clamps resolution to MAX_PT_RESOLUTION',
  );
  assert(lastTiles[0] === 4 && lastTiles[1] === 4, 'renderPhoto uses 4x4 tiles above 720p');
  assert(lastBounces === MAX_PT_BOUNCES, 'renderPhoto clamps bounces to MAX_PT_BOUNCES');
  const rendering = progressLog.filter((p) => p.stage === 'rendering');
  assert(
    rendering.length === 4 && rendering[3].converged && rendering[3].backend === 'webgl',
    'renderPhoto reports per-sample progress through convergence',
  );
  assert(progressLog[0].stage === 'building', 'renderPhoto reports the BVH build stage first');

  // WebGPU registered but unavailable (no navigator.gpu) -> automatic WebGL fallback.
  registerWebGPUPathTracerBackend({
    WebGPUPathTracer: class {} as never,
    WebGPURenderer: class {} as never,
    RenderTarget: class {} as never,
    FloatType: 1015,
  });
  const res = await renderPhotoResult(mockViewer, {width: 128, height: 128, samples: 2});
  assert(res.backend === 'webgl', `auto backend falls back from WebGPU to WebGL (got ${res.backend})`);
  assert(res.fallbackErrors.length === 1 && res.fallbackErrors[0].startsWith('webgpu:'), 'fallback reason recorded');
  const only = await renderPhotoResult(mockViewer, {width: 128, height: 128, samples: 2, backend: 'webgpu'});
  assert(only.backend === 'raster' && only.fallbackErrors.length === 1, 'backend: webgpu without WebGPU degrades to raster');
  let threwStrictGpu = false;
  try {
    await renderPhotoResult(mockViewer, {samples: 1, backend: 'webgpu', strict: true});
  } catch (e) {
    threwStrictGpu = /webgpu/i.test(String((e as Error).message));
  }
  assert(threwStrictGpu, 'strict: true surfaces the backend failure');
  registerWebGPUPathTracerBackend(null);

  // Abort before start.
  const ac = new AbortController();
  ac.abort();
  let aborted = false;
  try {
    await renderPhotoResult(mockViewer, {samples: 2, signal: ac.signal});
  } catch (e) {
    aborted = (e as Error).name === 'AbortError';
  }
  assert(aborted, 'aborted signal rejects with AbortError');

  // A tracer that never accumulates times out and falls back to raster.
  class StuckTracer extends MockWebGLPathTracer {
    override renderSample(): void {}
  }
  registerPathTracerBackend(StuckTracer);
  const stuck = await renderPhotoResult(mockViewer, {samples: 2, timeoutMs: 1000});
  assert(stuck.backend === 'raster' && /timed out/.test(stuck.fallbackErrors[0] ?? ''), 'stalled tracer times out to raster fallback');
  registerPathTracerBackend(MockWebGLPathTracer);

  // A lost WebGL context (e.g. a crashed WebGPU device took the GPU process
  // down) rejects with PathTracerContextLostError instead of a garbage photo.
  let lostNow = false;
  const lostViewer = {...mockViewer, renderer: {...mockViewer.renderer, getContext: () => ({isContextLost: () => lostNow})}};
  assert(!isViewerContextLost(lostViewer) && !isViewerContextLost({}), 'isViewerContextLost: live / missing contexts');
  lostNow = true;
  let lostErr: unknown = null;
  try {
    await renderPhotoResult(lostViewer, {samples: 2});
  } catch (e) {
    lostErr = e;
  }
  assert(
    lostErr instanceof PathTracerContextLostError && (lostErr as {contextLost?: boolean}).contextLost === true,
    'lost WebGL context rejects with PathTracerContextLostError (no raster fallback)',
  );
  class LosingTracer extends MockWebGLPathTracer {
    override renderSample(): void {
      super.renderSample();
      lostNow = true;
    }
  }
  lostNow = false;
  registerPathTracerBackend(LosingTracer);
  lostErr = null;
  try {
    await renderPhotoResult(lostViewer, {samples: 4});
  } catch (e) {
    lostErr = e;
  }
  assert(lostErr instanceof PathTracerContextLostError, 'context loss mid-trace aborts the render');
  registerPathTracerBackend(MockWebGLPathTracer);

  // Photo during an active idle session + concurrent photos on one viewer.
  {
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
    const hemi = new THREE.HemisphereLight();
    scene.add(hemi);
    const cam = new THREE.PerspectiveCamera(50, 1.25, 0.1, 100);
    const realRender = () => {};
    const realRequest = () => {};
    const iv: Record<string, unknown> = {
      backendName: 'threejs',
      renderer: {setSize: () => {}, setPixelRatio: () => {}, getPixelRatio: () => 1, toneMappingExposure: 1, toneMapping: 7},
      scene,
      camera: cam,
      three: THREE,
      container: {parentElement: mockHost},
      canvas: {width: 100, height: 80},
      xrSessionActive: false,
      playingAnimation: false,
      render: realRender,
      requestRender: realRequest,
    };
    stepPathTracer(iv, 10000);
    stepPathTracer(iv, 20000);
    assert(!hemi.visible && iv['render'] !== realRender, 'idle session active before the photo');
    let activeDuring = false;
    let stepDuring: unknown = 'unset';
    const p1 = renderPhotoResult(iv, {
      width: 64, height: 64, samples: 2,
      onProgress: () => {
        activeDuring = isPhotoActive(iv);
        stepDuring = stepPathTracer(iv, 30000);
      },
    });
    const p2 = renderPhotoResult(iv, {width: 64, height: 64, samples: 2});
    const [r1, r2] = await Promise.all([p1, p2]);
    assert(r1.backend === 'webgl' && r2.backend === 'webgl', 'concurrent photos both trace');
    assert(activeDuring && stepDuring === null, 'idle mode stands down while a photo is active');
    assert(iv['render'] === realRender && iv['requestRender'] === realRequest && !Object.prototype.hasOwnProperty.call(iv, 'update'), 'photo-during-idle restores the real raster hooks');
    assert(hemi.visible && !isPhotoActive(iv), 'scene fully restored after concurrent photos');
    assert(cam.aspect === 1.25, 'camera aspect restored after concurrent photos');

    // A host requestRender() mid-idle ends the session so edits show.
    stepPathTracer(iv, 40000);
    stepPathTracer(iv, 50000);
    assert(!hemi.visible, 'idle session re-established');
    (iv['requestRender'] as () => void)();
    assert(hemi.visible && iv['render'] === realRender && iv['requestRender'] === realRequest, 'host requestRender ends the idle session');

    // Abort mid-trace restores everything.
    const ac = new AbortController();
    let abortedMid = false;
    try {
      await renderPhotoResult(iv, {width: 64, height: 64, samples: 50, signal: ac.signal, onProgress: (d) => d.sample === 2 && ac.abort()});
    } catch (e) {
      abortedMid = (e as Error).name === 'AbortError';
    }
    assert(abortedMid && iv['render'] === realRender && hemi.visible, 'abort mid-trace rejects and restores the scene');

    // Idle setScene failure restores the scene and disables idle mode.
    pathTracerPlugin.onClearScene?.(iv as never);
    class ThrowingTracer extends MockWebGLPathTracer {
      override setScene(): void {
        throw new Error('BVH build failed');
      }
    }
    registerPathTracerBackend(ThrowingTracer);
    stepPathTracer(iv, 60000);
    stepPathTracer(iv, 70000);
    stepPathTracer(iv, 80000);
    assert(hemi.visible && iv['render'] === realRender, 'idle setScene failure restores the scene');
    assert(pathTracerPlugin.needsContinuousFrame?.(iv as never) === false, 'idle mode disabled after a build failure');
    registerPathTracerBackend(MockWebGLPathTracer);
    pathTracerPlugin.onDispose?.(iv as never);
  }

  // OIDN weights: HTTP errors fail, pinned hashes are verified, bytes cached per URL.
  {
    const hexToBuf = (hex: string) => new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16))).buffer;
    let fetches = 0;
    let digestHex = OIDN_WEIGHTS_SHA256[DEFAULT_OIDN_WEIGHTS_URL];
    const unets: Array<[number, unknown]> = [];
    const loader = createOidnWeightsLoader({
      initUNetFromBuffer: async (buf, backend) => {
        unets.push([buf.byteLength, backend]);
        return {ok: true};
      },
      fetch: async (url: string) => {
        fetches++;
        if (url.endsWith('404.tza')) return new Response('nope', {status: 404});
        return new Response(new Uint8Array(1234));
      },
      digest: async () => hexToBuf(digestHex),
    });
    const dev = {device: 'gpu'};
    const u1 = await loader.initUNetFromURL(DEFAULT_OIDN_WEIGHTS_URL, dev, {hdr: true});
    await loader.initUNetFromURL(DEFAULT_OIDN_WEIGHTS_URL, dev, {hdr: true});
    assert(Boolean((u1 as {ok?: boolean}).ok) && fetches === 1 && unets.length === 2 && unets[0][0] === 1234 && unets[0][1] === dev, 'OIDN weights download once, verified, and feed initUNetFromBuffer');
    let httpErr = '';
    try {
      await loader.initUNetFromURL('https://example.test/404.tza');
    } catch (e) {
      httpErr = String((e as Error).message);
    }
    assert(/HTTP 404/.test(httpErr), 'OIDN weights reject HTTP errors (oidn-webgpu does not)');
    const bad = createOidnWeightsLoader({
      initUNetFromBuffer: async () => ({}),
      fetch: async () => new Response(new Uint8Array(10)),
      digest: async () => hexToBuf('00'.repeat(32)),
    });
    let shaErr = '';
    try {
      await bad.initUNetFromURL(DEFAULT_OIDN_WEIGHTS_URL);
    } catch (e) {
      shaErr = String((e as Error).message);
    }
    assert(/SHA-256 mismatch/.test(shaErr) && !bad.cache.has(DEFAULT_OIDN_WEIGHTS_URL), 'tampered default weights are rejected and not cached');
    digestHex = '11'.repeat(32);
    const self = await loader.initUNetFromURL('/weights/rt_hdr_alb_nrm.tza');
    assert(Boolean((self as {ok?: boolean}).ok), 'self-hosted weights skip the pinned-hash check');
    // A black-holed download times out, rejects and is evicted for retry.
    let aborted = false;
    const hang = createOidnWeightsLoader({
      initUNetFromBuffer: async () => ({}),
      fetch: (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, rej) => init?.signal?.addEventListener('abort', () => { aborted = true; rej(new Error('aborted')); })),
      timeoutMs: 30,
    });
    let toErr = '';
    try {
      await hang.initUNetFromURL('https://example.test/slow.tza');
    } catch (e) {
      toErr = String((e as Error).message);
    }
    assert(/timed out/.test(toErr) && aborted && !hang.cache.has('https://example.test/slow.tza'), 'stalled OIDN weights download times out, aborts and is not cached');
    const huge = createOidnWeightsLoader({
      initUNetFromBuffer: async () => ({}),
      fetch: async () => new Response(new Uint8Array(4), {headers: {'content-length': String(64 * 1024 * 1024)}}),
    });
    let bigErr = '';
    try {
      await huge.initUNetFromURL('https://example.test/huge.tza');
    } catch (e) {
      bigErr = String((e as Error).message);
    }
    assert(/exceeds/.test(bigErr), 'oversized Content-Length is rejected before downloading');
  }

  // Off-main-thread BVH builds: feature detection, photo + idle worker paths.
  {
    const g = globalThis as unknown as {Worker?: unknown};
    const hadWorker = 'Worker' in g;
    const prevWorker = g.Worker;
    g.Worker = class {};
    let created = 0;
    let disposed = 0;
    class ReadyWorker {
      _workerPromise = Promise.resolve();
      constructor() {
        created++;
      }
      generate() {
        return Promise.resolve({});
      }
      dispose() {
        disposed++;
      }
    }
    class BlockedWorker {
      _workerPromise = Promise.reject(new Error('CSP worker-src'));
      constructor() {
        this._workerPromise.catch(() => {});
      }
      dispose() {}
    }
    class HangingWorker {
      _workerPromise = new Promise(() => {});
      dispose() {}
    }
    assert((await canUseBVHWorker(ReadyWorker)) === true && disposed === 1, 'BVH worker probe passes and disposes its probe worker');
    assert((await canUseBVHWorker(ReadyWorker)) === true && created === 1, 'a verified BVH worker class is not re-probed');
    assert((await canUseBVHWorker(BlockedWorker)) === false, 'a CSP-blocked BVH worker falls back (probe false)');
    assert((await canUseBVHWorker(HangingWorker, 30)) === false, 'a BVH worker that never starts times out to the main thread');
    // Timeouts aren't cached as hard failures (a slow first start may succeed later).
    let slowReady!: () => void;
    class SlowWorker {
      _workerPromise = new Promise<void>((r) => (slowReady = r));
      dispose() {}
    }
    const slow1 = await createBVHWorker(SlowWorker, 20);
    const slowP = createBVHWorker(SlowWorker, 1000);
    slowReady();
    assert(slow1 === null && (await slowP) instanceof SlowWorker, 'BVH worker start timeouts are retried, not cached');
    assert((await createBVHWorker(null)) === null, 'no registered worker class -> main-thread build');
    const w = await createBVHWorker(ReadyWorker);
    assert(w instanceof ReadyWorker && created === 2, 'createBVHWorker returns a ready instance');

    // Photo: the legacy tracer builds via setSceneAsync with the worker.
    let asyncBuilds = 0;
    let syncBuilds = 0;
    let workerSet: unknown = null;
    class AsyncTracer extends MockWebGLPathTracer {
      setBVHWorker(wk: unknown) {
        workerSet = wk;
      }
      async setSceneAsync(scene: unknown, camera: unknown) {
        await new Promise((r) => setTimeout(r, 5));
        asyncBuilds++;
        super.setScene(scene, camera);
      }
      override setScene(scene: unknown, camera: unknown) {
        syncBuilds++;
        super.setScene(scene, camera);
      }
    }
    registerPathTracerBackend(AsyncTracer);
    registerPathTracerBVHWorker(ReadyWorker);
    const before = disposed;
    const r1 = await renderPhotoResult(mockViewer, {width: 64, height: 64, samples: 2, backend: 'webgl'});
    assert(r1.backend === 'webgl' && asyncBuilds === 1 && syncBuilds === 0 && workerSet instanceof ReadyWorker, 'photo builds the BVH in the worker');
    assert(disposed === before + 1, 'photo disposes its BVH worker');
    registerPathTracerBVHWorker(BlockedWorker);
    await renderPhotoResult(mockViewer, {width: 64, height: 64, samples: 2, backend: 'webgl'});
    assert(syncBuilds === 1, 'photo falls back to the synchronous build when workers are blocked');

    // A hung worker build (upstream never settles) times out and the photo
    // rebuilds synchronously on a fresh tracer instead of hanging the lock.
    class HungTracer extends AsyncTracer {
      override setSceneAsync(): Promise<void> {
        return new Promise(() => {});
      }
    }
    registerPathTracerBackend(HungTracer);
    registerPathTracerBVHWorker(ReadyWorker);
    const hungStart = Date.now();
    const rHung = await renderPhotoResult(mockViewer, {width: 64, height: 64, samples: 2, backend: 'webgl', timeoutMs: 1000});
    assert(
      rHung.backend === 'webgl' && syncBuilds === 2 && Date.now() - hungStart < 5000,
      `hung worker build times out and falls back to a synchronous build (backend=${rHung.backend}, sync=${syncBuilds}, ms=${Date.now() - hungStart}, errs=${rHung.fallbackErrors})`,
    );
    const acHung = new AbortController();
    setTimeout(() => acHung.abort(), 20);
    let hungAborted = false;
    try {
      await renderPhotoResult(mockViewer, {width: 64, height: 64, samples: 2, backend: 'webgl', signal: acHung.signal});
    } catch (e) {
      hungAborted = (e as Error).name === 'AbortError';
    }
    assert(hungAborted, 'abort during a worker build rejects promptly');
    registerPathTracerBackend(AsyncTracer);

    // Idle: no samples while the worker build is in flight; a stale build is discarded.
    registerPathTracerBVHWorker(ReadyWorker);
    pathTracerPlugin.onClearScene?.(mockViewer as never);
    asyncBuilds = 0;
    const t0 = 900000;
    mockViewer.camera.position.x = 7;
    stepPathTracer(mockViewer, t0);
    assert(stepPathTracer(mockViewer, t0 + 1000) === null, 'idle: build starts, no sample yet');
    assert(stepPathTracer(mockViewer, t0 + 1016) === null, 'idle: still building');
    await new Promise((r) => setTimeout(r, 30));
    const d = stepPathTracer(mockViewer, t0 + 1100);
    assert(Boolean(d) && d!.sample === 1 && asyncBuilds === 1, 'idle: samples start once the worker build lands');
    mockViewer.camera.position.x = 8; // camera move ends the session mid-trace
    stepPathTracer(mockViewer, t0 + 1200);
    stepPathTracer(mockViewer, t0 + 2500); // new build begins
    mockViewer.camera.position.x = 9; // ...and is invalidated before it lands
    stepPathTracer(mockViewer, t0 + 2510);
    await new Promise((r) => setTimeout(r, 30));
    assert(stepPathTracer(mockViewer, t0 + 2520) === null, 'idle: a build for an ended session is discarded');

    // Clearing the scene mid-build (worker build never settles) must not
    // wedge idle mode: the next model builds and traces normally.
    registerPathTracerBackend(HungTracer);
    pathTracerPlugin.onClearScene?.(mockViewer as never);
    mockViewer.camera.position.x = 10;
    stepPathTracer(mockViewer, t0 + 3000);
    stepPathTracer(mockViewer, t0 + 4500); // hung build starts
    await new Promise((r) => setTimeout(r, 10));
    const disposedBefore = disposed;
    pathTracerPlugin.onClearScene?.(mockViewer as never); // load another model
    assert(disposed === disposedBefore + 1, 'clearing mid-build terminates the BVH worker');
    registerPathTracerBackend(AsyncTracer);
    asyncBuilds = 0;
    mockViewer.camera.position.x = 11;
    stepPathTracer(mockViewer, t0 + 5000);
    stepPathTracer(mockViewer, t0 + 6500);
    await new Promise((r) => setTimeout(r, 30));
    const d2 = stepPathTracer(mockViewer, t0 + 6600);
    assert(Boolean(d2) && asyncBuilds === 1, 'idle mode recovers after a scene clear during a hung build');

    // Cancelled while the worker is still starting: it's disposed once up.
    let startReady!: () => void;
    let slowDisposed = 0;
    class SlowStartWorker {
      _workerPromise = new Promise<void>((r) => (startReady = r));
      generate() {
        return Promise.resolve({});
      }
      dispose() {
        slowDisposed++;
      }
    }
    registerPathTracerBVHWorker(SlowStartWorker);
    pathTracerPlugin.onClearScene?.(mockViewer as never);
    mockViewer.camera.position.x = 12;
    stepPathTracer(mockViewer, t0 + 7000);
    stepPathTracer(mockViewer, t0 + 8500); // build begins, worker starting
    pathTracerPlugin.onClearScene?.(mockViewer as never); // cancel during startup
    startReady();
    await new Promise((r) => setTimeout(r, 10));
    assert(slowDisposed === 1, 'a worker started for a cancelled build is disposed (no leak)');
    pathTracerPlugin.onClearScene?.(mockViewer as never);
    registerPathTracerBVHWorker(null);
    registerPathTracerBackend(MockWebGLPathTracer);
    if (hadWorker) g.Worker = prevWorker;
    else delete g.Worker;
  }

  // Graceful fallback when backend is absent vs strict: true
  registerPathTracerBackend(null);
  const fallbackBlob = await renderPhoto(mockViewer, {format: 'png'});
  assert(fallbackBlob instanceof Blob && fallbackBlob.type === 'image/png', 'fallback returns png Blob');
  const fallbackRes = await renderPhotoResult(mockViewer, {});
  assert(fallbackRes.backend === 'raster' && fallbackRes.exposure === 1.25, 'raster fallback reports the viewer exposure');

  let threwStrict = false;
  try {
    await renderPhoto(mockViewer, {strict: true});
  } catch {
    threwStrict = true;
  }
  assert(threwStrict, 'strict: true throws when backend is absent');

  pathTracerPlugin.onDispose?.(mockViewer as never);
  assert(disposeCalls >= 2, 'dispose cleans up both interactive & photo tracers');

  resetPathTracer(mockViewer);
  console.log(`Path Tracer tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runAsyncTests();
