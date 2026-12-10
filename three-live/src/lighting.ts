/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Optional Studio Lighting add-on (`three-live/lighting`,
 * `dist/three-live-lighting.min.js`).
 *
 * Registers real-time WebGL2 & WebGPU Ground-Truth Ambient Occlusion (GTAO),
 * cross-platform adaptive-subdivision baked vertex AO (`THREE.AOBaker`), and
 * the shared flat-array SAH BVH (`FlatBVH`, `buildFlatBVH`).
 */

import {registerPlugin} from './plugin';
import {
  AOBaker,
  type AOBakeOptions,
  type AOBakeResult,
  extractProjectionParams,
  getLightingAOStats,
  type GTAOQualityConfig,
  HIGH_RES_GTAO_PIXEL_THRESHOLD,
  installAOBakerExtension,
  type LightingAOStats,
  lightingPlugin,
  normalizeAmbientOcclusionMode,
  normalizeAmbientOcclusionQuality,
  resolveAmbientOcclusionIntensity,
  resolveAmbientOcclusionRadius,
  resolveGTAOQualityConfig,
  screenSpaceAOShaderChunk,
  SSAO_TEXTURE_UNIT,
  webgpuSsaoProvider,
  WGSL_BLUR_SHADER,
  WGSL_GTAO_SHADER,
} from './plugins/lighting';

registerPlugin(lightingPlugin);

// Sentinel checked by build-time isolation assertions (mirrors `three-live-edits`).
if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>)['__tlLightingInstalled'] = true;
}

export {
  AOBaker,
  type AOBakeOptions,
  type AOBakeResult,
  extractProjectionParams,
  getLightingAOStats,
  type GTAOQualityConfig,
  HIGH_RES_GTAO_PIXEL_THRESHOLD,
  installAOBakerExtension,
  type LightingAOStats,
  lightingPlugin,
  normalizeAmbientOcclusionMode,
  normalizeAmbientOcclusionQuality,
  resolveAmbientOcclusionIntensity,
  resolveAmbientOcclusionRadius,
  resolveGTAOQualityConfig,
  screenSpaceAOShaderChunk,
  SSAO_TEXTURE_UNIT,
  webgpuSsaoProvider,
  WGSL_BLUR_SHADER,
  WGSL_GTAO_SHADER,
};
