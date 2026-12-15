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
 * @fileoverview Portable Static PBR Texture Baker & Mean-Color Prober for
 * `extras.tsl` v1 material graphs (used by Phase C7 GLSL transpilation and
 * optional `bakeTslFallbackTextures` export mode).
 *
 * Kept separate from `three-live-viewer.min.js`, `three-live.min.js`, and
 * `three-live-sandbox-engine.min.js` (registered on `getSharedRegistry().tslPbrBaker`
 * by `three-live/tsl`, `three-live/full`, and compiler bundles) so core bundles
 * pay 0 B.
 */

import {encodeRgbaToPngDataUri} from '../png-encode';
import {evaluateTslGraphCpu} from './cpu';
import {
  validateTslGraph,
  type TslMaterialGraph,
  type ValidatedTslGraph,
} from './ir';

// Capture the native Rust Boa baker hook once at module initialization (before
// `installSandboxHardening()` removes and locks `__three_live_native_bake_tsl_pbr__`
// to `undefined` on `globalThis`) so untrusted scripts can neither spoof nor invoke it.
type NativeTslPbrBakerFn = (
  graphJson: string,
  r: number,
  g: number,
  b: number,
  a: number,
  rough: number,
  met: number,
  size: number,
) => string | null;

const capturedNativeBakeTslPbr: NativeTslPbrBakerFn | null =
  typeof globalThis !== 'undefined' &&
  typeof (globalThis as Record<string, unknown>)[
    '__three_live_native_bake_tsl_pbr__'
  ] === 'function'
    ? ((globalThis as Record<string, unknown>)[
        '__three_live_native_bake_tsl_pbr__'
      ] as NativeTslPbrBakerFn)
    : null;

export const DEFAULT_SHADER_BAKE_SIZE = 256;
export const MAX_SHADER_BAKE_SIZE = 512;
export const MAX_BAKED_SHADER_TEXTURES = 8;

export interface TslBakeOptions {
  /** Square texture dimension (default 256, clamped 16..512). */
  readonly size?: number;
  /** Fallback linear baseColor [r, g, b, a]. */
  readonly baseColor?: readonly [number, number, number, number];
  /** Fallback PBR roughness (default 0.5). */
  readonly baseRoughness?: number;
  /** Fallback PBR metalness (default 0). */
  readonly baseMetallic?: number;
  /** Whether to bake a `t = 0` texture for UV+time shaders (default true). */
  readonly allowTimePreviewTexture?: boolean;
  /** When false (e.g. `MAX_BAKED_SHADER_TEXTURES` reached), skip PNG bake and run cheap 16x16 factor probe. */
  readonly allowTextures?: boolean;
}

export interface BakedTslFallbackPbr {
  readonly mode: 'texture-static' | 'texture-t0' | 'factor-probe';
  readonly baseColorUri?: string;
  readonly metallicRoughnessUri?: string;
  readonly emissiveUri?: string;
  readonly baseColorFactor?: [number, number, number, number];
  readonly emissiveFactor?: [number, number, number];
  readonly roughnessFactor?: number;
  readonly metalnessFactor?: number;
}

function linearToSrgbU8(c: number): number {
  const cl = Math.max(0, Math.min(1, Number.isFinite(c) ? c : 0));
  const s =
    cl <= 0.0031308 ? cl * 12.92 : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.floor(Math.max(0, Math.min(1, s)) * 255 + 0.5)));
}

function clampU8(c: number): number {
  const cl = Math.max(0, Math.min(1, Number.isFinite(c) ? c : 0));
  return Math.max(0, Math.min(255, Math.floor(cl * 255 + 0.5)));
}

interface TslBakeClassification {
  readonly mode: 'texture-static' | 'texture-t0' | 'factor-probe';
  readonly usesUv: boolean;
}

export function classifyTslGraphForBake(
  graph: ValidatedTslGraph,
): TslBakeClassification {
  let usesUv = false;
  let usesTime = false;
  let usesViewOrGeom = false;
  for (let i = 0; i < graph.nodes.length; i++) {
    if (!graph.fragmentReachable[i]) continue;
    const n = graph.nodes[i];
    if (n.op === 'builtin') {
      if (n.builtin === 'uv') usesUv = true;
      else if (n.builtin === 'time') usesTime = true;
      else usesViewOrGeom = true;
    } else if (
      n.op === 'fresnel' ||
      n.op === 'triplanar' ||
      n.op === 'bumpFromHeight'
    ) {
      usesViewOrGeom = true;
    }
  }
  if (usesViewOrGeom) return {mode: 'factor-probe', usesUv};
  if (usesTime) return {mode: 'texture-t0', usesUv};
  return {mode: 'texture-static', usesUv};
}

/**
 * Bakes portable static glTF 2.0 PBR fallback maps (`baseColorTexture`,
 * `emissiveTexture`, `metallicRoughnessTexture`) or a representative `16×16`
 * mean-color `baseColorFactor` probe for a validated `extras.tsl` graph.
 */
export function bakeTslFallbackPbr(
  rawGraph: TslMaterialGraph,
  validatedOrNull?: ValidatedTslGraph | null,
  opts: TslBakeOptions = {},
): BakedTslFallbackPbr | null {
  const graph =
    validatedOrNull ??
    (() => {
      const res = validateTslGraph(rawGraph);
      return res.ok ? res.graph : null;
    })();
  if (!graph) return null;
  if (!graph.fragmentReachable.some((r) => r === 1)) return null;

  const baseColor = opts.baseColor ?? [1, 1, 1, 1];
  const baseRoughness =
    typeof opts.baseRoughness === 'number' && Number.isFinite(opts.baseRoughness)
      ? Math.max(0, Math.min(1, opts.baseRoughness))
      : 0.5;
  const baseMetallic =
    typeof opts.baseMetallic === 'number' && Number.isFinite(opts.baseMetallic)
      ? Math.max(0, Math.min(1, opts.baseMetallic))
      : 0;
  const dim = Math.max(
    16,
    Math.min(
      MAX_SHADER_BAKE_SIZE,
      Math.floor(
        typeof opts.size === 'number' && Number.isFinite(opts.size)
          ? opts.size
          : DEFAULT_SHADER_BAKE_SIZE,
      ),
    ),
  );
  const allowTimePreview = opts.allowTimePreviewTexture !== false;

  const cls = classifyTslGraphForBake(graph);

  // Pure constant / uniform shader without UV: emit exact scalar factors (0-byte texture overhead!)
  if (cls.mode === 'texture-static' && !cls.usesUv) {
    const ev = evaluateTslGraphCpu(graph, {uv: [0.5, 0.5], time: 0});
    const out: {
      mode: 'factor-probe';
      baseColorFactor?: [number, number, number, number];
      emissiveFactor?: [number, number, number];
      roughnessFactor?: number;
      metalnessFactor?: number;
    } = {mode: 'factor-probe'};
    if (ev.color || ev.opacity !== undefined) {
      const rgb = ev.color ?? [baseColor[0], baseColor[1], baseColor[2]];
      const a = ev.opacity ?? baseColor[3];
      out.baseColorFactor = [
        Math.max(0, Math.min(1, rgb[0])),
        Math.max(0, Math.min(1, rgb[1])),
        Math.max(0, Math.min(1, rgb[2])),
        Math.max(0, Math.min(1, a)),
      ];
    }
    if (ev.emissive) {
      out.emissiveFactor = [
        Math.max(0, Math.min(1, ev.emissive[0])),
        Math.max(0, Math.min(1, ev.emissive[1])),
        Math.max(0, Math.min(1, ev.emissive[2])),
      ];
    }
    if (ev.roughness !== undefined) out.roughnessFactor = Math.max(0, Math.min(1, ev.roughness));
    if (ev.metalness !== undefined) out.metalnessFactor = Math.max(0, Math.min(1, ev.metalness));
    return out;
  }

  // View/normal/position-dependent shaders (e.g. Fresnel) or texture-cap overflow: 16x16 probe
  if (
    opts.allowTextures === false ||
    cls.mode === 'factor-probe' ||
    (cls.mode === 'texture-t0' && !allowTimePreview)
  ) {
    const N = 16;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    let sumER = 0;
    let sumEG = 0;
    let sumEB = 0;
    let sumRough = 0;
    let sumMet = 0;
    let hasCol = false;
    let hasEm = false;
    let hasRough = false;
    let hasMet = false;
    // SHADE-23: average over the visible hemisphere of a unit sphere seen along
    // +Z, weighted by its projected (screen) area: dA_screen = cos(t) sin(t) dt dp.
    // Positions lie on the sphere (position == normal).
    let total = 0;

    for (let iy = 0; iy < N; iy++) {
      const v = (iy + 0.5) / N;
      const theta = v * Math.PI * 0.5; // 0..pi/2 from normal toward grazing angle
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const w = sinT * cosT;
      for (let ix = 0; ix < N; ix++) {
        const u = (ix + 0.5) / N;
        const phi = u * Math.PI * 2;
        const nx = sinT * Math.cos(phi);
        const ny = sinT * Math.sin(phi);
        const nz = cosT;
        total += w;
        const ev = evaluateTslGraphCpu(graph, {
          uv: [u, v],
          positionLocal: [nx, ny, nz],
          positionWorld: [nx, ny, nz],
          normalLocal: [nx, ny, nz],
          normalWorld: [nx, ny, nz],
          viewDirection: [0, 0, 1],
          time: 0,
        });
        if (ev.color || ev.opacity !== undefined) {
          hasCol = true;
          const rgb = ev.color ?? [baseColor[0], baseColor[1], baseColor[2]];
          sumR += w * Math.max(0, Math.min(1, rgb[0]));
          sumG += w * Math.max(0, Math.min(1, rgb[1]));
          sumB += w * Math.max(0, Math.min(1, rgb[2]));
          sumA += w * Math.max(0, Math.min(1, ev.opacity ?? baseColor[3]));
        }
        if (ev.emissive) {
          hasEm = true;
          sumER += w * Math.max(0, Math.min(1, ev.emissive[0]));
          sumEG += w * Math.max(0, Math.min(1, ev.emissive[1]));
          sumEB += w * Math.max(0, Math.min(1, ev.emissive[2]));
        }
        if (ev.roughness !== undefined) {
          hasRough = true;
          sumRough += w * Math.max(0, Math.min(1, ev.roughness));
        }
        if (ev.metalness !== undefined) {
          hasMet = true;
          sumMet += w * Math.max(0, Math.min(1, ev.metalness));
        }
      }
    }

    return {
      mode: 'factor-probe',
      ...(hasCol
        ? {
            baseColorFactor: [
              sumR / total,
              sumG / total,
              sumB / total,
              sumA / total,
            ],
          }
        : {}),
      ...(hasEm
        ? {emissiveFactor: [sumER / total, sumEG / total, sumEB / total]}
        : {}),
      ...(hasRough ? {roughnessFactor: sumRough / total} : {}),
      ...(hasMet ? {metalnessFactor: sumMet / total} : {}),
    };
  }

  // UV-only or UV+time preview: try captured native Rust Boa baker first for speed
  if (capturedNativeBakeTslPbr) {
    try {
      const resJson = capturedNativeBakeTslPbr(
        JSON.stringify(rawGraph),
        baseColor[0],
        baseColor[1],
        baseColor[2],
        baseColor[3],
        baseRoughness,
        baseMetallic,
        dim,
      );
      if (typeof resJson === 'string' && resJson.length > 2) {
        const parsed = JSON.parse(resJson) as {
          albedoUri?: string | null;
          ormUri?: string | null;
          emissiveUri?: string | null;
        };
        if (parsed.albedoUri || parsed.ormUri || parsed.emissiveUri) {
          return {
            mode: cls.mode,
            ...(parsed.albedoUri ? {baseColorUri: parsed.albedoUri} : {}),
            ...(parsed.ormUri ? {metallicRoughnessUri: parsed.ormUri} : {}),
            ...(parsed.emissiveUri ? {emissiveUri: parsed.emissiveUri} : {}),
          };
        }
      }
    } catch {
      // Fall through cleanly to pure-TS CPU baker
    }
  }

  // Pure-TS CPU reference baker (matches `compiler/src/tsl.rs::bake_tsl_pbr_maps` bit-for-bit)
  const needAlbedo =
    graph.outputs.color !== undefined || graph.outputs.opacity !== undefined;
  const needOrm =
    graph.outputs.roughness !== undefined ||
    graph.outputs.metalness !== undefined;
  const needEmissive = graph.outputs.emissive !== undefined;

  const pixelCount = dim * dim;
  const albedo = needAlbedo ? new Uint8Array(pixelCount * 4) : null;
  const orm = needOrm ? new Uint8Array(pixelCount * 4) : null;
  const emissive = needEmissive ? new Uint8Array(pixelCount * 4) : null;

  for (let y = 0; y < dim; y++) {
    const v = (y + 0.5) / dim;
    const py = (1 - v) * 2 - 1;
    for (let x = 0; x < dim; x++) {
      const u = (x + 0.5) / dim;
      const px = u * 2 - 1;
      const ev = evaluateTslGraphCpu(graph, {
        positionLocal: [px, py, 0],
        positionWorld: [px, py, 0],
        normalLocal: [0, 0, 1],
        normalWorld: [0, 0, 1],
        viewDirection: [0, 0, 1],
        uv: [u, v],
        vertexColor: [1, 1, 1, 1],
        instanceIndex: 0,
        time: 0,
      });
      const off = (y * dim + x) * 4;
      if (albedo) {
        const rgb = ev.color ?? [baseColor[0], baseColor[1], baseColor[2]];
        const a = ev.opacity ?? baseColor[3];
        albedo[off] = linearToSrgbU8(rgb[0]);
        albedo[off + 1] = linearToSrgbU8(rgb[1]);
        albedo[off + 2] = linearToSrgbU8(rgb[2]);
        albedo[off + 3] = clampU8(a);
      }
      if (orm) {
        orm[off] = 255;
        orm[off + 1] = clampU8(ev.roughness ?? baseRoughness);
        orm[off + 2] = clampU8(ev.metalness ?? baseMetallic);
        orm[off + 3] = 255;
      }
      if (emissive) {
        const em = ev.emissive ?? [0, 0, 0];
        emissive[off] = linearToSrgbU8(em[0]);
        emissive[off + 1] = linearToSrgbU8(em[1]);
        emissive[off + 2] = linearToSrgbU8(em[2]);
        emissive[off + 3] = 255;
      }
    }
  }

  return {
    mode: cls.mode,
    ...(albedo ? {baseColorUri: encodeRgbaToPngDataUri(albedo, dim, dim).uri} : {}),
    ...(orm
      ? {metallicRoughnessUri: encodeRgbaToPngDataUri(orm, dim, dim).uri}
      : {}),
    ...(emissive
      ? {emissiveUri: encodeRgbaToPngDataUri(emissive, dim, dim).uri}
      : {}),
  };
}
