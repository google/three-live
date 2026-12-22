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

/** Host attributes owned by the screen-space contact-shadow feature. */
export const SCREEN_SPACE_CONTACT_SHADOW_ATTRIBUTES = [
  'screen-space-contact-shadows',
  'screen-space-contact-shadow-distance',
  'screen-space-contact-shadow-intensity',
] as const;

/** Host attributes owned by the screen-space AO & contact-shadow plugin. */
export const AMBIENT_OCCLUSION_ATTRIBUTES = [
  'ambient-occlusion',
  'ambient-occlusion-intensity',
  'ambient-occlusion-radius',
  'ambient-occlusion-quality',
  ...SCREEN_SPACE_CONTACT_SHADOW_ATTRIBUTES,
] as const;

/** Screen-space directional contact-shadow mode. */
export type ScreenSpaceContactShadowsMode = 'off' | 'on' | 'auto';

/** Resolved per-frame screen-space directional contact-shadow settings. */
export interface ScreenSpaceContactShadowsConfig {
  enabled: boolean;
  mode: ScreenSpaceContactShadowsMode;
  /** Maximum world-space raymarch length in meters (`0.05..2.0`, default `0.3`). */
  distance: number;
  /** Shadow darkening strength (`0..1`, default `0.55`). */
  intensity: number;
  /** Raymarch step count (`8` standard, `12` high). */
  steps: number;
}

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

/** Parses `screen-space-contact-shadows` (missing/unknown → `'off'`, bare → `'on'`). */
export function parseScreenSpaceContactShadowsMode(
  raw: string | null | undefined,
): ScreenSpaceContactShadowsMode {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'on' || v === 'auto' || v === 'off') return v;
  return raw != null && v === '' ? 'on' : 'off';
}

/**
 * Resolves screen-space directional contact-shadow settings for `host`.
 *
 * - `on` (or bare attribute): enabled whenever `intensity > 0`.
 * - `auto`: enabled on fine-pointer (desktop) devices unless the quality preset sets AO to `'off'`.
 * - `off` / missing: disabled (zero cost).
 */
export function resolveScreenSpaceContactShadowsConfig(
  host: AttributeHost | null | undefined,
  opts: ResolveScreenSpaceAOOptions & {quality?: AmbientOcclusionQuality} = {},
): ScreenSpaceContactShadowsConfig {
  const get = (n: string) => host?.getAttribute?.(n) ?? null;
  const mode = parseScreenSpaceContactShadowsMode(get('screen-space-contact-shadows'));
  const lowPower = opts.lowPower ?? prefersLowPower();
  const pq = opts.presetQuality ?? null;

  const rawDist = get('screen-space-contact-shadow-distance')?.trim().toLowerCase();
  const distNum = Number(rawDist?.replace(/m$/, ''));
  const distance =
    rawDist && Number.isFinite(distNum) && distNum > 0
      ? Math.max(0.05, Math.min(2.0, distNum))
      : 0.3;

  const rawInt = get('screen-space-contact-shadow-intensity');
  const intNum = rawInt != null && rawInt.trim() !== '' ? Number(rawInt) : NaN;
  const intensity = Number.isFinite(intNum) ? Math.max(0, Math.min(1, intNum)) : 0.55;

  const enabled =
    intensity > 0 && (mode === 'on' || (mode === 'auto' && !lowPower && pq !== 'off'));
  const steps = opts.quality === 'high' ? 12 : 8;

  return {enabled, mode, distance, intensity, steps};
}

interface LightNodeLike {
  visible?: boolean;
  isDirectionalLight?: boolean;
  castShadow?: boolean;
  intensity?: number;
  position?: {x: number; y: number; z: number};
  matrixWorld?: {elements?: ArrayLike<number>};
  target?: {position?: {x: number; y: number; z: number}; matrixWorld?: {elements?: ArrayLike<number>}};
  children?: readonly LightNodeLike[];
}

function readWorldPos(
  node: {position?: {x: number; y: number; z: number}; matrixWorld?: {elements?: ArrayLike<number>}} | undefined,
): [number, number, number] {
  const e = node?.matrixWorld?.elements;
  if (e && e.length >= 15) {
    const x = Number(e[12]);
    const y = Number(e[13]);
    const z = Number(e[14]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  const p = node?.position;
  return [Number(p?.x) || 0, Number(p?.y) || 0, Number(p?.z) || 0];
}

/**
 * Returns the unit view-space direction pointing **toward** the brightest visible
 * shadow-casting `DirectionalLight` in `scene`, or `null` when none is active.
 */
export function resolvePrimaryDirectionalLightViewDir(
  scene: unknown,
  camera: unknown,
  out: [number, number, number] = [0, 0, 0],
): [number, number, number] | null {
  let best: LightNodeLike | null = null;
  let bestIntensity = 1e-3;
  const visit = (node: LightNodeLike | null | undefined): void => {
    if (!node || node.visible === false) return;
    if (node.isDirectionalLight && node.castShadow) {
      const inten = Number(node.intensity);
      if (Number.isFinite(inten) && inten > bestIntensity) {
        bestIntensity = inten;
        best = node;
      }
    }
    const ch = node.children;
    if (ch) {
      for (let i = 0; i < ch.length; i++) visit(ch[i]);
    }
  };
  visit(scene as LightNodeLike | null | undefined);
  if (!best) return null;
  const chosen = best as LightNodeLike;
  const [px, py, pz] = readWorldPos(chosen);
  const [tx, ty, tz] = chosen.target ? readWorldPos(chosen.target) : [0, 0, 0];
  let wx = px - tx;
  let wy = py - ty;
  let wz = pz - tz;
  const wLen = Math.hypot(wx, wy, wz);
  if (wLen < 1e-6) return null;
  wx /= wLen;
  wy /= wLen;
  wz /= wLen;
  const m = (camera as {matrixWorldInverse?: {elements?: ArrayLike<number>}} | null)?.matrixWorldInverse?.elements;
  let vx = wx;
  let vy = wy;
  let vz = wz;
  if (m && m.length >= 11) {
    vx = Number(m[0]) * wx + Number(m[4]) * wy + Number(m[8]) * wz;
    vy = Number(m[1]) * wx + Number(m[5]) * wy + Number(m[9]) * wz;
    vz = Number(m[2]) * wx + Number(m[6]) * wy + Number(m[10]) * wz;
  }
  const vLen = Math.hypot(vx, vy, vz);
  if (vLen < 1e-6) return null;
  out[0] = vx / vLen;
  out[1] = vy / vLen;
  out[2] = vz / vLen;
  return out;
}
