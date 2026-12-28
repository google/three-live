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
 * @fileoverview Cross-platform physical time-of-day solar model and
 * daylight-dependent lamp switching evaluator.
 *
 * Pure zero-DOM math mirrored identically in Kotlin (`DaylightController.kt`)
 * and Swift (`DaylightController.swift`) so `<three-live time-of-day="...">`
 * and `userData.xr.lighting` behave identically on Web, Android Filament,
 * and iOS/visionOS RealityKit.
 */

import {
  evaluateMaterialEnvIntensity,
  isReflectiveClearcoatGlass,
  parseDaylightLampsMode,
  parseLightMapRole,
  parseSunAzimuth,
  tryParseLightMapRole,
  type DaylightLampsMode,
  type FogOptions,
  type FogType,
  type LightMapRole,
  type SkyMode,
} from './constants';
import type {LightingRole, LightingTraitOptions} from './xr-trait-schema';

export {
  evaluateMaterialEnvIntensity,
  isReflectiveClearcoatGlass,
  parseDaylightLampsMode,
  parseLightMapRole,
  parseSunAzimuth,
  tryParseLightMapRole,
  type DaylightLampsMode,
  type FogOptions,
  type FogType,
  type LightMapRole,
  type SkyMode,
};

/** Procedural sky & neutral IBL configuration (`extras.xr.sky` / host attrs). */
export interface SkyOptions {
  readonly mode: SkyMode;
  /** Cloud cover in `[0, 1]` (default `0`). */
  readonly clouds?: number;
  /** Desaturation applied only to IBL PMREM sky (`0..1`, default `0`). */
  readonly iblNeutrality?: number;
  /** Warm-neutral ground hemisphere lift for IBL PMREM (`0..0.5`, default `0`). */
  readonly iblGroundLift?: number;
}

/** Geographic solar position inputs (`extras.xr.solar` / host attrs). */
export interface SolarOptions {
  /** Geographic latitude in degrees (`-90..+90`, North positive). */
  readonly latitude: number;
  /** Geographic longitude in degrees (`-180..+180`, East positive, default `0`). */
  readonly longitude?: number;
  /** ISO `'YYYY-MM-DD'` date string or day-of-year `1..366` (default `172` = June 21). */
  readonly date?: string | number;
  /** Local clock time in hours (`0..24`). */
  readonly timeOfDay?: number;
  /** Optional symbolic solar event name (e.g. `'sunset'`, `'golden-hour'`) for dynamic date/latitude re-resolution. */
  readonly timeOfDayEvent?: string;
  /** Timezone UTC offset in hours (`-14..+14`; defaults to `longitude / 15` = local solar time). */
  readonly tzOffsetHours?: number;
  /** Compass yaw rotation in degrees (`0`: `-Z` is North, `+X` East, `+Z` South, `-X` West). */
  readonly northYawDeg?: number;
}

/** Evaluated NOAA/Spencer (1971) geographic solar ephemeris result. */
export interface SolarPosition {
  /** Solar elevation above horizon in degrees (`-90..+90`). */
  readonly elevationDeg: number;
  /** Compass azimuth clockwise from North in `[0, 360)` (`0=N, 90=E, 180=S, 270=W`). */
  readonly azimuthDeg: number;
  /** Solar declination in degrees. */
  readonly declinationDeg: number;
  /** Equation of time in minutes. */
  readonly eqTimeMinutes: number;
  /** 1-based day of year (`1..366`). */
  readonly dayOfYear: number;
  /** Right-handed Y-up unit vector from origin toward the sun (with `northYawDeg` applied). */
  readonly unitDir: readonly [number, number, number];
}

/** Polar day/night classification for a given latitude and date (against `-0.833°` horizon). */
export type PolarState = 'normal' | 'polar-day' | 'polar-night';

/** Analytically solved daily solar event times in `[0, 24)` (`null` when elevation threshold is never crossed). */
export interface SolarEvents {
  readonly polarState: PolarState;
  /** Hours above `-0.833°` in `[0, 24]`. */
  readonly dayLengthHours: number;
  readonly minElevationDeg: number;
  readonly maxElevationDeg: number;
  readonly solarNoonHours: number;
  readonly solarMidnightHours: number;
  readonly declinationDeg: number;
  readonly eqTimeMinutes: number;
  readonly dayOfYear: number;
  readonly northYawDeg: number;
  /** Civil dawn (rising `-6°`). */
  readonly dawn: number | null;
  /** Morning blue hour (rising `-4.5°`). */
  readonly blueHourMorning: number | null;
  /** Apparent sunrise (rising `-0.833°`). */
  readonly sunrise: number | null;
  /** Morning golden hour end (rising `+6°`). */
  readonly goldenHourMorning: number | null;
  /** Low morning daylight (rising `+15°`). */
  readonly morning: number | null;
  /** Solar noon (culmination). */
  readonly midday: number;
  /** Afternoon sun (setting `+25°`). */
  readonly afternoon: number | null;
  /** Evening golden hour start (setting `+6°`). */
  readonly goldenHour: number | null;
  /** Apparent sunset (setting `-0.833°`). */
  readonly sunset: number | null;
  /** Evening blue hour (setting `-4.5°`). */
  readonly blueHour: number | null;
  /** Civil dusk (setting `-6°`). */
  readonly dusk: number | null;
  /** Astronomical night onset (setting `-18°`). */
  readonly night: number | null;
}

/** Continuous C1 elevation-driven physical solar lighting output (all colors in linear RGB). */
export interface SolarElevationLighting {
  readonly elevationDeg: number;
  readonly skyZenith: readonly [number, number, number];
  readonly skyHorizon: readonly [number, number, number];
  readonly groundColor: readonly [number, number, number];
  readonly fogHorizonColor: readonly [number, number, number];
  readonly sunColorTempK: number;
  readonly sunColor: readonly [number, number, number];
  /** Pure solar directional intensity (`0` at/below `-1.5°`, smoothly rising through twilight to zenith). */
  readonly sunIntensity: number;
  /** Twilight horizon glow intensity in `[0, 1]` (peaks `-1°..+4°`, tapers to `0` beyond `-14°`/`+22°`). */
  readonly sunsetGlow: number;
  readonly ambientIntensity: number;
  readonly hemisphereIntensity: number;
  /** Sky-visibility baked lightmap multiplier in `[0.06, 1.0]` (`smoothstep(-12, 20, elevationDeg)`). */
  readonly skyAmbientFactor: number;
  /** Continuous electric-lamp / emissive auto-ramp in `[0, 1]` (`smoothstep(10, -4, elevationDeg)`). */
  readonly autoLampFactor: number;
}

/** Options for CPU-rendered WebGPU-native equirectangular procedural sky generation. */
export interface SkyRenderOptions {
  readonly width?: number;
  readonly height?: number;
  readonly mode?: SkyMode;
  readonly zenithColor: readonly [number, number, number];
  readonly horizonColor: readonly [number, number, number];
  readonly groundColor: readonly [number, number, number];
  readonly sunColor: readonly [number, number, number];
  readonly sunDir: readonly [number, number, number];
  /** True solar unit direction for azimuth-aligned twilight glow. */
  readonly solarDir?: readonly [number, number, number];
  /** Optional explicit twilight glow factor `[0, 1]`; defaults to continuous elevation curve. */
  readonly sunsetGlow?: number;
  readonly elevationDeg?: number;
  readonly isNight?: boolean;
  readonly clouds?: number;
  readonly iblNeutrality?: number;
  readonly iblGroundLift?: number;
  /** Optional reusable RGBA8 buffer of length `width * height * 4`. */
  readonly out?: Uint8Array;
}

function normalizeRawLightingRole(raw: unknown): LightingRole | null {
  if (typeof raw !== 'string') return null;
  switch (raw.trim().toLowerCase()) {
    case 'interior':
    case 'interior-lamp':
    case 'interior_lamp':
      return 'interior-lamp';
    case 'exterior':
    case 'exterior-night':
    case 'exterior_night':
    case 'exterior-lamp':
    case 'exterior_lamp':
      return 'exterior-lamp';
    case 'task':
      return 'task';
    case 'accent':
      return 'accent';
    case 'sun':
      return 'sun';
    default:
      return null;
  }
}

function defaultRawLightingParams(role: LightingRole): {
  duskThreshold: number;
  fadeWidth: number;
  emissivePeak: number;
} {
  switch (role) {
    case 'interior-lamp':
      return {duskThreshold: 10, fadeWidth: 12, emissivePeak: 2.5};
    case 'exterior-lamp':
      return {duskThreshold: 2, fadeWidth: 8, emissivePeak: 3.0};
    case 'task':
      return {duskThreshold: 16, fadeWidth: 10, emissivePeak: 2.0};
    case 'accent':
      return {duskThreshold: 6, fadeWidth: 12, emissivePeak: 1.8};
    case 'sun':
      return {duskThreshold: 0, fadeWidth: 12, emissivePeak: 0};
  }
}

/** Lightweight zero-dependency parser for `userData.xr.lighting` traits. */
export function parseRawLightingTrait(raw: unknown): LightingTraitOptions | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const role: LightingRole =
    normalizeRawLightingRole(r['role']) ?? 'interior-lamp';
  const defs = defaultRawLightingParams(role);
  const clamp = (v: unknown, lo: number, hi: number, fb: number): number => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : fb;
    return n < lo ? lo : n > hi ? hi : n;
  };
  const targetMesh =
    typeof r['targetMesh'] === 'string' && r['targetMesh'].length > 0
      ? r['targetMesh'].slice(0, 256)
      : undefined;
  return {
    role,
    duskThreshold: clamp(r['duskThreshold'], -30, 45, defs.duskThreshold),
    fadeWidth: clamp(r['fadeWidth'], 0.5, 45, defs.fadeWidth),
    emissivePeak: clamp(r['emissivePeak'], 0, 20, defs.emissivePeak),
    ...(targetMesh ? {targetMesh} : {}),
  };
}

/**
 * Parses lighting mood metadata from an `xr` trait object (`extras.xr` or
 * `userData.xr`), accepting either nested `xr.lighting` or shorthand
 * `xr.lightRole` / `xr.emissiveRole`.
 */
export function parseRawLightingFromXR(
  xrRaw: unknown,
): LightingTraitOptions | null {
  if (!xrRaw || typeof xrRaw !== 'object' || Array.isArray(xrRaw)) return null;
  const r = xrRaw as Record<string, unknown>;
  const nested = parseRawLightingTrait(r['lighting']);
  if (nested) return nested;
  const role =
    normalizeRawLightingRole(r['lightRole']) ??
    normalizeRawLightingRole(r['emissiveRole']) ??
    normalizeRawLightingRole(r['role']);
  if (!role) return null;
  const defs = defaultRawLightingParams(role);
  const clamp = (v: unknown, lo: number, hi: number, fb: number): number => {
    const n = typeof v === 'number' && Number.isFinite(v) ? v : fb;
    return n < lo ? lo : n > hi ? hi : n;
  };
  const targetMesh =
    typeof r['targetMesh'] === 'string' && r['targetMesh'].length > 0
      ? r['targetMesh'].slice(0, 256)
      : undefined;
  return {
    role,
    duskThreshold: clamp(r['duskThreshold'], -30, 45, defs.duskThreshold),
    fadeWidth: clamp(r['fadeWidth'], 0.5, 45, defs.fadeWidth),
    emissivePeak: clamp(r['emissivePeak'], 0, 20, defs.emissivePeak),
    ...(targetMesh ? {targetMesh} : {}),
  };
}

/** Named presets / fallback equinox hours accepted by `time-of-day` and `mood` attributes. */
export const TIME_OF_DAY_PRESETS: Readonly<Record<string, number>> = {
  dawn: 6.0,
  'blue-hour-morning': 5.75,
  sunrise: 6.0,
  'golden-hour-morning': 6.5,
  morning: 9.0,
  day: 12.0,
  noon: 12.0,
  midday: 12.0,
  afternoon: 16.5,
  'golden-hour': 17.5,
  golden_hour: 17.5,
  goldenhour: 17.5,
  'golden-hour-evening': 17.5,
  sunset: 18.0,
  'blue-hour': 18.2,
  blue_hour: 18.2,
  bluehour: 18.2,
  'blue-hour-evening': 18.2,
  dusk: 18.25,
  twilight: 18.25,
  night: 22.5,
  midnight: 0.0,
};

/** Per-role or per-light declarative mood override (`roleOverrides[role]` / `light.userData.xr.moods[mood]`). */
export interface MoodLightOverride {
  /** Absolute intensity override (`>= 0`, finite). Takes precedence over `intensityScale`. */
  readonly intensity?: number;
  /** Multiplier applied directly to the light's immutable baseline intensity (`>= 0`, finite). */
  readonly intensityScale?: number;
  /** Linear RGB color override (parsed from `#rgb`, `#rrggbb`, or linear `[r, g, b]`). */
  readonly color?: readonly [number, number, number];
  /** Punctual light distance decay override (`0..4`, finite). */
  readonly decay?: number;
}

/** Input accepted for a per-role or per-light mood override (camelCase or snake_case). */
export interface MoodLightOverrideInput {
  intensity?: number;
  intensityScale?: number;
  intensity_scale?: number;
  color?: readonly [number, number, number] | string;
  decay?: number;
}

/** Per-mood post-processing bloom override (`mood.bloom`). `null` disables bloom for the mood. */
export interface MoodBloomOverride {
  readonly enabled?: boolean;
  readonly strength?: number;
  readonly threshold?: number;
  readonly radius?: number;
}

/** Normalized active bloom options after resolving baseline + mood override. */
export interface ResolvedBloomOptions {
  readonly enabled: true;
  readonly strength: number;
  readonly threshold: number;
  readonly radius: number;
}

/** Partial procedural sky override layered over baseline scene/host sky (`mood.sky`). */
export type SkyOverride = Partial<SkyOptions>;

/** Partial distance fog override layered over baseline fog (`mood.fog`). `null` suppresses fog. */
export interface FogOverride {
  readonly type?: FogType;
  readonly color?: string;
  readonly near?: number;
  readonly far?: number;
  readonly density?: number;
  readonly autoMatchHorizon?: boolean;
}

/** Immutable baseline properties snapshotted once for a scene light before mood modulation. */
export interface LightBaseline {
  readonly intensity: number;
  readonly color: readonly [number, number, number];
  readonly decay: number | null;
}

/** Resolved effective punctual light properties for an active mood (zero-drift over baseline). */
export interface ResolvedLightState {
  readonly intensity: number;
  readonly color: [number, number, number];
  readonly decay: number | null;
}

/**
 * Declarative lighting mood preset overriding physical time-of-day defaults
 * (custom dusk/twilight sky & sun colors, punctual light decay, ground bounce
 * toggle, glass reflection attenuation, lamp/emissive scaling, exposure,
 * per-role light overrides, and layered bloom/sky/fog overrides).
 *
 * Mirrored identically in Rust (`compiler/src/daylight.rs`), Swift
 * (`DaylightController.swift`), and Kotlin (`DaylightController.kt`).
 */
export interface MoodPreset {
  /** Optional preset name (e.g. `'dusk'`, `'evening'`, `'golden-hour'`). */
  readonly name?: string;
  /** Base time-of-day hour in `[0, 24)` (`null` means inherit active `timeOfDay`). */
  readonly timeOfDay?: number | null;
  /** Optional symbolic solar event name (e.g. `'sunset'`, `'golden-hour'`) re-solved dynamically when `solar` is active. */
  readonly timeOfDayEvent?: string;
  /** Optional compass sun azimuth override in `[0, 360)`. */
  readonly sunAzimuth?: number;
  /** Optional lamp-switching policy override (`auto | all-punctual | on | off`). */
  readonly daylightLamps?: DaylightLampsMode;
  /** Linear RGB directional light color override. */
  readonly sunColor?: readonly [number, number, number];
  /** Linear RGB sky zenith color override. */
  readonly skyZenithColor?: readonly [number, number, number];
  /** Linear RGB sky horizon color override. */
  readonly skyHorizonColor?: readonly [number, number, number];
  /** Linear RGB ground hemisphere bounce color override. */
  readonly groundColor?: readonly [number, number, number];
  /** Direct directional light intensity override (`0..20`). */
  readonly sunIntensity?: number;
  /** Multiplier applied to directional light intensity (`0..5`, default `1`). */
  readonly sunIntensityScale?: number;
  /** Direct ambient / IBL intensity override (`0..5`). */
  readonly ambientIntensity?: number;
  /** Multiplier applied to ambient / IBL intensity (`0..5`, default `1`). */
  readonly ambientScale?: number;
  /** Direct hemisphere fill intensity override (`0..5`). */
  readonly hemisphereIntensity?: number;
  /** When `true`, zeros ground bounce color & hemisphere fill (unless explicitly overridden). */
  readonly bounceOff?: boolean;
  /** Punctual lamp distance decay override (`0..4`; `null`/omitted keeps authored decay). */
  readonly lightDecay?: number;
  /** Multiplier applied to modulated punctual lamp intensities (`0..10`, default `1`). */
  readonly lampIntensityScale?: number;
  /** Multiplier applied to modulated emissive fixture intensities (`0..10`, default `1`). */
  readonly emissiveScale?: number;
  /** Multiplier applied to clearcoat glass / explicit `envMapIntensity` (excluding opaque metals; `0..2`, default `1`). */
  readonly glassEnvAttenuation?: number;
  /** Optional tone-mapping exposure override (`0.1..4`). */
  readonly exposure?: number;
  /** Optional multiplier applied to `MOZ_lightmap` intensity for this mood (`0..10`, default `1`). */
  readonly lightMapIntensityScale?: number;
  /** Per-role punctual light overrides (keys normalized lowercase; trimmed). */
  readonly roleOverrides?: Readonly<Record<string, MoodLightOverride>>;
  /** Per-mood bloom override (`null` = explicitly disable bloom; `undefined` = inherit baseline). */
  readonly bloom?: MoodBloomOverride | null;
  /** Partial sky override merged onto baseline sky without mutating it. */
  readonly sky?: SkyOverride;
  /** Partial fog override merged onto baseline fog (`null` = suppress fog; `undefined` = inherit baseline). */
  readonly fog?: FogOverride | null;
}

/** Input accepted by `setMood(...)` / `scene.userData.xr.moods[name]`. */
export interface MoodPresetInput {
  name?: string;
  timeOfDay?: string | number | null;
  sunAzimuth?: number;
  daylightLamps?: DaylightLampsMode | string;
  sunColor?: readonly [number, number, number] | string;
  skyZenithColor?: readonly [number, number, number] | string;
  skyHorizonColor?: readonly [number, number, number] | string;
  groundColor?: readonly [number, number, number] | string;
  sunIntensity?: number;
  sunIntensityScale?: number;
  ambientIntensity?: number;
  ambientScale?: number;
  hemisphereIntensity?: number;
  bounceOff?: boolean;
  lightDecay?: number;
  lampIntensityScale?: number;
  emissiveScale?: number;
  glassEnvAttenuation?: number;
  exposure?: number;
  lightMapIntensityScale?: number;
  light_map_intensity_scale?: number;
  roleOverrides?: Record<string, MoodLightOverrideInput>;
  bloom?: MoodBloomOverride | boolean | number | null;
  sky?: SkyOverride | SkyMode | string;
  fog?: FogOverride | string | false | null;
}

/** Named scene-authored mood catalog (`scene.userData.xr.moods`). */
export type MoodCatalog = Readonly<Record<string, MoodPreset>>;

/** Evaluated physical solar & sky lighting state for a given hour + azimuth + optional mood overrides. */
export interface DaylightState {
  /** Normalized hour in `[0, 24)`. */
  readonly hour: number;
  /** Compass azimuth in `[0, 360)`. */
  readonly sunAzimuthDeg: number;
  /** Solar elevation angle in degrees (`-75..+75`). */
  readonly elevationDeg: number;
  /** Unit vector from origin toward the directional sun (horizon-clamped at true solar azimuth when below horizon). */
  readonly lightDirection: readonly [number, number, number];
  /** True when the sun is below `-4°` (night / late civil twilight; directional sun intensity is 0 unless overridden by a mood preset). */
  readonly isNight: boolean;
  /** Linear RGB directional light color. */
  readonly sunColor: readonly [number, number, number];
  /** Directional light intensity (Three.js physical-ish scalar). */
  readonly sunIntensity: number;
  /** Linear RGB sky zenith color. */
  readonly skyZenithColor: readonly [number, number, number];
  /** Linear RGB sky horizon color. */
  readonly skyHorizonColor: readonly [number, number, number];
  /** Linear RGB ground bounce color for hemisphere ambient. */
  readonly groundColor: readonly [number, number, number];
  /** Ambient / IBL intensity multiplier (`0..5`). */
  readonly ambientIntensity: number;
  /** Hemisphere sky/ground bounce intensity (`0..5`, default `0.9 * ambientIntensity`, or `0` when `bounceOff`). */
  readonly hemisphereIntensity: number;
  /** True when ground bounce fill is disabled by the active mood preset. */
  readonly bounceOff: boolean;
  /** Optional punctual lamp distance decay override (`0..4`, or `null` to preserve authored decay). */
  readonly lightDecay: number | null;
  /** Multiplier for modulated punctual lamp intensities (`0..10`, default `1`). */
  readonly lampIntensityScale: number;
  /** Multiplier for modulated emissive fixture intensities (`0..10`, default `1`). */
  readonly emissiveScale: number;
  /** Multiplier for reflective clearcoat glass / explicit `envMapIntensity` (excluding opaque metals; `0..2`, default `1`). */
  readonly glassEnvAttenuation: number;
  /** Optional tone-mapping exposure override (`0.1..4`, or `null` to preserve host exposure). */
  readonly exposure: number | null;
  /** Solar elevation in degrees (alias of `elevationDeg`, `-90..+90`). */
  readonly solarElevationDeg: number;
  /** Solar compass azimuth in degrees (alias of `sunAzimuthDeg`, `[0, 360)`). */
  readonly solarAzimuthDeg: number;
  /** True right-handed unit vector toward the sun (including negative Y below the horizon). */
  readonly sunDirection: readonly [number, number, number];
  /** Continuous solar correlated color temperature in Kelvin (`1850..6200`). */
  readonly sunColorTempK: number;
  /** Continuous twilight horizon glow factor in `[0, 1]`. */
  readonly sunsetGlow: number;
  /** Continuous horizon fog color (linear RGB, tracking `skyHorizonColor`). */
  readonly fogHorizonColor: readonly [number, number, number];
  /** Continuous electric-lamp / emissive auto-ramp in `[0, 1]` (`smoothstep(10, -4, elevationDeg)`). */
  readonly autoLampFactor: number;
  /** Continuous sky-ambient `MOZ_lightmap` scale in `[0.06, 1.0]` (`smoothstep(-12, 20, elevationDeg)`). */
  readonly skyAmbientFactor: number;
  /** Per-mood `MOZ_lightmap` intensity multiplier (`0..10`, default `1`). */
  readonly lightMapIntensityScale: number;
}

/** Minimum directional `sunIntensity` considered active for lighting and shadow casting. */
export const SUN_ACTIVE_EPS = 1e-4;

/** Returns true when a directional solar/mood light intensity is active (`> SUN_ACTIVE_EPS`). */
export function isDirectionalSunActive(sunIntensity: number): boolean {
  return Number.isFinite(sunIntensity) && sunIntensity > SUN_ACTIVE_EPS;
}

function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

function lerpRgb(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
): [number, number, number] {
  const u = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
}

function wrap24(x: number): number {
  return ((x % 24) + 24) % 24;
}

/**
 * Returns the canonical symbolic solar-event key (e.g. `'golden-hour'`, `'sunset'`,
 * `'blue-hour'`, `'midday'`, `'dawn'`, `'sunrise'`, `'night'`) when `raw` is a
 * recognized solar event name, or `null` otherwise.
 */
export function isSolarEventName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let k = raw
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (k === 'goldenhour') k = 'golden-hour';
  else if (k === 'bluehour') k = 'blue-hour';
  else if (k === 'goldenhour-morning') k = 'golden-hour-morning';
  else if (k === 'goldenhour-evening') k = 'golden-hour-evening';
  else if (k === 'bluehour-morning') k = 'blue-hour-morning';
  else if (k === 'bluehour-evening') k = 'blue-hour-evening';
  return Object.prototype.hasOwnProperty.call(TIME_OF_DAY_PRESETS, k) ? k : null;
}

/**
 * Continuous C1 Tanner/Planckian correlated color temperature (`1000..40000 K`)
 * to linear sRGB `[r, g, b]` in `[0, 1]`. Mirrored identically across TS, Rust,
 * Swift, and Kotlin.
 */
export function kelvinToLinearRgb(kelvin: number): [number, number, number] {
  const k = Number.isFinite(kelvin) ? (kelvin < 1000 ? 1000 : kelvin > 40000 ? 40000 : kelvin) : 5750;
  const t = k / 100;
  const rLo = 1;
  const gLo = clamp01((99.4708025861 * Math.log(t) - 161.1195681661) / 255);
  const bLo =
    t <= 19
      ? 0
      : clamp01((138.5177312231 * Math.log(t - 10) - 305.0447927307) / 255) *
        smoothstep(19, 20.5, t);
  if (t <= 64) {
    return [srgbToLinear(rLo), srgbToLinear(gLo), srgbToLinear(bLo)];
  }
  const rHi = clamp01((329.698727446 * Math.pow(t - 60, -0.1332047592)) / 255);
  const gHi = clamp01((288.1221695283 * Math.pow(t - 60, -0.0755148492)) / 255);
  const bHi = 1;
  const w = smoothstep(64, 68, t);
  return [
    srgbToLinear(rLo + (rHi - rLo) * w),
    srgbToLinear(gLo + (gHi - gLo) * w),
    srgbToLinear(bLo + (bHi - bLo) * w),
  ];
}

// Physical solar-elevation knots (strictly ascending deg):
// [elev, zR,zG,zB, hR,hG,hB, gR,gG,gB, sunCCT_K, sunIntensity, ambientIntensity]
const SOLAR_ELEVATION_KNOTS: ReadonlyArray<readonly number[]> = [
  [-18, 0.02, 0.03, 0.08, 0.04, 0.06, 0.12, 0.03, 0.03, 0.05, 1850, 0.0, 0.1],
  [-12, 0.04, 0.07, 0.17, 0.09, 0.12, 0.24, 0.05, 0.05, 0.08, 1850, 0.0, 0.14],
  [-6, 0.09, 0.16, 0.36, 0.34, 0.28, 0.42, 0.08, 0.08, 0.11, 1850, 0.0, 0.24],
  [-2, 0.16, 0.25, 0.48, 0.78, 0.42, 0.28, 0.12, 0.11, 0.12, 1850, 0.0, 0.36],
  [0, 0.2, 0.32, 0.56, 0.92, 0.49, 0.28, 0.15, 0.13, 0.13, 1850, 0.18, 0.45],
  [3, 0.24, 0.41, 0.69, 0.94, 0.6, 0.36, 0.2, 0.18, 0.16, 2800, 0.78, 0.58],
  [6, 0.27, 0.48, 0.78, 0.91, 0.7, 0.49, 0.24, 0.22, 0.2, 3600, 1.38, 0.7],
  [15, 0.31, 0.56, 0.89, 0.81, 0.83, 0.88, 0.3, 0.28, 0.26, 4800, 2.25, 0.9],
  [35, 0.32, 0.58, 0.92, 0.76, 0.86, 0.96, 0.32, 0.3, 0.28, 5650, 2.72, 0.99],
  [65, 0.3, 0.57, 0.94, 0.74, 0.86, 0.97, 0.33, 0.31, 0.29, 6050, 2.8, 1.0],
  [90, 0.28, 0.56, 0.95, 0.73, 0.86, 0.98, 0.33, 0.31, 0.29, 6200, 2.82, 1.0],
];

/**
 * Evaluates pure, deterministic, C1-continuous physical solar & sky lighting solely
 * from solar elevation angle (`elevationDeg` clamped to `[-90, 90]`).
 * Mirrored identically in Rust, Swift, and Kotlin.
 */
export function evaluateSolarElevationLighting(
  elevationDeg: number,
): SolarElevationLighting {
  const e = Number.isFinite(elevationDeg)
    ? elevationDeg < -90
      ? -90
      : elevationDeg > 90
        ? 90
        : elevationDeg
    : 45;
  const last = SOLAR_ELEVATION_KNOTS.length - 1;
  let i = 0;
  if (e >= SOLAR_ELEVATION_KNOTS[last]![0]!) {
    i = last - 1;
  } else if (e > SOLAR_ELEVATION_KNOTS[0]![0]!) {
    while (i < last - 1 && e > SOLAR_ELEVATION_KNOTS[i + 1]![0]!) i++;
  }
  const a = SOLAR_ELEVATION_KNOTS[i]!;
  const b = SOLAR_ELEVATION_KNOTS[i + 1]!;
  const u = smoothstep(a[0]!, b[0]!, e);
  const mixK = (k: number) => a[k]! + (b[k]! - a[k]!) * u;
  const skyZenith: [number, number, number] = [mixK(1), mixK(2), mixK(3)];
  const skyHorizon: [number, number, number] = [mixK(4), mixK(5), mixK(6)];
  const groundColor: [number, number, number] = [mixK(7), mixK(8), mixK(9)];
  const fogHorizonColor: [number, number, number] = [
    skyHorizon[0],
    skyHorizon[1],
    skyHorizon[2],
  ];
  const sunColorTempK = mixK(10);
  const sunColor = kelvinToLinearRgb(sunColorTempK);
  const sunIntensity =
    e <= -1.5 ? 0 : e < 0 ? 0.18 * smoothstep(-1.5, 0, e) : mixK(11);
  const sunsetGlow = smoothstep(-14, -1, e) * (1 - smoothstep(4, 22, e));
  const ambientIntensity = mixK(12);
  const hemisphereIntensity = 0.9 * ambientIntensity;
  const skyAmbientFactor = 0.06 + 0.94 * smoothstep(-12, 20, e);
  const autoLampFactor = smoothstep(10, -4, e);
  return {
    elevationDeg: e,
    skyZenith,
    skyHorizon,
    groundColor,
    fogHorizonColor,
    sunColorTempK,
    sunColor,
    sunIntensity,
    sunsetGlow,
    ambientIntensity,
    hemisphereIntensity,
    skyAmbientFactor,
    autoLampFactor,
  };
}

/**
 * Computes effective decoupled `MOZ_lightmap` intensity for continuous solar scrubbing.
 * - `'sky-ambient'`: `base * skyAmbientFactor * (moodScale ?? 1)`
 * - `'electric'`: `base * effectiveElectricFactor * (moodScale ?? 1)` (`off`->0, `on`->1, else `autoLampFactor`)
 * - `'combined'` (default): `base * (moodScale ?? 1)`
 */
export function computeEffectiveLightmapIntensity(
  baseIntensity: number,
  role: LightMapRole | string | null | undefined,
  skyAmbientFactor: number,
  autoLampFactor: number,
  daylightLampsMode: DaylightLampsMode = 'auto',
  moodScale?: number | null,
): number {
  const base = Number.isFinite(baseIntensity) && baseIntensity > 0 ? baseIntensity : 0;
  const ms =
    typeof moodScale === 'number' && Number.isFinite(moodScale) && moodScale >= 0
      ? Math.min(10, moodScale)
      : 1;
  const r = parseLightMapRole(role);
  if (r === 'sky-ambient') {
    const sf = Number.isFinite(skyAmbientFactor) ? clamp01(skyAmbientFactor) : 1;
    return base * sf * ms;
  }
  if (r === 'electric') {
    const af = Number.isFinite(autoLampFactor) ? clamp01(autoLampFactor) : 0;
    const ef =
      daylightLampsMode === 'off' ? 0 : daylightLampsMode === 'on' ? 1 : af;
    return base * ef * ms;
  }
  return base * ms;
}

/**
 * Returns prioritized `extras.xr.lightMapMoods` candidate keys for a continuous
 * solar state (`elevationDeg`, `hour`), or `[]` during full daylight (`> 8°`)
 * so the base `MOZ_lightmap` stays bound.
 */
export function inferSolarLightMapMoods(
  elevationDeg: number,
  hour: number,
): readonly string[] {
  if (!Number.isFinite(elevationDeg) || elevationDeg > 8) return [];
  const am = wrap24(Number.isFinite(hour) ? hour : 12) < 12;
  return (
    elevationDeg <= -10
      ? 'night,midnight,dusk,blue-hour'
      : elevationDeg <= -4
        ? am
          ? 'dawn,blue-hour-morning,blue-hour,dusk,night'
          : 'dusk,blue-hour-evening,blue-hour,twilight,night'
        : elevationDeg <= 1
          ? am
            ? 'sunrise,dawn,dusk'
            : 'sunset,dusk'
          : am
            ? 'golden-hour-morning,golden-hour,sunrise'
            : 'golden-hour-evening,golden-hour,sunset'
  ).split(',');
}

/**
 * Parses `time-of-day` attribute values (`0..24`, named solar events, or `'off'`).
 * When `solar` is provided, symbolic solar events resolve dynamically for that
 * latitude and date via {@link resolveSolarEventTime}.
 * Returns `null` when time-of-day lighting is disabled (`'off'` / invalid).
 */
export function parseTimeOfDay(
  raw: unknown,
  solar?: SolarOptions | null,
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return wrap24(raw);
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'off' || s === 'none' || s === 'false') return null;
  const evHour = resolveSolarEventTime(s, solar);
  if (evHour !== null) return evHour;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return wrap24(n);
}

function srgbToLinear(c: number): number {
  const x = clamp01(c);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

const HEX_RGB_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Parses a hex color (`#rgb` / `#rrggbb`, sRGB -> linear) or linear `[r, g, b]` tuple. */
export function parseMoodColor(raw: unknown): [number, number, number] | undefined {
  if (typeof raw === 'string') {
    const m = HEX_RGB_RE.exec(raw.trim());
    if (!m) return undefined;
    const hex = m[1]!;
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
      return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
    }
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  }
  if (
    Array.isArray(raw) &&
    raw.length >= 3 &&
    typeof raw[0] === 'number' &&
    typeof raw[1] === 'number' &&
    typeof raw[2] === 'number'
  ) {
    const r = raw[0];
    const g = raw[1];
    const b = raw[2];
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      const clampC = (v: number) => (v < 0 ? 0 : v > 10 ? 10 : v);
      return [clampC(r), clampC(g), clampC(b)];
    }
  }
  return undefined;
}

const hasOwn = (o: object, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);

function isForbiddenKey(k: string): boolean {
  return k === '__proto__' || k === 'constructor' || k === 'prototype';
}

function normalizeMoodKey(name: string): string {
  const norm = name
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return isForbiddenKey(norm) || isForbiddenKey(name.trim().toLowerCase()) ? '' : norm;
}

function normalizeRoleKey(name: string): string {
  const norm = name.trim().toLowerCase().slice(0, 64);
  return !norm || isForbiddenKey(norm) ? '' : norm;
}

function clampRange(raw: unknown, lo: number, hi: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return raw < lo ? lo : raw > hi ? hi : raw;
}

function nonNegClamp(raw: unknown, hi: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
  return raw > hi ? hi : raw;
}

/** Parses a single `MoodLightOverride` (rejecting negative/non-finite numbers). */
export function parseMoodLightOverride(raw: unknown): MoodLightOverride | undefined {
  if (!isObj(raw)) return undefined;
  const intensity = nonNegClamp(raw['intensity'], 1e6);
  const intensityScale = nonNegClamp(
    raw['intensityScale'] ?? raw['intensity_scale'],
    100,
  );
  const color = parseMoodColor(raw['color']);
  const decay = nonNegClamp(raw['decay'], 4);
  if (
    intensity === undefined &&
    intensityScale === undefined &&
    color === undefined &&
    decay === undefined
  ) {
    return undefined;
  }
  return {
    ...(intensity !== undefined ? {intensity} : {}),
    ...(intensityScale !== undefined ? {intensityScale} : {}),
    ...(color ? {color} : {}),
    ...(decay !== undefined ? {decay} : {}),
  };
}

/** Parses `mood.roleOverrides` / `role_overrides` (capped at 64 lowercase safe keys). */
export function parseRoleOverrides(
  raw: unknown,
): Record<string, MoodLightOverride> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, MoodLightOverride> = {};
  let count = 0;
  for (const k of Object.keys(raw)) {
    if (isForbiddenKey(k)) continue;
    const key = normalizeRoleKey(k);
    if (!key) continue;
    const ov = parseMoodLightOverride(raw[k]);
    if (!ov) continue;
    const isNew = !hasOwn(out, key);
    if (isNew && count >= 64) break;
    out[key] = ov;
    if (isNew) count++;
  }
  return count > 0 ? out : undefined;
}

/** Parses per-light `userData.xr.moods` (capped at 32 normalized mood keys). */
export function parseLightMoodOverrides(
  raw: unknown,
): Record<string, MoodLightOverride> {
  const out: Record<string, MoodLightOverride> = {};
  if (!isObj(raw)) return out;
  let count = 0;
  for (const k of Object.keys(raw)) {
    if (isForbiddenKey(k)) continue;
    const key = normalizeMoodKey(k);
    if (!key || isOffStr(key)) continue;
    const ov = parseMoodLightOverride(raw[k]);
    if (!ov) continue;
    const isNew = !hasOwn(out, key);
    if (isNew && count >= 32) break;
    out[key] = ov;
    if (isNew) count++;
  }
  return out;
}

/** Extracts normalized per-light `moods` overrides from an `xr` object. */
export function parseLightMoodOverridesFromXR(
  xrRaw: unknown,
): Record<string, MoodLightOverride> {
  return isObj(xrRaw) ? parseLightMoodOverrides(xrRaw['moods']) : {};
}

/**
 * Extracts a light's role string (supporting arbitrary custom roles such as
 * `'pendant'` or `'sconce'` as well as canonical `lighting.role` / `lightRole`).
 */
export function parseLightRoleFromXR(xrRaw: unknown): string | null {
  if (!isObj(xrRaw)) return null;
  const lighting = isObj(xrRaw['lighting']) ? xrRaw['lighting'] : null;
  for (const cand of [
    xrRaw['role'],
    lighting?.['role'],
    xrRaw['lightRole'],
    xrRaw['emissiveRole'],
  ]) {
    if (typeof cand === 'string') {
      const k = normalizeRoleKey(cand);
      if (k) return k;
    }
  }
  return null;
}

/**
 * Parses `mood.bloom`. Returns `null` when explicitly disabled (`null` / `false`),
 * `undefined` when absent/invalid (inherit baseline), or a normalized `MoodBloomOverride`.
 */
export function parseMoodBloomOverride(
  raw: unknown,
): MoodBloomOverride | null | undefined {
  if (raw === null || raw === false) return null;
  if (raw === true) return {enabled: true};
  if (typeof raw === 'number') {
    const s = nonNegClamp(raw, 5);
    if (s === undefined) return undefined;
    return s === 0 ? {enabled: false, strength: 0} : {enabled: true, strength: s};
  }
  if (!isObj(raw)) return undefined;
  const enabled = typeof raw['enabled'] === 'boolean' ? raw['enabled'] : undefined;
  const strength = nonNegClamp(raw['strength'] ?? raw['intensity'], 5);
  const threshold = nonNegClamp(raw['threshold'], 4);
  const radius = nonNegClamp(raw['radius'], 2);
  if (
    enabled === undefined &&
    strength === undefined &&
    threshold === undefined &&
    radius === undefined
  ) {
    return undefined;
  }
  return {
    ...(enabled !== undefined ? {enabled} : {}),
    ...(strength !== undefined ? {strength} : {}),
    ...(threshold !== undefined ? {threshold} : {}),
    ...(radius !== undefined ? {radius} : {}),
  };
}

/** Parses partial `mood.sky` override without injecting a default `mode`. */
export function parseMoodSkyOverride(raw: unknown): SkyOverride | undefined {
  if (typeof raw === 'string') {
    const mode = parseSkyMode(raw);
    return mode ? {mode} : undefined;
  }
  if (!isObj(raw)) return undefined;
  const mode =
    raw['mode'] !== undefined ? (parseSkyMode(raw['mode']) ?? undefined) : undefined;
  const clouds = nonNegClamp(
    raw['clouds'] ?? raw['skyClouds'] ?? raw['sky_clouds'],
    1,
  );
  const iblNeutrality = nonNegClamp(
    raw['iblNeutrality'] ?? raw['ibl_neutrality'],
    1,
  );
  const iblGroundLift = nonNegClamp(
    raw['iblGroundLift'] ?? raw['ibl_ground_lift'],
    0.5,
  );
  if (
    mode === undefined &&
    clouds === undefined &&
    iblNeutrality === undefined &&
    iblGroundLift === undefined
  ) {
    return undefined;
  }
  return {
    ...(mode !== undefined ? {mode} : {}),
    ...(clouds !== undefined ? {clouds} : {}),
    ...(iblNeutrality !== undefined ? {iblNeutrality} : {}),
    ...(iblGroundLift !== undefined ? {iblGroundLift} : {}),
  };
}

function parseMoodFogObj(
  r: Record<string, unknown>,
  lenient = false,
): FogOverride | null | undefined {
  let type: FogType | undefined;
  if (r['type'] !== undefined) {
    if (typeof r['type'] !== 'string') return undefined;
    const rt = r['type'].trim().toLowerCase();
    if (isOffStr(rt)) return null;
    if (rt === 'linear' || rt === 'exp2') type = rt;
    else return undefined;
  }
  const autoCol =
    typeof r['color'] === 'string' && r['color'].trim().toLowerCase() === 'auto';
  const color = autoCol ? undefined : (normFogHex(r['color']) ?? undefined);
  const rawAh = r['autoMatchHorizon'] ?? r['auto_match_horizon'];
  const autoMatchHorizon = autoCol
    ? true
    : typeof rawAh === 'boolean'
      ? rawAh
      : undefined;
  const pn = (v: unknown, hi: number): number | undefined => {
    if (!lenient) return nonNegClamp(v, hi);
    const n = fin(v) ? v : typeof v === 'string' && v.trim() !== '' && fin(+v) ? +v : undefined;
    return n !== undefined ? cl(n, 0, hi) : undefined;
  };
  const near = pn(r['near'], 1e6);
  const far = pn(r['far'], 1e6);
  const density = pn(r['density'], 10);
  if (
    type === undefined &&
    color === undefined &&
    autoMatchHorizon === undefined &&
    near === undefined &&
    far === undefined &&
    density === undefined
  ) {
    return undefined;
  }
  return {
    ...(type !== undefined ? {type} : {}),
    ...(color !== undefined ? {color} : {}),
    ...(near !== undefined ? {near} : {}),
    ...(far !== undefined ? {far} : {}),
    ...(density !== undefined ? {density} : {}),
    ...(autoMatchHorizon !== undefined ? {autoMatchHorizon} : {}),
  };
}

function parseFogStringOverride(s: string): FogOverride | undefined {
  const parts = s.split(/\s+/);
  const kind = parts[0]!.toLowerCase();
  if (kind !== 'linear' && kind !== 'exp2') return undefined;
  let color: string | undefined;
  let autoMatchHorizon: boolean | undefined;
  const nums: number[] = [];
  for (let i = 1; i < parts.length; i++) {
    const tok = parts[i]!;
    const tl = tok.toLowerCase();
    const hx = normFogHex(tok);
    if (tl === 'auto' || tl === 'auto-horizon') autoMatchHorizon = true;
    else if (hx && (tok[0] === '#' || tl.startsWith('0x'))) color = hx;
    else if (fin(+tok)) nums.push(+tok);
    else if (hx) color = hx;
  }
  const base: FogOverride = {
    type: kind,
    ...(color !== undefined ? {color} : {}),
    ...(autoMatchHorizon !== undefined ? {autoMatchHorizon} : {}),
  };
  if (kind === 'exp2') {
    return nums.length > 0 ? {...base, density: cl(nums[0]!, 0, 10)} : base;
  }
  const near = nums.length > 0 ? cl(nums[0]!, 0, 1e6) : undefined;
  const far = nums.length > 1 ? cl(nums[1]!, 0, 1e6) : undefined;
  return {
    ...base,
    ...(near !== undefined ? {near} : {}),
    ...(far !== undefined ? {far} : {}),
  };
}

/**
 * Parses partial `mood.fog` override. Returns `null` when explicitly suppressed
 * (`null`, `false`, `'none'|'off'|'false'`, or `{type:'none'}`), `undefined` when
 * absent/invalid (inherit baseline), or a partial `FogOverride`.
 */
export function parseMoodFogOverride(
  raw: unknown,
  lenient = false,
): FogOverride | null | undefined {
  if (raw === null || raw === false) return null;
  if (isObj(raw)) return parseMoodFogObj(raw, lenient);
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  if (isOffStr(s.toLowerCase())) return null;
  if (s[0] === '{' && s[s.length - 1] === '}') {
    try {
      const j = JSON.parse(s);
      return isObj(j) ? parseMoodFogObj(j, lenient) : undefined;
    } catch {
      return undefined;
    }
  }
  return parseFogStringOverride(s);
}

/** Layers a partial `mood.sky` override onto baseline sky options without mutating `base`. */
export function mergeMoodSky(
  base: SkyOptions | null | undefined,
  override: SkyOverride | null | undefined,
): SkyOptions | null {
  if (!override) return base ? {...base} : null;
  const mode: SkyMode = override.mode ?? base?.mode ?? 'atmospheric';
  const clouds = override.clouds ?? base?.clouds;
  const iblNeutrality = override.iblNeutrality ?? base?.iblNeutrality;
  const iblGroundLift = override.iblGroundLift ?? base?.iblGroundLift;
  return {
    mode,
    ...(clouds !== undefined ? {clouds} : {}),
    ...(iblNeutrality !== undefined ? {iblNeutrality} : {}),
    ...(iblGroundLift !== undefined ? {iblGroundLift} : {}),
  };
}

/**
 * Layers a partial `mood.fog` override onto baseline fog without mutating `base`.
 * `override === undefined` inherits `base`; `override === null` suppresses fog (`null`).
 */
export function mergeMoodFog(
  base: FogOptions | null | undefined,
  override: FogOverride | null | undefined,
): FogOptions | null {
  if (override === undefined) return base ? {...base} : null;
  if (override === null) return null;
  const type: FogType =
    override.type ??
    (override.density !== undefined &&
    override.near === undefined &&
    override.far === undefined
      ? 'exp2'
      : (override.near !== undefined || override.far !== undefined) &&
          override.density === undefined
        ? 'linear'
        : (base?.type ?? 'linear'));
  const color = override.color ?? base?.color ?? '#dbe8f2';
  const autoMatchHorizon =
    override.autoMatchHorizon !== undefined
      ? override.autoMatchHorizon
      : override.color !== undefined
        ? false
        : Boolean(base?.autoMatchHorizon);
  const extra = autoMatchHorizon ? {autoMatchHorizon: true as const} : {};
  if (type === 'exp2') {
    const rawD = override.density ?? base?.density;
    const density = fin(rawD) ? cl(rawD, 0, 10) : 0.01;
    return {type: 'exp2', color, density, ...extra};
  }
  const rawN = override.near ?? base?.near;
  const near = fin(rawN) ? cl(rawN, 0, 1e6) : 10;
  const rawF = override.far ?? base?.far;
  const far = fin(rawF)
    ? Math.max(near + 0.01, cl(rawF, 0, 1e6))
    : Math.max(near + 1, 100);
  return {type: 'linear', color, near, far, ...extra};
}

/**
 * Resolves effective bloom from an immutable baseline and a mood bloom override.
 * `override === undefined` inherits `baseline`; `override === null` or
 * `{enabled: false}` or resolved `strength <= 0` returns `null` (disabled).
 */
export function resolveMoodBloom(
  baseline: MoodBloomOverride | null | undefined,
  override: MoodBloomOverride | null | undefined,
): ResolvedBloomOptions | null {
  const baseEnabled = Boolean(baseline && baseline.enabled !== false);
  const baseStr =
    baseEnabled && fin(baseline!.strength) && baseline!.strength > 0
      ? cl(baseline!.strength, 0, 5)
      : undefined;
  const normBase: ResolvedBloomOptions | null =
    baseStr !== undefined
      ? {
          enabled: true,
          strength: baseStr,
          threshold:
            fin(baseline!.threshold) && baseline!.threshold >= 0
              ? cl(baseline!.threshold, 0, 4)
              : 0.8,
          radius:
            fin(baseline!.radius) && baseline!.radius >= 0
              ? cl(baseline!.radius, 0, 2)
              : 0.5,
        }
      : null;
  if (override === undefined) return normBase;
  if (override === null || override.enabled === false) return null;
  const strength =
    override.strength !== undefined && fin(override.strength) && override.strength >= 0
      ? cl(override.strength, 0, 5)
      : (normBase?.strength ?? 0.35);
  if (strength <= 0) return null;
  const threshold =
    override.threshold !== undefined &&
    fin(override.threshold) &&
    override.threshold >= 0
      ? cl(override.threshold, 0, 4)
      : (normBase?.threshold ?? 0.8);
  const radius =
    override.radius !== undefined && fin(override.radius) && override.radius >= 0
      ? cl(override.radius, 0, 2)
      : (normBase?.radius ?? 0.5);
  return {enabled: true, strength, threshold, radius};
}

function lookupRoleOverride(
  map: Readonly<Record<string, MoodLightOverride>>,
  role: string,
): MoodLightOverride | undefined {
  const key = normalizeRoleKey(role);
  if (!key) return undefined;
  if (hasOwn(map, key)) return map[key];
  const keys = Object.keys(map);
  for (const k of keys) {
    if (!isForbiddenKey(k) && normalizeRoleKey(k) === key) return map[k];
  }
  const canon = normalizeRawLightingRole(key);
  if (!canon) return undefined;
  if (hasOwn(map, canon)) return map[canon];
  for (const k of keys) {
    if (!isForbiddenKey(k) && normalizeRawLightingRole(normalizeRoleKey(k)) === canon) {
      return map[k];
    }
  }
  return undefined;
}

function lookupMoodLightOverride(
  map: Readonly<Record<string, MoodLightOverride>>,
  moodKey: string,
): MoodLightOverride | undefined {
  if (!moodKey || isForbiddenKey(moodKey)) return undefined;
  if (hasOwn(map, moodKey)) return map[moodKey];
  for (const k of Object.keys(map)) {
    if (isForbiddenKey(k)) continue;
    if (normalizeMoodKey(k) === moodKey) return map[k];
  }
  return undefined;
}

/**
 * Returns `true` when the active mood supplies an explicit override for this
 * light via either `preset.roleOverrides[role]` or `perLightMoods[mood]`.
 */
export function hasExplicitLightMoodOverride(
  role: string | null | undefined,
  perLightMoods: Readonly<Record<string, MoodLightOverride>> | null | undefined,
  moodName: string | null | undefined,
  preset: MoodPreset | null | undefined,
): boolean {
  if (preset?.roleOverrides && role && lookupRoleOverride(preset.roleOverrides, role)) {
    return true;
  }
  if (perLightMoods) {
    const reqKey = moodName ? normalizeMoodKey(moodName) : '';
    const presetKey = preset?.name ? normalizeMoodKey(preset.name) : '';
    if (reqKey && lookupMoodLightOverride(perLightMoods, reqKey)) return true;
    if (presetKey && presetKey !== reqKey && lookupMoodLightOverride(perLightMoods, presetKey)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` when an authored directional light acts as a fallback sun that
 * should be muted while physical `daylightSun` is active (untagged or
 * `role: 'sun'` with no explicit mood override). Matches Rust, iOS, and Android.
 */
export function shouldMuteAuthoredDirectionalLight(
  isDirectional: boolean,
  role: string | null | undefined,
  perLightMoods: Readonly<Record<string, MoodLightOverride>> | null | undefined,
  moodName: string | null | undefined,
  preset: MoodPreset | null | undefined,
): boolean {
  if (!isDirectional) return false;
  const norm = role ? normalizeRoleKey(role) : '';
  if (norm && norm !== 'sun' && normalizeRawLightingRole(norm) !== 'sun') return false;
  return !hasExplicitLightMoodOverride(role, perLightMoods, moodName, preset);
}

/**
 * Resolves a single punctual light's effective `{intensity, color, decay}` from its
 * immutable baseline snapshot with strict deterministic precedence (highest wins):
 * 1. `baseline` (`intensity`, exact RGB `color`, `decay`)
 * 2. Global mood modifiers (`baseline.intensity * globalLampFactor`, `globalDecay`)
 * 3. `preset.roleOverrides[role]` (`intensity` replaces; else `intensityScale` multiplies `baseline.intensity` directly!)
 * 4. `perLightMoods[activeMoodName]` (overrides both global and `roleOverrides`)
 *
 * Mirrored 1:1 in Rust (`resolve_light_for_mood`), Swift (`DaylightController.resolveLight`),
 * and Kotlin (`DaylightController.resolveLight`).
 */
export function resolveEffectiveLightForMood(
  baseline: LightBaseline,
  role: string | null | undefined,
  perLightMoods: Readonly<Record<string, MoodLightOverride>> | null | undefined,
  moodName: string | null | undefined,
  preset: MoodPreset | null | undefined,
  globalLampFactor = 1,
  globalDecay: number | null = null,
): ResolvedLightState {
  const baseInt = fin(baseline.intensity) && baseline.intensity >= 0 ? baseline.intensity : 0;
  const gFactor = fin(globalLampFactor) && globalLampFactor >= 0 ? globalLampFactor : 1;
  let intensity = baseInt * gFactor;
  let color: [number, number, number] = [
    baseline.color[0],
    baseline.color[1],
    baseline.color[2],
  ];
  let decay: number | null =
    globalDecay !== null && fin(globalDecay) && globalDecay >= 0
      ? cl(globalDecay, 0, 4)
      : baseline.decay;

  const applyOv = (ov: MoodLightOverride | undefined) => {
    if (!ov) return;
    if (ov.intensity !== undefined && fin(ov.intensity) && ov.intensity >= 0) {
      intensity = cl(ov.intensity, 0, 1e6);
    } else if (
      ov.intensityScale !== undefined &&
      fin(ov.intensityScale) &&
      ov.intensityScale >= 0
    ) {
      intensity = baseInt * cl(ov.intensityScale, 0, 100);
    }
    if (ov.color && ov.color.length >= 3) {
      color = [ov.color[0], ov.color[1], ov.color[2]];
    }
    if (ov.decay !== undefined && fin(ov.decay) && ov.decay >= 0) {
      decay = cl(ov.decay, 0, 4);
    }
  };

  if (preset?.roleOverrides && role) {
    applyOv(lookupRoleOverride(preset.roleOverrides, role));
  }
  if (perLightMoods) {
    const reqKey = moodName ? normalizeMoodKey(moodName) : '';
    const presetKey = preset?.name ? normalizeMoodKey(preset.name) : '';
    const ov =
      (reqKey ? lookupMoodLightOverride(perLightMoods, reqKey) : undefined) ??
      (presetKey && presetKey !== reqKey
        ? lookupMoodLightOverride(perLightMoods, presetKey)
        : undefined);
    applyOv(ov);
  }

  return {intensity, color, decay};
}

function parseMoodObject(
  obj: Record<string, unknown>,
  fallbackName?: string,
): MoodPreset {
  const rawName =
    typeof obj['name'] === 'string' && obj['name'].trim().length > 0
      ? obj['name'].trim().slice(0, 64)
      : fallbackName;
  let timeOfDay: number | null | undefined;
  let timeOfDayEvent: string | undefined;
  const explicitEvent =
    isSolarEventName(obj['timeOfDayEvent'] ?? obj['time_of_day_event']) ??
    undefined;
  if (obj['timeOfDay'] !== undefined) {
    timeOfDay = parseTimeOfDay(obj['timeOfDay']);
    timeOfDayEvent =
      explicitEvent ?? isSolarEventName(obj['timeOfDay']) ?? undefined;
  } else if (obj['time_of_day'] !== undefined) {
    timeOfDay = parseTimeOfDay(obj['time_of_day']);
    timeOfDayEvent =
      explicitEvent ?? isSolarEventName(obj['time_of_day']) ?? undefined;
  } else if (explicitEvent) {
    timeOfDay = TIME_OF_DAY_PRESETS[explicitEvent];
    timeOfDayEvent = explicitEvent;
  } else if (rawName) {
    const evKey = isSolarEventName(normalizeMoodKey(rawName));
    if (evKey) {
      timeOfDay = TIME_OF_DAY_PRESETS[evKey];
      timeOfDayEvent = evKey;
    }
  }
  const rawAz = obj['sunAzimuth'] ?? obj['sun_azimuth'];
  const sunAzimuth =
    typeof rawAz === 'number' && Number.isFinite(rawAz)
      ? parseSunAzimuth(rawAz)
      : undefined;
  const rawLamps = obj['daylightLamps'] ?? obj['daylight_lamps'];
  const daylightLamps =
    typeof rawLamps === 'string' ? parseDaylightLampsMode(rawLamps) : undefined;
  const sunColor = parseMoodColor(obj['sunColor'] ?? obj['sun_color']);
  const skyZenithColor = parseMoodColor(
    obj['skyZenithColor'] ?? obj['sky_zenith_color'],
  );
  const skyHorizonColor = parseMoodColor(
    obj['skyHorizonColor'] ?? obj['sky_horizon_color'],
  );
  const groundColor = parseMoodColor(obj['groundColor'] ?? obj['ground_color']);
  const sunIntensity = clampRange(
    obj['sunIntensity'] ?? obj['sun_intensity'],
    0,
    20,
  );
  const sunIntensityScale = clampRange(
    obj['sunIntensityScale'] ?? obj['sun_intensity_scale'],
    0,
    5,
  );
  const ambientIntensity = clampRange(
    obj['ambientIntensity'] ?? obj['ambient_intensity'],
    0,
    5,
  );
  const ambientScale = clampRange(
    obj['ambientScale'] ?? obj['ambient_scale'],
    0,
    5,
  );
  const hemisphereIntensity = clampRange(
    obj['hemisphereIntensity'] ?? obj['hemisphere_intensity'],
    0,
    5,
  );
  const rawBounceOff = obj['bounceOff'] ?? obj['bounce_off'];
  const bounceOff = typeof rawBounceOff === 'boolean' ? rawBounceOff : undefined;
  const lightDecay = clampRange(obj['lightDecay'] ?? obj['light_decay'], 0, 4);
  const lampIntensityScale = clampRange(
    obj['lampIntensityScale'] ?? obj['lamp_intensity_scale'],
    0,
    10,
  );
  const emissiveScale = clampRange(
    obj['emissiveScale'] ?? obj['emissive_scale'],
    0,
    10,
  );
  const glassEnvAttenuation = clampRange(
    obj['glassEnvAttenuation'] ?? obj['glass_env_attenuation'],
    0,
    2,
  );
  const exposure = clampRange(obj['exposure'], 0.1, 4);
  const lightMapIntensityScale = nonNegClamp(
    obj['lightMapIntensityScale'] ?? obj['light_map_intensity_scale'],
    10,
  );
  const roleOverrides = parseRoleOverrides(
    obj['roleOverrides'] ?? obj['role_overrides'],
  );
  const bloom = hasOwn(obj, 'bloom') ? parseMoodBloomOverride(obj['bloom']) : undefined;
  const sky = hasOwn(obj, 'sky') ? parseMoodSkyOverride(obj['sky']) : undefined;
  const fog = hasOwn(obj, 'fog') ? parseMoodFogOverride(obj['fog']) : undefined;

  return {
    ...(rawName ? {name: rawName} : {}),
    ...(timeOfDay !== undefined ? {timeOfDay} : {}),
    ...(timeOfDayEvent !== undefined ? {timeOfDayEvent} : {}),
    ...(sunAzimuth !== undefined ? {sunAzimuth} : {}),
    ...(daylightLamps !== undefined ? {daylightLamps} : {}),
    ...(sunColor ? {sunColor} : {}),
    ...(skyZenithColor ? {skyZenithColor} : {}),
    ...(skyHorizonColor ? {skyHorizonColor} : {}),
    ...(groundColor ? {groundColor} : {}),
    ...(sunIntensity !== undefined ? {sunIntensity} : {}),
    ...(sunIntensityScale !== undefined ? {sunIntensityScale} : {}),
    ...(ambientIntensity !== undefined ? {ambientIntensity} : {}),
    ...(ambientScale !== undefined ? {ambientScale} : {}),
    ...(hemisphereIntensity !== undefined ? {hemisphereIntensity} : {}),
    ...(bounceOff !== undefined ? {bounceOff} : {}),
    ...(lightDecay !== undefined ? {lightDecay} : {}),
    ...(lampIntensityScale !== undefined ? {lampIntensityScale} : {}),
    ...(emissiveScale !== undefined ? {emissiveScale} : {}),
    ...(glassEnvAttenuation !== undefined ? {glassEnvAttenuation} : {}),
    ...(exposure !== undefined ? {exposure} : {}),
    ...(lightMapIntensityScale !== undefined ? {lightMapIntensityScale} : {}),
    ...(roleOverrides ? {roleOverrides} : {}),
    ...(bloom !== undefined ? {bloom} : {}),
    ...(sky !== undefined ? {sky} : {}),
    ...(fog !== undefined ? {fog} : {}),
  };
}

/**
 * Parses a scene-authored mood catalog (`scene.userData.xr.moods` /
 * `gltf.asset.extras.xr.moods`), capping at 32 presets and normalizing keys.
 */
export function parseMoodCatalog(raw: unknown): MoodCatalog {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, MoodPreset> = {};
  let uniqueCount = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isForbiddenKey(k)) continue;
    const key = normalizeMoodKey(k);
    if (!key || key === 'off' || key === 'none' || key === 'false') continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const isNew = !hasOwn(out, key);
    if (isNew && uniqueCount >= 32) continue;
    out[key] = parseMoodObject(v as Record<string, unknown>, k.trim().slice(0, 64));
    if (isNew) uniqueCount++;
  }
  return out;
}

function parseMoodObjectOrDisable(
  obj: Record<string, unknown>,
): MoodPreset | null {
  const rawTod = obj['timeOfDay'] ?? obj['time_of_day'];
  if (typeof rawTod === 'string') {
    const t = rawTod.trim().toLowerCase();
    if (t === 'off' || t === 'none' || t === 'false') return null;
  }
  const parsed = parseMoodObject(obj);
  if (rawTod === null) {
    if (Object.keys(parsed).length <= (parsed.name ? 2 : 1)) return null;
  }
  return parsed;
}

/**
 * Resolves a mood specifier (preset name, numeric hour, JSON object string, or
 * `MoodPresetInput` object) against an optional scene-authored `MoodCatalog`
 * and the built-in solar presets. Returns `null` when mood is `'off'` / invalid.
 */
export function parseMoodPreset(
  raw: unknown,
  catalog?: MoodCatalog | null,
): MoodPreset | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    const h = parseTimeOfDay(raw);
    return h === null ? null : {timeOfDay: h};
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return parseMoodObjectOrDisable(raw as Record<string, unknown>);
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'off' || lower === 'none' || lower === 'false') return null;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const json = JSON.parse(trimmed);
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        return parseMoodObjectOrDisable(json as Record<string, unknown>);
      }
    } catch {
      return null;
    }
    return null;
  }
  const key = normalizeMoodKey(trimmed);
  if (catalog && Object.prototype.hasOwnProperty.call(catalog, key)) {
    return catalog[key]!;
  }
  const hour = parseTimeOfDay(trimmed);
  if (hour === null) return null;
  const evKey = isSolarEventName(trimmed);
  return {name: key, timeOfDay: hour, ...(evKey ? {timeOfDayEvent: evKey} : {})};
}

/**
 * Evaluates physical solar elevation, direction, color temperature, sky colors,
 * ambient IBL intensity, and optional declarative mood preset overrides.
 * All base curves are strictly elevation-driven and C1-continuous via
 * {@link evaluateSolarElevationLighting}.
 */
export function evaluateDaylightState(
  rawHour: number,
  rawAzimuthDeg = 145,
  preset?: MoodPreset | null,
  solar?: SolarOptions | null,
): DaylightState {
  const hasSolar = Boolean(solar && Number.isFinite(solar.latitude));
  const effectiveHour =
    preset?.timeOfDayEvent && hasSolar
      ? (resolveSolarEventTime(preset.timeOfDayEvent, solar) ?? preset.timeOfDay ?? rawHour)
      : preset?.timeOfDay !== undefined && preset.timeOfDay !== null
        ? preset.timeOfDay
        : rawHour;
  const hour = Number.isFinite(effectiveHour) ? wrap24(effectiveHour) : 12;
  let sunAzimuthDeg: number;
  let elevationDeg: number;
  let sx: number;
  let sy: number;
  let sz: number;
  if (hasSolar && solar) {
    const pos = computeSolarPosition({...solar, timeOfDay: hour});
    sunAzimuthDeg = pos.azimuthDeg;
    elevationDeg = pos.elevationDeg;
    sx = pos.unitDir[0];
    sy = pos.unitDir[1];
    sz = pos.unitDir[2];
  } else {
    sunAzimuthDeg = parseSunAzimuth(
      preset?.sunAzimuth !== undefined ? preset.sunAzimuth : rawAzimuthDeg,
    );
    elevationDeg = 75 * Math.sin(((hour - 6) / 12) * Math.PI);
    const elRad = (elevationDeg * Math.PI) / 180;
    const azRad = (sunAzimuthDeg * Math.PI) / 180;
    const cosEl = Math.cos(elRad);
    sx = cosEl * Math.sin(azRad);
    sy = Math.sin(elRad);
    sz = cosEl * Math.cos(azRad);
  }

  const sLen = Math.hypot(sx, sy, sz) || 1;
  const sunDirection: [number, number, number] = [sx / sLen, sy / sLen, sz / sLen];
  const isNight = elevationDeg < -4;
  let lightDirection: [number, number, number];
  if (sunDirection[1] >= 0) {
    lightDirection = [sunDirection[0], sunDirection[1], sunDirection[2]];
  } else {
    // Project onto the horizon preserving true solar azimuth (no 180° flip, no underground light,
    // and no lookAt colinear-up singularity at nadir -90°).
    const hLen = Math.hypot(sunDirection[0], sunDirection[2]);
    lightDirection =
      hLen > 1e-6 ? [sunDirection[0] / hLen, 0, sunDirection[2] / hLen] : [0, 0, 1];
  }

  const solarL = evaluateSolarElevationLighting(elevationDeg);
  const nightTintColor: [number, number, number] = [0.55, 0.68, 0.92];
  const baseSunColor = lerpRgb(
    nightTintColor,
    solarL.sunColor,
    smoothstep(-6, -1, elevationDeg),
  );
  // No synthetic opposite-azimuth moonlight: solarL.sunIntensity smoothly reaches 0 at <= -1.5°.
  const baseSunIntensity = solarL.sunIntensity;
  const baseSkyZenith: [number, number, number] = [
    solarL.skyZenith[0],
    solarL.skyZenith[1],
    solarL.skyZenith[2],
  ];
  const baseSkyHorizon: [number, number, number] = [
    solarL.skyHorizon[0],
    solarL.skyHorizon[1],
    solarL.skyHorizon[2],
  ];
  const baseGround: [number, number, number] = [
    solarL.groundColor[0],
    solarL.groundColor[1],
    solarL.groundColor[2],
  ];
  const baseAmbient = solarL.ambientIntensity;

  // Apply declarative mood preset overrides consistently across platforms.
  const bounceOff = Boolean(preset?.bounceOff);
  const sunColor: [number, number, number] = preset?.sunColor
    ? [preset.sunColor[0], preset.sunColor[1], preset.sunColor[2]]
    : baseSunColor;
  const rawSunScale = preset?.sunIntensityScale;
  const sunScale =
    rawSunScale !== undefined
      ? (Number.isFinite(rawSunScale) ? Math.max(0, rawSunScale) : 0)
      : 1;
  const rawSunIntensity =
    preset?.sunIntensity !== undefined
      ? preset.sunIntensity
      : baseSunIntensity;
  const sunIntensity =
    (Number.isFinite(rawSunIntensity) ? Math.max(0, rawSunIntensity) : 0) *
    sunScale;
  const skyZenithColor: [number, number, number] = preset?.skyZenithColor
    ? [
        preset.skyZenithColor[0],
        preset.skyZenithColor[1],
        preset.skyZenithColor[2],
      ]
    : baseSkyZenith;
  const skyHorizonColor: [number, number, number] = preset?.skyHorizonColor
    ? [
        preset.skyHorizonColor[0],
        preset.skyHorizonColor[1],
        preset.skyHorizonColor[2],
      ]
    : baseSkyHorizon;
  const fogHorizonColor: [number, number, number] = [
    skyHorizonColor[0],
    skyHorizonColor[1],
    skyHorizonColor[2],
  ];
  const groundColor: [number, number, number] = preset?.groundColor
    ? [preset.groundColor[0], preset.groundColor[1], preset.groundColor[2]]
    : bounceOff
      ? [0, 0, 0]
      : baseGround;
  const ambientScale =
    preset?.ambientScale !== undefined ? preset.ambientScale : 1;
  const ambientIntensity =
    (preset?.ambientIntensity !== undefined
      ? preset.ambientIntensity
      : baseAmbient) * ambientScale;
  const hemisphereIntensity =
    preset?.hemisphereIntensity !== undefined
      ? preset.hemisphereIntensity
      : bounceOff
        ? 0
        : 0.9 * ambientIntensity;
  const lightDecay =
    preset?.lightDecay !== undefined ? preset.lightDecay : null;
  const lampIntensityScale =
    preset?.lampIntensityScale !== undefined ? preset.lampIntensityScale : 1;
  const emissiveScale =
    preset?.emissiveScale !== undefined ? preset.emissiveScale : 1;
  const glassEnvAttenuation =
    preset?.glassEnvAttenuation !== undefined ? preset.glassEnvAttenuation : 1;
  const exposure = preset?.exposure !== undefined ? preset.exposure : null;
  const lightMapIntensityScale =
    preset?.lightMapIntensityScale !== undefined ? preset.lightMapIntensityScale : 1;

  return {
    hour,
    sunAzimuthDeg,
    elevationDeg,
    lightDirection,
    isNight,
    sunColor,
    sunIntensity,
    skyZenithColor,
    skyHorizonColor,
    groundColor,
    ambientIntensity,
    hemisphereIntensity,
    bounceOff,
    lightDecay,
    lampIntensityScale,
    emissiveScale,
    glassEnvAttenuation,
    exposure,
    solarElevationDeg: elevationDeg,
    solarAzimuthDeg: sunAzimuthDeg,
    sunDirection,
    sunColorTempK: solarL.sunColorTempK,
    sunsetGlow: solarL.sunsetGlow,
    fogHorizonColor,
    autoLampFactor: solarL.autoLampFactor,
    skyAmbientFactor: solarL.skyAmbientFactor,
    lightMapIntensityScale,
  };
}

/**
 * Evaluates the output multiplier (`0..1`) for a punctual light at a given
 * solar elevation, respecting the `daylight-lamps` policy:
 *
 * - `auto`: modulates only lights tagged with `userData.xr.lighting`
 *   (`interior-lamp`, `exterior-lamp`, `accent`); untagged lights stay at `1.0`.
 * - `all-punctual`: applies the continuous C1 `autoLampFactor` (`smoothstep(10, -4, elevationDeg)`)
 *   to untagged punctual lights as well.
 * - `on`: returns `1.0`.
 * - `off`: returns `0.0` for tagged lamps, leaving untagged lights at `1.0`.
 */
export function evaluateLampFactor(
  elevationDeg: number,
  mode: DaylightLampsMode,
  trait?: LightingTraitOptions | null,
): number {
  if (trait?.role === 'sun') return 1;
  if (mode === 'on') return 1;
  if (mode === 'off') return trait ? 0 : 1;

  if (trait) {
    const half = Math.max(0.25, trait.fadeWidth * 0.5);
    return smoothstep(trait.duskThreshold + half, trait.duskThreshold - half, elevationDeg);
  }
  if (mode === 'all-punctual') {
    return smoothstep(10, -4, elevationDeg);
  }
  // mode === 'auto' and untagged: preserve authored intensity untouched.
  return 1;
}

/**
 * Evaluates linear RGB procedural sky dome radiance along ray direction
 * `(dx, dy, dz)` for a given `DaylightState`, with continuous twilight horizon
 * glow aligned to the true solar azimuth (`state.sunDirection`).
 */
export function evaluateSkyDomeColor(
  dx: number,
  dy: number,
  dz: number,
  state: DaylightState,
): [number, number, number] {
  const len = Math.hypot(dx, dy, dz) || 1;
  const nx = dx / len;
  const ny = dy / len;
  const nz = dz / len;

  const elev = state.elevationDeg;
  const glow = Number.isFinite(state.sunsetGlow)
    ? clamp01(state.sunsetGlow)
    : smoothstep(-14, -1, elev) * (1 - smoothstep(4, 22, elev));
  const sdVec = state.sunDirection ?? state.lightDirection;
  const gLen = Math.hypot(sdVec[0], sdVec[2]);
  const gx = gLen > 1e-6 ? sdVec[0] / gLen : 1;
  const gz = gLen > 1e-6 ? sdVec[2] / gLen : 0;
  const nHLen = Math.hypot(nx, nz);
  const azAlign = nHLen > 1e-6 ? Math.max(0, (nx * gx + nz * gz) / nHLen) : 0;
  const ay = ny < 0 ? 0 : ny;

  let base: [number, number, number] =
    ny < 0
      ? [state.skyHorizonColor[0], state.skyHorizonColor[1], state.skyHorizonColor[2]]
      : lerpRgb(state.skyHorizonColor, state.skyZenithColor, Math.pow(clamp01(ny), 0.55));
  if (glow > 1e-4) {
    const gw = Math.pow(1 - ay, 4) * glow * (0.15 + 0.85 * Math.pow(azAlign, 1.5)) * 0.45;
    base = lerpRgb(base, [0.98, 0.48, 0.24], gw);
  }
  if (ny < 0) {
    const g = smoothstep(0, 0.25, -ny);
    return lerpRgb(base, state.groundColor, g);
  }

  const ld = state.lightDirection;
  const sunDot = nx * ld[0] + ny * ld[1] + nz * ld[2];
  const clampedDot = sunDot > 0 ? sunDot : 0;
  const dayW = smoothstep(-6, -1, elev);
  const dirVis = smoothstep(-2, 0.5, elev);
  const halo = Math.pow(clampedDot, 24 - 10 * dayW) * (0.25 + 0.2 * dayW);
  const disc = smoothstep(0.9992, 0.99985, sunDot) * (1.2 + 3.3 * dayW);
  const boost = (halo + disc) * clamp01(dirVis);
  return [
    base[0] + state.sunColor[0] * boost,
    base[1] + state.sunColor[1] * boost,
    base[2] + state.sunColor[2] * boost,
  ];
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const cl = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const isObj = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isOffStr = (s: string): boolean => s === 'none' || s === 'off' || s === 'false';

/** Parses a `sky` attribute mode (`gradient | atmospheric | twilight`). */
export function parseSkyMode(raw: unknown): SkyMode | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  return s === 'gradient' || s === 'atmospheric' || s === 'twilight' ? s : null;
}

function normFogHex(raw: unknown): string | null {
  const h2 = (v: number) => cl(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  if (fin(raw)) return '#' + cl(Math.round(raw), 0, 0xffffff).toString(16).padStart(6, '0');
  if (typeof raw === 'string') {
    const t = raw.trim().replace(/^0x/i, '#');
    const m = HEX_RGB_RE.exec(t);
    if (!m) return null;
    const h = m[1]!.toLowerCase();
    return '#' + (h.length === 3 ? h[0]! + h[0]! + h[1]! + h[1]! + h[2]! + h[2]! : h);
  }
  if (Array.isArray(raw) && raw.length >= 3 && fin(raw[0]) && fin(raw[1]) && fin(raw[2])) {
    const [a, b, c] = [raw[0], raw[1], raw[2]];
    const k = a > 1 || b > 1 || c > 1 ? 1 : 255;
    return '#' + h2(a * k) + h2(b * k) + h2(c * k);
  }
  return null;
}

function normFogObj(r: Record<string, unknown>): FogOptions | null {
  const rt = typeof r['type'] === 'string' ? r['type'].trim().toLowerCase() : '';
  if (isOffStr(rt)) return null;
  const type: FogType | null =
    rt === 'linear' || rt === 'exp2'
      ? rt
      : !rt
        ? r['density'] !== undefined && r['near'] === undefined && r['far'] === undefined
          ? 'exp2'
          : 'linear'
        : null;
  if (!type) return null;
  const color = normFogHex(r['color']) ?? '#dbe8f2';
  const ah =
    (typeof r['color'] === 'string' && r['color'].trim().toLowerCase() === 'auto') ||
    r['autoMatchHorizon'] === true ||
    r['auto_match_horizon'] === true;
  const extra = ah ? {autoMatchHorizon: true as const} : {};
  const pn = (v: unknown): number | undefined =>
    fin(v) ? v : typeof v === 'string' && v.trim() !== '' && fin(+v) ? +v : undefined;
  if (type === 'exp2') {
    const d = pn(r['density']);
    return {type, color, density: d !== undefined ? cl(d, 0, 10) : 0.01, ...extra};
  }
  const n = pn(r['near']);
  const f = pn(r['far']);
  const near = n !== undefined ? cl(n, 0, 1e6) : 10;
  return {type, color, near, far: f !== undefined ? Math.max(near + 0.01, cl(f, 0, 1e6)) : Math.max(near + 1, 100), ...extra};
}

/** Parses `<three-live fog="...">` (`linear`/`exp2`/`none`/JSON) or plain object. */
export function parseFogAttribute(raw: unknown): FogOptions | null {
  if (isObj(raw)) return normFogObj(raw);
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || isOffStr(s.toLowerCase())) return null;
  if (s[0] === '{' && s[s.length - 1] === '}') {
    try {
      const j = JSON.parse(s);
      return isObj(j) ? normFogObj(j) : null;
    } catch {
      return null;
    }
  }
  const ov = parseFogStringOverride(s);
  return ov ? mergeMoodFog(null, ov) : null;
}

/** Parses scene-level `extras.xr.fog`. */
export function parseFogFromXR(xrRaw: unknown): FogOptions | null {
  return isObj(xrRaw) ? parseFogAttribute(xrRaw['fog']) : null;
}

/** Converts an ISO `'YYYY-MM-DD'` date or day-of-year (`1..366`) to 1-based DOY (default `172`). */
export function dayOfYearFromIsoDate(date?: string | number | null): number {
  if (fin(date)) return cl(Math.round(date), 1, 366);
  if (typeof date !== 'string') return 172;
  const s = date.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s && fin(+s) ? cl(Math.round(+s), 1, 366) : 172;
  const [y, mo, d] = [+m[1]!, +m[2]!, +m[3]!];
  if (mo < 1 || mo > 12) return 172;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const lens = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (d < 1 || d > lens[mo - 1]!) return 172;
  let sum = d;
  for (let i = 0; i < mo - 1; i++) sum += lens[i]!;
  return sum;
}

/** Converts a 1-based day-of-year (`1..366`) into an ISO `'YYYY-MM-DD'` date string. */
export function isoDateFromDayOfYear(dayOfYear: number, year = 2026): string {
  const y = Number.isFinite(year) ? cl(Math.round(year), 1, 9999) : 2026;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const maxDoy = leap ? 366 : 365;
  let rem = fin(dayOfYear) ? cl(Math.round(dayOfYear), 1, maxDoy) : 172;
  const lens = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let mo = 1;
  for (let i = 0; i < 12; i++) {
    if (rem <= lens[i]!) {
      mo = i + 1;
      break;
    }
    rem -= lens[i]!;
  }
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(rem).padStart(2, '0')}`;
}

function spencerDeclEq(doy: number, hr: number): {eq: number; decl: number} {
  const g = ((2 * Math.PI) / 365) * (doy - 1 + (hr - 12) / 24);
  const eq =
    229.18 *
    (7.5e-5 +
      0.001868 * Math.cos(g) -
      0.032077 * Math.sin(g) -
      0.014615 * Math.cos(2 * g) -
      0.040849 * Math.sin(2 * g));
  const decl =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g);
  return {eq, decl};
}

/**
 * Analytically solves daily solar event clock hours in `[0, 24)` matching the
 * Spencer (1971) / NOAA ephemeris in {@link computeSolarPosition}, including
 * polar-day / polar-night classification and 1-step declination refinement
 * (`< 0.005°` crossing accuracy). Returns `null` for any threshold never crossed.
 * Mirrored identically in Rust, Swift, and Kotlin.
 */
export function solveSolarEvents(
  latitudeDeg: number,
  date?: string | number | null,
  northYawDeg = 0,
  longitudeDeg = 0,
  tzOffsetHours?: number,
): SolarEvents {
  const rad = Math.PI / 180;
  const lat = fin(latitudeDeg) ? cl(latitudeDeg, -90, 90) : 0;
  const lon = fin(longitudeDeg) ? cl(longitudeDeg, -180, 180) : 0;
  const tz = fin(tzOffsetHours) ? cl(tzOffsetHours, -14, 14) : lon / 15;
  const ny = fin(northYawDeg) ? ((northYawDeg % 360) + 360) % 360 : 0;
  const doy = dayOfYearFromIsoDate(date);
  const sinLat = Math.sin(lat * rad);
  const cosLat = Math.cos(lat * rad);

  const s0 = spencerDeclEq(doy, 12);
  const noon0 = wrap24((720 - 4 * lon - s0.eq + 60 * tz) / 60);
  const sn = spencerDeclEq(doy, noon0);
  const solarNoonHours = wrap24((720 - 4 * lon - sn.eq + 60 * tz) / 60);
  const solarMidnightHours = wrap24(solarNoonHours + 12);
  const sinD = Math.sin(sn.decl);
  const cosD = Math.cos(sn.decl);
  const maxElevationDeg = Math.asin(cl(sinLat * sinD + cosLat * cosD, -1, 1)) / rad;
  const minElevationDeg = Math.asin(cl(sinLat * sinD - cosLat * cosD, -1, 1)) / rad;

  const sinRise = Math.sin(-0.833 * rad);
  const denom = cosLat * cosD;
  const cosRise =
    Math.abs(denom) < 1e-12
      ? sinLat * sinD >= sinRise
        ? -2
        : 2
      : (sinRise - sinLat * sinD) / denom;
  const polarState: PolarState =
    cosRise <= -1 ? 'polar-day' : cosRise >= 1 ? 'polar-night' : 'normal';
  const dayLengthHours =
    polarState === 'polar-day'
      ? 24
      : polarState === 'polar-night'
        ? 0
        : ((2 * Math.acos(cosRise)) / rad) / 15;

  const solveCrossing = (targetDeg: number, rising: boolean): number | null => {
    const sinT = Math.sin(targetDeg * rad);
    const at = (eq: number, decl: number): number | null => {
      const d = cosLat * Math.cos(decl);
      if (Math.abs(d) < 1e-12) return null;
      const cosHa = (sinT - sinLat * Math.sin(decl)) / d;
      if (cosHa > 1 || cosHa < -1) return null;
      const haDeg = (Math.acos(cosHa) / rad) * (rising ? -1 : 1);
      return wrap24((720 + 4 * haDeg - 4 * lon - eq + 60 * tz) / 60);
    };
    let h = at(sn.eq, sn.decl);
    if (h === null) return null;
    for (let iter = 0; iter < 6; iter++) {
      const si = spencerDeclEq(doy, h);
      const next = at(si.eq, si.decl);
      if (next === null) return null;
      const rawDiff = Math.abs(next - h);
      const diff = rawDiff > 12 ? 24 - rawDiff : rawDiff;
      h = next;
      if (diff <= 1e-5) break;
    }
    const sv = spencerDeclEq(doy, h);
    const tst = (((h * 60 + sv.eq + 4 * lon - 60 * tz) % 1440) + 1440) % 1440;
    const ha = (tst / 4 - 180) * rad;
    const ev =
      Math.asin(cl(sinLat * Math.sin(sv.decl) + cosLat * Math.cos(sv.decl) * Math.cos(ha), -1, 1)) /
      rad;
    return Math.abs(ev - targetDeg) <= 0.05 ? h : null;
  };

  return {
    polarState,
    dayLengthHours,
    minElevationDeg,
    maxElevationDeg,
    solarNoonHours,
    solarMidnightHours,
    declinationDeg: sn.decl / rad,
    eqTimeMinutes: sn.eq,
    dayOfYear: doy,
    northYawDeg: ny,
    dawn: solveCrossing(-6, true),
    blueHourMorning: solveCrossing(-4.5, true),
    sunrise: solveCrossing(-0.833, true),
    goldenHourMorning: solveCrossing(6, true),
    morning: solveCrossing(15, true),
    midday: solarNoonHours,
    afternoon: solveCrossing(25, false),
    goldenHour: solveCrossing(6, false),
    sunset: solveCrossing(-0.833, false),
    blueHour: solveCrossing(-4.5, false),
    dusk: solveCrossing(-6, false),
    night: solveCrossing(-18, false),
  };
}

/**
 * Resolves a symbolic solar event name (`dawn`, `sunrise`, `morning`, `midday`/`noon`,
 * `afternoon`, `golden-hour`, `sunset`, `blue-hour`, `dusk`/`twilight`, `night`, `midnight`,
 * plus `-morning`/`-evening` variants) into a clock hour in `[0, 24)`.
 *
 * When `solar` is provided, solves dynamically for that latitude and date; on polar day,
 * polar night, or high-latitude white nights where a threshold is uncrossed, clamps cleanly
 * to `solarMidnightHours` (sun stays above target) or `solarNoonHours` (sun stays below).
 * Without `solar`, falls back to {@link TIME_OF_DAY_PRESETS}. Never returns `NaN`.
 */
export function resolveSolarEventTime(
  name: string,
  solar?: SolarOptions | null,
): number | null {
  const key = isSolarEventName(name);
  if (!key) return null;
  if (!solar || !fin(solar.latitude)) {
    return TIME_OF_DAY_PRESETS[key] ?? null;
  }
  const ev = solveSolarEvents(
    solar.latitude,
    solar.date,
    solar.northYawDeg,
    solar.longitude,
    solar.tzOffsetHours,
  );
  const pick = (val: number | null, targetDeg: number): number =>
    val !== null
      ? val
      : ev.minElevationDeg >= targetDeg
        ? ev.solarMidnightHours
        : ev.solarNoonHours;
  switch (key) {
    case 'dawn':
      return pick(ev.dawn, -6);
    case 'blue-hour-morning':
      return pick(ev.blueHourMorning, -4.5);
    case 'sunrise':
      return pick(ev.sunrise, -0.833);
    case 'golden-hour-morning':
      return pick(ev.goldenHourMorning, 6);
    case 'morning':
      return pick(ev.morning, 15);
    case 'midday':
    case 'noon':
    case 'day':
      return ev.midday;
    case 'afternoon':
      return pick(ev.afternoon, 25);
    case 'golden-hour':
    case 'golden-hour-evening':
      return pick(ev.goldenHour, 6);
    case 'sunset':
      return pick(ev.sunset, -0.833);
    case 'blue-hour':
    case 'blue-hour-evening':
      return pick(ev.blueHour, -4.5);
    case 'dusk':
    case 'twilight':
      return pick(ev.dusk, -6);
    case 'night':
      return pick(ev.night, -18);
    case 'midnight':
      return ev.solarMidnightHours;
    default:
      return TIME_OF_DAY_PRESETS[key] ?? null;
  }
}

/** Spencer (1971) / NOAA geographic solar ephemeris (mirrors Rust/Swift/Kotlin to < 0.01°). */
export function computeSolarPosition(
  opts: SolarOptions & {readonly timeOfDay: number},
): SolarPosition {
  const {PI, sin, cos, asin, atan2, hypot} = Math;
  const rad = PI / 180;
  const latR = (fin(opts.latitude) ? cl(opts.latitude, -90, 90) : 0) * rad;
  const lon = fin(opts.longitude) ? cl(opts.longitude, -180, 180) : 0;
  const doy = dayOfYearFromIsoDate(opts.date);
  const hr = fin(opts.timeOfDay) ? wrap24(opts.timeOfDay) : 12;
  const tz = fin(opts.tzOffsetHours) ? cl(opts.tzOffsetHours, -14, 14) : lon / 15;
  const ny = fin(opts.northYawDeg) ? ((opts.northYawDeg % 360) + 360) % 360 : 0;

  const {eq, decl} = spencerDeclEq(doy, hr);

  const ha = ((hr * 60 + eq + 4 * lon - 60 * tz) / 4 - 180) * rad;
  const sinEl = cl(sin(latR) * sin(decl) + cos(latR) * cos(decl) * cos(ha), -1, 1);
  const elR = asin(sinEl);
  const azDeg = (((atan2(-sin(ha) * cos(decl), cos(latR) * sin(decl) - sin(latR) * cos(decl) * cos(ha)) / rad) % 360) + 360) % 360;
  const phi = (azDeg + ny) * rad;
  const ce = cos(elR);
  const [ux, uy, uz] = [ce * sin(phi), sinEl, -ce * cos(phi)];
  const len = hypot(ux, uy, uz) || 1;
  return {
    elevationDeg: elR / rad,
    azimuthDeg: azDeg,
    declinationDeg: decl / rad,
    eqTimeMinutes: eq,
    dayOfYear: doy,
    unitDir: [ux / len, uy / len, uz / len],
  };
}

/** Parses scene-level `extras.xr.sky`. */
export function parseSkyFromXR(xrRaw: unknown): SkyOptions | null {
  if (!isObj(xrRaw)) return null;
  const raw = xrRaw['sky'];
  if (typeof raw === 'string') {
    const mode = parseSkyMode(raw);
    return mode ? {mode} : null;
  }
  if (!isObj(raw)) return null;
  const mode = raw['mode'] !== undefined ? parseSkyMode(raw['mode']) : 'atmospheric';
  if (!mode) return null;
  const clouds = clampRange(raw['clouds'] ?? raw['skyClouds'] ?? raw['sky_clouds'], 0, 1);
  const iblNeutrality = clampRange(raw['iblNeutrality'] ?? raw['ibl_neutrality'], 0, 1);
  const iblGroundLift = clampRange(raw['iblGroundLift'] ?? raw['ibl_ground_lift'], 0, 0.5);
  return {
    mode,
    ...(clouds !== undefined ? {clouds} : {}),
    ...(iblNeutrality !== undefined ? {iblNeutrality} : {}),
    ...(iblGroundLift !== undefined ? {iblGroundLift} : {}),
  };
}

/** Parses scene-level `extras.xr.solar`. */
export function parseSolarFromXR(xrRaw: unknown): SolarOptions | null {
  if (!isObj(xrRaw) || !isObj(xrRaw['solar'])) return null;
  const r = xrRaw['solar'];
  const latitude = clampRange(r['latitude'], -90, 90);
  if (latitude === undefined) return null;
  const longitude = clampRange(r['longitude'], -180, 180);
  const dr = r['date'];
  const drs = typeof dr === 'string' ? dr.trim() : '';
  const date =
    /^\d{4}-\d{2}-\d{2}$/.test(drs)
      ? drs
      : fin(dr)
        ? cl(Math.round(dr), 1, 366)
        : drs !== '' && fin(+drs)
          ? cl(Math.round(+drs), 1, 366)
          : undefined;
  const tzOffsetHours = clampRange(r['tzOffsetHours'] ?? r['tz_offset_hours'] ?? r['tzOffset'], -14, 14);
  const ny = r['northYawDeg'] ?? r['north_yaw_deg'] ?? r['northYaw'];
  const baseSolar: SolarOptions = {
    latitude,
    ...(longitude !== undefined ? {longitude} : {}),
    ...(date !== undefined ? {date} : {}),
    ...(tzOffsetHours !== undefined ? {tzOffsetHours} : {}),
    ...(fin(ny) ? {northYawDeg: parseSunAzimuth(ny, 0)} : {}),
  };
  const rawTod = r['timeOfDay'] ?? r['time_of_day'];
  const timeOfDayEvent = isSolarEventName(rawTod) ?? undefined;
  const timeOfDay = parseTimeOfDay(rawTod, baseSolar);
  return {
    ...baseSolar,
    ...(timeOfDay !== null ? {timeOfDay} : {}),
    ...(timeOfDayEvent !== undefined ? {timeOfDayEvent} : {}),
  };
}

/**
 * Desaturates linear RGB sky radiance toward Rec. 709 luma by `neutrality`
 * (`0..1`) while preserving ground-hemisphere hue (scaled by `1 - groundFactor`
 * across the horizon blend when `isGround` is true), and lifts dark ground
 * samples by `groundLift` (`0..0.5`) without stripping their hue.
 */
export function neutralizeSkyRgb(
  r: number,
  g: number,
  b: number,
  neutrality: number,
  groundLift = 0,
  isGround = false,
  groundFactor = 1,
): [number, number, number] {
  const n = fin(neutrality) ? clamp01(neutrality) : 0;
  const gl = fin(groundLift) ? cl(groundLift, 0, 0.5) : 0;
  const gf = isGround && fin(groundFactor) ? clamp01(groundFactor) : 0;
  const sn = n * (1 - gf);
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  let [or, og, ob] = [r + (l - r) * sn, g + (l - g) * sn, b + (l - b) * sn];
  if (gf > 0 && gl > 0) {
    const a = gl * gf;
    const bl = Math.max(0.55, l);
    if (l > 1e-6) {
      const s = 1 + (bl / l - 1) * a;
      or *= s;
      og *= s;
      ob *= s;
    } else {
      or += (bl - or) * a;
      og += (bl - og) * a;
      ob += (bl - ob) * a;
    }
  }
  return [or, og, ob];
}

function hash3(ix: number, iy: number, iz: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise3(x: number, y: number, z: number): number {
  const [ix, iy, iz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const [fx, fy, fz] = [x - ix, y - iy, z - iz];
  const [ux, uy, uz] = [fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy), fz * fz * (3 - 2 * fz)];
  const lx = (dy: number, dz: number) => {
    const a = hash3(ix, iy + dy, iz + dz);
    return a + (hash3(ix + 1, iy + dy, iz + dz) - a) * ux;
  };
  const n0 = lx(0, 0) + (lx(1, 0) - lx(0, 0)) * uy;
  const n1 = lx(0, 1) + (lx(1, 1) - lx(0, 1)) * uy;
  return n0 + (n1 - n0) * uz;
}

function linToSrgbU8(v: number): number {
  if (!(v > 0)) return 0;
  const c = v <= 0.85 ? v : 0.85 + 0.15 * (1 - Math.exp(-(v - 0.85) * 2.5));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return cl(Math.round(s * 255), 0, 255);
}

let cachedSkyTrigW = 0;
let cachedSkyCp: Float64Array | null = null;
let cachedSkySp: Float64Array | null = null;

function getSkyLonTrig(w: number): {cp: Float64Array; sp: Float64Array} {
  if (cachedSkyTrigW === w && cachedSkyCp && cachedSkySp) {
    return {cp: cachedSkyCp, sp: cachedSkySp};
  }
  const cp = new Float64Array(w);
  const sp = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    const p = ((x + 0.5) / w - 0.5) * 2 * Math.PI;
    cp[x] = Math.cos(p);
    sp[x] = Math.sin(p);
  }
  cachedSkyTrigW = w;
  cachedSkyCp = cp;
  cachedSkySp = sp;
  return {cp, sp};
}

/**
 * Renders a deterministic, WebGPU-native procedural equirectangular RGBA8 (sRGB)
 * sky texture matching Three.js `equirectUv(dir)` (`flipY = false`), using 3D unit
 * directions for seamless longitude wrap (`u = 0/1`) and zero pole pinch.
 */
export function renderEquirectangularSkyRGBA(opts: SkyRenderOptions): Uint8Array {
  const {PI, sin, cos, pow, exp, max, hypot, sqrt, floor, asin} = Math;
  const w = cl(Math.round(fin(opts.width) ? opts.width : 256), 4, 2048);
  const h = cl(Math.round(fin(opts.height) ? opts.height : 128), 2, 1024);
  const out = opts.out && opts.out.length >= w * h * 4 ? opts.out : new Uint8Array(w * h * 4);
  const mode: SkyMode = opts.mode ?? 'gradient';
  const {zenithColor: zc, horizonColor: hc, groundColor: gc, sunColor: sc} = opts;
  const sl = hypot(opts.sunDir[0], opts.sunDir[1], opts.sunDir[2]) || 1;
  const [ldx, ldy, ldz] = [opts.sunDir[0] / sl, opts.sunDir[1] / sl, opts.sunDir[2] / sl];
  const solarSrc = opts.solarDir ?? opts.sunDir;
  const glLen = hypot(solarSrc[0], solarSrc[2]);
  const [hlx, hlz] = glLen > 1e-6 ? [solarSrc[0] / glLen, solarSrc[2] / glLen] : [1, 0];
  const night = Boolean(opts.isNight);
  const elev = fin(opts.elevationDeg)
    ? opts.elevationDeg
    : night
      ? -18
      : (asin(cl(ldy, -1, 1)) * 180) / PI;
  const clouds = fin(opts.clouds) ? clamp01(opts.clouds) : 0;
  const neut = fin(opts.iblNeutrality) ? clamp01(opts.iblNeutrality) : 0;
  const gLift = fin(opts.iblGroundLift) ? cl(opts.iblGroundLift, 0, 0.5) : 0;
  const warmH = 1 - smoothstep(0, 32, max(0, elev));
  const glow = fin(opts.sunsetGlow)
    ? clamp01(opts.sunsetGlow)
    : smoothstep(-14, -1, elev) * (1 - smoothstep(4, 22, elev));
  const dayW = smoothstep(-6, -1, elev);
  const starFade = smoothstep(-5, -14, elev);
  const dirVis = smoothstep(-2, 0.5, elev);
  const twilightFade = fin(opts.elevationDeg)
    ? smoothstep(-12, -6, opts.elevationDeg)
    : night
      ? 0
      : 1;
  const twi = mode === 'twilight' ? twilightFade : mode === 'atmospheric' ? glow * 0.78 : glow;
  const gg = 0.78 - 0.06 * dayW;
  const {cp, sp} = getSkyLonTrig(w);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  let off = 0;
  for (let y = 0; y < h; y++) {
    const lat = ((y + 0.5) / h - 0.5) * PI;
    const ny = sin(lat);
    const cLat = cos(lat);
    const gnd = ny < 0;
    const ay = gnd ? 0 : ny;
    const gb = gnd ? smoothstep(0, 0.25, -ny) : 0;
    const glf = gnd ? smoothstep(0, 0.3, -ny) : 0;
    const zt = gnd ? 0 : pow(ny, mode === 'gradient' ? 0.55 : 0.48);
    const haze = gnd ? 0 : exp(-ny * 3.4) * 0.22;
    const belt = pow(1 - ay, 4) * twi;
    const mid = mode === 'twilight' ? exp(-pow((ay - 0.24) / 0.16, 2)) * 0.45 * twilightFade : 0;
    const boostFade = smoothstep(-0.08, 0.04, ny) * dirVis;
    const cf = !gnd && clouds > 0 && ny > 0.01 ? smoothstep(0.03, 0.25, ny) : 0;
    const cProj = cf > 0 ? 1.85 / (ny + 0.28) : 0;

    for (let x = 0; x < w; x++) {
      const nx = cLat * cp[x]!;
      const nz = cLat * sp[x]!;
      let r = gnd ? hc[0] : lerp(hc[0], zc[0], zt);
      let g = gnd ? hc[1] : lerp(hc[1], zc[1], zt);
      let b = gnd ? hc[2] : lerp(hc[2], zc[2], zt);
      const sd = nx * ldx + ny * ldy + nz * ldz;
      const cd = sd > 0 ? sd : 0;
      if (mode !== 'gradient') {
        if (mid > 0) {
          r = lerp(r, 0.36, mid);
          g = lerp(g, 0.22, mid);
          b = lerp(b, 0.48, mid);
        }
        if (!gnd && (mode !== 'twilight' || twilightFade < 1)) {
          const hz = mode === 'twilight' ? haze * (1 - twilightFade) : haze;
          r = lerp(r, hc[0], hz);
          g = lerp(g, hc[1], hz);
          b = lerp(b, hc[2], hz);
        }
        if (belt > 1e-4) {
          const bw = belt * (0.35 + 0.65 * pow(max(0, cp[x]! * hlx + sp[x]! * hlz), 1.5)) * 0.65;
          r = lerp(r, mode === 'twilight' ? 0.98 : 0.96, bw);
          g = lerp(g, mode === 'twilight' ? 0.44 : 0.58, bw);
          b = lerp(b, mode === 'twilight' ? 0.24 : 0.32, bw);
        }
      } else if (belt > 1e-4) {
        const bw = belt * (0.15 + 0.85 * pow(max(0, cp[x]! * hlx + sp[x]! * hlz), 1.5)) * 0.45;
        r = lerp(r, 0.98, bw);
        g = lerp(g, 0.48, bw);
        b = lerp(b, 0.24, bw);
      }
      if (gnd) {
        r = lerp(r, gc[0], gb);
        g = lerp(g, gc[1], gb);
        b = lerp(b, gc[2], gb);
      }
      if (boostFade > 0) {
        let boost: number;
        if (mode === 'gradient') {
          boost =
            pow(cd, 24 - 10 * dayW) * (0.25 + 0.2 * dayW) +
            smoothstep(0.9992, 0.99985, sd) * (1.2 + 3.3 * dayW);
        } else {
          const dn = 1 + gg * gg - 2 * gg * sd;
          boost =
            ((1 - gg * gg) / (dn * sqrt(dn))) * (0.025 + (0.03 + 0.05 * warmH) * dayW) +
            pow(cd, 48 - 16 * dayW) * (0.18 + 0.2 * dayW) +
            smoothstep(0.9985, 0.9996, sd) * (1.4 + 3.1 * dayW);
        }
        boost *= boostFade;
        r += sc[0] * boost;
        g += sc[1] * boost;
        b += sc[2] * boost;
      }
      if (!gnd && mode !== 'gradient' && starFade > 1e-3 && ny > 0.08) {
        const sh = hash3(floor(nx * 190 + 256), floor(ny * 190 + 256), floor(nz * 190 + 256));
        if (sh > 0.9972) {
          const st = ((sh - 0.9972) / 0.0028) * smoothstep(0.08, 0.35, ny) * 0.65 * starFade;
          r += st * 0.92;
          g += st * 0.95;
          b += st;
        }
      }
      if (cf > 0) {
        const px = nx * cProj + 4.2;
        const py = ny * 1.4 - 1.7;
        const pz = nz * cProj + 8.5;
        const fv =
          0.57 * noise3(px, py, pz) +
          0.29 * noise3(px * 2.03 + 11.3, py * 2.03 - 5.7, pz * 2.03 + 3.1) +
          0.14 * noise3(px * 4.07 - 7.9, py * 4.07 + 13.4, pz * 4.07 - 9.2);
        const lo = 0.74 - clouds * 0.48;
        const mk = smoothstep(lo, lo + 0.26, fv) * cf * Math.min(1, clouds * 1.15);
        if (mk > 1e-4) {
          const sv = pow(cd, 6) * (0.12 + 0.3 * dayW);
          const lb = 0.16 + 0.7 * dayW;
          r = lerp(r, lb * (0.45 * hc[0] + 0.55 * sc[0]) + sc[0] * sv, mk);
          g = lerp(g, lb * (0.45 * hc[1] + 0.55 * sc[1]) + sc[1] * sv, mk);
          b = lerp(b, lb * (0.45 * hc[2] + 0.55 * sc[2]) + sc[2] * sv, mk);
        }
      }
      if (neut > 0 || gLift > 0) {
        const nr = neutralizeSkyRgb(r, g, b, neut, gLift, gnd, glf);
        r = nr[0];
        g = nr[1];
        b = nr[2];
      }
      out[off++] = linToSrgbU8(r);
      out[off++] = linToSrgbU8(g);
      out[off++] = linToSrgbU8(b);
      out[off++] = 255;
    }
  }
  return out;
}
