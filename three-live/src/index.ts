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
 * @fileoverview Default lean entrypoint for <three-live> Web Component.
 * Bundles the WebGL2 PBR renderer (three-view), Universal Spatial AR (three-xr),
 * and custom element (ThreeLiveElement) without three-author.
 */

import {AdaptiveQualityController, installAdaptiveQuality} from './adaptive-quality';
import {defineExtraModel, ExtraModelElement, installExtraModel} from './extra-model';
import {installWebGLScreenSpaceAO} from './gtao';
import {installLightingRuntime} from './lighting-runtime';
import {installPlanarMirrors} from './mirrors';
import {installPostProcessing} from './postprocessing-plugin';
import {getSharedRegistry} from './plugin';
import {getWebRendererFactory} from './renderer-adapter';
import {installResourceCache} from './resource-lru-cache';
import {installSectionPlane} from './section-plane';
import {installScriptHost} from './script-host';
import {installFollowHost} from './view-xr-hosts';
import {authorScriptRunner, THREE} from './three-author';
import {installLightmapShadows} from './lightmap-shadows';
import {installLocalLightPool} from './local-light-pool';
import {installMeshHover} from './mesh-hover';
import {sceneToGLB} from './three-convert';
// Placed next to their consumers (three-author -> three-convert, and
// three-js-view) for slightly better gzip locality; budgets don't rely on it.
import {installUsdzAnimExt} from './usdz-anim-ext';
import {installAnimationPointer} from './khr-animation-pointer';
import {ThreeJsView} from './three-js-view';
import {ThreeLiveElement} from './three-live-element';
import {
  activateAR,
  createUSDZBlob,
  getARCapabilities,
  getBestARMode,
  isQuickLookSupported,
  isSceneViewerSupported,
  isWebXRSupported,
  type ARCapabilities,
} from './three-xr';

// Real-time GTAO for `ambient-occlusion="gtao" | "auto"` (WebGL GTAOPass).
installWebGLScreenSpaceAO();
// Procedural daylight, declarative mood presets, adaptive exposure, and
// MOZ_lightmap + nearest-N local shadow lights.
installLightmapShadows();
installLocalLightPool();
installResourceCache();
installAdaptiveQuality();
installExtraModel();
installSectionPlane();
// Hover raycast for `onMeshHover` plugins (e.g. a late `three-live/interactivity`).
installMeshHover();
installLightingRuntime();
// Animated / skinned USDZ (UsdSkel, BlendShapes, timeSamples) for AR Quick Look.
installUsdzAnimExt();
// KHR_animation_pointer material / visibility / light track playback.
installAnimationPointer();
// Real-time off-axis planar reflection mirrors (`userData.xr.planarMirror`).
installPlanarMirrors();
// Dual-Kawase bloom and inverted-hull silhouette outlines (`bloom`, `outline`).
installPostProcessing();

// Register upstream Three.js renderer (WebGPURenderer with auto WebGL2 fallback on r171+)
const createThreeJsRenderer = (
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  opts: any,
) => new ThreeJsView(container, canvas, opts);
ThreeLiveElement.registerRenderer('auto', createThreeJsRenderer);
ThreeLiveElement.registerRenderer('threejs', createThreeJsRenderer);
if (!getWebRendererFactory('webgpu')) {
  ThreeLiveElement.registerRenderer('webgpu', (container, canvas, opts) => {
    console.warn(
      '[three-live] renderer="webgpu" requested without a loaded WebGPU bundle ' +
        '(load three-live-full-webgpu.min.js or three-live-webgpu.min.js); falling back to WebGL2.',
    );
    return createThreeJsRenderer(container, canvas, opts);
  });
}
ThreeLiveElement.registerRenderer('webgl2', createThreeJsRenderer);

// Automatically register AR provider, XR scene converter, and Three.js script runner for the default bundle
ThreeLiveElement.registerAR({activateAR, createUSDZBlob});
getSharedRegistry().xrSceneConverter = {createUSDZBlob, sceneToGLB};
installScriptHost();
installFollowHost();
ThreeLiveElement.registerScriptRunner(authorScriptRunner);

export {AdaptiveQualityController, defineExtraModel, ExtraModelElement};
export {
  CAPABILITIES_ALL,
  CAPABILITIES_NONE,
  CAPABILITIES_VIEWER,
  Image,
  Material,
  Model,
  PBRMetallicRoughness,
  Sampler,
  Texture,
  TextureInfo,
  checkHostCapability,
  defineModelViewer,
  hasCapabilityInPolicy,
  isNetworkUrlPermitted,
  isNonNetworkUrl,
  normalizeCapabilityOrigin,
  parseCapabilities,
  resetCapabilityDenials,
  resolveHostCapabilities,
  sanitizeDiagnosticUrl,
  ThreeLiveElement,
  type ARLaunchOptions,
  type ARLaunchResult,
  type ARMode,
  type ARProvider,
  type AssetAnchorMode,
  type AssetBytesResolver,
  type AssetDiagnosticCode,
  type AssetFitMode,
  type AssetMaterialOverride,
  type AssetPlaceholderSpec,
  type AssetResolutionRecord,
  type AssetResolveDiagnostic,
  type AssetResolveResult,
  type AssetResolverLimits,
  type CameraState,
  type CapabilityDeniedDetail,
  type EffectComposerInterface,
  type ExternalRendererCamera,
  type ExternalRendererFramingInfo,
  type ExtraModelChangedDetail,
  type InteractFinger,
  type InteractPath,
  type RendererInterface,
  type SandboxLimits,
  type SandboxLimitsInput,
  type SandboxLimitsProfile,
  type ThreeLiveCapabilities,
  type ThreeLiveCapabilitiesInit,
  type ThreeLiveCapabilitiesInput,
  type ThreeLiveCapabilityName,
  type ThreeLiveNetworkPolicy,
} from './three-live-element';
export {
  evaluateToneMapping,
  packGLBDataToArrayBuffer,
  toGLBData,
  type CameraDetail,
  type GLBData,
  type HitDetail,
  type ToneMappingMode,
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
  activateAR,
  createUSDZBlob,
  getARCapabilities,
  getBestARMode,
  isQuickLookSupported,
  isSceneViewerSupported,
  isWebXRSupported,
  type ARCapabilities,
} from './three-xr';
export {THREE};
