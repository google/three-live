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
 * @fileoverview P2b compile-time world-space metric UV projection tests
 * (`userData.xr.material = { uvSpace: 'world-metric', tileSizeMeters }`).
 */

import assert from 'node:assert/strict';
import THREE_AUTHOR, {sceneToCanvas3D, sceneToGLB} from '../src/three-author';
import {getSharedRegistry} from '../src/plugin';
import {installProceduralExtension} from '../src/plugins/procedural';
import {auditSceneForLowering} from '../src/three-convert';
import type {GLBData} from '../src/glb-utils';
import {resolveNodeWorldMatrices} from '../src/math';
import {configureSecurityLimits} from '../src/security-limits';
import {
  collectDynamicUvNodes,
  parseTileSizeMeters,
  projectWorldMetricPrimitive,
  resolveWorldMetricUvSpec,
} from '../src/world-metric-uv';
import {parseMaterialUv, validateXRTraits} from '../src/xr-trait-schema';

// tslint:disable-next-line:no-any Dynamic headless Three.js namespace.
const T = THREE_AUTHOR as any;

function readAccessorF32(data: GLBData, accIdx: number): Float32Array {
  const acc = data.gltf.accessors[accIdx];
  const bv = data.gltf.bufferViews[acc.bufferView];
  const comps =
    acc.type === 'SCALAR'
      ? 1
      : acc.type === 'VEC2'
        ? 2
        : acc.type === 'VEC3'
          ? 3
          : 4;
  assert.equal(acc.componentType, 5126, `expected FLOAT accessor, got ${acc.componentType}`);
  return new Float32Array(
    data.bin,
    (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0),
    acc.count * comps,
  );
}

function readIndices(data: GLBData, accIdx: number): Uint16Array | Uint32Array {
  const acc = data.gltf.accessors[accIdx];
  const bv = data.gltf.bufferViews[acc.bufferView];
  const off = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  if (acc.componentType === 5125) return new Uint32Array(data.bin, off, acc.count);
  assert.equal(acc.componentType, 5123);
  return new Uint16Array(data.bin, off, acc.count);
}

function getNodePrim(data: GLBData, name: string, primIdx = 0) {
  const nodeIdx = data.gltf.nodes.findIndex((n: {name?: string}) => n.name === name);
  assert.ok(nodeIdx >= 0, `missing node ${name}`);
  const node = data.gltf.nodes[nodeIdx];
  const mesh = data.gltf.meshes[node.mesh];
  const prim = mesh.primitives[primIdx];
  assert.ok(prim, `missing primitive ${primIdx} on ${name}`);
  return {nodeIdx, node, mesh, prim};
}

/**
 * Checks that every triangle of a box primitive has exact isotropic metric
 * texel density `(1/tileU, 1/tileV)` (i.e. UV area == world area / (tileU * tileV)
 * AND each axis-aligned edge has exact scaled length in UV space, zero shearing).
 */
function assertExactBoxMetricDensity(
  data: GLBData,
  name: string,
  tileU: number,
  tileV: number,
  primIdx = 0,
  label = name,
): void {
  const {nodeIdx, prim} = getNodePrim(data, name, primIdx);
  const wm = resolveNodeWorldMatrices(data.gltf)[nodeIdx]!;
  const pos = readAccessorF32(data, prim.attributes.POSITION);
  const uv = readAccessorF32(data, prim.attributes.TEXCOORD_0);
  const idx =
    prim.indices !== undefined ? readIndices(data, prim.indices) : null;
  const count = idx ? idx.length : pos.length / 3;
  assert.ok(count > 0 && count % 3 === 0, `${label}: expected non-empty triangles`);

  const worldPt = (vi: number): [number, number, number] => {
    const x = pos[vi * 3]!, y = pos[vi * 3 + 1]!, z = pos[vi * 3 + 2]!;
    return [
      wm[0]! * x + wm[4]! * y + wm[8]! * z + wm[12]!,
      wm[1]! * x + wm[5]! * y + wm[9]! * z + wm[13]!,
      wm[2]! * x + wm[6]! * y + wm[10]! * z + wm[14]!,
    ];
  };

  for (let t = 0; t < count; t += 3) {
    const i0 = idx ? idx[t]! : t;
    const i1 = idx ? idx[t + 1]! : t + 1;
    const i2 = idx ? idx[t + 2]! : t + 2;
    const p0 = worldPt(i0), p1 = worldPt(i1), p2 = worldPt(i2);
    const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
    const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const worldArea2 = Math.hypot(cx, cy, cz);
    assert.ok(worldArea2 > 1e-6, `${label}: degenerate tri ${t / 3}`);

    const u0 = uv[i0 * 2]!, v0 = uv[i0 * 2 + 1]!;
    const u1 = uv[i1 * 2]!, v1 = uv[i1 * 2 + 1]!;
    const u2 = uv[i2 * 2]!, v2 = uv[i2 * 2 + 1]!;
    assert.ok(
      [u0, v0, u1, v1, u2, v2].every(Number.isFinite),
      `${label}: non-finite UV`,
    );
    // Scale UV edges back to meters: must be an exact rigid isometry of the 3D triangle!
    const du1 = (u1 - u0) * tileU, dv1 = (v1 - v0) * tileV;
    const du2 = (u2 - u0) * tileU, dv2 = (v2 - v0) * tileV;
    const uvArea2 = Math.abs(du1 * dv2 - dv1 * du2);
    assert.ok(
      Math.abs(uvArea2 - worldArea2) < 1e-3 * Math.max(1, worldArea2),
      `${label} tri ${t / 3}: uvArea2=${uvArea2} != worldArea2=${worldArea2}`,
    );
    const len1W = Math.hypot(e1x, e1y, e1z);
    const len2W = Math.hypot(e2x, e2y, e2z);
    const len3W = Math.hypot(e2x - e1x, e2y - e1y, e2z - e1z);
    assert.ok(Math.abs(Math.hypot(du1, dv1) - len1W) < 1e-3, `${label}: edge1 shear`);
    assert.ok(Math.abs(Math.hypot(du2, dv2) - len2W) < 1e-3, `${label}: edge2 shear`);
    assert.ok(Math.abs(Math.hypot(du2 - du1, dv2 - dv1) - len3W) < 1e-3, `${label}: edge3 shear`);
  }
}

/** Builds a welded 8-vertex, 12-triangle indexed box with optional extra attributes. */
function makeWeldedBox(
  w: number,
  h: number,
  d: number,
  opts: {withExtras?: boolean; withUv?: boolean} = {},
) {
  const hw = w / 2, hh = h / 2, hd = d / 2;
  const positions = new Float32Array([
    -hw, -hh, -hd, // 0
     hw, -hh, -hd, // 1
     hw,  hh, -hd, // 2
    -hw,  hh, -hd, // 3
    -hw, -hh,  hd, // 4
     hw, -hh,  hd, // 5
     hw,  hh,  hd, // 6
    -hw,  hh,  hd, // 7
  ]);
  const indices = new Uint16Array([
    // +Z (front)
    4, 5, 6, 4, 6, 7,
    // -Z (back)
    1, 0, 3, 1, 3, 2,
    // +X (right)
    5, 1, 2, 5, 2, 6,
    // -X (left)
    0, 4, 7, 0, 7, 3,
    // +Y (top)
    7, 6, 2, 7, 2, 3,
    // -Y (bottom)
    0, 1, 5, 0, 5, 4,
  ]);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(positions, 3));
  geo.setIndex(new T.BufferAttribute(indices, 1));
  if (opts.withUv) {
    const uvs = new Float32Array(16);
    for (let i = 0; i < 8; i++) {
      uvs[i * 2] = i * 0.1;
      uvs[i * 2 + 1] = 1 - i * 0.1;
    }
    geo.setAttribute('uv', new T.BufferAttribute(uvs, 2));
  }
  if (opts.withExtras) {
    const normals = new Float32Array(24);
    const colors = new Float32Array(24);
    const uv1 = new Float32Array(16);
    const tangent = new Float32Array(32);
    for (let i = 0; i < 8; i++) {
      const px = positions[i * 3]!, py = positions[i * 3 + 1]!, pz = positions[i * 3 + 2]!;
      const len = Math.hypot(px, py, pz) || 1;
      normals[i * 3] = px / len;
      normals[i * 3 + 1] = py / len;
      normals[i * 3 + 2] = pz / len;
      colors[i * 3] = (i + 1) / 8;
      colors[i * 3 + 1] = (8 - i) / 8;
      colors[i * 3 + 2] = 0.25;
      uv1[i * 2] = 0.1 + i * 0.05;
      uv1[i * 2 + 1] = 0.9 - i * 0.05;
      tangent[i * 4] = 1;
      tangent[i * 4 + 1] = 0;
      tangent[i * 4 + 2] = 0;
      tangent[i * 4 + 3] = i % 2 === 0 ? 1 : -1;
    }
    geo.setAttribute('normal', new T.BufferAttribute(normals, 3));
    geo.setAttribute('color', new T.BufferAttribute(colors, 3));
    geo.setAttribute('uv1', new T.BufferAttribute(uv1, 2));
    geo.setAttribute('tangent', new T.BufferAttribute(tangent, 4));
  }
  return geo;
}

// 1. 1×1×1 and 4×2×1 boxes + scalar & anisotropic tileSizeMeters
{
  const scene = new T.Scene();
  const mat = new T.MeshStandardMaterial({color: 0xffffff});

  const b1 = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  b1.name = 'Box1x1';
  b1.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(b1);

  const b42 = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  b42.name = 'Box4x2';
  b42.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(b42);

  const bScalar = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  bScalar.name = 'BoxTile2';
  bScalar.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 2}};
  scene.add(bScalar);

  const bAniso = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  bAniso.name = 'BoxAniso';
  bAniso.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: [2, 0.5]}};
  scene.add(bAniso);

  const data = sceneToCanvas3D(scene);
  assertExactBoxMetricDensity(data, 'Box1x1', 1, 1);
  assertExactBoxMetricDensity(data, 'Box4x2', 1, 1);
  assertExactBoxMetricDensity(data, 'BoxTile2', 2, 2);
  assertExactBoxMetricDensity(data, 'BoxAniso', 2, 0.5);

  // Verify Box4x2 keeps 24 vertices (already split per face) and exact UV range.
  const {prim: p42, node: n42} = getNodePrim(data, 'Box4x2');
  assert.equal(data.gltf.accessors[p42.attributes.POSITION].count, 24);
  const uv42 = readAccessorF32(data, p42.attributes.TEXCOORD_0);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < uv42.length; i += 2) {
    minU = Math.min(minU, uv42[i]!);
    maxU = Math.max(maxU, uv42[i]!);
    minV = Math.min(minV, uv42[i + 1]!);
    maxV = Math.max(maxV, uv42[i + 1]!);
  }
  assert.ok(Math.abs(maxU - minU - 4) < 1e-5, `expected u span 4, got ${maxU - minU}`);
  assert.ok(Math.abs(maxV - minV - 2) < 1e-5, `expected v span 2, got ${maxV - minV}`);
  assert.equal(n42.extras?.xr?.material?.uvSpace, 'world-metric');

  // Verify BoxAniso UV range: u in [-1, 1] (span 2), v in [-2, 2] (span 4).
  const {prim: pAn} = getNodePrim(data, 'BoxAniso');
  const uvAn = readAccessorF32(data, pAn.attributes.TEXCOORD_0);
  let aMinU = Infinity, aMaxU = -Infinity, aMinV = Infinity, aMaxV = -Infinity;
  for (let i = 0; i < uvAn.length; i += 2) {
    aMinU = Math.min(aMinU, uvAn[i]!);
    aMaxU = Math.max(aMaxU, uvAn[i]!);
    aMinV = Math.min(aMinV, uvAn[i + 1]!);
    aMaxV = Math.max(aMaxV, uvAn[i + 1]!);
  }
  assert.ok(Math.abs(aMaxU - aMinU - 2) < 1e-5);
  assert.ok(Math.abs(aMaxV - aMinV - 4) < 1e-5);
}

// 2. Welded 8-vertex indexed box -> splits to 24 vertices, synthesizes TEXCOORD_0, preserves all extra attributes
{
  const scene = new T.Scene();
  const geo = makeWeldedBox(4, 2, 1, {withExtras: true, withUv: false});
  const mat = new T.MeshStandardMaterial({color: 0xffffff, vertexColors: true});
  const m = new T.Mesh(geo, mat);
  m.name = 'WeldedBox';
  m.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1]}};
  scene.add(m);

  const data = sceneToCanvas3D(scene);
  const {prim} = getNodePrim(data, 'WeldedBox');
  assert.equal(data.gltf.accessors[prim.attributes.POSITION].count, 24);
  assert.equal(data.gltf.accessors[prim.attributes.TEXCOORD_0].count, 24);
  assert.equal(data.gltf.accessors[prim.attributes.NORMAL].count, 24);
  assert.equal(data.gltf.accessors[prim.attributes.COLOR_0].count, 24);
  assert.equal(data.gltf.accessors[prim.attributes.TEXCOORD_1].count, 24);
  // Stale pre-existing TANGENT is dropped on re-projected world-metric primitives (P1-2).
  assert.equal(prim.attributes.TANGENT, undefined);
  assert.equal(data.gltf.accessors[prim.indices].count, 36);
  assert.equal(data.gltf.accessors[prim.indices].componentType, 5123);
  assertExactBoxMetricDensity(data, 'WeldedBox', 2, 1);

  // Zero dead accessors or bufferViews after seam-splitting compaction (P1-6).
  assert.equal(data.gltf.accessors.length, 6); // POSITION, NORMAL, TEXCOORD_1, COLOR_0, indices, TEXCOORD_0
  assert.equal(data.gltf.bufferViews.length, 6);

  // Verify every split vertex matches its original corner's normal, color, and uv1!
  const origPos = geo.attributes.position.array as Float32Array;
  const origNorm = geo.attributes.normal.array as Float32Array;
  const origCol = geo.attributes.color.array as Float32Array;
  const origUv1 = geo.attributes.uv1.array as Float32Array;
  const outPos = readAccessorF32(data, prim.attributes.POSITION);
  const outNorm = readAccessorF32(data, prim.attributes.NORMAL);
  const outCol = readAccessorF32(data, prim.attributes.COLOR_0);
  const outUv1 = readAccessorF32(data, prim.attributes.TEXCOORD_1);
  for (let i = 0; i < 24; i++) {
    let origIdx = -1;
    for (let j = 0; j < 8; j++) {
      if (
        Math.abs(outPos[i * 3]! - origPos[j * 3]!) < 1e-6 &&
        Math.abs(outPos[i * 3 + 1]! - origPos[j * 3 + 1]!) < 1e-6 &&
        Math.abs(outPos[i * 3 + 2]! - origPos[j * 3 + 2]!) < 1e-6
      ) {
        origIdx = j;
        break;
      }
    }
    assert.ok(origIdx >= 0, `split vertex ${i} position doesn't match any original vertex`);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(outNorm[i * 3 + k]! - origNorm[origIdx * 3 + k]!) < 1e-6);
      assert.ok(Math.abs(outCol[i * 3 + k]! - origCol[origIdx * 3 + k]!) < 1e-6);
    }
    for (let k = 0; k < 2; k++) {
      assert.ok(Math.abs(outUv1[i * 2 + k]! - origUv1[origIdx * 2 + k]!) < 1e-6);
    }
  }
  // Original BufferGeometry was not mutated.
  assert.equal(geo.attributes.position.count, 8);
  assert.equal(geo.attributes.uv, undefined);
}

// 3. Shared BufferGeometry across meshes with different scales/positions + seamless abutting wall seam
{
  const scene = new T.Scene();
  const sharedGeo = new T.BoxGeometry(1, 1, 1);
  const origUvSnap = Float32Array.from(sharedGeo.attributes.uv.array);
  const mat = new T.MeshStandardMaterial({color: 0xcccccc});

  const wallA = new T.Mesh(sharedGeo, mat);
  wallA.name = 'WallA';
  wallA.scale.set(2, 3, 0.2);
  wallA.position.set(0, 1.5, 0); // x in [-1, 1]
  wallA.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 1}};
  scene.add(wallA);

  const wallB = new T.Mesh(sharedGeo, mat);
  wallB.name = 'WallB';
  wallB.scale.set(4, 3, 0.2);
  wallB.position.set(3, 1.5, 0); // x in [1, 5], touches WallA at x = 1!
  wallB.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 1}};
  scene.add(wallB);

  const wallDefault = new T.Mesh(sharedGeo, mat);
  wallDefault.name = 'WallDefault';
  wallDefault.scale.set(5, 5, 5);
  wallDefault.position.set(20, 0, 0);
  scene.add(wallDefault);

  const data = sceneToCanvas3D(scene);
  assertExactBoxMetricDensity(data, 'WallA', 1, 1);
  assertExactBoxMetricDensity(data, 'WallB', 1, 1);

  // Collect +Z front-face UVs at world x = 1 on both WallA and WallB: must match identically!
  const frontSeamUvs = (nm: string, sx: number, tx: number) => {
    const {prim} = getNodePrim(data, nm);
    const pos = readAccessorF32(data, prim.attributes.POSITION);
    const norm = readAccessorF32(data, prim.attributes.NORMAL);
    const uv = readAccessorF32(data, prim.attributes.TEXCOORD_0);
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < pos.length / 3; i++) {
      const wx = pos[i * 3]! * sx + tx;
      if (norm[i * 3 + 2]! > 0.9 && Math.abs(wx - 1) < 1e-4) {
        pts.push([+uv[i * 2]!.toFixed(5), +uv[i * 2 + 1]!.toFixed(5)]);
      }
    }
    return pts.sort((a, b) => a[1] - b[1]);
  };
  assert.deepEqual(frontSeamUvs('WallA', 2, 0), [[1, 0], [1, 3]]);
  assert.deepEqual(frontSeamUvs('WallB', 4, 3), [[1, 0], [1, 3]]);

  // Default mesh keeps original [0, 1] UVs and sharedGeo is unmutated.
  const {prim: pDef} = getNodePrim(data, 'WallDefault');
  assert.deepEqual(readAccessorF32(data, pDef.attributes.TEXCOORD_0), origUvSnap);
  assert.deepEqual(Float32Array.from(sharedGeo.attributes.uv.array), origUvSnap);
}

// 4. Rotated static meshes (90° and 45° + abutting diagonal walls + static parent group)
{
  const scene = new T.Scene();
  const mat = new T.MeshStandardMaterial({color: 0xffffff});

  const rot90 = new T.Mesh(makeWeldedBox(1, 1, 1), mat);
  rot90.name = 'Rot90';
  rot90.scale.set(4, 2, 1);
  rot90.rotation.y = Math.PI / 2;
  rot90.position.set(1, 2, 3);
  rot90.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 1}};
  scene.add(rot90);

  const rot45A = new T.Mesh(makeWeldedBox(4, 2, 1), mat);
  rot45A.name = 'Rot45A';
  rot45A.rotation.y = Math.PI / 4;
  rot45A.position.set(0, 1, 0);
  rot45A.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1]}};
  scene.add(rot45A);

  // Adjacent 45° wall shifted by 4 m along local +X = (cos45, 0, -sin45).
  const c45 = Math.SQRT1_2;
  const rot45B = new T.Mesh(makeWeldedBox(4, 2, 1), mat);
  rot45B.name = 'Rot45B';
  rot45B.rotation.y = Math.PI / 4;
  rot45B.position.set(4 * c45, 1, -4 * c45);
  rot45B.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1]}};
  scene.add(rot45B);

  const rot3D = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  rot3D.name = 'PitchedRoof';
  rot3D.scale.set(6, 0.2, 3);
  rot3D.rotation.z = 0.55;
  rot3D.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 0.5}};
  scene.add(rot3D);

  // Static parent group transform without calling updateMatrixWorld(true).
  const grp = new T.Group();
  grp.position.set(10, 0, 0);
  grp.scale.set(2, 3, 1);
  const child = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  child.name = 'GroupedChild';
  child.userData.xr = {material: {uvSpace: 'world-metric'}};
  grp.add(child);
  scene.add(grp);

  const data = sceneToCanvas3D(scene);
  assertExactBoxMetricDensity(data, 'Rot90', 1, 1);
  assertExactBoxMetricDensity(data, 'Rot45A', 2, 1);
  assertExactBoxMetricDensity(data, 'Rot45B', 2, 1);
  assertExactBoxMetricDensity(data, 'PitchedRoof', 0.5, 0.5);
  assertExactBoxMetricDensity(data, 'GroupedChild', 1, 1);

  // Verify Rot45A & Rot45B share exact UVs along their touching seam (local x = +2 vs -2 on +Z face).
  const diagFrontU = (nm: string, localX: number) => {
    const {prim} = getNodePrim(data, nm);
    const pos = readAccessorF32(data, prim.attributes.POSITION);
    const uv = readAccessorF32(data, prim.attributes.TEXCOORD_0);
    const idx = readIndices(data, prim.indices);
    const set = new Set<string>();
    for (let t = 0; t < idx.length; t += 3) {
      const vs = [idx[t]!, idx[t + 1]!, idx[t + 2]!];
      if (vs.every((v) => Math.abs(pos[v * 3 + 2]! - 0.5) < 1e-4)) {
        for (const v of vs) {
          if (Math.abs(pos[v * 3]! - localX) < 1e-4) {
            set.add(`${uv[v * 2]!.toFixed(4)},${uv[v * 2 + 1]!.toFixed(4)}`);
          }
        }
      }
    }
    return [...set].sort();
  };
  assert.deepEqual(diagFrontU('Rot45A', 2), ['1.0000,0.0000', '1.0000,2.0000']);
  assert.deepEqual(diagFrontU('Rot45B', -2), ['1.0000,0.0000', '1.0000,2.0000']);

  // Verify GroupedChild includes parent world translation x=10 and scale (2,3,1) -> u in [9, 11].
  const {prim: pc} = getNodePrim(data, 'GroupedChild');
  const uvc = readAccessorF32(data, pc.attributes.TEXCOORD_0);
  const posc = readAccessorF32(data, pc.attributes.POSITION);
  const normc = readAccessorF32(data, pc.attributes.NORMAL);
  const frontUs: number[] = [];
  for (let i = 0; i < posc.length / 3; i++) {
    if (normc[i * 3 + 2]! > 0.9) frontUs.push(+uvc[i * 2]!.toFixed(4));
  }
  assert.equal(Math.min(...frontUs), 9);
  assert.equal(Math.max(...frontUs), 11);
}

// 5. InstancedMesh, animated, interactive, descendant-of-animated, skinned, and morph-target -> local scaled space
{
  const scene = new T.Scene();
  const mat = new T.MeshStandardMaterial({color: 0xffffff});

  const inst = new T.InstancedMesh(makeWeldedBox(1, 1, 1), mat, 2);
  inst.name = 'InstBox';
  inst.position.set(100, 50, -30);
  inst.scale.set(3, 2, 1);
  const m0 = new T.Matrix4().makeTranslation(0, 0, 0);
  const m1 = new T.Matrix4().makeTranslation(15, 0, 0);
  inst.setMatrixAt(0, m0);
  inst.setMatrixAt(1, m1);
  inst.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(inst);

  const inter = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  inter.name = 'InteractiveBox';
  inter.position.set(42, 10, -5);
  inter.scale.set(2, 4, 1);
  inter.userData.xr = {interactive: true, material: {uvSpace: 'world-metric'}};
  scene.add(inter);

  const animParent = new T.Group();
  animParent.name = 'AnimParent';
  animParent.position.set(77, 0, 0);
  animParent.scale.set(2, 2, 2);
  const animChild = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  animChild.name = 'AnimChild';
  animChild.position.set(5, 0, 0);
  animChild.userData.xr = {material: {uvSpace: 'world-metric'}};
  animParent.add(animChild);
  scene.add(animParent);

  const animClip = new T.AnimationClip('slide', 1, [
    new T.VectorKeyframeTrack('AnimParent.position', [0, 1], [77, 0, 0, 80, 0, 0]),
  ]);

  // Procedural animateFn() target
  const procAnim = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  procAnim.name = 'ProcAnimBox';
  procAnim.position.set(50, 0, 0);
  procAnim.scale.set(4, 1, 1);
  procAnim.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(procAnim);

  // Cross-node KHR_interactivity target (no interactivity trait on target itself)
  const interTarget = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  interTarget.name = 'InterTarget';
  interTarget.position.set(88, 0, 0);
  interTarget.scale.set(3, 1, 1);
  interTarget.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(interTarget);
  const triggerBtn = new T.Mesh(new T.BoxGeometry(0.2, 0.2, 0.2), mat);
  triggerBtn.name = 'TriggerBtn';
  triggerBtn.userData.interactivity = {
    onSelect: [{action: 'toggleTransform', target: 'InterTarget', translation: [90, 0, 0]}],
  };
  scene.add(triggerBtn);

  // Welded morph-target mesh (verifies morph targets remap with seam splitting + local scaled space)
  const morphGeo = makeWeldedBox(2, 2, 2, {withExtras: true});
  const morphPos = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    morphPos[i * 3] = (morphGeo.attributes.position.array[i * 3]! as number) * 1.5;
    morphPos[i * 3 + 1] = (morphGeo.attributes.position.array[i * 3 + 1]! as number) + 0.5;
    morphPos[i * 3 + 2] = morphGeo.attributes.position.array[i * 3 + 2]! as number;
  }
  morphGeo.morphAttributes.position = [new T.BufferAttribute(morphPos, 3)];
  const morphMesh = new T.Mesh(morphGeo, mat);
  morphMesh.name = 'MorphWelded';
  morphMesh.position.set(30, 0, 0);
  morphMesh.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(morphMesh);

  // Welded SkinnedMesh (verifies JOINTS_0/WEIGHTS_0 remap with seam splitting + local scaled space)
  const skinGeo = makeWeldedBox(2, 2, 2);
  const si = new Uint16Array(32);
  const sw = new Float32Array(32);
  for (let i = 0; i < 8; i++) {
    si[i * 4] = i < 4 ? 0 : 1;
    sw[i * 4] = 1;
  }
  skinGeo.setAttribute('skinIndex', new T.BufferAttribute(si, 4));
  skinGeo.setAttribute('skinWeight', new T.BufferAttribute(sw, 4));
  const bone0 = new T.Bone();
  bone0.name = 'B0';
  const bone1 = new T.Bone();
  bone1.name = 'B1';
  bone0.add(bone1);
  scene.add(bone0);
  const skinned = new T.SkinnedMesh(skinGeo, mat);
  skinned.name = 'SkinnedWelded';
  skinned.position.set(60, 0, 0);
  skinned.bind(new T.Skeleton([bone0, bone1]));
  skinned.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(skinned);

  const data = sceneToCanvas3D(scene, {
    animations: [animClip],
    animateFn: (t: number) => {
      procAnim.position.x = 50 + Math.sin(t);
    },
    duration: 0.5,
    fps: 4,
  });

  // All dynamic meshes must have UVs centered at 0 (translation ignored!) while keeping exact scale.
  const assertCenteredSpan = (nm: string, expU: number, expV: number) => {
    const {prim} = getNodePrim(data, nm);
    const uv = readAccessorF32(data, prim.attributes.TEXCOORD_0);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let i = 0; i < uv.length; i += 2) {
      minU = Math.min(minU, uv[i]!);
      maxU = Math.max(maxU, uv[i]!);
      minV = Math.min(minV, uv[i + 1]!);
      maxV = Math.max(maxV, uv[i + 1]!);
    }
    assert.ok(Math.abs(minU + expU / 2) < 1e-4 && Math.abs(maxU - expU / 2) < 1e-4, `${nm}: u [${minU},${maxU}] != ±${expU / 2}`);
    assert.ok(Math.abs(minV + expV / 2) < 1e-4 && Math.abs(maxV - expV / 2) < 1e-4, `${nm}: v [${minV},${maxV}] != ±${expV / 2}`);
  };
  assertCenteredSpan('InstBox', 3, 2);
  assertCenteredSpan('InteractiveBox', 2, 4);
  assertCenteredSpan('AnimChild', 2, 2);
  assertCenteredSpan('ProcAnimBox', 4, 1);
  assertCenteredSpan('InterTarget', 3, 1);
  assertCenteredSpan('MorphWelded', 2, 2);
  assertCenteredSpan('SkinnedWelded', 2, 2);

  // Morph targets & skin attributes remapped to 24 vertices!
  const {prim: pm} = getNodePrim(data, 'MorphWelded');
  assert.equal(data.gltf.accessors[pm.attributes.POSITION].count, 24);
  assert.equal(data.gltf.accessors[pm.targets[0].POSITION].count, 24);
  const {prim: ps, node: ns} = getNodePrim(data, 'SkinnedWelded');
  assert.equal(data.gltf.accessors[ps.attributes.POSITION].count, 24);
  assert.equal(data.gltf.accessors[ps.attributes.JOINTS_0].count, 24);
  assert.equal(data.gltf.accessors[ps.attributes.WEIGHTS_0].count, 24);
  assert.equal(typeof ns.skin, 'number');
}

// 6. Multi-material mesh (geometry.groups): only world-metric group is re-projected; material.userData.xr preserved
{
  const scene = new T.Scene();
  const geo = makeWeldedBox(4, 2, 1, {withUv: true});
  // Group 0: +Z, +X, +Y faces (18 indices) -> world-metric
  // Group 1: -Z, -X, -Y faces (18 indices) -> default mesh UVs
  geo.clearGroups();
  geo.addGroup(0, 6, 0);   // +Z
  geo.addGroup(12, 6, 0);  // +X
  geo.addGroup(6, 6, 1);   // -Z (mesh)
  const matWm = new T.MeshStandardMaterial({color: 0xffffff});
  matWm.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1]}};
  const matMesh = new T.MeshStandardMaterial({color: 0x888888});
  const m = new T.Mesh(geo, [matWm, matMesh]);
  m.name = 'MultiMat';
  scene.add(m);

  // Also test mesh-level world-metric with per-material opt-out `uvSpace: 'mesh'`.
  const matOptOut = new T.MeshStandardMaterial({color: 0x444444});
  matOptOut.userData = {uvSpace: 'mesh'};
  const matInherit = new T.MeshStandardMaterial({color: 0xeeeeee});
  const m2 = new T.Mesh(geo, [matInherit, matOptOut]);
  m2.name = 'MultiMatOptOut';
  m2.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 1}};
  scene.add(m2);

  const data = sceneToCanvas3D(scene);
  // Group 0 (+Z) and Group 1 (+X) projected with [2, 1].
  assertExactBoxMetricDensity(data, 'MultiMat', 2, 1, 0, 'MultiMat[0]');
  assertExactBoxMetricDensity(data, 'MultiMat', 2, 1, 1, 'MultiMat[1]');
  // Group 2 (-Z) retains original authored 8-vertex UVs.
  const {prim: pOrig} = getNodePrim(data, 'MultiMat', 2);
  assert.equal(data.gltf.accessors[pOrig.attributes.POSITION].count, 8);
  const uvOrig = readAccessorF32(data, pOrig.attributes.TEXCOORD_0);
  assert.ok(Math.abs(uvOrig[2]! - 0.1) < 1e-6 && Math.abs(uvOrig[3]! - 0.9) < 1e-6);
  // Material extras forwarded.
  const {prim: pWm0} = getNodePrim(data, 'MultiMat', 0);
  assert.equal(
    data.gltf.materials[pWm0.material].extras?.xr?.material?.uvSpace,
    'world-metric',
  );

  // Opt-out mesh: prim 0 & 1 world-metric, prim 2 original 8-vertex mesh UVs.
  assertExactBoxMetricDensity(data, 'MultiMatOptOut', 1, 1, 0, 'MultiMatOptOut[0]');
  const {prim: pOut} = getNodePrim(data, 'MultiMatOptOut', 2);
  assert.equal(data.gltf.accessors[pOut.attributes.POSITION].count, 8);
}

// 7. Non-indexed geometry, degenerate triangle, invalid tileSizeMeters, uvSpace:'mesh' no-op, POINTS/LINES skip, quantizeGlb, KHR_texture_transform preserved
{
  const scene = new T.Scene();
  const mat = new T.MeshStandardMaterial({color: 0xffffff});

  // Non-indexed box without initial uv
  const nonIdxGeo = new T.BoxGeometry(3, 2, 1).toNonIndexed();
  nonIdxGeo.deleteAttribute('uv');
  const nonIdx = new T.Mesh(nonIdxGeo, mat);
  nonIdx.name = 'NonIndexed';
  nonIdx.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(nonIdx);

  // Degenerate zero-area triangle with +Y vertex normal fallback
  const degenGeo = new T.BufferGeometry();
  degenGeo.setAttribute(
    'position',
    new T.BufferAttribute(new Float32Array([1, 2, 3, 1, 2, 3, 5, 2, 7]), 3),
  );
  degenGeo.setAttribute(
    'normal',
    new T.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3),
  );
  degenGeo.setIndex(new T.BufferAttribute(new Uint16Array([0, 1, 2]), 1));
  const degen = new T.Mesh(degenGeo, mat);
  degen.name = 'Degenerate';
  degen.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(degen);

  // Invalid tileSizeMeters -> falls back safely to 1 per invalid entry
  const badTile1 = new T.Mesh(new T.BoxGeometry(3, 2, 1), mat);
  badTile1.name = 'BadTileScalar';
  badTile1.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 0}};
  scene.add(badTile1);

  const badTile2 = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  badTile2.name = 'BadTileNeg';
  badTile2.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: -1}};
  scene.add(badTile2);

  const badTile3 = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  badTile3.name = 'BadTilePair';
  badTile3.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: [2, Number.NaN]}};
  scene.add(badTile3);

  // Explicit uvSpace: 'mesh' is a strict no-op (welded 8 verts stay 8 verts)
  const noop = new T.Mesh(makeWeldedBox(4, 2, 1, {withUv: true}), mat);
  noop.name = 'MeshSpaceNoop';
  noop.userData.xr = {material: {uvSpace: 'mesh', tileSizeMeters: 2}};
  scene.add(noop);

  // Points & LineSegments (glTF mode 0 / mode 1) skipped cleanly without synthesizing TEXCOORD_0
  const ptsGeo = new T.BufferGeometry();
  ptsGeo.setAttribute('position', new T.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  const pts = Object.assign(new T.Object3D(), {
    name: 'SkipPoints',
    isPoints: true,
    geometry: ptsGeo,
    material: new T.PointsMaterial({color: 0xff0000}),
  });
  pts.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(pts);

  const line = Object.assign(new T.Object3D(), {
    name: 'SkipLines',
    isLineSegments: true,
    geometry: ptsGeo,
    material: new T.LineBasicMaterial({color: 0x00ff00}),
  });
  line.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(line);

  // Author-baked T.Points also skips world-metric UV rewriting (matches baseline UVs identically).
  const bakedPtsBase = new T.Points(ptsGeo, new T.PointsMaterial({color: 0xff0000}));
  bakedPtsBase.name = 'BakedPtsBase';
  bakedPtsBase.position.set(10, 0, 0);
  scene.add(bakedPtsBase);
  const bakedPtsWm = new T.Points(ptsGeo, new T.PointsMaterial({color: 0xff0000}));
  bakedPtsWm.name = 'BakedPtsWm';
  bakedPtsWm.position.set(10, 0, 0);
  bakedPtsWm.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(bakedPtsWm);

  // Preserves KHR_texture_transform when user explicitly set repeat
  const tex = new T.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
  tex.repeat.set(3, 5);
  const repeatMat = new T.MeshStandardMaterial({map: tex});
  const repeatMesh = new T.Mesh(new T.BoxGeometry(4, 2, 1), repeatMat);
  repeatMesh.name = 'WithRepeat';
  repeatMesh.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: 2}};
  scene.add(repeatMesh);

  // Also ensure procedural preset materializer does NOT emit spurious "unknown preset ''" warning
  const warns: string[] = [];
  const origWarn = console.warn;
  console.warn = (...a: unknown[]) => warns.push(a.map(String).join(' '));
  let data: GLBData;
  try {
    data = sceneToCanvas3D(scene);
  } finally {
    console.warn = origWarn;
  }
  assert.ok(
    !warns.some((w) => w.includes('unknown preset')),
    `unexpected unknown preset warning: ${warns.join('; ')}`,
  );

  const {prim: pNi} = getNodePrim(data, 'NonIndexed');
  assert.equal(pNi.indices, undefined);
  assert.equal(data.gltf.accessors[pNi.attributes.POSITION].count, 36);
  assertExactBoxMetricDensity(data, 'NonIndexed', 1, 1);

  // Degenerate triangle uses +Y fallback -> (x, -z)
  const {prim: pDg} = getNodePrim(data, 'Degenerate');
  const uvDg = readAccessorF32(data, pDg.attributes.TEXCOORD_0);
  assert.ok(Array.from(uvDg).every(Number.isFinite));
  assert.ok(Math.abs(uvDg[0]! - 1) < 1e-5 && Math.abs(uvDg[1]! - -3) < 1e-5);
  assert.ok(Math.abs(uvDg[4]! - 5) < 1e-5 && Math.abs(uvDg[5]! - -7) < 1e-5);

  assertExactBoxMetricDensity(data, 'BadTileScalar', 1, 1);
  assertExactBoxMetricDensity(data, 'BadTileNeg', 1, 1);
  assertExactBoxMetricDensity(data, 'BadTilePair', 2, 1);

  const {prim: pNoop} = getNodePrim(data, 'MeshSpaceNoop');
  assert.equal(data.gltf.accessors[pNoop.attributes.POSITION].count, 8);

  const {prim: pPts} = getNodePrim(data, 'SkipPoints');
  assert.equal(pPts.mode, 0);
  assert.equal(pPts.attributes.TEXCOORD_0, undefined);
  const {prim: pLine} = getNodePrim(data, 'SkipLines');
  assert.equal(pLine.mode, 1);
  assert.equal(pLine.attributes.TEXCOORD_0, undefined);
  const {prim: pBpBase} = getNodePrim(data, 'BakedPtsBase');
  const {prim: pBpWm} = getNodePrim(data, 'BakedPtsWm');
  if (pBpBase.attributes.TEXCOORD_0 !== undefined) {
    assert.deepEqual(
      readAccessorF32(data, pBpWm.attributes.TEXCOORD_0),
      readAccessorF32(data, pBpBase.attributes.TEXCOORD_0),
    );
  }

  // TEXCOORD_0 uses tileSizeMeters=2 AND KHR_texture_transform still carries repeat=[3,5].
  assertExactBoxMetricDensity(data, 'WithRepeat', 2, 2);
  const {prim: pRep} = getNodePrim(data, 'WithRepeat');
  const xf =
    data.gltf.materials[pRep.material].pbrMetallicRoughness.baseColorTexture
      .extensions?.KHR_texture_transform;
  assert.deepEqual(xf?.scale, [3, 5]);

  // Quantized GLB leaves out-of-[0,1] world-metric TEXCOORD_0 as FLOAT (5126).
  const qScene = new T.Scene();
  const qBox = new T.Mesh(makeWeldedBox(4, 2, 1, {withExtras: true}), mat);
  qBox.name = 'QuantBox';
  qBox.userData.xr = {material: {uvSpace: 'world-metric'}};
  qScene.add(qBox);
  const qData = sceneToCanvas3D(qScene, {compress: 'quantize'});
  assertExactBoxMetricDensity(qData, 'QuantBox', 1, 1);
  assert.equal(
    qData.gltf.accessors[getNodePrim(qData, 'QuantBox').prim.attributes.NORMAL].componentType,
    5120,
  );
  // Full GLB packing succeeds with valid glTF magic.
  const glb = sceneToGLB(qScene);
  assert.equal(new DataView(glb.buffer, glb.byteOffset, 4).getUint32(0, true), 0x46546c67);
}

// 8. Seam-splitting past 65,535 vertices upgrades Uint16Array indices -> Uint32Array (5125)
{
  // 22,500 disjoint 2-tri L-hinges (4 welded verts each? Actually 11,500 hinges?
  // Wait: an L-hinge shares 2 edge verts; better: a welded 8-vert box splits 8 -> 24 (3×)!
  // 3,000 welded boxes = 24,000 input verts (fits Uint16!) -> 72,000 split verts (> 65,535 -> Uint32!).
  const boxCount = 3000;
  const basePos = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]);
  const baseIdx = [
    4, 5, 6, 4, 6, 7,
    1, 0, 3, 1, 3, 2,
    5, 1, 2, 5, 2, 6,
    0, 4, 7, 0, 7, 3,
    7, 6, 2, 7, 2, 3,
    0, 1, 5, 0, 5, 4,
  ];
  const positions = new Float32Array(boxCount * 8 * 3);
  const indices = new Uint16Array(boxCount * 36);
  for (let b = 0; b < boxCount; b++) {
    const vOff = b * 8;
    for (let v = 0; v < 8; v++) {
      positions[(vOff + v) * 3] = basePos[v * 3]! + (b % 100) * 2;
      positions[(vOff + v) * 3 + 1] = basePos[v * 3 + 1]! + Math.floor(b / 100) * 2;
      positions[(vOff + v) * 3 + 2] = basePos[v * 3 + 2]!;
    }
    const iOff = b * 36;
    for (let k = 0; k < 36; k++) indices[iOff + k] = vOff + baseIdx[k]!;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(positions, 3));
  geo.setIndex(new T.BufferAttribute(indices, 1));
  const scene = new T.Scene();
  const m = new T.Mesh(geo, new T.MeshStandardMaterial({color: 0xffffff}));
  m.name = 'BigWelded';
  m.userData.xr = {material: {uvSpace: 'world-metric'}};
  scene.add(m);

  const data = sceneToCanvas3D(scene);
  const {prim} = getNodePrim(data, 'BigWelded');
  const posAcc = data.gltf.accessors[prim.attributes.POSITION];
  const idxAcc = data.gltf.accessors[prim.indices];
  assert.equal(posAcc.count, 72000);
  assert.equal(idxAcc.componentType, 5125, 'must upgrade to UNSIGNED_INT (5125) when > 65535 verts');
  assert.equal(idxAcc.count, boxCount * 36);
  const outIdx = readIndices(data, prim.indices);
  assert.ok(outIdx instanceof Uint32Array);
  let maxIdx = 0;
  for (let i = 0; i < outIdx.length; i++) {
    if (outIdx[i]! > maxIdx) maxIdx = outIdx[i]!;
  }
  assert.equal(maxIdx, 71999);
}

// 9. Schema validation (xr-trait-schema.ts)
{
  assert.deepEqual(validateXRTraits({material: {uvSpace: 'mesh'}}, 'N'), []);
  assert.deepEqual(validateXRTraits({material: {uvSpace: 'world-metric'}}, 'N'), []);
  assert.deepEqual(
    validateXRTraits({material: {uvSpace: 'world-metric', tileSizeMeters: 2}}, 'N'),
    [],
  );
  assert.deepEqual(
    validateXRTraits({material: {uvSpace: 'world-metric', tileSizeMeters: [2, 0.5]}}, 'N'),
    [],
  );
  assert.deepEqual(
    validateXRTraits({material: {preset: 'brick', uvSpace: 'world-metric', tileSizeMeters: 1.5}}, 'N'),
    [],
  );

  for (const badSpace of ['triplanar', 'local', 42, true]) {
    const d = validateXRTraits({material: {uvSpace: badSpace}}, 'N');
    assert.ok(
      d.some((x) => x.code === 'TL202' && x.message.includes('uvSpace')),
      `expected TL202 for uvSpace=${JSON.stringify(badSpace)}, got ${JSON.stringify(d)}`,
    );
  }
  for (const badTile of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '2', [], [2], [2, 0], [-1, 1], [1, 2, 3]]) {
    const d = validateXRTraits({material: {uvSpace: 'world-metric', tileSizeMeters: badTile}}, 'N');
    assert.ok(
      d.some((x) => x.code === 'TL202' && x.message.includes('tileSizeMeters')),
      `expected TL202 for tileSizeMeters=${String(badTile)}, got ${JSON.stringify(d)}`,
    );
  }

  assert.equal(parseMaterialUv({preset: 'brick'}), null);
  assert.deepEqual(parseMaterialUv({uvSpace: 'world-metric'}), {
    uvSpace: 'world-metric',
    tileSizeMeters: [1, 1],
  });
  assert.deepEqual(parseMaterialUv({uvSpace: 'world-metric', tileSizeMeters: [2, -5]}), {
    uvSpace: 'world-metric',
    tileSizeMeters: [2, 1],
  });
  assert.deepEqual(parseMaterialUv({uvSpace: 'triplanar', tileSizeMeters: 0.5}), {
    uvSpace: 'mesh',
    tileSizeMeters: [0.5, 0.5],
  });
}

// 10. Audit regressions: Float32 overflow, TANGENT normalization & uv1 itemSize,
//     65535 vs 65536 boundary, mirrored/upside-down/sheared transforms,
//     extended dynamic detection, uniform precedence & non-short-circuit merge,
//     material/geometry TL202, no-split fast path, maxVertices early abort,
//     sub-mm face normal threshold, and procedural memoization key stability.
{
  const I4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  // P0-1: Float32 finiteness on extreme tileSizeMeters (1e-40, 1e40) and huge coord/tile ratio
  assert.deepEqual(parseTileSizeMeters(1e-40), [1, 1]);
  assert.deepEqual(parseTileSizeMeters(1e40), [1, 1]);
  assert.deepEqual(parseTileSizeMeters([2]), [1, 1]); // P1-5: strict length === 2
  assert.deepEqual(parseTileSizeMeters([1, 2, 3]), [1, 1]);
  assert.ok(validateXRTraits({material: {uvSpace: 'world-metric', tileSizeMeters: 1e-40}}, 'N').some((d) => d.code === 'TL202'));
  assert.ok(validateXRTraits({material: {uvSpace: 'world-metric', tileSizeMeters: 1e40}}, 'N').some((d) => d.code === 'TL202'));
  const hugePos = new Float32Array([1e30, 0, 0, 1e30, 1e30, 0, 2e30, 0, 0]);
  const hugeRes = projectWorldMetricPrimitive(hugePos, null, null, 0, 3, I4, false, {tileU: 1e-15, tileV: 1e-15});
  assert.ok(Array.from(hugeRes.uvs).every(Number.isFinite), 'huge coord/tile must clamp overflow to finite 0');
  assert.ok(Array.from(hugeRes.uvs).every((v) => !Object.is(v, -0)), 'no -0 UVs');

  // P0-2 + P2-6 + P1-2: non-WM TANGENT normalized (unit xyz, w in {-1,+1}, zero -> (1,0,0,1)),
  // uv1 with itemSize !== 2 skipped, WM no-split drops TANGENT, caller buffer unmutated.
  const tScene = new T.Scene();
  const tGeo = new T.BoxGeometry(1, 1, 1);
  const vc = tGeo.attributes.position.count;
  const rawTan = new Float32Array(vc * 4);
  for (let i = 0; i < vc; i++) {
    if (i === 0) {
      rawTan[0] = 0; rawTan[1] = 0; rawTan[2] = 0; rawTan[3] = 0;
    } else if (i === 1) {
      rawTan[4] = 3; rawTan[5] = 4; rawTan[6] = 0; rawTan[7] = -5.5;
    } else {
      rawTan[i * 4] = 0; rawTan[i * 4 + 1] = 0; rawTan[i * 4 + 2] = 7; rawTan[i * 4 + 3] = 2.5;
    }
  }
  const rawTanSnap = rawTan.slice();
  tGeo.setAttribute('tangent', new T.BufferAttribute(rawTan, 4));
  tGeo.setAttribute('uv1', new T.BufferAttribute(new Float32Array(vc * 3), 3)); // itemSize 3 -> skip!
  const tMat = new T.MeshStandardMaterial({color: 0xffffff});
  const tMesh = new T.Mesh(tGeo, tMat);
  tMesh.name = 'NonWmTangent';
  tScene.add(tMesh);

  // Mixed multi-material on BoxGeometry with tangent: group 0 WM drops TANGENT, group 1 keeps normalized TANGENT.
  const mGeo = new T.BoxGeometry(1, 1, 1);
  mGeo.setAttribute('tangent', new T.BufferAttribute(rawTan.slice(), 4));
  const mWm = new T.MeshStandardMaterial({color: 0xffffff});
  mWm.userData.xr = {material: {uvSpace: 'world-metric'}};
  const mPlain = new T.MeshStandardMaterial({color: 0x888888});
  const mMesh = new T.Mesh(mGeo, [mWm, mPlain, mPlain, mPlain, mPlain, mPlain]);
  mMesh.name = 'MixedTanBox';
  tScene.add(mMesh);

  // Pure WM BoxGeometry: zero-copy no-split fast path (0 dead accessors, TANGENT omitted).
  const noSplitScene = new T.Scene();
  const nsBox = new T.Mesh(tGeo, tMat);
  nsBox.name = 'NoSplitBox';
  nsBox.userData.xr = {material: {uvSpace: 'world-metric'}};
  noSplitScene.add(nsBox);

  const tData = sceneToCanvas3D(tScene);
  const {prim: tp} = getNodePrim(tData, 'NonWmTangent');
  assert.equal(tp.attributes.TEXCOORD_1, undefined, 'uv1 with itemSize=3 must not export as TEXCOORD_1');
  const outTan = readAccessorF32(tData, tp.attributes.TANGENT);
  assert.deepEqual([outTan[0], outTan[1], outTan[2], outTan[3]], [1, 0, 0, 1]);
  assert.ok(Math.abs(outTan[4]! - 0.6) < 1e-5 && Math.abs(outTan[5]! - 0.8) < 1e-5 && outTan[7] === -1);
  assert.ok(Math.abs(outTan[10]! - 1) < 1e-5 && outTan[11] === 1);
  assert.deepEqual(rawTan, rawTanSnap, 'caller tangent buffer must not be mutated');
  assert.equal(getNodePrim(tData, 'MixedTanBox', 0).prim.attributes.TANGENT, undefined);
  assert.notEqual(getNodePrim(tData, 'MixedTanBox', 1).prim.attributes.TANGENT, undefined);

  const nsData = sceneToCanvas3D(noSplitScene);
  const {prim: nsp} = getNodePrim(nsData, 'NoSplitBox');
  assert.equal(nsp.attributes.TANGENT, undefined);
  assert.equal(nsData.gltf.accessors.length, 4); // POSITION, NORMAL, indices, TEXCOORD_0 (0 dead!)
  assert.equal(nsData.gltf.bufferViews.length, 4);
  // Direct unit check of no-split fast path returning remap === null, indices === null.
  const boxG = new T.BoxGeometry(2, 3, 1);
  const nsRes = projectWorldMetricPrimitive(
    boxG.attributes.position.array as Float32Array,
    boxG.attributes.normal.array as Float32Array,
    boxG.index.array,
    0,
    24,
    I4,
    false,
    {tileU: 1, tileV: 1},
  );
  assert.equal(nsRes.remap, null, 'BoxGeometry must take zero-copy no-split fast path');
  assert.equal(nsRes.indices, null);
  assert.equal(nsRes.vertexCount, 24);

  // Exact Uint16 vs Uint32 boundary: vc = 65535 -> Uint16Array, vc = 65536 -> Uint32Array!
  const makeSplitCount = (targetVerts: number) => {
    // 1 welded quad-hinge = 4 verts -> 6 verts (2 edge verts shared across +Z and +Y = +2),
    // Wait: use 1 welded corner (+Z & +Y sharing v0, plus disjoint +Z triangles) to hit exact target!
    // Base: 4 verts -> (+Z: 0,1,2) and (+Y: 0,3,1) shares 0,1 -> 6 split verts;
    // Actually even simpler: 1 triangle on +Z (3 verts) + 1 triangle on +Y sharing v0 (2 new verts -> 6 split verts),
    // then add (targetVerts - 6) single verts grouped into +Z triangles (reuse v0, v1 on +Z so each extra tri adds 1..2 verts!).
    const origV = targetVerts - 1; // exactly 1 vertex (v0) splits across +Z and +Y -> origV + 1 === targetVerts!
    const pos = new Float32Array(origV * 3);
    // v0=(0,0,0), v1=(1,0,0), v2=(0,1,0) -> +Z; v3=(0,0,-1), v4=(1,0,-1) -> (0,4,3) is +Y (only v0 shared!)
    pos[3] = 1; pos[7] = 1; pos[11] = -1; pos[12] = 1; pos[14] = -1;
    const tris: number[] = [0, 1, 2, 0, 4, 3];
    for (let v = 5; v < origV; v++) {
      pos[v * 3] = 0; pos[v * 3 + 1] = 2 + v * 0.001; pos[v * 3 + 2] = 0;
      tris.push(1, 2, v); // +Z face (all on axis 4, wait (1,0,0)->(0,1,0)->(0,2+,0) has nz < 0 -> swap to (2,1,v) -> nz > 0!)
    }
    // Ensure consistent +Z normal for extra triangles: e1=(1,-1,0), e2=(0,y-1,0) -> cross.z = y-1 > 0!
    for (let t = 6; t < tris.length; t += 3) {
      const a = tris[t]!; tris[t] = tris[t + 1]!; tris[t + 1] = a;
    }
    return projectWorldMetricPrimitive(pos, null, new Uint16Array(tris), 0, origV, I4, false, {tileU: 1, tileV: 1});
  };
  const r65535 = makeSplitCount(65535);
  assert.equal(r65535.vertexCount, 65535);
  assert.ok(r65535.indices instanceof Uint16Array, '65535 verts must stay Uint16Array (max index 65534)');
  const r65536 = makeSplitCount(65536);
  assert.equal(r65536.vertexCount, 65536);
  assert.ok(r65536.indices instanceof Uint32Array, '65536 verts must upgrade to Uint32Array (index 65535)');

  // P1-1: maxVertices early abort throws cleanly in both direct helper and sceneToCanvas3D
  const wBox = makeWeldedBox(1, 1, 1);
  assert.throws(
    () =>
      projectWorldMetricPrimitive(
        wBox.attributes.position.array as Float32Array,
        null,
        wBox.index.array,
        0,
        8,
        I4,
        false,
        {tileU: 1, tileV: 1},
        3,
        16, // welded box needs 24 > 16 -> early abort
      ),
    /maximum allowed vertices/,
  );
  try {
    configureSecurityLimits({maxVertices: 20});
    const limScene = new T.Scene();
    const lm = new T.Mesh(makeWeldedBox(1, 1, 1), tMat);
    lm.userData.xr = {material: {uvSpace: 'world-metric'}};
    limScene.add(lm);
    assert.throws(() => sceneToCanvas3D(limScene), /maximum allowed vertices/);
  } finally {
    configureSecurityLimits({});
  }

  // P1-8: Mirrored scale (unrotated & 45°-rotated), vertically mirrored/upside-down rotated, and sheared parent+child
  const mScene = new T.Scene();
  const baseWall = new T.Mesh(new T.BoxGeometry(1, 1, 1), tMat);
  baseWall.name = 'UnmirroredWall';
  baseWall.scale.set(2, 2, 0.2);
  baseWall.position.set(0, 1, 0); // x in [-1, 1]
  baseWall.userData.xr = {material: {uvSpace: 'world-metric'}};
  mScene.add(baseWall);

  const mirrorWall = new T.Mesh(new T.BoxGeometry(1, 1, 1), tMat);
  mirrorWall.name = 'MirroredWall';
  mirrorWall.scale.set(-2, 2, 0.2);
  mirrorWall.position.set(2, 1, 0); // x in [1, 3], mirrored X!
  mirrorWall.userData.xr = {material: {uvSpace: 'world-metric'}};
  mScene.add(mirrorWall);

  const flipY45 = new T.Mesh(new T.BoxGeometry(4, 2, 1), tMat);
  flipY45.name = 'FlipY45';
  flipY45.scale.set(1, -1, 1);
  flipY45.rotation.y = Math.PI / 4;
  flipY45.position.set(0, 3, 0);
  flipY45.userData.xr = {material: {uvSpace: 'world-metric'}};
  mScene.add(flipY45);

  const upsideDown45 = new T.Mesh(new T.BoxGeometry(4, 2, 1), tMat);
  upsideDown45.name = 'UpsideDown45';
  upsideDown45.rotation.set(0, Math.PI / 4, Math.PI);
  upsideDown45.position.set(0, 3, 0);
  upsideDown45.userData.xr = {material: {uvSpace: 'world-metric'}};
  mScene.add(upsideDown45);

  const shearParent = new T.Group();
  shearParent.scale.set(3, 1, 1);
  const shearChild = new T.Mesh(makeWeldedBox(1, 1, 1), tMat);
  shearChild.name = 'ShearedChild';
  shearChild.rotation.y = Math.PI / 4;
  shearChild.userData.xr = {material: {uvSpace: 'world-metric'}};
  shearParent.add(shearChild);
  mScene.add(shearParent);

  const mData = sceneToCanvas3D(mScene);
  assertExactBoxMetricDensity(mData, 'MirroredWall', 1, 1);
  assertExactBoxMetricDensity(mData, 'FlipY45', 1, 1);
  assertExactBoxMetricDensity(mData, 'UpsideDown45', 1, 1);
  // Check MirroredWall +Z front face aligns seamlessly with UnmirroredWall at world x=1 (same +u sign!).
  const getFrontUvsAtX = (nm: string, sx: number, tx: number) => {
    const {prim} = getNodePrim(mData, nm);
    const p = readAccessorF32(mData, prim.attributes.POSITION);
    const nr = readAccessorF32(mData, prim.attributes.NORMAL);
    const u = readAccessorF32(mData, prim.attributes.TEXCOORD_0);
    const out: Array<[number, number]> = [];
    for (let i = 0; i < p.length / 3; i++) {
      if (nr[i * 3 + 2]! > 0.9 && Math.abs(p[i * 3]! * sx + tx - 1) < 1e-4) {
        out.push([+u[i * 2]!.toFixed(4), +u[i * 2 + 1]!.toFixed(4)]);
      }
    }
    return out.sort((a, b) => a[1] - b[1]);
  };
  assert.deepEqual(getFrontUvsAtX('MirroredWall', -2, 2), getFrontUvsAtX('UnmirroredWall', 2, 0));
  // Check FlipY45 and UpsideDown45 keep v increasing with world +Y (upright!).
  for (const nm of ['FlipY45', 'UpsideDown45']) {
    const {nodeIdx, prim} = getNodePrim(mData, nm);
    const wm = resolveNodeWorldMatrices(mData.gltf)[nodeIdx]!;
    const p = readAccessorF32(mData, prim.attributes.POSITION);
    const nr = readAccessorF32(mData, prim.attributes.NORMAL);
    const u = readAccessorF32(mData, prim.attributes.TEXCOORD_0);
    for (let i = 0; i < p.length / 3; i++) {
      if (Math.abs(nr[i * 3 + 2]!) > 0.9) {
        const wy = wm[1]! * p[i * 3]! + wm[5]! * p[i * 3 + 1]! + wm[9]! * p[i * 3 + 2]! + wm[13]!;
        assert.ok(Math.abs(u[i * 2 + 1]! - wy) < 1e-4, `${nm}: v=${u[i * 2 + 1]} must equal worldY=${wy}`);
      }
    }
  }
  // ShearedChild produces finite UVs cleanly.
  const shUv = readAccessorF32(mData, getNodePrim(mData, 'ShearedChild').prim.attributes.TEXCOORD_0);
  assert.ok(shUv.length > 0 && Array.from(shUv).every(Number.isFinite));

  // P1-3: rigidBody, enabled:false, snapTo/exploded/animate, geometry.userData.xr, skins joints,
  // wired templated KHR_interactivity pointer, and non-topological parent > i!
  const dynFlags = collectDynamicUvNodes(
    [
      {parent: 2},                                           // 0: child listed BEFORE dynamic parent 2!
      {extras: {xr: {rigidBody: {type: 'static'}}}},         // 1: static rigidBody -> stays static
      {extras: {xr: {rigidBody: {type: 'dynamic'}}}},        // 2: dynamic rigidBody
      {extras: {xr: {physics: {type: 'dynamic', enabled: false}}}}, // 3: disabled -> static
      {extras: {xr: {snapTo: true}}},                        // 4: snapTo -> dynamic
      {},                                                    // 5: geometry.userData.xr.animate -> dynamic
      {},                                                    // 6: skin joint -> dynamic
      {children: []},                                        // 7: plain static
    ],
    [{}, {}, {}, {}, {}, {geometry: {userData: {xr: {animate: true}}}}, {}, {}],
    undefined,
    undefined,
    undefined,
    [{joints: [6], skeleton: 6}],
  );
  assert.deepEqual(Array.from(dynFlags), [1, 0, 1, 0, 1, 1, 1, 0]);
  // Wired template pointer conservatively marks all nodes dynamic.
  const wiredDyn = collectDynamicUvNodes(
    [{}, {}],
    [{}, {}],
    undefined,
    {
      graphs: [{
        declarations: [{op: 'pointer/set'}],
        nodes: [{declaration: 0, configuration: {pointer: '/nodes/{id}/translation'}, values: {id: {node: 0, socket: 'out'}}}],
      }],
    },
  );
  assert.deepEqual(Array.from(wiredDyn), [1, 1]);

  // P1-7 + P2-8: uniform precedence (material opts out on single-mat mesh too) & non-short-circuit merge
  const optOutMat = {userData: {xr: {material: {uvSpace: 'mesh'}}}};
  const wmNode = {userData: {xr: {material: {uvSpace: 'world-metric', tileSizeMeters: 4}}}};
  assert.equal(resolveWorldMetricUvSpec(wmNode, null, optOutMat), null);
  const splitMat = {
    userData: {
      tileSizeMeters: [3, 0.5],
      xr: {material: {uvSpace: 'world-metric'}},
    },
  };
  assert.deepEqual(resolveWorldMetricUvSpec(null, null, splitMat), {tileU: 3, tileV: 0.5});

  // P1-5: validate material.userData.xr.material, material.userData, and geometry.userData.xr.material
  const diagScene = new T.Scene();
  const badGeo = new T.BoxGeometry(1, 1, 1);
  badGeo.userData = {xr: {material: {uvSpace: 'triplanar'}}};
  const badMat = new T.MeshStandardMaterial();
  badMat.userData = {tileSizeMeters: -3};
  const badNode = new T.Mesh(badGeo, badMat);
  badNode.name = 'BadMatGeo';
  diagScene.add(badNode);
  const aDiags = auditSceneForLowering(diagScene);
  assert.ok(aDiags.some((d) => d.code === 'TL202' && d.message.includes('uvSpace')));
  assert.ok(aDiags.some((d) => d.code === 'TL202' && d.message.includes('tileSizeMeters')));

  // P2: sub-mm triangle (0.0002 m, |fn|^2 ~ 1.6e-15 > 1e-30) uses true +Y face normal, not +Z fallback
  // e1 = (s, 0, 0), e2 = (0, 0, -s) => e1 x e2 = (0, +s^2, 0) (+Y => u=x, v=-z).
  const tinyPos = new Float32Array([0, 0, 0, 0.0002, 0, 0, 0, 0, -0.0002]);
  const tinyRes = projectWorldMetricPrimitive(tinyPos, null, null, 0, 3, I4, false, {tileU: 1, tileV: 1});
  assert.ok(Math.abs(tinyRes.uvs[5]! - 0.0002) < 1e-7, 'sub-mm +Y triangle must project (x, -z)');

  // P2: procedural preset memoization ignores uvSpace/tileSizeMeters (no unnecessary material clone!)
  installProceduralExtension(T, getSharedRegistry());
  const pScene = new T.Scene();
  const sharedPMat = new T.MeshStandardMaterial({color: 0xffffff});
  const pm1 = new T.Mesh(new T.BoxGeometry(1, 1, 1), sharedPMat);
  pm1.userData.xr = {material: {preset: 'brick', size: 16, uvSpace: 'world-metric', tileSizeMeters: 1}};
  const pm2 = new T.Mesh(new T.BoxGeometry(2, 2, 1), sharedPMat);
  pm2.userData.xr = {material: {preset: 'brick', size: 16, uvSpace: 'world-metric', tileSizeMeters: 2}};
  pScene.add(pm1, pm2);
  const pData = sceneToCanvas3D(pScene);
  assert.ok(pm1.material._presetKey, 'procedural preset materializer must run');
  assert.equal(pm1.material, pm2.material, 'shared material must not be cloned for differing tileSizeMeters');
  assert.equal(pData.gltf.materials.length, 1, 'identical presets with different tileSizeMeters must share one material');
}

// 11. M1: uvOffsetMeters, uvRotationDeg (zero-shear metric translate -> rotate -> tile divide),
//     ProceduralTexture propagation, and TL202 validation for M1/M2 material fields
{
  const scene = new T.Scene();
  const mat = new T.MeshStandardMaterial({color: 0xffffff});

  const base = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  base.name = 'M1Base';
  base.userData.xr = {material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1]}};
  scene.add(base);

  const shift = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  shift.name = 'M1Shift';
  shift.userData.xr = {
    material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvOffsetMeters: [1.0, -0.5]},
  };
  scene.add(shift);

  const scalarShift = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  scalarShift.name = 'M1ScalarShift';
  scalarShift.userData.xr = {
    material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvOffsetMeters: 0.5},
  };
  scene.add(scalarShift);

  const rot90 = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  rot90.name = 'M1Rot90';
  rot90.userData.xr = {
    material: {uvSpace: 'world-metric', tileSizeMeters: [2, 1], uvRotationDeg: 90},
  };
  scene.add(rot90);

  const rot45 = new T.Mesh(new T.BoxGeometry(4, 2, 1), mat);
  rot45.name = 'M1Rot45';
  rot45.userData.xr = {
    material: {
      uvSpace: 'world-metric',
      tileSizeMeters: [2, 1],
      uvOffsetMeters: [0.5, 0.25],
      uvRotationDeg: 45,
    },
  };
  scene.add(rot45);

  // Propagate uvSpace / tileSizeMeters / uvOffsetMeters / uvRotationDeg directly from ProceduralTexture
  const ptMaps = T.ProceduralTexture.stackedTile({
    size: 16,
    uvSpace: 'world-metric',
    tileSizeMeters: [2, 1],
    uvOffsetMeters: [0.5, -0.25],
    uvRotationDeg: -90,
  });
  const ptMat = new T.MeshStandardMaterial(ptMaps);
  const ptMesh = new T.Mesh(new T.BoxGeometry(4, 2, 1), ptMat);
  ptMesh.name = 'M1ProcProp';
  scene.add(ptMesh);

  const data = sceneToCanvas3D(scene);
  assertExactBoxMetricDensity(data, 'M1Base', 2, 1);
  assertExactBoxMetricDensity(data, 'M1Shift', 2, 1);
  assertExactBoxMetricDensity(data, 'M1ScalarShift', 2, 1);
  assertExactBoxMetricDensity(data, 'M1Rot90', 2, 1);
  assertExactBoxMetricDensity(data, 'M1Rot45', 2, 1);
  assertExactBoxMetricDensity(data, 'M1ProcProp', 2, 1);

  const baseUv = readAccessorF32(data, getNodePrim(data, 'M1Base').prim.attributes.TEXCOORD_0);
  const shiftUv = readAccessorF32(data, getNodePrim(data, 'M1Shift').prim.attributes.TEXCOORD_0);
  const scalarUv = readAccessorF32(data, getNodePrim(data, 'M1ScalarShift').prim.attributes.TEXCOORD_0);
  const rot90Uv = readAccessorF32(data, getNodePrim(data, 'M1Rot90').prim.attributes.TEXCOORD_0);
  for (let i = 0; i < baseUv.length; i += 2) {
    assert.ok(Math.abs(shiftUv[i]! - baseUv[i]! - 0.5) < 1e-5, 'offsetU=1m / tileU=2m => +0.5');
    assert.ok(Math.abs(shiftUv[i + 1]! - baseUv[i + 1]! + 0.5) < 1e-5, 'offsetV=-0.5m / tileV=1m => -0.5');
    assert.ok(Math.abs(scalarUv[i]! - baseUv[i]! - 0.25) < 1e-5, 'scalar offset 0.5m / tileU=2m => +0.25');
    assert.ok(Math.abs(scalarUv[i + 1]! - baseUv[i + 1]! - 0.5) < 1e-5, 'scalar offset 0.5m / tileV=1m => +0.5');
    // 90 deg CCW in meters before dividing by [2, 1]: (u_m, v_m) -> (-v_m, u_m)
    assert.ok(Math.abs(rot90Uv[i]! - -baseUv[i + 1]! / 2) < 1e-5, 'rot90 u_m -> -v_m / 2');
    assert.ok(Math.abs(rot90Uv[i + 1]! - baseUv[i]! * 2) < 1e-5, 'rot90 v_m -> u_m / 1');
  }

  // Precedence merge preserves offset/rotation from node when material overrides tileSizeMeters
  const merged = resolveWorldMetricUvSpec(
    {userData: {xr: {material: {uvSpace: 'world-metric', uvOffsetMeters: [0.5, 0.25], uvRotationDeg: 30}}}},
    null,
    {userData: {xr: {material: {tileSizeMeters: [2, 1]}}}},
  );
  assert.deepEqual(merged, {tileU: 2, tileV: 1, offsetU: 0.5, offsetV: 0.25, rotationDeg: 30});

  // TL202 validation on invalid uvOffsetMeters, uvRotationDeg, and M2 procedural knobs
  const badDiags = validateXRTraits(
    {
      material: {
        uvSpace: 'world-metric',
        uvOffsetMeters: [0.5],
        uvRotationDeg: Number.NaN,
        grain: 'curly',
        weave: 'basket',
        waviness: 1.5,
        groutWidth: 0,
        bevel: -0.2,
        variation: 2,
      },
    },
    'BadM1M2',
  );
  for (const field of ['uvOffsetMeters', 'uvRotationDeg', 'grain', 'weave', 'waviness', 'groutWidth', 'bevel', 'variation']) {
    assert.ok(
      badDiags.some((d) => d.code === 'TL202' && d.message.includes(field)),
      `expected TL202 for invalid ${field}`,
    );
  }
  const cleanDiags = validateXRTraits(
    {
      material: {
        uvSpace: 'world-metric',
        tileSizeMeters: [2, 1],
        uvOffsetMeters: [0.5, -0.25],
        uvRotationDeg: 45,
        grain: 'straight',
        weave: 'linen',
        waviness: 0.15,
        groutWidth: 0.03,
        bevel: 0.7,
        variation: 0.4,
      },
    },
    'GoodM1M2',
  );
  assert.equal(cleanDiags.filter((d) => d.code === 'TL202').length, 0);

  // M2 knobs on material.userData.xr.material (without node.userData.xr.material) also emit TL202
  const matOnlyScene = new T.Scene();
  const badKnobMat = new T.MeshStandardMaterial();
  badKnobMat.userData = {
    xr: {
      material: {
        grain: 'curly',
        weave: 'basket',
        waviness: 1.5,
        groutWidth: 0,
        bevel: -0.1,
        variation: 2,
      },
    },
  };
  const matOnlyMesh = new T.Mesh(new T.BoxGeometry(1, 1, 1), badKnobMat);
  matOnlyMesh.name = 'BadMatKnobs';
  matOnlyScene.add(matOnlyMesh);
  const matDiags = auditSceneForLowering(matOnlyScene);
  for (const field of ['grain', 'weave', 'waviness', 'groutWidth', 'bevel', 'variation']) {
    assert.ok(
      matDiags.some((d) => d.code === 'TL202' && d.message.includes(field)),
      `expected TL202 on material.userData.xr.material for invalid ${field}`,
    );
  }
}

console.log('PASS world_metric_uv_test (all 11 suites passed)');
