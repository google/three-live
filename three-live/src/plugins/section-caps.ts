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
 * `section-cap="solid"` renderer add-on (`three-live-studio`,
 * `xr-live-spatial`, and the full bundles). Builds flat poché caps for every
 * eligible closed mesh cut by the active section plane, uploads them once, and
 * hands `ThreeView` an unclipped world-space mesh to draw after the scene. The
 * core viewer only calls the `sectionCapRenderer` registry hook, so viewer
 * bundles without this add-on carry none of the slicing code.
 */

import {mat4Create} from '../math';
import {getSharedRegistry, type ThreeLivePlugin} from '../plugin';
import {entryMeshes} from '../renderer-adapter';
import {buildSectionCaps, type SectionCapSource} from '../section-cap';
import {installSectionPlane, resolveSectionCapColor, resolveSectionCapMode} from '../section-plane';

// tslint:disable:no-any Viewer internals (GL objects, glTF JSON, mesh records).

/** Default fill when `section-cap-color` is unset (`#6b7280`). */
export const DEFAULT_SECTION_CAP_COLOR: readonly [number, number, number] = [
  0x6b / 255,
  0x72 / 255,
  0x80 / 255,
];

const ids = new WeakMap<object, number>();
let nextId = 1;
function idOf(o: object): number {
  let id = ids.get(o);
  if (id === undefined) {
    id = nextId++;
    ids.set(o, id);
  }
  return id;
}

/** Whether any material of a `THREE.Mesh` is see-through. */
function isTransparent(obj: any): boolean {
  const mat = obj?.material;
  return (Array.isArray(mat) ? mat : mat ? [mat] : []).some(
    (m: any) =>
      Boolean(m?.transparent) ||
      (typeof m?.transmission === 'number' && m.transmission > 0) ||
      (typeof m?.opacity === 'number' && m.opacity < 0.99),
  );
}

/**
 * Whether a viewer mesh gets a cap: visible, static, opaque scene meshes only
 * (including hardware-instanced meshes). Plugin / gizmo meshes, skinned and
 * morphed meshes, `boundsIgnore` context meshes, and `sectionCap: false`
 * opt-outs are skipped.
 */
export function isSectionCapEligible(mesh: any, gltf: any): boolean {
  const xr = mesh?.extras?.xr ?? mesh?.userData?.xr;
  const obj = mesh?.object3d;
  const parts = entryMeshes(mesh);
  return !(
    !mesh ||
    mesh.visible === false ||
    obj?.visible === false ||
    mesh.isPluginMesh ||
    String(mesh.name ?? '').startsWith('__') ||
    mesh.boundsIgnore ||
    mesh.extras?.boundsIgnore === true ||
    mesh.userData?.boundsIgnore === true ||
    xr?.boundsIgnore === true ||
    mesh.extras?.sectionCap === false ||
    mesh.userData?.sectionCap === false ||
    xr?.sectionCap === false ||
    parts.some(
      (o) =>
        o.isSkinnedMesh ||
        (Array.isArray(o.morphTargetInfluences) && o.morphTargetInfluences.length > 0),
    ) ||
    (parts.length > 0 && parts.every(isTransparent)) ||
    gltf?.nodes?.[mesh.nodeIndex]?.skin !== undefined ||
    !Array.isArray(mesh.primitives) ||
    mesh.primitives.some(
      (p: any) =>
        !p?.positions ||
        p.primitiveDef?.targets?.length ||
        p.alphaMode === 'BLEND' ||
        p.isTransmissive,
    )
  );
}

interface CapCache {
  sig: number;
  mesh: any | null;
}
const caches = new WeakMap<object, CapCache>();

function release(viewer: any): void {
  const old = caches.get(viewer)?.mesh;
  caches.delete(viewer);
  const obj = old?.object3d;
  if (!obj) return;
  obj.parent?.remove?.(obj);
  obj.geometry?.dispose?.();
  obj.material?.dispose?.();
}

/** The cached cap mesh of `viewer` (for tests and debugging), or `null`. */
export function getSectionCapMesh(viewer: unknown): any | null {
  return (viewer && caches.get(viewer as object)?.mesh) ?? null;
}

/** Local AABB per positions array (cut early-out without copying). */
const boxes = new WeakMap<object, number[]>();
function boxOf(p: ArrayLike<number> & object): number[] {
  let b = boxes.get(p);
  if (!b) {
    b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 2 < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (p[i + k] < b[k]) b[k] = p[i + k];
        if (p[i + k] > b[k + 3]) b[k + 3] = p[i + k];
      }
    }
    boxes.set(p, b);
  }
  return b;
}

/** Whether the plane (in root space) passes through a transformed local AABB. */
function planeCutsBox(b: readonly number[], m: ArrayLike<number>, n: number[], c: number): boolean {
  let neg = false;
  let pos = false;
  for (let corner = 0; corner < 8; corner++) {
    const x = b[corner & 1 ? 3 : 0];
    const y = b[corner & 2 ? 4 : 1];
    const z = b[corner & 4 ? 5 : 2];
    const d =
      n[0] * (m[0] * x + m[4] * y + m[8] * z + m[12]) +
      n[1] * (m[1] * x + m[5] * y + m[9] * z + m[13]) +
      n[2] * (m[2] * x + m[6] * y + m[10] * z + m[14]) -
      c;
    if (d < 0) neg = true;
    else pos = true;
    if (neg && pos) return true;
  }
  return false;
}

/** Whether the plane (in root space) passes through the mesh's bounds. */
function planeCutsMesh(mesh: any, m: ArrayLike<number>, n: number[], c: number): boolean {
  for (const prim of mesh.primitives) {
    if (planeCutsBox(boxOf(prim.positions), m, n, c)) return true;
  }
  return false;
}

function mulMat4Off(a: ArrayLike<number>, b: ArrayLike<number>, o: number, out: Float32Array): void {
  for (let c = 0; c < 4; c++) {
    const k = o + c * 4;
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[k] + a[4 + r] * b[k + 1] + a[8 + r] * b[k + 2] + a[12 + r] * b[k + 3];
    }
  }
}

/** Returns instance matrix buffer & count for an InstancedMesh, or `null`. */
function getMeshInstances(
  mesh: any,
): {array: ArrayLike<number>; count: number; version: number | undefined} | null {
  const obj = entryMeshes(mesh)[0];
  const im = obj?.isInstancedMesh ? obj.instanceMatrix : null;
  const arr: ArrayLike<number> | undefined = im?.array ?? mesh?.instanceMatrices;
  if (!arr || arr.length < 16) return null;
  const max = (arr.length / 16) | 0;
  const rawCount = im?.array ? obj.count : mesh.instanceCount;
  const count = Math.max(0, Math.min(max, typeof rawCount === 'number' ? rawCount : max));
  return count > 0
    ? {array: arr, count, version: typeof im?.version === 'number' ? im.version : undefined}
    : null;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/**
 * Returns the cap mesh for `viewer` cut by `plane`. Caps are built in model
 * root space (the plane is moved into it) and drawn with `modelRootMatrix`,
 * so turntable rotation, AR placement, and `section-plane` attributes (which
 * are authored in model space) keep hitting the cache. Only meshes whose
 * bounds the plane crosses are sliced. Passing a `null` plane releases the
 * cached GPU buffers.
 */
export function renderSectionCaps(
  viewer: any,
  plane: {normal: readonly number[]; constant: number; enabled?: boolean} | null,
  color?: readonly number[] | null,
  isHidden?: (mesh: any) => boolean,
  threeNs?: any,
): any | null {
  if (color === undefined) {
    if (resolveSectionCapMode(viewer) !== 'solid') plane = null;
    else color = resolveSectionCapColor(viewer);
  }
  if (!plane || plane.enabled === false) {
    release(viewer);
    return null;
  }
  const rgb = color ?? DEFAULT_SECTION_CAP_COLOR;
  const r: ArrayLike<number> = viewer.modelRootMatrix ?? mat4Create();
  // World plane n.p = c with p = A q + t  =>  (A^T n).q = c - n.t.
  const wn = plane.normal;
  const n = [
    r[0] * wn[0] + r[1] * wn[1] + r[2] * wn[2],
    r[4] * wn[0] + r[5] * wn[1] + r[6] * wn[2],
    r[8] * wn[0] + r[9] * wn[1] + r[10] * wn[2],
  ];
  const c = plane.constant - (wn[0] * r[12] + wn[1] * r[13] + wn[2] * r[14]);
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    h = Math.imul(h ^ (Math.round(v * 1e5) | 0), 16777619);
  };
  n.forEach(mix);
  mix(c);
  rgb.forEach(mix);
  const eligible: Array<{mesh: any; matrices: Float32Array[] | null}> = [];
  const tmpMat = new Float32Array(16);
  for (const mesh of viewer.meshes ?? []) {
    if (!isSectionCapEligible(mesh, viewer.gltf)) continue;
    if (isHidden?.(mesh)) continue;
    const inst = getMeshInstances(mesh);
    if (inst) {
      const cutMats: Float32Array[] = [];
      for (let k = 0; k < inst.count; k++) {
        mulMat4Off(mesh.transform, inst.array, k * 16, tmpMat);
        if (planeCutsMesh(mesh, tmpMat, n, c)) {
          cutMats.push(tmpMat.slice());
        }
      }
      if (cutMats.length === 0) continue;
      eligible.push({mesh, matrices: cutMats});
      mix(idOf(mesh));
      for (let k = 0; k < 16; k++) mix(mesh.transform[k]);
      mix(inst.count);
      if (inst.version !== undefined) {
        mix(inst.version);
      } else {
        for (const cm of cutMats) {
          for (let k = 0; k < 16; k++) mix(cm[k]);
        }
      }
      for (const p of mesh.primitives) mix(idOf(p.positions));
    } else {
      if (!planeCutsMesh(mesh, mesh.transform, n, c)) continue;
      eligible.push({mesh, matrices: null});
      mix(idOf(mesh));
      for (let k = 0; k < 16; k++) mix(mesh.transform[k]);
      for (const p of mesh.primitives) mix(idOf(p.positions));
    }
  }
  mix(eligible.length);
  const syncMatrix = (m: any) => {
    const obj = m?.object3d;
    if (!obj) return;
    obj.matrix.fromArray(r);
    obj.matrixWorld.copy(obj.matrix);
    obj.matrixWorldNeedsUpdate = false;
  };
  const cached = caches.get(viewer);
  if (cached?.sig === h) {
    syncMatrix(cached.mesh);
    return cached.mesh;
  }
  release(viewer);

  const sources: SectionCapSource[] = [];
  for (const {mesh, matrices} of eligible) {
    // One geometry buffer per mesh, so loops may span primitives (multi-material)
    // and instanced meshes reuse the same positions/indices across cut instances.
    // Glass parts of a mixed mesh stay open.
    const parts = entryMeshes(mesh);
    const prims = mesh.primitives.filter((_: any, i: number) => !isTransparent(parts[i]));
    let vCount = 0;
    let iCount = 0;
    for (const p of prims) {
      vCount += p.positions.length / 3;
      iCount += p.indices ? p.indices.length : p.positions.length / 3;
    }
    const positions = new Float32Array(vCount * 3);
    const indices = new Uint32Array(iCount);
    let vo = 0;
    let io = 0;
    for (const p of prims) {
      const len = p.positions.length / 3;
      positions.set(p.positions, vo * 3);
      for (let i = 0; i < (p.indices ? p.indices.length : len); i++) {
        indices[io++] = (p.indices ? p.indices[i] : i) + vo;
      }
      vo += len;
    }
    if (matrices) {
      for (const mat of matrices) {
        sources.push({positions, indices, matrix: mat});
      }
    } else {
      sources.push({positions, indices, matrix: mesh.transform});
    }
  }
  const caps = buildSectionCaps(sources, {normal: n, constant: c});
  let mesh: any = null;
  if (caps.indices.length > 0 && threeNs && viewer.scene) {
    const bc = [srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2]), 1];
    const geo = new threeNs.BufferGeometry();
    geo.setAttribute('position', new threeNs.BufferAttribute(caps.positions, 3));
    geo.setAttribute('normal', new threeNs.BufferAttribute(caps.normals, 3));
    geo.setIndex(new threeNs.BufferAttribute(caps.indices, 1));
    const mat = new threeNs.MeshStandardMaterial({
      color: new threeNs.Color().setRGB(bc[0], bc[1], bc[2]),
      roughness: 1,
      metalness: 0,
      side: threeNs.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    mat.clippingPlanes = [];
    const obj = new threeNs.Mesh(geo, mat);
    obj.name = '__section_cap__';
    obj.castShadow = false;
    obj.receiveShadow = true;
    obj.matrixAutoUpdate = false;
    obj.userData = {sectionCap: false, boundsIgnore: true, noHit: true};
    viewer.scene.add(obj);
    mesh = {
      name: '__section_cap__',
      object3d: obj,
      extras: {sectionCap: false},
      isPluginMesh: true,
      primitives: [{indexCount: caps.indices.length, baseColor: bc, positions: caps.positions, normals: caps.normals, indices: caps.indices}],
    };
    syncMatrix(mesh);
  }
  caches.set(viewer, {sig: h, mesh});
  return mesh;
}

/** Installs the `section-cap="solid"` renderer into the shared registry. */
export const sectionCapsPlugin: ThreeLivePlugin = {
  name: 'section-caps',
  onRegister(): void {
    getSharedRegistry().sectionCapRenderer = renderSectionCaps;
    installSectionPlane();
  },
};
