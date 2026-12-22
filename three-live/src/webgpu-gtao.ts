/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Real-time screen-space ambient occlusion for `ThreeJsView` on
 * `WebGPURenderer` (WebGPU and its WebGL2 fallback backend), backed by
 * upstream `three/tsl` `ao()` (`GTAONode`). Installed by `three-live-webgpu`.
 *
 * A `depthPass()` of the scene feeds `GTAONode` (normals reconstructed from
 * depth); the raw AO is smoothed by an edge-aware, depth-guided `denoise()`
 * (matching the WebGL `GTAOPass` Poisson denoise) and multiplied into the
 * frame with a `DstColor × Zero` blended full-screen quad.
 *
 * Every AO node updates once per `renderer.render()` call
 * (`NodeUpdateType.RENDER`, not upstream's default once-per-frame), so
 * back-to-back same-tick renders (supersampled photo capture, teleport and
 * snapshot) never composite the previous camera's or size's AO. Points,
 * lines, sprites, and glass are hidden from the depth prepass exactly as in
 * the WebGL provider.
 */

import {
  Fn,
  Loop,
  NodeUpdateType,
  abs,
  clamp,
  cross,
  depthPass,
  dot,
  float,
  floor,
  getScreenPosition,
  getViewPosition,
  int,
  interleavedGradientNoise,
  isBackgroundDepth,
  length,
  max,
  mix,
  rtt,
  screenCoordinate,
  screenUV,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  AddEquation,
  CustomBlending,
  DstAlphaFactor,
  DstColorFactor,
  Matrix4,
  NodeMaterial,
  QuadMesh,
  RedFormat,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  ZeroFactor,
} from 'three/webgpu';
import {denoise} from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import {ao} from 'three/examples/jsm/tsl/display/GTAONode.js';
import {
  isExcludedFromScreenSpaceAO,
  resolvePrimaryDirectionalLightViewDir,
  resolveScreenSpaceAOConfig,
  resolveScreenSpaceContactShadowsConfig,
} from './ao-config';
import {installScreenSpaceAOProvider} from './gtao-plugin';
import type {ScreenSpaceAOProvider} from './plugin';

const _dbSize = new Vector2();
const _lightDir: [number, number, number] = [0, 0, 0];

/** Internal per-viewer node graph (exported for tests). */
export interface WebGPUAOState {
  scene: unknown;
  camera: unknown;
  // tslint:disable-next-line:no-any
  scenePass: any;
  // tslint:disable-next-line:no-any
  aoNode: any;
  // tslint:disable-next-line:no-any
  denoiseNode: any;
  // tslint:disable-next-line:no-any
  denoisePass?: any;
  quad: QuadMesh;
  material: NodeMaterial;
  // tslint:disable-next-line:no-any
  intensity: any;
  /** Lazily built screen-space directional contact-shadow pass reusing `scenePass` depth. */
  csQuad?: QuadMesh;
  csMaterial?: NodeMaterial;
  // tslint:disable-next-line:no-any
  csProj?: any;
  // tslint:disable-next-line:no-any
  csInvProj?: any;
  // tslint:disable-next-line:no-any
  csLightDir?: any;
  // tslint:disable-next-line:no-any
  csDepthTexel?: any;
  // tslint:disable-next-line:no-any
  csParams?: any;
  /** Monotonic token bumped per `webgpuScreenSpaceAO.render()` to deduplicate nested `RENDER` updates. */
  renderToken?: number;
}

const states = new WeakMap<object, WebGPUAOState>();

/** Returns the active per-viewer AO state (exported for tests). */
export function getWebGPUAOState(viewer: object): WebGPUAOState | undefined {
  return states.get(viewer);
}

/**
 * Builds the depth prepass → GTAO → RTT denoise → multiply-blend node graph for
 * `scene` / `camera` (exported for tests).
 */
export function createWebGPUAOState(scene: unknown, camera: unknown): WebGPUAOState {
  // tslint:disable-next-line:no-any
  const scenePass = depthPass(scene as any, camera as any);
  const depth = scenePass.getTextureNode('depth');
  // tslint:disable-next-line:no-any
  const aoNode = ao(depth, null as never, camera as any) as any;
  const aoTex = aoNode.getTextureNode();
  // tslint:disable-next-line:no-any
  const denoiseNode = denoise(aoTex, depth, null as never, camera as any) as any;
  // DenoiseNode evaluates a 16-tap Poisson loop (with normal reconstruction from
  // depth) inline; wrapping it in an R8 RTTNode lets half-res quality run
  // depth, GTAO, and denoise all at 0.5x (4x fewer fragments) with a single
  // bilinear lookup on the fullscreen multiply quad.
  // tslint:disable-next-line:no-any
  const denoisePass = rtt(denoiseNode, null, null, {
    depthBuffer: false,
    format: RedFormat,
    type: UnsignedByteType,
  }) as any;
  // Upstream defaults to once per frame; refresh on every AO composite call so
  // a second same-tick render (new camera/size) never reuses stale AO.
  for (const n of [scenePass, aoNode, denoiseNode, denoisePass]) {
    n.updateBeforeType = NodeUpdateType.RENDER;
  }
  // `scenePass` matches `aoNode`'s resolution scale (1:1 texels), so keep
  // GTAONode's internal `_resolutionScale` uniform at `1` to select direct
  // `sampleDepth()` instead of the full-res-assuming 2x2 `gather()` path.
  const origSetSize = aoNode.setSize?.bind(aoNode);
  if (origSetSize) {
    aoNode.setSize = (w: number, h: number) => {
      origSetSize(w, h);
      if (aoNode._resolutionScale) aoNode._resolutionScale.value = 1;
    };
  }
  const intensity = uniform(1);
  const material = new NodeMaterial();
  material.colorNode = vec4(vec3(mix(float(1), denoisePass.r, intensity).max(0)), 1);
  material.toneMapped = false;
  material.depthTest = false;
  material.depthWrite = false;
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendSrc = DstColorFactor;
  material.blendDst = ZeroFactor;
  material.blendEquation = AddEquation;
  material.blendSrcAlpha = DstAlphaFactor;
  material.blendDstAlpha = ZeroFactor;
  material.blendEquationAlpha = AddEquation;
  const state: WebGPUAOState = {
    scene,
    camera,
    scenePass,
    aoNode,
    denoiseNode,
    denoisePass,
    quad: new QuadMesh(material),
    material,
    intensity,
    renderToken: 0,
  };
  // `denoisePass` and `aoNode` both sample `scenePass`'s depth texture under
  // distinct nested `renderId`s; gate to at most once per AO composite call
  // while still refreshing on every back-to-back same-tick render call.
  for (const node of [scenePass, aoNode]) {
    const orig = node.updateBefore;
    if (typeof orig !== 'function') continue;
    let lastToken = -1;
    node.updateBefore = function (this: unknown, ...args: unknown[]) {
      const tok = state.renderToken ?? 0;
      if (tok > 0 && tok === lastToken) return;
      const res = orig.apply(this, args);
      if (res !== false) lastToken = tok;
      return res;
    };
  }
  return state;
}

function ensureWebGPUContactShadow(s: WebGPUAOState): void {
  if (s.csQuad) return;
  const depth = s.scenePass.getTextureNode('depth');
  const uProj = uniform(new Matrix4());
  const uInvProj = uniform(new Matrix4());
  const uLightDir = uniform(new Vector3(0, 1, 0));
  const uDepthTexel = uniform(new Vector2(1, 1));
  // x: distance (m), y: intensity (0..1), z: steps (8..12)
  const uParams = uniform(new Vector4(0.3, 0.55, 8, 0));

  // Uniform-control-flow raymarch (no discard or conditional textureSample) so
  // the generated WGSL validates cleanly under WebGPU and WebGL2 fallback.
  // Reconstruct normals via depth-texel finite differences (1 / depthSize) so
  // half-res / quarter-res NearestFilter depth never collapses to camera-facing (0,0,1).
  const csShade = Fn(() => {
    const uv0 = screenUV;
    const cUv = floor(uv0.div(uDepthTexel)).add(0.5).mul(uDepthTexel).toConst();
    const d0 = depth.sample(cUv).r;
    const vp = getViewPosition(uv0, d0, uInvProj).toConst();
    const vpC = getViewPosition(cUv, d0, uInvProj).toConst();
    const tx = vec2(uDepthTexel.x, 0);
    const ty = vec2(0, uDepthTexel.y);
    const uvL = clamp(cUv.sub(tx), vec2(0), vec2(1)).toConst();
    const uvR = clamp(cUv.add(tx), vec2(0), vec2(1)).toConst();
    const uvD = clamp(cUv.sub(ty), vec2(0), vec2(1)).toConst();
    const uvU = clamp(cUv.add(ty), vec2(0), vec2(1)).toConst();
    const pL = getViewPosition(uvL, depth.sample(uvL).r, uInvProj).toConst();
    const pR = getViewPosition(uvR, depth.sample(uvR).r, uInvProj).toConst();
    const pD = getViewPosition(uvD, depth.sample(uvD).r, uInvProj).toConst();
    const pU = getViewPosition(uvU, depth.sample(uvU).r, uInvProj).toConst();
    const dpdx = abs(pR.z.sub(vpC.z))
      .lessThan(abs(vpC.z.sub(pL.z)))
      .select(pR.sub(vpC), vpC.sub(pL));
    const dpdy = abs(pU.z.sub(vpC.z))
      .lessThan(abs(vpC.z.sub(pD.z)))
      .select(pU.sub(vpC), vpC.sub(pD));
    const nc = cross(dpdx, dpdy).toConst();
    const nl = length(nc).toConst();
    const safeN = nl.greaterThan(1e-12).select(nc.div(max(nl, float(1e-12))), vec3(0, 0, 1));
    const n = safeN.z.lessThan(0).select(safeN.negate(), safeN);
    const validN = nl.greaterThan(1e-12).select(float(1), float(0));
    const distFade = float(1).sub(smoothstep(25.0, 45.0, vp.z.negate()));
    const litMask = smoothstep(0.05, 0.2, dot(n, uLightDir));
    const jitter = interleavedGradientNoise(screenCoordinate).toConst();
    const distance = uParams.x;
    const intensity = uParams.y;
    const steps = uParams.z;
    const invSteps = float(1).div(max(steps, float(1)));
    const bias = max(float(0.004), vp.z.negate().mul(0.0015));
    const thickness = clamp(distance.mul(0.25), 0.02, 0.15);
    const occ = float(0).toVar();
    Loop({start: int(0), end: int(12), type: 'int', condition: '<'}, ({i}) => {
      const fi = float(i);
      const active = fi.lessThan(steps).select(float(1), float(0));
      const frac = fi.add(0.25).add(jitter.mul(0.75)).mul(invSteps);
      const sp = vp.add(uLightDir.mul(frac.mul(distance))).toConst();
      const suv = getScreenPosition(sp, uProj).toConst();
      const clampedUv = clamp(suv, vec2(0), vec2(1)).toConst();
      const inBounds = suv.x
        .greaterThanEqual(0)
        .and(suv.x.lessThanEqual(1))
        .and(suv.y.greaterThanEqual(0))
        .and(suv.y.lessThanEqual(1))
        .select(float(1), float(0));
      const sd = depth.sample(clampedUv).r;
      const sz = getViewPosition(clampedUv, sd, uInvProj).z;
      const diff = sz.sub(sp.z);
      const hit = diff.greaterThan(bias).and(diff.lessThan(thickness)).select(float(1), float(0));
      const fade = float(1)
        .sub(frac)
        .mul(float(1).sub(smoothstep(thickness.mul(0.5), thickness, diff)));
      occ.assign(max(occ, fade.mul(hit).mul(inBounds).mul(active)));
    });
    const fgShade = max(float(0), float(1).sub(occ.mul(intensity).mul(litMask).mul(distFade).mul(validN)));
    const shade = isBackgroundDepth(d0).select(float(1), fgShade);
    return vec4(vec3(shade), 1);
  });

  const csMaterial = new NodeMaterial();
  csMaterial.colorNode = csShade();
  csMaterial.toneMapped = false;
  csMaterial.depthTest = false;
  csMaterial.depthWrite = false;
  csMaterial.transparent = true;
  csMaterial.blending = CustomBlending;
  csMaterial.blendSrc = DstColorFactor;
  csMaterial.blendDst = ZeroFactor;
  csMaterial.blendEquation = AddEquation;
  csMaterial.blendSrcAlpha = DstAlphaFactor;
  csMaterial.blendDstAlpha = ZeroFactor;
  csMaterial.blendEquationAlpha = AddEquation;

  s.csProj = uProj;
  s.csInvProj = uInvProj;
  s.csLightDir = uLightDir;
  s.csDepthTexel = uDepthTexel;
  s.csParams = uParams;
  s.csMaterial = csMaterial;
  s.csQuad = new QuadMesh(csMaterial);
}

function disposeState(s: WebGPUAOState): void {
  s.csMaterial?.dispose?.();
  s.denoisePass?.dispose?.();
  s.denoiseNode?.dispose?.();
  s.aoNode?.dispose?.();
  s.scenePass?.dispose?.();
  s.material.dispose();
}

interface TraversableScene {
  traverse?(cb: (o: {visible: boolean} & Record<string, unknown>) => void): void;
}

/** Hides AO-excluded objects; returns them for restoration. */
function hideExcluded(scene: unknown): Array<{visible: boolean}> {
  const hidden: Array<{visible: boolean}> = [];
  (scene as TraversableScene)?.traverse?.((o) => {
    if (o.visible && isExcludedFromScreenSpaceAO(o)) {
      o.visible = false;
      hidden.push(o);
    }
  });
  return hidden;
}

/** `three/tsl` GTAO provider for {@link ScreenSpaceAOProvider}. */
export const webgpuScreenSpaceAO: ScreenSpaceAOProvider = {
  render({viewer, renderer, scene, camera, width, height, forceHalfRes, resolutionScale, intensityScale}) {
    // tslint:disable-next-line:no-any
    const r = renderer as any;
    if (!r?.isWebGPURenderer || !scene || !camera) return false;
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
    let dbW = typeof width === 'number' && Number.isFinite(width) ? width : Infinity;
    let dbH = typeof height === 'number' && Number.isFinite(height) ? height : Infinity;
    if (typeof r.getDrawingBufferSize === 'function') {
      const sz = r.getDrawingBufferSize(_dbSize) ?? _dbSize;
      dbW = Number(sz.width ?? sz.x ?? 0);
      dbH = Number(sz.height ?? sz.y ?? 0);
    }
    if (dbW < 1 || dbH < 1) return false;
    if (s && (s.scene !== scene || s.camera !== camera)) {
      disposeState(s);
      s = undefined;
    }
    if (!s) {
      s = createWebGPUAOState(scene, camera);
      states.set(viewer, s);
    }
    // PassNode, GTAONode, and RTTNode all scale directly against
    // `renderer.getDrawingBufferSize()`, so applying `scale` to all three runs
    // the full AO pipeline at exact 0.5x (never 0.25x double-scaled). Force 1x
    // on 1px dimensions so `Math.floor(dim * 0.5)` never allocates a 0px texture.
    let reqScale = (aoActive ? cfg.halfRes : false) || forceHalfRes ? 0.5 : 1;
    if (resolutionScale! > 0 && resolutionScale! < reqScale) reqScale = resolutionScale!;
    const scale =
      dbW >= 4 && dbH >= 4 ? reqScale : dbW >= 2 && dbH >= 2 ? Math.max(0.5, reqScale) : 1;
    const intScale = intensityScale! >= 0 && intensityScale! < 1 ? intensityScale! : 1;
    s.scenePass?.setResolutionScale?.(scale);
    if (aoActive) {
      s.aoNode.resolutionScale = scale;
      s.denoisePass?.setResolutionScale?.(scale);
      s.aoNode.samples.value = cfg.samples;
      s.aoNode.radius.value = cfg.radius;
      s.aoNode.distanceExponent.value = 1;
      s.aoNode.thickness.value = cfg.thickness;
      s.intensity.value = cfg.intensity * intScale;
    }
    if (csActive && lightDir) {
      ensureWebGPUContactShadow(s);
      const cam = camera as {projectionMatrix: Matrix4; projectionMatrixInverse: Matrix4};
      const dw = Math.max(1, Math.floor(dbW * scale));
      const dh = Math.max(1, Math.floor(dbH * scale));
      s.csProj.value.copy(cam.projectionMatrix);
      s.csInvProj.value.copy(cam.projectionMatrixInverse);
      s.csLightDir.value.set(lightDir[0], lightDir[1], lightDir[2]);
      s.csDepthTexel.value.set(1 / dw, 1 / dh);
      s.csParams.value.set(csCfg.distance, csCfg.intensity * intScale, csCfg.steps, 0);
    }
    s.renderToken = (s.renderToken ?? 0) + 1;
    const prevAutoClear = r.autoClear;
    // The depth prepass, GTAO, and contact shadows share one `scenePass` via `renderToken`.
    const hidden = hideExcluded(scene);
    try {
      r.autoClear = false;
      if (aoActive) s.quad.render(r);
      if (csActive && s.csQuad) s.csQuad.render(r);
    } finally {
      for (const o of hidden) o.visible = true;
      r.autoClear = prevAutoClear;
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

/** Installs `three/tsl` GTAO for `WebGPURenderer` viewers (idempotent). */
export function installWebGPUScreenSpaceAO(): void {
  installScreenSpaceAOProvider('webgpu', webgpuScreenSpaceAO);
}
