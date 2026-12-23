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
 * @fileoverview Single-bundle full WebGPU entrypoint for three-live
 * (`three-live/full-webgpu` / `dist/three-live-full-webgpu.min.js`).
 *
 * Replaces `three-live-full.min.js` on WebGPU-capable browsers so hosts load a
 * single bundle with one copy of Three.js (`three/webgpu` + automatic
 * `WebGLBackend` fallback, no `three.module.js` / WebGL2 `GTAOPass`) plus
 * `three-author`, `studio`, `cad`, `procedural`, `animation`, `ai`, and `tsl`.
 */

import {defineExtraModel, ExtraModelElement} from './extra-model';
import {installMeshHover} from './mesh-hover';
import {getSharedRegistry} from './plugin';
import {registerWebRendererFactory} from './renderer-adapter';
import {installScriptHost} from './script-host';
import {authorScriptRunner, THREE} from './three-author';
import {sceneToGLB} from './three-convert';
import {ThreeJsView} from './three-js-view';
import {ThreeLiveElement} from './three-live-element';
import {createWebGPURendererBackend} from './three-renderer-backend-webgpu';
import {activateAR, createUSDZBlob} from './three-xr';
import {installFollowHost} from './view-xr-hosts';
import {registerWebGPURenderer} from './webgpu-viewer';

import * as ThreeLiveBundleExports from './full-webgpu';

registerWebGPURenderer();
// Honor an explicit `renderer="webgl2"` attribute via WebGPURenderer's
// built-in `WebGLBackend` fallback (no duplicate `three.module.js` required).
registerWebRendererFactory('webgl2', (container, canvas, opts) =>
  new ThreeJsView(container, canvas, {
    ...opts,
    backendFactory: (c, _preferWebGPU, backendOpts) =>
      createWebGPURendererBackend(c, false, backendOpts),
  }),
);

installMeshHover();
ThreeLiveElement.registerAR({activateAR, createUSDZBlob});
getSharedRegistry().xrSceneConverter = {createUSDZBlob, sceneToGLB};
installScriptHost();
installFollowHost();
ThreeLiveElement.registerScriptRunner(authorScriptRunner);

if (typeof window !== 'undefined') {
  (window as any).ThreeLiveBundle = ThreeLiveBundleExports;
}

export * from './ai';
export * from './animation';
export * from './cad';
export * from './procedural';
export * from './studio';
export * from './three-author';
export * from './tsl';
export {defineExtraModel, ExtraModelElement};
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
