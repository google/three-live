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
 * @fileoverview Shared `MOZ_lightmap` (`TEXCOORD_1` + `extras.xr.lightMapMoods`)
 * hydration helpers and deterministic nearest-N local shadow light selection.
 * Kept separate from `glb-utils.ts` so non-viewer bundles that re-export `core`
 * do not pay for `GLTFLoader` plugin or shadow-budget code.
 */

import {
  parseLightMapRole,
  tryParseLightMapRole,
  type LightMapRole,
} from './constants';

export {parseLightMapRole, tryParseLightMapRole, type LightMapRole};

/** Default / max simultaneous shadow-casting local punctual lights and sticky hysteresis factor. */
export const DEFAULT_MAX_LOCAL_SHADOW_LIGHTS = 4;
export const MAX_LOCAL_SHADOW_LIGHTS_LIMIT = 16;
export const LOCAL_SHADOW_HYSTERESIS_FACTOR = 1.25;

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

/** Input descriptor for deterministic nearest-N local shadow light selection. */
export interface LocalShadowLightCandidate {
  readonly id: number;
  readonly position: readonly [number, number, number];
  readonly intensity: number;
  readonly range: number;
  readonly isCurrentlyActive: boolean;
}

/**
 * Selects up to `maxCount` local punctual lights (`PointLight` / `SpotLight`) to cast
 * dynamic shadows using inverse-distance intensity weighting with hysteresis (`1.25x` default)
 * and deterministic ascending `id` tie-breaking. Shared contract across Web, Rust, iOS, and Android.
 */
export function selectNearestShadowLights(
  candidates: readonly LocalShadowLightCandidate[],
  cameraPos: readonly [number, number, number],
  maxCount = DEFAULT_MAX_LOCAL_SHADOW_LIGHTS,
  hysteresis = LOCAL_SHADOW_HYSTERESIS_FACTOR,
): number[] {
  const cap = clampMaxLocalShadowLights(maxCount);
  const n = candidates.length;
  if (!cap || !n) return [];
  if (n <= cap) return candidates.map((c) => c.id).sort((a, b) => a - b);
  const fin = Number.isFinite;
  const hyst = fin(hysteresis) && hysteresis >= 1 ? hysteresis : 1;
  const cx = fin(cameraPos[0]) ? cameraPos[0] : 0;
  const cy = fin(cameraPos[1]) ? cameraPos[1] : 0;
  const cz = fin(cameraPos[2]) ? cameraPos[2] : 0;
  return candidates
    .map((c) => {
      const [px, py, pz] = c.position;
      const ok = fin(px) && fin(py) && fin(pz);
      const rawDist = ok ? Math.hypot(px - cx, py - cy, pz - cz) : Infinity;
      const d = Math.max(0.1, rawDist);
      const r = fin(c.range) && c.range > 0 ? c.range : 0;
      const base = ok ? Math.max(1e-3, fin(c.intensity) ? c.intensity : 0) / (d * d + 1) : 0;
      return {id: c.id, ok: ok && !(r > 0 && rawDist > r * 2.5), s: c.isCurrentlyActive ? base * hyst : base};
    })
    .sort((a, b) => (a.ok !== b.ok ? (a.ok ? -1 : 1) : a.s !== b.s ? (b.s > a.s ? 1 : -1) : a.id - b.id))
    .slice(0, cap)
    .map((x) => x.id);
}

/** Resolved runtime binding for a `MOZ_lightmap` base or mood texture. */
export interface LightMapMoodBinding {
  // tslint:disable-next-line:no-any
  readonly map: any;
  readonly intensity: number;
  readonly texCoord: number;
}

/** Held in a module-private `WeakMap` per material so `material.clone()` never JSON-serializes textures. */
export interface LightMapMoodRecord {
  readonly base: LightMapMoodBinding;
  readonly moods: Record<string, LightMapMoodBinding>;
  readonly role?: LightMapRole;
}

const lmMoodRecords = /*#__PURE__*/ new WeakMap<object, LightMapMoodRecord>();

interface ParserLmCache {
  getSync(mi: number): LightMapMoodRecord | null | undefined;
  load(mi: number): Promise<LightMapMoodRecord | null> | null;
}

const parserLmCaches = /*#__PURE__*/ new WeakMap<object, ParserLmCache>();

/** Returns the live `LightMapMoodRecord` bound to `mat`, if any. */
export function getLightMapMoodRecord(mat: unknown): LightMapMoodRecord | undefined {
  return mat && typeof mat === 'object' ? lmMoodRecords.get(mat) : undefined;
}

/** Binds a live `LightMapMoodRecord` to `mat` (and exposes `userData.lightMapMoods` non-enumerably). */
// tslint:disable-next-line:no-any
export function setLightMapMoodRecord(mat: any, rec: LightMapMoodRecord): void {
  if (!mat || typeof mat !== 'object') return;
  lmMoodRecords.set(mat, rec);
  if (Object.keys(rec.moods).length > 0) {
    const ud = mat.userData && typeof mat.userData === 'object' ? mat.userData : (mat.userData = {});
    Object.defineProperty(ud, 'lightMapMoods', {
      value: rec.moods,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
}

/** Invokes `fn` for every live texture (`isTexture`) in `mat`'s base and mood lightmaps. */
// tslint:disable-next-line:no-any
export function eachLightMapTexture(mat: unknown, fn: (tex: any) => void): void {
  const rec = getLightMapMoodRecord(mat);
  if (!rec) return;
  if (rec.base.map?.isTexture) fn(rec.base.map);
  for (const k of Object.keys(rec.moods)) {
    const t = rec.moods[k]?.map;
    if (t?.isTexture) fn(t);
  }
}

/** Extracts a mood name from a plain string, JSON-object mood string, or `{name}` input. */
export function parseMoodName(v: unknown): string | null {
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('{')) {
      try {
        const parsed = JSON.parse(t) as {name?: unknown};
        return typeof parsed?.name === 'string' ? parsed.name : null;
      } catch {
        return null;
      }
    }
    return v;
  }
  return v && typeof v === 'object' && typeof (v as {name?: unknown}).name === 'string'
    ? (v as {name: string}).name
    : null;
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

/** Returns true if any primitive (or `KHR_materials_variants` mapping) referencing `materialIndex` declares `TEXCOORD_1`. */
// tslint:disable-next-line:no-any
export function materialHasTexCoord1(gltf: any, materialIndex: number): boolean {
  for (const mesh of gltf?.meshes || []) {
    for (const p of mesh?.primitives || []) {
      if (p?.attributes?.TEXCOORD_1 === undefined) continue;
      if (p.material === materialIndex) return true;
      const mappings = p.extensions?.KHR_materials_variants?.mappings;
      if (Array.isArray(mappings) && mappings.some((mp: {material?: unknown}) => mp?.material === materialIndex)) {
        return true;
      }
    }
  }
  return false;
}

/** Resolves a `MOZ_lightmap` `texCoord`, preferring `KHR_texture_transform.texCoord`, then `texCoord`, else `1` when `uv1` exists (`0` otherwise). */
export function resolveLightmapTexCoord(
  def: {texCoord?: unknown; extensions?: {KHR_texture_transform?: {texCoord?: unknown}}} | null | undefined,
  hasUv1: boolean,
): number {
  const xt = def?.extensions?.KHR_texture_transform?.texCoord;
  if (typeof xt === 'number' && Number.isInteger(xt) && xt >= 0) return xt;
  const tc = def?.texCoord;
  return typeof tc === 'number' && Number.isInteger(tc) && tc >= 0 ? tc : hasUv1 ? 1 : 0;
}

/** Resolves a `MOZ_lightmap` `intensity` clamped to finite `>= 0` (default `1`). */
export function resolveLightmapIntensity(def: {intensity?: unknown} | null | undefined, fallback = 1): number {
  const v = def?.intensity;
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;
}

/** Resolves the active `LightMapMoodBinding` from `rec` for `mood` (or `rec.base`). */
export function resolveActiveLightMapBinding(
  rec: LightMapMoodRecord,
  mood: string | null | undefined,
): LightMapMoodBinding {
  const key = typeof mood === 'string' ? mood.trim() : '';
  const low = key.toLowerCase();
  if (key && low !== 'off' && low !== 'none' && low !== 'false') {
    const ks = Object.keys(rec.moods).sort();
    const hit = Object.prototype.hasOwnProperty.call(rec.moods, key)
      ? key
      : ks.find((k) => k.toLowerCase() === low);
    if (hit) return rec.moods[hit]!;
  }
  return rec.base;
}

/** Swaps `mat.lightMap` / `mat.lightMapIntensity` to `mood` or restores the base `MOZ_lightmap`. */
// tslint:disable-next-line:no-any
export function applyLightMapMoodToMaterial(mat: any, mood: string | null | undefined): boolean {
  const rec = getLightMapMoodRecord(mat);
  if (!rec) return false;
  const target = resolveActiveLightMapBinding(rec, mood);
  const mapChg = mat.lightMap !== target.map;
  if (!mapChg && mat.lightMapIntensity === target.intensity) return false;
  mat.lightMap = target.map;
  mat.lightMapIntensity = target.intensity;
  if (mapChg) mat.needsUpdate = true;
  return true;
}

/** Applies a lightmap mood across a collection of materials. */
// tslint:disable-next-line:no-any
export function applyLightMapMoodToMaterials(materials: Iterable<any>, mood: string | null | undefined): boolean {
  let changed = false;
  for (const m of materials) if (applyLightMapMoodToMaterial(m, mood)) changed = true;
  return changed;
}

// tslint:disable-next-line:no-any
function bindRecordToMaterial(m: any, rec: LightMapMoodRecord): void {
  setLightMapMoodRecord(m, rec);
  if (!m.lightMap && rec.base.map && 'lightMap' in m) {
    m.lightMap = rec.base.map;
    m.lightMapIntensity = rec.base.intensity;
    m.needsUpdate = true;
  }
}

/**
 * Attaches live `LightMapMoodRecord`s from `parser`'s plugin cache onto all final/cloned
 * materials under `root` (including unlit and lazily loaded `KHR_materials_variants` materials).
 * Attaches synchronously when already loaded; returns a Promise only if async loads are needed.
 */
// tslint:disable-next-line:no-any
export function attachLightMapMoodsToRoot(parser: any, root: any): Promise<void> | null {
  const assoc = parser?.associations;
  const cache = parser && typeof parser === 'object' ? parserLmCaches.get(parser) : undefined;
  if (!assoc || !cache || !root?.traverse) return null;
  const seen = new Set<unknown>();
  const jobs: Array<Promise<void>> = [];
  // tslint:disable-next-line:no-any
  root.traverse((o: any) => {
    const ms = o?.material;
    for (const m of Array.isArray(ms) ? ms : ms ? [ms] : []) {
      if (!m || seen.has(m) || getLightMapMoodRecord(m)) continue;
      seen.add(m);
      const mi = assoc.get(m)?.materials;
      if (typeof mi !== 'number') continue;
      const sync = cache.getSync(mi);
      if (sync !== undefined) {
        if (sync) bindRecordToMaterial(m, sync);
        continue;
      }
      const p = cache.load(mi);
      if (p) {
        jobs.push(p.then((rec) => { if (rec) bindRecordToMaterial(m, rec); }));
      }
    }
  });
  return jobs.length ? Promise.all(jobs).then(() => undefined) : null;
}

/** Creates a `GLTFLoader` plugin hydrating `MOZ_lightmap` and `extras.xr.lightMapMoods`. */
export function createMozLightmapGltfPlugin(THREE: {SRGBColorSpace?: string}) {
  const srgb = THREE.SRGBColorSpace;
  // tslint:disable-next-line:no-any
  return (parser: any) => {
    const promises = new Map<number, Promise<LightMapMoodRecord | null>>();
    const resolved = new Map<number, LightMapMoodRecord | null>();
    const texCount = Array.isArray(parser?.json?.textures) ? parser.json.textures.length : 0;
    const isValidTexIdx = (v: unknown): v is number =>
      typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < texCount;

    // tslint:disable-next-line:no-any
    const loadTex = (def: any, tc: number): Promise<any> => {
      if (!isValidTexIdx(def?.index)) return Promise.resolve(null);
      const xform = def.extensions?.KHR_texture_transform;
      const fetchRaw =
        typeof parser.getDependency === 'function'
          ? Promise.resolve(parser.getDependency('texture', def.index)).then((raw) => {
              if (!raw) return null;
              let t = raw;
              const xtExt = parser.extensions?.KHR_texture_transform;
              if (xform && typeof xtExt?.extendTexture === 'function') {
                t = xtExt.extendTexture(t, xform);
              }
              const needCh = (typeof t.channel === 'number' ? t.channel : 0) !== tc;
              const needCs = Boolean(srgb && 'colorSpace' in t && t.colorSpace !== srgb);
              if (t === raw && (needCh || needCs) && typeof t.clone === 'function') {
                t = t.clone();
              }
              if (needCh || ('channel' in t && tc > 0)) t.channel = tc;
              if (needCs) t.colorSpace = srgb;
              if (t !== raw && typeof parser.associations?.get === 'function') {
                const ref = parser.associations.get(raw);
                if (ref) parser.associations.set(t, ref);
              }
              return t;
            })
          : typeof parser.assignTexture === 'function'
            ? Promise.resolve(parser.assignTexture({}, 'lightMap', def.texCoord === tc ? def : {...def, texCoord: tc}, srgb)).then((t) => {
                if (!t) return null;
                if ((typeof t.channel === 'number' ? t.channel : 0) !== tc) t.channel = tc;
                if (srgb && 'colorSpace' in t) t.colorSpace = srgb;
                return t;
              })
            : Promise.resolve(null);
      return fetchRaw.catch(() => null);
    };

    const loadRecord = (mi: number): Promise<LightMapMoodRecord | null> | null => {
      const cached = promises.get(mi);
      if (cached) return cached;
      const md = parser?.json?.materials?.[mi];
      if (!md) return null;
      const lm = md.extensions?.MOZ_lightmap;
      const hasLm = isValidTexIdx(lm?.index);
      const entries = lightmapMoodEntries(md.extras?.xr?.lightMapMoods).filter(([, v]) => isValidTexIdx(v?.index));
      if (!hasLm && !entries.length) {
        resolved.set(mi, null);
        return null;
      }
      const hasUv1 = materialHasTexCoord1(parser.json, mi);
      const baseTc = resolveLightmapTexCoord(lm, hasUv1);
      const baseInt = hasLm ? resolveLightmapIntensity(lm) : 1;
      // tslint:disable-next-line:no-any
      let baseMap: any = null;
      const moods: Record<string, LightMapMoodBinding> = Object.create(null);
      const jobs: Array<Promise<void>> = [];
      if (hasLm) {
        jobs.push(loadTex(lm, baseTc).then((t) => { baseMap = t; }));
      }
      for (const [k, v] of entries) {
        const tc = resolveLightmapTexCoord(v, hasUv1);
        const intensity = resolveLightmapIntensity(v, baseInt);
        jobs.push(loadTex(v, tc).then((t) => { if (t) moods[k] = {map: t, intensity, texCoord: tc}; }));
      }
      const lmRole = parseLightMapRole(
        md.extras?.xr?.lightMapRole ?? md.extras?.xr?.light_map_role,
      );
      const p = Promise.all(jobs).then(() => {
        const rec: LightMapMoodRecord | null =
          baseMap || Object.keys(moods).length > 0
            ? {
                base: {map: baseMap, intensity: baseInt, texCoord: baseTc},
                moods,
                ...(lmRole !== 'combined' ? {role: lmRole} : {}),
              }
            : null;
        resolved.set(mi, rec);
        return rec;
      });
      promises.set(mi, p);
      return p;
    };

    if (parser && typeof parser === 'object') {
      parserLmCaches.set(parser, {getSync: (mi) => resolved.get(mi), load: loadRecord});
    }

    return {
      name: 'MOZ_lightmap',
      // tslint:disable-next-line:no-any
      extendMaterialParams(mi: number, mp: Record<string, any>) {
        const p = loadRecord(mi);
        if (!p) return null;
        return p.then((rec) => {
          if (!rec?.base.map) return;
          // Never place live THREE.Texture instances in `mp.userData` — GLTFLoader's
          // `assignFinalMaterial` calls `material.clone()` which JSON-roundtrips `userData`.
          mp.lightMap = rec.base.map;
          mp.lightMapIntensity = rec.base.intensity;
        });
      },
      // tslint:disable-next-line:no-any
      afterRoot: (res: {scene?: any}) => attachLightMapMoodsToRoot(parser, res?.scene),
    };
  };
}
