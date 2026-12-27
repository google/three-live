/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Cross-bundle lighting runtime host (`daylight`, declarative
 * `mood` presets, and `adaptive-exposure`) installed on `getSharedRegistry()`.
 *
 * Intentionally imports ZERO modules from `'three'` and ZERO code from
 * `ao-baker.ts`, so:
 * - `three-live/lighting` (`three-live-lighting.min.js`) bundles zero copies
 *   of Three.js and activates daylight/mood/adaptive-exposure seamlessly even
 *   when loaded after `three-live-viewer.min.js` and after initial model load.
 * - `three-live.min.js`, `three-live-full.min.js`, and `three-live-webgpu.min.js`
 *   eagerly install this lightweight host without dragging in `ao-baker.ts`.
 */

import {
  AdaptiveExposureController,
  type AdaptiveExposureConfig,
} from './adaptive-exposure';
import {
  clampReflectionProbeResolution,
  parseReflectionProbes,
  parseReflectionProbesFromGltf,
  resolveActiveReflectionProbe,
  type ReflectionProbe,
  type ReflectionProbeBounds,
  type ReflectionProbeUpdate,
} from './reflection-probes';
import {
  HOST_BLOOM_DEFAULT_RADIUS,
  HOST_BLOOM_DEFAULT_THRESHOLD,
  parseDaylightLampsMode,
  parseExposureValue,
  parseNumericAttr,
  parseSunAzimuth,
  type DaylightLampsMode,
} from './constants';
import {
  computeEffectiveLightmapIntensity,
  computeSolarPosition,
  dayOfYearFromIsoDate,
  evaluateDaylightState,
  evaluateLampFactor,
  evaluateSolarElevationLighting,
  hasExplicitLightMoodOverride,
  isDirectionalSunActive,
  isoDateFromDayOfYear,
  isSolarEventName,
  kelvinToLinearRgb,
  mergeMoodFog,
  mergeMoodSky,
  neutralizeSkyRgb,
  parseFogAttribute,
  parseFogFromXR,
  parseLightMapRole,
  parseLightMoodOverrides,
  parseLightMoodOverridesFromXR,
  parseLightRoleFromXR,
  parseMoodBloomOverride,
  parseMoodCatalog,
  parseMoodFogOverride,
  parseMoodLightOverride,
  parseMoodPreset,
  parseMoodSkyOverride,
  parseRawLightingFromXR,
  parseRawLightingTrait,
  parseRoleOverrides,
  parseSkyFromXR,
  parseSkyMode,
  parseSolarFromXR,
  parseTimeOfDay,
  renderEquirectangularSkyRGBA,
  resolveEffectiveLightForMood,
  resolveMoodBloom,
  resolveSolarEventTime,
  shouldMuteAuthoredDirectionalLight,
  solveSolarEvents,
  SUN_ACTIVE_EPS,
  tryParseLightMapRole,
  type DaylightState,
  type FogOptions,
  type FogOverride,
  type FogType,
  type LightBaseline,
  type LightMapRole,
  type MoodBloomOverride,
  type MoodCatalog,
  type MoodLightOverride,
  type MoodLightOverrideInput,
  type MoodPreset,
  type MoodPresetInput,
  type PolarState,
  type ResolvedBloomOptions,
  type ResolvedLightState,
  type SkyMode,
  type SkyOptions,
  type SkyOverride,
  type SkyRenderOptions,
  type SolarElevationLighting,
  type SolarEvents,
  type SolarOptions,
  type SolarPosition,
} from './daylight';
import {
  createDaylightControls,
  formatCompassDirection,
  formatHourHHMM,
  formatSolarSeason,
  parseDaylightControlsMode,
  type DaylightControlsCallbacks,
  type DaylightControlsHandle,
  type DaylightControlsMode,
  type DaylightControlsSnapshot,
} from './daylight-controls';
import {
  getSharedRegistry,
  wakeLiveViewers,
  type LightingRuntimeHost,
} from './plugin';
import {lockLightShadow, suspendShadowUpdates} from './shadow-cache';
import type {LightingTraitOptions} from './xr-trait-schema';

/** Minimum interval (ms) between 16x16 adaptive-exposure metering re-renders. */
export const ADAPTIVE_EXPOSURE_METER_INTERVAL_MS = 250;
/** Minimum interval / settle debounce (ms) between PMREM IBL rebakes during live scrubbing. */
export const DAYLIGHT_PMREM_SCRUB_INTERVAL_MS = 150;
const PROBE_SETTLE_MS = 120;
/**
 * Web daylight rig radiometric calibration factors.
 *
 * Three.js physical PBR adds full-sphere PMREM diffuse irradiance on top of
 * analytical `HemisphereLight`, which previously double-counted unshadowed sky
 * fill (`~1.6:1` midday contrast). These backend scales align Web (WebGL2 and
 * WebGPU) with Rust, iOS RealityKit, and Android Filament (`~3.3–4.5:1` clear-
 * sky lit-to-shadow contrast) without mutating shared `SOLAR_ELEVATION_KNOTS`.
 */
export const WEB_DAYLIGHT_PMREM_ENV_SCALE = 0.45;
export const WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE = 0.2;
export const WEB_DAYLIGHT_HEMI_NO_PMREM_SCALE = 0.55;
export const WEB_DAYLIGHT_SUN_SCALE = 1.15;

const SKY_TEX_W = 256;
const SKY_TEX_H = 128;

interface HostSkyConfig {
  sky?: SkyMode | string | null;
  clouds?: number | null;
  skyClouds?: number | null;
  iblNeutrality?: number | null;
  iblGroundLift?: number | null;
  solarLat?: number | string | null;
  solarLatitude?: number | string | null;
  solarLon?: number | string | null;
  solarLongitude?: number | string | null;
  solarDate?: string | number | null;
  solarTz?: number | string | null;
  solarTzOffset?: number | string | null;
  northYaw?: number | string | null;
  fog?: unknown;
  daylightControls?: string | boolean | null;
}

interface ActiveLmParams {
  readonly skyAmbientFactor: number;
  readonly autoLampFactor: number;
  readonly lampsMode: DaylightLampsMode;
  readonly moodScale: number;
  readonly moodName: string | null;
}

interface LightingViewerState {
  ae: AdaptiveExposureController;
  // tslint:disable-next-line:no-any
  mt: any | null;
  mp: Uint8Array;
  pbos: [WebGLBuffer, WebGLBuffer] | null;
  fences: [WebGLSync | null, WebGLSync | null];
  pboIdx: number;
  lastMeterMs: number;
  hasMetered: boolean;
  lastMeterSig: string;
  meterRev: number;
  meterAsyncInFlight: boolean;
  // tslint:disable-next-line:no-any
  grp: any | null;
  // tslint:disable-next-line:no-any
  sun: any | null;
  // tslint:disable-next-line:no-any
  hemi: any | null;
  // tslint:disable-next-line:no-any
  dome: any | null;
  // tslint:disable-next-line:no-any
  skyMat: any | null;
  // tslint:disable-next-line:no-any
  skyTex: any | null;
  skyBuf: Uint8Array | null;
  // tslint:disable-next-line:no-any
  iblTex: any | null;
  iblBuf: Uint8Array | null;
  lastSky: Omit<SkyRenderOptions, 'out'> | null;
  // tslint:disable-next-line:no-any
  envTgt: any | null;
  // tslint:disable-next-line:no-any
  envTgtPg: any | null;
  pmremTimer: ReturnType<typeof setTimeout> | null;
  pmremLastBakeMs: number;
  pmremPending: boolean;
  scrubbing: boolean;
  activeEvent: string | null;
  lastState: DaylightState | null;
  controls: DaylightControlsHandle | null;
  syncingFromControls: boolean;
  // tslint:disable-next-line:no-any
  bgCol: any | null;
  moods: MoodCatalog;
  preset: MoodPreset | null;
  sceneSky: SkyOptions | null;
  sceneSolar: SolarOptions | null;
  sceneFog: FogOptions | null;
  explicitFog: FogOverride | null | undefined;
  activeFog: FogOptions | null;
  // tslint:disable-next-line:no-any
  lightBaselines: Map<any, LightBaseline>;
  // tslint:disable-next-line:no-any
  lightCastShadows: Map<any, boolean>;
  // tslint:disable-next-line:no-any
  lightMeta: Map<any, {role: string | null; moods: Record<string, MoodLightOverride> | null}>;
  // tslint:disable-next-line:no-any
  lmBaselines: Map<any, number>;
  // tslint:disable-next-line:no-any
  lmTouched: Set<any>;
  lastLmParams: ActiveLmParams | null;
  baselineBloomCaptured: boolean;
  baselineBloom: ResolvedBloomOptions | null;
  activeBloom: ResolvedBloomOptions | null;
  // tslint:disable-next-line:no-any
  lastThree: Record<string, any> | null;
  probes: ReflectionProbe[];
  probeIdx: number;
  probeEpoch: number;
  // tslint:disable-next-line:no-any
  probeCache: Map<number, {tgt: any; epoch: number}>;
  // tslint:disable-next-line:no-any
  probeGlobalEnv: any | null;
  probeDirty: boolean;
  probeBaking: boolean;
  prDef: boolean;
  prTmr: ReturnType<typeof setTimeout> | null;
}

const viewerStates = /*#__PURE__*/ new WeakMap<object, LightingViewerState>();

function getState(viewer: object): LightingViewerState {
  let st = viewerStates.get(viewer);
  if (!st) {
    st = {
      ae: new AdaptiveExposureController(),
      mt: null,
      mp: new Uint8Array(16 * 16 * 4),
      pbos: null,
      fences: [null, null],
      pboIdx: 0,
      lastMeterMs: -Infinity,
      hasMetered: false,
      lastMeterSig: '',
      meterRev: 0,
      meterAsyncInFlight: false,
      grp: null,
      sun: null,
      hemi: null,
      dome: null,
      skyMat: null,
      skyTex: null,
      skyBuf: null,
      iblTex: null,
      iblBuf: null,
      lastSky: null,
      envTgt: null,
      envTgtPg: null,
      pmremTimer: null,
      pmremLastBakeMs: -Infinity,
      pmremPending: false,
      scrubbing: false,
      activeEvent: null,
      lastState: null,
      controls: null,
      syncingFromControls: false,
      bgCol: null,
      moods: {},
      preset: null,
      sceneSky: null,
      sceneSolar: null,
      sceneFog: null,
      explicitFog: undefined,
      activeFog: null,
      lightBaselines: new Map(),
      lightCastShadows: new Map(),
      lightMeta: new Map(),
      lmBaselines: new Map(),
      lmTouched: new Set(),
      lastLmParams: null,
      baselineBloomCaptured: false,
      baselineBloom: null,
      activeBloom: null,
      lastThree: null,
      probes: [],
      probeIdx: -1,
      probeEpoch: 0,
      probeCache: new Map(),
      probeGlobalEnv: null,
      probeDirty: false,
      probeBaking: false,
      prDef: false,
      prTmr: null,
    };
    viewerStates.set(viewer, st);
  }
  return st;
}

// tslint:disable-next-line:no-any
function activeSceneIdx(g: any): number {
  const len = Array.isArray(g?.scenes) ? g.scenes.length : 0;
  const s = g?.scene;
  return typeof s === 'number' && Number.isInteger(s) && s >= 0 && s < len ? s : 0;
}

// tslint:disable-next-line:no-any
function readSceneMoods(viewer: any): MoodCatalog {
  const g = viewer.gltf;
  const si = activeSceneIdx(g);
  const aMoods = parseMoodCatalog(g?.asset?.extras?.xr?.moods);
  const sMoods = parseMoodCatalog(g?.scenes?.[si]?.extras?.xr?.moods);
  return Object.keys(sMoods).length > 0 ? {...aMoods, ...sMoods} : aMoods;
}

type HostBloomState =
  | {state: 'absent'}
  | {state: 'disabled'}
  | {state: 'enabled'; value: ResolvedBloomOptions};

// tslint:disable-next-line:no-any
function readHostBloomState(viewer: any): HostBloomState {
  const el = viewer.container;
  if (el && typeof el.getAttribute === 'function') {
    const rawBloom = el.getAttribute('bloom');
    if (rawBloom !== null) {
      const t = rawBloom.trim().toLowerCase();
      if (t === 'false' || t === '0' || t === 'none') return {state: 'disabled'};
      const val = t === '' || t === 'true' ? 0.35 : Number(t);
      if (!Number.isFinite(val) || val <= 0) return {state: 'disabled'};
      const resolved = resolveMoodBloom(null, {
        enabled: true,
        strength: val,
        threshold: parseNumericAttr(
          el.getAttribute('bloom-threshold'),
          HOST_BLOOM_DEFAULT_THRESHOLD,
        ),
        radius: parseNumericAttr(
          el.getAttribute('bloom-radius'),
          HOST_BLOOM_DEFAULT_RADIUS,
        ),
      });
      return resolved ? {state: 'enabled', value: resolved} : {state: 'disabled'};
    }
  }
  return {state: 'absent'};
}

// tslint:disable-next-line:no-any
function readSceneBaselineBloom(viewer: any): ResolvedBloomOptions | null {
  let best: ResolvedBloomOptions | null = null;
  const g = viewer.gltf;
  const si = activeSceneIdx(g);
  const sxr = g?.scenes?.[si]?.extras?.xr;
  const axr = g?.asset?.extras?.xr;
  const hasSceneBloom =
    Boolean(sxr) &&
    typeof sxr === 'object' &&
    Object.prototype.hasOwnProperty.call(sxr, 'bloom');
  const rawSceneBloom = hasSceneBloom ? sxr.bloom : axr?.bloom;
  const sb = parseMoodBloomOverride(rawSceneBloom);
  if (sb) best = resolveMoodBloom(null, sb);
  for (const mesh of viewer.meshes || []) {
    if (mesh?.visible === false) continue;
    const raw = mesh?.extras?.xr?.bloom ?? mesh?.userData?.xr?.bloom;
    const mb = parseMoodBloomOverride(raw);
    const r = mb ? resolveMoodBloom(null, mb) : null;
    if (r && (!best || r.strength > best.strength)) best = r;
  }
  return best;
}

// tslint:disable-next-line:no-any
function ensureBaselineBloom(viewer: any, st: LightingViewerState): ResolvedBloomOptions | null {
  if (!st.baselineBloomCaptured) {
    st.baselineBloom = readSceneBaselineBloom(viewer);
    st.baselineBloomCaptured = true;
  }
  return st.baselineBloom;
}

// tslint:disable-next-line:no-any
function computeEffectiveBloom(
  viewer: any,
  st: LightingViewerState,
  ov: MoodBloomOverride | null | undefined,
): ResolvedBloomOptions | null {
  const host = readHostBloomState(viewer);
  if (host.state === 'disabled') return null;
  const base = host.state === 'enabled' ? host.value : ensureBaselineBloom(viewer, st);
  return resolveMoodBloom(base, ov);
}

// tslint:disable-next-line:no-any
function applyBloomState(viewer: any, st: LightingViewerState): void {
  const ov = st.preset?.bloom;
  const host = readHostBloomState(viewer);
  viewer.moodBloomOverride = host.state === 'disabled' ? undefined : ov;
  st.activeBloom =
    host.state === 'disabled'
      ? null
      : resolveMoodBloom(
          host.state === 'enabled' ? host.value : ensureBaselineBloom(viewer, st),
          ov,
        );
}

// tslint:disable-next-line:no-any
function snapshotLightBaseline(
  st: LightingViewerState,
  // tslint:disable-next-line:no-any
  lightObj: any,
  fallbackIntensity?: number,
  fallbackDecay?: number | null,
): LightBaseline {
  let base = st.lightBaselines.get(lightObj);
  if (!base) {
    const rawDecay =
      fallbackDecay !== undefined
        ? fallbackDecay
        : typeof lightObj.decay === 'number' && Number.isFinite(lightObj.decay)
          ? lightObj.decay
          : null;
    const c = lightObj.color;
    base = {
      intensity:
        typeof fallbackIntensity === 'number' && Number.isFinite(fallbackIntensity)
          ? fallbackIntensity
          : typeof lightObj.intensity === 'number' && Number.isFinite(lightObj.intensity)
            ? lightObj.intensity
            : 1,
      color: c && typeof c.r === 'number' ? [c.r, c.g, c.b] : [1, 1, 1],
      decay: rawDecay,
    };
    st.lightBaselines.set(lightObj, base);
  }
  return base;
}

// tslint:disable-next-line:no-any
function dirtyRendererShadows(viewer: any): void {
  const sm = viewer?.renderer?.shadowMap;
  if (sm && sm.needsUpdate !== undefined) sm.needsUpdate = true;
}

// tslint:disable-next-line:no-any
function restoreLightBaselines(viewer: any, st: LightingViewerState): void {
  for (const [lightObj, base] of st.lightBaselines) {
    const prevInt = lightObj.intensity;
    lightObj.intensity = base.intensity;
    lightObj.color?.setRGB?.(base.color[0], base.color[1], base.color[2]);
    if (base.decay !== null) {
      lightObj.decay = base.decay;
    }
    if (
      prevInt <= 0 &&
      base.intensity > 0 &&
      lightObj.castShadow &&
      lightObj.shadow &&
      (lightObj.shadow.map == null || lightObj.shadow.__tlStale)
    ) {
      lockLightShadow(lightObj, true);
      dirtyRendererShadows(viewer);
    }
  }
  for (const [lightObj, castShadow] of st.lightCastShadows) {
    lightObj.castShadow = castShadow;
    if (castShadow) {
      lockLightShadow(lightObj, true);
      dirtyRendererShadows(viewer);
    }
  }
  st.lightCastShadows.clear();
}

// tslint:disable-next-line:no-any
function readSceneSkyAndSolar(viewer: any, st: LightingViewerState): void {
  const g = viewer.gltf;
  const si = activeSceneIdx(g);
  const sxr = g?.scenes?.[si]?.extras?.xr;
  const axr = g?.asset?.extras?.xr;
  st.sceneSky = parseSkyFromXR(sxr) ?? parseSkyFromXR(axr);
  st.sceneSolar = parseSolarFromXR(sxr) ?? parseSolarFromXR(axr);
  st.sceneFog = parseFogFromXR(sxr) ?? parseFogFromXR(axr);
  clearProbeCache(viewer, st);
  st.probes = parseReflectionProbesFromGltf(g);
  st.probeEpoch++;
  st.probeDirty = st.probes.length > 0;
}

function resolveExplicitFog(raw: unknown): FogOverride | null | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string' && !raw.trim()) return undefined;
  return parseMoodFogOverride(raw, true);
}

// tslint:disable-next-line:no-any
function syncFogCameraFar(viewer: any, eff: FogOptions | null): void {
  if (!viewer.camera) return;
  const baseFar = Math.max(1000, (viewer.bounds?.radius ?? 1) * 100);
  const targetFar =
    eff?.type === 'linear' && eff.far ? Math.max(baseFar, eff.far * 1.25) : baseFar;
  if (viewer.camera.far !== targetFar) {
    viewer.camera.far = targetFar;
    viewer.camera.updateProjectionMatrix?.();
  }
}

// tslint:disable-next-line:no-any
function applyFogState(viewer: any, st: LightingViewerState, T?: Record<string, any> | null): void {
  if (T) st.lastThree = T;
  const three = T ?? st.lastThree;
  const baseFog = mergeMoodFog(st.sceneFog, st.explicitFog);
  const eff = st.preset ? mergeMoodFog(baseFog, st.preset.fog) : baseFog;
  st.activeFog = eff;
  if (!viewer.scene) return;
  if (!eff) {
    viewer.scene.fog = null;
  } else {
    const cur = viewer.scene.fog;
    const isExp = eff.type === 'exp2';
    if (cur && (isExp ? cur.isFogExp2 : cur.isFog && !cur.isFogExp2)) {
      cur.color?.set?.(eff.color);
      if (isExp) {
        cur.density = eff.density ?? 0.01;
      } else {
        cur.near = eff.near ?? 10;
        cur.far = eff.far ?? 100;
      }
    } else if (three) {
      viewer.scene.fog = isExp
        ? new three.FogExp2(eff.color, eff.density ?? 0.01)
        : new three.Fog(eff.color, eff.near ?? 10, eff.far ?? 100);
    }
  }
  syncFogCameraFar(viewer, eff);
}

function numOpt(a: unknown, b?: unknown, fb?: number): number | undefined {
  for (const v of [a, b]) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() && Number.isFinite(+v)) return +v;
  }
  return fb;
}

function resolveSolarOptions(st: LightingViewerState, sc?: HostSkyConfig): SolarOptions | null {
  const b = st.sceneSolar;
  const latitude = numOpt(sc?.solarLatitude, sc?.solarLat, b?.latitude);
  if (latitude === undefined) return null;
  return {
    latitude,
    longitude: numOpt(sc?.solarLongitude, sc?.solarLon, b?.longitude),
    date: sc?.solarDate !== undefined && sc.solarDate !== null && sc.solarDate !== '' ? sc.solarDate : b?.date,
    timeOfDay: b?.timeOfDay,
    ...(b?.timeOfDayEvent ? {timeOfDayEvent: b.timeOfDayEvent} : {}),
    tzOffsetHours: numOpt(sc?.solarTz, sc?.solarTzOffset, b?.tzOffsetHours),
    northYawDeg: numOpt(sc?.northYaw, undefined, b?.northYawDeg),
  };
}

// tslint:disable-next-line:no-any
function resolveRecBinding(rec: any, moodName: string | null, T?: Record<string, any> | null): any {
  if (typeof T?.resolveActiveLightMapBinding === 'function') {
    return T.resolveActiveLightMapBinding(rec, moodName);
  }
  const key = typeof moodName === 'string' ? moodName.trim() : '';
  const low = key.toLowerCase();
  if (key && low !== 'off' && low !== 'none' && low !== 'false' && rec.moods) {
    const ks = Object.keys(rec.moods).sort();
    const hit = Object.prototype.hasOwnProperty.call(rec.moods, key)
      ? key
      : ks.find((k) => k.toLowerCase() === low);
    if (hit) return rec.moods[hit];
  }
  return rec.base;
}

// tslint:disable-next-line:no-any
function lightMapRecGetter(three: any): ((m: any) => any) | null {
  return typeof three?.getLightMapMoodRecord === 'function'
    ? three.getLightMapMoodRecord
    : (getSharedRegistry().lightmapShadows?.get ?? null);
}

// tslint:disable-next-line:no-any
function lightMapElectricSetter(three: any): ((m: any, b: any, i: number) => void) | null {
  return typeof three?.setElectricLightMapIntensity === 'function'
    ? three.setElectricLightMapIntensity
    : (getSharedRegistry().lightmapShadows?.setElectric ?? null);
}

// tslint:disable-next-line:no-any
function lightMapElectricGetter(three: any): ((m: any) => any) | null {
  return typeof three?.getElectricLightMapState === 'function'
    ? three.getElectricLightMapState
    : (getSharedRegistry().lightmapShadows?.getElectric ?? null);
}

// tslint:disable-next-line:no-any
function applyLightmapModulation(viewer: any, st: LightingViewerState, T?: Record<string, any> | null): void {
  const p = st.lastLmParams;
  if (!p) return;
  const three = T ?? st.lastThree;
  const getRec = lightMapRecGetter(three);
  const setElec = lightMapElectricSetter(three);
  const getElec = lightMapElectricGetter(three);
  const ctx = viewer.getLightingBridge();
  const seen = new Set<unknown>();
  for (const mesh of ctx.mo?.() || []) {
    const raw = mesh?.material;
    const mats = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const mat of mats) {
      if (!mat || seen.has(mat)) continue;
      seen.add(mat);
      const rec = getRec ? getRec(mat) : undefined;
      if (!rec && !mat.lightMap) continue;
      const elBinding = rec?.electric?.map ? rec.electric : null;
      const elDirect = Boolean(
        elBinding &&
          !rec.base?.map &&
          (!mat.lightMap || (mat.lightMap === elBinding.map && getElec?.(mat)?.direct)),
      );
      if (rec) st.lmTouched.add(mat);
      if (!elDirect) {
        const role =
          rec?.role ??
          parseLightMapRole(mat.userData?.xr?.lightMapRole ?? mat.userData?.xr?.light_map_role);
        let baseInt: number;
        if (rec) {
          let binding = resolveRecBinding(rec, p.moodName, three);
          if (binding && mat.lightMap && binding.map && binding.map !== mat.lightMap) {
            if (rec.base?.map === mat.lightMap) {
              binding = rec.base;
            } else if (rec.moods) {
              // tslint:disable-next-line:no-any
              const match = Object.values(rec.moods).find((b: any) => b?.map === mat.lightMap);
              if (match) binding = match;
            }
          }
          baseInt =
            typeof binding?.intensity === 'number' && Number.isFinite(binding.intensity)
              ? binding.intensity
              : 1;
        } else {
          const snap = st.lmBaselines.get(mat);
          if (snap !== undefined) {
            baseInt = snap;
          } else {
            baseInt =
              typeof mat.lightMapIntensity === 'number' && Number.isFinite(mat.lightMapIntensity)
                ? Math.max(0, mat.lightMapIntensity)
                : 1;
            st.lmBaselines.set(mat, baseInt);
          }
        }
        mat.lightMapIntensity = computeEffectiveLightmapIntensity(
          baseInt,
          role,
          p.skyAmbientFactor,
          p.autoLampFactor,
          p.lampsMode,
          p.moodScale,
        );
      }
      if (elBinding && setElec) {
        const elBase =
          typeof elBinding.intensity === 'number' && Number.isFinite(elBinding.intensity)
            ? elBinding.intensity
            : 1;
        setElec(
          mat,
          elBinding,
          computeEffectiveLightmapIntensity(
            elBase,
            'electric',
            p.skyAmbientFactor,
            p.autoLampFactor,
            p.lampsMode,
            p.moodScale,
          ),
        );
      }
    }
  }
}

// tslint:disable-next-line:no-any
function restoreLightmapBaselines(st: LightingViewerState, T?: Record<string, any> | null): void {
  const three = T ?? st.lastThree;
  const getRec = lightMapRecGetter(three);
  const setElec = lightMapElectricSetter(three);
  const getElec = lightMapElectricGetter(three);
  for (const mat of st.lmTouched) {
    const rec = getRec ? getRec(mat) : undefined;
    const elDirect = Boolean(getElec?.(mat)?.direct);
    if (rec && !elDirect) {
      let active = rec.base?.map && mat.lightMap === rec.base.map ? rec.base : null;
      if (!active && mat.lightMap && rec.moods) {
        // tslint:disable-next-line:no-any
        active = Object.values(rec.moods).find((b: any) => b?.map === mat.lightMap) ?? null;
      }
      if (!active && rec.base?.map) active = rec.base;
      if (active && typeof active.intensity === 'number') {
        mat.lightMapIntensity = active.intensity;
      }
    }
    if (rec?.electric?.map && setElec) {
      setElec(mat, rec.electric, rec.electric.intensity);
    }
  }
  st.lmTouched.clear();
  for (const [mat, baseInt] of st.lmBaselines) {
    mat.lightMapIntensity = baseInt;
  }
  st.lmBaselines.clear();
  st.lastLmParams = null;
}

// tslint:disable-next-line:no-any
function readControlsMode(viewer: any, sc?: HostSkyConfig): DaylightControlsMode | null {
  if (sc && sc.daylightControls !== undefined) {
    return parseDaylightControlsMode(sc.daylightControls);
  }
  const el = viewer?.container;
  if (el && typeof el.getAttribute === 'function') {
    if (typeof el.hasAttribute === 'function' && !el.hasAttribute('daylight-controls')) {
      return null;
    }
    return parseDaylightControlsMode(el.getAttribute('daylight-controls'));
  }
  return null;
}

// tslint:disable-next-line:no-any
function syncDaylightControlsUi(viewer: any, st: LightingViewerState): void {
  if (st.syncingFromControls) return;
  const ctx = viewer.getLightingBridge();
  if (ctx.d?.()) {
    st.scrubbing = false;
    st.controls?.dispose();
    st.controls = null;
    return;
  }
  const sc = ctx.sc?.() as HostSkyConfig | undefined;
  const mode = readControlsMode(viewer, sc);
  if (!mode) {
    if (st.controls) {
      st.controls.dispose();
      st.controls = null;
      if (st.scrubbing) {
        lightingRuntimeHostImpl.setScrubbing?.(viewer, false, st.lastThree ?? undefined);
      }
    }
    return;
  }
  const hostEl = viewer?.container;
  const mount = hostEl?.uiRoot ?? hostEl;
  if (st.controls && st.controls.mount !== mount) {
    st.controls.dispose();
    st.controls = null;
    if (st.scrubbing) {
      lightingRuntimeHostImpl.setScrubbing?.(viewer, false, st.lastThree ?? undefined);
    }
  }
  if (!st.controls) {
    const reflectAttr = (name: string, val: string) => {
      if (hostEl && typeof hostEl.setAttribute === 'function') {
        if (typeof hostEl.getAttribute !== 'function' || hostEl.getAttribute(name) !== val) {
          st.syncingFromControls = true;
          try {
            hostEl.setAttribute(name, val);
          } finally {
            st.syncingFromControls = false;
          }
        }
      }
    };
    const applyTimeValue = (val: string | number) => {
      if (typeof viewer.setTimeOfDay === 'function') {
        viewer.setTimeOfDay(val);
      } else {
        lightingRuntimeHostImpl.setTimeOfDay(viewer, val, st.lastThree ?? {});
        if (st.lastThree) lightingRuntimeHostImpl.applyDaylight(viewer, st.lastThree);
        viewer.requestRender?.();
      }
    };
    st.controls = createDaylightControls(
      mount,
      {
        onScrubStart() {
          st.scrubbing = true;
        },
        onTimeInput(hour: number) {
          st.scrubbing = true;
          const val = Number(hour.toFixed(2));
          applyTimeValue(val);
          reflectAttr('time-of-day', val.toFixed(2));
        },
        onScrubEnd(hour: number | null) {
          if (hour !== null && Number.isFinite(hour)) {
            const val = Number(hour.toFixed(2));
            if (st.lastState === null || Math.abs(st.lastState.hour - val) > 1e-3) {
              applyTimeValue(val);
            }
            reflectAttr('time-of-day', val.toFixed(2));
          }
          lightingRuntimeHostImpl.setScrubbing?.(viewer, false, st.lastThree ?? undefined);
        },
        onDateChange(isoDate: string) {
          const curSc = ctx.sc?.() as HostSkyConfig | undefined;
          const curSolar = resolveSolarOptions(st, curSc);
          const patch: Record<string, unknown> = curSolar
            ? {solarDate: isoDate}
            : {solarLatitude: 37.7749, solarDate: isoDate};
          if (typeof viewer.setSkyConfig === 'function') {
            viewer.setSkyConfig(patch);
          } else if (curSc) {
            Object.assign(curSc, patch);
            if (st.lastThree) lightingRuntimeHostImpl.applyDaylight(viewer, st.lastThree);
            viewer.requestRender?.();
          }
          reflectAttr('solar-date', isoDate);
          if (!curSolar) reflectAttr('solar-latitude', '37.7749');
        },
        onEventSelect(eventKey: string) {
          st.scrubbing = false;
          applyTimeValue(eventKey);
          reflectAttr('time-of-day', eventKey);
          lightingRuntimeHostImpl.flushIbl?.(viewer, st.lastThree ?? undefined);
        },
      },
      mode,
    );
  }
  if (!st.controls) return;
  const solar = resolveSolarOptions(st, sc);
  const evName =
    st.activeEvent ??
    st.preset?.timeOfDayEvent ??
    (ctx.td() === null ? (st.sceneSolar?.timeOfDayEvent ?? null) : null);
  const curState =
    st.lastState ??
    evaluateDaylightState(
      ctx.td() ?? (evName ? resolveSolarEventTime(evName, solar) : null) ?? solar?.timeOfDay ?? 12,
      ctx.sa(),
      st.preset,
      solar,
    );
  st.controls.sync({mode, state: curState, solar, activeEvent: evName});
}

// tslint:disable-next-line:no-any
function createEquirectSkyTexture(buf: Uint8Array, T: Record<string, any>): any {
  const tex = new T.DataTexture(
    buf,
    SKY_TEX_W,
    SKY_TEX_H,
    T.RGBAFormat ?? 1023,
    T.UnsignedByteType ?? 1009,
  );
  tex.mapping = T.EquirectangularReflectionMapping ?? 303;
  tex.colorSpace = T.SRGBColorSpace ?? 'srgb';
  tex.magFilter = T.LinearFilter ?? 1006;
  tex.minFilter = T.LinearFilter ?? 1006;
  tex.wrapS = T.RepeatWrapping ?? 1000;
  tex.wrapT = T.ClampToEdgeWrapping ?? 1001;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function supportsWebGL2Pbo(
  gl: WebGLRenderingContext | WebGL2RenderingContext | null | undefined,
): gl is WebGL2RenderingContext {
  if (!gl) return false;
  const g = gl as WebGL2RenderingContext;
  return (
    typeof g.PIXEL_PACK_BUFFER === 'number' &&
    typeof g.STREAM_READ === 'number' &&
    typeof g.SYNC_GPU_COMMANDS_COMPLETE === 'number' &&
    typeof g.fenceSync === 'function' &&
    typeof g.clientWaitSync === 'function' &&
    typeof g.deleteSync === 'function' &&
    typeof g.getBufferSubData === 'function' &&
    typeof g.createBuffer === 'function' &&
    typeof g.bindBuffer === 'function' &&
    typeof g.bufferData === 'function'
  );
}

// tslint:disable-next-line:no-any
function disposeMeterPbos(viewer: any, st: LightingViewerState): void {
  const gl = viewer.gl as WebGL2RenderingContext | null;
  if (!gl) {
    st.pbos = null;
    st.fences = [null, null];
    return;
  }
  for (let i = 0; i < 2; i++) {
    const fence = st.fences[i];
    if (fence && typeof gl.deleteSync === 'function') {
      try {
        gl.deleteSync(fence);
      } catch {
        // Ignore if context is lost.
      }
    }
    st.fences[i] = null;
  }
  if (st.pbos && typeof gl.deleteBuffer === 'function') {
    for (const buf of st.pbos) {
      try {
        gl.deleteBuffer(buf);
      } catch {
        // Ignore if context is lost.
      }
    }
  }
  st.pbos = null;
}

function invalidateMeter(st: LightingViewerState): void {
  st.meterRev++;
  st.hasMetered = false;
  st.lastMeterMs = -Infinity;
}

function hasPendingPbo(st: LightingViewerState): boolean {
  return Boolean(st.fences[0] || st.fences[1]);
}

// tslint:disable-next-line:no-any
function isViewerAnimActive(viewer: any): boolean {
  return Boolean(
    viewer?.playingAnimation ||
      viewer?.hasRunningClampedAnim?.() ||
      (typeof viewer?.isAnimationPaused === 'function' &&
        !viewer.isAnimationPaused()),
  );
}

function drainMeterPbo(
  gl: WebGL2RenderingContext,
  st: LightingViewerState,
  drainAll: boolean,
): void {
  if (!st.pbos) return;
  const slots = drainAll ? [st.pboIdx ^ 1, st.pboIdx] : [st.pboIdx ^ 1];
  for (const slot of slots) {
    const fence = st.fences[slot];
    if (!fence) continue;
    const status = gl.clientWaitSync(fence, 0, 0);
    if (
      status === gl.ALREADY_SIGNALED ||
      status === gl.CONDITION_SATISFIED
    ) {
      gl.deleteSync(fence);
      st.fences[slot] = null;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, st.pbos[slot]);
      try {
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, st.mp);
      } finally {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      }
      st.ae.updateFromRgba(st.mp, false);
    } else if (typeof gl.WAIT_FAILED === 'number' && status === gl.WAIT_FAILED) {
      gl.deleteSync(fence);
      st.fences[slot] = null;
    }
  }
}

// tslint:disable-next-line:no-any
function computeMeterSignature(viewer: any, st: LightingViewerState): string {
  const cam = viewer?.camera;
  const els: ArrayLike<number> | undefined = cam?.matrixWorld?.elements;
  let camSig = '';
  if (els && els.length >= 16) {
    // Quantize gently so sub-ulp jitter never defeats settled idle skipping.
    const parts: string[] = [];
    for (let i = 0; i < 16; i++) parts.push(Math.round((els[i] ?? 0) * 1e4).toString(36));
    camSig = parts.join(',');
  } else if (cam?.position) {
    const p = cam.position;
    const q = cam.quaternion;
    camSig = `${Math.round((p.x ?? 0) * 1e4)},${Math.round((p.y ?? 0) * 1e4)},${Math.round((p.z ?? 0) * 1e4)},${Math.round((q?.x ?? 0) * 1e4)},${Math.round((q?.y ?? 0) * 1e4)},${Math.round((q?.z ?? 0) * 1e4)},${Math.round((q?.w ?? 1) * 1e4)}`;
  }
  const shadowRev = viewer?.getLightingBridge?.()?.si?.() ?? 0;
  const env = viewer?.scene?.environment;
  const envId = env ? (env.id ?? env.uuid ?? 1) : 0;
  const envInt = viewer?.scene?.environmentIntensity ?? 1;
  return `${camSig}|${shadowRev}|${st.meterRev}|${envId}|${Math.round(Number(envInt) * 1e4)}`;
}

// tslint:disable-next-line:no-any
function sampleAdaptiveExposure(viewer: any, st: LightingViewerState, T: Record<string, any>): void {
  if (viewer.getLightingBridge().d() || !st.ae.enabled) return;
  const renderer = viewer.renderer;
  const hasSyncRead = typeof renderer?.readRenderTargetPixels === 'function';
  const hasAsyncRead = typeof renderer?.readRenderTargetPixelsAsync === 'function';
  if (
    !renderer ||
    typeof renderer.setRenderTarget !== 'function' ||
    (!hasSyncRead && !hasAsyncRead)
  ) {
    return;
  }
  if (!hasSyncRead && hasAsyncRead && st.meterAsyncInFlight) {
    return;
  }
  const prevTarget = renderer.getRenderTarget();
  const prevToneMapping = renderer.toneMapping;
  const prevExposure = renderer.toneMappingExposure;
  const gl = viewer.gl;
  const usePbo = hasSyncRead && supportsWebGL2Pbo(gl);
  let restoreShadows: (() => void) | null = null;
  try {
    if (!st.mt) {
      st.mt = new T.WebGLRenderTarget(16, 16, {
        depthBuffer: true,
        stencilBuffer: false,
      });
    }

    if (usePbo) {
      if (!st.pbos) {
        const b0 = gl.createBuffer();
        const b1 = gl.createBuffer();
        if (b0 && b1) {
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b0);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, st.mp.byteLength, gl.STREAM_READ);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b1);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, st.mp.byteLength, gl.STREAM_READ);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          st.pbos = [b0, b1];
        } else {
          if (b0) gl.deleteBuffer(b0);
          if (b1) gl.deleteBuffer(b1);
        }
      }

      drainMeterPbo(gl, st, false);
    }

    renderer.toneMapping = T.NoToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.setRenderTarget(st.mt);
    restoreShadows = suspendShadowUpdates(viewer.scene, renderer);
    renderer.render(viewer.scene, viewer.camera);
    restoreShadows();
    restoreShadows = null;

    if (usePbo && st.pbos) {
      const writeSlot = st.pboIdx;
      if (!st.fences[writeSlot]) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, st.pbos[writeSlot]);
        gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        st.fences[writeSlot] = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        st.pboIdx = writeSlot ^ 1;
      }
    } else if (hasSyncRead) {
      renderer.readRenderTargetPixels(st.mt, 0, 0, 16, 16, st.mp);
      st.ae.updateFromRgba(st.mp, false);
    } else if (hasAsyncRead) {
      st.meterAsyncInFlight = true;
      const target = st.mt;
      void Promise.resolve(renderer.readRenderTargetPixelsAsync(target, 0, 0, 16, 16))
        .then((pixels: ArrayBufferView | null | undefined) => {
          st.meterAsyncInFlight = false;
          if (viewer.getLightingBridge?.().d?.() || !st.ae.enabled || !pixels) return;
          if (pixels instanceof Float32Array) {
            st.ae.updateFromRgba(pixels, true);
          } else if (pixels instanceof Uint8Array) {
            st.ae.updateFromRgba(pixels, false);
          } else if (pixels instanceof Uint8ClampedArray) {
            st.ae.updateFromRgba(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), false);
          } else {
            return;
          }
          viewer.requestRender?.();
        })
        .catch(() => {
          st.meterAsyncInFlight = false;
        });
    }
  } catch {
    // Headless / minimal WebGL mock contexts safely skip GPU readback.
  } finally {
    if (restoreShadows) restoreShadows();
    if (usePbo) {
      try {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      } catch {
        // Ignore if context is lost.
      }
    }
    try {
      renderer.setRenderTarget(prevTarget);
    } catch {
      // Ignore if context is lost.
    }
    renderer.toneMapping = prevToneMapping;
    renderer.toneMappingExposure = prevExposure;
  }
}

// tslint:disable-next-line:no-any
function ensureDaylightRig(viewer: any, st: LightingViewerState, T: Record<string, any>): void {
  if (st.grp) return;
  const initShadowFilter = T.resolveShadowFilterConfig(viewer.shadowMaps ?? 'auto');
  const group = new T.Group();
  group.name = '__three_live_daylight__';
  group.visible = false;
  const hemi = new T.HemisphereLight(0x88b8ff, 0x444444, 0.9);
  const sun = new T.DirectionalLight(0xffffff, 2.5);
  sun.castShadow = Boolean(viewer.renderer?.shadowMap?.enabled);
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.015;
  sun.shadow.radius = initShadowFilter.radius;
  sun.shadow.blurSamples = initShadowFilter.blurSamples;
  lockLightShadow(sun, true);
  group.add(hemi, sun, sun.target);
  viewer.scene?.add?.(group);
  st.grp = group;
  st.hemi = hemi;
  st.sun = sun;
  st.bgCol = new T.Color();
  viewer.daylightGroup = group;
  viewer.daylightHemi = hemi;
  viewer.daylightSun = sun;
}

// tslint:disable-next-line:no-any
function makeSkyMat(map: any, T: Record<string, any>): any {
  return new T.MeshBasicMaterial({
    map,
    side: T.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    toneMapped: false,
  });
}

// tslint:disable-next-line:no-any
function ensureDaylightSkyDome(viewer: any, st: LightingViewerState, T: Record<string, any>): any {
  if (!st.skyTex) {
    st.skyBuf = new Uint8Array(SKY_TEX_W * SKY_TEX_H * 4);
    st.skyTex = createEquirectSkyTexture(st.skyBuf, T);
  }
  if (!st.skyMat) {
    // Renderer-agnostic MeshBasicMaterial + equirectangular DataTexture:
    // works identically on WebGL2 and WebGPU with zero GLSL/WGSL divergence.
    st.skyMat = makeSkyMat(st.skyTex, T);
    viewer.daylightSkyMat = st.skyMat;
  }
  if (!st.dome) {
    const geom = new T.SphereGeometry(50, 24, 16);
    const uv = geom.getAttribute?.('uv');
    if (uv && typeof uv.getX === 'function' && typeof uv.setX === 'function') {
      // Align SphereGeometry longitude with Three.js equirectUv(dir).
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
      uv.needsUpdate = true;
    }
    st.dome = new T.Mesh(geom, st.skyMat);
    st.dome.name = '__three_live_daylight_sky__';
    st.dome.renderOrder = -1000;
    st.dome.frustumCulled = false;
    viewer.daylightSkyDome = st.dome;
  }
  return st.skyMat;
}

function setDaylightSkyDomeVisible(st: LightingViewerState, visible: boolean): void {
  const dome = st.dome;
  if (!dome || !st.grp) return;
  if (visible) {
    if (dome.parent !== st.grp) st.grp.add(dome);
    dome.visible = true;
  } else {
    dome.visible = false;
    st.grp.remove(dome);
  }
}

// tslint:disable-next-line:no-any
function isDaylightActive(viewer: any, st: LightingViewerState, ctx: any): boolean {
  if (ctx.td() !== null) return true;
  const sc = ctx.sc?.() as HostSkyConfig | undefined;
  return Boolean(
    parseSkyMode(sc?.sky) ||
      st.sceneSky ||
      st.sceneSolar?.timeOfDay !== undefined ||
      st.sceneSolar?.timeOfDayEvent !== undefined,
  );
}

function nowTimestampMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

// tslint:disable-next-line:no-any
function isWebGpuViewer(viewer: any): boolean {
  return Boolean(viewer?.isWebGPURenderer || viewer?.renderer?.isWebGPURenderer);
}

// tslint:disable-next-line:no-any
function syncSunShadow(sun: any, active: boolean, dirty = active): void {
  if (active) {
    lockLightShadow(sun, dirty);
  } else if (sun?.shadow) {
    sun.shadow.autoUpdate = false;
    sun.shadow.needsUpdate = false;
  }
}

// tslint:disable-next-line:no-any
function clearSceneLightCaches(viewer: any, st: LightingViewerState): void {
  st.lightBaselines.clear();
  st.lightCastShadows.clear();
  st.lightMeta.clear();
  st.lmBaselines.clear();
  st.lmTouched.clear();
  st.lastLmParams = null;
  st.baselineBloomCaptured = false;
  st.baselineBloom = null;
  st.activeBloom = null;
  viewer.moodBloomOverride = undefined;
}

function clearPmremTimer(st: LightingViewerState): void {
  if (st.pmremTimer !== null) {
    clearTimeout(st.pmremTimer);
    st.pmremTimer = null;
  }
}

// tslint:disable-next-line:no-any
function clearPmremCache(viewer: any, st: LightingViewerState): void {
  clearPmremTimer(st);
  st.pmremPending = false;
  st.scrubbing = false;
  st.lastState = null;
  st.envTgt?.dispose?.();
  st.envTgt = null;
  st.envTgtPg = null;
  viewer.daylightEnvTarget = null;
  st.iblTex?.dispose?.();
  st.iblTex = null;
  st.iblBuf = null;
  st.lastSky = null;
  viewer.daylightSkyOptions = null;
}

// tslint:disable-next-line:no-any
function canReusePmremTarget(tgt: any, envSrcTex: any, pg: any, expectedPg: any): boolean {
  if (!tgt || expectedPg !== pg) return false;
  if (typeof tgt.width !== 'number') return true;
  const q = envSrcTex ? (envSrcTex.image?.width ?? SKY_TEX_W) >> 2 : 0;
  return tgt.width === (q > 255 ? 1 << (31 - Math.clz32(q)) : 256);
}

// tslint:disable-next-line:no-any
function applyDaylightRigIntensities(viewer: any, st: LightingViewerState, state: DaylightState, ctx: any): void {
  const hasCustomEnv = Boolean(ctx.ce() || ctx.he());
  const activeProbeTex = st.probeIdx >= 0 ? st.probeCache.get(st.probeIdx)?.tgt?.texture : null;
  const usingSkyPmrem = Boolean(
    !hasCustomEnv &&
      st.envTgt &&
      (viewer.scene?.environment === st.envTgt.texture ||
        (activeProbeTex && viewer.scene?.environment === activeProbeTex)),
  );
  const hasEnv = Boolean(viewer.scene?.environment);
  if (st.sun) {
    const sunActive = isDirectionalSunActive(state.sunIntensity);
    // Keep visibility & castShadow invariant across horizon crossings on both
    // WebGPU and WebGL2 so NUM_DIR_LIGHTS / NUM_DIR_LIGHT_SHADOWS (and
    // LightsNode cache keys) don't trigger synchronous PBR shader recompiles;
    // syncSunShadow() keeps autoUpdate/needsUpdate false when !sunActive.
    st.sun.visible = true;
    st.sun.intensity = sunActive ? state.sunIntensity * WEB_DAYLIGHT_SUN_SCALE : 0;
    st.sun.castShadow = Boolean(viewer.renderer?.shadowMap?.enabled);
  }
  if (st.hemi) {
    st.hemi.intensity =
      state.hemisphereIntensity *
      (hasEnv ? WEB_DAYLIGHT_HEMI_WITH_PMREM_SCALE : WEB_DAYLIGHT_HEMI_NO_PMREM_SCALE);
  }
  if (viewer.scene) {
    viewer.scene.environmentIntensity = usingSkyPmrem
      ? state.ambientIntensity * WEB_DAYLIGHT_PMREM_ENV_SCALE
      : state.ambientIntensity;
  }
}

// tslint:disable-next-line:no-any
function runDaylightPmremBake(viewer: any, st: LightingViewerState, T: Record<string, any>): void {
  clearPmremTimer(st);
  st.pmremPending = false;
  const c = viewer.getLightingBridge();
  const pg = c.pg();
  if (c.d() || !isDaylightActive(viewer, st, c) || c.ce() || c.he() || !pg || !st.dome || !st.skyMat) {
    return;
  }
  // tslint:disable-next-line:no-any
  let tempIblMat: any = null;
  try {
    const last = st.lastSky;
    const useNeutralIbl = Boolean(
      last && ((last.iblNeutrality ?? 0) > 0 || (last.iblGroundLift ?? 0) > 0),
    );
    let envSrcTex = st.skyTex;
    if (useNeutralIbl && last) {
      if (!st.iblBuf) st.iblBuf = new Uint8Array(SKY_TEX_W * SKY_TEX_H * 4);
      renderEquirectangularSkyRGBA({...last, out: st.iblBuf});
      if (!st.iblTex) {
        st.iblTex = createEquirectSkyTexture(st.iblBuf, T);
      } else {
        st.iblTex.needsUpdate = true;
      }
      envSrcTex = st.iblTex;
    }
    const useEquirect = Boolean(envSrcTex && typeof pg.fromEquirectangular === 'function');
    const reuseTgt = canReusePmremTarget(st.envTgt, useEquirect ? envSrcTex : null, pg, st.envTgtPg)
      ? st.envTgt
      : null;
    let nextEnv;
    if (useEquirect) {
      nextEnv = reuseTgt
        ? pg.fromEquirectangular(envSrcTex, reuseTgt)
        : pg.fromEquirectangular(envSrcTex);
    } else {
      const skyScene = new T.Scene();
      let mat = st.skyMat;
      if (useNeutralIbl && st.iblTex) {
        tempIblMat = makeSkyMat(st.iblTex, T);
        mat = tempIblMat;
      }
      skyScene.add(new T.Mesh(st.dome.geometry, mat));
      nextEnv = reuseTgt
        ? pg.fromScene(skyScene, 0.04, 0.1, 100, {renderTarget: reuseTgt})
        : pg.fromScene(skyScene, 0.04);
    }
    st.pmremLastBakeMs = nowTimestampMs();
    const prevEnv = st.envTgt;
    st.envTgt = nextEnv;
    st.envTgtPg = pg;
    viewer.daylightEnvTarget = nextEnv;
    st.probeGlobalEnv = nextEnv.texture;
    if (st.probes.length) {
      st.probeEpoch++;
      st.probeDirty = true;
    }
    if (st.probeIdx < 0 || (prevEnv && viewer.scene.environment === prevEnv.texture)) {
      viewer.scene.environment = nextEnv.texture;
      viewer.environmentTexture = nextEnv.texture;
    }
    if (st.lastState) {
      applyDaylightRigIntensities(viewer, st, st.lastState, c);
    }
    invalidateMeter(st);
    const appliedProbe =
      st.probeIdx >= 0 && !isCamMoving(viewer) && stepReflectionProbes(viewer, st, T, true);
    if (prevEnv && viewer.scene.environment === prevEnv.texture) {
      viewer.scene.environment = nextEnv.texture;
      viewer.environmentTexture = nextEnv.texture;
      st.probeIdx = -1;
    }
    if (!appliedProbe) {
      c.applyEnv(c.ed?.() ?? null, c.es());
      c.invMirrors();
    }
    if (prevEnv && prevEnv !== nextEnv) prevEnv.dispose();
    viewer.requestRender();
  } catch {
    // Headless/mock WebGL contexts may not support PMREMGenerator.
  } finally {
    tempIblMat?.dispose?.();
  }
}

const MAX_CACHED_PROBE_TARGETS = 12;

// tslint:disable-next-line:no-any
const isCamMoving = (v: any): boolean => !v?.inCapture && Boolean(v?.getLightingBridge?.()?.cm?.());
// tslint:disable-next-line:no-any
const isMeterPaused = (v: any, st: LightingViewerState, m = isCamMoving(v)): boolean =>
  Boolean(v?.getAdaptiveQualityState?.()?.pauseExposureMeter) || (st.hasMetered && m);

function clrPrTmr(st: LightingViewerState): void {
  if (st.prTmr !== null) {
    clearTimeout(st.prTmr);
    st.prTmr = null;
  }
}

// tslint:disable-next-line:no-any
function clearProbeCache(viewer: any, st: LightingViewerState, restore = true): void {
  clrPrTmr(st);
  st.prDef = false;
  const active = st.probeIdx >= 0 ? st.probeCache.get(st.probeIdx) : undefined;
  if (restore && active && viewer?.scene && viewer.scene.environment === active.tgt?.texture) {
    const fb = st.envTgt?.texture ?? st.probeGlobalEnv ?? viewer.getActiveDefaultEnvTexture?.() ?? null;
    viewer.scene.environment = fb;
    viewer.environmentTexture = fb;
    const c = viewer.getLightingBridge?.();
    if (c && !c.d()) c.applyEnv(c.ed?.() ?? null, c.es());
  }
  for (const entry of st.probeCache.values()) {
    try {
      entry.tgt?.dispose?.();
    } catch {
      // Ignore disposal errors on lost contexts.
    }
  }
  st.probeCache.clear();
  st.probeIdx = -1;
}

// tslint:disable-next-line:no-any
function stepReflectionProbes(viewer: any, st: LightingViewerState, T?: Record<string, any> | null, skipRequestRender = false): boolean {
  if (!st.probes.length || st.probeBaking || st.scrubbing || st.pmremPending) return false;
  const c = viewer.getLightingBridge();
  if (c.d()) return false;
  if (c.ce() || c.he()) {
    if (st.probeIdx >= 0) {
      st.probeIdx = -1;
      st.probeDirty = true;
    }
    return false;
  }
  const pg = c.pg();
  const cp = viewer.camera?.position;
  if (!pg || typeof pg.fromScene !== 'function' || !viewer.scene || !cp) return false;
  const three = T ?? st.lastThree;
  if (!three?.Vector3) return false;
  const dielec = c.ed?.() ?? null;
  const activeEntry = st.probeIdx >= 0 ? st.probeCache.get(st.probeIdx) : undefined;
  const curEnv = viewer.scene.environment;
  if (st.probeIdx >= 0 && activeEntry && curEnv !== activeEntry.tgt?.texture) {
    st.probeIdx = -1;
    st.probeDirty = true;
  }
  if (st.envTgt?.texture) {
    st.probeGlobalEnv = st.envTgt.texture;
  } else if (curEnv && (!activeEntry || curEnv !== activeEntry.tgt?.texture)) {
    st.probeGlobalEnv = curEnv;
  }
  const globalEnv = st.envTgt?.texture ?? st.probeGlobalEnv ?? viewer.getActiveDefaultEnvTexture?.() ?? null;
  const nextIdx = resolveActiveReflectionProbe(st.probes, [cp.x, cp.y, cp.z]);
  if (nextIdx === st.probeIdx && !st.probeDirty) return false;
  if (nextIdx < 0) {
    const wasActive = st.probeIdx >= 0;
    st.probeIdx = -1;
    st.probeDirty = false;
    clrPrTmr(st);
    st.prDef = false;
    if (wasActive) {
      viewer.scene.environment = globalEnv;
      viewer.environmentTexture = globalEnv;
      c.applyEnv(dielec, c.es());
      c.invMirrors();
      if (!skipRequestRender) viewer.requestRender?.();
      return true;
    }
    return false;
  }
  const probe = st.probes[nextIdx];
  let cached = st.probeCache.get(nextIdx);
  if (cached) {
    // Refresh LRU order.
    st.probeCache.delete(nextIdx);
    st.probeCache.set(nextIdx, cached);
  }
  if (!cached || (probe.update !== 'once' && cached.epoch !== st.probeEpoch)) {
    st.probeBaking = true;
    const renderer = viewer.renderer;
    const prevTarget = typeof renderer?.getRenderTarget === 'function' ? renderer.getRenderTarget() : undefined;
    const prevAutoClear = renderer?.autoClear;
    const prevAutoClearColor = renderer?.autoClearColor;
    const prevAutoClearDepth = renderer?.autoClearDepth;
    const prevAutoClearStencil = renderer?.autoClearStencil;
    const prevXrEnabled = renderer?.xr?.enabled;
    const prevBg = viewer.scene.background;
    const dome = st.dome;
    const prevDomeX = dome?.position?.x;
    const prevDomeY = dome?.position?.y;
    const prevDomeZ = dome?.position?.z;
    let restoreShadows: (() => void) | null = null;
    try {
      viewer.scene.environment = globalEnv;
      viewer.environmentTexture = globalEnv;
      c.applyEnv(dielec, c.es());
      const pos = new three.Vector3(probe.position[0], probe.position[1], probe.position[2]);
      if (dome?.position) {
        dome.position.set(pos.x, pos.y, pos.z);
        dome.updateMatrixWorld?.(true);
      }
      viewer.localLightPool?.update?.({position: pos, matrixWorldAutoUpdate: false}, false);
      restoreShadows = renderer ? suspendShadowUpdates(viewer.scene, renderer, false) : null;
      const nextTgt = pg.fromScene(viewer.scene, 0.04, 0.08, 100, {
        size: probe.resolution,
        position: pos,
      });
      if (nextTgt?.texture) {
        if (cached && cached.tgt !== nextTgt) cached.tgt?.dispose?.();
        cached = {tgt: nextTgt, epoch: st.probeEpoch};
        st.probeCache.set(nextIdx, cached);
        while (st.probeCache.size > MAX_CACHED_PROBE_TARGETS) {
          const oldestKey = st.probeCache.keys().next().value as number | undefined;
          if (oldestKey === undefined || oldestKey === nextIdx) break;
          const old = st.probeCache.get(oldestKey);
          st.probeCache.delete(oldestKey);
          try { old?.tgt?.dispose?.(); } catch {}
        }
      }
    } catch {
      // Headless/mock or unsupported PMREM contexts stay cleanly on global IBL.
      st.probeIdx = -1;
      st.probeDirty = false;
      viewer.scene.environment = globalEnv;
      viewer.environmentTexture = globalEnv;
      c.applyEnv(dielec, c.es());
      return false;
    } finally {
      if (restoreShadows) restoreShadows();
      if (dome?.position && typeof prevDomeX === 'number') {
        dome.position.set(prevDomeX, prevDomeY, prevDomeZ);
        dome.updateMatrixWorld?.(true);
      }
      if (viewer.camera) {
        try { viewer.localLightPool?.update?.(viewer.camera, false); } catch {}
      }
      viewer.scene.background = prevBg;
      if (renderer) {
        if (prevTarget !== undefined && typeof renderer.setRenderTarget === 'function') {
          try { renderer.setRenderTarget(prevTarget); } catch {}
        }
        if (prevAutoClear !== undefined) renderer.autoClear = prevAutoClear;
        if (prevAutoClearColor !== undefined) renderer.autoClearColor = prevAutoClearColor;
        if (prevAutoClearDepth !== undefined) renderer.autoClearDepth = prevAutoClearDepth;
        if (prevAutoClearStencil !== undefined) renderer.autoClearStencil = prevAutoClearStencil;
        if (renderer.xr && prevXrEnabled !== undefined) renderer.xr.enabled = prevXrEnabled;
      }
      st.probeBaking = false;
    }
  }
  if (!cached?.tgt?.texture) {
    st.probeDirty = false;
    return false;
  }
  st.probeIdx = nextIdx;
  st.probeDirty = false;
  clrPrTmr(st);
  st.prDef = false;
  viewer.scene.environment = cached.tgt.texture;
  viewer.environmentTexture = cached.tgt.texture;
  c.applyEnv(dielec, c.es());
  c.invMirrors();
  if (!skipRequestRender) viewer.requestRender?.();
  return true;
}

// tslint:disable-next-line:no-any
function scheduleDaylightPmremBake(viewer: any, st: LightingViewerState, T: Record<string, any>): void {
  st.lastThree = T;
  const ctx = viewer.getLightingBridge();
  if (ctx.d() || ctx.ce() || ctx.he() || !ctx.pg()) return;
  if (!st.envTgt) {
    runDaylightPmremBake(viewer, st, T);
    return;
  }
  st.pmremPending = true;
  if (st.scrubbing) {
    const elapsed = nowTimestampMs() - st.pmremLastBakeMs;
    if (elapsed >= DAYLIGHT_PMREM_SCRUB_INTERVAL_MS) {
      runDaylightPmremBake(viewer, st, T);
    } else if (st.pmremTimer === null) {
      const wait = Math.max(
        1,
        Math.min(DAYLIGHT_PMREM_SCRUB_INTERVAL_MS, Math.ceil(DAYLIGHT_PMREM_SCRUB_INTERVAL_MS - elapsed)),
      );
      st.pmremTimer = setTimeout(() => runDaylightPmremBake(viewer, st, T), wait);
    }
    return;
  }
  clearPmremTimer(st);
  st.pmremTimer = setTimeout(() => runDaylightPmremBake(viewer, st, T), DAYLIGHT_PMREM_SCRUB_INTERVAL_MS);
}

function mergeLightMeta(
  sources: ReadonlyArray<unknown>,
): {role: string | null; moods: Record<string, MoodLightOverride> | null} {
  let role: string | null = null;
  let moods: Record<string, MoodLightOverride> | null = null;
  // Ordered lowest-precedence -> highest-precedence so more specific sources win.
  for (const xr of sources) {
    if (!xr || typeof xr !== 'object') continue;
    const r = parseLightRoleFromXR(xr);
    if (r) role = r;
    const m = parseLightMoodOverridesFromXR(xr);
    if (Object.keys(m).length > 0) {
      moods = moods ? {...moods, ...m} : m;
    }
  }
  return {role, moods};
}

// tslint:disable-next-line:no-any
function collectSceneLightTraits(viewer: any, root: any, st: LightingViewerState): void {
  if (!root) return;
  const ctx = viewer.getLightingBridge();
  const entries = ctx.sl() as Array<{
    // tslint:disable-next-line:no-any
    light: any;
    originalIntensity: number;
    originalDecay: number | null;
    trait: LightingTraitOptions | null;
  }>;
  const fixtures = ctx.sf() as Array<{
    // tslint:disable-next-line:no-any
    mesh: any;
    trait: LightingTraitOptions;
  }>;
  const origEmissives = ctx.oe() as Map<unknown, number>;
  fixtures.length = 0;

  const AMBIG = Symbol();
  const putUniq = <V>(m: Map<string, V | typeof AMBIG>, k: string, v: V) => {
    if (!m.has(k)) m.set(k, v);
    else if (m.get(k) !== v) m.set(k, AMBIG);
  };
  const gltfLightingByName = new Map<string, LightingTraitOptions | typeof AMBIG>();
  const gltfNodeXrByName = new Map<string, unknown>();
  const gltfKhrXrByName = new Map<string, unknown>();
  const gltfTraitByObj = new Map<unknown, LightingTraitOptions>();
  const gltfNodeXrByObj = new Map<unknown, unknown>();
  const gltfKhrXrByObj = new Map<unknown, unknown>();
  const gltfKhrDecayByObj = new Map<unknown, number>();
  const gltfKhrDecayByName = new Map<string, number | typeof AMBIG>();
  const rawNodes = Array.isArray(viewer.gltf?.nodes) ? viewer.gltf.nodes : [];
  const rawKhrLights = Array.isArray(viewer.gltf?.extensions?.KHR_lights_punctual?.lights)
    ? viewer.gltf.extensions.KHR_lights_punctual.lights
    : [];
  // tslint:disable-next-line:no-any
  const countNames = (items: any[]): Map<string, number> => {
    const out = new Map<string, number>();
    for (const item of items) {
      if (typeof item?.name === 'string' && item.name.length > 0) {
        out.set(item.name, (out.get(item.name) ?? 0) + 1);
      }
    }
    return out;
  };
  const nodeNameCount = countNames(rawNodes);
  const khrNameCount = countNames(rawKhrLights);
  const isUniqLightName = (name?: string): name is string =>
    typeof name === 'string' &&
    name.length > 0 &&
    (nodeNameCount.get(name) ?? 0) <= 1 &&
    (khrNameCount.get(name) ?? 0) <= 1;
  const getUniq = <V>(m: Map<string, V | typeof AMBIG>, name?: string): V | undefined => {
    if (!isUniqLightName(name)) return undefined;
    const v = m.get(name);
    return v === AMBIG ? undefined : v;
  };
  const readKhrDecay = (raw: unknown): number | undefined =>
    typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.min(4, raw) : undefined;
  // tslint:disable-next-line:no-any
  const nodeObjs: any[] = Array.isArray(ctx.no?.()) ? ctx.no() : [];
  const knownNodeObjs = new Set<unknown>();
  for (const o of nodeObjs) {
    if (o) knownNodeObjs.add(o);
  }
  const referencedKhr = new Set<number>();
  for (let ni = 0; ni < rawNodes.length; ni++) {
    const n = rawNodes[ni];
    const nXr = n?.extras?.xr;
    const lIdx = n?.extensions?.KHR_lights_punctual?.light;
    const kl = typeof lIdx === 'number' ? rawKhrLights[lIdx] : undefined;
    if (kl) referencedKhr.add(lIdx);
    const kXr = kl?.extras?.xr;
    const kDec = readKhrDecay(kl?.extras?.decay);
    const trait =
      parseRawLightingFromXR(kXr) ??
      parseRawLightingFromXR(nXr) ??
      parseRawLightingFromXR(n?.extensions?.ANDROID_xr_scenecore) ??
      parseRawLightingTrait(
        nXr?.lighting ?? n?.extensions?.ANDROID_xr_scenecore?.lighting,
      );
    for (const nm of n?.name === kl?.name ? [n?.name] : [n?.name, kl?.name]) {
      if (typeof nm === 'string' && nm.length > 0) {
        if (trait) putUniq(gltfLightingByName, nm, trait);
        if (nXr) putUniq(gltfNodeXrByName, nm, nXr);
        if (kXr) putUniq(gltfKhrXrByName, nm, kXr);
        if (kDec !== undefined) putUniq(gltfKhrDecayByName, nm, kDec);
      }
    }
    const nObj = nodeObjs[ni];
    if (nObj) {
      if (trait) gltfTraitByObj.set(nObj, trait);
      if (nXr) gltfNodeXrByObj.set(nObj, nXr);
      if (kXr) gltfKhrXrByObj.set(nObj, kXr);
      if (kDec !== undefined) gltfKhrDecayByObj.set(nObj, kDec);
    }
  }
  for (let li = 0; li < rawKhrLights.length; li++) {
    if (referencedKhr.has(li)) continue;
    const kl = rawKhrLights[li];
    if (typeof kl?.name === 'string' && kl.name.length > 0) {
      if (kl?.extras?.xr) putUniq(gltfKhrXrByName, kl.name, kl.extras.xr);
      const kDec = readKhrDecay(kl?.extras?.decay);
      if (kDec !== undefined) putUniq(gltfKhrDecayByName, kl.name, kDec);
    }
  }

  // tslint:disable-next-line:no-any
  const cacheMeshMaterials = (mesh: any) => {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if (!mat || origEmissives.has(mat)) continue;
      if (typeof mat.emissiveIntensity === 'number') {
        origEmissives.set(mat, mat.emissiveIntensity);
      }
    }
  };

  // tslint:disable-next-line:no-any
  const meshByName = new Map<string, any>();
  for (const m of ctx.mo()) {
    if (m.name) meshByName.set(m.name, m);
  }

  const entryByLight = new Map<unknown, (typeof entries)[number]>();
  for (const e of entries) entryByLight.set(e.light, e);

  // tslint:disable-next-line:no-any
  root.traverse((obj: any) => {
    if (obj.isLight) {
      const p = obj.parent;
      const boundByObj = knownNodeObjs.has(obj) || Boolean(p && knownNodeObjs.has(p));
      const byObj = <V>(m: Map<unknown, V>): V | undefined => m.get(obj) ?? (p ? m.get(p) : undefined);
      const byNm = <V>(m: Map<string, V | typeof AMBIG>, name?: string): V | undefined =>
        boundByObj ? undefined : getUniq(m, name);
      const directTrait =
        parseRawLightingFromXR(byObj(gltfKhrXrByObj)) ??
        parseRawLightingFromXR(obj.userData?.xr) ??
        parseRawLightingFromXR(p?.userData?.xr) ??
        byObj(gltfTraitByObj) ??
        parseRawLightingFromXR(byObj(gltfNodeXrByObj)) ??
        byNm(gltfLightingByName, obj.name) ??
        byNm(gltfLightingByName, p?.name) ??
        null;
      const khrDecay =
        byObj(gltfKhrDecayByObj) ??
        byNm(gltfKhrDecayByName, obj.name) ??
        byNm(gltfKhrDecayByName, p?.name) ??
        readKhrDecay(obj.userData?.decay);
      const existing = entryByLight.get(obj);
      if (existing) {
        existing.trait = directTrait;
        if (!st.lightBaselines.has(obj) && khrDecay !== undefined && existing.originalDecay !== null) {
          existing.originalDecay = khrDecay;
          obj.decay = khrDecay;
        }
        snapshotLightBaseline(st, obj, existing.originalIntensity, existing.originalDecay);
      } else {
        const rawDecay = obj.decay;
        const origDecay =
          typeof rawDecay === 'number' && Number.isFinite(rawDecay)
            ? (khrDecay ?? rawDecay)
            : null;
        if (!st.lightBaselines.has(obj) && origDecay !== null && khrDecay !== undefined) {
          obj.decay = origDecay;
        }
        entries.push({
          light: obj,
          originalIntensity: obj.intensity,
          originalDecay: origDecay,
          trait: directTrait,
        });
        snapshotLightBaseline(st, obj, obj.intensity, origDecay);
      }
      const meta = mergeLightMeta([
        byNm(gltfNodeXrByName, p?.name),
        p ? gltfNodeXrByObj.get(p) : undefined,
        p?.userData?.xr,
        byNm(gltfNodeXrByName, obj.name),
        gltfNodeXrByObj.get(obj),
        obj.userData?.xr,
        byNm(gltfKhrXrByName, p?.name),
        p ? gltfKhrXrByObj.get(p) : undefined,
        byNm(gltfKhrXrByName, obj.name),
        gltfKhrXrByObj.get(obj),
      ]);
      st.lightMeta.set(obj, meta);
      if (directTrait?.targetMesh) {
        const target = meshByName.get(directTrait.targetMesh);
        if (target) cacheMeshMaterials(target);
      }
      return;
    }
    if (obj.isMesh) {
      const meshByNameVal =
        !knownNodeObjs.has(obj) && obj.name ? gltfLightingByName.get(obj.name) : undefined;
      const meshTrait =
        parseRawLightingFromXR(obj.userData?.xr) ??
        gltfTraitByObj.get(obj) ??
        (meshByNameVal && meshByNameVal !== AMBIG ? meshByNameVal : null);
      if (meshTrait && meshTrait.role !== 'sun') {
        fixtures.push({mesh: obj, trait: meshTrait});
        cacheMeshMaterials(obj);
      }
    }
  });
}

function isOffValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' &&
      ['', 'off', 'none', 'false'].includes(value.trim().toLowerCase()))
  );
}

// tslint:disable-next-line:no-any
function applyPresetHour(preset: MoodPreset, solar: SolarOptions | null, ctx: any): void {
  const h =
    preset.timeOfDayEvent && solar
      ? (resolveSolarEventTime(preset.timeOfDayEvent, solar) ?? preset.timeOfDay)
      : preset.timeOfDay;
  if (h !== undefined && h !== null) {
    ctx.setTd(h);
  } else if (ctx.td() === null) {
    ctx.setTd(12);
  }
}

// tslint:disable-next-line:no-any
function resolvePendingMoodAndTime(viewer: any, st: LightingViewerState): void {
  const ctx = viewer.getLightingBridge();
  let rawMood = ctx.am() as string | number | MoodPresetInput | null;
  if (isOffValue(rawMood)) {
    if (rawMood !== null) ctx.setAm(null);
    st.preset = null;
    rawMood = null;
  }
  const solar = resolveSolarOptions(st, ctx.sc?.() as HostSkyConfig | undefined);
  const rawTr = ctx.tr();
  const trEvent = isSolarEventName(rawTr);
  const parsedRawTod = parseTimeOfDay(rawTr, solar);
  if (rawMood !== null) {
    const preset = parseMoodPreset(rawMood, st.moods);
    if (!preset) {
      st.preset = null;
      st.activeEvent = trEvent;
      ctx.setTd(parsedRawTod);
      ctx.setMoodExp(null);
    } else if (parsedRawTod !== null) {
      const {timeOfDay: _ignored, timeOfDayEvent: _ignoredEv, ...rest} = preset;
      st.preset = rest;
      st.activeEvent = trEvent;
      ctx.setTd(parsedRawTod);
    } else {
      st.preset = preset;
      st.activeEvent = preset.timeOfDayEvent ?? null;
      applyPresetHour(preset, solar, ctx);
    }
    return;
  }
  if (trEvent) {
    st.activeEvent = trEvent;
    if (parsedRawTod !== null) ctx.setTd(parsedRawTod);
  } else if (ctx.td() === null && parsedRawTod !== null) {
    st.activeEvent = null;
    ctx.setTd(parsedRawTod);
  }
}

const lightingRuntimeHostImpl: LightingRuntimeHost = {
  syncLateLoad(viewer, _T, deferApply = false) {
    const st = getState(viewer);
    invalidateMeter(st);
    const ctx = viewer.getLightingBridge();
    const cfg = ctx.ac() as AdaptiveExposureConfig | null;
    if (cfg) st.ae.configure(cfg);
    st.ae.setMode(parseExposureValue(ctx.em(), 1.0));
    ctx.setExp(st.ae.currentExposure);

    if (viewer.gltf) {
      st.moods = readSceneMoods(viewer);
      readSceneSkyAndSolar(viewer, st);
    }
    st.explicitFog = resolveExplicitFog((ctx.sc?.() as HostSkyConfig | undefined)?.fog);
    const root = ctx.gr();
    if (root) {
      collectSceneLightTraits(viewer, root, st);
    }
    resolvePendingMoodAndTime(viewer, st);
    applyFogState(viewer, st, _T);
    applyBloomState(viewer, st);
    if (!deferApply && (isDaylightActive(viewer, st, ctx) || st.ae.enabled)) {
      ctx.reapply();
    } else if (!deferApply && (st.activeFog || st.probes.length)) {
      viewer.requestRender?.();
    }
    syncDaylightControlsUi(viewer, st);
  },

  onLoadModel(viewer, root, _T) {
    const st = getState(viewer);
    st.lastThree = _T;
    invalidateMeter(st);
    clearSceneLightCaches(viewer, st);
    st.moods = readSceneMoods(viewer);
    readSceneSkyAndSolar(viewer, st);
    resolvePendingMoodAndTime(viewer, st);
    applyFogState(viewer, st, _T);
    applyBloomState(viewer, st);
    collectSceneLightTraits(viewer, root, st);
    syncDaylightControlsUi(viewer, st);
    if (st.probes.length) viewer.requestRender?.();
  },

  onClearScene(viewer) {
    const st = viewerStates.get(viewer);
    if (!st) return;
    invalidateMeter(st);
    clearPmremTimer(st);
    clearProbeCache(viewer, st);
    st.probes = [];
    st.probeGlobalEnv = null;
    st.probeDirty = false;
    st.pmremPending = st.scrubbing = false;
    st.moods = {};
    st.lastState = st.preset = st.sceneSky = st.sceneSolar = st.sceneFog = viewer.daylightSkyOptions = null;
    clearSceneLightCaches(viewer, st);
    if (st.explicitFog === undefined) {
      st.activeFog = null;
      if (viewer.scene) viewer.scene.fog = null;
      syncFogCameraFar(viewer, null);
    } else {
      applyFogState(viewer, st, st.lastThree);
    }
    syncDaylightControlsUi(viewer, st);
  },

  onDispose(viewer) {
    const st = viewerStates.get(viewer);
    if (!st) return;
    st.controls?.dispose();
    clearPmremCache(viewer, st);
    if (st.dome) {
      st.grp?.remove?.(st.dome);
      st.dome.geometry?.dispose?.();
    }
    st.skyMat?.dispose?.();
    st.skyTex?.dispose?.();
    st.sun?.shadow?.map?.dispose?.();
    if (st.grp) viewer.scene?.remove?.(st.grp);
    viewer.daylightSkyDome =
      viewer.daylightSkyMat =
      viewer.daylightGroup =
      viewer.daylightHemi =
      viewer.daylightSun =
        null;
    clearSceneLightCaches(viewer, st);
    st.mt?.dispose?.();
    disposeMeterPbos(viewer, st);
    clearProbeCache(viewer, st, false);
    st.probes = [];
    st.probeGlobalEnv = null;
    viewerStates.delete(viewer);
  },

  setExposure(viewer, exposure) {
    const st = getState(viewer);
    invalidateMeter(st);
    const ctx = viewer.getLightingBridge();
    ctx.setMoodExp(null);
    st.ae.setMode(parseExposureValue(exposure, 1.0));
    ctx.setExp(st.ae.currentExposure);
  },

  setAdaptiveExposureConfig(viewer, config) {
    const st = getState(viewer);
    invalidateMeter(st);
    st.ae.configure(config);
  },

  isAdaptiveExposureEnabled(viewer) {
    return Boolean(viewerStates.get(viewer)?.ae.enabled);
  },

  needsAdaptiveExposureFrame(viewer) {
    const st = viewerStates.get(viewer);
    if (!st || !st.ae.enabled) return false;
    return (
      !st.ae.settled ||
      hasPendingPbo(st) ||
      (!isMeterPaused(viewer, st) && (!st.hasMetered || computeMeterSignature(viewer, st) !== st.lastMeterSig))
    );
  },

  stepAdaptiveExposure(viewer, dt, T) {
    const st = viewerStates.get(viewer);
    if (!st) return;
    const moving = isCamMoving(viewer);
    if (st.probes.length) {
      if (viewer?.inCapture || (!moving && !st.prDef)) {
        stepReflectionProbes(viewer, st, T, true);
      } else if (moving) {
        st.prDef = true;
        clrPrTmr(st);
      } else {
        const cp = viewer.camera?.position;
        const envOk = st.probeIdx < 0 || viewer.scene?.environment === st.probeCache.get(st.probeIdx)?.tgt?.texture;
        if (envOk && !st.probeDirty && (cp ? resolveActiveReflectionProbe(st.probes, [cp.x, cp.y, cp.z]) : -1) === st.probeIdx) {
          st.prDef = false;
          clrPrTmr(st);
        } else if (st.prTmr === null) {
          st.prTmr = setTimeout(() => {
            st.prTmr = null;
            st.prDef = false;
            if (!viewer.getLightingBridge?.()?.d?.()) viewer.requestRender?.();
          }, PROBE_SETTLE_MS);
        }
      }
    }
    if (!st.ae.enabled) return;
    const nowMs = nowTimestampMs();
    const pauseMeter = isMeterPaused(viewer, st, moving);
    const sig = computeMeterSignature(viewer, st);
    const pendingPbo = hasPendingPbo(st);
    const needsSample =
      !st.hasMetered ||
      !st.ae.settled ||
      isViewerAnimActive(viewer) ||
      sig !== st.lastMeterSig;
    if (
      !pauseMeter &&
      (!st.hasMetered ||
        (needsSample && nowMs - st.lastMeterMs >= ADAPTIVE_EXPOSURE_METER_INTERVAL_MS))
    ) {
      st.lastMeterMs = nowMs;
      st.hasMetered = true;
      st.lastMeterSig = sig;
      sampleAdaptiveExposure(viewer, st, T);
    } else if (pendingPbo) {
      // Drain in-flight WebGL2 PBO fences without enqueueing another 16x16 render.
      const gl = viewer.gl;
      if (supportsWebGL2Pbo(gl) && st.pbos) {
        try {
          drainMeterPbo(gl, st, true);
        } catch {
          disposeMeterPbos(viewer, st);
        }
      } else {
        st.fences = [null, null];
      }
    }
    if (!st.ae.settled) {
      const res = st.ae.step(dt);
      const ctx = viewer.getLightingBridge();
      ctx.setExp(res.exposure);
      ctx.applyExp();
    }
  },

  setTimeOfDay(viewer, value, _T) {
    const st = getState(viewer);
    if (st.syncingFromControls) return;
    st.lastThree = _T;
    invalidateMeter(st);
    if (st.probes.length) {
      st.probeEpoch++;
      st.probeDirty = true;
    }
    const ctx = viewer.getLightingBridge();
    const solar = resolveSolarOptions(st, ctx.sc?.() as HostSkyConfig | undefined);
    const evKey = isSolarEventName(value);
    const parsed = parseTimeOfDay(value, solar);
    if (parsed === null) {
      st.preset = null;
      st.activeEvent = null;
      ctx.setAm(null);
      ctx.setTd(null);
      ctx.setMoodExp(null);
    } else {
      st.activeEvent = evKey;
      ctx.setTd(parsed);
      if (st.preset) {
        const {timeOfDay: _ignored, timeOfDayEvent: _ignoredEv, ...rest} = st.preset;
        st.preset = rest;
      }
    }
  },

  setMood(viewer, value, _T) {
    const st = getState(viewer);
    st.lastThree = _T;
    invalidateMeter(st);
    if (st.probes.length) {
      st.probeEpoch++;
      st.probeDirty = true;
    }
    const ctx = viewer.getLightingBridge();
    const isOff = isOffValue(value);
    ctx.setAm(isOff ? null : value);
    ctx.setTr(null);
    if (isOff) {
      st.preset = null;
      st.activeEvent = null;
      ctx.setTd(null);
      ctx.setMoodExp(null);
    } else {
      const solar = resolveSolarOptions(st, ctx.sc?.() as HostSkyConfig | undefined);
      const preset = parseMoodPreset(value, st.moods);
      st.preset = preset;
      st.activeEvent = preset?.timeOfDayEvent ?? null;
      if (!preset) {
        ctx.setTd(null);
        ctx.setMoodExp(null);
      } else {
        applyPresetHour(preset, solar, ctx);
      }
    }
  },

  getMood(viewer) {
    const st = viewerStates.get(viewer);
    const ctx = viewer.getLightingBridge();
    if (st?.preset?.name) return st.preset.name;
    const rawMood = ctx.am();
    if (typeof rawMood === 'string') {
      const t = rawMood.trim();
      return t && !['off', 'none', 'false'].includes(t.toLowerCase()) ? t : null;
    }
    return st?.preset ? 'custom' : null;
  },

  getActiveMoodPreset(viewer) {
    return viewerStates.get(viewer)?.preset ?? null;
  },

  getAvailableMoods(viewer) {
    const st = viewerStates.get(viewer);
    const names = new Set<string>([
      'dawn',
      'sunrise',
      'morning',
      'day',
      'noon',
      'midday',
      'afternoon',
      'golden-hour',
      'sunset',
      'blue-hour',
      'dusk',
      'night',
      'midnight',
    ]);
    if (st) {
      for (const k of Object.keys(st.moods)) {
        names.add(k);
      }
    }
    return Array.from(names);
  },

  setSunAzimuth(viewer, deg, _T) {
    const st = getState(viewer);
    invalidateMeter(st);
    const ctx = viewer.getLightingBridge();
    ctx.setSa(parseSunAzimuth(deg, 145));
    if (st.preset && st.preset.sunAzimuth !== undefined) {
      const {sunAzimuth: _ignored, ...rest} = st.preset;
      st.preset = rest;
    }
  },

  setDaylightLamps(viewer, mode, _T) {
    const st = getState(viewer);
    invalidateMeter(st);
    if (st.probes.length) {
      st.probeEpoch++;
      st.probeDirty = true;
    }
    const ctx = viewer.getLightingBridge();
    ctx.setDl(parseDaylightLampsMode(mode));
    if (st.preset && st.preset.daylightLamps !== undefined) {
      const {daylightLamps: _ignored, ...rest} = st.preset;
      st.preset = rest;
    }
  },

  deactivateDaylight(viewer, T) {
    const st = viewerStates.get(viewer);
    if (st) invalidateMeter(st);
    const ctx = viewer.getLightingBridge();
    const wasDaylight = Boolean(st?.grp?.visible);
    ctx.setDlEnv(null, 1, null);
    if (!st) return false;
    if (st.grp) st.grp.visible = false;
    setDaylightSkyDomeVisible(st, false);
    clearPmremCache(viewer, st);
    if (wasDaylight) {
      st.probeGlobalEnv = null;
      clearProbeCache(viewer, st);
      if (st.probes.length) {
        st.probeEpoch++;
        st.probeDirty = true;
      }
    }
    restoreLightBaselines(viewer, st);
    restoreLightmapBaselines(st, T);
    viewer.moodBloomOverride = undefined;
    st.activeBloom = computeEffectiveBloom(viewer, st, undefined);
    applyFogState(viewer, st, T ?? st.lastThree);
    syncDaylightControlsUi(viewer, st);
    return wasDaylight;
  },

  wantsDaylight(viewer) {
    const st = getState(viewer);
    return isDaylightActive(viewer, st, viewer.getLightingBridge());
  },

  setFog(viewer, value, T) {
    const st = getState(viewer);
    invalidateMeter(st);
    st.explicitFog = resolveExplicitFog(value);
    applyFogState(viewer, st, T);
    if (st.activeFog?.autoMatchHorizon && isDaylightActive(viewer, st, viewer.getLightingBridge())) {
      const hc = st.lastSky?.horizonColor;
      if (hc && viewer.scene?.fog?.color?.setRGB) {
        viewer.scene.fog.color.setRGB(hc[0], hc[1], hc[2]);
      } else {
        this.applyDaylight(viewer, T);
      }
    }
  },

  getFog(viewer) {
    return viewerStates.get(viewer)?.activeFog ?? null;
  },

  getEffectiveBloom(viewer) {
    const st = viewerStates.get(viewer);
    if (!st) {
      const host = readHostBloomState(viewer);
      if (host.state === 'disabled') return null;
      return host.state === 'enabled' ? host.value : readSceneBaselineBloom(viewer);
    }
    return computeEffectiveBloom(viewer, st, st.preset?.bloom);
  },

  applyDaylight(viewer, T) {
    const st = getState(viewer);
    if (st.syncingFromControls) return;
    st.lastThree = T;
    const ctx = viewer.getLightingBridge();
    const sc = ctx.sc?.() as HostSkyConfig | undefined;
    const solar = resolveSolarOptions(st, sc);
    const explicitMode = parseSkyMode(sc?.sky);
    const symEvent = st.activeEvent ?? st.preset?.timeOfDayEvent ?? null;
    let rawTd = ctx.td();
    if (symEvent !== null && rawTd !== null) {
      const reResolved = resolveSolarEventTime(symEvent, solar);
      if (reResolved !== null) {
        rawTd = reResolved;
        ctx.setTd(reResolved);
      }
    }
    const sceneSolarTd =
      st.sceneSolar?.timeOfDayEvent && solar
        ? (resolveSolarEventTime(st.sceneSolar.timeOfDayEvent, solar) ?? st.sceneSolar.timeOfDay)
        : st.sceneSolar?.timeOfDay;
    const td =
      rawTd !== null
        ? rawTd
        : explicitMode || st.sceneSky || sceneSolarTd !== undefined
          ? (sceneSolarTd ?? 12)
          : null;
    if (td === null) {
      syncDaylightControlsUi(viewer, st);
      return;
    }
    ensureDaylightRig(viewer, st, T);

    const state = evaluateDaylightState(td, ctx.sa(), st.preset, solar);
    st.lastState = state;
    const lampsMode: DaylightLampsMode = st.preset?.daylightLamps ?? ctx.dl();
    ctx.setDlEnv(
      state.ambientIntensity,
      state.glassEnvAttenuation,
      state.exposure,
    );
    ctx.setStudioVis(false);
    st.grp.visible = true;

    const r = Math.max(viewer.bounds.radius, 1);
    const dist = Math.max(8, r * 3);
    const c = viewer.bounds.center;
    const sunActive = isDirectionalSunActive(state.sunIntensity);
    st.sun.position.set(
      c[0] + state.lightDirection[0] * dist,
      c[1] + state.lightDirection[1] * dist,
      c[2] + state.lightDirection[2] * dist,
    );
    st.sun.target.position.set(c[0], c[1], c[2]);
    st.sun.target.updateMatrixWorld();
    st.sun.color.setRGB(state.sunColor[0], state.sunColor[1], state.sunColor[2]);
    const sunMapSize = viewer.getShadowMapSize();
    ctx.applySms(st.sun, sunMapSize);
    const shadowCam = st.sun.shadow.camera;
    const span = Math.max(5, r * 1.6);
    const sunFilter = T.resolveShadowFilterConfig(viewer.shadowMaps ?? 'auto');
    st.sun.shadow.normalBias = T.computeDirectionalShadowNormalBias(
      span,
      sunMapSize,
    );
    st.sun.shadow.radius = sunFilter.radius;
    st.sun.shadow.blurSamples = sunFilter.blurSamples;
    shadowCam.left = -span;
    shadowCam.right = span;
    shadowCam.top = span;
    shadowCam.bottom = -span;
    shadowCam.near = 0.1;
    shadowCam.far = dist + span * 2;
    shadowCam.updateProjectionMatrix();
    syncSunShadow(st.sun, sunActive);
    if (sunActive) dirtyRendererShadows(viewer);
    invalidateMeter(st);

    const hasHostSky =
      explicitMode !== null ||
      numOpt(sc?.clouds, sc?.skyClouds) !== undefined ||
      numOpt(sc?.iblNeutrality) !== undefined ||
      numOpt(sc?.iblGroundLift) !== undefined;
    const baseSky: SkyOptions | null =
      hasHostSky || st.sceneSky
        ? {
            mode: explicitMode ?? st.sceneSky?.mode ?? 'gradient',
            clouds: numOpt(sc?.clouds, sc?.skyClouds, st.sceneSky?.clouds),
            iblNeutrality: numOpt(sc?.iblNeutrality, undefined, st.sceneSky?.iblNeutrality),
            iblGroundLift: numOpt(sc?.iblGroundLift, undefined, st.sceneSky?.iblGroundLift),
          }
        : null;
    const effSky = mergeMoodSky(baseSky, st.preset?.sky);
    const skyMode: SkyMode = effSky?.mode ?? 'gradient';
    const clouds = effSky?.clouds ?? 0;
    const iblNeutrality = effSky?.iblNeutrality ?? 0;
    const iblGroundLift = effSky?.iblGroundLift ?? 0;

    const hemiSky =
      iblNeutrality > 0
        ? neutralizeSkyRgb(
            state.skyZenithColor[0],
            state.skyZenithColor[1],
            state.skyZenithColor[2],
            iblNeutrality,
            0,
            false,
            0,
          )
        : state.skyZenithColor;
    const hemiGround =
      iblNeutrality > 0 || iblGroundLift > 0
        ? neutralizeSkyRgb(
            state.groundColor[0],
            state.groundColor[1],
            state.groundColor[2],
            iblNeutrality,
            iblGroundLift,
            true,
            1,
          )
        : state.groundColor;
    st.hemi.color.setRGB(hemiSky[0], hemiSky[1], hemiSky[2]);
    st.hemi.groundColor.setRGB(hemiGround[0], hemiGround[1], hemiGround[2]);
    if (!ctx.ce() && !ctx.he() && st.envTgt) {
      st.probeGlobalEnv = st.envTgt.texture;
      if (st.probeIdx < 0) {
        viewer.scene.environment = st.envTgt.texture;
        viewer.environmentTexture = viewer.scene.environment;
      }
    }

    ensureDaylightSkyDome(viewer, st, T);
    const baseSkyOpts: Omit<SkyRenderOptions, 'out'> = {
      width: SKY_TEX_W,
      height: SKY_TEX_H,
      mode: skyMode,
      zenithColor: state.skyZenithColor,
      horizonColor: state.skyHorizonColor,
      groundColor: state.groundColor,
      sunColor: state.sunColor,
      sunDir: state.lightDirection,
      solarDir: state.sunDirection,
      sunsetGlow: state.sunsetGlow,
      elevationDeg: state.elevationDeg,
      isNight: state.isNight,
      clouds,
      iblNeutrality,
      iblGroundLift,
    };
    st.lastSky = baseSkyOpts;
    viewer.daylightSkyOptions = effSky;
    if (st.skyBuf && st.skyTex) {
      renderEquirectangularSkyRGBA({
        ...baseSkyOpts,
        iblNeutrality: 0,
        iblGroundLift: 0,
        out: st.skyBuf,
      });
      st.skyTex.needsUpdate = true;
    }
    applyFogState(viewer, st, T);
    if (st.activeFog?.autoMatchHorizon && viewer.scene?.fog?.color?.setRGB) {
      viewer.scene.fog.color.setRGB(
        state.skyHorizonColor[0],
        state.skyHorizonColor[1],
        state.skyHorizonColor[2],
      );
    }
    applyBloomState(viewer, st);

    if (!ctx.cs()) {
      setDaylightSkyDomeVisible(st, true);
      st.bgCol.setRGB(
        state.skyZenithColor[0] * 0.45 + state.skyHorizonColor[0] * 0.55,
        state.skyZenithColor[1] * 0.45 + state.skyHorizonColor[1] * 0.55,
        state.skyZenithColor[2] * 0.45 + state.skyHorizonColor[2] * 0.55,
      );
      viewer.scene.background = st.bgCol;
    } else {
      setDaylightSkyDomeVisible(st, false);
    }
    scheduleDaylightPmremBake(viewer, st, T);
    applyDaylightRigIntensities(viewer, st, state, ctx);
    ctx.applyEnv(null, state.ambientIntensity, false, state.glassEnvAttenuation);

    // tslint:disable-next-line:no-any
    const meshByName = new Map<string, any>();
    for (const m of ctx.mo()) {
      if (m.name) meshByName.set(m.name, m);
    }

    const origEmissives = ctx.oe() as Map<unknown, number>;
    const targetEmissives = new Map<unknown, number>();
    // tslint:disable-next-line:no-any
    const bumpMeshEmissive = (mesh: any, emissiveVal: number) => {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (!mat || !origEmissives.has(mat)) continue;
        const prev = targetEmissives.get(mat) ?? 0;
        if (emissiveVal > prev) targetEmissives.set(mat, emissiveVal);
      }
    };

    const rawAm = ctx.am();
    const rawRequestedMood =
      typeof rawAm === 'string' && rawAm.trim().length > 0 && !rawAm.trim().startsWith('{')
        ? rawAm.trim()
        : null;
    const activeMoodName = st.preset ? (rawRequestedMood ?? st.preset.name ?? null) : null;
    for (const entry of ctx.sl()) {
      const lightObj = entry.light;
      const meta =
        st.lightMeta.get(lightObj) ??
        mergeLightMeta([lightObj.parent?.userData?.xr, lightObj.userData?.xr]);
      const role = meta.role ?? entry.trait?.role ?? null;
      const effTrait = entry.trait ?? (role ? parseRawLightingFromXR({role}) : null);
      const isSun = role === 'sun';
      const isPunctual =
        Boolean(lightObj.isPointLight || lightObj.isSpotLight) ||
        entry.originalDecay !== null;
      const isLamp = !isSun && (isPunctual || Boolean(effTrait));
      const factor = evaluateLampFactor(
        state.elevationDeg,
        lampsMode,
        effTrait,
      );
      const baseline = snapshotLightBaseline(
        st,
        lightObj,
        entry.originalIntensity,
        entry.originalDecay,
      );
      if (
        shouldMuteAuthoredDirectionalLight(
          Boolean(lightObj.isDirectionalLight),
          role,
          meta.moods,
          activeMoodName,
          st.preset,
        )
      ) {
        lightObj.intensity = 0;
        if (typeof lightObj.castShadow === 'boolean') {
          if (!st.lightCastShadows.has(lightObj)) {
            st.lightCastShadows.set(lightObj, lightObj.castShadow);
          }
          lightObj.castShadow = false;
        }
        continue;
      }
      if (st.lightCastShadows.has(lightObj)) {
        const prevCast = st.lightCastShadows.get(lightObj)!;
        lightObj.castShadow = prevCast;
        if (prevCast) lockLightShadow(lightObj, true);
        st.lightCastShadows.delete(lightObj);
      }
      const resolved = resolveEffectiveLightForMood(
        baseline,
        role,
        meta.moods,
        activeMoodName,
        st.preset,
        isLamp ? factor * state.lampIntensityScale : factor,
        entry.originalDecay !== null && !isSun ? state.lightDecay : null,
      );
      const prevInt = lightObj.intensity;
      lightObj.intensity = resolved.intensity;
      if (
        prevInt <= 0 &&
        resolved.intensity > 0 &&
        lightObj.castShadow &&
        lightObj.shadow &&
        (lightObj.shadow.map == null || lightObj.shadow.__tlStale)
      ) {
        lockLightShadow(lightObj, true);
        dirtyRendererShadows(viewer);
      }
      lightObj.color?.setRGB?.(
        resolved.color[0],
        resolved.color[1],
        resolved.color[2],
      );
      if (entry.originalDecay !== null && resolved.decay !== null) {
        lightObj.decay = resolved.decay;
      }
      if (entry.trait?.targetMesh) {
        const target = meshByName.get(entry.trait.targetMesh);
        if (target) {
          bumpMeshEmissive(
            target,
            factor * entry.trait.emissivePeak * state.emissiveScale,
          );
        }
      }
    }

    for (const fixture of ctx.sf()) {
      const factor = evaluateLampFactor(
        state.elevationDeg,
        lampsMode,
        fixture.trait,
      );
      bumpMeshEmissive(
        fixture.mesh,
        factor * fixture.trait.emissivePeak * state.emissiveScale,
      );
    }

    for (const [mat] of origEmissives) {
      // tslint:disable-next-line:no-any
      (mat as any).emissiveIntensity = targetEmissives.get(mat) ?? 0;
    }

    const rawTr = ctx.tr();
    const trMood =
      typeof rawTr === 'string' && rawTr.trim() && !Number.isFinite(+rawTr.trim())
        ? rawTr.trim()
        : null;
    const lmMoodName = rawTr !== null && rawTr !== undefined ? trMood : activeMoodName;
    st.lastLmParams = {
      skyAmbientFactor: state.skyAmbientFactor,
      autoLampFactor: state.autoLampFactor,
      lampsMode,
      moodScale: state.lightMapIntensityScale,
      moodName: lmMoodName,
    };
    applyLightmapModulation(viewer, st, T);
    syncDaylightControlsUi(viewer, st);
  },

  onShadowMapSizeChanged(viewer, size, T) {
    const st = viewerStates.get(viewer);
    if (!st?.sun) return;
    const ms = st.sun.shadow?.mapSize;
    const pw = ms?.width;
    const ph = ms?.height;
    const ctx = viewer.getLightingBridge();
    ctx.applySms(st.sun, size);
    const changed = Boolean(ms && (ms.width !== pw || ms.height !== ph));
    if (isDaylightActive(viewer, st, ctx) && T?.computeDirectionalShadowNormalBias) {
      const sunSpan = Math.max(5, Math.max(viewer.bounds.radius, 1) * 1.6);
      st.sun.shadow.normalBias = T.computeDirectionalShadowNormalBias(
        sunSpan,
        size,
      );
    }
    syncSunShadow(st.sun, !st.lastState || isDirectionalSunActive(st.lastState.sunIntensity), changed);
  },

  syncShadowState(viewer, enabled, radius, blurSamples, shaderDirty) {
    const st = viewerStates.get(viewer);
    const sun = st?.sun;
    if (!sun) return;
    const sunActive = Boolean(st.lastState && isDirectionalSunActive(st.lastState.sunIntensity));
    sun.visible = true;
    sun.castShadow = enabled;
    sun.shadow.radius = radius;
    sun.shadow.blurSamples = blurSamples;
    if (shaderDirty && sun.shadow.map && !isWebGpuViewer(viewer)) {
      sun.shadow.map.dispose();
      sun.shadow.map = null;
    }
    syncSunShadow(sun, sunActive);
  },

  updateSkyDomePosition(viewer, cameraPos) {
    const dome = viewerStates.get(viewer)?.dome;
    if (dome?.visible) {
      dome.position.copy(cameraPos);
    }
  },

  getDaylightEnvTexture(viewer) {
    return viewerStates.get(viewer)?.envTgt?.texture ?? null;
  },

  getAdaptiveExposure(viewer) {
    return getState(viewer).ae;
  },

  onPmremReady(viewer, T) {
    const st = viewerStates.get(viewer);
    if (st) {
      scheduleDaylightPmremBake(viewer, st, T);
      if (st.probes.length) {
        st.probeDirty = true;
        viewer.requestRender?.();
      }
    }
  },

  onSkyboxChanged(viewer, hasCustomSkybox, T) {
    const st = viewerStates.get(viewer);
    if (hasCustomSkybox) {
      if (st) setDaylightSkyDomeVisible(st, false);
      return;
    }
    const ctx = viewer.getLightingBridge();
    const s = getState(viewer);
    if (isDaylightActive(viewer, s, ctx)) {
      ensureDaylightRig(viewer, s, T);
      ensureDaylightSkyDome(viewer, s, T);
      setDaylightSkyDomeVisible(s, true);
      viewer.scene.background = s.bgCol;
    } else {
      if (st) setDaylightSkyDomeVisible(st, false);
      viewer.scene.background = null;
    }
  },

  syncControls(viewer) {
    const st = getState(viewer);
    syncDaylightControlsUi(viewer, st);
  },

  isSyncingControls(viewer) {
    return Boolean(viewerStates.get(viewer)?.syncingFromControls);
  },

  setScrubbing(viewer, active, T) {
    const st = getState(viewer);
    if (T) st.lastThree = T;
    st.scrubbing = Boolean(active);
    if (!st.scrubbing && st.pmremPending && st.lastThree) {
      runDaylightPmremBake(viewer, st, st.lastThree);
    } else if (!st.scrubbing && st.probes.length && st.probeDirty && !st.pmremPending) {
      viewer.requestRender?.();
    }
  },

  flushIbl(viewer, T) {
    const st = viewerStates.get(viewer);
    if (!st) return;
    const three = T ?? st.lastThree;
    if (three && (st.pmremPending || st.pmremTimer !== null || (!st.envTgt && st.lastSky))) {
      runDaylightPmremBake(viewer, st, three);
    }
    if (three && st.probes.length) {
      clrPrTmr(st);
      st.prDef = false;
      stepReflectionProbes(viewer, st, three, false);
    }
  },

  applyLightMapScale(viewer, T, mood) {
    const st = viewerStates.get(viewer);
    if (st?.lastLmParams && !st.syncingFromControls) {
      if (mood !== undefined) {
        st.lastLmParams = {...st.lastLmParams, moodName: mood};
      }
      applyLightmapModulation(viewer, st, T);
    }
  },
};

/**
 * Registers the procedural daylight, mood preset, and adaptive-exposure runtime
 * host on `getSharedRegistry()` (idempotent). Entries pair it with
 * `installLightmapShadows()` (`lightmap-shadows.ts`) for `MOZ_lightmap` and
 * nearest-N local shadow lights.
 */
export function installLightingRuntime(): void {
  const reg = getSharedRegistry();
  if (!reg.lightingRuntimeHost) {
    reg.lightingRuntimeHost = lightingRuntimeHostImpl;
    wakeLiveViewers();
  }
}

export {
  AdaptiveExposureController,
  type AdaptiveExposureConfig,
  clampReflectionProbeResolution,
  parseReflectionProbes,
  parseReflectionProbesFromGltf,
  resolveActiveReflectionProbe,
  type ReflectionProbe,
  type ReflectionProbeBounds,
  type ReflectionProbeUpdate,
  computeEffectiveLightmapIntensity,
  computeSolarPosition,
  createDaylightControls,
  dayOfYearFromIsoDate,
  evaluateDaylightState,
  evaluateLampFactor,
  evaluateSolarElevationLighting,
  formatCompassDirection,
  formatHourHHMM,
  formatSolarSeason,
  hasExplicitLightMoodOverride,
  isDirectionalSunActive,
  isoDateFromDayOfYear,
  isSolarEventName,
  kelvinToLinearRgb,
  mergeMoodFog,
  mergeMoodSky,
  neutralizeSkyRgb,
  parseDaylightControlsMode,
  parseFogAttribute,
  parseFogFromXR,
  parseLightMapRole,
  parseLightMoodOverrides,
  parseLightMoodOverridesFromXR,
  parseLightRoleFromXR,
  parseMoodBloomOverride,
  parseMoodCatalog,
  parseMoodFogOverride,
  parseMoodLightOverride,
  parseMoodPreset,
  parseMoodSkyOverride,
  parseRoleOverrides,
  parseSkyFromXR,
  parseSkyMode,
  parseSolarFromXR,
  parseTimeOfDay,
  renderEquirectangularSkyRGBA,
  resolveEffectiveLightForMood,
  resolveMoodBloom,
  resolveSolarEventTime,
  shouldMuteAuthoredDirectionalLight,
  solveSolarEvents,
  SUN_ACTIVE_EPS,
  tryParseLightMapRole,
  type DaylightControlsCallbacks,
  type DaylightControlsHandle,
  type DaylightControlsMode,
  type DaylightControlsSnapshot,
  type DaylightState,
  type FogOptions,
  type FogOverride,
  type FogType,
  type LightBaseline,
  type LightMapRole,
  type MoodBloomOverride,
  type MoodCatalog,
  type MoodLightOverride,
  type MoodLightOverrideInput,
  type MoodPreset,
  type MoodPresetInput,
  type PolarState,
  type ResolvedBloomOptions,
  type ResolvedLightState,
  type SkyMode,
  type SkyOptions,
  type SkyOverride,
  type SkyRenderOptions,
  type SolarElevationLighting,
  type SolarEvents,
  type SolarOptions,
  type SolarPosition,
};
