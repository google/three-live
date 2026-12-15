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

import {NodeUpdateType, depthPass, float, mix, uniform, vec3, vec4} from 'three/tsl';
import {
  AddEquation,
  CustomBlending,
  DstAlphaFactor,
  DstColorFactor,
  NodeMaterial,
  QuadMesh,
  ZeroFactor,
} from 'three/webgpu';
import {denoise} from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import {ao} from 'three/examples/jsm/tsl/display/GTAONode.js';
import {isExcludedFromScreenSpaceAO, resolveScreenSpaceAOConfig} from './ao-config';
import {installScreenSpaceAOProvider} from './gtao-plugin';
import type {ScreenSpaceAOProvider} from './plugin';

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
  quad: QuadMesh;
  material: NodeMaterial;
  // tslint:disable-next-line:no-any
  intensity: any;
}

const states = new WeakMap<object, WebGPUAOState>();

/**
 * Builds the depth prepass → GTAO → denoise → multiply-blend node graph for
 * `scene` / `camera` (exported for tests).
 */
export function createWebGPUAOState(scene: unknown, camera: unknown): WebGPUAOState {
  // tslint:disable-next-line:no-any
  const scenePass = depthPass(scene as any, camera as any);
  const depth = scenePass.getTextureNode('depth');
  // tslint:disable-next-line:no-any
  const aoNode = ao(depth, null as never, camera as any);
  const aoTex = aoNode.getTextureNode();
  // tslint:disable-next-line:no-any
  const denoiseNode = denoise(aoTex, depth, null as never, camera as any) as any;
  // Upstream defaults to once per frame; refresh on every render() call so a
  // second same-tick render (new camera/size) never reuses stale AO.
  scenePass.updateBeforeType = NodeUpdateType.RENDER;
  aoNode.updateBeforeType = NodeUpdateType.RENDER;
  denoiseNode.updateBeforeType = NodeUpdateType.RENDER;
  const intensity = uniform(1);
  const material = new NodeMaterial();
  material.colorNode = vec4(vec3(mix(float(1), denoiseNode.r, intensity).max(0)), 1);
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
  return {
    scene,
    camera,
    scenePass,
    aoNode,
    denoiseNode,
    quad: new QuadMesh(material),
    material,
    intensity,
  };
}

function disposeState(s: WebGPUAOState): void {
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
  render({viewer, renderer, scene, camera}) {
    // tslint:disable-next-line:no-any
    const r = renderer as any;
    if (!r?.isWebGPURenderer || !scene || !camera) return false;
    const cfg = resolveScreenSpaceAOConfig(
      viewer?.container,
      Number(viewer?.bounds?.radius) || 1,
    );
    let s = states.get(viewer);
    if (!cfg.enabled || cfg.intensity <= 0) {
      if (s) {
        disposeState(s);
        states.delete(viewer);
      }
      return false;
    }
    if (s && (s.scene !== scene || s.camera !== camera)) {
      disposeState(s);
      s = undefined;
    }
    if (!s) {
      s = createWebGPUAOState(scene, camera);
      states.set(viewer, s);
    }
    s.aoNode.resolutionScale = cfg.halfRes ? 0.5 : 1;
    s.aoNode.samples.value = cfg.samples;
    s.aoNode.radius.value = cfg.radius;
    s.aoNode.distanceExponent.value = 1;
    s.aoNode.thickness.value = cfg.thickness;
    s.intensity.value = cfg.intensity;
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
