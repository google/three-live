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
import {
  clampMaxLocalShadowLights,
  DEFAULT_MAX_LOCAL_SHADOW_LIGHTS,
  lightmapMoodEntries,
  resolveLightmapIntensity,
  resolveLightmapTexCoord,
} from './lightmap-core';
import {getSharedRegistry, wakeLiveViewers} from './plugin';

export {
  clampMaxLocalShadowLights,
  DEFAULT_MAX_LOCAL_SHADOW_LIGHTS,
  lightmapMoodEntries,
  resolveLightmapIntensity,
  resolveLightmapTexCoord,
};
export {MAX_LOCAL_SHADOW_LIGHTS_LIMIT, parseMaxLocalShadowLights} from './lightmap-core';

export {parseLightMapRole, tryParseLightMapRole, type LightMapRole};

/** Sticky hysteresis factor for nearest-N local shadow light selection. */
export const LOCAL_SHADOW_HYSTERESIS_FACTOR = 1.25;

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
  /** Optional additive electric lightmap (`extras.xr.lightMapElectric`), modulated independently. */
  readonly electric?: LightMapMoodBinding;
}

/** Live runtime handle for a material's additive `extras.xr.lightMapElectric` channel. */
export interface ElectricLightMapState {
  binding: LightMapMoodBinding | null;
  intensity: number;
  /** True when bound directly to `mat.lightMap` because no primary lightmap is currently active. */
  direct: boolean;
  /** Shared WebGL2 uniform holders (mutated in place for zero-recompile solar scrubbing). */
  // tslint:disable-next-line:no-any
  readonly uMap: {value: any};
  readonly uInt: {value: number};
  // tslint:disable-next-line:no-any
  readonly uMat: {value: any};
  lastSep?: boolean;
  patched: boolean;
}

const lmMoodRecords = /*#__PURE__*/ new WeakMap<object, LightMapMoodRecord>();
const lmElectricStates = /*#__PURE__*/ new WeakMap<object, ElectricLightMapState>();
// Mirrors `lmElectricStates` keyed by `mat.userData` so WebGPU's `NodeLibrary.fromMaterial`
// (which shallow-copies `userData` by reference onto the converted `NodeMaterial`) finds the
// same live state without placing textures inside `userData` (keeping `material.clone()` safe).
const lmElectricByUserData = /*#__PURE__*/ new WeakMap<object, ElectricLightMapState>();

/** Returns the live `ElectricLightMapState` bound to `mat` (or its converted `NodeMaterial`). */
// tslint:disable-next-line:no-any
export function getElectricLightMapState(mat: any): ElectricLightMapState | undefined {
  if (!mat || typeof mat !== 'object') return undefined;
  const direct = lmElectricStates.get(mat);
  if (direct) return direct;
  if (mat.isNodeMaterial && mat.userData && typeof mat.userData === 'object') {
    return lmElectricByUserData.get(mat.userData);
  }
  return undefined;
}

// tslint:disable-next-line:no-any
function mat3ElementsEqual(a: any, b: any): boolean {
  const ea = a?.elements;
  const eb = b?.elements;
  if (!ea || !eb || ea.length < 9 || eb.length < 9) return !ea && !eb;
  for (let i = 0; i < 9; i++) {
    if (Math.abs(ea[i] - eb[i]) > 1e-6) return false;
  }
  return true;
}

// tslint:disable-next-line:no-any
function syncTexMatrix(tex: any): any {
  if (tex?.matrixAutoUpdate && typeof tex.updateMatrix === 'function') {
    tex.updateMatrix();
  }
  return tex?.matrix ?? null;
}

function clampElectricTc(tc: unknown): number {
  return typeof tc === 'number' && Number.isSafeInteger(tc) && tc >= 0 ? Math.min(tc, 7) : 0;
}

// tslint:disable-next-line:no-any
function needsSeparateElectricUv(mat: any, binding: LightMapMoodBinding | null): boolean {
  if (!binding?.map) return false;
  const primary = mat?.lightMap;
  const primaryCh = typeof primary?.channel === 'number' ? primary.channel : 0;
  if (clampElectricTc(binding.texCoord) !== primaryCh) return true;
  const em = syncTexMatrix(binding.map);
  if (!em?.elements) return false;
  const pm = syncTexMatrix(primary);
  if (!pm?.elements) {
    const e = em.elements;
    return (
      Math.abs(e[0] - 1) > 1e-6 ||
      Math.abs(e[4] - 1) > 1e-6 ||
      Math.abs(e[8] - 1) > 1e-6 ||
      Math.abs(e[1]) > 1e-6 ||
      Math.abs(e[2]) > 1e-6 ||
      Math.abs(e[3]) > 1e-6 ||
      Math.abs(e[5]) > 1e-6 ||
      Math.abs(e[6]) > 1e-6 ||
      Math.abs(e[7]) > 1e-6
    );
  }
  return !mat3ElementsEqual(em, pm);
}

// tslint:disable-next-line:no-any
function ensureElectricShaderPatch(mat: any, state: ElectricLightMapState): void {
  if (state.patched || !mat || typeof mat !== 'object') return;
  state.patched = true;
  const origObc = typeof mat.onBeforeCompile === 'function' ? mat.onBeforeCompile : null;
  const origKey = typeof mat.customProgramCacheKey === 'function' ? mat.customProgramCacheKey : null;
  mat.customProgramCacheKey = function () {
    const base =
      this && this.isNodeMaterial && !mat.isNodeMaterial
        ? String(Object.getPrototypeOf(this)?.customProgramCacheKey?.call(this) ?? '')
        : origKey
          ? String(origKey.call(this) ?? '')
          : '';
    if (state.direct || !state.binding?.map) return base;
    const sep = needsSeparateElectricUv(this, state.binding);
    const ch = clampElectricTc(state.binding.texCoord);
    return `${base}|tlElecLm:${sep ? ch : 's'}`;
  };
  // tslint:disable-next-line:no-any
  mat.onBeforeCompile = function (shader: any, renderer: any) {
    if (origObc) origObc.call(this, shader, renderer);
    if (state.direct || !state.binding?.map) return;
    const sep = needsSeparateElectricUv(this, state.binding);
    state.lastSep = sep;
    const tc = clampElectricTc(state.binding.texCoord);
    shader.uniforms.tlElecLm = state.uMap;
    shader.uniforms.tlElecLmInt = state.uInt;
    let uvExpr = 'vLightMapUv';
    if (sep && typeof shader.vertexShader === 'string') {
      const em = syncTexMatrix(state.binding.map);
      if (em) state.uMat.value = em;
      shader.uniforms.tlElecLmMat = state.uMat;
      const attrName = tc === 0 ? 'uv' : `uv${tc}`;
      const attrDecl =
        tc === 0
          ? ''
          : tc <= 3
            ? `#ifndef USE_UV${tc}\nattribute vec2 ${attrName};\n#endif\n`
            : `attribute vec2 ${attrName};\n`;
      const matDecl = state.uMat.value ? 'uniform mat3 tlElecLmMat;\n' : '';
      const uvCalc = state.uMat.value
        ? `( tlElecLmMat * vec3( ${attrName}, 1.0 ) ).xy`
        : attrName;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>\n${attrDecl}${matDecl}varying vec2 vTlElecLmUv;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>\nvTlElecLmUv = ${uvCalc};`,
        );
      uvExpr = 'vTlElecLmUv';
    }
    if (typeof shader.fragmentShader === 'string') {
      const varyDecl = sep ? 'varying vec2 vTlElecLmUv;\n' : '';
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lightmap_pars_fragment>',
        `#include <lightmap_pars_fragment>\n#ifdef USE_LIGHTMAP\n${varyDecl}uniform sampler2D tlElecLm;\nuniform float tlElecLmInt;\n#endif`,
      );
      if (shader.fragmentShader.includes('#include <lights_fragment_maps>')) {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <lights_fragment_maps>',
          `#include <lights_fragment_maps>\n#if defined( RE_IndirectDiffuse ) && defined( USE_LIGHTMAP )\nirradiance += texture2D( tlElecLm, ${uvExpr} ).rgb * tlElecLmInt;\n#endif`,
        );
      } else {
        const basicLine =
          'reflectedLight.indirectDiffuse += lightMapTexel.rgb * lightMapIntensity * RECIPROCAL_PI;';
        if (shader.fragmentShader.includes(basicLine)) {
          shader.fragmentShader = shader.fragmentShader.replace(
            basicLine,
            `reflectedLight.indirectDiffuse += ( lightMapTexel.rgb * lightMapIntensity + texture2D( tlElecLm, ${uvExpr} ).rgb * tlElecLmInt ) * RECIPROCAL_PI;`,
          );
        }
      }
    }
  };
  mat.needsUpdate = true;
}

/**
 * Sets or updates the additive `extras.xr.lightMapElectric` binding and linear intensity on `mat`.
 * When `mat` has no primary `lightMap`, binds `binding.map` directly to `mat.lightMap` (zero shader
 * patch). Otherwise attaches an additive WebGL2 `onBeforeCompile` hook (and exposes live uniform
 * state via `getElectricLightMapState` for WebGPU `NodeMaterial.prototype.setupLightMap`).
 */
export function setElectricLightMapIntensity(
  // tslint:disable-next-line:no-any
  mat: any,
  binding: LightMapMoodBinding | null,
  intensity: number,
): void {
  if (!mat || typeof mat !== 'object') return;
  const safeInt = typeof intensity === 'number' && Number.isFinite(intensity) ? Math.max(0, intensity) : 0;
  let state = lmElectricStates.get(mat);
  if (!state) {
    if (!binding?.map) return;
    state = {
      binding,
      intensity: safeInt,
      direct: false,
      uMap: {value: binding.map},
      uInt: {value: safeInt},
      uMat: {value: syncTexMatrix(binding.map)},
      patched: false,
    };
    lmElectricStates.set(mat, state);
    if (mat.userData && typeof mat.userData === 'object') {
      lmElectricByUserData.set(mat.userData, state);
    }
  } else if (mat.userData && typeof mat.userData === 'object') {
    lmElectricByUserData.set(mat.userData, state);
  }
  const prevDirect = state.direct;
  const prevTc = state.binding?.texCoord;
  const prevMap = state.binding?.map ?? null;
  state.binding = binding;
  state.intensity = safeInt;
  if (!binding?.map) {
    state.uMap.value = null;
    state.uInt.value = 0;
    if ('tlElecLm' in mat) delete mat.tlElecLm;
    state.lastSep = undefined;
    if (state.direct && mat.lightMap === prevMap) {
      mat.lightMap = null;
      mat.needsUpdate = true;
    } else if (state.patched) {
      mat.needsUpdate = true;
    }
    state.direct = false;
    return;
  }
  const em = syncTexMatrix(binding.map);
  if (em) state.uMat.value = em;
  const useDirect = 'lightMap' in mat && (!mat.lightMap || state.direct);
  if (useDirect) {
    const mapChg = mat.lightMap !== binding.map;
    state.direct = true;
    state.uMap.value = binding.map;
    state.uInt.value = 0;
    if ('tlElecLm' in mat) delete mat.tlElecLm;
    mat.lightMap = binding.map;
    mat.lightMapIntensity = safeInt;
    if (mapChg || !prevDirect) mat.needsUpdate = true;
    return;
  }
  state.direct = false;
  state.uMap.value = binding.map;
  state.uInt.value = safeInt;
  // Expose the active electric lightmap on the material so WebGPU's
  // RenderObject.getMaterialCacheKey() separates distinct sampler/filter states
  // while still sharing NodeBuilderStates across identical-sampler materials.
  mat.tlElecLm = binding.map;
  const prevSep = state.lastSep;
  const nextSep = needsSeparateElectricUv(mat, binding);
  state.lastSep = nextSep;
  const wasPatched = state.patched;
  ensureElectricShaderPatch(mat, state);
  const texLayoutChanged = Boolean(
    prevMap &&
      prevMap !== binding.map &&
      (prevMap.minFilter !== binding.map.minFilter ||
        prevMap.magFilter !== binding.map.magFilter ||
        prevMap.wrapS !== binding.map.wrapS ||
        prevMap.wrapT !== binding.map.wrapT ||
        prevMap.wrapR !== binding.map.wrapR ||
        prevMap.type !== binding.map.type ||
        Boolean(prevMap.normalized) !== Boolean(binding.map.normalized) ||
        prevMap.channel !== binding.map.channel ||
        prevMap.mapping !== binding.map.mapping),
  );
  if (
    wasPatched &&
    (prevDirect ||
      clampElectricTc(prevTc) !== clampElectricTc(binding.texCoord) ||
      (prevSep !== undefined && prevSep !== nextSep) ||
      texLayoutChanged)
  ) {
    mat.needsUpdate = true;
  }
}

interface ParserLmCache {
  getSync(mi: number): LightMapMoodRecord | null | undefined;
  load(mi: number): Promise<LightMapMoodRecord | null> | null;
}

const parserLmCaches = /*#__PURE__*/ new WeakMap<object, ParserLmCache>();

/** Returns the live `LightMapMoodRecord` bound to `mat`, if any. */
export function getLightMapMoodRecord(mat: unknown): LightMapMoodRecord | undefined {
  return mat && typeof mat === 'object' ? lmMoodRecords.get(mat) : undefined;
}

/** Binds a live `LightMapMoodRecord` to `mat` (and exposes `userData.lightMapMoods` non-enumerably). Pass `srcMat` when cloning/promoting a material so `rec.electric` is re-bound without double-applying. */
// tslint:disable-next-line:no-any
export function setLightMapMoodRecord(mat: any, rec: LightMapMoodRecord, srcMat?: any): void {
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
  if (srcMat && rec.electric?.map) {
    const prevEl = getElectricLightMapState(srcMat);
    if (prevEl?.direct || (!rec.base.map && mat.lightMap === rec.electric.map)) {
      mat.lightMap = null;
    }
    setElectricLightMapIntensity(mat, rec.electric, prevEl ? prevEl.intensity : rec.electric.intensity);
  }
}

/** Invokes `fn` for every live texture (`isTexture`) in `mat`'s base, mood, and electric lightmaps. */
// tslint:disable-next-line:no-any
export function eachLightMapTexture(mat: unknown, fn: (tex: any) => void): void {
  const rec = getLightMapMoodRecord(mat);
  if (!rec) return;
  if (rec.base.map?.isTexture) fn(rec.base.map);
  for (const k of Object.keys(rec.moods)) {
    const t = rec.moods[k]?.map;
    if (t?.isTexture) fn(t);
  }
  if (rec.electric?.map?.isTexture) fn(rec.electric.map);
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

/** Mood selector or prioritized candidate list for `MOZ_lightmap` mood lookup. */
export type LightMapMoodInput = string | readonly string[] | null | undefined;

/** Resolves the active `LightMapMoodBinding` from `rec` for `mood` (or `rec.base`). */
export function resolveActiveLightMapBinding(
  rec: LightMapMoodRecord,
  mood: LightMapMoodInput,
): LightMapMoodBinding {
  if (!rec.moods) return rec.base;
  let ks: string[] | undefined;
  for (const item of Array.isArray(mood) ? mood : [mood]) {
    const key = typeof item === 'string' ? item.trim() : '';
    const low = key.toLowerCase();
    if (!key || ['off', 'none', 'false'].includes(low)) continue;
    if (Object.prototype.hasOwnProperty.call(rec.moods, key)) return rec.moods[key]!;
    const hit = (ks ??= Object.keys(rec.moods).sort()).find((k) => k.toLowerCase() === low);
    if (hit) return rec.moods[hit]!;
  }
  return rec.base;
}

/** Swaps `mat.lightMap` / `mat.lightMapIntensity` to `mood` or restores the base `MOZ_lightmap`. */
// tslint:disable-next-line:no-any
export function applyLightMapMoodToMaterial(mat: any, mood: LightMapMoodInput): boolean {
  const rec = getLightMapMoodRecord(mat);
  if (!rec) return false;
  const target = resolveActiveLightMapBinding(rec, mood);
  const elState = getElectricLightMapState(mat);
  if (!target.map && rec.electric?.map) {
    const desiredInt = elState ? elState.intensity : rec.electric.intensity;
    const prevDirect = Boolean(elState?.direct);
    const prevMap = mat.lightMap;
    const prevInt = mat.lightMapIntensity;
    if (mat.lightMap && !prevDirect) mat.lightMap = null;
    setElectricLightMapIntensity(mat, rec.electric, desiredInt);
    return mat.lightMap !== prevMap || mat.lightMapIntensity !== prevInt || !prevDirect;
  }
  const wasDirect = Boolean(elState?.direct);
  const mapChg = mat.lightMap !== target.map;
  if (!mapChg && mat.lightMapIntensity === target.intensity && !wasDirect) return false;
  if (elState) elState.direct = false;
  mat.lightMap = target.map;
  mat.lightMapIntensity = target.intensity;
  if (mapChg || wasDirect) mat.needsUpdate = true;
  if (rec.electric?.map && (wasDirect || mapChg)) {
    setElectricLightMapIntensity(mat, rec.electric, elState ? elState.intensity : rec.electric.intensity);
  }
  return true;
}

/** Applies a lightmap mood across a collection of materials. */
// tslint:disable-next-line:no-any
export function applyLightMapMoodToMaterials(materials: Iterable<any>, mood: LightMapMoodInput): boolean {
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
  if (rec.electric?.map) {
    setElectricLightMapIntensity(m, rec.electric, rec.electric.intensity);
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
    // Share normalized `(index, texCoord, transform)` lightmap Texture clones across
    // materials and mood entries. Three.js r187 WebGPURenderer allocates one GPUTexture
    // (+ mipmaps) per distinct Texture instance rather than per Texture.source, so
    // cloning per material duplicates large 2K atlases into gigabytes of VRAM.
    // tslint:disable-next-line:no-any
    const texCache = new Map<string, Promise<any>>();
    const texCount = Array.isArray(parser?.json?.textures) ? parser.json.textures.length : 0;
    const isValidTexIdx = (v: unknown): v is number =>
      typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < texCount;

    const isFin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const isVec2 = (v: unknown): v is [number, number] =>
      Array.isArray(v) && v.length === 2 && isFin(v[0]) && isFin(v[1]);

    // tslint:disable-next-line:no-any
    const loadTex = (def: any, tc: number): Promise<any> => {
      if (!isValidTexIdx(def?.index)) return Promise.resolve(null);
      const xform = def.extensions?.KHR_texture_transform;
      let cacheKey: string | null = xform === undefined ? `${def.index}:${tc}` : null;
      if (xform && typeof xform === 'object' && !Array.isArray(xform)) {
        const ks = Object.keys(xform);
        if (ks.every((k) => k === 'offset' || k === 'rotation' || k === 'scale' || k === 'texCoord')) {
          const {offset, rotation, scale} = xform;
          if (
            (offset === undefined || isVec2(offset)) &&
            (rotation === undefined || isFin(rotation)) &&
            (scale === undefined || isVec2(scale))
          ) {
            const ox = offset ? offset[0] || 0 : 0;
            const oy = offset ? offset[1] || 0 : 0;
            const rot = rotation ? rotation || 0 : 0;
            const sx = scale ? scale[0] || 0 : 1;
            const sy = scale ? scale[1] || 0 : 1;
            cacheKey =
              ox === 0 && oy === 0 && rot === 0 && sx === 1 && sy === 1
                ? `${def.index}:${tc}`
                : `${def.index}:${tc}:${ox},${oy},${rot},${sx},${sy}`;
          }
        }
      }
      const hit = cacheKey !== null ? texCache.get(cacheKey) : undefined;
      if (hit) return hit;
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
      const req = fetchRaw.then(
        (t) => {
          if (!t && cacheKey !== null) texCache.delete(cacheKey);
          return t;
        },
        () => {
          if (cacheKey !== null) texCache.delete(cacheKey);
          return null;
        },
      );
      if (cacheKey !== null) texCache.set(cacheKey, req);
      return req;
    };

    const loadRecord = (mi: number): Promise<LightMapMoodRecord | null> | null => {
      const cached = promises.get(mi);
      if (cached) return cached;
      const md = parser?.json?.materials?.[mi];
      if (!md) return null;
      const lm = md.extensions?.MOZ_lightmap;
      const hasLm = isValidTexIdx(lm?.index);
      const entries = lightmapMoodEntries(md.extras?.xr?.lightMapMoods).filter(([, v]) => isValidTexIdx(v?.index));
      const xr = md.extras?.xr;
      const elDef =
        xr && typeof xr === 'object' && Object.prototype.hasOwnProperty.call(xr, 'lightMapElectric')
          ? xr.lightMapElectric
          : undefined;
      const hasEl = Boolean(
        elDef &&
          typeof elDef === 'object' &&
          !Array.isArray(elDef) &&
          Object.prototype.hasOwnProperty.call(elDef, 'index') &&
          isValidTexIdx(elDef.index),
      );
      if (!hasLm && !entries.length && !hasEl) {
        resolved.set(mi, null);
        return null;
      }
      const hasUv1 = materialHasTexCoord1(parser.json, mi);
      const baseTc = resolveLightmapTexCoord(lm, hasUv1);
      const baseInt = hasLm ? resolveLightmapIntensity(lm) : 1;
      // tslint:disable-next-line:no-any
      let baseMap: any = null;
      let electric: LightMapMoodBinding | undefined;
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
      if (hasEl) {
        const elTc = resolveLightmapTexCoord(elDef, hasUv1);
        const elInt = resolveLightmapIntensity(elDef, 1);
        jobs.push(loadTex(elDef, elTc).then((t) => { if (t) electric = {map: t, intensity: elInt, texCoord: elTc}; }));
      }
      const lmRole = parseLightMapRole(
        md.extras?.xr?.lightMapRole ?? md.extras?.xr?.light_map_role,
      );
      const p = Promise.all(jobs).then(() => {
        const rec: LightMapMoodRecord | null =
          baseMap || Object.keys(moods).length > 0 || electric
            ? {
                base: {map: baseMap, intensity: baseInt, texCoord: baseTc},
                moods,
                ...(lmRole !== 'combined' ? {role: lmRole} : {}),
                ...(electric ? {electric} : {}),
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

/**
 * Shared `MOZ_lightmap` + nearest-N local shadow-light host consumed by
 * `ThreeJsView` via `getSharedRegistry().lightmapShadows` (short keys keep the
 * cross-bundle seam cheap in every bundle).
 */
export const lightmapShadowHost = {
  /** `GLTFLoader` plugin factory (`createMozLightmapGltfPlugin`). */
  plugin: createMozLightmapGltfPlugin,
  /** Attaches cached mood records onto (cloned / variant) materials under a root. */
  attach: attachLightMapMoodsToRoot,
  /** Applies a lightmap mood across materials. */
  apply: applyLightMapMoodToMaterials,
  /** Iterates live base + mood lightmap textures of a material. */
  each: eachLightMapTexture,
  get: getLightMapMoodRecord,
  set: setLightMapMoodRecord,
  /** Mood-name extraction from string / JSON / `{name}` inputs. */
  mood: parseMoodName,
  /** Deterministic nearest-N local shadow light selection. */
  select: selectNearestShadowLights,
  /** Updates the additive `extras.xr.lightMapElectric` binding and intensity on a material. */
  setElectric: setElectricLightMapIntensity,
  /** Returns the live `ElectricLightMapState` bound to a material (or converted `NodeMaterial`). */
  getElectric: getElectricLightMapState,
};

/**
 * Installs `MOZ_lightmap` / `extras.xr.lightMapMoods` hydration and nearest-N
 * local shadow-light selection for `ThreeJsView` (installed by
 * `three-live/lighting`, `three-live`, `three-live-full`, `three-live-webgpu`,
 * and `three-view.js`), then wakes live viewers so already-loaded models
 * hydrate. Idempotent.
 */
export function installLightmapShadows(): void {
  const reg = getSharedRegistry();
  if (reg.lightmapShadows) return;
  reg.lightmapShadows = lightmapShadowHost;
  wakeLiveViewers();
}
