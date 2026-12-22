/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Real-time screen-space ambient occlusion for `ThreeJsView` on
 * `WebGLRenderer`, backed by upstream Three.js `GTAOPass` (Ground-Truth AO +
 * Poisson denoise). Installed by `three-live` / `three-live-full`; driven by
 * the `ambient-occlusion`, `ambient-occlusion-intensity`,
 * `ambient-occlusion-radius`, and `ambient-occlusion-quality` attributes.
 *
 * The occlusion term is multiplied into the already-drawn frame right after
 * the scene pass (before contact shadows, outlines, and bloom). Points, lines,
 * and transparent/transmissive materials are excluded from the G-buffer so
 * glass doesn't cast phantom occlusion onto what's behind it.
 */

import type * as THREE from 'three';
import {
  AddEquation,
  CustomBlending,
  DepthTexture,
  DstAlphaFactor,
  DstColorFactor,
  Matrix4,
  NearestFilter,
  ShaderMaterial,
  UniformsUtils,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  ZeroFactor,
} from 'three';
import {GTAOPass} from 'three/examples/jsm/postprocessing/GTAOPass.js';
import {FullScreenQuad} from 'three/examples/jsm/postprocessing/Pass.js';
import {GTAOBlendShader} from 'three/examples/jsm/shaders/GTAOShader.js';
import {
  isExcludedFromScreenSpaceAO,
  resolvePrimaryDirectionalLightViewDir,
  resolveScreenSpaceAOConfig,
  resolveScreenSpaceContactShadowsConfig,
} from './ao-config';
import {installScreenSpaceAOProvider, screenSpaceAOPlugin} from './gtao-plugin';
import type {ScreenSpaceAOProvider} from './plugin';

export {screenSpaceAOPlugin};

interface ViewerAOState {
  pass: GTAOPass | null;
  scene: THREE.Scene;
  camera: THREE.Camera;
  isPerspective: boolean;
  quad: FullScreenQuad | null;
  blend: ShaderMaterial | null;
  depthRt: WebGLRenderTarget | null;
  csQuad: FullScreenQuad | null;
  csMat: ShaderMaterial | null;
  width: number;
  height: number;
  samples: number;
  denoiseSamples: number;
}

const _lightDir: [number, number, number] = [0, 0, 0];

const CS_VERT = 'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}';
const CS_FRAG = `
uniform sampler2D tDepth;
uniform mat4 uProj;
uniform mat4 uInvProj;
uniform vec3 uLightDir;
uniform vec2 uDepthTexel;
uniform float uDistance;
uniform float uIntensity;
uniform float uSteps;
varying vec2 vUv;
vec3 viewPos(vec2 uv,float d){
  vec4 c=vec4(uv*2.-1.,d*2.-1.,1.);
  vec4 v=uInvProj*c;
  return v.xyz/v.w;
}
void main(){
  vec2 cUv=(floor(vUv/uDepthTexel)+0.5)*uDepthTexel;
  float d=texture2D(tDepth,cUv).x;
  if(d>=0.9999){gl_FragColor=vec4(1.);return;}
  vec3 vp=viewPos(vUv,d);
  float distFade=1.-smoothstep(25.,45.,-vp.z);
  if(distFade<=0.001){gl_FragColor=vec4(1.);return;}
  vec3 vpC=viewPos(cUv,d);
  vec2 tx=vec2(uDepthTexel.x,0.);
  vec2 ty=vec2(0.,uDepthTexel.y);
  vec2 uvL=clamp(cUv-tx,0.,1.);
  vec2 uvR=clamp(cUv+tx,0.,1.);
  vec2 uvD=clamp(cUv-ty,0.,1.);
  vec2 uvU=clamp(cUv+ty,0.,1.);
  vec3 pL=viewPos(uvL,texture2D(tDepth,uvL).x);
  vec3 pR=viewPos(uvR,texture2D(tDepth,uvR).x);
  vec3 pD=viewPos(uvD,texture2D(tDepth,uvD).x);
  vec3 pU=viewPos(uvU,texture2D(tDepth,uvU).x);
  vec3 dpdx=(abs(pR.z-vpC.z)<abs(vpC.z-pL.z))?(pR-vpC):(vpC-pL);
  vec3 dpdy=(abs(pU.z-vpC.z)<abs(vpC.z-pD.z))?(pU-vpC):(vpC-pD);
  vec3 nc=cross(dpdx,dpdy);
  float nl=length(nc);
  if(nl<1e-12){gl_FragColor=vec4(1.);return;}
  vec3 n=nc/nl;
  if(n.z<0.)n=-n;
  float ndl=dot(n,uLightDir);
  float litMask=smoothstep(0.05,0.2,ndl);
  if(litMask<=0.001){gl_FragColor=vec4(1.);return;}
  float jitter=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));
  float bias=max(0.004,-vp.z*0.0015);
  float thickness=clamp(uDistance*0.25,0.02,0.15);
  float occ=0.;
  float invSteps=1./uSteps;
  for(int i=0;i<12;i++){
    if(float(i)>=uSteps)break;
    float frac=(float(i)+0.25+0.75*jitter)*invSteps;
    vec3 sp=vp+uLightDir*(frac*uDistance);
    vec4 sc=uProj*vec4(sp,1.);
    vec2 suv=sc.xy/sc.w*0.5+0.5;
    if(suv.x<0.||suv.x>1.||suv.y<0.||suv.y>1.)break;
    float sd=texture2D(tDepth,suv).x;
    float sz=viewPos(suv,sd).z;
    float diff=sz-sp.z;
    if(diff>bias&&diff<thickness){
      float fade=(1.-frac)*(1.-smoothstep(thickness*0.5,thickness,diff));
      occ=max(occ,fade);
    }
  }
  float shade=max(0.,1.-occ*uIntensity*litMask*distFade);
  gl_FragColor=vec4(vec3(shade),1.);
}`;

const states = new WeakMap<object, ViewerAOState>();

/** Returns the active per-viewer WebGL AO state (exported for tests). */
export function getWebGLAOState(viewer: object): ViewerAOState | undefined {
  return states.get(viewer);
}

function excludeFromAO(object: THREE.Object3D): boolean {
  return isExcludedFromScreenSpaceAO(object as THREE.Object3D & {isPoints?: boolean});
}

function ensureGtaoPass(s: ViewerAOState): {pass: GTAOPass; quad: FullScreenQuad; blend: ShaderMaterial} {
  if (s.pass && s.quad && s.blend) return {pass: s.pass, quad: s.quad, blend: s.blend};
  const pass = new GTAOPass(s.scene, s.camera, s.width, s.height);
  pass.output = GTAOPass.OUTPUT.Off;
  // Upstream hides only points/lines; also hide glass & helpers.
  const p = pass as unknown as {
    _visibilityCache: THREE.Object3D[];
    _overrideVisibility: () => void;
  };
  const scene = s.scene;
  p._overrideVisibility = function () {
    const cache = this._visibilityCache;
    scene.traverse((object) => {
      if (object.visible && excludeFromAO(object)) {
        object.visible = false;
        cache.push(object);
      }
    });
  };
  const blend = new ShaderMaterial({
    uniforms: UniformsUtils.clone(GTAOBlendShader.uniforms),
    vertexShader: GTAOBlendShader.vertexShader,
    fragmentShader: GTAOBlendShader.fragmentShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    // dst *= ao
    blending: CustomBlending,
    blendSrc: DstColorFactor,
    blendDst: ZeroFactor,
    blendEquation: AddEquation,
    blendSrcAlpha: DstAlphaFactor,
    blendDstAlpha: ZeroFactor,
    blendEquationAlpha: AddEquation,
  });
  s.pass = pass;
  s.blend = blend;
  s.quad = new FullScreenQuad(blend);
  return {pass, quad: s.quad, blend};
}

function ensureContactShadowQuad(s: ViewerAOState): {quad: FullScreenQuad; mat: ShaderMaterial} {
  if (s.csQuad && s.csMat) return {quad: s.csQuad, mat: s.csMat};
  const mat = new ShaderMaterial({
    uniforms: {
      tDepth: {value: null},
      uProj: {value: new Matrix4()},
      uInvProj: {value: new Matrix4()},
      uLightDir: {value: new Vector3()},
      uDepthTexel: {value: new Vector2(1, 1)},
      uDistance: {value: 0.3},
      uIntensity: {value: 0.55},
      uSteps: {value: 8},
    },
    vertexShader: CS_VERT,
    fragmentShader: CS_FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: DstColorFactor,
    blendDst: ZeroFactor,
    blendEquation: AddEquation,
    blendSrcAlpha: DstAlphaFactor,
    blendDstAlpha: ZeroFactor,
    blendEquationAlpha: AddEquation,
  });
  s.csMat = mat;
  s.csQuad = new FullScreenQuad(mat);
  return {quad: s.csQuad, mat};
}

function createState(
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
): ViewerAOState {
  return {
    pass: null,
    scene,
    camera,
    isPerspective: Boolean((camera as THREE.PerspectiveCamera).isPerspectiveCamera),
    quad: null,
    blend: null,
    depthRt: null,
    csQuad: null,
    csMat: null,
    width,
    height,
    samples: -1,
    denoiseSamples: -1,
  };
}

function disposeState(s: ViewerAOState): void {
  s.pass?.dispose();
  s.blend?.dispose();
  s.quad?.dispose();
  s.depthRt?.depthTexture?.dispose();
  s.depthRt?.dispose();
  s.csMat?.dispose();
  s.csQuad?.dispose();
}

/** WebGL `GTAOPass` provider for {@link ScreenSpaceAOProvider}. */
export const webglScreenSpaceAO: ScreenSpaceAOProvider = {
  render({viewer, renderer, scene, camera, width, height, forceHalfRes, resolutionScale, intensityScale}) {
    const r = renderer as THREE.WebGLRenderer & {isWebGPURenderer?: boolean};
    if (!r || r.isWebGPURenderer || !scene || !camera) return false;
    const presetQuality = viewer?.getQualityPresetConfig?.()?.aoQuality;
    const cfg = resolveScreenSpaceAOConfig(
      viewer?.container,
      Number(viewer?.bounds?.radius) || 1,
      {presetQuality},
    );
    const csCfg = resolveScreenSpaceContactShadowsConfig(viewer?.container, {
      presetQuality,
      quality: cfg.quality,
    });
    const aoActive = cfg.enabled && cfg.intensity > 0;
    const lightDir = csCfg.enabled ? resolvePrimaryDirectionalLightViewDir(scene, camera, _lightDir) : null;
    const csActive = csCfg.enabled && lightDir !== null;
    let s = states.get(viewer);
    if (!aoActive && !csActive) {
      if (s) {
        disposeState(s);
        states.delete(viewer);
      }
      return false;
    }
    let reqScale = (aoActive ? cfg.halfRes : false) || forceHalfRes ? 0.5 : 1;
    if (resolutionScale! > 0 && resolutionScale! < reqScale) reqScale = resolutionScale!;
    const w = Math.max(1, Math.round(width * reqScale));
    const h = Math.max(1, Math.round(height * reqScale));
    const cam = camera as THREE.Camera;
    const isPerspective = Boolean((cam as THREE.PerspectiveCamera).isPerspectiveCamera);
    if (s && (s.scene !== scene || s.camera !== cam || s.isPerspective !== isPerspective)) {
      disposeState(s);
      s = undefined;
    }
    if (!s) {
      s = createState(scene as THREE.Scene, cam, w, h);
      states.set(viewer, s);
    } else if (s.width !== w || s.height !== h) {
      s.pass?.setSize(w, h);
      s.depthRt?.setSize(w, h);
      s.width = w;
      s.height = h;
    }

    const scale = intensityScale! >= 0 && intensityScale! < 1 ? intensityScale! : 1;
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    try {
      let depthTex: DepthTexture | null = null;
      if (aoActive) {
        const gtao = ensureGtaoPass(s);
        if (s.samples !== cfg.samples) {
          gtao.pass.updateGtaoMaterial({samples: cfg.samples});
          s.samples = cfg.samples;
        }
        if (s.denoiseSamples !== cfg.denoiseSamples) {
          gtao.pass.updatePdMaterial({samples: cfg.denoiseSamples});
          s.denoiseSamples = cfg.denoiseSamples;
        }
        gtao.pass.updateGtaoMaterial({
          radius: cfg.radius,
          distanceExponent: 1,
          // Occluders must be within ~radius in depth; the upstream 1 m default
          // darkens walls far behind foreground silhouettes (halos).
          thickness: cfg.thickness,
          scale: 1,
        });
        // Normal/depth G-buffer → GTAO → Poisson denoise (into pass targets).
        gtao.pass.render(r, null as never, null as never, 0, false);
        depthTex =
          (gtao.pass as unknown as {depthTexture?: DepthTexture}).depthTexture ?? null;
        // Multiply the denoised AO into the frame that was just drawn.
        r.setRenderTarget(prevTarget);
        r.autoClear = false;
        gtao.blend.uniforms['intensity'].value = cfg.intensity * scale;
        gtao.blend.uniforms['tDiffuse'].value = gtao.pass.pdRenderTarget.texture;
        gtao.quad.render(r);
      } else if (csActive) {
        if (!s.depthRt) {
          const dt = new DepthTexture(w, h);
          dt.minFilter = NearestFilter;
          dt.magFilter = NearestFilter;
          s.depthRt = new WebGLRenderTarget(w, h, {
            minFilter: NearestFilter,
            magFilter: NearestFilter,
            depthTexture: dt,
          });
        }
        const hidden: THREE.Object3D[] = [];
        (scene as THREE.Scene).traverse((o) => {
          if (o.visible && excludeFromAO(o)) {
            o.visible = false;
            hidden.push(o);
          }
        });
        const colorBuf = (r as unknown as {state?: {buffers?: {color?: {setMask?: (v: boolean) => void}}}}).state?.buffers?.color;
        try {
          r.setRenderTarget(s.depthRt);
          r.autoClear = true;
          colorBuf?.setMask?.(false);
          r.render(scene as THREE.Scene, cam);
        } finally {
          colorBuf?.setMask?.(true);
          for (const o of hidden) o.visible = true;
        }
        depthTex = s.depthRt.depthTexture;
      }

      if (csActive && lightDir && depthTex) {
        const cs = ensureContactShadowQuad(s);
        cs.mat.uniforms['tDepth'].value = depthTex;
        (cs.mat.uniforms['uProj'].value as Matrix4).copy(cam.projectionMatrix);
        (cs.mat.uniforms['uInvProj'].value as Matrix4).copy(cam.projectionMatrixInverse);
        (cs.mat.uniforms['uLightDir'].value as Vector3).set(lightDir[0], lightDir[1], lightDir[2]);
        (cs.mat.uniforms['uDepthTexel'].value as Vector2).set(1 / w, 1 / h);
        cs.mat.uniforms['uDistance'].value = csCfg.distance;
        cs.mat.uniforms['uIntensity'].value = csCfg.intensity * scale;
        cs.mat.uniforms['uSteps'].value = csCfg.steps;
        r.setRenderTarget(prevTarget);
        r.autoClear = false;
        cs.quad.render(r);
      }
    } finally {
      r.autoClear = prevAutoClear;
      r.setRenderTarget(prevTarget);
    }
    return true;
  },

  dispose(viewer) {
    const s = states.get(viewer as object);
    if (s) {
      disposeState(s);
      states.delete(viewer as object);
    }
  },
};

/** Installs WebGL GTAO for `WebGLRenderer` viewers (idempotent). */
export function installWebGLScreenSpaceAO(): void {
  installScreenSpaceAOProvider('webgl', webglScreenSpaceAO);
}
