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

/** Minimal glTF accessor shape read by {@link readAccessorAsFloat32}. */
export interface GltfAccessorLike {
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  normalized?: boolean;
  count?: number;
}

const COMPONENT_SIZE: Record<number, number> = {
  5120: 1, // BYTE
  5121: 1, // UNSIGNED_BYTE
  5122: 2, // SHORT
  5123: 2, // UNSIGNED_SHORT
  5125: 4, // UNSIGNED_INT
  5126: 4, // FLOAT
};

/**
 * De-normalizes a glTF 2.0 (§3.7.2.1) integer accessor scalar (e.g.
 * `KHR_mesh_quantization` vertex components or `accessor.min`/`max` when
 * `normalized === true`).
 */
export function denormalizeAccessorValue(
  value: number,
  componentType: number | undefined,
  normalized: boolean | undefined,
): number {
  if (!normalized) return value;
  switch (componentType) {
    case 5120: // BYTE (Int8)
      return Math.max(value / 127, -1);
    case 5121: // UNSIGNED_BYTE (Uint8)
      return value / 255;
    case 5122: // SHORT (Int16)
      return Math.max(value / 32767, -1);
    case 5123: // UNSIGNED_SHORT (Uint16)
      return value / 65535;
    case 5125: // UNSIGNED_INT (Uint32)
      return value / 4294967295;
    default:
      return value;
  }
}

function denormalizeByTypedArray(v: number, arr: ArrayLike<number>): number {
  const name = (arr as {constructor?: {name?: string}}).constructor?.name;
  switch (name) {
    case 'Int8Array':
      return Math.max(v / 127, -1);
    case 'Uint8Array':
    case 'Uint8ClampedArray':
      return v / 255;
    case 'Int16Array':
      return Math.max(v / 32767, -1);
    case 'Uint16Array':
      return v / 65535;
    case 'Int32Array':
      return Math.max(v / 2147483647, -1);
    case 'Uint32Array':
      return v / 4294967295;
    default:
      return v;
  }
}

const decodedAttrCache = /* @__PURE__ */ new WeakMap<
  object,
  {
    version: number;
    raw: ArrayLike<number> | undefined;
    normalized: boolean;
    itemSize: number;
    stride: number;
    offset: number;
    data: Float32Array;
  }
>();

const decodedIndexCache = /* @__PURE__ */ new WeakMap<
  object,
  {
    version: number;
    raw: ArrayLike<number> | undefined;
    stride: number;
    offset: number;
    data: Uint32Array;
  }
>();

/**
 * Unpacks a Three.js `BufferAttribute` or `InterleavedBufferAttribute` into a
 * tightly packed, de-normalized `Float32Array` for CPU geometry consumers
 * (walkthrough collision, section caps, AO baking, LOD, picking).
 *
 * Tightly packed, non-normalized `Float32Array` attributes are returned
 * zero-copy. Normalized integer (`KHR_mesh_quantization`), interleaved
 * (`byteStride`), Float16, and non-Float32 attributes are unpacked via
 * `getX/Y/Z/W` (with typed-array de-normalization fallback) and cached in a
 * `WeakMap` invalidated on `version`, layout, or backing-array change.
 */
export function decodeBufferAttributeToFloat32(
  // tslint:disable-next-line:no-any Accepts Three.js BufferAttribute / InterleavedBufferAttribute / duck-typed attributes.
  attr: any,
): Float32Array | null {
  if (!attr || typeof attr !== 'object') return null;
  const rawArr: ArrayLike<number> | undefined = attr.array ?? attr.data?.array;
  const isInterleaved = attr.isInterleavedBufferAttribute === true;
  const normalized = attr.normalized === true;
  const isFloat16 = attr.isFloat16BufferAttribute === true;
  const isF32 =
    rawArr instanceof Float32Array ||
    (rawArr as {constructor?: {name?: string}} | undefined)?.constructor?.name === 'Float32Array';
  const itemSize = Number(attr.itemSize ?? 0);
  const count =
    attr.count !== undefined
      ? Number(attr.count)
      : rawArr && itemSize > 0 && !isInterleaved
        ? Math.floor(rawArr.length / itemSize)
        : 0;
  if (!Number.isInteger(itemSize) || itemSize <= 0 || !Number.isInteger(count) || count < 0) {
    return isF32 && !normalized && !isInterleaved && !isFloat16 ? (rawArr as Float32Array) : null;
  }
  const total = count * itemSize;
  if (!normalized && !isInterleaved && !isFloat16 && isF32) {
    const f32 = rawArr as Float32Array;
    if (f32.length === total) return f32;
    if (f32.length > total) return f32.subarray(0, total);
    return null;
  }
  if (count === 0) return new Float32Array(0);
  const ver = isInterleaved
    ? Number(attr.data?.version ?? attr.version ?? 0)
    : Number(attr.version ?? 0);
  const stride = isInterleaved ? Number(attr.data?.stride ?? itemSize) : itemSize;
  const offset = isInterleaved ? Number(attr.offset ?? 0) : 0;
  const cached = decodedAttrCache.get(attr);
  if (
    cached &&
    cached.version === ver &&
    cached.raw === rawArr &&
    cached.normalized === normalized &&
    cached.itemSize === itemSize &&
    cached.stride === stride &&
    cached.offset === offset &&
    cached.data.length === total
  ) {
    return cached.data;
  }
  const out = new Float32Array(total);
  const hasGetX = typeof attr.getX === 'function';
  const hasGetY = typeof attr.getY === 'function';
  const hasGetZ = typeof attr.getZ === 'function';
  const hasGetW = typeof attr.getW === 'function';
  // Three.js BufferAttribute/InterleavedBufferAttribute.getX..W apply
  // MathUtils.denormalize() when normalized === true and decode Float16.
  if (
    hasGetX &&
    (itemSize === 1 ||
      (itemSize === 2 && hasGetY) ||
      (itemSize === 3 && hasGetY && hasGetZ) ||
      (itemSize === 4 && hasGetY && hasGetZ && hasGetW))
  ) {
    for (let i = 0; i < count; i++) {
      const o = i * itemSize;
      out[o] = attr.getX(i);
      if (itemSize > 1) out[o + 1] = attr.getY(i);
      if (itemSize > 2) out[o + 2] = attr.getZ(i);
      if (itemSize > 3) out[o + 3] = attr.getW(i);
    }
  } else if (typeof attr.getComponent === 'function') {
    for (let i = 0; i < count; i++) {
      const o = i * itemSize;
      for (let c = 0; c < itemSize; c++) {
        out[o + c] = attr.getComponent(i, c);
      }
    }
  } else if (rawArr && !isFloat16) {
    if (
      !Number.isInteger(stride) ||
      stride < itemSize ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset + (count - 1) * stride + itemSize > rawArr.length
    ) {
      return null;
    }
    for (let i = 0; i < count; i++) {
      const src = offset + i * stride;
      const dst = i * itemSize;
      for (let c = 0; c < itemSize; c++) {
        const v = rawArr[src + c];
        out[dst + c] = normalized ? denormalizeByTypedArray(v, rawArr) : v;
      }
    }
  } else {
    return null;
  }
  decodedAttrCache.set(attr, {version: ver, raw: rawArr, normalized, itemSize, stride, offset, data: out});
  return out;
}

/**
 * Unpacks a Three.js geometry index attribute to a tightly packed array
 * (zero-copy for contiguous `BufferAttribute`, cached `Uint32Array` unpack for
 * interleaved attributes).
 */
export function decodeIndexAttribute(
  // tslint:disable-next-line:no-any Accepts Three.js BufferAttribute / InterleavedBufferAttribute / duck-typed index.
  attr: any,
): ArrayLike<number> | null {
  if (!attr || typeof attr !== 'object') return null;
  const rawArr = attr.array ?? attr.data?.array;
  const count = Number(attr.count ?? rawArr?.length ?? 0);
  if (!Number.isInteger(count) || count < 0) return null;
  if (count === 0) return new Uint32Array(0);
  const isInterleaved = attr.isInterleavedBufferAttribute === true;
  if (!isInterleaved && rawArr) {
    if (rawArr.length === count) return rawArr;
    if (rawArr.length > count) {
      if (typeof rawArr.subarray === 'function') return rawArr.subarray(0, count);
      if (typeof rawArr.slice === 'function') return rawArr.slice(0, count);
    }
    return null;
  }
  const ver = Number(attr.data?.version ?? attr.version ?? 0);
  const stride = isInterleaved ? Number(attr.data?.stride ?? 1) : 1;
  const offset = isInterleaved ? Number(attr.offset ?? 0) : 0;
  const cached = decodedIndexCache.get(attr);
  if (
    cached &&
    cached.version === ver &&
    cached.raw === rawArr &&
    cached.stride === stride &&
    cached.offset === offset &&
    cached.data.length === count
  ) {
    return cached.data;
  }
  const out = new Uint32Array(count);
  if (typeof attr.getX === 'function') {
    for (let i = 0; i < count; i++) out[i] = attr.getX(i);
  } else if (rawArr) {
    if (!Number.isInteger(stride) || stride < 1 || !Number.isInteger(offset) || offset < 0 || offset + (count - 1) * stride >= rawArr.length) {
      return null;
    }
    for (let i = 0; i < count; i++) out[i] = rawArr[offset + i * stride];
  } else {
    return null;
  }
  decodedIndexCache.set(attr, {version: ver, raw: rawArr, stride, offset, data: out});
  return out;
}

/**
 * Reads `comps` components per element of a glTF accessor as `Float32Array`,
 * honoring `componentType`, `normalized` (glTF dequantization rules, as used
 * by `KHR_mesh_quantization` / gltfpack), and the bufferView `byteStride`.
 *
 * Tightly packed, 4-byte-aligned FLOAT accessors are returned as a zero-copy
 * view of `bin`. Returns `null` for accessors without a bufferView (or with
 * zero elements) and throws `RangeError` when the accessor reads past `bin`.
 */
export function readAccessorAsFloat32(
  gltf: {bufferViews?: Array<{byteOffset?: number; byteStride?: number}>},
  bin: ArrayBuffer,
  acc: GltfAccessorLike | null | undefined,
  comps: number,
): Float32Array | null {
  if (!acc || acc.bufferView === undefined) return null;
  const bv = gltf.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const count = Number(acc.count ?? 0);
  if (!Number.isInteger(count) || count <= 0) return null;
  const ct = acc.componentType ?? 5126;
  const size = COMPONENT_SIZE[ct];
  if (!size) {
    throw new RangeError(`glTF accessor has unsupported componentType ${ct}`);
  }
  const elem = size * comps;
  const stride = bv.byteStride && bv.byteStride > 0 ? bv.byteStride : elem;
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  if (
    !Number.isInteger(base) ||
    base < 0 ||
    stride < elem ||
    base + (count - 1) * stride + elem > bin.byteLength
  ) {
    throw new RangeError(
      `glTF accessor reads past the end of the binary buffer (${bin.byteLength} bytes)`,
    );
  }
  if (ct === 5126 && stride === elem && base % 4 === 0) {
    return new Float32Array(bin, base, count * comps);
  }
  const dv = new DataView(bin);
  const norm = acc.normalized === true;
  const out = new Float32Array(count * comps);
  for (let i = 0; i < count; i++) {
    const row = base + i * stride;
    for (let c = 0; c < comps; c++) {
      const o = row + c * size;
      let v: number;
      switch (ct) {
        case 5126:
          v = dv.getFloat32(o, true);
          break;
        case 5120:
          v = dv.getInt8(o);
          if (norm) v = Math.max(v / 127, -1);
          break;
        case 5121:
          v = dv.getUint8(o);
          if (norm) v /= 255;
          break;
        case 5122:
          v = dv.getInt16(o, true);
          if (norm) v = Math.max(v / 32767, -1);
          break;
        case 5123:
          v = dv.getUint16(o, true);
          if (norm) v /= 65535;
          break;
        default:
          v = dv.getUint32(o, true);
          if (norm) v /= 4294967295;
      }
      out[i * comps + c] = v;
    }
  }
  return out;
}

/** `KHR_texture_transform` parameters on a glTF `textureInfo`. */
export interface TextureTransformLike {
  offset?: number[];
  rotation?: number;
  scale?: number[];
  texCoord?: number;
}

/**
 * Bakes a `KHR_texture_transform` into interleaved `uv` pairs in place, in the
 * spec order `T * R * S` (scale, then rotate, then offset) that three.js
 * `GLTFLoader` also applies. Non-finite components fall back to identity.
 */
export function applyTextureTransform(
  uv: Float32Array,
  t: TextureTransformLike,
): void {
  const fin = (v: unknown, d: number): number => {
    const n = Number(v ?? d);
    return Number.isFinite(n) ? n : d;
  };
  const ox = fin(t.offset?.[0], 0);
  const oy = fin(t.offset?.[1], 0);
  const sx = fin(t.scale?.[0], 1);
  const sy = fin(t.scale?.[1], 1);
  const r = fin(t.rotation, 0);
  const c = Math.cos(r);
  const s = Math.sin(r);
  const a = c * sx;
  const b = s * sy;
  const d = -s * sx;
  const e = c * sy;
  for (let i = 0; i + 1 < uv.length; i += 2) {
    const u = uv[i]!;
    const v = uv[i + 1]!;
    uv[i] = a * u + b * v + ox;
    uv[i + 1] = d * u + e * v + oy;
  }
}

/** Rounds float noise (e.g. `cos(PI/2)`) so identity checks stay exact. */
function cleanUv(v: number): number {
  const r = Math.round(v * 1e9) / 1e9;
  return r === 0 ? 0 : r;
}

/**
 * Converts three.js `Texture` UV parameters (`offset`, `repeat`, `rotation`,
 * `center`) into a `KHR_texture_transform`, folding `center` into `offset`.
 * The result reproduces three.js `Matrix3.setUvTransform` exactly when
 * `repeat.x === repeat.y`, `rotation` is 0, or `rotation` is a quarter turn
 * (the scale components swap). three.js scales after rotating while glTF
 * scales first, so other non-uniform rotated textures export with
 * `scale = repeat`, like three.js `GLTFExporter`. Returns `null` for identity
 * transforms, non-texture values, and non-finite components.
 */
export function textureTransformOf(tex: unknown): TextureTransformLike | null {
  if (!tex || typeof tex !== 'object') return null;
  const t = tex as {
    offset?: {x?: unknown; y?: unknown};
    repeat?: {x?: unknown; y?: unknown};
    center?: {x?: unknown; y?: unknown};
    rotation?: unknown;
  };
  const num = (v: unknown, d: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : d;
  const sx = num(t.repeat?.x, 1);
  const sy = num(t.repeat?.y, 1);
  const r = num(t.rotation, 0);
  const cx = num(t.center?.x, 0);
  const cy = num(t.center?.y, 0);
  const c = Math.cos(r);
  const s = Math.sin(r);
  const ox = cleanUv(-sx * (c * cx + s * cy) + cx + num(t.offset?.x, 0));
  const oy = cleanUv(-sy * (-s * cx + c * cy) + cy + num(t.offset?.y, 0));
  // diag(sx, sy) * R(r) equals R(r) * diag(sy, sx) for odd quarter turns.
  const [gx, gy] = cleanUv(c) === 0 ? [sy, sx] : [sx, sy];
  const out: TextureTransformLike = {};
  if (ox !== 0 || oy !== 0) out.offset = [ox, oy];
  if (cleanUv(r) !== 0) out.rotation = r;
  if (gx !== 1 || gy !== 1) out.scale = [gx, gy];
  return out.offset || out.rotation !== undefined || out.scale ? out : null;
}

/**
 * Returns the `KHR_texture_transform` of a glTF material (base color first,
 * then the other PBR textures). Renderers that bake the transform into
 * `TEXCOORD_0` (WebGL2 / WebGPU `ThreeView`, the USDZ exporter, and the
 * native preview renderer) apply this one transform to every texture of the
 * primitive.
 */
export function materialTextureTransform(
  // tslint:disable-next-line:no-any glTF material JSON.
  mat: any,
  texCoord?: number,
): TextureTransformLike | null {
  if (!mat || typeof mat !== 'object') return null;
  for (const info of [
    mat.pbrMetallicRoughness?.baseColorTexture,
    mat.pbrMetallicRoughness?.metallicRoughnessTexture,
    mat.normalTexture,
    mat.occlusionTexture,
    mat.emissiveTexture,
  ]) {
    const t = info?.extensions?.KHR_texture_transform;
    if (
      t &&
      typeof t === 'object' &&
      (texCoord === undefined || (t.texCoord ?? info.texCoord ?? 0) === texCoord)
    ) {
      return t as TextureTransformLike;
    }
  }
  return null;
}
