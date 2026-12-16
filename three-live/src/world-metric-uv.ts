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
 * @fileoverview Compile-time world-space metric `TEXCOORD_0` projection (P2b).
 * Opt-in via `userData.xr.material = { uvSpace: 'world-metric', tileSizeMeters }`
 * on a mesh, geometry, or material. Emits standard glTF 2.0 `TEXCOORD_0` with
 * zero viewer runtime overhead and seam-splits indexed vertices across axis seams.
 */

export type MaterialUvSpace = 'mesh' | 'world-metric';

export interface MaterialUvOptions {
  readonly uvSpace: MaterialUvSpace;
  readonly tileSizeMeters: [number, number];
}

export interface WorldMetricUvSpec {
  readonly tileU: number;
  readonly tileV: number;
}

export interface WorldMetricProjectionResult {
  readonly remap: Uint32Array | null;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array | Uint32Array | null;
  readonly vertexCount: number;
}

const DYN_XR =
  /^(interactive|grabbable|grab|scalable|scale|billboard|follow|orbit|handles|explode|interact|joint|character|agent|ik)$/;
const DYN_PTR =
  /^\/nodes\/(?:(\d+)|\{([^}]+)\})\/(translation|rotation|scale|matrix|weights)\b/;
const DYN_PATH = /^(translation|rotation|scale|weights)$/;
const isFin = Number.isFinite;
const abs = Math.abs;

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
const hasUv = (r: Record<string, unknown> | null) =>
  r && (r.uvSpace !== undefined || r.tileSizeMeters !== undefined) ? r : null;

/** Strictly positive finite tile size with a finite reciprocal. */
export const isPositiveFiniteTile = (v: unknown): v is number =>
  typeof v === 'number' && isFin(v) && v > 0 && isFin(1 / v);

/** Normalizes `tileSizeMeters` to positive finite `[u, v]` (invalid entries -> `1`). */
export function parseTileSizeMeters(raw: unknown): [number, number] {
  const p = (v: unknown) => (isPositiveFiniteTile(v) ? v : 1);
  if (typeof raw === 'number') {
    const v = p(raw);
    return [v, v];
  }
  return Array.isArray(raw) && raw.length
    ? [p(raw[0]), p(raw.length === 1 ? raw[0] : raw[1])]
    : [1, 1];
}

/** Parses `uvSpace` / `tileSizeMeters` from a `userData.xr.material` record. */
export function parseMaterialUv(raw: unknown): MaterialUvOptions | null {
  const r = hasUv(rec(raw));
  return r
    ? {
        uvSpace: r.uvSpace === 'world-metric' ? 'world-metric' : 'mesh',
        tileSizeMeters: parseTileSizeMeters(r.tileSizeMeters),
      }
    : null;
}

/** Resolves effective world-metric UV spec (`null` when not `'world-metric'`). */
export function resolveWorldMetricUvSpec(
  // tslint:disable-next-line:no-any
  node: any,
  // tslint:disable-next-line:no-any
  geo: any,
  // tslint:disable-next-line:no-any
  mat: any,
  preferMat = false,
): WorldMetricUvSpec | null {
  const mUd = rec(mat?.userData), mXr = rec(mUd?.xr);
  const mR = hasUv(rec(mXr?.material)) || hasUv(mXr) || hasUv(mUd);
  const nR = rec(node?.userData?.xr?.material), gR = rec(geo?.userData?.xr?.material);
  let space: unknown, tile: unknown;
  for (const r of preferMat ? [mR, nR, gR] : [nR, mR, gR]) {
    if (!r) continue;
    if (!space && (r.uvSpace === 'world-metric' || r.uvSpace === 'mesh')) space = r.uvSpace;
    if (tile === undefined && r.tileSizeMeters !== undefined) tile = r.tileSizeMeters;
  }
  if (space !== 'world-metric') return null;
  const [tileU, tileV] = parseTileSizeMeters(tile);
  return {tileU, tileV};
}

/** Marks instanced, skinned, morphed, interactive, and animated nodes + descendants. */
export function collectDynamicUvNodes(
  // tslint:disable-next-line:no-any
  nodes: ReadonlyArray<any>,
  // tslint:disable-next-line:no-any
  nodeObjs: ReadonlyArray<any>,
  // tslint:disable-next-line:no-any
  anims?: ReadonlyArray<any>,
  // tslint:disable-next-line:no-any
  interExt?: any,
  // tslint:disable-next-line:no-any
  meshes?: ReadonlyArray<any>,
): Uint8Array {
  const n = nodes.length, dyn = new Uint8Array(n);
  const mark = (i: unknown) => {
    if (typeof i === 'number' && (i | 0) === i && i >= 0 && i < n) dyn[i] = 1;
  };
  const markPtr = (p: unknown, vals?: Record<string, {value?: unknown}>) => {
    const m = typeof p === 'string' && DYN_PTR.exec(p);
    if (!m) return;
    const v = m[1] ? +m[1] : vals?.[m[2]!]?.value;
    mark(Array.isArray(v) ? v[0] : v);
  };
  for (let i = 0; i < n; i++) {
    const nd = nodes[i], o = nodeObjs[i], gm = meshes?.[nd?.mesh];
    const xr = rec(o?.userData?.xr), inter = rec(o?.userData?.interactivity);
    let d = Boolean(
      o?.isInstancedMesh || o?.isSkinnedMesh || o?.type === 'InstancedMesh' || o?.type === 'SkinnedMesh' ||
      o?.geometry?.morphAttributes?.position?.length || (inter && Object.keys(inter).length) ||
      nd?.extensions?.EXT_mesh_gpu_instancing || nd?.skin >= 0 || gm?.weights?.length ||
      gm?.primitives?.some((p: {targets?: unknown[]}) => p?.targets?.length),
    );
    if (!d && xr) {
      for (const k in xr) if (DYN_XR.test(k) && xr[k]) d = true;
      const ph = xr.physics, pm = rec(ph) ? (ph as any).type ?? (ph as any).body ?? (ph as any).mode : ph;
      if ((ph && pm !== 'static' && pm !== 'none') || (Array.isArray(xr.traits) && xr.traits.some((t) => DYN_XR.test(t)))) d = true;
    }
    if (d) dyn[i] = 1;
  }
  for (const a of anims || []) {
    for (const ch of a?.channels || []) {
      const t = ch?.target;
      if (t && DYN_PATH.test(t.path)) mark(t.node);
      markPtr(t?.extensions?.KHR_animation_pointer?.pointer);
    }
  }
  for (const g of interExt?.graphs || []) {
    for (const gn of g?.nodes || []) {
      const op = g.declarations?.[gn?.declaration]?.op ?? gn?.type;
      if (op === 'pointer/set' || op === 'pointer/interpolate') {
        const rp = gn?.configuration?.pointer, rv = rp?.value;
        markPtr(typeof rp === 'string' ? rp : Array.isArray(rv) ? rv[0] : rv, gn?.values);
      }
    }
  }
  const stk: number[] = [];
  for (let i = 0; i < n; i++) {
    if (dyn[i]) stk.push(i);
    else if (dyn[nodes[i]?.parent]) dyn[i] = 1;
  }
  while (stk.length) {
    for (const c of nodes[stk.pop()!]?.children || []) if (c >= 0 && c < n && !dyn[c]) { dyn[c] = 1; stk.push(c); }
  }
  return dyn;
}

/**
 * Projects a TRIANGLES primitive into metric `TEXCOORD_0` and seam-splits
 * indexed vertices across dominant-normal axes (`+Y,-Y,+X,-X,+Z,-Z`).
 * Uses local scaled space for dynamic/zero-scale nodes, exact world space for
 * static axis-aligned (incl. 90°-rotated) or sheared nodes, and world coords
 * projected onto the node's orthonormal world axes for rotated orthogonal nodes
 * (e.g. 45° walls / pitched roofs) to guarantee exact isotropic metric density.
 */
export function projectWorldMetricPrimitive(
  pos: Float32Array,
  norm: ArrayLike<number> | null,
  indices: ArrayLike<number> | null,
  rangeStart: number,
  rangeCount: number,
  w: ArrayLike<number>,
  isDynamic: boolean,
  sp: WorldMetricUvSpec,
  ns = 3,
): WorldMetricProjectionResult {
  const e: number[] = [], s: number[] = [], u: number[] = [], m = new Float64Array(12);
  for (let i = 0; i < 16; i++) e[i] = isFin(w[i]) ? w[i]! : i % 5 ? 0 : 1;
  for (let c = 0; c < 3; c++) s[c] = Math.hypot(e[c * 4]!, e[c * 4 + 1]!, e[c * 4 + 2]!);
  if (isDynamic || s[0]! <= 1e-8 || s[1]! <= 1e-8 || s[2]! <= 1e-8) {
    for (let c = 0; c < 3; c++) m[c * 4] = s[c]! > 1e-8 ? s[c]! : 1;
  } else {
    let aa = true;
    for (let c = 0; c < 3; c++) {
      let mx = 0;
      for (let r = 0; r < 3; r++) {
        const v = e[c * 4 + r]! / s[c]!;
        u.push(v);
        if (abs(v) > mx) mx = abs(v);
      }
      if (mx < 1 - 1e-5) aa = false;
    }
    const dot = (a: number, b: number) => u[a]! * u[b]! + u[a + 1]! * u[b + 1]! + u[a + 2]! * u[b + 2]!;
    if (!aa && abs(dot(0, 3)) < 1e-4 && abs(dot(0, 6)) < 1e-4 && abs(dot(3, 6)) < 1e-4) {
      for (let c = 0; c < 3; c++) {
        m[c * 4] = s[c]!;
        m[9 + c] = e[12]! * u[c * 3]! + e[13]! * u[c * 3 + 1]! + e[14]! * u[c * 3 + 2]!;
      }
    } else {
      for (let r = 0; r < 3; r++) {
        m[r * 3] = e[r]!; m[r * 3 + 1] = e[4 + r]!; m[r * 3 + 2] = e[8 + r]!; m[9 + r] = e[12 + r]!;
      }
    }
  }

  const invU = 1 / sp.tileU, invV = 1 / sp.tileV, p = new Float64Array(9);
  const xf = (iv: number, o: number) => {
    const b = iv * 3, x = pos[b]!, y = pos[b + 1]!, z = pos[b + 2]!;
    for (let r = 0; r < 3; r++) p[o + r] = m[r * 3]! * x + m[r * 3 + 1]! * y + m[r * 3 + 2]! * z + m[9 + r]!;
  };
  const pick = (x: number, y: number, z: number) => {
    const ax = abs(x), ay = abs(y), az = abs(z), ep = Math.max(ax, ay, az) * 1e-5;
    return ay + ep >= ax && ay + ep >= az ? (y >= 0 ? 0 : 1) : ax + ep >= az ? (x >= 0 ? 2 : 3) : z >= 0 ? 4 : 5;
  };
  const fb = (a: number, b: number, c: number) => {
    if (!norm) return 4;
    const n0 = norm[a * ns]! + norm[b * ns]! + norm[c * ns]!,
      n1 = norm[a * ns + 1]! + norm[b * ns + 1]! + norm[c * ns + 1]!,
      n2 = norm[a * ns + 2]! + norm[b * ns + 2]! + norm[c * ns + 2]!;
    const cr = (r: number) => {
      const i = ((r + 1) % 3) * 3, j = ((r + 2) % 3) * 3;
      return (m[i + 1]! * m[j + 2]! - m[i + 2]! * m[j + 1]!) * n0 +
        (m[i + 2]! * m[j]! - m[i]! * m[j + 2]!) * n1 +
        (m[i]! * m[j + 1]! - m[i + 1]! * m[j]!) * n2;
    };
    const rx = cr(0), ry = cr(1), rz = cr(2);
    return rx * rx + ry * ry + rz * rz > 1e-20 ? pick(rx, ry, rz) : 4;
  };

  const count = indices ? indices.length : rangeCount;
  const vMap = indices ? new Map<number, number>() : null;
  const rm: number[] = [], uvL: number[] = [];
  const tmpI = indices ? new Uint32Array(count) : null;
  const dUv = indices ? null : new Float32Array(count * 2);
  const emit = (sl: number, iv: number, ax: number, o: number) => {
    const px = p[o]!, py = p[o + 1]!, pz = p[o + 2]!;
    const ru = (ax === 2 ? -pz : ax === 3 ? pz : ax === 5 ? -px : px) * invU;
    const rv = (ax === 0 ? -pz : ax === 1 ? pz : py) * invV;
    const uu = isFin(ru) && ru ? ru : 0, vv = isFin(rv) && rv ? rv : 0;
    if (vMap) {
      const k = iv * 6 + ax;
      let nv = vMap.get(k);
      if (nv === undefined) { nv = rm.length; vMap.set(k, nv); rm.push(iv); uvL.push(uu, vv); }
      tmpI![sl] = nv;
    } else {
      dUv![sl * 2] = uu; dUv![sl * 2 + 1] = vv;
    }
  };
  const at = (k: number) => (indices ? indices[k]! : rangeStart + k);
  for (let t = 0; t < count; t += 3) {
    const i0 = at(t);
    if (t + 2 >= count) {
      for (let k = t; k < count; k++) { const iv = at(k); xf(iv, 0); emit(k, iv, fb(iv, iv, iv), 0); }
      break;
    }
    const i1 = at(t + 1), i2 = at(t + 2);
    xf(i0, 0); xf(i1, 3); xf(i2, 6);
    const fx = (p[4]! - p[1]!) * (p[8]! - p[2]!) - (p[5]! - p[2]!) * (p[7]! - p[1]!);
    const fy = (p[5]! - p[2]!) * (p[6]! - p[0]!) - (p[3]! - p[0]!) * (p[8]! - p[2]!);
    const fz = (p[3]! - p[0]!) * (p[7]! - p[1]!) - (p[4]! - p[1]!) * (p[6]! - p[0]!);
    const ax = fx * fx + fy * fy + fz * fz > 1e-20 ? pick(fx, fy, fz) : fb(i0, i1, i2);
    emit(t, i0, ax, 0); emit(t + 1, i1, ax, 3); emit(t + 2, i2, ax, 6);
  }
  if (!indices) {
    const r = rangeStart || count !== ((pos.length / 3) | 0) ? new Uint32Array(count) : null;
    if (r) for (let k = 0; k < count; k++) r[k] = rangeStart + k;
    return {remap: r, uvs: dUv!, indices: null, vertexCount: count};
  }
  const vc = rm.length;
  return {
    remap: new Uint32Array(rm),
    uvs: new Float32Array(uvL),
    indices: vc > 65535 ? tmpI! : new Uint16Array(tmpI!),
    vertexCount: vc,
  };
}
