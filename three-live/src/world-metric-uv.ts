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
 * @fileoverview Compile-time world-space metric `TEXCOORD_0` projection (P2b/M1).
 * Opt-in via `userData.xr.material = { uvSpace: 'world-metric', tileSizeMeters,
 * uvOffsetMeters, uvRotationDeg }` on a material, mesh, or geometry.
 *
 * Projection order on each dominant-normal face plane `(u_m, v_m)` in meters:
 * 1. Translate in physical meters: `(u_t, v_t) = (u_m + offsetU, v_m + offsetV)`
 * 2. Rotate CCW in meters by `uvRotationDeg`: `(u_r, v_r) = R(θ) · (u_t, v_t)`
 * 3. Divide by `tileSizeMeters`: `(u, v) = (u_r / tileU, v_r / tileV)`
 *
 * Translating and rotating in physical meters BEFORE tile division keeps
 * `uvOffsetMeters` in true meters along the wall/floor plane and ensures
 * `uvRotationDeg` rotates square or rectangular tiles/planks without skewing
 * non-square `tileSizeMeters`. Emits standard glTF 2.0 `TEXCOORD_0` with zero
 * viewer runtime overhead, reuses buffers zero-copy when no vertex spans
 * multiple projection axes, and splits indexed vertices across axis seams.
 */

export type MaterialUvSpace = 'mesh' | 'world-metric';

export interface MaterialUvOptions {
  readonly uvSpace: MaterialUvSpace;
  readonly tileSizeMeters: [number, number];
  readonly uvOffsetMeters?: [number, number];
  readonly uvRotationDeg?: number;
}

export interface WorldMetricUvSpec {
  readonly tileU: number;
  readonly tileV: number;
  readonly offsetU?: number;
  readonly offsetV?: number;
  readonly rotationDeg?: number;
}

export interface WorldMetricProjectionResult {
  readonly remap: Uint32Array | null;
  readonly uvs: Float32Array;
  readonly indices: Uint16Array | Uint32Array | null;
  readonly vertexCount: number;
}

const DYN_XR =
  /^(interactive|grabbable|grab|scalable|scale|billboard|follow|orbit|handles|exploded|explode|interact|joint|character|agent|ik|snapTo|animate)$/;
const DYN_PTR =
  /^\/nodes\/(?:(\d+)|\{([^}]+)\})\/(translation|rotation|scale|matrix|weights)\b/;
const DYN_PATH = /^(translation|rotation|scale|weights)$/;
const isFin = Number.isFinite;
const f32 = Math.fround;
const abs = Math.abs;

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
const hasUv = (r: Record<string, unknown> | null) =>
  r &&
  (r.uvSpace !== undefined ||
    r.tileSizeMeters !== undefined ||
    r.uvOffsetMeters !== undefined ||
    r.uvRotationDeg !== undefined)
    ? r
    : null;

/** Finite Float32 scalar (rejects NaN, ±Infinity, and values overflowing f32). */
export const isFiniteF32 = (v: unknown): v is number =>
  typeof v === 'number' && isFin(f32(v));

/** Strictly positive finite Float32 tile size with a finite Float32 reciprocal. */
export const isPositiveFiniteTile = (v: unknown): v is number => {
  if (typeof v !== 'number') return false;
  const fv = f32(v);
  return isFin(fv) && fv > 0 && isFin(f32(1 / v));
};

const parsePair = (
  raw: unknown,
  ok: (v: unknown) => v is number,
  def: number,
): [number, number] => {
  const p = (v: unknown) => (ok(v) ? v : def);
  if (typeof raw === 'number') {
    const v = p(raw);
    return [v, v];
  }
  return Array.isArray(raw) && raw.length === 2 ? [p(raw[0]), p(raw[1])] : [def, def];
};

/**
 * Normalizes `tileSizeMeters` (`number | [number, number]`) to positive finite
 * Float32 `[u, v]`. Aligned with `validateMaterialUvRecord`: arrays must have
 * length 2, and invalid entries default to `1`.
 */
export const parseTileSizeMeters = (raw: unknown): [number, number] =>
  parsePair(raw, isPositiveFiniteTile, 1);

/**
 * Normalizes `uvOffsetMeters` (`number | [number, number]`) to finite Float32
 * `[u, v]` in meters (defaults to `[0, 0]`).
 */
export const parseUvOffsetMeters = (raw: unknown): [number, number] =>
  parsePair(raw, isFiniteF32, 0);

/** Normalizes `uvRotationDeg` to a finite Float32 angle in degrees (default `0`). */
export const parseUvRotationDeg = (raw: unknown): number => (isFiniteF32(raw) ? raw : 0);

/** Parses `uvSpace` / `tileSizeMeters` / `uvOffsetMeters` / `uvRotationDeg` from a `userData.xr.material` record. */
export function parseMaterialUv(raw: unknown): MaterialUvOptions | null {
  const r = hasUv(rec(raw));
  if (!r) return null;
  return {
    uvSpace: r.uvSpace === 'world-metric' ? 'world-metric' : 'mesh',
    tileSizeMeters: parseTileSizeMeters(r.tileSizeMeters),
    ...(r.uvOffsetMeters != null ? {uvOffsetMeters: parseUvOffsetMeters(r.uvOffsetMeters)} : {}),
    ...(r.uvRotationDeg != null ? {uvRotationDeg: parseUvRotationDeg(r.uvRotationDeg)} : {}),
  };
}

/** Emits `TL202` diagnostics for invalid UV options and procedural material knobs. */
export function validateMaterialUvRecord(
  raw: unknown,
  nodeName: string,
  pushDiag: (code: string, message: string, hint: string) => void,
): void {
  const r = rec(raw);
  if (!r) return;
  const bad = (k: string, msg: string, hint: string) =>
    pushDiag('TL202', `userData.xr.material.${k} on node '${nodeName}' ${msg}.`, hint);
  const isPair = (v: unknown, ok: (x: unknown) => x is number) =>
    ok(v) || (Array.isArray(v) && v.length === 2 && ok(v[0]) && ok(v[1]));
  if (r.uvSpace != null && r.uvSpace !== 'mesh' && r.uvSpace !== 'world-metric') {
    bad('uvSpace', "must be 'mesh' or 'world-metric'", "Use 'mesh' | 'world-metric'.");
  }
  if (r.tileSizeMeters != null && !isPair(r.tileSizeMeters, isPositiveFiniteTile)) {
    bad('tileSizeMeters', 'must be positive finite number or [u, v]', 'Use e.g. 2 or [2, 0.5].');
  }
  if (r.uvOffsetMeters != null && !isPair(r.uvOffsetMeters, isFiniteF32)) {
    bad('uvOffsetMeters', 'must be finite number or [u, v]', 'Use e.g. 0.5 or [0.5, 0.25].');
  }
  if (r.uvRotationDeg != null && !isFiniteF32(r.uvRotationDeg)) {
    bad('uvRotationDeg', 'must be a finite angle in degrees', 'Use e.g. 90 or 45.');
  }
  for (const [k, vals] of [
    ['grain', ['cathedral', 'straight']],
    ['weave', ['plain', 'twill', 'linen']],
  ] as const) {
    const v = r[k];
    if (v != null && !(vals as readonly unknown[]).includes(v)) {
      bad(k, `must be ${vals.join('|')}`, `Use ${vals.join(' | ')}.`);
    }
  }
  for (const [k, hi, pos] of [
    ['waviness', 1, 0],
    ['groutWidth', 0.25, 1],
    ['bevel', 1, 0],
    ['variation', 1, 0],
  ] as const) {
    const v = r[k];
    if (v != null && (typeof v !== 'number' || !isFin(v) || (pos ? v <= 0 : v < 0) || v > hi)) {
      bad(k, `must be in ${pos ? `(0,${hi}]` : `[0,${hi}]`}`, `Keep '${k}' in range.`);
    }
  }
}

/**
 * Validates `uvSpace`/`tileSizeMeters` on a node's geometry and material(s)
 * (`userData.xr.material`, `userData.xr`, and direct `userData` keys), and
 * optionally on `node.userData.xr.material` when the full XR validator is absent.
 */
export function validateNodeMaterialUvs(
  // tslint:disable-next-line:no-any
  node: any,
  nodeName: string,
  pushDiag: (code: string, message: string, hint: string) => void,
  includeNodeXr = false,
): void {
  const seen = new Set<object>();
  const chk = (v: unknown) => {
    const r = rec(v);
    if (r && !seen.has(r)) {
      seen.add(r);
      validateMaterialUvRecord(r, nodeName, pushDiag);
    }
  };
  const nMat = rec(node?.userData?.xr?.material);
  if (nMat) {
    if (includeNodeXr) chk(nMat);
    else seen.add(nMat);
  }
  chk(node?.geometry?.userData?.xr?.material);
  const mats = Array.isArray(node?.material)
    ? node.material
    : node?.material
      ? [node.material]
      : [];
  for (const m of mats) {
    const mUd = rec(m?.userData), mXr = rec(mUd?.xr);
    chk(mXr?.material);
    chk(hasUv(mXr));
    chk(hasUv(mUd));
  }
}

/**
 * Resolves the effective world-metric UV spec (`null` when not `'world-metric'`).
 *
 * Uniform precedence across single- and multi-material meshes:
 * `material.userData.xr.material` > `material.userData.xr` > `material.userData`
 * > `node.userData.xr.material` > `geometry.userData.xr.material`.
 * `uvSpace` and `tileSizeMeters` merge independently down the chain without
 * short-circuiting, so e.g. `material.userData.xr.material = { uvSpace: 'mesh' }`
 * opts out cleanly on both single- and multi-material meshes.
 */
export function resolveWorldMetricUvSpec(
  // tslint:disable-next-line:no-any
  node: any,
  // tslint:disable-next-line:no-any
  geo: any,
  // tslint:disable-next-line:no-any
  mat: any,
): WorldMetricUvSpec | null {
  const mUd = rec(mat?.userData), mXr = rec(mUd?.xr);
  let space: unknown, tile: unknown, off: unknown, rot: unknown;
  for (const r of [
    rec(mXr?.material),
    mXr,
    mUd,
    rec(node?.userData?.xr?.material),
    rec(geo?.userData?.xr?.material),
  ]) {
    if (!r) continue;
    if (!space && (r.uvSpace === 'world-metric' || r.uvSpace === 'mesh')) space = r.uvSpace;
    if (tile === undefined && r.tileSizeMeters !== undefined) tile = r.tileSizeMeters;
    if (off === undefined && r.uvOffsetMeters !== undefined) off = r.uvOffsetMeters;
    if (rot === undefined && r.uvRotationDeg !== undefined) rot = r.uvRotationDeg;
  }
  if (space !== 'world-metric') return null;
  const [tileU, tileV] = parseTileSizeMeters(tile);
  const [offsetU, offsetV] = parseUvOffsetMeters(off);
  const rotationDeg = parseUvRotationDeg(rot);
  return offsetU || offsetV || rotationDeg
    ? {tileU, tileV, offsetU, offsetV, rotationDeg}
    : {tileU, tileV};
}

/**
 * Marks instanced, skinned (incl. skin joints & skeletons), morphed,
 * interactive, dynamic-physics/rigidBody, and animated nodes (incl.
 * `KHR_animation_pointer` and `KHR_interactivity` node-transform pointers,
 * conservatively marking all nodes dynamic for wired templated node sockets),
 * and propagates to all descendants across both `children` and `parent` edges.
 */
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
  // tslint:disable-next-line:no-any
  skins?: ReadonlyArray<any>,
): Uint8Array {
  const n = nodes.length, dyn = new Uint8Array(n);
  const mark = (i: unknown): boolean => {
    if (typeof i === 'number' && (i | 0) === i && i >= 0 && i < n) {
      dyn[i] = 1;
      return true;
    }
    return false;
  };
  const markPtr = (p: unknown, vals?: Record<string, {value?: unknown; node?: unknown}>) => {
    const m = typeof p === 'string' && DYN_PTR.exec(p);
    if (!m) return;
    if (m[1]) {
      mark(+m[1]);
    } else if (m[2]) {
      const entry = vals?.[m[2]];
      const v = entry?.value;
      const lit = Array.isArray(v) ? v[0] : v;
      // Dynamically wired template target socket: conservatively treat all nodes as dynamic.
      if (entry?.node !== undefined || !mark(lit)) dyn.fill(1);
    }
  };
  const isDynBody = (v: unknown): boolean => {
    if (!v || v === 'static' || v === 'none') return false;
    const r = rec(v);
    if (!r) return true;
    if (r.enabled === false) return false;
    const md = r.type ?? r.body ?? r.mode ?? r.motionType;
    return md !== 'static' && md !== 'none';
  };
  const hasDynXr = (raw: unknown): boolean => {
    const xr = rec(raw);
    if (!xr) return false;
    for (const k in xr) {
      if (DYN_XR.test(k) && xr[k] && rec(xr[k])?.enabled !== false) return true;
    }
    if (isDynBody(xr.physics) || isDynBody(xr.rigidBody)) return true;
    return Array.isArray(xr.traits) && xr.traits.some((t) => DYN_XR.test(String(t)));
  };

  const parentKids: Array<number[] | undefined> = new Array(n);
  for (let i = 0; i < n; i++) {
    const nd = nodes[i], o = nodeObjs[i], gm = meshes?.[nd?.mesh];
    const p = nd?.parent;
    if (typeof p === 'number' && (p | 0) === p && p >= 0 && p < n) {
      (parentKids[p] || (parentKids[p] = [])).push(i);
    }
    const inter = rec(o?.userData?.interactivity);
    if (
      o?.isInstancedMesh ||
      o?.isSkinnedMesh ||
      o?.type === 'InstancedMesh' ||
      o?.type === 'SkinnedMesh' ||
      o?.geometry?.morphAttributes?.position?.length ||
      (inter && Object.keys(inter).length) ||
      nd?.extensions?.EXT_mesh_gpu_instancing ||
      nd?.skin >= 0 ||
      gm?.weights?.length ||
      gm?.primitives?.some((pr: {targets?: unknown[]}) => pr?.targets?.length) ||
      hasDynXr(o?.userData?.xr) ||
      hasDynXr(o?.geometry?.userData?.xr) ||
      hasDynXr(nd?.extras?.xr)
    ) {
      dyn[i] = 1;
    }
  }
  for (const sk of skins || []) {
    mark(sk?.skeleton);
    for (const j of sk?.joints || []) mark(j);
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

  // Cycle-safe DFS over both glTF `children` and `parent`-derived child edges.
  const stk: number[] = [];
  for (let i = 0; i < n; i++) if (dyn[i]) stk.push(i);
  while (stk.length) {
    const cur = stk.pop()!;
    for (const list of [nodes[cur]?.children, parentKids[cur]]) {
      for (const c of list || []) {
        if (c >= 0 && c < n && !dyn[c]) {
          dyn[c] = 1;
          stk.push(c);
        }
      }
    }
  }
  return dyn;
}

/**
 * Projects a TRIANGLES primitive into metric `TEXCOORD_0` and seam-splits
 * indexed vertices across dominant-normal axes (`+Y,-Y,+X,-X,+Z,-Z`).
 *
 * - Dynamic or degenerate/overflowing-scale nodes: local scaled space.
 * - Static axis-aligned (incl. 90° rotations) or sheared nodes: direct world space.
 * - Static rotated orthogonal nodes (e.g. 45° walls, pitched roofs): world coords
 *   projected onto a right-handed, `+Y`-oriented orthonormal basis of the node's
 *   world axes so texel density is strictly isotropic without inverting `v`.
 * - Negative-determinant (mirrored) transforms negate the cross-product normal
 *   so face-axis orientation matches glTF's flipped winding and abutting
 *   unmirrored walls share consistent `u` direction.
 * - Returns `remap: null` (zero-copy) on indexed meshes when every vertex is
 *   referenced and uses a single projection axis (e.g. `THREE.BoxGeometry`).
 * - Throws early if output vertex count would exceed `maxVertices`.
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
  maxVertices = Infinity,
): WorldMetricProjectionResult {
  const origV = (pos.length / 3) | 0;
  const safeNorm = norm && norm.length >= origV * ns ? norm : null;
  const checkQuota = (need: number) => {
    if (need > maxVertices) {
      throw new Error(`Scene exceeds maximum allowed vertices (${need}/${maxVertices})`);
    }
  };
  const checkIdx = (iv: number) => {
    if ((iv | 0) !== iv || iv < 0 || iv >= origV) {
      throw new RangeError(`Vertex index out of bounds: ${iv} >= ${origV}`);
    }
  };

  // Build row-major 3×4 affine projection matrix `m`.
  const e: number[] = [], s: number[] = [], u: number[] = [], m = new Float64Array(12);
  for (let i = 0; i < 16; i++) e[i] = isFin(w[i]) ? w[i]! : i % 5 ? 0 : 1;
  let badScale = false;
  for (let c = 0; c < 3; c++) {
    const sc = Math.hypot(e[c * 4]!, e[c * 4 + 1]!, e[c * 4 + 2]!);
    s[c] = sc;
    if (!isFin(sc) || sc <= 1e-8) badScale = true;
  }
  if (isDynamic || badScale) {
    for (let c = 0; c < 3; c++) m[c * 4] = isFin(s[c]) && s[c]! > 1e-8 ? s[c]! : 1;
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
      const sgn = [1, 1, 1];
      const flipCol = (c: number) => {
        sgn[c] = -sgn[c]!;
        u[c * 3] = -u[c * 3]!; u[c * 3 + 1] = -u[c * 3 + 1]!; u[c * 3 + 2] = -u[c * 3 + 2]!;
      };
      // Keep world-vertical axes (and local Y when pointing down) oriented toward +Y.
      for (let c = 0; c < 3; c++) {
        const uy = u[c * 3 + 1]!;
        if ((abs(uy) >= 1 - 1e-5 || c === 1) && uy < -1e-5) flipCol(c);
      }
      // Keep orthonormal basis U right-handed so mirrored transforms preserve axis sign.
      const detU =
        u[0]! * (u[4]! * u[8]! - u[5]! * u[7]!) -
        u[3]! * (u[1]! * u[8]! - u[2]! * u[7]!) +
        u[6]! * (u[1]! * u[5]! - u[2]! * u[4]!);
      if (detU < 0) flipCol(abs(u[1]!) >= 1 - 1e-5 ? 2 : 0);
      for (let c = 0; c < 3; c++) {
        m[c * 4] = sgn[c]! * s[c]!;
        m[9 + c] = e[12]! * u[c * 3]! + e[13]! * u[c * 3 + 1]! + e[14]! * u[c * 3 + 2]!;
      }
    } else {
      for (let r = 0; r < 3; r++) {
        m[r * 3] = e[r]!; m[r * 3 + 1] = e[4 + r]!; m[r * 3 + 2] = e[8 + r]!; m[9 + r] = e[12 + r]!;
      }
    }
  }

  // Negative determinant flips glTF triangle winding; negate normal so outward
  // face orientation (and thus U sign) matches adjacent unmirrored geometry.
  const detM =
    m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) -
    m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) +
    m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
  const nSign = detM < 0 ? -1 : 1;

  const invU = 1 / sp.tileU, invV = 1 / sp.tileV, p = new Float64Array(9);
  const offU = isFiniteF32(sp.offsetU) ? sp.offsetU : 0;
  const offV = isFiniteF32(sp.offsetV) ? sp.offsetV : 0;
  const rMod = ((isFiniteF32(sp.rotationDeg) ? sp.rotationDeg : 0) % 360 + 360) % 360;
  const rad = (rMod * Math.PI) / 180;
  const cosR = rMod === 90 || rMod === 270 ? 0 : rMod === 180 ? -1 : rMod ? Math.cos(rad) : 1;
  const sinR = rMod === 90 ? 1 : rMod === 270 ? -1 : rMod === 180 || !rMod ? 0 : Math.sin(rad);
  const hasRot = cosR !== 1 || sinR !== 0;
  const xf = (iv: number, o: number) => {
    const b = iv * 3, x = pos[b]!, y = pos[b + 1]!, z = pos[b + 2]!;
    for (let r = 0; r < 3; r++) p[o + r] = m[r * 3]! * x + m[r * 3 + 1]! * y + m[r * 3 + 2]! * z + m[9 + r]!;
  };
  const pick = (x: number, y: number, z: number) => {
    const sx = x * nSign, sy = y * nSign, sz = z * nSign;
    const ax = abs(sx), ay = abs(sy), az = abs(sz), ep = Math.max(ax, ay, az) * 1e-5;
    return ay + ep >= ax && ay + ep >= az ? (sy >= 0 ? 0 : 1) : ax + ep >= az ? (sx >= 0 ? 2 : 3) : sz >= 0 ? 4 : 5;
  };
  const fb = (a: number, b: number, c: number) => {
    if (!safeNorm) return 4;
    const n0 = safeNorm[a * ns]! + safeNorm[b * ns]! + safeNorm[c * ns]!,
      n1 = safeNorm[a * ns + 1]! + safeNorm[b * ns + 1]! + safeNorm[c * ns + 1]!,
      n2 = safeNorm[a * ns + 2]! + safeNorm[b * ns + 2]! + safeNorm[c * ns + 2]!;
    const cr = (r: number) => {
      const i = ((r + 1) % 3) * 3, j = ((r + 2) % 3) * 3;
      return (m[i + 1]! * m[j + 2]! - m[i + 2]! * m[j + 1]!) * n0 +
        (m[i + 2]! * m[j]! - m[i]! * m[j + 2]!) * n1 +
        (m[i]! * m[j + 1]! - m[i + 1]! * m[j]!) * n2;
    };
    const rx = cr(0), ry = cr(1), rz = cr(2);
    return rx * rx + ry * ry + rz * rz > 1e-30 ? pick(rx, ry, rz) : 4;
  };
  const triAx = (i0: number, i1: number, i2: number) => {
    xf(i0, 0); xf(i1, 3); xf(i2, 6);
    const fx = (p[4]! - p[1]!) * (p[8]! - p[2]!) - (p[5]! - p[2]!) * (p[7]! - p[1]!);
    const fy = (p[5]! - p[2]!) * (p[6]! - p[0]!) - (p[3]! - p[0]!) * (p[8]! - p[2]!);
    const fz = (p[3]! - p[0]!) * (p[7]! - p[1]!) - (p[4]! - p[1]!) * (p[6]! - p[0]!);
    return fx * fx + fy * fy + fz * fz > 1e-30 ? pick(fx, fy, fz) : fb(i0, i1, i2);
  };
  const uvPair = (ax: number, o: number): [number, number] => {
    const px = p[o]!, py = p[o + 1]!, pz = p[o + 2]!;
    const tu = (ax === 2 ? -pz : ax === 3 ? pz : ax === 5 ? -px : px) + offU;
    const tv = (ax === 0 ? -pz : ax === 1 ? pz : py) + offV;
    const ru = hasRot ? tu * cosR - tv * sinR : tu;
    const rv = hasRot ? tu * sinR + tv * cosR : tv;
    const fu = f32(ru * invU);
    const fv = f32(rv * invV);
    return [isFin(fu) && fu ? fu : 0, isFin(fv) && fv ? fv : 0];
  };

  if (!indices) {
    const count = rangeCount;
    const full = !rangeStart && count === origV;
    if (!full) checkQuota(count);
    const dUv = new Float32Array(count * 2);
    const triEnd = count - (count % 3);
    for (let t = 0; t < triEnd; t += 3) {
      const i0 = rangeStart + t, i1 = i0 + 1, i2 = i0 + 2;
      checkIdx(i0); checkIdx(i1); checkIdx(i2);
      const ax = triAx(i0, i1, i2);
      for (let c = 0; c < 3; c++) {
        const [uu, vv] = uvPair(ax, c * 3);
        dUv[(t + c) * 2] = uu; dUv[(t + c) * 2 + 1] = vv;
      }
    }
    for (let k = triEnd; k < count; k++) {
      const iv = rangeStart + k;
      checkIdx(iv); xf(iv, 0);
      const [uu, vv] = uvPair(fb(iv, iv, iv), 0);
      dUv[k * 2] = uu; dUv[k * 2 + 1] = vv;
    }
    const r = rangeStart || count !== origV ? new Uint32Array(count) : null;
    if (r) for (let k = 0; k < count; k++) r[k] = rangeStart + k;
    return {remap: r, uvs: dUv, indices: null, vertexCount: count};
  }

  // Pass 1: classify each triangle/tail axis and detect whether any vertex splits.
  const count = indices.length;
  const triCount = (count / 3) | 0;
  const triEnd = triCount * 3;
  const triAxes = new Uint8Array(triCount);
  const tailAxes: number[] = [];
  const firstAx = new Int8Array(origV).fill(-1);
  let needsSplit = false, uniqueUsed = 0;
  const touch = (iv: number, ax: number) => {
    const prev = firstAx[iv]!;
    if (prev === -1) { firstAx[iv] = ax; uniqueUsed++; }
    else if (prev !== ax) needsSplit = true;
  };
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3]!, i1 = indices[t * 3 + 1]!, i2 = indices[t * 3 + 2]!;
    checkIdx(i0); checkIdx(i1); checkIdx(i2);
    const ax = triAx(i0, i1, i2);
    triAxes[t] = ax;
    touch(i0, ax); touch(i1, ax); touch(i2, ax);
  }
  for (let k = triEnd; k < count; k++) {
    const iv = indices[k]!;
    checkIdx(iv);
    const ax = fb(iv, iv, iv);
    tailAxes.push(ax);
    touch(iv, ax);
  }

  // Zero-copy no-split fast path (no new vertex positions allocated).
  if (!needsSplit && uniqueUsed === origV) {
    const uvs = new Float32Array(origV * 2);
    for (let iv = 0; iv < origV; iv++) {
      xf(iv, 0);
      const [uu, vv] = uvPair(firstAx[iv]!, 0);
      uvs[iv * 2] = uu; uvs[iv * 2 + 1] = vv;
    }
    return {remap: null, uvs, indices: null, vertexCount: origV};
  }

  // Pass 2: seam-split (or compact subset group) using flat Int32Array lookup when dense.
  const dense = origV <= 100_000 && count >= (origV >> 1);
  const lut = dense ? new Int32Array(origV * 6).fill(-1) : null;
  const vMap = dense ? null : new Map<number, number>();
  const rm: number[] = [], uvL: number[] = [];
  const tmpI = new Uint32Array(count);
  const intern = (iv: number, ax: number): number => {
    const key = iv * 6 + ax;
    let nv = lut ? lut[key]! : (vMap!.get(key) ?? -1);
    if (nv === -1) {
      checkQuota(rm.length + 1);
      nv = rm.length;
      if (lut) lut[key] = nv;
      else vMap!.set(key, nv);
      rm.push(iv);
      xf(iv, 0);
      const [uu, vv] = uvPair(ax, 0);
      uvL.push(uu, vv);
    }
    return nv;
  };
  for (let t = 0; t < triCount; t++) {
    const ax = triAxes[t]!;
    tmpI[t * 3] = intern(indices[t * 3]!, ax);
    tmpI[t * 3 + 1] = intern(indices[t * 3 + 1]!, ax);
    tmpI[t * 3 + 2] = intern(indices[t * 3 + 2]!, ax);
  }
  for (let k = triEnd; k < count; k++) {
    tmpI[k] = intern(indices[k]!, tailAxes[k - triEnd]!);
  }
  const vc = rm.length;
  return {
    remap: new Uint32Array(rm),
    uvs: new Float32Array(uvL),
    indices: vc > 65535 ? tmpI : new Uint16Array(tmpI),
    vertexCount: vc,
  };
}
