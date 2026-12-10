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
 * Ultra-lightweight standalone WebGL2 PBR 3D viewer.
 * Zero external dependencies (~16 KB raw, ~5.8 KB gzip).
 *
 * Features:
 * - Direct binary glTF 2.0 (.glb) parser & zero-copy GPU buffer ingestion.
 * - Arcball orbit camera: rotate, zoom (wheel/pinch), auto-rotate spin, inertial damping.
 * - Gesture disambiguation: drag (>=5px) vs tap/click (<5px).
 * - GPU Color-ID picking with sub-mesh selection & highlight.
 * - Dynamic lighting loop (ambient, directional, point lights with attenuation).
 * - Reinhard tone mapping and two-sided normal correction.
 * - Option B 60 FPS matrix updates (updateMeshTransforms).
 */

export interface HitDetail {
  meshIndex: number;
  meshName: string;
  nodeIndex?: number;
  distance: number;
  hitPoint: [number, number, number];
  normal: [number, number, number];
  screenX: number;
  screenY: number;
}

export interface CameraDetail {
  theta: number;
  phi: number;
  zoom: number;
  distance: number;
}

export type CameraChangeHandler = (cam: CameraDetail) => void;

export interface AnimationChannel {
  nodeIndex: number;
  path: 'translation' | 'rotation' | 'scale';
  times: Float32Array;
  values: Float32Array;
  interpolation: 'LINEAR' | 'STEP';
}

export interface AnimationClip {
  name: string;
  duration: number;
  channels: AnimationChannel[];
}

export type DecoderType = 'draco' | 'meshopt' | 'ktx2';

export interface MeshDecoder {
  decodePrimitive(
    gltf: any,
    primitive: any,
    bin: ArrayBuffer,
  ): void | Promise<void>;
  decodeBufferViews?(gltf: unknown, glbData: GLBData): void;
}

export interface OrbitLimits {
  minTheta?: number;
  maxTheta?: number;
  minPhi?: number;
  maxPhi?: number;
  minDistance?: number;
  maxDistance?: number;
}

/** Supported tone mapping curves for `<three-live>` and `ThreeView`. */
export type ToneMappingMode = 'neutral' | 'aces' | 'agx' | 'reinhard' | 'none';

const TONE_MAPPING_MODES: readonly ToneMappingMode[] = [
  'neutral',
  'reinhard',
  'none',
  'aces',
  'agx',
];

/**
 * Normalizes a host-supplied tone-mapping value (case-insensitive, trimmed).
 * Unknown, empty, or missing values fall back to `'neutral'`, matching the
 * Kotlin and Swift evaluators.
 */
export function normalizeToneMapping(v: unknown): ToneMappingMode {
  const s = String(v ?? '')
    .trim()
    .toLowerCase() as ToneMappingMode;
  return TONE_MAPPING_MODES.includes(s) ? s : 'neutral';
}

/**
 * Maps a tone-mapping mode to the `uToneMapping` index used by
 * `applyToneMapping` in `FS_RENDER` (`neutral=0`, `reinhard=1`, `none=2`,
 * `aces=3`, `agx=4`).
 */
export function toneMappingShaderIndex(mode: unknown): number {
  return TONE_MAPPING_MODES.indexOf(normalizeToneMapping(mode));
}

export interface ViewOptions {
  canvas?: HTMLCanvasElement;
  clearColor?: [number, number, number, number];
  autoRotate?: boolean;
  autoRotateSpeed?: number;
  autoRotateDelay?: number;
  autoStart?: boolean;
  /** Maximum devicePixelRatio cap for the backing canvas (0.25..4, default 2). */
  maxDpr?: number;
  exposure?: number;
  shadowIntensity?: number;
  shadowSoftness?: number;
  shadowMaps?: ShadowMapsMode;
  ambientOcclusion?: AmbientOcclusionMode;
  ambientOcclusionIntensity?: number;
  ambientOcclusionRadius?: number | 'auto';
  ambientOcclusionQuality?: AmbientOcclusionQuality;
  toneMapping?: ToneMappingMode;
  environmentImage?: string | HTMLImageElement | ImageBitmap | null;
  autoplay?: boolean;
  animationName?: string;
  variantName?: string;
  fieldOfView?: number;
  distanceMode?: 'auto' | 'relative' | 'absolute';
  /**
   * Optional viewport-fill target (`0.1..0.98`, e.g. `0.72`) used to compute
   * automatic perspective framing distance from the model's projected AABB
   * corners whenever no explicit orbit radius is set. Unset keeps the default
   * `2.5 * bounds.radius` framing.
   */
  cameraFitFill?: number;
  cameraTarget?: [number, number, number];
  minCameraOrbit?: {theta?: number; phi?: number; distance?: number};
  maxCameraOrbit?: {theta?: number; phi?: number; distance?: number};
  camera?: {
    theta?: number;
    phi?: number;
    distance?: number;
    zoom?: number;
  };
  onMeshClick?: (hit: HitDetail) => void;
  onCameraChange?: CameraChangeHandler;
}

// 1. Minimal Self-Contained Matrix Math
// =========================================================================

import {
  applyTextureTransform,
  materialTextureTransform,
  readAccessorAsFloat32,
  type TextureTransformLike,
} from './accessor';
import {createProgram} from './gl-program';
import {
  mat3NormalFromMat4,
  mat4Create,
  mat4DecomposeTRS,
  mat4FromRotationTranslationScale,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  rayIntersectsTriangle,
  resolveNodeWorldMatrices,
  unprojectPoint,
} from './math';
export {
  mat3NormalFromMat4,
  mat4Create,
  mat4DecomposeTRS,
  mat4FromRotationTranslationScale,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  rayIntersectsTriangle,
  resolveNodeWorldMatrices,
  unprojectPoint,
};

// =========================================================================
// 2. glTF 2.0 Binary (.glb) Parser
// =========================================================================

/** Shadow map parameters parsed from `KHR_lights_punctual` or `sceneToCanvas3D` lights. */
export interface LightShadowGpu {
  cast: boolean;
  mapSize?: number;
  bias?: number;
  normalBias?: number;
  radius?: number;
  lightSize?: number;
}

export interface LightGpu {
  name?: string;
  type: 'ambient' | 'directional' | 'point' | 'spot' | 'hemisphere';
  color: [number, number, number];
  groundColor?: [number, number, number];
  intensity: number;
  position?: [number, number, number];
  direction?: [number, number, number];
  range?: number;
  innerConeAngle?: number;
  outerConeAngle?: number;
  nodeIndex?: number;
  shadow?: LightShadowGpu;
  /**
   * Light is already in world space and ignores `modelRootMatrix` (turntable /
   * AR placement): the viewer's default studio lights and WebXR light
   * estimates. Scene-authored lights leave this unset and follow the model.
   */
  worldSpace?: boolean;
}

export interface GLBData {
  gltf: any;
  bin: ArrayBuffer;
  lights?: LightGpu[];
  animations?: AnimationClip[];
  animationsParsed?: boolean;
  exposure?: number;
  environmentIntensity?: number;
}

declare const ENABLE_NATIVE_HOOKS: boolean;

export function decodeUtf8(bytes: Uint8Array): string {
  if (typeof ENABLE_NATIVE_HOOKS !== 'undefined' && ENABLE_NATIVE_HOOKS) {
    // tslint:disable-next-line:no-any
    const fn = (globalThis as any).__three_live_native_utf8_decode__;
    if (typeof fn === 'function') return fn(bytes);
  }
  return new TextDecoder().decode(bytes);
}

import {ensureCapabilityChecker} from './capabilities';
import {
  checkPluginCapability,
  getRegisteredPlugins,
  type AmbientOcclusionMode,
  type AmbientOcclusionQuality,
  getSharedRegistry,
  registerPlugin,
  registeredPlugins,
  type ShadowMapsMode,
  type ThreeLivePlugin,
} from './plugin';
import {
  resolveSectionCapColor,
  resolveSectionCapMode,
  resolveSectionPlane,
} from './section-plane';
import {resolveWorldLights} from './model-lights';
ensureCapabilityChecker();
export {getRegisteredPlugins, registerPlugin, type ThreeLivePlugin};

const decoders: Map<string, MeshDecoder> = getSharedRegistry().decoders;

export function registerDecoder(type: string, decoder: MeshDecoder): void {
  decoders.set(type.toLowerCase(), decoder);
}

export function getDecoder(type: string): MeshDecoder | undefined {
  return decoders.get(type.toLowerCase());
}

export function parseGLB(input: ArrayBuffer | ArrayBufferView): GLBData {
  const buffer = ArrayBuffer.isView(input)
    ? input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
    : input;
  const dv = new DataView(buffer);
  if (buffer.byteLength < 12) {
    throw new Error(`Invalid GLB buffer size: ${buffer.byteLength} bytes`);
  }
  const magic = dv.getUint32(0, true);
  if (magic !== 0x46546c67) {
    const firstByte = dv.getUint8(0);
    if (
      firstByte === 0x7b ||
      firstByte === 0x20 ||
      firstByte === 0x0a ||
      firstByte === 0x0d
    ) {
      throw new Error(
        '[three-live] Multi-file JSON .gltf is not supported for performance reasons. Please pack your asset into a single binary .glb file.',
      );
    }
    throw new Error(`Invalid GLB magic: 0x${magic.toString(16)}`);
  }
  const version = dv.getUint32(4, true);
  if (version !== 2) {
    throw new Error(`Unsupported GLB version: ${version}`);
  }
  const totalLength = dv.getUint32(8, true);

  let offset = 12;
  let jsonChunk: any = null;
  let binChunk: ArrayBuffer | null = null;

  while (offset + 8 <= totalLength && offset + 8 <= buffer.byteLength) {
    const chunkLength = dv.getUint32(offset, true);
    const chunkType = dv.getUint32(offset + 4, true);
    const chunkDataOffset = offset + 8;

    if (chunkDataOffset + chunkLength > buffer.byteLength) {
      throw new Error(
        `Truncated GLB chunk: required ${chunkDataOffset + chunkLength} bytes, buffer has ${buffer.byteLength}`,
      );
    }

    if (chunkType === 0x4e4f534a) {
      const jsonBytes = new Uint8Array(buffer, chunkDataOffset, chunkLength);
      const jsonStr = decodeUtf8(jsonBytes);
      jsonChunk = JSON.parse(jsonStr, (key, value) =>
        key === '__proto__' || key === 'constructor' || key === 'prototype'
          ? undefined
          : value,
      );
    } else if (chunkType === 0x004e4942) {
      binChunk = buffer.slice(chunkDataOffset, chunkDataOffset + chunkLength);
    }
    offset = chunkDataOffset + chunkLength;
  }

  if (!jsonChunk) {
    throw new Error('Missing JSON chunk in GLB');
  }

  const extensionsRequired: string[] = jsonChunk.extensionsRequired || [];
  for (const [ext, kind] of [
    ['KHR_draco_mesh_compression', 'draco'],
    ['EXT_meshopt_compression', 'meshopt'],
    ['KHR_meshopt_compression', 'meshopt'],
    ['KHR_texture_basisu', 'ktx2'],
  ] as const) {
    if (extensionsRequired.includes(ext) && !getDecoder(kind)) {
      throw new Error(
        `Model requires ${ext}. Register a decoder via ThreeLiveElement.registerDecoder('${kind}', decoder).`,
      );
    }
  }

  const bin = binChunk || new ArrayBuffer(0);
  const glbData: GLBData = {
    gltf: jsonChunk,
    bin,
    animations: [],
    animationsParsed: false,
  };
  for (const plugin of registeredPlugins) {
    plugin.onParseGLB?.(glbData);
  }
  return glbData;
}

/** Extracts `KHR_lights_punctual` lights resolved with node world transforms. */
export function extractKhrLights(
  // tslint:disable-next-line:no-any
  gltf: any,
  nodeWorldMatrices = resolveNodeWorldMatrices(gltf),
): LightGpu[] {
  const rawLights = gltf?.extensions?.KHR_lights_punctual?.lights;
  if (!Array.isArray(rawLights)) return [];
  const lights: LightGpu[] = [];
  const seen = new Set<number>();
  const pushKhr = (
    // tslint:disable-next-line:no-any
    rl: any,
    wm?: Float32Array,
    nShadow?: LightShadowGpu,
    nName?: string,
  ) => {
    const t = rl.type;
    const type =
      t === 'directional' || t === 'point' || t === 'spot' ? t : 'ambient';
    const zx = wm ? wm[8] : -0.5;
    const zy = wm ? wm[9] : -1;
    const zz = wm ? wm[10] : -0.8;
    const zl = Math.hypot(zx, zy, zz) || 1;
    const shadow = rl.extras?.shadow ?? nShadow;
    const name = rl.name || nName;
    const out: LightGpu = {
      type,
      color: rl.color || [1, 1, 1],
      intensity: rl.intensity ?? 1,
    };
    if (name) out.name = name;
    if (wm) out.position = [wm[12], wm[13], wm[14]];
    if (type === 'directional' && wm) {
      out.direction = [zx / zl, zy / zl, zz / zl];
    } else if (type === 'spot') {
      out.direction = wm ? [-zx / zl, -zy / zl, -zz / zl] : [0, -1, 0];
      out.innerConeAngle = rl.spot?.innerConeAngle ?? 0;
      out.outerConeAngle = rl.spot?.outerConeAngle ?? Math.PI / 4;
      out.range = rl.range;
    } else {
      out.range = rl.range;
    }
    if (shadow) out.shadow = shadow;
    lights.push(out);
  };
  // tslint:disable-next-line:no-any
  (gltf.nodes || []).forEach((nd: any, ni: number) => {
    const li = nd?.extensions?.KHR_lights_punctual?.light;
    if (typeof li === 'number' && rawLights[li]) {
      seen.add(li);
      pushKhr(rawLights[li], nodeWorldMatrices[ni], nd.extras?.shadow, nd.name);
    }
  });
  // tslint:disable-next-line:no-any
  rawLights.forEach((rl: any, li: number) => {
    if (!seen.has(li)) pushKhr(rl);
  });
  return lights;
}

export function readFloat32Array(
  bin: ArrayBuffer,
  byteOffset: number,
  count: number,
): Float32Array {
  if (byteOffset % 4 === 0) {
    return new Float32Array(bin, byteOffset, count);
  }
  return new Float32Array(bin.slice(byteOffset, byteOffset + count * 4));
}

/**
 * Type guard verifying if an unknown value satisfies the GLBData interface.
 */
export function isGLBData(val: unknown): val is GLBData {
  return (
    typeof val === 'object' &&
    val !== null &&
    'gltf' in val &&
    typeof (val as Record<string, unknown>).gltf === 'object' &&
    (val as Record<string, unknown>).gltf !== null &&
    'bin' in val &&
    ((val as Record<string, unknown>).bin instanceof ArrayBuffer ||
      ArrayBuffer.isView((val as Record<string, unknown>).bin))
  );
}

/**
 * Authoritative normalizer that safely transforms any supported 3D model payload
 * (GLBData, ArrayBuffer, or ArrayBufferView) into a canonical GLBData AST.
 */
export function toGLBData(
  input: GLBData | ArrayBuffer | ArrayBufferView,
): GLBData {
  if (isGLBData(input)) {
    return input;
  }
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    return parseGLB(input);
  }
  throw new TypeError(
    'Invalid 3D model input: expected GLBData ({ gltf, bin }) or binary GLB (ArrayBuffer / ArrayBufferView).',
  );
}

// =========================================================================
// 3. WebGL2 Microfacet Shaders & Pipeline
// =========================================================================

const VS_RENDER = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=3) in vec3 aOff;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUV;
uniform mat4 uMVP,uModel;
uniform mat3 uNormalMatrix;
uniform vec4 uUvTransform;
layout(location=8) in vec4 aInst0;
layout(location=9) in vec4 aInst1;
layout(location=10) in vec4 aInst2;
layout(location=11) in vec4 aInst3;
layout(location=12) in vec4 aInstColor;
layout(location=6) in vec4 aColor;
uniform int uInstanced;
uniform mat4 uViewProj;
out vec4 vInstTint;
mat4 xrModel(){return uInstanced==1?uModel*mat4(aInst0,aInst1,aInst2,aInst3):uModel;}
mat4 xrMVP(){return uInstanced==1?uViewProj*xrModel():uMVP;}
mat3 xrNormalMatrix(){return uInstanced==1?transpose(inverse(mat3(xrModel()))):uNormalMatrix;}
#define uModel xrModel()
#define uMVP xrMVP()
#define uNormalMatrix xrNormalMatrix()
out vec3 vNormal,vWorldPos;
out vec2 vUV;
void main(){
vec3 aPosition=aPos+aOff;
vInstTint=(uInstanced==1?aInstColor:vec4(1.0))*aColor;
vec3 rawN=uNormalMatrix*aNormal;
vNormal=length(rawN)>1e-5?normalize(rawN):vec3(0.0);
vec4 world=uModel*vec4(aPosition,1.0);
vWorldPos=world.xyz;
vec2 scaleUV=uUvTransform.zw;
if(scaleUV.x==0.0&&scaleUV.y==0.0)scaleUV=vec2(1.0);
vUV=aUV*scaleUV+uUvTransform.xy;
gl_Position=uMVP*vec4(aPosition,1.0);
}`;

const FS_RENDER = `#version 300 es
precision highp float;
in vec3 vNormal,vWorldPos;
in vec2 vUV;
uniform vec4 uBaseColor;
in vec4 vInstTint;
#define uBaseColor (uBaseColor*vInstTint)
uniform float uMetallic,uRoughness,uEmissive,uEnvIntensity,uExposure;
uniform vec2 uClearcoat;
uniform vec3 uCameraPos,uAmbientColor,uEmissiveFactor;
uniform mat3 uHemi;
uniform sampler2D uBaseColorTexture,uMetallicRoughnessTexture,uNormalTexture,uOcclusionTexture,uEnvironmentMap,uEmissiveTexture;
uniform int uHasTexture,uHasMetallicRoughnessTexture,uHasNormalTexture,uHasOcclusionTexture,uHasEnvironmentMap,uHasEmissiveTexture;
uniform float uNormalScale,uOcclusionStrength;
/*XRD_U*//*SHD_U*//*SSAO_U*/
uniform vec2 uViewportSize;
uniform vec4 uSectionPlane,uSectionCapColor;
uniform int uToneMapping,uNumDirLights,uNumPointLights,uSectionEnabled;
uniform vec3 uDirLightDir[2],uDirLightColor[2],uPointLightPos[2],uPointLightColor[2],uPointLightSpotDir[2];
uniform vec2 uPointLightSpotCone[2];
out vec4 fragColor;
vec2 envBRDF(float r,float n){
vec4 c0=vec4(-1.0,-0.0275,-0.572,0.022),c1=vec4(1.0,0.0425,1.04,-0.04),rv=r*c0+c1;
float a=min(rv.x*rv.x,exp2(-9.28*n))*rv.x+rv.y;
return vec2(-1.04,1.04)*a+rv.zw;
}
vec3 F_SchlickRoughness(vec3 F0,float r,float n){
return F0+(max(vec3(1.0-r),F0)-F0)*pow(clamp(1.0-n,0.0,1.0),5.0);
}
vec3 getStudioRadiance(vec3 R,float r){
vec3 kd=normalize(vec3(0.0,1.0,0.35)),fd=normalize(vec3(-0.85,0.45,-0.35));
float ki=pow(max(dot(R,kd),0.0),mix(96.0,1.5,r))*mix(2.4,0.5,r);
float fi=pow(max(dot(R,fd),0.0),mix(36.0,1.2,r))*mix(1.3,0.35,r);
float ri=pow(clamp(1.0-abs(R.y),0.0,1.0),3.5)*mix(0.55,0.22,r);
return mix(vec3(0.06,0.06,0.08),vec3(0.48,0.50,0.55),R.y*0.5+0.5)+vec3(1.0,0.98,0.94)*ki+vec3(0.85,0.92,1.0)*fi+vec3(0.65,0.72,0.85)*ri;
}
vec3 perturbNormal(vec3 N,vec3 V,vec2 uv,sampler2D m,float s){
vec3 q=texture(m,uv).xyz*2.0-1.0;q.xy*=s;
vec3 p1=dFdx(vWorldPos),p2=dFdy(vWorldPos),c2=cross(p2,N),c1=cross(N,p1);
vec2 u1=dFdx(uv),u2=dFdy(uv);
vec3 T=c2*u1.x+c1*u2.x,B=c2*u1.y+c1*u2.y;
float k=inversesqrt(max(dot(T,T),dot(B,B)));
return normalize(mat3(T*k,B*k,N)*normalize(q));
}
vec2 equirectangularUV(vec3 dir){
vec3 d=normalize(dir);
return vec2(atan(d.z,d.x)*0.15915494309+0.5,0.5-asin(clamp(d.y,-1.0,1.0))*0.31830988618);
}
vec3 neutralToneMapping(vec3 c){
float x=min(c.r,min(c.g,c.b));
c-=x<0.08?x-6.25*x*x:0.04;
float p=max(c.r,max(c.g,c.b));
if(p<0.76)return c;
float n=1.0-0.0576/(p-0.52);
c*=n/p;
return mix(c,vec3(n),1.0-1.0/(0.15*(p-n)+1.0));
}
vec3 acesToneMapping(vec3 c){
c*=0.6;return clamp((c*(2.51*c+0.03))/(c*(2.43*c+0.59)+0.14),0.0,1.0);
}
vec3 agxToneMapping(vec3 c){
c=max(c,vec3(0.0));
vec3 i=mat3(0.84247906,0.04232824,0.04237565,0.0784336,0.87846864,0.0784336,0.07922375,0.07916613,0.87914297)*c;
vec3 e=clamp((log2(max(i,vec3(1e-6)))+12.47393)/16.5,0.0,1.0),x2=e*e,x4=x2*x2;
vec3 s=15.5*x4*x2-40.14*x4*e+31.96*x4-6.868*x2*e+0.4298*x2+0.1191*e-0.00232;
vec3 o=mat3(1.196879,-0.05289685,-0.05297164,-0.09802088,1.15190313,-0.09804345,-0.09902974,-0.09896118,1.15107367)*s;
return clamp(pow(max(o,vec3(0.0)),vec3(2.2)),0.0,1.0);
}
vec3 applyToneMapping(vec3 c,int m){
return m==0?neutralToneMapping(c):m==1?c/(c+vec3(1.0)):m==3?acesToneMapping(c):m==4?agxToneMapping(c):c;
}
vec3 evalLight(vec3 L,vec3 V,vec3 N,vec3 b,float e,float w){
float h=max(dot(N,normalize(L+V)),0.0);
return b*max(dot(N,L),0.0)*0.75+vec3(pow(h,e)*w+uClearcoat.x*pow(h,mix(64.0,512.0,1.0-uClearcoat.y))*0.35);
}

void main(){
if(uSectionEnabled==1&&dot(vWorldPos,uSectionPlane.xyz)>uSectionPlane.w)discard;
if(uSectionEnabled==1&&uSectionCapColor.a>0.5&&!gl_FrontFacing){float outAlpha=1.0;/*XRD_O*/fragColor=vec4(uSectionCapColor.rgb,outAlpha);return;}
vec4 base=uBaseColor;
if(uHasTexture==1)base*=texture(uBaseColorTexture,vUV);
if(base.a<0.004)discard;
vec3 em=uHasEmissiveTexture==1?uEmissiveFactor*texture(uEmissiveTexture,vUV).rgb:uEmissiveFactor;
if(length(vNormal)<1e-4&&uHasTexture==1){
vec3 unlit=base.rgb+em+vec3(uEmissive*0.35,uEmissive*0.5,uEmissive*0.7);
fragColor=vec4(unlit,base.a);
return;
}
vec3 N=length(vNormal)<1e-4?normalize(cross(dFdx(vWorldPos),dFdy(vWorldPos))):normalize(vNormal);
if(!gl_FrontFacing)N=-N;
vec3 V=normalize(uCameraPos-vWorldPos);
if(uHasNormalTexture==1){
N=perturbNormal(N,V,vUV,uNormalTexture,uNormalScale);
}

float metallic=uMetallic;
float roughness=uRoughness;
if(uHasMetallicRoughnessTexture==1){
vec4 mr=texture(uMetallicRoughnessTexture,vUV);
roughness*=mr.g;
metallic*=mr.b;
}
roughness=clamp(roughness,0.04,1.0);
metallic=clamp(metallic,0.0,1.0);

float occ=1.0;
if(uHasOcclusionTexture==1){
occ=mix(1.0,texture(uOcclusionTexture,vUV).r,uOcclusionStrength);
}
/*SSAO_A*/

float gloss=1.0-roughness;
float specExp=mix(16.0,256.0,gloss*gloss);
float specWeight=mix(0.22*gloss,1.0,metallic);
vec3 directLight=vec3(0.0);
for(int i=0;i<2;i++){
if(i>=uNumDirLights)break;
directLight+=evalLight(normalize(uDirLightDir[i]),V,N,base.rgb,specExp,specWeight)*uDirLightColor[i]/*SHD_D*/;
}
for(int i=0;i<2;i++){
if(i>=uNumPointLights)break;
vec3 toLight=uPointLightPos[i]-vWorldPos;
float dist=length(toLight);
vec3 L=toLight/max(dist,0.0001);
float spotAtt=clamp((dot(-L,uPointLightSpotDir[i])-uPointLightSpotCone[i].y)/max(uPointLightSpotCone[i].x-uPointLightSpotCone[i].y,0.0001),0.0,1.0);
spotAtt*=spotAtt;
directLight+=evalLight(L,V,N,base.rgb,specExp,specWeight)*uPointLightColor[i]*spotAtt/(1.0+0.09*dist+0.032*dist*dist)/*SHD_P*/;
}

vec3 R=reflect(-V,N);
float NoV=clamp(dot(N,V),0.001,1.0);
vec3 F0=mix(vec3(0.04),base.rgb,metallic);
vec3 F=F_SchlickRoughness(F0,roughness,NoV);
vec2 brdf=envBRDF(roughness,NoV);

vec3 specularIBL;
vec3 envDiffuse;
if(uHasEnvironmentMap==1){
specularIBL=texture(uEnvironmentMap,equirectangularUV(R)).rgb*(F*brdf.x+brdf.y);
envDiffuse=texture(uEnvironmentMap,equirectangularUV(N)).rgb;
}else{
specularIBL=getStudioRadiance(R,roughness)*(F*brdf.x+brdf.y);
envDiffuse=mix(vec3(0.10,0.10,0.12),vec3(0.52,0.54,0.58),N.y*0.5+0.5);
}

vec3 kD=(vec3(1.0)-F)*(1.0-metallic);
directLight+=kD*base.rgb*mix(uHemi[1],uHemi[0],dot(N,uHemi[2])*0.5+0.5)*occ;
vec3 diffuseIBL=kD*base.rgb*(uAmbientColor+envDiffuse*0.5)*occ;
vec3 color=directLight+(diffuseIBL+specularIBL)*uEnvIntensity+em+vec3(uEmissive*0.35,uEmissive*0.5,uEmissive*0.7);
if(uClearcoat.x>0.0){
vec3 ccF=F_SchlickRoughness(vec3(0.04),uClearcoat.y,NoV)*uClearcoat.x;
color=color*(vec3(1.0)-ccF)+getStudioRadiance(R,uClearcoat.y)*ccF*uEnvIntensity;
}
color*=uExposure;
color=applyToneMapping(color,uToneMapping);
float outAlpha=base.a;
/*XRD_O*/
fragColor=vec4(color,outAlpha);
}`;

/**
 * Evaluates the canonical PBR tone-mapping curve (`neutral`, `aces`, `agx`,
 * `reinhard`, or `none`) on a linear RGB color with optional exposure scale,
 * matching the WebGL2 shader in `FS_RENDER`.
 */
export function evaluateToneMapping(
  rgb: readonly [number, number, number],
  mode: ToneMappingMode,
  exposure = 1.0,
): [number, number, number] {
  mode = normalizeToneMapping(mode);
  const exp = Number.isFinite(exposure) ? Math.max(0, exposure) : 1;
  let [r, g, b] = [0, 1, 2].map((i) =>
    Math.max(0, (Number(rgb[i]) || 0) * exp),
  );
  const c01 = (v: number): number => Math.max(0, Math.min(1, v));
  const map3 = (fn: (v: number) => number): [number, number, number] => [
    fn(r),
    fn(g),
    fn(b),
  ];

  if (mode === 'none') return map3(c01);
  if (mode === 'reinhard') return map3((v) => v / (v + 1));
  if (mode === 'aces') {
    return map3((x) => {
      const c = x * 0.6;
      return c01((c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14));
    });
  }
  if (mode === 'agx') {
    const [sr, sg, sb] = [
      0.84247906 * r + 0.0784336 * g + 0.07922375 * b,
      0.04232824 * r + 0.87846864 * g + 0.07916613 * b,
      0.04237565 * r + 0.0784336 * g + 0.87914297 * b,
    ].map((v) => {
      const ev = c01((Math.log2(Math.max(v, 1e-6)) + 12.47393) / 16.5);
      const x2 = ev * ev;
      const x4 = x2 * x2;
      return (
        15.5 * x4 * x2 -
        40.14 * x4 * ev +
        31.96 * x4 -
        6.868 * x2 * ev +
        0.4298 * x2 +
        0.1191 * ev -
        0.00232
      );
    });
    return [
      1.196879 * sr - 0.09802088 * sg - 0.09902974 * sb,
      -0.05289685 * sr + 1.15190313 * sg - 0.09896118 * sb,
      -0.05297164 * sr - 0.09804345 * sg + 1.15107367 * sb,
    ].map((o) => c01(Math.pow(Math.max(o, 0), 2.2))) as [
      number,
      number,
      number,
    ];
  }
  const x = Math.min(r, g, b);
  const off = x < 0.08 ? x - 6.25 * x * x : 0.04;
  [r, g, b] = map3((v) => v - off);
  const p = Math.max(r, g, b);
  if (p < 0.76) return map3(c01);
  const np = 1 - 0.0576 / (p - 0.52);
  const s = np / p;
  const gt = 1 - 1 / (0.15 * (p - np) + 1);
  return map3((v) => c01(v * s + (np - v * s) * gt));
}

const VS_PICK = `#version 300 es
layout(location=0) in vec3 aPosition;
uniform mat4 uMVP,uModel;
out vec3 vWorldPos;
void main(){vWorldPos=(uModel*vec4(aPosition,1.0)).xyz;gl_Position=uMVP*vec4(aPosition,1.0);}`;

const FS_PICK = `#version 300 es
precision highp float;
in vec3 vWorldPos;
uniform vec4 uColorId,uSectionPlane;
uniform int uSectionEnabled;
out vec4 fragColor;
void main(){if(uSectionEnabled==1&&dot(vWorldPos,uSectionPlane.xyz)>uSectionPlane.w)discard;fragColor=uColorId;}`;

function getUniforms<T extends string>(
  gl: WebGL2RenderingContext,
  prog: WebGLProgram,
  names: readonly T[],
): Record<T, WebGLUniformLocation | null> {
  const res = {} as Record<T, WebGLUniformLocation | null>;
  for (const n of names) {
    res[n] = gl.getUniformLocation(prog, n);
  }
  return res;
}

const RENDER_UNIFORMS =
  'uMVP uModel uInstanced uViewProj uNormalMatrix uUvTransform uBaseColor uMetallic uRoughness uClearcoat uEmissive uCameraPos uBaseColorTexture uHasTexture uMetallicRoughnessTexture uHasMetallicRoughnessTexture uNormalTexture uHasNormalTexture uNormalScale uOcclusionTexture uHasOcclusionTexture uOcclusionStrength uEmissiveFactor uEmissiveTexture uHasEmissiveTexture uToneMapping uEnvironmentMap uHasEnvironmentMap uAmbientColor uHemi uNumDirLights uDirLightDir uDirLightColor uNumPointLights uPointLightPos uPointLightColor uPointLightSpotDir uPointLightSpotCone uEnvIntensity uExposure uViewportSize uSectionPlane uSectionCapColor uSectionEnabled'.split(
    ' ',
  );

/**
 * Returns the render fragment shader and its uniform names, with WebXR depth
 * occlusion spliced in only when `xr-depth-shader.ts` has installed it. The
 * lean `<three-live>` viewer never imports that module, so it ships no XR
 * depth GLSL or binding code.
 */
function renderShaderSpec(): {fs: string; uniforms: readonly string[]} {
  const r = getSharedRegistry();
  const x = r.xrDepthShader;
  const s = r.shadowMapShader;
  const a = r.screenSpaceAOShader;
  return {
    fs: FS_RENDER.replace('/*XRD_U*/', x?.uniformsGLSL || '')
      .replace(/\/\*XRD_O\*\//g, x?.occlusionGLSL || '')
      .replace('/*SHD_U*/', s?.uniformsGLSL || '')
      .replace('/*SHD_D*/', s?.dirGLSL || '')
      .replace('/*SHD_P*/', s?.ptGLSL || '')
      .replace('/*SSAO_U*/', a?.uniformsGLSL || '')
      .replace('/*SSAO_A*/', a?.applyGLSL || ''),
    uniforms: [
      ...RENDER_UNIFORMS,
      ...(x?.uniformNames || []),
      ...(s?.uniformNames || []),
      ...(a?.uniformNames || []),
    ],
  };
}

interface PrimitiveGpu {
  vao: WebGLVertexArrayObject;
  /** True when the VAO carries per-instance attributes (EXT_mesh_gpu_instancing). */
  instanced?: boolean;
  /** Dynamic particle translations at attribute 3, independent of mesh TRS. */
  instanceCount?: number;
  indexCount: number;
  indexType: number;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  positions: Float32Array;
  normals?: Float32Array | null;
  uvs?: Float32Array | null;
  colors?: Float32Array | null;
  indices: Uint16Array | Uint32Array | null;
  texture: WebGLTexture | null;
  metallicRoughnessTexture: WebGLTexture | null;
  normalTexture: WebGLTexture | null;
  occlusionTexture: WebGLTexture | null;
  emissiveTexture: WebGLTexture | null;
  emissiveFactor: [number, number, number];
  normalScale: number;
  occlusionStrength: number;
  buffers: WebGLBuffer[];
  materialIndex?: number;
  defaultMaterialIndex?: number;
  variantMappings?: Array<{material: number; variants: number[]}>;
  pluginData?: Record<string, any>;
  customProgram?: WebGLProgram | null;
  customUniforms?: Record<string, WebGLUniformLocation | null> | null;
  /** Source glTF primitive, used to re-resolve shaders when the material changes. */
  primitiveDef?: any;
  /** Programs resolved per material index (KHR_materials_variants switching). */
  programCache?: Map<number, ResolvedProgram>;
  isTransmissive?: boolean;
  alphaMode?: string;
  doubleSided?: boolean;
}

interface MeshGpu {
  name: string;
  nodeIndex: number;
  transform: Float32Array;
  normalMatrix: Float32Array;
  primitives: PrimitiveGpu[];
  extras?: Record<string, any>;
  instanceMatrices?: Float32Array;
  instanceColors?: Float32Array;
  visible?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  boundsIgnore?: boolean;
}

/** Cached `cutaway` trait data: local outward normal, local AABB center, and shadow retention. */
interface CutawayCache {
  readonly n: [number, number, number];
  readonly c: [number, number, number];
  readonly castShadow: boolean;
}

/**
 * Resolves a mesh's `userData.xr.cutaway` (`[nx, ny, nz]` or
 * `{normal, castShadow?}`) into a unit local normal, local AABB center, and
 * shadow-casting flag, or `null`. Mirrors `parseCutaway()` in
 * `xr-trait-schema.ts` without importing it into the viewer bundle.
 */
function resolveCutaway(mesh: MeshGpu): CutawayCache | null {
  // tslint:disable-next-line:no-any Raw glTF extras / authoring userData.
  const raw = mesh.extras?.xr?.cutaway ?? (mesh as any).userData?.xr?.cutaway;
  if (!raw || raw.enabled === false) return null;
  const v = Array.isArray(raw) ? raw : raw.normal;
  if (!Array.isArray(v) || v.length < 3) return null;
  const nx = Number(v[0]);
  const ny = Number(v[1]);
  const nz = Number(v[2]);
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len < 1e-8) return null;
  const castShadow = Array.isArray(raw) ? true : raw.castShadow !== false;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const prim of mesh.primitives) {
    const p = prim.positions;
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
      ? [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
      : [0, 0, 0];
  return {n: [nx / len, ny / len, nz / len], c, castShadow};
}

/** Cached `resolveCutaway()` result (computed once per mesh). */
function resolveCutawayCached(mesh: MeshGpu): CutawayCache | null {
  const m = mesh as MeshGpu & {_cutaway?: CutawayCache | null};
  if (m._cutaway === undefined) m._cutaway = resolveCutaway(mesh);
  return m._cutaway;
}

/**
 * True when `mesh` carries a `cutaway` trait and the eye is on the side its
 * world-space outward normal points to (`model` is the mesh's world matrix).
 */
export function isMeshCutAway(
  mesh: MeshGpu,
  model: ArrayLike<number>,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
): boolean {
  const cut = resolveCutawayCached(mesh);
  if (!cut) return false;
  const [nx, ny, nz] = cut.n;
  const [cx, cy, cz] = cut.c;
  const wx = model[0] * nx + model[4] * ny + model[8] * nz;
  const wy = model[1] * nx + model[5] * ny + model[9] * nz;
  const wz = model[2] * nx + model[6] * ny + model[10] * nz;
  const px = model[0] * cx + model[4] * cy + model[8] * cz + model[12];
  const py = model[1] * cx + model[5] * cy + model[9] * cz + model[13];
  const pz = model[2] * cx + model[6] * cy + model[10] * cz + model[14];
  return wx * (eyeX - px) + wy * (eyeY - py) + wz * (eyeZ - pz) > 0;
}

/**
 * True when `mesh` is cut away AND configured `cutaway.castShadow = false` so
 * shadow passes should omit it while cut away.
 */
export function doesCutawaySuppressShadow(
  mesh: MeshGpu,
  model: ArrayLike<number>,
  eyeX: number,
  eyeY: number,
  eyeZ: number,
): boolean {
  const cut = resolveCutawayCached(mesh);
  if (!cut || cut.castShadow) return false;
  return isMeshCutAway(mesh, model, eyeX, eyeY, eyeZ);
}

/**
 * Validates and normalizes a glTF `images[].uri` value before assigning it to
 * `HTMLImageElement.src` (audit finding WEB-09 / P1-1).
 *
 * Allows `https://`, `blob:`, safe raster `data:image/(png|jpeg|jpg|webp|ktx2|avif)`
 * URIs (rejecting `data:image/svg+xml` and `data:text/html`), and relative paths
 * without `..` traversal or protocol-relative `//` prefixes.
 */
export function sanitizeTextureUri(uri: string): string | null {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:')) {
    if (/^data:image\/(png|jpeg|jpg|webp|ktx2|avif)(;|,)/i.test(trimmed)) {
      return trimmed;
    }
    return null;
  }
  if (lower.startsWith('https://') || lower.startsWith('blob:')) {
    return trimmed;
  }
  if (lower.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }
  if (/(^|[\\/])\.\.([\\/]|$)/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function bindBufferAttribute(
  gl: WebGL2RenderingContext,
  gltf: any,
  bin: ArrayBuffer,
  accIdx: number | undefined,
  loc: number,
  size: number,
  buffers: WebGLBuffer[],
  uvTransform?: TextureTransformLike | null,
): Float32Array | null {
  if (accIdx === undefined || !gltf.accessors?.[accIdx]) return null;
  // Dequantizes KHR_mesh_quantization / normalized integer attributes and
  // honors byteStride, so CPU-side copies (bounds, picking) stay in floats.
  let data = readAccessorAsFloat32(gltf, bin, gltf.accessors[accIdx], size);
  if (!data) return null;
  if (uvTransform) {
    data = data.slice();
    applyTextureTransform(data, uvTransform);
  }
  const vbo = gl.createBuffer()!;
  buffers.push(vbo);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  return data;
}

/** Clamps an exposure value to a finite, non-negative number (default 1). */
function sanitizeExposure(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, n) : 1.0;
}

/** Clamps a finite positive number to `[lo, hi]`, returning `fb` otherwise (defaults to max-dpr `[0.25, 4]`, fallback `2`). */
function clampPos(v: unknown, lo = 0.25, hi = 4, fb = 2): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(lo, Math.min(hi, n)) : fb;
}

interface ResolvedProgram {
  program: WebGLProgram | null;
  uniforms: Record<string, WebGLUniformLocation | null> | null;
}

/**
 * Runs every plugin's `onResolveShader` for a glTF primitive and material and
 * compiles the resulting custom program (null when no plugin customizes it).
 */
function resolvePrimitiveProgram(
  gl: WebGL2RenderingContext,
  // tslint:disable-next-line:no-any glTF primitive / material JSON.
  primDef: any,
  // tslint:disable-next-line:no-any
  mat: any,
): ResolvedProgram {
  const spec = renderShaderSpec();
  let vsSource = VS_RENDER;
  let fsSource = spec.fs;
  let hasCustomShader = false;
  for (const plugin of registeredPlugins) {
    if (plugin.onResolveShader) {
      const shaders = plugin.onResolveShader(primDef, mat, vsSource, fsSource);
      if (shaders) {
        vsSource = shaders.vs;
        fsSource = shaders.fs;
        hasCustomShader = true;
      }
    }
  }
  const program = hasCustomShader
    ? createProgram(gl, vsSource, fsSource)
    : null;
  return {
    program,
    uniforms: program ? getUniforms(gl, program, spec.uniforms) : null,
  };
}

/**
 * Uploads `EXT_mesh_gpu_instancing` matrices and colors as per-instance vertex
 * attributes (locations 8-11 = model matrix columns, 12 = color, divisor 1) on
 * the currently bound VAO, so the mesh draws with one `drawElementsInstanced`.
 * Returns false when the context cannot draw instanced geometry.
 */
function bindInstanceAttributes(
  gl: WebGL2RenderingContext,
  mesh: {instanceMatrices?: Float32Array; instanceColors?: Float32Array},
  buffers: WebGLBuffer[],
): boolean {
  const mats = mesh.instanceMatrices;
  if (
    !mats ||
    mats.length < 16 ||
    typeof gl.vertexAttribDivisor !== 'function' ||
    typeof gl.drawElementsInstanced !== 'function'
  ) {
    return false;
  }
  const n = mats.length >> 4;
  const cols = mesh.instanceColors;
  const data = new Float32Array(n * 20);
  for (let i = 0; i < n; i++) {
    data.set(mats.subarray(i * 16, i * 16 + 16), i * 20);
    data[i * 20 + 16] = cols ? cols[i * 3] : 1;
    data[i * 20 + 17] = cols ? cols[i * 3 + 1] : 1;
    data[i * 20 + 18] = cols ? cols[i * 3 + 2] : 1;
    data[i * 20 + 19] = 1;
  }
  const vbo = gl.createBuffer()!;
  buffers.push(vbo);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  for (let c = 0; c < 5; c++) {
    gl.enableVertexAttribArray(8 + c);
    gl.vertexAttribPointer(8 + c, 4, gl.FLOAT, false, 80, c * 16);
    gl.vertexAttribDivisor(8 + c, 1);
  }
  return true;
}

/**
 * Returns the `KHR_texture_transform` of the primitive's material (base color
 * first, then the other PBR textures). gltfpack uses it to dequantize
 * normalized TEXCOORD_0 attributes, and `sceneToGLB` emits it for
 * `Texture.repeat` / `offset` / `rotation` / `center`, so it is baked into the
 * uploaded UVs.
 */
function primitiveTextureTransform(
  gltf: any,
  prim: any,
): TextureTransformLike | null {
  return materialTextureTransform(gltf.materials?.[prim?.material]);
}

/**
 * Size ceilings applied by the host renderer before uploading a GLB to the GPU.
 *
 * Only models produced by the untrusted script sandbox are held to finite
 * ceilings; embedder-supplied `src` models are trusted to the same degree as
 * any other asset the page chooses to load, and real-world CAD or scanned
 * models routinely exceed the sandbox budget.
 */
export interface HostSceneLimits {
  readonly maxMeshes: number;
  readonly maxTextures: number;
  readonly maxVertices: number;
  readonly maxIndices: number;
}

/** Ceilings for GLBs returned by the script sandbox. */
export const SANDBOX_HOST_SCENE_LIMITS: HostSceneLimits = Object.freeze({
  maxMeshes: 1000,
  maxTextures: 64,
  maxVertices: 1_000_000,
  maxIndices: 3_000_000,
});

const UNBOUNDED_HOST_SCENE_LIMITS: HostSceneLimits = Object.freeze({
  maxMeshes: Infinity,
  maxTextures: Infinity,
  maxVertices: Infinity,
  maxIndices: Infinity,
});

/** GL objects created so far by `buildGpuScene`, released if it throws. */
interface GpuBuildTrack {
  meshes: MeshGpu[];
  mesh: MeshGpu | null;
  gpuTextures: Array<WebGLTexture | null>;
  vao: WebGLVertexArrayObject | null;
  buffers: WebGLBuffer[];
}

const DEFAULT_BASE_COLOR: [number, number, number, number] = [1, 1, 1, 1];
const ZERO_EMISSIVE: [number, number, number] = [0, 0, 0];

function drawPrim(
  gl: WebGL2RenderingContext,
  prim: PrimitiveGpu,
  m?: ArrayLike<number>,
  keepBackfaces = false,
): void {
  const cull = prim.doubleSided === false && !keepBackfaces;
  if (cull) {
    gl.enable?.(gl.CULL_FACE);
    gl.cullFace?.(gl.BACK);
  }
  if ((cull || keepBackfaces) && m) {
    gl.frontFace?.(
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
        m[4] * (m[1] * m[10] - m[2] * m[9]) +
        m[8] * (m[1] * m[6] - m[2] * m[5]) <
        0
        ? gl.CW
        : gl.CCW,
    );
  }
  if (prim.indices) {
    gl.drawElements(gl.TRIANGLES, prim.indexCount, prim.indexType, 0);
  } else {
    gl.drawArrays(gl.TRIANGLES, 0, prim.indexCount);
  }
  if (cull || keepBackfaces) {
    gl.frontFace?.(gl.CCW);
    if (cull) gl.disable?.(gl.CULL_FACE);
  }
}

function extractMaterialProps(
  // tslint:disable-next-line:no-any glTF material JSON.
  mat: any,
  gpuTextures: Array<WebGLTexture | null>,
): Pick<
  PrimitiveGpu,
  | 'baseColor'
  | 'metallic'
  | 'roughness'
  | 'clearcoat'
  | 'clearcoatRoughness'
  | 'texture'
  | 'metallicRoughnessTexture'
  | 'normalTexture'
  | 'normalScale'
  | 'occlusionTexture'
  | 'occlusionStrength'
  | 'emissiveTexture'
  | 'emissiveFactor'
  | 'isTransmissive'
  | 'alphaMode'
  | 'doubleSided'
> {
  const pbr = mat?.pbrMetallicRoughness;
  const bcf = pbr?.baseColorFactor;
  const ef = mat?.emissiveFactor;
  const ccExt = mat?.extensions?.KHR_materials_clearcoat;
  const tex = (info: {index: number} | undefined) =>
    info !== undefined && gpuTextures[info.index]
      ? gpuTextures[info.index]
      : null;
  return {
    baseColor: bcf
      ? [bcf[0], bcf[1], bcf[2], bcf[3] ?? 1.0]
      : [0.8, 0.8, 0.8, 1.0],
    metallic: pbr?.metallicFactor ?? 0.1,
    roughness: pbr?.roughnessFactor ?? 0.5,
    clearcoat: ccExt ? (ccExt.clearcoatFactor ?? 1.0) : 0.0,
    clearcoatRoughness: Math.max(0.04, ccExt?.clearcoatRoughnessFactor ?? 0.04),
    texture: tex(pbr?.baseColorTexture),
    metallicRoughnessTexture: tex(pbr?.metallicRoughnessTexture),
    normalTexture: tex(mat?.normalTexture),
    normalScale: mat?.normalTexture?.scale ?? 1.0,
    occlusionTexture: tex(mat?.occlusionTexture),
    occlusionStrength: mat?.occlusionTexture?.strength ?? 1.0,
    emissiveTexture: tex(mat?.emissiveTexture),
    emissiveFactor:
      Array.isArray(ef) && ef.length >= 3 ? [ef[0], ef[1], ef[2]] : [0, 0, 0],
    isTransmissive:
      (mat?.extensions?.KHR_materials_transmission?.transmissionFactor ?? 0) >
      0,
    alphaMode: typeof mat?.alphaMode === 'string' ? mat.alphaMode : undefined,
    doubleSided: mat?.doubleSided !== false,
  };
}

/**
 * Deletes the VAOs, buffers, textures and custom programs owned by `list`
 * (plus `extraTextures`), deleting each texture once.
 */
function deleteMeshListGl(
  gl: WebGL2RenderingContext,
  list: MeshGpu[],
  extraTextures?: Array<WebGLTexture | null>,
): void {
  const deletedTextures = new Set<WebGLTexture>();
  const deleteTex = (tex: WebGLTexture | null | undefined) => {
    if (tex && !deletedTextures.has(tex)) {
      deletedTextures.add(tex);
      (tex as {__disposed?: boolean}).__disposed = true;
      gl.deleteTexture(tex);
    }
  };
  for (const mesh of list) {
    for (const prim of mesh.primitives) {
      if (prim.vao) {
        gl.deleteVertexArray(prim.vao);
      }
      if (prim.buffers) {
        for (const buf of prim.buffers) {
          gl.deleteBuffer(buf);
        }
      }
      for (const t of [
        prim.texture,
        prim.metallicRoughnessTexture,
        prim.normalTexture,
        prim.occlusionTexture,
        prim.emissiveTexture,
      ]) {
        deleteTex(t);
      }
      const programs = new Set<WebGLProgram>();
      if (prim.customProgram) programs.add(prim.customProgram);
      for (const entry of prim.programCache?.values() ?? []) {
        if (entry.program) programs.add(entry.program);
      }
      for (const p of programs) gl.deleteProgram(p);
    }
  }
  if (extraTextures) {
    for (const tex of extraTextures) {
      deleteTex(tex);
    }
  }
}

function buildGpuScene(
  gl: WebGL2RenderingContext,
  data: GLBData,
  limits: HostSceneLimits = UNBOUNDED_HOST_SCENE_LIMITS,
  onTextureLoad?: () => void,
  host?: unknown,
): ReturnType<typeof buildGpuSceneUnchecked> {
  const track: GpuBuildTrack = {
    meshes: [],
    mesh: null,
    gpuTextures: [],
    vao: null,
    buffers: [],
  };
  try {
    return buildGpuSceneUnchecked(gl, data, limits, onTextureLoad, track, host);
  } catch (e) {
    // Release everything created before the failure (textures, finished
    // meshes, and the in-progress mesh / primitive) so a bad GLB can't leak.
    const list =
      track.mesh && !track.meshes.includes(track.mesh)
        ? [...track.meshes, track.mesh]
        : track.meshes;
    deleteMeshListGl(gl, list, track.gpuTextures);
    if (track.vao) gl.deleteVertexArray(track.vao);
    for (const buf of track.buffers) gl.deleteBuffer(buf);
    throw e;
  }
}

function buildGpuSceneUnchecked(
  gl: WebGL2RenderingContext,
  data: GLBData,
  limits: HostSceneLimits,
  onTextureLoad: (() => void) | undefined,
  track: GpuBuildTrack,
  host?: unknown,
): {
  meshes: MeshGpu[];
  bounds: {
    center: [number, number, number];
    radius: number;
    min: [number, number, number];
    max: [number, number, number];
  };
  lights: LightGpu[];
  animations: AnimationClip[];
  worldMatrices: Float32Array[];
  gpuTextures: Array<WebGLTexture | null>;
  availableVariants: string[];
  /** Settles once every embedded/URI texture has decoded and uploaded (or failed). */
  texturesReady: Promise<void>;
} {
  if (!data || !data.gltf) {
    throw new Error(
      'Invalid GLBData passed to buildGpuScene: missing gltf object.',
    );
  }
  const {gltf} = data;
  const meshoptDec = getDecoder('meshopt');
  if (meshoptDec?.decodeBufferViews) {
    meshoptDec.decodeBufferViews(gltf, data);
  }
  const bin = data.bin;
  const meshes: MeshGpu[] = [];
  track.meshes = meshes;

  const availableVariants: string[] = [];
  const rootVarExt = gltf.extensions?.KHR_materials_variants;
  if (rootVarExt && Array.isArray(rootVarExt.variants)) {
    // Keep variant indices aligned with mappings: unnamed variants get a
    // `Variant_<i>` placeholder (matching `extractMaterialVariants`).
    rootVarExt.variants.forEach((v: {name?: unknown} | null, i: number) => {
      availableVariants.push(
        typeof v?.name === 'string' && v.name ? v.name : `Variant_${i}`,
      );
    });
  }

  // 1. Resolve node world transforms from glTF hierarchy
  const nodeWorldMatrices = resolveNodeWorldMatrices(gltf);

  // Find all nodes that instantiate a mesh
  const nodesWithMeshes: Array<{
    node: any;
    nodeIdx: number;
    meshIdx: number;
  }> = [];
  if (Array.isArray(gltf.nodes)) {
    for (let nIdx = 0; nIdx < gltf.nodes.length; nIdx++) {
      const node = gltf.nodes[nIdx];
      if (node.mesh !== undefined && gltf.meshes && gltf.meshes[node.mesh]) {
        nodesWithMeshes.push({node, nodeIdx: nIdx, meshIdx: node.mesh});
      }
    }
  }

  const itemsToBuild =
    nodesWithMeshes.length > 0
      ? nodesWithMeshes
      : (gltf.meshes || []).map((m: any, mIdx: number) => ({
          node: m,
          nodeIdx: -1,
          meshIdx: mIdx,
        }));

  // 2. Extract lights from data.lights, gltf.asset.extras.lights, or glTF KHR_lights_punctual
  const lights: LightGpu[] = [];
  const rawExtrasLights =
    Array.isArray(data.lights) && data.lights.length > 0
      ? data.lights
      : Array.isArray(gltf.asset?.extras?.lights) &&
          gltf.asset.extras.lights.length > 0
        ? gltf.asset.extras.lights
        : null;
  if (rawExtrasLights) {
    for (const rl of rawExtrasLights) {
      lights.push({
        ...rl,
        type: rl.type || rl.light_type || 'point',
        groundColor: rl.groundColor ?? rl.ground_color,
        innerConeAngle: rl.innerConeAngle ?? rl.inner_cone_angle,
        outerConeAngle: rl.outerConeAngle ?? rl.outer_cone_angle,
      });
    }
  } else if (gltf.extensions?.KHR_lights_punctual?.lights) {
    lights.push(...extractKhrLights(gltf, nodeWorldMatrices));
  }

  // Default illumination if no lights specified. These are viewer studio
  // lights (not part of the model), so they stay fixed while the turntable
  // turns the model, like a product on a turntable in a photo studio.
  if (lights.length === 0) {
    lights.push({
      type: 'ambient',
      color: [1, 1, 1],
      intensity: 0.35,
      worldSpace: true,
    });
    lights.push({
      type: 'directional',
      color: [1, 1, 1],
      intensity: 0.85,
      direction: [0.5, 1.0, 0.8],
      worldSpace: true,
    });
  }

  if (itemsToBuild.length > limits.maxMeshes) {
    throw new Error(
      `SecurityError: GLB scene exceeds host mesh limit (${limits.maxMeshes}). Found: ${itemsToBuild.length}`,
    );
  }

  // Load Textures from glTF
  const gpuTextures: (WebGLTexture | null)[] = [];
  const pendingTextures: Array<Promise<void>> = [];
  track.gpuTextures = gpuTextures;
  if (gltf.textures && gltf.images) {
    if (gltf.textures.length > limits.maxTextures) {
      throw new Error(
        `SecurityError: GLB scene exceeds host texture limit (${limits.maxTextures}). Found: ${gltf.textures.length}`,
      );
    }
    const anisoExt =
      typeof gl.getExtension === 'function'
        ? gl.getExtension('EXT_texture_filter_anisotropic') ||
          gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic')
        : null;
    const maxAniso =
      anisoExt && typeof gl.getParameter === 'function'
        ? Number(
            gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1,
          )
        : 1;
    const clampWrap = (w: unknown): number =>
      w === 33071 || w === 33648 || w === 10497 ? w : gl.REPEAT || 10497;
    const clampMinFilter = (f: unknown): number =>
      f === 9728 ||
      f === 9729 ||
      f === 9984 ||
      f === 9985 ||
      f === 9986 ||
      f === 9987
        ? f
        : gl.LINEAR_MIPMAP_LINEAR || 9987;

    for (let tIdx = 0; tIdx < gltf.textures.length; tIdx++) {
      const texDef = gltf.textures[tIdx];
      const imgDef = gltf.images[texDef.source];
      if (imgDef) {
        const samplerDef =
          texDef.sampler !== undefined
            ? gltf.samplers?.[texDef.sampler]
            : undefined;
        const wrapS = clampWrap(samplerDef?.wrapS);
        const wrapT = clampWrap(samplerDef?.wrapT);
        const magFilter =
          samplerDef?.magFilter === 9728
            ? gl.NEAREST || 9728
            : gl.LINEAR || 9729;
        const minFilter = clampMinFilter(samplerDef?.minFilter);
        const placeholderMin =
          minFilter === 9728 ? gl.NEAREST || 9728 : gl.LINEAR || 9729;

        const tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        // Default 1x1 white texture while loading (non-mipmapped until uploadTex).
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array([255, 255, 255, 255]),
        );
        for (const [p, v] of [
          [gl.TEXTURE_WRAP_S, wrapS],
          [gl.TEXTURE_WRAP_T, wrapT],
          [gl.TEXTURE_MIN_FILTER, placeholderMin],
          [gl.TEXTURE_MAG_FILTER, magFilter],
        ]) {
          gl.texParameteri(gl.TEXTURE_2D, p, v);
        }

        const uploadTex = (source: TexImageSource) => {
          if ((tex as {__disposed?: boolean}).__disposed) return;
          (tex as {__gpuImageSource?: TexImageSource}).__gpuImageSource =
            source;
          if (gl.TEXTURE0 !== undefined) gl.activeTexture?.(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            source,
          );
          const usesMipmaps = minFilter >= 9984;
          if (usesMipmaps) {
            gl.generateMipmap(gl.TEXTURE_2D);
          }
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
          if (
            usesMipmaps &&
            anisoExt &&
            maxAniso > 1 &&
            (wrapS !== 33071 || wrapT !== 33071)
          ) {
            const targetAniso = Math.min(8, maxAniso);
            if (typeof gl.texParameterf === 'function') {
              gl.texParameterf(
                gl.TEXTURE_2D,
                anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,
                targetAniso,
              );
            } else {
              gl.texParameteri(
                gl.TEXTURE_2D,
                anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,
                Math.floor(targetAniso),
              );
            }
          }
          onTextureLoad?.();
        };

        if (imgDef.bufferView !== undefined) {
          const bv = gltf.bufferViews[imgDef.bufferView];
          const offset = bv.byteOffset || 0;
          const blob = new Blob([bin.slice(offset, offset + bv.byteLength)], {
            type: imgDef.mimeType || 'image/png',
          });
          if (typeof createImageBitmap === 'function') {
            pendingTextures.push(
              createImageBitmap(blob)
                .then(uploadTex)
                .catch(() => {}),
            );
          }
        } else if (imgDef.uri) {
          const safeUri = sanitizeTextureUri(imgDef.uri);
          if (!safeUri) {
            console.warn(
              '[Three-Live Security] Blocked unsafe glTF image URI:',
              imgDef.uri,
            );
          } else if (
            checkPluginCapability(host, 'remote_content', 'gltfImageUri', {
              url: safeUri,
            })
          ) {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.referrerPolicy = 'no-referrer';
            pendingTextures.push(
              new Promise<void>((resolve) => {
                img.onload = () => {
                  uploadTex(img);
                  resolve();
                };
                img.onerror = () => resolve();
              }),
            );
            img.src = safeUri;
          }
        }
        gpuTextures.push(tex);
      } else {
        gpuTextures.push(null);
      }
    }
  }

  let min: [number, number, number] = [Infinity, Infinity, Infinity];
  let max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const allMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const allMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let totalHostVertices = 0;
  let totalHostIndices = 0;

  const nodeParent = new Int32Array(
    Array.isArray(gltf.nodes) ? gltf.nodes.length : 0,
  ).fill(-1);
  if (Array.isArray(gltf.nodes)) {
    for (let p = 0; p < gltf.nodes.length; p++) {
      const kids = gltf.nodes[p]?.children;
      if (Array.isArray(kids)) {
        for (const c of kids) {
          if (typeof c === 'number' && c >= 0 && c < nodeParent.length) {
            nodeParent[c] = p;
          }
        }
      }
    }
  }
  const hasAncestorBoundsIgnore = (startIdx: number): boolean => {
    let cur = startIdx >= 0 && startIdx < nodeParent.length ? nodeParent[startIdx] : -1;
    let depth = 0;
    while (cur >= 0 && depth++ < 64) {
      const pEx = gltf.nodes[cur]?.extras;
      if (pEx?.boundsIgnore === true || pEx?.xr?.boundsIgnore === true) {
        return true;
      }
      cur = nodeParent[cur];
    }
    return false;
  };

  for (let i = 0; i < itemsToBuild.length; i++) {
    const item = itemsToBuild[i];
    const m = gltf.meshes[item.meshIdx];
    const trans =
      item.nodeIdx >= 0 ? nodeWorldMatrices[item.nodeIdx] : mat4Create();
    const normMat = new Float32Array(9);
    mat3NormalFromMat4(normMat, trans);
    const sh = item.node?.extras?.shadow;
    const ex = item.node?.extras || m.extras;
    const colliderRaw = ex?.xr?.collider ?? ex?.collider;
    const isColliderOnly =
      typeof colliderRaw === 'string' &&
      /^(only|proxy|invisible)$/i.test(colliderRaw.trim());
    const boundsIgnore = Boolean(
      isColliderOnly ||
        ex?.boundsIgnore === true ||
        ex?.xr?.boundsIgnore === true ||
        hasAncestorBoundsIgnore(item.nodeIdx),
    );
    const meshGpu: MeshGpu = {
      name: item.node.name || m.name || `Mesh_${item.meshIdx}`,
      nodeIndex: item.nodeIdx,
      transform: trans,
      normalMatrix: normMat,
      primitives: [],
      extras: ex,
      ...(item.node?.visible === false ||
      item.node?.extensions?.KHR_node_visibility?.visible === false ||
      isColliderOnly
        ? {visible: false}
        : {}),
      ...(typeof sh?.cast === 'boolean' ? {castShadow: sh.cast} : {}),
      ...(typeof sh?.receive === 'boolean' ? {receiveShadow: sh.receive} : {}),
      ...(boundsIgnore ? {boundsIgnore: true} : {}),
    };
    track.mesh = meshGpu;

    const instExt = item.node?.extensions?.EXT_mesh_gpu_instancing;
    if (
      instExt &&
      instExt.attributes &&
      typeof instExt.attributes === 'object'
    ) {
      const attrs = instExt.attributes;
      const tAcc =
        attrs.TRANSLATION !== undefined
          ? gltf.accessors?.[attrs.TRANSLATION]
          : null;
      const rAcc =
        attrs.ROTATION !== undefined ? gltf.accessors?.[attrs.ROTATION] : null;
      const sAcc =
        attrs.SCALE !== undefined ? gltf.accessors?.[attrs.SCALE] : null;
      const cAcc =
        attrs._COLOR_0 !== undefined ? gltf.accessors?.[attrs._COLOR_0] : null;
      const rawInstCount = Number(
        tAcc?.count ?? rAcc?.count ?? sAcc?.count ?? 0,
      );
      if (
        !Number.isFinite(rawInstCount) ||
        rawInstCount < 0 ||
        rawInstCount > 10000
      ) {
        throw new Error(
          `SecurityError: EXT_mesh_gpu_instancing exceeds maximum instance limit (10000). Found: ${rawInstCount}`,
        );
      }
      if (rawInstCount > 0) {
        // Reads `rawInstCount` elements honoring componentType, normalized and
        // byteStride. Returns null (attribute skipped, with a warning) when the
        // accessor is short, out of bounds, or yields non-finite values.
        const readAccFloats = (
          acc:
            | {
                bufferView?: number;
                byteOffset?: number;
                componentType?: number;
                normalized?: boolean;
                count?: number;
                type?: string;
              }
            | null
            | undefined,
          comps: number,
        ): Float32Array | null => {
          if (
            !acc ||
            acc.bufferView === undefined ||
            !gltf.bufferViews?.[acc.bufferView]
          ) {
            return null;
          }
          const ct = acc.componentType ?? 5126;
          const skip = (why: string): null => {
            console.warn(
              `[three-live] EXT_mesh_gpu_instancing: skipping accessor (${why})`,
            );
            return null;
          };
          if (
            ct !== 5120 &&
            ct !== 5121 &&
            ct !== 5122 &&
            ct !== 5123 &&
            ct !== 5126
          ) {
            return skip(`componentType ${ct}`);
          }
          if (!(Number(acc.count) >= rawInstCount)) {
            return skip(`count ${acc.count} < ${rawInstCount}`);
          }
          let out: Float32Array | null = null;
          try {
            out = readAccessorAsFloat32(
              gltf,
              bin,
              {...acc, count: rawInstCount},
              comps,
            );
          } catch {
            return skip('out of bounds');
          }
          if (!out || !out.every(Number.isFinite)) {
            return skip('non-finite value');
          }
          return out;
        };
        const tData = readAccFloats(tAcc, 3);
        const rData = readAccFloats(rAcc, 4);
        const sData = readAccFloats(sAcc, 3);
        const cComps = cAcc?.type === 'VEC4' ? 4 : 3;
        const cData = readAccFloats(cAcc, cComps);
        const instMatrices = new Float32Array(rawInstCount * 16);
        const tmpMat = mat4Create();
        for (let inst = 0; inst < rawInstCount; inst++) {
          const i3 = inst * 3;
          const i4 = inst * 4;
          mat4FromRotationTranslationScale(
            tmpMat,
            rData
              ? [rData[i4], rData[i4 + 1], rData[i4 + 2], rData[i4 + 3]]
              : [0, 0, 0, 1],
            tData ? [tData[i3], tData[i3 + 1], tData[i3 + 2]] : [0, 0, 0],
            sData ? [sData[i3], sData[i3 + 1], sData[i3 + 2]] : [1, 1, 1],
          );
          instMatrices.set(tmpMat, inst * 16);
        }
        meshGpu.instanceMatrices = instMatrices;
        if (cData) {
          const instColors = new Float32Array(rawInstCount * 3);
          for (let inst = 0; inst < rawInstCount; inst++) {
            instColors[inst * 3] = cData[inst * cComps];
            instColors[inst * 3 + 1] = cData[inst * cComps + 1];
            instColors[inst * 3 + 2] = cData[inst * cComps + 2];
          }
          meshGpu.instanceColors = instColors;
        }
      }
    }

    for (const prim of m.primitives || []) {
      if (prim.extensions?.KHR_draco_mesh_compression) {
        const decoder = getDecoder('draco');
        if (decoder) {
          decoder.decodePrimitive(gltf, prim, bin);
        }
      }
      const buffers: WebGLBuffer[] = [];
      const vao = gl.createVertexArray()!;
      track.vao = vao;
      track.buffers = buffers;
      gl.bindVertexArray(vao);
      const instancedVao = bindInstanceAttributes(gl, meshGpu, buffers);

      // 1. POSITION (required)
      const posAcc = gltf.accessors[prim.attributes.POSITION];
      const primVertCount = Number(posAcc?.count ?? 0);
      if (
        !Number.isFinite(primVertCount) ||
        primVertCount < 0 ||
        totalHostVertices + primVertCount > limits.maxVertices
      ) {
        throw new Error(
          `SecurityError: GLB scene exceeds host vertex limit (${limits.maxVertices}).`,
        );
      }
      totalHostVertices += primVertCount;
      const posData = bindBufferAttribute(
        gl,
        gltf,
        bin,
        prim.attributes.POSITION,
        0,
        3,
        buffers,
      )!;

      // 2. NORMAL, TEXCOORD_0 & COLOR_0 (optional)
      const normData = bindBufferAttribute(
        gl,
        gltf,
        bin,
        prim.attributes.NORMAL,
        1,
        3,
        buffers,
      );
      const uvData = bindBufferAttribute(
        gl,
        gltf,
        bin,
        prim.attributes.TEXCOORD_0,
        2,
        2,
        buffers,
        primitiveTextureTransform(gltf, prim),
      );
      const colAccIdx = prim.attributes.COLOR_0;
      const colComps =
        colAccIdx !== undefined && gltf.accessors?.[colAccIdx]?.type === 'VEC4'
          ? 4
          : 3;
      const colorData = bindBufferAttribute(
        gl,
        gltf,
        bin,
        colAccIdx,
        6,
        colComps,
        buffers,
      );

      // 3. INDICES
      let indexCount = 0;
      let indexType = gl.UNSIGNED_SHORT;
      let idxDataRaw: Uint16Array | Uint32Array | null = null;
      if (prim.indices !== undefined) {
        const idxAcc = gltf.accessors[prim.indices];
        const idxBv = gltf.bufferViews[idxAcc.bufferView];
        const idxOffset = (idxBv.byteOffset || 0) + (idxAcc.byteOffset || 0);
        indexCount = Number(idxAcc.count ?? 0);
        if (
          !Number.isFinite(indexCount) ||
          indexCount < 0 ||
          totalHostIndices + indexCount > limits.maxIndices
        ) {
          throw new Error(
            `SecurityError: GLB scene exceeds host index limit (${limits.maxIndices}).`,
          );
        }
        totalHostIndices += indexCount;
        indexType =
          idxAcc.componentType === 5125
            ? gl.UNSIGNED_INT || 5125
            : gl.UNSIGNED_SHORT || 5123;

        const ibo = gl.createBuffer()!;
        buffers.push(ibo);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        if (idxAcc.componentType === 5125) {
          idxDataRaw = new Uint32Array(bin, idxOffset, idxAcc.count);
        } else if (idxAcc.componentType === 5121) {
          // UNSIGNED_BYTE indices (valid glTF) are widened to 16-bit.
          idxDataRaw = Uint16Array.from(
            new Uint8Array(bin, idxOffset, idxAcc.count),
          );
        } else {
          idxDataRaw =
            idxOffset % 2 === 0
              ? new Uint16Array(bin, idxOffset, idxAcc.count)
              : new Uint16Array(
                  bin.slice(idxOffset, idxOffset + idxAcc.count * 2),
                );
        }
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxDataRaw, gl.STATIC_DRAW);
      } else {
        indexCount = posAcc.count;
      }

      const pluginData: Record<string, any> = {};
      for (const plugin of registeredPlugins) {
        if (plugin.onBuildPrimitiveVAO) {
          const res = plugin.onBuildPrimitiveVAO(gl, vao, prim, gltf, bin);
          if (res) pluginData[plugin.name] = res;
        }
      }

      gl.bindVertexArray(null);

      // Compute world-space bounds for camera framing. Plugins (e.g. skinning)
      // can provide exact bind-pose bounds so skinned meshes ignore the mesh
      // node's own world transform per glTF 2.0 §3.7.3.2.
      let pluginBounds: {
        min: [number, number, number];
        max: [number, number, number];
      } | null = null;
      if (posData) {
        for (const plugin of registeredPlugins) {
          if (plugin.onComputePrimitiveBounds) {
            const b = plugin.onComputePrimitiveBounds(
              prim,
              item.nodeIdx,
              posData,
              nodeWorldMatrices,
              gltf,
              bin,
            );
            if (b) {
              pluginBounds = b;
              break;
            }
          }
        }
      }
      if (pluginBounds) {
        for (let c = 0; c < 3; c++) {
          const lo = pluginBounds.min[c];
          const hi = pluginBounds.max[c];
          if (lo < allMin[c]) allMin[c] = lo;
          if (hi > allMax[c]) allMax[c] = hi;
          if (!meshGpu.boundsIgnore) {
            if (lo < min[c]) min[c] = lo;
            if (hi > max[c]) max[c] = hi;
          }
        }
      } else if (posAcc?.min && posAcc?.max) {
        const expand = (m: Float32Array) => {
          for (let c = 0; c < 3; c++) {
            let lo = m[12 + c];
            let hi = lo;
            for (let j = 0; j < 3; j++) {
              const a = m[j * 4 + c] * posAcc.min[j];
              const b = m[j * 4 + c] * posAcc.max[j];
              lo += a < b ? a : b;
              hi += a > b ? a : b;
            }
            if (lo < allMin[c]) allMin[c] = lo;
            if (hi > allMax[c]) allMax[c] = hi;
            if (!meshGpu.boundsIgnore) {
              if (lo < min[c]) min[c] = lo;
              if (hi > max[c]) max[c] = hi;
            }
          }
        };
        if (meshGpu.instanceMatrices && meshGpu.instanceMatrices.length >= 16) {
          const instCount = meshGpu.instanceMatrices.length >> 4;
          const instWorld = mat4Create();
          for (let inst = 0; inst < instCount; inst++) {
            mat4Multiply(
              instWorld,
              trans,
              meshGpu.instanceMatrices.subarray(inst * 16, inst * 16 + 16),
            );
            expand(instWorld);
          }
        } else {
          expand(trans);
        }
      }

      // 4. MATERIAL
      const mat =
        gltf.materials && prim.material !== undefined
          ? gltf.materials[prim.material]
          : null;

      const {program: customProgram, uniforms: customUniforms} =
        resolvePrimitiveProgram(gl, prim, mat);

      const matProps = extractMaterialProps(mat, gpuTextures);
      const isTransmissive = Boolean(
        mat?.extensions?.KHR_materials_transmission ||
          pluginData.materials?.isTransmissive,
      );

      const rawMappings = prim.extensions?.KHR_materials_variants?.mappings;
      const variantMappings:
        | Array<{material: number; variants: number[]}>
        | undefined = Array.isArray(rawMappings)
        ? (rawMappings as Array<Record<string, unknown>>)
            .filter(
              (mp) =>
                mp &&
                typeof mp.material === 'number' &&
                Array.isArray(mp.variants),
            )
            .map((mp) => ({
              material: (mp.material as number) | 0,
              variants: (mp.variants as unknown[]).map((v) => Number(v) | 0),
            }))
        : undefined;

      meshGpu.primitives.push({
        vao,
        instanced: instancedVao,
        indexCount,
        indexType,
        ...matProps,
        positions: posData,
        normals: normData,
        uvs: uvData,
        colors: colorData,
        indices: idxDataRaw,
        buffers,
        materialIndex: prim.material,
        defaultMaterialIndex: prim.material,
        variantMappings,
        primitiveDef: prim,
        programCache: new Map([
          [
            prim.material ?? -1,
            {program: customProgram, uniforms: customUniforms},
          ],
        ]),
        pluginData,
        customProgram,
        customUniforms,
        isTransmissive,
      });
    }

    meshes.push(meshGpu);
  }

  if (!isFinite(min[0])) {
    min = allMin;
    max = allMax;
  }
  if (!isFinite(min[0])) min = [-1, -1, -1];
  if (!isFinite(max[0])) max = [1, 1, 1];
  const center: [number, number, number] = [
    (min[0] + max[0]) / 2,
    (min[1] + max[1]) / 2,
    (min[2] + max[2]) / 2,
  ];
  const radius = Math.max(
    Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2,
    0.5,
  );
  const minCoord: [number, number, number] = [...min];
  const maxCoord: [number, number, number] = [...max];
  let animations = data.animations;
  if (data.animationsParsed === false || !animations) {
    for (const plugin of registeredPlugins) {
      plugin.onParseGLB?.(data);
      if (data.animations) {
        animations = data.animations;
        break;
      }
    }
  }
  if (!animations) animations = [];

  return {
    meshes,
    bounds: {center, radius, min: minCoord, max: maxCoord},
    lights,
    animations,
    worldMatrices: nodeWorldMatrices,
    gpuTextures,
    availableVariants,
    texturesReady:
      pendingTextures.length > 0
        ? Promise.allSettled(pendingTextures).then(() => {})
        : Promise.resolve(),
  };
}

// =========================================================================
// 4. Arcball Interaction & GPU Color-ID MicroViewer
// =========================================================================

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function getOrbitEye(v: {
  followTarget?: [number, number, number] | null;
  customTarget: [number, number, number] | null;
  bounds: {center: [number, number, number]};
  currDistance: number;
  currPhi: number;
  currTheta: number;
}): [number, number, number] {
  const c = v.followTarget || v.customTarget || v.bounds.center;
  const cosPhi = v.currDistance * Math.cos(v.currPhi);
  return [
    c[0] + cosPhi * Math.sin(v.currTheta),
    c[1] + v.currDistance * Math.sin(v.currPhi),
    c[2] + cosPhi * Math.cos(v.currTheta),
  ];
}

export class ThreeView {
  readonly supportsInstanceOffsets = true;
  public gl: WebGL2RenderingContext;
  public canvas: HTMLCanvasElement;
  public container: HTMLElement;
  public opts: ViewOptions;
  public renderProg!: WebGLProgram;
  private pickProg!: WebGLProgram;
  private uRender!: Record<string, WebGLUniformLocation | null>;
  private uPick!: Record<string, WebGLUniformLocation | null>;
  public meshes: MeshGpu[] = [];
  public backdropMeshes: MeshGpu[] = [];
  public bounds: any = {
    center: [0, 0, 0] as [number, number, number],
    radius: 1,
    min: [-1, -1, -1] as [number, number, number],
    max: [1, 1, 1] as [number, number, number],
  };
  public lights: LightGpu[] = [];
  /** World-space `lights` for the WebGL2 frame being drawn (`render`). */
  private frameLights: readonly LightGpu[] | null = null;
  public modelRootMatrix = mat4Create();
  private clearColor: [number, number, number, number] = [0, 0, 0, 0];
  private envIntensity = 1.0;
  /** Linear pre-tone-mapping exposure multiplier (model-viewer `exposure`). */
  private exposure = 1.0;
  public shadowIntensity = 0.0;
  public shadowSoftness = 0.5;
  shadowMaps?: ShadowMapsMode;
  ambientOcclusion?: AmbientOcclusionMode;
  ambientOcclusionIntensity?: number;
  ambientOcclusionRadius?: number | 'auto';
  ambientOcclusionQuality?: AmbientOcclusionQuality;
  activeProjMatrix?: Float32Array;
  activeViewport?: [number, number, number, number];
  private toneMapping: ToneMappingMode = 'neutral';
  public environmentTexture: WebGLTexture | null = null;
  environmentSource: string | HTMLImageElement | ImageBitmap | null = null;
  public animations: AnimationClip[] = [];
  public currentClip: AnimationClip | null = null;
  public animationTime = 0.0;
  public isPlayingAnimation = false;
  public autoplay = false;
  public animationName = '';
  gpuTextures: Array<WebGLTexture | null> = [];
  availableVariants: string[] = [];
  private activeVariantName: string | null = null;
  public gltf: any = null;
  public worldMatrices: Float32Array[] = [];
  public initialNodeTransforms: Array<{
    t: [number, number, number];
    r: [number, number, number, number];
    s: [number, number, number];
  }> = [];

  public static registerPlugin = registerPlugin;
  public static getRegisteredPlugins = getRegisteredPlugins;

  private projMatrix = mat4Create();
  private viewMatrix = mat4Create();
  /** View matrix of the pass being rendered (per-eye in XR / stereo). */
  activeViewMatrix: Float32Array | null = null;
  private modelMatrix = mat4Create();
  private mvpMatrix = mat4Create();
  private normalMatrix = new Float32Array(9);

  // Baseline initial camera state (remembered for resetCamera)
  private initialTheta = 0.6;
  private initialPhi = 0.35;
  private initialDistance: number | null = null;
  private customDistance = false;
  private userAdjustedDistance = false;
  /**
   * Unclamped `setInitialCamera` distance/zoom request. Clamping depends on the
   * model's bounds, so a request made before a model loads (e.g. a
   * `camera-orbit` attribute) is re-resolved against the real bounds in
   * `loadGLBData` instead of staying clamped to the placeholder bounds.
   */
  private requestedInitialDistance: {distance?: number; zoom?: number} | null =
    null;
  private cameraFitFill: number | null = null;
  private distanceMode: 'auto' | 'relative' | 'absolute' = 'auto';
  private initialCustomTarget: [number, number, number] | null = null;
  private texturesReady: Promise<void> = Promise.resolve();

  // Active camera state
  customTarget: [number, number, number] | null = null;
  followTarget: [number, number, number] | null = null;
  private followActive = false;
  /**
   * Honors `userData.xr.cutaway` dollhouse culling (`cutaway="off"` on the
   * element sets this to `false`). Toggling needs no recompile.
   */
  cutawayEnabled = true;
  private fov = Math.PI / 4;
  private minTheta = -Infinity;
  private maxTheta = Infinity;
  private minPhi = -Math.PI * 0.48;
  private maxPhi = Math.PI * 0.48;
  private minDistanceLimit: number | null = null;
  private maxDistanceLimit: number | null = null;
  private activePointers = new Map<number, {x: number; y: number}>();
  private isPanning = false;

  private targetTheta = 0.6;
  currTheta = 0.6;
  private targetPhi = 0.35;
  currPhi = 0.35;
  private targetDistance = 3.0;
  currDistance = 3.0;
  private autoRotate = false;
  private autoRotateSpeed = Math.PI / 6;
  private autoRotateDelay = 3000;
  private lastInteractionTime = -Infinity;
  public turntableRotation = 0;

  private isPointerDown = false;
  private interactive = true;
  public skyboxTexture: WebGLTexture | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private totalDragDist = 0;

  // Selected mesh name for visual highlight
  private selectedMeshNames = new Set<string>();

  private pickFbo: WebGLFramebuffer | null = null;
  private pickTexture: WebGLTexture | null = null;
  private pickDepth: WebGLRenderbuffer | null = null;
  private pickFboWidth = 0;
  private pickFboHeight = 0;

  private animFrameId: number | null = null;
  private isVisible = true;
  public xrSessionActive = false;
  private lastTime = 0;
  private lastReportedTheta = -999;
  private lastReportedPhi = -999;
  private lastReportedZoom = -999;

  public static registerDecoder(type: string, decoder: MeshDecoder): void {
    registerDecoder(type, decoder);
  }

  public static getDecoder(type: string): MeshDecoder | undefined {
    return getDecoder(type);
  }

  private evts: Array<[EventTarget, string, EventListener]> = [];

  private onEvt(
    target: EventTarget,
    evt: string,
    // tslint:disable-next-line:no-any
    fn: (e: any) => void,
    opts?: AddEventListenerOptions,
  ): void {
    if (typeof target?.addEventListener !== 'function') return;
    target.addEventListener(evt, fn as EventListener, opts);
    this.evts.push([target, evt, fn as EventListener]);
  }

  constructor(
    container: HTMLElement,
    canvasOrOpts?: HTMLCanvasElement | ViewOptions,
    maybeOpts?: ViewOptions,
  ) {
    this.container = container;
    let canvas: HTMLCanvasElement | undefined;
    let opts: ViewOptions | undefined;

    if (
      canvasOrOpts &&
      typeof (canvasOrOpts as any).getContext === 'function'
    ) {
      canvas = canvasOrOpts as HTMLCanvasElement;
      opts = maybeOpts;
    } else {
      opts = canvasOrOpts as ViewOptions | undefined;
      canvas = opts?.canvas;
    }

    if (!canvas) {
      let existing = container.querySelector<HTMLCanvasElement>('canvas');
      if (!existing) {
        existing = document.createElement('canvas');
        existing.style.cssText =
          'width:100%;height:100%;display:block;touch-action:none';
        container.prepend(existing);
      }
      canvas = existing;
    }

    this.canvas = canvas;
    const o = (this.opts = opts || {});
    for (const k of 'clearColor autoRotateSpeed shadowMaps autoplay animationName distanceMode maxDpr ambientOcclusion ambientOcclusionIntensity ambientOcclusionRadius ambientOcclusionQuality'.split(
      ' ',
    )) {
      const val = (o as Record<string, unknown>)[k];
      if (val !== undefined) (this as Record<string, unknown>)[k] = val;
    }
    this.maxDpr = clampPos(this.maxDpr);

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (o.autoRotate !== undefined) {
      this.autoRotate = o.autoRotate && !prefersReducedMotion;
    } else if (prefersReducedMotion) {
      this.autoRotate = false;
    }
    if (o.autoRotateDelay !== undefined) {
      this.autoRotateDelay = Math.max(0, Number(o.autoRotateDelay) || 0);
    }
    if (o.exposure !== undefined) {
      this.exposure = sanitizeExposure(o.exposure);
    }
    if (o.shadowIntensity !== undefined || o.shadowSoftness !== undefined) {
      this.setShadow(o.shadowIntensity ?? 0, o.shadowSoftness);
    }
    if (o.toneMapping !== undefined) {
      this.toneMapping = normalizeToneMapping(o.toneMapping);
    }
    if (o.variantName !== undefined) {
      this.activeVariantName = o.variantName || null;
    }
    if (o.fieldOfView !== undefined) {
      this.fov = (Math.max(10, Math.min(90, o.fieldOfView)) * Math.PI) / 180;
    }
    if (o.cameraFitFill !== undefined) {
      const f = clampPos(o.cameraFitFill, 0.1, 0.98, 0);
      if (f) this.cameraFitFill = f;
    }
    if (o.cameraTarget !== undefined) {
      this.setTarget(o.cameraTarget[0], o.cameraTarget[1], o.cameraTarget[2]);
      this.initialCustomTarget = [...o.cameraTarget];
    }
    if (o.camera) {
      this.setInitialCamera(
        o.camera.theta,
        o.camera.phi,
        o.camera.distance,
        o.camera.zoom,
      );
    }
    const mn = o.minCameraOrbit;
    const mx = o.maxCameraOrbit;
    if (mn || mx) {
      this.setOrbitLimits({
        minTheta: mn?.theta,
        maxTheta: mx?.theta,
        minPhi: mn?.phi,
        maxPhi: mx?.phi,
        minDistance: mn?.distance,
        maxDistance: mx?.distance,
      });
    }

    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: true,
      xrCompatible: true,
    } as WebGLContextAttributes);
    if (!gl) {
      throw new Error('WebGL2 not supported');
    }
    this.gl = gl;
    this.initGlState();
    this.setupEvents();
    this.setupContextLossHandling();

    if (o.environmentImage) {
      this.setEnvironmentImage(o.environmentImage).catch(() => {});
    }

    if (typeof requestAnimationFrame !== 'undefined' && o.autoStart !== false) {
      this.start();
    }
  }

  /** True between `webglcontextlost` and `webglcontextrestored`. */
  public contextLost = false;
  private lastGlbData: GLBData | null = null;
  private lastLimits: HostSceneLimits | undefined;

  /**
   * Handles WebGL context loss: stops rendering while lost, then on restore
   * recompiles the core programs, rebuilds the picking target, and re-uploads
   * the last model and environment so the viewer recovers without a reload.
   */
  private setupContextLossHandling(): void {
    const c = this.canvas as HTMLCanvasElement;
    this.onEvt(c, 'webglcontextlost', (e: Event) => {
      e.preventDefault?.();
      this.contextLost = true;
      this.stop();
    });
    this.onEvt(c, 'webglcontextrestored', () => this.restoreContext());
  }

  private initGlState(): void {
    const gl = this.gl;
    const spec = renderShaderSpec();
    this.renderProg = createProgram(gl, VS_RENDER, spec.fs)!;
    this.pickProg = createProgram(gl, VS_PICK, FS_PICK)!;
    this.uRender = getUniforms(gl, this.renderProg, spec.uniforms);
    this.uPick = getUniforms(gl, this.pickProg, [
      'uMVP',
      'uModel',
      'uColorId',
      'uSectionPlane',
      'uSectionEnabled',
    ]);
    this.setupPickingFbo();
  }

  /** Recompiles render shaders when a shader-chunk plugin registers late. */
  recompileRenderProgram(): void {
    if (this.contextLost) return;
    const gl = this.gl;
    const spec = renderShaderSpec();
    if (this.renderProg) gl.deleteProgram(this.renderProg);
    this.renderProg = createProgram(gl, VS_RENDER, spec.fs)!;
    this.uRender = getUniforms(gl, this.renderProg, spec.uniforms);
    for (const m of this.meshes) {
      for (const p of m.primitives) {
        if (p.customProgram) {
          gl.deleteProgram(p.customProgram);
          p.programCache?.clear();
          this.applyPrimitiveProgram(
            p,
            p.materialIndex,
            this.gltf?.materials?.[p.materialIndex ?? -1] ?? null,
          );
        }
      }
    }
  }

  /** Re-creates GPU state after `webglcontextrestored` (public for tests). */
  public restoreContext(): void {
    const gl = this.gl;
    this.contextLost = false;
    this.initGlState();
    for (const plugin of registeredPlugins) {
      plugin.onContextRestored?.(gl, this);
    }
    // Old handles died with the context; drop them without deleting.
    this.meshes = [];
    this.gpuTextures = [];
    this.environmentTexture = null;
    if (this.lastGlbData) {
      this.loadGLBData(this.lastGlbData, this.lastLimits);
    }
    if (this.opts.environmentImage) {
      this.setEnvironmentImage(this.opts.environmentImage).catch(() => {});
    }
    if (
      typeof requestAnimationFrame !== 'undefined' &&
      this.opts.autoStart !== false
    ) {
      this.start();
    }
  }

  private setupPickingFbo(): void {
    const gl = this.gl;
    if (typeof gl.createFramebuffer !== 'function') return;
    this.pickFbo = gl.createFramebuffer();
    this.pickTexture = gl.createTexture();
    this.pickDepth = gl.createRenderbuffer();
    this.resizePickingFbo(this.canvas.width, this.canvas.height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.pickTexture,
      0,
    );
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_ATTACHMENT,
      gl.RENDERBUFFER,
      this.pickDepth,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private resizePickingFbo(width: number, height: number): void {
    if (!this.pickFbo) return;
    const gl = this.gl;
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    this.pickFboWidth = w;
    this.pickFboHeight = h;
    gl.bindTexture(gl.TEXTURE_2D, this.pickTexture);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      w,
      h,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
  }

  /**
   * Explicit, zero-copy loader for in-memory AST representations (GLBData).
   *
   * Pass `limits` (e.g. `SANDBOX_HOST_SCENE_LIMITS`) when the model comes from
   * an untrusted source such as the script sandbox.
   */
  loadGLBData(glbData: GLBData, limits?: HostSceneLimits): void {
    const {
      meshes,
      bounds,
      lights,
      animations,
      worldMatrices,
      gpuTextures,
      availableVariants,
      texturesReady,
    } = buildGpuScene(
      this.gl,
      glbData,
      limits,
      () => this.render(),
      this.container,
    );
    this.texturesReady = texturesReady;
    this.lastGlbData = glbData;
    this.lastLimits = limits;
    this.disposeMeshGpuResources();
    this.currentClip = null;
    this.isPlayingAnimation = false;
    this.animationTime = 0;
    this.meshes = meshes;
    this.bounds = bounds;
    this.turntableRotation = 0;
    this.updateTurntableMatrix();
    this.lights = lights;
    this.animations = animations || [];
    this.worldMatrices = worldMatrices || [];
    this.gpuTextures = gpuTextures || [];
    this.availableVariants = availableVariants || [];
    this.gltf = glbData.gltf;
    if (
      this.activeVariantName &&
      !this.applyVariantMaterial(this.activeVariantName)
    ) {
      // The new model does not define the previously selected variant.
      this.activeVariantName = null;
    }

    // tslint:disable-next-line:no-any
    this.initialNodeTransforms = (glbData.gltf?.nodes || []).map((n: any) => {
      if (Array.isArray(n?.matrix) && n.matrix.length === 16) {
        return mat4DecomposeTRS(n.matrix);
      }
      return {
        t: [
          n?.translation?.[0] ?? 0,
          n?.translation?.[1] ?? 0,
          n?.translation?.[2] ?? 0,
        ],
        r: [
          n?.rotation?.[0] ?? 0,
          n?.rotation?.[1] ?? 0,
          n?.rotation?.[2] ?? 0,
          n?.rotation?.[3] ?? 1,
        ],
        s: [n?.scale?.[0] ?? 1, n?.scale?.[1] ?? 1, n?.scale?.[2] ?? 1],
      };
    });

    if (this.autoplay && this.animations.length > 0) {
      this.playAnimation(this.animationName || undefined);
    }

    for (const plugin of registeredPlugins) {
      plugin.onLoadModel?.(this, this.gltf);
    }

    if (!this.customDistance) {
      this.userAdjustedDistance = false;
      this.initialDistance =
        this.cameraFitFill !== null
          ? this.clampFitDistance(
              this.defaultAutoDistance(this.initialTheta, this.initialPhi),
            )
          : this.defaultAutoDistance(this.initialTheta, this.initialPhi);
      if (!this.followActive) {
        this.targetDistance = this.initialDistance;
        this.currDistance = this.initialDistance;
      }
    } else if (this.requestedInitialDistance && !this.userAdjustedDistance) {
      // An explicit initial distance (e.g. `camera-orbit="... 23m"` applied
      // before the model existed) was clamped against the previous bounds;
      // resolve the raw request against this model's bounds.
      this.initialDistance = this.resolveRequestedInitialDistance(
        this.requestedInitialDistance,
      );
      if (!this.followActive) {
        this.targetDistance = this.initialDistance;
        this.currDistance = this.initialDistance;
      }
    }

    const glbExposure =
      glbData.exposure ??
      glbData.gltf?.extras?.exposure ??
      glbData.gltf?.asset?.extras?.exposure;
    if (glbExposure !== undefined) {
      this.exposure = sanitizeExposure(glbExposure);
    }
    const glbEnvIntensity =
      glbData.environmentIntensity ??
      glbData.gltf?.extras?.environmentIntensity ??
      glbData.gltf?.asset?.extras?.environmentIntensity;
    if (glbEnvIntensity !== undefined) {
      this.envIntensity = Math.max(0, Number(glbEnvIntensity) || 0);
    }

    if (
      this.container &&
      typeof this.container.hasAttribute === 'function' &&
      this.container.hasAttribute('poster')
    ) {
      this.container.removeAttribute('poster');
    }

    // Immediately trigger layout sync, camera update, and first frame paint
    this.resize();
    this.update(0);
    this.render();

    if (
      this.animFrameId === null &&
      typeof requestAnimationFrame !== 'undefined' &&
      this.opts.autoStart !== false
    ) {
      this.start();
    }
  }

  /**
   * Explicit loader for binary glTF 2.0 containers (.glb ArrayBuffer or ArrayBufferView).
   */
  public loadGLB(buffer: ArrayBuffer | ArrayBufferView): void {
    this.loadGLBData(parseGLB(buffer));
  }

  /**
   * Immediately clears all foreground scene meshes, animations, and lights so the
   * viewport renders blank while a new scene is being fetched or compiled.
   */
  public clearScene(): void {
    this.disposeMeshGpuResources();
    this.lights = [];
    this.animations = [];
    this.currentClip = null;
    this.isPlayingAnimation = false;
    this.animationTime = 0;
    this.lastGlbData = null;
    for (const plugin of registeredPlugins) plugin.onClearScene?.(this);
    this.worldMatrices = [];
    this.gltf = null;
    this.initialNodeTransforms = [];
    this.followTarget = null;
    this.followActive = false;
    this.turntableRotation = 0;
    this.updateTurntableMatrix();
    if (this.gl) {
      this.render();
    }
  }

  /**
   * Canonical polymorphic entry point normalizing GLBData or binary buffer.
   */
  public loadModel(data: GLBData | ArrayBuffer | ArrayBufferView): void {
    this.loadGLBData(toGLBData(data));
  }

  /**
   * Loads an optional room/environment GLB backdrop that renders behind/around
   * the foreground `meshes` without altering `bounds` (camera framing) or exports.
   */
  /**
   * Resolves once the textures of the most recently loaded model have decoded
   * and uploaded to the GPU (failed textures count as settled), or after
   * `timeoutMs`, whichever comes first. Resolves immediately when the model has
   * no pending textures.
   */
  public whenTexturesReady(timeoutMs = 1500): Promise<void> {
    const ready = this.texturesReady;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, timeoutMs));
    });
    return Promise.race([ready, timeout]).then(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  public setBackdropGLB(
    data: GLBData | ArrayBuffer | ArrayBufferView | null,
    offset?: [number, number, number],
  ): void {
    this.disposeMeshListGpuResources(this.backdropMeshes);
    this.backdropMeshes = [];
    if (!data) {
      this.update(0);
      this.render();
      return;
    }
    const glbData = toGLBData(data);
    const {meshes} = buildGpuScene(
      this.gl,
      glbData,
      UNBOUNDED_HOST_SCENE_LIMITS,
      () => this.render(),
      this.container,
    );
    if (offset) {
      for (const m of meshes) {
        m.transform[12] += offset[0];
        m.transform[13] += offset[1];
        m.transform[14] += offset[2];
        mat3NormalFromMat4(m.normalMatrix, m.transform);
      }
    }
    this.backdropMeshes = meshes;
    this.update(0);
    this.render();
  }

  public setClearColor(r: number, g: number, b: number, a: number = 1.0): void {
    this.clearColor = [r, g, b, a];
  }

  public updateMeshTransforms(
    transforms:
      | Map<string | number, Float32Array>
      | Record<string | number, Float32Array>
      | Array<number[] | Float32Array>,
  ): void {
    for (let i = 0; i < this.meshes.length; i++) {
      const m = this.meshes[i];
      const t =
        transforms instanceof Map
          ? (transforms.get(m.name) ?? transforms.get(i))
          : Array.isArray(transforms)
            ? transforms[i]
            : transforms && typeof transforms === 'object'
              ? Object.prototype.hasOwnProperty.call(transforms, m.name)
                ? (transforms as Record<string, Float32Array | number[]>)[
                    m.name
                  ]
                : Object.prototype.hasOwnProperty.call(transforms, i)
                  ? (transforms as Record<number, Float32Array | number[]>)[i]
                  : undefined
              : undefined;
      if (t && t.length === 16) {
        m.transform.set(t);
        mat3NormalFromMat4(m.normalMatrix, m.transform);
      }
    }
  }

  private bindLights(
    u: Record<string, WebGLUniformLocation | null> = this.uRender,
  ): void {
    const gl = this.gl;
    let amb = [0.28, 0.28, 0.28];
    const hemi = [0, 0, 0, 0, 0, 0, 0, 1, 0];
    let hasHemi = false;
    const dirDirs: number[] = [];
    const dirCols: number[] = [];
    const ptPositions: number[] = [];
    const ptCols: number[] = [];
    const ptSpotDirs: number[] = [];
    const ptSpotCones: number[] = [];

    for (const l of this.frameLights ??
      resolveWorldLights(this.lights, this.modelRootMatrix)) {
      const col = l.color || [1, 1, 1];
      const intensity = l.intensity !== undefined ? l.intensity : 1.0;
      if (l.type === 'ambient') {
        amb = [col[0] * intensity, col[1] * intensity, col[2] * intensity];
      } else if (l.type === 'hemisphere') {
        hasHemi = true;
        const gc = l.groundColor || [0.2, 0.2, 0.2];
        const s = intensity * 0.65;
        for (let k = 0; k < 3; k++) {
          hemi[k] += col[k] * s;
          hemi[k + 3] += gc[k] * s;
        }
        const p = l.position || [0, 1, 0];
        const pl = Math.hypot(p[0], p[1], p[2]);
        if (pl > 1e-5) {
          hemi[6] = p[0] / pl;
          hemi[7] = p[1] / pl;
          hemi[8] = p[2] / pl;
        }
      } else if (l.type === 'directional' && dirDirs.length < 6) {
        const d = l.direction || [0.5, 1.0, 0.8];
        dirDirs.push(d[0], d[1], d[2]);
        dirCols.push(
          col[0] * intensity,
          col[1] * intensity,
          col[2] * intensity,
        );
      } else if (
        (l.type === 'point' || l.type === 'spot') &&
        ptPositions.length < 6
      ) {
        const p = l.position || [0, 0, 0];
        ptPositions.push(p[0], p[1], p[2]);
        ptCols.push(col[0] * intensity, col[1] * intensity, col[2] * intensity);
        if (l.type === 'spot') {
          const sd = l.direction || [0, -1, 0];
          const outer = Math.max(
            0.01,
            Math.min(Math.PI / 2, l.outerConeAngle ?? Math.PI / 3),
          );
          const inner = Math.max(
            0,
            Math.min(outer - 1e-4, l.innerConeAngle ?? 0),
          );
          ptSpotDirs.push(sd[0], sd[1], sd[2]);
          ptSpotCones.push(Math.cos(inner), Math.cos(outer));
        } else {
          ptSpotDirs.push(0, -1, 0);
          ptSpotCones.push(-2, -3);
        }
      }
    }

    if (dirDirs.length === 0 && !hasHemi) {
      dirDirs.push(0.5, 1.0, 0.8);
      dirCols.push(1.0, 1.0, 1.0);
    }

    gl.uniform3fv(u.uAmbientColor, amb);
    if (u.uHemi) gl.uniformMatrix3fv(u.uHemi, false, hemi);
    gl.uniform1i(u.uNumDirLights, dirDirs.length / 3);
    if (dirDirs.length > 0) {
      gl.uniform3fv(u.uDirLightDir, dirDirs);
      gl.uniform3fv(u.uDirLightColor, dirCols);
    }
    gl.uniform1i(u.uNumPointLights, ptPositions.length / 3);
    if (ptPositions.length > 0) {
      gl.uniform3fv(u.uPointLightPos, ptPositions);
      gl.uniform3fv(u.uPointLightColor, ptCols);
      if (u.uPointLightSpotDir) gl.uniform3fv(u.uPointLightSpotDir, ptSpotDirs);
      if (u.uPointLightSpotCone)
        gl.uniform2fv(u.uPointLightSpotCone, ptSpotCones);
    }
    gl.uniform1f(u.uEnvIntensity, this.envIntensity);
  }

  /**
   * Sets the linear exposure applied to all lighting before tone mapping
   * (model-viewer semantics). Image-based lighting strength comes separately
   * from the model's `environmentIntensity` extras.
   */
  public setExposure(exposure: number): void {
    this.exposure = sanitizeExposure(exposure);
  }

  public getExposure(): number {
    return this.exposure;
  }

  public maxDpr = 2;

  public setMaxDpr(maxDpr: number): void {
    this.maxDpr = clampPos(maxDpr);
    this.resize();
  }

  public setShadow(intensity: number, softness?: number): void {
    this.shadowIntensity = Math.max(0, Math.min(1, Number(intensity) || 0));
    if (softness !== undefined) {
      this.shadowSoftness = Math.max(0, Math.min(1, Number(softness) || 0));
    }
  }

  public getShadowIntensity(): number {
    return this.shadowIntensity;
  }

  public getShadowSoftness(): number {
    return this.shadowSoftness;
  }

  setToneMapping(mode: ToneMappingMode): void {
    this.toneMapping = normalizeToneMapping(mode);
  }

  getToneMapping(): ToneMappingMode {
    return this.toneMapping;
  }

  public async setEnvironmentImage(
    imageOrUrl: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> {
    this.environmentSource =
      imageOrUrl && typeof imageOrUrl === 'object' ? imageOrUrl : null;
    for (const plugin of registeredPlugins) {
      if ((plugin as any).setEnvironmentImage) {
        await (plugin as any).setEnvironmentImage(this, imageOrUrl);
        this.render();
        return;
      }
    }
    this.render();
  }

  public async setSkyboxImage(
    imageOrUrl: string | HTMLImageElement | ImageBitmap | null,
  ): Promise<void> {
    for (const plugin of registeredPlugins) {
      if ((plugin as any).setSkyboxImage) {
        await (plugin as any).setSkyboxImage(this, imageOrUrl);
        return;
      }
    }
  }

  public setInteractive(interactive: boolean): void {
    this.interactive = interactive;
  }

  public isInteractive(): boolean {
    return this.interactive;
  }

  public getCameraOrbit(): {
    theta: number;
    phi: number;
    radius: number;
    toString(): string;
  } {
    const theta = this.currTheta;
    const phi = this.currPhi;
    const radius = this.currDistance;
    return {
      theta,
      phi,
      radius,
      toString() {
        return `${theta.toFixed(4)}rad ${phi.toFixed(4)}rad ${radius.toFixed(4)}m`;
      },
    };
  }

  public getCameraTarget(): {
    x: number;
    y: number;
    z: number;
    toString(): string;
  } {
    const c = this.followTarget || this.customTarget || this.bounds.center;
    return {
      x: c[0],
      y: c[1],
      z: c[2],
      toString() {
        return `${c[0].toFixed(4)}m ${c[1].toFixed(4)}m ${c[2].toFixed(4)}m`;
      },
    };
  }

  public jumpCameraToGoal(): void {
    this.currTheta = this.targetTheta;
    this.currPhi = this.targetPhi;
    this.currDistance = this.targetDistance;
    this.update(0);
    this.render();
  }

  public getModelMaterials(): Array<{
    name: string;
    pbrMetallicRoughness: {
      baseColorFactor: [number, number, number, number];
      metallicFactor: number;
      roughnessFactor: number;
      setBaseColorFactor: (rgba: [number, number, number, number]) => void;
      setMetallicFactor: (val: number) => void;
      setRoughnessFactor: (val: number) => void;
    };
  }> {
    const rawMats = this.gltf?.materials?.length
      ? this.gltf.materials
      : [{name: 'DefaultMaterial', pbrMetallicRoughness: {}}];
    return rawMats.map((gMat: any, idx: number) => {
      const pbr = gMat.pbrMetallicRoughness;
      const matchingPrims = this.meshes.flatMap((m) =>
        m.primitives.filter(
          (p) =>
            p.materialIndex === idx ||
            (rawMats.length === 1 && p.materialIndex === undefined),
        ),
      );
      const fp = matchingPrims[0];
      // tslint:disable-next-line:no-any
      const setField = (prop: string, primProp: string, val: any) => {
        // tslint:disable-next-line:no-any
        (pbrProxy as any)[prop] = val;
        if (pbr) pbr[prop] = val;
        for (const p of matchingPrims) {
          // tslint:disable-next-line:no-any
          (p as any)[primProp] = val;
        }
        this.render();
      };
      const pbrProxy = {
        baseColorFactor: (fp
          ? [...fp.baseColor]
          : pbr?.baseColorFactor || [0.8, 0.8, 0.8, 1]) as [
          number,
          number,
          number,
          number,
        ],
        metallicFactor: fp ? fp.metallic : (pbr?.metallicFactor ?? 0.1),
        roughnessFactor: fp ? fp.roughness : (pbr?.roughnessFactor ?? 0.5),
        setBaseColorFactor: (rgba: [number, number, number, number]) =>
          setField('baseColorFactor', 'baseColor', [
            rgba[0],
            rgba[1],
            rgba[2],
            rgba[3] ?? 1,
          ]),
        setMetallicFactor: (val: number) =>
          setField('metallicFactor', 'metallic', val),
        setRoughnessFactor: (val: number) =>
          setField('roughnessFactor', 'roughness', val),
      };

      return {
        name: gMat.name || `Material_${idx}`,
        pbrMetallicRoughness: pbrProxy,
      };
    });
  }

  public playAnimation(name?: string): void {
    if (this.animations.length === 0) return;
    if (name) {
      const found = this.animations.find((a) => a.name === name);
      if (found) {
        this.currentClip = found;
      }
    } else if (!this.currentClip) {
      this.currentClip = this.animations[0];
    }
    this.isPlayingAnimation = true;
  }

  public pauseAnimation(): void {
    this.isPlayingAnimation = false;
  }

  public getAvailableAnimations(): string[] {
    return this.animations.map((a) => a.name);
  }

  getAvailableVariants(): string[] {
    return [...this.availableVariants];
  }

  getVariantName(): string | null {
    return this.activeVariantName;
  }

  selectVariant(name: string | null): boolean {
    const applied = this.applyVariantMaterial(name);
    if (applied && this.gl) {
      this.render();
    }
    return applied;
  }

  private applyVariantMaterial(name: string | null): boolean {
    // Only null / '' reset; a variant literally named 'default' is selectable.
    const isReset = name === null || name === '';
    let variantIdx = -1;
    if (!isReset) {
      variantIdx = this.availableVariants.indexOf(name);
      if (variantIdx < 0) return false;
      this.activeVariantName = name;
    } else {
      this.activeVariantName = null;
    }

    const materials = this.gltf?.materials;
    if (!Array.isArray(materials)) return isReset;

    for (const mesh of this.meshes) {
      for (const prim of mesh.primitives) {
        let targetMatIdx = prim.defaultMaterialIndex;
        if (!isReset && Array.isArray(prim.variantMappings)) {
          for (const mapping of prim.variantMappings) {
            if (
              Array.isArray(mapping.variants) &&
              mapping.variants.includes(variantIdx)
            ) {
              targetMatIdx = mapping.material;
              break;
            }
          }
        }
        const mat =
          targetMatIdx !== undefined ? materials[targetMatIdx] : undefined;
        prim.materialIndex = mat ? targetMatIdx : undefined;
        Object.assign(prim, extractMaterialProps(mat, this.gpuTextures));
        this.applyPrimitiveProgram(prim, prim.materialIndex, mat ?? null);
      }
    }
    return true;
  }

  /** Switches `prim` to the (cached) program resolved for material `matIdx`. */
  private applyPrimitiveProgram(
    prim: PrimitiveGpu,
    matIdx: number | undefined,
    // tslint:disable-next-line:no-any glTF material JSON.
    mat: any,
  ): void {
    if (!this.gl || !prim.primitiveDef) return;
    prim.programCache ??= new Map();
    const key = matIdx ?? -1;
    let entry = prim.programCache.get(key);
    if (!entry) {
      entry = resolvePrimitiveProgram(
        this.gl,
        {...prim.primitiveDef, material: matIdx},
        mat,
      );
      prim.programCache.set(key, entry);
    }
    prim.customProgram = entry.program;
    prim.customUniforms = entry.uniforms;
    if (prim.pluginData) {
      prim.pluginData.materials = prim.isTransmissive
        ? {isTransmissive: true}
        : undefined;
    }
  }

  public setAutoplay(autoplay: boolean): void {
    this.autoplay = autoplay;
    if (autoplay) {
      this.playAnimation(this.animationName || undefined);
    } else {
      this.pauseAnimation();
    }
  }

  public setAnimationName(name: string): void {
    this.animationName = name;
    if (this.isPlayingAnimation || this.autoplay) {
      this.playAnimation(name);
    }
  }

  public evaluateAnimation(t: number): void {
    for (const plugin of registeredPlugins) {
      if ((plugin as any).evaluateAnimation) {
        (plugin as any).evaluateAnimation(this, t);
        return;
      }
    }
  }

  public setTarget(x: number, y: number, z: number): void {
    this.customTarget = [x, y, z];
    this.refreshAutoFitDistance(false);
    if (this.gl && (this.meshes.length > 0 || this.backdropMeshes.length > 0)) {
      this.update(0);
      this.render();
    }
  }

  /**
   * Clears a custom orbit target set by `setTarget()` (or the
   * `camera-target` attribute) so the camera orbits `bounds.center` again.
   */
  public clearTarget(): void {
    if (!this.customTarget) return;
    this.customTarget = null;
    this.refreshAutoFitDistance(false);
    if (this.gl && (this.meshes.length > 0 || this.backdropMeshes.length > 0)) {
      this.update(0);
      this.render();
    }
  }

  public getTarget(): [number, number, number] | null {
    return this.customTarget ? [...this.customTarget] : null;
  }

  follow(target: readonly [number, number, number] | null): void {
    if (
      target &&
      target.length >= 3 &&
      isFinite(target[0] + target[1] + target[2])
    ) {
      this.followTarget = [target[0], target[1], target[2]];
      return;
    }
    this.followTarget = null;
    if (this.followActive) {
      this.followActive = false;
      this.targetPhi = this.clampPhi(this.initialPhi);
      this.targetDistance = this.clampDistance(
        this.initialDistance ??
          this.defaultAutoDistance(this.initialTheta, this.initialPhi),
      );
    }
  }

  frameFollow(
    polarDeg: number,
    distanceMeters: number,
    thetaDeg?: number,
  ): void {
    this.followActive = true;
    this.autoRotate = false;
    this.turntableRotation = 0;
    this.updateTurntableMatrix();
    const k = Math.PI / 180;
    if (thetaDeg !== undefined && isFinite(thetaDeg)) {
      this.targetTheta = this.clampTheta(thetaDeg * k);
    }
    if (isFinite(polarDeg)) {
      this.targetPhi = this.clampPhi((90 - polarDeg) * k);
    }
    if (isFinite(distanceMeters)) {
      this.targetDistance = Math.max(
        0.01,
        Math.min(this.maxDistanceLimit ?? 1e4, distanceMeters),
      );
    }
  }

  public setFieldOfView(fovDeg: number): void {
    const clamped = Math.max(10, Math.min(90, fovDeg));
    this.fov = (clamped * Math.PI) / 180;
    this.refreshAutoFitDistance(true);
  }

  public getFieldOfView(): number {
    return (this.fov * 180) / Math.PI;
  }

  /**
   * Computes the perspective orbit distance that fits the model's world AABB
   * corners inside `fill` (`0.1..0.98`) of the viewport along both axes for
   * the given orbit angles `(thetaRad, phiRad)` and current FOV / aspect ratio.
   */
  computeFitDistance(
    fill: number,
    thetaRad = this.targetTheta,
    phiRad = this.targetPhi,
  ): number {
    const f = Math.max(0.1, Math.min(0.98, Number.isFinite(fill) ? fill : 0.75));
    const rect =
      typeof this.canvas?.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : null;
    const cw =
      (rect && rect.width > 0 ? rect.width : 0) ||
      this.canvas?.clientWidth ||
      this.canvas?.width ||
      300;
    const ch =
      (rect && rect.height > 0 ? rect.height : 0) ||
      this.canvas?.clientHeight ||
      this.canvas?.height ||
      150;
    const aspect = Math.max(0.1, cw / Math.max(1, ch));
    const tanV = Math.max(1e-4, Math.tan(this.fov * 0.5));
    const tanH = tanV * aspect;

    const b = this.bounds;
    const min = b?.min ?? [-1, -1, -1];
    const max = b?.max ?? [1, 1, 1];
    const tgt = this.customTarget ?? b?.center ?? [0, 0, 0];
    const [tx, ty, tz] = tgt;

    const cosT = Math.cos(thetaRad);
    const sinT = Math.sin(thetaRad);
    const cosP = Math.cos(phiRad);
    const sinP = Math.sin(phiRad);
    // Right, Up, and Eye-direction unit basis matching `getOrbitEye` + `mat4LookAt`.
    const rx = cosT;
    const rz = -sinT;
    const ex = cosP * sinT;
    const ey = sinP;
    const ez = cosP * cosT;
    const ux = -sinP * sinT;
    const uy = cosP;
    const uz = -sinP * cosT;

    let maxNeed = 0;
    let maxZ = -Infinity;
    for (let ix = 0; ix < 2; ix++) {
      const dx = (ix ? max[0] : min[0]) - tx;
      for (let iy = 0; iy < 2; iy++) {
        const dy = (iy ? max[1] : min[1]) - ty;
        for (let iz = 0; iz < 2; iz++) {
          const dz = (iz ? max[2] : min[2]) - tz;
          const xc = Math.abs(dx * rx + dz * rz);
          const yc = Math.abs(dx * ux + dy * uy + dz * uz);
          const zc = dx * ex + dy * ey + dz * ez;
          const need = Math.max(zc + xc / (f * tanH), zc + yc / (f * tanV));
          if (need > maxNeed) maxNeed = need;
          if (zc > maxZ) maxZ = zc;
        }
      }
    }
    const r = Math.max(b?.radius ?? 1, 0.1);
    const fallback = r / (f * Math.min(tanV, tanH));
    const minFront = Number.isFinite(maxZ) ? maxZ + 0.05 * r : 0.1;
    return Math.max(maxNeed > 0 ? maxNeed : fallback, minFront, 0.05);
  }

  private defaultAutoDistance(
    thetaRad = this.targetTheta,
    phiRad = this.targetPhi,
  ): number {
    if (this.distanceMode === 'absolute') return 3.0;
    if (this.cameraFitFill !== null) {
      return this.computeFitDistance(this.cameraFitFill, thetaRad, phiRad);
    }
    return this.bounds.radius * 2.5;
  }

  private clampFitDistance(distance: number): number {
    const lo = this.minDistanceLimit ?? 0.05;
    const hi = this.maxDistanceLimit ?? 1e4;
    return Math.max(lo, Math.min(hi, distance));
  }

  private refreshAutoFitDistance(renderNow: boolean): void {
    if (
      this.cameraFitFill === null ||
      this.customDistance ||
      this.distanceMode === 'absolute'
    ) {
      return;
    }
    const d = this.clampFitDistance(
      this.computeFitDistance(
        this.cameraFitFill,
        this.initialTheta,
        this.initialPhi,
      ),
    );
    this.initialDistance = d;
    if (!this.followActive && !this.userAdjustedDistance) {
      this.targetDistance = d;
      this.currDistance = d;
      if (
        renderNow &&
        this.gl &&
        (this.meshes.length > 0 || this.backdropMeshes.length > 0)
      ) {
        this.update(0);
        this.render();
      }
    }
  }

  /**
   * Sets (`0.1..0.98`) or clears (`null`) automatic perspective viewport-fill
   * framing for scenes without an explicit `camera-orbit` radius.
   */
  setCameraFitFill(fill: number | null): void {
    const next = clampPos(fill, 0.1, 0.98, 0) || null;
    this.cameraFitFill = next;
    if (!this.customDistance && this.distanceMode !== 'absolute') {
      const d =
        next !== null
          ? this.clampFitDistance(
              this.computeFitDistance(next, this.initialTheta, this.initialPhi),
            )
          : this.clampDistance(this.bounds.radius * 2.5);
      this.initialDistance = d;
      if (!this.followActive && !this.userAdjustedDistance) {
        this.targetDistance = d;
        this.currDistance = d;
        if (
          this.gl &&
          (this.meshes.length > 0 || this.backdropMeshes.length > 0)
        ) {
          this.update(0);
          this.render();
        }
      }
    }
  }

  getCameraFitFill(): number | null {
    return this.cameraFitFill;
  }

  /**
   * Fits the current orbit distance so the model's projected AABB fills `fill`
   * (default `cameraFitFill ?? 0.75`) of the viewport, returning the distance.
   */
  fitCameraToBounds(fill?: number): number {
    const targetFill = fill ?? this.cameraFitFill ?? 0.75;
    const d = this.clampFitDistance(
      this.computeFitDistance(targetFill, this.targetTheta, this.targetPhi),
    );
    this.initialDistance = d;
    this.targetDistance = d;
    this.currDistance = d;
    this.userAdjustedDistance = false;
    if (this.gl && (this.meshes.length > 0 || this.backdropMeshes.length > 0)) {
      this.update(0);
      this.render();
    }
    return d;
  }

  public setDistanceMode(mode: 'auto' | 'relative' | 'absolute'): void {
    this.distanceMode = mode;
    if (!this.customDistance) {
      const raw = this.defaultAutoDistance(this.initialTheta, this.initialPhi);
      const d =
        this.cameraFitFill !== null && mode !== 'absolute'
          ? this.clampFitDistance(raw)
          : this.clampDistance(raw);
      this.initialDistance = d;
      this.targetDistance = d;
      this.currDistance = d;
      if (
        this.gl &&
        (this.meshes.length > 0 || this.backdropMeshes.length > 0)
      ) {
        this.update(0);
        this.render();
      }
    }
  }

  public getDistanceMode(): 'auto' | 'relative' | 'absolute' {
    return this.distanceMode;
  }

  public setOrbitLimits(limits: OrbitLimits): void {
    const r = Math.PI / 180;
    const p = Math.PI * 0.48;
    if (limits.minTheta !== undefined) this.minTheta = limits.minTheta * r;
    if (limits.maxTheta !== undefined) this.maxTheta = limits.maxTheta * r;
    if (limits.minPhi !== undefined) {
      this.minPhi = Math.max(-p, limits.minPhi * r);
    }
    if (limits.maxPhi !== undefined) {
      this.maxPhi = Math.min(p, limits.maxPhi * r);
    }
    if (limits.minDistance !== undefined) {
      this.minDistanceLimit = limits.minDistance;
    }
    if (limits.maxDistance !== undefined) {
      this.maxDistanceLimit = limits.maxDistance;
    }
    this.targetTheta = this.clampTheta(this.targetTheta);
    this.targetPhi = this.clampPhi(this.targetPhi);
    this.targetDistance = this.clampDistance(this.targetDistance);
  }

  public getOrbitLimits(): OrbitLimits {
    const d = 180 / Math.PI;
    return {
      minTheta: isFinite(this.minTheta) ? this.minTheta * d : undefined,
      maxTheta: isFinite(this.maxTheta) ? this.maxTheta * d : undefined,
      minPhi: this.minPhi * d,
      maxPhi: this.maxPhi * d,
      minDistance: this.minDistanceLimit ?? undefined,
      maxDistance: this.maxDistanceLimit ?? undefined,
    };
  }

  private clampTheta(theta: number): number {
    return Math.max(this.minTheta, Math.min(this.maxTheta, theta));
  }

  private clampPhi(phi: number): number {
    return Math.max(this.minPhi, Math.min(this.maxPhi, phi));
  }

  private clampDistance(distance: number): number {
    const r = this.bounds?.radius;
    const baseMin = r ? r * 0.5 : 0.1;
    const baseMax = r ? r * 8.0 : 100;
    const fitD = this.cameraFitFill !== null ? this.initialDistance : null;
    const minD = this.followActive
      ? 0.01
      : (this.minDistanceLimit ??
        (fitD !== null ? Math.min(baseMin, fitD * 0.5) : baseMin));
    const maxD =
      this.maxDistanceLimit ??
      (fitD !== null ? Math.max(baseMax, fitD * 2.0) : baseMax);
    return Math.max(minD, Math.min(maxD, distance));
  }

  public setCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
  ): void {
    if (thetaDeg !== undefined) {
      this.targetTheta = this.clampTheta((thetaDeg * Math.PI) / 180);
    }
    if (phiDeg !== undefined) {
      this.targetPhi = this.clampPhi((phiDeg * Math.PI) / 180);
    }
    if (distance !== undefined && distance > 0) {
      this.targetDistance = this.clampDistance(distance);
      this.userAdjustedDistance = true;
    }
    if (zoom !== undefined && zoom > 0) {
      this.targetDistance = this.clampDistance(
        (this.bounds.radius * 2.5) / zoom,
      );
      this.userAdjustedDistance = true;
    }
  }

  /** Clamps a raw `setInitialCamera` distance/zoom against current bounds. */
  private resolveRequestedInitialDistance(req: {
    distance?: number;
    zoom?: number;
  }): number {
    // Mirrors `setCamera`: zoom (when given) wins over distance.
    const raw =
      req.zoom !== undefined
        ? (this.bounds.radius * 2.5) / req.zoom
        : (req.distance ?? this.bounds.radius * 2.5);
    return this.clampDistance(raw);
  }

  public setInitialCamera(
    thetaDeg?: number,
    phiDeg?: number,
    distance?: number,
    zoom?: number,
  ): void {
    this.setCamera(thetaDeg, phiDeg, distance, zoom);
    if (thetaDeg !== undefined) {
      this.initialTheta = this.currTheta = this.targetTheta;
    }
    if (phiDeg !== undefined) {
      this.initialPhi = this.currPhi = this.targetPhi;
    }
    const hasDist = Boolean((distance && distance > 0) || (zoom && zoom > 0));
    this.customDistance = hasDist;
    this.userAdjustedDistance = false;
    this.requestedInitialDistance = hasDist
      ? {
          distance: distance && distance > 0 ? distance : undefined,
          zoom: zoom && zoom > 0 ? zoom : undefined,
        }
      : null;
    const autoDist = this.defaultAutoDistance(
      this.initialTheta,
      this.initialPhi,
    );
    this.initialDistance =
      this.currDistance =
      this.targetDistance =
        hasDist
          ? this.targetDistance
          : this.cameraFitFill !== null && this.distanceMode !== 'absolute'
            ? this.clampFitDistance(autoDist)
            : this.clampDistance(autoDist);
    if (this.gl && (this.meshes.length > 0 || this.backdropMeshes.length > 0)) {
      this.update(0);
      this.render();
    }
  }

  public resetCamera(): void {
    this.followTarget = null;
    this.followActive = false;
    this.userAdjustedDistance = false;
    this.targetTheta = this.clampTheta(this.initialTheta);
    this.targetPhi = this.clampPhi(this.initialPhi);
    const raw =
      this.initialDistance ??
      this.defaultAutoDistance(this.initialTheta, this.initialPhi);
    this.targetDistance =
      this.cameraFitFill !== null &&
      !this.customDistance &&
      this.distanceMode !== 'absolute'
        ? this.clampFitDistance(raw)
        : this.clampDistance(raw);
    this.customTarget = this.initialCustomTarget
      ? [...this.initialCustomTarget]
      : null;
    this.turntableRotation = 0;
    this.updateTurntableMatrix();
  }

  public projectPointToScreen(
    worldPos: [number, number, number],
    normal?: [number, number, number],
  ): {x: number; y: number; z: number; visible: boolean} {
    const vp = mat4Create();
    mat4Multiply(vp, this.projMatrix, this.viewMatrix);
    const xform = (
      m: Float32Array,
      v: [number, number, number],
      w = 1,
    ): [number, number, number, number] => [
      m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * w,
      m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * w,
      m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * w,
      m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * w,
    ];
    const rm = this.modelRootMatrix;
    const [wx, wy, wz] = rm ? xform(rm, worldPos) : worldPos;
    const [nx, ny, nz] = normal
      ? rm
        ? xform(rm, normal, 0)
        : normal
      : [0, 0, 0];
    const [clipX, clipY, clipZ, clipW] = xform(vp, [wx, wy, wz]);

    if (clipW <= 0.0001) {
      return {x: 0, y: 0, z: 1, visible: false};
    }

    const ndcX = clipX / clipW;
    const ndcY = clipY / clipW;
    const ndcZ = clipZ / clipW;

    const rect = this.canvas.getBoundingClientRect();
    const width =
      rect.width || this.canvas.clientWidth || this.canvas.width || 300;
    const height =
      rect.height || this.canvas.clientHeight || this.canvas.height || 150;

    const screenX = (ndcX * 0.5 + 0.5) * width;
    const screenY = (-ndcY * 0.5 + 0.5) * height;

    let visible =
      ndcX >= -1.1 &&
      ndcX <= 1.1 &&
      ndcY >= -1.1 &&
      ndcY <= 1.1 &&
      ndcZ >= -1.0 &&
      ndcZ <= 1.0;

    if (visible && normal) {
      const [eyeX, eyeY, eyeZ] = getOrbitEye(this);
      const eyeToPoint = [wx - eyeX, wy - eyeY, wz - eyeZ];
      const dot = nx * eyeToPoint[0] + ny * eyeToPoint[1] + nz * eyeToPoint[2];
      if (dot > 0.05) {
        visible = false;
      }
    }

    return {x: screenX, y: screenY, z: ndcZ, visible};
  }

  public setSelectedMesh(meshName: string): void {
    this.setSelectedMeshes([meshName]);
  }

  /** Highlights every mesh named in `names` (multi-select). */
  public setSelectedMeshes(names: readonly string[]): void {
    this.selectedMeshNames = new Set(names.filter(Boolean));
  }

  getSelectedMesh(): string {
    return [...this.selectedMeshNames][0] || '';
  }

  private setupEvents(): void {
    const c = this.canvas;
    const now = nowMs;

    this.onEvt(c, 'contextmenu', (e: MouseEvent) => e.preventDefault());

    this.onEvt(c, 'pointerdown', (e: PointerEvent) => {
      if (!this.interactive) return;
      this.isPointerDown = true;
      this.lastInteractionTime = now();
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.totalDragDist = 0;
      this.activePointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
      this.isPanning =
        e.button === 2 || e.shiftKey || this.activePointers.size === 2;
      c.setPointerCapture(e.pointerId);
    });

    this.onEvt(c, 'pointermove', (e: PointerEvent) => {
      if (!this.isPointerDown || !this.interactive) return;
      this.lastInteractionTime = now();
      const prev = this.activePointers.get(e.pointerId) || {
        x: this.lastPointerX,
        y: this.lastPointerY,
      };
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this.activePointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.totalDragDist += Math.hypot(dx, dy);

      if (
        !this.followActive &&
        (this.isPanning ||
          e.button === 2 ||
          e.shiftKey ||
          this.activePointers.size === 2)
      ) {
        const right = [
          this.viewMatrix[0],
          this.viewMatrix[4],
          this.viewMatrix[8],
        ];
        const up = [this.viewMatrix[1], this.viewMatrix[5], this.viewMatrix[9]];
        const target = this.customTarget
          ? [...this.customTarget]
          : [...this.bounds.center];
        const factor =
          (this.currDistance / Math.max(c.clientHeight || 300, 1)) * 1.5;
        target[0] += (-dx * right[0] + dy * up[0]) * factor;
        target[1] += (-dx * right[1] + dy * up[1]) * factor;
        target[2] += (-dx * right[2] + dy * up[2]) * factor;
        this.customTarget = target as [number, number, number];
      } else {
        this.targetTheta = this.clampTheta(this.targetTheta - dx * 0.008);
        this.targetPhi = this.clampPhi(this.targetPhi + dy * 0.008);
      }
    });

    this.onEvt(c, 'pointerup', (e: PointerEvent) => {
      this.lastInteractionTime = now();
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size === 0) {
        this.isPointerDown = false;
        this.isPanning = false;
      } else if (this.activePointers.size === 1) {
        this.isPanning = false;
      }
      try {
        c.releasePointerCapture(e.pointerId);
      } catch (_) {}

      // Gesture disambiguation: drag >= 5px suppresses click, < 5px performs tap & mesh pick
      if (this.totalDragDist < 5 && e.button === 0) {
        const rect = c.getBoundingClientRect();
        const clickX = Math.floor(
          (e.clientX - rect.left) * (c.width / Math.max(rect.width, 1)),
        );
        const clickY = Math.floor(
          (e.clientY - rect.top) * (c.height / Math.max(rect.height, 1)),
        );
        this.performMeshPick(clickX, clickY, true);
      }
    });

    this.onEvt(
      c,
      'wheel',
      (e: WheelEvent) => {
        if (!this.interactive) return;
        e.preventDefault();
        this.lastInteractionTime = now();
        const factor = Math.exp(e.deltaY * 0.001);
        this.targetDistance = this.clampDistance(this.targetDistance * factor);
        this.userAdjustedDistance = true;
      },
      {passive: false},
    );

    // Event-driven programmatic camera control
    this.onEvt(this.container, 'setCamera', (e: any) => {
      const d = e.detail || {};
      if (d.reset) {
        this.resetCamera();
      } else {
        this.setCamera(d.theta, d.phi, d.distance, d.zoom);
      }
    });

    this.onEvt(this.container, 'resetCamera', () => this.resetCamera());

    // Keyboard navigation for accessibility (WCAG 2.1.1 Keyboard Accessible)
    if (c.tabIndex !== undefined && c.tabIndex < 0) {
      c.tabIndex = 0;
    }
    if (!c.getAttribute?.('role')) {
      c.setAttribute?.('role', 'region');
    }
    if (!c.getAttribute?.('aria-label')) {
      c.setAttribute?.('aria-label', 'Interactive 3D model viewport');
    }

    this.onEvt(c, 'keydown', (e: KeyboardEvent) => {
      if (!this.interactive) return;
      switch (e.key) {
        case 'ArrowLeft':
          this.targetTheta = this.clampTheta(this.targetTheta - 0.1);
          break;
        case 'ArrowRight':
          this.targetTheta = this.clampTheta(this.targetTheta + 0.1);
          break;
        case 'ArrowUp':
          this.targetPhi = this.clampPhi(this.targetPhi + 0.08);
          break;
        case 'ArrowDown':
          this.targetPhi = this.clampPhi(this.targetPhi - 0.08);
          break;
        case '+':
        case '=':
          this.targetDistance = this.clampDistance(this.targetDistance * 0.9);
          this.userAdjustedDistance = true;
          break;
        case '-':
        case '_':
          this.targetDistance = this.clampDistance(this.targetDistance * 1.1);
          this.userAdjustedDistance = true;
          break;
        case 'Home':
          this.resetCamera();
          break;
        default:
          return;
      }
      this.lastInteractionTime = now();
      e.preventDefault();
    });
  }

  private teardownEvents(): void {
    for (const [t, evt, fn] of this.evts.splice(0)) {
      t.removeEventListener?.(evt, fn);
    }
  }

  public raycastFromScreenPoint(
    clientX: number,
    clientY: number,
  ): HitDetail | null {
    const c = this.canvas;
    const rect = c.getBoundingClientRect();
    const w = c.width || 300;
    const h = c.height || 300;
    const canvasX =
      rect.width > 0
        ? Math.floor((clientX - rect.left) * (w / rect.width))
        : Math.floor(clientX);
    const canvasY =
      rect.height > 0
        ? Math.floor((clientY - rect.top) * (h / rect.height))
        : Math.floor(clientY);
    return this.performMeshPick(canvasX, canvasY, false);
  }

  private performMeshPick(
    canvasX: number,
    canvasY: number,
    emit = true,
  ): HitDetail | null {
    if (this.meshes.length === 0) return null;
    const gl = this.gl;
    const w = Math.max(1, this.canvas.width || 300);
    const h = Math.max(1, this.canvas.height || 300);
    canvasX = this.mapStereoPickX(canvasX, w);
    const vp = mat4Create();
    mat4Multiply(vp, this.projMatrix, this.viewMatrix);

    let candidateMeshes: MeshGpu[] = [];
    const clampedX = Math.max(0, Math.min(w - 1, canvasX));
    const readY = Math.max(0, Math.min(h - 1, h - 1 - canvasY));
    const pickSection = resolveSectionPlane(this);
    const pickHasCap = resolveSectionCapColor(this) !== null;
    const meshAllowsCap = (m: MeshGpu): boolean =>
      m.extras?.['sectionCap'] !== false &&
      m.extras?.['xr']?.['sectionCap'] !== false &&
      (m as {userData?: Record<string, unknown>}).userData?.['sectionCap'] !==
        false;

    if (this.pickFbo && gl && !this.xrSessionActive) {
      if (this.pickFboWidth !== w || this.pickFboHeight !== h) {
        this.resizePickingFbo(w, h);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFbo);
      gl.viewport(0, 0, w, h);
      gl.enable(gl.DEPTH_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      gl.useProgram(this.pickProg);
      const pickEye = getOrbitEye(this);
      if (pickSection && this.uPick.uSectionPlane) {
        gl.uniform4f(
          this.uPick.uSectionPlane,
          pickSection.normal[0],
          pickSection.normal[1],
          pickSection.normal[2],
          pickSection.constant,
        );
      }

      for (let i = 0; i < this.meshes.length; i++) {
        const mesh = this.meshes[i] as any;
        // Plugin overlays (handles, particles, strokes) are not pickable.
        if (mesh.visible === false || mesh.isPluginMesh) continue;
        const id = i + 1;
        const r = (id & 0xff) / 255.0;
        const g = ((id >> 8) & 0xff) / 255.0;
        const b = ((id >> 16) & 0xff) / 255.0;
        gl.uniform4f(this.uPick.uColorId, r, g, b, 1.0);
        const clipPick = pickSection !== null;
        if (this.uPick.uSectionEnabled) {
          gl.uniform1i(this.uPick.uSectionEnabled, clipPick ? 1 : 0);
        }
        const allowCap = clipPick && pickHasCap && meshAllowsCap(mesh);

        mat4Multiply(this.modelMatrix, this.modelRootMatrix, mesh.transform);
        // Cut-away walls are invisible, so taps pass through to the rooms.
        if (
          this.cutawayEnabled &&
          isMeshCutAway(mesh, this.modelMatrix, pickEye[0], pickEye[1], pickEye[2])
        ) {
          continue;
        }
        const instMats: Float32Array | undefined = mesh.instanceMatrices;
        if (instMats && instMats.length >= 16) {
          const instCount = instMats.length >> 4;
          const instModel = mat4Create();
          for (const prim of mesh.primitives) {
            const primCap =
              allowCap &&
              prim.alphaMode !== 'BLEND' &&
              !(prim as {isTransmissive?: boolean}).isTransmissive;
            gl.bindVertexArray(prim.vao);
            for (let inst = 0; inst < instCount; inst++) {
              mat4Multiply(
                instModel,
                this.modelMatrix,
                instMats.subarray(inst * 16, inst * 16 + 16),
              );
              mat4Multiply(this.mvpMatrix, vp, instModel);
              gl.uniformMatrix4fv(this.uPick.uMVP, false, this.mvpMatrix);
              if (this.uPick.uModel) {
                gl.uniformMatrix4fv(this.uPick.uModel, false, instModel);
              }
              drawPrim(gl, prim, instModel, primCap);
            }
          }
        } else {
          mat4Multiply(this.mvpMatrix, vp, this.modelMatrix);
          gl.uniformMatrix4fv(this.uPick.uMVP, false, this.mvpMatrix);
          if (this.uPick.uModel) {
            gl.uniformMatrix4fv(this.uPick.uModel, false, this.modelMatrix);
          }

          for (const prim of mesh.primitives) {
            const primCap =
              allowCap &&
              prim.alphaMode !== 'BLEND' &&
              !(prim as {isTransmissive?: boolean}).isTransmissive;
            gl.bindVertexArray(prim.vao);
            drawPrim(gl, prim, this.modelMatrix, primCap);
          }
        }
      }

      const pixel = new Uint8Array(4);
      gl.readPixels(clampedX, readY, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      const pickedId = pixel[0] + (pixel[1] << 8) + (pixel[2] << 16);
      if (pickedId > 0 && pickedId <= this.meshes.length) {
        candidateMeshes = [this.meshes[pickedId - 1]];
      }
    }

    if (candidateMeshes.length === 0) {
      candidateMeshes = this.meshes.filter((m) => (m as any).visible !== false);
    }

    let bestHitMesh: MeshGpu | null = null;
    let bestHitDistance = Infinity;
    let bestHitPoint: [number, number, number] = [0, 0, 0];
    let bestHitNormal: [number, number, number] = [0, 1, 0];

    const [eyeX, eyeY, eyeZ] = getOrbitEye(this);

    const baseModelMat = mat4Create();
    for (const hitMesh of candidateMeshes) {
      mat4Multiply(baseModelMat, this.modelRootMatrix, hitMesh.transform);
      const instMats = hitMesh.instanceMatrices;
      const instCount =
        instMats && instMats.length >= 16 ? instMats.length >> 4 : 1;

      for (let inst = 0; inst < instCount; inst++) {
        if (instMats && instMats.length >= 16) {
          mat4Multiply(
            this.modelMatrix,
            baseModelMat,
            instMats.subarray(inst * 16, inst * 16 + 16),
          );
        } else {
          this.modelMatrix.set(baseModelMat);
        }
        mat4Multiply(this.mvpMatrix, vp, this.modelMatrix);

        const invMvp = mat4Create();
        if (!mat4Invert(invMvp, this.mvpMatrix)) continue;

        const ndcX = ((clampedX + 0.5) / w) * 2.0 - 1.0;
        const ndcY = ((readY + 0.5) / h) * 2.0 - 1.0;

        const nearP: [number, number, number] = [0, 0, 0];
        const farP: [number, number, number] = [0, 0, 0];
        unprojectPoint(nearP, ndcX, ndcY, -1.0, invMvp);
        unprojectPoint(farP, ndcX, ndcY, 1.0, invMvp);

        const rdX = farP[0] - nearP[0];
        const rdY = farP[1] - nearP[1];
        const rdZ = farP[2] - nearP[2];
        const rdLen = Math.hypot(rdX, rdY, rdZ) || 1.0;
        const dirX = rdX / rdLen,
          dirY = rdY / rdLen,
          dirZ = rdZ / rdLen;

        const outHit: RayHit = {
          distance: Infinity,
          point: [0, 0, 0],
          normal: [0, 1, 0],
        };

        const clipHit =
          pickSection !== null &&
          !(hitMesh as {isPluginMesh?: boolean}).isPluginMesh;
        const hitAllowCap = clipHit && pickHasCap && meshAllowsCap(hitMesh);
        const triHit: RayHit = {
          distance: Infinity,
          point: [0, 0, 0],
          normal: [0, 1, 0],
        };
        const m = this.modelMatrix;

        for (const prim of hitMesh.primitives) {
          if (!prim.positions) continue;
          const primCap =
            hitAllowCap &&
            prim.alphaMode !== 'BLEND' &&
            !(prim as {isTransmissive?: boolean}).isTransmissive;
          const cullBack = prim.doubleSided === false && !primCap;
          const pos = prim.positions;
          const idx = prim.indices;
          const numTriangles = idx
            ? Math.floor(idx.length / 3)
            : Math.floor(pos.length / 9);

          for (let t = 0; t < numTriangles; t++) {
            const i0 = (idx ? idx[t * 3] : t * 3) * 3;
            const i1 = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
            const i2 = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
            triHit.distance = outHit.distance;

            if (
              rayIntersectsTriangle(
                nearP[0],
                nearP[1],
                nearP[2],
                dirX,
                dirY,
                dirZ,
                pos[i0],
                pos[i0 + 1],
                pos[i0 + 2],
                pos[i1],
                pos[i1 + 1],
                pos[i1 + 2],
                pos[i2],
                pos[i2 + 1],
                pos[i2 + 2],
                triHit,
                1e-4,
                cullBack,
              )
            ) {
              if (clipHit && pickSection) {
                const lx = triHit.point[0];
                const ly = triHit.point[1];
                const lz = triHit.point[2];
                const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
                const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
                const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
                if (
                  wx * pickSection.normal[0] +
                    wy * pickSection.normal[1] +
                    wz * pickSection.normal[2] >
                  pickSection.constant
                ) {
                  continue;
                }
              }
              outHit.distance = triHit.distance;
              outHit.point = [
                triHit.point[0],
                triHit.point[1],
                triHit.point[2],
              ];
              outHit.normal = [
                triHit.normal[0],
                triHit.normal[1],
                triHit.normal[2],
              ];
            }
          }
        }

        if (isFinite(outHit.distance)) {
          const lx = outHit.point[0],
            ly = outHit.point[1],
            lz = outHit.point[2];
          const m = this.modelMatrix;
          const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
          const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
          const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];

          const viewDirX = wx - eyeX,
            viewDirY = wy - eyeY,
            viewDirZ = wz - eyeZ;
          const dist = Math.hypot(viewDirX, viewDirY, viewDirZ);
          if (dist < bestHitDistance) {
            mat3NormalFromMat4(this.normalMatrix, this.modelMatrix);
            const nm = this.normalMatrix;
            const lnx = outHit.normal[0],
              lny = outHit.normal[1],
              lnz = outHit.normal[2];
            let wnx = nm[0] * lnx + nm[3] * lny + nm[6] * lnz;
            let wny = nm[1] * lnx + nm[4] * lny + nm[7] * lnz;
            let wnz = nm[2] * lnx + nm[5] * lny + nm[8] * lnz;
            const wnLen = Math.hypot(wnx, wny, wnz) || 1.0;
            wnx /= wnLen;
            wny /= wnLen;
            wnz /= wnLen;

            if (wnx * viewDirX + wny * viewDirY + wnz * viewDirZ > 0) {
              wnx = -wnx;
              wny = -wny;
              wnz = -wnz;
            }

            const r3 = (v: number) => Math.round(v * 1000) / 1000;
            bestHitMesh = hitMesh;
            bestHitDistance = r3(dist);
            bestHitPoint = [r3(wx), r3(wy), r3(wz)];
            bestHitNormal = [r3(wnx), r3(wny), r3(wnz)];
          }
        }
      }
    }

    if (!bestHitMesh) return null;

    const meshIndex = this.meshes.indexOf(bestHitMesh);
    const detail: HitDetail = {
      meshIndex,
      meshName: bestHitMesh.name,
      nodeIndex: bestHitMesh.nodeIndex,
      distance: bestHitDistance,
      hitPoint: bestHitPoint,
      normal: bestHitNormal,
      screenX: canvasX,
      screenY: canvasY,
    };

    if (emit) {
      for (const plugin of registeredPlugins) {
        plugin.onMeshSelect?.(this, detail);
      }
      if (this.opts.onMeshClick) {
        this.opts.onMeshClick(detail);
      }
      if (
        typeof CustomEvent !== 'undefined' &&
        typeof this.container.dispatchEvent === 'function'
      ) {
        this.container.dispatchEvent(
          new CustomEvent('meshClick', {
            bubbles: true,
            detail,
          }),
        );
      }
    }
    return detail;
  }

  public stereoSBS = false;

  /**
   * Maps a canvas X coordinate inside one Stereo SBS eye half onto the
   * equivalent full-canvas X for picking. Each eye uses the same vertical FOV
   * at half the aspect ratio, so eye NDC `n` lands at full-canvas NDC `n / 2`.
   * The ±32 mm eye offset is ignored (sub-pixel at typical viewing distances).
   * Returns `canvasX` unchanged outside inline SBS rendering.
   */
  private mapStereoPickX(canvasX: number, fullW: number): number {
    if (!this.stereoSBS || this.xrSessionActive || fullW < 2) return canvasX;
    const halfW = Math.max(1, Math.floor(fullW * 0.5));
    const inRight = canvasX >= halfW;
    const eyeX = inRight ? canvasX - halfW : canvasX;
    const eyeW = inRight ? Math.max(1, fullW - halfW) : halfW;
    const eyeNdc = ((eyeX + 0.5) / eyeW) * 2 - 1;
    return Math.floor((eyeNdc * 0.5 + 1) * 0.5 * fullW);
  }

  public setStereoSBS(enabled: boolean): void {
    this.stereoSBS = Boolean(enabled);
    if (!this.xrSessionActive) {
      this.syncCameraMatrices();
      this.render();
    }
  }

  private syncCameraMatrices(): void {
    const aspect =
      Math.max(1, this.canvas.width || 1) /
      Math.max(1, this.canvas.height || 1);
    const farPlane =
      this.backdropMeshes.length > 0
        ? Math.max(this.bounds.radius * 20, 120)
        : Math.max(this.bounds.radius * 20, 10);
    mat4Perspective(this.projMatrix, this.fov, aspect, 0.1, farPlane);

    const c = this.followTarget || this.customTarget || this.bounds.center;
    mat4LookAt(this.viewMatrix, getOrbitEye(this), c, [0, 1, 0]);
    mat4Multiply(this.mvpMatrix, this.projMatrix, this.viewMatrix);
    mat3NormalFromMat4(this.normalMatrix, this.modelMatrix);
  }

  public resize(): void {
    const dpr = Math.min(
      (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1,
      clampPos(this.maxDpr),
    );
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width * dpr));
    const h = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.resizePickingFbo(w, h);
      this.refreshAutoFitDistance(false);
      if (!this.xrSessionActive) {
        this.syncCameraMatrices();
      }
    } else if (!this.xrSessionActive && this.projMatrix[0] === 0) {
      this.syncCameraMatrices();
    }
  }

  public getGLContext(): WebGL2RenderingContext {
    return this.gl;
  }

  public setXRSessionActive(active: boolean): void {
    const wasActive = this.xrSessionActive;
    this.xrSessionActive = active;
    if (wasActive && !active) {
      this.xrDepthState.enabled = false;
      for (const plugin of registeredPlugins) {
        plugin.onXRSessionEnd?.(this);
      }
      this.lastTime = nowMs();
      this.updateTurntableMatrix();
      if (this.isVisible) {
        try {
          this.resize();
          this.syncCameraMatrices();
          this.render();
        } catch (err) {
          // Never let a post-session redraw abort WebXR session teardown.
          this.reportRenderError(err);
        }
      }
    }
  }

  private renderErrorReported = false;

  /** Logs the first per-frame render error once so failures stay debuggable. */
  private reportRenderError(err: unknown): void {
    if (this.renderErrorReported) return;
    this.renderErrorReported = true;
    if (typeof console !== 'undefined') {
      console.warn('[three-live] render frame failed:', err);
    }
  }

  public stepXRUpdate(dt: number): void {
    for (const plugin of registeredPlugins) {
      plugin.onUpdate?.(this, dt);
    }
  }

  /** Set by `stepFrame()`: frames advance only when the host steps them. */
  private manualClock = false;

  /** This frame renders in WebGL2 even when a WebGPU accelerator is loaded. */
  gpuBypass = false;

  /**
   * Advances animations, plugins, and simulation by `dtSeconds` and renders
   * synchronously, without `requestAnimationFrame`. The first call stops the
   * automatic render loop so frames stay deterministic.
   */
  stepFrame(dtSeconds = 1 / 60): void {
    this.manualClock = true;
    this.stop();
    const dt = Number.isFinite(dtSeconds)
      ? Math.min(Math.max(dtSeconds, 0), 1)
      : 0;
    this.resize();
    this.update(dt);
    this.render();
  }

  public start(): void {
    if (this.animFrameId !== null || this.manualClock) return;
    this.lastTime = nowMs();
    const renderLoop = (time: number) => {
      if (this.animFrameId === null) return;
      const dt = Math.min(Math.max((time - this.lastTime) / 1000, 0), 0.1);
      this.lastTime = time;

      if (this.isVisible && !this.xrSessionActive) {
        try {
          this.resize();
          this.update(dt);
          this.render();
        } catch (err) {
          // Keep animation loop alive across transient plugin/context errors.
          this.reportRenderError(err);
        }
      }
      if (this.animFrameId !== null) {
        this.animFrameId = requestAnimationFrame(renderLoop);
      }
    };
    this.animFrameId = requestAnimationFrame(renderLoop);
  }

  public stop(): void {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  public setAutoRotate(enabled: boolean): void {
    this.autoRotate = enabled;
  }

  public getAutoRotate(): boolean {
    return this.autoRotate;
  }

  public setAutoRotateSpeed(speed: number): void {
    this.autoRotateSpeed = speed;
  }

  public getAutoRotateSpeed(): number {
    return this.autoRotateSpeed;
  }

  public setAutoRotateDelay(ms: number): void {
    this.autoRotateDelay = Math.max(0, Number(ms) || 0);
  }

  public getAutoRotateDelay(): number {
    return this.autoRotateDelay;
  }

  public resetTurntableRotation(theta = 0): void {
    this.turntableRotation = Number(theta) || 0;
    this.updateTurntableMatrix();
    this.render();
  }

  private updateTurntableMatrix(): void {
    const cosA = Math.cos(this.turntableRotation);
    const sinA = Math.sin(this.turntableRotation);
    const [cx, , cz] = this.bounds.center;
    this.modelRootMatrix.set([
      cosA,
      0,
      -sinA,
      0,
      0,
      1,
      0,
      0,
      sinA,
      0,
      cosA,
      0,
      cx - (cosA * cx + sinA * cz),
      0,
      cz - (-sinA * cx + cosA * cz),
      1,
    ]);
  }

  public setVisible(visible: boolean): void {
    this.isVisible = visible;
  }

  private update(dt: number): void {
    for (const plugin of registeredPlugins) {
      plugin.onUpdate?.(this, dt);
    }

    const now = nowMs();
    if (
      !this.isPointerDown &&
      this.autoRotate &&
      now - this.lastInteractionTime >= this.autoRotateDelay
    ) {
      const bMin = this.bounds.min,
        bMax = this.bounds.max,
        [cx, , cz] = this.bounds.center,
        [ex, ey, ez] = getOrbitEye(this);
      if (
        !bMin ||
        ey < bMin[1] - 0.15 ||
        ey > bMax[1] + 0.15 ||
        Math.hypot(ex - cx, ez - cz) >=
          Math.hypot(bMax[0] - bMin[0], bMax[2] - bMin[2]) * 0.5 + 0.15
      ) {
        this.turntableRotation += this.autoRotateSpeed * dt;
        this.updateTurntableMatrix();
        for (const plugin of registeredPlugins) {
          plugin.onCameraChange?.(this, this.container);
        }
      }
    }
    this.currTheta += (this.targetTheta - this.currTheta) * 0.12;
    this.currPhi += (this.targetPhi - this.currPhi) * 0.12;
    this.currDistance += (this.targetDistance - this.currDistance) * 0.12;

    this.syncCameraMatrices();

    // Telemetry emission (cameraChange)
    const thetaDeg = Math.round(
      ((((this.currTheta * 180) / Math.PI) % 360) + 360) % 360,
    );
    const phiDeg = Math.round((this.currPhi * 180) / Math.PI);
    const zoom =
      Math.round(((this.bounds.radius * 2.5) / this.currDistance) * 100) / 100;

    if (
      Math.abs(thetaDeg - this.lastReportedTheta) >= 1 ||
      Math.abs(phiDeg - this.lastReportedPhi) >= 1 ||
      Math.abs(zoom - this.lastReportedZoom) >= 0.02
    ) {
      this.lastReportedTheta = thetaDeg;
      this.lastReportedPhi = phiDeg;
      this.lastReportedZoom = zoom;

      const detail = {
        theta: thetaDeg,
        phi: phiDeg,
        zoom,
        distance: Math.round(this.currDistance * 100) / 100,
      };
      this.opts.onCameraChange?.(detail);
      if (typeof CustomEvent !== 'undefined') {
        this.container.dispatchEvent?.(
          new CustomEvent('cameraChange', {bubbles: true, detail}),
        );
      }
    }
  }

  public xrDepthState: {
    enabled: boolean;
    texture: WebGLTexture | null;
    uvTransform: Float32Array;
    rawValueToMeters: number;
    format?: 0 | 1;
    /** `'texture-array'` for per-eye GPU depth layers (e.g. Quest 3). */
    textureType?: 'texture' | 'texture-array';
    /** Array layer to sample when `textureType` is `'texture-array'`. */
    layer?: number;
    /**
     * Near/far planes of non-linear (projected) GPU depth. When `depthFar >
     * depthNear`, samples are linearized instead of scaled by
     * `rawValueToMeters`.
     */
    depthNear?: number;
    depthFar?: number;
    /**
     * World-to-clip matrix of the depth camera. When set, fragments are
     * reprojected into the depth camera instead of using `uvTransform`.
     */
    depthViewProj?: Float32Array | null;
  } = {
    enabled: false,
    texture: null,
    uvTransform: mat4Create(),
    rawValueToMeters: 0.001,
    format: 0,
  };

  onBeforeRenderXRView?: (xrView: any) => void;

  renderXRView(
    xrView: {
      transform?: {
        inverse?: {matrix?: Float32Array};
        position?: {x: number; y: number; z: number};
      };
      projectionMatrix?: Float32Array;
      eye?: string;
    },
    placementMatrix?: Float32Array | null,
    isPlaced?: boolean,
    viewport?: [number, number, number, number],
    isAR = true,
    viewIndex = 0,
  ): void {
    if (this.onBeforeRenderXRView) {
      this.onBeforeRenderXRView(xrView);
    }
    const viewMatrix = xrView?.transform?.inverse?.matrix || this.viewMatrix;
    const projMatrix = xrView?.projectionMatrix || this.projMatrix;
    const pos = xrView?.transform?.position;
    const eyePos: [number, number, number] = pos
      ? [pos.x, pos.y, pos.z]
      : [0, 1.6, 0];
    if (placementMatrix) {
      this.modelRootMatrix.set(placementMatrix);
    }
    this.render({
      viewMatrix,
      projMatrix,
      eyePos,
      viewport,
      eye: (xrView?.eye as 'left' | 'right' | 'none') || 'none',
      clear: viewIndex > 0 ? false : xrView?.eye !== 'right',
      isAR,
    });
  }

  render(xrOverride?: {
    viewMatrix: Float32Array;
    projMatrix: Float32Array;
    eyePos: [number, number, number];
    viewport?: [number, number, number, number];
    eye?: 'left' | 'right' | 'none';
    clear?: boolean;
    isAR?: boolean;
  }): void {
    if (this.contextLost) return;
    if (!xrOverride && this.stereoSBS) {
      const fullW = Math.max(2, this.canvas.width || 2);
      const fullH = Math.max(1, this.canvas.height || 1);
      const halfW = Math.max(1, Math.floor(fullW * 0.5));
      const rightW = Math.max(1, fullW - halfW);
      const farPlane =
        this.backdropMeshes.length > 0
          ? Math.max(this.bounds.radius * 20, 120)
          : Math.max(this.bounds.radius * 20, 10);
      const c = this.followTarget || this.customTarget || this.bounds.center;
      const [baseEyeX, baseEyeY, baseEyeZ] = getOrbitEye(this);
      const rightVecX = Math.cos(this.currTheta);
      const rightVecZ = -Math.sin(this.currTheta);
      const halfIpd = 0.032;
      for (const s of [-1, 1] as const) {
        const eyeProj = mat4Create();
        const eyeView = mat4Create();
        const eyeW = s < 0 ? halfW : rightW;
        const eyePos: [number, number, number] = [
          baseEyeX + s * rightVecX * halfIpd,
          baseEyeY,
          baseEyeZ + s * rightVecZ * halfIpd,
        ];
        mat4Perspective(eyeProj, this.fov, eyeW / fullH, 0.1, farPlane);
        mat4LookAt(
          eyeView,
          eyePos,
          [
            c[0] + s * rightVecX * halfIpd * 0.25,
            c[1],
            c[2] + s * rightVecZ * halfIpd * 0.25,
          ],
          [0, 1, 0],
        );
        this.render({
          viewMatrix: eyeView,
          projMatrix: eyeProj,
          eyePos,
          viewport: [s < 0 ? 0 : halfW, 0, eyeW, fullH],
          eye: s < 0 ? 'left' : 'right',
          clear: s < 0,
          isAR: false,
        });
      }
      this.gl.viewport(0, 0, fullW, fullH);
      return;
    }

    const gl = this.gl;
    const [vpX, vpY, vpW, vpH] = xrOverride?.viewport || [
      0,
      0,
      this.canvas.width,
      this.canvas.height,
    ];
    gl.viewport(vpX, vpY, vpW, vpH);
    gl.enable(gl.DEPTH_TEST);
    if (!xrOverride || xrOverride.clear !== false) {
      const cc = xrOverride?.isAR ? [0, 0, 0, 0] : this.clearColor;
      gl.clearColor(cc[0], cc[1], cc[2], cc[3]);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }

    const vp = mat4Create();
    const activeView = xrOverride?.viewMatrix ?? this.viewMatrix;
    this.activeViewMatrix = activeView;
    const activeProj = xrOverride?.projMatrix ?? this.projMatrix;
    this.activeProjMatrix = activeProj;
    this.activeViewport = [vpX, vpY, Math.max(1, vpW), Math.max(1, vpH)];
    mat4Multiply(vp, activeProj, activeView);
    const reg = getSharedRegistry();
    const xrDepth = reg.xrDepthShader;

    const toneMode = toneMappingShaderIndex(this.toneMapping);

    const [eyeX, eyeY, eyeZ] = xrOverride
      ? xrOverride.eyePos
      : getOrbitEye(this);

    // `section-cap="solid"` caps (section-caps add-on) and dollhouse cutaways
    // draw in the WebGL2 pass. Decide before plugins run, so shadow maps see
    // the same backend (`willRenderScene` reads `gpuBypass`).
    const capRenderer = reg.sectionCapRenderer;
    const solidCaps =
      !!capRenderer &&
      resolveSectionCapMode(this) === 'solid' &&
      resolveSectionPlane(this) !== null;
    this.gpuBypass =
      solidCaps ||
      (this.cutawayEnabled && this.meshes.some((m) => resolveCutawayCached(m)));

    for (const plugin of registeredPlugins) {
      (plugin as any).onBeforeDrawScene?.(
        this,
        gl,
        vp,
        [eyeX, eyeY, eyeZ],
        toneMode,
      );
    }

    const numBackdrop = xrOverride?.isAR ? 0 : this.backdropMeshes.length;
    if (this.meshes.length === 0 && numBackdrop === 0) {
      reg.gpuSceneAccelerator?.hideLayer?.(this);
      return;
    }

    const currentEye = xrOverride?.eye || 'none';
    const clearPass = !xrOverride || xrOverride.clear !== false;
    // A bypassed WebGPU layer must not keep covering the WebGL2 canvas.
    if (this.gpuBypass) reg.gpuSceneAccelerator?.hideLayer?.(this);
    if (
      !this.xrSessionActive &&
      !solidCaps &&
      !(this.cutawayEnabled && this.meshes.some((m) => resolveCutawayCached(m))) &&
      reg.gpuSceneAccelerator?.renderScene(
        this,
        vp,
        activeProj,
        activeView,
        [eyeX, eyeY, eyeZ],
        toneMode,
        [vpX, vpY, vpW, vpH],
        currentEye,
        clearPass,
        Boolean(xrOverride?.isAR),
      )
    ) {
      if (clearPass && !this.skyboxTexture) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      for (const plugin of registeredPlugins) {
        if (plugin.name.includes('webgpu')) {
          plugin.onAfterRender?.(
            gl,
            this,
            vp,
            currentEye,
            [vpX, vpY, vpW, vpH],
            activeProj,
          );
        }
      }
      return;
    }
    let hasTransmissive = false;
    let hasRefraction = false;
    const sectionPlane = resolveSectionPlane(this);
    // Scene lights follow the model root (turntable / AR placement); resolve
    // once per frame instead of once per primitive in `bindLights`.
    this.frameLights = resolveWorldLights(this.lights, this.modelRootMatrix);
    const sectionCapColor = resolveSectionCapColor(this);
    const hasCutaway =
      this.cutawayEnabled && this.meshes.some((m) => resolveCutawayCached(m));
    const capHidden = hasCutaway
      ? (m: unknown) => {
          const mg = m as MeshGpu;
          if (!resolveCutawayCached(mg)) return false;
          if ((mg as {worldSpace?: boolean}).worldSpace === true) {
            return isMeshCutAway(mg, mg.transform, eyeX, eyeY, eyeZ);
          }
          mat4Multiply(this.modelMatrix, this.modelRootMatrix, mg.transform);
          return isMeshCutAway(mg, this.modelMatrix, eyeX, eyeY, eyeZ);
        }
      : undefined;
    const capMesh = (
      solidCaps && sectionPlane
        ? capRenderer!(this, sectionPlane, sectionCapColor, capHidden)
        : null
    ) as MeshGpu | null;
    const sceneList =
      numBackdrop > 0 ? [...this.backdropMeshes, ...this.meshes] : this.meshes;
    const renderList = capMesh ? [...sceneList, capMesh] : sceneList;
    const bindTex2D = (
      slot: number,
      tex: WebGLTexture | null,
      uSampler: WebGLUniformLocation | null,
      uHas: WebGLUniformLocation | null,
    ) => {
      if (tex) {
        gl.activeTexture(gl.TEXTURE0 + slot);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(uSampler, slot);
        gl.uniform1i(uHas, 1);
      } else {
        gl.uniform1i(uHas, 0);
      }
    };
    const drawPass = (transmissivePass: boolean) => {
      for (let i = 0; i < renderList.length; i++) {
        const mesh = renderList[i];
        if ((mesh as any).visible === false) continue;
        const isSelected = this.selectedMeshNames.has(mesh.name);

        if (
          i < numBackdrop ||
          (mesh as any).worldSpace === true ||
          mesh.name === '__xr_reticle__'
        ) {
          this.modelMatrix.set(mesh.transform);
        } else {
          mat4Multiply(this.modelMatrix, this.modelRootMatrix, mesh.transform);
          const bb =
            !xrOverride &&
            (mesh.extras?.xr?.billboard ??
              (mesh as any).userData?.xr?.billboard);
          if (bb) {
            const m = this.modelMatrix,
              sx = Math.hypot(m[0], m[1], m[2]) || 1,
              sy = Math.hypot(m[4], m[5], m[6]) || 1,
              sz = Math.hypot(m[8], m[9], m[10]) || 1,
              yOnly = bb === 'y' || bb === 'cylindrical' || bb === 'capsule',
              dx = eyeX - m[12],
              dz = eyeZ - m[14],
              dl = Math.hypot(dx, dz),
              bx = dl > 1e-5 ? dx / dl : 0,
              bz = dl > 1e-5 ? dz / dl : 1;
            m.set(
              yOnly
                ? [bz * sx, 0, -bx * sx, 0, 0, sy, 0, 0, bx * sz, 0, bz * sz]
                : [
                    activeView[0] * sx,
                    activeView[4] * sx,
                    activeView[8] * sx,
                    0,
                    activeView[1] * sy,
                    activeView[5] * sy,
                    activeView[9] * sy,
                    0,
                    activeView[2] * sz,
                    activeView[6] * sz,
                    activeView[10] * sz,
                  ],
            );
          }
        }
        // Dollhouse cutaway: hide camera-facing walls from the color pass (and
        // from the shadow pass too when `cutaway.castShadow === false`).
        if (
          this.cutawayEnabled &&
          i >= numBackdrop &&
          isMeshCutAway(mesh, this.modelMatrix, eyeX, eyeY, eyeZ)
        ) {
          continue;
        }
        mat4Multiply(this.mvpMatrix, vp, this.modelMatrix);
        mat3NormalFromMat4(mesh.normalMatrix, this.modelMatrix);

        const stereoMode =
          mesh.extras?.xr?.stereo || (mesh as any).userData?.xr?.stereo;
        let uvOffsetX = 0.0;
        let uvOffsetY = 0.0;
        let uvScaleX = 1.0;
        let uvScaleY = 1.0;
        if (stereoMode === 'sbs') {
          uvScaleX = 0.5;
          uvOffsetX = currentEye === 'right' ? 0.5 : 0.0;
        } else if (stereoMode === 'ou') {
          uvScaleY = 0.5;
          uvOffsetY = currentEye === 'right' ? 0.5 : 0.0;
        }

        for (const prim of mesh.primitives) {
          const isRefract = Boolean((prim as any).isTransmissive);
          const isBlend = prim.alphaMode === 'BLEND';
          const isTrans = isRefract || isBlend;
          if (!transmissivePass && isTrans) {
            hasTransmissive = true;
            if (isRefract) hasRefraction = true;
            continue;
          }
          if (transmissivePass && !isTrans) continue;
          if (isBlend) {
            gl.enable(gl.BLEND);
            (gl.blendFuncSeparate || gl.blendFunc)?.call(
              gl,
              gl.SRC_ALPHA,
              gl.ONE_MINUS_SRC_ALPHA,
              gl.ONE,
              gl.ONE_MINUS_SRC_ALPHA,
            );
            gl.depthMask?.(false);
          }

          const prog = prim.customProgram || this.renderProg;
          const u = prim.customUniforms || this.uRender;
          gl.useProgram(prog);
          gl.vertexAttrib3f(3, 0, 0, 0);
          gl.vertexAttrib4f?.(6, 1, 1, 1, 1);
          if (u.uInstanced) gl.uniform1i(u.uInstanced, 0);

          gl.uniform1i(u.uToneMapping, toneMode);
          gl.uniform1f(u.uEnvIntensity, this.envIntensity);
          if (u.uExposure) gl.uniform1f(u.uExposure, this.exposure);
          gl.uniform3f(u.uCameraPos, eyeX, eyeY, eyeZ);
          gl.uniform1f(u.uEmissive, isSelected ? 1.0 : 0.0);
          gl.uniformMatrix4fv(u.uMVP, false, this.mvpMatrix);
          gl.uniformMatrix4fv(u.uModel, false, this.modelMatrix);
          gl.uniformMatrix3fv(u.uNormalMatrix, false, mesh.normalMatrix);
          if (u.uUvTransform) {
            gl.uniform4f(
              u.uUvTransform,
              uvOffsetX,
              uvOffsetY,
              uvScaleX,
              uvScaleY,
            );
          }
          if (u.uViewportSize) {
            gl.uniform2f(u.uViewportSize, Math.max(1, vpW), Math.max(1, vpH));
          }
          xrDepth?.bind(gl, u, this.xrDepthState, activeView, this.activeViewport!);
          reg.shadowMapShader?.bind(gl, u, this, mesh);
          reg.screenSpaceAOShader?.bind(gl, u, this, this.activeViewport!);

          bindTex2D(
            4,
            this.environmentTexture,
            u.uEnvironmentMap,
            u.uHasEnvironmentMap,
          );

          this.bindLights(u);
          const clip =
            sectionPlane !== null &&
            i >= numBackdrop &&
            !(mesh as {isPluginMesh?: boolean}).isPluginMesh;
          const noCap =
            mesh.extras?.['sectionCap'] === false ||
            mesh.extras?.['xr']?.['sectionCap'] === false ||
            (mesh as {userData?: Record<string, unknown>}).userData?.[
              'sectionCap'
            ] === false;
          const capOn = clip && !isTrans && !noCap && sectionCapColor !== null;
          if (u.uSectionEnabled) {
            // Core `section-plane` clipping (`<three-live section-plane=...>`),
            // matching the shadow pass. `<xr-live>`'s exploded-view plugin may
            // still override these uniforms in `onBeforeDrawPrimitive` below.
            gl.uniform1i(u.uSectionEnabled, clip ? 1 : 0);
            if (clip && u.uSectionPlane) {
              gl.uniform4f(
                u.uSectionPlane,
                sectionPlane.normal[0],
                sectionPlane.normal[1],
                sectionPlane.normal[2],
                sectionPlane.constant,
              );
            }
          }
          if (u.uSectionCapColor) {
            gl.uniform4f(
              u.uSectionCapColor,
              capOn ? sectionCapColor[0] : 0,
              capOn ? sectionCapColor[1] : 0,
              capOn ? sectionCapColor[2] : 0,
              capOn ? 1 : 0,
            );
          }

          for (const plugin of registeredPlugins) {
            plugin.onBeforeDrawPrimitive?.(
              gl,
              prog,
              prim,
              mesh,
              this.worldMatrices || [],
              this.gltf,
            );
          }

          const bc = prim.baseColor;
          gl.uniform4fv(
            u.uBaseColor,
            bc && bc.length >= 4 ? bc : DEFAULT_BASE_COLOR,
          );
          gl.uniform1f(u.uMetallic, prim.metallic ?? 0);
          gl.uniform1f(u.uRoughness, prim.roughness ?? 0.5);
          if (u.uClearcoat) {
            gl.uniform2f(
              u.uClearcoat,
              prim.clearcoat ?? 0,
              prim.clearcoatRoughness ?? 0.04,
            );
          }

          bindTex2D(0, prim.texture, u.uBaseColorTexture, u.uHasTexture);
          bindTex2D(
            1,
            prim.metallicRoughnessTexture,
            u.uMetallicRoughnessTexture,
            u.uHasMetallicRoughnessTexture,
          );
          bindTex2D(
            2,
            prim.normalTexture,
            u.uNormalTexture,
            u.uHasNormalTexture,
          );
          if (prim.normalTexture) {
            gl.uniform1f(u.uNormalScale, prim.normalScale ?? 1);
          }
          bindTex2D(
            3,
            prim.occlusionTexture,
            u.uOcclusionTexture,
            u.uHasOcclusionTexture,
          );
          if (prim.occlusionTexture) {
            gl.uniform1f(u.uOcclusionStrength, prim.occlusionStrength ?? 1);
          }
          const ef = prim.emissiveFactor;
          gl.uniform3fv(
            u.uEmissiveFactor,
            ef && ef.length >= 3 ? ef : ZERO_EMISSIVE,
          );
          bindTex2D(
            8,
            prim.emissiveTexture,
            u.uEmissiveTexture,
            u.uHasEmissiveTexture,
          );

          gl.bindVertexArray(prim.vao);
          const instMats = mesh.instanceMatrices;
          if (prim.instanceCount !== undefined) {
            gl.drawElementsInstanced(
              gl.TRIANGLES,
              prim.indexCount,
              prim.indexType,
              0,
              prim.instanceCount,
            );
          } else if (
            instMats &&
            instMats.length >= 16 &&
            prim.instanced &&
            u.uInstanced &&
            u.uViewProj
          ) {
            // EXT_mesh_gpu_instancing: one instanced draw per primitive.
            const instCount = instMats.length >> 4;
            gl.uniform1i(u.uInstanced, 1);
            gl.uniformMatrix4fv(u.uViewProj, false, vp);
            if (prim.indices) {
              gl.drawElementsInstanced(
                gl.TRIANGLES,
                prim.indexCount,
                prim.indexType,
                0,
                instCount,
              );
            } else {
              gl.drawArraysInstanced(
                gl.TRIANGLES,
                0,
                prim.indexCount,
                instCount,
              );
            }
            gl.uniform1i(u.uInstanced, 0);
          } else if (instMats && instMats.length >= 16) {
            const instCount = instMats.length >> 4;
            const instColors = mesh.instanceColors;
            const instModel = mat4Create();
            const instNormal = new Float32Array(9);
            for (let inst = 0; inst < instCount; inst++) {
              mat4Multiply(
                instModel,
                this.modelMatrix,
                instMats.subarray(inst * 16, inst * 16 + 16),
              );
              mat4Multiply(this.mvpMatrix, vp, instModel);
              mat3NormalFromMat4(instNormal, instModel);
              gl.uniformMatrix4fv(u.uMVP, false, this.mvpMatrix);
              gl.uniformMatrix4fv(u.uModel, false, instModel);
              gl.uniformMatrix3fv(u.uNormalMatrix, false, instNormal);
              if (instColors) {
                const b =
                  prim.baseColor && prim.baseColor.length >= 4
                    ? prim.baseColor
                    : DEFAULT_BASE_COLOR;
                const k = inst * 3;
                gl.uniform4fv(u.uBaseColor, [
                  b[0] * instColors[k],
                  b[1] * instColors[k + 1],
                  b[2] * instColors[k + 2],
                  b[3],
                ]);
              }
              drawPrim(gl, prim, instModel, capOn);
            }
          } else {
            drawPrim(gl, prim, this.modelMatrix, capOn);
          }
          if (isBlend) {
            gl.depthMask?.(true);
            gl.disable?.(gl.BLEND);
          }
        }
      }
    };

    drawPass(false);
    if (hasTransmissive) {
      if (hasRefraction) {
        for (const plugin of registeredPlugins) {
          plugin.onBeforeTransmissivePass?.(gl, this);
        }
      }
      drawPass(true);
    }

    for (const plugin of registeredPlugins) {
      plugin.onAfterRender?.(
        gl,
        this,
        vp,
        currentEye,
        [vpX, vpY, vpW, vpH],
        activeProj,
      );
    }
  }

  private disposeMeshListGpuResources(
    list: MeshGpu[],
    extraTextures?: Array<WebGLTexture | null>,
  ): void {
    deleteMeshListGl(this.gl, list, extraTextures);
  }

  private disposeMeshGpuResources(): void {
    this.disposeMeshListGpuResources(this.meshes, this.gpuTextures);
    this.meshes = [];
    this.gpuTextures = [];
    this.availableVariants = [];
  }

  disposeGpuResources(): void {
    const gl = this.gl;
    getSharedRegistry().sectionCapRenderer?.(this, null, null);
    this.disposeMeshGpuResources();
    this.disposeMeshListGpuResources(this.backdropMeshes);
    this.backdropMeshes = [];

    for (const plugin of registeredPlugins) {
      plugin.onDestroy?.(gl, this);
    }

    if (this.environmentTexture) {
      gl.deleteTexture(this.environmentTexture);
      this.environmentTexture = null;
    }

    if (this.renderProg) gl.deleteProgram(this.renderProg);
    if (this.pickProg) gl.deleteProgram(this.pickProg);
    if (this.pickFbo) gl.deleteFramebuffer(this.pickFbo);
    if (this.pickTexture) gl.deleteTexture(this.pickTexture);
    if (this.pickDepth) gl.deleteRenderbuffer(this.pickDepth);
    this.pickFbo = null;
    this.pickTexture = null;
    this.pickDepth = null;
  }

  public dispose(): void {
    this.stop();
    this.teardownEvents();
    this.disposeGpuResources();
  }

  public destroy(): void {
    this.dispose();
  }
}

// =========================================================================

// Backwards compatibility alias
export {ThreeView as MicroViewer};
export default ThreeView;
