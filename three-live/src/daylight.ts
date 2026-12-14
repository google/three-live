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

import type {LightingRole, LightingTraitOptions} from './xr-trait-schema';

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
    normalizeRawLightingRole(r['emissiveRole']);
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

/** Host mode for automatic dusk/daylight lamp switching. */
export type DaylightLampsMode = 'auto' | 'all-punctual' | 'on' | 'off';

/** Named presets accepted by the `time-of-day` attribute. */
export const TIME_OF_DAY_PRESETS: Readonly<Record<string, number>> = {
  dawn: 6.0,
  morning: 9.0,
  noon: 12.0,
  'golden-hour': 17.5,
  golden_hour: 17.5,
  goldenhour: 17.5,
  dusk: 18.25,
  night: 22.5,
};

/** Evaluated physical solar & sky lighting state for a given hour + azimuth. */
export interface DaylightState {
  /** Normalized hour in `[0, 24)`. */
  readonly hour: number;
  /** Compass azimuth in `[0, 360)`. */
  readonly sunAzimuthDeg: number;
  /** Solar elevation angle in degrees (`-75..+75`). */
  readonly elevationDeg: number;
  /** Unit vector from origin toward the active directional light (sun or moon). */
  readonly lightDirection: readonly [number, number, number];
  /** True when the sun is below `-4°` and directional light falls back to moonlight. */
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
  /** Ambient / IBL intensity multiplier (`0.12..1.0`). */
  readonly ambientIntensity: number;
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

/**
 * Parses `time-of-day` attribute values (`0..24`, named presets, or `'off'`).
 * Returns `null` when time-of-day lighting is disabled (`'off'` / invalid).
 */
export function parseTimeOfDay(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return ((raw % 24) + 24) % 24;
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'off' || s === 'none' || s === 'false') return null;
  if (Object.prototype.hasOwnProperty.call(TIME_OF_DAY_PRESETS, s)) {
    return TIME_OF_DAY_PRESETS[s];
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return ((n % 24) + 24) % 24;
}

/** Parses `sun-azimuth` into `[0, 360)` degrees (default `145`). */
export function parseSunAzimuth(raw: unknown, fallback = 145): number {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return ((n % 360) + 360) % 360;
}

/** Parses `daylight-lamps` mode (`auto | all-punctual | on | off`, default `'auto'`). */
export function parseDaylightLampsMode(raw: unknown): DaylightLampsMode {
  if (typeof raw !== 'string') return 'auto';
  const s = raw.trim().toLowerCase();
  if (s === 'all-punctual' || s === 'on' || s === 'off' || s === 'auto') {
    return s;
  }
  return 'auto';
}

/**
 * Evaluates physical solar elevation, direction, color temperature, sky colors,
 * and ambient IBL intensity for a given normalized hour and compass azimuth.
 */
export function evaluateDaylightState(
  rawHour: number,
  rawAzimuthDeg = 145,
): DaylightState {
  const hour = Number.isFinite(rawHour) ? ((rawHour % 24) + 24) % 24 : 12;
  const sunAzimuthDeg = parseSunAzimuth(rawAzimuthDeg);
  const elevationDeg = 75 * Math.sin(((hour - 6) / 12) * Math.PI);
  const elRad = (elevationDeg * Math.PI) / 180;
  const azRad = (sunAzimuthDeg * Math.PI) / 180;

  const cosEl = Math.cos(elRad);
  const sx = cosEl * Math.sin(azRad);
  const sy = Math.sin(elRad);
  const sz = cosEl * Math.cos(azRad);

  const isNight = elevationDeg < -4;
  let lightDirection: [number, number, number];
  if (isNight) {
    // Elevated opposite-azimuth moonlight so night scenes keep gentle form definition.
    const mx = -sx;
    const my = Math.max(0.35, -sy);
    const mz = -sz;
    const mLen = Math.hypot(mx, my, mz) || 1;
    lightDirection = [mx / mLen, my / mLen, mz / mLen];
  } else {
    const sLen = Math.hypot(sx, sy, sz) || 1;
    lightDirection = [sx / sLen, sy / sLen, sz / sLen];
  }

  const dayT = smoothstep(-6, 15, elevationDeg);
  const horizonWarmth = 1 - smoothstep(0, 32, Math.max(0, elevationDeg));
  const twilightPeak =
    smoothstep(-12, 0, elevationDeg) * (1 - smoothstep(4, 24, elevationDeg));

  const noonSun: [number, number, number] = [1.0, 0.98, 0.94];
  const goldenSun: [number, number, number] = [1.0, 0.62, 0.3];
  const moonColor: [number, number, number] = [0.55, 0.68, 0.92];
  const daySunColor = lerpRgb(noonSun, goldenSun, horizonWarmth);
  const sunColor = lerpRgb(moonColor, daySunColor, smoothstep(-6, -1, elevationDeg));
  const sunIntensity =
    dayT > 0 ? 0.12 + 2.68 * Math.pow(dayT, 0.85) : 0.12;

  const nightZenith: [number, number, number] = [0.04, 0.06, 0.14];
  const twilightZenith: [number, number, number] = [0.22, 0.3, 0.52];
  const dayZenith: [number, number, number] = [0.32, 0.58, 0.92];
  const skyZenithColor = lerpRgb(
    lerpRgb(nightZenith, dayZenith, smoothstep(-8, 22, elevationDeg)),
    twilightZenith,
    twilightPeak * 0.6,
  );

  const nightHorizon: [number, number, number] = [0.07, 0.09, 0.16];
  const twilightHorizon: [number, number, number] = [0.92, 0.52, 0.32];
  const dayHorizon: [number, number, number] = [0.76, 0.86, 0.96];
  const skyHorizonColor = lerpRgb(
    lerpRgb(nightHorizon, dayHorizon, smoothstep(-8, 22, elevationDeg)),
    twilightHorizon,
    twilightPeak * 0.85,
  );

  const nightGround: [number, number, number] = [0.05, 0.05, 0.07];
  const dayGround: [number, number, number] = [0.32, 0.3, 0.28];
  const groundColor = lerpRgb(
    nightGround,
    dayGround,
    smoothstep(-8, 20, elevationDeg),
  );

  const ambientIntensity = 0.12 + 0.88 * smoothstep(-10, 20, elevationDeg);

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
  };
}

/**
 * Evaluates the output multiplier (`0..1`) for a punctual light at a given
 * solar elevation, respecting the `daylight-lamps` policy:
 *
 * - `auto`: modulates only lights tagged with `userData.xr.lighting`
 *   (`interior-lamp`, `exterior-lamp`, `accent`); untagged lights stay at `1.0`.
 * - `all-punctual`: applies the default interior-lamp twilight ramp to untagged
 *   punctual lights as well (opt-in override for legacy/third-party `.glb`s).
 * - `on`: returns `1.0`.
 * - `off`: returns `0.0` for tagged lamps (and all punctual lights if tagged),
 *   leaving untagged lights at `1.0` unless explicitly tagged.
 */
export function evaluateLampFactor(
  elevationDeg: number,
  mode: DaylightLampsMode,
  trait?: LightingTraitOptions | null,
): number {
  if (trait?.role === 'sun') return 1;
  if (mode === 'on') return 1;
  if (mode === 'off') return trait ? 0 : 1;

  let duskThreshold: number;
  let fadeWidth: number;
  if (trait) {
    duskThreshold = trait.duskThreshold;
    fadeWidth = trait.fadeWidth;
  } else if (mode === 'all-punctual') {
    duskThreshold = 10;
    fadeWidth = 12;
  } else {
    // mode === 'auto' and untagged: preserve authored intensity untouched.
    return 1;
  }

  const half = Math.max(0.25, fadeWidth * 0.5);
  const t = clamp01((duskThreshold + half - elevationDeg) / (2 * half));
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates linear RGB procedural sky dome radiance along ray direction
 * `(dx, dy, dz)` for a given `DaylightState`. Mirrored identically in the
 * WebGL sky-dome shader (`ThreeJsView`), Kotlin (`DaylightController.kt`),
 * and Swift (`DaylightController.swift`).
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

  if (ny < 0) {
    const g = smoothstep(0, 0.25, -ny);
    return lerpRgb(state.skyHorizonColor, state.groundColor, g);
  }

  const zenithT = Math.pow(clamp01(ny), 0.55);
  const base = lerpRgb(state.skyHorizonColor, state.skyZenithColor, zenithT);
  const ld = state.lightDirection;
  const sunDot = nx * ld[0] + ny * ld[1] + nz * ld[2];
  const clampedDot = sunDot > 0 ? sunDot : 0;
  const halo =
    Math.pow(clampedDot, state.isNight ? 24 : 14) *
    (state.isNight ? 0.25 : 0.45);
  const disc =
    smoothstep(0.9992, 0.99985, sunDot) * (state.isNight ? 1.2 : 4.5);
  const boost = halo + disc;
  return [
    base[0] + state.sunColor[0] * boost,
    base[1] + state.sunColor[1] * boost,
    base[2] + state.sunColor[2] * boost,
  ];
}

/**
 * Returns true for glossy transparent architectural glazing (`transparent`,
 * `clearcoat >= 0.5`, `roughness <= 0.15`), excluding matte/frosted glass.
 * Mirrored identically in `DaylightController.swift` and `DaylightController.kt`.
 */
export function isReflectiveClearcoatGlass(
  transparent: boolean,
  clearcoat: number,
  roughness: number,
): boolean {
  return (
    transparent &&
    Number.isFinite(clearcoat) &&
    clearcoat >= 0.5 &&
    Number.isFinite(roughness) &&
    roughness <= 0.15
  );
}

/**
 * Evaluates whether a PBR material should receive an independent per-material
 * PMREM `envMap` intensity (decoupled from `scene.environmentIntensity`), and
 * returns the target `envMapIntensity` or `null` to inherit scene ambient IBL.
 *
 * Mirrored identically in `DaylightController.swift` and `DaylightController.kt`.
 */
export function evaluateMaterialEnvIntensity(
  transparent: boolean,
  metallic: number,
  roughness: number,
  clearcoat: number,
  origEnv: number,
  explicitEnv: number | null,
  dielecEnv: number | null,
  daylightAmbient: number | null,
): number | null {
  const dl =
    daylightAmbient !== null && Number.isFinite(daylightAmbient)
      ? clamp01(daylightAmbient)
      : null;
  if (explicitEnv !== null && Number.isFinite(explicitEnv)) {
    const base = explicitEnv > 0 ? explicitEnv : 0;
    return dl !== null ? base * dl : base;
  }
  const orig = Number.isFinite(origEnv) ? Math.max(0, origEnv) : 1;
  const cc = Number.isFinite(clearcoat) ? clamp01(clearcoat) : 0;
  const isGlass = isReflectiveClearcoatGlass(transparent, cc, roughness);
  if (dl !== null) {
    return isGlass ? orig * (1 + 0.35 * cc) * dl : null;
  }
  if (dielecEnv !== null && Number.isFinite(dielecEnv)) {
    const metal = Number.isFinite(metallic) ? clamp01(metallic) : 0;
    if (!transparent && metal > 0.1) {
      return orig * (dielecEnv + (1.05 - dielecEnv) * Math.pow(metal, 0.65));
    }
    if (isGlass) {
      return orig * Math.max(dielecEnv, 1 + 0.35 * cc);
    }
  }
  return null;
}
