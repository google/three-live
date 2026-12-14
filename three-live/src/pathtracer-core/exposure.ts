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
 * @fileoverview Pure (DOM/GPU-free) photographic exposure + tone mapping math
 * shared by the GPU composite (`denoise.ts`) and the CPU composite used for
 * WebGPU viewers and unit tests. Tone curves match three.js r187
 * `tonemapping_pars_fragment` exactly (exposure applied separately).
 */

/** three.js `ToneMapping` constants. */
export const TONE_NONE = 0;
export const TONE_LINEAR = 1;
export const TONE_REINHARD = 2;
export const TONE_CINEON = 3;
export const TONE_ACES = 4;
export const TONE_AGX = 6;
export const TONE_NEUTRAL = 7;

export const AUTO_EXPOSURE_KEY = 0.18;
export const AUTO_EXPOSURE_MIN = 1 / 16;
export const AUTO_EXPOSURE_MAX = 16;

export interface AutoExposureOptions {
  /** Middle-grey target for the log-average luminance (default `0.18`). */
  readonly key?: number;
  readonly min?: number;
  readonly max?: number;
  /** Row-major RGBA stride (default 4). */
  readonly stride?: number;
}

/**
 * Center-weighted log-average ("geometric mean") luminance metering of a
 * linear HDR image, returning the exposure multiplier that maps it to `key`.
 * Per-pixel luminance is clamped to `[1e-4, 64]` so tiny sun/sky highlights
 * through windows cannot crush an interior. Pixels with alpha <= 0 (escaped
 * rays / background, as flagged by the GPU meter or a transparent render)
 * are excluded unless the whole frame is background.
 */
export function computeAutoExposure(
  data: ArrayLike<number>,
  width: number,
  height: number,
  options: AutoExposureOptions = {},
): number {
  const key = options.key ?? AUTO_EXPOSURE_KEY;
  const lo = options.min ?? AUTO_EXPOSURE_MIN;
  const hi = options.max ?? AUTO_EXPOSURE_MAX;
  const stride = options.stride ?? 4;
  if (!(width > 0 && height > 0) || data.length < width * height * stride) {
    return 1;
  }
  const meter = (useMask: boolean) => {
    let sumW = 0;
    let sumLog = 0;
    for (let y = 0; y < height; y++) {
      const ny = (y + 0.5) / height - 0.5;
      for (let x = 0; x < width; x++) {
        const nx = (x + 0.5) / width - 0.5;
        // Gentle center weighting (1.0 at center, ~0.4 in corners).
        const w = 1 / (1 + 3 * (nx * nx + ny * ny) * 2);
        const i = (y * width + x) * stride;
        if (useMask && stride >= 4 && !(Number(data[i + 3]) > 0)) continue;
        const r = Number(data[i]);
        const g = Number(data[i + 1]);
        const b = Number(data[i + 2]);
        let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (!Number.isFinite(l)) continue;
        l = l < 1e-4 ? 1e-4 : l > 64 ? 64 : l;
        sumLog += w * Math.log(l);
        sumW += w;
      }
    }
    return {sumW, sumLog};
  };
  let {sumW, sumLog} = meter(true);
  if (sumW <= 0) ({sumW, sumLog} = meter(false));
  if (sumW <= 0) return 1;
  const avg = Math.exp(sumLog / sumW);
  const e = key / avg;
  return e < lo ? lo : e > hi ? hi : e;
}

function sat(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Applies a three.js tone curve (exposure already applied) in place on `c`. */
export function toneMapRGB(mode: number, c: [number, number, number]): void {
  let [r, g, b] = c;
  switch (mode) {
    case TONE_LINEAR:
      r = sat(r);
      g = sat(g);
      b = sat(b);
      break;
    case TONE_REINHARD:
      r = sat(r / (1 + r));
      g = sat(g / (1 + g));
      b = sat(b / (1 + b));
      break;
    case TONE_CINEON: {
      const f = (v: number) => {
        v = Math.max(0, v - 0.004);
        return Math.pow((v * (6.2 * v + 0.5)) / (v * (6.2 * v + 1.7) + 0.06), 2.2);
      };
      r = f(r);
      g = f(g);
      b = f(b);
      break;
    }
    case TONE_ACES: {
      const s = 1 / 0.6;
      const ir = (0.59719 * r + 0.35458 * g + 0.04823 * b) * s;
      const ig = (0.076 * r + 0.90834 * g + 0.01566 * b) * s;
      const ib = (0.0284 * r + 0.13383 * g + 0.83777 * b) * s;
      const fit = (v: number) =>
        (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
      const fr = fit(ir);
      const fg = fit(ig);
      const fb = fit(ib);
      r = sat(1.60475 * fr - 0.53108 * fg - 0.07367 * fb);
      g = sat(-0.10208 * fr + 1.10813 * fg - 0.00605 * fb);
      b = sat(-0.00327 * fr - 0.07276 * fg + 1.07602 * fb);
      break;
    }
    case TONE_AGX: {
      // sRGB -> Rec2020
      let x = 0.6274 * r + 0.3293 * g + 0.0433 * b;
      let y = 0.0691 * r + 0.9195 * g + 0.0113 * b;
      let z = 0.0164 * r + 0.088 * g + 0.8956 * b;
      // Inset
      const ix = 0.856627153315983 * x + 0.0951212405381588 * y + 0.0482516061458583 * z;
      const iy = 0.137318972929847 * x + 0.761241990602591 * y + 0.101439036467562 * z;
      const iz = 0.11189821299995 * x + 0.0767994186031903 * y + 0.811302368396859 * z;
      const minEv = -12.47393;
      const maxEv = 4.026069;
      const enc = (v: number) => {
        v = Math.log2(Math.max(v, 1e-10));
        v = sat((v - minEv) / (maxEv - minEv));
        const v2 = v * v;
        const v4 = v2 * v2;
        return 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
      };
      const ex = enc(ix);
      const ey = enc(iy);
      const ez = enc(iz);
      // Outset
      x = 1.1271005818144368 * ex - 0.11060664309660323 * ey - 0.016493938717834573 * ez;
      y = -0.1413297634984383 * ex + 1.157823702216272 * ey - 0.016493938717834257 * ez;
      z = -0.14132976349843826 * ex - 0.11060664309660294 * ey + 1.2519364065950405 * ez;
      x = Math.pow(Math.max(0, x), 2.2);
      y = Math.pow(Math.max(0, y), 2.2);
      z = Math.pow(Math.max(0, z), 2.2);
      // Rec2020 -> sRGB
      r = sat(1.6605 * x - 0.5876 * y - 0.0728 * z);
      g = sat(-0.1246 * x + 1.1329 * y - 0.0083 * z);
      b = sat(-0.0182 * x - 0.1006 * y + 1.1187 * z);
      break;
    }
    case TONE_NEUTRAL: {
      const start = 0.8 - 0.04;
      const desat = 0.15;
      const mn = Math.min(r, Math.min(g, b));
      const off = mn < 0.08 ? mn - 6.25 * mn * mn : 0.04;
      r -= off;
      g -= off;
      b -= off;
      const peak = Math.max(r, Math.max(g, b));
      if (peak >= start) {
        const d = 1 - start;
        const np = 1 - (d * d) / (peak + d - start);
        const k = np / peak;
        r *= k;
        g *= k;
        b *= k;
        const t = 1 - 1 / (desat * (peak - np) + 1);
        r += (np - r) * t;
        g += (np - g) * t;
        b += (np - b) * t;
      }
      break;
    }
    default:
      break;
  }
  c[0] = r;
  c[1] = g;
  c[2] = b;
}

/** Linear -> sRGB transfer (three.js `sRGBTransferOETF`). */
export function linearToSrgb(v: number): number {
  v = v < 0 ? 0 : v;
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/**
 * CPU composite of a linear HDR RGBA float image (`topDown` row order) to
 * 8-bit sRGB RGBA (top-down), applying `exposure` and a three.js tone curve.
 */
export function compositeLinearToSrgb8(
  data: ArrayLike<number>,
  width: number,
  height: number,
  exposure: number,
  toneMapping: number,
  topDown = true,
  transparent = false,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const c: [number, number, number] = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    const sy = topDown ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const si = (sy * width + x) * 4;
      const di = (y * width + x) * 4;
      const a = Number(data[si + 3]);
      // Transparent renders accumulate premultiplied colour; un-premultiply.
      const k = transparent && a > 1e-4 && a < 1 ? exposure / a : exposure;
      c[0] = Math.max(0, Number(data[si]) || 0) * k;
      c[1] = Math.max(0, Number(data[si + 1]) || 0) * k;
      c[2] = Math.max(0, Number(data[si + 2]) || 0) * k;
      toneMapRGB(toneMapping, c);
      out[di] = Math.round(255 * sat(linearToSrgb(c[0])));
      out[di + 1] = Math.round(255 * sat(linearToSrgb(c[1])));
      out[di + 2] = Math.round(255 * sat(linearToSrgb(c[2])));
      out[di + 3] = transparent && Number.isFinite(a) ? Math.round(255 * sat(a)) : 255;
    }
  }
  return out;
}

/** GLSL tone curves (exposure applied by the caller), mirroring `toneMapRGB`. */
export const TONEMAP_GLSL = /* glsl */ `
vec3 tlRRT(vec3 v){vec3 a=v*(v+0.0245786)-0.000090537;vec3 b=v*(0.983729*v+0.4329510)+0.238081;return a/b;}
vec3 tlAgxC(vec3 x){vec3 x2=x*x;vec3 x4=x2*x2;return 15.5*x4*x2-40.14*x4*x+31.96*x4-6.868*x2*x+0.4298*x2+0.1191*x-0.00232;}
vec3 tlToneMap(vec3 c,int m){
if(m==1)return clamp(c,0.,1.);
if(m==2)return clamp(c/(1.+c),0.,1.);
if(m==3){c=max(vec3(0.),c-0.004);return pow((c*(6.2*c+.5))/(c*(6.2*c+1.7)+.06),vec3(2.2));}
if(m==4){c*=1./0.6;c=mat3(.59719,.076,.0284,.35458,.90834,.13383,.04823,.01566,.83777)*c;c=tlRRT(c);
c=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602)*c;return clamp(c,0.,1.);}
if(m==6){c=mat3(.6274,.0691,.0164,.3293,.9195,.088,.0433,.0113,.8956)*c;
c=mat3(.856627153315983,.137318972929847,.11189821299995,.0951212405381588,.761241990602591,.0767994186031903,.0482516061458583,.101439036467562,.811302368396859)*c;
c=clamp((log2(max(c,1e-10))+12.47393)/16.499999,0.,1.);c=tlAgxC(c);
c=mat3(1.1271005818144368,-.1413297634984383,-.14132976349843826,-.11060664309660323,1.157823702216272,-.11060664309660294,-.016493938717834573,-.016493938717834257,1.2519364065950405)*c;
c=pow(max(vec3(0.),c),vec3(2.2));c=mat3(1.6605,-.1246,-.0182,-.5876,1.1329,-.1006,-.0728,-.0083,1.1187)*c;return clamp(c,0.,1.);}
if(m==7){float x=min(c.r,min(c.g,c.b));float o=x<.08?x-6.25*x*x:.04;c-=o;float p=max(c.r,max(c.g,c.b));
if(p<.76)return c;float d=.24;float np=1.-d*d/(p+d-.76);c*=np/p;float g=1.-1./(.15*(p-np)+1.);return mix(c,vec3(np),g);}
return c;}
vec3 tlSrgb(vec3 v){v=max(v,vec3(0.));return mix(1.055*pow(v,vec3(1./2.4))-.055,v*12.92,vec3(lessThanEqual(v,vec3(.0031308))));}
`;
