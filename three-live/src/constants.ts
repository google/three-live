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
 * three-live/src/constants.ts
 * Execution limits, ceilings, and quotas for three-live.
 */

export const SECURITY_3D_EXECUTION_CEILING_MS = 250;
export const SECURITY_3D_INTERRUPT_CHECK_OPCODES = 100000;
export const SECURITY_3D_MAX_HEAP_BYTES = 16 * 1024 * 1024;
export const SECURITY_3D_MAX_VERTICES = 100000;
export const SECURITY_3D_MAX_MESHES = 1000;
export const SECURITY_3D_MAX_INDICES = 300000;
export const SECURITY_3D_MAX_TEXTURES = 16;
export const SECURITY_3D_MAX_TEXTURE_DIMENSION = 2048;
export const SECURITY_3D_SANDBOX_TIMEOUT_MS = 3000;
export const SECURITY_3D_MAX_SCRIPT_BYTES = 1024 * 1024;
export const SECURITY_3D_MAX_CONCURRENT_TASKS = 32;

/**
 * Default `<three-live bloom-threshold>`, shared by the element getter and the
 * postprocessing plugin. Node `userData.xr.bloom` traits keep the
 * cross-platform 0.8 default.
 */
export const HOST_BLOOM_DEFAULT_THRESHOLD = 0.62;

/**
 * Default `<three-live bloom-radius>`, shared by the element getter and the
 * postprocessing plugin. Node `userData.xr.bloom` traits keep the
 * cross-platform 0.5 default.
 */
export const HOST_BLOOM_DEFAULT_RADIUS = 0.75;

/**
 * Parses a numeric attribute value; `null`, empty, whitespace-only, or
 * non-finite values return `fallback`.
 */
export function parseNumericAttr(v: string | null, fallback: number): number {
  const t = v?.trim();
  const n = t ? Number(t) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export const ADAPTIVE_EXPOSURE_DEFAULT_MIN = 0.35;
export const ADAPTIVE_EXPOSURE_DEFAULT_MAX = 2.5;
export const ADAPTIVE_EXPOSURE_DEFAULT_SPEED = 1.5;

/**
 * Parses an `exposure` attribute value (`number | 'auto'`).
 * Returns `'auto'` for `"auto"`, a non-negative finite number for numeric
 * values, or `fallback` (`1.0`) when absent/invalid.
 */
export function parseExposureValue(
  raw: unknown,
  fallback = 1.0,
): number | 'auto' {
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (s === 'auto') return 'auto';
    if (!s) return fallback;
    const n = Number(s);
    return Number.isFinite(n) ? Math.max(0, n) : fallback;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, raw);
  }
  return fallback;
}

/** Host `<three-live daylight-lamps="...">` mode. */
export type DaylightLampsMode = 'auto' | 'all-punctual' | 'on' | 'off';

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
  glassEnvAttenuation = 1,
): number | null {
  const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const dl =
    daylightAmbient !== null && Number.isFinite(daylightAmbient)
      ? Math.max(0, Math.min(5, daylightAmbient))
      : null;
  const glassAtten = Number.isFinite(glassEnvAttenuation)
    ? Math.max(0, Math.min(2, glassEnvAttenuation))
    : 1;
  if (explicitEnv !== null && Number.isFinite(explicitEnv)) {
    const base = explicitEnv > 0 ? explicitEnv : 0;
    return dl !== null ? base * dl * glassAtten : base;
  }
  const orig = Number.isFinite(origEnv) ? Math.max(0, origEnv) : 1;
  const cc = Number.isFinite(clearcoat) ? clamp01(clearcoat) : 0;
  const isGlass = isReflectiveClearcoatGlass(transparent, cc, roughness);
  const hasDielec = dielecEnv !== null && Number.isFinite(dielecEnv);
  if (isGlass) {
    if (dl !== null) return orig * (1 + 0.35 * cc) * dl * glassAtten;
    if (hasDielec) return orig * Math.max(dielecEnv, 1 + 0.35 * cc);
  } else if (hasDielec && !transparent) {
    const metal = Number.isFinite(metallic) ? clamp01(metallic) : 0;
    if (metal > 0.1) {
      return orig * (dielecEnv + ((dl !== null ? 1 : 1.05) - dielecEnv) * Math.pow(metal, 0.65)) * (dl ?? 1);
    }
  }
  return null;
}

/** Procedural equirectangular sky mode (`<three-live sky="...">`). */
export type SkyMode = 'gradient' | 'atmospheric' | 'twilight';

/** Distance fog curve type. */
export type FogType = 'linear' | 'exp2';

/** Cross-platform distance fog specification (`<three-live fog="...">` / `extras.xr.fog`). */
export interface FogOptions {
  readonly type: FogType;
  /** Normalized lowercase `#rrggbb` sRGB hex color. */
  readonly color: string;
  /** Linear fog start distance in meters (`type === 'linear'`). */
  readonly near?: number;
  /** Linear fog full-opacity distance in meters (`type === 'linear'`). */
  readonly far?: number;
  /** Exponential-squared fog density (`type === 'exp2'`). */
  readonly density?: number;
  /** When `true`, syncs fog color to the active daylight sky horizon color. */
  readonly autoMatchHorizon?: boolean;
}

/** Semantic role for a baked `MOZ_lightmap` during continuous solar scrubbing. */
export type LightMapRole = 'sky-ambient' | 'electric' | 'combined';

/** Strictly parses `extras.xr.lightMapRole` (`'sky-ambient' | 'electric' | 'combined'`), or `null`. */
export function tryParseLightMapRole(raw: unknown): LightMapRole | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase().replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (s === 'sky-ambient' || s === 'skyambient') return 'sky-ambient';
  if (s === 'electric') return 'electric';
  if (s === 'combined') return 'combined';
  return null;
}

/** Parses `extras.xr.lightMapRole`, defaulting to `'combined'`. */
export function parseLightMapRole(raw: unknown): LightMapRole {
  return tryParseLightMapRole(raw) ?? 'combined';
}
