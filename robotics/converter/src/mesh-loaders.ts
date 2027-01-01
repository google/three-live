/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Zero-dependency mesh loaders for URDF geometry: primitives (box, Z-axis cylinder,
 * sphere), STL (binary & ASCII), OBJ (+ MTL), COLLADA (.dae), and GLB 2.0.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  type Mat4,
  mat4FromAxisAngle,
  mat4FromRowMajor,
  mat4FromTrs,
  mat4Identity,
  mat4Mul,
  mat4NormalMatrix,
  mat4Scale,
  mat4TransformPoint,
  mat4Translation,
  mat4Upper3Det,
  srgbToLinear,
  type Vec3,
  type Vec4,
} from './math.js';
import {childByTag, childrenByTag, localTag, parseXml, type XmlElement} from './xml.js';

export interface LoadedTexture {
  mimeType: 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
  name?: string;
}

export interface LoadedMaterial {
  name?: string;
  /** Linear RGBA baseColorFactor in `[0, 1]`. */
  baseColorFactor: Vec4;
  metallicFactor: number;
  roughnessFactor: number;
  emissiveFactor?: Vec3;
  baseColorTexture?: LoadedTexture;
  doubleSided?: boolean;
}

export interface LoadedPrimitive {
  positions: Float32Array;
  normals: Float32Array;
  uvs?: Float32Array;
  indices: Uint32Array;
  material?: LoadedMaterial;
}

export interface LoadedMesh {
  primitives: LoadedPrimitive[];
  warnings: string[];
}

export type SubAssetResolver = (relPath: string, baseDir: string) => string;

const MAX_MESH_FILE_BYTES = 256 * 1024 * 1024;
const MAX_SCENE_INSTANCES = 4096;
const MAX_TOTAL_TRIANGLES = 5_000_000;
const MAX_TOTAL_VERTICES = 10_000_000;

const DEFAULT_MAT: LoadedMaterial = {
  baseColorFactor: [0.7, 0.72, 0.75, 1.0],
  metallicFactor: 0.1,
  roughnessFactor: 0.55,
};

function safeDecodeUri(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function clamp01(v: number, fallback = 0): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback;
}

// ---------------------------------------------------------------------------
// Geometry utilities
// ---------------------------------------------------------------------------

function computeFlatNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i] * 3;
    const i1 = indices[i + 1] * 3;
    const i2 = indices[i + 2] * 3;
    const ax = positions[i1] - positions[i0];
    const ay = positions[i1 + 1] - positions[i0 + 1];
    const az = positions[i1 + 2] - positions[i0 + 2];
    const bx = positions[i2] - positions[i0];
    const by = positions[i2 + 1] - positions[i0 + 1];
    const bz = positions[i2 + 2] - positions[i0 + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
    normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
    normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    if (l > 1e-12 && Number.isFinite(l)) {
      normals[i] /= l;
      normals[i + 1] /= l;
      normals[i + 2] /= l;
    } else {
      normals[i] = 0;
      normals[i + 1] = 0;
      normals[i + 2] = 1;
    }
  }
  return normals;
}

/** Transforms a primitive's positions and normals by `m`, flipping winding if `det < 0`. */
export function transformPrimitive(prim: LoadedPrimitive, m: Mat4): LoadedPrimitive {
  if (!m.every(Number.isFinite)) {
    throw new Error('non-finite transform matrix in mesh');
  }
  const pos = new Float32Array(prim.positions.length);
  const norm = new Float32Array(prim.normals.length);
  const nm = mat4NormalMatrix(m);
  const negDet = mat4Upper3Det(m) < 0;

  for (let i = 0; i < prim.positions.length; i += 3) {
    const p = mat4TransformPoint(m, prim.positions[i], prim.positions[i + 1], prim.positions[i + 2]);
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new Error('non-finite vertex position after mesh transform');
    }
    pos[i] = p[0];
    pos[i + 1] = p[1];
    pos[i + 2] = p[2];

    const nx = prim.normals[i];
    const ny = prim.normals[i + 1];
    const nz = prim.normals[i + 2];
    const tx = nm[0] * nx + nm[3] * ny + nm[6] * nz;
    const ty = nm[1] * nx + nm[4] * ny + nm[7] * nz;
    const tz = nm[2] * nx + nm[5] * ny + nm[8] * nz;
    const l = Math.hypot(tx, ty, tz);
    if (l > 1e-12 && Number.isFinite(l)) {
      norm[i] = tx / l;
      norm[i + 1] = ty / l;
      norm[i + 2] = tz / l;
    } else {
      norm[i] = 0;
      norm[i + 1] = 0;
      norm[i + 2] = 1;
    }
  }

  const indices = new Uint32Array(prim.indices);
  if (negDet) {
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const tmp = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = tmp;
    }
  }

  return {
    positions: pos,
    normals: norm,
    uvs: prim.uvs ? new Float32Array(prim.uvs) : undefined,
    indices,
    material: prim.material,
  };
}

export function readTextureFile(absPath: string, warnings: string[]): LoadedTexture | undefined {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
  } catch {
    warnings.push(`missing texture file "${absPath}" (using solid color fallback)`);
    return undefined;
  }
  if (!stat.isFile()) {
    warnings.push(`texture path "${absPath}" is not a regular file`);
    return undefined;
  }
  if (stat.size === 0 || stat.size > MAX_MESH_FILE_BYTES) {
    warnings.push(`texture "${absPath}" has unsupported size (${stat.size} bytes)`);
    return undefined;
  }
  const bytes = new Uint8Array(fs.readFileSync(absPath));
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return {mimeType: 'image/png', bytes, name: path.basename(absPath)};
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return {mimeType: 'image/jpeg', bytes, name: path.basename(absPath)};
  }
  warnings.push(`unsupported image format for "${absPath}" (only PNG and JPEG are embedded in GLB)`);
  return undefined;
}

function resolveSubPath(
  relPath: string,
  baseDir: string,
  resolveSub: SubAssetResolver | undefined,
  warnings: string[],
  kind: string,
): string | null {
  if (!resolveSub) return path.resolve(baseDir, relPath);
  try {
    return resolveSub(relPath, baseDir);
  } catch (e) {
    warnings.push(`skipped ${kind} "${relPath}": ${(e as Error).message}`);
    return null;
  }
}

// ---------------------------------------------------------------------------
// URDF primitives (in URDF link-local Z-up space!)
// ---------------------------------------------------------------------------

export function buildBoxPrimitive(size: Vec3): LoadedPrimitive {
  const hx = size[0] * 0.5;
  const hy = size[1] * 0.5;
  const hz = size[2] * 0.5;
  const faces: Array<{n: Vec3; verts: [Vec3, Vec3, Vec3, Vec3]}> = [
    {n: [0, 0, 1], verts: [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]},
    {n: [0, 0, -1], verts: [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]},
    {n: [1, 0, 0], verts: [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]]},
    {n: [-1, 0, 0], verts: [[-hx, hy, -hz], [-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz]]},
    {n: [0, 1, 0], verts: [[hx, hy, -hz], [-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz]]},
    {n: [0, -1, 0], verts: [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]},
  ];
  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const uvs = new Float32Array(24 * 2);
  const indices = new Uint32Array(36);
  const faceUvs = [0, 0, 1, 0, 1, 1, 0, 1];
  let v = 0;
  let idx = 0;
  for (const f of faces) {
    const base = v;
    for (let k = 0; k < 4; k++) {
      positions.set(f.verts[k], v * 3);
      normals.set(f.n, v * 3);
      uvs[v * 2] = faceUvs[k * 2];
      uvs[v * 2 + 1] = faceUvs[k * 2 + 1];
      v++;
    }
    indices[idx++] = base;
    indices[idx++] = base + 1;
    indices[idx++] = base + 2;
    indices[idx++] = base;
    indices[idx++] = base + 2;
    indices[idx++] = base + 3;
  }
  return {positions, normals, uvs, indices};
}

/**
 * Builds a URDF cylinder aligned along the **Z axis** (per URDF spec, centered at origin,
 * spanning `z in [-length/2, +length/2]`).
 */
export function buildCylinderPrimitive(radius: number, length: number, segs = 28): LoadedPrimitive {
  const hz = length * 0.5;
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const a = u * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    pos.push(radius * c, radius * s, -hz);
    norm.push(c, s, 0);
    uv.push(u, 0);
    pos.push(radius * c, radius * s, hz);
    norm.push(c, s, 0);
    uv.push(u, 1);
  }
  for (let i = 0; i < segs; i++) {
    const b0 = i * 2;
    const t0 = b0 + 1;
    const b1 = b0 + 2;
    const t1 = b0 + 3;
    idx.push(b0, b1, t1, b0, t1, t0);
  }

  // Top cap (+Z)
  const topCenter = pos.length / 3;
  pos.push(0, 0, hz);
  norm.push(0, 0, 1);
  uv.push(0.5, 0.5);
  const topRing = pos.length / 3;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    pos.push(radius * c, radius * s, hz);
    norm.push(0, 0, 1);
    uv.push(0.5 + 0.5 * c, 0.5 + 0.5 * s);
  }
  for (let i = 0; i < segs; i++) {
    idx.push(topCenter, topRing + i, topRing + i + 1);
  }

  // Bottom cap (-Z)
  const botCenter = pos.length / 3;
  pos.push(0, 0, -hz);
  norm.push(0, 0, -1);
  uv.push(0.5, 0.5);
  const botRing = pos.length / 3;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    pos.push(radius * c, radius * s, -hz);
    norm.push(0, 0, -1);
    uv.push(0.5 + 0.5 * c, 0.5 - 0.5 * s);
  }
  for (let i = 0; i < segs; i++) {
    idx.push(botCenter, botRing + i + 1, botRing + i);
  }

  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(idx),
  };
}

export function buildSpherePrimitive(radius: number, widthSegs = 24, heightSegs = 16): LoadedPrimitive {
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let y = 0; y <= heightSegs; y++) {
    const v = y / heightSegs;
    const theta = v * Math.PI;
    const st = Math.sin(theta);
    const ct = Math.cos(theta);
    for (let x = 0; x <= widthSegs; x++) {
      const u = x / widthSegs;
      const phi = u * Math.PI * 2;
      const nx = st * Math.cos(phi);
      const ny = st * Math.sin(phi);
      const nz = ct;
      pos.push(radius * nx, radius * ny, radius * nz);
      norm.push(nx, ny, nz);
      uv.push(u, 1 - v);
    }
  }
  const stride = widthSegs + 1;
  for (let y = 0; y < heightSegs; y++) {
    for (let x = 0; x < widthSegs; x++) {
      const a = y * stride + x;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      if (y > 0) idx.push(a, c, b);
      if (y < heightSegs - 1) idx.push(b, c, d);
    }
  }
  return {
    positions: new Float32Array(pos),
    normals: new Float32Array(norm),
    uvs: new Float32Array(uv),
    indices: new Uint32Array(idx),
  };
}

// ---------------------------------------------------------------------------
// STL loader (binary first, then ASCII)
// ---------------------------------------------------------------------------

export function parseStl(bytes: Uint8Array): LoadedMesh {
  // Check binary STL first: even binary STLs often begin with "solid " in their 80-byte header!
  if (bytes.byteLength >= 84) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triCount = dv.getUint32(80, true);
    const expected = 84 + triCount * 50;
    if (triCount > 0 && expected === bytes.byteLength) {
      if (triCount > MAX_TOTAL_TRIANGLES) {
        throw new Error(`binary STL triangle count (${triCount}) exceeds limit (${MAX_TOTAL_TRIANGLES})`);
      }
      const positions = new Float32Array(triCount * 9);
      const normals = new Float32Array(triCount * 9);
      const indices = new Uint32Array(triCount * 3);
      let off = 84;
      for (let t = 0; t < triCount; t++) {
        const x0 = dv.getFloat32(off + 12, true);
        const y0 = dv.getFloat32(off + 16, true);
        const z0 = dv.getFloat32(off + 20, true);
        const x1 = dv.getFloat32(off + 24, true);
        const y1 = dv.getFloat32(off + 28, true);
        const z1 = dv.getFloat32(off + 32, true);
        const x2 = dv.getFloat32(off + 36, true);
        const y2 = dv.getFloat32(off + 40, true);
        const z2 = dv.getFloat32(off + 44, true);
        if (
          !Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(z0) ||
          !Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(z1) ||
          !Number.isFinite(x2) || !Number.isFinite(y2) || !Number.isFinite(z2)
        ) {
          throw new Error(`binary STL contains non-finite vertex coordinate at triangle ${t}`);
        }
        const base = t * 9;
        positions[base] = x0; positions[base + 1] = y0; positions[base + 2] = z0;
        positions[base + 3] = x1; positions[base + 4] = y1; positions[base + 5] = z1;
        positions[base + 6] = x2; positions[base + 7] = y2; positions[base + 8] = z2;

        let nx = (y1 - y0) * (z2 - z0) - (z1 - z0) * (y2 - y0);
        let ny = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
        let nz = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
        let nl = Math.hypot(nx, ny, nz);
        if (!Number.isFinite(nl) || nl < 1e-12) {
          nx = dv.getFloat32(off, true);
          ny = dv.getFloat32(off + 4, true);
          nz = dv.getFloat32(off + 8, true);
          nl = Math.hypot(nx, ny, nz);
        }
        if (Number.isFinite(nl) && nl > 1e-12) {
          nx /= nl; ny /= nl; nz /= nl;
        } else {
          nx = 0; ny = 0; nz = 1;
        }
        normals[base] = nx; normals[base + 1] = ny; normals[base + 2] = nz;
        normals[base + 3] = nx; normals[base + 4] = ny; normals[base + 5] = nz;
        normals[base + 6] = nx; normals[base + 7] = ny; normals[base + 8] = nz;

        const vi = t * 3;
        indices[vi] = vi;
        indices[vi + 1] = vi + 1;
        indices[vi + 2] = vi + 2;
        off += 50;
      }
      return {primitives: [{positions, normals, indices}], warnings: []};
    }
  }

  // ASCII STL fallback
  const text = new TextDecoder('utf-8').decode(bytes);
  const pos: number[] = [];
  const norm: number[] = [];
  const idx: number[] = [];
  const lines = text.split(/\r?\n/);
  let curVerts: Vec3[] = [];
  const flushFacet = (): void => {
    if (curVerts.length >= 3) {
      for (let k = 1; k + 1 < curVerts.length; k++) {
        if (idx.length / 3 >= MAX_TOTAL_TRIANGLES) {
          throw new Error(`ASCII STL triangle count exceeds limit (${MAX_TOTAL_TRIANGLES})`);
        }
        const [v0, v1, v2] = [curVerts[0], curVerts[k], curVerts[k + 1]];
        const base = pos.length / 3;
        pos.push(...v0, ...v1, ...v2);
        const ax = v1[0] - v0[0], ay = v1[1] - v0[1], az = v1[2] - v0[2];
        const bx = v2[0] - v0[0], by = v2[1] - v0[1], bz = v2[2] - v0[2];
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const nl = Math.hypot(nx, ny, nz);
        if (Number.isFinite(nl) && nl > 1e-12) {
          nx /= nl; ny /= nl; nz /= nl;
        } else {
          nx = 0; ny = 0; nz = 1;
        }
        norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
        idx.push(base, base + 1, base + 2);
      }
    }
    curVerts = [];
  };

  for (const raw of lines) {
    const line = raw.trim();
    const lower = line.toLowerCase();
    if (lower.startsWith('vertex')) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        const x = Number(parts[1]);
        const y = Number(parts[2]);
        const z = Number(parts[3]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          throw new Error(`ASCII STL contains non-finite vertex coordinate: "${line}"`);
        }
        curVerts.push([x, y, z]);
      }
    } else if (lower.startsWith('endfacet') || lower.startsWith('endloop')) {
      flushFacet();
    }
  }
  flushFacet();

  if (idx.length === 0) {
    throw new Error('STL file contains no triangles');
  }
  return {
    primitives: [
      {
        positions: new Float32Array(pos),
        normals: new Float32Array(norm),
        indices: new Uint32Array(idx),
      },
    ],
    warnings: [],
  };
}

// ---------------------------------------------------------------------------
// OBJ + MTL loader
// ---------------------------------------------------------------------------

/** Extracts the texture filename from an MTL `map_Kd` argument list, skipping standard `-opt` flags. */
function parseMtlTextureFilename(parts: string[]): string {
  // Options that take numeric/string args per Wavefront MTL spec.
  const optionArgCount: Record<string, number> = {
    '-blendu': 1,
    '-blendv': 1,
    '-boost': 1,
    '-cc': 1,
    '-clamp': 1,
    '-imfchan': 1,
    '-bm': 1,
    '-texres': 1,
    '-mm': 2,
    '-o': 3,
    '-s': 3,
    '-t': 3,
  };
  let i = 1;
  while (i < parts.length && parts[i].startsWith('-')) {
    const opt = parts[i].toLowerCase();
    const maxArgs = optionArgCount[opt] ?? 1;
    i++;
    // -o/-s/-t can have 1..3 numeric args; consume up to maxArgs numeric tokens (or 1 token for string flags).
    let consumed = 0;
    while (i < parts.length && consumed < maxArgs) {
      if (opt === '-o' || opt === '-s' || opt === '-t' || opt === '-mm' || opt === '-bm' || opt === '-boost') {
        if (!Number.isFinite(Number(parts[i]))) break;
      }
      i++;
      consumed++;
    }
  }
  return parts.slice(i).join(' ').trim();
}

function parseMtlFile(
  absPath: string,
  warnings: string[],
  resolveSub?: SubAssetResolver,
): Map<string, LoadedMaterial> {
  const mats = new Map<string, LoadedMaterial>();
  if (!fs.existsSync(absPath)) {
    warnings.push(`missing MTL file "${absPath}"`);
    return mats;
  }
  const baseDir = path.dirname(absPath);
  const text = fs.readFileSync(absPath, 'utf8');
  let cur: (LoadedMaterial & {hasKd?: boolean}) | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0];
    if (cmd === 'newmtl' && parts[1]) {
      cur = {...DEFAULT_MAT, name: parts.slice(1).join(' '), baseColorFactor: [0.8, 0.8, 0.8, 1], hasKd: false};
      mats.set(cur.name!, cur);
    } else if (cur && cmd === 'Kd' && parts.length >= 4) {
      const r = Number(parts[1]), g = Number(parts[2]), b = Number(parts[3]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        cur.baseColorFactor = [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), cur.baseColorFactor[3]];
        cur.hasKd = true;
      }
    } else if (cur && cmd === 'd' && parts[1]) {
      const a = Number(parts[1]);
      if (Number.isFinite(a)) cur.baseColorFactor[3] = clamp01(a, 1);
    } else if (cur && cmd === 'Tr' && parts[1]) {
      const tr = Number(parts[1]);
      if (Number.isFinite(tr)) cur.baseColorFactor[3] = clamp01(1 - tr, 1);
    } else if (cur && cmd === 'Ns' && parts[1]) {
      const ns = Number(parts[1]);
      if (Number.isFinite(ns)) {
        const clamped = Math.max(0, Math.min(1000, ns));
        cur.roughnessFactor = Math.max(0.15, Math.min(0.95, 1 - Math.sqrt(clamped / 1000)));
      }
    } else if (cur && cmd === 'map_Kd' && parts.length >= 2) {
      const texFile = parseMtlTextureFilename(parts);
      if (texFile) {
        const resolved = resolveSubPath(texFile, baseDir, resolveSub, warnings, 'MTL texture');
        if (resolved) {
          const tex = readTextureFile(resolved, warnings);
          if (tex) {
            cur.baseColorTexture = tex;
            if (!cur.hasKd) {
              cur.baseColorFactor = [1, 1, 1, cur.baseColorFactor[3]];
            }
          }
        }
      }
    }
  }
  return mats;
}

export function parseObj(text: string, baseDir?: string, resolveSub?: SubAssetResolver): LoadedMesh {
  const warnings: string[] = [];
  const vp: number[] = [];
  const vn: number[] = [];
  const vt: number[] = [];
  const materials = new Map<string, LoadedMaterial>();

  interface Bucket {
    matName?: string;
    pos: number[];
    norm: number[];
    normValid: boolean[];
    uv: number[];
    hasAnyNorm: boolean;
    hasAllNorm: boolean;
    hasUv: boolean;
    indices: number[];
    vertMap: Map<string, number>;
  }
  const buckets = new Map<string, Bucket>();
  const getBucket = (name: string): Bucket => {
    let b = buckets.get(name);
    if (!b) {
      b = {
        matName: name || undefined,
        pos: [],
        norm: [],
        normValid: [],
        uv: [],
        hasAnyNorm: false,
        hasAllNorm: true,
        hasUv: false,
        indices: [],
        vertMap: new Map(),
      };
      buckets.set(name, b);
    }
    return b;
  };
  let curMat = '';
  let totalTris = 0;

  const resolveIdx = (raw: number, total: number): number => (raw < 0 ? total + raw : raw - 1);

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const cmd = parts[0];
    if (cmd === 'v' && parts.length >= 4) {
      const x = Number(parts[1]), y = Number(parts[2]), z = Number(parts[3]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new Error(`OBJ contains non-finite vertex position: "${line}"`);
      }
      vp.push(x, y, z);
    } else if (cmd === 'vn' && parts.length >= 4) {
      const x = Number(parts[1]), y = Number(parts[2]), z = Number(parts[3]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        vn.push(0, 0, 1);
      } else {
        const l = Math.hypot(x, y, z);
        vn.push(l > 1e-12 ? x / l : 0, l > 1e-12 ? y / l : 0, l > 1e-12 ? z / l : 1);
      }
    } else if (cmd === 'vt' && parts.length >= 3) {
      const u = Number(parts[1]), v = Number(parts[2]);
      vt.push(Number.isFinite(u) ? u : 0, Number.isFinite(v) ? 1 - v : 0);
    } else if (cmd === 'mtllib' && baseDir && parts.length >= 2) {
      const mtlRef = parts.slice(1).join(' ');
      const mtlPath = resolveSubPath(mtlRef, baseDir, resolveSub, warnings, 'MTL file');
      if (mtlPath) {
        for (const [k, m] of parseMtlFile(mtlPath, warnings, resolveSub)) {
          materials.set(k, m);
        }
      }
    } else if (cmd === 'usemtl') {
      curMat = parts.slice(1).join(' ');
    } else if (cmd === 'f' && parts.length >= 4) {
      const b = getBucket(curMat);
      const faceIdx: number[] = [];
      const pCount = vp.length / 3;
      const tCount = vt.length / 2;
      const nCount = vn.length / 3;
      for (let i = 1; i < parts.length; i++) {
        const tok = parts[i];
        const segs = tok.split('/');
        const pi = resolveIdx(parseInt(segs[0], 10), pCount);
        if (!Number.isFinite(pi) || pi < 0 || pi >= pCount) continue;
        const ti = segs[1] ? resolveIdx(parseInt(segs[1], 10), tCount) : -1;
        const ni = segs[2] ? resolveIdx(parseInt(segs[2], 10), nCount) : -1;
        const key = `${pi}/${ti}/${ni}`;
        let outI = b.vertMap.get(key);
        if (outI === undefined) {
          outI = b.pos.length / 3;
          if (outI >= MAX_TOTAL_VERTICES) {
            throw new Error(`OBJ vertex count exceeds limit (${MAX_TOTAL_VERTICES})`);
          }
          b.vertMap.set(key, outI);
          b.pos.push(vp[pi * 3], vp[pi * 3 + 1], vp[pi * 3 + 2]);
          if (ni >= 0 && ni < nCount) {
            b.hasAnyNorm = true;
            b.normValid.push(true);
            b.norm.push(vn[ni * 3], vn[ni * 3 + 1], vn[ni * 3 + 2]);
          } else {
            b.hasAllNorm = false;
            b.normValid.push(false);
            b.norm.push(0, 0, 1);
          }
          if (ti >= 0 && ti < tCount) {
            b.hasUv = true;
            b.uv.push(vt[ti * 2], vt[ti * 2 + 1]);
          } else {
            b.uv.push(0, 0);
          }
        }
        faceIdx.push(outI);
      }
      for (let k = 1; k + 1 < faceIdx.length; k++) {
        if (++totalTris > MAX_TOTAL_TRIANGLES) {
          throw new Error(`OBJ triangle count exceeds limit (${MAX_TOTAL_TRIANGLES})`);
        }
        b.indices.push(faceIdx[0], faceIdx[k], faceIdx[k + 1]);
      }
    }
  }

  const primitives: LoadedPrimitive[] = [];
  for (const b of buckets.values()) {
    if (b.indices.length === 0) continue;
    const positions = new Float32Array(b.pos);
    const indices = new Uint32Array(b.indices);
    let normals: Float32Array;
    if (!b.hasAnyNorm) {
      normals = computeFlatNormals(positions, indices);
    } else if (b.hasAllNorm) {
      normals = new Float32Array(b.norm);
    } else {
      // Mixed bucket: fill missing normals with computed geometric normals.
      const computed = computeFlatNormals(positions, indices);
      normals = new Float32Array(b.norm);
      for (let v = 0; v < b.normValid.length; v++) {
        if (!b.normValid[v]) {
          normals[v * 3] = computed[v * 3];
          normals[v * 3 + 1] = computed[v * 3 + 1];
          normals[v * 3 + 2] = computed[v * 3 + 2];
        }
      }
    }
    const uvs = b.hasUv ? new Float32Array(b.uv) : undefined;
    primitives.push({
      positions,
      normals,
      uvs,
      indices,
      material: b.matName ? materials.get(b.matName) : undefined,
    });
  }
  if (primitives.length === 0) {
    throw new Error('OBJ file contains no faces');
  }
  return {primitives, warnings};
}

// ---------------------------------------------------------------------------
// COLLADA (.dae) loader
// ---------------------------------------------------------------------------

function parseFloatList(raw: string): number[] {
  const t = raw.trim();
  if (!t) return [];
  return t.split(/\s+/).map(Number);
}

function parseIntList(raw: string): number[] {
  const t = raw.trim();
  if (!t) return [];
  return t.split(/\s+/).map((s) => parseInt(s, 10));
}

function stripHash(url: string | undefined): string {
  if (!url) return '';
  const s = url.trim();
  return s.startsWith('#') ? s.slice(1) : s;
}

function readInitFromText(el: XmlElement | undefined): string {
  if (!el) return '';
  const refEl = childByTag(el, 'ref');
  return (refEl ? refEl.text : el.text).trim();
}

interface DaeGeometryPrim {
  materialSymbol?: string;
  positions: Float32Array;
  normals: Float32Array;
  uvs?: Float32Array;
  indices: Uint32Array;
}

export function parseCollada(
  xmlSource: string,
  baseDir?: string,
  resolveSub?: SubAssetResolver,
): LoadedMesh {
  const root = parseXml(xmlSource);
  if (localTag(root.tag) !== 'COLLADA') {
    throw new Error(`expected <COLLADA> root element, got <${root.tag}>`);
  }
  const warnings: string[] = [];

  // 1. Asset unit scale and up_axis (target space is URDF link-local Z_UP).
  const assetEl = childByTag(root, 'asset');
  let unitMeter = 1.0;
  let upAxis = 'Y_UP'; // COLLADA 1.4 default when omitted.
  if (assetEl) {
    const unitEl = childByTag(assetEl, 'unit');
    if (unitEl?.attrs['meter']) {
      const m = Number(unitEl.attrs['meter']);
      if (Number.isFinite(m) && m > 0) unitMeter = m;
    }
    const upEl = childByTag(assetEl, 'up_axis');
    if (upEl?.text.trim()) {
      upAxis = upEl.text.trim().toUpperCase();
    }
  }

  let rootAssetMat = mat4Identity();
  if (unitMeter !== 1.0) {
    rootAssetMat = mat4Mul(mat4Scale(unitMeter, unitMeter, unitMeter), rootAssetMat);
  }
  if (upAxis === 'Y_UP') {
    rootAssetMat = mat4Mul(mat4FromAxisAngle(1, 0, 0, Math.PI / 2), rootAssetMat);
  } else if (upAxis === 'X_UP') {
    rootAssetMat = mat4Mul(mat4FromAxisAngle(0, 1, 0, -Math.PI / 2), rootAssetMat);
  }

  // 2. Images (all <library_images> blocks; handles COLLADA 1.4 & 1.5 <init_from><ref>).
  const imagePaths = new Map<string, string>();
  for (const libImages of childrenByTag(root, 'library_images')) {
    for (const imgEl of childrenByTag(libImages, 'image')) {
      const id = imgEl.attrs['id'];
      const initFrom = readInitFromText(childByTag(imgEl, 'init_from'));
      if (id && initFrom) {
        imagePaths.set(id, safeDecodeUri(initFrom.replace(/^file:\/\//, '')));
      }
    }
  }

  // 3. Effects (all <library_effects> blocks).
  const effects = new Map<string, LoadedMaterial>();
  for (const libEffects of childrenByTag(root, 'library_effects')) {
    for (const effEl of childrenByTag(libEffects, 'effect')) {
      const id = effEl.attrs['id'];
      if (!id) continue;
      const profile = childByTag(effEl, 'profile_COMMON');
      if (!profile) continue;

      const surfaceImage = new Map<string, string>();
      const samplerSurface = new Map<string, string>();
      for (const np of childrenByTag(profile, 'newparam')) {
        const sid = np.attrs['sid'];
        if (!sid) continue;
        const surf = childByTag(np, 'surface');
        if (surf) {
          const init = readInitFromText(childByTag(surf, 'init_from'));
          if (init) surfaceImage.set(sid, init);
        }
        const samp = childByTag(np, 'sampler2D');
        if (samp) {
          const src = childByTag(samp, 'source')?.text.trim();
          if (src) samplerSurface.set(sid, src);
        }
      }

      const tech = childByTag(profile, 'technique');
      const shader =
        tech &&
        (childByTag(tech, 'lambert') ??
          childByTag(tech, 'phong') ??
          childByTag(tech, 'blinn') ??
          childByTag(tech, 'constant'));

      const mat: LoadedMaterial = {
        name: id,
        baseColorFactor: [0.8, 0.8, 0.8, 1.0],
        metallicFactor: 0.1,
        roughnessFactor: 0.55,
      };
      if (shader) {
        const diffEl = childByTag(shader, 'diffuse');
        if (diffEl) {
          const colEl = childByTag(diffEl, 'color');
          const texEl = childByTag(diffEl, 'texture');
          if (colEl) {
            const c = parseFloatList(colEl.text);
            if (c.length >= 3 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Number.isFinite(c[2])) {
              mat.baseColorFactor = [
                srgbToLinear(c[0]),
                srgbToLinear(c[1]),
                srgbToLinear(c[2]),
                c.length >= 4 ? clamp01(c[3], 1.0) : 1.0,
              ];
            }
          } else if (texEl && baseDir) {
            const texRef = texEl.attrs['texture'] ?? '';
            const surfSid = samplerSurface.get(texRef) ?? texRef;
            const imgId = surfaceImage.get(surfSid) ?? surfSid;
            const relImg = imagePaths.get(imgId);
            if (relImg) {
              const resolvedImg = resolveSubPath(relImg, baseDir, resolveSub, warnings, 'DAE texture');
              if (resolvedImg) {
                const loaded = readTextureFile(resolvedImg, warnings);
                if (loaded) {
                  mat.baseColorTexture = loaded;
                  mat.baseColorFactor = [1, 1, 1, 1];
                }
              }
            }
          }
        }
        // Handle COLLADA <transparent> / <transparency> (A_ONE and RGB_ZERO opaque modes).
        const transEl = childByTag(shader, 'transparent');
        const transValEl = childByTag(shader, 'transparency');
        const transFloatEl = transValEl ? childByTag(transValEl, 'float') : undefined;
        const transparency = transFloatEl ? Number(transFloatEl.text.trim()) : undefined;
        if (transEl || (transparency !== undefined && Number.isFinite(transparency))) {
          const opaqueMode = (transEl?.attrs['opaque'] ?? 'A_ONE').toUpperCase();
          const tColEl = transEl ? childByTag(transEl, 'color') : undefined;
          const tc = tColEl ? parseFloatList(tColEl.text) : null;
          const tf = transparency !== undefined && Number.isFinite(transparency) ? clamp01(transparency, 1) : 1;
          let alpha = mat.baseColorFactor[3];
          if (opaqueMode === 'A_ONE') {
            const a = tc && tc.length >= 4 && Number.isFinite(tc[3]) ? clamp01(tc[3], 1) : 1;
            alpha = a * tf;
          } else if (opaqueMode === 'RGB_ZERO') {
            const lum =
              tc && tc.length >= 3 && Number.isFinite(tc[0]) && Number.isFinite(tc[1]) && Number.isFinite(tc[2])
                ? 0.2126 * clamp01(tc[0]) + 0.7152 * clamp01(tc[1]) + 0.0722 * clamp01(tc[2])
                : 0;
            alpha = clamp01(1 - lum * tf, 1);
          }
          mat.baseColorFactor[3] = clamp01(alpha, 1);
        }
        const emitEl = childByTag(shader, 'emission');
        const emitCol = emitEl ? childByTag(emitEl, 'color') : undefined;
        if (emitCol) {
          const e = parseFloatList(emitCol.text);
          if (
            e.length >= 3 &&
            Number.isFinite(e[0]) && Number.isFinite(e[1]) && Number.isFinite(e[2]) &&
            (e[0] > 0 || e[1] > 0 || e[2] > 0)
          ) {
            mat.emissiveFactor = [srgbToLinear(e[0]), srgbToLinear(e[1]), srgbToLinear(e[2])];
          }
        }
        const shinEl = childByTag(shader, 'shininess');
        const shinF = shinEl ? childByTag(shinEl, 'float') : undefined;
        if (shinF) {
          const s = Number(shinF.text.trim());
          if (Number.isFinite(s) && s >= 0) {
            mat.roughnessFactor =
              s <= 1.0
                ? Math.max(0.15, Math.min(0.95, 1 - s * 0.5))
                : Math.max(0.15, Math.min(0.95, 1 - Math.sqrt(Math.min(s, 512) / 512)));
          }
        }
      }
      effects.set(id, mat);
    }
  }

  // 4. Materials (all <library_materials> blocks).
  const materials = new Map<string, LoadedMaterial>();
  for (const libMaterials of childrenByTag(root, 'library_materials')) {
    for (const mEl of childrenByTag(libMaterials, 'material')) {
      const id = mEl.attrs['id'];
      if (!id) continue;
      const inst = childByTag(mEl, 'instance_effect');
      const effId = stripHash(inst?.attrs['url']);
      const eff = effects.get(effId);
      if (eff) {
        materials.set(id, {...eff, name: mEl.attrs['name'] || id});
      }
    }
  }

  // 5. Geometries (all <library_geometries> blocks).
  const geometries = new Map<string, DaeGeometryPrim[]>();
  for (const libGeoms of childrenByTag(root, 'library_geometries')) {
    for (const gEl of childrenByTag(libGeoms, 'geometry')) {
      const id = gEl.attrs['id'];
      const meshEl = childByTag(gEl, 'mesh');
      if (!id || !meshEl) continue;

      const sources = new Map<string, {data: number[]; stride: number; offset: number}>();
      for (const srcEl of childrenByTag(meshEl, 'source')) {
        const sid = srcEl.attrs['id'];
        const fa = childByTag(srcEl, 'float_array');
        if (!sid || !fa) continue;
        const tech = childByTag(srcEl, 'technique_common');
        const acc = tech ? childByTag(tech, 'accessor') : undefined;
        const rawStride = parseInt(acc?.attrs['stride'] ?? '3', 10);
        const stride = Number.isFinite(rawStride) && rawStride >= 1 ? rawStride : 3;
        const rawOffset = parseInt(acc?.attrs['offset'] ?? '0', 10);
        const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
        sources.set(sid, {data: parseFloatList(fa.text), stride, offset});
      }

      const verticesMap = new Map<string, {posSource: string; normSource?: string; uvSource?: string}>();
      for (const vEl of childrenByTag(meshEl, 'vertices')) {
        const vid = vEl.attrs['id'];
        if (!vid) continue;
        let posSource = '';
        let normSource: string | undefined;
        let uvSource: string | undefined;
        for (const inp of childrenByTag(vEl, 'input')) {
          const sem = inp.attrs['semantic'];
          const src = stripHash(inp.attrs['source']);
          if (sem === 'POSITION') posSource = src;
          else if (sem === 'NORMAL') normSource = src;
          else if (sem === 'TEXCOORD') uvSource = src;
        }
        if (posSource) verticesMap.set(vid, {posSource, normSource, uvSource});
      }

      const primList: DaeGeometryPrim[] = [];
      for (const child of meshEl.children) {
        const tag = localTag(child.tag);
        if (tag !== 'triangles' && tag !== 'polylist' && tag !== 'polygons') continue;

        const inputs = childrenByTag(child, 'input');
        let maxOffset = 0;
        let vertOffset = -1;
        let vertId = '';
        let normOffset = -1;
        let normSrcId = '';
        let uvOffset = -1;
        let uvSrcId = '';
        for (const inp of inputs) {
          const off = parseInt(inp.attrs['offset'] ?? '0', 10);
          if (!Number.isFinite(off) || off < 0) {
            throw new Error(`COLLADA geometry "${id}" has negative/invalid <input offset>`);
          }
          if (off > maxOffset) maxOffset = off;
          const sem = inp.attrs['semantic'];
          const src = stripHash(inp.attrs['source']);
          if (sem === 'VERTEX') {
            vertOffset = off;
            vertId = src;
          } else if (sem === 'NORMAL' && normOffset === -1) {
            normOffset = off;
            normSrcId = src;
          } else if (sem === 'TEXCOORD' && uvOffset === -1) {
            uvOffset = off;
            uvSrcId = src;
          }
        }
        const vInfo = verticesMap.get(vertId);
        if (vertOffset < 0 || !vInfo) continue;
        const posSrc = sources.get(vInfo.posSource);
        if (!posSrc || posSrc.stride < 3) continue;

        const rawNormSrc =
          normOffset >= 0
            ? sources.get(normSrcId)
            : vInfo.normSource
              ? sources.get(vInfo.normSource)
              : undefined;
        const normSrc = rawNormSrc && rawNormSrc.stride >= 3 ? rawNormSrc : undefined;
        const rawUvSrc =
          uvOffset >= 0
            ? sources.get(uvSrcId)
            : vInfo.uvSource
              ? sources.get(vInfo.uvSource)
              : undefined;
        const uvSrc = rawUvSrc && rawUvSrc.stride >= 2 ? rawUvSrc : undefined;
        const inputStride = maxOffset + 1;

        const outPos: number[] = [];
        const outNorm: number[] = [];
        const outNormValid: boolean[] = [];
        const outUv: number[] = [];
        const outIdx: number[] = [];
        const dedup = new Map<string, number>();

        const emitVertex = (pArr: number[], base: number): number => {
          const vi = pArr[base + vertOffset];
          const po = posSrc.offset + vi * posSrc.stride;
          if (!Number.isFinite(vi) || vi < 0 || po + 2 >= posSrc.data.length) {
            return -1;
          }
          const px = posSrc.data[po], py = posSrc.data[po + 1], pz = posSrc.data[po + 2];
          if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
            throw new Error(`COLLADA geometry "${id}" contains non-finite vertex position`);
          }
          const ni = normOffset >= 0 ? pArr[base + normOffset] : vInfo.normSource ? vi : -1;
          const ti = uvOffset >= 0 ? pArr[base + uvOffset] : vInfo.uvSource ? vi : -1;
          const key = `${vi}/${ni}/${ti}`;
          let idx = dedup.get(key);
          if (idx !== undefined) return idx;
          idx = outPos.length / 3;
          if (idx >= MAX_TOTAL_VERTICES) {
            throw new Error(`COLLADA geometry "${id}" exceeds vertex limit (${MAX_TOTAL_VERTICES})`);
          }
          dedup.set(key, idx);
          outPos.push(px, py, pz);
          if (normSrc) {
            const no = normSrc.offset + ni * normSrc.stride;
            if (Number.isFinite(ni) && ni >= 0 && no + 2 < normSrc.data.length) {
              const nx = normSrc.data[no], ny = normSrc.data[no + 1], nz = normSrc.data[no + 2];
              const l = Math.hypot(nx, ny, nz);
              if (Number.isFinite(l) && l > 1e-12) {
                outNorm.push(nx / l, ny / l, nz / l);
                outNormValid.push(true);
              } else {
                outNorm.push(0, 0, 1);
                outNormValid.push(false);
              }
            } else {
              outNorm.push(0, 0, 1);
              outNormValid.push(false);
            }
          }
          if (uvSrc) {
            const to = uvSrc.offset + ti * uvSrc.stride;
            if (Number.isFinite(ti) && ti >= 0 && to + 1 < uvSrc.data.length) {
              const u = uvSrc.data[to], v = uvSrc.data[to + 1];
              outUv.push(Number.isFinite(u) ? u : 0, Number.isFinite(v) ? 1 - v : 0);
            } else {
              outUv.push(0, 0);
            }
          }
          return idx;
        };

        if (tag === 'triangles') {
          const pEl = childByTag(child, 'p');
          if (!pEl) continue;
          const pArr = parseIntList(pEl.text);
          const vertCount = Math.floor(pArr.length / inputStride);
          for (let i = 0; i + 2 < vertCount; i += 3) {
            const i0 = emitVertex(pArr, i * inputStride);
            const i1 = emitVertex(pArr, (i + 1) * inputStride);
            const i2 = emitVertex(pArr, (i + 2) * inputStride);
            if (i0 >= 0 && i1 >= 0 && i2 >= 0) outIdx.push(i0, i1, i2);
          }
        } else if (tag === 'polylist') {
          const pEl = childByTag(child, 'p');
          const vcEl = childByTag(child, 'vcount');
          if (!pEl || !vcEl) continue;
          const pArr = parseIntList(pEl.text);
          const vcounts = parseIntList(vcEl.text);
          let cursor = 0;
          for (const vc of vcounts) {
            if (!Number.isFinite(vc) || vc < 0) {
              throw new Error(`COLLADA geometry "${id}" has negative/invalid <vcount> entry (${vc})`);
            }
            if (vc >= 3 && (cursor + vc) * inputStride <= pArr.length) {
              const first = emitVertex(pArr, cursor * inputStride);
              let prev = emitVertex(pArr, (cursor + 1) * inputStride);
              for (let k = 2; k < vc; k++) {
                const cur = emitVertex(pArr, (cursor + k) * inputStride);
                if (first >= 0 && prev >= 0 && cur >= 0) outIdx.push(first, prev, cur);
                prev = cur;
              }
            }
            cursor += vc;
          }
        } else if (tag === 'polygons') {
          for (const pEl of childrenByTag(child, 'p')) {
            const pArr = parseIntList(pEl.text);
            const vc = Math.floor(pArr.length / inputStride);
            if (vc < 3) continue;
            const first = emitVertex(pArr, 0);
            let prev = emitVertex(pArr, inputStride);
            for (let k = 2; k < vc; k++) {
              const cur = emitVertex(pArr, k * inputStride);
              if (first >= 0 && prev >= 0 && cur >= 0) outIdx.push(first, prev, cur);
              prev = cur;
            }
          }
        }

        if (outIdx.length === 0) continue;
        const positions = new Float32Array(outPos);
        const indices = new Uint32Array(outIdx);
        let normals: Float32Array;
        if (!normSrc) {
          normals = computeFlatNormals(positions, indices);
        } else if (outNormValid.every(Boolean)) {
          normals = new Float32Array(outNorm);
        } else {
          const computed = computeFlatNormals(positions, indices);
          normals = new Float32Array(outNorm);
          for (let v = 0; v < outNormValid.length; v++) {
            if (!outNormValid[v]) {
              normals[v * 3] = computed[v * 3];
              normals[v * 3 + 1] = computed[v * 3 + 1];
              normals[v * 3 + 2] = computed[v * 3 + 2];
            }
          }
        }
        const uvs = uvSrc && outUv.length === (outPos.length / 3) * 2 ? new Float32Array(outUv) : undefined;
        primList.push({
          materialSymbol: child.attrs['material']?.trim() || undefined,
          positions,
          normals,
          uvs,
          indices,
        });
      }
      if (primList.length > 0) {
        geometries.set(id, primList);
      }
    }
  }

  // 6. Reusable nodes (all <library_nodes> blocks, indexing nested <node id> too).
  const libNodeById = new Map<string, XmlElement>();
  const indexNodesRecursively = (el: XmlElement): void => {
    for (const n of childrenByTag(el, 'node')) {
      if (n.attrs['id']) libNodeById.set(n.attrs['id'], n);
      indexNodesRecursively(n);
    }
  };
  for (const libNodes of childrenByTag(root, 'library_nodes')) {
    indexNodesRecursively(libNodes);
  }

  const primitives: LoadedPrimitive[] = [];
  let visitedInstances = 0;
  let emittedTriangles = 0;

  const nodeLocalMatrix = (nodeEl: XmlElement): Mat4 => {
    let m = mat4Identity();
    for (const ch of nodeEl.children) {
      const t = localTag(ch.tag);
      if (t === 'matrix') {
        const vals = parseFloatList(ch.text);
        if (vals.length === 16 && vals.every(Number.isFinite)) m = mat4Mul(m, mat4FromRowMajor(vals));
      } else if (t === 'translate') {
        const v = parseFloatList(ch.text);
        if (v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])) {
          m = mat4Mul(m, mat4Translation(v[0], v[1], v[2]));
        }
      } else if (t === 'rotate') {
        const v = parseFloatList(ch.text);
        if (v.length >= 4 && v.slice(0, 4).every(Number.isFinite)) {
          m = mat4Mul(m, mat4FromAxisAngle(v[0], v[1], v[2], (v[3] * Math.PI) / 180));
        }
      } else if (t === 'scale') {
        const v = parseFloatList(ch.text);
        if (v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])) {
          m = mat4Mul(m, mat4Scale(v[0], v[1], v[2]));
        }
      }
    }
    return m;
  };

  const visitNode = (
    nodeEl: XmlElement,
    parentWorld: Mat4,
    depth: number,
    ancestors: Set<XmlElement>,
  ): void => {
    if (ancestors.has(nodeEl)) {
      throw new Error('COLLADA scene contains cyclic <instance_node> reference');
    }
    if (++visitedInstances > MAX_SCENE_INSTANCES) {
      throw new Error(`COLLADA scene exceeds maximum node instance limit (${MAX_SCENE_INSTANCES})`);
    }
    if (depth > 128) {
      throw new Error('COLLADA scene exceeds maximum nesting depth (128)');
    }
    ancestors.add(nodeEl);
    try {
      const world = mat4Mul(parentWorld, nodeLocalMatrix(nodeEl));

      for (const ig of childrenByTag(nodeEl, 'instance_geometry')) {
        const gid = stripHash(ig.attrs['url']);
        const geoms = geometries.get(gid);
        if (!geoms) continue;

        const symMap = new Map<string, string>();
        const bm = childByTag(ig, 'bind_material');
        const tc = bm ? childByTag(bm, 'technique_common') : undefined;
        if (tc) {
          for (const im of childrenByTag(tc, 'instance_material')) {
            const sym = im.attrs['symbol']?.trim();
            const tgt = stripHash(im.attrs['target']);
            if (sym && tgt) symMap.set(sym, tgt);
          }
        }

        for (const gp of geoms) {
          emittedTriangles += gp.indices.length / 3;
          if (emittedTriangles > MAX_TOTAL_TRIANGLES) {
            throw new Error(`COLLADA mesh exceeds maximum triangle limit (${MAX_TOTAL_TRIANGLES})`);
          }
          const targetMatId = gp.materialSymbol ? symMap.get(gp.materialSymbol) ?? gp.materialSymbol : undefined;
          const mat = targetMatId ? materials.get(targetMatId) : undefined;
          primitives.push(
            transformPrimitive(
              {
                positions: gp.positions,
                normals: gp.normals,
                uvs: gp.uvs,
                indices: gp.indices,
                material: mat,
              },
              world,
            ),
          );
        }
      }

      for (const inNode of childrenByTag(nodeEl, 'instance_node')) {
        const target = libNodeById.get(stripHash(inNode.attrs['url']));
        if (target) visitNode(target, world, depth + 1, ancestors);
      }
      for (const childNode of childrenByTag(nodeEl, 'node')) {
        visitNode(childNode, world, depth + 1, ancestors);
      }
    } finally {
      ancestors.delete(nodeEl);
    }
  };

  const sceneEl = childByTag(root, 'scene');
  const instSceneUrl = stripHash(sceneEl ? childByTag(sceneEl, 'instance_visual_scene')?.attrs['url'] : undefined);
  const visualScenes: XmlElement[] = [];
  for (const libScenes of childrenByTag(root, 'library_visual_scenes')) {
    visualScenes.push(...childrenByTag(libScenes, 'visual_scene'));
  }
  const activeScene =
    (instSceneUrl ? visualScenes.find((s) => s.attrs['id'] === instSceneUrl) : undefined) ??
    visualScenes[0];

  if (activeScene) {
    const ancestors = new Set<XmlElement>();
    for (const topNode of childrenByTag(activeScene, 'node')) {
      visitNode(topNode, rootAssetMat, 0, ancestors);
    }
  } else {
    for (const geoms of geometries.values()) {
      for (const gp of geoms) {
        emittedTriangles += gp.indices.length / 3;
        if (emittedTriangles > MAX_TOTAL_TRIANGLES) {
          throw new Error(`COLLADA mesh exceeds maximum triangle limit (${MAX_TOTAL_TRIANGLES})`);
        }
        primitives.push(
          transformPrimitive(
            {
              positions: gp.positions,
              normals: gp.normals,
              uvs: gp.uvs,
              indices: gp.indices,
              material: gp.materialSymbol ? materials.get(gp.materialSymbol) : undefined,
            },
            rootAssetMat,
          ),
        );
      }
    }
  }

  if (primitives.length === 0) {
    throw new Error('COLLADA (.dae) file contains no triangle geometry');
  }
  return {primitives, warnings};
}

// ---------------------------------------------------------------------------
// GLB 2.0 mesh loader (for URDFs referencing pre-exported .glb meshes)
// ---------------------------------------------------------------------------

/**
 * Loads triangles, materials, embedded textures, and scene hierarchy transforms from a binary
 * GLB 2.0 mesh. Applies glTF 2.0 Y-up -> URDF Z-up (`Rx(+90 deg)`) so standard glTF assets align
 * with ROS REP-103 link space, matching COLLADA `Y_UP` handling.
 */
export function parseGlbMeshes(bytes: Uint8Array): LoadedMesh {
  if (bytes.byteLength < 20) throw new Error('GLB file is too short');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes[0] !== 0x67 ||
    bytes[1] !== 0x6c ||
    bytes[2] !== 0x54 ||
    bytes[3] !== 0x46 ||
    dv.getUint32(4, true) !== 2
  ) {
    throw new Error('invalid GLB 2.0 header');
  }
  const declaredLen = dv.getUint32(8, true);
  if (declaredLen < 20 || declaredLen > bytes.byteLength) {
    throw new Error('invalid GLB declared length');
  }
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLen > declaredLen) {
    throw new Error('invalid GLB JSON chunk');
  }
  const gltf = JSON.parse(new TextDecoder('utf-8').decode(bytes.subarray(20, 20 + jsonLen)));

  if (Array.isArray(gltf.extensionsRequired)) {
    const unsupported = gltf.extensionsRequired.filter(
      (ext: unknown) => typeof ext === 'string' && ext !== 'KHR_node_visibility',
    );
    if (unsupported.length > 0) {
      throw new Error(
        `GLB mesh requires unsupported extension(s): ${unsupported.join(', ')} (decompress first, e.g. with gltf-transform)`,
      );
    }
  }

  let bin: Uint8Array = new Uint8Array(0);
  const binOff = 20 + jsonLen;
  if (binOff + 8 <= declaredLen && dv.getUint32(binOff + 4, true) === 0x004e4942) {
    const binLen = dv.getUint32(binOff, true);
    if (binOff + 8 + binLen > declaredLen) {
      throw new Error('GLB BIN chunk exceeds container length');
    }
    bin = bytes.subarray(binOff + 8, binOff + 8 + binLen);
  }

  const getCheckedAccessor = (accIdx: number, expectedType: 'VEC3' | 'VEC2' | 'SCALAR') => {
    if (!Number.isInteger(accIdx) || accIdx < 0 || !Array.isArray(gltf.accessors) || accIdx >= gltf.accessors.length) {
      throw new Error(`GLB accessor index ${accIdx} out of bounds`);
    }
    const acc = gltf.accessors[accIdx];
    if (!acc || typeof acc !== 'object') throw new Error(`GLB accessor ${accIdx} is invalid`);
    if (acc.sparse) throw new Error(`GLB sparse accessor ${accIdx} is not supported`);
    if (acc.type !== expectedType) {
      throw new Error(`GLB accessor ${accIdx}: expected type ${expectedType}, got ${acc.type}`);
    }
    if (!Number.isInteger(acc.count) || acc.count <= 0 || acc.count > MAX_TOTAL_VERTICES) {
      throw new Error(`GLB accessor ${accIdx} has invalid count ${acc.count}`);
    }
    if (!Number.isInteger(acc.bufferView) || !Array.isArray(gltf.bufferViews) || acc.bufferView < 0 || acc.bufferView >= gltf.bufferViews.length) {
      throw new Error(`GLB accessor ${accIdx} missing valid bufferView`);
    }
    const bv = gltf.bufferViews[acc.bufferView];
    if (!bv || (bv.buffer ?? 0) !== 0) {
      throw new Error(`GLB bufferView ${acc.bufferView} must reference embedded buffer 0`);
    }
    const bvOff = bv.byteOffset ?? 0;
    const bvLen = bv.byteLength ?? 0;
    const accOff = acc.byteOffset ?? 0;
    if (bvOff < 0 || bvLen <= 0 || accOff < 0 || bvOff + bvLen > bin.byteLength) {
      throw new Error(`GLB bufferView ${acc.bufferView} is out of BIN bounds`);
    }
    return {acc, bv, bvOff, bvLen, accOff};
  };

  const readAccessorFloats = (accIdx: number, expectedType: 'VEC3' | 'VEC2'): Float32Array => {
    const {acc, bv, bvOff, bvLen, accOff} = getCheckedAccessor(accIdx, expectedType);
    const comps = expectedType === 'VEC3' ? 3 : 2;
    const ct = acc.componentType;
    let compBytes: number;
    if (ct === 5126 /* FLOAT */) {
      compBytes = 4;
    } else if (ct === 5123 /* UNSIGNED_SHORT */ && acc.normalized) {
      compBytes = 2;
    } else if (ct === 5121 /* UNSIGNED_BYTE */ && acc.normalized) {
      compBytes = 1;
    } else {
      throw new Error(`GLB accessor ${accIdx}: unsupported componentType ${ct} (normalized=${Boolean(acc.normalized)})`);
    }
    const elemBytes = comps * compBytes;
    const stride = bv.byteStride ?? elemBytes;
    if (stride < elemBytes) {
      throw new Error(`GLB accessor ${accIdx}: invalid byteStride ${stride}`);
    }
    const relEnd = accOff + (acc.count - 1) * stride + elemBytes;
    if (relEnd > bvLen || bvOff + relEnd > bin.byteLength) {
      throw new Error(`GLB accessor ${accIdx} exceeds bufferView/BIN bounds`);
    }
    const out = new Float32Array(acc.count * comps);
    const bdv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const start = bvOff + accOff;
    for (let i = 0; i < acc.count; i++) {
      const o = start + i * stride;
      for (let c = 0; c < comps; c++) {
        const val =
          ct === 5126
            ? bdv.getFloat32(o + c * 4, true)
            : ct === 5123
              ? bdv.getUint16(o + c * 2, true) / 65535
              : bdv.getUint8(o + c) / 255;
        if (!Number.isFinite(val)) {
          throw new Error(`GLB accessor ${accIdx} contains non-finite float`);
        }
        out[i * comps + c] = val;
      }
    }
    return out;
  };

  const readAccessorIndices = (accIdx: number, vertCount: number): Uint32Array => {
    const {acc, bv, bvOff, bvLen, accOff} = getCheckedAccessor(accIdx, 'SCALAR');
    const ct = acc.componentType;
    let elemSize: number;
    if (ct === 5121) elemSize = 1;
    else if (ct === 5123) elemSize = 2;
    else if (ct === 5125) elemSize = 4;
    else throw new Error(`GLB index accessor ${accIdx}: unsupported componentType ${ct}`);
    const stride = bv.byteStride ?? elemSize;
    if (stride < elemSize) throw new Error(`GLB index accessor ${accIdx}: invalid byteStride ${stride}`);
    const relEnd = accOff + (acc.count - 1) * stride + elemSize;
    if (relEnd > bvLen || bvOff + relEnd > bin.byteLength) {
      throw new Error(`GLB index accessor ${accIdx} exceeds bufferView/BIN bounds`);
    }
    const out = new Uint32Array(acc.count);
    const bdv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const start = bvOff + accOff;
    for (let i = 0; i < acc.count; i++) {
      const o = start + i * stride;
      const v =
        ct === 5121
          ? bdv.getUint8(o)
          : ct === 5123
            ? bdv.getUint16(o, true)
            : bdv.getUint32(o, true);
      if (v >= vertCount) {
        throw new Error(`GLB index ${v} out of bounds for vertex count ${vertCount}`);
      }
      out[i] = v;
    }
    return out;
  };

  const readEmbeddedTexture = (texIdx: number | undefined): LoadedTexture | undefined => {
    if (typeof texIdx !== 'number') return undefined;
    const tex = gltf.textures?.[texIdx];
    if (!tex || typeof tex.source !== 'number') return undefined;
    const img = gltf.images?.[tex.source];
    if (!img || typeof img.bufferView !== 'number') return undefined;
    const bv = gltf.bufferViews?.[img.bufferView];
    if (!bv || (bv.buffer ?? 0) !== 0) return undefined;
    const start = bv.byteOffset || 0;
    const len = bv.byteLength || 0;
    if (len <= 0 || start < 0 || start + len > bin.byteLength) return undefined;
    const slice = new Uint8Array(bin.subarray(start, start + len));
    const mime =
      img.mimeType === 'image/png' || img.mimeType === 'image/jpeg'
        ? img.mimeType
        : slice.length >= 4 && slice[0] === 0x89 && slice[1] === 0x50
          ? 'image/png'
          : slice.length >= 3 && slice[0] === 0xff && slice[1] === 0xd8
            ? 'image/jpeg'
            : undefined;
    return mime ? {mimeType: mime, bytes: slice, name: img.name} : undefined;
  };

  const meshPrims: LoadedPrimitive[][] = [];
  for (const mesh of gltf.meshes ?? []) {
    const list: LoadedPrimitive[] = [];
    for (const p of mesh.primitives ?? []) {
      if ((p.mode ?? 4) !== 4 || p.attributes?.POSITION === undefined) continue;
      const positions = readAccessorFloats(p.attributes.POSITION, 'VEC3');
      const vertCount = positions.length / 3;
      const indices =
        p.indices !== undefined
          ? readAccessorIndices(p.indices, vertCount)
          : Uint32Array.from({length: vertCount}, (_, i) => i);
      if (indices.length < 3 || indices.length % 3 !== 0) {
        throw new Error(`GLB TRIANGLES primitive has invalid index count ${indices.length}`);
      }
      let normals: Float32Array;
      if (p.attributes.NORMAL !== undefined) {
        normals = readAccessorFloats(p.attributes.NORMAL, 'VEC3');
        if (normals.length !== positions.length) {
          throw new Error('GLB NORMAL accessor count does not match POSITION count');
        }
      } else {
        normals = computeFlatNormals(positions, indices);
      }
      let uvs: Float32Array | undefined;
      if (p.attributes.TEXCOORD_0 !== undefined) {
        uvs = readAccessorFloats(p.attributes.TEXCOORD_0, 'VEC2');
        if (uvs.length !== vertCount * 2) {
          throw new Error('GLB TEXCOORD_0 accessor count does not match POSITION count');
        }
      }
      let material: LoadedMaterial | undefined;
      if (typeof p.material === 'number' && gltf.materials?.[p.material]) {
        const gm = gltf.materials[p.material];
        const pbr = gm.pbrMetallicRoughness ?? {};
        const baseColorTexture = readEmbeddedTexture(pbr.baseColorTexture?.index);
        const bcf = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 4
          ? [
              clamp01(pbr.baseColorFactor[0], 1),
              clamp01(pbr.baseColorFactor[1], 1),
              clamp01(pbr.baseColorFactor[2], 1),
              clamp01(pbr.baseColorFactor[3], 1),
            ] as Vec4
          : ([1, 1, 1, 1] as Vec4);
        const emissiveFactor: Vec3 | undefined =
          Array.isArray(gm.emissiveFactor) && gm.emissiveFactor.length >= 3
            ? [
                clamp01(gm.emissiveFactor[0], 0),
                clamp01(gm.emissiveFactor[1], 0),
                clamp01(gm.emissiveFactor[2], 0),
              ]
            : undefined;
        material = {
          name: gm.name,
          baseColorFactor: bcf,
          metallicFactor: clamp01(pbr.metallicFactor ?? 0.1, 0.1),
          roughnessFactor: clamp01(pbr.roughnessFactor ?? 0.55, 0.55),
          ...(emissiveFactor ? {emissiveFactor} : {}),
          ...(baseColorTexture ? {baseColorTexture} : {}),
          doubleSided: Boolean(gm.doubleSided),
        };
      }
      list.push({positions, normals, uvs, indices, material});
    }
    meshPrims.push(list);
  }

  // Convert glTF 2.0 Y-up mesh coordinates to URDF Z-up link space (`Rx(+90 deg)`).
  const rootGlbToUrdf = mat4FromAxisAngle(1, 0, 0, Math.PI / 2);
  const primitives: LoadedPrimitive[] = [];
  const gltfNodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
  const activeScene = Array.isArray(gltf.scenes) ? gltf.scenes[gltf.scene ?? 0] : undefined;
  const rootNodes: number[] = Array.isArray(activeScene?.nodes) ? activeScene.nodes : [];

  let visitedInstances = 0;
  let emittedTriangles = 0;

  if (gltfNodes.length > 0 && rootNodes.length > 0) {
    const ancestors = new Set<number>();
    const visit = (ni: number, parentWorld: Mat4, depth: number): void => {
      if (!Number.isInteger(ni) || ni < 0 || ni >= gltfNodes.length) return;
      if (ancestors.has(ni)) {
        throw new Error(`GLB mesh contains cyclic node hierarchy involving node ${ni}`);
      }
      if (++visitedInstances > MAX_SCENE_INSTANCES) {
        throw new Error(`GLB mesh exceeds maximum node instance limit (${MAX_SCENE_INSTANCES})`);
      }
      if (depth > 128) {
        throw new Error('GLB mesh exceeds maximum node depth (128)');
      }
      ancestors.add(ni);
      try {
        const node = gltfNodes[ni];
        const local: Mat4 =
          Array.isArray(node.matrix) && node.matrix.length === 16
            ? (node.matrix as Mat4)
            : mat4FromTrs(node.translation, node.rotation, node.scale);
        if (!local.every(Number.isFinite)) {
          throw new Error(`GLB node ${ni} has non-finite transform`);
        }
        const world = mat4Mul(parentWorld, local);
        if (typeof node.mesh === 'number' && meshPrims[node.mesh]) {
          for (const p of meshPrims[node.mesh]) {
            emittedTriangles += p.indices.length / 3;
            if (emittedTriangles > MAX_TOTAL_TRIANGLES) {
              throw new Error(`GLB mesh exceeds maximum triangle limit (${MAX_TOTAL_TRIANGLES})`);
            }
            primitives.push(transformPrimitive(p, world));
          }
        }
        if (Array.isArray(node.children)) {
          for (const ci of node.children) visit(ci, world, depth + 1);
        }
      } finally {
        ancestors.delete(ni);
      }
    };
    for (const rn of rootNodes) visit(rn, rootGlbToUrdf, 0);
  } else {
    for (const list of meshPrims) {
      for (const p of list) {
        emittedTriangles += p.indices.length / 3;
        if (emittedTriangles > MAX_TOTAL_TRIANGLES) {
          throw new Error(`GLB mesh exceeds maximum triangle limit (${MAX_TOTAL_TRIANGLES})`);
        }
        primitives.push(transformPrimitive(p, rootGlbToUrdf));
      }
    }
  }

  if (primitives.length === 0) {
    throw new Error('GLB mesh file contains no TRIANGLES primitives');
  }
  return {primitives, warnings: []};
}

/** Dispatches mesh loading by file extension (`.stl`, `.dae`, `.obj`, `.glb`). */
export function loadMeshFile(absPath: string, resolveSub?: SubAssetResolver): LoadedMesh {
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`mesh path "${absPath}" is not a regular file`);
  }
  if (stat.size > MAX_MESH_FILE_BYTES) {
    throw new Error(`mesh file "${absPath}" (${stat.size} bytes) exceeds size limit (${MAX_MESH_FILE_BYTES} bytes)`);
  }
  const ext = path.extname(absPath).toLowerCase();
  const baseDir = path.dirname(absPath);
  if (ext === '.stl') {
    return parseStl(new Uint8Array(fs.readFileSync(absPath)));
  }
  if (ext === '.dae') {
    return parseCollada(fs.readFileSync(absPath, 'utf8'), baseDir, resolveSub);
  }
  if (ext === '.obj') {
    return parseObj(fs.readFileSync(absPath, 'utf8'), baseDir, resolveSub);
  }
  if (ext === '.glb') {
    return parseGlbMeshes(new Uint8Array(fs.readFileSync(absPath)));
  }
  throw new Error(
    `unsupported mesh format "${ext}" for "${absPath}" (supported: .stl, .dae, .obj, .glb)`,
  );
}
