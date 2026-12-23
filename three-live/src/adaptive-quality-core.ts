/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Lean quality-preset table, parsers, constants, and shared types
 * for `<three-live quality>` and `max-active-local-lights`.
 *
 * The full adaptive-quality ladder (`AdaptiveQualityController`) lives in
 * `adaptive-quality.ts` and registers via `installAdaptiveQuality()` so the
 * lean `three-live-viewer` bundle omits it.
 */

/** Quality preset name reported by `PerfStats` and `quality-change` events. */
export type QualityPreset = 'auto' | 'low' | 'medium' | 'high' | 'ultra';

/** Screen-space AO quality override specified by a {@link QualityPresetConfig} (`null` = inherit default). */
export type QualityPresetAoQuality = 'off' | 'low' | 'medium' | 'high' | null;

/** Resolved declarative quality preset table shared verbatim across Web, Rust, iOS, and Android. */
export interface QualityPresetConfig {
  readonly preset: QualityPreset;
  readonly adaptive: boolean;
  readonly maxDpr: number | null;
  readonly shadowMapSize: number | null;
  readonly aoQuality: QualityPresetAoQuality;
  readonly bloom: boolean | null;
  readonly mirrorResolutionScale: number;
  readonly mirrorMaxSamples: number | null;
  readonly mirrorMaxBounces: 1 | 2 | null;
  readonly textureAnisotropy: number | null;
  readonly maxActiveLocalLights: number | null;
  readonly maxLocalShadowLights: number | null;
  readonly transmissionScale: number;
}

/** Default `<three-live quality>` preset. */
export const DEFAULT_QUALITY_PRESET: QualityPreset = 'auto';
/** Default cap on simultaneous active non-shadow local punctual lights (`auto` / `medium`). */
export const DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS = 16;
/** Hard upper clamp for numeric `max-active-local-lights` overrides (`null` = unlimited). */
export const MAX_ACTIVE_LOCAL_LIGHTS_LIMIT = 128;

type PresetTuple = readonly [
  boolean, number | null, number | null, QualityPresetAoQuality, boolean | null,
  number, number | null, 1 | 2 | null, number | null, number | null, number | null, number,
];

const QUALITY_PRESETS: Readonly<Record<QualityPreset, PresetTuple>> = {
  auto: [true, null, null, null, null, 1, null, null, null, 16, null, 1],
  low: [false, 1, 1024, 'off', false, 0.5, 0, 1, 2, 8, 1, 0.5],
  medium: [true, 1.5, 2048, 'low', true, 0.75, 2, 1, 4, 16, 2, 0.75],
  high: [false, 2, 2048, 'medium', true, 1, 4, 2, 8, 24, 4, 1],
  ultra: [false, null, 4096, 'high', true, 1, 4, 2, 8, null, 8, 1],
};

/** Parses `<three-live quality>` (unknown/empty → `'auto'`). */
export function parseQualityPreset(raw: unknown): QualityPreset {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return v in QUALITY_PRESETS && Object.prototype.hasOwnProperty.call(QUALITY_PRESETS, v)
    ? (v as QualityPreset)
    : DEFAULT_QUALITY_PRESET;
}

/** Returns the resolved {@link QualityPresetConfig} for `preset` (unknown → `'auto'`). */
export function resolveQualityPresetConfig(
  preset: QualityPreset | string | null | undefined,
): QualityPresetConfig {
  const p = parseQualityPreset(preset);
  const t = QUALITY_PRESETS[p];
  return {
    preset: p, adaptive: t[0], maxDpr: t[1], shadowMapSize: t[2], aoQuality: t[3],
    bloom: t[4], mirrorResolutionScale: t[5], mirrorMaxSamples: t[6], mirrorMaxBounces: t[7],
    textureAnisotropy: t[8], maxActiveLocalLights: t[9], maxLocalShadowLights: t[10],
    transmissionScale: t[11],
  };
}

/** Punctual lights at or below this intensity are culled without taking a pool slot. */
export const LOCAL_LIGHT_MIN_INTENSITY = 1e-3;

/** Clamps `max-active-local-lights` to `[0, 128]`; `null`, `Infinity`, or `< 0` → `null` (unlimited); `NaN` → `16`. */
export function clampMaxActiveLocalLights(raw: number | null | undefined): number | null {
  if (raw === null || raw === Infinity || (typeof raw === 'number' && raw < 0)) return null;
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(MAX_ACTIVE_LOCAL_LIGHTS_LIMIT, Math.round(raw))
    : DEFAULT_MAX_ACTIVE_LOCAL_LIGHTS;
}

/** Parses `<three-live max-active-local-lights>` (`undefined` = inherit, `null` = unlimited, `0..128`). */
export function parseMaxActiveLocalLights(
  raw: string | null | undefined,
): number | null | undefined {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v || v === 'auto') return undefined;
  if (/^(unlimited|none|all|inf(inity)?)$/.test(v)) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  return n < 0 ? null : Math.min(MAX_ACTIVE_LOCAL_LIGHTS_LIMIT, Math.round(n));
}

/** Adaptive quality degradation tier (`0` = full quality, `4` = lowest). */
export type AdaptiveQualityTier = 0 | 1 | 2 | 3 | 4;

/** Screen-space AO execution mode for the current adaptive tier. */
export type AdaptiveAoMode = 'full' | 'half' | 'quarter' | 'skip';

/** Planar mirror execution mode for the current adaptive tier. */
export type AdaptiveMirrorMode = 'full' | 'throttle' | 'skip';

/** Cheap per-frame hints indicating whether Tier 1 / Tier 2 have active work. */
export interface AdaptiveEffectHints {
  /** Active full-res AO, visible mirrors, adaptive exposure metering, or WebGL2 transmission. */
  hasThrottleable?: boolean;
  /** Active screen-space AO, visible mirrors, or bloom. */
  hasSkippable?: boolean;
}

/** Resolved rendering knobs for a given {@link AdaptiveQualityTier}. */
export interface AdaptiveQualityState {
  tier: AdaptiveQualityTier;
  dprScale: number;
  aoMode: AdaptiveAoMode;
  mirrorMode: AdaptiveMirrorMode;
  skipBloom: boolean;
  pauseExposureMeter: boolean;
  transmissionScale: number;
}

/** Event detail emitted for `<three-live>` `quality-change` events. */
export interface QualityChangeDetail extends AdaptiveQualityState {
  previousTier: AdaptiveQualityTier;
  frameMs: number;
  fps: number;
  settled: boolean;
  preset: QualityPreset;
  reason: string;
}

/** Return value from {@link AdaptiveQualityController} state transitions. */
export interface AdaptiveQualityStepResult {
  changed: boolean;
  dprChanged: boolean;
  previousTier: AdaptiveQualityTier;
  state: AdaptiveQualityState;
  emaMs: number;
  settled: boolean;
}

/** Step-down EMA threshold in ms (`< ~36 fps`). */
export const ADAPTIVE_STEP_DOWN_MS = 28;
/** Severe-stall EMA threshold in ms (`< ~18 fps`): fast-tracks Tier 0 → 2. */
export const ADAPTIVE_FAST_TRACK_MS = 55;
/** Step-up EMA threshold in ms (`> ~55 fps`, safe for both 60 Hz and 120 Hz). */
export const ADAPTIVE_STEP_UP_MS = 18;
/** Consecutive slow interactive frames required to step down one effective tier. */
export const ADAPTIVE_SLOW_STREAK = 4;
/** Initial consecutive fast frames required to step up one effective tier. */
export const ADAPTIVE_FAST_STREAK = 24;
/** Maximum consecutive fast frames after repeated bounce backoff. */
export const ADAPTIVE_MAX_FAST_STREAK = 96;
/** Window (ms) after a step-up in which a step-down doubles fast-streak required. */
export const ADAPTIVE_OSCILLATION_WINDOW_MS = 2000;
/** Idle debounce (ms) before restoring crisp Tier 0 after motion stops. */
export const ADAPTIVE_SETTLE_DEBOUNCE_MS = 250;
/** Maximum accepted frame sample (ms); larger gaps (sleep / wake-from-idle) are ignored. */
export const ADAPTIVE_MAX_SAMPLE_MS = 2000;
/** Exponential moving average weight for new frame-time samples. */
export const ADAPTIVE_EMA_ALPHA = 0.25;

/** Full-quality Tier 0 state (also forced during captures). */
export const FULL_QUALITY_STATE: Readonly<AdaptiveQualityState> = {
  tier: 0,
  dprScale: 1.0,
  aoMode: 'full',
  mirrorMode: 'full',
  skipBloom: false,
  pauseExposureMeter: false,
  transmissionScale: 1.0,
};
