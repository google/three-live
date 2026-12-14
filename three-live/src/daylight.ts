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

/** Named presets accepted by `time-of-day` and `mood` attributes. */
export const TIME_OF_DAY_PRESETS: Readonly<Record<string, number>> = {
  dawn: 6.0,
  morning: 9.0,
  day: 12.0,
  noon: 12.0,
  'golden-hour': 17.5,
  golden_hour: 17.5,
  goldenhour: 17.5,
  dusk: 18.25,
  night: 22.5,
};

/**
 * Declarative lighting mood preset overriding physical time-of-day defaults
 * (custom dusk/twilight sky & sun colors, punctual light decay, ground bounce
 * toggle, glass reflection attenuation, lamp/emissive scaling, and exposure).
 *
 * Mirrored identically in Rust (`compiler/src/daylight.rs`), Swift
 * (`DaylightController.swift`), and Kotlin (`DaylightController.kt`).
 */
export interface MoodPreset {
  /** Optional preset name (e.g. `'dusk'`, `'evening'`, `'golden-hour'`). */
  readonly name?: string;
  /** Base time-of-day hour in `[0, 24)` (`null` means inherit active `timeOfDay`). */
  readonly timeOfDay?: number | null;
  /** Optional compass sun azimuth override in `[0, 360)`. */
  readonly sunAzimuth?: number;
  /** Optional lamp-switching policy override (`auto | all-punctual | on | off`). */
  readonly daylightLamps?: DaylightLampsMode;
  /** Linear RGB directional sun/moon color override. */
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
  /** Multiplier applied to clearcoat glass / explicit `envMapIntensity` (`0..2`, default `1`). */
  readonly glassEnvAttenuation?: number;
  /** Optional tone-mapping exposure override (`0.1..4`). */
  readonly exposure?: number;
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
  /** Multiplier for reflective clearcoat glass / explicit `envMapIntensity` (`0..2`, default `1`). */
  readonly glassEnvAttenuation: number;
  /** Optional tone-mapping exposure override (`0.1..4`, or `null` to preserve host exposure). */
  readonly exposure: number | null;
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

function normalizeMoodKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function clampRange(raw: unknown, lo: number, hi: number): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  return raw < lo ? lo : raw > hi ? hi : raw;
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
  if (obj['timeOfDay'] !== undefined) {
    timeOfDay = parseTimeOfDay(obj['timeOfDay']);
  } else if (obj['time_of_day'] !== undefined) {
    timeOfDay = parseTimeOfDay(obj['time_of_day']);
  } else if (rawName) {
    const norm = normalizeMoodKey(rawName);
    if (Object.prototype.hasOwnProperty.call(TIME_OF_DAY_PRESETS, norm)) {
      timeOfDay = TIME_OF_DAY_PRESETS[norm];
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

  return {
    ...(rawName ? {name: rawName} : {}),
    ...(timeOfDay !== undefined ? {timeOfDay} : {}),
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
    const key = normalizeMoodKey(k);
    if (!key || key === 'off' || key === 'none' || key === 'false') continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const isNew = !Object.prototype.hasOwnProperty.call(out, key);
    if (isNew && uniqueCount >= 32) break;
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
  return {name: key, timeOfDay: hour};
}

/**
 * Evaluates physical solar elevation, direction, color temperature, sky colors,
 * ambient IBL intensity, and optional declarative mood preset overrides.
 */
export function evaluateDaylightState(
  rawHour: number,
  rawAzimuthDeg = 145,
  preset?: MoodPreset | null,
): DaylightState {
  const effectiveHour =
    preset?.timeOfDay !== undefined && preset.timeOfDay !== null
      ? preset.timeOfDay
      : rawHour;
  const hour = Number.isFinite(effectiveHour)
    ? ((effectiveHour % 24) + 24) % 24
    : 12;
  const sunAzimuthDeg = parseSunAzimuth(
    preset?.sunAzimuth !== undefined ? preset.sunAzimuth : rawAzimuthDeg,
  );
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
  const baseSunColor = lerpRgb(
    moonColor,
    daySunColor,
    smoothstep(-6, -1, elevationDeg),
  );
  const baseSunIntensity =
    dayT > 0 ? 0.12 + 2.68 * Math.pow(dayT, 0.85) : 0.12;

  const nightZenith: [number, number, number] = [0.04, 0.06, 0.14];
  const twilightZenith: [number, number, number] = [0.22, 0.3, 0.52];
  const dayZenith: [number, number, number] = [0.32, 0.58, 0.92];
  const baseSkyZenith = lerpRgb(
    lerpRgb(nightZenith, dayZenith, smoothstep(-8, 22, elevationDeg)),
    twilightZenith,
    twilightPeak * 0.6,
  );

  const nightHorizon: [number, number, number] = [0.07, 0.09, 0.16];
  const twilightHorizon: [number, number, number] = [0.92, 0.52, 0.32];
  const dayHorizon: [number, number, number] = [0.76, 0.86, 0.96];
  const baseSkyHorizon = lerpRgb(
    lerpRgb(nightHorizon, dayHorizon, smoothstep(-8, 22, elevationDeg)),
    twilightHorizon,
    twilightPeak * 0.85,
  );

  const nightGround: [number, number, number] = [0.05, 0.05, 0.07];
  const dayGround: [number, number, number] = [0.32, 0.3, 0.28];
  const baseGround = lerpRgb(
    nightGround,
    dayGround,
    smoothstep(-8, 20, elevationDeg),
  );

  const baseAmbient = 0.12 + 0.88 * smoothstep(-10, 20, elevationDeg);

  // Apply declarative mood preset overrides consistently across platforms.
  const bounceOff = Boolean(preset?.bounceOff);
  const sunColor: [number, number, number] = preset?.sunColor
    ? [preset.sunColor[0], preset.sunColor[1], preset.sunColor[2]]
    : baseSunColor;
  const sunScale =
    preset?.sunIntensityScale !== undefined ? preset.sunIntensityScale : 1;
  const sunIntensity =
    (preset?.sunIntensity !== undefined
      ? preset.sunIntensity
      : baseSunIntensity) * sunScale;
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
  glassEnvAttenuation = 1,
): number | null {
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
  if (dl !== null) {
    return isGlass ? orig * (1 + 0.35 * cc) * dl * glassAtten : null;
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
