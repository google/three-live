/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Studio Lighting Plugin (`three-live-lighting`):
 *
 * - Real-time Screen-Space Ground-Truth Ambient Occlusion (GTAO, Jimenez et al.)
 *   with a 2-pass separable depth-aware bilateral blur on both WebGL2
 *   (`DEPTH_COMPONENT24` opaque depth prepass -> `R8` GTAO -> `R8` blur on
 *   texture unit 11) and WebGPU (`depth24plus` -> `r8unorm` GTAO -> `r8unorm`
 *   blur at `@group(0) @binding(6)`).
 * - Modulates indirect IBL / hemisphere ambient light ONLY (direct sunlight
 *   and punctual lights are never darkened).
 * - Static cross-platform baked vertex AO (`ambient-occlusion="bake"` and
 *   `THREE.AOBaker.bake(scene)`) backed by the shared flat-array SAH BVH and
 *   native Rust `__three_live_native_ao_bake__` accelerator on mobile/CLI.
 */

import {
  AOBaker,
  type AOBakeOptions,
  type AOBakeResult,
  computeVertexAO,
  installAOBakerExtension,
} from '../ao-baker';
import {createProgram} from '../gl-program';
import {mat4Create, mat4Multiply} from '../math';
import {
  type AmbientOcclusionMode,
  type AmbientOcclusionQuality,
  getSharedRegistry,
  registerWorkerExtensionInstaller,
  type ScreenSpaceAOShaderChunk,
  type ThreeLivePlugin,
  type WebGPUScreenSpaceAOProvider,
} from '../plugin';
import {resolveSectionPlane} from '../section-plane';

/** Texture unit reserved for blurred GTAO `sampler2D uSsaoTex` (Unit 9=shadow, 10=PCSS depth). */
export const SSAO_TEXTURE_UNIT = 11;

/** Quality parameters for screen-space GTAO. */
export interface GTAOQualityConfig {
  readonly dirs: number;
  readonly steps: number;
  readonly halfRes: boolean;
}

/** Diagnostic counters returned by `getLightingAOStats(viewer)`. */
export interface LightingAOStats {
  readonly mode: AmbientOcclusionMode;
  readonly activeBackend: 'webgl2-gtao' | 'webgpu-gtao' | 'bake' | 'off';
  readonly gtaoPasses: number;
  readonly cacheHits: number;
  readonly bakedVertices: number;
  readonly width: number;
  readonly height: number;
}

/** Normalizes `<three-live ambient-occlusion="...">` values (default `'off'`). */
export function normalizeAmbientOcclusionMode(
  raw: unknown,
): AmbientOcclusionMode {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'gtao' || s === 'bake' || s === 'auto' || s === 'off') return s;
  return 'off';
}

/** Normalizes `<three-live ambient-occlusion-quality="...">` values (default `'medium'`). */
export function normalizeAmbientOcclusionQuality(
  raw: unknown,
): AmbientOcclusionQuality {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'low' || s === 'medium' || s === 'high') return s;
  return 'medium';
}

/** Clamps `ambient-occlusion-intensity` to `[0, 2]` (default `1.0`). */
export function resolveAmbientOcclusionIntensity(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 1.0;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(2, n)) : 1.0;
}

/**
 * Resolves world-space AO sampling radius in meters. `'auto'` derives
 * `0.08 * sceneRadius` clamped to `[0.05, 1.5]` m; explicit numbers clamp to
 * `[0.05, 10.0]` m.
 */
export function resolveAmbientOcclusionRadius(
  raw: unknown,
  sceneRadius = 1.0,
): number {
  const sr =
    Number.isFinite(sceneRadius) && sceneRadius > 0 ? sceneRadius : 1.0;
  const autoR = Math.max(0.05, Math.min(1.5, sr * 0.08));
  if (raw === null || raw === undefined || raw === '' || raw === 'auto') {
    return autoR;
  }
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'auto') {
    return autoR;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.max(0.05, Math.min(10.0, n)) : autoR;
}

/**
 * Pixel-count threshold (`2560 × 1440 = 3,686,400` px) above which GTAO
 * automatically switches to half-resolution even at `quality="high"` (keeping
 * full 4-direction × 6-step horizon sampling) to prevent a 4× fill-rate cliff
 * on 4K and HiDPI displays.
 */
export const HIGH_RES_GTAO_PIXEL_THRESHOLD = 2560 * 1440;

/**
 * Maps quality preset (with stereo XR and >1440p high-res safeguards) to GTAO
 * tap/resolution settings.
 */
export function resolveGTAOQualityConfig(
  quality: AmbientOcclusionQuality,
  isStereo = false,
  pixelCount = 0,
): GTAOQualityConfig {
  if (isStereo || quality === 'low') {
    return {dirs: 2, steps: 3, halfRes: true};
  }
  if (quality === 'high') {
    const highRes =
      Number.isFinite(pixelCount) && pixelCount > HIGH_RES_GTAO_PIXEL_THRESHOLD;
    return {dirs: 4, steps: 6, halfRes: highRes};
  }
  return {dirs: 3, steps: 4, halfRes: true};
}

/**
 * Extracts projection parameters `[P0, P5, P10, P14]` and `isOrtho` from a
 * column-major 4x4 projection matrix for view-space depth reconstruction.
 */
export function extractProjectionParams(proj?: ArrayLike<number> | null): {
  p0: number;
  p5: number;
  p10: number;
  p14: number;
  isOrtho: boolean;
} {
  if (!proj || proj.length < 16) {
    return {p0: 1.732, p5: 1.732, p10: -1.002, p14: -0.2002, isOrtho: false};
  }
  const isOrtho = Math.abs(proj[15] ?? 0) > 0.5;
  const p0 = Math.abs(proj[0] ?? 0) > 1e-6 ? (proj[0] as number) : 1;
  const p5 = Math.abs(proj[5] ?? 0) > 1e-6 ? (proj[5] as number) : 1;
  const p10 = Number.isFinite(proj[10]) ? (proj[10] as number) : -1.002;
  const p14 = Number.isFinite(proj[14]) ? (proj[14] as number) : -0.2002;
  return {p0, p5, p10, p14, isOrtho};
}

// ---- WebGL2 Shaders ---------------------------------------------------------

const VS_DEPTH_PREPASS = `#version 300 es
layout(location=0) in vec3 aPosition;layout(location=3) in vec3 aP;layout(location=4) in vec4 aR;layout(location=5) in vec3 aS;
uniform mat4 uM,uW,uV;uniform int uI;out vec3 vW;
vec3 qr(vec4 q,vec3 v){vec3 t=2.0*cross(q.xyz,v);return v+q.w*t+cross(q.xyz,t);}
void main(){vec3 p=aPosition;if(uI==1){vec4 w=uW*vec4(qr(aR,p*aS)+aP,1.0);vW=w.xyz;gl_Position=uV*w;}else{vW=(uW*vec4(p,1.0)).xyz;gl_Position=uM*vec4(p,1.0);}}`;

const FS_DEPTH_PREPASS = `#version 300 es
precision highp float;in vec3 vW;uniform vec4 uSP;uniform int uSE;
void main(){if(uSE==1&&dot(vW,uSP.xyz)>uSP.w)discard;}`;

const VS_FULLSCREEN = `#version 300 es
out vec2 vUV;void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);vUV=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;

const GLSL_LIN_D = `float lD(float d){float n=d*2.0-1.0;return uO==1?-(n-uP.w)/uP.z:uP.w/(n+uP.z);}`;

// Jimenez et al. (2016) Horizon-Based GTAO over linearized depth.
const FS_GTAO = `#version 300 es
precision highp float;in vec2 vUV;
uniform sampler2D uD;uniform vec4 uP,uC;uniform vec2 uT;uniform float uR;uniform int uO,uN,uS;out float o;
${GLSL_LIN_D}
vec3 vP(vec2 u,float d){float z=lD(d);vec2 n=u*2.0-1.0;return uO==1?vec3(n.x/uP.x,n.y/uP.y,-z):vec3(n.x*z/uP.x,n.y*z/uP.y,-z);}
float ign(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))));}
void main(){
float dc=texture(uD,vUV).r;if(dc>=0.9999){o=1.0;return;}
vec3 P=vP(vUV,dc);float zc=-P.z;
vec2 uL=clamp(vUV-vec2(uT.x,0.0),uC.xy,uC.zw),uR2=clamp(vUV+vec2(uT.x,0.0),uC.xy,uC.zw);
vec2 uDn=clamp(vUV-vec2(0.0,uT.y),uC.xy,uC.zw),uUp=clamp(vUV+vec2(0.0,uT.y),uC.xy,uC.zw);
vec3 pL=vP(uL,texture(uD,uL).r),pR=vP(uR2,texture(uD,uR2).r),pD=vP(uDn,texture(uD,uDn).r),pU=vP(uUp,texture(uD,uUp).r);
vec3 N=cross(abs(pR.z-P.z)<abs(P.z-pL.z)?pR-P:P-pL,abs(pU.z-P.z)<abs(P.z-pD.z)?pU-P:P-pD);
float nl=length(N);if(nl<1e-6){o=1.0;return;}N/=nl;
vec3 V=uO==1?vec3(0.0,0.0,1.0):normalize(-P);
float ps=uO==1?0.5*uP.y:0.5*uP.y/max(zc,0.05),rUV=clamp(uR*ps,uT.y*2.0,0.22),iR2=1.0/max(uR*uR,1e-4);
float ba=ign(gl_FragCoord.xy)*3.14159265,jt=ign(gl_FragCoord.xy+vec2(17.0,31.0)),asp=uT.x/max(uT.y,1e-6),vs=0.0;
for(int d=0;d<4;d++){if(d>=uN)break;
float ph=ba+float(d)*(3.14159265/float(uN));vec2 dir=vec2(cos(ph)*asp,sin(ph));vec3 sd=vec3(cos(ph),sin(ph),0.0);
vec3 ax=cross(sd,V),pn=N-ax*dot(N,ax);float pl=max(length(pn),1e-5),cn=clamp(dot(pn/pl,V),-1.0,1.0);
float na=(dot(sd-dot(sd,V)*V,pn)>=0.0?1.0:-1.0)*acos(cn),h1=-1.0,h2=-1.0;
for(int s=1;s<=6;s++){if(s>uS)break;
vec2 off=dir*(((float(s)-0.5+0.4*jt)/float(uS))*rUV);
vec2 s1=clamp(vUV+off,uC.xy,uC.zw),s2=clamp(vUV-off,uC.xy,uC.zw);
float d1=texture(uD,s1).r;if(d1<0.9999){vec3 df=vP(s1,d1)-P;float l2=dot(df,df);if(l2>1e-6)h1=max(h1,mix(-1.0,dot(df,V)*inversesqrt(l2),clamp(1.0-l2*iR2,0.0,1.0)));}
float d2=texture(uD,s2).r;if(d2<0.9999){vec3 df=vP(s2,d2)-P;float l2=dot(df,df);if(l2>1e-6)h2=max(h2,mix(-1.0,dot(df,V)*inversesqrt(l2),clamp(1.0-l2*iR2,0.0,1.0)));}}
float a1=na+min(acos(clamp(h1,-1.0,1.0))-na,1.5707963),a2=na-min(acos(clamp(h2,-1.0,1.0))+na,1.5707963);
vs+=pl*max(0.25*(-cos(2.0*a1-na)+cn+2.0*a1*sin(na))+0.25*(-cos(2.0*a2-na)+cn+2.0*a2*sin(na)),0.0);}
o=clamp(vs/float(uN),0.0,1.0);}`;

const FS_BILATERAL_BLUR = `#version 300 es
precision highp float;in vec2 vUV;
uniform sampler2D uA,uD;uniform vec4 uP,uC;uniform vec2 uSt;uniform int uO;out float o;
${GLSL_LIN_D}
void main(){
float dc=texture(uD,vUV).r;if(dc>=0.9999){o=1.0;return;}
float zc=lD(dc),isg=1.0/max(0.02,zc*0.05),sum=texture(uA,vUV).r*0.26,ws=0.26;
for(int i=1;i<=2;i++){float sw=i==1?0.23:0.14;vec2 off=uSt*float(i);
vec2 u1=clamp(vUV+off,uC.xy,uC.zw),u2=clamp(vUV-off,uC.xy,uC.zw);
float d1=texture(uD,u1).r;if(d1<0.9999){float w=sw*exp(-abs(zc-lD(d1))*isg);sum+=texture(uA,u1).r*w;ws+=w;}
float d2=texture(uD,u2).r;if(d2<0.9999){float w=sw*exp(-abs(zc-lD(d2))*isg);sum+=texture(uA,u2).r*w;ws+=w;}}
o=clamp(sum/max(ws,1e-5),0.0,1.0);}`;

/** GLSL shader chunk spliced into `ThreeView`'s render fragment shader. */
const SSAO_UNIFORMS_GLSL =
  'uniform sampler2D uSsaoTex;uniform float uSsaoIntensity;uniform vec4 uSsaoViewport;';

const SSAO_APPLY_GLSL =
  'if(uSsaoIntensity>0.0){vec2 _auv=clamp((gl_FragCoord.xy-uSsaoViewport.xy)/max(uSsaoViewport.zw,vec2(1.0)),vec2(0.0),vec2(1.0));occ*=clamp(1.0-uSsaoIntensity*(1.0-texture(uSsaoTex,_auv).r),0.0,1.0);}';

const SSAO_UNIFORM_NAMES = [
  'uSsaoTex',
  'uSsaoIntensity',
  'uSsaoViewport',
] as const;

// ---- WebGPU WGSL GTAO + Bilateral Blur Shaders ------------------------------

const WGSL_FULLSCREEN_VS = `struct FsOut{@builtin(position) pos:vec4<f32>,@location(0) uv:vec2<f32>;}
@vertex fn vsFull(@builtin(vertex_index) v:u32)->FsOut{let x=f32((v<<1u)&2u);let y=f32(v&2u);var o:FsOut;o.pos=vec4<f32>(x*2.0-1.0,1.0-y*2.0,0.0,1.0);o.uv=vec2<f32>(x,y);return o;}\n`;

export const WGSL_GTAO_SHADER =
  WGSL_FULLSCREEN_VS +
  `struct GtaoU{proj:vec4<f32>,params:vec4<f32>,dims:vec4<f32>;}
@group(0) @binding(0) var<uniform> u:GtaoU;
@group(0) @binding(1) var depthTex:texture_depth_2d;
fn linD(d:f32)->f32{let n=d*2.0-1.0;if(u.params.y>0.5){return -(n-u.proj.w)/u.proj.z;}return u.proj.w/(n+u.proj.z);}
fn ldD(c:vec2<i32>)->f32{let mx=vec2<i32>(i32(u.dims.x)-1,i32(u.dims.y)-1);return textureLoad(depthTex,clamp(c,vec2<i32>(0),mx),0);}
fn vPos(c:vec2<i32>,d:f32)->vec3<f32>{let z=linD(d);let uv=(vec2<f32>(c)+vec2<f32>(0.5))*u.dims.zw;let nx=uv.x*2.0-1.0;let ny=1.0-uv.y*2.0;if(u.params.y>0.5){return vec3<f32>(nx/u.proj.x,ny/u.proj.y,-z);}return vec3<f32>(nx*z/u.proj.x,ny*z/u.proj.y,-z);}
fn ign(p:vec2<f32>)->f32{return fract(52.9829189*fract(dot(p,vec2<f32>(0.06711056,0.00583715))));}
@fragment fn fsGtao(in:FsOut)->@location(0) vec4<f32>{
let tc=vec2<i32>(in.pos.xy);let dc=ldD(tc);if(dc>=0.9999){return vec4<f32>(1.0);}
let P=vPos(tc,dc);let zc=-P.z;
let pL=vPos(tc+vec2<i32>(-1,0),ldD(tc+vec2<i32>(-1,0)));let pR=vPos(tc+vec2<i32>(1,0),ldD(tc+vec2<i32>(1,0)));
let pU=vPos(tc+vec2<i32>(0,-1),ldD(tc+vec2<i32>(0,-1)));let pD=vPos(tc+vec2<i32>(0,1),ldD(tc+vec2<i32>(0,1)));
let dx=select(P-pL,pR-P,abs(pR.z-P.z)<abs(P.z-pL.z));let dy=select(P-pD,pU-P,abs(pU.z-P.z)<abs(P.z-pD.z));
let nr=cross(dx,dy);let nl=length(nr);if(nl<1e-6){return vec4<f32>(1.0);}
let N=nr/nl;let V=select(normalize(-P),vec3<f32>(0.0,0.0,1.0),u.params.y>0.5);
let ps=select(0.5*u.proj.y/max(zc,0.05),0.5*u.proj.y,u.params.y>0.5);
let rPx=clamp(u.params.x*ps*u.dims.y,2.0,u.dims.y*0.22);let invR2=1.0/max(u.params.x*u.params.x,1e-4);
let ba=ign(in.pos.xy)*3.14159265;let jt=ign(in.pos.xy+vec2<f32>(17.0,31.0));
let dirs=i32(u.params.z);let steps=i32(u.params.w);var vs=0.0;
for(var d=0;d<4;d=d+1){if(d>=dirs){break;}
let ph=ba+f32(d)*(3.14159265/f32(dirs));let dp=vec2<f32>(cos(ph),-sin(ph));let sd=vec3<f32>(cos(ph),sin(ph),0.0);
let od=sd-dot(sd,V)*V;let ax=cross(sd,V);let pn=N-ax*dot(N,ax);let pl=max(length(pn),1e-5);
let cn=clamp(dot(pn/pl,V),-1.0,1.0);let sg=select(-1.0,1.0,dot(od,pn)>=0.0);let na=sg*acos(cn);
var h1=-1.0;var h2=-1.0;
for(var s=1;s<=6;s=s+1){if(s>steps){break;}
let off=vec2<i32>(round(dp*(((f32(s)-0.5+0.4*jt)/f32(steps))*rPx)));
let d1=ldD(tc+off);if(d1<0.9999){let df=vPos(tc+off,d1)-P;let l2=dot(df,df);if(l2>1e-6){h1=max(h1,mix(-1.0,dot(df,V)*inverseSqrt(l2),clamp(1.0-l2*invR2,0.0,1.0)));}}
let d2=ldD(tc-off);if(d2<0.9999){let df=vPos(tc-off,d2)-P;let l2=dot(df,df);if(l2>1e-6){h2=max(h2,mix(-1.0,dot(df,V)*inverseSqrt(l2),clamp(1.0-l2*invR2,0.0,1.0)));}}}
let a1=na+min(acos(clamp(h1,-1.0,1.0))-na,1.5707963);let a2=na-min(acos(clamp(h2,-1.0,1.0))+na,1.5707963);
let v1=0.25*(-cos(2.0*a1-na)+cn+2.0*a1*sin(na));let v2=0.25*(-cos(2.0*a2-na)+cn+2.0*a2*sin(na));
vs+=pl*max(v1+v2,0.0);}
let ao=clamp(vs/max(f32(dirs),1.0),0.0,1.0);return vec4<f32>(ao,ao,ao,1.0);}`;

export const WGSL_BLUR_SHADER =
  WGSL_FULLSCREEN_VS +
  `struct BlurU{proj:vec4<f32>,sd:vec4<f32>,fl:vec4<f32>;}
@group(0) @binding(0) var<uniform> u:BlurU;
@group(0) @binding(1) var aoTex:texture_2d<f32>;
@group(0) @binding(2) var depthTex:texture_depth_2d;
fn linD(d:f32)->f32{let n=d*2.0-1.0;if(u.fl.x>0.5){return -(n-u.proj.w)/u.proj.z;}return u.proj.w/(n+u.proj.z);}
@fragment fn fsBlur(in:FsOut)->@location(0) vec4<f32>{
let tc=vec2<i32>(in.pos.xy);let mx=vec2<i32>(i32(u.sd.z)-1,i32(u.sd.w)-1);
let dc=textureLoad(depthTex,clamp(tc,vec2<i32>(0),mx),0);if(dc>=0.9999){return vec4<f32>(1.0);}
let zc=linD(dc);let isg=1.0/max(0.02,zc*0.05);
var sum=textureLoad(aoTex,clamp(tc,vec2<i32>(0),mx),0).r*0.26;var ws=0.26;
let st=vec2<i32>(i32(u.sd.x),i32(u.sd.y));
for(var i=1;i<=2;i=i+1){let sw=select(0.14,0.23,i==1);
let c1=clamp(tc+st*i,vec2<i32>(0),mx);let d1=textureLoad(depthTex,c1,0);
if(d1<0.9999){let w=sw*exp(-abs(zc-linD(d1))*isg);sum+=textureLoad(aoTex,c1,0).r*w;ws+=w;}
let c2=clamp(tc-st*i,vec2<i32>(0),mx);let d2=textureLoad(depthTex,c2,0);
if(d2<0.9999){let w=sw*exp(-abs(zc-linD(d2))*isg);sum+=textureLoad(aoTex,c2,0).r*w;ws+=w;}}
let ao=clamp(sum/max(ws,1e-5),0.0,1.0);return vec4<f32>(ao,ao,ao,1.0);}`;

// ---- WebGL2 GPU State -------------------------------------------------------

interface GlLightingState {
  dp: WebGLProgram;
  du: Array<WebGLUniformLocation | null>; // [uM,uW,uV,uI,uSP,uSE]
  gp: WebGLProgram;
  gu: Array<WebGLUniformLocation | null>; // [uD,uP,uC,uT,uR,uO,uN,uS]
  bp: WebGLProgram;
  bu: Array<WebGLUniformLocation | null>; // [uA,uD,uP,uC,uSt,uO]
  fsVao: WebGLVertexArrayObject | null;
  dFbo: WebGLFramebuffer | null;
  dTex: WebGLTexture | null;
  fA: WebGLFramebuffer | null;
  tA: WebGLTexture | null;
  fB: WebGLFramebuffer | null;
  tB: WebGLTexture | null;
  w: number;
  h: number;
  ok: boolean;
}

interface ViewerAOState {
  tex: WebGLTexture | null;
  int: number;
  be: 'webgl2-gtao' | 'webgpu-gtao' | 'bake' | 'off';
  dig: number;
  gp: number;
  ch: number;
  bv: number;
  bs: number;
  w: number;
  h: number;
  rc: boolean;
}

const glStates = new WeakMap<WebGL2RenderingContext, GlLightingState>();
const viewerStates = new WeakMap<object, ViewerAOState>();
const originalPrimColors = new WeakMap<object, Float32Array | null>();

function getViewerState(viewer: object): ViewerAOState {
  let st = viewerStates.get(viewer);
  if (!st) {
    st = {tex: null, int: 0, be: 'off', dig: 0, gp: 0, ch: 0, bv: 0, bs: 0, w: 0, h: 0, rc: false};
    viewerStates.set(viewer, st);
  }
  return st;
}

function getOrCreateGlState(gl: WebGL2RenderingContext): GlLightingState | null {
  let st = glStates.get(gl);
  if (st) return st.ok ? st : null;

  const dp = createProgram(gl, VS_DEPTH_PREPASS, FS_DEPTH_PREPASS);
  const gp = createProgram(gl, VS_FULLSCREEN, FS_GTAO);
  const bp = createProgram(gl, VS_FULLSCREEN, FS_BILATERAL_BLUR);
  if (!dp || !gp || !bp) {
    if (dp) gl.deleteProgram(dp);
    if (gp) gl.deleteProgram(gp);
    if (bp) gl.deleteProgram(bp);
    return null;
  }
  const ul = (p: WebGLProgram, ns: string) =>
    ns.split(' ').map((n) => gl.getUniformLocation(p, n));
  st = {
    dp,
    du: ul(dp, 'uM uW uV uI uSP uSE'),
    gp,
    gu: ul(gp, 'uD uP uC uT uR uO uN uS'),
    bp,
    bu: ul(bp, 'uA uD uP uC uSt uO'),
    fsVao: gl.createVertexArray?.() ?? null,
    dFbo: null,
    dTex: null,
    fA: null,
    tA: null,
    fB: null,
    tB: null,
    w: 0,
    h: 0,
    ok: true,
  };
  glStates.set(gl, st);
  return st;
}

function destroyGlTargets(gl: WebGL2RenderingContext, st: GlLightingState): void {
  for (const f of [st.dFbo, st.fA, st.fB]) if (f) gl.deleteFramebuffer?.(f);
  for (const t of [st.dTex, st.tA, st.tB]) if (t) gl.deleteTexture?.(t);
  st.dFbo = st.dTex = st.fA = st.tA = st.fB = st.tB = null;
  st.w = st.h = 0;
}

function destroyGlState(gl: WebGL2RenderingContext): void {
  const st = glStates.get(gl);
  if (!st) return;
  destroyGlTargets(gl, st);
  if (st.fsVao) gl.deleteVertexArray?.(st.fsVao);
  gl.deleteProgram?.(st.dp);
  gl.deleteProgram?.(st.gp);
  gl.deleteProgram?.(st.bp);
  glStates.delete(gl);
}

function ensureGlTargets(
  gl: WebGL2RenderingContext,
  st: GlLightingState,
  w: number,
  h: number,
): boolean {
  if (st.w === w && st.h === h && st.dFbo && st.fA && st.fB) return true;
  destroyGlTargets(gl, st);
  const dTex = gl.createTexture?.();
  const dFbo = gl.createFramebuffer?.();
  const tA = gl.createTexture?.();
  const fA = gl.createFramebuffer?.();
  const tB = gl.createTexture?.();
  const fB = gl.createFramebuffer?.();
  if (!dTex || !dFbo || !tA || !fA || !tB || !fB) {
    st.ok = false;
    return false;
  }
  const setClamp = (flt: number) => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, flt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, flt);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  gl.bindTexture(gl.TEXTURE_2D, dTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24 ?? 0x81a6, w, h, 0, gl.DEPTH_COMPONENT ?? 0x1902, gl.UNSIGNED_INT ?? 0x1405, null);
  setClamp(gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, dFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT ?? 0x8d00, gl.TEXTURE_2D, dTex, 0);
  gl.drawBuffers?.([gl.NONE ?? 0]);

  for (const [tex, fbo] of [[tA, fA], [tB, fB]] as const) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8 ?? 0x8229, w, h, 0, gl.RED ?? 0x1903, gl.UNSIGNED_BYTE, null);
    setClamp(gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.drawBuffers?.([gl.COLOR_ATTACHMENT0]);
  }

  const ok =
    typeof gl.checkFramebufferStatus !== 'function' ||
    gl.checkFramebufferStatus(gl.FRAMEBUFFER) === (gl.FRAMEBUFFER_COMPLETE ?? 0x8cd5);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  st.dFbo = dFbo; st.dTex = dTex; st.fA = fA; st.tA = tA; st.fB = fB; st.tB = tB;
  if (!ok) {
    destroyGlTargets(gl, st);
    st.ok = false;
    return false;
  }
  st.w = w; st.h = h;
  return true;
}

function fnvMixFloat(h: number, v: number): number {
  const q = Math.round((Number.isFinite(v) ? v : 0) * 10000) | 0;
  return Math.imul(h ^ q, 16777619) >>> 0;
}

function computeGtaoDigest(
  // tslint:disable-next-line:no-any
  viewer: any,
  vp: Float32Array,
  w: number,
  h: number,
  radius: number,
  dirs: number,
  steps: number,
  sec: {normal: readonly number[]; constant: number} | null,
): number {
  let hash = 2166136261;
  for (let i = 0; i < 16; i++) hash = fnvMixFloat(hash, vp[i]);
  const root = viewer.modelRootMatrix as Float32Array | undefined;
  if (root) {
    for (let i = 0; i < 16; i++) hash = fnvMixFloat(hash, root[i]);
  }
  hash = fnvMixFloat(hash, w);
  hash = fnvMixFloat(hash, h);
  hash = fnvMixFloat(hash, radius);
  hash = fnvMixFloat(hash, dirs * 16 + steps);
  if (sec) {
    hash = fnvMixFloat(hash, sec.normal[0]);
    hash = fnvMixFloat(hash, sec.normal[1]);
    hash = fnvMixFloat(hash, sec.normal[2]);
    hash = fnvMixFloat(hash, sec.constant);
  }
  const meshes = (viewer.meshes ?? []) as Array<{
    visible?: boolean;
    transform?: Float32Array;
    primitives?: unknown[];
  }>;
  hash = fnvMixFloat(hash, viewer.cutawayEnabled === false ? 0 : 1);
  hash = fnvMixFloat(hash, meshes.length);
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    hash = fnvMixFloat(hash, m.visible === false ? 0 : 1);
    const t = m.transform;
    if (t) {
      hash = fnvMixFloat(hash, t[0] + t[5] + t[10]);
      hash = fnvMixFloat(hash, t[12]);
      hash = fnvMixFloat(hash, t[13]);
      hash = fnvMixFloat(hash, t[14]);
    }
    hash = fnvMixFloat(hash, m.primitives?.length ?? 0);
  }
  return hash;
}

// ---- Loaded-Mesh Host Bake (for `<three-live ambient-occlusion="bake">` on plain GLBs) ----

const _tmpModel = mat4Create();
const _tmpMvp = mat4Create();
const _identityMat = new Float32Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]);

function resolveViewerCameraEye(
  // tslint:disable-next-line:no-any
  viewer: any,
): readonly [number, number, number] | null {
  const d = viewer.currDistance;
  const phi = viewer.currPhi;
  const theta = viewer.currTheta;
  if (
    typeof d !== 'number' ||
    typeof phi !== 'number' ||
    typeof theta !== 'number' ||
    !Number.isFinite(d + phi + theta)
  ) {
    return null;
  }
  const c =
    viewer.followTarget ??
    viewer.customTarget ??
    viewer.bounds?.center ?? [0, 0, 0];
  const cosPhi = d * Math.cos(phi);
  return [
    c[0] + cosPhi * Math.sin(theta),
    c[1] + d * Math.sin(phi),
    c[2] + cosPhi * Math.cos(theta),
  ];
}

function isMeshCutAwayInDepthPass(
  // tslint:disable-next-line:no-any
  mesh: any,
  model: Float32Array,
  eye: readonly [number, number, number] | null,
): boolean {
  if (!eye) return false;
  let cut = mesh._cutaway as
    | {n: [number, number, number]; c: [number, number, number]}
    | null
    | undefined;
  if (cut === undefined) {
    const raw = mesh.extras?.xr?.cutaway ?? mesh.userData?.xr?.cutaway;
    if (!raw || raw.enabled === false) {
      cut = null;
    } else {
      const v = Array.isArray(raw) ? raw : raw.normal;
      const nx = Array.isArray(v) ? Number(v[0]) : NaN;
      const ny = Array.isArray(v) ? Number(v[1]) : NaN;
      const nz = Array.isArray(v) ? Number(v[2]) : NaN;
      const len = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(len) || len < 1e-8) {
        cut = null;
      } else {
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (const prim of mesh.primitives ?? []) {
          const p = prim.positions as Float32Array | undefined;
          if (!p) continue;
          for (let i = 0; i + 2 < p.length; i += 3) {
            for (let k = 0; k < 3; k++) {
              if (p[i + k] < min[k]) min[k] = p[i + k];
              if (p[i + k] > max[k]) max[k] = p[i + k];
            }
          }
        }
        const c: [number, number, number] =
          min[0] <= max[0]
            ? [
                (min[0] + max[0]) / 2,
                (min[1] + max[1]) / 2,
                (min[2] + max[2]) / 2,
              ]
            : [0, 0, 0];
        cut = {n: [nx / len, ny / len, nz / len], c};
      }
    }
    mesh._cutaway = cut;
  }
  if (!cut) return false;
  const [nx, ny, nz] = cut.n;
  const [cx, cy, cz] = cut.c;
  const wx = model[0] * nx + model[4] * ny + model[8] * nz;
  const wy = model[1] * nx + model[5] * ny + model[9] * nz;
  const wz = model[2] * nx + model[6] * ny + model[10] * nz;
  const px = model[0] * cx + model[4] * cy + model[8] * cz + model[12];
  const py = model[1] * cx + model[5] * cy + model[9] * cz + model[13];
  const pz = model[2] * cx + model[6] * cy + model[10] * cz + model[14];
  return wx * (eye[0] - px) + wy * (eye[1] - py) + wz * (eye[2] - pz) > 0;
}

function disposeHostBakeBuffers(
  // tslint:disable-next-line:no-any
  viewer: any,
  gl: WebGL2RenderingContext | null,
): void {
  if (!gl || !viewer?.meshes) return;
  for (const mesh of viewer.meshes) {
    for (const prim of mesh.primitives ?? []) {
      if (prim._aoColorBuf) {
        gl.deleteBuffer?.(prim._aoColorBuf);
        prim._aoColorBuf = null;
      }
    }
  }
}

function applyHostBakeToViewer(
  // tslint:disable-next-line:no-any
  viewer: any,
  gl: WebGL2RenderingContext | null,
  intensity: number,
  radius: number,
): number {
  const meshes = (viewer.meshes ?? []) as Array<{
    visible?: boolean;
    worldSpace?: boolean;
    transform?: Float32Array;
    // tslint:disable-next-line:no-any
    primitives?: any[];
  }>;
  if (meshes.length === 0) return 0;
  const root = (viewer.modelRootMatrix as Float32Array | undefined) ?? null;

  // Gather world-space vertices across all visible opaque primitives.
  const entries: Array<{
    // tslint:disable-next-line:no-any
    prim: any;
    wPos: Float32Array;
    wNorm: Float32Array;
    idx: Uint32Array;
    vCount: number;
    vOff: number;
  }> = [];
  let totalV = 0;
  let totalI = 0;

  for (const mesh of meshes) {
    if (mesh.visible === false || !mesh.primitives) continue;
    const localM = mesh.transform ?? _identityMat;
    if (mesh.worldSpace || !root) {
      _tmpModel.set(localM);
    } else {
      mat4Multiply(_tmpModel, root, localM);
    }
    const m = _tmpModel;
    for (const prim of mesh.primitives) {
      if (!prim.positions || prim.positions.length < 9) continue;
      if (prim.alphaMode === 'BLEND' || prim.isTransmissive) continue;
      const srcPos = prim.positions as Float32Array;
      const vCount = Math.floor(srcPos.length / 3);
      const rawIdx = prim.indices as Uint16Array | Uint32Array | null;
      const idx = new Uint32Array(rawIdx ? rawIdx.length : vCount);
      if (rawIdx) {
        for (let k = 0; k < rawIdx.length; k++) idx[k] = rawIdx[k];
      } else {
        for (let k = 0; k < vCount; k++) idx[k] = k;
      }

      const wPos = new Float32Array(vCount * 3);
      for (let i = 0; i < vCount; i++) {
        const i3 = i * 3;
        const x = srcPos[i3], y = srcPos[i3 + 1], z = srcPos[i3 + 2];
        wPos[i3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        wPos[i3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        wPos[i3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      const wNorm = new Float32Array(vCount * 3);
      const srcN = prim.normals as Float32Array | null | undefined;
      if (srcN && srcN.length >= vCount * 3) {
        for (let i = 0; i < vCount; i++) {
          const i3 = i * 3;
          const x = srcN[i3], y = srcN[i3 + 1], z = srcN[i3 + 2];
          let nx = m[0] * x + m[4] * y + m[8] * z;
          let ny = m[1] * x + m[5] * y + m[9] * z;
          let nz = m[2] * x + m[6] * y + m[10] * z;
          const nl = Math.hypot(nx, ny, nz);
          if (nl > 1e-6) {
            nx /= nl; ny /= nl; nz /= nl;
          } else {
            nx = 0; ny = 1; nz = 0;
          }
          wNorm[i3] = nx; wNorm[i3 + 1] = ny; wNorm[i3 + 2] = nz;
        }
      } else {
        for (let t = 0; t + 2 < idx.length; t += 3) {
          const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
          const e1x = wPos[b] - wPos[a], e1y = wPos[b + 1] - wPos[a + 1], e1z = wPos[b + 2] - wPos[a + 2];
          const e2x = wPos[c] - wPos[a], e2y = wPos[c + 1] - wPos[a + 1], e2z = wPos[c + 2] - wPos[a + 2];
          const fx = e1y * e2z - e1z * e2y;
          const fy = e1z * e2x - e1x * e2z;
          const fz = e1x * e2y - e1y * e2x;
          wNorm[a] += fx; wNorm[a + 1] += fy; wNorm[a + 2] += fz;
          wNorm[b] += fx; wNorm[b + 1] += fy; wNorm[b + 2] += fz;
          wNorm[c] += fx; wNorm[c + 1] += fy; wNorm[c + 2] += fz;
        }
        for (let i = 0; i < vCount; i++) {
          const i3 = i * 3;
          const nl = Math.hypot(wNorm[i3], wNorm[i3 + 1], wNorm[i3 + 2]);
          if (nl > 1e-6) {
            wNorm[i3] /= nl; wNorm[i3 + 1] /= nl; wNorm[i3 + 2] /= nl;
          } else {
            wNorm[i3] = 0; wNorm[i3 + 1] = 1; wNorm[i3 + 2] = 0;
          }
        }
      }

      entries.push({prim, wPos, wNorm, idx, vCount, vOff: totalV});
      totalV += vCount;
      totalI += idx.length;
    }
  }

  if (totalV === 0 || totalI < 3) return 0;

  const allPos = new Float32Array(totalV * 3);
  const allNorm = new Float32Array(totalV * 3);
  const allIdx = new Uint32Array(totalI);
  let iCursor = 0;
  for (const e of entries) {
    allPos.set(e.wPos, e.vOff * 3);
    allNorm.set(e.wNorm, e.vOff * 3);
    for (let k = 0; k < e.idx.length; k++) allIdx[iCursor++] = e.idx[k] + e.vOff;
  }

  const {ao} = computeVertexAO(allPos, allIdx, allPos, allNorm, 24, radius);
  for (const e of entries) {
    const prim = e.prim;
    if (!originalPrimColors.has(prim)) {
      originalPrimColors.set(
        prim,
        prim.colors ? new Float32Array(prim.colors) : null,
      );
    }
    const baseCol = originalPrimColors.get(prim) ?? null;
    const baked = new Float32Array(e.vCount * 3);
    for (let i = 0; i < e.vCount; i++) {
      const f = Math.max(0, Math.min(1, 1 - intensity * (1 - ao[e.vOff + i])));
      if (baseCol && baseCol.length >= (i + 1) * 3) {
        baked[i * 3] = baseCol[i * 3] * f;
        baked[i * 3 + 1] = baseCol[i * 3 + 1] * f;
        baked[i * 3 + 2] = baseCol[i * 3 + 2] * f;
      } else {
        baked[i * 3] = f;
        baked[i * 3 + 1] = f;
        baked[i * 3 + 2] = f;
      }
    }
    prim.colors = baked;
    uploadPrimColorBuffer(gl, prim, baked);
  }
  return totalV;
}

function restoreHostBakeOnViewer(
  // tslint:disable-next-line:no-any
  viewer: any,
  gl: WebGL2RenderingContext | null,
): void {
  const meshes = (viewer.meshes ?? []) as Array<{
    // tslint:disable-next-line:no-any
    primitives?: any[];
  }>;
  for (const mesh of meshes) {
    for (const prim of mesh.primitives ?? []) {
      if (!originalPrimColors.has(prim)) continue;
      const orig = originalPrimColors.get(prim) ?? null;
      prim.colors = orig ? new Float32Array(orig) : null;
      if (orig) {
        uploadPrimColorBuffer(gl, prim, prim.colors);
      } else if (gl && prim.vao) {
        gl.bindVertexArray?.(prim.vao);
        gl.disableVertexAttribArray?.(6);
        gl.bindVertexArray?.(null);
      }
    }
  }
}

function uploadPrimColorBuffer(
  gl: WebGL2RenderingContext | null,
  // tslint:disable-next-line:no-any
  prim: any,
  colors: Float32Array,
): void {
  if (!gl || !prim.vao) return;
  const buf = prim._aoColorBuf || gl.createBuffer?.();
  if (!buf) return;
  prim._aoColorBuf = buf;
  gl.bindVertexArray?.(prim.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(6);
  gl.vertexAttribPointer(6, 3, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor?.(6, 0);
  gl.bindVertexArray?.(null);
}

// ---- WebGPU GTAO Provider ---------------------------------------------------

const GPU_BUF_UNIFORM = 0x40;
const GPU_BUF_COPY_DST = 0x08;
const GPU_TEX_BINDING = 0x04;
const GPU_TEX_RENDER_ATTACHMENT = 0x10;
const GPU_STAGE_FRAGMENT = 0x2;

interface GpuAoDevicePipes {
  gB: unknown;
  bB: unknown;
  gP: unknown;
  bP: unknown;
}

interface GpuAoViewerState {
  dev: unknown;
  w: number;
  h: number;
  tA: {createView(): unknown; destroy?(): void} | null;
  vA: unknown;
  tB: {createView(): unknown; destroy?(): void} | null;
  vB: unknown;
  ub: Array<{destroy?(): void}>;
  dv: unknown;
  bg: unknown[];
}

const gpuAoPipes = new WeakMap<object, GpuAoDevicePipes>();
const gpuAoStates = new WeakMap<object, GpuAoViewerState>();
const _gpuU = new Float32Array(12);

function getGpuAoPipes(
  // tslint:disable-next-line:no-any Structural GPUDevice.
  dev: any,
): GpuAoDevicePipes | null {
  let p = gpuAoPipes.get(dev);
  if (p) return p;
  if (
    typeof dev.createShaderModule !== 'function' ||
    typeof dev.createBindGroupLayout !== 'function' ||
    typeof dev.createPipelineLayout !== 'function' ||
    typeof dev.createRenderPipeline !== 'function'
  ) {
    return null;
  }
  const mkPipe = (code: string, bgl: unknown, ep: string) => {
    const mod = dev.createShaderModule({code});
    return dev.createRenderPipeline({
      layout: dev.createPipelineLayout({bindGroupLayouts: [bgl]}),
      vertex: {module: mod, entryPoint: 'vsFull'},
      fragment: {module: mod, entryPoint: ep, targets: [{format: 'r8unorm'}]},
      primitive: {topology: 'triangle-list'},
    });
  };
  const gB = dev.createBindGroupLayout({
    entries: [
      {binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: {type: 'uniform'}},
      {binding: 1, visibility: GPU_STAGE_FRAGMENT, texture: {sampleType: 'depth'}},
    ],
  });
  const bB = dev.createBindGroupLayout({
    entries: [
      {binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: {type: 'uniform'}},
      {binding: 1, visibility: GPU_STAGE_FRAGMENT, texture: {sampleType: 'float'}},
      {binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: {sampleType: 'depth'}},
    ],
  });
  p = {
    gB,
    bB,
    gP: mkPipe(WGSL_GTAO_SHADER, gB, 'fsGtao'),
    bP: mkPipe(WGSL_BLUR_SHADER, bB, 'fsBlur'),
  };
  gpuAoPipes.set(dev, p);
  return p;
}

function destroyGpuAoViewer(viewer: object): void {
  const st = gpuAoStates.get(viewer);
  if (!st) return;
  for (const r of [st.tA, st.tB, ...st.ub]) {
    try { r?.destroy?.(); } catch {}
  }
  gpuAoStates.delete(viewer);
}

/** WebGPU GTAO + 2-pass separable bilateral blur provider. */
export const webgpuSsaoProvider: WebGPUScreenSpaceAOProvider = {
  isEnabled(viewerObj: unknown) {
    // tslint:disable-next-line:no-any
    const v = viewerObj as any;
    const mode = normalizeAmbientOcclusionMode(v?.ambientOcclusion);
    const intensity = resolveAmbientOcclusionIntensity(v?.ambientOcclusionIntensity);
    const pixelCount =
      Math.max(0, Number(v?.canvas?.width) || 0) *
      Math.max(0, Number(v?.canvas?.height) || 0);
    const qCfg = resolveGTAOQualityConfig(
      normalizeAmbientOcclusionQuality(v?.ambientOcclusionQuality),
      false,
      pixelCount,
    );
    return {
      enabled: (mode === 'gtao' || mode === 'auto') && intensity > 0,
      halfRes: qCfg.halfRes,
      intensity,
    };
  },

  render({device, encoder, viewer, depthView, depthWidth, depthHeight, projMatrix, sceneRadius}) {
    // tslint:disable-next-line:no-any
    const dev = device as any, enc = encoder as any, v = viewer as any;
    const pipes = getGpuAoPipes(dev);
    if (!pipes || !depthView || depthWidth < 1 || depthHeight < 1) return null;

    let st = gpuAoStates.get(v);
    if (st && st.dev !== dev) {
      destroyGpuAoViewer(v);
      st = undefined;
    }
    if (!st) {
      const mkU = () => dev.createBuffer({size: 48, usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST});
      st = {dev, w: 0, h: 0, tA: null, vA: null, tB: null, vB: null, ub: [mkU(), mkU(), mkU()], dv: null, bg: []};
      gpuAoStates.set(v, st);
    }

    if (st.w !== depthWidth || st.h !== depthHeight || !st.tA || !st.tB) {
      try { st.tA?.destroy?.(); } catch {}
      try { st.tB?.destroy?.(); } catch {}
      const td = {size: {width: depthWidth, height: depthHeight, depthOrArrayLayers: 1}, format: 'r8unorm', usage: GPU_TEX_RENDER_ATTACHMENT | GPU_TEX_BINDING};
      st.tA = dev.createTexture(td);
      st.vA = st.tA!.createView();
      st.tB = dev.createTexture(td);
      st.vB = st.tB!.createView();
      st.w = depthWidth; st.h = depthHeight; st.dv = null;
    }

    if (st.dv !== depthView || st.bg.length < 3) {
      st.dv = depthView;
      st.bg = [
        dev.createBindGroup({layout: pipes.gB, entries: [{binding: 0, resource: {buffer: st.ub[0]}}, {binding: 1, resource: depthView}]}),
        dev.createBindGroup({layout: pipes.bB, entries: [{binding: 0, resource: {buffer: st.ub[1]}}, {binding: 1, resource: st.vA}, {binding: 2, resource: depthView}]}),
        dev.createBindGroup({layout: pipes.bB, entries: [{binding: 0, resource: {buffer: st.ub[2]}}, {binding: 1, resource: st.vB}, {binding: 2, resource: depthView}]}),
      ];
    }

    const qCfg = resolveGTAOQualityConfig(normalizeAmbientOcclusionQuality(v?.ambientOcclusionQuality), false);
    const radius = resolveAmbientOcclusionRadius(v?.ambientOcclusionRadius, sceneRadius);
    const proj = extractProjectionParams(projMatrix);
    const runPass = (view: unknown, pipe: unknown, bg: unknown) => {
      const p = enc.beginRenderPass({colorAttachments: [{view, loadOp: 'clear', storeOp: 'store', clearValue: {r: 1, g: 1, b: 1, a: 1}}]});
      p.setPipeline(pipe);
      p.setBindGroup(0, bg);
      p.draw(3, 1, 0, 0);
      p.end();
    };

    _gpuU.set([proj.p0, proj.p5, proj.p10, proj.p14, radius, proj.isOrtho ? 1 : 0, qCfg.dirs, qCfg.steps, depthWidth, depthHeight, 1 / depthWidth, 1 / depthHeight]);
    dev.queue.writeBuffer(st.ub[0], 0, _gpuU);
    runPass(st.vA, pipes.gP, st.bg[0]);

    _gpuU.set([proj.p0, proj.p5, proj.p10, proj.p14, 1, 0, depthWidth, depthHeight, proj.isOrtho ? 1 : 0, 0, 0, 0]);
    dev.queue.writeBuffer(st.ub[1], 0, _gpuU);
    runPass(st.vB, pipes.bP, st.bg[1]);

    _gpuU[4] = 0; _gpuU[5] = 1;
    dev.queue.writeBuffer(st.ub[2], 0, _gpuU);
    runPass(st.vA, pipes.bP, st.bg[2]);

    const vst = getViewerState(v);
    vst.be = 'webgpu-gtao';
    vst.gp++;
    vst.w = depthWidth;
    vst.h = depthHeight;
    return st.vA;
  },

  dispose(viewer: unknown) {
    if (viewer && typeof viewer === 'object') {
      destroyGpuAoViewer(viewer);
    }
  },
};

// ---- WebGL2 Shader Chunk & Plugin -------------------------------------------

/** Screen-space GTAO shader chunk spliced into `ThreeView`. */
export const screenSpaceAOShaderChunk: ScreenSpaceAOShaderChunk = {
  uniformsGLSL: SSAO_UNIFORMS_GLSL,
  applyGLSL: SSAO_APPLY_GLSL,
  uniformNames: SSAO_UNIFORM_NAMES,
  bind(gl, u, viewerObj, viewport) {
    const vst =
      viewerObj && typeof viewerObj === 'object'
        ? viewerStates.get(viewerObj)
        : undefined;
    if (!vst || !vst.tex || vst.int <= 0) {
      if (u.uSsaoIntensity) gl.uniform1f(u.uSsaoIntensity, 0);
      return;
    }
    gl.activeTexture(gl.TEXTURE0 + SSAO_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, vst.tex);
    if (u.uSsaoTex) gl.uniform1i(u.uSsaoTex, SSAO_TEXTURE_UNIT);
    if (u.uSsaoIntensity) gl.uniform1f(u.uSsaoIntensity, vst.int);
    if (u.uSsaoViewport) {
      gl.uniform4f(
        u.uSsaoViewport,
        viewport[0],
        viewport[1],
        Math.max(1, viewport[2]),
        Math.max(1, viewport[3]),
      );
    }
  },
};

/** Returns live AO diagnostic stats for `viewer`. */
export function getLightingAOStats(viewer: object): LightingAOStats {
  // tslint:disable-next-line:no-any
  const v = viewer as any;
  const st = viewerStates.get(viewer);
  return {
    mode: normalizeAmbientOcclusionMode(v?.ambientOcclusion),
    activeBackend: st?.be ?? 'off',
    gtaoPasses: st?.gp ?? 0,
    cacheHits: st?.ch ?? 0,
    bakedVertices: st?.bv ?? 0,
    width: st?.w ?? 0,
    height: st?.h ?? 0,
  };
}

function syncElementAoAttrs(
  // tslint:disable-next-line:no-any
  element: any,
): void {
  const v = element?.viewer;
  if (!v || typeof element.getAttribute !== 'function') return;
  const rawMode = element.getAttribute('ambient-occlusion');
  const rawInt = element.getAttribute('ambient-occlusion-intensity');
  const rawRad = element.getAttribute('ambient-occlusion-radius');
  const rawQ = element.getAttribute('ambient-occlusion-quality');
  v.ambientOcclusion =
    rawMode !== null ? normalizeAmbientOcclusionMode(rawMode) : undefined;
  v.ambientOcclusionIntensity =
    rawInt !== null ? resolveAmbientOcclusionIntensity(rawInt) : undefined;
  v.ambientOcclusionRadius =
    rawRad !== null
      ? rawRad.trim().toLowerCase() === 'auto'
        ? 'auto'
        : Number.isFinite(parseFloat(rawRad)) && parseFloat(rawRad) > 0
          ? parseFloat(rawRad)
          : 'auto'
      : undefined;
  v.ambientOcclusionQuality =
    rawQ !== null ? normalizeAmbientOcclusionQuality(rawQ) : undefined;
}

function installAoPropsOnElement(
  // tslint:disable-next-line:no-any
  el: any,
): void {
  const proto = el && Object.getPrototypeOf(el);
  if (!proto || proto.__tlAoProps) return;
  proto.__tlAoProps = true;
  const def = (k: string, attr: string, get: (raw: string | null) => unknown) => {
    if (Object.getOwnPropertyDescriptor(proto, k)) return;
    Object.defineProperty(proto, k, {
      configurable: true,
      get() {
        return get(this.getAttribute?.(attr) ?? null);
      },
      set(val: unknown) {
        if (val == null) this.removeAttribute?.(attr);
        else this.setAttribute?.(attr, String(val));
      },
    });
  };
  def('ambientOcclusion', 'ambient-occlusion', normalizeAmbientOcclusionMode);
  def('ambientOcclusionIntensity', 'ambient-occlusion-intensity', resolveAmbientOcclusionIntensity);
  def('ambientOcclusionRadius', 'ambient-occlusion-radius', (r) => {
    const n = parseFloat(r ?? '');
    return Number.isFinite(n) && n > 0 ? n : 'auto';
  });
  def('ambientOcclusionQuality', 'ambient-occlusion-quality', normalizeAmbientOcclusionQuality);
}

/**
 * Installs `THREE.AOBaker`, `screenSpaceAOShader`, and `webgpuSsaoProvider`
 * onto the shared `three-live` registry.
 */
export const lightingPlugin: ThreeLivePlugin = {
  name: 'lighting',

  onRegister(): void {
    const reg = getSharedRegistry();
    reg.screenSpaceAOShader = screenSpaceAOShaderChunk;
    reg.webgpuSsaoProvider = webgpuSsaoProvider;
    registerWorkerExtensionInstaller(installAOBakerExtension);
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installAOBakerExtension(threeNs, reg);
    }
  },

  onElementConnected(element): void {
    installAoPropsOnElement(element);
    syncElementAoAttrs(element);
    const v = element?.viewer;
    if (v && typeof v.recompileRenderProgram === 'function') {
      const vst = getViewerState(v);
      if (!vst.rc) {
        vst.rc = true;
        v.recompileRenderProgram();
      }
    }
  },

  onAttributeChanged(element, name): void {
    if (
      name === 'ambient-occlusion' ||
      name === 'ambient-occlusion-intensity' ||
      name === 'ambient-occlusion-radius' ||
      name === 'ambient-occlusion-quality'
    ) {
      syncElementAoAttrs(element);
      element?.viewer?.render?.();
    }
  },

  onLoadModel(viewer): void {
    if (!viewer || typeof viewer !== 'object') return;
    const vst = getViewerState(viewer);
    vst.dig = vst.bs = vst.bv = 0;
    if (!vst.rc && typeof viewer.recompileRenderProgram === 'function') {
      vst.rc = true;
      viewer.recompileRenderProgram();
    }
  },

  onClearScene(viewer): void {
    if (!viewer || typeof viewer !== 'object') return;
    disposeHostBakeBuffers(viewer, viewer.gl ?? null);
    const vst = getViewerState(viewer);
    vst.tex = null;
    vst.int = vst.dig = vst.bs = vst.bv = 0;
    vst.be = 'off';
  },

  onBeforeDrawScene(viewer, gl, vp): void {
    if (!viewer || typeof viewer !== 'object') return;
    const vst = getViewerState(viewer);
    const mode = normalizeAmbientOcclusionMode(viewer.ambientOcclusion);
    const intensity = resolveAmbientOcclusionIntensity(
      viewer.ambientOcclusionIntensity,
    );
    const radius = resolveAmbientOcclusionRadius(
      viewer.ambientOcclusionRadius,
      viewer.bounds?.radius ?? 1.0,
    );

    if (mode === 'off' || intensity <= 0) {
      if (vst.bv > 0) {
        restoreHostBakeOnViewer(viewer, gl);
        vst.bv = vst.bs = 0;
      }
      vst.tex = null;
      vst.int = 0;
      vst.be = 'off';
      return;
    }

    const runBake = () => {
      const sig = fnvMixFloat(
        fnvMixFloat(fnvMixFloat(2166136261, viewer.meshes?.length ?? 0), intensity),
        radius,
      );
      if (vst.bs !== sig) {
        vst.bv = applyHostBakeToViewer(viewer, gl, intensity, radius);
        vst.bs = sig;
      }
      vst.tex = null;
      vst.int = 0;
      vst.be = 'bake';
    };

    if (mode === 'bake') {
      runBake();
      return;
    }

    if (vst.bv > 0) {
      restoreHostBakeOnViewer(viewer, gl);
      vst.bv = vst.bs = 0;
    }

    const reg = getSharedRegistry();
    if (!viewer.xrSessionActive && reg.gpuSceneAccelerator?.willRenderScene?.(viewer)) {
      vst.tex = null;
      vst.int = 0;
      return;
    }

    if (!vst.rc && typeof viewer.recompileRenderProgram === 'function') {
      vst.rc = true;
      viewer.recompileRenderProgram();
    }

    const glSt = getOrCreateGlState(gl);
    if (!glSt) {
      if (mode === 'auto') runBake();
      else {
        vst.tex = null;
        vst.int = 0;
        vst.be = 'off';
      }
      return;
    }

    const activeVp = (viewer.activeViewport as [number, number, number, number] | undefined) ?? [
      0,
      0,
      gl.canvas?.width || 1,
      gl.canvas?.height || 1,
    ];
    const vpW = Math.max(1, activeVp[2]);
    const vpH = Math.max(1, activeVp[3]);
    const isStereo = Boolean(viewer.xrSessionActive || viewer.stereoSBS);
    const qCfg = resolveGTAOQualityConfig(
      normalizeAmbientOcclusionQuality(viewer.ambientOcclusionQuality),
      isStereo,
      vpW * vpH,
    );
    const aoW = Math.max(1, qCfg.halfRes ? Math.floor(vpW * 0.5) : vpW);
    const aoH = Math.max(1, qCfg.halfRes ? Math.floor(vpH * 0.5) : vpH);

    if (!ensureGlTargets(gl, glSt, aoW, aoH)) {
      vst.tex = null;
      vst.int = 0;
      vst.be = 'off';
      return;
    }

    const sec = resolveSectionPlane(viewer);
    const digest = computeGtaoDigest(viewer, vp, aoW, aoH, radius, qCfg.dirs, qCfg.steps, sec);
    if (digest === vst.dig && glSt.tA && vst.w === aoW && vst.h === aoH) {
      vst.ch++;
      vst.tex = glSt.tA;
      vst.int = intensity;
      vst.be = 'webgl2-gtao';
      return;
    }
    vst.dig = digest;

    const prevFbo = gl.getParameter?.(gl.FRAMEBUFFER_BINDING) ?? null;
    const prevVp = gl.getParameter?.(gl.VIEWPORT) as Int32Array | null;

    // 1. Opaque depth prepass into `glSt.dFbo`.
    gl.bindFramebuffer(gl.FRAMEBUFFER, glSt.dFbo);
    gl.viewport(0, 0, aoW, aoH);
    gl.colorMask?.(false, false, false, false);
    gl.depthMask?.(true);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    gl.useProgram(glSt.dp);
    const du = glSt.du;
    if (du[2]) gl.uniformMatrix4fv(du[2], false, vp);
    if (du[5]) gl.uniform1i(du[5], sec ? 1 : 0);
    if (sec && du[4]) gl.uniform4f(du[4], sec.normal[0], sec.normal[1], sec.normal[2], sec.constant);

    const root = (viewer.modelRootMatrix as Float32Array | undefined) ?? null;
    const cutawayActive = viewer.cutawayEnabled !== false;
    const cutawayEye = cutawayActive ? resolveViewerCameraEye(viewer) : null;
    const meshes = (viewer.meshes ?? []) as Array<{
      visible?: boolean;
      worldSpace?: boolean;
      name?: string;
      transform?: Float32Array;
      // tslint:disable-next-line:no-any
      primitives?: any[];
    }>;

    for (const mesh of meshes) {
      if (mesh.visible === false || !mesh.primitives || mesh.name === '__xr_reticle__' || !mesh.transform) {
        continue;
      }
      if (mesh.worldSpace || !root) _tmpModel.set(mesh.transform);
      else mat4Multiply(_tmpModel, root, mesh.transform);
      if (cutawayActive && isMeshCutAwayInDepthPass(mesh, _tmpModel, cutawayEye)) continue;
      mat4Multiply(_tmpMvp, vp, _tmpModel);
      if (du[1]) gl.uniformMatrix4fv(du[1], false, _tmpModel);
      if (du[0]) gl.uniformMatrix4fv(du[0], false, _tmpMvp);

      for (const prim of mesh.primitives) {
        if (prim.alphaMode === 'BLEND' || prim.isTransmissive || !prim.vao) continue;
        if (prim.doubleSided) gl.disable?.(gl.CULL_FACE);
        else {
          gl.enable?.(gl.CULL_FACE);
          gl.cullFace?.(gl.BACK);
        }
        gl.bindVertexArray(prim.vao);
        const isInst = Boolean(prim.instanced && prim.instanceCount > 0);
        if (du[3]) gl.uniform1i(du[3], isInst ? 1 : 0);
        if (isInst) {
          if (prim.indices) gl.drawElementsInstanced(gl.TRIANGLES, prim.indexCount, prim.indexType, 0, prim.instanceCount);
          else gl.drawArraysInstanced(gl.TRIANGLES, 0, prim.indexCount, prim.instanceCount);
        } else if (prim.indices) {
          gl.drawElements(gl.TRIANGLES, prim.indexCount, prim.indexType, 0);
        } else {
          gl.drawArrays(gl.TRIANGLES, 0, prim.indexCount);
        }
      }
    }
    gl.disable?.(gl.CULL_FACE);

    // 2. Horizon-Based GTAO pass -> `glSt.fA`.
    gl.colorMask?.(true, true, true, true);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask?.(false);

    const proj = extractProjectionParams(viewer.activeProjMatrix ?? viewer.projMatrix);
    const hx = 0.5 / aoW;
    const hy = 0.5 / aoH;
    const gu = glSt.gu;

    gl.bindFramebuffer(gl.FRAMEBUFFER, glSt.fA);
    gl.viewport(0, 0, aoW, aoH);
    gl.useProgram(glSt.gp);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, glSt.dTex);
    if (gu[0]) gl.uniform1i(gu[0], 0);
    if (gu[1]) gl.uniform4f(gu[1], proj.p0, proj.p5, proj.p10, proj.p14);
    if (gu[2]) gl.uniform4f(gu[2], hx, hy, 1 - hx, 1 - hy);
    if (gu[3]) gl.uniform2f(gu[3], 1 / aoW, 1 / aoH);
    if (gu[4]) gl.uniform1f(gu[4], radius);
    if (gu[5]) gl.uniform1i(gu[5], proj.isOrtho ? 1 : 0);
    if (gu[6]) gl.uniform1i(gu[6], qCfg.dirs);
    if (gu[7]) gl.uniform1i(gu[7], qCfg.steps);
    gl.bindVertexArray(glSt.fsVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. Separable 2-pass bilateral blur: tA -> tB (H) -> tA (V).
    const bu = glSt.bu;
    gl.useProgram(glSt.bp);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, glSt.dTex);
    if (bu[0]) gl.uniform1i(bu[0], 0);
    if (bu[1]) gl.uniform1i(bu[1], 1);
    if (bu[2]) gl.uniform4f(bu[2], proj.p0, proj.p5, proj.p10, proj.p14);
    if (bu[3]) gl.uniform4f(bu[3], hx, hy, 1 - hx, 1 - hy);
    if (bu[5]) gl.uniform1i(bu[5], proj.isOrtho ? 1 : 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, glSt.fB);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, glSt.tA);
    if (bu[4]) gl.uniform2f(bu[4], 1 / aoW, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, glSt.fA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, glSt.tB);
    if (bu[4]) gl.uniform2f(bu[4], 0, 1 / aoH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
    if (prevVp && prevVp.length >= 4) gl.viewport(prevVp[0], prevVp[1], prevVp[2], prevVp[3]);
    else gl.viewport(activeVp[0], activeVp[1], vpW, vpH);
    gl.depthMask?.(true);
    gl.enable(gl.DEPTH_TEST);

    vst.tex = glSt.tA;
    vst.int = intensity;
    vst.be = 'webgl2-gtao';
    vst.gp++;
    vst.w = aoW;
    vst.h = aoH;
  },

  onContextRestored(gl, viewer): void {
    destroyGlState(gl);
    if (viewer && typeof viewer === 'object') {
      const vst = getViewerState(viewer);
      vst.tex = null;
      vst.dig = 0;
    }
  },

  onDestroy(gl, viewer): void {
    disposeHostBakeBuffers(viewer, gl);
    destroyGlState(gl);
    if (viewer && typeof viewer === 'object') {
      destroyGpuAoViewer(viewer);
      viewerStates.delete(viewer);
    }
  },
};

export {AOBaker, type AOBakeOptions, type AOBakeResult, installAOBakerExtension};
