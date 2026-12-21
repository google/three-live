/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Pure, zero-Three.js GPU-paced adaptive quality ladder (tiers 0–4).
 *
 * Applies zero-reallocation effect cuts FIRST (Tier 1 throttle, Tier 2 skip
 * heavy post-processing & planar mirrors — never changing shader-compiled AO
 * sample counts or disposing cached render targets) before resizing the
 * swapchain DPR (Tier 3 → Tier 4). Automatically skips empty no-op tiers when
 * a scene has no throttleable/skippable effects or when `minRenderScale` /
 * `baseDpr` collapses a DPR step, fast-tracks severe stalls (`> 55 ms`) from
 * Tier 0 straight to Tier 2, ignores wake-from-idle / sleep spikes (`> 2 s`),
 * grants a 1-frame grace period after any DPR resize, and applies hysteresis
 * (`28 ms` down / `18 ms` up, 60 Hz & 120 Hz ProMotion friendly) plus
 * anti-oscillation backoff on rapid step-up → step-down bounces.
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

function clampMinScale(v: number): number {
  return Number.isFinite(v) ? Math.max(0.5, Math.min(1, v)) : 0.5;
}

function clampBaseDpr(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 1;
}

/** Resolves the normalized DPR multiplier for `tier` given `baseDpr` and `minRenderScale`. */
export function resolveTierDprScale(
  tier: AdaptiveQualityTier,
  baseDpr: number,
  minRenderScale: number,
): number {
  if (tier <= 2) return 1.0;
  const minS = clampMinScale(minRenderScale);
  if (tier === 3) {
    const b = clampBaseDpr(baseDpr);
    return Math.max(minS, b > 1.5 ? Math.min(0.75, 1.5 / b) : 0.75);
  }
  return Math.max(minS, 0.5);
}

/** Builds an {@link AdaptiveQualityState} snapshot for `tier`. */
export function adaptiveStateForTier(
  tier: AdaptiveQualityTier,
  baseDpr = 1,
  minRenderScale = 0.5,
): AdaptiveQualityState {
  if (tier === 0) return {...FULL_QUALITY_STATE};
  if (tier === 1) {
    return {
      tier: 1,
      dprScale: 1.0,
      aoMode: 'half',
      mirrorMode: 'throttle',
      skipBloom: false,
      pauseExposureMeter: true,
      transmissionScale: 0.5,
    };
  }
  return {
    tier,
    dprScale: resolveTierDprScale(tier, baseDpr, minRenderScale),
    aoMode: tier >= 4 ? 'skip' : 'quarter',
    mirrorMode: 'skip',
    skipBloom: true,
    pauseExposureMeter: true,
    transmissionScale: 0.5,
  };
}

function nextDownTier(
  cur: AdaptiveQualityTier,
  baseDpr: number,
  minS: number,
  hints: AdaptiveEffectHints | undefined,
  fastTrack: boolean,
): AdaptiveQualityTier {
  if (cur === 0 && fastTrack && hints?.hasSkippable) return 2;
  const curDpr = resolveTierDprScale(cur, baseDpr, minS);
  for (let t = cur + 1; t <= 4; t++) {
    const cand = t as AdaptiveQualityTier;
    if (cand === 1 && hints?.hasThrottleable) return 1;
    if (cand === 2 && hints?.hasSkippable) return 2;
    if (cand >= 3 && resolveTierDprScale(cand, baseDpr, minS) < curDpr - 1e-4) {
      return cand;
    }
  }
  return cur;
}

function nextUpTier(
  cur: AdaptiveQualityTier,
  baseDpr: number,
  minS: number,
  hints: AdaptiveEffectHints | undefined,
): AdaptiveQualityTier {
  const curDpr = resolveTierDprScale(cur, baseDpr, minS);
  for (let t = cur - 1; t >= 1; t--) {
    const cand = t as AdaptiveQualityTier;
    if (cand === 3) {
      const s3 = resolveTierDprScale(3, baseDpr, minS);
      if (s3 > curDpr + 1e-4 && s3 < 1.0 - 1e-4) return 3;
    } else if (cand === 2 && hints?.hasSkippable) {
      return 2;
    } else if (cand === 1 && hints?.hasThrottleable) {
      return 1;
    }
  }
  return 0;
}

/** Deterministic GPU-paced adaptive quality state machine (tiers 0–4). */
export class AdaptiveQualityController {
  private _tier: AdaptiveQualityTier = 0;
  private _dprScale = 1.0;
  private _enabled = true;
  private _emaMs = 0;
  private _slowStreak = 0;
  private _fastStreak = 0;
  private _fastStreakReq = ADAPTIVE_FAST_STREAK;
  private _lastStepUpMs = -Infinity;
  private _graceFrames = 0;
  private _lastInteractiveMs = -Infinity;
  private _baseDpr = 1;
  private _minRenderScale = 0.5;

  public get tier(): AdaptiveQualityTier {
    return this._tier;
  }

  public get dprScale(): number {
    return this._dprScale;
  }

  public get enabled(): boolean {
    return this._enabled;
  }

  public get emaMs(): number {
    return this._emaMs;
  }

  /** Current fast-frame streak required before stepping up (backs off on bounce). */
  public get fastStreakRequired(): number {
    return this._fastStreakReq;
  }

  public getState(): AdaptiveQualityState {
    return adaptiveStateForTier(this._tier, this._baseDpr, this._minRenderScale);
  }

  /** Returns Tier 0 while `capturing` is `true`, otherwise the live adaptive state. */
  public getEffectiveState(capturing: boolean): AdaptiveQualityState {
    return capturing ? {...FULL_QUALITY_STATE} : this.getState();
  }

  public setEnabled(enabled: boolean): AdaptiveQualityStepResult {
    this._enabled = Boolean(enabled);
    if (!this._enabled) {
      return this.resetToFull(false);
    }
    return {
      changed: false,
      dprChanged: false,
      previousTier: this._tier,
      state: this.getState(),
      emaMs: this._emaMs,
      settled: false,
    };
  }

  public setTier(
    tier: AdaptiveQualityTier,
    baseDpr = this._baseDpr,
    minRenderScale = this._minRenderScale,
  ): AdaptiveQualityStepResult {
    this._baseDpr = clampBaseDpr(baseDpr);
    this._minRenderScale = clampMinScale(minRenderScale);
    if (!this._enabled) {
      return this.resetToFull(false);
    }
    const raw = typeof tier === 'number' && Number.isFinite(tier) ? Math.round(tier) : 0;
    const clamped = Math.max(0, Math.min(4, raw)) as AdaptiveQualityTier;
    const previousTier = this._tier;
    const prevDpr = this._dprScale;
    const reportEma = this._emaMs;
    const state = adaptiveStateForTier(clamped, this._baseDpr, this._minRenderScale);
    this._tier = clamped;
    this._dprScale = state.dprScale;
    this._slowStreak = 0;
    this._fastStreak = 0;
    if (clamped !== previousTier) this._emaMs = 0;
    const dprChanged = Math.abs(state.dprScale - prevDpr) > 1e-4;
    if (dprChanged) this._graceFrames = 1;
    return {
      changed: clamped !== previousTier,
      dprChanged,
      previousTier,
      state,
      emaMs: reportEma,
      settled: false,
    };
  }

  public resetToFull(settled = false): AdaptiveQualityStepResult {
    const previousTier = this._tier;
    const prevDpr = this._dprScale;
    this._tier = 0;
    this._dprScale = 1.0;
    this._emaMs = 0;
    this._slowStreak = 0;
    this._fastStreak = 0;
    this._fastStreakReq = ADAPTIVE_FAST_STREAK;
    this._lastStepUpMs = -Infinity;
    this._lastInteractiveMs = -Infinity;
    this._graceFrames = 0;
    const changed = previousTier !== 0;
    return {
      changed,
      dprChanged: Math.abs(1.0 - prevDpr) > 1e-4,
      previousTier,
      state: {...FULL_QUALITY_STATE},
      emaMs: 0,
      settled: Boolean(settled && changed),
    };
  }

  /**
   * Feeds one frame timing sample (ms) into the ladder and returns the resulting
   * transition. Non-finite, negative, and `> 2000 ms` samples are ignored.
   */
  public recordFrame(
    sampleMs: number,
    interactive: boolean,
    baseDpr: number,
    minRenderScale: number,
    hints?: AdaptiveEffectHints,
    nowMs?: number,
  ): AdaptiveQualityStepResult {
    const b = clampBaseDpr(baseDpr);
    const minS = clampMinScale(minRenderScale);
    this._baseDpr = b;
    this._minRenderScale = minS;
    if (interactive && nowMs !== undefined && Number.isFinite(nowMs)) {
      this._lastInteractiveMs = nowMs;
    }
    if (!this._enabled) {
      return this.resetToFull(false);
    }
    const previousTier = this._tier;
    const prevDpr = this._dprScale;
    const syncUnchanged = (): AdaptiveQualityStepResult => {
      const state = adaptiveStateForTier(this._tier, b, minS);
      this._dprScale = state.dprScale;
      return {
        changed: false,
        dprChanged: Math.abs(state.dprScale - prevDpr) > 1e-4,
        previousTier,
        state,
        emaMs: this._emaMs,
        settled: false,
      };
    };
    if (
      !Number.isFinite(sampleMs) ||
      sampleMs < 0 ||
      sampleMs > ADAPTIVE_MAX_SAMPLE_MS
    ) {
      return syncUnchanged();
    }
    if (this._graceFrames > 0) {
      this._graceFrames--;
      return syncUnchanged();
    }

    this._emaMs =
      this._emaMs === 0
        ? sampleMs
        : this._emaMs * (1 - ADAPTIVE_EMA_ALPHA) + sampleMs * ADAPTIVE_EMA_ALPHA;

    let nextTier = this._tier;
    if (interactive && this._emaMs > ADAPTIVE_STEP_DOWN_MS) {
      this._slowStreak++;
      this._fastStreak = 0;
      if (this._slowStreak >= ADAPTIVE_SLOW_STREAK) {
        this._slowStreak = 0;
        const cand = nextDownTier(
          this._tier,
          b,
          minS,
          hints,
          this._emaMs > ADAPTIVE_FAST_TRACK_MS,
        );
        if (cand !== this._tier) {
          if (
            nowMs !== undefined &&
            Number.isFinite(nowMs) &&
            nowMs >= this._lastStepUpMs &&
            nowMs - this._lastStepUpMs <= ADAPTIVE_OSCILLATION_WINDOW_MS
          ) {
            this._fastStreakReq = Math.min(
              ADAPTIVE_MAX_FAST_STREAK,
              this._fastStreakReq * 2,
            );
          }
          nextTier = cand;
        }
      }
    } else if (this._emaMs < ADAPTIVE_STEP_UP_MS && this._tier > 0) {
      this._fastStreak++;
      this._slowStreak = 0;
      if (this._fastStreak >= this._fastStreakReq) {
        this._fastStreak = 0;
        const cand = nextUpTier(this._tier, b, minS, hints);
        if (cand !== this._tier) {
          if (nowMs !== undefined && Number.isFinite(nowMs)) {
            this._lastStepUpMs = nowMs;
          }
          nextTier = cand;
        }
      }
    } else {
      this._slowStreak = 0;
      this._fastStreak = 0;
    }

    const state = adaptiveStateForTier(nextTier, b, minS);
    const changed = nextTier !== previousTier;
    const dprChanged = Math.abs(state.dprScale - prevDpr) > 1e-4;
    const reportEma = this._emaMs;
    this._tier = nextTier;
    this._dprScale = state.dprScale;
    // Judge the new tier cleanly on its own frame times (prevents fast-track
    // 0 -> 2 stale EMA tail from cascading into Tier 3 at steady 60 fps).
    if (changed) this._emaMs = 0;
    if (dprChanged) this._graceFrames = 1;
    return {
      changed,
      dprChanged,
      previousTier,
      state,
      emaMs: reportEma,
      settled: false,
    };
  }

  /**
   * Restores full Tier 0 quality once `debounceMs` has elapsed without interaction.
   */
  public settleIfDue(
    nowMs: number,
    interactive = false,
    debounceMs = ADAPTIVE_SETTLE_DEBOUNCE_MS,
  ): AdaptiveQualityStepResult {
    if (interactive) {
      if (Number.isFinite(nowMs)) this._lastInteractiveMs = nowMs;
    } else if (
      this._tier > 0 &&
      Number.isFinite(nowMs) &&
      (this._lastInteractiveMs === -Infinity ||
        nowMs - this._lastInteractiveMs >= debounceMs)
    ) {
      return this.resetToFull(true);
    }
    return {
      changed: false,
      dprChanged: false,
      previousTier: this._tier,
      state: this.getState(),
      emaMs: this._emaMs,
      settled: false,
    };
  }
}
