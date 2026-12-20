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

import {getSharedRegistry, registerPlugin} from '../src/plugin';
import {cadPlugin} from '../src/plugins/cad';
import {
  installProceduralExtension,
  proceduralPlugin,
} from '../src/plugins/procedural';
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  buildSandboxWorkerSource,
  clearAuthorWarnings,
  getAuthorWarnings,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Scene,
  SceneQuotaValidator,
  SphereGeometry,
  THREE,
  Vector3,
} from '../src/three-author';
import {sceneToCanvas3D, sceneToGLB, sceneToUSDZ} from '../src/three-convert';
import {validateXRTraits} from '../src/xr-trait-schema';
import textureFixture from './fixtures/texture_cases.json';

registerPlugin(cadPlugin);
registerPlugin(proceduralPlugin);

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string): void {
  if (condition) {
    console.log(`   ✅ [PASS] ${testName}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${testName}`);
    failed++;
  }
}

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function runProceduralTests(): void {
  console.log('📐 Running Three-Procedural (Box3 & Sphere) Unit Tests...\n');

  clearAuthorWarnings();

  // 1. Zero unsupported warnings & Worker standalone serialization
  const Box3Ctor = THREE.Box3;
  const SphereCtor = THREE.Sphere;
  assert(
    typeof Box3Ctor === 'function' && typeof SphereCtor === 'function',
    'THREE.Box3 and THREE.Sphere are exposed via authorNamespace',
  );
  assert(
    getAuthorWarnings().length === 0,
    'Accessing THREE.Box3 and THREE.Sphere emits zero unsupported warnings',
  );

  const fnSource = installProceduralExtension.toString();
  assert(
    !fnSource.includes('__publicField'),
    'installProceduralExtension.toString() contains no external esbuild class-field helpers',
  );
  const isolatedFn = new Function(`return (${fnSource});`)();
  assert(
    typeof isolatedFn === 'function',
    'installProceduralExtension deserializes cleanly in an isolated Worker scope',
  );
  const workerSrc = buildSandboxWorkerSource('/three-live.min.js', 'nonce123');
  assert(
    workerSrc.includes('isBox3') && workerSrc.includes('isSphere'),
    'buildSandboxWorkerSource embeds procedural extension installer for Web Workers',
  );

  // 2. Empty Box3 & Sphere invariants
  const emptyBox = new THREE.Box3();
  assert(
    emptyBox.isBox3 === true && emptyBox.isEmpty(),
    'Default Box3 is empty',
  );
  assert(
    emptyBox.getCenter().equals(new Vector3(0, 0, 0)) &&
      emptyBox.getSize().equals(new Vector3(0, 0, 0)),
    'Empty Box3 getCenter() and getSize() return (0, 0, 0)',
  );
  assert(
    emptyBox.distanceToPoint(new Vector3(1, 2, 3)) === Infinity,
    'Empty Box3 distanceToPoint is Infinity',
  );
  emptyBox.expandByScalar(5).translate(new Vector3(1, 2, 3));
  assert(
    emptyBox.isEmpty(),
    'Expanding or translating an empty Box3 leaves it empty',
  );

  const emptySphere = new THREE.Sphere();
  assert(
    emptySphere.isSphere === true && emptySphere.isEmpty(),
    'Default Sphere is empty (radius = -1)',
  );
  assert(
    emptySphere.distanceToPoint(new Vector3(0, 0, 0)) === Infinity &&
      !emptySphere.containsPoint(new Vector3(0, 0, 0)),
    'Empty Sphere distanceToPoint is Infinity and containsPoint is false',
  );

  // 3. Negative expandByScalar shrinking below 0 normalizes to empty
  const shrunk = new THREE.Box3(
    new Vector3(-1, -1, -1),
    new Vector3(1, 1, 1),
  ).expandByScalar(-2);
  assert(
    shrunk.isEmpty() && shrunk.min.x === Infinity && shrunk.max.x === -Infinity,
    'Shrinking Box3 past zero size normalizes to canonical empty bounds',
  );

  // 4. NaN resilience in expandByPoint
  const nanBox = new THREE.Box3()
    .expandByPoint({x: NaN, y: 1, z: 2})
    .expandByPoint({x: 2, y: 4, z: 6});
  assert(
    !nanBox.isEmpty() && nanBox.min.x === 2 && nanBox.max.z === 6,
    'Box3.expandByPoint ignores NaN coordinates without corrupting bounds',
  );

  // 5. BufferAttribute getY / getZ bounds safety on 1D and 2D attributes
  const attr1D = new BufferAttribute(new Float32Array([10, 20, 30]), 1);
  assert(
    attr1D.getX(0) === 10 && attr1D.getY(0) === 0 && attr1D.getZ(0) === 0,
    'BufferAttribute getY/getZ return 0 instead of reading adjacent items when itemSize < 3',
  );

  // 6. Nested Group transforms + precise vs fast AABB
  const root = new Group();
  root.position.set(10, 0, -5);
  const childGroup = new Group();
  childGroup.rotation.z = Math.PI / 4;
  childGroup.scale.set(2, 2, 2);
  const sphereMesh = new Mesh(
    new SphereGeometry(1, 24, 16),
    new MeshStandardMaterial(),
  );
  childGroup.add(sphereMesh);
  root.add(childGroup);

  const fastBox = new THREE.Box3().setFromObject(root, false);
  const preciseBox = new THREE.Box3().setFromObject(root, true);
  const preciseCenter = preciseBox.getCenter();
  const preciseSize = preciseBox.getSize();
  assert(
    approx(preciseCenter.x, 10, 1e-3) &&
      approx(preciseCenter.y, 0, 1e-3) &&
      approx(preciseCenter.z, -5, 1e-3),
    'setFromObject computes world-space center across nested groups',
  );
  assert(
    approx(preciseSize.x, 4, 0.05) && fastBox.getSize().x > preciseSize.x,
    'setFromObject(root, true) produces tighter bounds on rotated sphere than 8-corner AABB',
  );

  // 7. InstancedMesh bounds (count=0, count=2, and out-of-bounds count clamp)
  const inst = new InstancedMesh(
    new BoxGeometry(1, 2, 1),
    new MeshStandardMaterial(),
    2,
  );
  inst.setMatrixAt(0, new Matrix4().makeTranslation(-5, 1, 0));
  inst.setMatrixAt(1, new Matrix4().makeTranslation(5, 1, 0));
  inst.count = 0;
  assert(
    new THREE.Box3().setFromObject(inst).isEmpty(),
    'InstancedMesh with count=0 produces an empty Box3',
  );
  inst.count = 999; // Exceeds capacity of 2
  const instBox = new THREE.Box3().setFromObject(inst);
  assert(
    approx(instBox.min.x, -5.5) &&
      approx(instBox.max.x, 5.5) &&
      approx(instBox.min.y, 0) &&
      approx(instBox.max.y, 2),
    'InstancedMesh bounds union active instances and clamp excessive inst.count safely',
  );

  // 8. Declarative userData.xr.text materialization before measuring bounds
  const labelMesh = new Mesh(new BufferGeometry(), new MeshStandardMaterial());
  labelMesh.userData.xr = {text: 'HI', size: 0.5};
  const labelBox = new THREE.Box3().setFromObject(labelMesh);
  assert(
    !labelBox.isEmpty() && labelBox.getSize().x > 0.1,
    'Box3.setFromObject materializes declarative userData.xr.text before measuring',
  );

  // 9. Cyclic hierarchy resilience
  const cycleA = new Group();
  const cycleB = new Group();
  cycleA.add(new Mesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial()));
  cycleA.children.push(cycleB);
  cycleB.children.push(cycleA);
  const cycleBox = new THREE.Box3().setFromObject(cycleA);
  assert(
    approx(cycleBox.getSize().x, 2),
    'Box3.setFromObject handles cyclic scene graphs without infinite recursion',
  );

  // 10. Intersection, clamping, parameter, intersect, union, Sphere operations
  const boxA = new THREE.Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 2));
  const boxB = new THREE.Box3(new Vector3(1, 1, 1), new Vector3(3, 3, 3));
  const boxDisjoint = new THREE.Box3(
    new Vector3(5, 5, 5),
    new Vector3(6, 6, 6),
  );
  assert(
    boxA.intersectsBox(boxB) && !boxA.intersectsBox(boxDisjoint),
    'Box3.intersectsBox detects overlapping and disjoint AABBs',
  );
  assert(
    boxA.clone().intersect(boxDisjoint).isEmpty(),
    'Disjoint Box3.intersect() returns an empty Box3',
  );
  const param = boxA.getParameter(new Vector3(0.5, 1.0, 2.0));
  assert(
    approx(param.x, 0.25) && approx(param.y, 0.5) && approx(param.z, 1.0),
    'Box3.getParameter returns normalized coordinates',
  );

  const s1 = new THREE.Sphere(new Vector3(0, 0, 0), 1);
  const s2 = new THREE.Sphere(new Vector3(4, 0, 0), 1);
  assert(
    !s1.intersectsSphere(s2) && boxA.intersectsSphere(s1),
    'Sphere.intersectsSphere and Box3.intersectsSphere agree on contact',
  );
  const mergedSphere = s1.clone().union(s2);
  assert(
    approx(mergedSphere.center.x, 2) && approx(mergedSphere.radius, 3),
    'Sphere.union computes minimal enclosing sphere of two disjoint spheres',
  );
  const clamped = s1.clampPoint(new Vector3(10, 0, 0));
  assert(
    approx(clamped.x, 1) && approx(clamped.y, 0) && approx(clamped.z, 0),
    'Sphere.clampPoint projects exterior point onto sphere surface',
  );

  // 11. BufferGeometry.computeBoundingSphere + update on geometry.scale()
  const boxGeo = new BoxGeometry(2, 2, 2);
  const bs = boxGeo.computeBoundingSphere();
  assert(
    approx(bs.radius, Math.sqrt(3), 1e-3),
    'BoxGeometry(2,2,2).computeBoundingSphere() radius is sqrt(3)',
  );
  boxGeo.scale(2, 2, 2);
  assert(
    approx(boxGeo.boundingSphere.radius, 2 * Math.sqrt(3), 1e-3),
    'BufferGeometry.scale() refreshes existing boundingSphere automatically',
  );

  // 12. Empty BufferGeometry.center() does not produce NaN
  const emptyGeo = new BufferGeometry();
  emptyGeo.center();
  assert(
    emptyGeo.boundingBox.isEmpty(),
    'Empty BufferGeometry.center() preserves empty boundingBox without NaN',
  );

  // 13. Virtual 2D <canvas> + THREE.CanvasTexture (multi-block PNG, post-draw auto-sync, zlib verification)
  assert(
    typeof THREE.CanvasTexture === 'function' &&
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function',
    'THREE.CanvasTexture and headless document.createElement("canvas") are installed',
  );

  const canvas: any = document.createElement('canvas');
  assert(
    canvas.width === 300 && canvas.height === 150,
    'document.createElement("canvas") defaults to 300x150 per HTML5 spec',
  );
  canvas.width = 256;
  canvas.height = 256;
  // Create CanvasTexture BEFORE drawing to verify automatic post-draw sync!
  const ctex = new THREE.CanvasTexture(canvas);
  const ctx = canvas.getContext('2d');
  assert(
    ctx !== null,
    'canvas.getContext("2d") returns VirtualCanvasContext2D',
  );

  // Linear gradient background (requires >65535 raw bytes at 256x256 -> multi-block DEFLATE!)
  const grad = ctx.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, '#dc2626');
  grad.addColorStop(0.5, 'rgb(37, 99, 235)');
  grad.addColorStop(1, 'hsl(150, 80%, 40%)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Even-odd hollow ring + roundRect + curves + dashed stroke + clip + typography
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(16, 16, 224, 224, 20);
  ctx.clip();

  ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
  ctx.beginPath();
  ctx.arc(128, 128, 60, 0, Math.PI * 2);
  ctx.arc(128, 128, 30, 0, Math.PI * 2);
  ctx.fill('evenodd');

  ctx.strokeStyle = 'gold';
  ctx.lineWidth = 4;
  ctx.setLineDash([10, 6]);
  ctx.beginPath();
  ctx.moveTo(24, 210);
  ctx.quadraticCurveTo(128, 180, 232, 210);
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const metrics = ctx.measureText('SECTOR 7');
  assert(
    metrics.width > 80 && metrics.actualBoundingBoxAscent > 15,
    'ctx.measureText computes positive glyph width and ascent metrics',
  );
  ctx.fillText('SECTOR 7', 128, 48);
  ctx.strokeStyle = '#38bdf8';
  ctx.strokeText('OK', 128, 224);
  ctx.restore();

  // Verify center of hollow even-odd ring kept gradient background (not white) while ring annulus is white
  const centerPx = ctx.getImageData(128, 128, 1, 1).data;
  const ringPx = ctx.getImageData(128 + 45, 128, 1, 1).data;
  assert(
    ringPx[0] > 220 &&
      ringPx[1] > 220 &&
      ringPx[2] > 220 &&
      centerPx[0] < 120 &&
      centerPx[2] > 180,
    'ctx.fill("evenodd") leaves inner hole un-filled while filling outer annulus',
  );

  // Verify putImageData / getImageData exact 1:1 round-trip and drawImage composition
  const patch = ctx.createImageData(4, 4);
  for (let i = 0; i < patch.data.length; i += 4) {
    patch.data[i] = 12;
    patch.data[i + 1] = 234;
    patch.data[i + 2] = 56;
    patch.data[i + 3] = 255;
  }
  ctx.putImageData(patch, 4, 4);
  const readBack = ctx.getImageData(4, 4, 2, 2).data;
  assert(
    readBack[0] === 12 &&
      readBack[1] === 234 &&
      readBack[2] === 56 &&
      readBack[3] === 255,
    'putImageData + getImageData round-trips exact RGBA8 pixel bytes',
  );

  // Verify multi-block PNG generated by CanvasTexture decompresses cleanly with Node's native zlib!
  const zlib = require('zlib') as typeof import('zlib');
  const pngUri: string = ctex.source;
  assert(
    ctex.isCanvasTexture === true &&
      ctex.flipY === true &&
      pngUri.startsWith('data:image/png;base64,'),
    'CanvasTexture auto-syncs post-construction canvas draws into PNG data URI without manual needsUpdate',
  );
  const pngBytes = Buffer.from(
    pngUri.slice('data:image/png;base64,'.length),
    'base64',
  );
  const ihdrW = pngBytes.readUInt32BE(16);
  const ihdrH = pngBytes.readUInt32BE(20);
  const idatLen = pngBytes.readUInt32BE(33);
  const inflated = zlib.inflateSync(pngBytes.subarray(41, 41 + idatLen));
  assert(
    ihdrW === 256 && ihdrH === 256 && inflated.length === 256 * (1 + 256 * 4),
    '256x256 CanvasTexture multi-block stored-DEFLATE IDAT stream passes native zlib.inflateSync',
  );

  // Export scene with CanvasTexture to Canvas3D / GLB / USDZ
  const ctexScene = new Scene();
  ctexScene.add(
    new Mesh(
      new BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({map: ctex}),
    ),
  );
  const {gltf: ctexGltf} = sceneToCanvas3D(ctexScene);
  const ctexGlb = sceneToGLB(ctexScene);
  const ctexUsdz = sceneToUSDZ(ctexScene);
  assert(
    ctexGltf.images?.[0]?.uri === pngUri &&
      ctexGlb.byteLength > 1000 &&
      ctexUsdz.byteLength > 1000,
    'Scene with THREE.CanvasTexture exports cleanly to Canvas3D, GLB, and USDZ',
  );

  // 14. CanvasTexture edge cases: zero size, >2048 quota guard, pathological arc sweep, prototype freeze
  const zeroCanvas: any = document.createElement('canvas');
  zeroCanvas.width = 0;
  zeroCanvas.height = 0;
  const zCtx = zeroCanvas.getContext('2d');
  zCtx.fillRect(0, 0, 10, 10);
  zCtx.fillText('NOOP', 5, 5);
  const zTex = new THREE.CanvasTexture(zeroCanvas);
  assert(
    zTex.source === '',
    'Zero-dimension CanvasTexture safely produces empty source without throwing',
  );

  const hugeCanvas: any = document.createElement('canvas');
  hugeCanvas.width = 4096;
  hugeCanvas.height = 4096;
  assert(
    hugeCanvas._data.byteLength <= 512 * 512 * 4,
    'Oversized VirtualCanvas caps internal pixel allocation at 512x512 (<= 1 MB)',
  );
  const hugeScene = new Scene();
  hugeScene.add(
    new Mesh(
      new BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({
        map: new THREE.CanvasTexture(hugeCanvas),
      }),
    ),
  );
  let quotaRejected = false;
  try {
    SceneQuotaValidator.validate(hugeScene);
  } catch (e: unknown) {
    quotaRejected = String(e).includes('SECURITY_3D_MAX_TEXTURE_DIMENSION');
  }
  assert(
    quotaRejected,
    'SceneQuotaValidator rejects >2048 CanvasTexture with SECURITY_3D_MAX_TEXTURE_DIMENSION',
  );

  // Pathological huge sweep angle completes immediately and VirtualCanvas.prototype is frozen
  const arcCanvas: any = document.createElement('canvas');
  arcCanvas.width = 64;
  arcCanvas.height = 64;
  const arcCtx = arcCanvas.getContext('2d');
  arcCtx.beginPath();
  arcCtx.arc(32, 32, 20, 0, 1e9);
  arcCtx.stroke();
  assert(
    Object.isFrozen(Object.getPrototypeOf(arcCanvas)) &&
      Object.isFrozen(Object.getPrototypeOf(arcCtx)),
    'VirtualCanvas.prototype and VirtualCanvasContext2D.prototype are frozen against prototype pollution',
  );

  // 15. THREE.MathUtils.seededRandom, randInt, and randFloatSpread
  clearAuthorWarnings();
  const s1a = THREE.MathUtils.seededRandom(42);
  const s1b = THREE.MathUtils.seededRandom();
  const s1c = THREE.MathUtils.seededRandom();
  const s2a = THREE.MathUtils.seededRandom(42);
  const s2b = THREE.MathUtils.seededRandom();
  const s2c = THREE.MathUtils.seededRandom();
  assert(
    s1a === s2a &&
      s1b === s2b &&
      s1c === s2c &&
      s1a >= 0 &&
      s1a < 1 &&
      s1a !== s1b,
    'THREE.MathUtils.seededRandom(seed) generates repeatable Mulberry32 sequences in [0, 1)',
  );
  const sOther = THREE.MathUtils.seededRandom(99);
  assert(
    sOther !== s1a,
    'Different seeds produce distinct THREE.MathUtils.seededRandom values',
  );
  const sNanA = THREE.MathUtils.seededRandom(NaN);
  const sNanB = THREE.MathUtils.seededRandom();
  assert(
    Number.isFinite(sNanA) && Number.isFinite(sNanB) && sNanA !== sNanB,
    'Non-finite seed in seededRandom(NaN) falls back cleanly without poisoning subsequent calls',
  );
  const ri = THREE.MathUtils.randInt(5, 10);
  const rfs = THREE.MathUtils.randFloatSpread(4);
  assert(
    Number.isInteger(ri) && ri >= 5 && ri <= 10 && rfs >= -2 && rfs <= 2,
    'THREE.MathUtils.randInt and randFloatSpread stay within bounds',
  );

  // 16. THREE.ImprovedNoise (Ken Perlin 2002 3D gradient noise)
  const perlin = new THREE.ImprovedNoise();
  assert(
    getAuthorWarnings().length === 0 &&
      Object.isFrozen(THREE.ImprovedNoise.prototype),
    'THREE.ImprovedNoise emits zero warnings and has frozen prototype',
  );
  assert(
    perlin.noise(0, 0, 0) === 0 &&
      perlin.noise(3, -7, 12) === 0 &&
      perlin.noise(255, 128, -64) === 0,
    'ImprovedNoise vanishes at integer lattice points',
  );
  assert(
    perlin.noise(1.35, 2.75) === perlin.noise(1.35, 2.75, 0),
    'ImprovedNoise.noise(x, y) defaults z to 0',
  );
  assert(
    approx(
      perlin.noise(1.35 + 256, -2.4 + 512, 0.7 - 256),
      perlin.noise(1.35, -2.4, 0.7),
      1e-9,
    ),
    'ImprovedNoise is 256-periodic along X, Y, and Z',
  );
  let perlinMin = Infinity;
  let perlinMax = -Infinity;
  let maxDelta = 0;
  for (let i = 0; i < 200; i++) {
    const px = i * 0.137 - 5.2;
    const py = i * 0.219 + 1.1;
    const pz = i * 0.083 - 2.7;
    const v = perlin.noise(px, py, pz);
    const vNear = perlin.noise(px + 1e-4, py - 1e-4, pz + 1e-4);
    perlinMin = Math.min(perlinMin, v);
    perlinMax = Math.max(perlinMax, v);
    maxDelta = Math.max(maxDelta, Math.abs(vNear - v));
  }
  assert(
    perlinMin >= -1.05 &&
      perlinMax <= 1.05 &&
      perlinMax - perlinMin > 0.4 &&
      maxDelta < 1e-3,
    'ImprovedNoise is smooth, non-degenerate, and bounded across 3D domain',
  );
  assert(
    perlin.noise(NaN, 1, 2) === 0 &&
      perlin.noise(1, Infinity, 2) === 0 &&
      perlin.noise(1, 2, -Infinity) === 0,
    'ImprovedNoise returns 0 safely on NaN / Infinity inputs',
  );

  // 17. THREE.SimplexNoise (2D, 3D, 4D + seeded PRNG overloads)
  THREE.MathUtils.seededRandom(1337);
  const simA = new THREE.SimplexNoise({
    random: () => THREE.MathUtils.seededRandom(),
  });
  THREE.MathUtils.seededRandom(1337);
  const simB = new THREE.SimplexNoise(() => THREE.MathUtils.seededRandom());
  const simC = new THREE.SimplexNoise(99999);
  assert(
    Object.isFrozen(THREE.SimplexNoise.prototype) &&
      getAuthorWarnings().length === 0,
    'THREE.SimplexNoise emits zero warnings and has frozen prototype',
  );

  let allMatch = true;
  let anyDiffFromOtherSeed = false;
  let sMin = Infinity;
  let sMax = -Infinity;
  for (let i = 0; i < 120; i++) {
    const x = i * 0.17 - 4.0;
    const y = i * 0.23 + 0.5;
    const z = i * 0.11 - 1.3;
    const w = i * 0.07 + 2.2;
    const n2a = simA.noise(x, y);
    const n2b = simB.noise2D(x, y);
    const n3a = simA.noise3d(x, y, z);
    const n3b = simB.noise3D(x, y, z);
    const n4a = simA.noise4d(x, y, z, w);
    const n4b = simB.noise4D(x, y, z, w);
    if (n2a !== n2b || n3a !== n3b || n4a !== n4b) allMatch = false;
    if (Math.abs(n3a - simC.noise3d(x, y, z)) > 1e-4) {
      anyDiffFromOtherSeed = true;
    }
    sMin = Math.min(sMin, n2a, n3a, n4a);
    sMax = Math.max(sMax, n2a, n3a, n4a);
  }
  assert(
    allMatch && anyDiffFromOtherSeed,
    'SimplexNoise seeded via {random} and function match identically across 2D/3D/4D and differ across seeds',
  );
  assert(
    sMin >= -1.05 && sMax <= 1.05 && sMax - sMin > 0.5,
    `SimplexNoise 2D/3D/4D stays within [-1, 1] with healthy variance (min=${sMin.toFixed(3)}, max=${sMax.toFixed(3)})`,
  );
  const brokenRngSim = new THREE.SimplexNoise(() => NaN);
  assert(
    Number.isFinite(brokenRngSim.noise(1.2, 3.4)) &&
      simA.noise(NaN, 1) === 0 &&
      simA.noise3d(1, Infinity, 2) === 0 &&
      simA.noise4d(1, 2, 3, -Infinity) === 0,
    'SimplexNoise handles broken PRNGs and non-finite coordinates without producing NaN',
  );

  // 18. Terrain heightmap displacement + GLB/USDZ export integration
  const terrainGeo = new THREE.PlaneGeometry(4, 4, 16, 16);
  const posAttr = terrainGeo.attributes.position;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const h =
      0.35 * simA.noise(vx * 0.6, vy * 0.6) +
      0.15 * perlin.noise(vx * 1.4, vy * 1.4, 0.5);
    posAttr.setZ(i, h);
  }
  terrainGeo.computeVertexNormals();
  const terrainMesh = new Mesh(
    terrainGeo,
    new MeshStandardMaterial({color: 0x4ade80, roughness: 0.85}),
  );
  terrainMesh.rotation.x = -Math.PI / 2;
  const terrainScene = new Scene();
  terrainScene.add(terrainMesh);
  const terrainGlb = sceneToGLB(terrainScene);
  const terrainUsdz = sceneToUSDZ(terrainScene);
  assert(
    terrainGlb.byteLength > 1000 && terrainUsdz.byteLength > 1000,
    'Procedural SimplexNoise + ImprovedNoise displaced terrain exports cleanly to GLB and USDZ',
  );

  // 19. Full PBR Material Texture Channels (A4: normalMap/normalScale, roughnessMap+metalnessMap ORM packing, emissiveMap, aoMap/aoMapIntensity, bumpMap/bumpScale)
  const makeSolidDataTex = (r: number, g: number, b: number, w = 4, h = 4) => {
    const px = new Uint8Array(w * h * 4);
    for (let i = 0; i < px.length; i += 4) {
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 255;
    }
    return new THREE.DataTexture(px, w, h, THREE.RGBAFormat);
  };
  const roughTex = makeSolidDataTex(64, 64, 64);
  const metalTex = makeSolidDataTex(220, 220, 220);
  const aoTex = makeSolidDataTex(120, 120, 120);
  const emTex = makeSolidDataTex(255, 128, 0);

  // Slope heightmap for bumpMap -> tangent-space normal conversion
  const bumpPx = new Uint8Array(8 * 8 * 4);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const hVal = Math.round((x / 7) * 255);
      const o = (y * 8 + x) * 4;
      bumpPx[o] = hVal;
      bumpPx[o + 1] = hVal;
      bumpPx[o + 2] = hVal;
      bumpPx[o + 3] = 255;
    }
  }
  const bumpTex = new THREE.DataTexture(bumpPx, 8, 8, THREE.RGBAFormat);

  const pbrMat = new MeshStandardMaterial({
    color: 0xdddddd,
    roughnessMap: roughTex,
    metalnessMap: metalTex,
    aoMap: aoTex,
    aoMapIntensity: 0.65,
    emissiveMap: emTex,
    emissiveIntensity: 1.5,
    bumpMap: bumpTex,
    bumpScale: 2.0,
  });
  assert(
    pbrMat.roughness === 1 && pbrMat.metalness === 1,
    'MeshStandardMaterial defaults roughness/metalness factors to 1.0 when roughnessMap/metalnessMap are supplied',
  );

  const pbrScene = new Scene();
  pbrScene.add(new Mesh(new BoxGeometry(1, 1, 1), pbrMat));
  const pbrData = sceneToCanvas3D(pbrScene);
  const gltfMat = pbrData.gltf.materials[0];
  assert(
    gltfMat.pbrMetallicRoughness?.metallicRoughnessTexture?.index !==
      undefined &&
      gltfMat.normalTexture?.index !== undefined &&
      gltfMat.emissiveTexture?.index !== undefined &&
      gltfMat.occlusionTexture?.index !== undefined &&
      approx(gltfMat.occlusionTexture.strength, 0.65, 1e-5) &&
      Array.isArray(gltfMat.emissiveFactor) &&
      approx(gltfMat.emissiveFactor[0], 1.5, 1e-5),
    'sceneToCanvas3D serializes packed ORM, bump->normal, emissiveTexture+default emissiveFactor, and occlusionTexture.strength',
  );

  const samplePngPixel = (uri: string, x: number, y: number): number[] => {
    const buf = Buffer.from(
      uri.slice('data:image/png;base64,'.length),
      'base64',
    );
    const w = buf.readUInt32BE(16);
    const len = buf.readUInt32BE(33);
    const raw = zlib.inflateSync(buf.subarray(41, 41 + len));
    const o = y * (1 + w * 4) + 1 + x * 4;
    return [raw[o], raw[o + 1], raw[o + 2], raw[o + 3]];
  };

  // Verify packed ORM PNG bytes (G = 64 from roughnessMap, B = 220 from metalnessMap)
  const mrImgUri: string =
    pbrData.gltf.images[
      pbrData.gltf.textures[
        gltfMat.pbrMetallicRoughness.metallicRoughnessTexture.index
      ].source
    ].uri;
  const mrSample = samplePngPixel(mrImgUri, 1, 1);
  assert(
    mrSample[0] === 255 && mrSample[1] === 64 && mrSample[2] === 220,
    `ORM channel packer places roughness in G (got ${mrSample[1]}) and metalness in B (got ${mrSample[2]})`,
  );

  // Verify bumpMap -> normalTexture PNG has tilted X normal (R < 128 for positive +X height slope)
  const normImgUri: string =
    pbrData.gltf.images[
      pbrData.gltf.textures[gltfMat.normalTexture.index].source
    ].uri;
  const normSample = samplePngPixel(normImgUri, 3, 3);
  assert(
    normSample[0] < 120 &&
      Math.abs(normSample[1] - 128) <= 2 &&
      normSample[2] > 128,
    `bumpMap Sobel normal baker tilts normal X on +X height ramp (rgba=${normSample[0]},${normSample[1]},${normSample[2]})`,
  );

  // Explicit emissive: 0x000000 suppresses auto-white emissiveFactor, and Vector2 normalScale averages cleanly
  const explicitZeroMat = new MeshStandardMaterial({
    normalMap: makeSolidDataTex(128, 128, 255),
    normalScale: new THREE.Vector2(0.4, 0.8),
    emissive: 0x000000,
    emissiveMap: emTex,
  });
  const explicitScene = new Scene();
  explicitScene.add(new Mesh(new BoxGeometry(1, 1, 1), explicitZeroMat));
  const explicitGltfMat = sceneToCanvas3D(explicitScene).gltf.materials[0];
  assert(
    explicitGltfMat.emissiveFactor === undefined &&
      approx(explicitGltfMat.normalTexture?.scale ?? 0, 0.6, 1e-5),
    'Explicit emissive: 0x000000 preserves zero emissiveFactor and Vector2 normalScale serializes to glTF normalTexture.scale',
  );

  // Canvas arc() sweeps follow the HTML spec in both directions: a full circle
  // needs a >= 2*PI sweep in the drawing direction, otherwise coincident
  // start/end angles are an empty arc (matches browsers and three.js).
  const arcFillCount = (
    start: number,
    end: number,
    anticlockwise: boolean,
  ): number => {
    const c: any = document.createElement('canvas');
    c.width = 32;
    c.height = 32;
    const cx = c.getContext('2d');
    cx.fillStyle = '#ffffff';
    cx.beginPath();
    cx.moveTo(16, 16);
    cx.arc(16, 16, 12, start, end, anticlockwise);
    cx.closePath();
    cx.fill();
    const d = cx.getImageData(0, 0, 32, 32).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  };
  const fullDisc = arcFillCount(0, Math.PI * 2, false);
  assert(
    fullDisc > 350 &&
      arcFillCount(0, Math.PI * 2, true) === 0 &&
      arcFillCount(0, -Math.PI * 2, false) === 0 &&
      Math.abs(arcFillCount(0, -Math.PI * 2, true) - fullDisc) <= 2 &&
      Math.abs(arcFillCount(0, Math.PI / 2, true) / fullDisc - 0.75) < 0.05 &&
      Math.abs(arcFillCount(0, Math.PI / 2, false) / fullDisc - 0.25) < 0.05,
    'Canvas arc() full-circle and anticlockwise sweeps follow the HTML spec',
  );

  // An un-bakeable bumpMap (remote URL height map) must never be emitted as a
  // tangent-space glTF normalTexture (a grayscale height map is not a normal map).
  const urlBumpScene = new Scene();
  urlBumpScene.add(
    new Mesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial({
        bumpMap: 'https://example.com/height.png',
        bumpScale: 3,
      }),
    ),
  );
  const urlBumpGltf = sceneToCanvas3D(urlBumpScene).gltf;
  assert(
    urlBumpGltf.materials[0].normalTexture === undefined &&
      !(urlBumpGltf.images ?? []).some(
        (img: {uri?: string}) => img.uri === 'https://example.com/height.png',
      ),
    'Un-bakeable bumpMap URL is dropped instead of being exported as a glTF normalTexture',
  );

  // SceneQuotaValidator enforces texture dimension limits on bumpMap
  const bumpOnlyScene = new Scene();
  bumpOnlyScene.add(
    new Mesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial({bumpMap: new THREE.CanvasTexture(hugeCanvas)}),
    ),
  );
  let bumpQuotaRejected = false;
  try {
    SceneQuotaValidator.validate(bumpOnlyScene);
  } catch (e: unknown) {
    bumpQuotaRejected = String(e).includes('SECURITY_3D_MAX_TEXTURE_DIMENSION');
  }
  assert(
    bumpQuotaRejected,
    'SceneQuotaValidator enforces texture quota and dimension bounds on bumpMap',
  );

  // USDZ export wires all 5 UsdUVTexture shaders cleanly
  const pbrUsdz = sceneToUSDZ(pbrScene);
  const pbrUsdzText = new TextDecoder().decode(pbrUsdz);
  assert(
    pbrUsdz.byteLength > 1000 &&
      pbrUsdzText.includes('MetallicRoughnessTexture.outputs:g') &&
      pbrUsdzText.includes('MetallicRoughnessTexture.outputs:b') &&
      pbrUsdzText.includes('NormalTexture.outputs:rgb') &&
      pbrUsdzText.includes('EmissiveTexture.outputs:rgb') &&
      pbrUsdzText.includes('OcclusionTexture.outputs:r'),
    'sceneToUSDZ wires Roughness, Metallic, Normal, Emissive, and Occlusion UsdUVTexture channels',
  );

  // =========================================================================
  // 14. A5: True HemisphereLight(skyColor, groundColor, intensity) & Sprite
  // =========================================================================
  clearAuthorWarnings();
  const hemiScene = new Scene();
  const hemi = new THREE.HemisphereLight(0x2288ff, 0xff5511, 1.4);
  hemi.position.set(0, 5, 0);
  const hemiClone = hemi.clone();
  assert(
    getAuthorWarnings().length === 0 &&
      (hemi as any).isHemisphereLight === true &&
      (hemiClone as any).isHemisphereLight === true &&
      Math.abs(hemiClone.groundColor.r - hemi.groundColor.r) < 1e-6 &&
      Math.abs(hemiClone.intensity - 1.4) < 1e-6,
    'HemisphereLight emits zero degraded-alias warnings and clone() preserves groundColor + intensity',
  );
  hemiScene.add(hemi);

  const badgeCanvas: any = document.createElement('canvas');
  badgeCanvas.width = 16;
  badgeCanvas.height = 16;
  const bCtx = badgeCanvas.getContext('2d')!;
  bCtx.fillStyle = '#00e5ff';
  bCtx.fillRect(0, 0, 16, 16);
  const badgeTex = new THREE.CanvasTexture(badgeCanvas);
  const spriteMat = new THREE.SpriteMaterial({
    map: badgeTex,
    color: 0xffffff,
    opacity: 0.85,
    rotation: Math.PI / 2,
  });
  const sprite = new THREE.Sprite(spriteMat);
  sprite.center.set(0, 0);
  sprite.scale.set(0.6, 0.3, 1);
  sprite.position.set(0, 1.5, 0);
  hemiScene.add(sprite);

  const spriteOptOut = new THREE.Sprite({color: 0xffaa00});
  spriteOptOut.userData.xr = {billboard: false};
  spriteOptOut.position.set(1, 1.5, 0);
  hemiScene.add(spriteOptOut);

  const hemiC3d = sceneToCanvas3D(hemiScene);
  const spriteClone = sprite.clone();
  hemiScene.add(spriteClone);
  const hemiC3d2 = sceneToCanvas3D(hemiScene);
  assert(
    getAuthorWarnings().length === 0,
    'Sprite and SpriteMaterial emit zero degraded-alias or unsupported warnings',
  );
  const exportedHemi = (hemiC3d.lights || []).find(
    (l: any) => l.type === 'hemisphere',
  ) as any;
  const assetHemi = (hemiC3d.gltf.asset?.extras?.lights || []).find(
    (l: any) => l.type === 'hemisphere',
  );
  assert(
    Boolean(exportedHemi) &&
      Array.isArray(exportedHemi.groundColor) &&
      exportedHemi.groundColor[0] > exportedHemi.groundColor[2] &&
      exportedHemi.color[2] > exportedHemi.color[0] &&
      Boolean(assetHemi?.groundColor),
    'sceneToCanvas3D preserves HemisphereLight sky color and groundColor in lights and gltf.asset.extras.lights',
  );
  assert(
    hemiC3d.gltf.materials[0]?.alphaMode === 'BLEND',
    'SpriteMaterial with transparency exports alphaMode: "BLEND" in glTF material',
  );
  const spriteNode0 = hemiC3d.gltf.nodes.find(
    (n: any) => n.name === sprite.name,
  );
  const optOutNode = hemiC3d.gltf.nodes.find(
    (n: any) => n.name === spriteOptOut.name,
  );
  assert(
    spriteNode0?.extras?.xr?.billboard === 'spherical' &&
      optOutNode?.extras?.xr?.billboard === undefined &&
      sprite.name !== spriteClone.name &&
      hemiC3d2.gltf.nodes.filter((n: any) => n.mesh !== undefined).length === 3,
    'Sprite defaults to spherical billboard, supports billboard:false opt-out, and assigns distinct auto-names on clone()',
  );
  // Verify center=(0,0) + rotation=PI/2 transformed vertices into x in [-1,0], y in [0,1]
  sprite.geometry.computeBoundingBox();
  const sbb = sprite.geometry.boundingBox!;
  assert(
    Math.abs(sbb.min.x - -1) < 1e-5 &&
      Math.abs(sbb.max.x - 0) < 1e-5 &&
      Math.abs(sbb.min.y - 0) < 1e-5 &&
      Math.abs(sbb.max.y - 1) < 1e-5,
    'Sprite._bakeAuthorGeometry shifts pivot by center=(0,0) and rotates quad by SpriteMaterial.rotation',
  );

  const hemiUsdzText = new TextDecoder().decode(sceneToUSDZ(hemiScene));
  assert(
    hemiUsdzText.includes('string billboard = "spherical"'),
    'sceneToUSDZ exports spherical billboard trait on Sprite nodes',
  );

  assert(
    Object.isFrozen(THREE.Sprite.prototype) &&
      Object.isFrozen(THREE.SpriteMaterial.prototype),
    'Sprite.prototype and SpriteMaterial.prototype are frozen against sandbox pollution',
  );
  const spriteMatClone = spriteMat.clone();
  assert(
    spriteMatClone.isSpriteMaterial &&
      Math.abs(spriteMatClone.rotation - Math.PI / 2) < 1e-6 &&
      Math.abs(spriteMatClone.opacity - 0.85) < 1e-6,
    'SpriteMaterial.clone() preserves rotation, opacity, and isSpriteMaterial',
  );
  const preBakeSprite = new THREE.Sprite();
  preBakeSprite.center.set(0, 0);
  const preBakeBox = new THREE.Box3().setFromObject(preBakeSprite);
  assert(
    Math.abs(preBakeBox.min.x) < 1e-5 && Math.abs(preBakeBox.max.x - 1) < 1e-5,
    'Box3.setFromObject(sprite) bakes Sprite.center pivot offset before measuring bounds',
  );

  // RectAreaLight still emits degraded-alias warning
  clearAuthorWarnings();
  const _rect = new THREE.RectAreaLight(0xffffff, 1);
  assert(
    Boolean(_rect) &&
      getAuthorWarnings().some((w) => w.includes('RectAreaLight')),
    'RectAreaLight continues to emit degraded-alias warning',
  );

  // =========================================================================
  // 15. A6: 2D Curves (LineCurve, Quadratic/CubicBezierCurve, SplineCurve,
  //         EllipseCurve, ArcCurve, CurvePath, Path.add/splineThru) &
  //         Scene Helpers (GridHelper, AxesHelper, ArrowHelper, BoxHelper, Box3Helper)
  // =========================================================================
  clearAuthorWarnings();

  // Vector2 polyfills
  const v2a = new THREE.Vector2(3, 4);
  const v2b = new THREE.Vector2(0, 0);
  assert(
    approx(v2a.length(), 5, 1e-6) &&
      approx(v2a.distanceTo(v2b), 5, 1e-6) &&
      approx(v2a.dot(new THREE.Vector2(2, 1)), 10, 1e-6) &&
      v2a.clone().normalize().length() > 0.9999 &&
      new THREE.Vector2(0, 0)
        .lerp(v2a, 0.5)
        .equals(new THREE.Vector2(1.5, 2)) &&
      new THREE.Vector2()
        .lerpVectors(v2b, v2a, 0.25)
        .equals(new THREE.Vector2(0.75, 1)),
    'Vector2.prototype provides length, normalize, distanceTo, dot, lerp, lerpVectors, and equals',
  );

  // LineCurve, QuadraticBezierCurve, CubicBezierCurve
  const lc = new THREE.LineCurve(
    new THREE.Vector2(0, 0),
    new THREE.Vector2(10, 0),
  );
  const qbc = new THREE.QuadraticBezierCurve(
    new THREE.Vector2(0, 0),
    new THREE.Vector2(1, 2),
    new THREE.Vector2(2, 0),
  );
  const cbc = new THREE.CubicBezierCurve(
    new THREE.Vector2(0, 0),
    new THREE.Vector2(0, 2),
    new THREE.Vector2(2, 2),
    new THREE.Vector2(2, 0),
  );
  assert(
    approx(lc.getLength(), 10, 1e-4) &&
      approx(lc.getPointAt(0.25).x, 2.5, 1e-5) &&
      approx(qbc.getPoint(0.5).y, 1.0, 1e-5) &&
      approx(cbc.getPoint(0.5).y, 1.5, 1e-5) &&
      approx(cbc.getTangent(0.5).x, 1.0, 1e-3),
    'LineCurve, QuadraticBezierCurve, and CubicBezierCurve evaluate points, lengths, and tangents accurately',
  );

  // SplineCurve + LatheGeometry
  const spline2 = new THREE.SplineCurve([
    new THREE.Vector2(0.15, 0),
    new THREE.Vector2(0.42, 0.3),
    new THREE.Vector2(0.25, 0.7),
    new THREE.Vector2(0.35, 1.0),
  ]);
  const splineClone = spline2.clone();
  splineClone.points[0].x = 99;
  const vaseGeo = new THREE.LatheGeometry(spline2.getPoints(20), 16);
  assert(
    approx(spline2.points[0].x, 0.15, 1e-6) &&
      vaseGeo.attributes.position.count > 100,
    'SplineCurve.clone() deep-copies knot points and SplineCurve.getPoints() feeds LatheGeometry',
  );

  // EllipseCurve (CCW vs CW + rotation) & ArcCurve
  const ellCcw = new THREE.EllipseCurve(
    1,
    2,
    3,
    1,
    0,
    Math.PI / 2,
    false,
    Math.PI / 2,
  );
  // At t=0 (angle=0), local=(3,0) rotated +90deg around (1,2) -> (1, 5)
  const ellPt0 = ellCcw.getPoint(0);
  const arcCw = new THREE.ArcCurve(0, 0, 2, 0, Math.PI / 2, true);
  // Clockwise from 0 to PI/2 sweeps -3*PI/2, passing through (0, -2) at t = 1/3
  const arcCwMid = arcCw.getPoint(1 / 3);
  const arcClone = arcCw.clone();
  assert(
    approx(ellPt0.x, 1, 1e-5) &&
      approx(ellPt0.y, 5, 1e-5) &&
      approx(arcCwMid.x, 0, 1e-4) &&
      approx(arcCwMid.y, -2, 1e-4) &&
      arcClone.isArcCurve &&
      arcClone.type === 'ArcCurve',
    'EllipseCurve and ArcCurve handle rotation, clockwise sweep, and clone() type preservation',
  );

  // CurvePath (2D uniform arc-length spacing + 3D TubeGeometry compatibility)
  const cp2 = new THREE.CurvePath();
  cp2.add(
    new THREE.LineCurve(new THREE.Vector2(0, 0), new THREE.Vector2(2, 0)),
  );
  cp2.add(
    new THREE.LineCurve(new THREE.Vector2(2, 0), new THREE.Vector2(2, 6)),
  );
  // Total length = 2 + 6 = 8; midpoint at t=0.5 is at distance 4 -> (2, 2)
  const cpMid = cp2.getPoint(0.5);
  cp2.closePath();
  const cp3 = new THREE.CurvePath();
  cp3.add(
    new THREE.LineCurve3(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
    ),
  );
  cp3.add(
    new THREE.LineCurve3(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(1, 1, 0),
    ),
  );
  const tubeFromCp3 = new THREE.TubeGeometry(cp3, 12, 0.08, 6, false);
  assert(
    approx(cpMid.x, 2, 1e-4) &&
      approx(cpMid.y, 2, 1e-4) &&
      cp2.curves.length === 3 &&
      tubeFromCp3.attributes.position.count > 40,
    'CurvePath parameterizes multi-segment paths by arc length, closes paths, and feeds 3D TubeGeometry',
  );

  // Shape.add(curve) + Shape.splineThru(pts) -> ExtrudeGeometry
  const camShape = new THREE.Shape();
  camShape.moveTo(-0.5, -0.3);
  camShape.add(
    new THREE.LineCurve(
      new THREE.Vector2(-0.5, -0.3),
      new THREE.Vector2(0.5, -0.3),
    ),
  );
  camShape.splineThru([
    new THREE.Vector2(0.6, 0.1),
    new THREE.Vector2(0.0, 0.5),
    new THREE.Vector2(-0.6, 0.1),
  ]);
  camShape.closePath();
  const holePath = new THREE.Path();
  holePath.add(new THREE.ArcCurve(0, 0.05, 0.14, 0, Math.PI * 2, false));
  camShape.holes.push(holePath);
  const camExtrude = new THREE.ExtrudeGeometry(camShape, {
    depth: 0.15,
    curveSegments: 16,
  });
  assert(
    camExtrude.attributes.position.count > 80 &&
      (camExtrude.index?.count ?? 0) > 120,
    'Shape.add(LineCurve), Shape.splineThru(), and ArcCurve hole triangulate cleanly in ExtrudeGeometry',
  );

  // Scene Helpers: GridHelper, AxesHelper, ArrowHelper, Box3Helper, BoxHelper
  const helperScene = new Scene();
  const grid = new THREE.GridHelper(6, 10000, 0xff0000, 0x444444); // divisions clamped to 256
  grid.material.transparent = true;
  grid.material.opacity = 0.5;
  const gridClone = grid.clone();
  helperScene.add(grid);

  const axes = new THREE.AxesHelper(1.5).setColors(
    0xff1100,
    0x11ff00,
    0x0055ff,
  );
  const axesClone = axes.clone();
  helperScene.add(axes);

  // ArrowHelper including anti-parallel -Y singularity (0, -1, 0), +Y (0, 1, 0), and zero-vector fallback
  const arrowDown = new THREE.ArrowHelper(
    new THREE.Vector3(0, -1, 0),
    new THREE.Vector3(0, 2, 0),
    1.2,
    0xffcc00,
    0.3,
    0.15,
  );
  const arrowUp = arrowDown
    .clone()
    .setDirection(new THREE.Vector3(0, 1, 0))
    .setColor(0x00ffcc);
  const arrowZero = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 0));
  helperScene.add(arrowDown);
  helperScene.add(arrowUp);
  helperScene.add(arrowZero);

  const targetMesh = new Mesh(
    new BoxGeometry(1, 2, 1),
    new MeshStandardMaterial({color: 0x38bdf8}),
  );
  targetMesh.position.set(1, 1, 0);
  helperScene.add(targetMesh);

  const boxHelper = new THREE.BoxHelper(targetMesh, 0x00ff88);
  helperScene.add(boxHelper);
  // Move targetMesh AFTER constructing BoxHelper without manually calling boxHelper.update():
  // _bakeAuthorGeometry() during sceneToCanvas3D must auto-sync BoxHelper!
  targetMesh.position.set(4, 1, -2);

  const customBox3 = new THREE.Box3(
    new THREE.Vector3(-2, 0, -1),
    new THREE.Vector3(-1, 1.5, 0),
  );
  const box3Helper = new THREE.Box3Helper(customBox3, 0xff66cc);
  const emptyBox3Helper = new THREE.Box3Helper(new THREE.Box3(), 0xffffff);
  helperScene.add(box3Helper);
  helperScene.add(emptyBox3Helper);

  // Verify Box3.setFromObject(helperScene) does not recurse infinitely on BoxHelper
  const fullHelperBounds = new THREE.Box3().setFromObject(helperScene);
  const helperC3d = sceneToCanvas3D(helperScene);
  const helperGlb = sceneToGLB(helperScene);
  const helperUsdz = sceneToUSDZ(helperScene);

  assert(
    getAuthorWarnings().length === 0,
    'All 2D Curves and Scene Helpers emit zero degraded-alias or unsupported warnings',
  );
  assert(
    grid._divisions === 256 &&
      gridClone.children.length === 1 &&
      approx(grid._centerLines.material.opacity, 0.5, 1e-6) &&
      axesClone.children.length === 2 &&
      arrowUp.children.length === 2,
    'GridHelper clamps divisions<=256, syncs center-line opacity, and clone() avoids duplicating internal children on Grid/Axes/Arrow',
  );
  // Verify arrowDown quaternion rotates +Y (0,1,0) to -Y (0,-1,0) without NaN
  const downTip = new THREE.Vector3(0, 1, 0).applyQuaternion(
    arrowDown.quaternion,
  );
  assert(
    approx(downTip.x, 0, 1e-5) &&
      approx(downTip.y, -1, 1e-5) &&
      approx(downTip.z, 0, 1e-5),
    'ArrowHelper handles anti-parallel (0, -1, 0) direction without NaN singularity',
  );
  // Verify BoxHelper auto-synced to targetMesh's moved position (4, 1, -2) -> x in [3.5, 4.5]
  const bhSrcBounds = new THREE.Box3().setFromBufferAttribute(
    boxHelper._sourceGeo.attributes.position,
  );
  assert(
    approx(bhSrcBounds.min.x, 3.5, 1e-4) &&
      approx(bhSrcBounds.max.x, 4.5, 1e-4) &&
      approx(bhSrcBounds.min.z, -2.5, 1e-4) &&
      approx(bhSrcBounds.max.z, -1.5, 1e-4),
    'BoxHelper auto-updates to moved targetMesh world bounds during scene export',
  );
  assert(
    !fullHelperBounds.isEmpty() &&
      helperC3d.gltf.meshes.length >= 8 &&
      helperGlb.byteLength > 2000 &&
      helperUsdz.byteLength > 2000,
    'Scene with GridHelper, AxesHelper, ArrowHelper, BoxHelper, and Box3Helper exports cleanly to Canvas3D, GLB, and USDZ',
  );

  for (const sym of [
    'LineCurve',
    'QuadraticBezierCurve',
    'CubicBezierCurve',
    'SplineCurve',
    'EllipseCurve',
    'ArcCurve',
    'CurvePath',
    'GridHelper',
    'AxesHelper',
    'ArrowHelper',
    'Box3Helper',
    'BoxHelper',
  ]) {
    assert(
      Object.isFrozen((THREE as any)[sym]?.prototype),
      `THREE.${sym}.prototype is frozen against sandbox prototype pollution`,
    );
  }

  // 16. A8: Deterministic PBR material presets (THREE.ProceduralTexture)
  const PT = (THREE as any).ProceduralTexture;
  const PRESETS = [
    'checkerboard',
    'grid',
    'wood',
    'marble',
    'brushedMetal',
    'carbonFiber',
    'concrete',
    'brick',
    'fabric',
    'leather',
    'rust',
    'clapboard',
    'shiplap',
    'stucco',
    'shingle',
    'subwayTile',
    'stackedTile',
    'herringbone',
    'hexTile',
    'terrazzo',
    'bark',
    'asphalt',
    'soil',
    'turf',
  ];
  assert(
    Boolean(PT) &&
      Object.isFrozen(PT) &&
      JSON.stringify(PT.presets) === JSON.stringify(PRESETS) &&
      PRESETS.every((p) => typeof PT[p] === 'function'),
    'THREE.ProceduralTexture exposes 24 frozen preset factories',
  );

  // Byte-identical parity with the Rust kernels (compiler/src/material_preset.rs
  // PARITY_HASHES). Running in Node exercises the pure-JS kernels.
  const fnv1a = (bytes: ArrayLike<number>): number => {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  };
  const PARITY_HASHES = [
    [1790197189, 3455663557, 2500509125],
    [1478526405, 1444740549, 2500509125],
    [1926636484, 3511963934, 4071856421],
    [3324647719, 3828115428, 2746743098],
    [2185805582, 4034745237, 2813262117],
    [1265016261, 1541639109, 4063555013],
    [1351893253, 923730661, 1881885726],
    [1449572113, 3287238289, 2958541695],
    [148628132, 983776479, 3261103557],
    [3292632923, 2966911867, 1221237490],
    [1433902205, 4205029101, 803529350],
    [2879227610, 3129091525, 1648758077],
    [2228436477, 3998216214, 1636560142],
    [781742410, 3479514428, 3688046820],
    [99483332, 4180493112, 2789299853],
    [3157221970, 3417515200, 247588143],
    [1586920228, 1140154924, 3835967949],
    [1148535115, 4239530170, 3768963407],
    [3795243846, 459048901, 3531871891],
    [3285246919, 3652825378, 4232698287],
    [206750410, 554836477, 443622050],
    [1286709244, 1839966362, 3988018614],
    [1321795160, 2105693139, 2751839398],
    [802945014, 604212647, 156378155],
  ];
  const PARITY_SCALES = [
    8, 8, 10, 3, 1, 8, 4, 8, 32, 12, 4, 8, 8, 4, 8, 8, 8, 8, 8, 6, 12, 32, 14, 20,
  ];
  const AO_PRESET_SET = new Set([
    'wood',
    'concrete',
    'brick',
    'fabric',
    'rust',
    'clapboard',
    'shiplap',
    'stucco',
    'shingle',
    'subwayTile',
    'stackedTile',
    'herringbone',
    'hexTile',
    'bark',
    'asphalt',
    'soil',
    'turf',
  ]);
  PRESETS.forEach((name, kind) => {
    const r = PT[name]({
      size: 64,
      scale: PARITY_SCALES[kind],
      seed: 7,
      color: 0x996633,
      color2: 0xd9d9cc,
      roughness: 0.5,
      normalStrength: 1.25,
    });
    const got = [
      fnv1a(r.map.image._data),
      fnv1a(r.normalMap.image._data),
      fnv1a(r.roughnessMap.image._data),
    ];
    const orm = r.roughnessMap.image._data as Uint8Array;
    let aoOk = true;
    if (!AO_PRESET_SET.has(name)) {
      for (let i = 0; i < orm.length; i += 4) if (orm[i] !== 255) { aoOk = false; break; }
      aoOk = aoOk && r.aoMap === undefined;
    } else {
      let lo = 255, hi = 0;
      for (let i = 0; i < orm.length; i += 4) { if (orm[i] < lo) lo = orm[i]; if (orm[i] > hi) hi = orm[i]; }
      const floorAo = name === 'bark' ? 115 : 96;
      // fabric at size=64, scale=32 hits mid-thread sample qu/qv=±0.5 (constant 238).
      aoOk =
        r.aoMap === r.roughnessMap &&
        r.aoMap === r.metalnessMap &&
        lo >= floorAo &&
        lo < (name === 'fabric' ? 242 : 236) &&
        (name === 'fabric' || hi > 235);
    }
    assert(
      JSON.stringify(got) === JSON.stringify(PARITY_HASHES[kind]) &&
        r.roughnessMap === r.metalnessMap &&
        aoOk &&
        r.map.flipY === false &&
        r.map.colorSpace === 'srgb' &&
        r.normalMap.colorSpace === 'srgb-linear',
      `ProceduralTexture.${name} JS kernels match the Rust kernels byte-for-byte (${got.join(',')})`,
    );
  });

  // Bark preset: tile-stationary stringy/furrowed vertical bark, species-neutral
  // grayscale invariance, safe outward normals, calm cavity AO (115..165 min, >=245 max)
  // packed in orm.R shared as aoMap (zero extra GLB image), repeat dedupe, and
  // declarative materializePreset aoMap lifecycle.
  {
    const bark = PT.bark({size: 256, scale: 12, seed: 1, color: 0xaaaaaa, color2: 0x444444});
    const alb = bark.map.image._data as Uint8Array;
    const nrm = bark.normalMap.image._data as Uint8Array;
    const orm = bark.roughnessMap.image._data as Uint8Array;
    let maxChDiff = 0;
    let minNz = 255;
    let aoMin = 255;
    let aoMax = 0;
    let nonZeroMetal = 0;
    for (let i = 0; i < alb.length; i += 4) {
      const d = Math.max(Math.abs(alb[i] - alb[i + 1]), Math.abs(alb[i] - alb[i + 2]));
      if (d > maxChDiff) maxChDiff = d;
      if (nrm[i + 2] < minNz) minNz = nrm[i + 2];
      if (orm[i] < aoMin) aoMin = orm[i];
      if (orm[i] > aoMax) aoMax = orm[i];
      if (orm[i + 2] !== 0) nonZeroMetal++;
    }
    // Tile-stationarity metrics on default 256x256 bark (scale: 12, seed: 1) + neutral PR #401 calibration
    const barkDef = PT.bark({size: 256, scale: 12, seed: 1});
    const dAlb = barkDef.map.image._data as Uint8Array;
    const N = 256;
    const rowM = new Float64Array(N);
    const colM = new Float64Array(N);
    const qM = [0, 0, 0, 0];
    let meanLum = 0;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const o = (y * N + x) * 4;
        const L = (0.2126 * dAlb[o] + 0.7152 * dAlb[o + 1] + 0.0722 * dAlb[o + 2]) / 255;
        meanLum += L / (N * N);
        rowM[y] += L / N;
        colM[x] += L / N;
        qM[(y >= N / 2 ? 2 : 0) + (x >= N / 2 ? 1 : 0)] += L / ((N * N) / 4);
      }
    }
    const stdOf = (arr: Float64Array) => {
      let s = 0;
      for (let i = 0; i < arr.length; i++) s += (arr[i] - meanLum) * (arr[i] - meanLum);
      return Math.sqrt(s / arr.length);
    };
    const rowStd = stdOf(rowM);
    const colStd = stdOf(colM);
    const qDev = Math.max(...qM.map((q) => Math.abs(q - meanLum)));
    // Seamless wrap across u = 0 <-> 1 and v = 0 <-> 1 (edge wrap diff stays comparable to interior step diff)
    const lumAt = (x: number, y: number) => {
      const o = (y * N + x) * 4;
      return (0.2126 * dAlb[o] + 0.7152 * dAlb[o + 1] + 0.0722 * dAlb[o + 2]) / 255;
    };
    let seamX = 0, intX = 0, seamY = 0, intY = 0;
    for (let i = 0; i < N; i++) {
      seamX += Math.abs(lumAt(0, i) - lumAt(N - 1, i)) / N;
      intX += Math.abs(lumAt(128, i) - lumAt(127, i)) / N;
      seamY += Math.abs(lumAt(i, 0) - lumAt(i, N - 1)) / N;
      intY += Math.abs(lumAt(i, 128) - lumAt(i, 127)) / N;
    }
    // Vertical-furrow anisotropy: stringy vertical ridges have much steeper horizontal than vertical gradients.
    let gradX = 0, gradY = 0;
    for (let y = 0; y < N; y++) {
      const yn = (y + 1) % N;
      for (let x = 0; x < N; x++) {
        const l0 = lumAt(x, y);
        gradX += Math.abs(lumAt((x + 1) % N, y) - l0);
        gradY += Math.abs(lumAt(x, yn) - l0);
      }
    }
    const vertAniso = gradX / gradY;
    const srgbToLin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    const barkNeu = PT.bark({size: 256, scale: 12, seed: 1, color: 0xe2e0dc, color2: 0x585552});
    const nAlb = barkNeu.map.image._data as Uint8Array;
    let neuLinMean = 0;
    for (let i = 0; i < nAlb.length; i += 4) {
      neuLinMean +=
        (0.2126 * srgbToLin(nAlb[i] / 255) +
          0.7152 * srgbToLin(nAlb[i + 1] / 255) +
          0.0722 * srgbToLin(nAlb[i + 2] / 255)) /
        (N * N);
    }
    assert(
      rowStd < 0.025 &&
        colStd < 0.035 &&
        qDev < 0.025 &&
        seamX < intX * 2.5 &&
        seamY < intY * 2.5 &&
        vertAniso >= 3.0 &&
        neuLinMean >= 0.55 &&
        neuLinMean <= 0.62,
      `ProceduralTexture.bark is tile-stationary and vertically furrowed (rowStd=${rowStd.toFixed(4)}, colStd=${colStd.toFixed(4)}, qDev=${qDev.toFixed(4)}, aniso=${vertAniso.toFixed(2)}, neuLin=${neuLinMean.toFixed(4)})`,
    );
    // Cross-language edge-case parity (scale=1/2/6/24/12, seed=0/1/7/0xffffffff) pinned identically in material_preset.rs.
    const barkEdgeCases: Array<[number, number, [number, number, number]]> = [
      [1, 0, [4216246415, 3242784633, 4256970713]],
      [2, 1, [2622406039, 3524982758, 744936722]],
      [6, 7, [2713620703, 1744318559, 2537856387]],
      [24, 0xffffffff, [2438107316, 2430895066, 1547720302]],
      [12, 0, [1823015329, 3640396105, 3876600308]],
      [12, 0xffffffff, [1704833394, 2321814767, 2850798305]],
    ];
    const barkEdgeFailures: string[] = [];
    for (const [sc, sd, exp] of barkEdgeCases) {
      const m = PT.bark({size: 32, scale: sc, seed: sd});
      const got = [fnv1a(m.map.image._data), fnv1a(m.normalMap.image._data), fnv1a(m.roughnessMap.image._data)];
      if (JSON.stringify(got) !== JSON.stringify(exp)) {
        barkEdgeFailures.push(`[scale=${sc},seed=${sd}] got=[${got.join(',')}] exp=[${exp.join(',')}]`);
      }
    }
    assert(
      barkEdgeFailures.length === 0,
      `ProceduralTexture.bark matches Rust byte-for-byte across edge-case scales and seeds${barkEdgeFailures.length ? ` (${barkEdgeFailures.join('; ')})` : ''}`,
    );
    const barkRep = PT.bark({size: 32, seed: 3, repeat: [3, 2]});
    const barkS1 = PT.bark({size: 16, scale: 1, seed: 0xffffffff});
    const barkScene = new Scene();
    barkScene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial(PT.bark({size: 16, seed: 2, repeat: [3, 2]}))));
    const bg = sceneToCanvas3D(barkScene).gltf;
    const bm = bg.materials[0];
    const barkFlatScene = new Scene();
    const barkFlat = PT.bark({size: 16, seed: 2, normalStrength: 0});
    barkFlatScene.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial(barkFlat)));
    const bfg = sceneToCanvas3D(barkFlatScene).gltf;
    assert(
      maxChDiff === 0 &&
        minNz > 140 &&
        aoMin >= 115 &&
        aoMin <= 165 &&
        aoMax >= 245 &&
        nonZeroMetal === 0 &&
        bark.aoMap === bark.roughnessMap &&
        bark.aoMap === bark.metalnessMap &&
        barkRep.aoMap === barkRep.roughnessMap &&
        barkRep.aoMap.repeat.x === 3 &&
        barkRep.aoMap.repeat.y === 2 &&
        barkS1.map.image._data.length === 16 * 16 * 4 &&
        bm.occlusionTexture !== undefined &&
        bm.occlusionTexture.index === bm.pbrMetallicRoughness.metallicRoughnessTexture.index &&
        JSON.stringify(bm.occlusionTexture.extensions?.KHR_texture_transform) === JSON.stringify({scale: [3, 2]}) &&
        bg.images.length === 3 &&
        barkFlat.normalMap === undefined &&
        barkFlat.aoMap === barkFlat.roughnessMap &&
        bfg.images.length === 2 &&
        bfg.materials[0].occlusionTexture?.index === bfg.materials[0].pbrMetallicRoughness.metallicRoughnessTexture.index,
      `ProceduralTexture.bark is neutral (diff=${maxChDiff}), safe normals (minNz=${minNz}), calm cavity AO (${aoMin}..${aoMax}), and shares orm/aoMap (images=${bg.images.length})`,
    );
    // ProceduralTexture.wood default relief must read as calm finished architectural wood
    // (no ~80° gouged blisters under grazing overhead light), while normalStrength: 3 scales up cleanly.
    for (const [label, opts] of [
      ['straight', {size: 256, grain: 'straight', color: 0xdac6a8, roughness: 0.56, seed: 59}],
      ['cathedral', {size: 256, grain: 'cathedral', color: 0xc3a074, roughness: 0.52, seed: 67}],
    ] as const) {
      const wMat = PT.wood(opts);
      const wn = wMat.normalMap.image._data as Uint8Array;
      let wMinNz = 255, wMaxTilt = 0, wSumTilt = 0, wOver20 = 0;
      const wN = 256 * 256;
      for (let i = 0; i < wN; i++) {
        const nx = wn[i * 4] / 127.5 - 1;
        const ny = wn[i * 4 + 1] / 127.5 - 1;
        const nz = wn[i * 4 + 2] / 127.5 - 1;
        if (wn[i * 4 + 2] < wMinNz) wMinNz = wn[i * 4 + 2];
        const tilt = (Math.atan2(Math.hypot(nx, ny), Math.max(1e-6, nz)) * 180) / Math.PI;
        if (tilt > wMaxTilt) wMaxTilt = tilt;
        wSumTilt += tilt;
        if (tilt > 20) wOver20++;
      }
      const wMeanTilt = wSumTilt / wN;
      assert(
        wMinNz >= 244 && wMaxTilt <= 18 && wMeanTilt <= 5 && wOver20 === 0,
        `ProceduralTexture.wood (${label}) default relief is calm satin (minNz=${wMinNz}, mean=${wMeanTilt.toFixed(1)}°, max=${wMaxTilt.toFixed(1)}°, >20°=${wOver20})`,
      );
      const wRough = PT.wood({...opts, normalStrength: 3});
      const wrn = wRough.normalMap.image._data as Uint8Array;
      let wrMinNz = 255, wrMaxTilt = 0;
      for (let i = 0; i < wN; i++) {
        const nx = wrn[i * 4] / 127.5 - 1;
        const ny = wrn[i * 4 + 1] / 127.5 - 1;
        const nz = wrn[i * 4 + 2] / 127.5 - 1;
        if (wrn[i * 4 + 2] < wrMinNz) wrMinNz = wrn[i * 4 + 2];
        const tilt = (Math.atan2(Math.hypot(nx, ny), Math.max(1e-6, nz)) * 180) / Math.PI;
        if (tilt > wrMaxTilt) wrMaxTilt = tilt;
      }
      assert(
        wrMaxTilt > 20 && wrMinNz >= 180,
        `ProceduralTexture.wood (${label}, normalStrength=3) preserves tactile rough relief (minNz=${wrMinNz}, max=${wrMaxTilt.toFixed(1)}°)`,
      );
    }
    // Cross-preset default relief calibration guard: calibrated architectural & surface
    // presets stay natural (zero >45° craters/blisters on smooth surfaces, visible non-flat
    // texture across all presets).
    for (const [pName, minMean, maxMean, maxPeak, maxO45] of [
      ['wood', 0.8, 5.0, 18.0, 0.0],
      ['marble', 0.8, 5.0, 26.0, 0.0],
      ['carbonFiber', 12.0, 34.0, 65.0, 20.0],
      ['concrete', 1.5, 8.0, 24.0, 0.0],
      ['brick', 8.0, 24.0, 66.0, 25.0],
      ['fabric', 6.0, 24.0, 38.0, 0.0],
      ['leather', 6.0, 22.0, 42.0, 0.0],
      ['rust', 4.0, 16.0, 50.0, 2.0],
      ['clapboard', 5.0, 18.0, 66.0, 12.0],
      ['shiplap', 5.0, 20.0, 76.0, 20.0],
      ['stucco', 2.5, 11.0, 26.0, 0.0],
      ['shingle', 8.0, 24.0, 80.0, 18.0],
      ['subwayTile', 5.0, 18.0, 72.0, 22.0],
      ['stackedTile', 5.0, 18.0, 72.0, 22.0],
      ['herringbone', 6.0, 22.0, 70.0, 24.0],
      ['hexTile', 8.0, 25.0, 70.0, 26.0],
      ['terrazzo', 0.6, 5.0, 32.0, 0.0],
      ['asphalt', 12.0, 32.0, 68.0, 14.0],
    ] as const) {
      const pm = PT[pName]({size: 256, seed: 1});
      const pn = pm.normalMap.image._data as Uint8Array;
      let sumT = 0, maxT = 0, o45 = 0;
      const tot = 256 * 256;
      for (let i = 0; i < tot; i++) {
        const nx = pn[i * 4] / 127.5 - 1;
        const ny = pn[i * 4 + 1] / 127.5 - 1;
        const nz = Math.max(1e-6, pn[i * 4 + 2] / 127.5 - 1);
        const t = (Math.atan2(Math.hypot(nx, ny), nz) * 180) / Math.PI;
        sumT += t;
        if (t > maxT) maxT = t;
        if (t > 45) o45++;
      }
      const meanT = sumT / tot;
      const o45Pct = (100 * o45) / tot;
      assert(
        meanT >= minMean && meanT <= maxMean && maxT <= maxPeak && o45Pct <= maxO45,
        `ProceduralTexture.${pName} default relief is natural (mean=${meanT.toFixed(1)}°, max=${maxT.toFixed(1)}°, >45°=${o45Pct.toFixed(1)}%)`,
      );
    }
    // materializePreset: attaches aoMap for AO presets (bark/wood/etc.), clears owned aoMap when
    // switching to a flat preset (marble), attaches on marble -> bark, preserves caller-owned
    // aoMap, splits shared material cleanly, and applies optional aoStrength -> occlusionTexture.strength.
    const ms = new Scene();
    const shared = new MeshStandardMaterial({color: 0xffffff});
    const mBark = new Mesh(new BoxGeometry(1, 1, 1), shared);
    mBark.userData.xr = {material: {preset: 'bark', size: 16, seed: 1}};
    const mFlat = new Mesh(new BoxGeometry(1, 1, 1), shared);
    mFlat.userData.xr = {material: {preset: 'marble', size: 16, seed: 1}};
    const customAo = PT.grid({size: 16}).map;
    const keepAoMat = new MeshStandardMaterial({aoMap: customAo});
    const mKeep = new Mesh(new BoxGeometry(1, 1, 1), keepAoMat);
    mKeep.userData.xr = {material: {preset: 'bark', size: 16, seed: 1}};
    const mStrength = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    mStrength.userData.xr = {material: {preset: 'brick', size: 16, seed: 1, aoStrength: 0.65}};
    ms.add(mBark, mFlat, mKeep, mStrength);
    ms.updateMatrixWorld(true);
    const hadBarkAo = (mBark.material as any).aoMap === (mBark.material as any).roughnessMap && Boolean((mBark.material as any).aoMap);
    const flatSplitClean = mFlat.material !== mBark.material && !(mFlat.material as any).aoMap;
    const keptCustomAo = keepAoMat.aoMap === customAo;
    const brickStrengthOk = Math.abs(((mStrength.material as any).aoMapIntensity ?? 1) - 0.65) < 1e-6;
    mBark.userData.xr = {material: {preset: 'marble', size: 16, seed: 2}};
    mFlat.userData.xr = {material: {preset: 'asphalt', size: 16, seed: 3}};
    ms.updateMatrixWorld(true);
    const clearedOwnedAo = !(mBark.material as any).aoMap;
    const attachedOnFlatToAo = (mFlat.material as any).aoMap === (mFlat.material as any).roughnessMap && Boolean((mFlat.material as any).aoMap);
    assert(
      hadBarkAo && flatSplitClean && keptCustomAo && brickStrengthOk && clearedOwnedAo && attachedOnFlatToAo,
      'userData.xr.material manages packed aoMap ownership & aoStrength cleanly across split, switch, and explicit aoMap',
    );
    // Outdoor presets (asphalt, soil, turf) + relief preset aoStrength export cleanly with zero extra images.
    for (const op of ['asphalt', 'soil', 'turf'] as const) {
      const gs = PT[op]({size: 128, seed: 1, color: 0x808080, color2: 0x404040});
      const oAlb = gs.map.image._data as Uint8Array;
      const oNrm = gs.normalMap.image._data as Uint8Array;
      const oOrm = gs.roughnessMap.image._data as Uint8Array;
      let diff = 0, nz = 255, lo = 255, hi = 0, met = 0;
      const q = [0, 0, 0, 0];
      for (let y = 0; y < 128; y++) {
        for (let x = 0; x < 128; x++) {
          const i = (y * 128 + x) * 4;
          diff = Math.max(diff, Math.abs(oAlb[i] - oAlb[i + 1]), Math.abs(oAlb[i] - oAlb[i + 2]));
          if (oNrm[i + 2] < nz) nz = oNrm[i + 2];
          if (oOrm[i] < lo) lo = oOrm[i];
          if (oOrm[i] > hi) hi = oOrm[i];
          if (oOrm[i + 2] !== 0) met++;
          q[(y >= 64 ? 2 : 0) + (x >= 64 ? 1 : 0)] += oAlb[i] / (255 * 64 * 64);
        }
      }
      const qDelta = Math.max(...q) - Math.min(...q);
      const os = new Scene();
      const maps = PT[op]({size: 16, seed: 2, repeat: [4, 4], aoStrength: 0.75});
      os.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial(maps)));
      const og = sceneToCanvas3D(os).gltf;
      const om = og.materials[0];
      assert(
        diff === 0 &&
          nz > 140 &&
          lo >= 97 &&
          lo < 190 &&
          hi > 245 &&
          met === 0 &&
          qDelta < 0.03 &&
          maps.aoMap === maps.roughnessMap &&
          og.images.length === 3 &&
          om.occlusionTexture?.index === om.pbrMetallicRoughness.metallicRoughnessTexture.index &&
          Math.abs((om.occlusionTexture?.strength ?? 1) - 0.75) < 1e-6,
        `ProceduralTexture.${op} is neutral (diff=${diff}), flat (qDelta=${qDelta.toFixed(4)}), safe normals (minNz=${nz}), AO (${lo}..${hi}), shared ORM (images=${og.images.length})`,
      );
    }
    // Memoized set stays unpolluted by aoStrength overrides, and ''/false/NaN do not coerce to 0.
    const brDef = PT.brick({size: 16, seed: 9});
    const brHalf = PT.brick({size: 16, seed: 9, aoStrength: 0.5});
    const brZero = PT.brick({size: 16, seed: 9, aoStrength: 0});
    const brStr = PT.brick({size: 16, seed: 9, aoStrength: '0.6'});
    const brEmpty = PT.brick({size: 16, seed: 9, aoStrength: ''});
    const brSpace = PT.brick({size: 16, seed: 9, aoStrength: '   '});
    const brFalse = PT.brick({size: 16, seed: 9, aoStrength: false});
    const brTrue = PT.brick({size: 16, seed: 9, aoStrength: true});
    const brNaN = PT.brick({size: 16, seed: 9, aoStrength: NaN});
    const brDef2 = PT.brick({size: 16, seed: 9});
    assert(
      brDef.aoMap === brDef.roughnessMap &&
        brDef.aoMapIntensity === undefined &&
        brHalf.aoMapIntensity === 0.5 &&
        brZero.aoMapIntensity === 0 &&
        brStr.aoMapIntensity === 0.6 &&
        brEmpty.aoMapIntensity === undefined &&
        brSpace.aoMapIntensity === undefined &&
        brFalse.aoMapIntensity === undefined &&
        brTrue.aoMapIntensity === undefined &&
        brNaN.aoMapIntensity === undefined &&
        brDef2.aoMapIntensity === undefined &&
        brHalf.aoMap === brDef.aoMap,
      'ProceduralTexture aoStrength honors finite numbers/numeric strings, ignores empty/boolean/NaN, and leaves cache untouched',
    );
    // Regression (P1-3): materializePreset snapshots/restores caller aoMapIntensity across
    // shared-material splits (aoStrength: 0.25 vs omitted) and preset switches (0.25 -> omitted -> marble).
    const aoScene = new Scene();
    const sharedAoMat = new MeshStandardMaterial({color: 0xffffff, aoMapIntensity: 0.4});
    const mSplitA = new Mesh(new BoxGeometry(1, 1, 1), sharedAoMat);
    mSplitA.userData.xr = {material: {preset: 'brick', size: 16, seed: 1, aoStrength: 0.25}};
    const mSplitB = new Mesh(new BoxGeometry(1, 1, 1), sharedAoMat);
    mSplitB.userData.xr = {material: {preset: 'soil', size: 16, seed: 1}};
    const customAoMat = new MeshStandardMaterial({aoMap: customAo, aoMapIntensity: 0.4});
    const mCustomAo = new Mesh(new BoxGeometry(1, 1, 1), customAoMat);
    mCustomAo.userData.xr = {material: {preset: 'brick', size: 16, seed: 1, aoStrength: 0.25}};
    aoScene.add(mSplitA, mSplitB, mCustomAo);
    aoScene.updateMatrixWorld(true);
    const splitAOk = Math.abs((mSplitA.material as any).aoMapIntensity - 0.25) < 1e-6;
    const splitBOk =
      mSplitB.material !== mSplitA.material &&
      Math.abs((mSplitB.material as any).aoMapIntensity - 0.4) < 1e-6;
    const customAoIntOk =
      customAoMat.aoMap === customAo && Math.abs(customAoMat.aoMapIntensity - 0.4) < 1e-6;
    // Switch mSplitA: aoStrength: 0.25 -> omitted -> flat preset (marble)
    mSplitA.userData.xr = {material: {preset: 'turf', size: 16, seed: 2}};
    aoScene.updateMatrixWorld(true);
    const switchOmittedOk = Math.abs((mSplitA.material as any).aoMapIntensity - 0.4) < 1e-6;
    mSplitA.userData.xr = {material: {preset: 'asphalt', size: 16, seed: 2, aoStrength: 0.25}};
    aoScene.updateMatrixWorld(true);
    const switchBack025Ok = Math.abs((mSplitA.material as any).aoMapIntensity - 0.25) < 1e-6;
    mSplitA.userData.xr = {material: {preset: 'marble', size: 16, seed: 2}};
    aoScene.updateMatrixWorld(true);
    const switchFlatOk =
      !(mSplitA.material as any).aoMap &&
      Math.abs((mSplitA.material as any).aoMapIntensity - 0.4) < 1e-6;
    assert(
      splitAOk && splitBOk && customAoIntOk && switchOmittedOk && switchBack025Ok && switchFlatOk,
      'userData.xr.material restores caller aoMapIntensity across shared-material split and preset switches without leaking aoStrength',
    );
  }

  // Parameter canonicalization: odd checker/brick/fabric scales round up to even
  // (seamless tiling), sizes clamp to 16..512, and junk input never throws.
  {
    const brick256 = PT.brick({
      size: 256,
      scale: 8,
      seed: 11,
      color: 0x9a3b2e,
      color2: 0xc8c2b8,
    });
    const bData = brick256.map.image._data as Uint8Array;
    // Across a horizontal mortar joint (x = 32, y = 0..8), verify >= 2 intermediate
    // feathered transition texels exist between mortar and full brick interior.
    const lums: number[] = [];
    for (let y = 0; y <= 8; y++) {
      const o = (y * 256 + 32) * 4;
      lums.push(0.299 * bData[o] + 0.587 * bData[o + 1] + 0.114 * bData[o + 2]);
    }
    const minL = Math.min(...lums);
    const maxL = Math.max(...lums);
    const midCount = lums.filter(
      (l) => l > minL + 0.15 * (maxL - minL) && l < minL + 0.85 * (maxL - minL),
    ).length;
    assert(
      midCount >= 2,
      `ProceduralTexture.brick feathers mortar joints across >= 2 intermediate texels (got ${midCount})`,
    );
  }
  // Presets are seamless tiles: they export REPEAT samplers, and a cloned map
  // carries its own Texture.repeat as KHR_texture_transform.
  {
    const wood = PT.wood({size: 16, seed: 2});
    const tiledMap = wood.map.clone();
    tiledMap.repeat.set(3, 2);
    const wScene = new Scene();
    wScene.add(
      new Mesh(
        new BoxGeometry(1, 1, 1),
        new MeshStandardMaterial({...wood, map: tiledMap}),
      ),
    );
    const wg = sceneToCanvas3D(wScene).gltf;
    const info = wg.materials[0].pbrMetallicRoughness.baseColorTexture;
    const samp = wg.samplers[wg.textures[info.index].sampler];
    assert(
      wood.map.wrapS === THREE.RepeatWrapping &&
        samp.wrapS === 10497 &&
        samp.wrapT === 10497 &&
        JSON.stringify(info.extensions?.KHR_texture_transform) ===
          JSON.stringify({scale: [3, 2]}) &&
        wood.map.repeat.x === 1,
      'ProceduralTexture presets export REPEAT samplers; cloned maps carry repeat',
    );
  }
  // `repeat` clones every preset map together; clones share images, so the
  // sandbox texture quota counts images rather than Texture objects.
  {
    const tiledSet = PT.brick({size: 16, seed: 4, repeat: [3, 2]});
    const base = PT.brick({size: 16, seed: 4});
    const quotaScene = new Scene();
    for (let i = 0; i < 8; i++) {
      quotaScene.add(
        new Mesh(
          new BoxGeometry(1, 1, 1),
          new MeshStandardMaterial(
            PT.brick({size: 16, seed: 4, repeat: i + 2}),
          ),
        ),
      );
    }
    let quotaOk = true;
    try {
      SceneQuotaValidator.validate(quotaScene);
    } catch {
      quotaOk = false;
    }
    const canvasClone = base.map.clone();
    assert(
      tiledSet.map.repeat.x === 3 &&
        tiledSet.normalMap.repeat.y === 2 &&
        tiledSet.roughnessMap === tiledSet.metalnessMap &&
        tiledSet.roughnessMap.repeat.x === 3 &&
        base.map.repeat.x === 1 &&
        tiledSet.map.source === base.map.source &&
        canvasClone.isCanvasTexture === true &&
        canvasClone.source === base.map.source &&
        quotaOk,
      'ProceduralTexture repeat option tiles all maps; 24 cloned maps pass the 16-texture quota',
    );
  }
  // Shiplap `buttJoints` and `boardAspect` / anisotropic `repeat` compensation.
  {
    const defShiplap = PT.shiplap({size: 64, scale: 8, seed: 5});
    const explDef = PT.shiplap({
      size: 64,
      scale: 8,
      seed: 5,
      buttJoints: 2,
      boardAspect: 1,
    });
    const noButt = PT.shiplap({size: 64, scale: 8, seed: 5, buttJoints: 0});
    const noButtAniso = PT.shiplap({
      size: 64,
      scale: 8,
      seed: 5,
      buttJoints: 0,
      repeat: [0.25, 1],
    });
    const oneButt = PT.shiplap({size: 64, scale: 8, seed: 5, buttJoints: 1});
    const autoAspect = PT.shiplap({
      size: 64,
      scale: 8,
      seed: 5,
      repeat: [0.25, 1],
    });
    const explicitAspect = PT.shiplap({
      size: 64,
      scale: 8,
      seed: 5,
      boardAspect: 4,
    });
    const aspect1Override = PT.shiplap({
      size: 64,
      scale: 8,
      seed: 5,
      boardAspect: 1,
      repeat: [0.25, 1],
    });
    // At buttJoints=0, a horizontal slice along the middle of a board has no dark butt seams.
    const rowMidY = 4;
    let minNoButtR = 255;
    const d0 = noButt.map.image._data as Uint8Array;
    for (let x = 0; x < 64; x++) {
      minNoButtR = Math.min(minNoButtR, d0[(rowMidY * 64 + x) * 4]);
    }
    // Count dark butt-joint pixels along board midlines for aspect=1 vs aspect=4: higher aspect narrows seams in U.
    const countSeamPx = (data: Uint8Array): number => {
      let n = 0;
      for (let b = 0; b < 8; b++) {
        const y = b * 8 + 4;
        for (let x = 0; x < 64; x++) {
          if (data[(y * 64 + x) * 4] < 95) n++;
        }
      }
      return n;
    };
    const seamA1 = countSeamPx(defShiplap.map.image._data);
    const seamA4 = countSeamPx(explicitAspect.map.image._data);
    const seamB1 = countSeamPx(oneButt.map.image._data);
    const seamB0 = countSeamPx(noButt.map.image._data);
    assert(
      defShiplap.map === explDef.map &&
        noButt.map.source === noButtAniso.map.source &&
        autoAspect.map.source === explicitAspect.map.source &&
        aspect1Override.map.source === defShiplap.map.source &&
        fnv1a(oneButt.map.image._data) !== fnv1a(defShiplap.map.image._data) &&
        seamB0 === 0 &&
        minNoButtR > 100 &&
        seamB1 > 0 &&
        seamB1 < seamA1 &&
        seamA4 > 0 &&
        seamA4 <= seamA1,
      `ProceduralTexture.shiplap honors buttJoints/boardAspect and infers aspect from anisotropic repeat (seams: b0=${seamB0}, b1=${seamB1}, a1=${seamA1}, a4=${seamA4})`,
    );
  }
  const evenA = PT.checkerboard({scale: 7, size: 16, seed: 3});
  const evenB = PT.checkerboard({scale: 8, size: 16, seed: 3});
  const junk = PT.wood({
    scale: NaN,
    size: 1e9,
    seed: -5,
    color: 'not-a-color',
    roughness: 9,
    normalStrength: -1,
  });
  assert(
    fnv1a(evenA.map.image._data) === fnv1a(evenB.map.image._data) &&
      junk.map.image.width === 512 &&
      PT.create('marble', {size: 8}).map.image.width === 16,
    'ProceduralTexture clamps size, rounds alternating layouts to even counts, and tolerates junk options',
  );
  let unknownThrew = false;
  try {
    PT.create('unobtainium');
  } catch (e: unknown) {
    unknownThrew = String(e).includes('unknown preset');
  }
  assert(unknownThrew, 'ProceduralTexture.create rejects unknown preset names');

  // Spread into MeshStandardMaterial: exports albedo, normal, and a packed
  // metallicRoughness texture directly (no repacking), with metal factors 1.
  const woodMat = new MeshStandardMaterial({
    ...PT.wood({size: 64}),
  });
  const metalMat = new MeshStandardMaterial({...PT.brushedMetal({size: 32})});
  const physMetalMat = new THREE.MeshPhysicalMaterial({
    ...PT.brushedMetal({size: 32}),
    clearcoat: 0.25,
    clearcoatRoughness: 0.08,
  });
  const physExplicitMetalMat = new THREE.MeshPhysicalMaterial({
    ...PT.brushedMetal({size: 32}),
    metalness: 0.4,
    roughness: 0.5,
  });
  const presetScene = new Scene();
  const plank = new Mesh(new BoxGeometry(2, 0.2, 0.4), woodMat);
  plank.name = 'Plank';
  presetScene.add(plank);
  const plate = new Mesh(new BoxGeometry(1, 1, 0.05), metalMat);
  plate.name = 'Plate';
  plate.position.set(0, 1, 0);
  presetScene.add(plate);
  const physPlate = new Mesh(new BoxGeometry(1, 1, 0.05), physMetalMat);
  physPlate.name = 'PhysPlate';
  physPlate.position.set(2, 1, 0);
  presetScene.add(physPlate);
  const presetGltf = sceneToCanvas3D(presetScene).gltf;
  const pm = presetGltf.materials;
  assert(
    pm.length === 3 &&
      pm.every(
        (m: any) =>
          m.pbrMetallicRoughness?.baseColorTexture?.index !== undefined &&
          m.pbrMetallicRoughness?.metallicRoughnessTexture?.index !==
            undefined &&
          m.normalTexture?.index !== undefined &&
          (m.pbrMetallicRoughness?.metallicFactor ?? 1) === 1 &&
          (m.pbrMetallicRoughness?.roughnessFactor ?? 1) === 1,
      ) &&
      woodMat.roughness === 1 &&
      woodMat.metalness === 1 &&
      physMetalMat.roughness === 1 &&
      physMetalMat.metalness === 1 &&
      physExplicitMetalMat.metalness === 0.4 &&
      physExplicitMetalMat.roughness === 0.5,
    'Preset materials (Standard & Physical) default roughness/metalness to 1 when ORM maps are spread, while honoring explicit overrides',
  );
  const presetGlb = sceneToGLB(presetScene);
  const presetUsdz = sceneToUSDZ(presetScene);
  assert(
    presetGlb.byteLength > 4000 && presetUsdz.byteLength > 4000,
    'Preset materials export cleanly to GLB and USDZ',
  );

  // Declarative userData.xr.material: tinted by the material color, explicit
  // maps preserved, idempotent across repeated materialization, and unknown
  // presets ignored.
  const declScene = new Scene();
  const tinted = new MeshStandardMaterial({color: 0x996633});
  const brickWall = new Mesh(new BoxGeometry(2, 1, 0.2), tinted);
  brickWall.name = 'Wall';
  brickWall.userData.xr = {material: {preset: 'brick', scale: 6, size: 32}};
  declScene.add(brickWall);
  const keepNormal = PT.grid({size: 16}).normalMap;
  const keepMat = new MeshStandardMaterial({normalMap: keepNormal});
  const marbleTop = new Mesh(new BoxGeometry(1, 0.05, 1), keepMat);
  marbleTop.name = 'Counter';
  marbleTop.userData.xr = {material: 'marble'};
  declScene.add(marbleTop);
  const bogus = new Mesh(
    new BoxGeometry(0.5, 0.5, 0.5),
    new MeshStandardMaterial(),
  );
  bogus.name = 'Bogus';
  bogus.userData.xr = {material: 'unobtainium'};
  declScene.add(bogus);
  declScene.updateMatrixWorld(true);
  const firstMap = tinted.map;
  declScene.updateMatrixWorld(true);
  const tintCheck = PT.brick({scale: 6, size: 32, color: 0x996633});
  assert(
    Boolean(firstMap) &&
      tinted.map === firstMap &&
      fnv1a((tinted.map as any).image._data) ===
        fnv1a(tintCheck.map.image._data) &&
      tinted.color.getHex() === 0xffffff &&
      keepMat.normalMap === keepNormal &&
      Boolean(keepMat.map) &&
      !(bogus.material as any).map,
    'userData.xr.material bakes tinted presets once, keeps explicit maps, and ignores unknown presets',
  );
  // Identical options share textures; normalStrength: 0 drops the normal map.
  const memoA = PT.leather({size: 32, seed: 4});
  const memoB = PT.leather({size: 32, seed: 4});
  const flat = PT.concrete({size: 32, normalStrength: 0});
  assert(
    memoA.map === memoB.map &&
      memoA !== memoB &&
      memoA.normalMap === memoB.normalMap &&
      flat.normalMap === undefined &&
      Boolean(flat.map && flat.roughnessMap),
    'ProceduralTexture memoizes identical options and skips the normal map at normalStrength 0',
  );

  // A material shared by meshes with different presets is split per mesh
  // instead of flip-flopping between presets on every traversal.
  const sharedScene = new Scene();
  const sharedMat = new MeshStandardMaterial({color: 0x996633});
  const sA = new Mesh(new BoxGeometry(1, 1, 1), sharedMat);
  sA.name = 'SharedA';
  sA.userData.xr = {material: {preset: 'wood', size: 32}};
  const sB = new Mesh(new BoxGeometry(1, 1, 1), sharedMat);
  sB.name = 'SharedB';
  sB.position.set(2, 0, 0);
  sB.userData.xr = {material: {preset: 'marble', size: 32}};
  sharedScene.add(sA, sB);
  sharedScene.updateMatrixWorld(true);
  const mapA = (sA.material as any).map;
  const mapB = (sB.material as any).map;
  sharedScene.updateMatrixWorld(true);
  assert(
    sA.material !== sB.material &&
      mapA === (sA.material as any).map &&
      mapB === (sB.material as any).map &&
      mapA === PT.wood({size: 32, color: 0x996633}).map &&
      mapB === PT.marble({size: 32, color: 0x996633}).map,
    'Shared material with conflicting presets is copied per mesh, each tinted by the original color',
  );

  const declGltf = sceneToCanvas3D(declScene).gltf;
  assert(
    declGltf.materials.filter(
      (m: any) => m.pbrMetallicRoughness?.baseColorTexture,
    ).length === 2,
    'Declarative preset materials export base color textures',
  );

  // 17. B5: AI textures (userData.xr.material.prompt) resolved from a pack.
  const reg = getSharedRegistry() as any;
  const synth = (kind: number, n: number): Uint8Array => {
    const out = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const o = (y * n + x) * 4;
        let rgb: number[];
        if (kind === 0) {
          rgb = [(x * 8) & 255, (y * 8) & 255, ((x + y) * 4) & 255];
        } else if (kind === 1) {
          rgb =
            (((x >> 2) + (y >> 2)) & 1) === 1 ? [220, 200, 180] : [40, 50, 60];
        } else {
          const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) >>> 0;
          rgb = [h & 255, (h >>> 8) & 255, (h >>> 16) & 255];
        }
        out.set([rgb[0], rgb[1], rgb[2], 255], o);
      }
    }
    return out;
  };
  for (const c of (textureFixture as any).keys) {
    const spec = reg.canonicalTextureSpec(c);
    const ok =
      c.key === undefined
        ? spec === null
        : spec !== null &&
          spec.prompt === c.canonicalPrompt &&
          spec.size === c.canonicalSize &&
          spec.seed === c.canonicalSeed &&
          spec.key === c.key;
    assert(
      ok,
      `AI texture key for ${JSON.stringify(String(c.prompt).slice(0, 40))} matches the Rust fixture (${spec?.key})`,
    );
  }
  for (const c of (textureFixture as any).derive) {
    const albedo = synth(c.albedo, c.size);
    const [nm, orm] = reg.deriveTextureMaps(
      albedo,
      c.size,
      c.normalStrength,
      c.roughness,
      c.metalness,
    );
    const got = [fnv1a(albedo), fnv1a(nm), fnv1a(orm)];
    assert(
      JSON.stringify(got) === JSON.stringify(c.hashes),
      `AI texture derivation '${c.name}' matches the Rust kernels byte-for-byte (${got.join(',')})`,
    );
  }

  const g = globalThis as any;
  const mossSpec = reg.canonicalTextureSpec({
    prompt: ' mossy  stone ',
    size: 256,
    seed: 2,
  });
  const mossRgba = synth(2, 256);
  g.__three_live_texture_pack__ = {
    [mossSpec.key]: {size: 256, rgba: mossRgba},
    // Wrong size for its key: ignored.
    [reg.canonicalTextureSpec({prompt: 'bad', size: 256}).key]: {
      size: 512,
      rgba: new Uint8Array(512 * 512 * 4),
    },
  };
  try {
    const aiScene = new Scene();
    const hitMat = new MeshStandardMaterial({color: 0x336699});
    const hitMesh = new Mesh(new BoxGeometry(1, 1, 1), hitMat);
    hitMesh.name = 'MossWall';
    hitMesh.userData.xr = {
      material: {preset: 'brick', prompt: 'mossy stone', size: 256, seed: 2},
    };
    const missMat = new MeshStandardMaterial({color: 0x336699});
    const missMesh = new Mesh(new BoxGeometry(1, 1, 1), missMat);
    missMesh.name = 'BrickFallback';
    missMesh.userData.xr = {
      material: {preset: 'brick', prompt: 'never generated', size: 32},
    };
    const bareMat = new MeshStandardMaterial({color: 0x336699});
    const bareMesh = new Mesh(new BoxGeometry(1, 1, 1), bareMat);
    bareMesh.name = 'PromptOnly';
    bareMesh.userData.xr = {material: {prompt: 'bad', size: 256}};
    aiScene.add(hitMesh, missMesh, bareMesh);
    aiScene.updateMatrixWorld(true);
    const hm = hitMat as any;
    assert(
      hm.map?.name === `ai_${mossSpec.key}_albedo` &&
        fnv1a(hm.map.image.data) === fnv1a(mossRgba) &&
        hm.normalMap?.name === `ai_${mossSpec.key}_normal` &&
        hm.roughnessMap === hm.metalnessMap &&
        hm.color.getHex() === 0xffffff,
      'Pack hit replaces the preset with the AI albedo plus derived normal and ORM maps (untinted)',
    );
    assert(
      String((missMat as any).map?.name).startsWith('brick_') &&
        !(bareMat as any).map &&
        bareMat.color.getHex() === 0x336699,
      'Pack misses fall back to the preset, or to the plain color without a preset (and wrong-size entries are ignored)',
    );
    const aiGltf = sceneToCanvas3D(aiScene).gltf;
    const hitNode = aiGltf.nodes.find((n: any) => n.name === 'MossWall');
    assert(
      aiGltf.materials.filter(
        (m: any) => m.pbrMetallicRoughness?.baseColorTexture,
      ).length === 2 && hitNode?.extras?.xr?.material?.prompt === 'mossy stone',
      'AI textures export as ordinary glTF textures and keep the prompt spec in node extras.xr',
    );
    const missNode = aiGltf.nodes.find((n: any) => n.name === 'BrickFallback');
    assert(
      hitNode?.extras?.xr?.material?.textureKey === mossSpec.key &&
        missNode?.extras?.xr?.material?.textureKey === undefined &&
        (hitMesh.userData.xr as any).material.textureKey === undefined,
      'Exports mark AI hits with extras.xr.material.textureKey (not preset fallbacks, not userData)',
    );
  } finally {
    delete g.__three_live_texture_pack__;
  }
  // Purity: once the pack is gone, the same spec compiles to the preset again
  // (no AI textures memoized across packs), and two meshes sharing a prompt
  // share one texture set within a compile.
  const afterScene = new Scene();
  const afterMat = new MeshStandardMaterial({color: 0x336699});
  const afterMesh = new Mesh(new BoxGeometry(1, 1, 1), afterMat);
  afterMesh.name = 'MossWallAgain';
  afterMesh.userData.xr = {
    material: {preset: 'brick', prompt: 'mossy stone', size: 256, seed: 2},
  };
  afterScene.add(afterMesh);
  afterScene.updateMatrixWorld(true);
  g.__three_live_texture_pack__ = {[mossSpec.key]: {size: 256, rgba: mossRgba}};
  let sharedA: any;
  let sharedB: any;
  try {
    const twinScene = new Scene();
    const twinA = new Mesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial(),
    );
    twinA.name = 'TwinA';
    twinA.userData.xr = {
      material: {preset: 'brick', prompt: 'mossy stone', size: 256, seed: 2},
    };
    const twinB = new Mesh(
      new BoxGeometry(1, 1, 1),
      new MeshStandardMaterial(),
    );
    twinB.name = 'TwinB';
    twinB.userData.xr = {
      material: {preset: 'brick', prompt: 'mossy stone', size: 256, seed: 2},
    };
    twinScene.add(twinA, twinB);
    twinScene.updateMatrixWorld(true);
    sharedA = (twinA.material as any).map;
    sharedB = (twinB.material as any).map;
  } finally {
    delete g.__three_live_texture_pack__;
  }
  assert(
    String((afterMat as any).map?.name).startsWith('brick_') &&
      sharedA?.name === `ai_${mossSpec.key}_albedo` &&
      sharedA === sharedB,
    'AI textures never outlive their pack and are shared by meshes with the same spec',
  );

  // 1024 px AI textures: the albedo exports at 1024 (past the 512 px canvas
  // backing), the derived normal / ORM maps at 512.
  const bigSpec = reg.canonicalTextureSpec({prompt: 'big slate', size: 1024});
  const bigRgba = synth(2, 1024);
  g.__three_live_texture_pack__ = {[bigSpec.key]: {size: 1024, rgba: bigRgba}};
  try {
    const bigMat = new MeshStandardMaterial();
    const bigMesh = new Mesh(new BoxGeometry(1, 1, 1), bigMat);
    bigMesh.userData.xr = {
      material: {preset: 'concrete', prompt: 'big slate', size: 1024},
    };
    const bigScene = new Scene();
    bigScene.add(bigMesh);
    bigScene.updateMatrixWorld(true);
    const bm = bigMat as any;
    const pngDims = (uri: string) => {
      const b = Buffer.from(uri.split(',')[1], 'base64');
      return [b.readUInt32BE(16), b.readUInt32BE(20)].join('x');
    };
    const [bigNormal] = reg.deriveTextureMaps(bigRgba, 1024, 1, 0.8, 0);
    assert(
      bm.map?.name === `ai_${bigSpec.key}_albedo` &&
        pngDims(bm.map.source) === '1024x1024' &&
        pngDims(bm.normalMap.source) === '512x512' &&
        pngDims(bm.roughnessMap.source) === '512x512' &&
        fnv1a(bm.normalMap.image.data) === fnv1a(bigNormal),
      '1024 px AI albedos export at 1024 with 512 px derived normal / ORM maps',
    );
  } finally {
    delete g.__three_live_texture_pack__;
  }
  // Canvas textures export at their backing size (up to 512), not 256.
  const wideCanvas: any = document.createElement('canvas');
  wideCanvas.width = 512;
  wideCanvas.height = 512;
  const wideTex = new THREE.CanvasTexture(wideCanvas);
  const wideUri = String(wideTex.source);
  const wideBuf = Buffer.from(wideUri.split(',')[1], 'base64');
  assert(
    wideBuf.readUInt32BE(16) === 512 && wideBuf.readUInt32BE(20) === 512,
    'CanvasTexture exports at its 512 px backing size',
  );
  assert(
    wideTex.anisotropy === 8 && wideTex.clone().anisotropy === 8,
    'CanvasTexture defaults to 8x anisotropy and preserves it on clone()',
  );

  // M2: Calmer zero-knob defaults (stucco/concrete centered luminance & default ns/ao),
  // seamless macro variation (turf/soil), and optional knobs across wood/tile/fabric/asphalt.
  {
    const stucco = PT.stucco({size: 64, color: 0xb3b3b3});
    const concrete = PT.concrete({size: 64, color: 0xb3b3b3});
    const meanLum = (u8: Uint8Array) => {
      let s = 0;
      for (let i = 0; i < u8.length; i += 4) s += u8[i] / 255;
      return s / (u8.length / 4);
    };
    const sMean = meanLum(stucco.map.image._data);
    const cMean = meanLum(concrete.map.image._data);
    assert(
      Math.abs(sMean - 0xb3 / 255) < 0.025 &&
        Math.abs(cMean - 0xb3 / 255) < 0.025 &&
        stucco.aoMapIntensity === 0.55 &&
        concrete.aoMapIntensity === 0.6 &&
        stucco.map.userData.__tlProceduralRecipe?.normalStrength === 0.45 &&
        concrete.map.userData.__tlProceduralRecipe?.normalStrength === 0.5,
      `stucco/concrete defaults have centered luminance (s=${sMean.toFixed(3)}, c=${cMean.toFixed(3)}) and calmed normalStrength/aoMapIntensity`,
    );

    const wCat = PT.wood({size: 32, seed: 5});
    const wStr = PT.wood({size: 32, seed: 5, grain: 'straight'});
    const wWavy = PT.wood({size: 32, seed: 5, waviness: 0.95});
    assert(
      fnv1a(wCat.map.image._data) !== fnv1a(wStr.map.image._data) &&
        fnv1a(wCat.map.image._data) !== fnv1a(wWavy.map.image._data) &&
        wStr.map.userData.__tlProceduralRecipe?.grain === 'straight',
      'wood supports grain (cathedral|straight) and waviness knobs',
    );

    const tDef = PT.stackedTile({size: 128, scale: 4, seed: 3});
    const tWide = PT.stackedTile({size: 128, scale: 4, seed: 3, groutWidth: 0.14, groutColor: 0x334455});
    const tNullC2 = PT.stackedTile({size: 32, seed: 3, color2: null, groutColor: 0x334455});
    const tBev = PT.stackedTile({size: 128, scale: 4, seed: 3, bevel: 1.0, variation: 1.0});
    const sMort = PT.subwayTile({size: 64, scale: 4, seed: 3, color2: null, mortarColor: 0x556677});
    assert(
      fnv1a(tDef.map.image._data) !== fnv1a(tWide.map.image._data) &&
        fnv1a(tDef.normalMap.image._data) !== fnv1a(tBev.normalMap.image._data) &&
        tWide.map.userData.__tlProceduralRecipe?.color2 === '#334455' &&
        tNullC2.map.userData.__tlProceduralRecipe?.color2 === '#334455' &&
        sMort.map.userData.__tlProceduralRecipe?.color2 === '#556677',
      'stackedTile/subwayTile support groutWidth, bevel, variation, and groutColor/mortarColor aliases (incl. color2: null fallthrough)',
    );

    const fMono = PT.fabric({size: 32, scale: 22, seed: 4, color: 0x556677});
    const fTwill = PT.fabric({size: 32, scale: 22, seed: 4, color: 0x556677, color2: 0xd8d2c5, weave: 'twill'});
    const fLinen = PT.fabric({size: 32, scale: 22, seed: 4, color: 0x556677, weave: 'linen', variation: 0.9});
    const aLo = PT.asphalt({size: 32, seed: 2, variation: 0.1});
    const aHi = PT.asphalt({size: 32, seed: 2, variation: 1.0, color2: 0x999ea6});
    assert(
      fMono.map.userData.__tlProceduralRecipe?.color2 === '#556677' &&
        fnv1a(fMono.map.image._data) !== fnv1a(fTwill.map.image._data) &&
        fnv1a(fMono.map.image._data) !== fnv1a(fLinen.map.image._data) &&
        fnv1a(aLo.map.image._data) !== fnv1a(aHi.map.image._data),
      'fabric (monochrome fallback, plain|twill|linen, variation, color2) and asphalt (variation, color2) produce distinct maps',
    );
  }

  const tl206 = (xr: unknown) =>
    validateXRTraits(xr, 'Wall').filter(
      (d) => d.code === 'TL206' || d.code === 'TL202',
    );
  const noPreset = tl206({material: {prompt: 'stone'}});
  const tooLong = tl206({material: {preset: 'brick', prompt: 'a'.repeat(501)}});
  const emptyPrompt = tl206({material: {preset: 'brick', prompt: '  \n '}});
  const oddSize = tl206({material: {preset: 'brick', prompt: 'x', size: 300}});
  const clean = tl206({
    material: {preset: 'brick', prompt: 'stone', size: 512},
  });
  const clean1024 = tl206({
    material: {preset: 'brick', prompt: 'stone', size: 1024},
  });
  assert(
    noPreset.length === 1 &&
      noPreset[0].severity === 'warning' &&
      tooLong.length === 1 &&
      tooLong[0].severity === 'error' &&
      emptyPrompt.length === 1 &&
      oddSize.length === 1 &&
      oddSize[0].code === 'TL202' &&
      clean.length === 0 &&
      clean1024.length === 0,
    'TL206 flags prompts without a preset (warning), oversized (error) or empty prompts, and odd AI texture sizes',
  );

  console.log(`\nResults: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

runProceduralTests();
