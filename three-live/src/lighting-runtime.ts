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
  parseDaylightLampsMode,
  parseExposureValue,
  parseSunAzimuth,
  type DaylightLampsMode,
} from './constants';
import {
  computeSolarPosition,
  dayOfYearFromIsoDate,
  evaluateDaylightState,
  evaluateLampFactor,
  neutralizeSkyRgb,
  parseFogAttribute,
  parseFogFromXR,
  parseMoodCatalog,
  parseMoodPreset,
  parseRawLightingFromXR,
  parseRawLightingTrait,
  parseSkyFromXR,
  parseSkyMode,
  parseSolarFromXR,
  parseTimeOfDay,
  renderEquirectangularSkyRGBA,
  type FogOptions,
  type FogType,
  type MoodCatalog,
  type MoodPreset,
  type MoodPresetInput,
  type SkyMode,
  type SkyOptions,
  type SkyRenderOptions,
  type SolarOptions,
  type SolarPosition,
} from './daylight';
import {
  getSharedRegistry,
  wakeLiveViewers,
  type LightingRuntimeHost,
} from './plugin';
import type {LightingTraitOptions} from './xr-trait-schema';

const SKY_TEX_W = 256;
const SKY_TEX_H = 128;

interface HostSkyConfig {
  sky?: SkyMode | string | null;
  clouds?: number | null;
  skyClouds?: number | null;
  iblNeutrality?: number | null;
  iblGroundLift?: number | null;
  solarLat?: number | null;
  solarLatitude?: number | null;
  solarLon?: number | null;
  solarLongitude?: number | null;
  solarDate?: string | number | null;
  solarTz?: number | null;
  solarTzOffset?: number | null;
  northYaw?: number | null;
  fog?: unknown;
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
  iblBuf: Uint8Array | null;
  lastSky: Omit<SkyRenderOptions, 'out'> | null;
  // tslint:disable-next-line:no-any
  envTgt: any | null;
  pmremTimer: ReturnType<typeof setTimeout> | null;
  // tslint:disable-next-line:no-any
  bgCol: any | null;
  moods: MoodCatalog;
  preset: MoodPreset | null;
  sceneSky: SkyOptions | null;
  sceneSolar: SolarOptions | null;
  sceneFog: FogOptions | null;
  explicitFog: FogOptions | null | undefined;
  activeFog: FogOptions | null;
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
      lastMeterMs: 0,
      grp: null,
      sun: null,
      hemi: null,
      dome: null,
      skyMat: null,
      skyTex: null,
      skyBuf: null,
      iblBuf: null,
      lastSky: null,
      envTgt: null,
      pmremTimer: null,
      bgCol: null,
      moods: {},
      preset: null,
      sceneSky: null,
      sceneSolar: null,
      sceneFog: null,
      explicitFog: undefined,
      activeFog: null,
    };
    viewerStates.set(viewer, st);
  }
  return st;
}

// tslint:disable-next-line:no-any
function readSceneSkyAndSolar(viewer: any, st: LightingViewerState): void {
  const g = viewer.gltf;
  const si = typeof g?.scene === 'number' ? g.scene : 0;
  const sxr = g?.scenes?.[si]?.extras?.xr;
  const axr = g?.asset?.extras?.xr;
  st.sceneSky = parseSkyFromXR(sxr) ?? parseSkyFromXR(axr);
  st.sceneSolar = parseSolarFromXR(sxr) ?? parseSolarFromXR(axr);
  st.sceneFog = parseFogFromXR(sxr) ?? parseFogFromXR(axr);
}

function resolveExplicitFog(raw: unknown): FogOptions | null | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return undefined;
    if (isOffValue(s)) return null;
    if (s[0] === '{' && s[s.length - 1] === '}') {
      try {
        const j = JSON.parse(s) as Record<string, unknown> | null;
        if (
          j &&
          typeof j === 'object' &&
          !Array.isArray(j) &&
          typeof j['type'] === 'string' &&
          j['type'].trim() !== '' &&
          isOffValue(j['type'])
        ) {
          return null;
        }
      } catch {
        return undefined;
      }
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    const t = (raw as Record<string, unknown>)['type'];
    if (typeof t === 'string' && t.trim() !== '' && isOffValue(t)) return null;
  }
  return parseFogAttribute(raw) ?? undefined;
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
function applyFogState(viewer: any, st: LightingViewerState, T: Record<string, any>): void {
  const eff = st.explicitFog !== undefined ? st.explicitFog : st.sceneFog;
  st.activeFog = eff;
  if (!viewer.scene) return;
  if (!eff) {
    viewer.scene.fog = null;
  } else if (eff.type === 'exp2') {
    viewer.scene.fog = new T.FogExp2(eff.color, eff.density ?? 0.01);
  } else {
    viewer.scene.fog = new T.Fog(eff.color, eff.near ?? 10, eff.far ?? 100);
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
  const latitude = numOpt(sc?.solarLat, sc?.solarLatitude, b?.latitude);
  if (latitude === undefined) return null;
  return {
    latitude,
    longitude: numOpt(sc?.solarLon, sc?.solarLongitude, b?.longitude),
    date: sc?.solarDate !== undefined && sc.solarDate !== null && sc.solarDate !== '' ? sc.solarDate : b?.date,
    timeOfDay: b?.timeOfDay,
    tzOffsetHours: numOpt(sc?.solarTz, sc?.solarTzOffset, b?.tzOffsetHours),
    northYawDeg: numOpt(sc?.northYaw, undefined, b?.northYawDeg),
  };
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

// tslint:disable-next-line:no-any
function sampleAdaptiveExposure(viewer: any, st: LightingViewerState, T: Record<string, any>): void {
  if (viewer.getLightingBridge().d() || !st.ae.enabled) return;
  const renderer = viewer.renderer;
  if (
    !renderer ||
    typeof renderer.setRenderTarget !== 'function' ||
    typeof renderer.readRenderTargetPixels !== 'function'
  ) {
    return;
  }
  const prevTarget = renderer.getRenderTarget();
  const prevToneMapping = renderer.toneMapping;
  const prevExposure = renderer.toneMappingExposure;
  const gl = viewer.gl;
  const usePbo = supportsWebGL2Pbo(gl);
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

      if (st.pbos) {
        const readSlot = st.pboIdx ^ 1;
        const pendingFence = st.fences[readSlot];
        if (pendingFence) {
          const status = gl.clientWaitSync(pendingFence, 0, 0);
          if (
            status === gl.ALREADY_SIGNALED ||
            status === gl.CONDITION_SATISFIED
          ) {
            gl.deleteSync(pendingFence);
            st.fences[readSlot] = null;
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, st.pbos[readSlot]);
            gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, st.mp);
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            st.ae.updateFromRgba(st.mp, false);
          }
        }
      }
    }

    renderer.toneMapping = T.NoToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.setRenderTarget(st.mt);
    renderer.render(viewer.scene, viewer.camera);

    if (usePbo && st.pbos) {
      const writeSlot = st.pboIdx;
      if (!st.fences[writeSlot]) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, st.pbos[writeSlot]);
        gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        st.fences[writeSlot] = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        st.pboIdx = writeSlot ^ 1;
      }
    } else {
      renderer.readRenderTargetPixels(st.mt, 0, 0, 16, 16, st.mp);
      st.ae.updateFromRgba(st.mp, false);
    }
  } catch {
    // Headless / minimal WebGL mock contexts safely skip GPU readback.
  } finally {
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
function ensureDaylightSkyDome(viewer: any, st: LightingViewerState, T: Record<string, any>): any {
  if (!st.skyTex) {
    st.skyBuf = new Uint8Array(SKY_TEX_W * SKY_TEX_H * 4);
    st.skyTex = createEquirectSkyTexture(st.skyBuf, T);
  }
  if (!st.skyMat) {
    // Renderer-agnostic MeshBasicMaterial + equirectangular DataTexture:
    // works identically on WebGL2 and WebGPU with zero GLSL/WGSL divergence.
    st.skyMat = new T.MeshBasicMaterial({
      map: st.skyTex,
      side: T.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: false,
    });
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
  return Boolean(parseSkyMode(sc?.sky) || st.sceneSky || st.sceneSolar?.timeOfDay !== undefined);
}

// tslint:disable-next-line:no-any
function scheduleDaylightPmremBake(viewer: any, st: LightingViewerState, T: Record<string, any>): void {
  const ctx = viewer.getLightingBridge();
  if (ctx.d() || ctx.ce() || !ctx.pg()) return;
  if (st.pmremTimer !== null) {
    clearTimeout(st.pmremTimer);
  }
  const bake = () => {
    st.pmremTimer = null;
    const c = viewer.getLightingBridge();
    const pg = c.pg();
    if (c.d() || !isDaylightActive(viewer, st, c) || c.ce() || !pg || !st.dome || !st.skyMat) {
      return;
    }
    // tslint:disable-next-line:no-any
    let tempIblTex: any = null;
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
        tempIblTex = createEquirectSkyTexture(st.iblBuf, T);
        envSrcTex = tempIblTex;
      }
      let nextEnv;
      if (envSrcTex && typeof pg.fromEquirectangular === 'function') {
        nextEnv = pg.fromEquirectangular(envSrcTex);
      } else {
        const skyScene = new T.Scene();
        let mat = st.skyMat;
        if (tempIblTex) {
          tempIblMat = new T.MeshBasicMaterial({
            map: tempIblTex,
            side: T.BackSide,
            depthWrite: false,
            depthTest: false,
            fog: false,
            toneMapped: false,
          });
          mat = tempIblMat;
        }
        skyScene.add(new T.Mesh(st.dome.geometry, mat));
        nextEnv = pg.fromScene(skyScene, 0.04);
      }
      const prevEnv = st.envTgt;
      st.envTgt = nextEnv;
      viewer.daylightEnvTarget = nextEnv;
      viewer.scene.environment = nextEnv.texture;
      viewer.environmentTexture = nextEnv.texture;
      c.applyEnv(null, c.es());
      prevEnv?.dispose();
      c.invMirrors();
      viewer.requestRender();
    } catch {
      // Headless/mock WebGL contexts may not support PMREMGenerator.
    } finally {
      tempIblMat?.dispose?.();
      tempIblTex?.dispose?.();
    }
  };
  if (!st.envTgt) {
    bake();
  } else {
    st.pmremTimer = setTimeout(bake, 120);
  }
}

// tslint:disable-next-line:no-any
function collectSceneLightTraits(viewer: any, root: any): void {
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

  const gltfLightingByName = new Map<string, LightingTraitOptions>();
  const rawNodes = Array.isArray(viewer.gltf?.nodes) ? viewer.gltf.nodes : [];
  for (const n of rawNodes) {
    const trait =
      parseRawLightingFromXR(n?.extras?.xr) ??
      parseRawLightingFromXR(n?.extensions?.ANDROID_xr_scenecore) ??
      parseRawLightingTrait(
        n?.extras?.xr?.lighting ?? n?.extensions?.ANDROID_xr_scenecore?.lighting,
      );
    if (trait && typeof n?.name === 'string' && n.name.length > 0) {
      gltfLightingByName.set(n.name, trait);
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
      const directTrait =
        parseRawLightingFromXR(obj.userData?.xr) ??
        parseRawLightingFromXR(obj.parent?.userData?.xr) ??
        (obj.name ? gltfLightingByName.get(obj.name) ?? null : null) ??
        (obj.parent?.name
          ? gltfLightingByName.get(obj.parent.name) ?? null
          : null);
      const existing = entryByLight.get(obj);
      if (existing) {
        existing.trait = directTrait;
      } else {
        const rawDecay = obj.decay;
        entries.push({
          light: obj,
          originalIntensity: obj.intensity,
          originalDecay:
            typeof rawDecay === 'number' && Number.isFinite(rawDecay)
              ? rawDecay
              : null,
          trait: directTrait,
        });
      }
      if (directTrait?.targetMesh) {
        const target = meshByName.get(directTrait.targetMesh);
        if (target) cacheMeshMaterials(target);
      }
      return;
    }
    if (obj.isMesh) {
      const meshTrait =
        parseRawLightingFromXR(obj.userData?.xr) ??
        (obj.name ? gltfLightingByName.get(obj.name) ?? null : null);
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
function resolvePendingMoodAndTime(viewer: any, st: LightingViewerState): void {
  const ctx = viewer.getLightingBridge();
  let rawMood = ctx.am() as string | number | MoodPresetInput | null;
  if (isOffValue(rawMood)) {
    if (rawMood !== null) ctx.setAm(null);
    st.preset = null;
    rawMood = null;
  }
  const parsedRawTod = parseTimeOfDay(ctx.tr());
  if (rawMood !== null) {
    const preset = parseMoodPreset(rawMood, st.moods);
    if (!preset) {
      st.preset = null;
      ctx.setTd(parsedRawTod);
      ctx.setMoodExp(null);
    } else if (parsedRawTod !== null) {
      const {timeOfDay: _ignored, ...rest} = preset;
      st.preset = rest;
      ctx.setTd(parsedRawTod);
    } else {
      st.preset = preset;
      if (preset.timeOfDay !== undefined && preset.timeOfDay !== null) {
        ctx.setTd(preset.timeOfDay);
      } else if (ctx.td() === null) {
        ctx.setTd(12);
      }
    }
    return;
  }
  if (ctx.td() === null && parsedRawTod !== null) {
    ctx.setTd(parsedRawTod);
  }
}

const lightingRuntimeHostImpl: LightingRuntimeHost = {
  syncLateLoad(viewer, _T, deferApply = false) {
    const st = getState(viewer);
    const ctx = viewer.getLightingBridge();
    const cfg = ctx.ac() as AdaptiveExposureConfig | null;
    if (cfg) st.ae.configure(cfg);
    st.ae.setMode(parseExposureValue(ctx.em(), 1.0));
    ctx.setExp(st.ae.currentExposure);

    if (viewer.gltf) {
      st.moods = parseMoodCatalog(viewer.gltf?.asset?.extras?.xr?.moods);
      readSceneSkyAndSolar(viewer, st);
    }
    st.explicitFog = resolveExplicitFog((ctx.sc?.() as HostSkyConfig | undefined)?.fog);
    applyFogState(viewer, st, _T);
    const root = ctx.gr();
    if (root) {
      collectSceneLightTraits(viewer, root);
    }
    resolvePendingMoodAndTime(viewer, st);
    if (!deferApply && (isDaylightActive(viewer, st, ctx) || st.ae.enabled)) {
      ctx.reapply();
    } else if (!deferApply && st.activeFog) {
      viewer.requestRender?.();
    }
  },

  onLoadModel(viewer, root, _T) {
    const st = getState(viewer);
    st.moods = parseMoodCatalog(viewer.gltf?.asset?.extras?.xr?.moods);
    readSceneSkyAndSolar(viewer, st);
    applyFogState(viewer, st, _T);
    resolvePendingMoodAndTime(viewer, st);
    collectSceneLightTraits(viewer, root);
  },

  onClearScene(viewer) {
    const st = viewerStates.get(viewer);
    if (!st) return;
    st.moods = {};
    st.preset = null;
    st.sceneSky = null;
    st.sceneSolar = null;
    st.sceneFog = null;
    if (st.explicitFog === undefined) {
      st.activeFog = null;
      if (viewer.scene) viewer.scene.fog = null;
      syncFogCameraFar(viewer, null);
    }
  },

  onDispose(viewer) {
    const st = viewerStates.get(viewer);
    if (!st) return;
    if (st.pmremTimer !== null) {
      clearTimeout(st.pmremTimer);
      st.pmremTimer = null;
    }
    st.envTgt?.dispose?.();
    st.envTgt = null;
    viewer.daylightEnvTarget = null;
    if (st.dome) {
      st.grp?.remove?.(st.dome);
      st.dome.geometry?.dispose?.();
      st.dome = null;
      viewer.daylightSkyDome = null;
    }
    st.skyMat?.dispose?.();
    st.skyMat = null;
    viewer.daylightSkyMat = null;
    st.skyTex?.dispose?.();
    st.skyTex = null;
    st.skyBuf = null;
    st.iblBuf = null;
    st.lastSky = null;
    st.sun?.shadow?.map?.dispose?.();
    if (st.grp) {
      viewer.scene?.remove?.(st.grp);
    }
    st.grp = null;
    st.hemi = null;
    st.sun = null;
    viewer.daylightGroup = null;
    viewer.daylightHemi = null;
    viewer.daylightSun = null;
    st.mt?.dispose?.();
    st.mt = null;
    disposeMeterPbos(viewer, st);
    viewerStates.delete(viewer);
  },

  setExposure(viewer, exposure) {
    const st = getState(viewer);
    const ctx = viewer.getLightingBridge();
    ctx.setMoodExp(null);
    st.ae.setMode(parseExposureValue(exposure, 1.0));
    ctx.setExp(st.ae.currentExposure);
  },

  setAdaptiveExposureConfig(viewer, config) {
    getState(viewer).ae.configure(config);
  },

  isAdaptiveExposureEnabled(viewer) {
    return Boolean(viewerStates.get(viewer)?.ae.enabled);
  },

  needsAdaptiveExposureFrame(viewer) {
    const ae = viewerStates.get(viewer)?.ae;
    return Boolean(ae && ae.enabled && !ae.settled);
  },

  stepAdaptiveExposure(viewer, dt, T) {
    const st = viewerStates.get(viewer);
    if (!st || !st.ae.enabled) return;
    const nowMs =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - st.lastMeterMs >= 100) {
      st.lastMeterMs = nowMs;
      sampleAdaptiveExposure(viewer, st, T);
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
    const ctx = viewer.getLightingBridge();
    const parsed = parseTimeOfDay(value);
    if (parsed === null) {
      st.preset = null;
      ctx.setAm(null);
      ctx.setTd(null);
      ctx.setMoodExp(null);
    } else {
      ctx.setTd(parsed);
      if (st.preset) {
        const {timeOfDay: _ignored, ...rest} = st.preset;
        st.preset = rest;
      }
    }
  },

  setMood(viewer, value, _T) {
    const st = getState(viewer);
    const ctx = viewer.getLightingBridge();
    const isOff = isOffValue(value);
    ctx.setAm(isOff ? null : value);
    ctx.setTr(null);
    if (isOff) {
      st.preset = null;
      ctx.setTd(null);
      ctx.setMoodExp(null);
    } else {
      const preset = parseMoodPreset(value, st.moods);
      st.preset = preset;
      if (!preset) {
        ctx.setTd(null);
        ctx.setMoodExp(null);
      } else if (preset.timeOfDay !== undefined && preset.timeOfDay !== null) {
        ctx.setTd(preset.timeOfDay);
      } else if (ctx.td() === null) {
        ctx.setTd(12);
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
      'morning',
      'day',
      'noon',
      'golden-hour',
      'dusk',
      'night',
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
    const ctx = viewer.getLightingBridge();
    ctx.setSa(parseSunAzimuth(deg, 145));
    if (st.preset && st.preset.sunAzimuth !== undefined) {
      const {sunAzimuth: _ignored, ...rest} = st.preset;
      st.preset = rest;
    }
  },

  setDaylightLamps(viewer, mode, _T) {
    const st = getState(viewer);
    const ctx = viewer.getLightingBridge();
    ctx.setDl(parseDaylightLampsMode(mode));
    if (st.preset && st.preset.daylightLamps !== undefined) {
      const {daylightLamps: _ignored, ...rest} = st.preset;
      st.preset = rest;
    }
  },

  deactivateDaylight(viewer) {
    const st = viewerStates.get(viewer);
    const ctx = viewer.getLightingBridge();
    const wasDaylight = Boolean(st?.grp?.visible);
    ctx.setDlEnv(null, 1, null);
    if (!st) return false;
    if (st.grp) st.grp.visible = false;
    setDaylightSkyDomeVisible(st, false);
    if (st.pmremTimer !== null) {
      clearTimeout(st.pmremTimer);
      st.pmremTimer = null;
    }
    st.envTgt?.dispose?.();
    st.envTgt = null;
    viewer.daylightEnvTarget = null;
    st.lastSky = null;
    return wasDaylight;
  },

  wantsDaylight(viewer) {
    const st = getState(viewer);
    return isDaylightActive(viewer, st, viewer.getLightingBridge());
  },

  setFog(viewer, value, T) {
    const st = getState(viewer);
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

  applyDaylight(viewer, T) {
    const st = getState(viewer);
    const ctx = viewer.getLightingBridge();
    const sc = ctx.sc?.() as HostSkyConfig | undefined;
    const explicitMode = parseSkyMode(sc?.sky);
    const rawTd = ctx.td();
    const td =
      rawTd !== null
        ? rawTd
        : explicitMode || st.sceneSky || st.sceneSolar?.timeOfDay !== undefined
          ? (st.sceneSolar?.timeOfDay ?? 12)
          : null;
    if (td === null) return;
    ensureDaylightRig(viewer, st, T);

    const solar = resolveSolarOptions(st, sc);
    const state = evaluateDaylightState(td, ctx.sa(), st.preset, solar);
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
    st.sun.position.set(
      c[0] + state.lightDirection[0] * dist,
      c[1] + state.lightDirection[1] * dist,
      c[2] + state.lightDirection[2] * dist,
    );
    st.sun.target.position.set(c[0], c[1], c[2]);
    st.sun.target.updateMatrixWorld();
    st.sun.color.setRGB(state.sunColor[0], state.sunColor[1], state.sunColor[2]);
    st.sun.intensity = state.sunIntensity;
    st.sun.castShadow = Boolean(viewer.renderer?.shadowMap?.enabled);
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

    st.hemi.color.setRGB(
      state.skyZenithColor[0],
      state.skyZenithColor[1],
      state.skyZenithColor[2],
    );
    st.hemi.groundColor.setRGB(
      state.groundColor[0],
      state.groundColor[1],
      state.groundColor[2],
    );
    st.hemi.intensity = state.hemisphereIntensity;
    viewer.scene.environmentIntensity = state.ambientIntensity;
    if (!ctx.ce() && !ctx.he() && st.envTgt) {
      viewer.scene.environment = st.envTgt.texture;
      viewer.environmentTexture = viewer.scene.environment;
    }

    ensureDaylightSkyDome(viewer, st, T);
    const skyMode: SkyMode = explicitMode ?? st.sceneSky?.mode ?? 'gradient';
    const clouds = numOpt(sc?.clouds, sc?.skyClouds, st.sceneSky?.clouds ?? 0)!;
    const iblNeutrality = numOpt(sc?.iblNeutrality, undefined, st.sceneSky?.iblNeutrality ?? 0)!;
    const iblGroundLift = numOpt(sc?.iblGroundLift, undefined, st.sceneSky?.iblGroundLift ?? 0)!;
    const baseSkyOpts: Omit<SkyRenderOptions, 'out'> = {
      width: SKY_TEX_W,
      height: SKY_TEX_H,
      mode: skyMode,
      zenithColor: state.skyZenithColor,
      horizonColor: state.skyHorizonColor,
      groundColor: state.groundColor,
      sunColor: state.sunColor,
      sunDir: state.lightDirection,
      elevationDeg: state.elevationDeg,
      isNight: state.isNight,
      clouds,
      iblNeutrality,
      iblGroundLift,
    };
    st.lastSky = baseSkyOpts;
    if (st.skyBuf && st.skyTex) {
      renderEquirectangularSkyRGBA({
        ...baseSkyOpts,
        iblNeutrality: 0,
        iblGroundLift: 0,
        out: st.skyBuf,
      });
      st.skyTex.needsUpdate = true;
    }
    if (st.activeFog?.autoMatchHorizon && viewer.scene?.fog?.color?.setRGB) {
      viewer.scene.fog.color.setRGB(
        state.skyHorizonColor[0],
        state.skyHorizonColor[1],
        state.skyHorizonColor[2],
      );
    }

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

    for (const entry of ctx.sl()) {
      const isSun = entry.trait?.role === 'sun';
      const lightObj = entry.light;
      const isPunctual =
        Boolean(lightObj.isPointLight || lightObj.isSpotLight) ||
        entry.originalDecay !== null;
      const isLamp = !isSun && (isPunctual || Boolean(entry.trait));
      const factor = evaluateLampFactor(
        state.elevationDeg,
        lampsMode,
        entry.trait,
      );
      entry.light.intensity = isLamp
        ? entry.originalIntensity * factor * state.lampIntensityScale
        : entry.originalIntensity * factor;
      if (entry.originalDecay !== null && !isSun) {
        lightObj.decay =
          state.lightDecay !== null ? state.lightDecay : entry.originalDecay;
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
  },

  onShadowMapSizeChanged(viewer, size, T) {
    const st = viewerStates.get(viewer);
    if (!st?.sun) return;
    const ctx = viewer.getLightingBridge();
    ctx.applySms(st.sun, size);
    if (isDaylightActive(viewer, st, ctx) && T?.computeDirectionalShadowNormalBias) {
      const sunSpan = Math.max(5, Math.max(viewer.bounds.radius, 1) * 1.6);
      st.sun.shadow.normalBias = T.computeDirectionalShadowNormalBias(
        sunSpan,
        size,
      );
    }
  },

  syncShadowState(viewer, enabled, radius, blurSamples, shaderDirty) {
    const sun = viewerStates.get(viewer)?.sun;
    if (!sun) return;
    sun.castShadow = enabled;
    sun.shadow.radius = radius;
    sun.shadow.blurSamples = blurSamples;
    if (shaderDirty && sun.shadow.map) {
      sun.shadow.map.dispose();
      sun.shadow.map = null;
    }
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
    if (st) scheduleDaylightPmremBake(viewer, st, T);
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
};

/**
 * Registers the procedural daylight, mood preset, and adaptive-exposure runtime
 * host on `getSharedRegistry()` (idempotent).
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
  computeSolarPosition,
  dayOfYearFromIsoDate,
  evaluateDaylightState,
  evaluateLampFactor,
  neutralizeSkyRgb,
  parseFogAttribute,
  parseFogFromXR,
  parseMoodCatalog,
  parseMoodPreset,
  parseSkyFromXR,
  parseSkyMode,
  parseSolarFromXR,
  parseTimeOfDay,
  renderEquirectangularSkyRGBA,
  type FogOptions,
  type FogType,
  type MoodCatalog,
  type MoodPreset,
  type MoodPresetInput,
  type SkyMode,
  type SkyOptions,
  type SkyRenderOptions,
  type SolarOptions,
  type SolarPosition,
};
