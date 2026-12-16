/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Thin security-cap and Rust native-kernel wrapper layer on top
 * of real headless Three.js (`three`, aliased to `./three-headless` in OSS or
 * `//third_party/javascript/threejs/r161` in Blaze).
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
  isInStep,
  nextCompilerSeq,
  recordCallbackMixerCall,
  recordConstructedScene,
  recordEffectComposer,
  recordMixerAction,
  recordOrbitControls,
  type SceneCameraOptionsExtra,
  setCapturedScene,
  setRafCallback,
  type TrackedEffectComposer,
  type TrackedOrbitControls,
} from './compiler-state';
import {encodeRgbaToPngDataUri} from './png-encode';
import {
  DiagnosticRawShaderMaterial,
  DiagnosticShaderMaterial,
  recordAuthorDiagnostic,
  replaceAuthorDiagnostic,
  ThreeLiveUnsupportedAPIError,
  wrapThreeNamespaceWithDiagnostics,
} from './three-diagnostics';
import * as RawThree from 'three';
import {securityLimits} from './security-limits';

declare const ENABLE_NATIVE_HOOKS: boolean;

export const MAX_SANDBOX_VERTICES = securityLimits.maxVertices;
export const MAX_SANDBOX_INDICES = securityLimits.maxIndices;
export const MAX_SANDBOX_MESHES = securityLimits.maxMeshes;
export const MAX_SANDBOX_TEXTURE_DIM = securityLimits.maxTextureDimension;
export const MAX_SANDBOX_INSTANCES_PER_MESH = 10_000;

function nativeHooksActive(): boolean {
  // Strip native Rust kernel glue from browser builds (`ENABLE_NATIVE_HOOKS=false`)
  // while keeping unbundled TS test harnesses able to opt in at runtime.
  return (
    (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) ||
    (typeof ENABLE_NATIVE_HOOKS === 'undefined' &&
      Boolean((globalThis as Record<string, unknown>).__three_live_native_hooks__))
  );
}

function getNativeHook(name: string): ((...args: any[]) => any) | null {
  if (!nativeHooksActive()) return null;
  const fn = (globalThis as Record<string, unknown>)[name];
  return typeof fn === 'function' ? (fn as (...args: any[]) => any) : null;
}

function assertVertexBudget(estVerts: number, label: string): void {
  const maxVerts = securityLimits.maxVertices;
  if (!Number.isFinite(estVerts) || estVerts < 0 || estVerts > maxVerts) {
    throw new Error(
      `SecurityError: ${label} exceeds SECURITY_3D_MAX_VERTICES (${maxVerts}). Estimated: ${String(estVerts)}`,
    );
  }
}

function assertIndexBudget(estIndices: number, label: string): void {
  const maxIdx = securityLimits.maxIndices;
  if (
    !Number.isFinite(estIndices) ||
    estIndices < 0 ||
    estIndices > maxIdx
  ) {
    throw new Error(
      `SecurityError: ${label} exceeds SECURITY_3D_MAX_INDICES (${maxIdx}). Estimated: ${String(estIndices)}`,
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
  const cap =
    itemSize === 1 ? securityLimits.maxIndices : securityLimits.maxVertices;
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
  positions: ArrayLike<number>,
  normals?: ArrayLike<number> | null,
  uvs?: ArrayLike<number> | null,
  indices?: ArrayLike<number> | null,
): RawThree.BufferGeometry {
  const toF32 = (arr: ArrayLike<number>): Float32Array => {
    if (arr instanceof Float32Array) return arr;
    if (Array.isArray(arr)) {
      const fn = getNativeHook('__three_live_native_f32_array__');
      if (fn) return fn(arr);
    }
    return new Float32Array(arr);
  };
  const posF32 = toF32(positions);
  assertVertexBudget(Math.floor(posF32.length / 3), 'BufferGeometry');
  geo.setAttribute('position', new RawThree.BufferAttribute(posF32, 3));
  if (normals && normals.length > 0) {
    geo.setAttribute('normal', new RawThree.BufferAttribute(toF32(normals), 3));
  }
  if (uvs && uvs.length > 0) {
    geo.setAttribute('uv', new RawThree.BufferAttribute(toF32(uvs), 2));
  }
  if (indices && indices.length > 0) {
    assertIndexBudget(indices.length, 'BufferGeometry');
    if (indices instanceof Uint16Array || indices instanceof Uint32Array) {
      geo.setIndex(new RawThree.BufferAttribute(indices, 1));
    } else {
      geo.setIndex(Array.from(indices));
    }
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
    positions: ArrayLike<number>,
    normals?: ArrayLike<number> | null,
    uvs?: ArrayLike<number> | null,
    indices?: ArrayLike<number> | null,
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
      return origSetIndex.call(
        this,
        new RawThree.BufferAttribute(index as Uint16Array | Uint32Array, 1),
      );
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

  const attrProto = RawThree.BufferAttribute.prototype as any;
  if (!attrProto.__threeLiveItemSizeGuard) {
    attrProto.__threeLiveItemSizeGuard = true;
    const origGetY = attrProto.getY;
    const origGetZ = attrProto.getZ;
    const origGetW = attrProto.getW;
    attrProto.getY = function safeGetY(index: number) {
      return this.itemSize < 2 ? 0 : origGetY.call(this, index);
    };
    attrProto.getZ = function safeGetZ(index: number) {
      return this.itemSize < 3 ? 0 : origGetZ.call(this, index);
    };
    attrProto.getW = function safeGetW(index: number) {
      return this.itemSize < 4 ? 0 : origGetW.call(this, index);
    };
  }
}

const origReflectConstruct = Reflect.construct;

/**
 * Allocates an empty `BufferGeometry` instance whose prototype matches `ctor`
 * (e.g., `new.target` in a `Safe*Geometry` subclass) so native Rust primitive
 * hooks never waste work building and discarding a dummy JS mesh via `super()`.
 */
function allocNativeGeometry<T extends RawThree.BufferGeometry>(
  // tslint:disable-next-line:ban-types
  ctor: Function,
  type: string,
  parameters: Record<string, unknown>,
): T {
  const self = origReflectConstruct(RawThree.BufferGeometry, [], ctor) as T & {
    type: string;
    parameters: Record<string, unknown>;
  };
  self.type = type;
  self.parameters = parameters;
  return self;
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

function setSegmentedBoxMaterialGroups(
  geo: RawThree.BufferGeometry,
  ws: number,
  hs: number,
  ds: number,
): void {
  geo.clearGroups();
  const cX = ds * hs * 6;
  const cY = ws * ds * 6;
  const cZ = ws * hs * 6;
  let start = 0;
  geo.addGroup(start, cX, 0); start += cX;
  geo.addGroup(start, cX, 1); start += cX;
  geo.addGroup(start, cY, 2); start += cY;
  geo.addGroup(start, cY, 3); start += cY;
  geo.addGroup(start, cZ, 4); start += cZ;
  geo.addGroup(start, cZ, 5);
}

function scaleSegmentedBoxWorldUvs(
  arr: Float32Array,
  width: number,
  height: number,
  depth: number,
  ws: number,
  hs: number,
  ds: number,
): void {
  // Three.js BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z.
  const uw = Math.abs(width);
  const uh = Math.abs(height);
  const ud = Math.abs(depth);
  const cX = (ds + 1) * (hs + 1);
  const cY = (ws + 1) * (ds + 1);
  const cZ = (ws + 1) * (hs + 1);
  const counts = [cX, cX, cY, cY, cZ, cZ];
  const suArr = [ud, ud, uw, uw, uw, uw];
  const svArr = [uh, uh, ud, ud, uh, uh];
  let vOff = 0;
  for (let f = 0; f < 6; f++) {
    const su = suArr[f]!;
    const sv = svArr[f]!;
    const cnt = counts[f]!;
    for (let i = 0; i < cnt; i++) {
      const idx2 = (vOff + i) * 2;
      arr[idx2] *= su;
      arr[idx2 + 1] *= sv;
    }
    vOff += cnt;
  }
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
    const isUnitSeg = ws === 1 && hs === 1 && ds === 1;
    const nativeFn = isUnitSeg
      ? getNativeHook('__three_live_native_box__')
      : getNativeHook('__three_live_native_box_segmented__');

    if (nativeFn) {
      const self = allocNativeGeometry<SafeBoxGeometry>(
        new.target,
        'BoxGeometry',
        {
          width,
          height,
          depth,
          widthSegments: ws,
          heightSegments: hs,
          depthSegments: ds,
        },
      );
      const native = isUnitSeg
        ? nativeFn(width, height, depth)
        : nativeFn(width, height, depth, ws, hs, ds);
      let uvs: Float32Array = native.uvs;
      if (worldUv && uvs) {
        if (isUnitSeg && uvs.length >= 48) {
          const uw = Math.abs(width);
          const uh = Math.abs(height);
          const ud = Math.abs(depth);
          const suArr = [uw, uw, uw, uw, ud, ud];
          const svArr = [uh, uh, ud, ud, uh, uh];
          const scaled = new Float32Array(uvs.length);
          for (let f = 0; f < 6; f++) {
            const su = suArr[f]!;
            const sv = svArr[f]!;
            const base = f * 8;
            for (let k = 0; k < 8; k += 2) {
              scaled[base + k] = uvs[base + k] * su;
              scaled[base + k + 1] = uvs[base + k + 1] * sv;
            }
          }
          uvs = scaled;
        } else if (!isUnitSeg) {
          scaleSegmentedBoxWorldUvs(uvs, width, height, depth, ws, hs, ds);
        }
      }
      populateGeometryFromBuffers(
        self,
        native.positions,
        native.normals,
        uvs,
        native.indices,
      );
      if (isUnitSeg) {
        setBoxMaterialGroups(self);
      } else {
        setSegmentedBoxMaterialGroups(self, ws, hs, ds);
      }
      return self;
    }

    super(width, height, depth, ws, hs, ds);
    if (worldUv) {
      const uvAttr = this.getAttribute('uv');
      if (uvAttr && uvAttr.array) {
        scaleSegmentedBoxWorldUvs(
          uvAttr.array as Float32Array,
          width,
          height,
          depth,
          ws,
          hs,
          ds,
        );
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
      const self = allocNativeGeometry<SafePlaneGeometry>(
        new.target,
        'PlaneGeometry',
        {width, height, widthSegments: ws, heightSegments: hs},
      );
      const native = nativeFn(width, height, ws, hs);
      populateGeometryFromBuffers(
        self,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return self;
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
      const self = allocNativeGeometry<SafeSphereGeometry>(
        new.target,
        'SphereGeometry',
        {
          radius,
          widthSegments: ws,
          heightSegments: hs,
          phiStart,
          phiLength,
          thetaStart,
          thetaLength,
        },
      );
      const native = nativeFn(radius, ws, hs);
      populateGeometryFromBuffers(
        self,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return self;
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
      const effRs = Math.min(2048, rs);
      const self = allocNativeGeometry<SafeCylinderGeometry>(
        new.target,
        'CylinderGeometry',
        {
          radiusTop,
          radiusBottom,
          height,
          radialSegments: rs,
          heightSegments: hs,
          openEnded,
          thetaStart,
          thetaLength,
        },
      );
      const native = nativeFn(radiusTop, radiusBottom, height, effRs);
      populateGeometryFromBuffers(
        self,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      self.clearGroups();
      const torsoCount =
        ((radiusTop > 0 ? 1 : 0) + (radiusBottom > 0 ? 1 : 0)) * effRs * 3;
      self.addGroup(0, torsoCount, 0);
      let capStart = torsoCount;
      if (radiusTop > 0) {
        self.addGroup(capStart, effRs * 3, 1);
        capStart += effRs * 3;
      }
      if (radiusBottom > 0) {
        self.addGroup(capStart, effRs * 3, 2);
      }
      return self;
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
      const self = allocNativeGeometry<SafeTorusGeometry>(
        new.target,
        'TorusGeometry',
        {radius, tube, radialSegments: rs, tubularSegments: ts, arc},
      );
      const native = nativeFn(radius, tube, rs, ts, arc);
      populateGeometryFromBuffers(
        self,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return self;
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
      const self = allocNativeGeometry<SafeTorusKnotGeometry>(
        new.target,
        'TorusKnotGeometry',
        {radius, tube, tubularSegments: ts, radialSegments: rs, p, q},
      );
      const native = nativeFn(radius, tube, ts, rs, p, q);
      populateGeometryFromBuffers(
        self,
        native.positions,
        native.normals,
        native.uvs,
        native.indices,
      );
      return self;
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

export class SafeCapsuleGeometry extends RawThree.CapsuleGeometry {
  constructor(
    radius = 1,
    length = 1,
    capSegments = 4,
    radialSegments = 8,
  ) {
    const cs = Math.max(1, Math.floor(capSegments));
    const rs = Math.max(3, Math.floor(radialSegments));
    const pts = cs * 2 + 2;
    assertVertexBudget((rs + 1) * pts, 'CapsuleGeometry');
    assertIndexBudget(rs * (pts - 1) * 6, 'CapsuleGeometry');
    super(radius, length, cs, rs);
  }
}

export class SafeRingGeometry extends RawThree.RingGeometry {
  constructor(
    innerRadius = 0.5,
    outerRadius = 1,
    thetaSegments = 32,
    phiSegments = 1,
    thetaStart = 0,
    thetaLength = Math.PI * 2,
  ) {
    const ts = Math.max(3, Math.floor(thetaSegments));
    const ps = Math.max(1, Math.floor(phiSegments));
    assertVertexBudget((ts + 1) * (ps + 1), 'RingGeometry');
    assertIndexBudget(ts * ps * 6, 'RingGeometry');
    super(innerRadius, outerRadius, ts, ps, thetaStart, thetaLength);
  }
}

export class SafeCircleGeometry extends RawThree.CircleGeometry {
  constructor(
    radius = 1,
    segments = 32,
    thetaStart = 0,
    thetaLength = Math.PI * 2,
  ) {
    const s = Math.max(3, Math.floor(segments));
    assertVertexBudget(s + 2, 'CircleGeometry');
    assertIndexBudget(s * 3, 'CircleGeometry');
    super(radius, s, thetaStart, thetaLength);
  }
}

let object3DPatched = false;
export function installObject3DGuards(): void {
  if (object3DPatched) return;
  object3DPatched = true;
  const proto = RawThree.Object3D.prototype as any;
  const origLookAt = proto.lookAt;
  proto.lookAt = function guardedLookAt(x: any, y?: number, z?: number) {
    const tx = x && typeof x === 'object' ? Number(x.x) || 0 : Number(x) || 0;
    const ty = x && typeof x === 'object' ? Number(x.y) || 0 : Number(y) || 0;
    const tz = x && typeof x === 'object' ? Number(x.z) || 0 : Number(z) || 0;
    if (this.target instanceof RawThree.Vector3) {
      this.target.set(tx, ty, tz);
    } else if (this.target?.position instanceof RawThree.Vector3) {
      this.target.position.set(tx, ty, tz);
    }
    return origLookAt.call(this, x, y, z);
  };

  // Track explicit castShadow / receiveShadow assignments so glTF lowering
  // preserves explicit `receiveShadow = false` opt-outs on shadow casters.
  Object.defineProperty(proto, 'castShadow', {
    configurable: true,
    enumerable: true,
    get() {
      return Boolean(this._castShdVal);
    },
    set(v: boolean) {
      if (this._castShdInit) this._castShdSet = true;
      else this._castShdInit = true;
      this._castShdVal = Boolean(v);
    },
  });
  Object.defineProperty(proto, 'receiveShadow', {
    configurable: true,
    enumerable: true,
    get() {
      return Boolean(this._recvShdVal);
    },
    set(v: boolean) {
      if (this._recvShdInit) this._recvShdSet = true;
      else this._recvShdInit = true;
      this._recvShdVal = Boolean(v);
    },
  });

  // Preserve Three-Live PCSS `LightShadow.lightSize` (default 0.15 m) and fix
  // upstream Three.js `LightShadow.copy()` omitting `normalBias`.
  const shadowProto = RawThree.LightShadow.prototype as any;
  if (shadowProto.lightSize === undefined) {
    shadowProto.lightSize = 0.15;
    const origShadowCopy = shadowProto.copy;
    shadowProto.copy = function patchedShadowCopy(source: any) {
      origShadowCopy.call(this, source);
      if (typeof source?.normalBias === 'number') {
        this.normalBias = source.normalBias;
      }
      if (typeof source?.lightSize === 'number') {
        this.lightSize = source.lightSize;
      }
      return this;
    };
  }

  // Allow optional `target` in `Box3.getCenter()` / `Box3.getSize()` for
  // ergonomics with Three-Live procedural scripts and legacy LLM code.
  const box3Proto = RawThree.Box3.prototype as any;
  if (!box3Proto.__threeLiveOptionalTargetPatched) {
    box3Proto.__threeLiveOptionalTargetPatched = true;
    const origGetCenter = box3Proto.getCenter;
    const origGetSize = box3Proto.getSize;
    box3Proto.getCenter = function patchedGetCenter(target?: RawThree.Vector3) {
      return origGetCenter.call(this, target ?? new RawThree.Vector3());
    };
    box3Proto.getSize = function patchedGetSize(target?: RawThree.Vector3) {
      return origGetSize.call(this, target ?? new RawThree.Vector3());
    };
  }

  // Track explicit `vertexColors: false` and `emissive` across ALL Three.js
  // Material subclasses (MeshBasicMaterial, MeshLambertMaterial, etc.) so
  // glTF/USDZ COLOR_0 and emissive lowering match Three-Live parity rules.
  const matProto = RawThree.Material.prototype as any;
  if (!matProto.__threeLiveSetValuesPatched) {
    matProto.__threeLiveSetValuesPatched = true;
    const origSetValues = matProto.setValues;
    matProto.setValues = function patchedSetValues(values: any) {
      if (values && typeof values === 'object') {
        if (values.vertexColors === false) this._vcExplicitFalse = true;
        else if (values.vertexColors === true) this._vcExplicitFalse = false;
        if (values.emissive !== undefined) this._em = true;
      }
      return origSetValues.call(this, values);
    };
  }
}

/**
 * Backward-compatible `MeshStandardMaterial` subclass:
 * - Preserves optional PBR extension fields (`clearcoat`, `clearcoatRoughness`,
 *   `transmission`, `ior`, `thickness`, `iridescence`) when passed by legacy
 *   Three-Live scripts.
 * - Defaults `side` to `DoubleSide` (`doubleSided = true`) unless `side` or
 *   `doubleSided: false` was explicitly passed, matching Three-Live's backface-safe
 *   default while honoring explicit `side: THREE.FrontSide`.
 * - Tracks `_em` (explicit `emissive`) and `_vcExplicitFalse` (`vertexColors: false`).
 */
export class SafeMeshStandardMaterial extends RawThree.MeshStandardMaterial {
  public _em = false;
  public _vcExplicitFalse = false;
  public doubleSided = true;
  public clearcoat?: number;
  public clearcoatRoughness?: number;
  public transmission?: number;
  public ior?: number;
  public thickness?: number;
  public iridescence?: number;

  constructor(params?: Record<string, any>) {
    if (!params) {
      super();
      this.side = RawThree.DoubleSide;
      this.doubleSided = true;
      return;
    }
    const extra: Record<string, any> = {};
    const stdParams: Record<string, any> = {};
    for (const k of Object.keys(params)) {
      if (
        k === 'clearcoat' ||
        k === 'clearcoatRoughness' ||
        k === 'transmission' ||
        k === 'ior' ||
        k === 'thickness' ||
        k === 'iridescence' ||
        k === 'doubleSided'
      ) {
        extra[k] = params[k];
      } else {
        stdParams[k] = params[k];
      }
    }
    super(stdParams);
    if (params.emissive !== undefined) this._em = true;
    if (params.vertexColors === false) this._vcExplicitFalse = true;
    if (params.roughnessMap && params.roughness === undefined) {
      this.roughness = 1.0;
    }
    if (params.metalnessMap && params.metalness === undefined) {
      this.metalness = 1.0;
    }
    if (params.side === undefined) {
      if (params.doubleSided === false) {
        this.side = RawThree.FrontSide;
        this.doubleSided = false;
      } else {
        this.side = RawThree.DoubleSide;
        this.doubleSided = true;
      }
    } else {
      this.doubleSided = this.side === RawThree.DoubleSide;
    }
    for (const k of Object.keys(extra)) {
      if (k !== 'doubleSided') (this as any)[k] = extra[k];
    }
  }

  override copy(source: this): this {
    super.copy(source);
    this._em = Boolean((source as any)._em);
    this._vcExplicitFalse = Boolean((source as any)._vcExplicitFalse);
    this.doubleSided = this.side === RawThree.DoubleSide;
    for (const k of [
      'clearcoat',
      'clearcoatRoughness',
      'transmission',
      'ior',
      'thickness',
      'iridescence',
    ]) {
      if ((source as any)[k] !== undefined) {
        (this as any)[k] = (source as any)[k];
      }
    }
    return this;
  }
}

export class SafeMeshPhysicalMaterial extends RawThree.MeshPhysicalMaterial {
  public _em = false;
  public _vcExplicitFalse = false;
  public doubleSided = true;

  constructor(params?: Record<string, any>) {
    if (!params) {
      super();
      this.side = RawThree.DoubleSide;
      this.doubleSided = true;
      return;
    }
    const physParams: Record<string, any> = {};
    for (const k of Object.keys(params)) {
      if (k !== 'doubleSided') physParams[k] = params[k];
    }
    super(physParams);
    if (params.emissive !== undefined) this._em = true;
    if (params.vertexColors === false) this._vcExplicitFalse = true;
    if (params.roughnessMap && params.roughness === undefined) {
      this.roughness = 1.0;
    }
    if (params.metalnessMap && params.metalness === undefined) {
      this.metalness = 1.0;
    }
    if (params.side === undefined) {
      if (params.doubleSided === false) {
        this.side = RawThree.FrontSide;
        this.doubleSided = false;
      } else {
        this.side = RawThree.DoubleSide;
        this.doubleSided = true;
      }
    } else {
      this.doubleSided = this.side === RawThree.DoubleSide;
    }
  }

  override copy(source: this): this {
    super.copy(source);
    this._em = Boolean((source as any)._em);
    this._vcExplicitFalse = Boolean((source as any)._vcExplicitFalse);
    this.doubleSided = this.side === RawThree.DoubleSide;
    return this;
  }
}

/**
 * `ShaderMaterial` / `RawShaderMaterial` subclassing `SafeMeshStandardMaterial`
 * so `mat instanceof THREE.MeshStandardMaterial` is `true` while emitting `TL112`.
 */
export class SafeShaderMaterial extends SafeMeshStandardMaterial {
  public readonly isShaderMaterial = true;
  public uniforms: Record<string, {value: unknown}>;
  public vertexShader: string;
  public fragmentShader: string;
  public glslVersion: string | null = null;

  constructor(params: Record<string, any> = {}, raw = false) {
    const u = params.uniforms ?? {};
    const inferredColor =
      u.color?.value ?? u.uColor?.value ?? u.baseColor?.value ?? params.color;
    super({
      ...(inferredColor !== undefined
        ? {
            color:
              inferredColor instanceof RawThree.Color
                ? inferredColor
                : new RawThree.Color(inferredColor),
          }
        : {}),
      transparent: Boolean(params.transparent),
      opacity: typeof params.opacity === 'number' ? params.opacity : 1,
      ...(params.side !== undefined ? {side: params.side} : {}),
      wireframe: Boolean(params.wireframe),
    });
    const symbol = raw ? 'RawShaderMaterial' : 'ShaderMaterial';
    this.type = symbol;
    this.uniforms = u;
    this.vertexShader = String(params.vertexShader ?? '');
    this.fragmentShader = String(params.fragmentShader ?? '');
    if (params.glslVersion !== undefined) {
      this.glslVersion = params.glslVersion;
    }
    // Three.js ShaderMaterial defines (not MeshStandardMaterial's `STANDARD`).
    this.defines =
      params.defines && typeof params.defines === 'object' ? {...params.defines} : {};
    if (params.blending !== undefined) {
      this.blending = params.blending;
    }
    const cleanFs = this.fragmentShader
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .trim();
    const cleanVs = this.vertexShader
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .trim();
    const hasCustomBody =
      (cleanFs.length > 0 &&
        (/\bgl_FragColor\b/.test(cleanFs) ||
          /\bout\s+(?:(?:highp|mediump|lowp)\s+)?vec4\b/.test(cleanFs) ||
          /\bdiscard\b|\btexture2D\b|\btexture\b|\bdFdx\b|\bdFdy\b|\bwhile\b/.test(
            cleanFs,
          ))) ||
      (cleanVs.length > 0 && /\bgl_Position\b/.test(cleanVs));
    if (!hasCustomBody) {
      recordAuthorDiagnostic({
        code: 'TL112',
        severity: 'warning',
        symbol,
        message: `THREE.${symbol} uses custom GLSL shaders that cannot compile to Android Filament or Apple RealityKit (degraded to MeshStandardMaterial PBR fallback).`,
        hint: 'Use THREE.TSL (loop-free node materials) for cross-platform procedural shaders.',
      });
    }
  }
}

export class SafeRawShaderMaterial extends SafeShaderMaterial {
  public readonly isRawShaderMaterial = true;
  constructor(params: Record<string, any> = {}) {
    super(params, true);
  }
}

export class SafePerspectiveCamera extends RawThree.PerspectiveCamera {
  public target: RawThree.Vector3 = new RawThree.Vector3(0, 0, 0);
  constructor(fov = 45, aspect = 1, near = 0.1, far = 1000) {
    super(fov, aspect, near, far);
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

export class SafeTexture extends RawThree.Texture {
  private _width = 0;
  private _height = 0;
  public avgColor?: [number, number, number, number];
  private _imgFallback: any = null;

  override get width(): number {
    return this._width || Number(this.image?.width ?? 0) || 0;
  }
  override set width(v: number) {
    this._width = Number(v) || 0;
  }

  override get height(): number {
    return this._height || Number(this.image?.height ?? 0) || 0;
  }
  override set height(v: number) {
    this._height = Number(v) || 0;
  }

  constructor(
    image?: any,
    mapping?: RawThree.Mapping,
    wrapS: RawThree.Wrapping = RawThree.RepeatWrapping,
    wrapT: RawThree.Wrapping = RawThree.RepeatWrapping,
    magFilter?: RawThree.MagnificationTextureFilter,
    minFilter?: RawThree.MinificationTextureFilter,
    format?: RawThree.PixelFormat,
    type?: RawThree.TextureDataType,
    anisotropy?: number,
    colorSpace?: RawThree.ColorSpace,
  ) {
    const isStr = typeof image === 'string';
    super(
      isStr ? null : image,
      mapping,
      wrapS,
      wrapT,
      magFilter,
      minFilter,
      format,
      type,
      anisotropy,
      colorSpace,
    );
    if (isStr) {
      (this as any).source = image;
      this.userData = {...this.userData, sourceUri: image};
    } else if (image && typeof image === 'object') {
      this._imgFallback = image;
      if (typeof image.width === 'number') this.width = image.width;
      if (typeof image.height === 'number') this.height = image.height;
    }
  }

  override get image(): any {
    if (this._imgFallback !== null && this._imgFallback !== undefined) {
      return this._imgFallback;
    }
    const desc = Object.getOwnPropertyDescriptor(this, 'source');
    const s = desc ? desc.value : undefined;
    return s && typeof s === 'object' ? s.data : null;
  }

  override set image(value: any) {
    this._imgFallback = value;
    const desc = Object.getOwnPropertyDescriptor(this, 'source');
    const s = desc ? desc.value : undefined;
    if (s && typeof s === 'object') {
      s.data = value;
    }
  }

  override copy(source: this): this {
    super.copy(source);
    // Avoid triggering lazy `CanvasTexture.source` / `avgColor` PNG encoding during
    // `clone()` (e.g. `withRepeat()` on deferred procedural presets) unless already set.
    // tslint:disable-next-line:no-any Inspect CanvasTexture internal backing flags.
    const sc = source as any;
    const isLazyCanvas = Boolean(sc.isCanvasTexture) && !sc._ms;
    if (!isLazyCanvas && typeof sc.source === 'string') {
      (this as any).source = sc.source;
    }
    if (sc._imgFallback !== undefined) {
      this._imgFallback = sc._imgFallback;
    }
    if ((!isLazyCanvas || sc._cs) && source.avgColor) {
      this.avgColor = [...source.avgColor];
    }
    this.width = source.width;
    this.height = source.height;
    return this;
  }
}

export class SafeDataTexture extends RawThree.DataTexture {
  public avgColor: [number, number, number, number] = [1, 1, 1, 1];
  private _width = 0;
  private _height = 0;
  private _imgObj: {data: any; width: number; height: number};
  private _sig = 0;

  override get width(): number {
    return this._width || Number(this._imgObj?.width ?? 0) || 0;
  }
  override set width(v: number) {
    this._width = Number(v) || 0;
  }

  override get height(): number {
    return this._height || Number(this._imgObj?.height ?? 0) || 0;
  }
  override set height(v: number) {
    this._height = Number(v) || 0;
  }

  constructor(
    data?: BufferSource | ArrayLike<number> | null,
    width = 1,
    height = 1,
    format: RawThree.PixelFormat = RawThree.RGBAFormat,
    type: RawThree.TextureDataType = RawThree.UnsignedByteType,
    mapping?: RawThree.Mapping,
    wrapS: RawThree.Wrapping = RawThree.RepeatWrapping,
    wrapT: RawThree.Wrapping = RawThree.RepeatWrapping,
    magFilter: RawThree.MagnificationTextureFilter = RawThree.NearestFilter,
    minFilter: RawThree.MinificationTextureFilter = RawThree.NearestFilter,
    anisotropy = 1,
    colorSpace: RawThree.ColorSpace = RawThree.NoColorSpace,
  ) {
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width < 1 ||
      height < 1 ||
      width > securityLimits.maxTextureDimension ||
      height > securityLimits.maxTextureDimension
    ) {
      throw new Error(
        `SecurityError: DataTexture dimensions (${String(width)}x${String(height)}) exceed SECURITY_3D_MAX_TEXTURE_DIMENSION (${securityLimits.maxTextureDimension}).`,
      );
    }
    const w = Math.floor(width);
    const h = Math.floor(height);
    super(
      (data as BufferSource | null) ?? null,
      w,
      h,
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
    this.width = w;
    this.height = h;
    this._imgObj = {data: data ?? null, width: w, height: h};
    this._encode();
  }

  override get image(): {data: any; width: number; height: number} {
    const s = (this as any).source;
    if (s && typeof s === 'object' && s.data) return s.data;
    return this._imgObj;
  }

  override set image(value: {data: any; width: number; height: number}) {
    this._imgObj = value;
    const s = (this as any).source;
    if (s && typeof s === 'object') {
      s.data = value;
    }
  }

  override set needsUpdate(v: boolean) {
    if (v) {
      this._encode();
      const s = (this as any).source;
      if (s && typeof s === 'object') {
        s.needsUpdate = true;
      }
    }
  }

  override clone(): this {
    const c = super.clone();
    if (typeof (this as any).source === 'string') {
      (c as any).source = (this as any).source;
    }
    (c as any)._imgObj = this._imgObj;
    c.avgColor = [...this.avgColor];
    c.width = this.width;
    c.height = this.height;
    return c;
  }

  private _encode(): void {
    const img = this._imgObj;
    const raw = img?.data as ArrayLike<number> | null | undefined;
    const w = Math.max(0, Math.floor(Number(img?.width ?? this.width) || 0));
    const h = Math.max(0, Math.floor(Number(img?.height ?? this.height) || 0));
    if (
      !raw ||
      !w ||
      !h ||
      w > securityLimits.maxTextureDimension ||
      h > securityLimits.maxTextureDimension
    ) {
      (this as any).source = '';
      this.userData = {...this.userData, sourceUri: ''};
      return;
    }
    const fmt = this.format;
    const channels =
      fmt === RawThree.RedFormat ||
      fmt === RawThree.AlphaFormat ||
      fmt === 1024
        ? 1
        : fmt === RawThree.RGFormat || fmt === 1025
          ? 2
          : fmt === 1022
            ? 3
            : 4;
    const isFloat =
      this.type === RawThree.FloatType ||
      raw instanceof Float32Array ||
      raw instanceof Float64Array;
    const pxCount = w * h;
    if (raw.length < pxCount * channels) {
      (this as any).source = '';
      this.userData = {...this.userData, sourceUri: ''};
      return;
    }
    // Lightweight signature check to avoid redundant re-encoding.
    const step = Math.max(1, Math.floor(raw.length / 32));
    let sig = (w * 73856093) ^ (h * 19349663) ^ (channels * 83492791);
    for (let i = 0; i < raw.length; i += step) {
      sig = ((sig << 5) - sig + Math.round((Number(raw[i]) || 0) * 255)) | 0;
    }
    if (sig === this._sig && typeof (this as any).source === 'string' && (this as any).source) {
      return;
    }
    this._sig = sig;

    let rgba: Uint8Array;
    if (channels === 4 && !isFloat && raw instanceof Uint8Array) {
      rgba = raw;
    } else {
      rgba = new Uint8Array(pxCount * 4);
      const scale = isFloat ? 255 : 1;
      for (let i = 0; i < pxCount; i++) {
        const si = i * channels;
        const di = i * 4;
        const v0 = Math.max(0, Math.min(255, Math.round((Number(raw[si]) || 0) * scale)));
        if (channels === 1) {
          rgba[di] = v0;
          rgba[di + 1] = v0;
          rgba[di + 2] = v0;
          rgba[di + 3] = 255;
        } else if (channels === 2) {
          const v1 = Math.max(0, Math.min(255, Math.round((Number(raw[si + 1]) || 0) * scale)));
          rgba[di] = v0;
          rgba[di + 1] = v1;
          rgba[di + 2] = 0;
          rgba[di + 3] = 255;
        } else if (channels === 3) {
          const v1 = Math.max(0, Math.min(255, Math.round((Number(raw[si + 1]) || 0) * scale)));
          const v2 = Math.max(0, Math.min(255, Math.round((Number(raw[si + 2]) || 0) * scale)));
          rgba[di] = v0;
          rgba[di + 1] = v1;
          rgba[di + 2] = v2;
          rgba[di + 3] = 255;
        } else {
          const v1 = Math.max(0, Math.min(255, Math.round((Number(raw[si + 1]) || 0) * scale)));
          const v2 = Math.max(0, Math.min(255, Math.round((Number(raw[si + 2]) || 0) * scale)));
          const v3 = Math.max(0, Math.min(255, Math.round((Number(raw[si + 3]) || 0) * scale)));
          rgba[di] = v0;
          rgba[di + 1] = v1;
          rgba[di + 2] = v2;
          rgba[di + 3] = v3;
        }
      }
    }
    const isSrgb =
      this.colorSpace === RawThree.SRGBColorSpace || this.colorSpace === 'srgb';
    const encoded = encodeRgbaToPngDataUri(
      rgba,
      w,
      h,
      this.flipY,
      !isSrgb,
      securityLimits.maxTextureDimension,
    );
    this.avgColor = encoded.avgColor;
    (this as any).source = encoded.uri;
    (this as any)._autoEncodedUri = encoded.uri;
    this.userData = {...this.userData, sourceUri: encoded.uri};
  }
}

/**
 * Offline-safe `TextureLoader` shim:
 * - Inline `data:image/...` URIs and safe local asset paths (no scheme, no `..`)
 *   return a valid `SafeTexture` with `source` & `userData.sourceUri`.
 * - Remote `http(s)://`, `file://`, or `..` traversal paths emit `TL111` (and throw in strict mode).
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
    const isSafeDataUri = /^data:image\/(png|jpeg|jpg|webp|ktx2|avif)(;|,)/i.test(raw);
    const isSafeAssetPath =
      raw.length > 0 &&
      !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) &&
      !raw.startsWith('//') &&
      !raw.includes('..') &&
      !raw.includes('\\');
    if (isSafeDataUri || isSafeAssetPath) {
      const tex = new SafeTexture(raw);
      onLoad?.(tex);
      return tex;
    }
    const message = `Disallowed texture URI in THREE.TextureLoader.load('${raw.slice(0, 64)}'): external URLs, file:// paths, and path traversal are blocked in the offline sandbox.`;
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
      return new SafeTexture();
    }
    if (this.strict) throw err;
    return new SafeTexture();
  }
}

/**
 * Boilerplate-compatible `WebGLRenderer` capture shim:
 * Supports standard LLM Three.js boilerplate (`setSize`, `setPixelRatio`,
 * `setClearColor`, `shadowMap`, `toneMapping`, `render(scene, camera)`,
 * `dispose`) while throwing `TL111` on genuinely unsupported low-level WebGL
 * methods (`setRenderTarget`, `readRenderTargetPixels`, `compile`, `getContext`).
 */
const WRAPPED_MIXER_ACTIONS = new WeakSet<object>();

export class TrackedAnimationMixer extends RawThree.AnimationMixer {
  public override clipAction(
    clip: RawThree.AnimationClip,
    optionalRoot?: RawThree.Object3D | RawThree.AnimationObjectGroup,
    blendMode?: RawThree.AnimationBlendMode,
  ): RawThree.AnimationAction {
    const action = super.clipAction(clip, optionalRoot, blendMode);
    if (action) {
      const resolvedClip =
        typeof (action as any).getClip === 'function'
          ? (action as any).getClip()
          : clip;
      if (resolvedClip && typeof resolvedClip === 'object') {
        recordMixerAction({
          mixer: this,
          action,
          clip: resolvedClip,
          root: optionalRoot ?? this.getRoot(),
        });
        if (!WRAPPED_MIXER_ACTIONS.has(action)) {
          WRAPPED_MIXER_ACTIONS.add(action);
          for (const method of ['play', 'stop'] as const) {
            const orig = (action as unknown as Record<string, unknown>)[method];
            if (typeof orig === 'function') {
              Object.defineProperty(action, method, {
                configurable: true,
                writable: true,
                value(...args: unknown[]) {
                  recordCallbackMixerCall(method, resolvedClip, action);
                  return (orig as (...a: unknown[]) => unknown).apply(action, args);
                },
              });
            }
          }
        }
      }
    }
    return action;
  }
}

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
  public setAnimationLoop(cb: ((time: number) => void) | null): this {
    if (typeof cb === 'function') {
      setRafCallback(cb, true);
    } else if (cb === null) {
      setRafCallback(null);
    }
    return this;
  }
  public clear(): this {
    return this;
  }
  public dispose(): void {}

  public render(scene: RawThree.Scene, camera?: RawThree.Camera): void {
    this.capturedScene = scene;
    this.capturedCamera = camera ?? null;
    setCapturedScene(scene, camera);
    if (isInStep()) return;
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

function fmtCameraNum(v: number): string {
  const rounded = Math.abs(v) < 1e-9 ? 0 : Number(v.toFixed(6));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function clampFinite(v: number, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function throwOrWarnUnsupported(
  strict: boolean,
  symbol: string,
  message: string,
  hint: string,
): void {
  recordAuthorDiagnostic({
    code: 'TL111',
    severity: strict ? 'error' : 'warning',
    symbol,
    message,
    hint,
  });
  if (strict) {
    throw new ThreeLiveUnsupportedAPIError('TL111', message, hint, symbol);
  }
}

/** Three.js defaults of OrbitControls options without an exact lowering. */
const ORBIT_FEEL_DEFAULTS: Record<string, unknown> = {
  enableDamping: false,
  dampingFactor: 0.05,
  rotateSpeed: 1,
  keyRotateSpeed: 1,
  zoomSpeed: 1,
  panSpeed: 1,
  keyPanSpeed: 7,
  screenSpacePanning: true,
  zoomToCursor: false,
  minZoom: 0,
  maxZoom: Infinity,
  // Applied exactly by update() (static pose); interactive pan limits are TL114.
  minTargetRadius: 0,
  maxTargetRadius: Infinity,
  mouseButtons: {LEFT: 0, MIDDLE: 1, RIGHT: 2},
  touches: {ONE: 0, TWO: 2},
  keys: {LEFT: 'ArrowLeft', UP: 'ArrowUp', RIGHT: 'ArrowRight', BOTTOM: 'ArrowDown'},
};

const ORBIT_LOSSLESS_DIAG = {
  code: 'TL115',
  severity: 'warning',
  symbol: 'OrbitControls',
  message: 'THREE.OrbitControls lowered losslessly to scenes[0].extras.threeLive.cameraOptions.',
  hint: 'Host viewers apply these defaults automatically; you can also configure <three-live camera-target min-camera-orbit max-camera-orbit auto-rotate rotation-per-second camera-controls disable-pan disable-zoom> directly.',
} as const;

/** Shallow value equality (binding maps such as `mouseButtons` compare by entries). */
function sameOption(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

/**
 * Lossless headless lowering wrapper for `THREE.OrbitControls`.
 *
 * Maps static orbit constraints & interaction toggles 1:1 onto
 * `scenes[0].extras.threeLive.cameraOptions` (and USDZ root `customData`) while
 * applying `camera.lookAt(target)` on the glTF camera node and emitting `TL115`.
 * Runtime event handlers (`addEventListener`, `listenToKeyEvents`, `saveState`)
 * throw `TL111` immediately.
 */
export class SafeOrbitControls implements TrackedOrbitControls {
  // tslint:disable-next-line:no-any
  public readonly object: any;
  // tslint:disable-next-line:no-any
  public readonly domElement: any;
  public readonly createdSeq: number;
  private readonly _strict: boolean;
  private _enableRotate = true;
  /** Interaction-feel / binding / ortho-zoom options (see `ORBIT_FEEL_DEFAULTS`). */
  private readonly _feel: Record<string, unknown> = {...ORBIT_FEEL_DEFAULTS};
  declare enableDamping: boolean;
  declare dampingFactor: number;
  declare rotateSpeed: number;
  declare keyRotateSpeed: number;
  declare minTargetRadius: number;
  declare maxTargetRadius: number;
  declare zoomSpeed: number;
  declare panSpeed: number;
  declare keyPanSpeed: number;
  declare screenSpacePanning: boolean;
  declare zoomToCursor: boolean;
  declare minZoom: number;
  declare maxZoom: number;
  private _target: RawThree.Vector3;
  private _targetTouched = false;
  private _minAzimuthAngle = -Infinity;
  private _maxAzimuthAngle = Infinity;
  private _minPolarAngle = 0;
  private _maxPolarAngle = Math.PI;
  private _minDistance = 0;
  private _maxDistance = Infinity;
  private _autoRotate = false;
  private _autoRotateSpeed = 2.0;
  private _enabled = true;
  private _enablePan = true;
  private _enableZoom = true;
  /** Focus point of the `minTargetRadius`/`maxTargetRadius` limits (as in Three.js). */
  public readonly cursor = new RawThree.Vector3();
  private readonly _touched = {
    minPolarAngle: false,
    maxPolarAngle: false,
    minDistance: false,
    autoRotate: false,
    autoRotateSpeed: false,
    enabled: false,
    enablePan: false,
    enableZoom: false,
  };

  // tslint:disable-next-line:no-any
  constructor(camera?: any, domElement?: any, strict = true) {
    this.object = camera ?? null;
    this.domElement = domElement ?? null;
    this._strict = strict;
    this.createdSeq = nextCompilerSeq();
    this._target = this._wrapTargetVector(new RawThree.Vector3(0, 0, 0));
    // Binding maps are live objects (as in Three.js) whose edits emit TL114.
    for (const key of ['mouseButtons', 'touches', 'keys']) {
      const map = {...(ORBIT_FEEL_DEFAULTS[key] as object)};
      this._feel[key] = new Proxy(map, {
        set: (t, k, v) => {
          if (typeof k === 'string' && !Object.is((t as Record<string, unknown>)[k], v)) {
            this._approx(`${key}.${k}`);
          }
          return Reflect.set(t, k, v);
        },
      });
    }
    recordAuthorDiagnostic(ORBIT_LOSSLESS_DIAG);
    // Diagnosing proxy: assignments to options this lowering does not know
    // about are reported instead of being silently accepted (INTERACT-9).
    const proxy = new Proxy(this, {
      set: (t, k, v) => {
        if (typeof k === 'string' && !(k in t)) {
          recordAuthorDiagnostic({
            code: 'TL114',
            severity: 'warning',
            symbol: `OrbitControls.${k}`,
            message: `OrbitControls.${k} is not a recognised OrbitControls option and is ignored by the export.`,
          });
        }
        return Reflect.set(t, k, v);
      },
    });
    recordOrbitControls(proxy);
    return proxy;
  }

  /** Retracts the "lowered losslessly" TL115 claim once any lossy diagnostic fires. */
  private _lossy(): void {
    replaceAuthorDiagnostic(ORBIT_LOSSLESS_DIAG, {
      ...ORBIT_LOSSLESS_DIAG,
      message:
        'THREE.OrbitControls lowered to scenes[0].extras.threeLive.cameraOptions with approximations (see the TL114/TL111 diagnostics).',
    });
  }

  /** TL114 for an interaction option the viewer only approximates. */
  private _approx(key: string, message?: string): void {
    this._lossy();
    recordAuthorDiagnostic({
      code: 'TL114',
      severity: 'warning',
      symbol: `OrbitControls.${key}`,
      message: message ?? `OrbitControls.${key} is approximated by the viewer's own gesture handling.`,
    });
  }

  private _wrapTargetVector(vec: RawThree.Vector3): RawThree.Vector3 {
    const self = this;
    let vx = vec.x;
    let vy = vec.y;
    let vz = vec.z;
    Object.defineProperties(vec, {
      x: {
        configurable: true,
        enumerable: true,
        get: () => vx,
        set: (v: number) => {
          self._targetTouched = true;
          vx = v;
        },
      },
      y: {
        configurable: true,
        enumerable: true,
        get: () => vy,
        set: (v: number) => {
          self._targetTouched = true;
          vy = v;
        },
      },
      z: {
        configurable: true,
        enumerable: true,
        get: () => vz,
        set: (v: number) => {
          self._targetTouched = true;
          vz = v;
        },
      },
    });
    return vec;
  }

  // tslint:disable-next-line:no-any
  public get camera(): any {
    return this.object;
  }

  public get target(): RawThree.Vector3 {
    return this._target;
  }
  public set target(v: RawThree.Vector3) {
    this._targetTouched = true;
    if (v && typeof v === 'object') {
      this._target.set(
        Number((v as {x?: unknown}).x) || 0,
        Number((v as {y?: unknown}).y) || 0,
        Number((v as {z?: unknown}).z) || 0,
      );
    }
  }

  public get minAzimuthAngle(): number {
    return this._minAzimuthAngle;
  }
  public set minAzimuthAngle(v: number) {
    this._minAzimuthAngle = Number(v);
  }

  public get maxAzimuthAngle(): number {
    return this._maxAzimuthAngle;
  }
  public set maxAzimuthAngle(v: number) {
    this._maxAzimuthAngle = Number(v);
  }

  public get minPolarAngle(): number {
    return this._minPolarAngle;
  }
  public set minPolarAngle(v: number) {
    this._touched.minPolarAngle = true;
    this._minPolarAngle = Number(v);
  }

  public get maxPolarAngle(): number {
    return this._maxPolarAngle;
  }
  public set maxPolarAngle(v: number) {
    this._touched.maxPolarAngle = true;
    this._maxPolarAngle = Number(v);
  }

  public get minDistance(): number {
    return this._minDistance;
  }
  public set minDistance(v: number) {
    this._touched.minDistance = true;
    this._minDistance = Number(v);
  }

  public get maxDistance(): number {
    return this._maxDistance;
  }
  public set maxDistance(v: number) {
    this._maxDistance = Number(v);
  }

  public get autoRotate(): boolean {
    return this._autoRotate;
  }
  public set autoRotate(v: boolean) {
    this._touched.autoRotate = true;
    this._autoRotate = Boolean(v);
  }

  public get autoRotateSpeed(): number {
    return this._autoRotateSpeed;
  }
  public set autoRotateSpeed(v: number) {
    this._touched.autoRotateSpeed = true;
    this._autoRotateSpeed = Number(v);
  }

  public get enabled(): boolean {
    return this._enabled;
  }
  public set enabled(v: boolean) {
    this._touched.enabled = true;
    this._enabled = Boolean(v);
  }

  public get enablePan(): boolean {
    return this._enablePan;
  }
  public set enablePan(v: boolean) {
    this._touched.enablePan = true;
    this._enablePan = Boolean(v);
  }

  public get enableZoom(): boolean {
    return this._enableZoom;
  }
  public set enableZoom(v: boolean) {
    this._touched.enableZoom = true;
    this._enableZoom = Boolean(v);
  }

  /**
   * `enableRotate = false` is lowered exactly by locking the exported orbit to
   * the camera's current azimuth/polar angle (min == max cameraOrbit).
   */
  public get enableRotate(): boolean {
    return this._enableRotate;
  }
  public set enableRotate(v: boolean) {
    this._enableRotate = Boolean(v);
    if (!this._enableRotate && !this._spherical()) {
      this._lossy();
      throwOrWarnUnsupported(
        this._strict,
        'OrbitControls.enableRotate',
        'OrbitControls.enableRotate=false needs a camera to lock the orbit to.',
        'Pass the camera to new OrbitControls(camera).',
      );
    }
  }

  /**
   * Interaction-feel options (damping, speeds, gesture/key bindings) have no
   * exact cameraOptions mapping: non-default values emit TL114 rather than
   * being silently dropped (INTERACT-9). Orthographic zoom limits emit TL111
   * (they do nothing on perspective cameras, as in Three.js).
   */
  public _setFeel(key: string, v: unknown): void {
    const prev = this._feel[key];
    this._feel[key] = v;
    if (sameOption(prev, v)) return;
    if (key === 'minZoom' || key === 'maxZoom') {
      const cam = this.object;
      if (cam?.isOrthographicCamera || cam?.type === 'OrthographicCamera') {
        this._lossy();
        throwOrWarnUnsupported(
          this._strict,
          `OrbitControls.${key}`,
          `OrbitControls.${key} (orthographic zoom) has no Three-Live equivalent.`,
          'Use a PerspectiveCamera with min/maxDistance.',
        );
      }
      return;
    }
    this._approx(key);
  }

  /** Camera offset from target as a Y-up `Spherical` (+ the up-space quaternion). */
  private _spherical(): {sph: RawThree.Spherical; quat: RawThree.Quaternion; t: number[]} | null {
    const cam = this.object;
    const pos = cam?.position;
    if (!pos || !Number.isFinite(pos.x + pos.y + pos.z)) return null;
    const t = this.getTargetTuple();
    const quat = new RawThree.Quaternion();
    const up = cam.up;
    if (up && Number.isFinite(up.x + up.y + up.z) && up.x * up.x + up.y * up.y + up.z * up.z > 0) {
      quat.setFromUnitVectors(
        new RawThree.Vector3(up.x, up.y, up.z).normalize(),
        new RawThree.Vector3(0, 1, 0),
      );
    }
    const off = new RawThree.Vector3(pos.x - t[0]!, pos.y - t[1]!, pos.z - t[2]!).applyQuaternion(quat);
    return {sph: new RawThree.Spherical().setFromVector3(off), quat, t};
  }

  public applyLookAt(): void {
    const cam = this.object;
    if (cam && typeof cam.lookAt === 'function') {
      const tx = Number.isFinite(this._target.x) ? this._target.x : 0;
      const ty = Number.isFinite(this._target.y) ? this._target.y : 0;
      const tz = Number.isFinite(this._target.z) ? this._target.z : 0;
      cam.lookAt(tx, ty, tz);
    }
  }

  /**
   * Mirrors Three.js r161 `OrbitControls.update()` for a static pose: clamps
   * the camera's azimuth/polar angle/distance around the target to the
   * configured limits, writes the clamped position back, then looks at the
   * target (INTERACT-10). Pointer-driven deltas/damping never occur headless.
   */
  public update(): boolean {
    const r = this._spherical();
    const pos = this.object?.position;
    if (r && typeof pos?.set === 'function') {
      const {sph, quat} = r;
      // Limit the target's distance from `cursor` (Three.js clampLength).
      const c = this.cursor;
      const tv = new RawThree.Vector3(...r.t).sub(c);
      const len = tv.length();
      const maxTR = Number(this._feel['maxTargetRadius']);
      const clampedLen = Math.max(
        Number(this._feel['minTargetRadius']) || 0,
        Math.min(Number.isNaN(maxTR) ? Infinity : maxTR, len),
      );
      const targetMoved = clampedLen !== len;
      if (targetMoved) {
        tv.divideScalar(len || 1).multiplyScalar(clampedLen).add(c);
        this._target.set(tv.x, tv.y, tv.z);
      }
      const t = this.getTargetTuple();
      const [th0, ph0, r0] = [sph.theta, sph.phi, sph.radius];
      const PI = Math.PI;
      let min = this._minAzimuthAngle;
      let max = this._maxAzimuthAngle;
      if (Number.isFinite(min) && Number.isFinite(max)) {
        min += min < -PI ? 2 * PI : min > PI ? -2 * PI : 0;
        max += max < -PI ? 2 * PI : max > PI ? -2 * PI : 0;
        sph.theta =
          min <= max
            ? Math.max(min, Math.min(max, sph.theta))
            : sph.theta > (min + max) / 2
              ? Math.max(min, sph.theta)
              : Math.min(max, sph.theta);
      }
      sph.phi = Math.max(
        Number.isFinite(this._minPolarAngle) ? this._minPolarAngle : 0,
        Math.min(Number.isFinite(this._maxPolarAngle) ? this._maxPolarAngle : PI, sph.phi),
      );
      sph.makeSafe();
      sph.radius = Math.max(
        Number.isFinite(this._minDistance) ? this._minDistance : 0,
        Math.min(Number.isNaN(this._maxDistance) ? Infinity : this._maxDistance, sph.radius),
      );
      if (targetMoved || sph.theta !== th0 || sph.phi !== ph0 || sph.radius !== r0) {
        const off = new RawThree.Vector3().setFromSpherical(sph).applyQuaternion(quat.invert());
        pos.set(t[0]! + off.x, t[1]! + off.y, t[2]! + off.z);
      }
    }
    this.applyLookAt();
    return true;
  }

  public dispose(): void {}

  public getTargetTuple(): [number, number, number] {
    return [
      Number.isFinite(this._target.x) ? this._target.x : 0,
      Number.isFinite(this._target.y) ? this._target.y : 0,
      Number.isFinite(this._target.z) ? this._target.z : 0,
    ];
  }

  public toCameraOptionsExtra(): SceneCameraOptionsExtra {
    const out: SceneCameraOptionsExtra = {};
    const tx = Number.isFinite(this._target.x) ? this._target.x : 0;
    const ty = Number.isFinite(this._target.y) ? this._target.y : 0;
    const tz = Number.isFinite(this._target.z) ? this._target.z : 0;
    if (this._targetTouched || tx !== 0 || ty !== 0 || tz !== 0) {
      out.cameraTarget = `${fmtCameraNum(tx)}m ${fmtCameraNum(ty)}m ${fmtCameraNum(tz)}m`;
    }

    const hasMinAz = Number.isFinite(this._minAzimuthAngle);
    const hasMinPol =
      (this._touched.minPolarAngle || this._minPolarAngle !== 0) &&
      Number.isFinite(this._minPolarAngle);
    const hasMinDist =
      Number.isFinite(this._minDistance) &&
      (this._minDistance > 0 || this._touched.minDistance);
    if (hasMinAz || hasMinPol || hasMinDist) {
      const az = hasMinAz ? `${fmtCameraNum(this._minAzimuthAngle)}rad` : 'auto';
      const pol = hasMinPol
        ? `${fmtCameraNum(clampFinite(this._minPolarAngle, 0, Math.PI, 0))}rad`
        : 'auto';
      const dist = hasMinDist
        ? `${fmtCameraNum(Math.max(0, this._minDistance))}m`
        : 'auto';
      out.minCameraOrbit = `${az} ${pol} ${dist}`;
    }

    const hasMaxAz = Number.isFinite(this._maxAzimuthAngle);
    const hasMaxPol =
      (this._touched.maxPolarAngle || this._maxPolarAngle !== Math.PI) &&
      Number.isFinite(this._maxPolarAngle);
    const hasMaxDist = Number.isFinite(this._maxDistance);
    if (hasMaxAz || hasMaxPol || hasMaxDist) {
      const az = hasMaxAz ? `${fmtCameraNum(this._maxAzimuthAngle)}rad` : 'auto';
      const pol = hasMaxPol
        ? `${fmtCameraNum(clampFinite(this._maxPolarAngle, 0, Math.PI, Math.PI))}rad`
        : 'auto';
      const dist = hasMaxDist
        ? `${fmtCameraNum(Math.max(0, this._maxDistance))}m`
        : 'auto';
      out.maxCameraOrbit = `${az} ${pol} ${dist}`;
    }

    if (this._touched.autoRotate || this._autoRotate) {
      out.autoRotate = Boolean(this._autoRotate);
    }
    if (this._touched.autoRotateSpeed || out.autoRotate === true) {
      const speed = Number.isFinite(this._autoRotateSpeed)
        ? this._autoRotateSpeed
        : 2.0;
      out.rotationPerSecond = `${fmtCameraNum(speed * 6)}deg`;
    }
    if (this._touched.enabled || !this._enabled) {
      out.cameraControls = Boolean(this._enabled);
    }
    if (this._touched.enablePan || !this._enablePan) {
      out.disablePan = !this._enablePan;
    }
    if (this._touched.enableZoom || !this._enableZoom) {
      out.disableZoom = !this._enableZoom;
    }
    if (!this._enableRotate) {
      // Lock the orbit to the current azimuth/polar angle (distance limits kept).
      // Three.js still auto-rotates with enableRotate=false, so with autoRotate
      // only the polar angle is locked and the authored azimuth limits are kept.
      const sph = this._spherical()?.sph;
      if (sph) {
        const pol = `${fmtCameraNum(sph.phi)}rad`;
        const lock = (orbit: string | undefined) => {
          const [az = 'auto', , dist = 'auto'] = orbit?.split(' ') ?? [];
          return `${out.autoRotate ? az : `${fmtCameraNum(sph.theta)}rad`} ${pol} ${dist}`;
        };
        out.minCameraOrbit = lock(out.minCameraOrbit);
        out.maxCameraOrbit = lock(out.maxCameraOrbit);
        if (out.autoRotate) {
          this._approx(
            'enableRotate',
            'OrbitControls.enableRotate=false with autoRotate: the polar angle is locked, but the azimuth stays free so auto-rotation works, which also lets users drag horizontally.',
          );
        }
      }
    }
    return out;
  }

  private _unsupported(method: string, hint: string): void {
    throwOrWarnUnsupported(
      this._strict,
      `OrbitControls.${method}`,
      `THREE.OrbitControls.${method}() cannot execute in the headless compiler because live JS listeners/state cannot run in GLB/USDZ.`,
      hint,
    );
  }

  public addEventListener(): void {
    this._unsupported(
      'addEventListener',
      'Listen to <three-live> "camera-change" events on the host element instead of OrbitControls.addEventListener().',
    );
  }
  public listenToKeyEvents(): void {
    this._unsupported(
      'listenToKeyEvents',
      'Keyboard camera navigation is built into <three-live> automatically; remove listenToKeyEvents().',
    );
  }
  public stopListenToKeyEvents(): void {
    this._unsupported(
      'stopListenToKeyEvents',
      'Keyboard camera navigation is managed by <three-live>; remove stopListenToKeyEvents().',
    );
  }
  public saveState(): void {
    this._unsupported(
      'saveState',
      'Camera reset state is managed automatically by <three-live> from camera-orbit/camera-target.',
    );
  }
  public reset(): void {
    this._unsupported(
      'reset',
      'Call resetCamera() on the <three-live> host element instead of OrbitControls.reset().',
    );
  }
}

for (const key of Object.keys(ORBIT_FEEL_DEFAULTS)) {
  Object.defineProperty(SafeOrbitControls.prototype, key, {
    configurable: true,
    get(this: {_feel: Record<string, unknown>}) {
      return this._feel[key];
    },
    set(this: SafeOrbitControls, v: unknown) {
      this._setFeel(key, v);
    },
  });
}

const RENDER_PASS_INSTANCES = new WeakSet<SafeRenderPass>();
const BLOOM_PASS_INSTANCES = new WeakSet<SafeUnrealBloomPass>();

/**
 * Lossless headless lowering wrapper for `THREE.RenderPass`.
 * Registers `(scene, camera)` for capture when `composer.render()` executes.
 */
export class SafeRenderPass {
  // tslint:disable-next-line:no-any
  public scene: any;
  // tslint:disable-next-line:no-any
  public camera: any;
  public enabled = true;
  public clear = true;
  public clearDepth = false;
  public needsSwap = false;

  // tslint:disable-next-line:no-any
  constructor(scene?: any, camera?: any) {
    this.scene = scene ?? null;
    this.camera = camera ?? null;
    RENDER_PASS_INSTANCES.add(this);
    recordAuthorDiagnostic({
      code: 'TL115',
      severity: 'warning',
      symbol: 'RenderPass',
      message:
        'THREE.RenderPass lowered losslessly for scene/camera capture inside EffectComposer.',
      hint: 'You can also return the THREE.Scene directly without EffectComposer boilerplate.',
    });
  }

  public setSize(_w?: number, _h?: number): void {}
  public dispose(): void {}
}

const BLOOM_LOSSLESS_DIAG = {
  code: 'TL115',
  severity: 'warning',
  symbol: 'UnrealBloomPass',
  message:
    'THREE.UnrealBloomPass lowered losslessly to scene.userData.xr.bloom (scenes[0].extras.xr.bloom).',
  hint: 'You can also configure scene.userData.xr = { bloom: { strength, threshold, radius } } or <three-live bloom="..."> directly.',
} as const;

/**
 * Lossless headless lowering wrapper for `THREE.UnrealBloomPass`.
 * Maps `(strength, radius, threshold)` 1:1 onto `scene.userData.xr.bloom`
 * (`BloomTraitOptions`), serialized to `scenes[0].extras.xr.bloom`.
 */
export class SafeUnrealBloomPass {
  // tslint:disable-next-line:no-any
  public resolution: any;
  public strength: number;
  public radius: number;
  public threshold: number;
  public enabled = true;
  public needsSwap = false;

  constructor(
    // tslint:disable-next-line:no-any
    resolution?: any,
    strength = 1.0,
    radius = 0.0,
    threshold = 0.0,
  ) {
    this.resolution = resolution ?? new RawThree.Vector2(256, 256);
    // Keep the authored values (Three.js does not clamp); out-of-range values
    // are diagnosed when lowered (INTERACT-17).
    this.strength = Number.isFinite(Number(strength)) ? Number(strength) : 1.0;
    this.radius = Number.isFinite(Number(radius)) ? Number(radius) : 0.0;
    this.threshold = Number.isFinite(Number(threshold)) ? Number(threshold) : 0.0;
    BLOOM_PASS_INSTANCES.add(this);
    recordAuthorDiagnostic(BLOOM_LOSSLESS_DIAG);
  }

  public toBloomExtra(): {
    enabled: true;
    strength: number;
    threshold: number;
    radius: number;
  } | null {
    if (!this.enabled) return null;
    const strength = clampFinite(Number(this.strength), 0, 5, 0);
    if (strength <= 0) return null;
    return {
      enabled: true,
      strength,
      threshold: clampFinite(Number(this.threshold), 0, 4, 0),
      radius: clampFinite(Number(this.radius), 0, 2, 0),
    };
  }

  /** Authored fields outside the runtime bloom range (strength 0..5, radius 0..2, threshold 0..4). */
  public clampedFields(): string[] {
    return (
      [
        ['strength', 5],
        ['radius', 2],
        ['threshold', 4],
      ] as const
    )
      .filter(([k, hi]) => !(this[k] >= 0 && this[k] <= hi))
      .map(([k, hi]) => `${k}=${this[k]} (0..${hi})`);
  }

  public setSize(_w?: number, _h?: number): void {}
  public dispose(): void {}
}

/**
 * Lossless headless lowering wrapper for `THREE.EffectComposer`.
 * Accepts `RenderPass` and `UnrealBloomPass` only; any other pass or offscreen
 * render-target API throws `TL111`.
 */
export class SafeEffectComposer implements TrackedEffectComposer {
  public readonly passes: Array<SafeRenderPass | SafeUnrealBloomPass> = [];
  public readonly createdSeq: number;
  // tslint:disable-next-line:no-any
  private readonly _renderer: any;
  private readonly _strict: boolean;
  private readonly _writtenBloomByScene = new WeakMap<object, object>();

  // tslint:disable-next-line:no-any
  constructor(renderer?: any, renderTarget?: any, strict = true) {
    this._renderer = renderer ?? null;
    this._strict = strict;
    this.createdSeq = nextCompilerSeq();
    if (renderTarget != null) {
      this._unsupported(
        'constructor',
        'Custom WebGLRenderTarget buffers in EffectComposer are browser-only and cannot compile to GLB/USDZ.',
      );
    }
    recordAuthorDiagnostic({
      code: 'TL115',
      severity: 'warning',
      symbol: 'EffectComposer',
      message:
        'THREE.EffectComposer lowered losslessly (RenderPass + UnrealBloomPass -> scene.userData.xr.bloom).',
      hint: 'Use scene.userData.xr.bloom or <three-live bloom="..."> directly for declarative bloom.',
    });
    recordEffectComposer(this);
  }

  private _unsupported(member: string, hint: string): void {
    throwOrWarnUnsupported(
      this._strict,
      `EffectComposer.${member}`,
      `THREE.EffectComposer.${member} is unsupported in the headless compiler.`,
      hint,
    );
  }

  private _validatePass(pass: unknown, method: string): pass is SafeRenderPass | SafeUnrealBloomPass {
    if (
      pass &&
      typeof pass === 'object' &&
      (RENDER_PASS_INSTANCES.has(pass as SafeRenderPass) ||
        BLOOM_PASS_INSTANCES.has(pass as SafeUnrealBloomPass))
    ) {
      return true;
    }
    const ctorName =
      pass && typeof pass === 'object' && typeof (pass as {constructor?: {name?: unknown}}).constructor?.name === 'string'
        ? (pass as {constructor: {name: string}}).constructor.name
        : String(pass);
    this._unsupported(
      method,
      `EffectComposer.${method}() only supports RenderPass and UnrealBloomPass; unsupported pass '${ctorName}' cannot lower losslessly to GLB/USDZ.`,
    );
    return false;
  }

  public addPass(pass: unknown): void {
    if (this._validatePass(pass, 'addPass')) {
      this.passes.push(pass);
    }
  }

  public insertPass(pass: unknown, index: number): void {
    if (this._validatePass(pass, 'insertPass')) {
      const idx = Math.max(0, Math.min(this.passes.length, Math.floor(Number(index) || 0)));
      this.passes.splice(idx, 0, pass);
    }
  }

  public removePass(pass: unknown): void {
    const idx = this.passes.indexOf(pass as SafeRenderPass | SafeUnrealBloomPass);
    if (idx !== -1) this.passes.splice(idx, 1);
  }

  public setSize(_w?: number, _h?: number): void {}
  public setPixelRatio(_dpr?: number): void {}
  public dispose(): void {}

  public get renderTarget1(): never {
    this._unsupported(
      'renderTarget1',
      'Offscreen EffectComposer render targets are browser-only and unavailable in the headless compiler.',
    );
    return undefined as never;
  }
  public get renderTarget2(): never {
    this._unsupported(
      'renderTarget2',
      'Offscreen EffectComposer render targets are browser-only and unavailable in the headless compiler.',
    );
    return undefined as never;
  }
  public get readBuffer(): never {
    this._unsupported(
      'readBuffer',
      'Offscreen EffectComposer buffers are browser-only and unavailable in the headless compiler.',
    );
    return undefined as never;
  }
  public get writeBuffer(): never {
    this._unsupported(
      'writeBuffer',
      'Offscreen EffectComposer buffers are browser-only and unavailable in the headless compiler.',
    );
    return undefined as never;
  }
  public swapBuffers(): void {
    this._unsupported(
      'swapBuffers',
      'Offscreen EffectComposer buffer swapping is browser-only and unavailable in the headless compiler.',
    );
  }
  public reset(): void {
    this._unsupported(
      'reset',
      'Offscreen EffectComposer render-target resets are browser-only and unavailable in the headless compiler.',
    );
  }

  private _activeRenderPass(): SafeRenderPass | null {
    for (let i = this.passes.length - 1; i >= 0; i--) {
      const p = this.passes[i]!;
      if (RENDER_PASS_INSTANCES.has(p as SafeRenderPass) && p.enabled !== false && (p as SafeRenderPass).scene) {
        return p as SafeRenderPass;
      }
    }
    return null;
  }

  private _activeBloomPass(): SafeUnrealBloomPass | null {
    for (let i = this.passes.length - 1; i >= 0; i--) {
      const p = this.passes[i]!;
      if (BLOOM_PASS_INSTANCES.has(p as SafeUnrealBloomPass) && p.enabled !== false) {
        return p as SafeUnrealBloomPass;
      }
    }
    return null;
  }

  // tslint:disable-next-line:no-any
  public syncBloomForScene(scene: any): void {
    if (!scene || typeof scene !== 'object') return;
    const rp = this._activeRenderPass();
    const bp = rp && rp.scene === scene ? this._activeBloomPass() : null;
    if (bp) {
      // INTERACT-17: never silently clamp or drop bloom passes.
      const n = this.passes.filter(
        (p) => BLOOM_PASS_INSTANCES.has(p as SafeUnrealBloomPass) && p.enabled !== false,
      ).length;
      const bad = [
        ...(n > 1 ? [`${n} enabled passes (only the last is exported)`] : []),
        ...(Number(bp.strength) > 0 ? bp.clampedFields() : []),
      ];
      if (bad.length > 0) {
        // The "lowered losslessly" TL115 no longer applies (COMPILER-R-6).
        replaceAuthorDiagnostic(BLOOM_LOSSLESS_DIAG, {
          ...BLOOM_LOSSLESS_DIAG,
          message:
            'THREE.UnrealBloomPass lowered to scene.userData.xr.bloom (scenes[0].extras.xr.bloom) with clamping (see the TL111 diagnostic).',
        });
        throwOrWarnUnsupported(
          this._strict,
          'UnrealBloomPass',
          `UnrealBloomPass cannot lower exactly: ${bad.join(', ')}.`,
          'Use one UnrealBloomPass within the supported ranges.',
        );
      }
    }
    const bloom = bp ? bp.toBloomExtra() : null;
    const prevWritten = this._writtenBloomByScene.get(scene);
    if (!bloom) {
      if (prevWritten && scene.userData?.xr?.bloom === prevWritten) {
        if (Object.isExtensible(scene.userData.xr)) {
          delete scene.userData.xr.bloom;
        } else if (Object.isExtensible(scene.userData)) {
          const nextXr = {...scene.userData.xr};
          delete nextXr.bloom;
          scene.userData.xr = nextXr;
        }
        this._writtenBloomByScene.delete(scene);
      }
      return;
    }
    const ud =
      scene.userData && typeof scene.userData === 'object'
        ? scene.userData
        : (scene.userData = {});
    const rawXr =
      ud.xr && typeof ud.xr === 'object' && !Array.isArray(ud.xr)
        ? ud.xr
        : {};
    const xr = Object.isExtensible(rawXr) ? rawXr : {...rawXr};
    xr.bloom = bloom;
    if (ud.xr !== xr) {
      if (Object.isExtensible(ud)) {
        ud.xr = xr;
      } else {
        scene.userData = {...ud, xr};
      }
    }
    this._writtenBloomByScene.set(scene, bloom);
  }

  public render(_deltaTime?: number): void {
    const rp = this._activeRenderPass();
    if (!rp || !rp.scene) return;
    setCapturedScene(rp.scene, rp.camera);
    this.syncBloomForScene(rp.scene);
    if (
      !isInStep() &&
      this._renderer &&
      typeof this._renderer.render === 'function'
    ) {
      this._renderer.render(rp.scene, rp.camera);
    }
  }
}

export class TrackedHeadlessScene extends RawThree.Scene {
  constructor() {
    super();
    recordConstructedScene(this);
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
  installObject3DGuards();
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

  class ConfiguredOrbitControls extends SafeOrbitControls {
    // tslint:disable-next-line:no-any
    constructor(camera?: any, domElement?: any) {
      super(camera, domElement, strict);
    }
  }

  class ConfiguredEffectComposer extends SafeEffectComposer {
    // tslint:disable-next-line:no-any
    constructor(renderer?: any, renderTarget?: any) {
      super(renderer, renderTarget, strict);
    }
  }

  const ns: Record<string, any> = {
    ...RawThree,
    Scene: TrackedHeadlessScene,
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
    CapsuleGeometry: SafeCapsuleGeometry,
    RingGeometry: SafeRingGeometry,
    CircleGeometry: SafeCircleGeometry,
    PerspectiveCamera: SafePerspectiveCamera,
    InstancedMesh: SafeInstancedMesh,
    MeshStandardMaterial: SafeMeshStandardMaterial,
    MeshPhysicalMaterial: SafeMeshPhysicalMaterial,
    Texture: SafeTexture,
    DataTexture: SafeDataTexture,
    ShaderMaterial: SafeShaderMaterial,
    RawShaderMaterial: SafeRawShaderMaterial,
    TextureLoader: ConfiguredTextureLoader,
    WebGLRenderer: ConfiguredWebGLRenderer,
    OrbitControls: ConfiguredOrbitControls,
    EffectComposer: ConfiguredEffectComposer,
    RenderPass: SafeRenderPass,
    UnrealBloomPass: SafeUnrealBloomPass,
    AnimationMixer: TrackedAnimationMixer,
  };

  return wrapThreeNamespaceWithDiagnostics(ns, {strict});
}
