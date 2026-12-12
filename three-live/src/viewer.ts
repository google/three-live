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
 * @fileoverview Drop-in `<model-viewer>`-compatible 3D viewer entrypoint for
 * `<three-live>` (`three-live-viewer.min.js`).
 *
 * Bundles `ThreeJsView`, `ThreeLiveElement`, core 3D hotspots, `.hdr` (RGBE)
 * environment/skybox decoding, baked contact shadows, lazy reveal, web a11y,
 * multi-viewer context pooling, lazy compression loaders, and native mobile AR
 * handoff (iOS Quick Look via on-device `glbToUSDZ` + Android Scene Viewer) —
 * WITHOUT WebXR (`xr-live-viewer` / `three-live`) or the scene authoring
 * compiler (`three-author`).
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
import {glbToUSDZ} from './three-convert';
import {ThreeJsView} from './three-js-view';
import {
  CAPABILITIES_VIEWER,
  ThreeLiveElement,
  defineModelViewer,
} from './three-live-element';
import {activateViewerAR, createGLBUSDZBlob} from './viewer-ar';

const createThreeJsRenderer = (
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  opts: any,
) => new ThreeJsView(container, canvas, opts);
ThreeLiveElement.registerRenderer('auto', createThreeJsRenderer);
ThreeLiveElement.registerRenderer('threejs', createThreeJsRenderer);
ThreeLiveElement.registerRenderer('webgpu', createThreeJsRenderer);
ThreeLiveElement.registerRenderer('webgl2', createThreeJsRenderer);

// Viewer-only entrypoint bundles zero script execution, so default to the
// safe viewer capability preset (remote .glb/.hdr + AR handoff, scripts=false)
// and auto-register `<model-viewer>` if not already defined.
ThreeLiveElement.defaultCapabilities = CAPABILITIES_VIEWER;
defineModelViewer();

// Register native mobile AR handoff (iOS Quick Look with runtime glbToUSDZ +
// Android Scene Viewer) without pulling in WebXR or three-author.
ThreeLiveElement.registerAR({
  activateAR: activateViewerAR,
  createUSDZBlob: createGLBUSDZBlob,
});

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
  normalizeCapabilityOrigin,
  parseCapabilities,
  resetCapabilityDenials,
  resolveHostCapabilities,
  sanitizeDiagnosticUrl,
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
  toGLBData,
  type CameraDetail,
  type GLBData,
  type HitDetail,
} from './glb-utils';
export {ThreeJsView, ThreeJsView as ThreeView} from './three-js-view';
export {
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
