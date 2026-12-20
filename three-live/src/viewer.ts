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
import {KTX2Loader} from 'three/examples/jsm/loaders/KTX2Loader.js';
import {getSharedRegistry} from './plugin';
import {getWebRendererFactory} from './renderer-adapter';
import {activateViewerAR, createGLBUSDZBlob} from './viewer-ar';

declare const THREE_LIVE_LAZY_KTX2: boolean;

const createThreeJsRenderer = (
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  opts: any,
) => new ThreeJsView(container, canvas, opts);
ThreeLiveElement.registerRenderer('auto', createThreeJsRenderer);
ThreeLiveElement.registerRenderer('threejs', createThreeJsRenderer);
if (!getWebRendererFactory('webgpu')) {
  ThreeLiveElement.registerRenderer('webgpu', createThreeJsRenderer);
}
ThreeLiveElement.registerRenderer('webgl2', createThreeJsRenderer);

// Viewer-only entrypoint bundles zero script execution, so default to the
// safe viewer capability preset (remote .glb/.hdr + AR handoff, scripts=false)
// and auto-register `<model-viewer>` if not already defined.
ThreeLiveElement.defaultCapabilities = CAPABILITIES_VIEWER;
defineModelViewer();

// Like `<model-viewer>`, decode KTX2 / Basis textures without host setup: a
// KTX2Loader plus the default `ktx2TranscoderLocation`. Self-contained builds
// bundle it with Zstandard stubbed out (see `zstd-stub.ts`); builds that keep
// `three` external (`THREE_LIVE_LAZY_KTX2`) load it as a lazy chunk instead.
getSharedRegistry().ktx2DefaultLoader = THREE_LIVE_LAZY_KTX2
  ? () =>
      import('three/examples/jsm/loaders/KTX2Loader.js').then(
        (m) => m.KTX2Loader,
      )
  : () => Promise.resolve(KTX2Loader);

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
  ExtraModelElement,
  Image,
  Material,
  Model,
  PBRMetallicRoughness,
  Sampler,
  Texture,
  TextureInfo,
  ThreeLiveElement,
  checkHostCapability,
  defineExtraModel,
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
  type EffectComposerInterface,
  type ExternalRendererCamera,
  type ExternalRendererFramingInfo,
  type ExtraModelChangedDetail,
  type RendererInterface,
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
} from './three-js-view';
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
