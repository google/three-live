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
import {parseHotspotVector, updateHotspotsForElement} from './hotspots';
import {
  getWebRendererFactory,
  registerWebRendererFactory,
  type WebRendererFactory,
} from './renderer-adapter';
import {glbToUSDZ} from './three-convert';
import {ThreeJsView} from './three-js-view';
import {ThreeLiveElement} from './three-live-element';
import {createWebGPURendererBackend} from './three-renderer-backend-webgpu';
import {activateViewerAR, createGLBUSDZBlob} from './viewer-ar';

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

/**
 * Registers `createWebGPUThreeJsRenderer` on the shared cross-bundle registry
 * for `<three-live renderer="webgpu">` (and fills default viewer/AR slots when
 * loaded standalone without `three-live-viewer.min.js` / `three-live.min.js`).
 */
export function registerWebGPURenderer(): void {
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
    registerWebRendererFactory('webgl2', createWebGPUThreeJsRenderer);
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
  createWebGPURendererBackend,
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
