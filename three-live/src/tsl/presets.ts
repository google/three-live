/**
 * @license
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * @fileoverview Loop-Free TSL (`extras.tsl` v1) preset lowerers for non-PBR
 * Three.js materials (`MeshNormalMaterial`, `MeshToonMaterial`).
 *
 * Registered into `getSharedRegistry().tslNonPbrLowerer` by
 * `installTslExtension()` so viewer-only bundles pay 0 B.
 */

import type {TslIrNode, TslMaterialGraph} from './ir';

export interface NonPbrTslLowering {
  readonly tslGraph: TslMaterialGraph;
  readonly unlit?: boolean;
  readonly roughness?: number;
  readonly metalness?: number;
}

/**
 * Appends the exact sRGB EOTF of a [0, 1] `vec3` node and returns its index:
 * `mix(c / 12.92, pow((c + 0.055) / 1.055, 2.4), step(0.04045, c))`.
 */
function pushSrgbDecode(nodes: TslIrNode[], c: number): number {
  const k = (v: number) => nodes.push({op: 'const', type: 'float', value: [v]}) - 1;
  const lo = nodes.push({op: 'div', type: 'vec3', args: [c, k(12.92)]}) - 1;
  const sum = nodes.push({op: 'add', type: 'vec3', args: [c, k(0.055)]}) - 1;
  const base = nodes.push({op: 'div', type: 'vec3', args: [sum, k(1.055)]}) - 1;
  const hi = nodes.push({op: 'pow', type: 'vec3', args: [base, k(2.4)]}) - 1;
  const edge = k(0.04045);
  const sel = nodes.push({op: 'step', type: 'vec3', args: [edge, c]}) - 1;
  return nodes.push({op: 'mix', type: 'vec3', args: [lo, hi, sel]}) - 1;
}

/**
 * Builds the `extras.tsl` v1 graph for `MeshNormalMaterial`. Three.js writes
 * `normalize(viewNormal) * 0.5 + 0.5` to the framebuffer without color-space
 * conversion, so the linear output is the sRGB decode of that value. View-space
 * normals are not representable in extras.tsl, so world-space normals are used
 * (SHADE-15: an approximation surfaced as TL113 by the scene audit).
 */
export function buildNormalMaterialTslGraph(): TslMaterialGraph {
  const nodes: TslIrNode[] = [
    {op: 'builtin', type: 'vec3', name: 'normalWorld'},
    {op: 'normalize', type: 'vec3', args: [0]},
    {op: 'const', type: 'vec3', value: [0.5, 0.5, 0.5]},
    {op: 'mul', type: 'vec3', args: [1, 2]},
    {op: 'add', type: 'vec3', args: [3, 2]},
  ];
  const color = pushSrgbDecode(nodes, 4);
  return {
    version: 1,
    nodes,
    outputs: {color},
  };
}

/** Max gradientMap texels lowered to an exact nearest-sampled step chain. */
export const MAX_TOON_GRADIENT_TEXELS = 24;

/**
 * Builds the `extras.tsl` v1 graph for `MeshToonMaterial` (SHADE-14), following
 * Three.js `getGradientIrradiance`: `u = dot(N, L) * 0.5 + 0.5`, then
 * - no gradientMap: `mix(0.7, 1.0, step(0.7, u))` (two tones, edge at N.L = 0.4);
 * - gradientMap: the nearest-sampled `.r` texel at `u` (exact step chain).
 * The result modulates `baseRgb`; the lit renderer still applies its own
 * Lambert lighting, so this remains an approximation (TL113).
 *
 * @param gradient row-0 `.r` texel values of the gradientMap (linear), or a
 *     number / undefined for the default two-tone ramp.
 */
export function buildToonMaterialTslGraph(
  baseRgb: readonly [number, number, number],
  gradient?: readonly number[] | number,
  lightDir: readonly [number, number, number] = [0.5, 0.8, 0.4],
): TslMaterialGraph {
  const lx = Number.isFinite(lightDir[0]) ? lightDir[0] : 0.5;
  const ly = Number.isFinite(lightDir[1]) ? lightDir[1] : 0.8;
  const lz = Number.isFinite(lightDir[2]) ? lightDir[2] : 0.4;
  const lLen = Math.hypot(lx, ly, lz) || 1;
  const nL: [number, number, number] = [lx / lLen, ly / lLen, lz / lLen];
  const br = Number.isFinite(baseRgb[0]) ? Math.max(0, Math.min(1, baseRgb[0])) : 1;
  const bg = Number.isFinite(baseRgb[1]) ? Math.max(0, Math.min(1, baseRgb[1])) : 1;
  const bb = Number.isFinite(baseRgb[2]) ? Math.max(0, Math.min(1, baseRgb[2])) : 1;

  const nodes: TslIrNode[] = [];
  const push = (n: TslIrNode) => nodes.push(n) - 1;
  const k = (v: number) => push({op: 'const', type: 'float', value: [v]});
  const nw = push({op: 'builtin', type: 'vec3', name: 'normalWorld'});
  const n = push({op: 'normalize', type: 'vec3', args: [nw]});
  const l = push({op: 'const', type: 'vec3', value: nL});
  const dotNL = push({op: 'dot', type: 'float', args: [n, l]});
  const half = k(0.5);
  const u = push({
    op: 'add',
    type: 'float',
    args: [push({op: 'mul', type: 'float', args: [dotNL, half]}), half],
  });

  let shade: number;
  const texels = Array.isArray(gradient)
    ? gradient.filter((v) => Number.isFinite(v)).slice(0, MAX_TOON_GRADIENT_TEXELS)
    : [];
  if (texels.length >= 1) {
    // Nearest sampling with clamp-to-edge: texel floor(u * W).
    const w = texels.length;
    shade = k(texels[0]);
    for (let i = 1; i < w; i++) {
      const delta = texels[i] - texels[i - 1];
      if (Math.abs(delta) < 1e-7) continue;
      const st = push({op: 'step', type: 'float', args: [k(i / w), u]});
      const term = push({op: 'mul', type: 'float', args: [st, k(delta)]});
      shade = push({op: 'add', type: 'float', args: [shade, term]});
    }
  } else {
    const st = push({op: 'step', type: 'float', args: [k(0.7), u]});
    shade = push({op: 'mix', type: 'float', args: [k(0.7), k(1.0), st]});
  }
  const shade3 = push({op: 'construct', type: 'vec3', args: [shade, shade, shade]});
  const base = push({op: 'const', type: 'vec3', value: [br, bg, bb]});
  const color = push({op: 'mul', type: 'vec3', args: [base, shade3]});
  return {
    version: 1,
    nodes,
    outputs: {color},
  };
}

/**
 * Reads the row-0 red channel of a Three.js `gradientMap` `DataTexture` as
 * linear values (or `null` when no CPU pixel data is available).
 */
// tslint:disable-next-line:no-any Dynamic Three.js Texture instances across realms.
export function readToonGradientTexels(tex: any): number[] | null {
  const img = tex?.image;
  const data = img?.data;
  const w = Math.floor(Number(img?.width ?? 0));
  const h = Math.max(1, Math.floor(Number(img?.height ?? 1)));
  if (!data || typeof data.length !== 'number' || w <= 0) return null;
  const px = w * h;
  const fmt = Number(tex?.format ?? 0);
  const ch =
    fmt === 1028 || fmt === 1021 || fmt === 1024 || data.length === px
      ? 1
      : fmt === 1030 || fmt === 1025 || data.length === px * 2
        ? 2
        : fmt === 1022 || data.length === px * 3
          ? 3
          : 4;
  if (data.length < w * ch) return null;
  const scale =
    data instanceof Uint8Array || data instanceof Uint8ClampedArray
      ? 1 / 255
      : data instanceof Uint16Array
        ? 1 / 65535
        : 1;
  const srgb = tex?.colorSpace === 'srgb';
  const out: number[] = [];
  for (let i = 0; i < w; i++) {
    let v = Number(data[i * ch]) * scale;
    if (!Number.isFinite(v)) v = 0;
    v = Math.max(0, Math.min(1, v));
    if (srgb) v = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    out.push(v);
  }
  return out;
}

/**
 * Lowers supported non-PBR Three.js materials (`MeshNormalMaterial`,
 * `MeshToonMaterial`) to loop-free `extras.tsl` v1 graphs + PBR fallbacks.
 */
// tslint:disable-next-line:no-any Dynamic Three.js Material instances across realms.
export function lowerNonPbrMaterialToTsl(
  mat: any,
  baseRgb: readonly [number, number, number],
  lightDir: readonly [number, number, number] = [0.5, 0.8, 0.4],
): NonPbrTslLowering | null {
  if (!mat || typeof mat !== 'object') return null;
  const mType = String(mat.type ?? '');
  if (mat.isMeshNormalMaterial || mType === 'MeshNormalMaterial') {
    return {
      tslGraph: buildNormalMaterialTslGraph(),
      unlit: true,
    };
  }
  if (mat.isMeshToonMaterial || mType === 'MeshToonMaterial') {
    const texels = mat.gradientMap ? readToonGradientTexels(mat.gradientMap) : null;
    return {
      tslGraph: buildToonMaterialTslGraph(baseRgb, texels ?? undefined, lightDir),
      roughness: 1.0,
      metalness: 0.0,
    };
  }
  return null;
}
