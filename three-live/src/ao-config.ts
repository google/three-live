/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Shared `ambient-occlusion*` attribute parsing for the WebGL
 * (`GTAOPass`) and WebGPU (`three/tsl` `ao()`) screen-space AO providers.
 * Pure (no Three.js import) so both bundles and tests can share it.
 */

import type {QualityPresetAoQuality} from './adaptive-quality';
import type {AmbientOcclusionMode, AmbientOcclusionQuality} from './plugin';

/** Optional runtime inputs for {@link resolveScreenSpaceAOConfig}. */
export interface ResolveScreenSpaceAOOptions {
  lowPower?: boolean;
  /** Default AO quality from the active `quality` preset (`'off'` suppresses AO unless `ambient-occlusion-quality` is explicit). */
  presetQuality?: QualityPresetAoQuality;
}

/** Host attributes owned by the screen-space AO plugins. */
export const AMBIENT_OCCLUSION_ATTRIBUTES = [
  'ambient-occlusion',
  'ambient-occlusion-intensity',
  'ambient-occlusion-radius',
  'ambient-occlusion-quality',
] as const;

/** Resolved per-frame screen-space AO settings. */
export interface ScreenSpaceAOConfig {
  enabled: boolean;
  mode: AmbientOcclusionMode;
  /** Blend strength, `0..2` (1 = full GTAO). */
  intensity: number;
  /** World-space sampling radius in meters. */
  radius: number;
  /** Max view-space depth gap (m) for a sample to count as an occluder. */
  thickness: number;
  quality: AmbientOcclusionQuality;
  /** Render the AO buffer at half resolution. */
  halfRes: boolean;
  /** GTAO horizon samples. */
  samples: number;
  /** Poisson denoise samples. */
  denoiseSamples: number;
}

interface AttributeHost {
  getAttribute?(name: string): string | null;
}

/** Structural Object3D subset used by {@link isExcludedFromScreenSpaceAO}. */
export interface AOExclusionCandidate {
  isPoints?: boolean;
  isLine?: boolean;
  isLine2?: boolean;
  isSprite?: boolean;
  userData?: Record<string, unknown>;
  material?: unknown;
}

/**
 * Whether `object` must stay out of the screen-space AO depth/normal prepass
 * (shared by the WebGL `GTAOPass` and WebGPU `ao()` providers): points, lines,
 * sprites, `userData.noAO`, and visibly transparent or transmissive
 * materials, so glass never casts phantom occlusion onto what's behind it.
 */
export function isExcludedFromScreenSpaceAO(object: AOExclusionCandidate): boolean {
  if (object.isPoints || object.isLine || object.isLine2 || object.isSprite) return true;
  if (object.userData?.['noAO'] === true || object.userData?.['__tlNoAO'] === true) return true;
  const m = object.material;
  const mats = Array.isArray(m) ? m : m ? [m] : [];
  return mats.some((mat) => {
    const mm = mat as {transparent?: boolean; opacity?: number; transmission?: number};
    return (
      (mm.transparent === true && (mm.opacity ?? 1) < 0.99) ||
      (typeof mm.transmission === 'number' && mm.transmission > 0.01)
    );
  });
}

/** Parses `ambient-occlusion` (missing/unknown → `'off'`). */
export function parseAmbientOcclusionMode(
  raw: string | null | undefined,
): AmbientOcclusionMode {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'gtao' || v === 'bake' || v === 'auto' || v === 'off') return v;
  // Bare `ambient-occlusion` (empty value) means "on".
  return raw != null && v === '' ? 'gtao' : 'off';
}

/** Default radius: `clamp(0.08 * sceneRadius, 0.05, 1.5)` meters. */
export function autoAmbientOcclusionRadius(sceneRadius: number): number {
  const r = Number.isFinite(sceneRadius) && sceneRadius > 0 ? sceneRadius : 1;
  return Math.min(1.5, Math.max(0.05, 0.08 * r));
}

function prefersLowPower(): boolean {
  try {
    if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) {
      return true;
    }
  } catch {
    // Non-browser environments.
  }
  return false;
}

/**
 * Resolves the effective screen-space AO configuration for `host`.
 *
 * - `gtao` (or a bare attribute): real-time GTAO.
 * - `auto`: GTAO on fine-pointer (desktop) devices, off on touch/mobile.
 * - `bake` / `off` / missing: no runtime screen-space AO (`bake` targets
 *   baked vertex AO for USDZ / native export and `THREE.AOBaker`).
 */
export function resolveScreenSpaceAOConfig(
  host: AttributeHost | null | undefined,
  sceneRadius: number,
  opts: ResolveScreenSpaceAOOptions = {},
): ScreenSpaceAOConfig {
  const get = (n: string) => host?.getAttribute?.(n) ?? null;
  const mode = parseAmbientOcclusionMode(get('ambient-occlusion'));
  const lowPower = opts.lowPower ?? prefersLowPower();
  const q = get('ambient-occlusion-quality')?.trim().toLowerCase();
  const hasExplicitQ = q === 'low' || q === 'medium' || q === 'high';
  const pq = opts.presetQuality ?? null;
  const enabled =
    (mode === 'gtao' || (mode === 'auto' && !lowPower)) &&
    (hasExplicitQ || pq !== 'off');

  const intensityRaw = Number(get('ambient-occlusion-intensity'));
  const intensity =
    get('ambient-occlusion-intensity') != null && Number.isFinite(intensityRaw)
      ? Math.max(0, Math.min(2, intensityRaw))
      : 1;

  const radiusAttr = get('ambient-occlusion-radius')?.trim().toLowerCase();
  const radiusNum = Number(radiusAttr?.replace(/m$/, ''));
  const radius =
    radiusAttr && radiusAttr !== 'auto' && Number.isFinite(radiusNum) && radiusNum > 0
      ? Math.max(0.05, Math.min(10, radiusNum))
      : autoAmbientOcclusionRadius(sceneRadius);

  // low: half-res, 8 samples; medium (default): half-res, 12; high: full-res, 16.
  // Matches Android Filament (`resolution = if (quality == "high") 1.0f else 0.5f`).
  const quality: AmbientOcclusionQuality = hasExplicitQ
    ? q
    : pq === 'low' || pq === 'medium' || pq === 'high'
      ? pq
      : 'medium';

  return {
    enabled,
    mode,
    intensity,
    radius,
    thickness: Math.max(0.05, radius),
    quality,
    halfRes: quality !== 'high',
    samples: quality === 'low' ? 8 : quality === 'medium' ? 12 : 16,
    denoiseSamples: quality === 'low' ? 8 : quality === 'medium' ? 12 : 16,
  };
}
