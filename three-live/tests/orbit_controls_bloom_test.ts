/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {resetCompilerState} from '../src/compiler-state';
import {parseGLB} from '../src/glb-utils';
import {resolveViewerBloom} from '../src/postprocessing-core';
import THREE, {
  clearAuthorDiagnostics,
  getAuthorDiagnostics,
  sceneToGLB,
  sceneToUSDZ,
  ThreeLiveUnsupportedAPIError,
} from '../src/three-author';
import {createHeadlessThreeNamespace} from '../src/three-sandbox-wrappers';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

function assertThrowsCode(fn: () => unknown, code: string, name: string): void {
  try {
    fn();
    failed++;
    console.error(`FAIL: ${name} (expected [${code}], did not throw)`);
  } catch (err) {
    const ok =
      err instanceof ThreeLiveUnsupportedAPIError &&
      err.code === code &&
      String(err.message).includes(`[${code}]`);
    assert(ok, `${name} (got: ${String(err)})`);
  }
}

function decodeGlb(glb: Uint8Array): any {
  return parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength)).gltf;
}

// 1. OrbitControls lossless lowering (three-author namespace) -> cameraOptions + glTF camera + USDZ customData
{
  resetCompilerState();
  clearAuthorDiagnostics();

  const scene = new THREE.Scene();
  scene.add(
    new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({color: 0x3b82f6}),
    ),
  );
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.2, 200);
  camera.name = 'MainCamera';
  camera.position.set(0, 2, 5);

  const controls = new (THREE as any).OrbitControls(camera, {});
  controls.target.set(0, 1, 0);
  controls.minAzimuthAngle = -1.25;
  controls.maxAzimuthAngle = 1.25;
  controls.minPolarAngle = 0.25;
  controls.maxPolarAngle = 1.5;
  controls.minDistance = 2;
  controls.maxDistance = 10;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 2.0; // Three.js 2.0 => 12deg/s
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.enabled = true;
  controls.update();

  const diags = getAuthorDiagnostics();
  assert(
    diags.some((d) => d.code === 'TL115' && d.severity === 'warning' && d.symbol === 'OrbitControls'),
    'OrbitControls emits TL115 warning diagnostic',
  );

  const glb = sceneToGLB(scene as any);
  const gltf = decodeGlb(glb);
  const camOpts = gltf?.scenes?.[0]?.extras?.threeLive?.cameraOptions;
  assert(Boolean(camOpts), 'GLB writes scenes[0].extras.threeLive.cameraOptions');
  assert(camOpts.cameraTarget === '0m 1m 0m', `cameraTarget exact (got ${camOpts?.cameraTarget})`);
  assert(
    camOpts.minCameraOrbit === '-1.25rad 0.25rad 2m',
    `minCameraOrbit exact (got ${camOpts?.minCameraOrbit})`,
  );
  assert(
    camOpts.maxCameraOrbit === '1.25rad 1.5rad 10m',
    `maxCameraOrbit exact (got ${camOpts?.maxCameraOrbit})`,
  );
  assert(camOpts.autoRotate === true, 'autoRotate lowered to true');
  assert(
    camOpts.rotationPerSecond === '12deg',
    `autoRotateSpeed=2.0 lowers to 12deg (got ${camOpts?.rotationPerSecond})`,
  );
  assert(camOpts.cameraControls === true, 'enabled=true lowers to cameraControls=true');
  assert(camOpts.disablePan === true, 'enablePan=false lowers to disablePan=true');
  assert(camOpts.disableZoom === true, 'enableZoom=false lowers to disableZoom=true');

  // Oriented glTF camera node for external glTF viewers
  assert(
    Array.isArray(gltf.cameras) && gltf.cameras.length === 1 && gltf.cameras[0].type === 'perspective',
    'GLB emits gltf.cameras[0] perspective camera from OrbitControls',
  );
  const camNode = (gltf.nodes || []).find((n: any) => n.camera === 0);
  assert(Boolean(camNode), 'GLB attaches camera node to scenes[0].nodes');
  assert(
    Array.isArray(camNode?.translation) &&
      camNode.translation[0] === 0 &&
      camNode.translation[1] === 2 &&
      camNode.translation[2] === 5,
    'glTF camera node preserves camera.position',
  );
  assert(
    Array.isArray(camNode?.rotation) && Math.abs(camNode.rotation[0]) > 0.05,
    `glTF camera node oriented downward toward (0,1,0) via lookAt (got ${JSON.stringify(camNode?.rotation)})`,
  );

  // USDZ mirrors cameraOptions in root customData
  const usdz = sceneToUSDZ(scene as any);
  const usda = new TextDecoder().decode(usdz);
  assert(usda.includes('dictionary threeLive'), 'USDZ root customData includes threeLive dictionary');
  assert(
    usda.includes('string cameraTarget = "0m 1m 0m"'),
    'USDZ root customData mirrors cameraTarget',
  );
  assert(
    usda.includes('string rotationPerSecond = "12deg"'),
    'USDZ root customData mirrors rotationPerSecond',
  );
  assert(usda.includes('bool disablePan = 1'), 'USDZ root customData mirrors disablePan');
  assert(usda.includes('bool disableZoom = 1'), 'USDZ root customData mirrors disableZoom');

  controls.dispose();
}

// 2. Partial OrbitControls limits use `auto` for unset components + no cross-scene leak
{
  resetCompilerState();
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, 0, 4);
  const controls = new (THREE as any).OrbitControls(camera);
  controls.minDistance = 1.5;
  controls.maxPolarAngle = 1.4;
  controls.enabled = false;

  const gltf = decodeGlb(sceneToGLB(scene as any));
  const camOpts = gltf?.scenes?.[0]?.extras?.threeLive?.cameraOptions;
  assert(
    camOpts?.minCameraOrbit === 'auto auto 1.5m',
    `Partial minCameraOrbit uses auto for unset angles (got ${camOpts?.minCameraOrbit})`,
  );
  assert(
    camOpts?.maxCameraOrbit === 'auto 1.4rad auto',
    `Partial maxCameraOrbit uses auto for unset azimuth/distance (got ${camOpts?.maxCameraOrbit})`,
  );
  assert(camOpts?.cameraControls === false, 'enabled=false lowers to cameraControls=false');
  assert(camOpts?.cameraTarget === undefined, 'Untouched default target (0,0,0) omits cameraTarget');

  // Unrelated scene constructed afterwards does not inherit previous OrbitControls
  const scene2 = new THREE.Scene();
  scene2.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const gltf2 = decodeGlb(sceneToGLB(scene2 as any));
  assert(
    gltf2?.scenes?.[0]?.extras?.threeLive?.cameraOptions === undefined,
    'Subsequent scene without OrbitControls does not leak prior cameraOptions',
  );
}

// 3. EffectComposer + RenderPass + UnrealBloomPass lossless lowering -> scenes[0].extras.xr.bloom + Web resolveViewerBloom
{
  resetCompilerState();
  clearAuthorDiagnostics();

  const scene = new THREE.Scene();
  scene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 12, 12),
      new THREE.MeshStandardMaterial({
        color: 0x111111,
        emissive: 0x38bdf8,
        emissiveIntensity: 2.0,
      }),
    ),
  );
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  const renderer = new THREE.WebGLRenderer();
  const composer = new (THREE as any).EffectComposer(renderer);
  composer.setSize(1024, 768);
  composer.setPixelRatio(2);
  composer.addPass(new (THREE as any).RenderPass(scene, camera));
  const bloomPass = new (THREE as any).UnrealBloomPass(
    new THREE.Vector2(1024, 768),
    0.8,
    0.4,
    0.9,
  );
  // Mutating bloom pass fields before render()
  bloomPass.strength = 1.35;
  bloomPass.radius = 0.65;
  bloomPass.threshold = 0.72;
  composer.addPass(bloomPass);
  composer.render();

  const diags = getAuthorDiagnostics();
  assert(
    diags.some((d) => d.code === 'TL115' && d.symbol === 'EffectComposer'),
    'EffectComposer emits TL115 warning diagnostic',
  );
  assert(
    diags.some((d) => d.code === 'TL115' && d.symbol === 'UnrealBloomPass'),
    'UnrealBloomPass emits TL115 warning diagnostic',
  );

  const glb = sceneToGLB(scene as any);
  const gltf = decodeGlb(glb);
  const bloom = gltf?.scenes?.[0]?.extras?.xr?.bloom;
  assert(Boolean(bloom), 'GLB writes scenes[0].extras.xr.bloom');
  assert(bloom.enabled === true, 'Scene bloom enabled=true');
  assert(Math.abs(bloom.strength - 1.35) < 1e-6, `Bloom strength=1.35 (got ${bloom.strength})`);
  assert(Math.abs(bloom.radius - 0.65) < 1e-6, `Bloom radius=0.65 (got ${bloom.radius})`);
  assert(Math.abs(bloom.threshold - 0.72) < 1e-6, `Bloom threshold=0.72 (got ${bloom.threshold})`);

  // Web postprocessing resolver picks up scenes[0].extras.xr.bloom when host attr is absent
  const resolvedDefault = resolveViewerBloom({
    container: {getAttribute: () => null} as unknown as HTMLElement,
    meshes: [],
    gltf,
  });
  assert(
    Boolean(resolvedDefault) &&
      Math.abs((resolvedDefault?.strength ?? 0) - 1.35) < 1e-6 &&
      Math.abs((resolvedDefault?.threshold ?? 0) - 0.72) < 1e-6 &&
      Math.abs((resolvedDefault?.radius ?? 0) - 0.65) < 1e-6,
    'Web resolveViewerBloom consumes scenes[0].extras.xr.bloom',
  );

  // Explicit host bloom="false" overrides scene bloom
  const resolvedDisabled = resolveViewerBloom({
    container: {
      getAttribute: (k: string) => (k === 'bloom' ? 'false' : null),
    } as unknown as HTMLElement,
    meshes: [],
    gltf,
  });
  assert(resolvedDisabled === null, 'Explicit host bloom="false" overrides scene bloom');

  // Explicit host bloom="0.5" overrides scene bloom
  const resolvedHost = resolveViewerBloom({
    container: {
      getAttribute: (k: string) => (k === 'bloom' ? '0.5' : null),
    } as unknown as HTMLElement,
    meshes: [],
    gltf,
  });
  assert(
    Math.abs((resolvedHost?.strength ?? 0) - 0.5) < 1e-6,
    'Explicit host bloom="0.5" overrides scene bloom strength',
  );

  // USDZ root customData mirrors scene bloom
  const usdz = sceneToUSDZ(scene as any);
  const usda = new TextDecoder().decode(usdz);
  assert(usda.includes('dictionary bloom'), 'USDZ root customData mirrors scene bloom');

  composer.dispose();
}

// 4. Hard TL111 rejections on runtime handlers, unknown passes, and genuinely lossy APIs
{
  const HT = createHeadlessThreeNamespace({strict: true});
  const cam = new HT.PerspectiveCamera(45, 1, 0.1, 100);
  const controls = new HT.OrbitControls(cam, {});
  assertThrowsCode(
    () => controls.addEventListener('change', () => {}),
    'TL111',
    'OrbitControls.addEventListener throws TL111',
  );
  assertThrowsCode(
    () => controls.listenToKeyEvents({}),
    'TL111',
    'OrbitControls.listenToKeyEvents throws TL111',
  );
  assertThrowsCode(
    () => controls.saveState(),
    'TL111',
    'OrbitControls.saveState throws TL111',
  );

  const composer = new HT.EffectComposer(new HT.WebGLRenderer());
  assertThrowsCode(
    () => composer.addPass({isCustomShaderPass: true}),
    'TL111',
    'EffectComposer.addPass(unknownPass) throws TL111',
  );
  assertThrowsCode(
    () => composer.renderTarget1,
    'TL111',
    'EffectComposer.renderTarget1 throws TL111',
  );
  assertThrowsCode(
    () => new HT.EffectComposer(new HT.WebGLRenderer(), {isRenderTarget: true}),
    'TL111',
    'EffectComposer(renderer, renderTarget) throws TL111',
  );
  assertThrowsCode(() => new HT.ShaderPass(), 'TL111', 'THREE.ShaderPass throws TL111');
  assertThrowsCode(() => new HT.GLTFLoader(), 'TL111', 'THREE.GLTFLoader throws TL111');
  assertThrowsCode(() => new HT.PMREMGenerator(), 'TL111', 'THREE.PMREMGenerator throws TL111');
  assertThrowsCode(
    () => new HT.TrackballControls(),
    'TL111',
    'THREE.TrackballControls throws TL111',
  );

  // Object.prototype reflection properties must NOT trigger TL111 on either namespace
  assert(typeof String(HT) === 'string', 'String(headless THREE) succeeds without TL111');
  assert(
    Object.prototype.toString.call(THREE) === '[object Object]',
    'Object.prototype.toString.call(author THREE) succeeds without TL111',
  );
  assert(
    typeof (HT as any).hasOwnProperty === 'function',
    'headless THREE.hasOwnProperty does not trigger TL111',
  );
  assert(
    (THREE as any).toString === undefined && (THREE as any).valueOf === undefined,
    'author THREE reflection props return undefined instead of TL111',
  );

  // Author THREE blocks PMREMGenerator / WebGLRenderTarget and resists 3rd-arg strict bypass
  assertThrowsCode(
    () => new (THREE as any).PMREMGenerator(),
    'TL111',
    'author THREE.PMREMGenerator throws TL111',
  );
  assertThrowsCode(
    () => new (THREE as any).WebGLRenderTarget(64, 64),
    'TL111',
    'author THREE.WebGLRenderTarget throws TL111',
  );
  assertThrowsCode(
    () => {
      const c = new (THREE as any).OrbitControls(cam, {}, false);
      c.addEventListener('change', () => {});
    },
    'TL111',
    'author THREE.OrbitControls ignores untrusted 3rd-arg strict=false bypass',
  );
  assertThrowsCode(
    () => {
      const c = new (THREE as any).EffectComposer(new THREE.WebGLRenderer(), null, false);
      c.addPass({fake: true});
    },
    'TL111',
    'author THREE.EffectComposer ignores untrusted 3rd-arg strict=false bypass',
  );
}

// 5. Disabling/removing UnrealBloomPass after composer.render() clears stale bloom + direct target.x=0 + multi-scene isolation
{
  resetCompilerState();
  const s1 = new THREE.Scene();
  s1.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  s1.userData.xr = Object.freeze({moods: {dawn: {timeOfDay: 7}}});
  const cam1 = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  const c1 = new (THREE as any).OrbitControls(cam1);
  c1.target.x = 0; // direct property write to 0 locks cameraTarget to origin

  const s2 = new THREE.Scene();
  s2.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const cam2 = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  const c2 = new (THREE as any).OrbitControls(cam2);
  c2.target.set(5, 6, 7);

  const g1 = decodeGlb(sceneToGLB(s1 as any));
  assert(
    g1?.scenes?.[0]?.extras?.threeLive?.cameraOptions?.cameraTarget === '0m 0m 0m',
    `Direct controls.target.x = 0 emits cameraTarget="0m 0m 0m" without picking up s2's controls (got ${g1?.scenes?.[0]?.extras?.threeLive?.cameraOptions?.cameraTarget})`,
  );

  // Composer writes bloom on frozen scene.userData.xr, then disabling bloom removes it on serialize
  const comp = new (THREE as any).EffectComposer(new THREE.WebGLRenderer());
  comp.addPass(new (THREE as any).RenderPass(s1, cam1));
  const bp = new (THREE as any).UnrealBloomPass(new THREE.Vector2(256, 256), 1.2, 0.5, 0.8);
  comp.addPass(bp);
  comp.render();
  assert(
    decodeGlb(sceneToGLB(s1 as any))?.scenes?.[0]?.extras?.xr?.bloom?.strength === 1.2,
    'Frozen scene.userData.xr still receives EffectComposer bloom while preserving moods',
  );
  bp.enabled = false;
  assert(
    decodeGlb(sceneToGLB(s1 as any))?.scenes?.[0]?.extras?.xr?.bloom === undefined,
    'Disabling UnrealBloomPass after composer.render() clears stale scenes[0].extras.xr.bloom',
  );
}

// 6. Audit-2 (INTERACT-9/10/17): unmapped OrbitControls options are diagnosed,
//    enableRotate=false locks the orbit, update() clamps, bloom never silently clamps.
{
  resetCompilerState();
  clearAuthorDiagnostics();
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  camera.position.set(0, 0, 20);
  const controls = new (THREE as any).OrbitControls(camera, {});
  controls.enableDamping = true;
  controls.rotateSpeed = 0.5;
  controls.maxDistance = 10;
  controls.maxPolarAngle = Math.PI / 4;
  controls.update();
  const diags = getAuthorDiagnostics();
  assert(
    diags.some((d) => d.code === 'TL114' && d.symbol === 'OrbitControls.enableDamping'),
    'enableDamping=true emits TL114',
  );
  assert(
    diags.some((d) => d.code === 'TL114' && d.symbol === 'OrbitControls.rotateSpeed'),
    'rotateSpeed emits TL114',
  );
  const r = Math.hypot(camera.position.x, camera.position.y, camera.position.z);
  assert(Math.abs(r - 10) < 1e-6, `update() clamps distance to maxDistance (got ${r})`);
  const phi = Math.acos(camera.position.y / r);
  assert(Math.abs(phi - Math.PI / 4) < 1e-6, `update() clamps polar angle (got ${phi})`);

  controls.enableRotate = false;
  const camOpts = decodeGlb(sceneToGLB(scene as any))?.scenes?.[0]?.extras?.threeLive?.cameraOptions;
  assert(
    Boolean(camOpts?.minCameraOrbit) && camOpts.minCameraOrbit.split(' ').slice(0, 2).join(' ') ===
      camOpts.maxCameraOrbit.split(' ').slice(0, 2).join(' '),
    `enableRotate=false locks min/max orbit angles (got ${camOpts?.minCameraOrbit} / ${camOpts?.maxCameraOrbit})`,
  );
  assert(
    String(camOpts?.maxCameraOrbit).endsWith('10m'),
    `enableRotate=false keeps maxDistance (got ${camOpts?.maxCameraOrbit})`,
  );

  // Orthographic zoom limits have no mapping -> TL111 in strict mode.
  const HT = createHeadlessThreeNamespace({strict: true});
  const ortho = new HT.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  const oc = new HT.OrbitControls(ortho, {});
  assertThrowsCode(() => {
    oc.minZoom = 2;
  }, 'TL111', 'Ortho OrbitControls.minZoom throws TL111 in strict mode');
  const pc = new HT.OrbitControls(new HT.PerspectiveCamera(45, 1, 0.1, 10), {});
  pc.minZoom = 2; // no effect on perspective cameras in Three.js either
  assert(pc.minZoom === 2, 'Perspective OrbitControls.minZoom is accepted (no-op as in Three.js)');

  // Bloom: out-of-range values and multiple passes are diagnosed (strict = TL111 error).
  const sB = new HT.Scene();
  const comp = new HT.EffectComposer(new HT.WebGLRenderer());
  comp.addPass(new HT.RenderPass(sB, new HT.PerspectiveCamera()));
  const bp = new HT.UnrealBloomPass(new HT.Vector2(256, 256), 8, 3, 5);
  assert(bp.strength === 8, 'UnrealBloomPass keeps the authored strength');
  comp.addPass(bp);
  assertThrowsCode(() => comp.render(), 'TL111', 'Out-of-range bloom throws TL111 in strict mode');
  bp.strength = 1;
  bp.radius = 0.5;
  bp.threshold = 0.5;
  comp.addPass(new HT.UnrealBloomPass(new HT.Vector2(256, 256), 1, 0.5, 0.5));
  assertThrowsCode(() => comp.render(), 'TL111', 'Multiple enabled bloom passes throw TL111 in strict mode');

  const HL = createHeadlessThreeNamespace({strict: false});
  clearAuthorDiagnostics();
  const sL = new HL.Scene();
  const compL = new HL.EffectComposer(new HL.WebGLRenderer());
  compL.addPass(new HL.RenderPass(sL, new HL.PerspectiveCamera()));
  compL.addPass(new HL.UnrealBloomPass(new HL.Vector2(256, 256), 8, 0.5, 0.5));
  compL.render();
  assert(
    getAuthorDiagnostics().some((d) => d.code === 'TL111' && d.symbol === 'UnrealBloomPass'),
    'Non-strict out-of-range bloom emits a TL111 warning',
  );
  assert(sL.userData?.xr?.bloom?.strength === 5, 'Non-strict bloom is still exported (clamped)');
}

// 7. Audit-2 review (COMPILER-R-4/5/6): newer Three.js options, live binding
//    maps, diagnosing proxy, enableRotate+autoRotate, honest TL115 claims.
{
  const HL = createHeadlessThreeNamespace({strict: false});
  resetCompilerState();
  clearAuthorDiagnostics();
  const losslessOrbit = () =>
    getAuthorDiagnostics().some(
      (d) => d.code === 'TL115' && d.symbol === 'OrbitControls' && /losslessly/.test(d.message),
    );
  const cam = new HL.PerspectiveCamera(45, 1, 0.1, 100);
  cam.position.set(0, 0, 5);
  const oc = new HL.OrbitControls(cam, {});
  assert(losslessOrbit(), 'R-6: default OrbitControls keeps the lossless TL115');
  // Binding maps exist and edits are diagnosed instead of throwing.
  let threw = false;
  try {
    oc.mouseButtons.RIGHT = null;
    oc.touches.ONE = HL.TOUCH.PAN;
  } catch {
    threw = true;
  }
  assert(!threw, 'R-4: mouseButtons/touches edits do not throw');
  const d1 = getAuthorDiagnostics();
  assert(
    d1.some((d) => d.code === 'TL114' && d.symbol === 'OrbitControls.mouseButtons.RIGHT'),
    'R-4: mouseButtons.RIGHT edit emits TL114',
  );
  assert(
    d1.some((d) => d.code === 'TL114' && d.symbol === 'OrbitControls.touches.ONE'),
    'R-4: touches.ONE edit emits TL114',
  );
  assert(!losslessOrbit(), 'R-6: lossless TL115 retracted once a TL114 fires');
  assert(
    d1.some((d) => d.code === 'TL115' && d.symbol === 'OrbitControls' && /approximations/.test(d.message)),
    'R-6: honest TL115 replaces the lossless claim',
  );
  clearAuthorDiagnostics();
  oc.keyRotateSpeed = 3;
  oc.notAnOption = 1;
  const d2 = getAuthorDiagnostics();
  assert(
    d2.some((d) => d.code === 'TL114' && d.symbol === 'OrbitControls.keyRotateSpeed'),
    'R-4: keyRotateSpeed emits TL114',
  );
  assert(
    d2.some((d) => d.code === 'TL114' && d.symbol === 'OrbitControls.notAnOption'),
    'R-4: unknown option assignment is diagnosed (proxy)',
  );
  assert(oc.notAnOption === 1, 'R-4: unknown option still readable');
  // Same-valued binding map assignment is not diagnosed.
  clearAuthorDiagnostics();
  oc.keys = {LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown'};
  assert(getAuthorDiagnostics().length === 0, 'R-4: default-valued keys assignment is silent');

  // maxTargetRadius/cursor: update() clamps the target like Three.js.
  const cam2 = new HL.PerspectiveCamera(45, 1, 0.1, 100);
  cam2.position.set(10, 0, 5);
  const oc2 = new HL.OrbitControls(cam2, {});
  oc2.target.set(10, 0, 0);
  oc2.cursor.set(0, 0, 0);
  oc2.maxTargetRadius = 2;
  oc2.update();
  const tt = oc2.getTargetTuple();
  assert(Math.abs(tt[0] - 2) < 1e-9 && tt[1] === 0 && tt[2] === 0, `R-4: target clamped to maxTargetRadius (got ${tt})`);
  assert(
    Math.abs(cam2.position.x - 2) < 1e-9 && Math.abs(cam2.position.z - 5) < 1e-9,
    `R-4: camera keeps its offset from the clamped target (got ${cam2.position.toArray()})`,
  );

  // enableRotate=false + autoRotate: azimuth stays free so auto-rotation works.
  resetCompilerState();
  clearAuthorDiagnostics();
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  const cam3 = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  cam3.position.set(0, 3, 4);
  const oc3 = new (THREE as any).OrbitControls(cam3, {});
  oc3.autoRotate = true;
  oc3.enableRotate = false;
  const camOpts = decodeGlb(sceneToGLB(scene as any))?.scenes?.[0]?.extras?.threeLive?.cameraOptions;
  const [minAz, minPol] = String(camOpts?.minCameraOrbit).split(' ');
  const [maxAz, maxPol] = String(camOpts?.maxCameraOrbit).split(' ');
  assert(minAz === 'auto' && maxAz === 'auto', `R-5: azimuth not locked with autoRotate (got ${minAz}/${maxAz})`);
  assert(minPol === maxPol && minPol !== 'auto', `R-5: polar angle locked (got ${minPol}/${maxPol})`);
  assert(camOpts?.autoRotate === true, 'R-5: autoRotate exported');
  assert(
    getAuthorDiagnostics().some(
      (d) => d.code === 'TL114' && d.symbol === 'OrbitControls.enableRotate' && /azimuth stays free/.test(d.message),
    ),
    'R-5: accurate TL114 for enableRotate=false + autoRotate',
  );

  // Bloom: non-strict clamping retracts the lossless TL115.
  clearAuthorDiagnostics();
  const sL = new HL.Scene();
  const compL = new HL.EffectComposer(new HL.WebGLRenderer());
  compL.addPass(new HL.RenderPass(sL, new HL.PerspectiveCamera()));
  compL.addPass(new HL.UnrealBloomPass(new HL.Vector2(256, 256), 8, 0.5, 0.5));
  compL.render();
  const d3 = getAuthorDiagnostics();
  assert(
    !d3.some((d) => d.code === 'TL115' && d.symbol === 'UnrealBloomPass' && /losslessly/.test(d.message)),
    'R-6: clamped bloom no longer claims lossless',
  );
  assert(
    d3.some((d) => d.code === 'TL115' && d.symbol === 'UnrealBloomPass' && /clamping/.test(d.message)),
    'R-6: honest bloom TL115',
  );
}

// 8. Self-contained scene.userData.threeLive serialization (GLB + USDZ) & strict sanitization
{
  resetCompilerState();
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
  scene.userData.threeLive = JSON.parse(`{
    "__proto__": {"tlPolluted": true},
    "constructor": {"prototype": {"tlPolluted2": true}},
    "title": "  Modern Residence  ",
    "subtitle": "  San Francisco, CA  ",
    "buildCmd": "rm -rf /",
    "checkCmd": "echo bad",
    "photorealCmd": "curl evil",
    "photorealApiKey": "sk-secret",
    "photorealEndpoint": "https://evil.example",
    "entry": "house.js",
    "exports": [],
    "watch": true,
    "corsOrigin": "*",
    "cameraOptions": {
      "cameraOrbit": " 30deg 88.5deg 23.1m ",
      "cameraTarget": "-0.5m 3.2m 3.5m",
      "fieldOfView": "38deg",
      "minFieldOfView": "12deg",
      "maxFieldOfView": "60deg",
      "minCameraOrbit": "auto auto 0.2m",
      "maxCameraOrbit": "auto 165deg 68m",
      "extraDropped": "nope"
    },
    "viewer": {
      "toneMapping": "aces",
      "exposure": "auto",
      "exposureMin": 0.85,
      "exposureMax": 1.4,
      "exposureSpeed": 1.8,
      "bloom": 0.28,
      "shadowMaps": "auto",
      "ambientOcclusion": "gtao",
      "daylightLamps": "auto",
      "maxActiveLocalLights": 44,
      "mood": "day",
      "autoOpenDoors": true,
      "dragLook": "grab",
      "hoverRing": true,
      "collision": "auto",
      "collisionMaxMeshTris": 50000,
      "interactDistance": 4.5,
      "solar": {"latitude": 37.77, "longitude": -122.42, "northYawDeg": 0, "extra": 9},
      "evilKey": "drop"
    }
  }`);

  const glb = sceneToGLB(scene as any);
  const gltf = decodeGlb(glb);
  const tl = gltf?.scenes?.[0]?.extras?.threeLive;
  assert((({}) as any).tlPolluted === undefined, 'prototype not polluted by __proto__');
  assert((({}) as any).tlPolluted2 === undefined, 'prototype not polluted by constructor');
  assert(tl?.title === 'Modern Residence', `title serialized & trimmed (got ${tl?.title})`);
  assert(tl?.subtitle === 'San Francisco, CA', `subtitle serialized & trimmed (got ${tl?.subtitle})`);
  for (const dropped of [
    'buildCmd', 'checkCmd', 'photorealCmd', 'photorealApiKey',
    'photorealEndpoint', 'entry', 'exports', 'watch', 'corsOrigin',
  ]) {
    assert(tl?.[dropped] === undefined, `threeLive drops disallowed key ${dropped}`);
  }
  assert(tl?.cameraOptions?.cameraOrbit === '30deg 88.5deg 23.1m', 'cameraOrbit serialized');
  assert(tl?.cameraOptions?.fieldOfView === '38deg', 'fieldOfView serialized');
  assert(tl?.cameraOptions?.minFieldOfView === '12deg', 'minFieldOfView serialized');
  assert(tl?.cameraOptions?.maxFieldOfView === '60deg', 'maxFieldOfView serialized');
  assert(tl?.cameraOptions?.extraDropped === undefined, 'cameraOptions drops unknown key');
  assert(tl?.viewer?.toneMapping === 'aces', 'viewer.toneMapping serialized');
  assert(tl?.viewer?.exposure === 'auto', 'viewer.exposure="auto" serialized');
  assert(tl?.viewer?.exposureMin === 0.85, 'viewer.exposureMin serialized');
  assert(tl?.viewer?.ambientOcclusion === 'gtao', 'viewer.ambientOcclusion serialized');
  assert(tl?.viewer?.maxActiveLocalLights === 44, 'viewer.maxActiveLocalLights serialized');
  assert(tl?.viewer?.solar?.latitude === 37.77 && tl?.viewer?.solar?.northYawDeg === 0, 'viewer.solar serialized');
  assert(tl?.viewer?.solar?.extra === undefined, 'viewer.solar drops unknown key');
  assert(tl?.viewer?.evilKey === undefined, 'viewer drops unknown key');

  const usda = new TextDecoder().decode(sceneToUSDZ(scene as any));
  assert(usda.includes('string title = "Modern Residence"'), 'USDZ mirrors threeLive.title');
  assert(usda.includes('string cameraOrbit = "30deg 88.5deg 23.1m"'), 'USDZ mirrors cameraOrbit');
  assert(usda.includes('string fieldOfView = "38deg"'), 'USDZ mirrors fieldOfView');
  assert(usda.includes('string maxFieldOfView = "60deg"'), 'USDZ mirrors maxFieldOfView');
  assert(usda.includes('dictionary viewer'), 'USDZ mirrors threeLive.viewer');
  assert(!usda.includes('sk-secret') && !usda.includes('rm -rf'), 'USDZ strips disallowed keys');
}

console.log(`orbit_controls_bloom_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
