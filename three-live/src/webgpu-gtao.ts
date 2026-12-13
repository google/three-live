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
 * A depth pass of the scene feeds `GTAONode` (normals reconstructed from
 * depth); the AO texture is then multiplied into the frame with a
 * `DstColor × Zero` blended full-screen quad, matching the WebGL `GTAOPass`
 * provider's compositing.
 */

import {float, mix, pass, uniform, vec3, vec4} from 'three/tsl';
import {
  AddEquation,
  CustomBlending,
  DstAlphaFactor,
  DstColorFactor,
  NodeMaterial,
  QuadMesh,
  ZeroFactor,
} from 'three/webgpu';
import {ao} from 'three/examples/jsm/tsl/display/GTAONode.js';
import {resolveScreenSpaceAOConfig} from './ao-config';
import {installScreenSpaceAOProvider} from './gtao-plugin';
import type {ScreenSpaceAOProvider} from './plugin';

interface WebGPUAOState {
  scene: unknown;
  camera: unknown;
  // tslint:disable-next-line:no-any
  scenePass: any;
  // tslint:disable-next-line:no-any
  aoNode: any;
  quad: QuadMesh;
  material: NodeMaterial;
  // tslint:disable-next-line:no-any
  intensity: any;
}

const states = new WeakMap<object, WebGPUAOState>();

function createState(scene: unknown, camera: unknown): WebGPUAOState {
  // tslint:disable-next-line:no-any
  const scenePass = pass(scene as any, camera as any);
  const depth = scenePass.getTextureNode('depth');
  // tslint:disable-next-line:no-any
  const aoNode = ao(depth, null as never, camera as any);
  const intensity = uniform(1);
  const aoTex = aoNode.getTextureNode();
  const material = new NodeMaterial();
  material.colorNode = vec4(vec3(mix(float(1), aoTex.r, intensity).max(0)), 1);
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
    quad: new QuadMesh(material),
    material,
    intensity,
  };
}

function disposeState(s: WebGPUAOState): void {
  s.aoNode?.dispose?.();
  s.scenePass?.dispose?.();
  s.material.dispose();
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
      s = createState(scene, camera);
      states.set(viewer, s);
    }
    s.aoNode.resolutionScale = cfg.halfRes ? 0.5 : 1;
    s.aoNode.samples.value = cfg.samples;
    s.aoNode.radius.value = cfg.radius;
    s.aoNode.distanceExponent.value = 1;
    s.aoNode.thickness.value = cfg.thickness;
    s.intensity.value = cfg.intensity;
    const prevAutoClear = r.autoClear;
    try {
      r.autoClear = false;
      s.quad.render(r);
    } finally {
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
