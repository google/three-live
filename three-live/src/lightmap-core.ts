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
 * @fileoverview Tiny zero-import `MOZ_lightmap` / `max-local-shadow-lights`
 * parsing helpers shared by the lean viewer core (`<three-live>` attribute
 * parsing, static USDZ lightmap metadata) and the opt-in lighting plugin
 * (`lightmap-shadows.ts`), so the bare viewer never bundles the `GLTFLoader`
 * lightmap plugin or the nearest-N shadow-light selector.
 */

/** Default / max simultaneous shadow-casting local punctual lights. */
export const DEFAULT_MAX_LOCAL_SHADOW_LIGHTS = 4;
export const MAX_LOCAL_SHADOW_LIGHTS_LIMIT = 16;

/** Clamps a numeric `max-local-shadow-lights` count into `[0, 16]` (default `4` if non-finite). */
export function clampMaxLocalShadowLights(raw: number | null | undefined): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? raw <= 0
      ? 0
      : Math.min(MAX_LOCAL_SHADOW_LIGHTS_LIMIT, Math.round(raw))
    : DEFAULT_MAX_LOCAL_SHADOW_LIGHTS;
}

/** Parses `<three-live max-local-shadow-lights>` attribute string into `[0, 16]` (default `4`). */
export function parseMaxLocalShadowLights(raw: string | null | undefined): number {
  const v = String(raw ?? '').trim().toLowerCase();
  return !v || v === 'auto' ? DEFAULT_MAX_LOCAL_SHADOW_LIGHTS : clampMaxLocalShadowLights(Number(v));
}

/** Filters up to 16 safe `[moodName, value]` entries from a `lightMapMoods` plain object. */
// tslint:disable-next-line:no-any
export function lightmapMoodEntries(raw: unknown): Array<[string, any]> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? Object.entries(raw)
        .filter(([k]) => k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype')
        .slice(0, 16)
    : [];
}

/** Resolves a `MOZ_lightmap` `texCoord`, preferring `KHR_texture_transform.texCoord`, then `texCoord`, else `1` when `uv1` exists (`0` otherwise). Clamped to `[0, 7]`. */
export function resolveLightmapTexCoord(
  def: {texCoord?: unknown; extensions?: {KHR_texture_transform?: {texCoord?: unknown}}} | null | undefined,
  hasUv1: boolean,
): number {
  const xt = def?.extensions?.KHR_texture_transform?.texCoord;
  if (typeof xt === 'number' && Number.isSafeInteger(xt) && xt >= 0) return Math.min(xt, 7);
  const tc = def?.texCoord;
  return typeof tc === 'number' && Number.isSafeInteger(tc) && tc >= 0 ? Math.min(tc, 7) : hasUv1 ? 1 : 0;
}

/** Resolves a `MOZ_lightmap` `intensity` clamped to finite `>= 0` (default `1`). */
export function resolveLightmapIntensity(def: {intensity?: unknown} | null | undefined, fallback = 1): number {
  const v = def?.intensity;
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;
}
