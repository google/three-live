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
 * @fileoverview Opt-in `three-live/webgpu` (`dist/three-live-webgpu.min.js`)
 * entrypoint registering `ThreeJsView` backed by Three.js `WebGPURenderer`
 * (with automatic `WebGLBackend` fallback) for `<three-live renderer="webgpu">`.
 *
 * Works both as an add-on loaded alongside `three-live.min.js` /
 * `three-live-viewer.min.js` (overriding only the `'webgpu'` factory via the
 * shared global registry) and as a standalone `<three-live>` viewer script.
 */

import {
  createSceneViewerIntent,
  isQuickLookSupported,
  isSceneViewerSupported,
  launchQuickLook,
  launchSceneViewer,
  type QuickLookOptions,
  type SceneViewerOptions,
} from './ar-handoff';
import {installAdaptiveQuality} from './adaptive-quality';
import {installExtraModel} from './extra-model';
import {parseHotspotVector, updateHotspotsForElement} from './hotspots';
import {installLightingRuntime} from './lighting-runtime';
import {
  getInteractivityVM,
  installInteractivity,
  interactivityPlugin,
  sendInteractivityEvent,
} from './plugins/interactivity';
import {installPlanarMirrors} from './mirrors';
import {installPostProcessing} from './postprocessing-plugin';
import {
  getSharedRegistry,
  registerPlugin,
  type HydratedWebGPUTslMaterial,
  type ThreeLivePlugin,
} from './plugin';
import {
  getWebRendererFactory,
  registerWebRendererFactory,
  type WebRendererFactory,
} from './renderer-adapter';
import {installResourceCache} from './resource-lru-cache';
import {installSectionPlane} from './section-plane';
import {installLightmapShadows} from './lightmap-shadows';
import {installLocalLightPool} from './local-light-pool';
import {glbToUSDZ} from './three-convert';
// Next to three-convert / three-js-view for gzip locality (optional).
import {installUsdzAnimExt} from './usdz-anim-ext';
import {installAnimationPointer} from './khr-animation-pointer';
import {
  ThreeJsView,
  parseQualityPreset,
  resolveQualityPresetConfig,
  type AdaptiveAoMode,
  type AdaptiveEffectHints,
  type AdaptiveMirrorMode,
  type AdaptiveQualityState,
  type AdaptiveQualityTier,
  type PerfStats,
  type QualityChangeDetail,
  type QualityPreset,
  type QualityPresetAoQuality,
  type QualityPresetConfig,
} from './three-js-view';
import {ThreeLiveElement} from './three-live-element';
import {createWebGPURendererBackend} from './three-renderer-backend-webgpu';
import {
  packUniformVec4,
  TSL_EXTRAS_KEY,
  validateTslGraph,
  type ValidatedTslGraph,
} from './tsl/ir';
import {hydrateTslGraphToWebGPUMaterial} from './tsl/webgpu-nodes';
import {activateViewerAR, createGLBUSDZBlob} from './viewer-ar';
import {installWebGPUScreenSpaceAO} from './webgpu-gtao';
import {createWebGPUNodeShaderProvider} from './webgpu-tsl-materials';

export const createWebGPUThreeJsRenderer: WebRendererFactory = (
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  // tslint:disable-next-line:no-any
  opts: any,
) =>
  new ThreeJsView(container, canvas, {
    ...opts,
    backendFactory: createWebGPURendererBackend,
  });

interface StandaloneWebGPUTslState {
  materials: Array<{
    matName: string;
    graph: ValidatedTslGraph;
    handle: HydratedWebGPUTslMaterial;
  }>;
  hasAnimated: boolean;
  elapsedSec: number;
}

const standaloneWebGPUTslStates = new WeakMap<object, StandaloneWebGPUTslState>();

/**
 * Viewer-side fallback plugin so standalone `three-live-webgpu.min.js` pages
 * (without `three-live-tsl.min.js`) still hydrate `extras.tsl` materials in
 * pre-compiled `.glb` files directly onto `MeshStandardNodeMaterial`s.
 * Yields automatically whenever `tslPlugin` already patched the material.
 */
const webgpuTslViewerPlugin: ThreeLivePlugin & {
  setUniform?: (
    viewer: unknown,
    materialName: string,
    uniformName: string,
    value: unknown,
  ) => boolean;
} = {
  name: 'tsl-webgpu-viewer',
  // tslint:disable-next-line:no-any
  onLoadModel(viewer: any): void {
    if (!viewer || !viewer.isWebGPURenderer) return;
    const state: StandaloneWebGPUTslState = {
      materials: [],
      hasAnimated: false,
      elapsedSec: 0,
    };
    const replaced = new Map<unknown, unknown>();
    // tslint:disable-next-line:no-any
    const visit = (mat: any): any => {
      if (!mat || typeof mat !== 'object') return mat;
      if (replaced.has(mat)) return replaced.get(mat);
      const rawTsl = mat.userData?.[TSL_EXTRAS_KEY];
      if (!rawTsl || mat.userData?.__tlTslPatched) {
        replaced.set(mat, mat);
        return mat;
      }
      const validated = validateTslGraph(rawTsl);
      if (!validated.ok) {
        replaced.set(mat, mat);
        return mat;
      }
      const hydrated = hydrateTslGraphToWebGPUMaterial(mat, validated.graph, 0);
      if (!hydrated) {
        replaced.set(mat, mat);
        return mat;
      }
      mat.userData.__tlTslPatched = true;
      state.materials.push({
        matName: typeof mat.name === 'string' ? mat.name : '',
        graph: validated.graph,
        handle: hydrated,
      });
      if (validated.graph.usesTime) state.hasAnimated = true;
      replaced.set(mat, hydrated.material);
      return hydrated.material;
    };
    const meshes = Array.isArray(viewer.meshes) ? viewer.meshes : [];
    for (const entry of meshes) {
      const obj = entry?.object3d;
      if (!obj || !obj.material) continue;
      if (Array.isArray(obj.material)) {
        for (let i = 0; i < obj.material.length; i++) {
          obj.material[i] = visit(obj.material[i]);
        }
      } else {
        const next = visit(obj.material);
        if (next !== obj.material) obj.material = next;
      }
    }
    if (state.materials.length > 0) {
      standaloneWebGPUTslStates.set(viewer, state);
      viewer.requestRender?.();
    } else {
      standaloneWebGPUTslStates.delete(viewer);
    }
  },
  // tslint:disable-next-line:no-any
  onUpdate(viewer: any, dt: number): void {
    const state = viewer ? standaloneWebGPUTslStates.get(viewer) : undefined;
    if (!state || !state.hasAnimated) return;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    state.elapsedSec += step;
    for (const m of state.materials) {
      m.handle.setTime(state.elapsedSec);
    }
    viewer.requestRender?.();
  },
  // tslint:disable-next-line:no-any
  onClearScene(viewer: any): void {
    if (viewer) standaloneWebGPUTslStates.delete(viewer);
  },
  // tslint:disable-next-line:no-any
  setUniform(viewer: any, materialName: string, uniformName: string, value: unknown): boolean {
    const state = viewer ? standaloneWebGPUTslStates.get(viewer) : undefined;
    if (!state) return false;
    let updated = false;
    for (const m of state.materials) {
      if (materialName && materialName !== '*' && m.matName !== materialName) {
        continue;
      }
      const u = m.graph.uniformSlotByName.get(uniformName);
      if (!u) continue;
      const packed = packUniformVec4(u.type, value as number | readonly number[]);
      m.handle.setUniform(u.slot, packed);
      updated = true;
    }
    if (updated) viewer.requestRender?.();
    return updated;
  },
};

let webgpuTslPluginRegistered = false;

/**
 * Registers `createWebGPUThreeJsRenderer`, native `three/tsl` `NodeMaterial`
 * shader providers (contact shadows, silhouette outlines, transparent-safe
 * bloom), and the native `extras.tsl` -> `MeshStandardNodeMaterial` hydrator on
 * the shared cross-bundle registry.
 */
export function registerWebGPURenderer(): void {
  const reg = getSharedRegistry();
  if (!reg.webgpuNodeShaderProvider) {
    reg.webgpuNodeShaderProvider = createWebGPUNodeShaderProvider();
  }
  if (!reg.tslWebGPUHydrator) {
    reg.tslWebGPUHydrator = hydrateTslGraphToWebGPUMaterial;
  }
  if (!webgpuTslPluginRegistered) {
    webgpuTslPluginRegistered = true;
    registerPlugin(webgpuTslViewerPlugin);
  }
  installWebGPUScreenSpaceAO();
  installLightmapShadows();
  installLocalLightPool();
  installResourceCache();
  installAdaptiveQuality();
  installExtraModel();
  installSectionPlane();
  installLightingRuntime();
  installUsdzAnimExt();
  installAnimationPointer();
  installPlanarMirrors();
  installPostProcessing();
  installInteractivity();

  // Always register as the `'webgpu'` backend on the shared registry so
  // `<three-live renderer="webgpu">` uses WebGPURenderer even when loaded after
  // `three-live.min.js` or `three-live-viewer.min.js`.
  registerWebRendererFactory('webgpu', createWebGPUThreeJsRenderer);

  // When loaded standalone (no WebGL2 viewer bundle registered yet), also serve
  // `'auto'`, `'threejs'`, and `'webgl2'` plus native mobile AR handoff.
  if (!getWebRendererFactory('auto')) {
    registerWebRendererFactory('auto', createWebGPUThreeJsRenderer);
  }
  if (!getWebRendererFactory('threejs')) {
    registerWebRendererFactory('threejs', createWebGPUThreeJsRenderer);
  }
  if (!getWebRendererFactory('webgl2')) {
    // Really WebGL, even where WebGPU is available: WebXR sessions need it.
    registerWebRendererFactory('webgl2', (container, canvas, opts) =>
      new ThreeJsView(container, canvas, {
        ...opts,
        backendFactory: (c, _preferWebGPU, backendOpts) =>
          createWebGPURendererBackend(c, false, backendOpts),
      }),
    );
  }
  if (!ThreeLiveElement.isARSupported()) {
    ThreeLiveElement.registerAR({
      activateAR: activateViewerAR,
      createUSDZBlob: createGLBUSDZBlob,
    });
  }
}

registerWebGPURenderer();

export {
  CAPABILITIES_ALL,
  CAPABILITIES_NONE,
  CAPABILITIES_VIEWER,
  ThreeLiveElement,
  checkHostCapability,
  defineModelViewer,
  describeCameraOrientation,
  hasCapabilityInPolicy,
  isNetworkUrlPermitted,
  isNonNetworkUrl,
  normalizeCapabilities,
  parseCapabilitiesAttribute,
  type ARLaunchOptions,
  type ARLaunchResult,
  type ARMode,
  type ARProvider,
  type CameraState,
  type CapabilityDeniedDetail,
  type RevealMode,
  type ThreeLiveCapabilities,
  type ThreeLiveCapabilitiesInit,
  type ThreeLiveCapabilitiesInput,
  type ThreeLiveCapabilityName,
  type ThreeLiveNetworkPolicy,
  type TouchActionMode,
} from './three-live-element';
export {
  ThreeJsView,
  ThreeJsView as ThreeView,
  parseQualityPreset,
  resolveQualityPresetConfig,
  type AdaptiveAoMode,
  type AdaptiveEffectHints,
  type AdaptiveMirrorMode,
  type AdaptiveQualityState,
  type AdaptiveQualityTier,
  type PerfStats,
  type QualityChangeDetail,
  type QualityPreset,
  type QualityPresetAoQuality,
  type QualityPresetConfig,
  createWebGPURendererBackend,
  createWebGPUNodeShaderProvider,
  getInteractivityVM,
  hydrateTslGraphToWebGPUMaterial,
  installInteractivity,
  interactivityPlugin,
  sendInteractivityEvent,
  activateViewerAR,
  createGLBUSDZBlob,
  createGLBUSDZBlob as createUSDZBlob,
  createSceneViewerIntent,
  glbToUSDZ,
  isQuickLookSupported,
  isSceneViewerSupported,
  launchQuickLook,
  launchSceneViewer,
  parseHotspotVector,
  updateHotspotsForElement,
  type QuickLookOptions,
  type SceneViewerOptions,
};
