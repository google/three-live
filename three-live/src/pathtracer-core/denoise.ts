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
 * @fileoverview WebGL2 photo post pipeline for path-traced images:
 *
 * 1. G-buffer pass (MRT): albedo + view-space normal / linear depth of the
 *    exact camera view (transparent glass skipped so the guide shows what the
 *    tracer sees through windows).
 * 2. Demodulation + firefly clamp + spatial variance estimate.
 * 3. Five edge-stopping À-Trous wavelet passes (steps 1..16) guided by
 *    normal, depth and variance-scaled luminance (SVGF-style, spatial only).
 * 4. Remodulation, exposure, three.js tone curve, sRGB -> RGBA8 readback.
 *
 * Built only from the host viewer's own three.js classes (`ThreeJsView.three`)
 * so it renders with the viewer's `WebGLRenderer` without a second copy.
 */

import {computeAutoExposure, TONEMAP_GLSL} from './exposure';
import {FLOAT_TYPE, HALF_FLOAT_TYPE, NEAREST_FILTER, RGBA_FORMAT, UNSIGNED_BYTE_TYPE} from './environment';

// tslint:disable:no-any Host three.js objects.

const GLSL3 = '300 es';
const DOUBLE_SIDE = 2;

const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const GBUF_VERT = /* glsl */ `
#include <common>
#include <batching_pars_vertex>
#include <color_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
uniform mat3 uMapTransform;
varying vec3 vN;
varying float vDepth;
varying vec2 vMapUv;
void main(){
  #include <color_vertex>
  #include <morphinstance_vertex>
  #include <morphcolor_vertex>
  #include <batching_vertex>
  #include <beginnormal_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vN = normalize(transformedNormal);
  vDepth = -mvPosition.z;
  vMapUv = (uMapTransform * vec3(uv, 1.0)).xy;
}`;

const GBUF_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uColor;
uniform sampler2D uMap;
uniform float uHasMap;
uniform float uAlphaTest;
varying vec3 vN;
varying float vDepth;
varying vec2 vMapUv;
#include <color_pars_fragment>
layout(location = 0) out vec4 gAlbedo;
layout(location = 1) out vec4 gNormalDepth;
void main(){
  vec4 a = vec4(uColor, 1.0);
  if (uHasMap > 0.5) a *= texture(uMap, vMapUv);
  #if defined(USE_COLOR_ALPHA) || defined(USE_COLOR) || defined(USE_INSTANCING_COLOR) || defined(USE_BATCHING_COLOR)
    a.rgb *= vColor.rgb;
  #endif
  if (a.a < uAlphaTest) discard;
  vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
  gAlbedo = vec4(a.rgb, 1.0);
  gNormalDepth = vec4(n, max(vDepth, 1e-4));
}`;

const LUM = 'float tlLum(vec3 c){return dot(c, vec3(0.2126, 0.7152, 0.0722));}';
/** Luminance clamped so squared moments stay finite in half-float targets. */
const LUM_C = 'float tlLumC(vec3 c){return min(dot(c, vec3(0.2126, 0.7152, 0.0722)), 200.0);}';

const PREP_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tColor; uniform sampler2D tAlbedo; uniform sampler2D tND;
uniform vec2 uTexel;
varying vec2 vUv;
${LUM_C}
vec3 demod(vec2 uv){
  vec3 c = texture(tColor, uv).rgb;
  // NaN/Inf samples from the tracer must not poison the filter.
  if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0);
  c = min(max(c, vec3(0.0)), vec3(60000.0));
  if (texture(tND, uv).w <= 0.0) return c;
  return min(c / max(texture(tAlbedo, uv).rgb, vec3(0.04)), vec3(60000.0));
}
void main(){
  vec3 c = demod(vUv);
  float m1 = 0.0, m2 = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (x == 0 && y == 0) continue;
    float l = tlLumC(demod(vUv + vec2(float(x), float(y)) * uTexel));
    m1 += l; m2 += l * l;
  }
  m1 /= 8.0; m2 /= 8.0;
  float sd = sqrt(max(m2 - m1 * m1, 0.0));
  float lc = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float hi = m1 + 3.0 * sd + 1e-3;
  if (lc > hi) c *= hi / lc;
  float l = tlLumC(c);
  float mean = (m1 * 8.0 + l) / 9.0;
  float var = max((m2 * 8.0 + l * l) / 9.0 - mean * mean, 0.0);
  gl_FragColor = vec4(c, var);
}`;

const ATROUS_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tIn; uniform sampler2D tND;
uniform vec2 uTexel; uniform float uStep; uniform float uSigmaL; uniform float uSigmaN; uniform float uSigmaZ;
varying vec2 vUv;
${LUM}
void main(){
  vec4 c = texture(tIn, vUv);
  vec4 nd = texture(tND, vUv);
  float k[3]; k[0] = 0.375; k[1] = 0.25; k[2] = 0.0625;
  if (nd.w <= 0.0) {
    // Background / seen-through-glass pixels have no geometric guide: apply a
    // light luminance-guided blur among background neighbors only (first passes).
    if (uStep > 2.0) { gl_FragColor = c; return; }
    float lb = tlLum(c.rgb); float svb = sqrt(max(c.a, 0.0));
    vec3 sb = vec3(0.0); float wb = 0.0;
    for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
      vec2 uv = vUv + vec2(float(x), float(y)) * uTexel * uStep;
      if (texture(tND, uv).w > 0.0) continue;
      vec4 s = texture(tIn, uv);
      float w = k[x < 0 ? -x : x] * k[y < 0 ? -y : y] * exp(-abs(lb - tlLum(s.rgb)) / (uSigmaL * svb + 1e-4));
      sb += s.rgb * w; wb += w;
    }
    gl_FragColor = wb > 1e-6 ? vec4(sb / wb, c.a) : c;
    return;
  }
  float lc = tlLum(c.rgb);
  float sv = sqrt(max(c.a, 0.0));
  vec3 sum = vec3(0.0); float wsum = 0.0; float vsum = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 uv = vUv + vec2(float(x), float(y)) * uTexel * uStep;
    vec4 s = texture(tIn, uv);
    vec4 snd = texture(tND, uv);
    if (snd.w <= 0.0) continue;
    float w = k[x < 0 ? -x : x] * k[y < 0 ? -y : y];
    w *= pow(max(dot(nd.xyz, snd.xyz), 0.0), uSigmaN);
    w *= exp(-abs(nd.w - snd.w) / (uSigmaZ * nd.w * uStep + 1e-4));
    w *= exp(-abs(lc - tlLum(s.rgb)) / (uSigmaL * sv + 1e-4));
    sum += s.rgb * w; vsum += w * w * s.a; wsum += w;
  }
  gl_FragColor = wsum > 1e-6 ? vec4(sum / wsum, vsum / (wsum * wsum)) : c;
}`;

const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tColor; uniform sampler2D tIrr; uniform sampler2D tAlbedo; uniform sampler2D tND;
uniform float uDenoised; uniform float uExposure; uniform int uToneMapping; uniform float uTransparent;
varying vec2 vUv;
${TONEMAP_GLSL}
void main(){
  vec3 col;
  vec4 raw = texture(tColor, vUv);
  float alpha = uTransparent > 0.5 && !isnan(raw.a) ? clamp(raw.a, 0.0, 1.0) : 1.0;
  // Alpha accumulation is premultiplied (escaped rays add rgb 0, alpha 0);
  // ImageData wants straight colour.
  float unpremul = alpha > 1e-4 && alpha < 1.0 ? 1.0 / alpha : 1.0;
  if (uDenoised > 0.5) {
    vec4 nd = texture(tND, vUv);
    vec3 alb = nd.w > 0.0 ? max(texture(tAlbedo, vUv).rgb, vec3(0.04)) : vec3(1.0);
    col = texture(tIrr, vUv).rgb * alb;
  } else {
    col = raw.rgb;
  }
  col *= unpremul;
  if (any(isnan(col)) || any(isinf(col))) col = vec3(0.0);
  col = tlToneMap(max(col, vec3(0.0)) * uExposure, uToneMapping);
  gl_FragColor = vec4(tlSrgb(col), alpha);
}`;

const METER_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tColor; uniform sampler2D tND; uniform float uHasND; uniform vec2 uSrcTexel;
varying vec2 vUv;
void main(){
  // Escaped-ray (background) taps are excluded so black or bright skies
  // don't skew interior exposure; alpha carries the geometry coverage.
  vec3 s = vec3(0.0); float n = 0.0;
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec2 uv = vUv + (vec2(float(x), float(y)) - 1.5) * uSrcTexel;
    if (uHasND > 0.5 && texture(tND, uv).w <= 0.0) continue;
    vec3 c = texture(tColor, uv).rgb;
    if (any(isnan(c)) || any(isinf(c))) continue;
    s += max(c, vec3(0.0)); n += 1.0;
  }
  gl_FragColor = vec4(n > 0.0 ? s / n : vec3(0.0), n / 16.0);
}`;

export const DENOISE_ITERATIONS = 5;
export const METER_SIZE = 64;

/** Returns true when `viewer` exposes everything the WebGL post pipeline needs. */
export function canUseGpuPostPipeline(viewer: any): boolean {
  const r = viewer?.renderer;
  const C = viewer?.three;
  return Boolean(
    r && r.isWebGLRenderer && typeof r.readRenderTargetPixels === 'function' &&
      C && C.ShaderMaterial && C.WebGLRenderTarget && C.Mesh && C.BufferGeometry &&
      C.BufferAttribute && C.OrthographicCamera && C.Scene && C.Matrix3 && C.Color && C.Vector2,
  );
}

export interface CompositeOptions {
  readonly denoise: boolean;
  readonly exposure: number;
  readonly toneMapping: number;
  /** Keep the tracer's alpha (escaped rays transparent) instead of opaque output. */
  readonly transparent?: boolean;
}

/** GPU G-buffer + À-Trous + tone-map pipeline bound to one viewer + size. */
export class PhotoPostPipeline {
  private readonly renderer: any;
  private readonly C: Record<string, any>;
  readonly width: number;
  readonly height: number;
  private gbuffer: any = null;
  private ping: any;
  private pong: any;
  private out8: any;
  private meter: any;
  private readonly quadScene: any;
  private readonly quadCam: any;
  private readonly quad: any;
  private readonly prepMat: any;
  private readonly atrousMat: any;
  private readonly compositeMat: any;
  private readonly meterMat: any;
  private readonly gbufMats = new Map<any, any>();
  private hasGBuffer = false;

  constructor(viewer: any, width: number, height: number) {
    this.renderer = viewer.renderer;
    this.C = viewer.three;
    this.width = width;
    this.height = height;
    const C = this.C;
    const rtOpts = {
      type: HALF_FLOAT_TYPE,
      format: RGBA_FORMAT,
      minFilter: NEAREST_FILTER,
      magFilter: NEAREST_FILTER,
      depthBuffer: false,
      generateMipmaps: false,
    };
    this.ping = new C.WebGLRenderTarget(width, height, rtOpts);
    this.pong = new C.WebGLRenderTarget(width, height, rtOpts);
    this.out8 = new C.WebGLRenderTarget(width, height, {
      ...rtOpts,
      type: UNSIGNED_BYTE_TYPE,
    });
    this.meter = new C.WebGLRenderTarget(METER_SIZE, METER_SIZE, {...rtOpts, type: FLOAT_TYPE});
    const geo = new C.BufferGeometry();
    geo.setAttribute('position', new C.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const mk = (fragmentShader: string, uniforms: Record<string, {value: unknown}>) =>
      new C.ShaderMaterial({
        vertexShader: FS_VERT,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      });
    const texel = {value: new C.Vector2(1 / width, 1 / height)};
    this.prepMat = mk(PREP_FRAG, {
      tColor: {value: null}, tAlbedo: {value: null}, tND: {value: null}, uTexel: texel,
    });
    this.atrousMat = mk(ATROUS_FRAG, {
      tIn: {value: null}, tND: {value: null}, uTexel: texel, uStep: {value: 1},
      uSigmaL: {value: 4}, uSigmaN: {value: 64}, uSigmaZ: {value: 0.02},
    });
    this.compositeMat = mk(COMPOSITE_FRAG, {
      tColor: {value: null}, tIrr: {value: null}, tAlbedo: {value: null}, tND: {value: null},
      uDenoised: {value: 0}, uExposure: {value: 1}, uToneMapping: {value: 7}, uTransparent: {value: 0},
    });
    this.meterMat = mk(METER_FRAG, {
      tColor: {value: null}, tND: {value: null}, uHasND: {value: 0},
      uSrcTexel: {value: new C.Vector2(1 / width, 1 / height)},
    });
    this.quad = new C.Mesh(geo, this.prepMat);
    this.quad.frustumCulled = false;
    this.quadScene = new C.Scene();
    this.quadScene.add(this.quad);
    this.quadCam = new C.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  private pass(mat: any, target: any): void {
    const r = this.renderer;
    this.quad.material = mat;
    r.setRenderTarget(target);
    r.render(this.quadScene, this.quadCam);
  }

  private withRendererState<T>(fn: () => T): T {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget?.() ?? null;
    const prevAutoClear = r.autoClear;
    const prevShadowAuto = r.shadowMap?.autoUpdate;
    const prevXr = r.xr?.enabled;
    r.autoClear = true;
    if (r.shadowMap) r.shadowMap.autoUpdate = false;
    if (r.xr) r.xr.enabled = false;
    try {
      return fn();
    } finally {
      r.setRenderTarget(prevTarget);
      r.autoClear = prevAutoClear;
      if (r.shadowMap) r.shadowMap.autoUpdate = prevShadowAuto;
      if (r.xr) r.xr.enabled = prevXr;
    }
  }

  private gbufMaterialFor(src: any): any {
    let m = this.gbufMats.get(src);
    if (m) return m;
    const C = this.C;
    const map = src?.map ?? null;
    if (map?.updateMatrix && map.matrixAutoUpdate !== false) map.updateMatrix();
    m = new C.ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: GBUF_VERT,
      fragmentShader: GBUF_FRAG,
      side: DOUBLE_SIDE,
      toneMapped: false,
      vertexColors: Boolean(src?.vertexColors),
      uniforms: {
        uColor: {value: src?.color ? src.color.clone() : new C.Color(1, 1, 1)},
        uMap: {value: map},
        uHasMap: {value: map ? 1 : 0},
        uMapTransform: {value: map?.matrix ? map.matrix.clone() : new C.Matrix3()},
        uAlphaTest: {value: Math.max(Number(src?.alphaTest) || 0, map && src?.transparent ? 0.5 : 0)},
      },
    });
    this.gbufMats.set(src, m);
    return m;
  }

  /** Renders the albedo + normal/depth guide for `scene` from `camera`. */
  renderGBuffer(scene: any, camera: any): void {
    const C = this.C;
    if (!this.gbuffer) {
      this.gbuffer = new C.WebGLRenderTarget(this.width, this.height, {
        type: HALF_FLOAT_TYPE,
        format: RGBA_FORMAT,
        minFilter: NEAREST_FILTER,
        magFilter: NEAREST_FILTER,
        depthBuffer: true,
        generateMipmaps: false,
        count: 2,
      });
    }
    const swapped: Array<[any, any]> = [];
    const hidden: any[] = [];
    scene.traverseVisible((o: any) => {
      if (!o.isMesh) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const glass = mats.every(
        (m: any) => !m || (m.transparent && (m.opacity ?? 1) < 0.98) || (m.transmission ?? 0) > 0,
      );
      if (glass) {
        hidden.push(o);
        return;
      }
      swapped.push([o, o.material]);
      o.material = Array.isArray(o.material)
        ? o.material.map((m: any) => this.gbufMaterialFor(m))
        : this.gbufMaterialFor(o.material);
    });
    for (const o of hidden) o.visible = false;
    const prevBg = scene.background;
    const prevOverride = scene.overrideMaterial;
    const r = this.renderer;
    const prevClear = r.getClearColor ? r.getClearColor(new C.Color()) : null;
    const prevAlpha = r.getClearAlpha?.() ?? 1;
    try {
      scene.background = null;
      scene.overrideMaterial = null;
      this.withRendererState(() => {
        r.setClearColor?.(0x000000, 0);
        r.setRenderTarget(this.gbuffer);
        r.clear?.(true, true, true);
        r.render(scene, camera);
      });
      this.hasGBuffer = true;
    } finally {
      for (const [o, m] of swapped) o.material = m;
      for (const o of hidden) o.visible = true;
      scene.background = prevBg;
      scene.overrideMaterial = prevOverride;
      if (prevClear) r.setClearColor?.(prevClear, prevAlpha);
    }
  }

  /** Meters `colorTexture` (linear HDR) and returns the auto-exposure multiplier. */
  measureExposure(colorTexture: any): number {
    const px = new Float32Array(METER_SIZE * METER_SIZE * 4);
    this.withRendererState(() => {
      // 4x4 taps per meter texel evenly cover the whole source image.
      this.meterMat.uniforms.tColor.value = colorTexture;
      this.meterMat.uniforms.tND.value = this.hasGBuffer ? this.gbuffer.textures[1] : null;
      this.meterMat.uniforms.uHasND.value = this.hasGBuffer ? 1 : 0;
      this.meterMat.uniforms.uSrcTexel.value.set(1 / (METER_SIZE * 4), 1 / (METER_SIZE * 4));
      this.pass(this.meterMat, this.meter);
      this.renderer.readRenderTargetPixels(this.meter, 0, 0, METER_SIZE, METER_SIZE, px);
    });
    return computeAutoExposure(px, METER_SIZE, METER_SIZE);
  }

  /**
   * Denoises (optional) + exposes + tone maps `colorTexture` into top-down
   * 8-bit sRGB RGBA pixels.
   */
  composite(colorTexture: any, opts: CompositeOptions): Uint8ClampedArray {
    const W = this.width;
    const H = this.height;
    const px = new Uint8Array(W * H * 4);
    const denoise = opts.denoise && this.hasGBuffer;
    this.withRendererState(() => {
      let src: any = null;
      if (denoise) {
        const albedo = this.gbuffer.textures[0];
        const nd = this.gbuffer.textures[1];
        const pu = this.prepMat.uniforms;
        pu.tColor.value = colorTexture;
        pu.tAlbedo.value = albedo;
        pu.tND.value = nd;
        this.pass(this.prepMat, this.ping);
        let a = this.ping;
        let b = this.pong;
        const au = this.atrousMat.uniforms;
        au.tND.value = nd;
        for (let i = 0; i < DENOISE_ITERATIONS; i++) {
          au.tIn.value = a.texture;
          au.uStep.value = 1 << i;
          this.pass(this.atrousMat, b);
          const t = a;
          a = b;
          b = t;
        }
        src = a.texture;
      }
      const cu = this.compositeMat.uniforms;
      cu.tColor.value = colorTexture;
      cu.tIrr.value = src;
      cu.tAlbedo.value = denoise ? this.gbuffer.textures[0] : null;
      cu.tND.value = denoise ? this.gbuffer.textures[1] : null;
      cu.uDenoised.value = denoise ? 1 : 0;
      cu.uExposure.value = Number.isFinite(opts.exposure) ? opts.exposure : 1;
      cu.uToneMapping.value = opts.toneMapping | 0;
      cu.uTransparent.value = opts.transparent ? 1 : 0;
      this.pass(this.compositeMat, this.out8);
      this.renderer.readRenderTargetPixels(this.out8, 0, 0, W, H, px);
    });
    // GL rows are bottom-up; flip to top-down for ImageData.
    const out = new Uint8ClampedArray(W * H * 4);
    const row = W * 4;
    for (let y = 0; y < H; y++) {
      out.set(px.subarray((H - 1 - y) * row, (H - y) * row), y * row);
    }
    return out;
  }

  get gbufferReady(): boolean {
    return this.hasGBuffer;
  }

  dispose(): void {
    for (const rt of [this.gbuffer, this.ping, this.pong, this.out8, this.meter]) rt?.dispose?.();
    for (const m of [this.prepMat, this.atrousMat, this.compositeMat, this.meterMat]) m?.dispose?.();
    for (const m of this.gbufMats.values()) m.dispose?.();
    this.gbufMats.clear();
    this.quad?.geometry?.dispose?.();
  }
}
