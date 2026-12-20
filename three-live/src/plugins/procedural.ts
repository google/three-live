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
 * @fileoverview Extended Three.js bounding volumes (`Box3`, `Sphere`),
 * headless `CanvasTexture`, and deterministic procedural noise (`ImprovedNoise`,
 * `SimplexNoise`) for `proceduralPlugin`.
 */

import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  wakeLiveViewers,
  type ProceduralMaterialHost,
  type ProceduralMaterialRecipe,
  type ThreeLivePlugin,
} from '../plugin';
import {installProceduralView} from '../procedural-view';

export type {ProceduralMaterialRecipe};

declare const ENABLE_NATIVE_HOOKS: boolean | undefined;
declare const ENABLE_SERVER_EXTRACT: boolean | undefined;
declare const PROCEDURAL_PRESET_ALGO_TAG: string | undefined;

/**
 * Self-contained installer that attaches `Box3`, `Sphere`, and extended
 * `Vector3` / `Matrix4` / `BufferGeometry` bounding helpers onto a `THREE`
 * namespace and shared registry.
 *
 * NOTE: This function is serialized with `Function.prototype.toString()` into
 * sandboxed Web Workers, so it must remain 100% self-contained (do not
 * reference module-scoped imports or variables inside its body, and initialize
 * all class properties inside `constructor` rather than with class field
 * initializers).
 */
// tslint:disable-next-line:no-any Heterogeneous host/worker THREE and registry objects.
export function installProceduralExtension(threeNs: any, reg?: any): any {
  const finNum = (v: unknown, d = 0): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const clamp01 = (v: unknown): number =>
    Math.max(0, Math.min(1, finNum(v, 0)));
  const _Map = Map;
  const _Set = Set;
  const _mapGet = _Map.prototype.get;
  const _mapSet = _Map.prototype.set;
  const _setAdd = _Set.prototype.add;
  const _setHas = _Set.prototype.has;
  const _setForEach = _Set.prototype.forEach;
  const _setClear = _Set.prototype.clear;
  const _isArr = Array.isArray;
  const _arrJoin = Array.prototype.join;
  const _defProp = Object.defineProperty;
  const _U8A = Uint8Array;
  const _U8C = Uint8ClampedArray;
  const _u8cSet = _U8C.prototype.set;
  // Capture before the virtual-canvas shim (below) installs a frozen stub
  // `globalThis.document` in worker/Node realms without a real DOM.
  const hadNoDocument =
    typeof globalThis !== 'undefined' &&
    (globalThis as Record<string, unknown>)['document'] == null;

  // =========================================================================
  // A8: Deterministic PBR material presets (`THREE.ProceduralTexture.*`)
  // Byte-identical mirror of `compiler/src/material_preset.rs` (integer hashing
  // and IEEE `+ - * / floor sqrt` only, same operation order). The Boa engine
  // uses the native kernels; Web workers run these.
  // =========================================================================
  const PRESET_NAMES = [
    'checkerboard',
    'grid',
    'wood',
    'marble',
    'brushedMetal',
    'carbonFiber',
    'concrete',
    'brick',
    'fabric',
    'leather',
    'rust',
    'clapboard',
    'shiplap',
    'stucco',
    'shingle',
    'subwayTile',
    'stackedTile',
    'herringbone',
    'hexTile',
    'terrazzo',
    'bark',
    'asphalt',
    'soil',
    'turf',
  ];
  // Bitmask of preset indices packing cavity AO into orm.R (wired to aoMap).
  const AO_PRESET_MASK = 0xf7fdc4;
  // [scale, color, color2, roughness] per preset.
  const PRESET_DEFAULTS: number[][] = [
    [8, 0x334155, 0xe2e8f0, 0.6],
    [8, 0xf8fafc, 0x64748b, 0.7],
    [10, 0x8b5a2b, 0, 0.6],
    [3, 0xf1f5f9, 0x475569, 0.25],
    [1, 0xb8bcc2, 0, 0.32],
    [8, 0x1f2328, 0, 0.35],
    [4, 0x9ca3af, 0, 0.9],
    [8, 0x9a3b2e, 0xc8c2b8, 0.85],
    [32, 0x3b5b8c, 0, 0.9],
    [12, 0x5a3a28, 0, 0.6],
    [4, 0x8b3a1a, 0x8a9099, 0.9],
    [8, 0xe8e4da, 0, 0.7],
    [8, 0xa47148, 0x3b2a1e, 0.6],
    [4, 0xe9dcc4, 0, 0.92],
    [8, 0x4b5563, 0x1f2937, 0.85],
    [8, 0xf4f5f7, 0xd2d6dc, 0.22],
    [8, 0xf2f0eb, 0xc9c6be, 0.35],
    [8, 0xc2a378, 0x7d654b, 0.52],
    [8, 0xf3f4f6, 0x9aa1ab, 0.28],
    [6, 0xeae5dc, 0x6b7280, 0.24],
    [12, 0x73695f, 0x2d2722, 0.92],
    [32, 0x3b3e43, 0x767a80, 0.9],
    [14, 0x6b523e, 0x2e2218, 0.95],
    [20, 0x648246, 0x525230, 0.88],
  ];
  const defPresetNs = (k: number): number => (k === 6 ? 0.5 : k === 13 ? 0.45 : 1);
  const defPresetAo = (k: number): number => (k === 6 ? 0.6 : k === 13 ? 0.55 : 1);
  const defPresetGw = (k: number): number => (k === 16 ? 0.022 : 0.024);
  const defWoodWav = (g: number): number => (g === 1 ? 0.12 : 0.45);
  const pHash = (ix: number, iy: number, seed: number): number => {
    let h =
      Math.imul(ix, 0x27d4eb2d) ^
      Math.imul(iy, 0x165667b1) ^
      Math.imul(seed, 0x9e3779b9);
    h ^= h >>> 15;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  };
  const pRnd = (ix: number, iy: number, seed: number): number =>
    pHash(ix, iy, seed) / 4294967296;
  const pMod = (a: number, p: number): number => ((a % p) + p) % p;
  const pVal = (
    x: number,
    y: number,
    px: number,
    py: number,
    seed: number,
  ): number => {
    const xf0 = Math.floor(x);
    const yf0 = Math.floor(y);
    const fx = x - xf0;
    const fy = y - yf0;
    const x0 = pMod(xf0, px);
    const y0 = pMod(yf0, py);
    const x1 = (x0 + 1) % px;
    const y1 = (y0 + 1) % py;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = pRnd(x0, y0, seed);
    const b = pRnd(x1, y0, seed);
    const c = pRnd(x0, y1, seed);
    const d = pRnd(x1, y1, seed);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const pFbm = (
    u: number,
    v: number,
    px: number,
    py: number,
    oct: number,
    seed: number,
  ): number => {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let f = 1;
    for (let o = 0; o < oct; o++) {
      const pfx = px * f;
      const pfy = py * f;
      sum += amp * pVal(u * pfx, v * pfy, pfx, pfy, (seed + o) >>> 0);
      norm += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / norm;
  };
  const pFrac = (x: number): number => x - Math.floor(x);
  const pTri = (x: number): number => Math.abs(pFrac(x) * 2 - 1);
  const pSmooth = (e0: number, e1: number, x: number): number => {
    let t = (x - e0) / (e1 - e0);
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    return t * t * (3 - 2 * t);
  };
  const pMix = (a: number, b: number, t: number): number => a + (b - a) * t;
  const pCl = (x: number, lo: number, hi: number): number =>
    x < lo ? lo : x > hi ? hi : x;
  const pVor = (
    u: number,
    v: number,
    p: number,
    off: number,
    jitter: number,
    seed: number,
    s1 = (seed + 1) >>> 0,
  ): [number, number, number, number] => {
    const gu = u * p;
    const gv = v * p;
    const cx = Math.floor(gu);
    const cy = Math.floor(gv);
    let f1 = 1e9;
    let f2 = 1e9;
    let bx = 0;
    let by = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        const wx = pMod(nx, p);
        const wy = pMod(ny, p);
        const px = nx + off + jitter * pRnd(wx, wy, seed) - gu;
        const py = ny + off + jitter * pRnd(wx, wy, s1) - gv;
        const d = px * px + py * py;
        if (d < f1) {
          f2 = f1;
          f1 = d;
          bx = wx;
          by = wy;
        } else if (d < f2) {
          f2 = d;
        }
      }
    }
    return [Math.sqrt(f1), Math.sqrt(f2), bx, by];
  };
  const _vqx = new Float64Array(9);
  const _vqy = new Float64Array(9);
  const _vr = new Float64Array(9);
  const pCapEd = (
    q1x: number,
    q1y: number,
    q2x: number,
    q2y: number,
    capLift: number,
  ): number => {
    const mx = q2x - q1x;
    const my = q2y - q1y;
    const ml = Math.sqrt(mx * mx + my * my);
    if (ml <= 1e-6) return 0;
    const dBis = Math.abs((q2x + q1x) * mx + (q2y + q1y) * my) / (2 * ml);
    const iv = 1 - Math.abs(mx) / ml;
    return dBis + iv * iv * capLift;
  };
  const pVorBark = (
    u: number,
    v: number,
    px: number,
    py: number,
    jitter: number,
    capLift: number,
    seed: number,
    s1 = (seed + 1) >>> 0,
  ): number => {
    const gu = u * px;
    const gv = v * py;
    const cy = Math.floor(gv);
    const off = (1 - jitter) * 0.5;
    let r1 = 1e9;
    let i1 = 0;
    let k = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      const wy = pMod(ny, py);
      const ro = (((wy & 1) << 1) | ((wy >> 1) & 1)) * 0.25;
      const cx = Math.floor(gu - ro);
      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        const wx = pMod(nx, px);
        const qx = nx + ro + off + jitter * pRnd(wx, wy, seed) - gu;
        const qy = ny + off + jitter * pRnd(wx, wy, s1) - gv;
        const r = Math.sqrt(qx * qx + qy * qy);
        _vqx[k] = qx;
        _vqy[k] = qy;
        _vr[k] = r;
        if (r < r1) {
          r1 = r;
          i1 = k;
        }
        k++;
      }
    }
    const q1x = _vqx[i1];
    const q1y = _vqy[i1];
    let best = 1e9;
    for (let j = 0; j < 9; j++) {
      if (j !== i1) {
        const c = pCapEd(q1x, q1y, _vqx[j], _vqy[j], capLift);
        if (c < best) best = c;
      }
    }
    for (let i = 0; i < 8; i++) {
      if (i === i1) continue;
      const ri = _vr[i];
      const qix = _vqx[i];
      const qiy = _vqy[i];
      for (let j = i + 1; j < 9; j++) {
        if (j === i1) continue;
        const rj = _vr[j];
        const pen = 2 * ((ri < rj ? ri : rj) - r1);
        if (pen < best) {
          const c = pCapEd(qix, qiy, _vqx[j], _vqy[j], capLift) + pen;
          if (c < best) best = c;
        }
      }
    }
    return best;
  };
  const pDir = (
    wx: number,
    wy: number,
    s0: number,
    s1: number,
    fx: number,
    fy: number,
  ): [number, number] => {
    const rx = pRnd(wx, wy, s0) * 2 - 1 + fx;
    const ry = pRnd(wx, wy, s1) * 2 - 1 + fy;
    const l2 = rx * rx + ry * ry;
    if (l2 < 1e-4) return [1, 0];
    const inv = 1 / Math.sqrt(l2);
    return [rx * inv, ry * inv];
  };
  const pByte = (v: number): number =>
    v <= 0 ? 0 : v >= 1 ? 255 : Math.floor(v * 255 + 0.5);

  // Returns [r, g, b, height, roughness, metalness, ao?] for one texel.
  const pShade = (
    kind: number,
    N: number,
    S: number,
    seed: number,
    c: number[],
    c2: number[],
    rough: number,
    u: number,
    v: number,
    xi: number,
    yi: number,
    buttJoints = 2,
    boardAspect = 1,
    grain = 0,
    waviness = 0.45,
    groutWidth = 0.022,
    bevelAmt = 0.5,
    variation = 0.5,
    weave = 0,
  ): number[] => {
    const k = (m: number) => [c[0] * m, c[1] * m, c[2] * m];
    const sb = (o: number) => (seed + o) >>> 0;
    const f2 = (x: number, y: number, a: number, b: number, o: number) =>
      pFbm(x, y, a, b, 2, sb(o));
    const vSq = (p: number, o: number) => pVal(u * p, v * p, p, p, sb(o));
    const pRo = (a: number, b: number, t: number) =>
      pMix(pCl(rough + a, 0.05, 0.99), Math.max(0.05, rough - b), t);
    const rgb3 = (fn: (a: number, b: number) => number) => [
      fn(c[0], c2[0]),
      fn(c[1], c2[1]),
      fn(c[2], c2[2]),
    ];
    const mixC = (a: number[], b: number[], t: number) => [
      pMix(a[0], b[0], t),
      pMix(a[1], b[1], t),
      pMix(a[2], b[2], t),
    ];
    if (kind === 0) {
      const odd = pMod(Math.floor(u * S) + Math.floor(v * S), 2) === 1 ? c2 : c;
      return [odd[0], odd[1], odd[2], 0.5, rough, 0];
    }
    if (kind === 1) {
      const fu = pFrac(u * S);
      const fv = pFrac(v * S);
      const lw = Math.max(0.035, S / N);
      const line = 1 - pSmooth(lw * 0.5, lw, Math.min(fu, 1 - fu, fv, 1 - fv));
      return [...mixC(c, c2, line), 0.3 + 0.4 * line, rough, 0];
    }
    if (kind === 2) {
      const straight = grain === 1;
      const w = pCl(waviness, 0, 1);
      const dw = f2(u, v, 1, 3, 41);
      const vW = v + (dw - 0.5) * (0.045 * w);
      const dome = pFbm(u, vW, 1, 3, 3, seed);
      const swell = pFbm(u, vW, 1, 6, 3, sb(5));
      const ripple = f2(u, vW, 2, 14, 11);
      const kV = straight ? S : S >= 2 ? Math.floor(S / 2) : 1;
      const wobble =
        (straight
          ? dome * 0.28 + swell * 0.14 + ripple * 0.04
          : dome * 0.85 + swell * 0.32 + ripple * 0.06) *
        S *
        w;
      const rad = v * kV + wobble;
      const phase = pFrac(rad);
      const ring = pSmooth(0.76, 0.93, phase) * (1 - pSmooth(0.93, 1.0, phase));
      const ringVar = f2(u, vW, 1, 8, 23);
      const late = ring * (straight ? 0.3 + 0.5 * ringVar : 0.35 + 0.65 * ringVar);
      const broad = pFbm(u, v, 1, 4, 3, sb(17));
      const fiberMed = pFbm(u, vW, 2, 36, 3, sb(7));
      const fiberFine = f2(u, vW, 4, 80, 31);
      const fiber = fiberMed * 0.6 + fiberFine * 0.4;
      const poreN = f2(u, vW, 12, 128, 13);
      const pore = pSmooth(0.68, 0.9, poreN);
      const base = 1.02 + (broad - 0.5) * 0.08 + (fiber - 0.5) * 0.1;
      const dark = late * (straight ? 0.1 : 0.12) + pore * 0.055;
      return [
        c[0] * (base - dark * 0.82),
        c[1] * (base - dark * 0.98),
        c[2] * (base - dark * 1.18),
        0.52 + (fiber - 0.5) * 0.018 - late * 0.01 - pore * 0.008,
        pCl(rough + late * 0.035 + pore * 0.045 - (fiber - 0.5) * 0.02, 0.05, 0.99),
        0,
        1 - 0.08 * pore - 0.035 * late - 0.02 * (1 - pSmooth(0.25, 0.72, fiber)),
      ];
    }
    if (kind === 3) {
      const n = pFbm(u, v, 3, 3, 5, seed);
      const v1 = pTri((u + v) * S + n * 2.5);
      const v2 = v1 * v1;
      const v4 = v2 * v2;
      const vein = v4 * v4;
      const cloud = 0.92 + 0.08 * n;
      const m = mixC(c, c2, vein * 0.85);
      return [
        m[0] * cloud,
        m[1] * cloud,
        m[2] * cloud,
        0.5 - vein * 0.025,
        rough + vein * 0.1,
        0,
      ];
    }
    if (kind === 4) {
      const n = pFbm(u, v, 2, 96 * S, 2, seed);
      const fine = pRnd(xi, yi, (seed + 3) >>> 0);
      return [
        ...k(0.94 + 0.05 * n + 0.01 * fine),
        0.48 + n * 0.035,
        rough + (n - 0.5) * 0.05,
        1,
      ];
    }
    if (kind === 5) {
      const g = S * 2;
      const gu = u * g;
      const gv = v * g;
      const fu = gu - Math.floor(gu);
      const fv = gv - Math.floor(gv);
      const hz = pMod(Math.floor(gu) + Math.floor(gv), 2) === 0;
      const q = hz ? fv * 2 - 1 : fu * 2 - 1;
      const bump = 1 - q * q;
      const sheen = 0.08 * (hz ? pTri(fv * 8) : pTri(fu * 8));
      const m = 0.6 + 0.4 * bump;
      return [
        c[0] * m + sheen,
        c[1] * m + sheen,
        c[2] * m + sheen,
        0.42 + bump * 0.12,
        rough + 0.1 * (1 - bump),
        0,
      ];
    }
    if (kind === 6) {
      const n = pFbm(u, v, S, S, 4, seed);
      const fine = f2(u, v, S * 6, S * 6, 7);
      const sp = pRnd(xi, yi, sb(31));
      const s16 = S * 16;
      const grain = vSq(s16, 23);
      const pit = pSmooth(0.87, 0.97, vSq(s16, 17));
      return [
        ...k((1 + 0.085 * (n - 0.5) + 0.05 * (fine - 0.5) + 0.025 * (sp - 0.5)) * (1 - 0.05 * pit)),
        0.5 + 0.08 * (n - 0.5) + 0.055 * (fine - 0.5) + 0.022 * (grain - 0.5) - 0.016 * pit,
        pCl(rough + 0.04 * (0.5 - n) + 0.04 * pit, 0.05, 0.99),
        0,
        (0.86 + 0.14 * pSmooth(0.24, 0.76, n * 0.55 + fine * 0.45)) * (1 - 0.06 * pit),
      ];
    }
    if (kind === 7) {
      const half = Math.floor(S / 2);
      const gv = v * S;
      const row = Math.floor(gv);
      const fv = gv - row;
      const bu = u * half + (pMod(row, 2) === 1 ? 0.5 : 0);
      const bi = Math.floor(bu);
      const fu = bu - bi;
      const d = Math.min(Math.min(fu, 1 - fu) * 2, Math.min(fv, 1 - fv));
      const mw = Math.max(0.075, (2.8 * S) / N);
      const mortar = 1 - pSmooth(mw * 0.1, mw * 1.45, d);
      const bx = pMod(bi, half);
      const by = pMod(row, S);
      const vr = pRnd(bx, by, seed);
      const kt = pRnd(bx, by, sb(19)) - 0.5;
      const n = pFbm(u, v, S, S, 3, sb(5));
      const bm = 0.8 + 0.25 * vr + 0.15 * (n - 0.5);
      const mm = 0.9 + 0.1 * n;
      const faceAo =
        0.93 +
        0.07 * pSmooth(0.22, 0.8, n) -
        0.05 * (1 - pSmooth(mw, mw * 2.6, d));
      return [
        pMix(c[0] * bm * (1 + 0.08 * kt), c2[0] * mm, mortar),
        pMix(c[1] * bm * (1 + 0.02 * kt), c2[1] * mm, mortar),
        pMix(c[2] * bm * (1 - 0.06 * kt), c2[2] * mm, mortar),
        (1 - mortar) * (0.56 + 0.045 * n) + mortar * 0.44,
        pMix(rough, 0.95, mortar),
        0,
        pMix(faceAo, 0.5 + 0.1 * n, mortar),
      ];
    }
    if (kind === 8) {
      const vAmt = pCl(variation, 0, 1);
      const st = weave === 1 ? Math.max(4, Math.floor((S + 3) / 4) * 4) : S % 2 === 1 ? S + 1 : S;
      const gu = u * st;
      const gv = v * st;
      const i = Math.floor(gu);
      const j = Math.floor(gv);
      const qu = (gu - i) * 2 - 1;
      const qv = (gv - j) * 2 - 1;
      const warp = weave === 1 ? pMod(i + j, 4) < 2 : pMod(i + j, 2) === 0;
      const h0 = warp ? 1 - qu * qu : 1 - qv * qv;
      const cross = warp ? 1 - qv * qv : 1 - qu * qu;
      const n = f2(u, v, 4, 4, 0);
      const tr = warp ? pRnd(pMod(i, st), 0, sb(7)) : pRnd(0, pMod(j, st), sb(13));
      let h = h0;
      let slub = 0;
      if (weave === 2) {
        const halfSt = Math.max(2, Math.floor(st / 2));
        const sl = warp ? f2(u, v, halfSt, 2, 19) : f2(u, v, 2, halfSt, 23);
        h = pCl(h0 * (0.82 + 0.36 * sl), 0, 1);
        slub = (sl - 0.5) * (0.14 + 0.1 * vAmt);
      }
      const baseC = warp ? c : c2;
      const shade =
        (0.91 + 0.13 * h) * (1 + 0.05 * (n - 0.5) + (tr - 0.5) * (0.1 * vAmt) + slub);
      return [
        baseC[0] * shade,
        baseC[1] * shade,
        baseC[2] * shade,
        0.47 + 0.042 * h + 0.02 * (n - 0.5),
        rough,
        0,
        0.78 + 0.22 * (h * (0.75 + 0.25 * cross)),
      ];
    }
    if (kind === 9) {
      const s2 = S * 2;
      const n = pFbm(u, v, 4, 4, 3, sb(3));
      const wU = ((f2(u, v, S, S, 7) - 0.5) * 0.35) / s2;
      const wV = ((f2(u, v, S, S, 11) - 0.5) * 0.35) / s2;
      const [d1, d2] = pVor(u + wU, v + wV, s2, (1 - 0.8) * 0.5, 0.8, seed);
      const crease = 1 - pSmooth(0, 0.38, d2 - d1);
      return [
        ...k((0.92 + 0.12 * (n - 0.5)) * (1 - 0.08 * crease)),
        0.53 - 0.03 * crease + 0.018 * (n - 0.5),
        rough + 0.08 * crease,
        0,
      ];
    }
    if (kind === 11) {
      // clapboard: horizontally lapped bevel siding, S boards per tile.
      const gv = v * S;
      const row = Math.floor(gv);
      const fv = gv - row;
      const lap = pSmooth(0, 0.08, fv);
      const grain = pFbm(u, v, 3, S * 24, 2, (seed + 7) >>> 0);
      const tone = pRnd(0, pMod(row, S), (seed + 11) >>> 0);
      const m =
        (0.78 + 0.22 * lap) *
        (0.94 + 0.12 * (grain - 0.5)) *
        (0.97 + 0.06 * tone);
      const ao =
        (0.5 + 0.5 * pSmooth(0.03, 0.22, fv)) *
        (0.96 + 0.04 * pSmooth(0.25, 0.75, grain));
      return [
        ...k(m),
        0.45 + 0.12 * fv,
        rough + 0.1 * (1 - lap),
        0,
        ao,
      ];
    }
    if (kind === 12) {
      // shiplap / plank: staggered straight-grain boards with optional butt joints.
      const gv = v * S;
      const row = Math.floor(gv);
      const fv = gv - row;
      const gw = Math.max(0.04, (1.5 * S) / N);
      let gap: number;
      let vr: number;
      if (buttJoints <= 0) {
        gap = 1 - pSmooth(gw * 0.5, gw, Math.min(fv, 1 - fv));
        vr = pRnd(0, pMod(row, S), seed);
      } else {
        const bu = u * buttJoints + pRnd(0, pMod(row, S), sb(11));
        const bi = Math.floor(bu);
        const fu = bu - bi;
        if (buttJoints === 2 && boardAspect === 1) {
          const d = Math.min(
            Math.min(fu, 1 - fu) * 0.5 * S,
            Math.min(fv, 1 - fv),
          );
          gap = 1 - pSmooth(gw * 0.5, gw, d);
        } else {
          const du = (Math.min(fu, 1 - fu) * S * boardAspect) / buttJoints;
          const gwU = Math.max(gw, (1.5 * S * boardAspect) / N);
          const gapU = 1 - pSmooth(gwU * 0.5, gwU, du);
          const gapV = 1 - pSmooth(gw * 0.5, gw, Math.min(fv, 1 - fv));
          gap = Math.max(gapU, gapV);
        }
        vr = pRnd(pMod(bi, buttJoints), pMod(row, S), seed);
      }
      const grain = f2(u, v, 4, S * 24, 7);
      const bm = 0.8 + 0.25 * vr + 0.12 * (grain - 0.5);
      const faceAo =
        0.96 +
        0.04 * pSmooth(0.25, 0.75, grain) -
        0.06 * (1 - pSmooth(gw, gw * 2.4, Math.min(fv, 1 - fv)));
      return [
        ...rgb3((a, b) => pMix(a * bm, b, gap)),
        (1 - gap) * (0.56 + 0.016 * grain) + gap * 0.44,
        pMix(rough, 0.95, gap),
        0,
        pMix(faceAo, 0.44 + 0.08 * grain, gap),
      ];
    }
    if (kind === 13) {
      // stucco: calm, blotch-free fine sand-float plaster/stucco (centered luminance = 1.0).
      const n = pFbm(u, v, S * 2, S * 2, 4, seed);
      const fine = f2(u, v, S * 10, S * 10, 13);
      const grain = vSq(S * 24, 23);
      const sp = pRnd(xi, yi, sb(31));
      return [
        ...k(1 + 0.055 * (n - 0.5) + 0.036 * (fine - 0.5) + 0.02 * (sp - 0.5)),
        0.5 + 0.075 * (fine - 0.5) + 0.028 * (n - 0.5) + 0.028 * (grain - 0.5),
        pCl(rough + 0.035 * (fine - 0.5), 0.05, 0.99),
        0,
        0.84 + 0.16 * pSmooth(0.2, 0.72, fine * 0.76 + n * 0.24),
      ];
    }
    if (kind === 14) {
      // shingle: staggered roof shingle tabs with slots and drip-edge shadows.
      const half = Math.floor(S / 2);
      const gv = v * S;
      const row = Math.floor(gv);
      const fv = gv - row;
      const bu = u * half + (pMod(row, 2) === 1 ? 0.5 : 0);
      const bi = Math.floor(bu);
      const fu = bu - bi;
      const gap = 1 - pSmooth(0.02, 0.05, Math.min(fu, 1 - fu));
      const vr = pRnd(pMod(bi, half), pMod(row, S), seed);
      const grit = f2(u, v, S * 8, S * 8, 5);
      const bm =
        (0.8 + 0.3 * vr + 0.1 * (grit - 0.5)) *
        (1 - 0.35 * pSmooth(0.85, 1, fv));
      const tabAo =
        (0.95 + 0.05 * pSmooth(0.25, 0.75, grit)) *
        (1 - 0.48 * pSmooth(0.76, 1, fv));
      return [
        ...rgb3((a, b) => pMix(a * bm, b, gap)),
        (1 - gap) * (0.46 + 0.12 * fv + 0.03 * (grit - 0.5)) + gap * 0.34,
        pMix(rough, 0.95, gap),
        0,
        pMix(tabAo, 0.46 + 0.08 * grit, gap),
      ];
    }
    if (kind === 15) {
      // subwayTile: running-bond ceramic subway tile with configurable grout/bevel/variation.
      const half = Math.floor(S / 2);
      const gv = v * S;
      const row = Math.floor(gv);
      const fv = gv - row;
      const bu = u * half + (pMod(row, 2) === 1 ? 0.5 : 0);
      const bi = Math.floor(bu);
      const fu = bu - bi;
      const d = Math.min(Math.min(fu, 1 - fu) * 2, Math.min(fv, 1 - fv));
      const gw = Math.max(pCl(groutWidth, 0.005, 0.25), (0.85 * S) / N);
      const grout = 1 - pSmooth(gw * 0.25, gw * 1.25, d);
      const bevAmt = pCl(bevelAmt, 0, 1);
      const bevel = pSmooth(gw * 0.8, gw * (1.2 + 2.4 * bevAmt), d);
      const vr = pRnd(pMod(bi, half), pMod(row, S), seed);
      const n = f2(u, v, S, S, 7);
      const vAmt = pCl(variation, 0, 1);
      const tm = 1 + (vr - 0.5) * (0.08 * vAmt) + 0.02 * (n - 0.5);
      const gm = 0.96 + 0.06 * n;
      const tileAo = 1 - (0.02 + 0.04 * bevAmt) * (1 - bevel);
      return [
        ...rgb3((a, b) => pMix(a * tm, b * gm, grout)),
        (1 - grout) * (0.56 + (0.015 + 0.045 * bevAmt) * bevel + 0.015 * (n - 0.5)) + grout * 0.46,
        pMix(rough, 0.88, grout),
        0,
        pMix(tileAo, 0.68 + 0.06 * n, grout),
      ];
    }
    if (kind === 16) {
      // stackedTile: architectural stacked 2:1 grid tile with configurable grout/bevel/variation.
      const half = Math.max(1, Math.floor(S / 2));
      const gu = u * half;
      const gv = v * S;
      const bi = Math.floor(gu);
      const row = Math.floor(gv);
      const fu = gu - bi;
      const fv = gv - row;
      const d = Math.min(Math.min(fu, 1 - fu) * 2, Math.min(fv, 1 - fv));
      const gw = Math.max(pCl(groutWidth, 0.005, 0.25), (0.85 * S) / N);
      const grout = 1 - pSmooth(gw * 0.25, gw * 1.25, d);
      const bevAmt = pCl(bevelAmt, 0, 1);
      const bevel = pSmooth(gw * 0.8, gw * (1.2 + 2.2 * bevAmt), d);
      const vr = pRnd(pMod(bi, half), pMod(row, S), seed);
      const n = pFbm(u, v, S, S, 3, sb(11));
      const vAmt = pCl(variation, 0, 1);
      const tm = 1 + (vr - 0.5) * (0.11 * vAmt) + 0.035 * (n - 0.5);
      const gm = 0.96 + 0.06 * n;
      const tileAo = 1 - (0.02 + 0.04 * bevAmt) * (1 - bevel);
      return [
        ...rgb3((a, b) => pMix(a * tm, b * gm, grout)),
        (1 - grout) * (0.57 + (0.015 + 0.04 * bevAmt) * bevel + 0.018 * (n - 0.5)) + grout * 0.46,
        pMix(rough, 0.9, grout),
        0,
        pMix(tileAo, 0.68 + 0.06 * n, grout),
      ];
    }
    if (kind === 17) {
      // herringbone: seamless 2x1 domino herringbone wood/tile bond.
      const gu = u * S;
      const gv = v * S;
      const ix = Math.floor(gu);
      const iy = Math.floor(gv);
      const fx = gu - ix;
      const fy = gv - iy;
      const m = pMod(ix - iy, 4);
      let tx = ix;
      let ty = iy;
      let d = 0;
      if (m === 0) d = Math.min(fx, Math.min(fy, 1 - fy));
      else if (m === 1) {
        tx = ix - 1;
        d = Math.min(1 - fx, Math.min(fy, 1 - fy));
      } else if (m === 2) {
        ty = iy - 1;
        d = Math.min(1 - fy, Math.min(fx, 1 - fx));
      } else d = Math.min(fy, Math.min(fx, 1 - fx));
      const gw = Math.max(0.03, (1.8 * S) / N);
      const grout = 1 - pSmooth(gw * 0.25, gw * 1.25, d);
      const vr = pRnd(pMod(tx, S), pMod(ty, S), seed);
      const grain =
        m === 0 || m === 1 ? f2(u, v, S, S * 6, 5) : f2(u, v, S * 6, S, 9);
      const bm = 0.84 + 0.22 * vr + 0.14 * (grain - 0.5);
      const faceAo =
        (0.97 + 0.03 * pSmooth(0.25, 0.75, grain)) *
        (0.94 + 0.06 * pSmooth(gw, gw * 2.5, d));
      return [
        ...rgb3((a, b) => pMix(a * bm, b, grout)),
        (1 - grout) * (0.56 + 0.018 * grain) + grout * 0.45,
        pMix(rough, 0.92, grout),
        0,
        pMix(faceAo, 0.58 + 0.08 * grain, grout),
      ];
    }
    if (kind === 18) {
      // hexTile: seamless periodic hexagonal mosaic tile via staggered Voronoi.
      const gu = u * S;
      const gv = v * S;
      const cy0 = Math.floor(gv);
      let f1 = 1e9;
      let f2d = 1e9;
      let bx = 0;
      let by = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy0 + dy;
        const wy = pMod(ny, S);
        const rowOff = pMod(wy, 2) === 1 ? 0.5 : 0;
        const cx0 = Math.floor(gu - rowOff);
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx0 + dx;
          const wx = pMod(nx, S);
          const px = nx + rowOff - gu;
          const py = ny - gv;
          const dist2 = px * px + py * py;
          if (dist2 < f1) {
            f2d = f1;
            f1 = dist2;
            bx = wx;
            by = wy;
          } else if (dist2 < f2d) {
            f2d = dist2;
          }
        }
      }
      const d = (Math.sqrt(f2d) - Math.sqrt(f1)) * 0.5;
      const gw = Math.max(0.032, (2.0 * S) / N);
      const grout = 1 - pSmooth(gw * 0.25, gw * 1.25, d);
      const vr = pRnd(bx, by, seed);
      const n = f2(u, v, S, S, 13);
      const tm = 0.92 + 0.12 * vr + 0.04 * (n - 0.5);
      const gm = 0.92 + 0.1 * n;
      const bevel = pSmooth(gw, gw * 2.5, d);
      return [
        ...rgb3((a, b) => pMix(a * tm, b * gm, grout)),
        (1 - grout) * (0.56 + 0.03 * bevel) + grout * 0.45,
        pMix(rough, 0.94, grout),
        0,
        pMix(0.94 + 0.06 * bevel, 0.58 + 0.08 * n, grout),
      ];
    }
    if (kind === 19) {
      // terrazzo: honed mineral binder with two-scale angular aggregate chips.
      const [d1, d2, bx, by] = pVor(u, v, S, 0.15, 0.7, seed);
      const chipRad = 0.16 + 0.18 * pRnd(bx, by, sb(5));
      const chipMask =
        pRnd(bx, by, sb(3)) > 0.42
          ? (1 - pSmooth(chipRad * 0.85, chipRad, d1)) *
            pSmooth(0.02, 0.07, d2 - d1)
          : 0;
      const [g1, , bx2, by2] = pVor(u, v, S * 2, 0.15, 0.7, sb(17), sb(19));
      const fleckMask =
        pRnd(bx2, by2, sb(23)) > 0.58 ? 1 - pSmooth(0.16, 0.22, g1) : 0;
      const tone1 = 0.55 + 0.65 * pRnd(bx, by, sb(7));
      const tone2 = 0.45 + 0.75 * pRnd(bx2, by2, sb(29));
      const n = pFbm(u, v, S * 2, S * 2, 3, sb(11));
      const bm = 0.94 + 0.1 * (n - 0.5);
      return [
        ...rgb3((a, b) =>
          pMix(pMix(a * bm, b * tone2, fleckMask * 0.85), b * tone1, chipMask),
        ),
        0.52 + 0.015 * (n - 0.5) + 0.015 * chipMask + 0.008 * fleckMask,
        pMix(
          rough + 0.12,
          Math.max(0.08, rough - 0.1),
          Math.max(chipMask, fleckMask),
        ),
        0,
      ];
    }
    if (kind === 20) {
      // bark: tile-stationary species-neutral stringy furrowed bark with
      // cap-lifted staggered vertical ridges, fibrous grain, and calm cavity AO in orm.R.
      const px = Math.max(1, Math.floor((S * 4 + 1) / 3));
      const py = Math.max(2, Math.floor((S + 2) / 3));
      const wpX = Math.max(4, Math.floor(px / 2));
      const wpY = Math.max(3, Math.floor(py / 2));
      const wM = f2(u, v, wpX, py, 1) - 0.5;
      const wS = f2(u, v, px, py * 2, 7) - 0.5;
      const wJ = f2(u, v, px * 2, py * 4, 5) - 0.5;
      const wV = f2(u, v, px, py, 3) - 0.5;
      const wu = u + (wM + wS * 0.36 + wJ * 0.22) / px;
      const wv = v + (wV * 0.24 + wJ * 0.1) / py;
      const e1 = pVorBark(wu, wv, px, py, 0.82, 0.65, sb(11), sb(13));
      const e2 = pVorBark(
        wu + 0.5 / px,
        wv + 0.5 / py,
        px,
        py,
        0.82,
        0.65,
        sb(17),
        sb(19),
      );
      const e3 = pVorBark(
        wu + 0.25 / px,
        wv + 0.37 / py,
        px * 2,
        py * 2,
        0.82,
        0.65,
        sb(21),
        sb(27),
      );
      const fiber = pFbm(wu, v, px * 4, py * 2, 3, sb(23));
      const fineFib = f2(wu, v, px * 8, py * 4, 29);
      const grit = f2(u, v, px * 6, py * 12, 31);
      const fPert = (fiber - 0.5) * 0.16 + (fineFib - 0.5) * 0.06;
      const d1 = 0.74 + 0.26 * pSmooth(0.2, 0.8, f2(u, v, px, py * 2, 37));
      const d2 = 0.66 + 0.26 * pSmooth(0.2, 0.8, f2(u, v, px, py * 2, 39));
      const r1 = 1 - (1 - pSmooth(0, 0.16, e1 + fPert * 0.45)) * d1;
      const r2 = 1 - (1 - pSmooth(0, 0.14, e2 + fPert * 0.45)) * d2;
      const ridge = r1 * r2;
      const spDepth = 0.68 + 0.32 * pSmooth(0.22, 0.78, f2(wu, wv, px * 2, py * 2, 41));
      const split = (1 - pSmooth(0, 0.15, e3 + fPert * 0.35)) * spDepth * 0.4 * ridge;
      const fibGroove = (1 - pSmooth(0.2, 0.65, fiber)) * 0.2 * ridge;
      const dome = 0.76 + 0.24 * pSmooth(0.02, 0.42, (e1 < e2 ? e1 : e2) + fPert * 0.25);
      const mottle = f2(u, v, wpX, wpY, 47);
      const rTone = f2(wu, v, px, py * 2, 53);
      const surf = pCl(ridge - split - fibGroove, 0, 1);
      const colT = pSmooth(0.03, 0.76, surf);
      const pLum =
        0.855 +
        0.06 * (rTone - 0.5) +
        0.05 * (mottle - 0.5) +
        0.34 * (fiber - 0.5) +
        0.16 * (fineFib - 0.5) +
        0.08 * (grit - 0.5) +
        0.15 * dome;
      const fLum = 0.82 + 0.34 * fiber + 0.08 * (grit - 0.5);
      const h =
        0.24 +
        0.165 * (surf * dome) +
        0.012 * (rTone - 0.5) * ridge +
        0.064 * (fiber - 0.5) * (0.35 + 0.65 * ridge) +
        0.026 * (fineFib - 0.5) * ridge +
        0.012 * (grit - 0.5);
      const ro = pRo(0.06, 0.08, surf * (0.65 + 0.35 * fiber));
      return [
        pMix(c2[0] * fLum, c[0] * pLum, colT),
        pMix(c2[1] * fLum, c[1] * pLum, colT),
        pMix(c2[2] * fLum, c[2] * pLum, colT),
        h,
        ro,
        0,
        0.5 + 0.5 * pSmooth(0, 0.9, surf),
      ];
    }
    if (kind === 21) {
      // asphalt: dense rolled bitumen with restrained fractured aggregate, grit, and micro-pits.
      const s2 = S * 2;
      const s3 = S * 3;
      const s4 = S * 4;
      const pm = Math.max(1, Math.floor(S / 6));
      const vAmt = pCl(variation, 0, 1);
      const aggC = 0.35 + 0.9 * vAmt;
      const wx = ((vSq(s3, 1) - 0.5) * 0.36) / S;
      const wy = ((vSq(s3, 2) - 0.5) * 0.36) / S;
      const [d1, d2, bx1, by1] = pVor(u + wx, v + wy, S, (1 - 0.86) * 0.5, 0.86, sb(3));
      const e1 = d2 - d1;
      const r1 = 0.28 + 0.16 * pRnd(bx1, by1, sb(5));
      const stone1 =
        pRnd(bx1, by1, sb(7)) > 0.36
          ? pSmooth(0.04, 0.19, e1) * (1 - pSmooth(r1 * 0.62, r1 * 1.18, d1))
          : 0;
      const crown1 = stone1 * (0.55 + 0.45 * pSmooth(0.04, 0.28, e1));
      const t1 = pRnd(bx1, by1, sb(9));
      const am1 = pCl(
        (t1 > 0.84 ? 0.38 + 0.24 * ((t1 - 0.84) / 0.16) : 0.05 + 0.3 * (t1 / 0.84)) * aggC,
        0,
        1,
      );
      const al1 = 0.9 + (0.14 + 0.16 * vAmt) * (pRnd(bx1, by1, sb(11)) - 0.5);
      const [f1, f2d, bx2, by2] = pVor(u + wx * 0.5, v + wy * 0.5, s2, (1 - 0.88) * 0.5, 0.88, sb(15));
      const stone2 =
        pRnd(bx2, by2, sb(19)) > 0.22
          ? pSmooth(0.05, 0.2, f2d - f1) * (1 - pSmooth(0.24, 0.5, f1))
          : 0;
      const t2 = pRnd(bx2, by2, sb(21));
      const am2 = pCl(
        (t2 > 0.82 ? 0.46 + 0.3 * ((t2 - 0.82) / 0.18) : 0.04 + 0.32 * (t2 / 0.82)) * aggC,
        0,
        1,
      );
      const al2 = 0.9 + (0.16 + 0.18 * vAmt) * (pRnd(bx2, by2, sb(23)) - 0.5);
      const grit = vSq(s4, 27);
      const fine = vSq(S * 6, 31);
      const spark = pSmooth(0.77, 0.93, fine);
      const gap = 1 - Math.max(stone1 * 0.92, stone2 * 0.78);
      const pit = Math.max(
        pSmooth(0.18, 0.82, gap) * pSmooth(0.48, 0.82, vSq(s2, 35)),
        (1 - stone1 * 0.45) * pSmooth(0.78, 0.93, vSq(s4, 39)),
      );
      const mv = f2(u, v, pm, pm, 43) - 0.5;
      const bLum = (0.88 + 0.2 * grit + 0.08 * (fine - 0.5) + 0.05 * mv) * (1 - 0.22 * pit);
      const gMod = 0.93 + 0.14 * grit + 0.05 * mv;
      const spW = spark * (0.14 + 0.28 * vAmt);
      return [
        ...rgb3((a, b) =>
          pMix(
            pMix(
              pMix(a * bLum, pMix(a, b, am2) * (al2 * gMod), stone2),
              pMix(a, b, am1) * (al1 * gMod),
              stone1,
            ),
            b * 1.02,
            spW,
          ),
        ),
        0.46 + 0.014 * (grit - 0.5) + 0.008 * (fine - 0.5) + 0.022 * stone2 + 0.028 * crown1 - 0.036 * pit,
        pRo(0.06, 0.12, pCl(Math.min(1, crown1 * 0.72 + stone2 * 0.36) * (1 - pit) + 0.08 * mv, 0, 1)),
        0,
        pCl(1 - 0.15 * gap * (0.45 + 0.55 * (1 - grit)) - 0.18 * pit, 0.68, 1),
      ];
    }
    if (kind === 22) {
      // soil: loose crumbly garden earth with soft micro-contrast & seamless multi-harmonic macro drift.
      const s2 = S * 2;
      const mA = f2(u, v, 2, 2, 49) - 0.5;
      const mB = pVal(u * 3, v * 2, 3, 2, sb(50)) - 0.5;
      const mC = pVal((u + v) * 2, (u - v) * 2, 2, 2, sb(51)) - 0.5;
      const mv = mA * 0.5 + mB * 0.3 + mC * 0.2;
      const bed = pFbm(u, v, S, S, 3, sb(1));
      const clump = pFbm(u, v, s2, s2, 3, sb(5));
      const grain = f2(u, v, S * 4, S * 4, 41);
      const micro = vSq(S * 8, 45);
      const wx = ((clump - 0.5) * 0.56 + mB * 0.35) / S;
      const wy = ((grain - 0.5) * 0.42 + mC * 0.35) / S;
      const [d1, , bx1, by1] = pVor(u + wx, v + wy, S, (1 - 0.9) * 0.5, 0.9, sb(9));
      const cr1 = 0.22 + 0.24 * pRnd(bx1, by1, sb(12));
      const clod1 =
        pRnd(bx1, by1, sb(13)) > 0.34
          ? (1 - pSmooth(cr1 * 0.3, cr1, d1 + 0.14 * (grain - 0.5))) *
            (0.55 + 0.45 * pRnd(bx1, by1, sb(14)))
          : 0;
      const ct1 = pRnd(bx1, by1, sb(15));
      const [e1, , bx2, by2] = pVor(u + wx * 0.35, v + wy * 0.35, S * 3, (1 - 0.92) * 0.5, 0.92, sb(19));
      const cr2 = 0.22 + 0.22 * pRnd(bx2, by2, sb(22));
      const crumb =
        (1 - pSmooth(cr2 * 0.25, cr2, e1 + 0.1 * (micro - 0.5))) *
        (0.4 + 0.6 * pRnd(bx2, by2, sb(23)));
      const ct2 = pRnd(bx2, by2, sb(25));
      const pebble = pRnd(bx2, by2, sb(27)) > 0.87 ? 1 - pSmooth(0.08, 0.22, e1) : 0;
      const gu = u * s2;
      const gv = v * s2;
      const cx = Math.floor(gu);
      const cy = Math.floor(gv);
      let chipM = 0;
      let chipT = 0.5;
      let chipRib = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          const wx0 = pMod(nx, s2);
          const wy0 = pMod(ny, s2);
          const cr = (o: number) => pRnd(wx0, wy0, sb(o));
          if (cr(31) <= 0.56) continue;
          const px = gu - (nx + 0.16 + 0.68 * cr(32));
          if (Math.abs(px) > 0.56) continue;
          const py = gv - (ny + 0.16 + 0.68 * cr(33));
          if (px * px + py * py > 0.34) continue;
          const [ax, ay] = pDir(wx0, wy0, sb(34), sb(35), 0, 0);
          const hl = 0.22 + 0.3 * cr(36);
          const hw = 0.045 + 0.068 * cr(37);
          const ac = Math.abs(py * ax - px * ay);
          const m =
            (1 - pSmooth(hl * 0.66, hl, Math.abs(px * ax + py * ay))) *
            (1 - pSmooth(hw * 0.35, hw, ac));
          if (m > chipM) {
            chipM = m;
            chipT = cr(38);
            chipRib = 1 - Math.min(1, ac / hw);
          }
        }
      }
      const soilH = pCl(
        (bed * 0.34 + clump * 0.34 + grain * 0.22 + micro * 0.1 - 0.16) * 1.45 +
          0.38 * clod1 +
          0.24 * crumb -
          0.16 * pSmooth(0.62, 0.88, 1 - clump),
        0,
        1,
      );
      const surf = pCl(Math.max(soilH, chipM * (0.68 + 0.28 * chipRib)), 0, 1);
      const colT = pSmooth(0.14, 0.78, pCl(soilH + 0.12 * mv, 0, 1));
      const topLum =
        0.92 + 0.16 * (ct1 - 0.5) * clod1 + 0.14 * (ct2 - 0.5) * crumb + 0.2 * (grain - 0.5) + 0.13 * (micro - 0.5) + 0.08 * clod1 + 0.11 * mv;
      const crevLum = 0.82 + 0.24 * grain + 0.1 * (micro - 0.5) + 0.09 * mv;
      const chipLum = (0.9 + 0.3 * chipT) * (0.88 + 0.2 * chipRib + 0.1 * (grain - 0.5));
      return [
        ...rgb3((a, b) =>
          pMix(
            pMix(pMix(b * crevLum, a * topLum, colT), a * (1.2 + 0.18 * ct2), pebble * 0.45),
            pMix(b, a, 0.38 + 0.62 * chipT) * chipLum,
            chipM * 0.84,
          ),
        ),
        0.36 + 0.1 * soilH + 0.028 * clod1 + 0.024 * crumb + 0.024 * (grain - 0.5) + 0.016 * (micro - 0.5) + 0.04 * chipM * chipRib + 0.022 * pebble,
        pRo(0.04, 0.03, pCl(surf * 0.65 + pebble * 0.35, 0, 1)),
        0,
        pCl(0.56 + 0.44 * pSmooth(0.06, 0.78, surf), 0.56, 1),
      ];
    }
    if (kind === 23) {
      // turf: layered grass blades with softer micro-contrast & seamless multi-harmonic macro drift.
      const pf = Math.max(1, Math.floor(S / 4));
      const s2 = S * 2;
      const s3 = S * 3;
      const s4 = S * 4;
      const thatch =
        (pVal(u * s4, v * s2, s4, s2, sb(1)) +
          pVal(u * s2, v * s4, s2, s4, sb(2)) +
          pVal((u + v) * s3, (u - v) * s3, s3, s3, sb(3))) *
        (1 / 3);
      const mA = f2(u, v, 2, 2, 11) - 0.5;
      const mB = pVal(u * 3, v * 2, 3, 2, sb(12)) - 0.5;
      const mC = pVal((u + v) * 2, (u - v) * 2, 2, 2, sb(13)) - 0.5;
      const mv = mA * 0.5 + mB * 0.3 + mC * 0.2;
      const flowX = (vSq(pf, 9) - 0.5) * 0.56 + mB * 0.42;
      const flowY = (vSq(pf, 10) - 0.5) * 0.56 + mC * 0.42;
      let bestH = 0.14 * thatch;
      let accMix = 0.24 + 0.22 * thatch + 0.12 * mv;
      let accLum = 0.68 + 0.26 * thatch + 0.09 * mv;
      let accAo = 0.52 + 0.18 * pSmooth(0.18, 0.82, thatch);
      for (let layer = 0; layer < 4; layer++) {
        const pg = S + (layer === 0 ? 0 : Math.max(layer, Math.floor((S * layer) / 5)));
        const ls = sb(16 + layer * 16);
        const lf = layer / 3;
        const gu = u * pg;
        const gv = v * pg;
        const cx = Math.floor(gu);
        const cy = Math.floor(gv);
        let lh = -1;
        let lcov = 0;
        let lmix = 0;
        let llum = 0;
        let lao = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            const ny = cy + dy;
            const wx = pMod(nx, pg);
            const wy = pMod(ny, pg);
            const br = (o: number) => pRnd(wx, wy, (ls + o) >>> 0);
            const px = gu - (nx + 0.15 + 0.7 * br(0));
            if (Math.abs(px) > 0.78) continue;
            const py = gv - (ny + 0.15 + 0.7 * br(1));
            if (px * px + py * py > 0.62) continue;
            const [ax, ay] = pDir(wx, wy, (ls + 2) >>> 0, (ls + 3) >>> 0, flowX, flowY);
            const t = (px * ax + py * ay) / (2 * (0.48 + 0.2 * br(4))) + 0.5;
            if (t <= 0 || t >= 1) continue;
            const ac = Math.abs(
              py * ax - px * ay - (br(5) - 0.5) * 0.3 * (t * (1 - t) * 4 - 0.5),
            );
            const hw =
              (0.21 + 0.09 * br(6)) * (1 - 0.72 * t * t) * pSmooth(0, 0.12, t);
            if (ac >= hw || hw <= 1e-4) continue;
            const cov = 1 - pSmooth(hw * 0.36, hw, ac);
            if (cov <= 0) continue;
            const rib = 1 - ac / hw;
            const tone = br(7);
            const dry = br(8) < 0.09 ? 0.45 : 0;
            const lift = pSmooth(0, 0.88, t);
            const bh = 0.2 + 0.52 * lf + 0.24 * lift + 0.04 * rib;
            const over = bh > lh;
            if (!over && lcov >= 0.999) continue;
            const ncov = over ? cov + lcov * (1 - cov) : lcov + (1 - lcov) * cov;
            const w = (over ? cov : (1 - lcov) * cov) / ncov;
            lmix = pMix(lmix, pCl((0.58 + 0.42 * t) * (1 - dry) + 0.1 * mv, 0, 1), w);
            llum = pMix(
              llum,
              (0.78 + 0.3 * lift + 0.08 * rib) *
                (0.91 + 0.18 * tone) *
                (0.88 + 0.12 * lf) *
                (1 + 0.14 * dry) +
                0.035 * (thatch - 0.5) +
                0.09 * mv,
              w,
            );
            lao = pMix(lao, 0.64 + 0.36 * (0.44 * lf + 0.56 * lift), w);
            lh = pMix(over && lh < 0 ? bh : lh, bh, w);
            lcov = ncov;
          }
        }
        if (lcov > 0) {
          const sh = 1 - 0.13 * lcov * (1 - lcov) * 4;
          bestH = pMix(bestH, lh, lcov);
          accMix = pMix(accMix, lmix, lcov);
          accLum = pMix(accLum * sh, llum, lcov);
          accAo = pMix(accAo * (0.88 + 0.12 * sh), lao, lcov);
        }
      }
      const m = pCl(accMix, 0, 1);
      return [
        ...rgb3((a, b) => pMix(b, a, m) * accLum),
        0.34 + 0.14 * bestH,
        pRo(0.08, 0.1, pSmooth(0.24, 0.94, bestH)),
        0,
        pCl(accAo, 0.52, 1),
      ];
    }
    const n = pFbm(u, v, S, S, 5, seed);
    const patch = pSmooth(0.45, 0.6, n);
    const detail = pFbm(u, v, S * 8, S * 8, 3, sb(9));
    const mm = 0.9 + 0.1 * detail;
    const rm = 0.7 + 0.5 * detail;
    return [
      ...rgb3((a, b) => pMix(b * mm, a * rm, patch)),
      0.48 + 0.12 * patch * detail + 0.03 * patch,
      pMix(0.35, rough, patch),
      1 - patch,
      1 - patch * (0.06 + 0.32 * (1 - pSmooth(0.2, 0.72, detail))),
    ];
  };

  // Tracks whether the most recent `presetPixels` call used a native Rust hook
  // so host worker caches never report native-hook outputs.
  let lastPresetWasNative = false;
  // Generates [albedo, normal, orm] RGBA8 buffers from canonical params.
  const presetPixels = (
    kind: number,
    N: number,
    S: number,
    seed: number,
    c: number[],
    c2: number[],
    rough: number,
    ns: number,
    buttJoints = 2,
    boardAspect = 1,
    grain = 0,
    waviness = 0.45,
    groutWidth = defPresetGw(kind),
    bevelAmt = 0.5,
    variation = 0.5,
    weave = 0,
  ): Uint8Array[] => {
    lastPresetWasNative = false;
    if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
      const g = globalThis as Record<string, unknown>;
      const defGw = defPresetGw(kind);
      const isDefExt =
        buttJoints === 2 &&
        boardAspect === 1 &&
        grain === 0 &&
        waviness === 0.45 &&
        groutWidth === defGw &&
        bevelAmt === 0.5 &&
        variation === 0.5 &&
        weave === 0;
      if (isDefExt) {
        const nat = g['__three_live_native_material_preset__'];
        if (typeof nat === 'function') {
          const res = nat(kind, N, S, seed, ...c, ...c2, rough, ns);
          if (Array.isArray(res) && res.length === 3) {
            lastPresetWasNative = true;
            return res as Uint8Array[];
          }
        }
      } else {
        const natExt = g['__three_live_native_material_preset_ext__'];
        if (typeof natExt === 'function') {
          const res = natExt(
            kind,
            N,
            S,
            seed,
            ...c,
            ...c2,
            rough,
            ns,
            buttJoints,
            boardAspect,
            grain,
            waviness,
            groutWidth,
            bevelAmt,
            variation,
            weave,
          );
          if (Array.isArray(res) && res.length === 3) {
            lastPresetWasNative = true;
            return res as Uint8Array[];
          }
        }
      }
    }
    const albedo = new Uint8Array(N * N * 4);
    const orm = new Uint8Array(N * N * 4);
    const height = new Float64Array(N * N);
    for (let y = 0; y < N; y++) {
      const v = (y + 0.5) / N;
      for (let x = 0; x < N; x++) {
        const t = pShade(
          kind,
          N,
          S,
          seed,
          c,
          c2,
          rough,
          (x + 0.5) / N,
          v,
          x,
          y,
          buttJoints,
          boardAspect,
          grain,
          waviness,
          groutWidth,
          bevelAmt,
          variation,
          weave,
        );
        const o = (y * N + x) * 4;
        albedo[o] = pByte(t[0]);
        albedo[o + 1] = pByte(t[1]);
        albedo[o + 2] = pByte(t[2]);
        albedo[o + 3] = 255;
        orm[o] = t.length > 6 ? pByte(pCl(t[6], 0.38, 1)) : 255;
        orm[o + 1] = pByte(t[4]);
        orm[o + 2] = pByte(t[5]);
        orm[o + 3] = 255;
        height[y * N + x] = t[3];
      }
    }
    return [albedo, heightToNormal(height, N, ns), orm];
  };

  // Wrap-around central-difference normals from a seamless height field. Shared
  // by presets and AI textures; mirrors `height_to_normal` in material_preset.rs.
  const heightToNormal = (
    height: ArrayLike<number>,
    N: number,
    ns: number,
  ): Uint8Array => {
    const normal = new Uint8Array(N * N * 4);
    const sc = ns * N * 0.0625;
    for (let y = 0; y < N; y++) {
      const yu = (y + N - 1) % N;
      const yd = (y + 1) % N;
      for (let x = 0; x < N; x++) {
        const nx =
          -(height[y * N + ((x + 1) % N)] - height[y * N + ((x + N - 1) % N)]) *
          sc;
        const ny = (height[yd * N + x] - height[yu * N + x]) * sc;
        const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        const o = (y * N + x) * 4;
        normal[o] = pByte(nx * inv * 0.5 + 0.5);
        normal[o + 1] = pByte(ny * inv * 0.5 + 0.5);
        normal[o + 2] = pByte(inv * 0.5 + 0.5);
        normal[o + 3] = 255;
      }
    }
    return normal;
  };


  // Canonical deferred procedural preset parser + progressive hydration host (P1a).
  const PRESET_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap'];
  const MAX_DEFERRED_RECIPES = 128;
  const MAX_DEFERRED_SYNTH_BYTES = 128 * 1024 * 1024;
  const hex6 = (n: number): string =>
    '#' + ((n >>> 0) & 0xffffff).toString(16).padStart(6, '0');
  const hexIntToRgb = (h: number): [number, number, number] => [
    ((h >> 16) & 255) / 255,
    ((h >> 8) & 255) / 255,
    (h & 255) / 255,
  ];
  const parseHexField = (v: unknown, def: number): [string, number, [number, number, number]] | null => {
    if (v == null) {
      const h = (def >>> 0) & 0xffffff;
      return [hex6(h), h, hexIntToRgb(h)];
    }
    if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) return null;
    const h = parseInt(v.slice(1), 16);
    return ['#' + v.slice(1).toLowerCase(), h, hexIntToRgb(h)];
  };
  const canonScale = (kind: number, raw: number): number => {
    let S = Math.round(pCl(raw, 1, 256));
    if (((0x4c181 >>> kind) & 1) && S % 2) S = Math.min(256, S + 1);
    return kind === 17 ? Math.min(256, Math.max(4, Math.ceil(S / 4) * 4)) : S;
  };
  const optFin = (v: unknown, def: number): number | null =>
    v == null ? def : typeof v === 'number' && Number.isFinite(v) ? v : null;
  const optVec = (v: unknown, len: number, def: number[]): number[] | null =>
    v == null
      ? def
      : Array.isArray(v) && v.length >= len && v.slice(0, len).every((x) => typeof x === 'number' && Number.isFinite(x))
        ? v.slice(0, len)
        : null;
  // tslint:disable-next-line:no-any Dynamic glTF material.extras.xr.material payload.
  const parseDeferredRecipe = (raw: any) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.deferred !== true) return null;
    const preset = raw.preset;
    const kind = typeof preset === 'string' ? PRESET_NAMES.indexOf(preset) : -1;
    if (kind < 0) return null;
    const d = PRESET_DEFAULTS[kind];
    const isShip = kind === 12;
    const isWood = kind === 2;
    const isTile = kind === 15 || kind === 16;
    const isFab = kind === 8;
    const hasVar = isTile || isFab || kind === 21;
    const grainRaw = raw.grain;
    let grain: 'cathedral' | 'straight' = 'cathedral';
    if (isWood && grainRaw != null) {
      if (grainRaw !== 'cathedral' && grainRaw !== 'straight') return null;
      grain = grainRaw;
    }
    const weaveRaw = raw.weave;
    let weave: 'plain' | 'twill' | 'linen' = 'plain';
    if (isFab && weaveRaw != null) {
      if (weaveRaw !== 'plain' && weaveRaw !== 'twill' && weaveRaw !== 'linen') return null;
      weave = weaveRaw;
    }
    const defWav = defWoodWav(grain === 'straight' ? 1 : 0);
    const defGw = defPresetGw(kind);
    const defAo = defPresetAo(kind);
    const nums = [
      optFin(raw.size, 256),
      optFin(raw.scale, d[0]),
      optFin(raw.roughness, d[3]),
      optFin(raw.normalStrength, defPresetNs(kind)),
      optFin(raw.seed, 1),
      isShip ? optFin(raw.buttJoints, 2) : 2,
      isShip ? optFin(raw.boardAspect, 1) : 1,
      optFin(raw.aoMapIntensity != null ? raw.aoMapIntensity : raw.aoStrength, defAo),
      optFin(raw.normalScale, 1),
      optFin(raw.baseRoughness, 1),
      optFin(raw.baseMetalness, 1),
      optFin(raw.rotation, 0),
      isWood ? optFin(raw.waviness, defWav) : 0.45,
      isTile ? optFin(raw.groutWidth, defGw) : defGw,
      isTile ? optFin(raw.bevel, 0.5) : 0.5,
      hasVar ? optFin(raw.variation, 0.5) : 0.5,
    ];
    const c1 = parseHexField(raw.color, d[1]);
    if (!c1) return null;
    const rawC2 = raw.color2 != null ? raw.color2 : raw.groutColor != null ? raw.groutColor : raw.mortarColor;
    const c2 = parseHexField(rawC2, d[2] || c1[1]);
    const rTint = optVec(raw.baseTint, 3, [1, 1, 1]);
    const rRep = optVec(raw.repeat, 2, [1, 1]);
    const rOff = optVec(raw.offset, 2, [0, 0]);
    if (
      nums.includes(null) || !c2 || !rTint || !rRep || !rOff ||
      (isShip && raw.boardAspect != null && nums[6]! <= 0) ||
      (isTile && raw.groutWidth != null && nums[13]! <= 0) ||
      rTint.some((x) => x < 0)
    ) {
      return null;
    }
    const size = Math.round(pCl(nums[0]!, 16, 1024));
    const scale = canonScale(kind, nums[1]!);
    const roughness = pCl(nums[2]!, 0, 1);
    const normalStrength = pCl(nums[3]!, 0, 8);
    const seed = Math.round(Math.abs(nums[4]!)) >>> 0;
    const buttJoints = isShip ? Math.round(pCl(nums[5]!, 0, 16)) : 2;
    const boardAspect = isShip ? pCl(nums[6]!, 0.125, 16) : 1;
    const waviness = isWood ? pCl(nums[12]!, 0, 1) : 0.45;
    const groutWidth = isTile ? pCl(nums[13]!, 0.005, 0.25) : defGw;
    const bevel = isTile ? pCl(nums[14]!, 0, 1) : 0.5;
    const variation = hasVar ? pCl(nums[15]!, 0, 1) : 0.5;
    const hasAo = ((AO_PRESET_MASK >>> kind) & 1) === 1;
    const includeAo = raw.includeAo !== false;
    const aoOk = hasAo && includeAo;
    if (raw.slots != null && !Array.isArray(raw.slots)) return null;
    const slots: string[] = Array.isArray(raw.slots)
      ? Array.from(
          new Set<string>(
            raw.slots.filter(
              (s: unknown): s is string =>
                typeof s === 'string' && PRESET_SLOTS.includes(s) && (s !== 'aoMap' || aoOk),
            ),
          ),
        )
      : PRESET_SLOTS.filter((s) => (s === 'normalMap' ? normalStrength > 0 : s === 'aoMap' ? aoOk : true));
    if (!slots.length) return null;
    const mkTail =
      isWood && (grain !== 'cathedral' || waviness !== 0.45)
        ? `|g=${grain}|w=${waviness}`
        : isTile && (groutWidth !== defGw || bevel !== 0.5 || variation !== 0.5)
          ? `|gw=${groutWidth}|bv=${bevel}|vr=${variation}`
          : isFab && (weave !== 'plain' || variation !== 0.5)
            ? `|wv=${weave}|vr=${variation}`
            : kind === 21 && variation !== 0.5
              ? `|vr=${variation}`
              : '';
    return {
      preset,
      kind,
      hasAo,
      memoKey:
        [preset, size, scale, c1[0], c2[0], roughness, normalStrength, seed, buttJoints, boardAspect].join('|') +
        mkTail,
      size,
      scale,
      color: c1[0],
      color2: c2[0],
      colorRgb: c1[2],
      color2Rgb: c2[2],
      roughness,
      normalStrength,
      seed,
      buttJoints,
      boardAspect,
      grain,
      waviness,
      groutWidth,
      bevel,
      variation,
      weave,
      aoStrength: pCl(nums[7]!, 0, 1),
      includeAo,
      slots,
      deferred: true,
      baseTint: rTint as [number, number, number],
      baseRoughness: pCl(nums[9]!, 0, 1),
      baseMetalness: pCl(nums[10]!, 0, 1),
      normalScale: Math.max(0, nums[8]!),
      repeat: [pCl(rRep[0], 1e-3, 1e4), pCl(rRep[1], 1e-3, 1e4)] as [number, number],
      offset: rOff as [number, number],
      rotation: nums[11]!,
    };
  };
  // Per-root GPU DataTexture cache (clean viewer-scoped disposal + shared buffers + 128 MiB cap).
  // tslint:disable-next-line:no-any
  const rootProcCache = new WeakMap<object, {entries: Map<string, any>; bytes: number}>();
  const synthRec = (r: NonNullable<ReturnType<typeof parseDeferredRecipe>>) =>
    presetPixels(
      r.kind,
      r.size,
      r.scale,
      r.seed,
      r.colorRgb,
      r.color2Rgb,
      r.roughness,
      r.normalStrength,
      r.buttJoints,
      r.boardAspect,
      r.grain === 'straight' ? 1 : 0,
      r.waviness,
      r.groutWidth,
      r.bevel,
      r.variation,
      r.weave === 'twill' ? 1 : r.weave === 'linen' ? 2 : 0,
    );
  // tslint:disable-next-line:no-any
  const matMissingSlot = (mat: any, r: NonNullable<ReturnType<typeof parseDeferredRecipe>>, s: string): boolean => {
    if (mat.isShaderMaterial || mat.isRawShaderMaterial) return false;
    if (s === 'map') return !mat.map;
    if (mat.isMeshBasicMaterial) return false;
    if (s === 'normalMap') return !mat.normalMap;
    if (s === 'roughnessMap') return !mat.roughnessMap;
    if (s === 'metalnessMap') return !mat.metalnessMap;
    if (s === 'aoMap') return r.hasAo && r.includeAo && !mat.aoMap;
    return false;
  };
  const createProceduralMaterialHost = (): ProceduralMaterialHost => ({
    parseRecipe: parseDeferredRecipe,
    synthesize(raw: unknown) {
      const r = parseDeferredRecipe(raw && typeof raw === 'object' && !Array.isArray(raw) ? {...raw, deferred: true} : null);
      if (!r) return null;
      const [albedo, normal, orm] = synthRec(r);
      return {size: r.size, albedo, normal, orm, hasAo: r.hasAo};
    },
    // tslint:disable-next-line:no-any
    hydrateMaterials(root: any, gltf: any, three: any, opts?: any): Promise<number> {
      const signal = opts?.signal;
      if (signal?.aborted || typeof three?.DataTexture !== 'function') return Promise.resolve(0);
      type PR = NonNullable<ReturnType<typeof parseDeferredRecipe>>;
      // tslint:disable-next-line:no-any
      const seen = new Set<any>();
      // tslint:disable-next-line:no-any
      const grouped = new Map<string, {rec: PR; items: Array<{mat: any; rec: PR}>}>();
      const gltfMats = Array.isArray(gltf?.materials) ? gltf.materials : null;
      const state =
        (root && typeof root === 'object' && rootProcCache.get(root)) ||
        {entries: new Map(), bytes: 0};
      if (root && typeof root === 'object' && !rootProcCache.has(root)) {
        rootProcCache.set(root, state);
      }
      const cache = state.entries;
      let newUnique = 0;
      let pendingBytes = 0;
      // tslint:disable-next-line:no-any
      const addMat = (mat: any, gi?: number) => {
        if (!mat || typeof mat !== 'object' || seen.has(mat) || mat.userData?.__tlProceduralHydrated) return;
        seen.add(mat);
        const rec = parseDeferredRecipe(
          mat.userData?.xr?.material ?? (gi !== undefined ? gltfMats?.[gi]?.extras?.xr?.material : undefined),
        );
        if (!rec || !rec.slots.some((s) => matMissingSlot(mat, rec, s))) return;
        let g = grouped.get(rec.memoKey);
        if (!g) {
          if (!cache.has(rec.memoKey)) {
            const needBytes = rec.size * rec.size * 12;
            if (
              cache.size + newUnique >= MAX_DEFERRED_RECIPES ||
              state.bytes + pendingBytes + needBytes > MAX_DEFERRED_SYNTH_BYTES
            ) {
              return;
            }
            newUnique++;
            pendingBytes += needBytes;
          }
          grouped.set(rec.memoKey, (g = {rec, items: []}));
        }
        g.items.push({mat, rec});
      };
      if (Array.isArray(opts?.materials)) opts.materials.forEach(addMat);
      // tslint:disable-next-line:no-any
      root?.traverse?.((o: any) => {
        const m = o?.material;
        if (Array.isArray(m)) m.forEach((x) => addMat(x));
        else if (m) addMat(m);
      });
      if (!grouped.size) return Promise.resolve(0);
      const rawAniso = finNum(opts?.maxAnisotropy, 8);
      const maxAniso = rawAniso > 0 ? Math.round(pCl(rawAniso, 1, 16)) : 8;
      const regDisp = typeof opts?.registerDisposable === 'function' ? opts.registerDisposable : null;
      const linCs = three.LinearSRGBColorSpace ?? 'srgb-linear';
      const roles = ['albedo', 'normal', 'orm'] as const;
      const mkTex = (bytes: Uint8Array, size: number, ri: number, preset: string) => {
        const t = new three.DataTexture(bytes, size, size, three.RGBAFormat ?? 1023, three.UnsignedByteType ?? 1009);
        t.wrapS = t.wrapT = three.RepeatWrapping ?? 1000;
        t.magFilter = three.LinearFilter ?? 1006;
        t.minFilter = three.LinearMipmapLinearFilter ?? 1008;
        t.generateMipmaps = true;
        t.flipY = false;
        t.colorSpace = ri === 0 ? (three.SRGBColorSpace ?? 'srgb') : (three.NoColorSpace ?? '');
        t.anisotropy = maxAniso;
        t.name = `${preset}_${roles[ri]}`;
        t.needsUpdate = true;
        regDisp?.(t);
        return t;
      };
      // tslint:disable-next-line:no-any
      const roleTex = (e: any, r: PR, ri: 0 | 1 | 2, xk: string) => {
        const base = e.base[ri] || (e.base[ri] = mkTex(e.maps[ri], r.size, ri, r.preset));
        if (!xk) return base;
        let b = e.xf.get(xk);
        if (!b) e.xf.set(xk, (b = []));
        if (!b[ri]) {
          const hasClone = typeof base.clone === 'function';
          const c = hasClone ? base.clone() : mkTex(e.maps[ri], r.size, ri, r.preset);
          if (hasClone) regDisp?.(c);
          c.repeat?.set?.(r.repeat[0], r.repeat[1]);
          c.offset?.set?.(r.offset[0], r.offset[1]);
          c.rotation = r.rotation;
          // Match glTF KHR_texture_transform order T * R * S (GLTFLoader.extendTexture).
          if (r.rotation !== 0 && typeof c.matrix?.set === 'function') {
            const cs = Math.cos(r.rotation);
            const sn = Math.sin(r.rotation);
            c.matrix.set(
              r.repeat[0] * cs, r.repeat[1] * sn, r.offset[0],
              -r.repeat[0] * sn, r.repeat[1] * cs, r.offset[1],
              0, 0, 1,
            );
            c.matrixAutoUpdate = false;
          }
          c.needsUpdate = true;
          b[ri] = c;
        }
        return b[ri];
      };
      // tslint:disable-next-line:no-any
      const applyMat = (mat: any, r: PR, e: any): boolean => {
        if (mat.isShaderMaterial || mat.isRawShaderMaterial) return false;
        const xk =
          r.repeat[0] !== 1 || r.repeat[1] !== 1 || r.offset[0] || r.offset[1] || r.rotation
            ? `${r.repeat},${r.offset},${r.rotation}`
            : '';
        let filled = 0;
        for (const s of r.slots) {
          if (!matMissingSlot(mat, r, s)) continue;
          if (s === 'map') {
            mat.map = roleTex(e, r, 0, xk);
            mat.color?.setRGB
              ? mat.color.setRGB(r.baseTint[0], r.baseTint[1], r.baseTint[2], linCs)
              : mat.color && ([mat.color.r, mat.color.g, mat.color.b] = r.baseTint);
            filled++;
          } else if (s === 'normalMap') {
            mat.normalMap = roleTex(e, r, 1, xk);
            mat.normalScale?.set
              ? mat.normalScale.set(r.normalScale, r.normalScale)
              : mat.normalScale && (mat.normalScale.x = mat.normalScale.y = r.normalScale);
            filled++;
          } else if (s === 'roughnessMap') {
            mat.roughnessMap = roleTex(e, r, 2, xk);
            mat.roughness = r.baseRoughness;
            filled++;
          } else if (s === 'metalnessMap') {
            mat.metalnessMap = roleTex(e, r, 2, xk);
            mat.metalness = r.baseMetalness;
            filled++;
          } else if (s === 'aoMap') {
            mat.aoMap = roleTex(e, r, 2, xk);
            mat.aoMapIntensity = r.aoStrength;
            filled++;
          }
        }
        mat.userData = {
          ...(mat.userData && typeof mat.userData === 'object' ? mat.userData : {}),
          __tlProceduralHydrated: true,
        };
        if (filled > 0) mat.needsUpdate = true;
        return filled > 0;
      };
      const sync = opts?.sync === true;
      const maxBatchMs =
        typeof opts?.maxBatchMs === 'number' && Number.isFinite(opts.maxBatchMs) && opts.maxBatchMs >= 0
          ? opts.maxBatchMs
          : 12;
      const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
      const groups = Array.from(grouped.values());
      let gi = 0;
      let hydrated = 0;
      const step = () => {
        const t0 = now();
        let n = 0;
        while (gi < groups.length && !signal?.aborted) {
          const grp = groups[gi++];
          // Re-check before synthesizing in case a concurrent pass already hydrated all targets.
          const pending = grp.items.filter(
            (it) =>
              !it.mat.userData?.__tlProceduralHydrated &&
              it.rec.slots.some((s) => matMissingSlot(it.mat, it.rec, s)),
          );
          if (!pending.length) continue;
          let e = cache.get(grp.rec.memoKey);
          if (!e) {
            const needBytes = grp.rec.size * grp.rec.size * 12;
            if (cache.size >= MAX_DEFERRED_RECIPES || state.bytes + needBytes > MAX_DEFERRED_SYNTH_BYTES) {
              continue;
            }
            const maps = synthRec(grp.rec);
            if (signal?.aborted) break;
            state.bytes += needBytes;
            cache.set(grp.rec.memoKey, (e = {maps, base: [], xf: new Map()}));
          }
          for (const it of pending) {
            if (signal?.aborted) break;
            if (it.mat.userData?.__tlProceduralHydrated) continue;
            if (applyMat(it.mat, it.rec, e)) {
              n++;
              hydrated++;
            }
          }
          if (!sync && gi < groups.length && now() - t0 >= maxBatchMs) break;
        }
        if (n > 0 && !signal?.aborted) opts?.onBatch?.();
      };
      try {
        step();
      } catch {
        return Promise.resolve(hydrated);
      }
      if (sync || gi >= groups.length || signal?.aborted) return Promise.resolve(hydrated);
      return (async () => {
        try {
          while (gi < groups.length && !signal?.aborted) {
            await new Promise<void>((res) =>
              typeof setTimeout === 'function' ? setTimeout(res, 0) : Promise.resolve().then(res),
            );
            if (!signal?.aborted) step();
          }
        } catch {}
        return hydrated;
      })();
    },
  });
  if (reg && typeof reg === 'object' && !reg.proceduralMaterialHost) {
    reg.proceduralMaterialHost = createProceduralMaterialHost();
  }

  if (!threeNs || !threeNs.Vector3 || !threeNs.BufferGeometry) return null;

  const Vector3 = threeNs.Vector3;
  const Matrix4 = threeNs.Matrix4;
  const BufferGeometry = threeNs.BufferGeometry;

  // tslint:disable-next-line:no-any Dynamic Vector3 instance from threeNs.
  type Vec3Like = any;

  if (typeof Vector3.prototype.distanceToSquared !== 'function') {
    Vector3.prototype.distanceToSquared = function (v: Vec3Like): number {
      const dx = this.x - Number(v?.x ?? 0);
      const dy = this.y - Number(v?.y ?? 0);
      const dz = this.z - Number(v?.z ?? 0);
      return dx * dx + dy * dy + dz * dz;
    };
  }
  if (typeof Vector3.prototype.addScalar !== 'function') {
    Vector3.prototype.addScalar = function (s: number): Vec3Like {
      const d = Number(s) || 0;
      return this.set(this.x + d, this.y + d, this.z + d);
    };
  }
  if (typeof Vector3.prototype.applyQuaternion !== 'function') {
    // tslint:disable-next-line:no-any Dynamic Quaternion instance.
    Vector3.prototype.applyQuaternion = function (q: any): Vec3Like {
      const x = this.x;
      const y = this.y;
      const z = this.z;
      const qx = Number(q?.x) || 0;
      const qy = Number(q?.y) || 0;
      const qz = Number(q?.z) || 0;
      const qw = q?.w === undefined ? 1 : Number(q.w) || 0;
      const tx = 2 * (qy * z - qz * y);
      const ty = 2 * (qz * x - qx * z);
      const tz = 2 * (qx * y - qy * x);
      return this.set(
        x + qw * tx + (qy * tz - qz * ty),
        y + qw * ty + (qz * tx - qx * tz),
        z + qw * tz + (qx * ty - qy * tx),
      );
    };
  }
  if (typeof Vector3.prototype.min !== 'function') {
    Vector3.prototype.min = function (v: Vec3Like): Vec3Like {
      return this.set(
        Math.min(this.x, v.x),
        Math.min(this.y, v.y),
        Math.min(this.z, v.z),
      );
    };
  }
  if (typeof Vector3.prototype.max !== 'function') {
    Vector3.prototype.max = function (v: Vec3Like): Vec3Like {
      return this.set(
        Math.max(this.x, v.x),
        Math.max(this.y, v.y),
        Math.max(this.z, v.z),
      );
    };
  }
  if (typeof Vector3.prototype.clamp !== 'function') {
    Vector3.prototype.clamp = function (
      minVal: Vec3Like,
      maxVal: Vec3Like,
    ): Vec3Like {
      return this.set(
        Math.max(minVal.x, Math.min(maxVal.x, this.x)),
        Math.max(minVal.y, Math.min(maxVal.y, this.y)),
        Math.max(minVal.z, Math.min(maxVal.z, this.z)),
      );
    };
  }
  if (typeof Vector3.prototype.clampScalar !== 'function') {
    Vector3.prototype.clampScalar = function (
      minVal: number,
      maxVal: number,
    ): Vec3Like {
      return this.set(
        Math.max(minVal, Math.min(maxVal, this.x)),
        Math.max(minVal, Math.min(maxVal, this.y)),
        Math.max(minVal, Math.min(maxVal, this.z)),
      );
    };
  }
  if (typeof Vector3.prototype.negate !== 'function') {
    Vector3.prototype.negate = function (): Vec3Like {
      return this.multiplyScalar(-1);
    };
  }
  if (typeof Vector3.prototype.equals !== 'function') {
    Vector3.prototype.equals = function (v: Vec3Like): boolean {
      return Boolean(v) && v.x === this.x && v.y === this.y && v.z === this.z;
    };
  }

  if (Matrix4 && typeof Matrix4.prototype.getMaxScaleOnAxis !== 'function') {
    Matrix4.prototype.getMaxScaleOnAxis = function (): number {
      const e = this.elements;
      return Math.sqrt(
        Math.max(
          e[0] * e[0] + e[1] * e[1] + e[2] * e[2],
          e[4] * e[4] + e[5] * e[5] + e[6] * e[6],
          e[8] * e[8] + e[9] * e[9] + e[10] * e[10],
        ),
      );
    };
  }

  // Ensure `THREE.MathUtils.seededRandom` (Mulberry32) is available even when
  // `installProceduralExtension` is attached onto an external/host `THREE`.
  if (threeNs.MathUtils && typeof threeNs.MathUtils === 'object') {
    let fallbackSeed = 1234567;
    try {
      if (typeof threeNs.MathUtils.seededRandom !== 'function') {
        threeNs.MathUtils.seededRandom = (s?: number): number => {
          if (s !== undefined) {
            fallbackSeed = Number.isFinite(s) ? s | 0 : 0;
          }
          let t = (fallbackSeed = (fallbackSeed + 0x6d2b79f5) | 0);
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }
      if (typeof threeNs.MathUtils.randInt !== 'function') {
        threeNs.MathUtils.randInt = (low: number, high: number): number =>
          low + Math.floor(Math.random() * (high - low + 1));
      }
      if (typeof threeNs.MathUtils.randFloatSpread !== 'function') {
        threeNs.MathUtils.randFloatSpread = (range: number): number =>
          range * (0.5 - Math.random());
      }
    } catch {}
  }

  class Box3 {
    declare readonly isBox3: boolean;
    declare min: Vec3Like;
    declare max: Vec3Like;

    constructor(min?: Vec3Like, max?: Vec3Like) {
      this.isBox3 = true;
      this.min =
        min != null
          ? new Vector3(min.x, min.y, min.z)
          : new Vector3(Infinity, Infinity, Infinity);
      this.max =
        max != null
          ? new Vector3(max.x, max.y, max.z)
          : new Vector3(-Infinity, -Infinity, -Infinity);
    }

    set(min: Vec3Like, max: Vec3Like): this {
      this.min.copy(min);
      this.max.copy(max);
      return this;
    }

    makeEmpty(): this {
      this.min.set(Infinity, Infinity, Infinity);
      this.max.set(-Infinity, -Infinity, -Infinity);
      return this;
    }

    isEmpty(): boolean {
      return (
        this.max.x < this.min.x ||
        this.max.y < this.min.y ||
        this.max.z < this.min.z
      );
    }

    clone(): Box3 {
      return new Box3(this.min, this.max);
    }

    copy(box: {min: Vec3Like; max: Vec3Like}): this {
      if (!box) return this;
      this.min.copy(box.min);
      this.max.copy(box.max);
      return this;
    }

    expandByPoint(p: {x: number; y: number; z?: number}): this {
      if (!p) return this;
      const x = Number(p.x);
      const y = Number(p.y);
      const z = p.z === undefined ? 0 : Number(p.z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        return this;
      }
      if (x < this.min.x) this.min.x = x;
      if (y < this.min.y) this.min.y = y;
      if (z < this.min.z) this.min.z = z;
      if (x > this.max.x) this.max.x = x;
      if (y > this.max.y) this.max.y = y;
      if (z > this.max.z) this.max.z = z;
      return this;
    }

    expandByVector(v: Vec3Like): this {
      if (this.isEmpty() || !v) return this;
      const vx = Number(v.x);
      const vy = Number(v.y);
      const vz = Number(v.z);
      if (
        !Number.isFinite(vx) ||
        !Number.isFinite(vy) ||
        !Number.isFinite(vz)
      ) {
        return this;
      }
      this.min.set(this.min.x - vx, this.min.y - vy, this.min.z - vz);
      this.max.set(this.max.x + vx, this.max.y + vy, this.max.z + vz);
      if (this.isEmpty()) this.makeEmpty();
      return this;
    }

    expandByScalar(s: number): this {
      const d = Number(s);
      if (this.isEmpty() || !Number.isFinite(d)) return this;
      this.min.set(this.min.x - d, this.min.y - d, this.min.z - d);
      this.max.set(this.max.x + d, this.max.y + d, this.max.z + d);
      if (this.isEmpty()) this.makeEmpty();
      return this;
    }

    setFromArray(array: ArrayLike<number>): this {
      this.makeEmpty();
      if (!array) return this;
      for (let i = 0, n = array.length - 2; i < n; i += 3) {
        this.expandByPoint({x: array[i], y: array[i + 1], z: array[i + 2]});
      }
      return this;
    }

    // tslint:disable-next-line:no-any Dynamic BufferAttribute instance.
    setFromBufferAttribute(attr: any): this {
      this.makeEmpty();
      if (!attr || typeof attr.count !== 'number') return this;
      for (let i = 0; i < attr.count; i++) {
        this.expandByPoint({
          x: attr.getX(i),
          y: attr.getY(i),
          z: attr.getZ(i),
        });
      }
      return this;
    }

    setFromPoints(pts: Array<{x: number; y: number; z?: number}>): this {
      this.makeEmpty();
      if (Array.isArray(pts)) {
        for (const p of pts) this.expandByPoint(p);
      }
      return this;
    }

    setFromCenterAndSize(center: Vec3Like, size: Vec3Like): this {
      if (!center || !size) return this;
      const hx = Math.abs(Number(size.x) || 0) * 0.5;
      const hy = Math.abs(Number(size.y) || 0) * 0.5;
      const hz = Math.abs(Number(size.z) || 0) * 0.5;
      const cx = Number(center.x) || 0;
      const cy = Number(center.y) || 0;
      const cz = Number(center.z) || 0;
      this.min.set(cx - hx, cy - hy, cz - hz);
      this.max.set(cx + hx, cy + hy, cz + hz);
      return this;
    }

    // tslint:disable-next-line:no-any Dynamic Object3D instance.
    setFromObject(object: any, precise?: boolean): this {
      return this.makeEmpty().expandByObject(object, Boolean(precise));
    }

    // tslint:disable-next-line:no-any Dynamic Object3D instance.
    expandByObject(objectIn: any, preciseIn?: boolean): this {
      expandBox3ByObject(this, objectIn, Boolean(preciseIn));
      return this;
    }

    getCenter(target: Vec3Like = new Vector3()): Vec3Like {
      return this.isEmpty()
        ? target.set(0, 0, 0)
        : target.addVectors(this.min, this.max).multiplyScalar(0.5);
    }

    getSize(target: Vec3Like = new Vector3()): Vec3Like {
      return this.isEmpty()
        ? target.set(0, 0, 0)
        : target.subVectors(this.max, this.min);
    }

    getParameter(point: Vec3Like, target: Vec3Like = new Vector3()): Vec3Like {
      const dx = this.max.x - this.min.x;
      const dy = this.max.y - this.min.y;
      const dz = this.max.z - this.min.z;
      return target.set(
        dx !== 0 ? (point.x - this.min.x) / dx : 0,
        dy !== 0 ? (point.y - this.min.y) / dy : 0,
        dz !== 0 ? (point.z - this.min.z) / dz : 0,
      );
    }

    containsPoint(p: Vec3Like): boolean {
      return (
        Boolean(p) &&
        !this.isEmpty() &&
        p.x >= this.min.x &&
        p.x <= this.max.x &&
        p.y >= this.min.y &&
        p.y <= this.max.y &&
        p.z >= this.min.z &&
        p.z <= this.max.z
      );
    }

    containsBox(box: Box3): boolean {
      return (
        Boolean(box) &&
        this.min.x <= box.min.x &&
        box.max.x <= this.max.x &&
        this.min.y <= box.min.y &&
        box.max.y <= this.max.y &&
        this.min.z <= box.min.z &&
        box.max.z <= this.max.z
      );
    }

    intersectsBox(box: Box3): boolean {
      return (
        Boolean(box) &&
        box.max.x >= this.min.x &&
        box.min.x <= this.max.x &&
        box.max.y >= this.min.y &&
        box.min.y <= this.max.y &&
        box.max.z >= this.min.z &&
        box.min.z <= this.max.z
      );
    }

    intersectsSphere(sphere: Sphere): boolean {
      if (!sphere || this.isEmpty() || sphere.isEmpty()) return false;
      const p = this.clampPoint(sphere.center, new Vector3());
      return (
        p.distanceToSquared(sphere.center) <= sphere.radius * sphere.radius
      );
    }

    intersectsPlane(plane: {normal: Vec3Like; constant: number}): boolean {
      if (!plane?.normal || this.isEmpty()) return false;
      const nx = plane.normal.x;
      const ny = plane.normal.y;
      const nz = plane.normal.z;
      const c = Number(plane.constant) || 0;
      const minD =
        (nx > 0 ? nx * this.min.x : nx * this.max.x) +
        (ny > 0 ? ny * this.min.y : ny * this.max.y) +
        (nz > 0 ? nz * this.min.z : nz * this.max.z);
      const maxD =
        (nx > 0 ? nx * this.max.x : nx * this.min.x) +
        (ny > 0 ? ny * this.max.y : ny * this.min.y) +
        (nz > 0 ? nz * this.max.z : nz * this.min.z);
      return minD <= -c && maxD >= -c;
    }

    clampPoint(point: Vec3Like, target: Vec3Like = new Vector3()): Vec3Like {
      if (this.isEmpty()) return target.copy(point);
      return target.copy(point).clamp(this.min, this.max);
    }

    distanceToPoint(point: Vec3Like): number {
      return this.isEmpty()
        ? Infinity
        : this.clampPoint(point, new Vector3()).distanceTo(point);
    }

    getBoundingSphere(target: Sphere = new Sphere()): Sphere {
      if (this.isEmpty()) return target.makeEmpty();
      this.getCenter(target.center);
      target.radius = this.getSize(new Vector3()).length() * 0.5;
      return target;
    }

    intersect(box: Box3): this {
      if (!box) return this;
      this.min.max(box.min);
      this.max.min(box.max);
      if (this.isEmpty()) this.makeEmpty();
      return this;
    }

    union(box: Box3): this {
      if (!box || box.isEmpty()) return this;
      if (this.isEmpty()) return this.copy(box);
      this.min.min(box.min);
      this.max.max(box.max);
      return this;
    }

    // tslint:disable-next-line:no-any Dynamic Matrix4 instance.
    applyMatrix4(matrix: any): this {
      if (this.isEmpty() || !matrix) return this;
      const x0 = this.min.x;
      const y0 = this.min.y;
      const z0 = this.min.z;
      const x1 = this.max.x;
      const y1 = this.max.y;
      const z1 = this.max.z;
      const p = new Vector3();
      this.makeEmpty();
      for (let i = 0; i < 8; i++) {
        p.set(i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0).applyMatrix4(
          matrix,
        );
        this.expandByPoint(p);
      }
      return this;
    }

    translate(offset: Vec3Like): this {
      if (this.isEmpty() || !offset) return this;
      this.min.add(offset);
      this.max.add(offset);
      return this;
    }

    equals(box: Box3): boolean {
      return (
        Boolean(box) && box.min.equals(this.min) && box.max.equals(this.max)
      );
    }
  }

  // tslint:disable-next-line:no-any Dynamic Object3D instance.
  function expandBox3ByObject(
    targetBox: Box3,
    object: any,
    precise: boolean,
  ): void {
    if (!object) return;
    object.updateMatrixWorld?.(true);
    const v = new Vector3();
    const scratchBox = new Box3();
    const instMat = new Matrix4();
    const worldMat = new Matrix4();
    const seen = new Set<unknown>();
    // tslint:disable-next-line:no-any Per-geometry local AABB cache.
    const localBoxes = new Map<any, Box3>();

    // tslint:disable-next-line:no-any Dynamic BufferGeometry / Matrix4.
    const expandGeo = (geo: any, m: any) => {
      const pos = geo?.attributes?.position;
      if (!pos || !(pos.count > 0)) return;
      if (precise) {
        for (let i = 0; i < pos.count; i++) {
          v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m);
          targetBox.expandByPoint(v);
        }
      } else {
        let localBox = localBoxes.get(geo);
        if (!localBox) {
          localBox = new Box3().setFromBufferAttribute(pos);
          localBoxes.set(geo, localBox);
        }
        if (!localBox.isEmpty()) {
          targetBox.union(scratchBox.copy(localBox).applyMatrix4(m));
        }
      }
    };

    // tslint:disable-next-line:no-any Dynamic Object3D hierarchy.
    const visit = (node: any) => {
      if (!node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      reg?.materializeDeclarativeGeometry?.(node);
      if (node.isBoxHelper && node !== object) return;
      if (node.isSprite || node.isBox3Helper) node._bakeAuthorGeometry?.();
      const geo = node._sourceGeo || node.geometry;
      if (geo && geo.attributes?.position && node.matrixWorld) {
        if (node.isInstancedMesh && typeof node.getMatrixAt === 'function') {
          const cap = Math.floor(
            (node.instanceMatrix?.array?.length ?? 0) / 16,
          );
          const n = Math.min(
            Math.max(0, Math.floor(Number(node.count) || 0)),
            cap,
          );
          for (let i = 0; i < n; i++) {
            node.getMatrixAt(i, instMat);
            worldMat.multiplyMatrices(node.matrixWorld, instMat);
            expandGeo(geo, worldMat);
          }
        } else {
          expandGeo(geo, node.matrixWorld);
        }
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) visit(ch);
      }
    };

    visit(object);
  }

  class Sphere {
    declare readonly isSphere: boolean;
    declare center: Vec3Like;
    declare radius: number;

    constructor(center?: Vec3Like, radius = -1) {
      this.isSphere = true;
      this.center =
        center != null
          ? new Vector3(center.x, center.y, center.z)
          : new Vector3();
      const r = Number(radius);
      this.radius = Number.isFinite(r) ? r : -1;
    }

    set(center: Vec3Like, radius: number): this {
      if (center) this.center.copy(center);
      const r = Number(radius);
      this.radius = Number.isFinite(r) ? r : -1;
      return this;
    }

    setFromPoints(
      points: Array<{x: number; y: number; z?: number}>,
      optionalCenter?: Vec3Like,
    ): this {
      if (!Array.isArray(points) || points.length === 0) {
        return this.makeEmpty();
      }
      if (optionalCenter) {
        this.center.copy(optionalCenter);
      } else {
        const box = new Box3().setFromPoints(points);
        if (box.isEmpty()) return this.makeEmpty();
        box.getCenter(this.center);
      }
      let maxR2 = 0;
      let anyFinite = false;
      const v = new Vector3();
      for (const p of points) {
        const x = Number(p?.x);
        const y = Number(p?.y);
        const z = p?.z === undefined ? 0 : Number(p.z);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          anyFinite = true;
          maxR2 = Math.max(
            maxR2,
            this.center.distanceToSquared(v.set(x, y, z)),
          );
        }
      }
      if (!anyFinite) return this.makeEmpty();
      this.radius = Math.sqrt(maxR2);
      return this;
    }

    copy(sphere: Sphere): this {
      if (!sphere) return this;
      this.center.copy(sphere.center);
      this.radius = sphere.radius;
      return this;
    }

    clone(): Sphere {
      return new Sphere(this.center, this.radius);
    }

    isEmpty(): boolean {
      return !(this.radius >= 0) || !Number.isFinite(this.radius);
    }

    makeEmpty(): this {
      this.center.set(0, 0, 0);
      this.radius = -1;
      return this;
    }

    containsPoint(point: Vec3Like): boolean {
      return (
        Boolean(point) &&
        !this.isEmpty() &&
        point.distanceToSquared(this.center) <= this.radius * this.radius
      );
    }

    distanceToPoint(point: Vec3Like): number {
      return this.isEmpty()
        ? Infinity
        : point.distanceTo(this.center) - this.radius;
    }

    intersectsSphere(sphere: Sphere): boolean {
      if (!sphere || this.isEmpty() || sphere.isEmpty()) return false;
      const r = this.radius + sphere.radius;
      return sphere.center.distanceToSquared(this.center) <= r * r;
    }

    intersectsBox(box: Box3): boolean {
      return Boolean(box) && box.intersectsSphere(this);
    }

    intersectsPlane(plane: {normal: Vec3Like; constant: number}): boolean {
      if (!plane?.normal || this.isEmpty()) return false;
      const dist =
        plane.normal.dot(this.center) + (Number(plane.constant) || 0);
      return Math.abs(dist) <= this.radius;
    }

    clampPoint(point: Vec3Like, target: Vec3Like = new Vector3()): Vec3Like {
      target.copy(point);
      if (this.isEmpty()) return target;
      const d2 = this.center.distanceToSquared(point);
      if (d2 > this.radius * this.radius) {
        target
          .sub(this.center)
          .normalize()
          .multiplyScalar(this.radius)
          .add(this.center);
      }
      return target;
    }

    getBoundingBox(target: Box3 = new Box3()): Box3 {
      if (this.isEmpty()) return target.makeEmpty();
      target.set(this.center, this.center);
      target.expandByScalar(this.radius);
      return target;
    }

    // tslint:disable-next-line:no-any Dynamic Matrix4 instance.
    applyMatrix4(matrix: any): this {
      if (this.isEmpty() || !matrix) return this;
      const maxScale = matrix.getMaxScaleOnAxis();
      if (!Number.isFinite(maxScale)) return this.makeEmpty();
      this.center.applyMatrix4(matrix);
      this.radius *= maxScale;
      return this;
    }

    translate(offset: Vec3Like): this {
      if (!this.isEmpty() && offset) this.center.add(offset);
      return this;
    }

    expandByPoint(point: Vec3Like): this {
      if (
        !point ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y) ||
        !Number.isFinite(point.z)
      ) {
        return this;
      }
      if (this.isEmpty()) {
        this.center.copy(point);
        this.radius = 0;
        return this;
      }
      const d2 = this.center.distanceToSquared(point);
      if (d2 > this.radius * this.radius) {
        const d = Math.sqrt(d2);
        const r = (this.radius + d) * 0.5;
        this.center.addScaledVector(
          new Vector3().subVectors(point, this.center),
          (d - this.radius) / (2 * d),
        );
        this.radius = r;
      }
      return this;
    }

    union(sphere: Sphere): this {
      if (!sphere || sphere.isEmpty()) return this;
      if (this.isEmpty()) return this.copy(sphere);
      if (this.center.equals(sphere.center)) {
        this.radius = Math.max(this.radius, sphere.radius);
        return this;
      }
      const dir = new Vector3().subVectors(sphere.center, this.center);
      const d = dir.length();
      if (d + sphere.radius <= this.radius) return this;
      if (d + this.radius <= sphere.radius) return this.copy(sphere);
      const r = (this.radius + d + sphere.radius) * 0.5;
      this.center.addScaledVector(dir, (r - this.radius) / d);
      this.radius = r;
      return this;
    }

    equals(sphere: Sphere): boolean {
      return (
        Boolean(sphere) &&
        sphere.center.equals(this.center) &&
        sphere.radius === this.radius
      );
    }
  }

  BufferGeometry.prototype.computeBoundingSphere = function (): Sphere {
    if (!this.boundingSphere || !this.boundingSphere.isSphere) {
      this.boundingSphere = new Sphere();
    }
    const pos = this.attributes?.position;
    if (!pos || !(pos.count > 0)) {
      return this.boundingSphere.makeEmpty();
    }
    const localBox = new Box3().setFromBufferAttribute(pos);
    if (localBox.isEmpty()) {
      return this.boundingSphere.makeEmpty();
    }
    const center = localBox.getCenter(this.boundingSphere.center);
    let maxR2 = 0;
    const v = new Vector3();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        maxR2 = Math.max(maxR2, center.distanceToSquared(v.set(x, y, z)));
      }
    }
    this.boundingSphere.radius = Math.sqrt(maxR2);
    return this.boundingSphere;
  };

  BufferGeometry.prototype.computeBoundingBox = function (): Box3 {
    if (!this.boundingBox || !this.boundingBox.isBox3) {
      this.boundingBox = new Box3();
    }
    const pos = this.attributes?.position;
    if (pos && pos.count > 0) {
      this.boundingBox.setFromBufferAttribute(pos);
    } else {
      this.boundingBox.makeEmpty();
    }
    if (this.boundingSphere) {
      this.computeBoundingSphere();
    }
    return this.boundingBox;
  };

  // =========================================================================
  // Virtual 2D <canvas> + CanvasRenderingContext2D + THREE.CanvasTexture
  // =========================================================================

  const B64_CHARS =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const MAX_BACKING_DIM = 512;
  const MAX_TEXTURE_DIM = 2048;
  const MAX_PATH_POINTS = 16384;
  const MAX_STATE_STACK = 256;

  // Compact 95-glyph (ASCII 32..126) 5x7 font bitmap (5 column bytes per glyph,
  // bit 0 = top row 0 .. bit 6 = bottom row 6).
  const FONT_5X7_B64 =
    'AAAAAAAAAF8AAAAHAAcAFH8UfxQkKn8qEiMTCGRiNklVIlAABQMAAAAcIkEAAEEiHAAUCD4IFAgIPggIAFAwAAAICAgICABgYAAAIBAIBAI+UUlFPgBCf0AAQmFRSUYhQUVLMRgUEn8QJ0VFRTk8SklJMAFxCQUDNklJSTYGSUkpHgA2NgAAAFY2AAAIFCJBABQUFBQUAEEiFAgCAVEJBjJJeUE+fhEREX5/SUlJNj5BQUEif0FBIhx/SUlJQX8JCQkBPkFJSXp/CAgIfwBBf0EAIEBBPwF/CBQiQX9AQEBAfwIMAn9/BAgQfz5BQUE+fwkJCQY+QVEhXn8JGSlGRklJSTEBAX8BAT9AQEA/HyBAIB8/QDhAP2MUCBRjBwhwCAdhUUlFQwB/QUEAAgQIECAAQUF/AAQCAQIEQEBAQEAAAQIEACBUVFR4f0hERDg4REREIDhEREh/OFRUVBgIfgkBAgxSUlI+fwgEBHgARH1AACBARD0AfxAoRAAAQX9AAHwEGAR4fAgEBHg4REREOHwUFBQICBQUGHx8CAQECEhUVFQgBD9EQCA8QEAgfBwgQCAcPEAwQDxEKBAoRAxQUFA8RGRUTEQACDZBAAAAfwAAAEE2CAAIBAgQCA==';

  const b64Lut = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i++) {
    b64Lut[B64_CHARS.charCodeAt(i)] = i;
  }
  const fontBytes = (() => {
    const out = new Uint8Array(475);
    let buf = 0;
    let bits = 0;
    let p = 0;
    for (let i = 0; i < FONT_5X7_B64.length && p < 475; i++) {
      const code = FONT_5X7_B64.charCodeAt(i);
      if (code === 61) break;
      const v = code < 128 ? b64Lut[code] : -1;
      if (v < 0) continue;
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[p++] = (buf >> bits) & 0xff;
      }
    }
    return out;
  })();

  const NAMED_COLORS: Record<string, number> = {};
  for (const pair of (
    'black:000000,white:ffffff,red:ff0000,lime:00ff00,green:008000,blue:0000ff,' +
    'yellow:ffff00,cyan:00ffff,aqua:00ffff,magenta:ff00ff,fuchsia:ff00ff,' +
    'silver:c0c0c0,gray:808080,grey:808080,darkgray:a9a9a9,darkgrey:a9a9a9,' +
    'dimgray:696969,dimgrey:696969,lightgray:d3d3d3,lightgrey:d3d3d3,' +
    'slategray:708090,slategrey:708090,darkslategray:2f4f4f,darkslategrey:2f4f4f,' +
    'maroon:800000,olive:808000,purple:800080,teal:008080,navy:000080,' +
    'orange:ffa500,orangered:ff4500,gold:ffd700,coral:ff7f50,salmon:fa8072,' +
    'tomato:ff6347,crimson:dc143c,pink:ffc0cb,hotpink:ff69b4,deeppink:ff1493,' +
    'indigo:4b0082,violet:ee82ee,plum:dda0dd,orchid:da70d6,brown:a52a2a,' +
    'saddlebrown:8b4513,sienna:a0522d,chocolate:d2691e,peru:cd853f,tan:d2b48c,' +
    'wheat:f5deb3,beige:f5f5dc,ivory:fffff0,linen:faf0e6,snow:fffafa,khaki:f0e68c,' +
    'skyblue:87ceeb,deepskyblue:00bfff,dodgerblue:1e90ff,royalblue:4169e1,' +
    'steelblue:4682b4,turquoise:40e0d0,aquamarine:7fffd4,chartreuse:7fff00,' +
    'forestgreen:228b22,seagreen:2e8b57'
  ).split(',')) {
    const [k, hex] = pair.split(':');
    NAMED_COLORS[k] = parseInt(hex, 16);
  }

  type RgbaTuple = [number, number, number, number];

  const clampByte = (v: number): number =>
    v > 0 ? (v < 255 ? (v + 0.5) | 0 : 255) : 0;

  const parseCssChannel = (tok: string): number => {
    const s = tok.trim();
    if (s.endsWith('%')) {
      return clampByte((parseFloat(s) * 255) / 100);
    }
    return clampByte(parseFloat(s));
  };

  const parseCssAlpha = (tok: string | undefined): number => {
    if (!tok) return 255;
    const s = tok.trim();
    if (!s) return 255;
    const v = s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s);
    if (!Number.isFinite(v)) return 255;
    return clampByte(Math.max(0, Math.min(1, v)) * 255);
  };

  const parseCssColor = (
    input: unknown,
    fallback: RgbaTuple = [0, 0, 0, 255],
  ): RgbaTuple => {
    if (typeof input !== 'string') return fallback;
    const s = input.trim().toLowerCase();
    if (!s) return fallback;
    if (s === 'transparent') return [0, 0, 0, 0];
    if (s.charCodeAt(0) === 35) {
      const hex = s.slice(1);
      if (hex.length === 3 || hex.length === 4) {
        const r = parseInt(hex[0] + hex[0], 16);
        const g = parseInt(hex[1] + hex[1], 16);
        const b = parseInt(hex[2] + hex[2], 16);
        const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) : 255;
        if (Number.isFinite(r + g + b + a)) return [r, g, b, a];
      } else if (hex.length === 6 || hex.length === 8) {
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) : 255;
        if (Number.isFinite(r + g + b + a)) return [r, g, b, a];
      }
      return fallback;
    }
    const named = NAMED_COLORS[s];
    if (named !== undefined) {
      return [(named >> 16) & 255, (named >> 8) & 255, named & 255, 255];
    }
    const m = /^(rgba?|hsla?)\(([^)]+)\)$/.exec(s);
    if (!m) return fallback;
    const fn = m[1];
    const parts = m[2]
      .replace(/\//g, ' ')
      .split(/[\s,]+/)
      .filter(Boolean);
    if (parts.length < 3) return fallback;
    if (fn.startsWith('rgb')) {
      return [
        parseCssChannel(parts[0]),
        parseCssChannel(parts[1]),
        parseCssChannel(parts[2]),
        parseCssAlpha(parts[3]),
      ];
    }
    // hsl / hsla
    let hRaw = parseFloat(parts[0]);
    if (!Number.isFinite(hRaw)) return fallback;
    if (parts[0].endsWith('turn')) hRaw *= 360;
    else if (parts[0].endsWith('rad')) hRaw = (hRaw * 180) / Math.PI;
    const h = (((hRaw % 360) + 360) % 360) / 360;
    const sat = Math.max(0, Math.min(1, (parseFloat(parts[1]) || 0) / 100));
    const lig = Math.max(0, Math.min(1, (parseFloat(parts[2]) || 0) / 100));
    const a = parseCssAlpha(parts[3]);
    if (sat === 0) {
      const gray = clampByte(lig * 255);
      return [gray, gray, gray, a];
    }
    const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
    const p = 2 * lig - q;
    const hue2rgb = (tVal: number): number => {
      let t = tVal;
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [
      clampByte(hue2rgb(h + 1 / 3) * 255),
      clampByte(hue2rgb(h) * 255),
      clampByte(hue2rgb(h - 1 / 3) * 255),
      a,
    ];
  };

  /**
   * Encodes an RGBA8 buffer into a PNG data URI via the engine's shared encoder
   * (`png-encode.ts`, published on the registry by three-author). This
   * installer is serialized into sandbox workers, so it cannot import it.
   */
  const encodeRgbaToPngDataUri = (
    srcData: ArrayLike<number>,
    srcW: number,
    srcH: number,
    flipY: boolean,
    isLinearColorSpace: boolean,
    maxDim = MAX_BACKING_DIM,
  ): {uri: string; avgColor: RgbaTuple} => {
    const enc =
      (reg && reg.encodeRgbaPng) ||
      (typeof globalThis !== 'undefined'
        ? (globalThis as any).__THREE_LIVE_REGISTRY__?.encodeRgbaPng
        : undefined);
    return typeof enc === 'function'
      ? enc(srcData, srcW, srcH, flipY, isLinearColorSpace, maxDim)
      : {uri: '', avgColor: [1, 1, 1, 1]};
  };

  const packRgba = (r: number, g: number, b: number, a: number): number =>
    ((r & 255) | ((g & 255) << 8) | ((b & 255) << 16) | ((a & 255) << 24)) >>>
    0;

  const getGradLut = (g: VirtualCanvasGradient): Uint32Array => {
    if (g._lut) return g._lut;
    const lut = new Uint32Array(256);
    const stops = g.s;
    if (stops.length === 1) {
      const c = stops[0].c;
      lut.fill(packRgba(c[0], c[1], c[2], c[3]));
    } else if (stops.length > 1) {
      let si = 0;
      for (let i = 0; i < 256; i++) {
        const t = i / 255;
        if (t <= stops[0].o) {
          const c = stops[0].c;
          lut[i] = packRgba(c[0], c[1], c[2], c[3]);
        } else if (t >= stops[stops.length - 1].o) {
          const c = stops[stops.length - 1].c;
          lut[i] = packRgba(c[0], c[1], c[2], c[3]);
        } else {
          while (si < stops.length - 2 && t > stops[si + 1].o) si++;
          const s0 = stops[si];
          const s1 = stops[si + 1];
          const span = s1.o - s0.o;
          const u = span > 1e-9 ? (t - s0.o) / span : 0;
          lut[i] = packRgba(
            (s0.c[0] + (s1.c[0] - s0.c[0]) * u + 0.5) | 0,
            (s0.c[1] + (s1.c[1] - s0.c[1]) * u + 0.5) | 0,
            (s0.c[2] + (s1.c[2] - s0.c[2]) * u + 0.5) | 0,
            (s0.c[3] + (s1.c[3] - s0.c[3]) * u + 0.5) | 0,
          );
        }
      }
    }
    g._lut = lut;
    return lut;
  };

  const sampleGradientPacked = (
    g: VirtualCanvasGradient,
    x: number,
    y: number,
  ): number => {
    if (g.s.length === 0) return 0;
    const lut = getGradLut(g);
    let t = 0;
    if (!g.rad) {
      const dx = g.x1 - g.x0;
      const dy = g.y1 - g.y0;
      const len2 = dx * dx + dy * dy;
      if (len2 <= 1e-12) return lut[255];
      t = ((x - g.x0) * dx + (y - g.y0) * dy) / len2;
    } else {
      const dx = g.x1 - g.x0;
      const dy = g.y1 - g.y0;
      const dr = g.r1 - g.r0;
      const fx = x - g.x0;
      const fy = y - g.y0;
      const a = dx * dx + dy * dy - dr * dr;
      const b = -2 * (fx * dx + fy * dy + g.r0 * dr);
      const c = fx * fx + fy * fy - g.r0 * g.r0;
      if (Math.abs(a) < 1e-9) {
        t = Math.abs(b) > 1e-9 ? -c / b : 0;
      } else {
        const sd = Math.sqrt(Math.max(0, b * b - 4 * a * c));
        const t1 = (-b + sd) / (2 * a);
        const t2 = (-b - sd) / (2 * a);
        t =
          g.r0 + t1 * dr >= 0
            ? t1
            : g.r0 + t2 * dr >= 0
              ? t2
              : Math.max(t1, t2);
      }
    }
    const idx = t <= 0 ? 0 : t >= 1 ? 255 : (t * 255 + 0.5) | 0;
    return lut[idx];
  };

  class VirtualCanvasGradient {
    declare readonly _g: number;
    declare readonly rad: boolean;
    declare readonly x0: number;
    declare readonly y0: number;
    declare readonly r0: number;
    declare readonly x1: number;
    declare readonly y1: number;
    declare readonly r1: number;
    declare readonly s: Array<{o: number; c: RgbaTuple; i: number}>;
    declare _lut: Uint32Array | null;

    constructor(
      radial: boolean,
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) {
      this._g = 1;
      this.rad = radial;
      this.x0 = Number(x0) || 0;
      this.y0 = Number(y0) || 0;
      this.r0 = Math.max(0, Number(r0) || 0);
      this.x1 = Number(x1) || 0;
      this.y1 = Number(y1) || 0;
      this.r1 = Math.max(0, Number(r1) || 0);
      this.s = [];
      this._lut = null;
    }

    addColorStop(offset: number, color: string): void {
      const o = Math.max(0, Math.min(1, Number(offset) || 0));
      this.s.push({
        o,
        c: parseCssColor(color, [0, 0, 0, 255]),
        i: this.s.length,
      });
      this.s.sort((a, b) => a.o - b.o || a.i - b.i);
      this._lut = null;
    }
  }

  class VirtualCanvasPattern {
    declare readonly _g: number;
    declare readonly d: Uint8ClampedArray;
    declare readonly w: number;
    declare readonly h: number;
    declare readonly rx: boolean;
    declare readonly ry: boolean;

    constructor(
      data: Uint8ClampedArray,
      w: number,
      h: number,
      repetition: string,
    ) {
      this._g = 2;
      this.d = data;
      this.w = Math.max(1, w | 0);
      this.h = Math.max(1, h | 0);
      const rep = (repetition || 'repeat').toLowerCase();
      this.rx = rep === 'repeat' || rep === 'repeat-x';
      this.ry = rep === 'repeat' || rep === 'repeat-y';
    }
  }

  const samplePatternPacked = (
    p: VirtualCanvasPattern,
    x: number,
    y: number,
  ): number => {
    let ix = Math.floor(x);
    let iy = Math.floor(y);
    if (p.rx) ix = ((ix % p.w) + p.w) % p.w;
    else if (ix < 0 || ix >= p.w) return 0;
    if (p.ry) iy = ((iy % p.h) + p.h) % p.h;
    else if (iy < 0 || iy >= p.h) return 0;
    const o = (iy * p.w + ix) * 4;
    return packRgba(p.d[o], p.d[o + 1], p.d[o + 2], p.d[o + 3]);
  };

  type FillStrokeStyle = string | VirtualCanvasGradient | VirtualCanvasPattern;
  type StateTuple = [
    number[],
    FillStrokeStyle,
    FillStrokeStyle,
    number,
    string,
    number,
    string,
    string,
    number[],
    number,
    string,
    string,
    string,
    string,
    number,
    number,
    number,
    Uint8Array | null,
  ];

  interface SubPath {
    pts: Array<[number, number]>;
    closed: boolean;
  }

  const mapUnicodeAscii = (cp: number): number => {
    if (cp >= 32 && cp <= 126) return cp;
    if (cp === 0x00b0) return 39;
    if (cp === 0x2022 || cp === 0x00b7) return 42;
    if (cp === 0x2013 || cp === 0x2014 || cp === 0x2212) return 45;
    if (cp === 0x00d7) return 120;
    if (cp === 0x2018 || cp === 0x2019) return 39;
    if (cp === 0x201c || cp === 0x201d) return 34;
    return 63;
  };

  const glyphMaskCache: Array<Uint8Array | undefined> = new Array(190);

  const buildGlyphMask10x14 = (ascii: number, bold: boolean): Uint8Array => {
    const cacheIdx = (ascii - 32) * 2 + (bold ? 1 : 0);
    const cached = glyphMaskCache[cacheIdx];
    if (cached) return cached;
    const g5 = new Uint8Array(63);
    const off = (ascii - 32) * 5;
    for (let c = 0; c < 5; c++) {
      const col = fontBytes[off + c] ?? 0;
      for (let r = 0; r < 7; r++) {
        if ((col >> r) & 1) g5[(r + 1) * 7 + (c + 1)] = 1;
      }
    }
    const out = new Uint8Array(140);
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        const idx = (r + 1) * 7 + (c + 1);
        const p = g5[idx];
        const a = g5[idx - 7];
        const b = g5[idx + 1];
        const cc = g5[idx - 1];
        const d = g5[idx + 7];
        const oy = r * 2;
        const ox = c * 2;
        out[oy * 10 + ox] = cc === a && cc !== d && a !== b ? a : p;
        out[oy * 10 + ox + 1] = a === b && a !== cc && b !== d ? b : p;
        out[(oy + 1) * 10 + ox] = d === cc && d !== b && cc !== a ? cc : p;
        out[(oy + 1) * 10 + ox + 1] = b === d && b !== a && d !== cc ? d : p;
      }
    }
    if (bold) {
      for (let y = 0; y < 14; y++) {
        for (let x = 9; x >= 1; x--) {
          if (out[y * 10 + x - 1]) out[y * 10 + x] = 1;
        }
      }
    }
    glyphMaskCache[cacheIdx] = out;
    return out;
  };

  const parseFontSpec = (fontStr: string): {sizePx: number; bold: boolean} => {
    const s = String(fontStr || '10px sans-serif');
    const bold = /\b(bold|bolder|[6-9]00)\b/i.test(s);
    const m = /(\d+(?:\.\d+)?)\s*(px|pt|em|rem)\b/i.exec(s);
    if (!m) return {sizePx: 10, bold};
    let px = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === 'pt') px *= 4 / 3;
    else if (unit === 'em' || unit === 'rem') px *= 16;
    return {
      sizePx: Number.isFinite(px) && px > 0 ? Math.min(1024, px) : 10,
      bold,
    };
  };

  const resetCtx = (ctx: VirtualCanvasContext2D): void => {
    ctx.fillStyle = '#000000';
    ctx.strokeStyle = '#000000';
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = 1;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.lineDashOffset = 0;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'rgba(0, 0, 0, 0)';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx._m = [1, 0, 0, 1, 0, 0];
    ctx._dash = [];
    ctx._clip = null;
    ctx._stack = [];
    ctx._subs = [];
    ctx._cur = null;
    ctx._pts = 0;
  };

  const toBuf = (
    ctx: VirtualCanvasContext2D,
    x: number,
    y: number,
  ): [number, number] => {
    const m = ctx._m;
    return [
      (m[0] * x + m[2] * y + m[4]) * ctx.canvas._sx,
      (m[1] * x + m[3] * y + m[5]) * ctx.canvas._sy,
    ];
  };

  const invTransform = (
    ctx: VirtualCanvasContext2D,
  ): [number, number, number, number, number, number] => {
    const invSx = ctx.canvas._sx > 0 ? 1 / ctx.canvas._sx : 1;
    const invSy = ctx.canvas._sy > 0 ? 1 / ctx.canvas._sy : 1;
    const m = ctx._m;
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-12) return [0, 0, 0, 0, 0, 0];
    const invDet = 1 / det;
    return [
      m[3] * invSx * invDet,
      -m[2] * invSy * invDet,
      (-m[3] * m[4] + m[2] * m[5]) * invDet,
      -m[1] * invSx * invDet,
      m[0] * invSy * invDet,
      (m[1] * m[4] - m[0] * m[5]) * invDet,
    ];
  };

  const fromBuf = (
    ctx: VirtualCanvasContext2D,
    bx: number,
    by: number,
  ): [number, number] => {
    const [ixx, ixy, ix0, iyx, iyy, iy0] = invTransform(ctx);
    return [ixx * bx + ixy * by + ix0, iyx * bx + iyy * by + iy0];
  };

  const resolveOp = (ctx: VirtualCanvasContext2D): number => {
    const op = String(
      ctx.globalCompositeOperation || 'source-over',
    ).toLowerCase();
    if (op === 'source-over') return 0;
    if (op === 'copy') return 1;
    if (op === 'destination-out') return 2;
    if (op === 'lighter' || op === 'add') return 3;
    if (op === 'multiply') return 4;
    if (op === 'screen') return 5;
    return 0;
  };

  const pushPt = (
    ctx: VirtualCanvasContext2D,
    bx: number,
    by: number,
  ): void => {
    if (ctx._pts >= MAX_PATH_POINTS || !ctx._cur) return;
    ctx._cur.pts.push([bx, by]);
    ctx._pts++;
  };

  const makeShader = (
    ctx: VirtualCanvasContext2D,
    style: FillStrokeStyle,
  ): ((bx: number, by: number) => number) => {
    const rawGa = Number(ctx.globalAlpha);
    const ga = Number.isFinite(rawGa) ? Math.max(0, Math.min(1, rawGa)) : 1;
    const ga256 = Math.round(ga * 256);
    if (typeof style === 'string') {
      const c = parseCssColor(style, [0, 0, 0, 255]);
      const solid = packRgba(c[0], c[1], c[2], (c[3] * ga256 + 128) >> 8);
      return () => solid;
    }
    const tag = style ? (style as VirtualCanvasGradient)._g : 0;
    if (tag === 1 || tag === 2) {
      const [ixx, ixy, ix0, iyx, iyy, iy0] = invTransform(ctx);
      return (bx: number, by: number): number => {
        const ux = ixx * bx + ixy * by + ix0;
        const uy = iyx * bx + iyy * by + iy0;
        const p =
          tag === 1
            ? sampleGradientPacked(style as VirtualCanvasGradient, ux, uy)
            : samplePatternPacked(style as VirtualCanvasPattern, ux, uy);
        if (ga256 >= 256) return p;
        const a = (((p >>> 24) * ga256 + 128) >> 8) & 255;
        return ((p & 0x00ffffff) | (a << 24)) >>> 0;
      };
    }
    const def = packRgba(0, 0, 0, (255 * ga256 + 128) >> 8);
    return () => def;
  };

  const blendPx = (
    ctx: VirtualCanvasContext2D,
    op: number,
    px: number,
    py: number,
    rgba32: number,
  ): void => {
    const bw = ctx.canvas._bw;
    const bh = ctx.canvas._bh;
    if (px < 0 || px >= bw || py < 0 || py >= bh) return;
    const pIdx = py * bw + px;
    if (ctx._clip && !ctx._clip[pIdx]) return;
    const data = ctx.canvas._data;
    const o = pIdx * 4;
    const sr0 = rgba32 & 255;
    const sg0 = (rgba32 >>> 8) & 255;
    const sb0 = (rgba32 >>> 16) & 255;
    const sa = rgba32 >>> 24;
    if (op === 1) {
      data[o] = sr0;
      data[o + 1] = sg0;
      data[o + 2] = sb0;
      data[o + 3] = sa;
      return;
    }
    if (sa <= 0) return;
    if (sa >= 255 && op === 0) {
      data[o] = sr0;
      data[o + 1] = sg0;
      data[o + 2] = sb0;
      data[o + 3] = 255;
      return;
    }
    if (op === 2) {
      data[o + 3] = ((data[o + 3] * (255 - sa) + 127) / 255) | 0;
      if (data[o + 3] === 0) data[o] = data[o + 1] = data[o + 2] = 0;
      return;
    }
    if (op === 3) {
      data[o] = Math.min(255, data[o] + (((sr0 * sa + 127) / 255) | 0));
      data[o + 1] = Math.min(255, data[o + 1] + (((sg0 * sa + 127) / 255) | 0));
      data[o + 2] = Math.min(255, data[o + 2] + (((sb0 * sa + 127) / 255) | 0));
      data[o + 3] = Math.min(255, data[o + 3] + sa);
      return;
    }
    const da = data[o + 3];
    const sA = sa / 255;
    const dA = da / 255;
    const outA = sA + dA * (1 - sA);
    if (outA <= 1e-6) {
      data[o] = data[o + 1] = data[o + 2] = data[o + 3] = 0;
      return;
    }
    let sr = sr0;
    let sg = sg0;
    let sb = sb0;
    if (op === 4 && da > 0) {
      sr = (sr * data[o] + 127) / 255;
      sg = (sg * data[o + 1] + 127) / 255;
      sb = (sb * data[o + 2] + 127) / 255;
    } else if (op === 5 && da > 0) {
      sr = 255 - ((255 - sr) * (255 - data[o])) / 255;
      sg = 255 - ((255 - sg) * (255 - data[o + 1])) / 255;
      sb = 255 - ((255 - sb) * (255 - data[o + 2])) / 255;
    }
    data[o] = clampByte((sr * sA + data[o] * dA * (1 - sA)) / outA);
    data[o + 1] = clampByte((sg * sA + data[o + 1] * dA * (1 - sA)) / outA);
    data[o + 2] = clampByte((sb * sA + data[o + 2] * dA * (1 - sA)) / outA);
    data[o + 3] = clampByte(outA * 255);
  };

  const scanlineSubpaths = (
    ctx: VirtualCanvasContext2D,
    subs: SubPath[],
    fillRule: string,
    onPixel: (px: number, py: number) => void,
  ): void => {
    if (ctx.canvas.width <= 0 || ctx.canvas.height <= 0) return;
    const bw = ctx.canvas._bw;
    const bh = ctx.canvas._bh;
    const edges: Array<[number, number, number, number, number]> = [];
    let minY = bh;
    let maxY = -1;
    for (const sp of subs) {
      const pts = sp.pts;
      const n = pts.length;
      if (n < 2) continue;
      for (let i = 0; i < n; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[(i + 1) % n];
        if (y0 === y1) continue;
        const ey0 = Math.min(y0, y1);
        const ey1 = Math.max(y0, y1);
        edges.push([
          ey0,
          ey1,
          y1 > y0 ? x0 : x1,
          (y1 > y0 ? x1 - x0 : x0 - x1) / (ey1 - ey0),
          y1 > y0 ? 1 : -1,
        ]);
        if (ey0 < minY) minY = ey0;
        if (ey1 > maxY) maxY = ey1;
      }
    }
    if (edges.length === 0) return;
    const yStart = Math.max(0, Math.floor(minY));
    const yEnd = Math.min(bh - 1, Math.ceil(maxY));
    const isEvenOdd = fillRule === 'evenodd';
    const emitSpan = (py: number, x0: number, x1: number): void => {
      for (let px = x0; px <= x1; px++) onPixel(px, py);
    };
    const crossings: Array<[number, number]> = [];
    for (let py = yStart; py <= yEnd; py++) {
      const sy = py + 0.5;
      crossings.length = 0;
      for (let e = 0; e < edges.length; e++) {
        const ed = edges[e];
        if (ed[0] <= sy && ed[1] > sy) {
          crossings.push([ed[2] + (sy - ed[0]) * ed[3], ed[4]]);
        }
      }
      if (crossings.length < 2) continue;
      crossings.sort((a, b) => a[0] - b[0]);
      if (isEvenOdd) {
        for (let i = 0; i + 1 < crossings.length; i += 2) {
          emitSpan(
            py,
            Math.max(0, Math.ceil(crossings[i][0] - 0.5)),
            Math.min(bw - 1, Math.floor(crossings[i + 1][0] - 0.5)),
          );
        }
      } else {
        let w = 0;
        let spanStart = 0;
        for (let i = 0; i < crossings.length; i++) {
          const prevW = w;
          w += crossings[i][1];
          if (prevW === 0 && w !== 0) {
            spanStart = crossings[i][0];
          } else if (prevW !== 0 && w === 0) {
            emitSpan(
              py,
              Math.max(0, Math.ceil(spanStart - 0.5)),
              Math.min(bw - 1, Math.floor(crossings[i][0] - 0.5)),
            );
          }
        }
      }
    }
  };

  const drawTextImpl = (
    ctx: VirtualCanvasContext2D,
    text: string,
    x: number,
    y: number,
    maxWidth: number | undefined,
    isStroke: boolean,
  ): void => {
    if (
      !Number.isFinite(x + y) ||
      ctx.canvas.width <= 0 ||
      ctx.canvas.height <= 0
    ) {
      return;
    }
    const str = String(text ?? '').slice(0, 1024);
    if (!str) return;
    const chars = Array.from(str);
    const {sizePx, bold} = parseFontSpec(ctx.font);
    const cellH = sizePx;
    const cellW = sizePx * (bold ? 0.54 : 0.5);
    const advance = sizePx * (bold ? 0.64 : 0.6);
    const rawW = chars.length * advance - sizePx * 0.1;
    let squeezeX = 1;
    if (maxWidth !== undefined && Number.isFinite(maxWidth)) {
      if (maxWidth <= 0) return;
      if (rawW > maxWidth && rawW > 0) squeezeX = maxWidth / rawW;
    }
    const totalW = rawW * squeezeX;
    let startX = x;
    if (ctx.textAlign === 'center') startX -= totalW * 0.5;
    else if (ctx.textAlign === 'right' || ctx.textAlign === 'end')
      startX -= totalW;

    let topY = y;
    const base = ctx.textBaseline;
    if (base === 'middle') topY -= cellH * 0.5;
    else if (base === 'bottom' || base === 'ideographic') topY -= cellH;
    else if (base === 'alphabetic') topY -= cellH * 0.82;
    else if (base === 'hanging') topY -= cellH * 0.08;

    const shader = makeShader(ctx, isStroke ? ctx.strokeStyle : ctx.fillStyle);
    const op = resolveOp(ctx);
    const [ixx, ixy, ix0, iyx, iyy, iy0] = invTransform(ctx);
    const bw = ctx.canvas._bw;
    const bh = ctx.canvas._bh;
    const stamp = new Uint8Array(bw * bh);
    const gw = cellW * squeezeX;
    if (gw <= 1e-6 || cellH <= 1e-6) return;
    const invGw = 1 / gw;
    const invCellH = 1 / cellH;

    for (let ci = 0; ci < chars.length; ci++) {
      const ascii = mapUnicodeAscii(chars[ci].codePointAt(0) ?? 32);
      if (ascii === 32) continue;
      const gx0 = startX + ci * advance * squeezeX;
      const mask = buildGlyphMask10x14(ascii, bold);
      const c0 = toBuf(ctx, gx0, topY);
      const c1 = toBuf(ctx, gx0 + gw, topY);
      const c2 = toBuf(ctx, gx0 + gw, topY + cellH);
      const c3 = toBuf(ctx, gx0, topY + cellH);
      const minX = Math.max(
        0,
        Math.floor(Math.min(c0[0], c1[0], c2[0], c3[0])),
      );
      const maxX = Math.min(
        bw - 1,
        Math.ceil(Math.max(c0[0], c1[0], c2[0], c3[0])),
      );
      const minY = Math.max(
        0,
        Math.floor(Math.min(c0[1], c1[1], c2[1], c3[1])),
      );
      const maxY = Math.min(
        bh - 1,
        Math.ceil(Math.max(c0[1], c1[1], c2[1], c3[1])),
      );
      for (let py = minY; py <= maxY; py++) {
        const cy = py + 0.5;
        for (let px = minX; px <= maxX; px++) {
          const pIdx = py * bw + px;
          if (stamp[pIdx]) continue;
          const cx = px + 0.5;
          const ux = ixx * cx + ixy * cy + ix0;
          const uy = iyx * cx + iyy * cy + iy0;
          const u = (ux - gx0) * invGw;
          const v = (uy - topY) * invCellH;
          if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
          const mx = Math.min(9, (u * 10) | 0);
          const my = Math.min(13, (v * 14) | 0);
          if (mask[my * 10 + mx] !== 1) continue;
          if (
            isStroke &&
            mx > 0 &&
            mx < 9 &&
            my > 0 &&
            my < 13 &&
            mask[my * 10 + mx - 1] &&
            mask[my * 10 + mx + 1] &&
            mask[(my - 1) * 10 + mx] &&
            mask[(my + 1) * 10 + mx]
          ) {
            continue;
          }
          stamp[pIdx] = 1;
          blendPx(ctx, op, px, py, shader(cx, cy));
        }
      }
    }
    ctx.canvas._ver++;
  };

  class VirtualCanvasContext2D {
    // tslint:disable-next-line:no-any Forward reference to VirtualCanvas.
    declare readonly canvas: any;
    declare fillStyle: FillStrokeStyle;
    declare strokeStyle: FillStrokeStyle;
    declare globalAlpha: number;
    declare globalCompositeOperation: string;
    declare lineWidth: number;
    declare lineCap: string;
    declare lineJoin: string;
    declare lineDashOffset: number;
    declare font: string;
    declare textAlign: string;
    declare textBaseline: string;
    declare shadowColor: string;
    declare shadowBlur: number;
    declare shadowOffsetX: number;
    declare shadowOffsetY: number;
    declare _m: number[];
    declare _dash: number[];
    declare _clip: Uint8Array | null;
    declare _stack: StateTuple[];
    declare _subs: SubPath[];
    declare _cur: SubPath | null;
    declare _pts: number;

    // tslint:disable-next-line:no-any Forward reference to VirtualCanvas.
    constructor(canvas: any) {
      this.canvas = canvas;
      resetCtx(this);
    }

    save(): void {
      if (this._stack.length >= MAX_STATE_STACK) return;
      this._stack.push([
        this._m.slice(),
        this.fillStyle,
        this.strokeStyle,
        this.globalAlpha,
        this.globalCompositeOperation,
        this.lineWidth,
        this.lineCap,
        this.lineJoin,
        this._dash.slice(),
        this.lineDashOffset,
        this.font,
        this.textAlign,
        this.textBaseline,
        this.shadowColor,
        this.shadowBlur,
        this.shadowOffsetX,
        this.shadowOffsetY,
        this._clip ? new Uint8Array(this._clip) : null,
      ]);
    }

    restore(): void {
      const s = this._stack.pop();
      if (!s) return;
      [
        this._m,
        this.fillStyle,
        this.strokeStyle,
        this.globalAlpha,
        this.globalCompositeOperation,
        this.lineWidth,
        this.lineCap,
        this.lineJoin,
        this._dash,
        this.lineDashOffset,
        this.font,
        this.textAlign,
        this.textBaseline,
        this.shadowColor,
        this.shadowBlur,
        this.shadowOffsetX,
        this.shadowOffsetY,
        this._clip,
      ] = s;
    }

    setLineDash(segments: number[]): void {
      if (!Array.isArray(segments)) return;
      const clean: number[] = [];
      for (let i = 0; i < Math.min(64, segments.length); i++) {
        const v = Number(segments[i]);
        if (!Number.isFinite(v) || v < 0) return;
        clean.push(v);
      }
      this._dash = clean.length % 2 === 1 ? [...clean, ...clean] : clean;
    }

    getLineDash(): number[] {
      return [...this._dash];
    }

    resetTransform(): void {
      this._m = [1, 0, 0, 1, 0, 0];
    }

    // tslint:disable-next-line:no-any Accepts DOMMatrix-like object or 6 numbers.
    setTransform(
      a?: any,
      b?: number,
      c?: number,
      d?: number,
      e?: number,
      f?: number,
    ): void {
      if (a && typeof a === 'object') {
        this.setTransform(
          a.a ?? 1,
          a.b ?? 0,
          a.c ?? 0,
          a.d ?? 1,
          a.e ?? 0,
          a.f ?? 0,
        );
        return;
      }
      const na = Number(a ?? 1);
      const nb = Number(b ?? 0);
      const nc = Number(c ?? 0);
      const nd = Number(d ?? 1);
      const ne = Number(e ?? 0);
      const nf = Number(f ?? 0);
      if (Number.isFinite(na + nb + nc + nd + ne + nf)) {
        this._m = [na, nb, nc, nd, ne, nf];
      }
    }

    getTransform(): {
      a: number;
      b: number;
      c: number;
      d: number;
      e: number;
      f: number;
    } {
      const m = this._m;
      return {a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5]};
    }

    transform(
      a: number,
      b: number,
      c: number,
      d: number,
      e: number,
      f: number,
    ): void {
      if (!Number.isFinite(a + b + c + d + e + f)) return;
      const m = this._m;
      this._m = [
        m[0] * a + m[2] * b,
        m[1] * a + m[3] * b,
        m[0] * c + m[2] * d,
        m[1] * c + m[3] * d,
        m[0] * e + m[2] * f + m[4],
        m[1] * e + m[3] * f + m[5],
      ];
    }

    translate(x: number, y: number): void {
      this.transform(1, 0, 0, 1, x, y);
    }

    rotate(angle: number): void {
      if (!Number.isFinite(angle)) return;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      this.transform(c, s, -s, c, 0, 0);
    }

    scale(x: number, y: number): void {
      this.transform(x, 0, 0, y, 0, 0);
    }

    createLinearGradient(
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): VirtualCanvasGradient {
      return new VirtualCanvasGradient(false, x0, y0, 0, x1, y1, 0);
    }

    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): VirtualCanvasGradient {
      return new VirtualCanvasGradient(true, x0, y0, r0, x1, y1, r1);
    }

    // tslint:disable-next-line:no-any Accepts VirtualCanvas, ImageData, or Texture-like object.
    createPattern(
      image: any,
      repetition = 'repeat',
    ): VirtualCanvasPattern | null {
      const ex = extractPixelsFromSource(image);
      return ex
        ? new VirtualCanvasPattern(ex.data, ex.width, ex.height, repetition)
        : null;
    }

    beginPath(): void {
      this._subs.length = 0;
      this._cur = null;
      this._pts = 0;
    }

    closePath(): void {
      if (this._cur && this._cur.pts.length > 0) {
        this._cur.closed = true;
        const first = this._cur.pts[0];
        this._cur = {pts: [[first[0], first[1]]], closed: false};
        this._subs.push(this._cur);
      }
    }

    moveTo(x: number, y: number): void {
      if (!Number.isFinite(x + y)) return;
      this._cur = {pts: [toBuf(this, x, y)], closed: false};
      this._subs.push(this._cur);
      this._pts++;
    }

    lineTo(x: number, y: number): void {
      if (!Number.isFinite(x + y)) return;
      if (!this._cur || this._cur.pts.length === 0) {
        this.moveTo(x, y);
        return;
      }
      const p = toBuf(this, x, y);
      pushPt(this, p[0], p[1]);
    }

    rect(x: number, y: number, w: number, h: number): void {
      if (!Number.isFinite(x + y + w + h)) return;
      this.moveTo(x, y);
      this.lineTo(x + w, y);
      this.lineTo(x + w, y + h);
      this.lineTo(x, y + h);
      this.closePath();
    }

    // tslint:disable-next-line:no-any Radii may be number, DOMPointInit, or array.
    roundRect(x: number, y: number, w: number, h: number, radii?: any): void {
      if (!Number.isFinite(x + y + w + h)) return;
      if (w < 0) {
        x += w;
        w = -w;
      }
      if (h < 0) {
        y += h;
        h = -h;
      }
      const list = Array.isArray(radii)
        ? radii
        : radii !== undefined
          ? [radii]
          : [0];
      const readR = (v: unknown): number => {
        const raw =
          v && typeof v === 'object'
            ? Number((v as {x?: unknown}).x ?? 0)
            : Number(v ?? 0);
        return Number.isFinite(raw) ? Math.max(0, raw) : 0;
      };
      let tl = readR(list[0]);
      let tr = readR(list[1] ?? list[0]);
      let br = readR(list[2] ?? list[0]);
      let bl = readR(list[3] ?? list[1] ?? list[0]);
      const sc = Math.min(
        1,
        w / Math.max(1e-6, tl + tr),
        w / Math.max(1e-6, bl + br),
        h / Math.max(1e-6, tl + bl),
        h / Math.max(1e-6, tr + br),
      );
      tl *= sc;
      tr *= sc;
      br *= sc;
      bl *= sc;
      if (tl + tr + br + bl <= 1e-4) {
        this.rect(x, y, w, h);
        return;
      }
      this.moveTo(x + tl, y);
      this.lineTo(x + w - tr, y);
      if (tr > 0) this.arc(x + w - tr, y + tr, tr, -Math.PI / 2, 0);
      this.lineTo(x + w, y + h - br);
      if (br > 0) this.arc(x + w - br, y + h - br, br, 0, Math.PI / 2);
      this.lineTo(x + bl, y + h);
      if (bl > 0) this.arc(x + bl, y + h - bl, bl, Math.PI / 2, Math.PI);
      this.lineTo(x, y + tl);
      if (tl > 0) this.arc(x + tl, y + tl, tl, Math.PI, (Math.PI * 3) / 2);
      this.closePath();
    }

    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      if (!Number.isFinite(cpx + cpy + x + y)) return;
      if (!this._cur || this._cur.pts.length === 0) this.moveTo(cpx, cpy);
      const pts = this._cur!.pts;
      const [x0, y0] = pts[pts.length - 1];
      const [bx1, by1] = toBuf(this, cpx, cpy);
      const [bx2, by2] = toBuf(this, x, y);
      const segs = Math.max(
        4,
        Math.min(
          64,
          Math.ceil(
            (Math.hypot(bx1 - x0, by1 - y0) +
              Math.hypot(bx2 - bx1, by2 - by1)) *
              0.5,
          ),
        ),
      );
      for (let i = 1; i <= segs; i++) {
        const t = i / segs;
        const u = 1 - t;
        pushPt(
          this,
          u * u * x0 + 2 * u * t * bx1 + t * t * bx2,
          u * u * y0 + 2 * u * t * by1 + t * t * by2,
        );
      }
    }

    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      if (!Number.isFinite(cp1x + cp1y + cp2x + cp2y + x + y)) return;
      if (!this._cur || this._cur.pts.length === 0) this.moveTo(cp1x, cp1y);
      const pts = this._cur!.pts;
      const [x0, y0] = pts[pts.length - 1];
      const [bx1, by1] = toBuf(this, cp1x, cp1y);
      const [bx2, by2] = toBuf(this, cp2x, cp2y);
      const [bx3, by3] = toBuf(this, x, y);
      const segs = Math.max(
        6,
        Math.min(
          64,
          Math.ceil(
            (Math.hypot(bx1 - x0, by1 - y0) +
              Math.hypot(bx2 - bx1, by2 - by1) +
              Math.hypot(bx3 - bx2, by3 - by2)) *
              0.4,
          ),
        ),
      );
      for (let i = 1; i <= segs; i++) {
        const t = i / segs;
        const u = 1 - t;
        const uu = u * u;
        const tt = t * t;
        pushPt(
          this,
          uu * u * x0 + 3 * uu * t * bx1 + 3 * u * tt * bx2 + tt * t * bx3,
          uu * u * y0 + 3 * uu * t * by1 + 3 * u * tt * by2 + tt * t * by3,
        );
      }
    }

    ellipse(
      x: number,
      y: number,
      radiusX: number,
      radiusY: number,
      rotation = 0,
      startAngle = 0,
      endAngle = Math.PI * 2,
      counterclockwise = false,
    ): void {
      if (
        !Number.isFinite(
          x + y + radiusX + radiusY + rotation + startAngle + endAngle,
        )
      ) {
        return;
      }
      const rx = Math.max(0, radiusX);
      const ry = Math.max(0, radiusY);
      const tau = Math.PI * 2;
      let sweep = endAngle - startAngle;
      if (!counterclockwise) {
        if (sweep >= tau) sweep = tau;
        else if (sweep < 0) sweep = ((sweep % tau) + tau) % tau;
      } else {
        // Per the HTML spec, an anticlockwise arc is the whole circumference only
        // when startAngle - endAngle >= 2*PI; otherwise coincident start/end
        // angles (e.g. arc(x, y, r, 0, 2 * Math.PI, true)) form an empty arc.
        if (sweep <= -tau) sweep = -tau;
        else if (sweep > 0) {
          const m = sweep % tau;
          sweep = m === 0 ? 0 : m - tau;
        }
      }
      const cosR = Math.cos(rotation);
      const sinR = Math.sin(rotation);
      const estScale = Math.hypot(
        this._m[0] * this.canvas._sx,
        this._m[1] * this.canvas._sy,
        this._m[2] * this.canvas._sx,
        this._m[3] * this.canvas._sy,
      );
      const segs = Math.max(
        8,
        Math.min(
          96,
          Math.ceil((Math.abs(sweep) * Math.max(1, rx, ry) * estScale) / 3),
        ),
      );
      for (let i = 0; i <= segs; i++) {
        const a = startAngle + (sweep * i) / segs;
        const ex = rx * Math.cos(a);
        const ey = ry * Math.sin(a);
        const px = x + ex * cosR - ey * sinR;
        const py = y + ex * sinR + ey * cosR;
        if (i === 0 && (!this._cur || this._cur.pts.length === 0))
          this.moveTo(px, py);
        else this.lineTo(px, py);
      }
    }

    arc(
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      counterclockwise = false,
    ): void {
      this.ellipse(
        x,
        y,
        radius,
        radius,
        0,
        startAngle,
        endAngle,
        counterclockwise,
      );
    }

    arcTo(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      radius: number,
    ): void {
      if (!Number.isFinite(x1 + y1 + x2 + y2 + radius)) return;
      const r = Math.max(0, radius);
      if (!this._cur || this._cur.pts.length === 0) {
        this.moveTo(x1, y1);
        return;
      }
      if (r <= 1e-6) {
        this.lineTo(x1, y1);
        return;
      }
      const pts = this._cur.pts;
      const [bx0, by0] = pts[pts.length - 1];
      const [x0, y0] = fromBuf(this, bx0, by0);
      const v1x = x0 - x1;
      const v1y = y0 - y1;
      const v2x = x2 - x1;
      const v2y = y2 - y1;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) {
        this.lineTo(x1, y1);
        return;
      }
      const u1x = v1x / l1;
      const u1y = v1y / l1;
      const u2x = v2x / l2;
      const u2y = v2y / l2;
      const cross = u1x * u2y - u1y * u2x;
      if (Math.abs(cross) < 1e-6) {
        this.lineTo(x1, y1);
        return;
      }
      const halfA =
        Math.acos(Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y))) * 0.5;
      const dist = r / Math.tan(halfA);
      const bisX = u1x + u2x;
      const bisY = u1y + u2y;
      const bisL = Math.hypot(bisX, bisY) || 1;
      const cDist = r / Math.sin(halfA);
      const cx = x1 + (bisX / bisL) * cDist;
      const cy = y1 + (bisY / bisL) * cDist;
      this.arc(
        cx,
        cy,
        r,
        Math.atan2(y1 + u1y * dist - cy, x1 + u1x * dist - cx),
        Math.atan2(y1 + u2y * dist - cy, x1 + u2x * dist - cx),
        cross > 0,
      );
    }

    fill(fillRule?: string): void {
      if (this.canvas.width <= 0 || this.canvas.height <= 0) return;
      const shader = makeShader(this, this.fillStyle);
      const op = resolveOp(this);
      scanlineSubpaths(
        this,
        this._subs,
        typeof fillRule === 'string' ? fillRule : 'nonzero',
        (px, py) => blendPx(this, op, px, py, shader(px + 0.5, py + 0.5)),
      );
      this.canvas._ver++;
    }

    clip(fillRule?: string): void {
      const bw = this.canvas._bw;
      const bh = this.canvas._bh;
      const next = new Uint8Array(bw * bh);
      scanlineSubpaths(
        this,
        this._subs,
        typeof fillRule === 'string' ? fillRule : 'nonzero',
        (px, py) => {
          next[py * bw + px] = 1;
        },
      );
      if (this._clip) {
        for (let i = 0; i < next.length; i++) next[i] &= this._clip[i];
      }
      this._clip = next;
    }

    stroke(): void {
      if (this.canvas.width <= 0 || this.canvas.height <= 0) return;
      const m = this._m;
      const avgScale =
        (Math.hypot(m[0] * this.canvas._sx, m[1] * this.canvas._sy) +
          Math.hypot(m[2] * this.canvas._sx, m[3] * this.canvas._sy)) *
        0.5;
      const rawLw = Number(this.lineWidth);
      const lw = Number.isFinite(rawLw) && rawLw > 0 ? rawLw : 1;
      const halfW = Math.max(0.5, lw * avgScale * 0.5);
      const r2 = halfW * halfW;
      const cap = this.lineCap;
      const bw = this.canvas._bw;
      const bh = this.canvas._bh;
      const shader = makeShader(this, this.strokeStyle);
      const op = resolveOp(this);
      const stamp = new Uint8Array(bw * bh);
      let dashTotal = 0;
      const scaledDash: number[] = [];
      for (let i = 0; i < this._dash.length; i++) {
        const d = this._dash[i] * avgScale;
        scaledDash.push(d);
        dashTotal += d;
      }

      const drawThickSeg = (
        ax: number,
        ay: number,
        bx: number,
        by: number,
        startCap: boolean,
        endCap: boolean,
      ) => {
        let x0 = ax;
        let y0 = ay;
        let x1 = bx;
        let y1 = by;
        let dx = x1 - x0;
        let dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (cap === 'square' && len > 1e-6) {
          const ux = (dx / len) * halfW;
          const uy = (dy / len) * halfW;
          if (startCap) {
            x0 -= ux;
            y0 -= uy;
          }
          if (endCap) {
            x1 += ux;
            y1 += uy;
          }
          dx = x1 - x0;
          dy = y1 - y0;
        }
        const segL2 = dx * dx + dy * dy;
        const pad = halfW + 0.5;
        const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
        const maxX = Math.min(bw - 1, Math.ceil(Math.max(x0, x1) + pad));
        const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
        const maxY = Math.min(bh - 1, Math.ceil(Math.max(y0, y1) + pad));
        for (let py = minY; py <= maxY; py++) {
          const cy = py + 0.5;
          for (let px = minX; px <= maxX; px++) {
            const pIdx = py * bw + px;
            if (stamp[pIdx]) continue;
            const cx = px + 0.5;
            let t =
              segL2 > 1e-9 ? ((cx - x0) * dx + (cy - y0) * dy) / segL2 : 0;
            if (cap === 'butt' && ((t < 0 && startCap) || (t > 1 && endCap)))
              continue;
            t = Math.max(0, Math.min(1, t));
            const qx = x0 + t * dx;
            const qy = y0 + t * dy;
            if ((cx - qx) * (cx - qx) + (cy - qy) * (cy - qy) <= r2) {
              stamp[pIdx] = 1;
              blendPx(this, op, px, py, shader(cx, cy));
            }
          }
        }
      };

      const rawOff = Number(this.lineDashOffset);
      const dashOff = Number.isFinite(rawOff) ? rawOff : 0;
      for (const sp of this._subs) {
        const pts = sp.pts;
        const n = pts.length;
        if (n < 2) continue;
        const segCount = sp.closed ? n : n - 1;
        let distAcc =
          dashTotal > 1e-6
            ? (((dashOff * avgScale) % dashTotal) + dashTotal) % dashTotal
            : 0;
        for (let i = 0; i < segCount; i++) {
          const [ax, ay] = pts[i];
          const [bx, by] = pts[(i + 1) % n];
          if (dashTotal <= 1e-6) {
            drawThickSeg(
              ax,
              ay,
              bx,
              by,
              !sp.closed && i === 0,
              !sp.closed && i === segCount - 1,
            );
          } else {
            const segLen = Math.hypot(bx - ax, by - ay);
            if (segLen <= 1e-6) continue;
            let pos = 0;
            while (pos < segLen) {
              let rem = distAcc;
              let di = 0;
              while (di < scaledDash.length && rem >= scaledDash[di]) {
                rem -= scaledDash[di];
                di++;
              }
              const step = Math.min(
                segLen - pos,
                di < scaledDash.length
                  ? Math.max(0.25, scaledDash[di] - rem)
                  : segLen - pos,
              );
              if (di % 2 === 0) {
                const t0 = pos / segLen;
                const t1 = (pos + step) / segLen;
                drawThickSeg(
                  ax + (bx - ax) * t0,
                  ay + (by - ay) * t0,
                  ax + (bx - ax) * t1,
                  ay + (by - ay) * t1,
                  true,
                  true,
                );
              }
              pos += step;
              distAcc = (distAcc + step) % dashTotal;
            }
          }
        }
      }
      this.canvas._ver++;
    }

    clearRect(x: number, y: number, w: number, h: number): void {
      if (
        !Number.isFinite(x + y + w + h) ||
        this.canvas.width <= 0 ||
        this.canvas.height <= 0
      ) {
        return;
      }
      const m = this._m;
      if (
        m[0] === 1 &&
        m[1] === 0 &&
        m[2] === 0 &&
        m[3] === 1 &&
        m[4] === 0 &&
        m[5] === 0 &&
        !this._clip &&
        x <= 0 &&
        y <= 0 &&
        x + w >= this.canvas.width &&
        y + h >= this.canvas.height
      ) {
        this.canvas._data.fill(0);
        this.canvas._ver++;
        return;
      }
      const data = this.canvas._data;
      const bw = this.canvas._bw;
      const clip = this._clip;
      scanlineSubpaths(
        this,
        [
          {
            pts: [
              toBuf(this, x, y),
              toBuf(this, x + w, y),
              toBuf(this, x + w, y + h),
              toBuf(this, x, y + h),
            ],
            closed: true,
          },
        ],
        'nonzero',
        (px, py) => {
          const pIdx = py * bw + px;
          if (clip && !clip[pIdx]) return;
          const o = pIdx * 4;
          data[o] = data[o + 1] = data[o + 2] = data[o + 3] = 0;
        },
      );
      this.canvas._ver++;
    }

    fillRect(x: number, y: number, w: number, h: number): void {
      if (
        !Number.isFinite(x + y + w + h) ||
        w === 0 ||
        h === 0 ||
        this.canvas.width <= 0 ||
        this.canvas.height <= 0
      ) {
        return;
      }
      const shader = makeShader(this, this.fillStyle);
      const op = resolveOp(this);
      const m = this._m;
      if (m[1] === 0 && m[2] === 0) {
        const bw = this.canvas._bw;
        const bh = this.canvas._bh;
        const ax = (m[0] * x + m[4]) * this.canvas._sx;
        const bx = (m[0] * (x + w) + m[4]) * this.canvas._sx;
        const ay = (m[3] * y + m[5]) * this.canvas._sy;
        const by = (m[3] * (y + h) + m[5]) * this.canvas._sy;
        const x0 = Math.max(0, Math.ceil(Math.min(ax, bx) - 0.5));
        const x1 = Math.min(bw - 1, Math.ceil(Math.max(ax, bx) - 0.5) - 1);
        const y0 = Math.max(0, Math.ceil(Math.min(ay, by) - 0.5));
        const y1 = Math.min(bh - 1, Math.ceil(Math.max(ay, by) - 0.5) - 1);
        if (x0 <= x1 && y0 <= y1) {
          if (!this._clip && typeof this.fillStyle === 'string') {
            const c32 = shader(0, 0);
            const sa = c32 >>> 24;
            if ((op === 0 && sa >= 255) || op === 1) {
              const word = new Uint32Array(
                new Uint8Array([
                  c32 & 255,
                  (c32 >>> 8) & 255,
                  (c32 >>> 16) & 255,
                  sa,
                ]).buffer,
              )[0]!;
              const data = this.canvas._data;
              const u32 = new Uint32Array(
                data.buffer,
                data.byteOffset,
                bw * bh,
              );
              if (x0 === 0 && x1 === bw - 1) {
                u32.fill(word, y0 * bw, (y1 + 1) * bw);
              } else {
                for (let py = y0; py <= y1; py++) {
                  u32.fill(word, py * bw + x0, py * bw + x1 + 1);
                }
              }
              this.canvas._ver++;
              return;
            }
          }
          const shadeRow = (py: number): void => {
            const cy = py + 0.5;
            for (let px = x0; px <= x1; px++) {
              blendPx(this, op, px, py, shader(px + 0.5, cy));
            }
          };
          for (let py = y0; py <= y1; py++) shadeRow(py);
        }
        this.canvas._ver++;
        return;
      }
      scanlineSubpaths(
        this,
        [
          {
            pts: [
              toBuf(this, x, y),
              toBuf(this, x + w, y),
              toBuf(this, x + w, y + h),
              toBuf(this, x, y + h),
            ],
            closed: true,
          },
        ],
        'nonzero',
        (px, py) => blendPx(this, op, px, py, shader(px + 0.5, py + 0.5)),
      );
      this.canvas._ver++;
    }

    strokeRect(x: number, y: number, w: number, h: number): void {
      if (!Number.isFinite(x + y + w + h) || (w === 0 && h === 0)) return;
      const sSubs = this._subs;
      const sCur = this._cur;
      const sPts = this._pts;
      this._subs = [];
      this._cur = null;
      this._pts = 0;
      this.rect(x, y, w, h);
      this.stroke();
      this._subs = sSubs;
      this._cur = sCur;
      this._pts = sPts;
    }

    measureText(text: string): {
      width: number;
      actualBoundingBoxAscent: number;
      actualBoundingBoxDescent: number;
      fontBoundingBoxAscent: number;
      fontBoundingBoxDescent: number;
    } {
      const {sizePx, bold} = parseFontSpec(this.font);
      const n = Array.from(String(text ?? '')).length;
      return {
        width: n > 0 ? n * sizePx * (bold ? 0.64 : 0.6) - sizePx * 0.1 : 0,
        actualBoundingBoxAscent: sizePx * 0.8,
        actualBoundingBoxDescent: sizePx * 0.2,
        fontBoundingBoxAscent: sizePx * 0.85,
        fontBoundingBoxDescent: sizePx * 0.2,
      };
    }

    fillText(text: string, x: number, y: number, maxWidth?: number): void {
      drawTextImpl(this, text, x, y, maxWidth, false);
    }

    strokeText(text: string, x: number, y: number, maxWidth?: number): void {
      drawTextImpl(this, text, x, y, maxWidth, true);
    }

    // tslint:disable-next-line:no-any Accepts (sw, sh) or existing ImageData.
    createImageData(
      swOrImg: any,
      sh?: number,
    ): {
      data: Uint8ClampedArray;
      width: number;
      height: number;
    } {
      const isObj = swOrImg && typeof swOrImg === 'object';
      const w = Math.max(
        1,
        Math.min(
          MAX_TEXTURE_DIM,
          Math.floor(Math.abs(Number(isObj ? swOrImg.width : swOrImg)) || 1),
        ),
      );
      const h = Math.max(
        1,
        Math.min(
          MAX_TEXTURE_DIM,
          Math.floor(Math.abs(Number(isObj ? swOrImg.height : sh)) || 1),
        ),
      );
      return {data: new Uint8ClampedArray(w * h * 4), width: w, height: h};
    }

    getImageData(
      sx: number,
      sy: number,
      sw: number,
      sh: number,
    ): {data: Uint8ClampedArray; width: number; height: number} {
      let x0 = Math.floor(Number(sx) || 0);
      let y0 = Math.floor(Number(sy) || 0);
      let w = Math.floor(Number(sw) || 0);
      let h = Math.floor(Number(sh) || 0);
      if (w < 0) {
        x0 += w;
        w = -w;
      }
      if (h < 0) {
        y0 += h;
        h = -h;
      }
      w = Math.max(1, Math.min(MAX_TEXTURE_DIM, w));
      h = Math.max(1, Math.min(MAX_TEXTURE_DIM, h));
      const out = new Uint8ClampedArray(w * h * 4);
      if (this.canvas.width <= 0 || this.canvas.height <= 0) {
        return {data: out, width: w, height: h};
      }
      const bw = this.canvas._bw;
      const bh = this.canvas._bh;
      const sxS = this.canvas._sx;
      const syS = this.canvas._sy;
      const src = this.canvas._data;
      for (let row = 0; row < h; row++) {
        const ly = y0 + row;
        if (ly < 0 || ly >= this.canvas.height) continue;
        const by = Math.min(bh - 1, Math.floor((ly + 0.5) * syS));
        for (let col = 0; col < w; col++) {
          const lx = x0 + col;
          if (lx < 0 || lx >= this.canvas.width) continue;
          const si =
            (by * bw + Math.min(bw - 1, Math.floor((lx + 0.5) * sxS))) * 4;
          const di = (row * w + col) * 4;
          out[di] = src[si];
          out[di + 1] = src[si + 1];
          out[di + 2] = src[si + 2];
          out[di + 3] = src[si + 3];
        }
      }
      return {data: out, width: w, height: h};
    }

    putImageData(
      imageData: {data: ArrayLike<number>; width: number; height: number},
      dx: number,
      dy: number,
      dirtyX = 0,
      dirtyY = 0,
      dirtyWidth?: number,
      dirtyHeight?: number,
    ): void {
      if (
        !imageData?.data ||
        this.canvas.width <= 0 ||
        this.canvas.height <= 0
      ) {
        return;
      }
      const iw = Math.floor(Number(imageData.width) || 0);
      const ih = Math.floor(Number(imageData.height) || 0);
      if (iw <= 0 || ih <= 0) return;
      let rx = Math.floor(Number(dirtyX) || 0);
      let ry = Math.floor(Number(dirtyY) || 0);
      let rw = dirtyWidth !== undefined ? Math.floor(Number(dirtyWidth)) : iw;
      let rh = dirtyHeight !== undefined ? Math.floor(Number(dirtyHeight)) : ih;
      if (rw < 0) {
        rx += rw;
        rw = -rw;
      }
      if (rh < 0) {
        ry += rh;
        rh = -rh;
      }
      const xStart = Math.max(0, rx);
      const yStart = Math.max(0, ry);
      const xEnd = Math.min(iw, rx + rw);
      const yEnd = Math.min(ih, ry + rh);
      if (xStart >= xEnd || yStart >= yEnd) return;
      const ox = Math.floor(Number(dx) || 0);
      const oy = Math.floor(Number(dy) || 0);
      const bw = this.canvas._bw;
      const bh = this.canvas._bh;
      const invSx = 1 / this.canvas._sx;
      const invSy = 1 / this.canvas._sy;
      const dst = this.canvas._data;
      const src = imageData.data;
      const bx0 = Math.max(0, Math.floor((ox + xStart) * this.canvas._sx));
      const bx1 = Math.min(
        bw - 1,
        Math.ceil((ox + xEnd) * this.canvas._sx) - 1,
      );
      const by0 = Math.max(0, Math.floor((oy + yStart) * this.canvas._sy));
      const by1 = Math.min(
        bh - 1,
        Math.ceil((oy + yEnd) * this.canvas._sy) - 1,
      );
      for (let by = by0; by <= by1; by++) {
        const iy = Math.floor((by + 0.5) * invSy) - oy;
        if (iy < yStart || iy >= yEnd) continue;
        for (let bx = bx0; bx <= bx1; bx++) {
          const ix = Math.floor((bx + 0.5) * invSx) - ox;
          if (ix < xStart || ix >= xEnd) continue;
          const si = (iy * iw + ix) * 4;
          const di = (by * bw + bx) * 4;
          dst[di] = src[si] | 0;
          dst[di + 1] = src[si + 1] | 0;
          dst[di + 2] = src[si + 2] | 0;
          dst[di + 3] = src[si + 3] | 0;
        }
      }
      this.canvas._ver++;
    }

    // tslint:disable-next-line:no-any Supports 3-, 5-, and 9-arg drawImage forms.
    drawImage(image: any, ...args: number[]): void {
      const src = extractPixelsFromSource(image);
      if (
        !src ||
        src.width <= 0 ||
        src.height <= 0 ||
        this.canvas.width <= 0 ||
        this.canvas.height <= 0
      ) {
        return;
      }
      const logSrcW =
        Number(image?.width) > 0 ? Number(image.width) : src.width;
      const logSrcH =
        Number(image?.height) > 0 ? Number(image.height) : src.height;
      let sx = 0;
      let sy = 0;
      let sw = logSrcW;
      let sh = logSrcH;
      let dx = 0;
      let dy = 0;
      let dw = logSrcW;
      let dh = logSrcH;
      if (args.length >= 8) [sx, sy, sw, sh, dx, dy, dw, dh] = args;
      else if (args.length >= 4) [dx, dy, dw, dh] = args;
      else if (args.length >= 2) [dx, dy] = args;
      else return;
      if (
        !Number.isFinite(sx + sy + sw + sh + dx + dy + dw + dh) ||
        sw === 0 ||
        sh === 0 ||
        dw === 0 ||
        dh === 0
      ) {
        return;
      }
      const rawGa = Number(this.globalAlpha);
      const ga = Number.isFinite(rawGa) ? Math.max(0, Math.min(1, rawGa)) : 1;
      const ga256 = Math.round(ga * 256);
      const op = resolveOp(this);
      const [ixx, ixy, ix0, iyx, iyy, iy0] = invTransform(this);
      const invDw = 1 / dw;
      const invDh = 1 / dh;
      const scaleSrcX = src.width / logSrcW;
      const scaleSrcY = src.height / logSrcH;
      scanlineSubpaths(
        this,
        [
          {
            pts: [
              toBuf(this, dx, dy),
              toBuf(this, dx + dw, dy),
              toBuf(this, dx + dw, dy + dh),
              toBuf(this, dx, dy + dh),
            ],
            closed: true,
          },
        ],
        'nonzero',
        (px, py) => {
          const cx = px + 0.5;
          const cy = py + 0.5;
          const ux = ixx * cx + ixy * cy + ix0;
          const uy = iyx * cx + iyy * cy + iy0;
          const u = (ux - dx) * invDw;
          const v = (uy - dy) * invDh;
          if (u < 0 || u >= 1 || v < 0 || v >= 1) return;
          const ix = Math.floor((sx + u * sw) * scaleSrcX);
          const iy = Math.floor((sy + v * sh) * scaleSrcY);
          if (ix < 0 || ix >= src.width || iy < 0 || iy >= src.height) return;
          const si = (iy * src.width + ix) * 4;
          blendPx(
            this,
            op,
            px,
            py,
            packRgba(
              src.data[si],
              src.data[si + 1],
              src.data[si + 2],
              (src.data[si + 3] * ga256 + 128) >> 8,
            ),
          );
        },
      );
      this.canvas._ver++;
    }
  }

  const reallocCanvas = (
    c: VirtualCanvas,
    rawW: number,
    rawH: number,
  ): void => {
    const nw = Math.floor(Number(rawW));
    const nh = Math.floor(Number(rawH));
    c._w = Number.isFinite(nw) && nw >= 0 ? nw : 0;
    c._h = Number.isFinite(nh) && nh >= 0 ? nh : 0;
    c._bw = c._w > 0 ? Math.min(MAX_BACKING_DIM, c._w) : 1;
    c._bh = c._h > 0 ? Math.min(MAX_BACKING_DIM, c._h) : 1;
    c._sx = c._w > 0 ? c._bw / c._w : 1;
    c._sy = c._h > 0 ? c._bh / c._h : 1;
    c._data = new _U8C(c._bw * c._bh * 4);
    if (c._ctx2d) resetCtx(c._ctx2d);
    c._ver++;
  };

  class VirtualCanvas {
    declare readonly _vc: boolean;
    declare _w: number;
    declare _h: number;
    declare _bw: number;
    declare _bh: number;
    declare _sx: number;
    declare _sy: number;
    declare _data: Uint8ClampedArray;
    declare _ver: number;
    declare _ctx2d: VirtualCanvasContext2D | null;
    declare style: Record<string, unknown>;

    constructor(width = 300, height = 150) {
      this._vc = true;
      this._ver = 1;
      this._ctx2d = null;
      this.style = {};
      reallocCanvas(this, width, height);
    }

    get width(): number {
      return this._w;
    }
    set width(v: number) {
      reallocCanvas(this, v, this._h);
    }

    get height(): number {
      return this._h;
    }
    set height(v: number) {
      reallocCanvas(this, this._w, v);
    }

    getContext(contextId: string): VirtualCanvasContext2D | null {
      if (String(contextId).toLowerCase() !== '2d') return null;
      return (this._ctx2d ??= new VirtualCanvasContext2D(this));
    }

    toDataURL(): string {
      if (
        this._w <= 0 ||
        this._h <= 0 ||
        this._w > MAX_TEXTURE_DIM ||
        this._h > MAX_TEXTURE_DIM
      ) {
        return '';
      }
      return encodeRgbaToPngDataUri(
        this._data,
        this._bw,
        this._bh,
        false,
        false,
      ).uri;
    }

    addEventListener(): void {}
    removeEventListener(): void {}
    getBoundingClientRect(): {
      left: number;
      top: number;
      width: number;
      height: number;
      right: number;
      bottom: number;
    } {
      return {
        left: 0,
        top: 0,
        width: this._w,
        height: this._h,
        right: this._w,
        bottom: this._h,
      };
    }
  }

  // tslint:disable-next-line:no-any Heterogeneous canvas / ImageData / Texture source.
  function extractPixelsFromSource(src: any): {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    logicalW: number;
    logicalH: number;
    ver: number;
  } | null {
    if (!src || typeof src !== 'object') return null;
    const vc = src._vc
      ? src
      : src.canvas?._vc
        ? src.canvas
        : src.image?._vc
          ? src.image
          : null;
    if (vc) {
      return {
        data: vc._data,
        width: vc._bw,
        height: vc._bh,
        logicalW: vc._w,
        logicalH: vc._h,
        ver: vc._ver,
      };
    }
    const target = src.image && typeof src.image === 'object' ? src.image : src;
    if (
      target.data &&
      typeof target.data.length === 'number' &&
      Number(target.width) > 0 &&
      Number(target.height) > 0
    ) {
      const w = Math.floor(Number(target.width));
      const h = Math.floor(Number(target.height));
      const u8 =
        target.data instanceof Uint8ClampedArray
          ? target.data
          : new Uint8ClampedArray(target.data);
      return {data: u8, width: w, height: h, logicalW: w, logicalH: h, ver: -1};
    }
    if (typeof target.getContext === 'function') {
      const w = Math.floor(Number(target.width) || 0);
      const h = Math.floor(Number(target.height) || 0);
      if (w > 0 && h > 0 && w <= MAX_TEXTURE_DIM && h <= MAX_TEXTURE_DIM) {
        try {
          const id = target.getContext('2d')?.getImageData?.(0, 0, w, h);
          if (id?.data) {
            return {
              data:
                id.data instanceof Uint8ClampedArray
                  ? id.data
                  : new Uint8ClampedArray(id.data),
              width: w,
              height: h,
              logicalW: w,
              logicalH: h,
              ver: -1,
            };
          }
        } catch {}
      }
    }
    return null;
  }

  const TextureBase =
    threeNs.Texture ??
    class FallbackTexture {
      // tslint:disable-next-line:no-any Matches Texture signature.
      declare source: any;
      declare isTexture: boolean;
      declare image: unknown;
      declare width: number;
      declare height: number;
      // tslint:disable-next-line:no-any
      constructor(s: any = '') {
        this.source = s;
        this.isTexture = true;
        this.image = null;
        this.width = 0;
        this.height = 0;
      }
      dispose(): void {}
    };

  const syncCanvasTex = (tex: CanvasTexture): void => {
    const px = extractPixelsFromSource(tex.image);
    if (!px) {
      tex.width = Number(tex.image?.width ?? 0) || 0;
      tex.height = Number(tex.image?.height ?? 0) || 0;
      tex._cs = '';
      return;
    }
    tex.width = px.logicalW;
    tex.height = px.logicalH;
    if (
      px.logicalW <= 0 ||
      px.logicalH <= 0 ||
      px.logicalW > MAX_TEXTURE_DIM ||
      px.logicalH > MAX_TEXTURE_DIM
    ) {
      tex._cs = '';
      return;
    }
    const key = `${px.ver >= 0 ? px.ver : tex._fs}|${px.logicalW}x${px.logicalH}|${tex.flipY ? 1 : 0}|${tex.colorSpace}`;
    if (key === tex._bk && tex._cs) return;
    tex._bk = key;
    const encoded = encodeRgbaToPngDataUri(
      px.data,
      px.width,
      px.height,
      tex.flipY,
      tex.colorSpace === 'srgb-linear',
      Math.min(MAX_TEXTURE_DIM, Number(tex._pngDim) || MAX_BACKING_DIM),
    );
    tex._cs = encoded.uri;
    tex._ca = encoded.avgColor;
  };

  class CanvasTexture extends TextureBase {
    declare readonly isCanvasTexture: boolean;
    declare readonly isDataTexture: boolean;
    declare format: number;
    declare type: number;
    declare magFilter: number;
    declare minFilter: number;
    declare anisotropy: number;
    declare flipY: boolean;
    declare generateMipmaps: boolean;
    declare unpackAlignment: number;
    declare colorSpace: string;
    declare _bk: string;
    declare _cs: string;
    declare _ca: RgbaTuple;
    declare _ms: string;
    declare _fs: number;
    /** Export size cap override (default: the 512 px canvas backing limit). */
    declare _pngDim?: number;

    constructor(
      // tslint:disable-next-line:no-any Accepts VirtualCanvas, HTMLCanvasElement, OffscreenCanvas, or ImageData.
      canvas: any = null,
      _mapping?: number,
      // RepeatWrapping by default, like `THREE.Texture` in Three-Live.
      wrapS = 1000,
      wrapT = 1000,
      magFilter = 1006,
      minFilter = 1008,
      format = 1023,
      type = 1009,
      anisotropy = 8,
      colorSpace = 'srgb',
    ) {
      super('');
      delete (this as Record<string, unknown>)['source'];
      this.isCanvasTexture = true;
      this.isDataTexture = true;
      this.image = canvas;
      this.width = Number(canvas?.width ?? 0) || 0;
      this.height = Number(canvas?.height ?? 0) || 0;
      this.wrapS = Number(wrapS) || 1000;
      this.wrapT = Number(wrapT) || 1000;
      this.magFilter = Number(magFilter) || 1006;
      this.minFilter = Number(minFilter) || 1008;
      this.format = Number(format) || 1023;
      this.type = Number(type) || 1009;
      const rawA = finNum(anisotropy, 8);
      this.anisotropy = rawA > 0 ? Math.round(pCl(rawA, 1, 16)) : 8;
      this.flipY = true;
      this.generateMipmaps = true;
      this.unpackAlignment = 4;
      this.colorSpace = colorSpace || 'srgb';
      this._bk = '';
      this._cs = '';
      this._ca = [1, 1, 1, 1];
      this._ms = '';
      this._fs = 1;
    }

    get needsUpdate(): boolean {
      return false;
    }
    set needsUpdate(v: boolean) {
      if (v) {
        this._ms = '';
        this._fs++;
        this.width = Number(this.image?.width ?? 0) || 0;
        this.height = Number(this.image?.height ?? 0) || 0;
      }
    }

    get source(): string {
      if (this._ms) return this._ms;
      // tslint:disable-next-line:no-any Skip eager PNG encode during copy()/clone().
      if ((this as any)._skipSync) return this._cs;
      syncCanvasTex(this);
      return this._cs;
    }
    set source(v: string) {
      this._ms = typeof v === 'string' ? v : '';
    }

    get avgColor(): RgbaTuple {
      // A manual `source` keeps the average that came with it.
      // tslint:disable-next-line:no-any Skip eager PNG encode during copy()/clone().
      if (!this._ms && !(this as any)._skipSync) syncCanvasTex(this);
      return this._ca;
    }
    set avgColor(v: RgbaTuple) {
      if (Array.isArray(v) && v.length === 4) {
        this._ca = [v[0], v[1], v[2], v[3]];
      }
    }

    // tslint:disable-next-line:no-any Avoid invoking lazy PNG encoder when cloning CanvasTexture.
    override copy(src: any): this {
      if (!src) return this;
      const hadSkip = Boolean(src._skipSync);
      src._skipSync = true;
      try {
        super.copy?.(src);
      } finally {
        if (!hadSkip) delete src._skipSync;
      }
      if (typeof src.anisotropy === 'number') this.anisotropy = src.anisotropy;
      this._bk = typeof src._bk === 'string' ? src._bk : '';
      this._cs = typeof src._cs === 'string' ? src._cs : '';
      this._ms = typeof src._ms === 'string' ? src._ms : '';
      if (Array.isArray(src._ca) && src._ca.length === 4) {
        this._ca = [src._ca[0], src._ca[1], src._ca[2], src._ca[3]];
      }
      if (typeof src._fs === 'number') this._fs = src._fs;
      if (src._pngDim !== undefined) this._pngDim = src._pngDim;
      // tslint:disable-next-line:no-any Preserve backing identity and lazy avg getter for procedural deferral.
      if (src._procImg !== undefined) (this as any)._procImg = src._procImg;
      if (src.userData && typeof src.userData === 'object' && this.userData && typeof this.userData === 'object') {
        const avgDesc = Object.getOwnPropertyDescriptor(src.userData, '__tlProceduralAvg');
        if (avgDesc) Object.defineProperty(this.userData, '__tlProceduralAvg', avgDesc);
      }
      return this;
    }
  }

  try {
    Object.freeze(VirtualCanvasGradient.prototype);
    Object.freeze(VirtualCanvasPattern.prototype);
    Object.freeze(VirtualCanvasContext2D.prototype);
    Object.freeze(VirtualCanvas.prototype);
  } catch {}

  const createCanvas = (width = 300, height = 150): VirtualCanvas =>
    new VirtualCanvas(width, height);

  // Install virtual `document.createElement('canvas')` in headless/Worker/Boa
  // realms where no real browser `HTMLCanvasElement` exists, leaving real DOM
  // pages untouched.
  try {
    // tslint:disable-next-line:no-any Probe global realm safely across browser, worker, Node, and Boa.
    const g: any =
      typeof globalThis !== 'undefined'
        ? globalThis
        : typeof self !== 'undefined'
          ? self
          : undefined;
    if (g && typeof g.HTMLCanvasElement === 'undefined') {
      const makeStubElement = (tag: unknown) => {
        if (String(tag).toLowerCase() === 'canvas') {
          return new VirtualCanvas(300, 150);
        }
        return {
          style: {},
          getContext: () => null,
          addEventListener: () => {},
          removeEventListener: () => {},
          appendChild: () => {},
          removeChild: () => {},
          setAttribute: () => {},
        };
      };
      if (typeof g.document === 'undefined' || g.document === null) {
        const docBody = Object.freeze({
          appendChild: () => {},
          removeChild: () => {},
          style: {},
        });
        const docEl = Object.freeze({style: {}});
        g.document = Object.freeze({
          __threeLiveVirtualCanvas: true,
          createElement: makeStubElement,
          createTextNode: () => ({}),
          querySelectorAll: () => [],
          querySelector: () => null,
          getElementById: () => null,
          head: docBody,
          body: docBody,
          documentElement: docEl,
          addEventListener: () => {},
          removeEventListener: () => {},
        });
      } else if (
        typeof g.document === 'object' &&
        !g.document.__threeLiveVirtualCanvas
      ) {
        const prevCreate =
          typeof g.document.createElement === 'function'
            ? g.document.createElement.bind(g.document)
            : null;
        try {
          g.document.__threeLiveVirtualCanvas = true;
          g.document.createElement = (tag: unknown) =>
            String(tag).toLowerCase() === 'canvas'
              ? new VirtualCanvas(300, 150)
              : prevCreate
                ? prevCreate(tag)
                : makeStubElement(tag);
        } catch {}
      }
    }
  } catch {}

  // =========================================================================
  // Procedural Noise (`THREE.ImprovedNoise` & `THREE.SimplexNoise`)
  // =========================================================================

  const PERLIN_BASE = new Uint8Array([
    151, 160, 137, 91, 90, 15, 131, 13, 201, 95, 96, 53, 194, 233, 7, 225, 140,
    36, 103, 30, 69, 142, 8, 99, 37, 240, 21, 10, 23, 190, 6, 148, 247, 120,
    234, 75, 0, 26, 197, 62, 94, 252, 219, 203, 117, 35, 11, 32, 57, 177, 33,
    88, 237, 149, 56, 87, 174, 20, 125, 136, 171, 168, 68, 175, 74, 165, 71,
    134, 139, 48, 27, 166, 77, 146, 158, 231, 83, 111, 229, 122, 60, 211, 133,
    230, 220, 105, 92, 41, 55, 46, 245, 40, 244, 102, 143, 54, 65, 25, 63, 161,
    1, 216, 80, 73, 209, 76, 132, 187, 208, 89, 18, 169, 200, 196, 135, 130,
    116, 188, 159, 86, 164, 100, 109, 198, 173, 186, 3, 64, 52, 217, 226, 250,
    124, 123, 5, 202, 38, 147, 118, 126, 255, 82, 85, 212, 207, 206, 59, 227,
    47, 16, 58, 17, 182, 189, 28, 42, 223, 183, 170, 213, 119, 248, 152, 2, 44,
    154, 163, 70, 221, 153, 101, 155, 167, 43, 172, 9, 129, 22, 39, 253, 19, 98,
    108, 110, 79, 113, 224, 232, 178, 185, 112, 104, 218, 246, 97, 228, 251, 34,
    242, 193, 238, 210, 144, 12, 191, 179, 162, 241, 81, 51, 145, 235, 249, 14,
    239, 107, 49, 192, 214, 31, 181, 199, 106, 157, 184, 84, 204, 176, 115, 121,
    50, 45, 127, 4, 150, 254, 138, 236, 205, 93, 222, 114, 67, 29, 24, 72, 243,
    141, 128, 195, 78, 66, 215, 61, 156, 180,
  ]);
  const perlinP = new Uint8Array(512);
  for (let i = 0; i < 256; i++) {
    perlinP[i] = PERLIN_BASE[i];
    perlinP[i + 256] = PERLIN_BASE[i];
  }

  const perlinFade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  const perlinLerp = (t: number, a: number, b: number): number =>
    a + t * (b - a);
  const perlinGrad = (
    hash: number,
    x: number,
    y: number,
    z: number,
  ): number => {
    const h = hash & 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
  };

  class ImprovedNoise {
    noise(xIn: number, yIn: number, zIn = 0): number {
      let x = Number(xIn);
      let y = Number(yIn);
      let z = Number(zIn);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        return 0;
      }
      const floorX = Math.floor(x);
      const floorY = Math.floor(y);
      const floorZ = Math.floor(z);
      const X = floorX & 255;
      const Y = floorY & 255;
      const Z = floorZ & 255;
      x -= floorX;
      y -= floorY;
      z -= floorZ;
      const xMinus1 = x - 1;
      const yMinus1 = y - 1;
      const zMinus1 = z - 1;
      const u = perlinFade(x);
      const v = perlinFade(y);
      const w = perlinFade(z);
      const A = perlinP[X] + Y;
      const AA = perlinP[A] + Z;
      const AB = perlinP[A + 1] + Z;
      const B = perlinP[X + 1] + Y;
      const BA = perlinP[B] + Z;
      const BB = perlinP[B + 1] + Z;
      return perlinLerp(
        w,
        perlinLerp(
          v,
          perlinLerp(
            u,
            perlinGrad(perlinP[AA], x, y, z),
            perlinGrad(perlinP[BA], xMinus1, y, z),
          ),
          perlinLerp(
            u,
            perlinGrad(perlinP[AB], x, yMinus1, z),
            perlinGrad(perlinP[BB], xMinus1, yMinus1, z),
          ),
        ),
        perlinLerp(
          v,
          perlinLerp(
            u,
            perlinGrad(perlinP[AA + 1], x, y, zMinus1),
            perlinGrad(perlinP[BA + 1], xMinus1, y, zMinus1),
          ),
          perlinLerp(
            u,
            perlinGrad(perlinP[AB + 1], x, yMinus1, zMinus1),
            perlinGrad(perlinP[BB + 1], xMinus1, yMinus1, zMinus1),
          ),
        ),
      );
    }
  }
  Object.freeze(ImprovedNoise.prototype);

  const SIMPLEX_GRAD3 = new Int8Array([
    1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0,
    -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1,
  ]);
  const SIMPLEX_GRAD4 = new Int8Array([
    0, 1, 1, 1, 0, 1, 1, -1, 0, 1, -1, 1, 0, 1, -1, -1, 0, -1, 1, 1, 0, -1, 1,
    -1, 0, -1, -1, 1, 0, -1, -1, -1, 1, 0, 1, 1, 1, 0, 1, -1, 1, 0, -1, 1, 1, 0,
    -1, -1, -1, 0, 1, 1, -1, 0, 1, -1, -1, 0, -1, 1, -1, 0, -1, -1, 1, 1, 0, 1,
    1, 1, 0, -1, 1, -1, 0, 1, 1, -1, 0, -1, -1, 1, 0, 1, -1, 1, 0, -1, -1, -1,
    0, 1, -1, -1, 0, -1, 1, 1, 1, 0, 1, 1, -1, 0, 1, -1, 1, 0, 1, -1, -1, 0, -1,
    1, 1, 0, -1, 1, -1, 0, -1, -1, 1, 0, -1, -1, -1, 0,
  ]);
  const F2 = 0.5 * (Math.sqrt(3.0) - 1.0);
  const G2 = (3.0 - Math.sqrt(3.0)) / 6.0;
  const F3 = 1.0 / 3.0;
  const G3 = 1.0 / 6.0;
  const F4 = (Math.sqrt(5.0) - 1.0) / 4.0;
  const G4 = (5.0 - Math.sqrt(5.0)) / 20.0;

  const dot2 = (gi3: number, x: number, y: number): number =>
    SIMPLEX_GRAD3[gi3] * x + SIMPLEX_GRAD3[gi3 + 1] * y;
  const dot3 = (gi3: number, x: number, y: number, z: number): number =>
    SIMPLEX_GRAD3[gi3] * x +
    SIMPLEX_GRAD3[gi3 + 1] * y +
    SIMPLEX_GRAD3[gi3 + 2] * z;
  const dot4 = (
    gi4: number,
    x: number,
    y: number,
    z: number,
    w: number,
  ): number =>
    SIMPLEX_GRAD4[gi4] * x +
    SIMPLEX_GRAD4[gi4 + 1] * y +
    SIMPLEX_GRAD4[gi4 + 2] * z +
    SIMPLEX_GRAD4[gi4 + 3] * w;

  type RandomSource =
    | {random: () => number}
    | (() => number)
    | number
    | undefined;

  function resolveSimplexRandomFn(rIn?: RandomSource): () => number {
    const r: RandomSource = rIn === undefined ? Math : rIn;
    if (typeof r === 'function') {
      return r;
    }
    if (typeof r === 'number') {
      let localSeed = Number.isFinite(r) ? r | 0 : 0;
      return (): number => {
        let t = (localSeed = (localSeed + 0x6d2b79f5) | 0);
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    if (r && typeof r === 'object' && typeof r.random === 'function') {
      return () => r.random();
    }
    return Math.random;
  }

  class SimplexNoise {
    declare p: Uint8Array;
    declare perm: Uint8Array;
    declare permMod12: Uint8Array;

    constructor(rIn?: RandomSource) {
      const randFn = resolveSimplexRandomFn(rIn);

      const p = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        const rv = Number(randFn());
        const unit = Number.isFinite(rv) ? ((rv % 1) + 1) % 1 : 0;
        p[i] = Math.floor(unit * 256) & 255;
      }
      const perm = new Uint8Array(512);
      const permMod12 = new Uint8Array(512);
      for (let i = 0; i < 512; i++) {
        const v = p[i & 255];
        perm[i] = v;
        permMod12[i] = v % 12;
      }
      this.p = p;
      this.perm = perm;
      this.permMod12 = permMod12;
    }

    noise(xin: number, yin: number): number {
      const xIn = Number(xin);
      const yIn = Number(yin);
      if (!Number.isFinite(xIn) || !Number.isFinite(yIn)) return 0;

      const perm = this.perm;
      const permMod12 = this.permMod12;
      const s = (xIn + yIn) * F2;
      const i = Math.floor(xIn + s);
      const j = Math.floor(yIn + s);
      const t = (i + j) * G2;
      const X0 = i - t;
      const Y0 = j - t;
      const x0 = xIn - X0;
      const y0 = yIn - Y0;

      const i1 = x0 > y0 ? 1 : 0;
      const j1 = x0 > y0 ? 0 : 1;

      const x1 = x0 - i1 + G2;
      const y1 = y0 - j1 + G2;
      const x2 = x0 - 1.0 + 2.0 * G2;
      const y2 = y0 - 1.0 + 2.0 * G2;

      const ii = i & 255;
      const jj = j & 255;
      const gi0 = permMod12[ii + perm[jj]] * 3;
      const gi1 = permMod12[ii + i1 + perm[jj + j1]] * 3;
      const gi2 = permMod12[ii + 1 + perm[jj + 1]] * 3;

      let n0 = 0;
      let t0 = 0.5 - x0 * x0 - y0 * y0;
      if (t0 >= 0) {
        t0 *= t0;
        n0 = t0 * t0 * dot2(gi0, x0, y0);
      }
      let n1 = 0;
      let t1 = 0.5 - x1 * x1 - y1 * y1;
      if (t1 >= 0) {
        t1 *= t1;
        n1 = t1 * t1 * dot2(gi1, x1, y1);
      }
      let n2 = 0;
      let t2 = 0.5 - x2 * x2 - y2 * y2;
      if (t2 >= 0) {
        t2 *= t2;
        n2 = t2 * t2 * dot2(gi2, x2, y2);
      }
      return 70.0 * (n0 + n1 + n2);
    }

    noise3d(xin: number, yin: number, zin: number): number {
      const xIn = Number(xin);
      const yIn = Number(yin);
      const zIn = Number(zin);
      if (
        !Number.isFinite(xIn) ||
        !Number.isFinite(yIn) ||
        !Number.isFinite(zIn)
      ) {
        return 0;
      }

      const perm = this.perm;
      const permMod12 = this.permMod12;
      const s = (xIn + yIn + zIn) * F3;
      const i = Math.floor(xIn + s);
      const j = Math.floor(yIn + s);
      const k = Math.floor(zIn + s);
      const t = (i + j + k) * G3;
      const x0 = xIn - (i - t);
      const y0 = yIn - (j - t);
      const z0 = zIn - (k - t);

      let i1: number;
      let j1: number;
      let k1: number;
      let i2: number;
      let j2: number;
      let k2: number;
      if (x0 >= y0) {
        if (y0 >= z0) {
          i1 = 1;
          j1 = 0;
          k1 = 0;
          i2 = 1;
          j2 = 1;
          k2 = 0;
        } else if (x0 >= z0) {
          i1 = 1;
          j1 = 0;
          k1 = 0;
          i2 = 1;
          j2 = 0;
          k2 = 1;
        } else {
          i1 = 0;
          j1 = 0;
          k1 = 1;
          i2 = 1;
          j2 = 0;
          k2 = 1;
        }
      } else if (y0 < z0) {
        i1 = 0;
        j1 = 0;
        k1 = 1;
        i2 = 0;
        j2 = 1;
        k2 = 1;
      } else if (x0 < z0) {
        i1 = 0;
        j1 = 1;
        k1 = 0;
        i2 = 0;
        j2 = 1;
        k2 = 1;
      } else {
        i1 = 0;
        j1 = 1;
        k1 = 0;
        i2 = 1;
        j2 = 1;
        k2 = 0;
      }

      const x1 = x0 - i1 + G3;
      const y1 = y0 - j1 + G3;
      const z1 = z0 - k1 + G3;
      const x2 = x0 - i2 + 2.0 * G3;
      const y2 = y0 - j2 + 2.0 * G3;
      const z2 = z0 - k2 + 2.0 * G3;
      const x3 = x0 - 1.0 + 3.0 * G3;
      const y3 = y0 - 1.0 + 3.0 * G3;
      const z3 = z0 - 1.0 + 3.0 * G3;

      const ii = i & 255;
      const jj = j & 255;
      const kk = k & 255;
      const gi0 = permMod12[ii + perm[jj + perm[kk]]] * 3;
      const gi1 = permMod12[ii + i1 + perm[jj + j1 + perm[kk + k1]]] * 3;
      const gi2 = permMod12[ii + i2 + perm[jj + j2 + perm[kk + k2]]] * 3;
      const gi3 = permMod12[ii + 1 + perm[jj + 1 + perm[kk + 1]]] * 3;

      let n0 = 0;
      let t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
      if (t0 >= 0) {
        t0 *= t0;
        n0 = t0 * t0 * dot3(gi0, x0, y0, z0);
      }
      let n1 = 0;
      let t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
      if (t1 >= 0) {
        t1 *= t1;
        n1 = t1 * t1 * dot3(gi1, x1, y1, z1);
      }
      let n2 = 0;
      let t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
      if (t2 >= 0) {
        t2 *= t2;
        n2 = t2 * t2 * dot3(gi2, x2, y2, z2);
      }
      let n3 = 0;
      let t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
      if (t3 >= 0) {
        t3 *= t3;
        n3 = t3 * t3 * dot3(gi3, x3, y3, z3);
      }
      return 32.0 * (n0 + n1 + n2 + n3);
    }

    noise4d(x: number, y: number, z: number, w: number): number {
      const xIn = Number(x);
      const yIn = Number(y);
      const zIn = Number(z);
      const wIn = Number(w);
      if (
        !Number.isFinite(xIn) ||
        !Number.isFinite(yIn) ||
        !Number.isFinite(zIn) ||
        !Number.isFinite(wIn)
      ) {
        return 0;
      }

      const perm = this.perm;
      const s = (xIn + yIn + zIn + wIn) * F4;
      const i = Math.floor(xIn + s);
      const j = Math.floor(yIn + s);
      const k = Math.floor(zIn + s);
      const l = Math.floor(wIn + s);
      const t = (i + j + k + l) * G4;
      const x0 = xIn - (i - t);
      const y0 = yIn - (j - t);
      const z0 = zIn - (k - t);
      const w0 = wIn - (l - t);

      const rankx = (x0 > y0 ? 1 : 0) + (x0 > z0 ? 1 : 0) + (x0 > w0 ? 1 : 0);
      const ranky = (x0 <= y0 ? 1 : 0) + (y0 > z0 ? 1 : 0) + (y0 > w0 ? 1 : 0);
      const rankz = (x0 <= z0 ? 1 : 0) + (y0 <= z0 ? 1 : 0) + (z0 > w0 ? 1 : 0);
      const rankw =
        (x0 <= w0 ? 1 : 0) + (y0 <= w0 ? 1 : 0) + (z0 <= w0 ? 1 : 0);

      const i1 = rankx >= 3 ? 1 : 0;
      const j1 = ranky >= 3 ? 1 : 0;
      const k1 = rankz >= 3 ? 1 : 0;
      const l1 = rankw >= 3 ? 1 : 0;
      const i2 = rankx >= 2 ? 1 : 0;
      const j2 = ranky >= 2 ? 1 : 0;
      const k2 = rankz >= 2 ? 1 : 0;
      const l2 = rankw >= 2 ? 1 : 0;
      const i3 = rankx >= 1 ? 1 : 0;
      const j3 = ranky >= 1 ? 1 : 0;
      const k3 = rankz >= 1 ? 1 : 0;
      const l3 = rankw >= 1 ? 1 : 0;

      const x1 = x0 - i1 + G4;
      const y1 = y0 - j1 + G4;
      const z1 = z0 - k1 + G4;
      const w1 = w0 - l1 + G4;
      const x2 = x0 - i2 + 2.0 * G4;
      const y2 = y0 - j2 + 2.0 * G4;
      const z2 = z0 - k2 + 2.0 * G4;
      const w2 = w0 - l2 + 2.0 * G4;
      const x3 = x0 - i3 + 3.0 * G4;
      const y3 = y0 - j3 + 3.0 * G4;
      const z3 = z0 - k3 + 3.0 * G4;
      const w3 = w0 - l3 + 3.0 * G4;
      const x4 = x0 - 1.0 + 4.0 * G4;
      const y4 = y0 - 1.0 + 4.0 * G4;
      const z4 = z0 - 1.0 + 4.0 * G4;
      const w4 = w0 - 1.0 + 4.0 * G4;

      const ii = i & 255;
      const jj = j & 255;
      const kk = k & 255;
      const ll = l & 255;
      const gi0 = (perm[ii + perm[jj + perm[kk + perm[ll]]]] & 31) * 4;
      const gi1 =
        (perm[ii + i1 + perm[jj + j1 + perm[kk + k1 + perm[ll + l1]]]] & 31) *
        4;
      const gi2 =
        (perm[ii + i2 + perm[jj + j2 + perm[kk + k2 + perm[ll + l2]]]] & 31) *
        4;
      const gi3 =
        (perm[ii + i3 + perm[jj + j3 + perm[kk + k3 + perm[ll + l3]]]] & 31) *
        4;
      const gi4 =
        (perm[ii + 1 + perm[jj + 1 + perm[kk + 1 + perm[ll + 1]]]] & 31) * 4;

      let n0 = 0;
      let t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0 - w0 * w0;
      if (t0 >= 0) {
        t0 *= t0;
        n0 = t0 * t0 * dot4(gi0, x0, y0, z0, w0);
      }
      let n1 = 0;
      let t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1 - w1 * w1;
      if (t1 >= 0) {
        t1 *= t1;
        n1 = t1 * t1 * dot4(gi1, x1, y1, z1, w1);
      }
      let n2 = 0;
      let t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2 - w2 * w2;
      if (t2 >= 0) {
        t2 *= t2;
        n2 = t2 * t2 * dot4(gi2, x2, y2, z2, w2);
      }
      let n3 = 0;
      let t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3 - w3 * w3;
      if (t3 >= 0) {
        t3 *= t3;
        n3 = t3 * t3 * dot4(gi3, x3, y3, z3, w3);
      }
      let n4 = 0;
      let t4 = 0.6 - x4 * x4 - y4 * y4 - z4 * z4 - w4 * w4;
      if (t4 >= 0) {
        t4 *= t4;
        n4 = t4 * t4 * dot4(gi4, x4, y4, z4, w4);
      }
      return 27.0 * (n0 + n1 + n2 + n3 + n4);
    }

    noise2D(x: number, y: number): number {
      return this.noise(x, y);
    }

    noise3D(x: number, y: number, z: number): number {
      return this.noise3d(x, y, z);
    }

    noise4D(x: number, y: number, z: number, w: number): number {
      return this.noise4d(x, y, z, w);
    }
  }
  Object.freeze(SimplexNoise.prototype);

  // =========================================================================
  // PBR Channel Packing (`roughnessMap` + `metalnessMap` -> ORM, `bumpMap` -> normal)
  // =========================================================================

  interface RawPbrPixels {
    buf: ArrayLike<number>;
    w: number;
    h: number;
    ch: number;
    isFloat: boolean;
    flipY: boolean;
  }

  const getPbrTexPixels = (t: unknown): RawPbrPixels | null => {
    if (!t || typeof t !== 'object') return null;
    // tslint:disable-next-line:no-any Heterogeneous DataTexture / CanvasTexture / VirtualCanvas.
    const tx = t as Record<string, any>;
    const img = tx.image;
    const vc = extractPixelsFromSource(img ?? tx);
    if (vc && img?._vc) {
      return {
        buf: vc.data,
        w: vc.width,
        h: vc.height,
        ch: 4,
        isFloat: false,
        flipY: Boolean(tx.flipY),
      };
    }
    const buf = img?.data;
    const w = Number(img?.width ?? tx.width) | 0;
    const h = Number(img?.height ?? tx.height) | 0;
    if (!buf || !(w > 0 && h > 0) || !buf.length) return null;
    const n = w * h;
    const f = tx.format;
    const ch =
      f === 1021 || f === 1024 || f === 1028 || buf.length === n
        ? 1
        : f === 1025 || f === 1030 || buf.length === n * 2
          ? 2
          : f === 1022 || buf.length === n * 3
            ? 3
            : 4;
    return {
      buf,
      w,
      h,
      ch,
      isFloat:
        tx.type === 1015 ||
        tx.type === 1016 ||
        buf instanceof Float32Array ||
        buf instanceof Float64Array,
      flipY: Boolean(tx.flipY),
    };
  };

  const samplePbrByte = (
    px: RawPbrPixels,
    u: number,
    v: number,
    comp: number,
  ): number => {
    const x = Math.min(px.w - 1, Math.max(0, (u * px.w) | 0));
    const row = Math.min(px.h - 1, Math.max(0, (v * px.h) | 0));
    const y = px.flipY ? px.h - 1 - row : row;
    const raw = Number(
      px.buf[(y * px.w + x) * px.ch + Math.min(comp, px.ch - 1)] ?? 0,
    );
    if (!Number.isFinite(raw)) return 0;
    const b = px.isFloat && raw <= 1 ? raw * 255 : raw;
    return b > 0 ? (b < 255 ? (b + 0.5) | 0 : 255) : 0;
  };

  const matProto =
    threeNs.MeshStandardMaterial?.prototype &&
    (Object.getPrototypeOf(threeNs.MeshStandardMaterial.prototype) ||
      threeNs.MeshStandardMaterial.prototype);
  if (matProto && typeof matProto._packPbr !== 'function') {
    // tslint:disable-next-line:no-any Bound to Material instance.
    matProto._packPbr = function (this: any): {
      mrUri?: string;
      normUri?: string;
      normScale?: number;
    } {
      let mrUri: string | undefined;
      if (
        (this.roughnessMap || this.metalnessMap) &&
        this.roughnessMap !== this.metalnessMap
      ) {
        const pr = getPbrTexPixels(this.roughnessMap);
        const pm = getPbrTexPixels(this.metalnessMap);
        if (pr || pm) {
          const w = Math.min(128, Math.max(pr?.w ?? 1, pm?.w ?? 1));
          const h = Math.min(128, Math.max(pr?.h ?? 1, pm?.h ?? 1));
          const out = new Uint8ClampedArray(w * h * 4);
          for (let y = 0; y < h; y++) {
            const v = (y + 0.5) / h;
            for (let x = 0; x < w; x++) {
              const u = (x + 0.5) / w;
              const o = (y * w + x) * 4;
              out[o] = 255;
              out[o + 1] = pr ? samplePbrByte(pr, u, v, 1) : 255;
              out[o + 2] = pm ? samplePbrByte(pm, u, v, 2) : 255;
              out[o + 3] = 255;
            }
          }
          mrUri = encodeRgbaToPngDataUri(out, w, h, false, true, 128).uri;
        }
      }

      let normUri: string | undefined;
      let normScale: number | undefined;
      if (!this.normalMap && this.bumpMap) {
        const pb = getPbrTexPixels(this.bumpMap);
        if (pb) {
          const bs = Number.isFinite(this.bumpScale) ? this.bumpScale : 1;
          const w = Math.min(128, pb.w);
          const h = Math.min(128, pb.h);
          const out = new Uint8ClampedArray(w * h * 4);
          const hAt = (ix: number, iy: number): number =>
            samplePbrByte(
              pb,
              ((((ix % w) + w) % w) + 0.5) / w,
              ((((iy % h) + h) % h) + 0.5) / h,
              0,
            ) / 255;
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
              const dx = (hAt(x + 1, y) - hAt(x - 1, y)) * bs * 2;
              const dy = (hAt(x, y + 1) - hAt(x, y - 1)) * bs * 2;
              const inv = 1 / Math.hypot(dx, dy, 1);
              const o = (y * w + x) * 4;
              out[o] = ((-dx * inv * 0.5 + 0.5) * 255 + 0.5) | 0;
              out[o + 1] = ((dy * inv * 0.5 + 0.5) * 255 + 0.5) | 0;
              out[o + 2] = ((inv * 0.5 + 0.5) * 255 + 0.5) | 0;
              out[o + 3] = 255;
            }
          }
          normUri = encodeRgbaToPngDataUri(out, w, h, false, true, 128).uri;
          normScale = 1;
        }
      }
      return {mrUri, normUri, normScale};
    };
  }

  let spriteAutoId = 0;
  const Vector2 = threeNs.Vector2;
  const PlaneGeometry = threeNs.PlaneGeometry;
  const Mesh = threeNs.Mesh;
  const Material = threeNs.MeshStandardMaterial || threeNs.Material;

  class SpriteMaterial extends Material {
    // tslint:disable-next-line:no-any Heterogeneous Three.js material options.
    rotation!: number;
    sizeAttenuation!: boolean;
    isSpriteMaterial!: boolean;
    // tslint:disable-next-line:no-any Heterogeneous Three.js material options.
    constructor(params: Record<string, any> = {}) {
      super({
        roughness: 0.85,
        metalness: 0,
        side: 2,
        transparent: params.transparent ?? true,
        ...params,
      });
      this.isSpriteMaterial = true;
      const rot = Number(params.rotation);
      this.rotation = Number.isFinite(rot) ? rot : 0;
      this.sizeAttenuation = params.sizeAttenuation !== false;
      if (params.emissive === undefined) {
        this.emissive = this.color.clone();
        this.emissiveIntensity = 0.35;
        if (this.map && !this.emissiveMap) this.emissiveMap = this.map;
      }
    }

    clone(): SpriteMaterial {
      return new SpriteMaterial({
        ...this,
        emissive: this._em ? this.emissive : undefined,
      });
    }
  }

  class Sprite extends Mesh {
    isSprite!: boolean;
    // tslint:disable-next-line:no-any Dynamic Vector2 instance from threeNs.
    center!: any;
    _autoNamed?: boolean;
    _noBillboard?: boolean;
    _bakedOwner?: Sprite;
    _bakedKey?: string;
    // tslint:disable-next-line:no-any Material instance or options bag.
    constructor(material?: any) {
      super(
        new PlaneGeometry(1, 1),
        material instanceof Material
          ? material
          : new SpriteMaterial(material || {}),
      );
      this.isSprite = true;
      this.center = new Vector2(0.5, 0.5);
      this.userData = {xr: {billboard: 'spherical'}};
    }

    copy(source: Sprite, recursive?: boolean): this {
      super.copy(source, recursive);
      this.center.copy(source.center);
      this._autoNamed = Boolean(source._autoNamed);
      this._noBillboard = Boolean(source._noBillboard);
      this._bakedOwner = undefined;
      return this;
    }

    _cloneCustom(): Sprite {
      const c = new Sprite(this.material);
      c.center.copy(this.center);
      c._autoNamed = Boolean(this._autoNamed);
      c._noBillboard = Boolean(this._noBillboard);
      return c;
    }

    _bakeAuthorGeometry(): void {
      if (this._bakedOwner !== this) {
        if (!this.name || this._autoNamed) {
          this.name = `Sprite_${++spriteAutoId}`;
          this._autoNamed = true;
        }
        this._bakedOwner = this;
      } else if (!this.name) {
        this.name = `Sprite_${++spriteAutoId}`;
        this._autoNamed = true;
      }
      const rawBb = this.userData?.xr?.billboard;
      if (rawBb === false || rawBb === null) {
        this._noBillboard = true;
        delete this.userData.xr.billboard;
        if (Object.keys(this.userData.xr).length === 0) delete this.userData.xr;
      } else {
        if (typeof rawBb === 'string' || rawBb === true) {
          this._noBillboard = false;
        }
        if (!this._noBillboard) {
          if (!this.userData || typeof this.userData !== 'object') {
            this.userData = {xr: {billboard: 'spherical'}};
          } else if (
            !this.userData.xr ||
            typeof this.userData.xr !== 'object'
          ) {
            this.userData.xr = {billboard: 'spherical'};
          } else if (this.userData.xr.billboard === undefined) {
            this.userData.xr.billboard = 'spherical';
          }
        }
      }
      const cx = Number.isFinite(this.center?.x) ? this.center.x : 0.5;
      const cy = Number.isFinite(this.center?.y) ? this.center.y : 0.5;
      const rotRaw = Number(this.material?.rotation);
      const rot = Number.isFinite(rotRaw) ? rotRaw : 0;
      const key = `${cx},${cy},${rot}`;
      if (
        this._bakedKey !== key &&
        (this._bakedKey !== undefined || cx !== 0.5 || cy !== 0.5 || rot !== 0)
      ) {
        const geo = new PlaneGeometry(1, 1);
        const arr = geo.attributes.position?.array as Float32Array | undefined;
        const ox = 0.5 - cx;
        const oy = 0.5 - cy;
        const cr = Math.cos(rot);
        const sr = Math.sin(rot);
        if (arr) {
          for (let i = 0; i < arr.length; i += 3) {
            const px = arr[i]! + ox;
            const py = arr[i + 1]! + oy;
            arr[i] = px * cr - py * sr;
            arr[i + 1] = px * sr + py * cr;
          }
          geo.boundingBox = null;
          geo.boundingSphere = null;
        }
        geo.__baked = true;
        this._bakedKey = key;
        this.geometry = geo;
      }
    }
  }

  Object.freeze(SpriteMaterial.prototype);
  Object.freeze(Sprite.prototype);

  // =========================================================================
  // A6: 2D Curves & Exportable Scene Helpers
  // =========================================================================
  if (Vector2?.prototype) {
    // tslint:disable-next-line:no-any Dynamic Vector2 prototype methods.
    const vp: any = Vector2.prototype;
    const def = (k: string, fn: Function) => {
      if (typeof vp[k] !== 'function') vp[k] = fn;
    };
    def('length', function (this: {x: number; y: number}) {
      return Math.hypot(this.x, this.y);
    });
    // tslint:disable-next-line:no-any Dynamic Vector2 instance.
    def('normalize', function (this: any) {
      return this.divideScalar(Math.hypot(this.x, this.y) || 1);
    });
    // tslint:disable-next-line:no-any Dynamic Vector2 instances.
    def('distanceTo', function (this: any, v: any) {
      return Math.hypot(this.x - (v?.x || 0), this.y - (v?.y || 0));
    });
    // tslint:disable-next-line:no-any Dynamic Vector2 instances.
    def('dot', function (this: any, v: any) {
      return this.x * (v?.x || 0) + this.y * (v?.y || 0);
    });
    // tslint:disable-next-line:no-any Dynamic Vector2 instances.
    def('lerp', function (this: any, v: any, a: number) {
      const t = Number(a) || 0;
      return this.set(
        this.x + ((v?.x || 0) - this.x) * t,
        this.y + ((v?.y || 0) - this.y) * t,
      );
    });
    // tslint:disable-next-line:no-any Dynamic Vector2 instances.
    def('lerpVectors', function (this: any, v1: any, v2: any, a: number) {
      const t = Number(a) || 0;
      const x1 = v1?.x || 0;
      const y1 = v1?.y || 0;
      return this.set(
        x1 + ((v2?.x || 0) - x1) * t,
        y1 + ((v2?.y || 0) - y1) * t,
      );
    });
    // tslint:disable-next-line:no-any Dynamic Vector2 instances.
    def('equals', function (this: any, v: any) {
      return Boolean(v) && v.x === this.x && v.y === this.y;
    });
  }


  // tslint:disable-next-line:no-any Coerce Vector2-like object to fresh Vector2.
  const toV2 = (v: any): any => new Vector2(finNum(v?.x), finNum(v?.y));

  class Curve2 {
    type!: string;
    arcLengthDivisions!: number;
    _lenCache!: number[] | null;

    constructor(type = 'Curve') {
      this.type = type;
      this.arcLengthDivisions = 200;
      this._lenCache = null;
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 target.
    getPoint(_t: number, target: any = new Vector2()): any {
      return target.set(0, 0);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 target.
    getPointAt(u: number, target?: any): any {
      return this.getPoint(this.getUtoTMapping(u), target);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 array.
    getPoints(divisions = 5): any[] {
      const divs = Math.max(
        1,
        Math.min(1024, Math.floor(finNum(divisions, 5))),
      );
      const pts = [];
      for (let d = 0; d <= divs; d++) pts.push(this.getPoint(d / divs));
      return pts;
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 array.
    getSpacedPoints(divisions = 5): any[] {
      const divs = Math.max(
        1,
        Math.min(1024, Math.floor(finNum(divisions, 5))),
      );
      const pts = [];
      for (let d = 0; d <= divs; d++) pts.push(this.getPointAt(d / divs));
      return pts;
    }

    getLength(): number {
      const lens = this.getLengths();
      return lens[lens.length - 1] || 0;
    }

    getLengths(divisions = this.arcLengthDivisions): number[] {
      const divs = Math.max(
        1,
        Math.min(2048, Math.floor(finNum(divisions, 200))),
      );
      if (this._lenCache && this._lenCache.length === divs + 1) {
        return this._lenCache;
      }
      const cache = [0];
      let sum = 0;
      let prev = this.getPoint(0);
      for (let p = 1; p <= divs; p++) {
        const cur = this.getPoint(p / divs);
        sum += Math.hypot(
          finNum(cur.x) - finNum(prev.x),
          finNum(cur.y) - finNum(prev.y),
          finNum(cur.z) - finNum(prev.z),
        );
        cache.push(sum);
        prev = cur;
      }
      if (divs === this.arcLengthDivisions) this._lenCache = cache;
      return cache;
    }

    updateArcLengths(): void {
      this._lenCache = null;
      this.getLengths();
    }

    getUtoTMapping(u: number, distance?: number): number {
      const arcLengths = this.getLengths();
      const il = arcLengths.length;
      const total = arcLengths[il - 1] || 0;
      if (total <= 0 || il < 2) return clamp01(u);
      const targetLen =
        distance !== undefined && Number.isFinite(Number(distance))
          ? Math.max(0, Math.min(total, Number(distance)))
          : clamp01(u) * total;
      let low = 0;
      let high = il - 1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        const diff = arcLengths[mid]! - targetLen;
        if (diff < 0) low = mid + 1;
        else if (diff > 0) high = mid - 1;
        else return mid / (il - 1);
      }
      const idx = Math.max(0, low - 1);
      const before = arcLengths[idx]!;
      const segLen = (arcLengths[idx + 1] ?? total) - before;
      return (
        (idx + (segLen > 1e-12 ? (targetLen - before) / segLen : 0)) / (il - 1)
      );
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 target.
    getTangent(t: number, target?: any): any {
      const s = clamp01(t);
      const pt1 = this.getPoint(Math.max(0, s - 1e-4));
      const pt2 = this.getPoint(Math.min(1, s + 1e-4));
      const dx = finNum(pt2.x) - finNum(pt1.x);
      const dy = finNum(pt2.y) - finNum(pt1.y);
      if ('z' in pt1 || target?.isVector3) {
        const dz = finNum(pt2.z) - finNum(pt1.z);
        const l = Math.hypot(dx, dy, dz) || 1;
        return (target || new Vector3()).set(dx / l, dy / l, dz / l);
      }
      const l = Math.hypot(dx, dy) || 1;
      return (target || new Vector2()).set(dx / l, dy / l);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 target.
    getTangentAt(u: number, target?: any): any {
      return this.getTangent(this.getUtoTMapping(u), target);
    }

    clone(): this {
      // tslint:disable-next-line:no-any Polymorphic curve constructor.
      return new (this.constructor as any)().copy(this);
    }

    copy(src: this): this {
      if (!src || typeof src !== 'object') return this;
      // tslint:disable-next-line:no-any Generic deep copy for Curve2 subclasses.
      const s = src as any;
      // tslint:disable-next-line:no-any Generic deep copy for Curve2 subclasses.
      const d = this as any;
      for (const k of Object.keys(s)) {
        if (k === 'type' || k.startsWith('is')) continue;
        if (k.startsWith('_')) {
          d[k] = null;
          continue;
        }
        const val = s[k];
        if (Array.isArray(val)) {
          d[k] = val.map((it) =>
            it?.clone
              ? it.clone()
              : it && typeof it === 'object' && 'x' in it
                ? toV2(it)
                : it,
          );
        } else if (val?.clone) {
          d[k] = val.clone();
        } else if (val && typeof val === 'object' && 'x' in val) {
          d[k] = toV2(val);
        } else {
          d[k] = val;
        }
      }
      return this;
    }
  }

  class LineCurve extends Curve2 {
    isLineCurve!: boolean;
    // tslint:disable-next-line:no-any Dynamic Vector2 endpoints.
    v1!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 endpoints.
    v2!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 endpoints.
    constructor(v1?: any, v2?: any) {
      super('LineCurve');
      this.isLineCurve = true;
      this.v1 = toV2(v1);
      this.v2 = toV2(v2);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2 target.
    override getPoint(t: number, target: any = new Vector2()): any {
      const s = finNum(t, 0);
      const x1 = finNum(this.v1.x);
      const y1 = finNum(this.v1.y);
      return s === 1
        ? target.set(finNum(this.v2.x), finNum(this.v2.y))
        : target.set(
            x1 + (finNum(this.v2.x) - x1) * s,
            y1 + (finNum(this.v2.y) - y1) * s,
          );
    }

    // tslint:disable-next-line:no-any Dynamic Vector2 target.
    override getPointAt(u: number, target: any = new Vector2()): any {
      return this.getPoint(clamp01(u), target);
    }
  }

  class QuadraticBezierCurve extends Curve2 {
    isQuadraticBezierCurve!: boolean;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    v0!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    v1!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    v2!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    constructor(v0?: any, v1?: any, v2?: any) {
      super('QuadraticBezierCurve');
      this.isQuadraticBezierCurve = true;
      this.v0 = toV2(v0);
      this.v1 = toV2(v1);
      this.v2 = toV2(v2);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2 target.
    override getPoint(t: number, target: any = new Vector2()): any {
      const s = clamp01(t);
      const m = 1 - s;
      return target.set(
        m * m * finNum(this.v0.x) +
          2 * m * s * finNum(this.v1.x) +
          s * s * finNum(this.v2.x),
        m * m * finNum(this.v0.y) +
          2 * m * s * finNum(this.v1.y) +
          s * s * finNum(this.v2.y),
      );
    }
  }

  class CubicBezierCurve extends Curve2 {
    isCubicBezierCurve!: boolean;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    v0!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    v1!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    v2!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    v3!: any;
    // tslint:disable-next-line:no-any Dynamic Vector2 control points.
    constructor(v0?: any, v1?: any, v2?: any, v3?: any) {
      super('CubicBezierCurve');
      this.isCubicBezierCurve = true;
      this.v0 = toV2(v0);
      this.v1 = toV2(v1);
      this.v2 = toV2(v2);
      this.v3 = toV2(v3);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2 target.
    override getPoint(t: number, target: any = new Vector2()): any {
      const s = clamp01(t);
      const m = 1 - s;
      const m2 = m * m;
      const s2 = s * s;
      return target.set(
        m2 * m * finNum(this.v0.x) +
          3 * m2 * s * finNum(this.v1.x) +
          3 * m * s2 * finNum(this.v2.x) +
          s2 * s * finNum(this.v3.x),
        m2 * m * finNum(this.v0.y) +
          3 * m2 * s * finNum(this.v1.y) +
          3 * m * s2 * finNum(this.v2.y) +
          s2 * s * finNum(this.v3.y),
      );
    }
  }

  class SplineCurve extends Curve2 {
    isSplineCurve!: boolean;
    // tslint:disable-next-line:no-any Dynamic Vector2 knot list.
    points!: any[];
    // tslint:disable-next-line:no-any Dynamic Vector2 knot list.
    constructor(points: any[] = []) {
      super('SplineCurve');
      this.isSplineCurve = true;
      this.points = Array.isArray(points) ? points : [];
    }

    // tslint:disable-next-line:no-any Dynamic Vector2 target.
    override getPoint(t: number, target: any = new Vector2()): any {
      const pts = this.points;
      const n = Array.isArray(pts) ? pts.length : 0;
      if (n === 0) return target.set(0, 0);
      if (n === 1) return target.set(finNum(pts[0]?.x), finNum(pts[0]?.y));
      const p = (n - 1) * clamp01(t);
      let k = Math.floor(p);
      let w = p - k;
      if (k >= n - 1) {
        k = n - 2;
        w = 1;
      }
      const p0 = pts[k === 0 ? 0 : k - 1];
      const p1 = pts[k];
      const p2 = pts[k + 1];
      const p3 = pts[k > n - 3 ? n - 1 : k + 2];
      const w2 = w * w;
      const w3 = w2 * w;
      const cr = (v0: number, v1: number, v2: number, v3: number) =>
        0.5 *
        (2 * v1 +
          (v2 - v0) * w +
          (2 * v0 - 5 * v1 + 4 * v2 - v3) * w2 +
          (3 * v1 - v0 - 3 * v2 + v3) * w3);
      return target.set(
        cr(finNum(p0?.x), finNum(p1?.x), finNum(p2?.x), finNum(p3?.x)),
        cr(finNum(p0?.y), finNum(p1?.y), finNum(p2?.y), finNum(p3?.y)),
      );
    }
  }

  class EllipseCurve extends Curve2 {
    isEllipseCurve!: boolean;
    aX!: number;
    aY!: number;
    xRadius!: number;
    yRadius!: number;
    aStartAngle!: number;
    aEndAngle!: number;
    aClockwise!: boolean;
    aRotation!: number;

    constructor(
      aX = 0,
      aY = 0,
      xRadius = 1,
      yRadius = 1,
      aStartAngle = 0,
      aEndAngle = Math.PI * 2,
      aClockwise = false,
      aRotation = 0,
    ) {
      super('EllipseCurve');
      this.isEllipseCurve = true;
      this.aX = finNum(aX, 0);
      this.aY = finNum(aY, 0);
      this.xRadius = finNum(xRadius, 1);
      this.yRadius = finNum(yRadius, 1);
      this.aStartAngle = finNum(aStartAngle, 0);
      this.aEndAngle = finNum(aEndAngle, Math.PI * 2);
      this.aClockwise = Boolean(aClockwise);
      this.aRotation = finNum(aRotation, 0);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2 target.
    override getPoint(t: number, target: any = new Vector2()): any {
      const twoPi = Math.PI * 2;
      const start = finNum(this.aStartAngle, 0);
      let delta = finNum(this.aEndAngle, twoPi) - start;
      if (Math.abs(delta) >= 1e-9) {
        delta = ((delta % twoPi) + twoPi) % twoPi;
        if (delta < 1e-9) delta = twoPi;
        if (this.aClockwise) delta = delta === twoPi ? -twoPi : delta - twoPi;
      } else {
        delta = 0;
      }
      const angle = start + clamp01(t) * delta;
      const tx = finNum(this.xRadius, 1) * Math.cos(angle);
      const ty = finNum(this.yRadius, 1) * Math.sin(angle);
      const rot = finNum(this.aRotation, 0);
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      return target.set(
        this.aX + tx * cos - ty * sin,
        this.aY + tx * sin + ty * cos,
      );
    }
  }

  class ArcCurve extends EllipseCurve {
    isArcCurve!: boolean;
    constructor(
      aX = 0,
      aY = 0,
      aRadius = 1,
      aStartAngle = 0,
      aEndAngle = Math.PI * 2,
      aClockwise = false,
    ) {
      super(aX, aY, aRadius, aRadius, aStartAngle, aEndAngle, aClockwise, 0);
      this.type = 'ArcCurve';
      this.isArcCurve = true;
    }
  }

  class CurvePath extends Curve2 {
    isCurvePath!: boolean;
    // tslint:disable-next-line:no-any Heterogeneous 2D/3D sub-curves.
    curves!: any[];
    autoClose!: boolean;
    _curveLens!: number[] | null;

    constructor() {
      super('CurvePath');
      this.isCurvePath = true;
      this.curves = [];
      this.autoClose = false;
      this._curveLens = null;
    }

    // tslint:disable-next-line:no-any Sub-curve instance.
    add(curve: any): this {
      if (curve && typeof curve.getPoint === 'function') {
        this.curves.push(curve);
        this._curveLens = null;
        this._lenCache = null;
      }
      return this;
    }

    closePath(): this {
      if (this.curves.length === 0) return this;
      const s = this.curves[0].getPoint(0);
      const e = this.curves[this.curves.length - 1].getPoint(1);
      const is3D = Boolean(s && ('z' in s || s.isVector3));
      if (
        Math.hypot(
          finNum(s?.x) - finNum(e?.x),
          finNum(s?.y) - finNum(e?.y),
          is3D ? finNum(s?.z) - finNum(e?.z) : 0,
        ) > 1e-6
      ) {
        const L3 = threeNs.LineCurve3;
        this.add(is3D && L3 ? new L3(e, s) : new LineCurve(e, s));
      }
      return this;
    }

    getCurveLengths(): number[] {
      if (this._curveLens && this._curveLens.length === this.curves.length) {
        return this._curveLens;
      }
      const lengths: number[] = [];
      let sums = 0;
      for (const c of this.curves) {
        let len = 0;
        if (typeof c?.getLength === 'function') {
          len = finNum(c.getLength(), 0);
        } else if (typeof c?.getPoints === 'function') {
          const pts = c.getPoints(32);
          for (let i = 1; i < pts.length; i++) {
            len += Math.hypot(
              finNum(pts[i]?.x) - finNum(pts[i - 1]?.x),
              finNum(pts[i]?.y) - finNum(pts[i - 1]?.y),
              finNum(pts[i]?.z) - finNum(pts[i - 1]?.z),
            );
          }
        }
        sums += len;
        lengths.push(sums);
      }
      this._curveLens = lengths;
      return lengths;
    }

    override getLength(): number {
      const lens = this.getCurveLengths();
      return lens[lens.length - 1] || 0;
    }

    override updateArcLengths(): void {
      this._curveLens = null;
      this._lenCache = null;
      for (const c of this.curves) c?.updateArcLengths?.();
      this.getCurveLengths();
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 target.
    override getPoint(t: number, optionalTarget?: any): any {
      if (this.curves.length === 0) {
        return (optionalTarget || new Vector2()).set(0, 0);
      }
      const lens = this.getCurveLengths();
      const total = lens[lens.length - 1] || 0;
      if (total <= 1e-12) return this.curves[0].getPoint(0, optionalTarget);
      const d = clamp01(t) * total;
      for (let i = 0; i < lens.length; i++) {
        if (d <= lens[i]! || i === lens.length - 1) {
          const prev = i > 0 ? lens[i - 1]! : 0;
          const subLen = lens[i]! - prev;
          const u = subLen > 1e-12 ? (d - prev) / subLen : 0;
          const c = this.curves[i];
          return typeof c.getPointAt === 'function'
            ? c.getPointAt(u, optionalTarget)
            : c.getPoint(u, optionalTarget);
        }
      }
      return this.curves[this.curves.length - 1].getPoint(1, optionalTarget);
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 array.
    override getPoints(divisions = 12): any[] {
      const divs = Math.max(
        1,
        Math.min(1024, Math.floor(finNum(divisions, 12))),
      );
      const points = [];
      // tslint:disable-next-line:no-any Previous point for deduplication.
      let last: any = null;
      for (const curve of this.curves) {
        const res = curve?.isEllipseCurve
          ? divs * 2
          : curve?.isLineCurve ||
              curve instanceof (threeNs.LineCurve3 || Function)
            ? 1
            : curve?.isSplineCurve && Array.isArray(curve.points)
              ? divs * Math.max(1, curve.points.length)
              : divs;
        for (const pt of curve.getPoints(Math.min(1024, res))) {
          if (
            last &&
            Math.hypot(
              finNum(last.x) - finNum(pt.x),
              finNum(last.y) - finNum(pt.y),
              finNum(last.z) - finNum(pt.z),
            ) < 1e-6
          ) {
            continue;
          }
          points.push(pt);
          last = pt;
        }
      }
      if (this.autoClose && points.length > 1) {
        const first = points[0];
        if (
          Math.hypot(
            finNum(last.x) - finNum(first.x),
            finNum(last.y) - finNum(first.y),
            finNum(last.z) - finNum(first.z),
          ) > 1e-6
        ) {
          points.push(first.clone ? first.clone() : first);
        }
      }
      return points;
    }

    // tslint:disable-next-line:no-any Dynamic Vector2/Vector3 array.
    override getSpacedPoints(divisions = 40): any[] {
      const divs = Math.max(
        1,
        Math.min(1024, Math.floor(finNum(divisions, 40))),
      );
      const pts = [];
      for (let i = 0; i <= divs; i++) pts.push(this.getPoint(i / divs));
      if (this.autoClose && pts.length > 0) {
        pts.push(pts[0].clone ? pts[0].clone() : pts[0]);
      }
      return pts;
    }
  }

  const BufferAttribute = threeNs.BufferAttribute;
  const Object3D = threeNs.Object3D;
  const Line = threeNs.Line;
  const LineSegments = threeNs.LineSegments;
  const LineBasicMaterial = threeNs.LineBasicMaterial;
  const MeshBasicMaterial = threeNs.MeshBasicMaterial;
  const ConeGeometry = threeNs.ConeGeometry;
  const Color = threeNs.Color;

  // tslint:disable-next-line:no-any Copy common Object3D state onto cloned helper.
  const copyObjBase = (
    dst: any,
    src: any,
    skipKids: number,
    recursive: boolean,
  ) => {
    dst.name = src.name;
    dst.position.copy(src.position);
    dst.quaternion.copy(src.quaternion);
    dst.scale.copy(src.scale);
    dst.visible = src.visible;
    dst.castShadow = src.castShadow;
    dst.receiveShadow = src.receiveShadow;
    try {
      dst.userData = JSON.parse(JSON.stringify(src.userData || {}));
    } catch {
      dst.userData = {...(src.userData || {})};
    }
    if (recursive && Array.isArray(src.children)) {
      for (let i = skipKids; i < src.children.length; i++) {
        dst.add(src.children[i].clone(true));
      }
    }
    return dst;
  };

  // tslint:disable-next-line:no-any Segment-pair BufferGeometry builder.
  const segPairGeo = (coords: number[]): any => {
    const g = new BufferGeometry();
    g.setAttribute(
      'position',
      new BufferAttribute(new Float32Array(coords), 3),
    );
    g.__isSegmentPairs = true;
    return g;
  };

  const boxWireEdges = [
    0, 1, 1, 3, 3, 2, 2, 0, 4, 5, 5, 7, 7, 6, 6, 4, 0, 4, 1, 5, 3, 7, 2, 6,
  ];
  // tslint:disable-next-line:no-any 12-edge AABB wireframe BufferGeometry builder.
  const boxWireGeo = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
  ): any => {
    if (
      !Number.isFinite(x0 + y0 + z0 + x1 + y1 + z1) ||
      x1 < x0 ||
      y1 < y0 ||
      z1 < z0
    ) {
      return new BufferGeometry();
    }
    const coords: number[] = [];
    for (const c of boxWireEdges) {
      coords.push(c & 1 ? x1 : x0, c & 2 ? y1 : y0, c & 4 ? z1 : z0);
    }
    return segPairGeo(coords);
  };

  class GridHelper extends LineSegments {
    type!: string;
    isGridHelper!: boolean;
    _size!: number;
    _divisions!: number;
    // tslint:disable-next-line:no-any Optional distinct center-crosshair child LineSegments.
    _centerLines?: any;
    _internalKids!: number;

    constructor(
      size = 10,
      divisions = 10,
      // tslint:disable-next-line:no-any Color hex, string, or Color instance.
      color1: any = 0x444444,
      // tslint:disable-next-line:no-any Color hex, string, or Color instance.
      color2: any = 0x888888,
    ) {
      const sz = Math.max(1e-4, Math.abs(finNum(size, 10)));
      const divs = Math.max(
        1,
        Math.min(256, Math.floor(finNum(divisions, 10))),
      );
      const c1 = new Color(color1 ?? 0x444444);
      const c2 = new Color(color2 ?? 0x888888);
      const half = sz * 0.5;
      const step = sz / divs;
      const split =
        divs % 2 === 0 && c1.getHex() !== c2.getHex() ? divs >> 1 : -1;
      const minor: number[] = [];
      const major: number[] = [];
      for (let i = 0, k = -half; i <= divs; i++, k += step) {
        (i === split ? major : minor).push(
          -half,
          0,
          k,
          half,
          0,
          k,
          k,
          0,
          -half,
          k,
          0,
          half,
        );
      }
      super(
        segPairGeo(minor.length ? minor : major),
        new LineBasicMaterial({color: minor.length ? c2 : c1}),
      );
      this.type = 'GridHelper';
      this.isGridHelper = true;
      this._size = sz;
      this._divisions = divs;
      this._internalKids = 0;
      if (major.length && minor.length) {
        const cl = new LineSegments(
          segPairGeo(major),
          new LineBasicMaterial({color: c1}),
        );
        this._centerLines = cl;
        this._internalKids = 1;
        this.add(cl);
      }
    }

    override _bakeAuthorGeometry(): void {
      if (this._centerLines?.material && this.material) {
        this._centerLines.material.transparent = this.material.transparent;
        this._centerLines.material.opacity = this.material.opacity;
      }
      super._bakeAuthorGeometry();
    }

    override clone(recursive = true): this {
      const c = new GridHelper(
        this._size,
        this._divisions,
        this._centerLines
          ? this._centerLines.material.color
          : this.material.color,
        this.material.color,
      );
      c.material.transparent = this.material.transparent;
      c.material.opacity = this.material.opacity;
      return copyObjBase(c, this, this._internalKids, recursive);
    }

    dispose(): void {}
  }

  class AxesHelper extends LineSegments {
    type!: string;
    isAxesHelper!: boolean;
    _size!: number;
    // tslint:disable-next-line:no-any +Y and +Z child LineSegments.
    _yAxis!: any;
    // tslint:disable-next-line:no-any +Y and +Z child LineSegments.
    _zAxis!: any;

    constructor(size = 1) {
      const s = Math.max(1e-4, Math.abs(finNum(size, 1)));
      super(
        segPairGeo([0, 0, 0, s, 0, 0]),
        new LineBasicMaterial({color: 0xff3300}),
      );
      this.type = 'AxesHelper';
      this.isAxesHelper = true;
      this._size = s;
      this._yAxis = new LineSegments(
        segPairGeo([0, 0, 0, 0, s, 0]),
        new LineBasicMaterial({color: 0x33ff00}),
      );
      this._zAxis = new LineSegments(
        segPairGeo([0, 0, 0, 0, 0, s]),
        new LineBasicMaterial({color: 0x0088ff}),
      );
      this.add(this._yAxis);
      this.add(this._zAxis);
    }

    // tslint:disable-next-line:no-any Color hex, string, or Color instance.
    setColors(xColor: any, yColor: any, zColor: any): this {
      this.material.color.set(xColor);
      this._yAxis.material.color.set(yColor);
      this._zAxis.material.color.set(zColor);
      return this;
    }

    override _bakeAuthorGeometry(): void {
      for (const ch of [this._yAxis, this._zAxis]) {
        if (ch?.material && this.material) {
          ch.material.transparent = this.material.transparent;
          ch.material.opacity = this.material.opacity;
        }
      }
      super._bakeAuthorGeometry();
    }

    override clone(recursive = true): this {
      const c = new AxesHelper(this._size).setColors(
        this.material.color,
        this._yAxis.material.color,
        this._zAxis.material.color,
      );
      c.material.transparent = this.material.transparent;
      c.material.opacity = this.material.opacity;
      return copyObjBase(c, this, 2, recursive);
    }

    dispose(): void {}
  }

  class ArrowHelper extends Object3D {
    type!: string;
    isArrowHelper!: boolean;
    // tslint:disable-next-line:no-any Shaft Line child.
    line!: any;
    // tslint:disable-next-line:no-any Head Cone Mesh child.
    cone!: any;

    constructor(
      // tslint:disable-next-line:no-any Direction Vector3.
      dir: any = new Vector3(0, 0, 1),
      // tslint:disable-next-line:no-any Origin Vector3.
      origin: any = new Vector3(0, 0, 0),
      length = 1,
      // tslint:disable-next-line:no-any Color hex, string, or Color instance.
      color: any = 0xffff00,
      headLength?: number,
      headWidth?: number,
    ) {
      super();
      this.type = 'ArrowHelper';
      this.isArrowHelper = true;
      this.position.set(
        finNum(origin?.x),
        finNum(origin?.y),
        finNum(origin?.z),
      );
      const lg = new BufferGeometry();
      lg.setAttribute(
        'position',
        new BufferAttribute(new Float32Array([0, 0, 0, 0, 1, 0]), 3),
      );
      this.line = new Line(lg, new LineBasicMaterial({color}));
      this.cone = new Mesh(
        new ConeGeometry(0.5, 1, 8).translate(0, -0.5, 0),
        new MeshBasicMaterial({color}),
      );
      this.add(this.line);
      this.add(this.cone);
      this.setDirection(dir).setLength(length, headLength, headWidth);
    }

    // tslint:disable-next-line:no-any Direction Vector3.
    setDirection(dir: any): this {
      const dx = finNum(dir?.x, 0);
      const dy = finNum(dir?.y, 0);
      const dz = finNum(dir?.z, 1);
      const len = Math.hypot(dx, dy, dz);
      const nx = len > 1e-9 ? dx / len : 0;
      const ny = len > 1e-9 ? dy / len : 1;
      const nz = len > 1e-9 ? dz / len : 0;
      if (ny > 0.99999) this.quaternion.set(0, 0, 0, 1);
      else if (ny < -0.99999) this.quaternion.set(1, 0, 0, 0);
      else {
        this.quaternion.setFromAxisAngle(
          new Vector3(nz, 0, -nx).normalize(),
          Math.acos(Math.max(-1, Math.min(1, ny))),
        );
      }
      return this;
    }

    setLength(length: number, headLength?: number, headWidth?: number): this {
      const len = Math.max(1e-4, Math.abs(finNum(length, 1)));
      const hl =
        headLength !== undefined && Number.isFinite(Number(headLength))
          ? Math.max(1e-4, Math.abs(Number(headLength)))
          : 0.2 * len;
      const hw =
        headWidth !== undefined && Number.isFinite(Number(headWidth))
          ? Math.max(1e-4, Math.abs(Number(headWidth)))
          : 0.2 * hl;
      this.line.scale.set(1, Math.max(1e-4, len - hl), 1);
      this.line.updateMatrix?.();
      this.cone.scale.set(hw, hl, hw);
      this.cone.position.set(0, len, 0);
      this.cone.updateMatrix?.();
      return this;
    }

    // tslint:disable-next-line:no-any Color hex, string, or Color instance.
    setColor(color: any): this {
      this.line.material.color.set(color);
      this.cone.material.color.set(color);
      return this;
    }

    override clone(recursive = true): this {
      const c = new ArrowHelper();
      c.line.scale.copy(this.line.scale);
      c.cone.scale.copy(this.cone.scale);
      c.cone.position.copy(this.cone.position);
      c.setColor(this.cone.material.color);
      c.line.material.transparent = this.line.material.transparent;
      c.line.material.opacity = this.line.material.opacity;
      c.cone.material.transparent = this.cone.material.transparent;
      c.cone.material.opacity = this.cone.material.opacity;
      return copyObjBase(c, this, 2, recursive);
    }

    dispose(): void {}
  }

  class Box3Helper extends LineSegments {
    type!: string;
    isBox3Helper!: boolean;
    box!: Box3;

    // tslint:disable-next-line:no-any Box3 + Color arguments.
    constructor(box: Box3 = new Box3(), color: any = 0xffff00) {
      const b = box instanceof Box3 ? box : new Box3(box?.min, box?.max);
      super(
        b.isEmpty()
          ? new BufferGeometry()
          : boxWireGeo(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z),
        new LineBasicMaterial({color}),
      );
      this.type = 'Box3Helper';
      this.isBox3Helper = true;
      this.box = b;
    }

    override _bakeAuthorGeometry(): void {
      const b = this.box;
      const g =
        !b || b.isEmpty()
          ? new BufferGeometry()
          : boxWireGeo(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z);
      this._sourceGeo = g;
      this.geometry = g;
      super._bakeAuthorGeometry();
    }

    override clone(recursive = true): this {
      const c = new Box3Helper(this.box.clone(), this.material.color);
      c.material.transparent = this.material.transparent;
      c.material.opacity = this.material.opacity;
      return copyObjBase(c, this, 0, recursive);
    }

    dispose(): void {}
  }

  class BoxHelper extends LineSegments {
    type!: string;
    isBoxHelper!: boolean;
    // tslint:disable-next-line:no-any Target Object3D being framed.
    object!: any;

    // tslint:disable-next-line:no-any Object3D + Color arguments.
    constructor(object?: any, color: any = 0xffff00) {
      super(new BufferGeometry(), new LineBasicMaterial({color}));
      this.type = 'BoxHelper';
      this.isBoxHelper = true;
      this.object = object;
      if (object) this.update();
    }

    // tslint:disable-next-line:no-any Optional updated target Object3D.
    update(object?: any): this {
      if (object !== undefined) this.object = object;
      const b = new Box3();
      if (this.object && this.object !== this) b.setFromObject(this.object);
      const g = b.isEmpty()
        ? new BufferGeometry()
        : boxWireGeo(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z);
      this.position.set(0, 0, 0);
      this.quaternion.set(0, 0, 0, 1);
      this.scale.set(1, 1, 1);
      this._sourceGeo = g;
      this.geometry = g;
      return this;
    }

    // tslint:disable-next-line:no-any Target Object3D.
    setFromObject(object: any): this {
      return this.update(object);
    }

    override _bakeAuthorGeometry(): void {
      this.update();
      super._bakeAuthorGeometry();
    }

    override clone(recursive = true): this {
      const c = new BoxHelper(this.object, this.material.color);
      c.material.transparent = this.material.transparent;
      c.material.opacity = this.material.opacity;
      return copyObjBase(c, this, 0, recursive);
    }

    dispose(): void {}
  }

  for (const cls of [
    Curve2,
    LineCurve,
    QuadraticBezierCurve,
    CubicBezierCurve,
    SplineCurve,
    EllipseCurve,
    ArcCurve,
    CurvePath,
    GridHelper,
    AxesHelper,
    ArrowHelper,
    Box3Helper,
    BoxHelper,
  ]) {
    Object.freeze(cls.prototype);
  }

  const presetHex = (val: unknown, def: number): number => {
    let hex = def;
    try {
      if (val !== undefined && val !== null) hex = new Color(val).getHex();
    } catch {}
    return (hex >>> 0) & 0xffffff;
  };
  const srgbByteToLin = (u8: number): number => {
    const x = u8 / 255;
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };

  // tslint:disable-next-line:no-any Cached preset texture sets (per run epoch).
  const presetMemo = new Map<string, any>();
  let presetMemoEpoch = 0;
  type PresetAvg = Readonly<{albedo: readonly [number, number, number]; roughness: number; metalness: number}>;
  // `b`: bytes counted in `pixelMemoBytes` (0 once evicted from the map).
  type PixelEnt = {px: Uint8Array[] | null; avg: PresetAvg | null; b: number};
  // Private RGBA8 + fallback-average memo (Map order = LRU). Pixels are only
  // retained across runs in warm realms (`proceduralRun.retainPixels`), under a
  // byte budget; one-shot runs drop them as soon as every canvas copied out.
  const pixelMemo = new Map<string, PixelEnt>();
  const PIXEL_MEMO_BUDGET =
    reg && typeof reg === 'object' && reg.__tlProceduralMemoBudget > 0
      ? reg.__tlProceduralMemoBudget // test-only override
      : 64 * 1024 * 1024;
  let pixelMemoBytes = 0;
  const pxBytes = (px: Uint8Array[] | null): number =>
    px ? px[0].length + px[1].length + px[2].length : 0;
  const dropPx = (e: PixelEnt) => {
    pixelMemoBytes -= e.b;
    e.b = 0;
    e.px = null;
  };
  const trimPixelMemo = (keep: PixelEnt) => {
    for (const [k, e] of pixelMemo) {
      if (pixelMemoBytes <= PIXEL_MEMO_BUDGET && pixelMemo.size <= 256) break;
      if (e === keep) continue;
      dropPx(e);
      pixelMemo.delete(k);
    }
  };
  let presetRasterCount = 0;
  let presetSampleCount = 0;
  let presetCacheHits = 0;
  // Host preset-cache keys are versioned by a build-time SHA-256 of
  // `procedural.ts` + package version (with an eager install-time fallback for
  // unbundled TS), so a cache filled by a different engine build never matches
  // and user code cannot tamper with the tag via `Function.prototype.toString`.
  const algoTag: string =
    typeof ENABLE_SERVER_EXTRACT !== 'undefined' && ENABLE_SERVER_EXTRACT
      ? ''
      : typeof PROCEDURAL_PRESET_ALGO_TAG === 'string'
        ? PROCEDURAL_PRESET_ALGO_TAG
        : (() => {
            let h = 0x811c9dc5;
            const src =
              String(pShade) +
              String(presetPixels) +
              String(heightToNormal) +
              String(canonScale) +
              PRESET_NAMES.join(',');
            for (let i = 0; i < src.length; i++) h = Math.imul(h ^ src.charCodeAt(i), 0x01000193);
            return (h >>> 0).toString(16).padStart(8, '0');
          })();
  const buildMemoKey = (
    kind: number,
    N: number,
    S: number,
    seed: number,
    h1: number,
    h2: number,
    rough: number,
    ns: number,
    buttJoints: number,
    boardAspect: number,
    grainIdx: number,
    waviness: number,
    groutWidth: number,
    bevel: number,
    variation: number,
    weaveIdx: number,
  ): string => {
    let tail = '';
    if (kind === 12 && (buttJoints !== 2 || boardAspect !== 1)) {
      tail = ',' + buttJoints + ',' + boardAspect;
    } else if (kind === 2 && (grainIdx !== 0 || waviness !== 0.45)) {
      tail = ',w,' + grainIdx + ',' + waviness;
    } else if (
      (kind === 15 || kind === 16) &&
      (groutWidth !== defPresetGw(kind) || bevel !== 0.5 || variation !== 0.5)
    ) {
      tail = ',t,' + groutWidth + ',' + bevel + ',' + variation;
    } else if (kind === 8 && (weaveIdx !== 0 || variation !== 0.5)) {
      tail = ',f,' + weaveIdx + ',' + variation;
    } else if (kind === 21 && variation !== 0.5) {
      tail = ',a,' + variation;
    }
    return _arrJoin.call([kind, N, S, seed, h1, h2, rough, ns], ',') + tail;
  };
  // Closure-private host preset-cache state (never stored on `reg` /
  // `__THREE_LIVE_REGISTRY__`). Reachable only through the worker hook object
  // captured by `sandboxWorkerMain` before user code executes.
  type InjectedPreset = {size: number; albedo: Uint8Array; normal: Uint8Array; orm: Uint8Array};
  let presetCacheIn: Map<string, InjectedPreset> | null = null;
  let presetReportMisses: Set<string> | null = null;
  let presetReportHits: Set<string> | null = null;
  let presetMissesCount = 0;
  let presetHitsCount = 0;
  // Build-gated inside an `if` so esbuild strips `parsePresetCacheKey` and the
  // worker hooks completely from the embedded compiler bundle (`ENABLE_SERVER_EXTRACT=true`).
  let presetHooks: Readonly<{
    setPresetCache: (entries: unknown, report: boolean) => void;
    takePresetCacheReport: () => {keys: string[]; hits: string[]};
    synthesizePresets: (keys: unknown, maxBytes?: number, budgetMs?: number) => Array<{key: string; size: number; albedo: Uint8Array; normal: Uint8Array; orm: Uint8Array}>;
  }> | null = null;
  if (typeof ENABLE_SERVER_EXTRACT === 'undefined' || !ENABLE_SERVER_EXTRACT) {
    const pNum = (s: string): number => {
      if (!s || s.length > 24) return NaN;
      const n = Number(s);
      return Number.isFinite(n) && String(n) === s ? n : NaN;
    };
    const parsePresetCacheKey = (key: string) => {
      if (typeof key !== 'string' || key.length > 256 || key.indexOf(':') !== 8 || key.slice(0, 8) !== algoTag) {
        return null;
      }
      const parts = key.slice(9).split(',');
      if (parts.length < 8 || parts.length > 12) return null;
      const kind = pNum(parts[0]);
      const N = pNum(parts[1]);
      const S = pNum(parts[2]);
      const seed = pNum(parts[3]);
      const h1 = pNum(parts[4]);
      const h2 = pNum(parts[5]);
      const rough = pNum(parts[6]);
      const ns = pNum(parts[7]);
      if (
        kind !== (kind | 0) || kind < 0 || kind >= PRESET_NAMES.length ||
        N !== (N | 0) || N < 16 || N > 512 ||
        S !== canonScale(kind, S) ||
        seed !== (seed >>> 0) ||
        h1 !== (h1 | 0) || h1 < 0 || h1 > 0xffffff ||
        h2 !== (h2 | 0) || h2 < 0 || h2 > 0xffffff ||
        !(rough >= 0 && rough <= 1) ||
        !(ns >= 0 && ns <= 8)
      ) {
        return null;
      }
      let buttJoints = 2;
      let boardAspect = 1;
      let grainIdx = 0;
      let waviness = 0.45;
      let groutWidth = defPresetGw(kind);
      let bevel = 0.5;
      let variation = 0.5;
      let weaveIdx = 0;
      if (parts.length > 8) {
        if (kind === 12 && parts.length === 10) {
          buttJoints = pNum(parts[8]);
          boardAspect = pNum(parts[9]);
          if (
            buttJoints !== (buttJoints | 0) || buttJoints < 0 || buttJoints > 16 ||
            !(boardAspect >= 0.125 && boardAspect <= 16) ||
            (buttJoints === 0 && boardAspect !== 1)
          ) {
            return null;
          }
        } else if (kind === 2 && parts[8] === 'w' && parts.length === 11) {
          grainIdx = pNum(parts[9]);
          waviness = pNum(parts[10]);
          if ((grainIdx !== 0 && grainIdx !== 1) || !(waviness >= 0 && waviness <= 1)) return null;
        } else if ((kind === 15 || kind === 16) && parts[8] === 't' && parts.length === 12) {
          groutWidth = pNum(parts[9]);
          bevel = pNum(parts[10]);
          variation = pNum(parts[11]);
          if (
            !(groutWidth >= 0.005 && groutWidth <= 0.25) ||
            !(bevel >= 0 && bevel <= 1) ||
            !(variation >= 0 && variation <= 1)
          ) {
            return null;
          }
        } else if (kind === 8 && parts[8] === 'f' && parts.length === 11) {
          weaveIdx = pNum(parts[9]);
          variation = pNum(parts[10]);
          if ((weaveIdx !== 0 && weaveIdx !== 1 && weaveIdx !== 2) || !(variation >= 0 && variation <= 1)) return null;
        } else if (kind === 21 && parts[8] === 'a' && parts.length === 10) {
          variation = pNum(parts[9]);
          if (!(variation >= 0 && variation <= 1)) return null;
        } else {
          return null;
        }
      }
      if (
        algoTag +
          ':' +
          buildMemoKey(
            kind, N, S, seed, h1, h2, rough, ns,
            buttJoints, boardAspect, grainIdx, waviness, groutWidth, bevel, variation, weaveIdx,
          ) !==
        key
      ) {
        return null;
      }
      return {
        kind, N, S, seed, h1, h2, rough, ns,
        buttJoints, boardAspect, grainIdx, waviness, groutWidth, bevel, variation, weaveIdx,
      };
    };
    const drainSet = (s: Set<string> | null): string[] => {
      const out: string[] = [];
      if (s) {
        _setForEach.call(s, (k: string) => {
          _defProp(out, out.length, {
            value: k,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        });
        _setClear.call(s);
      }
      return out;
    };
    presetHooks = Object.freeze({
      setPresetCache: (entries: unknown, report: boolean) => {
        presetCacheIn = null;
        if (_isArr(entries)) {
          const clean = new _Map<string, InjectedPreset>();
          let bytes = 0;
          let count = 0;
          for (let i = 0; i < entries.length && count < 256; i++) {
            const e = entries[i];
            if (!e || typeof e !== 'object') continue;
            const r = e as Record<string, unknown>;
            const k = r['key'];
            const sz = r['size'];
            if (
              typeof k !== 'string' ||
              k.length > 256 ||
              typeof sz !== 'number' ||
              sz !== (sz | 0) ||
              sz < 16 ||
              sz > 512
            ) {
              continue;
            }
            const len = sz * sz * 4;
            const a = r['albedo'];
            const n = r['normal'];
            const o = r['orm'];
            if (
              !(a instanceof _U8A && a.length === len) ||
              !(n instanceof _U8A && n.length === len) ||
              !(o instanceof _U8A && o.length === len) ||
              bytes + 3 * len > 256 * 1024 * 1024
            ) {
              continue;
            }
            bytes += 3 * len;
            count++;
            _mapSet.call(clean, k, {size: sz, albedo: a, normal: n, orm: o});
          }
          if (count > 0) presetCacheIn = clean;
        }
        presetReportMisses = report ? new _Set<string>() : null;
        presetReportHits = report ? new _Set<string>() : null;
        presetMissesCount = 0;
        presetHitsCount = 0;
      },
      takePresetCacheReport: () => {
        const keys = drainSet(presetReportMisses);
        const hits = drainSet(presetReportHits);
        presetReportMisses = presetReportHits = null;
        presetMissesCount = presetHitsCount = 0;
        return {keys, hits};
      },
      synthesizePresets: (keys: unknown, maxBytes?: number, budgetMs?: number) => {
        if (!_isArr(keys)) return [];
        const cap =
          typeof maxBytes === 'number' && maxBytes > 0 && maxBytes <= 64 * 1024 * 1024
            ? maxBytes
            : 64 * 1024 * 1024;
        const limitMs =
          typeof budgetMs === 'number' && budgetMs > 0 ? budgetMs : 0;
        const startMs = limitMs ? Date.now() : 0;
        const out: Array<{key: string; size: number; albedo: Uint8Array; normal: Uint8Array; orm: Uint8Array}> = [];
        const seen = new _Set<string>();
        let bytes = 0;
        for (let i = 0; i < keys.length && i < 128 && out.length < 128; i++) {
          if (limitMs && out.length > 0 && Date.now() - startMs >= limitMs) break;
          const k = keys[i];
          if (typeof k !== 'string' || _setHas.call(seen, k)) continue;
          const p = parsePresetCacheKey(k);
          if (!p) continue;
          const cost = 3 * p.N * p.N * 4;
          if (bytes + cost > cap) continue;
          _setAdd.call(seen, k);
          const px = presetPixels(
            p.kind, p.N, p.S, p.seed, hexIntToRgb(p.h1), hexIntToRgb(p.h2),
            p.rough, p.ns, p.buttJoints, p.boardAspect,
            p.grainIdx, p.waviness, p.groutWidth, p.bevel, p.variation, p.weaveIdx,
          );
          if (lastPresetWasNative) continue;
          bytes += cost;
          out.push({key: k, size: p.N, albedo: px[0], normal: px[1], orm: px[2]});
        }
        return out;
      },
    });
  }
  // Mutable per-run state shared by every installer (`proceduralTexturesMode`
  // from the host/worker, `proceduralRunEpoch` bumped between runs). Created
  // now, before hardened hosts freeze the registry.
  // tslint:disable-next-line:no-any
  const procRun = (): any =>
    reg && typeof reg === 'object'
      ? (reg.proceduralRun ??= Object.isExtensible(reg)
          ? {proceduralRunEpoch: 0, proceduralTexturesMode: 'embed'}
          : undefined)
      : undefined;
  procRun();
  // Test/profiling-only counters, never exposed on production registries
  // (they would leak which presets earlier runs used).
  if (reg && typeof reg === 'object' && reg.__tlProceduralStats === true) {
    try {
      // Diagnostics for perf tests / profiling (full-res preset rasters vs coarse avg samples).
      Object.defineProperty(reg, 'proceduralPresetStats', {
        configurable: true,
        enumerable: false,
        get: () =>
          Object.freeze({
            rasters: presetRasterCount,
            samples: presetSampleCount,
            cacheHits: presetCacheHits,
            memo: pixelMemo.size,
            memoBytes: pixelMemoBytes,
          }),
      });
    } catch {}
  }
  const nativePresetAvailable = (
    kind: number,
    buttJoints: number,
    boardAspect: number,
    grain: number,
    waviness: number,
    groutWidth: number,
    bevelAmt: number,
    variation: number,
    weave: number,
  ): boolean => {
    if (typeof ENABLE_NATIVE_HOOKS === 'undefined' || !ENABLE_NATIVE_HOOKS) return false;
    const g = globalThis as Record<string, unknown>;
    const isDefExt =
      buttJoints === 2 &&
      boardAspect === 1 &&
      grain === 0 &&
      waviness === 0.45 &&
      groutWidth === defPresetGw(kind) &&
      bevelAmt === 0.5 &&
      variation === 0.5 &&
      weave === 0;
    return typeof g[isDefExt ? '__three_live_native_material_preset__' : '__three_live_native_material_preset_ext__'] === 'function';
  };
  /**
   * `repeat: n | [x, y]` swaps every map of a preset set for a clone with that
   * `Texture.repeat`, so albedo, normal, and ORM tile together (clones share
   * the image and count once against the texture quota).
   */
  // tslint:disable-next-line:no-any Spreadable MeshStandardMaterial params.
  const withRepeat = (set: any, rep: unknown): any => {
    const r = Array.isArray(rep) ? rep : typeof rep === 'number' ? [rep] : null;
    if (!r) return set;
    const rx = Math.max(1e-3, Math.min(1e4, finNum(r[0], 1)));
    const ry = Math.max(1e-3, Math.min(1e4, finNum(r[1], rx)));
    if (rx === 1 && ry === 1) return set;
    const clones = new Map<unknown, unknown>();
    for (const k of Object.keys(set)) {
      const t = set[k];
      if (!t || typeof t.clone !== 'function') continue;
      // tslint:disable-next-line:no-any Cloned texture.
      let c: any = clones.get(t);
      if (!c) {
        c = t.clone();
        c.repeat.set(rx, ry);
        const sud = t.userData;
        if (sud && sud.__tlProceduralRecipe) {
          c.userData = {
            ...(c.userData && typeof c.userData === 'object' ? c.userData : {}),
            __tlProceduralRecipe: {...sud.__tlProceduralRecipe, repeat: [rx, ry]},
            __tlProceduralRole: sud.__tlProceduralRole,
            __tlProceduralHasAo: sud.__tlProceduralHasAo,
            __tlProceduralVer: sud.__tlProceduralVer,
            __tlProceduralFs: c._fs,
          };
          const avgDesc = Object.getOwnPropertyDescriptor(sud, '__tlProceduralAvg');
          if (avgDesc) Object.defineProperty(c.userData, '__tlProceduralAvg', avgDesc);
          if (t._procImg) c._procImg = t._procImg;
        }
        clones.set(t, c);
      }
      set[k] = c;
    }
    return set;
  };
  // Precomputed 256-entry sRGB byte -> linear LUT (worker-self-contained, zero Math.pow per pixel).
  let srgbLinLut: Float64Array | null = null;
  const getSrgbLinLut = (): Float64Array => {
    if (srgbLinLut) return srgbLinLut;
    const lut = new Float64Array(256);
    for (let i = 0; i < 256; i++) lut[i] = srgbByteToLin(i);
    return (srgbLinLut = lut);
  };
  // tslint:disable-next-line:no-any Material preset options bag.
  const makePreset = (name: string, opts: any = {}): any => {
    const kind = PRESET_NAMES.indexOf(name);
    if (kind < 0) {
      throw new TypeError(
        `THREE.ProceduralTexture: unknown preset '${name}' (use ${PRESET_NAMES.join(', ')})`,
      );
    }
    const o = opts && typeof opts === 'object' ? opts : {};
    const d = PRESET_DEFAULTS[kind];
    const S = canonScale(kind, finNum(o.scale, d[0]));
    const N = Math.max(16, Math.min(512, Math.round(finNum(o.size, 256))));
    const seed = Math.round(Math.abs(finNum(o.seed, 1))) >>> 0;
    const h1 = presetHex(o.color, d[1]);
    const rawC2 = o.color2 != null ? o.color2 : o.groutColor != null ? o.groutColor : o.mortarColor;
    const h2 = presetHex(rawC2, d[2] || h1);
    const c = hexIntToRgb(h1);
    const c2 = hexIntToRgb(h2);
    const rough = clamp01(finNum(o.roughness, d[3]));
    const ns = Math.max(0, Math.min(8, finNum(o.normalStrength, defPresetNs(kind))));
    const buttJoints =
      kind === 12
        ? Math.max(0, Math.min(16, Math.round(finNum(o.buttJoints, 2))))
        : 2;
    let boardAspect = 1;
    if (kind === 12 && buttJoints > 0) {
      const explicitAspect =
        o.boardAspect != null ? finNum(o.boardAspect, NaN) : NaN;
      if (explicitAspect > 0) {
        boardAspect = Math.max(0.125, Math.min(16, explicitAspect));
      } else if (Array.isArray(o.repeat)) {
        const rx = Math.max(1e-3, Math.min(1e4, finNum(o.repeat[0], 1)));
        const ry = Math.max(1e-3, Math.min(1e4, finNum(o.repeat[1], rx)));
        if (rx !== ry) {
          boardAspect = Math.max(0.125, Math.min(16, ry / rx));
        }
      }
    }
    const isWood = kind === 2;
    const isTile = kind === 15 || kind === 16;
    const isFab = kind === 8;
    const hasVar = isTile || isFab || kind === 21;
    const grainStr: 'cathedral' | 'straight' =
      isWood && o.grain === 'straight' ? 'straight' : 'cathedral';
    const grainIdx = grainStr === 'straight' ? 1 : 0;
    const defWav = defWoodWav(grainIdx);
    const waviness = isWood ? clamp01(finNum(o.waviness, defWav)) : 0.45;
    const defGw = defPresetGw(kind);
    const rawGw = isTile && o.groutWidth != null ? finNum(o.groutWidth, defGw) : defGw;
    const groutWidth = isTile ? pCl(rawGw > 0 ? rawGw : defGw, 0.005, 0.25) : defGw;
    const bevel = isTile ? clamp01(finNum(o.bevel, 0.5)) : 0.5;
    const variation = hasVar ? clamp01(finNum(o.variation, 0.5)) : 0.5;
    const weaveStr: 'plain' | 'twill' | 'linen' =
      isFab && (o.weave === 'twill' || o.weave === 'linen') ? o.weave : 'plain';
    const weaveIdx = weaveStr === 'twill' ? 1 : weaveStr === 'linen' ? 2 : 0;
    // Identical options share textures (scene texture quotas count objects).
    const memoKey = buildMemoKey(
      kind, N, S, seed, h1, h2, rough, ns,
      buttJoints, boardAspect, grainIdx, waviness, groutWidth, bevel, variation, weaveIdx,
    );
    const hasAo = ((AO_PRESET_MASK >>> kind) & 1) === 1;
    const rawAo = o.aoStrength;
    const aoNum =
      hasAo &&
      (typeof rawAo === 'number' ||
        (typeof rawAo === 'string' && rawAo.trim() !== ''))
        ? Number(rawAo)
        : NaN;
    const defAo = defPresetAo(kind);
    const applyOut = (base: Record<string, unknown>) => {
      const res = withRepeat({...base}, o.repeat);
      if (Number.isFinite(aoNum)) res.aoMapIntensity = clamp01(aoNum);
      else if (hasAo && defAo !== 1) res.aoMapIntensity = defAo;
      const wm: Record<string, unknown> = {};
      for (const k of ['uvSpace', 'tileSizeMeters', 'uvOffsetMeters', 'uvRotationDeg']) {
        if (o[k] !== undefined) wm[k] = o[k];
      }
      if (Object.keys(wm).length) res.userData = {xr: {material: wm}};
      return res;
    };
    // Per-run texture-set memo: a new run epoch (warm reusable sandbox worker)
    // never hands a previous run's (possibly script-mutated) Texture objects out.
    const run = procRun();
    const epoch = run && typeof run.proceduralRunEpoch === 'number' ? run.proceduralRunEpoch : 0;
    if (epoch !== presetMemoEpoch) {
      presetMemo.clear();
      presetMemoEpoch = epoch;
    }
    const hit = presetMemo.get(memoKey);
    if (hit) return applyOut(hit);
    // Cross-run private RGBA8 + fallback-average memo. Its buffers never reach
    // scripts: every texture copies out of it into its own canvas backing.
    let ent = pixelMemo.get(memoKey);
    if (ent) pixelMemo.delete(memoKey);
    else ent = {px: null, avg: null, b: 0};
    pixelMemo.set(memoKey, ent);
    const memoEnt = ent;
    const retain = run?.retainPixels === true;
    // Host-provided preset pixel cache (fresh sandbox workers): exact-size RGBA8
    // keyed by the build-versioned memo key, held in closure-private state.
    // Canvases copy into their own private Uint8ClampedArray; averages are
    // recomputed from them exactly. Only recipe keys (never pixel buffers) are
    // recorded for reporting back to the host.
    const cacheKey =
      typeof ENABLE_SERVER_EXTRACT !== 'undefined' && ENABLE_SERVER_EXTRACT
        ? ''
        : algoTag + ':' + memoKey;
    // Only account (and LRU-trim) while the memo still owns this entry; a
    // re-raster or cache fill of an evicted entry lives only as long as its textures.
    const storeMemoPx = (px: Uint8Array[]) => {
      memoEnt.px = px;
      if (pixelMemo.get(memoKey) === memoEnt) {
        pixelMemo.delete(memoKey);
        pixelMemo.set(memoKey, memoEnt);
        memoEnt.b = pxBytes(px);
        pixelMemoBytes += memoEnt.b;
        trimPixelMemo(memoEnt);
      }
    };
    const fromCache = (): boolean => {
      if (typeof ENABLE_SERVER_EXTRACT !== 'undefined' && ENABLE_SERVER_EXTRACT) {
        return false;
      } else {
        if (memoEnt.px || !presetCacheIn) return false;
        const inj = _mapGet.call(presetCacheIn, cacheKey);
        if (!inj || inj.size !== N) return false;
        presetCacheHits++;
        if (presetReportHits && presetHitsCount < 256 && !_setHas.call(presetReportHits, cacheKey)) {
          _setAdd.call(presetReportHits, cacheKey);
          presetHitsCount++;
        }
        storeMemoPx([inj.albedo, inj.normal, inj.orm]);
        return true;
      }
    };
    const raster = (): Uint8Array[] => {
      if (!memoEnt.px && !fromCache()) {
        presetRasterCount++;
        const px = presetPixels(
          kind,
          N,
          S,
          seed,
          c,
          c2,
          rough,
          ns,
          buttJoints,
          boardAspect,
          grainIdx,
          waviness,
          groutWidth,
          bevel,
          variation,
          weaveIdx,
        );
        storeMemoPx(px);
        // Report only the recipe key of newly synthesized (non-native) presets;
        // the host re-synthesizes pixels in a fresh trusted fill worker.
        if (
          (typeof ENABLE_SERVER_EXTRACT === 'undefined' || !ENABLE_SERVER_EXTRACT) &&
          !lastPresetWasNative &&
          presetReportMisses &&
          presetMissesCount < 128 &&
          !_setHas.call(presetReportMisses, cacheKey)
        ) {
          _setAdd.call(presetReportMisses, cacheKey);
          presetMissesCount++;
        }
        return px;
      }
      return memoEnt.px!;
    };
    // One-shot realms: once every canvas copied out, keep only the (frozen)
    // averages so pixels are not held twice (canvas + memo).
    const release = () => {
      if (retain || !memoEnt.px) return;
      getAvg();
      dropPx(memoEnt);
    };
    let pendingCopies = ns > 0 ? 3 : 2;
    // Zero-rasterize deferred mode (`deferred: true`, or the worker/compile-level
    // `proceduralTextures: 'defer'`): full-res synthesis runs lazily on the first
    // real pixel read (canvas `_data`, embed export, image export, ...).
    const lazy =
      o.deferred === true ||
      (o.deferred !== false && run?.proceduralTexturesMode === 'defer');
    if (!lazy) raster();
    const recipe: ProceduralMaterialRecipe = {
      preset: name,
      size: N,
      scale: S,
      color: hex6(h1),
      color2: hex6(h2),
      roughness: rough,
      normalStrength: ns,
      seed,
      ...(kind === 12 && buttJoints !== 2 ? {buttJoints} : {}),
      ...(kind === 12 && boardAspect !== 1 ? {boardAspect} : {}),
      ...(isWood && grainStr !== 'cathedral' ? {grain: grainStr} : {}),
      ...(isWood && waviness !== defWav ? {waviness} : {}),
      ...(isTile && groutWidth !== defGw ? {groutWidth} : {}),
      ...(isTile && bevel !== 0.5 ? {bevel} : {}),
      ...(hasVar && variation !== 0.5 ? {variation} : {}),
      ...(isFab && weaveStr !== 'plain' ? {weave: weaveStr} : {}),
    };
    // Lazily compute average linear PBR fallback factors only when accessed (defer mode).
    // Exact over all pixels for N <= 64; for larger tiles uses an odd (coprime-to-2^k) 2D stride
    // (<= 74x74 = 5,476 samples, e.g. step=5 at 256, step=7 at 512) with a 256-entry sRGB->linear
    // LUT so Boa's 250,000 cumulative call-frame loop limit is never exceeded (even with many
    // 512x512 presets) and power-of-2 periodic tiles never alias. Hydration restores exact
    // baseTint/baseRoughness/baseMetalness so hydrated output stays bit-identical (ΔE = 0).
    //
    // Deferred (lazy) presets never rasterize for the averages: the identical
    // stride lattice is shaded point-wise with `pShade` (the very per-texel
    // function `presetPixels` runs), quantized with the same `pByte` and summed
    // in the same order, so averages are bit-identical (tolerance 0) to the
    // full-res path at ~1-4% of the cost (2,704 of 65,536 texels at 256 px).
    // When a native preset kernel is installed (Boa/Rust), the native raster is
    // already cheap and stays the source of truth.
    const getAvg = () => {
      if (memoEnt.avg) return memoEnt.avg;
      fromCache();
      const lut = getSrgbLinLut();
      const step = N <= 64 ? 1 : (Math.ceil(N / 74) | 1);
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumRo = 0;
      let sumMe = 0;
      let samples = 0;
      if (memoEnt.px || nativePresetAvailable(kind, buttJoints, boardAspect, grainIdx, waviness, groutWidth, bevel, variation, weaveIdx)) {
        const [a, , om] = raster();
        const rowBytes = N * 4;
        for (let y = 0; y < N; y += step) {
          const row = y * rowBytes;
          for (let x = 0; x < N; x += step) {
            const i = row + (x << 2);
            sumR += lut[a[i]];
            sumG += lut[a[i + 1]];
            sumB += lut[a[i + 2]];
            sumRo += om[i + 1];
            sumMe += om[i + 2];
            samples++;
          }
        }
      } else {
        presetSampleCount++;
        for (let y = 0; y < N; y += step) {
          const v = (y + 0.5) / N;
          for (let x = 0; x < N; x += step) {
            const t = pShade(
              kind,
              N,
              S,
              seed,
              c,
              c2,
              rough,
              (x + 0.5) / N,
              v,
              x,
              y,
              buttJoints,
              boardAspect,
              grainIdx,
              waviness,
              groutWidth,
              bevel,
              variation,
              weaveIdx,
            );
            sumR += lut[pByte(t[0])];
            sumG += lut[pByte(t[1])];
            sumB += lut[pByte(t[2])];
            sumRo += pByte(t[4]);
            sumMe += pByte(t[5]);
            samples++;
          }
        }
      }
      // Frozen: shared across runs via the private memo, so scripts cannot
      // tamper with a later export's fallback factors.
      return (memoEnt.avg = Object.freeze({
        albedo: Object.freeze([sumR / samples, sumG / samples, sumB / samples]) as unknown as [number, number, number],
        roughness: sumRo / (samples * 255),
        metalness: sumMe / (samples * 255),
      }));
    };
    const mkCanvas = (idx: number) => {
      if (!lazy) {
        const vc = new VirtualCanvas(N, N);
        _u8cSet.call(vc._data, raster()[idx]);
        vc._ver++;
        return vc;
      }
      // Same logical/backing geometry and `_ver` as the eager canvas, but the
      // RGBA8 backing is synthesized (and copied out of the memo) on first read.
      const vc = new VirtualCanvas(1, 1);
      vc._w = vc._h = vc._bw = vc._bh = N;
      vc._sx = vc._sy = 1;
      vc._ver++;
      const settle = (d: Uint8ClampedArray) =>
        Object.defineProperty(vc, '_data', {value: d, writable: true, enumerable: true, configurable: true});
      Object.defineProperty(vc, '_data', {
        enumerable: true,
        configurable: true,
        get() {
          const d = new _U8C(N * N * 4);
          _u8cSet.call(d, raster()[idx]);
          settle(d);
          if (--pendingCopies === 0) release();
          return d;
        },
        set(d: Uint8ClampedArray) {
          settle(d);
          // Replaced before first read: this canvas no longer needs memo pixels.
          if (--pendingCopies === 0) release();
        },
      });
      return vc;
    };
    const tex = (
      idx: number,
      cs: string,
      role: 'albedo' | 'normal' | 'orm',
    ) => {
      const vc = mkCanvas(idx);
      const t = new CanvasTexture(vc);
      // Seamless tiles: repeat outside [0, 1] (e.g. world-meter wall UVs).
      t.wrapS = t.wrapT = 1000;
      t.flipY = false;
      t.colorSpace = cs;
      t.name = `${name}_${role}`;
      const ud: Record<string, unknown> = {
        ...(t.userData && typeof t.userData === 'object' ? t.userData : {}),
        __tlProceduralRecipe: recipe,
        __tlProceduralRole: role,
        __tlProceduralHasAo: hasAo,
        __tlProceduralVer: vc._ver,
        __tlProceduralFs: t._fs,
      };
      Object.defineProperty(ud, '__tlProceduralAvg', {
        get: getAvg,
        enumerable: false,
        configurable: true,
      });
      t.userData = ud;
      // Non-serialized identity marker to catch direct `tex.image = other` swaps.
      // tslint:disable-next-line:no-any
      (t as any)._procImg = vc;
      return t;
    };
    const ormTex = tex(2, 'srgb-linear', 'orm');
    // tslint:disable-next-line:no-any Spreadable MeshStandardMaterial params.
    const out: any = {map: tex(0, 'srgb', 'albedo')};
    // normalStrength: 0 skips the normal map (one texture fewer per preset).
    if (ns > 0) out.normalMap = tex(1, 'srgb-linear', 'normal');
    out.roughnessMap = ormTex;
    out.metalnessMap = ormTex;
    // Share the packed ORM texture as aoMap when the preset encodes cavity AO in R.
    if (hasAo) out.aoMap = ormTex;
    if (!lazy) release();
    if (presetMemo.size >= 64) presetMemo.clear();
    presetMemo.set(memoKey, out);
    return applyOut(out);
  };

  const ProceduralTexture: Record<string, unknown> = {
    presets: Object.freeze(PRESET_NAMES.slice()),
    // tslint:disable-next-line:no-any Material preset options bag.
    create: (name: string, opts?: any) => makePreset(String(name), opts),
  };
  for (const nm of PRESET_NAMES) {
    // tslint:disable-next-line:no-any Material preset options bag.
    ProceduralTexture[nm] = (opts?: any) => makePreset(nm, opts);
  }
  Object.freeze(ProceduralTexture);

  // =========================================================================
  // B5: AI textures (`userData.xr.material.prompt`). Byte-identical mirror of
  // `compiler/src/ai_texture.rs`. Compiles stay pure: the albedo comes only
  // from the host-supplied texture pack (`__three_live_native_texture_pack__`
  // in Boa, `__three_live_texture_pack__` in Web workers); misses fall back to
  // the preset (or the plain material color).
  // =========================================================================
  const MAX_TEX_PROMPT = 500;
  const texPrompt = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    let out = '';
    let pend = false;
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      if (c <= 0x20 || c === 0x7f) {
        pend = out.length > 0;
        continue;
      }
      if (pend) {
        out += ' ';
        pend = false;
      }
      out += raw[i];
    }
    return out.length === 0 || out.length > MAX_TEX_PROMPT ? null : out;
  };
  const texSize = (raw: unknown): number => {
    const n = typeof raw === 'number' ? raw : NaN;
    if (!Number.isFinite(n)) return 512;
    return n <= 384 ? 256 : n <= 768 ? 512 : 1024;
  };
  // Normal / ORM maps stop at 512: a 1024 albedo derives them from an exact
  // 2×2 box downsample (`(a + b + c + d + 2) >> 2`).
  const texMapSize = (n: number): number =>
    n > 512 && n % 2 === 0 ? n / 2 : n;
  const texBox2 = (a: ArrayLike<number>, n: number): Uint8Array => {
    const m = n / 2;
    const out = new Uint8Array(m * m * 4);
    for (let y = 0; y < m; y++) {
      for (let x = 0; x < m; x++) {
        const i0 = (2 * y * n + 2 * x) * 4;
        const i1 = i0 + n * 4;
        const o = (y * m + x) * 4;
        for (let c = 0; c < 4; c++) {
          out[o + c] =
            (a[i0 + c] + a[i0 + 4 + c] + a[i1 + c] + a[i1 + 4 + c] + 2) >> 2;
        }
      }
    }
    return out;
  };
  const texSeed = (raw: unknown): number => {
    const n = typeof raw === 'number' ? raw : NaN;
    const v = Number.isFinite(n) ? Math.abs(n) : 1;
    return Math.floor(v + 0.5) % 4294967296;
  };
  const texUtf8 = (s: string): number[] => {
    const out: number[] = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
          i++;
        } else {
          c = 0xfffd;
        }
      } else if (c >= 0xd800 && c <= 0xdfff) {
        c = 0xfffd;
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      } else {
        out.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 63),
          0x80 | ((c >> 6) & 63),
          0x80 | (c & 63),
        );
      }
    }
    return out;
  };
  // FNV-1a 64 over UTF-8, as two 32-bit halves (no BigInt needed).
  const texKey = (prompt: string, size: number, seed: number): string => {
    const bytes = texUtf8(
      `three-live-texture\u001f1\u001f${prompt}\u001f${size}\u001f${seed}`,
    );
    let hi = 0xcbf29ce4;
    let lo = 0x84222325;
    for (const b of bytes) {
      lo = (lo ^ b) >>> 0;
      // (hi:lo) * 0x100000001b3 mod 2^64 = (hi:lo) * 0x1b3 + (lo << 40).
      const l16 = lo & 0xffff;
      const h16 = lo >>> 16;
      const a = l16 * 0x1b3;
      const bb = h16 * 0x1b3 + (a >>> 16);
      const newLo = ((bb & 0xffff) << 16) | (a & 0xffff);
      const carry = Math.floor(bb / 0x10000);
      hi = (Math.imul(hi, 0x1b3) + carry + ((lo << 8) >>> 0)) >>> 0;
      lo = newLo >>> 0;
    }
    return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
  };
  // Canonical `{prompt, size, seed}` (null for empty / oversized prompts).
  // tslint:disable-next-line:no-any Material spec bag.
  const canonicalTextureSpec = (o: any) => {
    const prompt = texPrompt(o?.prompt);
    if (prompt === null) return null;
    const size = texSize(o?.size);
    const seed = texSeed(o?.seed);
    return {prompt, size, seed, key: texKey(prompt, size, seed)};
  };
  // [normal, orm] (texMapSize(N)² each) from a seamless N×N albedo:
  // high-passed integer luminance (81·Y − Σ9×9 Y, wrap-around) → height →
  // heightToNormal; ORM G = roughness + 0.35·(0.5 − h), B = metalness.
  const deriveTextureMaps = (
    albedo: ArrayLike<number>,
    N: number,
    ns: number,
    rough: number,
    metal: number,
  ): Uint8Array[] => {
    if (texMapSize(N) !== N) {
      return deriveTextureMaps(texBox2(albedo, N), N / 2, ns, rough, metal);
    }
    const lum = new Float64Array(N * N);
    for (let i = 0; i < N * N; i++) {
      const o = i * 4;
      lum[i] = 2126 * albedo[o] + 7152 * albedo[o + 1] + 722 * albedo[o + 2];
    }
    const r = Math.min(4, Math.floor((N - 1) / 2));
    const hsum = new Float64Array(N * N);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let d = 0; d <= 2 * r; d++)
          s += lum[y * N + ((x + N + d - r) % N)];
        hsum[y * N + x] = s;
      }
    }
    const taps = (2 * r + 1) * (2 * r + 1);
    const hp = new Float64Array(N * N);
    let lo = Infinity;
    let hi = -Infinity;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        let s = 0;
        for (let d = 0; d <= 2 * r; d++) {
          s += hsum[((y + N + d - r) % N) * N + x];
        }
        const v = taps * lum[y * N + x] - s;
        hp[y * N + x] = v;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    const range = hi - lo;
    const height = new Float64Array(N * N);
    for (let i = 0; i < N * N; i++) {
      height[i] = range === 0 ? 0.5 : (hp[i] - lo) / range;
    }
    const nsC = Number.isFinite(ns) ? Math.max(0, Math.min(8, ns)) : 1;
    const normal = heightToNormal(height, N, nsC);
    const rC = Number.isFinite(rough) ? Math.max(0, Math.min(1, rough)) : 0;
    const mB = pByte(
      Number.isFinite(metal) ? Math.max(0, Math.min(1, metal)) : 0,
    );
    const orm = new Uint8Array(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      const o = i * 4;
      orm[o] = 255;
      orm[o + 1] = pByte(rC + 0.35 * (0.5 - height[i]));
      orm[o + 2] = mB;
      orm[o + 3] = 255;
    }
    return [normal, orm];
  };
  // tslint:disable-next-line:no-any Cached AI texture sets.
  const aiMemo = new Map<string, any>();
  const aiPackIds = new WeakMap<object, number>();
  let aiPackSeq = 0;
  // Resolves `userData.xr.material.prompt` against the texture pack. Returns
  // spreadable `{map, normalMap?, roughnessMap, metalnessMap}` on a hit, else
  // null (the caller falls back to the preset / plain color).
  // tslint:disable-next-line:no-any Material spec bag.
  const aiTextureMaps = (o: any, kind: number): any => {
    const spec = canonicalTextureSpec(o);
    if (!spec) return null;
    const {prompt, size, seed, key} = spec;
    const rough = clamp01(
      finNum(o.roughness, kind >= 0 ? PRESET_DEFAULTS[kind][3] : 0.8),
    );
    const metal = clamp01(finNum(o.metalness, 0));
    const ns = Math.max(0, Math.min(8, finNum(o.normalStrength, 1)));
    // Textures are shared within one compile (scene texture quotas count
    // objects) but never across packs: the memo is keyed by a per-compile pack
    // token (Boa) or the pack object's identity (Web workers).
    const g = globalThis as Record<string, unknown>;
    const nat =
      typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS
        ? g['__three_live_native_texture_pack__']
        : undefined;
    const host = g['__three_live_host__'] as
      | {
          texturePackLookup?: (
            key: string,
            spec: {prompt: string; size: number; seed: number},
          ) => Uint8Array | null | undefined;
          texturePackToken?: () => number;
        }
      | undefined;
    const pack = g['__three_live_texture_pack__'];
    let token = 0;
    if (typeof nat === 'function') {
      const tok = g['__three_live_native_texture_pack_token__'];
      token = typeof tok === 'function' ? Number(tok()) || 0 : 0;
    } else if (typeof host?.texturePackLookup === 'function') {
      token =
        typeof host.texturePackToken === 'function'
          ? Number(host.texturePackToken()) || 0
          : 0;
    } else if (pack && typeof pack === 'object') {
      token = aiPackIds.get(pack) ?? 0;
      if (!token) aiPackIds.set(pack, (token = ++aiPackSeq));
    }
    const memoKey = [token, key, ns, rough, metal].join(',');
    const hit = token ? aiMemo.get(memoKey) : undefined;
    if (hit) return {...hit};
    let maps: Uint8Array[] | null = null;
    if (typeof nat === 'function') {
      const res = nat(prompt, size, seed, ns, rough, metal);
      if (Array.isArray(res) && res.length === 3) maps = res as Uint8Array[];
    } else if (typeof host?.texturePackLookup === 'function') {
      const rgba = host.texturePackLookup(key, {prompt, size, seed});
      if (rgba instanceof Uint8Array && rgba.length === size * size * 4) {
        maps = [rgba, ...deriveTextureMaps(rgba, size, ns, rough, metal)];
      }
    } else {
      // tslint:disable-next-line:no-any Host-supplied pack entry.
      const e: any =
        pack &&
        typeof pack === 'object' &&
        Object.prototype.hasOwnProperty.call(pack, key)
          ? (pack as Record<string, unknown>)[key]
          : null;
      if (
        e &&
        e.size === size &&
        e.rgba instanceof Uint8Array &&
        e.rgba.length === size * size * 4
      ) {
        maps = [e.rgba, ...deriveTextureMaps(e.rgba, size, ns, rough, metal)];
      }
    }
    if (!maps) return null;
    // Plain `{data, width, height}` images (not VirtualCanvas, whose backing
    // stops at 512) that export at their own size.
    const mk = (bytes: Uint8Array, n: number, cs: string, role: string) => {
      const t = new CanvasTexture({
        data: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, n * n * 4),
        width: n,
        height: n,
      });
      t.wrapS = t.wrapT = 1000;
      t.flipY = false;
      t.colorSpace = cs;
      t.name = `ai_${key}_${role}`;
      t._pngDim = n;
      return t;
    };
    const ms = texMapSize(size);
    const ormTex = mk(maps[2], ms, 'srgb-linear', 'orm');
    // tslint:disable-next-line:no-any Spreadable MeshStandardMaterial params.
    const out: any = {map: mk(maps[0], size, 'srgb', 'albedo')};
    if (ns > 0) out.normalMap = mk(maps[1], ms, 'srgb-linear', 'normal');
    out.roughnessMap = ormTex;
    out.metalnessMap = ormTex;
    if (token) {
      if (aiMemo.size >= 32) aiMemo.clear();
      aiMemo.set(memoKey, out);
    }
    return {...out};
  };

  // Declarative `mesh.userData.xr.material = 'wood' | { preset, ...opts }`:
  // bakes the preset into the mesh's material (tinted by its color unless
  // `color` is given) without overriding maps the author set explicitly.
  const presetWarned = new Set<string>();
  // tslint:disable-next-line:no-any Dynamic Object3D node.
  const materializePreset = (node: any): void => {
    const spec = node?.userData?.xr?.material;
    let mat = node?.material;
    if (spec == null || !mat || typeof mat !== 'object' || Array.isArray(mat)) {
      return;
    }
    const o =
      typeof spec === 'string'
        ? {preset: spec}
        : typeof spec === 'object'
          ? spec
          : null;
    const name = String(o?.preset ?? o?.type ?? '');
    const kind = PRESET_NAMES.indexOf(name);
    const hasPrompt = Boolean(o) && o.prompt !== undefined && o.prompt !== null;
    const hasUvOpt =
      Boolean(o) &&
      (o.uvSpace != null ||
        o.tileSizeMeters != null ||
        o.uvOffsetMeters != null ||
        o.uvRotationDeg != null);
    // An AI texture (B5) needs the pack; the preset (if any) is the fallback.
    const ai = hasPrompt ? aiTextureMaps(o, kind) : null;
    if (!o || (kind < 0 && !ai)) {
      // A prompt or world-metric UV declaration without a preset falls
      // back to the existing material; only unknown preset names warn here.
      if (!((hasPrompt || hasUvOpt) && name === '') && !presetWarned.has(name)) {
        presetWarned.add(name);
        console.warn(
          `[three-live] userData.xr.material: unknown preset '${name}' (use ${PRESET_NAMES.join(', ')}).`,
        );
      }
      return;
    }
    if (mat._presetTint === undefined) {
      mat._presetTint = mat.color?.getHex?.() ?? 0xffffff;
    }
    if (mat._presetAoInt === undefined) {
      mat._presetAoInt = mat.aoMapIntensity ?? 1;
    }
    let key = '';
    try {
      key = JSON.stringify([
        hasUvOpt
          ? {
              ...o,
              uvSpace: undefined,
              tileSizeMeters: undefined,
              uvOffsetMeters: undefined,
              uvRotationDeg: undefined,
            }
          : o,
        mat._presetTint,
      ]);
    } catch {
      key = name;
    }
    if (mat._presetKey === key) return;
    if (mat._presetOwner && mat._presetOwner !== node) {
      // A material shared by meshes with different presets: give this mesh its
      // own copy instead of flip-flopping the shared one.
      const copy = Object.assign(
        Object.create(Object.getPrototypeOf(mat)),
        mat,
      );
      copy.color = new Color(mat._presetTint);
      copy.aoMapIntensity = mat._presetAoInt;
      for (const f of ['_presetKey', '_presetMaps', '_presetOwner'])
        copy[f] = undefined;
      for (const slot of PRESET_SLOTS) {
        if (mat._presetMaps?.[slot] && copy[slot] === mat._presetMaps[slot])
          copy[slot] = null;
      }
      node.material = mat = copy;
    }
    const r =
      ai ??
      makePreset(name, {
        ...o,
        color:
          o.color ??
          (mat._presetTint === 0xffffff ? undefined : mat._presetTint),
      });
    const owned: Record<string, unknown> = mat._presetMaps || {};
    for (const slot of PRESET_SLOTS) {
      if (!mat[slot] || mat[slot] === owned[slot]) {
        mat[slot] = r[slot] ?? null;
        owned[slot] = r[slot] ?? null;
      }
    }
    if (owned['map'] === mat.map) mat.color?.set?.(0xffffff);
    if (owned['roughnessMap'] === mat.roughnessMap) mat.roughness = 1;
    if (owned['metalnessMap'] === mat.metalnessMap) mat.metalness = 1;
    if (owned['aoMap'] === mat.aoMap) {
      mat.aoMapIntensity =
        r.aoMapIntensity !== undefined ? r.aoMapIntensity : mat._presetAoInt;
    }
    mat._presetMaps = owned;
    mat._presetKey = key;
    mat._presetOwner = node;
  };

  const exportsMap = {
    Box3,
    Sphere,
    CanvasTexture,
    ImprovedNoise,
    SimplexNoise,
    SpriteMaterial,
    Sprite,
    LineCurve,
    QuadraticBezierCurve,
    CubicBezierCurve,
    SplineCurve,
    EllipseCurve,
    ArcCurve,
    CurvePath,
    GridHelper,
    AxesHelper,
    ArrowHelper,
    Box3Helper,
    BoxHelper,
    ProceduralTexture,
  };

  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) {
      reg.authorNamespace = {};
    }
    Object.assign(reg.authorNamespace, exportsMap);
    reg.createCanvas = createCanvas;
    reg._procMaterialize = materializePreset;
    // Host-side helpers for the AI texture pipeline (three-live-ai, B5).
    reg.canonicalTextureSpec = canonicalTextureSpec;
    reg.deriveTextureMaps = deriveTextureMaps;
    reg.encodeRgbaPngDataUri = (rgba: Uint8Array, w: number, h: number) =>
      encodeRgbaToPngDataUri(rgba, w, h, false, false, MAX_TEXTURE_DIM).uri;
    reg.materializeDeclarativeGeometry = (node: unknown) => {
      reg._cadMaterialize?.(node);
      reg._lodMaterialize?.(node);
      reg._procMaterialize?.(node);
    };
  }

  if (presetHooks && (typeof ENABLE_SERVER_EXTRACT === 'undefined' || !ENABLE_SERVER_EXTRACT)) {
    const g = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : null;
    if (g && typeof g['__three_live_register_proc_hooks__'] === 'function') {
      (g['__three_live_register_proc_hooks__'] as (h: unknown) => void)(presetHooks);
    } else if (
      g &&
      hadNoDocument &&
      typeof g['__three_live_worker_hooks__'] === 'object' &&
      g['__three_live_worker_hooks__'] !== null
    ) {
      try {
        Object.defineProperty(g, '__three_live_proc_hooks__', {
          value: presetHooks,
          writable: false,
          configurable: true,
          enumerable: false,
        });
      } catch {}
    }
  }

  return exportsMap;
}

/**
 * `<three-live>` and `<xr-live>` plugin registering `Box3`, `Sphere`, and
 * procedural authoring utilities onto `THREE` and worker sandboxes.
 */
export const proceduralPlugin: ThreeLivePlugin = {
  name: 'procedural',
  onRegister(): void {
    registerWorkerExtensionInstaller(installProceduralExtension);
    installProceduralView();
    const reg = getSharedRegistry();
    reg.proceduralExtensionInstaller = installProceduralExtension;
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    installProceduralExtension(threeNs ?? null, reg);
    wakeLiveViewers();
  },
};
