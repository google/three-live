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
 * @fileoverview Physically based equirectangular float environments for path
 * tracing. `ThreeJsView` lights the rasterizer with PMREM CubeUV targets
 * (unusable by path tracers), so the photo pipeline rebuilds an equivalent
 * linear HDR equirect map from the same source of truth:
 *
 * - `daylight`: the `daylight.ts` sky model (gradient + soft halo, without the
 *   sun disc, which the analytic `DirectionalLight` sun already provides).
 * - `hdr`: the retained custom `environment-image` equirect source.
 * - `studio`: a neutral softbox studio approximating `RoomEnvironment`.
 */

import type {DaylightState} from '../daylight';

/** three.js constants (stable numeric values across r150+). */
export const FLOAT_TYPE = 1015;
export const HALF_FLOAT_TYPE = 1016;
export const UNSIGNED_BYTE_TYPE = 1009;
export const RGBA_FORMAT = 1023;
export const NEAREST_FILTER = 1003;
export const LINEAR_FILTER = 1006;
export const EQUIRECT_REFLECTION_MAPPING = 303;
export const CUBE_UV_REFLECTION_MAPPING = 306;
export const LINEAR_SRGB_COLOR_SPACE = 'srgb-linear';

// tslint:disable-next-line:no-any Texture constructor from the host's three.js copy.
export type TextureCtor = new (...args: any[]) => any;

const floatDataTextureClasses = new WeakMap<TextureCtor, TextureCtor>();

function getFloatDataTextureClass(TextureClass: TextureCtor): TextureCtor {
  let Sub = floatDataTextureClasses.get(TextureClass);
  if (!Sub) {
    try {
      // Putting `isDataTexture = true` on a subclass prototype ensures that
      // `envMap.clone()` (`new this.constructor().copy(this)` inside
      // `three-gpu-pathtracer`'s `preprocessEnvMap()`) preserves
      // `isDataTexture === true` instead of creating a plain `THREE.Texture`
      // that fails WebGL2 `texSubImage2D`.
      Sub = class FloatDataTexture extends TextureClass {};
      Object.defineProperty(Sub.prototype, 'isDataTexture', {
        value: true,
        writable: true,
        configurable: true,
      });
    } catch {
      Sub = TextureClass;
    }
    floatDataTextureClasses.set(TextureClass, Sub);
  }
  return Sub;
}

/** Wraps raw RGBA float pixels in a host `THREE.Texture` that behaves as a `DataTexture`. */
export function makeFloatDataTexture(
  TextureClass: TextureCtor,
  data: Float32Array,
  width: number,
  height: number,
  equirect: boolean,
  // tslint:disable-next-line:no-any
): any {
  const FloatDataTexture = getFloatDataTextureClass(TextureClass);
  const tex = new FloatDataTexture();
  tex.image = {data, width, height};
  if (tex.isDataTexture !== true) {
    tex.isDataTexture = true;
  }
  tex.type = FLOAT_TYPE;
  tex.format = RGBA_FORMAT;
  tex.flipY = false;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.magFilter = equirect ? LINEAR_FILTER : NEAREST_FILTER;
  tex.minFilter = equirect ? LINEAR_FILTER : NEAREST_FILTER;
  if (equirect) {
    tex.mapping = EQUIRECT_REFLECTION_MAPPING;
    tex.colorSpace = LINEAR_SRGB_COLOR_SPACE;
  } else {
    tex.colorSpace = '';
  }
  tex.needsUpdate = true;
  return tex;
}

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/**
 * Fills an equirect float buffer (three.js convention: row 0 = straight down,
 * `u = atan2(z, x) / 2π + 0.5`) by evaluating `fn(dx, dy, dz)`.
 */
export function fillEquirect(
  width: number,
  height: number,
  fn: (dx: number, dy: number, dz: number) => readonly [number, number, number],
): Float32Array {
  const out = new Float32Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    const el = ((j + 0.5) / height - 0.5) * Math.PI;
    const dy = Math.sin(el);
    const ce = Math.cos(el);
    for (let i = 0; i < width; i++) {
      const phi = ((i + 0.5) / width - 0.5) * 2 * Math.PI;
      const c = fn(ce * Math.cos(phi), dy, ce * Math.sin(phi));
      const o = (j * width + i) * 4;
      out[o] = c[0];
      out[o + 1] = c[1];
      out[o + 2] = c[2];
      out[o + 3] = 1;
    }
  }
  return out;
}

/** Linear sky radiance for path tracing (gradient + halo, no sun disc). */
export function daylightSkyRadiance(
  dx: number,
  dy: number,
  dz: number,
  state: DaylightState,
): [number, number, number] {
  const lerp = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    t: number,
  ): [number, number, number] => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
  if (dy < 0) {
    return lerp(state.skyHorizonColor, state.groundColor, smoothstep(0, 0.25, -dy));
  }
  const base = lerp(state.skyHorizonColor, state.skyZenithColor, Math.pow(clamp01(dy), 0.55));
  const ld = state.lightDirection;
  const sd = Math.max(0, dx * ld[0] + dy * ld[1] + dz * ld[2]);
  const halo = Math.pow(sd, state.isNight ? 24 : 14) * (state.isNight ? 0.25 : 0.45);
  return [
    base[0] + state.sunColor[0] * halo,
    base[1] + state.sunColor[1] * halo,
    base[2] + state.sunColor[2] * halo,
  ];
}

interface Softbox {
  readonly dir: readonly [number, number, number];
  readonly cosRadius: number;
  readonly radiance: number;
}

function sb(azDeg: number, elDeg: number, radiusDeg: number, radiance: number): Softbox {
  const az = (azDeg * Math.PI) / 180;
  const el = (elDeg * Math.PI) / 180;
  return {
    dir: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)],
    cosRadius: Math.cos((radiusDeg * Math.PI) / 180),
    radiance,
  };
}

const STUDIO_SOFTBOXES: readonly Softbox[] = [
  sb(0, 88, 28, 5.0), // overhead panel
  sb(-120, 22, 16, 7.0), // key softbox (front-left)
  sb(60, 18, 14, 4.0), // fill softbox (right)
  sb(170, 30, 18, 2.5), // rim (back)
];

/** Neutral studio radiance approximating `RoomEnvironment` (soft walls + softboxes). */
export function studioRadiance(dx: number, dy: number, dz: number): [number, number, number] {
  // Neutral walls: darker floor, brighter ceiling.
  let v = 0.32 + 0.3 * smoothstep(-0.6, 0.9, dy);
  for (const s of STUDIO_SOFTBOXES) {
    const c = dx * s.dir[0] + dy * s.dir[1] + dz * s.dir[2];
    if (c > s.cosRadius) {
      // Soft falloff at the panel edge.
      const t = smoothstep(s.cosRadius, s.cosRadius + (1 - s.cosRadius) * 0.35, c);
      v += s.radiance * t;
    }
  }
  return [v, v, v];
}

/** Converts an 8-bit sRGB `ImageData`-like source into linear RGBA floats (row 0 = bottom). */
export function srgb8ToLinearFloat(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  topDown: boolean,
): Float32Array {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = topDown ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const si = (sy * width + x) * 4;
      const di = (y * width + x) * 4;
      out[di] = lut[Number(rgba[si]) & 255];
      out[di + 1] = lut[Number(rgba[si + 1]) & 255];
      out[di + 2] = lut[Number(rgba[si + 2]) & 255];
      out[di + 3] = 1;
    }
  }
  return out;
}

/**
 * Returns a path-traceable version of a custom equirect `environment-image`
 * source: float/half `DataTexture`s pass through, LDR images are decoded to
 * linear floats via a 2D canvas.
 */
export function toPathTraceableEquirect(
  TextureClass: TextureCtor,
  // tslint:disable-next-line:no-any
  source: any,
  // tslint:disable-next-line:no-any
): any | null {
  if (!source) return null;
  const img = source.image;
  // Float/half data sources are traced directly; the caller sets (and later
  // restores) the equirect mapping.
  if (img && img.data && img.width > 0 && img.height > 0) return source;
  if (!img || typeof document === 'undefined') return null;
  const w = Math.min(1024, Number(img.naturalWidth || img.width) || 0);
  const h = Math.min(512, Number(img.naturalHeight || img.height) || 0);
  if (!(w > 0 && h > 0)) return null;
  try {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    return makeFloatDataTexture(TextureClass, srgb8ToLinearFloat(px, w, h, true), w, h, true);
  } catch {
    return null;
  }
}
