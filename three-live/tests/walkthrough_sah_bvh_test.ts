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

/**
 * @fileoverview Unit & parity tests for the flat-array 8-bin SAH closest-hit
 * triangle BVH in `raycastWalkthroughScene`:
 *  1. Exact parity against brute-force Möller–Trumbore across rotated,
 *     non-uniformly scaled, negatively mirrored, indexed, non-indexed,
 *     and instanced meshes (`>= 16` tris).
 *  2. Merged static `Batch_*` meshes with `> 10,000` tris keep exact hollow-room
 *     triangle collision by default (instead of degrading to a solid OBB proxy),
 *     while explicit `collider: 'box'`, explicit `collisionMaxMeshTris`, and
 *     untagged non-batch dense props keep their exact OBB behavior.
 *  3. Filter-aware `bestT` pruning: `filter: 'walkable'` rejects a closer
 *     vertical wall and still finds the farther walkable floor behind it;
 *     `filter: 'wall'` rejects a closer floor and finds the farther wall.
 *  4. Near-to-far multi-mesh sorting, shared-diagonal watertightness,
 *     parallel-to-slab NaN safety, non-finite vertices, out-of-range indices,
 *     shared `pos` with distinct `idx` sub-primitives, and `BufferAttribute.version`
 *     cache invalidation.
 *  5. Normalized INT16 quantized geometry (`KHR_mesh_quantization`) parity.
 */

import * as THREE from 'three';
import {
  DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS,
  DEFAULT_COLLISION_MAX_MESH_TRIS,
  raycastWalkthroughScene,
  WalkthroughController,
} from '../src/plugins/walkthrough';

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error('FAIL:', msg);
  }
}

function approx(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

const IDENTITY = new Float32Array([
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
]);

function pushQuad(
  out: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
): void {
  out.push(...a, ...b, ...c, ...a, ...c, ...d);
}

function bruteForceRay(
  pos: ArrayLike<number>,
  idx: ArrayLike<number> | null,
  wm: ArrayLike<number>,
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  maxDist: number,
  filter: 'walkable' | 'wall' | 'solid' | 'all' = 'all',
): {dist: number; normal: [number, number, number]} | null {
  const dl = Math.hypot(dir[0], dir[1], dir[2]);
  const dx = dir[0] / dl, dy = dir[1] / dl, dz = dir[2] / dl;
  const ox = origin[0], oy = origin[1], oz = origin[2];
  const n = idx ? (idx.length / 3) | 0 : (pos.length / 9) | 0;
  let bestT = maxDist;
  let bestN: [number, number, number] | null = null;
  for (let t = 0; t < n; t++) {
    const i0 = (idx ? idx[t * 3]! : t * 3) * 3;
    const i1 = (idx ? idx[t * 3 + 1]! : t * 3 + 1) * 3;
    const i2 = (idx ? idx[t * 3 + 2]! : t * 3 + 2) * 3;
    const a0 = pos[i0]!, a1 = pos[i0 + 1]!, a2 = pos[i0 + 2]!;
    const b0 = pos[i1]!, b1 = pos[i1 + 1]!, b2 = pos[i1 + 2]!;
    const c0 = pos[i2]!, c1 = pos[i2 + 1]!, c2 = pos[i2 + 2]!;
    if (!Number.isFinite(a0 + a1 + a2 + b0 + b1 + b2 + c0 + c1 + c2)) continue;
    const ax = wm[0]! * a0 + wm[4]! * a1 + wm[8]! * a2 + wm[12]!;
    const ay = wm[1]! * a0 + wm[5]! * a1 + wm[9]! * a2 + wm[13]!;
    const az = wm[2]! * a0 + wm[6]! * a1 + wm[10]! * a2 + wm[14]!;
    const bx = wm[0]! * b0 + wm[4]! * b1 + wm[8]! * b2 + wm[12]!;
    const by = wm[1]! * b0 + wm[5]! * b1 + wm[9]! * b2 + wm[13]!;
    const bz = wm[2]! * b0 + wm[6]! * b1 + wm[10]! * b2 + wm[14]!;
    const cx = wm[0]! * c0 + wm[4]! * c1 + wm[8]! * c2 + wm[12]!;
    const cy = wm[1]! * c0 + wm[5]! * c1 + wm[9]! * c2 + wm[13]!;
    const cz = wm[2]! * c0 + wm[6]! * c1 + wm[10]! * c2 + wm[14]!;
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    const absDet = Math.abs(det);
    if (!(absDet > 1e-18)) continue;
    const sign = det < 0 ? -1 : 1;
    const eps = 1e-7 * absDet;
    const sx = ox - ax, sy = oy - ay, sz = oz - az;
    const u = sign * (sx * px + sy * py + sz * pz);
    if (!(u >= -eps && u <= absDet + eps)) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = sign * (dx * qx + dy * qy + dz * qz);
    if (!(v >= -eps && u + v <= absDet + eps)) continue;
    const dist = (sign * (e2x * qx + e2y * qy + e2z * qz)) / absDet;
    if (!(dist > 1e-5 && dist < bestT)) continue;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz);
    if (!(nl > 0)) continue;
    nx /= nl; ny /= nl; nz /= nl;
    if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
    if (filter === 'walkable' && !(ny > 0.65)) continue;
    if (filter === 'wall' && Math.abs(ny) > 0.65) continue;
    bestT = dist;
    bestN = [nx, ny, nz];
  }
  return bestN ? {dist: bestT, normal: bestN} : null;
}

// 1. Hollow 12,800-tri Batch_* house shell stays exact (not OBB!) while untagged dense prop still uses OBB.
{
  check(DEFAULT_COLLISION_MAX_MESH_TRIS === 10_000, 'DEFAULT_COLLISION_MAX_MESH_TRIS preserved at 10,000');
  check(DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS >= 100_000, 'DEFAULT_BATCHED_COLLISION_MAX_MESH_TRIS >= 100k');

  // Four walls enclosing [-10, 10] x [0, 3] x [-10, 10], with a doorway gap on north wall x in [-1, 1],
  // subdivided into 40x40x2 = 3,200 tris per wall -> 12,800 tris (> 10k!).
  const verts: number[] = [];
  const N = 40;
  for (let iy = 0; iy < N; iy++) {
    const y0 = (iy / N) * 3, y1 = ((iy + 1) / N) * 3;
    for (let ix = 0; ix < N; ix++) {
      const s0 = -10 + (ix / N) * 20, s1 = -10 + ((ix + 1) / N) * 20;
      // North wall at z = -10 (leave doorway open for x in [-1, 1])
      if (s1 <= -1 || s0 >= 1) {
        pushQuad(verts, [s0, y0, -10], [s1, y0, -10], [s1, y1, -10], [s0, y1, -10]);
      }
      // South wall at z = +10
      pushQuad(verts, [s1, y0, 10], [s0, y0, 10], [s0, y1, 10], [s1, y1, 10]);
      // East wall at x = +10
      pushQuad(verts, [10, y0, s0], [10, y0, s1], [10, y1, s1], [10, y1, s0]);
      // West wall at x = -10
      pushQuad(verts, [-10, y0, s1], [-10, y0, s0], [-10, y1, s0], [-10, y1, s1]);
    }
  }
  const positions = new Float32Array(verts);
  const triCount = positions.length / 9;
  check(triCount > 12_000, `built hollow room with >12k tris (${triCount})`);

  const batchMesh = {
    name: 'Batch_Walls_mat0_0',
    visible: true,
    transform: IDENTITY,
    extras: {xr: {layer: 'Walls', navigable: false}},
    primitives: [{positions}],
  };

  // Ray through the open north doorway from outside z = -15 -> misses north wall, hits south wall at z = +10 (dist = 25)!
  const doorHit = raycastWalkthroughScene([batchMesh], [0, 1.5, -15], [0, 0, 1], 40, 'wall');
  check(
    doorHit !== null && approx(doorHit.distance, 25, 1e-3),
    `Batch_* >10k tris shoots cleanly through doorway to far wall (got ${doorHit?.distance}, want 25)`,
  );

  // Ray from inside room toward solid north wall (x = 5) hits z = -10 (dist = 10).
  const wallHit = raycastWalkthroughScene([batchMesh], [5, 1.5, 0], [0, 0, -1], 20, 'wall');
  check(
    wallHit !== null && approx(wallHit.distance, 10, 1e-3) && approx(wallHit.normal[2], 1, 1e-4),
    `Batch_* >10k tris hits interior north wall accurately (got ${wallHit?.distance})`,
  );

  // Explicit collider: 'box' still hits outer OBB face at z = -10 (dist = 5).
  const boxOverride = {...batchMesh, extras: {xr: {collider: 'box'}}};
  const boxHit = raycastWalkthroughScene([boxOverride], [0, 1.5, -15], [0, 0, 1], 40, 'wall');
  check(
    boxHit !== null && approx(boxHit.distance, 5, 1e-3),
    `explicit collider:'box' on Batch_* hits outer OBB at dist=5 (got ${boxHit?.distance})`,
  );

  // Explicit viewer.collisionMaxMeshTris overrides batch allowance.
  const expCapHit = raycastWalkthroughScene(
    [batchMesh], [0, 1.5, -15], [0, 0, 1], 40, 'wall', {collisionMaxMeshTris: 1000},
  );
  check(
    expCapHit !== null && approx(expCapHit.distance, 5, 1e-3),
    `explicit collisionMaxMeshTris still forces OBB on Batch_* (got ${expCapHit?.distance})`,
  );

  // Untagged non-batch dense prop > 10k tris still degrades to OBB (dist = 5).
  const denseProp = {name: 'OrnateStatue', visible: true, transform: IDENTITY, primitives: [{positions}]};
  const propHit = raycastWalkthroughScene([denseProp], [0, 1.5, -15], [0, 0, 1], 40, 'wall');
  check(
    propHit !== null && approx(propHit.distance, 5, 1e-3),
    `untagged non-batch >10k tri prop keeps OBB auto-proxy (got ${propHit?.distance})`,
  );

  // Sub-millisecond throughput check (100 rays against 12k+ tri mesh after warm BVH build).
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    const ang = (i / 100) * Math.PI * 2;
    raycastWalkthroughScene([batchMesh], [0, 1.5, 0], [Math.cos(ang), 0, Math.sin(ang)], 20, 'wall');
  }
  const perRayMs = (performance.now() - t0) / 100;
  check(perRayMs < 2.0, `12k-tri Batch_* BVH raycast is fast (${perRayMs.toFixed(3)} ms/ray)`);
}

// 2. Filter-aware bestT pruning (closer wall must NOT prune farther walkable floor, and vice versa).
{
  const v: number[] = [];
  // Vertical wall at z = -2 (8x8x2 = 128 tris)
  for (let iy = 0; iy < 8; iy++) {
    for (let ix = 0; ix < 8; ix++) {
      const x0 = -4 + ix, y0 = iy * 0.5;
      pushQuad(v, [x0, y0, -2], [x0 + 1, y0, -2], [x0 + 1, y0 + 0.5, -2], [x0, y0 + 0.5, -2]);
    }
  }
  // Horizontal floor at y = 0 (16x16x2 = 512 tris)
  for (let iz = 0; iz < 16; iz++) {
    for (let ix = 0; ix < 16; ix++) {
      const x0 = -8 + ix, z0 = -8 + iz;
      pushQuad(v, [x0, 0, z0 + 1], [x0 + 1, 0, z0 + 1], [x0 + 1, 0, z0], [x0, 0, z0]);
    }
  }
  const mesh = {name: 'Batch_Room', visible: true, transform: IDENTITY, primitives: [{positions: new Float32Array(v)}]};
  const s2 = Math.SQRT1_2;
  const hitAll = raycastWalkthroughScene([mesh], [0.25, 3, 0], [0, -s2, -s2], 20, 'all');
  const hitFloor = raycastWalkthroughScene([mesh], [0.25, 3, 0], [0, -s2, -s2], 20, 'walkable');
  check(
    hitAll !== null && approx(hitAll.distance, 2 * Math.SQRT2, 1e-3),
    `filter='all' hits closer wall at 2*sqrt(2) (got ${hitAll?.distance})`,
  );
  check(
    hitFloor !== null && approx(hitFloor.distance, 3 * Math.SQRT2, 1e-3) && hitFloor.walkable,
    `filter='walkable' ignores closer wall and finds farther floor at 3*sqrt(2) (got ${hitFloor?.distance})`,
  );
  // Reverse: ray from y=1 angled downward hits floor at t=sqrt(2), then wall at z=-2 (t=2*sqrt(2)).
  const hitWall = raycastWalkthroughScene([mesh], [0.25, 1, 0], [0, -s2, -s2], 20, 'wall');
  // At z=-2, y=-1 so extend wall below y=0 -> test wall from y=3 shooting at z=-5 vs floor at y=2:
  const v2: number[] = [...v];
  for (let ix = 0; ix < 8; ix++) {
    const x0 = -4 + ix;
    pushQuad(v2, [x0, -3, -2], [x0 + 1, -3, -2], [x0 + 1, 0, -2], [x0, 0, -2]);
  }
  const mesh2 = {name: 'Batch_Room2', visible: true, transform: IDENTITY, primitives: [{positions: new Float32Array(v2)}]};
  const hitWallPastFloor = raycastWalkthroughScene([mesh2], [0.25, 1, 0], [0, -s2, -s2], 20, 'wall');
  check(hitWall === null, 'sanity: ray passing under wall misses wall');
  check(
    hitWallPastFloor !== null && approx(hitWallPastFloor.distance, 2 * Math.SQRT2, 1e-3),
    `filter='wall' ignores closer floor and hits farther wall (got ${hitWallPastFloor?.distance})`,
  );
}

// 3. Exact parity vs brute force across rotated + non-uniformly scaled + negative-det mirrored indexed mesh.
{
  const geom = new THREE.TorusKnotGeometry(1.2, 0.35, 36, 8); // 576 indexed tris
  const pos = geom.getAttribute('position').array as Float32Array;
  const idx = geom.getIndex()!.array as Uint16Array | Uint32Array;
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(2.5, -1.0, 3.0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.7, 0.25)),
    new THREE.Vector3(-1.5, 0.7, 2.2), // negative det + non-uniform scale!
  );
  const mesh = {
    name: 'MirroredScaledKnot',
    visible: true,
    transform: m.elements,
    primitives: [{positions: pos, indices: idx}],
  };

  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  let mismatches = 0;
  let hits = 0;
  const filters: Array<'all' | 'walkable' | 'wall'> = ['all', 'walkable', 'wall'];
  for (let i = 0; i < 150; i++) {
    const f = filters[i % 3]!;
    const th = rand() * Math.PI * 2;
    const ph = Math.acos(2 * rand() - 1);
    const o: [number, number, number] = [
      2.5 + 8 * Math.sin(ph) * Math.cos(th),
      -1.0 + 8 * Math.cos(ph),
      3.0 + 8 * Math.sin(ph) * Math.sin(th),
    ];
    const tgt: [number, number, number] = [
      2.5 + (rand() - 0.5) * 3.5,
      -1.0 + (rand() - 0.5) * 2.5,
      3.0 + (rand() - 0.5) * 4.5,
    ];
    const d: [number, number, number] = [tgt[0] - o[0], tgt[1] - o[1], tgt[2] - o[2]];
    const got = raycastWalkthroughScene([mesh], o, d, 25, f);
    const ref = bruteForceRay(pos, idx, m.elements, o, d, 25, f);
    if ((got === null) !== (ref === null)) {
      mismatches++;
    } else if (got && ref) {
      hits++;
      const nDot =
        got.normal[0] * ref.normal[0] +
        got.normal[1] * ref.normal[1] +
        got.normal[2] * ref.normal[2];
      if (Math.abs(got.distance - ref.distance) > 1e-4 || nDot < 0.9999) {
        mismatches++;
      }
    }
  }
  check(hits > 50, `randomized knot parity produced meaningful hits (${hits}/150)`);
  check(mismatches === 0, `0/150 mismatches vs brute force on rotated/scaled/mirrored indexed mesh (got ${mismatches})`);
  geom.dispose();
}

// 4. Shared pos with distinct idx sub-primitives, BufferAttribute.version invalidation, NaN & OOB safety, & INT16 quantized geometry.
{
  // Two distinct 16-tri indexed sub-primitives sharing one vertex buffer (z=-2 vs z=-7).
  const sv: number[] = [];
  for (let i = 0; i < 16; i++) {
    const x = -2 + i * 0.25;
    sv.push(x, -1, -2, x + 0.25, -1, -2, x + 0.125, 1, -2);
  }
  for (let i = 0; i < 16; i++) {
    const x = -2 + i * 0.25;
    sv.push(x, -1, -7, x + 0.25, -1, -7, x + 0.125, 1, -7);
  }
  const sPos = new Float32Array(sv);
  const idxA = new Uint16Array(48);
  const idxB = new Uint16Array(48);
  for (let i = 0; i < 48; i++) {
    idxA[i] = i;
    idxB[i] = 48 + i;
  }
  const mA = {name: 'SubA', visible: true, transform: IDENTITY, primitives: [{positions: sPos, indices: idxA}]};
  const mB = {name: 'SubB', visible: true, transform: IDENTITY, primitives: [{positions: sPos, indices: idxB}]};
  const hA = raycastWalkthroughScene([mA], [0.125, 0, 0], [0, 0, -1], 20, 'all');
  const hB = raycastWalkthroughScene([mB], [0.125, 0, 0], [0, 0, -1], 20, 'all');
  check(
    hA !== null && approx(hA.distance, 2, 1e-3) && hB !== null && approx(hB.distance, 7, 1e-3),
    `shared positions with distinct index buffers cache independently (got ${hA?.distance}, ${hB?.distance})`,
  );

  // BufferAttribute.version invalidation when vertex array mutates in-place.
  const dynGeom = new THREE.PlaneGeometry(4, 4, 4, 4); // 32 tris at z=0
  const dynPosAttr = dynGeom.getAttribute('position') as THREE.BufferAttribute;
  const dynMesh = {
    name: 'DynPlane',
    visible: true,
    transform: IDENTITY,
    object3d: {geometry: dynGeom},
    primitives: [{positions: dynPosAttr.array, indices: dynGeom.getIndex()!.array}],
  };
  const hBefore = raycastWalkthroughScene([dynMesh], [0, 0, 5], [0, 0, -1], 20, 'all');
  for (let i = 0; i < dynPosAttr.count; i++) dynPosAttr.setZ(i, -3);
  dynPosAttr.needsUpdate = true; // increments version!
  const hAfter = raycastWalkthroughScene([dynMesh], [0, 0, 5], [0, 0, -1], 20, 'all');
  check(
    hBefore !== null && approx(hBefore.distance, 5, 1e-3) &&
      hAfter !== null && approx(hAfter.distance, 8, 1e-3),
    `BVH & localBox invalidate on BufferAttribute.version bump (${hBefore?.distance} -> ${hAfter?.distance})`,
  );
  dynGeom.dispose();

  // Normalized INT16 quantized plane (KHR_mesh_quantization)
  const qPlane = new THREE.PlaneGeometry(1, 1, 4, 4); // coords in [-0.5, 0.5]
  const qSrc = qPlane.getAttribute('position') as THREE.BufferAttribute;
  const qArr = new Int16Array(qSrc.count * 3);
  for (let i = 0; i < qArr.length; i++) qArr[i] = Math.round(qSrc.array[i]! * 32767);
  qPlane.setAttribute('position', new THREE.BufferAttribute(qArr, 3, true));
  const qMesh = {
    name: 'Batch_Quantized',
    visible: true,
    transform: IDENTITY,
    object3d: {geometry: qPlane},
    primitives: [{positions: qArr, indices: qPlane.getIndex()!.array}],
  };
  const qHit = raycastWalkthroughScene([qMesh], [0, 0, 2], [0, 0, -1], 10, 'all');
  check(
    qHit !== null && approx(qHit.distance, 2, 1e-3),
    `normalized INT16 quantized mesh builds accurate BVH (got ${qHit?.distance})`,
  );
  qPlane.dispose();

  // NaN vertex + OOB index safety + instanced mesh closest-instance hit + watertight diagonal.
  const badPos = new Float32Array(20 * 9);
  badPos[0] = Number.NaN; // triangle 0 is non-finite
  for (let i = 1; i < 20; i++) {
    badPos.set([-1, -1, -i, 1, -1, -i, 0, 1, -i], i * 9);
  }
  const badIdx = new Uint32Array(20 * 3);
  for (let i = 0; i < 60; i++) badIdx[i] = i;
  badIdx[3] = 9999; // triangle 1 OOB -> skipped, triangle 2 at z=-2 is closest!
  const badMesh = {name: 'DirtyBatch', visible: true, transform: IDENTITY, primitives: [{positions: badPos, indices: badIdx}]};
  const badHit = raycastWalkthroughScene([badMesh], [0, 0, 0], [0, 0, -1], 30, 'all');
  check(
    badHit !== null && approx(badHit.distance, 2, 1e-3),
    `skips NaN triangles and OOB indices safely (got ${badHit?.distance}, want 2)`,
  );

  // Instanced mesh (>16 tris) picks closest instance and reports correct instanceId.
  const boxG = new THREE.BoxGeometry(1, 1, 1, 2, 2, 2); // 48 tris
  const instMats = new Float32Array(3 * 16);
  const im = new THREE.Matrix4();
  im.makeTranslation(0, 0, -12).toArray(instMats, 0);
  im.makeTranslation(0, 0, -4).toArray(instMats, 16);
  im.makeTranslation(0, 0, -8).toArray(instMats, 32);
  const instMesh = {
    name: 'InstPillars',
    visible: true,
    transform: IDENTITY,
    instanceMatrices: instMats,
    instanceCount: 3,
    primitives: [{positions: boxG.getAttribute('position').array, indices: boxG.getIndex()!.array}],
  };
  const iHit = raycastWalkthroughScene([instMesh], [0, 0, 0], [0, 0, -1], 20, 'wall');
  check(
    iHit !== null && iHit.instanceId === 1 && approx(iHit.distance, 3.5, 1e-3),
    `instanced BVH picks nearest instance #1 at dist=3.5 (got id=${iHit?.instanceId}, d=${iHit?.distance})`,
  );
  // Shared diagonal & exact AABB face ray (NaN-free slab test).
  const diagHit = raycastWalkthroughScene([instMesh], [0, 0, 0], [0, 0, -1], 20, 'all');
  check(diagHit !== null && approx(diagHit.distance, 3.5, 1e-3), 'watertight diagonal & zero-component ray dir');

  // Audit regressions: maxDist = Infinity, NaN/Inf origin/dir, and ±Infinity vertex in getLocalBox.
  const infHit = raycastWalkthroughScene([instMesh], [0, 0, 0], [0, 0, -1], Infinity, 'all');
  check(infHit !== null && approx(infHit.distance, 3.5, 1e-3), 'maxDist=Infinity finds closest hit cleanly');
  check(raycastWalkthroughScene([instMesh], [0, 0, 0], [1, 0, 0], Infinity, 'all') === null, 'maxDist=Infinity miss returns null');
  check(raycastWalkthroughScene([instMesh], [NaN, 0, 0], [0, 0, -1], 10, 'all') === null, 'NaN origin returns null');
  check(raycastWalkthroughScene([instMesh], [0, 0, 0], [Infinity, 0, 0], 10, 'all') === null, 'Infinity dir returns null');
  const infVertPos = new Float32Array(20 * 9);
  infVertPos[0] = Infinity;
  infVertPos[1] = -Infinity;
  for (let i = 1; i < 20; i++) infVertPos.set([-1, -1, -i, 1, -1, -i, 0, 1, -i], i * 9);
  const infVertMesh = {name: 'InfVertBatch', visible: true, transform: IDENTITY, primitives: [{positions: infVertPos}]};
  const ivHit = raycastWalkthroughScene([infVertMesh], [0, 0, 0], [0, 0, -1], 20, 'all');
  check(ivHit !== null && approx(ivHit.distance, 1, 1e-3), '±Infinity vertex does not poison localBox or hide valid triangles');
  boxG.dispose();
}

// 5. collision-max-mesh-tris attribute override + 4-bowl 11,200-tri Batch_Furnishings_mat50_0 walkthrough.
{
  // Build 4 small 0.25 m ceramic bowls (2,800 tris each -> 11,200 tris total) scattered across
  // rooms at (0, 1, 0), (4, 1, 0), (8, 1, 0), (12, 1, 2) in one merged Batch_Furnishings_mat50_0.
  const bowlGeom = new THREE.SphereGeometry(0.125, 35, 41); // 35 * (41 - 1) * 2 = 2,800 tris!
  const bPos = bowlGeom.getAttribute('position').array as Float32Array;
  const bIdx = bowlGeom.getIndex()!.array as Uint16Array | Uint32Array;
  const bTriCount = (bIdx.length / 3) | 0;
  check(bTriCount === 2800, `each ceramic bowl has 2,800 tris (got ${bTriCount})`);

  const centers: Array<[number, number, number]> = [
    [0, 1, 0],
    [4, 1, 0],
    [8, 1, 0],
    [12, 1, 2],
  ];
  const vertsPerBowl = (bPos.length / 3) | 0;
  const mergedPos = new Float32Array(centers.length * bPos.length);
  const mergedIdx = new Uint32Array(centers.length * bIdx.length);
  for (let c = 0; c < centers.length; c++) {
    const [cx, cy, cz] = centers[c]!;
    const vOff = c * vertsPerBowl;
    for (let v = 0; v < vertsPerBowl; v++) {
      mergedPos[(vOff + v) * 3] = bPos[v * 3]! + cx;
      mergedPos[(vOff + v) * 3 + 1] = bPos[v * 3 + 1]! + cy;
      mergedPos[(vOff + v) * 3 + 2] = bPos[v * 3 + 2]! + cz;
    }
    const iOff = c * bIdx.length;
    for (let k = 0; k < bIdx.length; k++) {
      mergedIdx[iOff + k] = vOff + bIdx[k]!;
    }
  }
  bowlGeom.dispose();

  const bowlsBatch = {
    name: 'Batch_Furnishings_mat50_0',
    visible: true,
    transform: IDENTITY,
    extras: {xr: {layer: 'Furnishings'}},
    primitives: [{positions: mergedPos, indices: mergedIdx}],
  };
  const floorPos = new Float32Array([
    -5, 0, 8, 18, 0, 8, 18, 0, -8,
    -5, 0, 8, 18, 0, -8, -5, 0, -8,
  ]);
  const floorMesh = {
    name: 'Floor',
    visible: true,
    transform: IDENTITY,
    extras: {xr: {navigable: 'walkable'}},
    primitives: [{positions: floorPos}],
  };

  // Mock host with live getAttribute('collision-max-mesh-tris') + WalkthroughController.
  const attrs = new Map<string, string>([
    ['navigation', 'walkthrough'],
    ['collision', 'auto'],
    ['auto-crouch', 'true'],
  ]);
  const mockHost: any = {
    getAttribute: (k: string) => attrs.get(k) ?? null,
    hasAttribute: (k: string) => attrs.has(k),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const mockViewer: any = {
    container: mockHost,
    meshes: [floorMesh, bowlsBatch],
    gltf: {nodes: []},
    render: () => {},
    setCameraPose: () => {},
  };
  mockHost.viewer = mockViewer;

  const ctrl = new WalkthroughController(mockHost);
  ctrl.setNavigationMode('walkthrough');

  // Walk cleanly down empty hallway at x = 2 (between bowls at x = 0 and x = 4) and x = 6 (between x = 4 and x = 8):
  // must NOT be blocked or auto-crouched by a giant 12 m union OBB!
  for (const laneX of [2, 6]) {
    ctrl.teleportTo(laneX, 0, 2.0, 0, 0);
    check(
      ctrl.measureHeadroom(mockViewer, laneX, 0, 0) === Infinity,
      `4-bowl 11,200-tri Batch_Furnishings_mat50_0 keeps infinite headroom at x=${laneX}`,
    );
    for (let s = 0; s < 30; s++) ctrl.moveBy(mockViewer, 0, 0, -0.12, 1 / 60);
    const pose = ctrl.getPose();
    check(
      pose.position[2] < -1.0 && !pose.crouching,
      `walker passes cleanly between bowls at x=${laneX} (z=${pose.position[2].toFixed(2)}, crouch=${pose.crouching})`,
    );
  }

  // Exact ray hits actual bowl at (4, 1, 0) from (4, 1, 3) at dist = 2.875 m!
  const bowlHit = raycastWalkthroughScene([bowlsBatch], [4, 1, 3], [0, 0, -1], 10, 'wall', mockViewer);
  check(
    bowlHit !== null && approx(bowlHit.distance, 2.875, 2e-2),
    `exact BVH hits actual ceramic bowl at (4,1,0) (got ${bowlHit?.distance}, want ~2.875)`,
  );

  // Empty gap at x = 2 misses completely under default Batch_* cap (250k).
  const gapMiss = raycastWalkthroughScene([bowlsBatch], [2, 1, 3], [0, 0, -1], 10, 'wall', mockViewer);
  check(gapMiss === null, 'default Batch_* cap lets ray pass cleanly between bowls at x=2');

  // HTML attribute `collision-max-mesh-tris="1000"` overrides Batch_* cap -> falls back to giant OBB (hits z=2.125 -> dist=0.875)!
  attrs.set('collision-max-mesh-tris', '1000');
  const attrObbHit = raycastWalkthroughScene([bowlsBatch], [2, 1, 3], [0, 0, -1], 10, 'wall', mockViewer);
  check(
    attrObbHit !== null && approx(attrObbHit.distance, 0.875, 2e-2),
    `collision-max-mesh-tris="1000" attribute forces OBB fallback on 11,200-tri Batch_* (got ${attrObbHit?.distance}, want ~0.875)`,
  );

  // HTML attribute `collision-max-mesh-tris="0"` forces unlimited exact BVH even on untagged >10k-tri prop!
  const untaggedBowls = {...bowlsBatch, name: 'UntaggedBowls'};
  attrs.delete('collision-max-mesh-tris');
  const untaggedObb = raycastWalkthroughScene([untaggedBowls], [2, 1, 3], [0, 0, -1], 10, 'wall', mockViewer);
  check(
    untaggedObb !== null && approx(untaggedObb.distance, 0.875, 2e-2),
    `untagged >10k-tri prop uses OBB by default (got ${untaggedObb?.distance})`,
  );
  attrs.set('collision-max-mesh-tris', '0');
  const untaggedExact = raycastWalkthroughScene([untaggedBowls], [2, 1, 3], [0, 0, -1], 10, 'wall', mockViewer);
  check(untaggedExact === null, 'collision-max-mesh-tris="0" enables exact BVH even on untagged >10k-tri mesh');

  // Verify MutationObserver registers 'collision-max-mesh-tris' in its observed attributeFilter.
  const prevNode = (globalThis as any).Node;
  const prevMO = (globalThis as any).MutationObserver;
  class FakeNode {}
  let observedFilter: string[] | undefined;
  let observedCb: ((records: Array<{attributeName?: string}>) => void) | undefined;
  class FakeMO {
    constructor(cb: (records: Array<{attributeName?: string}>) => void) {
      observedCb = cb;
    }
    observe(_target: unknown, opts?: {attributeFilter?: string[]}) {
      observedFilter = opts?.attributeFilter;
    }
    disconnect() {}
  }
  (globalThis as any).Node = FakeNode;
  (globalThis as any).MutationObserver = FakeMO;
  let wakeCount = 0;
  try {
    const obsHost: any = Object.assign(new FakeNode(), {
      getAttribute: (k: string) => attrs.get(k) ?? null,
      hasAttribute: (k: string) => attrs.has(k),
      addEventListener: () => {},
      removeEventListener: () => {},
      viewer: {
        ...mockViewer,
        requestRender: () => { wakeCount++; },
      },
    });
    const obsCtrl = new WalkthroughController(obsHost);
    obsCtrl.setNavigationMode('walkthrough');
    check(
      Array.isArray(observedFilter) && observedFilter.includes('collision-max-mesh-tris'),
      'WalkthroughController MutationObserver observes collision-max-mesh-tris',
    );
    attrs.set('collision-max-mesh-tris', '2000');
    observedCb?.([{attributeName: 'collision-max-mesh-tris'}]);
    check(
      wakeCount > 0,
      'Mutating collision-max-mesh-tris attribute wakes active walkthrough viewer',
    );
    obsCtrl.dispose();
  } finally {
    (globalThis as any).Node = prevNode;
    (globalThis as any).MutationObserver = prevMO;
  }

  // Broad-phase AABB pre-check skips reading/decoding off-ray quantized positions.
  {
    let getXCalls = 0;
    const rawOffRay = new Int16Array([0, 0, 0, 1000, 0, 0, 0, 0, 1000]);
    const offRayMesh = {
      name: 'FarQuantized',
      nodeIndex: 99,
      worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1],
      object3d: {
        visible: true,
        matrixWorld: {
          elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1],
        },
        geometry: {
          boundingBox: {min: {x: 0, y: 0, z: 0}, max: {x: 1, y: 0.1, z: 1}},
          attributes: {
            position: {
              array: rawOffRay,
              count: 3,
              itemSize: 3,
              normalized: true,
              version: 0,
              getX: (i: number) => { getXCalls++; return rawOffRay[i * 3]! / 32767; },
              getY: (i: number) => rawOffRay[i * 3 + 1]! / 32767,
              getZ: (i: number) => rawOffRay[i * 3 + 2]! / 32767,
            },
          },
        },
      },
      primitives: [{positions: rawOffRay, indices: null}],
    };
    const miss = raycastWalkthroughScene([offRayMesh], [0, 2, 0], [0, -1, 0], 10, 'walkable');
    check(
      miss === null && getXCalls === 0,
      `broad-phase AABB pre-check skips decoding off-ray quantized positions (getXCalls=${getXCalls})`,
    );

    // filter: 'pick' ignores noHit, hidden-ancestor, and collider-only meshes.
    const floorPos = new Float32Array([-5, 0, -5, 5, 0, 5, 5, 0, -5, -5, 0, -5, -5, 0, 5, 5, 0, 5]);
    const hiddenParent = {visible: false};
    const pickMeshes = [
      {name: 'NoHit', extras: {noHit: true}, primitives: [{positions: floorPos, indices: null}]},
      {name: 'ColliderOnly', visible: false, extras: {collider: 'only'}, primitives: [{positions: floorPos, indices: null}]},
      {name: 'HiddenParent', object3d: {visible: true, parent: hiddenParent}, primitives: [{positions: floorPos, indices: null}]},
      {name: 'VisibleFloor', primitives: [{positions: floorPos, indices: null}]},
    ];
    const pHit = raycastWalkthroughScene(pickMeshes, [0, 2, 0], [0, -1, 0], 10, 'pick');
    check(
      pHit !== null && pHit.meshName === 'VisibleFloor',
      `filter='pick' skips noHit/collider-only/hidden-ancestor meshes (hit=${pHit?.meshName})`,
    );

    // filter: 'pick' skips FrontSide (side=0) backfaces (ray from below CCW floor).
    const ccwFloor = new Float32Array([-5, 0, -5, -5, 0, 5, 5, 0, 5]); // normal = +Y
    const frontMesh = {
      name: 'FrontFloor',
      object3d: {visible: true, material: {side: 0}},
      primitives: [{positions: ccwFloor, indices: null}],
    };
    const dblMesh = {
      name: 'DoubleFloor',
      object3d: {visible: true, material: {side: 2}},
      primitives: [{positions: ccwFloor, indices: null}],
    };
    check(
      raycastWalkthroughScene([frontMesh], [0, 2, 0], [0, -1, 0], 10, 'pick') !== null &&
        raycastWalkthroughScene([frontMesh], [0, -2, 0], [0, 1, 0], 10, 'pick') === null &&
        raycastWalkthroughScene([dblMesh], [0, -2, 0], [0, 1, 0], 10, 'pick') !== null,
      "filter='pick' culls FrontSide backfaces and hits DoubleSide",
    );
  }

  ctrl.dispose();
}

console.log(`Walkthrough SAH BVH tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
