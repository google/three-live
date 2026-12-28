/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Cross-platform baked AO lighting add-on (`three-live/lighting`).
 *
 * Real-time web GTAO (`ambient-occlusion="gtao"`) ships in `three-live` /
 * `three-live-full` (Three.js `GTAOPass`, see `gtao.ts`) and
 * `three-live-webgpu` (`three/tsl` `ao()`, see `webgpu-gtao.ts`). This entry
 * point provides `AOBaker` for cross-platform adaptive-subdivision baked
 * vertex AO (USDZ / mobile).
 */

import {
  AOBaker,
  type AOBakeOptions,
  type AOBakeResult,
  bakeUsdzMeshesAO,
  installAOBakerExtension,
} from './ao-baker';
import {
  AdaptiveExposureController,
  clampReflectionProbeResolution,
  computeEffectiveLightmapIntensity,
  computeSolarPosition,
  createDaylightControls,
  DAYLIGHT_PMREM_SCRUB_INTERVAL_MS,
  dayOfYearFromIsoDate,
  evaluateDaylightState,
  evaluateLampFactor,
  evaluateSolarElevationLighting,
  formatCompassDirection,
  formatHourHHMM,
  formatSolarSeason,
  hasExplicitLightMoodOverride,
  inferSolarLightMapMoods,
  installLightingRuntime,
  isDirectionalSunActive,
  isoDateFromDayOfYear,
  isSolarEventName,
  kelvinToLinearRgb,
  mergeMoodFog,
  mergeMoodSky,
  neutralizeSkyRgb,
  parseDaylightControlsMode,
  parseFogAttribute,
  parseFogFromXR,
  parseLightMapRole,
  parseLightMoodOverrides,
  parseLightMoodOverridesFromXR,
  parseLightRoleFromXR,
  parseMoodBloomOverride,
  parseMoodCatalog,
  parseMoodFogOverride,
  parseMoodLightOverride,
  parseMoodPreset,
  parseMoodSkyOverride,
  parseReflectionProbes,
  parseReflectionProbesFromGltf,
  parseRoleOverrides,
  parseSkyFromXR,
  parseSkyMode,
  parseSolarFromXR,
  parseTimeOfDay,
  renderEquirectangularSkyRGBA,
  resolveActiveReflectionProbe,
  resolveEffectiveLightForMood,
  resolveMoodBloom,
  resolveSolarEventTime,
  shouldMuteAuthoredDirectionalLight,
  solveSolarEvents,
  SUN_ACTIVE_EPS,
  tryParseLightMapRole,
  type AdaptiveExposureConfig,
  type DaylightControlsCallbacks,
  type DaylightControlsHandle,
  type DaylightControlsMode,
  type DaylightControlsSnapshot,
  type DaylightState,
  type FogOptions,
  type FogOverride,
  type FogType,
  type LightBaseline,
  type LightMapRole,
  type MoodBloomOverride,
  type MoodCatalog,
  type MoodLightOverride,
  type MoodLightOverrideInput,
  type MoodPreset,
  type MoodPresetInput,
  type PolarState,
  type ReflectionProbe,
  type ReflectionProbeBounds,
  type ReflectionProbeUpdate,
  type ResolvedBloomOptions,
  type ResolvedLightState,
  type SkyMode,
  type SkyOptions,
  type SkyOverride,
  type SkyRenderOptions,
  type SolarElevationLighting,
  type SolarEvents,
  type SolarOptions,
  type SolarPosition,
} from './lighting-runtime';
import {installLightmapShadows} from './lightmap-shadows';
import {installLocalLightPool} from './local-light-pool';
import {
  getSharedRegistry,
  registerWorkerExtensionInstaller,
} from './plugin';

const reg = getSharedRegistry();
reg.bakeUsdzMeshesAO = bakeUsdzMeshesAO;
installLightmapShadows();
installLocalLightPool();
installLightingRuntime();
registerWorkerExtensionInstaller(installAOBakerExtension);
const threeNs =
  reg.threeNamespace ??
  (typeof globalThis !== 'undefined'
    ? (globalThis as Record<string, unknown>)['THREE']
    : undefined);
if (threeNs) {
  installAOBakerExtension(threeNs, reg);
}

if (typeof globalThis !== 'undefined') {
  (globalThis as Record<string, unknown>)['__tlLightingInstalled'] = true;
}

/** Named 1-bounce irradiance bake presets for `THREE.AOBaker.bake(scene, { ... })`. */
export const LIGHTING_BAKE_PRESETS = {
  daylight: {
    bounce: true,
    bounceIntensity: 0.75,
    sunDirection: [0.45, 0.82, 0.35] as readonly [number, number, number],
    sunColor: [1.0, 0.96, 0.88] as readonly [number, number, number],
    skyColor: [0.45, 0.62, 0.85] as readonly [number, number, number],
    emissiveBoost: 1.0,
  },
  'golden-hour': {
    bounce: true,
    bounceIntensity: 0.85,
    sunDirection: [0.85, 0.28, 0.44] as readonly [number, number, number],
    sunColor: [1.0, 0.68, 0.36] as readonly [number, number, number],
    skyColor: [0.35, 0.42, 0.68] as readonly [number, number, number],
    emissiveBoost: 1.2,
  },
  'night-cove': {
    bounce: true,
    bounceIntensity: 1.0,
    sunDirection: [0, -1, 0] as readonly [number, number, number],
    sunColor: [0, 0, 0] as readonly [number, number, number],
    skyColor: [0, 0, 0] as readonly [number, number, number],
    emissiveBoost: 1.5,
  },
  studio: {
    bounce: true,
    bounceIntensity: 0.65,
    sunDirection: [0.35, 0.85, 0.4] as readonly [number, number, number],
    sunColor: [0.95, 0.96, 1.0] as readonly [number, number, number],
    skyColor: [0.55, 0.58, 0.62] as readonly [number, number, number],
    emissiveBoost: 1.0,
  },
} as const;

export {
  AOBaker,
  AdaptiveExposureController,
  bakeUsdzMeshesAO,
  computeEffectiveLightmapIntensity,
  computeSolarPosition,
  createDaylightControls,
  DAYLIGHT_PMREM_SCRUB_INTERVAL_MS,
  dayOfYearFromIsoDate,
  evaluateDaylightState,
  evaluateLampFactor,
  evaluateSolarElevationLighting,
  formatCompassDirection,
  formatHourHHMM,
  formatSolarSeason,
  hasExplicitLightMoodOverride,
  inferSolarLightMapMoods,
  installAOBakerExtension,
  installLightingRuntime,
  isDirectionalSunActive,
  isoDateFromDayOfYear,
  isSolarEventName,
  kelvinToLinearRgb,
  installLightmapShadows,
  installLocalLightPool,
  mergeMoodFog,
  mergeMoodSky,
  neutralizeSkyRgb,
  parseDaylightControlsMode,
  parseFogAttribute,
  parseFogFromXR,
  parseLightMapRole,
  parseLightMoodOverrides,
  parseLightMoodOverridesFromXR,
  parseLightRoleFromXR,
  parseMoodBloomOverride,
  parseMoodCatalog,
  parseMoodFogOverride,
  parseMoodLightOverride,
  parseMoodPreset,
  parseMoodSkyOverride,
  parseReflectionProbes,
  parseReflectionProbesFromGltf,
  parseRoleOverrides,
  parseSkyFromXR,
  parseSkyMode,
  parseSolarFromXR,
  parseTimeOfDay,
  renderEquirectangularSkyRGBA,
  resolveActiveReflectionProbe,
  resolveEffectiveLightForMood,
  resolveMoodBloom,
  resolveSolarEventTime,
  shouldMuteAuthoredDirectionalLight,
  solveSolarEvents,
  SUN_ACTIVE_EPS,
  tryParseLightMapRole,
  type AOBakeOptions,
  type AOBakeResult,
  type AdaptiveExposureConfig,
  type DaylightControlsCallbacks,
  type DaylightControlsHandle,
  type DaylightControlsMode,
  type DaylightControlsSnapshot,
  type DaylightState,
  type FogOptions,
  type FogOverride,
  type FogType,
  type LightBaseline,
  type LightMapRole,
  type MoodBloomOverride,
  type MoodCatalog,
  type MoodLightOverride,
  type MoodLightOverrideInput,
  type MoodPreset,
  type MoodPresetInput,
  type PolarState,
  type ReflectionProbe,
  type ReflectionProbeBounds,
  type ReflectionProbeUpdate,
  type ResolvedBloomOptions,
  type ResolvedLightState,
  type SkyMode,
  type SkyOptions,
  type SkyOverride,
  type SkyRenderOptions,
  type SolarElevationLighting,
  type SolarEvents,
  type SolarOptions,
  type SolarPosition,
};
