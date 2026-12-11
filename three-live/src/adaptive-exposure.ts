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
 * @fileoverview Cross-platform adaptive exposure (eye adaptation) controller.
 *
 * Mirrored identically in Kotlin (`AdaptiveExposureController.kt`) and Swift
 * (`AdaptiveExposureController.swift`) so `<three-live exposure="auto"
 * exposure-min="0.35" exposure-max="2.5" exposure-speed="1.5">` behaves
 * identically across Web (`ThreeJsView`), Android Filament, and iOS/visionOS
 * RealityKit.
 */

export const ADAPTIVE_EXPOSURE_DEFAULT_MIN = 0.35;
export const ADAPTIVE_EXPOSURE_DEFAULT_MAX = 2.5;
export const ADAPTIVE_EXPOSURE_DEFAULT_SPEED = 1.5;
export const ADAPTIVE_EXPOSURE_TARGET_KEY = 0.18;
export const ADAPTIVE_EXPOSURE_SETTLE_EPS = 0.002;

export interface AdaptiveExposureConfig {
  min?: number;
  max?: number;
  speed?: number;
}

export interface AdaptiveExposureStepResult {
  readonly exposure: number;
  readonly settled: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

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

/**
 * Computes trimmed geometric mean Rec.709 luminance from an RGBA pixel buffer
 * (ignoring transparent pixels with `alpha < 0.05` and discarding the top/bottom
 * 5% luminance outliers so a single bright sun glint or black border doesn't
 * skew eye adaptation).
 */
export function computeTrimmedMeanLogLuminance(
  rgba: Uint8Array | Uint8ClampedArray | Float32Array,
  isFloat = false,
): number | null {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) return null;

  const lums: number[] = [];
  for (let i = 0; i < pixelCount; i++) {
    const base = i * 4;
    const a = isFloat ? rgba[base + 3] : rgba[base + 3] / 255;
    if (!Number.isFinite(a) || a < 0.05) continue;
    let r = isFloat ? rgba[base] : rgba[base] / 255;
    let g = isFloat ? rgba[base + 1] : rgba[base + 1] / 255;
    let b = isFloat ? rgba[base + 2] : rgba[base + 2] / 255;
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      continue;
    }
    if (!isFloat) {
      r = srgbToLinear(clamp(r, 0, 1));
      g = srgbToLinear(clamp(g, 0, 1));
      b = srgbToLinear(clamp(b, 0, 1));
    }
    const y = Math.max(1e-4, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    lums.push(y);
  }

  if (lums.length === 0) return null;
  lums.sort((a, b) => a - b);
  const trim = Math.floor(lums.length * 0.05);
  const start = trim;
  const end = Math.max(start + 1, lums.length - trim);

  let logSum = 0;
  for (let i = start; i < end; i++) {
    logSum += Math.log(lums[i]);
  }
  return Math.exp(logSum / (end - start));
}

/** Maps a metered scene key luminance into a clamped linear target exposure. */
export function computeTargetExposure(
  keyLuminance: number,
  minExposure = ADAPTIVE_EXPOSURE_DEFAULT_MIN,
  maxExposure = ADAPTIVE_EXPOSURE_DEFAULT_MAX,
): number {
  const lo = clamp(minExposure, 0.05, 10.0);
  const hi = Math.max(lo, clamp(maxExposure, 0.05, 10.0));
  const safeLum = Number.isFinite(keyLuminance)
    ? Math.max(1e-4, keyLuminance)
    : ADAPTIVE_EXPOSURE_TARGET_KEY;
  return clamp(ADAPTIVE_EXPOSURE_TARGET_KEY / safeLum, lo, hi);
}

/**
 * Analytic exposure model for platforms/fallbacks without GPU luminance
 * readback (e.g. iOS/visionOS RealityKit), combining ambient solar intensity
 * (`0.12..1.0`) and an optional indoor/outdoor sky-visibility factor (`0..1`).
 */
export function computeAnalyticTargetExposure(
  ambientIntensity: number,
  skyVisibility = 1.0,
  minExposure = ADAPTIVE_EXPOSURE_DEFAULT_MIN,
  maxExposure = ADAPTIVE_EXPOSURE_DEFAULT_MAX,
): number {
  const amb = clamp(ambientIntensity, 0.05, 4.0);
  const sky = clamp(skyVisibility, 0.1, 1.0);
  const estimatedLuminance = ADAPTIVE_EXPOSURE_TARGET_KEY * amb * (0.35 + 0.65 * sky);
  return computeTargetExposure(estimatedLuminance, minExposure, maxExposure);
}

/**
 * Stateful adaptive exposure controller with asymmetric bright/dark adaptation
 * (bright adaptation runs 2x faster than dark adaptation, matching human vision)
 * and static-camera idle-halt hysteresis (`< 0.002`).
 */
export class AdaptiveExposureController {
  public enabled = false;
  public minExposure = ADAPTIVE_EXPOSURE_DEFAULT_MIN;
  public maxExposure = ADAPTIVE_EXPOSURE_DEFAULT_MAX;
  public speed = ADAPTIVE_EXPOSURE_DEFAULT_SPEED;
  public currentExposure = 1.0;
  public targetExposure = 1.0;
  public settled = true;

  constructor(config?: AdaptiveExposureConfig) {
    if (config) this.configure(config);
  }

  public configure(config: AdaptiveExposureConfig): void {
    if (config.min !== undefined && Number.isFinite(config.min)) {
      this.minExposure = clamp(config.min, 0.05, 10.0);
    }
    if (config.max !== undefined && Number.isFinite(config.max)) {
      this.maxExposure = clamp(config.max, 0.05, 10.0);
    }
    if (this.maxExposure < this.minExposure) {
      this.maxExposure = this.minExposure;
    }
    if (config.speed !== undefined && Number.isFinite(config.speed)) {
      this.speed = clamp(config.speed, 0.1, 10.0);
    }
    if (this.enabled) {
      this.targetExposure = clamp(
        this.targetExposure,
        this.minExposure,
        this.maxExposure,
      );
      this.settled =
        Math.abs(this.targetExposure - this.currentExposure) <
        ADAPTIVE_EXPOSURE_SETTLE_EPS;
    }
  }

  public setMode(value: number | 'auto'): void {
    if (value === 'auto') {
      this.enabled = true;
      this.targetExposure = clamp(
        this.targetExposure,
        this.minExposure,
        this.maxExposure,
      );
      this.settled = false;
    } else {
      this.enabled = false;
      const fixed = Number.isFinite(value) ? Math.max(0, value) : 1.0;
      this.currentExposure = fixed;
      this.targetExposure = fixed;
      this.settled = true;
    }
  }

  /** Updates `targetExposure` from a metered key luminance (`cd/m²` or linear RGB). */
  public updateFromLuminance(keyLuminance: number): number {
    this.targetExposure = computeTargetExposure(
      keyLuminance,
      this.minExposure,
      this.maxExposure,
    );
    if (
      Math.abs(this.targetExposure - this.currentExposure) >=
      ADAPTIVE_EXPOSURE_SETTLE_EPS
    ) {
      this.settled = false;
    }
    return this.targetExposure;
  }

  /** Updates `targetExposure` from a downsampled RGBA pixel buffer. */
  public updateFromRgba(
    rgba: Uint8Array | Uint8ClampedArray | Float32Array,
    isFloat = false,
  ): number | null {
    const lum = computeTrimmedMeanLogLuminance(rgba, isFloat);
    if (lum === null) return null;
    return this.updateFromLuminance(lum);
  }

  /** Updates `targetExposure` from analytic ambient + sky visibility. */
  public updateAnalytic(ambientIntensity: number, skyVisibility = 1.0): number {
    this.targetExposure = computeAnalyticTargetExposure(
      ambientIntensity,
      skyVisibility,
      this.minExposure,
      this.maxExposure,
    );
    if (
      Math.abs(this.targetExposure - this.currentExposure) >=
      ADAPTIVE_EXPOSURE_SETTLE_EPS
    ) {
      this.settled = false;
    }
    return this.targetExposure;
  }

  /** Advances smooth eye adaptation by `dtSec` seconds. */
  public step(dtSec: number): AdaptiveExposureStepResult {
    if (!this.enabled) {
      this.settled = true;
      return {exposure: this.currentExposure, settled: true};
    }
    const diff = this.targetExposure - this.currentExposure;
    if (Math.abs(diff) < ADAPTIVE_EXPOSURE_SETTLE_EPS) {
      this.currentExposure = this.targetExposure;
      this.settled = true;
      return {exposure: this.currentExposure, settled: true};
    }
    const dt = Math.max(0, Math.min(Number.isFinite(dtSec) ? dtSec : 0, 0.5));
    // Bright adaptation runs 2x faster than dark adaptation (matches human vision).
    const rate = diff < 0 ? this.speed * 2.0 : this.speed;
    const alpha = 1 - Math.exp(-rate * dt);
    this.currentExposure += diff * alpha;
    if (
      Math.abs(this.targetExposure - this.currentExposure) <
      ADAPTIVE_EXPOSURE_SETTLE_EPS
    ) {
      this.currentExposure = this.targetExposure;
      this.settled = true;
    } else {
      this.settled = false;
    }
    return {exposure: this.currentExposure, settled: this.settled};
  }
}
