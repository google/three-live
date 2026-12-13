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
  DstAlphaFactor,
  DstColorFactor,
  ShaderMaterial,
  UniformsUtils,
  ZeroFactor,
} from 'three';
import {GTAOPass} from 'three/examples/jsm/postprocessing/GTAOPass.js';
import {FullScreenQuad} from 'three/examples/jsm/postprocessing/Pass.js';
import {GTAOBlendShader} from 'three/examples/jsm/shaders/GTAOShader.js';
import {resolveScreenSpaceAOConfig} from './ao-config';
import {installScreenSpaceAOProvider, screenSpaceAOPlugin} from './gtao-plugin';
import type {ScreenSpaceAOProvider} from './plugin';

export {screenSpaceAOPlugin};

interface ViewerAOState {
  pass: GTAOPass;
  scene: THREE.Scene;
  camera: THREE.Camera;
  isPerspective: boolean;
  quad: FullScreenQuad;
  blend: ShaderMaterial;
  width: number;
  height: number;
  samples: number;
  denoiseSamples: number;
}

const states = new WeakMap<object, ViewerAOState>();

function excludeFromAO(object: THREE.Object3D): boolean {
  const o = object as THREE.Object3D & {
    isPoints?: boolean;
    isLine?: boolean;
    isLine2?: boolean;
    isSprite?: boolean;
    material?: THREE.Material | THREE.Material[];
  };
  if (o.isPoints || o.isLine || o.isLine2 || o.isSprite) return true;
  if (o.userData?.['noAO'] === true || o.userData?.['__tlNoAO'] === true) return true;
  const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
  return mats.some((m) => {
    const mm = m as THREE.Material & {transmission?: number};
    return (
      (mm.transparent && mm.opacity < 0.99) ||
      (typeof mm.transmission === 'number' && mm.transmission > 0.01)
    );
  });
}

function createState(
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
): ViewerAOState {
  const pass = new GTAOPass(scene, camera, width, height);
  pass.output = GTAOPass.OUTPUT.Off;
  // Upstream hides only points/lines; also hide glass & helpers.
  const p = pass as unknown as {
    _visibilityCache: THREE.Object3D[];
    _overrideVisibility: () => void;
  };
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
  return {
    pass,
    scene,
    camera,
    isPerspective: Boolean((camera as THREE.PerspectiveCamera).isPerspectiveCamera),
    quad: new FullScreenQuad(blend),
    blend,
    width,
    height,
    samples: -1,
    denoiseSamples: -1,
  };
}

function disposeState(s: ViewerAOState): void {
  s.pass.dispose();
  s.blend.dispose();
  s.quad.dispose();
}

/** WebGL `GTAOPass` provider for {@link ScreenSpaceAOProvider}. */
export const webglScreenSpaceAO: ScreenSpaceAOProvider = {
  render({viewer, renderer, scene, camera, width, height}) {
    const r = renderer as THREE.WebGLRenderer & {isWebGPURenderer?: boolean};
    if (!r || r.isWebGPURenderer || !scene || !camera) return false;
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
    const w = Math.max(1, Math.round(cfg.halfRes ? width / 2 : width));
    const h = Math.max(1, Math.round(cfg.halfRes ? height / 2 : height));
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
      s.pass.setSize(w, h);
      s.width = w;
      s.height = h;
    }
    if (s.samples !== cfg.samples) {
      s.pass.updateGtaoMaterial({samples: cfg.samples});
      s.samples = cfg.samples;
    }
    if (s.denoiseSamples !== cfg.denoiseSamples) {
      s.pass.updatePdMaterial({samples: cfg.denoiseSamples});
      s.denoiseSamples = cfg.denoiseSamples;
    }
    s.pass.updateGtaoMaterial({
      radius: cfg.radius,
      distanceExponent: 1,
      // Occluders must be within ~radius in depth; the upstream 1 m default
      // darkens walls far behind foreground silhouettes (halos).
      thickness: cfg.thickness,
      scale: 1,
    });

    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    try {
      // Normal/depth G-buffer → GTAO → Poisson denoise (into pass targets).
      s.pass.render(r, null as never, null as never, 0, false);
      // Multiply the denoised AO into the frame that was just drawn.
      r.setRenderTarget(prevTarget);
      r.autoClear = false;
      s.blend.uniforms['intensity'].value = cfg.intensity;
      s.blend.uniforms['tDiffuse'].value = s.pass.pdRenderTarget.texture;
      s.quad.render(r);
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
