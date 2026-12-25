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
 * @fileoverview Cross-platform per-room reflection probe schema parser and
 * deterministic active-probe resolver.
 *
 * Mirrored identically in Rust (`compiler/src/reflection_probe.rs`), Android
 * (`ReflectionProbeController.kt`), and iOS (`ReflectionProbeController.swift`).
 * Lives inside `three-live/lighting` so the lean `three-live-viewer.min.js`
 * bundle pays 0 B.
 */

export const MAX_REFLECTION_PROBES = 32;
export const DEFAULT_REFLECTION_PROBE_RESOLUTION = 128;
export const AUTO_REFLECTION_PROBE_RESOLUTION = 64;
export const DEFAULT_REFLECTION_PROBE_RADIUS = 6.0;
export const AUTO_REFLECTION_PROBE_RADIUS = 5.0;
export const DEFAULT_BOOKMARK_EYE_HEIGHT = 1.65;

export type ReflectionProbeUpdate = 'once' | 'mood';

export interface ReflectionProbeBounds {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export interface ReflectionProbe {
  readonly id: string;
  readonly position: readonly [number, number, number];
  readonly bounds?: ReflectionProbeBounds;
  readonly radius?: number;
  readonly resolution: number;
  readonly update: ReflectionProbeUpdate;
  readonly priority: number;
}

function readVec3(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const x = raw[0];
  const y = raw[1];
  const z = raw[2];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof z !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(z)
  ) {
    return null;
  }
  return [x, y, z];
}

/** Clamps a requested cubemap size into `{32, 64, 128, 256}` deterministically. */
export function clampReflectionProbeResolution(
  raw: unknown,
  fallback = DEFAULT_REFLECTION_PROBE_RESOLUTION,
): number {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
  if (n < 48) return 32;
  if (n < 96) return 64;
  if (n < 192) return 128;
  return 256;
}

function parseBounds(raw: unknown): ReflectionProbeBounds | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const a = readVec3(r.min);
  const b = readVec3(r.max);
  if (!a || !b) return undefined;
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
}

/** Parses an explicit `reflectionProbes` array (capped at 32 valid entries). */
export function parseReflectionProbes(raw: unknown): ReflectionProbe[] {
  if (!Array.isArray(raw)) return [];
  const out: ReflectionProbe[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_REFLECTION_PROBES; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const position = readVec3(o.position);
    if (!position) continue;
    const bounds = parseBounds(o.bounds);
    const rawRad = o.radius;
    const radius =
      typeof rawRad === 'number' && Number.isFinite(rawRad) && rawRad > 0
        ? rawRad
        : bounds
          ? undefined
          : DEFAULT_REFLECTION_PROBE_RADIUS;
    const rawId = typeof o.id === 'string' ? o.id.trim() : '';
    const id = rawId || `probe_${out.length}`;
    const rawUpd = typeof o.update === 'string' ? o.update.trim().toLowerCase() : '';
    const update: ReflectionProbeUpdate = rawUpd === 'once' ? 'once' : 'mood';
    const rawPrio = o.priority;
    const priority = typeof rawPrio === 'number' && Number.isFinite(rawPrio) ? rawPrio : 0;
    const resolution = clampReflectionProbeResolution(o.resolution);
    out.push({
      id,
      position,
      ...(bounds ? {bounds} : {}),
      ...(radius !== undefined ? {radius} : {}),
      resolution,
      update,
      priority,
    });
  }
  return out;
}

/**
 * Parses `extras.xr.reflectionProbes` from the active glTF scene (falling back
 * to `asset.extras.xr.reflectionProbes`). Supports an explicit array or `"auto"`
 * (which derives radial probes from `scene.extras.bookmarks` / `asset.extras.bookmarks`).
 */
// tslint:disable-next-line:no-any
export function parseReflectionProbesFromGltf(gltf: any): ReflectionProbe[] {
  if (!gltf || typeof gltf !== 'object') return [];
  const scenes = Array.isArray(gltf.scenes) ? gltf.scenes : [];
  const rawIdx = gltf.scene;
  const si =
    typeof rawIdx === 'number' && Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < scenes.length
      ? rawIdx
      : 0;
  const sx = scenes[si]?.extras;
  const ax = gltf.asset?.extras;
  const raw =
    sx?.xr?.reflectionProbes !== undefined ? sx.xr.reflectionProbes : ax?.xr?.reflectionProbes;
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'auto') {
    const out: ReflectionProbe[] = [];
    for (const list of [sx?.bookmarks, sx?.xr?.bookmarks, ax?.bookmarks, ax?.xr?.bookmarks]) {
      if (!Array.isArray(list)) continue;
      for (const bm of list) {
        if (out.length >= MAX_REFLECTION_PROBES) break;
        if (!bm || typeof bm !== 'object' || Array.isArray(bm)) continue;
        const b = bm as Record<string, unknown>;
        const eye = readVec3(b.eyePosition);
        const foot = eye ? null : readVec3(b.position);
        const position: [number, number, number] | null =
          eye ?? (foot ? [foot[0], foot[1] + DEFAULT_BOOKMARK_EYE_HEIGHT, foot[2]] : null);
        if (!position) continue;
        const name = typeof b.name === 'string' ? b.name.trim() : '';
        out.push({
          id: name || `bookmark_${out.length}`,
          position,
          radius: AUTO_REFLECTION_PROBE_RADIUS,
          resolution: AUTO_REFLECTION_PROBE_RESOLUTION,
          update: 'mood',
          priority: 0,
        });
      }
    }
    return out;
  }
  return parseReflectionProbes(raw);
}

/**
 * Resolves the winning reflection probe index for `cameraPos`, or `-1` when
 * outside all probes (caller should use the global sky/studio IBL).
 *
 * Ranking among matching probes:
 *   1. Explicit AABB `bounds` containment beats radial `radius` fallback.
 *   2. Higher `priority` wins.
 *   3. Smaller squared distance to `probe.position` wins.
 *   4. Smaller array index breaks ties deterministically.
 */
export function resolveActiveReflectionProbe(
  probes: readonly ReflectionProbe[],
  cameraPos: readonly [number, number, number] | null | undefined,
): number {
  if (!probes.length || !cameraPos) return -1;
  const cx = cameraPos[0];
  const cy = cameraPos[1];
  const cz = cameraPos[2];
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) return -1;
  let bestIdx = -1;
  let bestBounded = false;
  let bestPrio = -Infinity;
  let bestD2 = Infinity;
  for (let i = 0; i < probes.length; i++) {
    const p = probes[i];
    let bounded = false;
    const dx = cx - p.position[0];
    const dy = cy - p.position[1];
    const dz = cz - p.position[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (p.bounds) {
      const mn = p.bounds.min;
      const mx = p.bounds.max;
      if (cx < mn[0] || cx > mx[0] || cy < mn[1] || cy > mx[1] || cz < mn[2] || cz > mx[2]) {
        continue;
      }
      bounded = true;
    } else if (p.radius !== undefined && p.radius > 0) {
      if (d2 > p.radius * p.radius) continue;
    } else {
      continue;
    }
    const better =
      bestIdx < 0 ||
      (bounded && !bestBounded) ||
      (bounded === bestBounded &&
        (p.priority > bestPrio || (p.priority === bestPrio && d2 < bestD2)));
    if (better) {
      bestIdx = i;
      bestBounded = bounded;
      bestPrio = p.priority;
      bestD2 = d2;
    }
  }
  return bestIdx;
}
