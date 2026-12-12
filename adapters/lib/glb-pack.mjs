// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0

/**
 * @fileoverview Zero-dependency glTF 2.0 binary (`.glb`) geometry & container
 * builder shared by host-side ecosystem adapters (`adapters/`).
 *
 * Host-side only: NEVER import into `three-live` core, kits, or sandbox bundles.
 */

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

/** Parses a binary `.glb` Buffer/Uint8Array into `{ gltf, bin }`. */
export function parseGlb(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.byteLength < 20) {
    throw new Error('Invalid GLB: file shorter than 20-byte header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('Invalid GLB: missing glTF magic header.');
  }
  const version = view.getUint32(4, true);
  if (version !== GLB_VERSION) {
    throw new Error(`Unsupported glTF version ${version}; expected 2.`);
  }
  const totalLen = view.getUint32(8, true);
  if (totalLen > bytes.byteLength) {
    throw new Error(`Truncated GLB: header declares ${totalLen} bytes, got ${bytes.byteLength}.`);
  }

  let offset = 12;
  let gltf = null;
  let bin = new Uint8Array(0);
  while (offset + 8 <= totalLen) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + chunkLen;
    if (end > totalLen) {
      throw new Error('Truncated GLB chunk.');
    }
    if (chunkType === CHUNK_JSON && gltf === null) {
      const jsonStr = new TextDecoder()
        .decode(bytes.subarray(start, end))
        .replace(/[\0 ]+$/, '');
      gltf = JSON.parse(jsonStr);
    } else if (chunkType === CHUNK_BIN && bin.byteLength === 0) {
      bin = bytes.slice(start, end);
    }
    offset = end;
  }
  if (!gltf || typeof gltf !== 'object') {
    throw new Error('Invalid GLB: missing JSON chunk.');
  }
  return {gltf, bin};
}

/** Packs `{ gltf, bin }` into a 4-byte aligned binary `.glb` `Uint8Array`. */
export function packGlb(gltf, binBytes = new Uint8Array(0)) {
  const rawBin =
    binBytes instanceof Uint8Array
      ? binBytes
      : ArrayBuffer.isView(binBytes)
        ? new Uint8Array(binBytes.buffer, binBytes.byteOffset, binBytes.byteLength)
        : new Uint8Array(binBytes);
  const binPad = (4 - (rawBin.byteLength % 4)) % 4;
  const binPaddedLen = rawBin.byteLength + binPad;

  const gltfCopy = JSON.parse(JSON.stringify(gltf));
  if (binPaddedLen > 0) {
    gltfCopy.buffers = [{byteLength: binPaddedLen}];
  }
  const jsonRaw = new TextEncoder().encode(JSON.stringify(gltfCopy));
  const jsonPad = (4 - (jsonRaw.byteLength % 4)) % 4;
  const jsonPaddedLen = jsonRaw.byteLength + jsonPad;

  const hasBin = binPaddedLen > 0;
  const totalLen = 12 + 8 + jsonPaddedLen + (hasBin ? 8 + binPaddedLen : 0);
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, totalLen, true);

  let pos = 12;
  view.setUint32(pos, jsonPaddedLen, true);
  view.setUint32(pos + 4, CHUNK_JSON, true);
  pos += 8;
  out.set(jsonRaw, pos);
  for (let i = 0; i < jsonPad; i++) out[pos + jsonRaw.byteLength + i] = 0x20;
  pos += jsonPaddedLen;

  if (hasBin) {
    view.setUint32(pos, binPaddedLen, true);
    view.setUint32(pos + 4, CHUNK_BIN, true);
    pos += 8;
    out.set(rawBin, pos);
  }
  return out;
}

/** Builds a watertight indexed box `{ positions, normals, indices }` centered at origin. */
export function buildBoxMesh(sx, sy, sz) {
  const hx = Math.max(1e-5, sx) * 0.5;
  const hy = Math.max(1e-5, sy) * 0.5;
  const hz = Math.max(1e-5, sz) * 0.5;
  const positions = new Float32Array([
    // +Z
    -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz,
    // -Z
    hx, -hy, -hz, -hx, -hy, -hz, -hx, hy, -hz, hx, hy, -hz,
    // +Y
    -hx, hy, hz, hx, hy, hz, hx, hy, -hz, -hx, hy, -hz,
    // -Y
    -hx, -hy, -hz, hx, -hy, -hz, hx, -hy, hz, -hx, -hy, hz,
    // +X
    hx, -hy, hz, hx, -hy, -hz, hx, hy, -hz, hx, hy, hz,
    // -X
    -hx, -hy, -hz, -hx, -hy, hz, -hx, hy, hz, -hx, hy, -hz,
  ]);
  const normals = new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
    0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
    1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
  ]);
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
    8, 9, 10, 8, 10, 11,
    12, 13, 14, 12, 14, 15,
    16, 17, 18, 16, 18, 19,
    20, 21, 22, 20, 22, 23,
  ]);
  return {positions, normals, indices};
}

/** Builds a watertight cylinder along +Y centered at origin (`radius`, `height`). */
export function buildCylinderMesh(radius, height, segs = 16) {
  const r = Math.max(1e-5, radius);
  const hh = Math.max(1e-5, height) * 0.5;
  const n = Math.max(6, Math.min(48, Math.round(segs)));
  const pos = [];
  const nrm = [];
  const idx = [];

  // Side surface
  for (let i = 0; i <= n; i++) {
    const th = (i === n ? 0 : i / n) * Math.PI * 2;
    const c = Math.cos(th);
    const s = Math.sin(th);
    pos.push(r * c, -hh, r * s, r * c, hh, r * s);
    nrm.push(c, 0, s, c, 0, s);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    idx.push(a, b, d, a, d, c);
  }

  // Top cap (+Y)
  const topCenter = pos.length / 3;
  pos.push(0, hh, 0);
  nrm.push(0, 1, 0);
  const topRing = pos.length / 3;
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2;
    pos.push(r * Math.cos(th), hh, r * Math.sin(th));
    nrm.push(0, 1, 0);
  }
  for (let i = 0; i < n; i++) {
    idx.push(topCenter, topRing + ((i + 1) % n), topRing + i);
  }

  // Bottom cap (-Y)
  const botCenter = pos.length / 3;
  pos.push(0, -hh, 0);
  nrm.push(0, -1, 0);
  const botRing = pos.length / 3;
  for (let i = 0; i < n; i++) {
    const th = (i / n) * Math.PI * 2;
    pos.push(r * Math.cos(th), -hh, r * Math.sin(th));
    nrm.push(0, -1, 0);
  }
  for (let i = 0; i < n; i++) {
    idx.push(botCenter, botRing + i, botRing + ((i + 1) % n));
  }

  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(nrm),
    indices: new Uint16Array(idx),
  };
}

/** Builds a watertight UV sphere centered at origin (`radius`). */
export function buildSphereMesh(radius, segs = 14) {
  const r = Math.max(1e-5, radius);
  const wSegs = Math.max(8, Math.min(32, Math.round(segs)));
  const hSegs = Math.max(6, Math.round(wSegs * 0.75));
  const pos = [];
  const nrm = [];
  const idx = [];

  for (let iy = 0; iy <= hSegs; iy++) {
    const v = iy / hSegs;
    const phi = v * Math.PI;
    const sp = Math.sin(phi);
    const cp = Math.cos(phi);
    for (let ix = 0; ix <= wSegs; ix++) {
      const u = ix / wSegs;
      const th = (ix === wSegs ? 0 : u) * Math.PI * 2;
      const nx = sp * Math.cos(th);
      const ny = cp;
      const nz = sp * Math.sin(th);
      pos.push(r * nx, r * ny, r * nz);
      nrm.push(nx, ny, nz);
    }
  }
  const row = wSegs + 1;
  for (let iy = 0; iy < hSegs; iy++) {
    for (let ix = 0; ix < wSegs; ix++) {
      const a = iy * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      if (iy > 0) idx.push(a, b, d);
      if (iy < hSegs - 1) idx.push(a, d, c);
    }
  }

  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(nrm),
    indices: new Uint16Array(idx),
  };
}

/** Stateful incremental glTF 2.0 builder producing compact `.glb` bytes. */
export class GlbBuilder {
  constructor(generator = 'three-live-adapters') {
    this.chunks = [];
    this.binLen = 0;
    this.bufferViews = [];
    this.accessors = [];
    this.materials = [];
    this.meshes = [];
    this.nodes = [];
    this.rootNodes = [];
    this.assetExtras = {};
    this.extensionsUsed = new Set();
    this.extensions = {};
    this.generator = generator;
  }

  addBufferData(typedArray, target) {
    const pad = (4 - (this.binLen % 4)) % 4;
    if (pad > 0) {
      this.chunks.push(new Uint8Array(pad));
      this.binLen += pad;
    }
    const byteOffset = this.binLen;
    const u8 = new Uint8Array(
      typedArray.buffer,
      typedArray.byteOffset,
      typedArray.byteLength,
    );
    this.chunks.push(u8.slice());
    this.binLen += u8.byteLength;
    const bvIdx = this.bufferViews.length;
    const bv = {buffer: 0, byteOffset, byteLength: u8.byteLength};
    if (target) bv.target = target;
    this.bufferViews.push(bv);
    return bvIdx;
  }

  addMaterial({name, color = [0.7, 0.7, 0.7, 1], metallic = 0.2, roughness = 0.5, doubleSided = false}) {
    const idx = this.materials.length;
    const alpha = color.length >= 4 ? color[3] : 1;
    const mat = {
      name: name || `Mat_${idx}`,
      pbrMetallicRoughness: {
        baseColorFactor: [color[0], color[1], color[2], alpha],
        metallicFactor: metallic,
        roughnessFactor: roughness,
      },
    };
    if (alpha < 0.999) mat.alphaMode = 'BLEND';
    if (doubleSided) mat.doubleSided = true;
    this.materials.push(mat);
    return idx;
  }

  addMesh(name, {positions, normals, indices}, materialIndex) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    const posBv = this.addBufferData(positions, 34962);
    const posAcc = this.accessors.length;
    this.accessors.push({
      bufferView: posBv,
      componentType: 5126,
      count: positions.length / 3,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    const nrmBv = this.addBufferData(normals, 34962);
    const nrmAcc = this.accessors.length;
    this.accessors.push({
      bufferView: nrmBv,
      componentType: 5126,
      count: normals.length / 3,
      type: 'VEC3',
    });

    const useU32 = indices instanceof Uint32Array;
    const idxBv = this.addBufferData(indices, 34963);
    const idxAcc = this.accessors.length;
    this.accessors.push({
      bufferView: idxBv,
      componentType: useU32 ? 5125 : 5123,
      count: indices.length,
      type: 'SCALAR',
    });

    const meshIdx = this.meshes.length;
    const prim = {
      attributes: {POSITION: posAcc, NORMAL: nrmAcc},
      indices: idxAcc,
    };
    if (typeof materialIndex === 'number') prim.material = materialIndex;
    this.meshes.push({name: name || `Mesh_${meshIdx}`, primitives: [prim]});
    return meshIdx;
  }

  addNode({name, mesh, translation, rotation, scale, extras, parent = null}) {
    const nodeIdx = this.nodes.length;
    const node = {name: name || `Node_${nodeIdx}`};
    if (typeof mesh === 'number') node.mesh = mesh;
    if (translation && (translation[0] !== 0 || translation[1] !== 0 || translation[2] !== 0)) {
      node.translation = translation;
    }
    if (rotation && (rotation[0] !== 0 || rotation[1] !== 0 || rotation[2] !== 0 || Math.abs(rotation[3] - 1) > 1e-6)) {
      node.rotation = rotation;
    }
    if (scale && (scale[0] !== 1 || scale[1] !== 1 || scale[2] !== 1)) {
      node.scale = scale;
    }
    if (extras && Object.keys(extras).length > 0) {
      node.extras = extras;
    }
    this.nodes.push(node);
    if (typeof parent === 'number' && this.nodes[parent]) {
      if (!this.nodes[parent].children) this.nodes[parent].children = [];
      this.nodes[parent].children.push(nodeIdx);
    } else {
      this.rootNodes.push(nodeIdx);
    }
    return nodeIdx;
  }

  toGlb() {
    const bin = new Uint8Array(this.binLen);
    let off = 0;
    for (const c of this.chunks) {
      bin.set(c, off);
      off += c.byteLength;
    }
    const gltf = {
      asset: {
        version: '2.0',
        generator: this.generator,
        ...(Object.keys(this.assetExtras).length > 0 ? {extras: this.assetExtras} : {}),
      },
      ...(this.nodes.length > 0 ? {scene: 0, scenes: [{nodes: this.rootNodes}], nodes: this.nodes} : {}),
      ...(this.meshes.length > 0 ? {meshes: this.meshes} : {}),
      ...(this.materials.length > 0 ? {materials: this.materials} : {}),
      ...(this.accessors.length > 0 ? {accessors: this.accessors} : {}),
      ...(this.bufferViews.length > 0 ? {bufferViews: this.bufferViews} : {}),
      ...(bin.byteLength > 0 ? {buffers: [{byteLength: bin.byteLength}]} : {}),
    };
    if (this.extensionsUsed.size > 0) {
      gltf.extensionsUsed = Array.from(this.extensionsUsed);
    }
    if (Object.keys(this.extensions).length > 0) {
      gltf.extensions = this.extensions;
    }
    return packGlb(gltf, bin);
  }
}
