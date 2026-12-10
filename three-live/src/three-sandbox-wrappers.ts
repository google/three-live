/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Thin security-cap and Rust native-kernel wrapper layer on top
 * of real headless Three.js r161 (`./three-headless`).
 *
 * Preserves:
 * 1. Genuine `instanceof` hierarchy (`BoxGeometry instanceof THREE.BufferGeometry`,
 *    `InstancedMesh instanceof THREE.Mesh`, `DataTexture instanceof THREE.Texture`).
 * 2. Pre-allocation `SECURITY_3D_*` caps so adversarial segment counts or giant
 *    typed arrays throw `SecurityError` *before* allocating memory.
 * 3. All 9 Rust native geometry/buffer kernel hooks inside Boa (`ENABLE_NATIVE_HOOKS`).
 * 4. Standard LLM `THREE.WebGLRenderer` boilerplate capture (`render(scene, camera)`)
 *    while emitting `TL111` errors on genuinely unsupported renderer methods.
 */

import {
  DiagnosticRawShaderMaterial,
  DiagnosticShaderMaterial,
  recordAuthorDiagnostic,
  ThreeLiveUnsupportedAPIError,
  wrapThreeNamespaceWithDiagnostics,
} from './three-diagnostics';
import * as RawThree from './three-headless';

declare const ENABLE_NATIVE_HOOKS: boolean;
declare const SECURITY_3D_MAX_VERTICES: number;
declare const SECURITY_3D_MAX_INDICES: number;
declare const SECURITY_3D_MAX_MESHES: number;
declare const SECURITY_3D_MAX_TEXTURE_DIMENSION: number;

export const MAX_SANDBOX_VERTICES =
  typeof SECURITY_3D_MAX_VERTICES !== 'undefined'
    ? SECURITY_3D_MAX_VERTICES
    : 100_000;
export const MAX_SANDBOX_INDICES =
  typeof SECURITY_3D_MAX_INDICES !== 'undefined'
    ? SECURITY_3D_MAX_INDICES
    : 300_000;
export const MAX_SANDBOX_MESHES =
  typeof SECURITY_3D_MAX_MESHES !== 'undefined'
    ? SECURITY_3D_MAX_MESHES
    : 1_000;
export const MAX_SANDBOX_TEXTURE_DIM =
  typeof SECURITY_3D_MAX_TEXTURE_DIMENSION !== 'undefined'
    ? SECURITY_3D_MAX_TEXTURE_DIMENSION
    : 2_048;
export const MAX_SANDBOX_INSTANCES_PER_MESH = 10_000;

function nativeHooksActive(): boolean {
  // Allow both compile-time ENABLE_NATIVE_HOOKS=true and explicit runtime hooks in tests/Boa.
  return (
    (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) ||
    Boolean((globalThis as Record<string, unknown>).__three_live_native_hooks__)
  );
}

function getNativeHook(name: string): ((...args: any[]) => any) | null {
  if (!nativeHooksActive()) return null;
  const fn = (globalThis as Record<string, unknown>)[name];
  return typeof fn === 'function' ? (fn as (...args: any[]) => any) : null;
}

function assertVertexBudget(estVerts: number, label: string): void {
  if (!Number.isFinite(estVerts) || estVerts < 0 || estVerts > MAX_SANDBOX_VERTICES) {
    throw new Error(
      `SecurityError: ${label} exceeds SECURITY_3D_MAX_VERTICES (${MAX_SANDBOX_VERTICES}). Estimated: ${String(estVerts)}`,
    );
  }
}

function assertIndexBudget(estIndices: number, label: string): void {
  if (
    !Number.isFinite(estIndices) ||
    estIndices < 0 ||
    estIndices > MAX_SANDBOX_INDICES
  ) {
    throw new Error(
      `SecurityError: ${label} exceeds SECURITY_3D_MAX_INDICES (${MAX_SANDBOX_INDICES}). Estimated: ${String(estIndices)}`,
    );
  }
}

function validateAttributeArgs(array: any, itemSize: number): {
  typedArray: any;
  count: number;
} {
  if (
    typeof itemSize !== 'number' ||
    !Number.isInteger(itemSize) ||
    itemSize < 1 ||
    itemSize > 16
  ) {
    throw new Error(
      `SecurityError: BufferAttribute itemSize must be an integer in [1, 16]. Received: ${String(itemSize)}`,
    );
  }
  let typedArray = array;
  if (Array.isArray(array)) {
    const fn = getNativeHook('__three_live_native_f32_array__');
    typedArray = fn ? fn(array) : new Float32Array(array);
  }
  const length = typedArray ? typedArray.length : 0;
  if (!Number.isFinite(length) || length < 0) {
    throw new Error(
      `SecurityError: BufferAttribute array has a non-finite length: ${String(length)}`,
    );
  }
  const count = Math.floor(length / itemSize);
  // Allow index attributes up to MAX_SANDBOX_INDICES and vertex attributes up to MAX_SANDBOX_VERTICES
  // (when itemSize === 1, an attribute may hold triangle indices).
  const cap = itemSize === 1 ? MAX_SANDBOX_INDICES : MAX_SANDBOX_VERTICES;
  if (count > cap) {
    throw new Error(
      `SecurityError: BufferAttribute count (${count}) exceeds limit (${cap}).`,
    );
  }
  return {typedArray, count};
}

export class SafeBufferAttribute extends RawThree.BufferAttribute {
  constructor(array: any, itemSize: number, normalized = false) {
    const {typedArray} = validateAttributeArgs(array, itemSize);
    super(typedArray, itemSize, normalized);
  }
}

export class SafeFloat32BufferAttribute extends RawThree.Float32BufferAttribute {
  constructor(array: any, itemSize: number, normalized = false) {
    const {typedArray} = validateAttributeArgs(
      array instanceof Float32Array || Array.isArray(array)
        ? array
        : new Float32Array(array),
      itemSize,
    );
    super(typedArray, itemSize, normalized);
  }
}

export class SafeUint16BufferAttribute extends RawThree.Uint16BufferAttribute {
  constructor(array: any, itemSize: number, normalized = false) {
    const src =
      array instanceof Uint16Array ? array : new Uint16Array(array);
    validateAttributeArgs(src, itemSize);
    super(src, itemSize, normalized);
  }
}

export class SafeUint32BufferAttribute extends RawThree.Uint32BufferAttribute {
  constructor(array: any, itemSize: number, normalized = false) {
    const src =
      array instanceof Uint32Array ? array : new Uint32Array(array);
    validateAttributeArgs(src, itemSize);
    super(src, itemSize, normalized);
  }
}

/**
 * Helper populating a `BufferGeometry` from native kernel or procedural buffers
 * with quota enforcement. Attached to `BufferGeometry.prototype.setFromBuffers`
 * so kits, CAD, and wrapped constructors share one codepath.
 */
export function populateGeometryFromBuffers(
  geo: RawThree.BufferGeometry,
  positions: Float32Array,
  normals?: Float32Array | null,
  uvs?: Float32Array | null,
  indices?: Uint16Array | Uint32Array | null,
): RawThree.BufferGeometry {
  assertVertexBudget(Math.floor(positions.length / 3), 'BufferGeometry');
  geo.setAttribute('position', new RawThree.BufferAttribute(positions, 3));
  if (normals && normals.length > 0) {
    geo.setAttribute('normal', new RawThree.BufferAttribute(normals, 3));
  }
  if (uvs && uvs.length > 0) {
    geo.setAttribute('uv', new RawThree.BufferAttribute(uvs, 2));
  }
  if (indices && indices.length > 0) {
    assertIndexBudget(indices.length, 'BufferGeometry');
    geo.setIndex(new RawThree.BufferAttribute(indices, 1));
  }
  return geo;
}

/**
 * Patches `RawThree.BufferGeometry.prototype` once (idempotently) so EVERY
 * genuine `BufferGeometry` instance—including geometries returned by
 * `three/examples/jsm` utilities like `BufferGeometryUtils.mergeGeometries`—
 * enforces security caps and accelerates `setIndex` / `computeVertexNormals`
 * via Rust kernels when `ENABLE_NATIVE_HOOKS` is active.
 */
let geometryPatched = false;
export function installBufferGeometryGuards(): void {
  if (geometryPatched) return;
  geometryPatched = true;
  const proto = RawThree.BufferGeometry.prototype as any;
  const origSetAttribute = proto.setAttribute;
  const origSetIndex = proto.setIndex;
  const origComputeVertexNormals = proto.computeVertexNormals;

  proto.setFromBuffers = function setFromBuffers(
    positions: Float32Array,
    normals?: Float32Array | null,
    uvs?: Float32Array | null,
    indices?: Uint16Array | Uint32Array | null,
  ) {
    return populateGeometryFromBuffers(this, positions, normals, uvs, indices);
  };

  proto.setAttribute = function guardedSetAttribute(name: string, attr: any) {
    if (name === 'position' && attr && typeof attr.count === 'number') {
      assertVertexBudget(attr.count, 'BufferGeometry.setAttribute(position)');
    }
    return origSetAttribute.call(this, name, attr);
  };

  proto.setIndex = function guardedSetIndex(index: any) {
    if (Array.isArray(index)) {
      assertIndexBudget(index.length, 'BufferGeometry.setIndex');
      const nativeIdx = getNativeHook('__three_live_native_index_array__');
      if (nativeIdx) {
        return origSetIndex.call(
          this,
          new RawThree.BufferAttribute(nativeIdx(index), 1),
        );
      }
    } else if (ArrayBuffer.isView(index)) {
      const len = (index as Uint16Array | Uint32Array).length;
      if (typeof len === 'number') {
        assertIndexBudget(len, 'BufferGeometry.setIndex');
      }
    } else if (index && typeof index.count === 'number') {
      assertIndexBudget(index.count, 'BufferGeometry.setIndex');
    }
    return origSetIndex.call(this, index);
  };

  proto.computeVertexNormals = function guardedComputeVertexNormals() {
    const pos = this.attributes?.position;
    if (pos && pos.array) {
      const nativeNormals = getNativeHook(
        '__three_live_native_compute_vertex_normals__',
      );
      if (nativeNormals) {
        const normals = nativeNormals(pos.array, this.index?.array);
        this.setAttribute('normal', new RawThree.BufferAttribute(normals, 3));
        return this;
      }
    }
    return origComputeVertexNormals.call(this);
  };
}

function setBoxMaterialGroups(geo: RawThree.BufferGeometry): void {
  geo.clearGroups();
  // Match Three.js BoxGeometry material face order [+X, -X, +Y, -Y, +Z, -Z]
  // on native box buffers (face order [+Z, -Z, +Y, -Y, +X, -X]).
  geo.addGroup(24, 6, 0);
  geo.addGroup(30, 6, 1);
  geo.addGroup(12, 6, 2);
  geo.addGroup(18, 6, 3);
  geo.addGroup(0, 6, 4);
  geo.addGroup(6, 6, 5);
}

export class SafeBoxGeometry extends RawThree.BoxGeometry {
  constructor(
    width = 1,
    height = 1,
    depth = 1,
    widthSegments?: number | {uvGenerator?: 'bbox' | 'world'},
    heightSegments?: number,
    depthSegments?: number,
    options?: {uvGenerator?: 'bbox' | 'world'},
  ) {
    const opts =
      widthSegments && typeof widthSegments === 'object'
        ? widthSegments
        : options;
    const ws =
      typeof widthSegments === 'number'
        ? Math.max(1, Math.floor(widthSegments))
        : 1;
    const hs =
      typeof heightSegments === 'number'
        ? Math.max(1, Math.floor(heightSegments))
        : 1;
    const ds =
      typeof depthSegments === 'number'
        ? Math.max(1, Math.floor(depthSegments))
        : 1;
    const estVerts =
      2 * ((ws + 1) * (hs + 1) + (ws + 1) * (ds + 1) + (hs + 1) * (ds + 1));
    assertVertexBudget(estVerts, 'BoxGeometry');
    const estIdx = 12 * (ws * hs + ws * ds + hs * ds);
    assertIndexBudget(estIdx, 'BoxGeometry');

    const worldUv = opts?.uvGenerator === 'world';
    const nativeFn =
      ws === 1 && hs === 1 && ds === 1
        ? getNativeHook('__three_live_native_box__')
        : null;

    if (nativeFn) {
      // Construct minimal 1x1x1 base and replace buffers with native Rust kernel output.
      super(width, height, depth, 1, 1, 1);
      const native = nativeFn(width, height, depth);
      let uvs: Float32Array = native.uvs;
      if (worldUv && uvs && uvs.length >= 48) {
        const uw = Math.abs(width);
        const uh = Math.abs(height);
        const ud = Math.abs(depth);
        const scales: ReadonlyArray<[number, number]> = [
          [uw, uh],
          [uw, uh],
          [uw, ud],
          [uw, ud],
          [ud, uh],
          [ud, uh],
        ];
        const scaled = new Float32Array(uvs.length);
        for (let f = 0; f < 6; f++) {
          const [su, sv] = scales[f];
          const base = f * 8;
          for (let k = 0; k < 8; k += 2) {
            scaled[base + k] = uvs[base + k] * su;
            scaled[base + k + 1] = uvs[base + k + 1] * sv;
          }
        }
        uvs = scaled;
      }
      populateGeometryFromBuffers(
        this,
        native.positions,
        native.normals,
        uvs,
        native.indices,
      );
      setBoxMaterialGroups(this);
      return;
    }

    super(width, height, depth, ws, hs, ds);
    if (worldUv) {
      // Scale real Three.js BoxGeometry UVs (face order +X, -X, +Y, -Y, +Z, -Z) to world meters.
      const uvAttr = this.getAttribute('uv');
      if (uvAttr && uvAttr.array) {
        const uw = Math.abs(width);
        const uh = Math.abs(height);
        const ud = Math.abs(depth);
        const faceCounts = [
          (ds + 1) * (hs + 1),
          (ds + 1) * (hs + 1),
          (ws + 1) * (ds + 1),
          (ws + 1) * (ds + 1),
          (ws + 1) * (hs + 1),
          (ws + 1) * (hs + 1),
        ];
        const faceScales: ReadonlyArray<[number, number]> = [
          [ud, uh],
          [ud, uh],
          [uw, ud],
          [uw, ud],
          [uw, uh],
          [uw, uh],
        ];
        let vOff = 0;
        const arr = uvAttr.array as Float32Array;
        for (let f = 0; f < 6; f++) {
          const [su, sv] = faceScales[f];
          const cnt = faceCounts[f];
          for (let i = 0; i < cnt; i++) {
            const idx2 = (vOff + i) * 2;
            arr[idx2] *= su;
            arr[idx2 + 1] *= sv;
          }
          vOff += cnt;
        }
        uvAttr.needsUpdate = true;
      }
    }
  }
}

export class SafePlaneGeometry extends RawThree.PlaneGeometry {
  constructor(
    width = 1,
    height = 1,
    widthSegments = 1,
    heightSegments = 1,
  ) {
    const ws = Math.max(1, Math.floor(widthSegments));
    const hs = Math.max(1, Math.floor(heightSegments));
    assertVertexBudget((ws + 1) * (hs + 1), 'PlaneGeometry');
    assertIndexBudget(ws * hs * 6, 'PlaneGeometry');
    const nativeFn = getNativeHook('__three_live_native_plane__');
    if (nativeFn) {
      super(width, height, 1, 1);
      const native = nativeFn(width, height, ws, hs);
      populateGeometryFromBuffers(
        this,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return;
    }
    super(width, height, ws, hs);
  }
}

export class SafeSphereGeometry extends RawThree.SphereGeometry {
  constructor(
    radius = 1,
    widthSegments = 32,
    heightSegments = 16,
    phiStart = 0,
    phiLength = Math.PI * 2,
    thetaStart = 0,
    thetaLength = Math.PI,
  ) {
    const ws = Math.max(3, Math.floor(widthSegments));
    const hs = Math.max(2, Math.floor(heightSegments));
    assertVertexBudget((ws + 1) * (hs + 1), 'SphereGeometry');
    assertIndexBudget(ws * hs * 6, 'SphereGeometry');
    const nativeFn =
      !phiStart &&
      !thetaStart &&
      Math.abs(phiLength - Math.PI * 2) < 1e-4 &&
      Math.abs(thetaLength - Math.PI) < 1e-4
        ? getNativeHook('__three_live_native_sphere__')
        : null;
    if (nativeFn) {
      super(radius, 3, 2);
      const native = nativeFn(radius, ws, hs);
      populateGeometryFromBuffers(
        this,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return;
    }
    super(radius, ws, hs, phiStart, phiLength, thetaStart, thetaLength);
  }
}

export class SafeCylinderGeometry extends RawThree.CylinderGeometry {
  constructor(
    radiusTop = 1,
    radiusBottom = 1,
    height = 1,
    radialSegments = 32,
    heightSegments = 1,
    openEnded = false,
    thetaStart = 0,
    thetaLength = Math.PI * 2,
  ) {
    const rs = Math.max(3, Math.floor(radialSegments));
    const hs = Math.max(1, Math.floor(heightSegments));
    assertVertexBudget((rs + 1) * (hs + 1) + (openEnded ? 0 : (rs + 2) * 2), 'CylinderGeometry');
    assertIndexBudget(rs * hs * 6 + (openEnded ? 0 : rs * 6), 'CylinderGeometry');
    const nativeFn =
      hs === 1 &&
      !openEnded &&
      !thetaStart &&
      Math.abs(thetaLength - Math.PI * 2) < 1e-4
        ? getNativeHook('__three_live_native_cylinder__')
        : null;
    if (nativeFn) {
      super(radiusTop, radiusBottom, height, 3, 1, true);
      const native = nativeFn(radiusTop, radiusBottom, height, rs);
      populateGeometryFromBuffers(
        this,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return;
    }
    super(
      radiusTop,
      radiusBottom,
      height,
      rs,
      hs,
      openEnded,
      thetaStart,
      thetaLength,
    );
  }
}

export class SafeConeGeometry extends SafeCylinderGeometry {
  constructor(
    radius = 1,
    height = 1,
    radialSegments = 32,
    heightSegments = 1,
    openEnded = false,
    thetaStart = 0,
    thetaLength = Math.PI * 2,
  ) {
    super(
      0,
      radius,
      height,
      radialSegments,
      heightSegments,
      openEnded,
      thetaStart,
      thetaLength,
    );
    (this as {type: string}).type = 'ConeGeometry';
  }
}

export class SafeTorusGeometry extends RawThree.TorusGeometry {
  constructor(
    radius = 1,
    tube = 0.4,
    radialSegments = 12,
    tubularSegments = 48,
    arc = Math.PI * 2,
  ) {
    const rs = Math.max(3, Math.floor(radialSegments));
    const ts = Math.max(3, Math.floor(tubularSegments));
    assertVertexBudget((rs + 1) * (ts + 1), 'TorusGeometry');
    assertIndexBudget(rs * ts * 6, 'TorusGeometry');
    const nativeFn = getNativeHook('__three_live_native_torus__');
    if (nativeFn) {
      super(radius, tube, 3, 3, arc);
      const native = nativeFn(radius, tube, rs, ts, arc);
      populateGeometryFromBuffers(
        this,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return;
    }
    super(radius, tube, rs, ts, arc);
  }
}

export class SafeTorusKnotGeometry extends RawThree.TorusKnotGeometry {
  constructor(
    radius = 1,
    tube = 0.4,
    tubularSegments = 64,
    radialSegments = 8,
    p = 2,
    q = 3,
  ) {
    const ts = Math.max(3, Math.floor(tubularSegments));
    const rs = Math.max(3, Math.floor(radialSegments));
    assertVertexBudget((rs + 1) * (ts + 1), 'TorusKnotGeometry');
    assertIndexBudget(rs * ts * 6, 'TorusKnotGeometry');
    const nativeFn = getNativeHook('__three_live_native_torus_knot__');
    if (nativeFn) {
      super(radius, tube, 3, 3, p, q);
      const native = nativeFn(radius, tube, ts, rs, p, q);
      populateGeometryFromBuffers(
        this,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return;
    }
    super(radius, tube, ts, rs, p, q);
  }
}

export class SafeLatheGeometry extends RawThree.LatheGeometry {
  constructor(
    points?: RawThree.Vector2[],
    segments = 12,
    phiStart = 0,
    phiLength = Math.PI * 2,
  ) {
    const seg = Math.max(3, Math.floor(segments));
    const pts = points?.length ?? 2;
    assertVertexBudget((seg + 1) * pts, 'LatheGeometry');
    assertIndexBudget(seg * Math.max(1, pts - 1) * 6, 'LatheGeometry');
    super(points, seg, phiStart, phiLength);
  }
}

export class SafeTubeGeometry extends RawThree.TubeGeometry {
  constructor(
    path?: RawThree.Curve<RawThree.Vector3>,
    tubularSegments = 64,
    radius = 1,
    radialSegments = 8,
    closed = false,
  ) {
    const ts = Math.max(1, Math.floor(tubularSegments));
    const rs = Math.max(3, Math.floor(radialSegments));
    assertVertexBudget((ts + 1) * (rs + 1), 'TubeGeometry');
    assertIndexBudget(ts * rs * 6, 'TubeGeometry');
    super(path, ts, radius, rs, closed);
  }
}

export class SafeExtrudeGeometry extends RawThree.ExtrudeGeometry {
  constructor(
    shapes?: RawThree.Shape | RawThree.Shape[],
    options?: RawThree.ExtrudeGeometryOptions,
  ) {
    const steps = Math.max(1, Math.floor(options?.steps ?? 1));
    const curveSegs = Math.max(1, Math.floor(options?.curveSegments ?? 12));
    const bevelSegs =
      options?.bevelEnabled === false
        ? 0
        : Math.max(1, Math.floor(options?.bevelSegments ?? 3));
    if (steps > 256 || curveSegs > 256 || bevelSegs > 32) {
      throw new Error(
        `SecurityError: ExtrudeGeometry subdivision parameters exceed sandbox limits (steps=${steps}, curveSegments=${curveSegs}, bevelSegments=${bevelSegs}).`,
      );
    }
    super(shapes, options);
    const pos = this.getAttribute('position');
    if (pos) assertVertexBudget(pos.count, 'ExtrudeGeometry');
  }
}

export class SafePolyhedronGeometry extends RawThree.PolyhedronGeometry {
  constructor(
    vertices?: number[],
    indices?: number[],
    radius = 1,
    detail = 0,
  ) {
    const d = Math.max(0, Math.floor(detail));
    const baseTris = Math.floor((indices?.length ?? 0) / 3);
    const estVerts = baseTris * 3 * (d + 1) * (d + 1);
    assertVertexBudget(estVerts, 'PolyhedronGeometry');
    super(vertices, indices, radius, d);
  }
}

export class SafeTetrahedronGeometry extends RawThree.TetrahedronGeometry {
  constructor(radius = 1, detail = 0) {
    const d = Math.max(0, Math.floor(detail));
    assertVertexBudget(4 * 3 * (d + 1) * (d + 1), 'TetrahedronGeometry');
    super(radius, d);
  }
}

export class SafeOctahedronGeometry extends RawThree.OctahedronGeometry {
  constructor(radius = 1, detail = 0) {
    const d = Math.max(0, Math.floor(detail));
    assertVertexBudget(8 * 3 * (d + 1) * (d + 1), 'OctahedronGeometry');
    super(radius, d);
  }
}

export class SafeDodecahedronGeometry extends RawThree.DodecahedronGeometry {
  constructor(radius = 1, detail = 0) {
    const d = Math.max(0, Math.floor(detail));
    assertVertexBudget(36 * 3 * (d + 1) * (d + 1), 'DodecahedronGeometry');
    super(radius, d);
  }
}

export class SafeIcosahedronGeometry extends RawThree.IcosahedronGeometry {
  constructor(radius = 1, detail = 0) {
    const d = Math.max(0, Math.floor(detail));
    assertVertexBudget(20 * 3 * (d + 1) * (d + 1), 'IcosahedronGeometry');
    super(radius, d);
  }
}

export class SafeInstancedMesh extends RawThree.InstancedMesh {
  constructor(
    geometry: RawThree.BufferGeometry | undefined,
    material: RawThree.Material | RawThree.Material[] | undefined,
    count: number,
  ) {
    if (
      typeof count !== 'number' ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > MAX_SANDBOX_INSTANCES_PER_MESH
    ) {
      throw new Error(
        `SecurityError: InstancedMesh count (${String(count)}) exceeds MAX_INSTANCES_PER_MESH (${MAX_SANDBOX_INSTANCES_PER_MESH}).`,
      );
    }
    super(geometry, material, count);
  }
}

export class SafeDataTexture extends RawThree.DataTexture {
  constructor(
    data?: BufferSource | null,
    width = 1,
    height = 1,
    format?: RawThree.PixelFormat,
    type?: RawThree.TextureDataType,
    mapping?: RawThree.Mapping,
    wrapS?: RawThree.Wrapping,
    wrapT?: RawThree.Wrapping,
    magFilter?: RawThree.MagnificationTextureFilter,
    minFilter?: RawThree.MinificationTextureFilter,
    anisotropy?: number,
    colorSpace?: RawThree.ColorSpace,
  ) {
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 1 ||
      height < 1 ||
      width > MAX_SANDBOX_TEXTURE_DIM ||
      height > MAX_SANDBOX_TEXTURE_DIM
    ) {
      throw new Error(
        `SecurityError: DataTexture dimensions (${String(width)}x${String(height)}) exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${MAX_SANDBOX_TEXTURE_DIM}).`,
      );
    }
    super(
      data,
      width,
      height,
      format,
      type,
      mapping,
      wrapS,
      wrapT,
      magFilter,
      minFilter,
      anisotropy,
      colorSpace,
    );
  }
}

/**
 * Offline-safe `TextureLoader` shim:
 * - Inline `data:image/...` URIs return a valid `THREE.Texture` with `userData.sourceUri`.
 * - Remote `http(s)://` or file paths emit `TL111` (and throw in strict mode).
 */
export class SafeTextureLoader {
  private readonly strict: boolean;
  constructor(strict = true) {
    this.strict = strict;
  }

  public load(
    url: string,
    onLoad?: (tex: RawThree.Texture) => void,
    _onProgress?: unknown,
    onError?: (err: Error) => void,
  ): RawThree.Texture {
    const raw = typeof url === 'string' ? url.trim() : '';
    if (/^data:image\/(png|jpeg|jpg|webp|ktx2|avif)(;|,)/i.test(raw)) {
      const tex = new RawThree.Texture();
      (tex as any).source = raw;
      tex.userData = {...tex.userData, sourceUri: raw};
      onLoad?.(tex);
      return tex;
    }
    const message = `THREE.TextureLoader.load('${raw.slice(0, 64)}') cannot fetch external or local files in the offline sandbox.`;
    const hint =
      'Use THREE.ProceduralTextures, THREE.DataTexture, THREE.CanvasTexture, or an inline data:image/png;base64,... URI.';
    recordAuthorDiagnostic({
      code: 'TL111',
      severity: 'error',
      symbol: 'TextureLoader.load',
      message,
      hint,
    });
    const err = new ThreeLiveUnsupportedAPIError(
      'TL111',
      message,
      hint,
      'TextureLoader.load',
    );
    if (onError) {
      onError(err);
      return new RawThree.Texture();
    }
    if (this.strict) throw err;
    return new RawThree.Texture();
  }
}

/**
 * Boilerplate-compatible `WebGLRenderer` capture shim:
 * Supports standard LLM Three.js boilerplate (`setSize`, `setPixelRatio`,
 * `setClearColor`, `shadowMap`, `toneMapping`, `render(scene, camera)`,
 * `dispose`) while throwing `TL111` on genuinely unsupported low-level WebGL
 * methods (`setRenderTarget`, `readRenderTargetPixels`, `compile`, `getContext`).
 */
export class BoilerplateWebGLRenderer {
  public domElement: Record<string, any>;
  public shadowMap = {enabled: false, type: RawThree.PCFSoftShadowMap};
  public toneMapping = RawThree.ACESFilmicToneMapping;
  public toneMappingExposure = 1.0;
  public outputColorSpace = RawThree.SRGBColorSpace;
  public capabilities = {isWebGL2: true, maxTextures: 16};
  public capturedScene: RawThree.Scene | null = null;
  public capturedCamera: RawThree.Camera | null = null;
  public clearColor: [number, number, number, number] = [0, 0, 0, 0];
  private readonly onRender?: (
    scene: RawThree.Scene,
    camera?: RawThree.Camera,
  ) => void;
  private readonly strict: boolean;

  constructor(
    opts: Record<string, any> = {},
    onRender?: (scene: RawThree.Scene, camera?: RawThree.Camera) => void,
    strict = true,
  ) {
    this.domElement =
      opts.canvas ||
      (typeof document !== 'undefined'
        ? document.createElement('canvas')
        : {style: {}, width: 800, height: 600});
    this.onRender = onRender;
    this.strict = strict;
  }

  public setSize(_w: number, _h: number): this {
    return this;
  }
  public setPixelRatio(_dpr: number): this {
    return this;
  }
  public setClearColor(color: RawThree.ColorRepresentation, alpha = 1.0): this {
    const c = new RawThree.Color(color);
    this.clearColor = [c.r, c.g, c.b, alpha];
    return this;
  }
  public setAnimationLoop(_cb: ((time: number) => void) | null): this {
    return this;
  }
  public clear(): this {
    return this;
  }
  public dispose(): void {}

  public render(scene: RawThree.Scene, camera?: RawThree.Camera): void {
    this.capturedScene = scene;
    this.capturedCamera = camera ?? null;
    this.onRender?.(scene, camera);
  }

  private unsupportedMethod(method: string, hint: string): never | void {
    const message = `THREE.WebGLRenderer.${method}() is browser/GPU-only and cannot execute in the Three-Live headless compiler.`;
    recordAuthorDiagnostic({
      code: 'TL111',
      severity: 'error',
      symbol: `WebGLRenderer.${method}`,
      message,
      hint,
    });
    if (this.strict) {
      throw new ThreeLiveUnsupportedAPIError(
        'TL111',
        message,
        hint,
        `WebGLRenderer.${method}`,
      );
    }
  }

  public setRenderTarget(): void {
    this.unsupportedMethod(
      'setRenderTarget',
      'Offscreen render targets are browser-only; return the THREE.Scene directly.',
    );
  }
  public readRenderTargetPixels(): void {
    this.unsupportedMethod(
      'readRenderTargetPixels',
      'GPU pixel readback is unavailable in the headless scene compiler.',
    );
  }
  public compile(): void {
    this.unsupportedMethod(
      'compile',
      'Shader precompilation is managed automatically by the target renderer (WebGL2/WebGPU/Filament/RealityKit).',
    );
  }
  public getContext(): void {
    this.unsupportedMethod(
      'getContext',
      'Direct WebGL context calls are browser-only; use standard Three.js meshes/materials or THREE.TSL.',
    );
  }
}

export interface CreateHeadlessThreeOptions {
  /** Strict `TL110`/`TL111` error mode (default `true`). */
  strict?: boolean;
  /** Optional hook invoked when boilerplate `renderer.render(scene, camera)` runs. */
  onRendererRender?: (scene: RawThree.Scene, camera?: RawThree.Camera) => void;
}

/**
 * Builds the complete, sandbox-hardened headless Three.js r161 namespace:
 * - All 381 real Three.js r161 headless exports
 * - Pre-allocation security cap wrappers & Rust native kernel fast paths
 * - `ShaderMaterial` / `RawShaderMaterial` `TL112` diagnostic subclasses
 * - Boilerplate-compatible `WebGLRenderer` (with `TL111` on unsupported methods)
 * - Offline-safe `TextureLoader` (allows `data:image/*`, emits `TL111` on URLs)
 * - Strict `TL110` / `TL111` diagnostic `Proxy` (no silent `noopProxy`)
 */
export function createHeadlessThreeNamespace(
  options: CreateHeadlessThreeOptions = {},
): Record<string, any> {
  installBufferGeometryGuards();
  const strict = options.strict !== false;
  const onRender = options.onRendererRender;

  class ConfiguredWebGLRenderer extends BoilerplateWebGLRenderer {
    constructor(opts: Record<string, any> = {}) {
      super(opts, onRender, strict);
    }
  }

  class ConfiguredTextureLoader extends SafeTextureLoader {
    constructor() {
      super(strict);
    }
  }

  const ns: Record<string, any> = {
    ...RawThree,
    BufferAttribute: SafeBufferAttribute,
    Float32BufferAttribute: SafeFloat32BufferAttribute,
    Uint16BufferAttribute: SafeUint16BufferAttribute,
    Uint32BufferAttribute: SafeUint32BufferAttribute,
    BoxGeometry: SafeBoxGeometry,
    PlaneGeometry: SafePlaneGeometry,
    SphereGeometry: SafeSphereGeometry,
    CylinderGeometry: SafeCylinderGeometry,
    ConeGeometry: SafeConeGeometry,
    TorusGeometry: SafeTorusGeometry,
    TorusKnotGeometry: SafeTorusKnotGeometry,
    LatheGeometry: SafeLatheGeometry,
    TubeGeometry: SafeTubeGeometry,
    ExtrudeGeometry: SafeExtrudeGeometry,
    PolyhedronGeometry: SafePolyhedronGeometry,
    TetrahedronGeometry: SafeTetrahedronGeometry,
    OctahedronGeometry: SafeOctahedronGeometry,
    DodecahedronGeometry: SafeDodecahedronGeometry,
    IcosahedronGeometry: SafeIcosahedronGeometry,
    InstancedMesh: SafeInstancedMesh,
    DataTexture: SafeDataTexture,
    ShaderMaterial: DiagnosticShaderMaterial,
    RawShaderMaterial: DiagnosticRawShaderMaterial,
    TextureLoader: ConfiguredTextureLoader,
    WebGLRenderer: ConfiguredWebGLRenderer,
  };

  return wrapThreeNamespaceWithDiagnostics(ns, {strict});
}
