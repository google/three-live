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

import {NodeUpdateType, depthPass, float, mix, rtt, uniform, vec3, vec4} from 'three/tsl';
import {
  AddEquation,
  CustomBlending,
  DstAlphaFactor,
  DstColorFactor,
  NodeMaterial,
  QuadMesh,
  RedFormat,
  UnsignedByteType,
  Vector2,
  ZeroFactor,
} from 'three/webgpu';
import {denoise} from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import {ao} from 'three/examples/jsm/tsl/display/GTAONode.js';
import {isExcludedFromScreenSpaceAO, resolveScreenSpaceAOConfig} from './ao-config';
import {installScreenSpaceAOProvider} from './gtao-plugin';
import type {ScreenSpaceAOProvider} from './plugin';

const _dbSize = new Vector2();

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

function disposeState(s: WebGPUAOState): void {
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
    const cfg = resolveScreenSpaceAOConfig(
      viewer?.container,
      Number(viewer?.bounds?.radius) || 1,
      {presetQuality: viewer?.getQualityPresetConfig?.()?.aoQuality},
    );
    let s = states.get(viewer);
    if (!cfg.enabled || cfg.intensity <= 0) {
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
    let reqScale = cfg.halfRes || forceHalfRes ? 0.5 : 1;
    if (resolutionScale! > 0 && resolutionScale! < reqScale) reqScale = resolutionScale!;
    const scale =
      dbW >= 4 && dbH >= 4 ? reqScale : dbW >= 2 && dbH >= 2 ? Math.max(0.5, reqScale) : 1;
    s.scenePass?.setResolutionScale?.(scale);
    s.aoNode.resolutionScale = scale;
    s.denoisePass?.setResolutionScale?.(scale);
    s.aoNode.samples.value = cfg.samples;
    s.aoNode.radius.value = cfg.radius;
    s.aoNode.distanceExponent.value = 1;
    s.aoNode.thickness.value = cfg.thickness;
    s.intensity.value =
      cfg.intensity * (intensityScale! >= 0 && intensityScale! < 1 ? intensityScale! : 1);
    s.renderToken = (s.renderToken ?? 0) + 1;
    const prevAutoClear = r.autoClear;
    // The depth prepass and GTAO run inside this render (updateBefore).
    const hidden = hideExcluded(scene);
    try {
      r.autoClear = false;
      s.quad.render(r);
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
