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
 * @fileoverview Reversible "path trace session" scene preparation.
 *
 * The real-time rasterizer relies on several approximations that are wrong or
 * harmful for a physically based path tracer. A session temporarily:
 *
 * - pauses the live raster loop and sizes the renderer/camera for the photo,
 * - hides raster-only helpers (daylight sky dome, `ShaderMaterial` overlays,
 *   lines/points/sprites) and raster-only fill lights (hemisphere, ambient,
 *   light probes) — real global illumination replaces them,
 * - restores planar mirrors to their physical material,
 * - strips per-material PMREM `envMap`s (incl. `__tlOwnedEnvMap` bindings) and
 *   baked vertex AO, so the tracer sees one physical environment,
 * - swaps the PMREM `scene.environment` for an equivalent linear HDR equirect,
 * - optionally flattens `InstancedMesh`es (legacy WebGL backend), caps the
 *   uniformly sampled light list, and proxies emissive fixtures as lights,
 *
 * and `restore()` undoes those mutations. Each undo only reverts a value the
 * session still owns, so host edits made mid-session (visibility, environment
 * swaps, material rebinds) are never clobbered. Nothing here culls lights by
 * time of day: all authored lights participate.
 */

import {evaluateDaylightState} from '../daylight';
import {
  CUBE_UV_REFLECTION_MAPPING,
  daylightSkyRadiance,
  fillEquirect,
  makeFloatDataTexture,
  studioRadiance,
  toPathTraceableEquirect,
  type TextureCtor,
} from './environment';

// tslint:disable:no-any Heterogeneous three.js objects from the host's copy.

export type PathTraceBackendKind = 'webgl' | 'webgpu';

export interface SceneSessionOptions {
  readonly width: number;
  readonly height: number;
  readonly backend: PathTraceBackendKind;
  /** Max uniformly sampled punctual lights (`Infinity` disables culling). */
  readonly maxLights?: number;
  /** Adds point-light proxies for emissive fixtures (legacy WebGL backend). */
  readonly emissiveLights?: boolean;
  /** Flattens `InstancedMesh` into world-space meshes (legacy WebGL backend). */
  readonly flattenInstances?: boolean;
  /** Resize the host renderer to the photo size (legacy WebGL photos). */
  readonly resize?: boolean;
  /** Match the camera aspect to the photo (defaults to `resize`). */
  readonly cameraAspect?: boolean;
  /**
   * Pause the host raster loop while the session is active: `'all'` (photos)
   * shadows `render`, `requestRender` and `update` (freezing animation,
   * auto-rotate and damping so the trace matches the G-buffer); `'render'`
   * (idle mode) only shadows `render` so input can still schedule frames;
   * `'none'` leaves all of them.
   */
  readonly pauseRaster?: 'all' | 'render' | 'none';
  /** Keep a `null` background transparent instead of showing the environment. */
  readonly transparentBackground?: boolean;
  /** `PointLight` constructor for emissive proxies (from any three copy). */
  readonly PointLight?: new (...args: any[]) => any;
}

export interface SceneSessionStats {
  hiddenObjects: number;
  hiddenLights: number;
  culledLights: number;
  keptLights: number;
  flattenedInstances: number;
  emissiveProxies: number;
  strippedEnvMaps: number;
  environment: 'daylight' | 'hdr' | 'studio' | 'none';
}

export interface SceneSession {
  readonly stats: SceneSessionStats;
  restore(): void;
}

const DAYLIGHT_SKY_NAME = '__three_live_daylight_sky__';
/** Cube, cube-refraction and PMREM CubeUV mappings (not path-traceable). */
const CUBE_MAPPINGS = [301, 302, CUBE_UV_REFLECTION_MAPPING];
const EQUIRECT_MAPPING = 303;
const WEBGL_COORDINATES = 2000;

interface EnvCacheEntry {
  key: string;
  tex: any;
}
/** One generated sky/studio env and one decoded LDR `environment-image` per viewer. */
const envCache = new WeakMap<object, EnvCacheEntry>();
const hdrCache = new WeakMap<object, EnvCacheEntry>();

interface FlattenEntry {
  key: string;
  meshes: any[];
  materials: any[];
}
const flattenCache = new WeakMap<object, FlattenEntry>();
const flattenOwners = new WeakMap<object, Set<any>>();

/** Resolves the host three.js class map (`ThreeJsView.three`), with duck-typed fallbacks. */
export function threeClassesOf(viewer: any): Record<string, any> {
  const t = viewer?.three;
  return t && typeof t === 'object' ? t : {};
}

/** The camera the viewer is actually rendering with (orthographic mode aware). */
export function photoCameraOf(viewer: any): any {
  if (viewer?.cameraProjection === 'orthographic' && viewer?.orthoCamera) return viewer.orthoCamera;
  return viewer?.camera;
}

function isRasterOnlyMaterial(m: any): boolean {
  return Boolean(m && (m.isShaderMaterial || m.isRawShaderMaterial || m.isLineBasicMaterial || m.isPointsMaterial || m.isSpriteMaterial));
}

function isCubeTexture(t: any): boolean {
  return Boolean(t && t.isTexture && (t.isCubeTexture || CUBE_MAPPINGS.includes(t.mapping)));
}

function materialsOf(o: any): any[] {
  const m = o?.material;
  return Array.isArray(m) ? m.filter(Boolean) : m ? [m] : [];
}

function disposeFlattenEntry(e: FlattenEntry | undefined): void {
  if (!e) return;
  for (const m of e.meshes) m.geometry?.dispose?.();
  for (const m of e.materials) m.dispose?.();
}

/**
 * Textures a tracer may reference but must never dispose: the cached session
 * environments and the host's live environment sources for `viewer`.
 */
export function sharedTexturesOf(viewer: any): any[] {
  return [
    envCache.get(viewer)?.tex,
    hdrCache.get(viewer)?.tex,
    viewer?.customEnvSource,
    viewer?.scene?.environment,
    viewer?.scene?.background,
  ].filter(Boolean);
}

/** Disposes cached environments + flattened instance geometry for `viewer`. */
export function disposeSessionCaches(viewer: object): void {
  for (const cache of [envCache, hdrCache]) {
    cache.get(viewer)?.tex?.dispose?.();
    cache.delete(viewer);
  }
  const owners = flattenOwners.get(viewer);
  for (const im of owners ?? []) {
    disposeFlattenEntry(flattenCache.get(im));
    flattenCache.delete(im);
  }
  flattenOwners.delete(viewer);
}

function cachedEnv(cache: WeakMap<object, EnvCacheEntry>, viewer: any, key: string, make: () => any): any {
  const cached = cache.get(viewer);
  if (cached?.key === key) return cached.tex;
  const tex = make();
  if (!tex) return null;
  if (cached?.tex !== tex) cached?.tex?.dispose?.();
  cache.set(viewer, {key, tex});
  return tex;
}

function buildEnvironment(viewer: any, Tex: TextureCtor | undefined): {tex: any; kind: SceneSessionStats['environment']} {
  const scene = viewer.scene;
  if (!Tex) return {tex: null, kind: 'none'};
  // 1. Custom equirect `environment-image` (retained source of the PMREM).
  const src = viewer.hasCustomEnv ? viewer.customEnvSource : null;
  if (src) {
    const img = src.image;
    const isData = Boolean(img && img.data && img.width > 0 && img.height > 0);
    const t = isData
      ? src
      : cachedEnv(hdrCache, viewer, `hdr:${src.uuid ?? ''}:${src.version ?? 0}`, () => toPathTraceableEquirect(Tex, src));
    if (t) return {tex: t, kind: 'hdr'};
  }
  // 2. Time-of-day / declarative mood daylight sky.
  const moodPreset = viewer.getActiveMoodPreset?.() ?? viewer.activeMoodPreset ?? null;
  const tod =
    moodPreset?.timeOfDay !== undefined && moodPreset.timeOfDay !== null
      ? moodPreset.timeOfDay
      : viewer.timeOfDay;
  if (typeof tod === 'number' && Number.isFinite(tod)) {
    const az = Number(moodPreset?.sunAzimuth ?? viewer.sunAzimuth ?? 145);
    const moodSig = moodPreset ? JSON.stringify(moodPreset) : '';
    const key = `day:${tod.toFixed(3)}:${az.toFixed(2)}:${moodSig}`;
    const tex = cachedEnv(envCache, viewer, key, () => {
      const state = evaluateDaylightState(tod, az, moodPreset);
      return makeFloatDataTexture(Tex, fillEquirect(256, 128, (x, y, z) => daylightSkyRadiance(x, y, z, state)), 256, 128, true);
    });
    return {tex, kind: 'daylight'};
  }
  // 3. Default studio (RoomEnvironment PMREM) -> neutral softbox studio.
  if (scene.environment) {
    const tex = cachedEnv(envCache, viewer, 'studio', () => makeFloatDataTexture(Tex, fillEquirect(256, 128, studioRadiance), 256, 128, true));
    return {tex, kind: 'studio'};
  }
  return {tex: null, kind: 'none'};
}

function flattenInstancedMesh(im: any, C: Record<string, any>, viewer: any): any[] {
  const g = im.geometry;
  const pos = g?.getAttribute?.('position');
  if (!pos || !(pos.count > 0) || !(im.count > 0) || !im.instanceMatrix?.array) return [];
  const MeshCtor = C['Mesh'] ?? null;
  const GeoCtor = C['BufferGeometry'] ?? g.constructor;
  const AttrCtor = C['BufferAttribute'] ?? pos.constructor;
  if (!MeshCtor || !GeoCtor || !AttrCtor) return [];
  im.updateMatrixWorld?.(true);
  const we = im.matrixWorld.elements;
  const nrm = g.getAttribute?.('normal');
  const uv = g.getAttribute?.('uv');
  const gcol = g.getAttribute?.('color');
  const icol = im.instanceColor;
  const idx = g.index;
  const mats = materialsOf(im);
  const key = [
    g.uuid, pos.version ?? 0, nrm?.version ?? 0, uv?.version ?? 0, gcol?.version ?? 0, idx?.version ?? 0,
    im.count, im.instanceMatrix.version ?? 0, icol ? `c${icol.version ?? 0}` : '-',
    // Not `material.version`: sessions bump it when stripping envMaps. Clones
    // (instanceColor) snapshot properties, so key on the ones they copy.
    ...mats.map((m: any) =>
      icol
        ? [m.uuid, m.color?.getHexString?.(), m.map?.uuid, m.roughness, m.metalness, m.emissive?.getHexString?.(),
            m.emissiveIntensity, m.opacity, m.transparent, m.side].join(':')
        : m.uuid,
    ),
    ...Array.from(we as ArrayLike<number>).map((v: number) => v.toFixed(5)),
  ].join('|');
  const cached = flattenCache.get(im);
  if (cached && cached.key === key) return cached.meshes;
  disposeFlattenEntry(cached);

  // Per-instance colours become vertex colours on a session-owned material clone.
  const material = im.material;
  const ownedMaterials: any[] = [];
  let outMaterial = material;
  const useGeoColor = Boolean(gcol && mats.some((m: any) => m.vertexColors));
  const wantColor = Boolean(icol) || useGeoColor;
  if (icol) {
    const cloneOne = (m: any) => {
      if (m.vertexColors) return m;
      const c = m.clone();
      c.vertexColors = true;
      ownedMaterials.push(c);
      return c;
    };
    outMaterial = Array.isArray(material) ? material.map(cloneOne) : cloneOne(material);
  }

  const vc = pos.count;
  // Non-indexed geometry gets an identity index so mirrored instances can flip winding.
  const ic = idx ? idx.count : vc - (vc % 3);
  const chunk = Math.max(1, Math.floor(60000 / vc));
  const ia = im.instanceMatrix.array as ArrayLike<number>;
  const M = new Float64Array(16);
  const meshes: any[] = [];
  for (let start = 0; start < im.count; start += chunk) {
    const n = Math.min(chunk, im.count - start);
    const tv = vc * n;
    const oP = new Float32Array(tv * 3);
    const oN = new Float32Array(tv * 3);
    const oU = uv ? new Float32Array(tv * 2) : null;
    const oC = wantColor ? new Float32Array(tv * 3) : null;
    const oI = tv > 65535 ? new Uint32Array(ic * n) : new Uint16Array(ic * n);
    for (let b = 0; b < n; b++) {
      const inst = start + b;
      const bo = inst * 16;
      for (let col = 0; col < 4; col++) {
        const c = bo + col * 4;
        const b0 = ia[c], b1 = ia[c + 1], b2 = ia[c + 2], b3 = ia[c + 3];
        for (let row = 0; row < 4; row++) {
          M[col * 4 + row] = we[row] * b0 + we[4 + row] * b1 + we[8 + row] * b2 + we[12 + row] * b3;
        }
      }
      const a00 = M[0], a01 = M[4], a02 = M[8];
      const a10 = M[1], a11 = M[5], a12 = M[9];
      const a20 = M[2], a21 = M[6], a22 = M[10];
      // Cofactor matrix (inverse-transpose * det) for exact non-uniform-scale normals.
      const c00 = a11 * a22 - a12 * a21, c01 = a12 * a20 - a10 * a22, c02 = a10 * a21 - a11 * a20;
      const c10 = a02 * a21 - a01 * a22, c11 = a00 * a22 - a02 * a20, c12 = a01 * a20 - a00 * a21;
      const c20 = a01 * a12 - a02 * a11, c21 = a02 * a10 - a00 * a12, c22 = a00 * a11 - a01 * a10;
      const det = a00 * c00 + a01 * c01 + a02 * c02;
      const sgn = det < 0 ? -1 : 1;
      const ir = icol ? icol.getX(inst) : 1, ig = icol ? icol.getY(inst) : 1, ib2 = icol ? icol.getZ(inst) : 1;
      const vb = b * vc;
      for (let i = 0; i < vc; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const o3 = (vb + i) * 3;
        oP[o3] = a00 * x + a01 * y + a02 * z + M[12];
        oP[o3 + 1] = a10 * x + a11 * y + a12 * z + M[13];
        oP[o3 + 2] = a20 * x + a21 * y + a22 * z + M[14];
        if (nrm) {
          const nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i);
          const rx = (c00 * nx + c01 * ny + c02 * nz) * sgn;
          const ry = (c10 * nx + c11 * ny + c12 * nz) * sgn;
          const rz = (c20 * nx + c21 * ny + c22 * nz) * sgn;
          const l = Math.hypot(rx, ry, rz) || 1;
          oN[o3] = rx / l;
          oN[o3 + 1] = ry / l;
          oN[o3 + 2] = rz / l;
        } else {
          oN[o3 + 1] = 1;
        }
        if (oU) {
          oU[(vb + i) * 2] = uv.getX(i);
          oU[(vb + i) * 2 + 1] = uv.getY(i);
        }
        if (oC) {
          const gr = useGeoColor ? gcol.getX(i) : 1, gg = useGeoColor ? gcol.getY(i) : 1, gb = useGeoColor ? gcol.getZ(i) : 1;
          oC[o3] = gr * ir;
          oC[o3 + 1] = gg * ig;
          oC[o3 + 2] = gb * ib2;
        }
      }
      const ib = b * ic;
      for (let j = 0; j < ic; j += 3) {
        const i0 = idx ? idx.getX(j) : j, i1 = idx ? idx.getX(j + 1) : j + 1, i2 = idx ? idx.getX(j + 2) : j + 2;
        oI[ib + j] = vb + i0;
        oI[ib + j + 1] = vb + (det < 0 ? i2 : i1);
        oI[ib + j + 2] = vb + (det < 0 ? i1 : i2);
      }
    }
    const mg = new GeoCtor();
    mg.setAttribute('position', new AttrCtor(oP, 3));
    mg.setAttribute('normal', new AttrCtor(oN, 3));
    if (oU) mg.setAttribute('uv', new AttrCtor(oU, 2));
    if (oC) mg.setAttribute('color', new AttrCtor(oC, 3));
    mg.setIndex(new AttrCtor(oI, 1));
    // Groups index triangles; the identity index keeps them valid for
    // non-indexed geometry too.
    for (const grp of g.groups ?? []) {
      for (let b = 0; b < n; b++) mg.addGroup?.(b * ic + grp.start, grp.count, grp.materialIndex);
    }
    const tm = new MeshCtor(mg, outMaterial);
    tm.name = `__tl_pt_inst_${im.name || 'mesh'}_${start}`;
    tm.matrixAutoUpdate = false;
    tm.castShadow = im.castShadow;
    tm.receiveShadow = im.receiveShadow;
    tm.updateMatrixWorld?.(true);
    meshes.push(tm);
  }
  flattenCache.set(im, {key, meshes, materials: ownedMaterials});
  let owners = flattenOwners.get(viewer);
  if (!owners) flattenOwners.set(viewer, (owners = new Set()));
  owners.add(im);
  return meshes;
}

interface PauseRecord {
  count: number;
  had: boolean;
  prev: any;
  noop: () => void;
}
const pauses = new WeakMap<object, Map<string, PauseRecord>>();

/** Replaces `viewer[k]` with a no-op until every pauser has released it. */
function pauseMethod(viewer: any, k: string): () => void {
  let m = pauses.get(viewer);
  if (!m) pauses.set(viewer, (m = new Map()));
  let rec = m.get(k);
  if (!rec) {
    rec = {count: 0, had: Object.prototype.hasOwnProperty.call(viewer, k), prev: viewer[k], noop: () => {}};
    m.set(k, rec);
    viewer[k] = rec.noop;
  }
  rec.count++;
  const r = rec;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--r.count > 0) return;
    m!.delete(k);
    // Someone else replaced the method meanwhile: leave theirs in place.
    if (viewer[k] !== r.noop) return;
    if (r.had) viewer[k] = r.prev;
    else delete viewer[k];
  };
}

function luminance(c: any): number {
  if (!c) return 0;
  return 0.2126 * (c.r ?? 0) + 0.7152 * (c.g ?? 0) + 0.0722 * (c.b ?? 0);
}

/** Begins a reversible path-trace session on `viewer`'s live scene. */
export function beginSceneSession(viewer: any, opts: SceneSessionOptions): SceneSession {
  const scene = viewer?.scene;
  const camera = photoCameraOf(viewer);
  const renderer = viewer?.renderer;
  const C = threeClassesOf(viewer);
  const undo: Array<() => void> = [];
  const stats: SceneSessionStats = {
    hiddenObjects: 0,
    hiddenLights: 0,
    culledLights: 0,
    keptLights: 0,
    flattenedInstances: 0,
    emissiveProxies: 0,
    strippedEnvMaps: 0,
    environment: 'none',
  };
  let restored = false;
  const session: SceneSession = {
    stats,
    restore() {
      if (restored) return;
      restored = true;
      for (let i = undo.length - 1; i >= 0; i--) {
        try {
          undo[i]();
        } catch {
          // Keep restoring the rest.
        }
      }
      undo.length = 0;
    },
  };
  if (!scene || typeof scene.traverse !== 'function') return session;

  try {
    // 1. Pause the raster loop (own-property shadowing). Pauses are
    // ref-counted per viewer + method, so overlapping sessions restoring in
    // any order can never strand a no-op `render` on the viewer.
    const pause = opts.pauseRaster ?? 'all';
    if (pause !== 'none') {
      for (const k of pause === 'all' ? ['render', 'requestRender', 'update'] : ['render']) {
        if (typeof viewer[k] === 'function') undo.push(pauseMethod(viewer, k));
      }
    }

    // 2. Renderer + camera sizing for the photo.
    if (opts.resize && renderer) {
      const prevPr = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
      const prevW = viewer.canvas?.width || opts.width;
      const prevH = viewer.canvas?.height || opts.height;
      renderer.setPixelRatio?.(1);
      renderer.setSize?.(opts.width, opts.height, false);
      undo.push(() => {
        renderer.setPixelRatio?.(prevPr);
        renderer.setSize?.(prevW / (prevPr || 1), prevH / (prevPr || 1), false);
        viewer.resize?.();
      });
    }
    if ((opts.cameraAspect ?? opts.resize) && camera) {
      const aspect = opts.width / opts.height;
      if (camera.isOrthographicCamera) {
        const {left, right, top, bottom} = camera;
        const halfH = (top - bottom) / 2;
        const cx = (left + right) / 2;
        camera.left = cx - halfH * aspect;
        camera.right = cx + halfH * aspect;
        camera.updateProjectionMatrix?.();
        const setL = camera.left, setR = camera.right;
        undo.push(() => {
          if (camera.left !== setL || camera.right !== setR) return;
          camera.left = left;
          camera.right = right;
          camera.updateProjectionMatrix?.();
        });
      } else if (typeof camera.aspect === 'number') {
        const prevAspect = camera.aspect;
        camera.aspect = aspect;
        camera.updateProjectionMatrix?.();
        undo.push(() => {
          if (camera.aspect !== aspect) return;
          camera.aspect = prevAspect;
          camera.updateProjectionMatrix?.();
        });
      }
    }
    // The WebGPU tracer switches the camera it is given to WebGPU [0, 1]
    // clip depth; the host WebGL renderer must get its own convention back.
    for (const cam of new Set([camera, viewer.camera].filter(Boolean))) {
      if ('coordinateSystem' in cam) {
        const prevCs = cam.coordinateSystem ?? WEBGL_COORDINATES;
        undo.push(() => {
          if (cam.coordinateSystem !== prevCs) {
            cam.coordinateSystem = prevCs;
            cam.updateProjectionMatrix?.();
          }
        });
      }
    }

    // 3. Fog is unsupported by both tracers; drop it for the session.
    if (scene.fog) {
      const fog = scene.fog;
      scene.fog = null;
      undo.push(() => {
        if (scene.fog === null) scene.fog = fog;
      });
    }

    // 4. Planar mirrors -> original physical material.
    const mirrors: any[] = viewer.planarMirrors?.mirrors ?? [];
    for (const rec of mirrors) {
      if (rec?.mesh && rec.originalMaterial && rec.mesh.material !== rec.originalMaterial) {
        const mesh = rec.mesh;
        const prev = mesh.material;
        const prevObr = mesh.onBeforeRender;
        mesh.material = rec.originalMaterial;
        undo.push(() => {
          if (mesh.material !== rec.originalMaterial) return;
          mesh.material = prev;
          mesh.onBeforeRender = prevObr;
        });
      }
    }

    // 5. Hide raster-only helpers + fill lights; strip PMREM envMaps & baked AO.
    const aoBaked = Boolean(
      viewer.gltf?.asset?.extras?.threeLiveAOBaked || scene.userData?.__tlAOBaked,
    );
    const seenMats = new Set<any>();
    const lights: any[] = [];
    const instanced: any[] = [];
    const emissive: Array<[any, any, number]> = [];
    const hide = (o: any, isLight: boolean) => {
      o.visible = false;
      undo.push(() => {
        if (o.visible === false) o.visible = true;
      });
      if (isLight) stats.hiddenLights++;
      else stats.hiddenObjects++;
    };
    scene.traverseVisible((o: any) => {
      if (o.isLight) {
        if (o.isHemisphereLight || o.isAmbientLight || o.isLightProbe) hide(o, true);
        else lights.push(o);
        return;
      }
      if (o.isLine || o.isPoints || o.isSprite || o.name === DAYLIGHT_SKY_NAME) {
        hide(o, false);
        return;
      }
      if (!o.isMesh) return;
      const mats = materialsOf(o);
      if (mats.length === 0 || mats.every(isRasterOnlyMaterial)) {
        hide(o, false);
        return;
      }
      if (o.isInstancedMesh) instanced.push(o);
      for (const m of mats) {
        // Every glowing mesh is a fixture candidate, even with shared materials.
        const eL = luminance(m.emissive) * (m.emissiveIntensity ?? 1);
        if (eL > 0.2 && !m.transparent && !o.isInstancedMesh) emissive.push([o, m, eL]);
        if (seenMats.has(m)) continue;
        seenMats.add(m);
        const envMap = m.envMap;
        const vc = m.vertexColors;
        const stripEnv = Boolean(envMap);
        const stripVc = Boolean(aoBaked && vc);
        if (stripEnv) {
          m.envMap = null;
          stats.strippedEnvMaps++;
        }
        if (stripVc) m.vertexColors = false;
        if (stripEnv || stripVc) {
          m.needsUpdate = true;
          undo.push(() => {
            if (stripEnv && m.envMap === null) m.envMap = envMap;
            if (stripVc && m.vertexColors === false) m.vertexColors = vc;
            m.needsUpdate = true;
          });
        }
      }
    });

    // 6. Flatten instancing for backends that ignore `instanceMatrix`.
    if (opts.flattenInstances) {
      for (const im of instanced) {
        const meshes = flattenInstancedMesh(im, C, viewer);
        if (!meshes.length) continue;
        for (const tm of meshes) scene.add(tm);
        im.visible = false;
        stats.flattenedInstances += im.count;
        undo.push(() => {
          for (const tm of meshes) scene.remove(tm);
          if (im.visible === false) im.visible = true;
        });
      }
    }

    // 7. Light budget for uniform light sampling (WebGPU light tree: unlimited).
    const maxLights = opts.maxLights ?? Infinity;
    const directional = lights.filter((l) => l.isDirectionalLight);
    const local = lights.filter((l) => !l.isDirectionalLight);
    const budget = Math.max(0, Math.floor(maxLights) - directional.length);
    if (Number.isFinite(maxLights) && local.length > budget) {
      const cp = camera?.getWorldPosition?.(new (camera.position.constructor)()) ?? camera?.position;
      const cd = camera?.getWorldDirection?.(new (camera.position.constructor)());
      const scored = local.map((l) => {
        const lp = l.getWorldPosition?.(new (l.position.constructor)()) ?? l.position;
        const dx = lp.x - (cp?.x ?? 0), dy = lp.y - (cp?.y ?? 0), dz = lp.z - (cp?.z ?? 0);
        const d2 = Math.max(0.25, dx * dx + dy * dy + dz * dz);
        const front = cd ? (dx * cd.x + dy * cd.y + dz * cd.z > 0 ? 2 : 1) : 1;
        return {l, score: (Math.max(0, l.intensity ?? 0) * front) / d2};
      });
      scored.sort((a, b) => b.score - a.score);
      for (let i = budget; i < scored.length; i++) {
        hide(scored[i].l, true);
        stats.culledLights++;
        stats.hiddenLights--;
      }
      stats.keptLights = directional.length + budget;
    } else {
      stats.keptLights = lights.length;
    }

    // 8. Emissive fixture proxies (opt-in; legacy WebGL backend has no
    // emissive NEE). The proxy sits just below the fixture so closed shades
    // don't occlude it.
    if (opts.emissiveLights && opts.PointLight) {
      emissive.sort((a, b) => b[2] - a[2]);
      for (const [o, m, eL] of emissive.slice(0, 16)) {
        const geo = o.geometry;
        if (!geo) continue;
        if (!geo.boundingBox) geo.computeBoundingBox?.();
        const bb = geo.boundingBox;
        if (!bb) continue;
        const e = o.matrixWorld.elements;
        const sx = (bb.max.x - bb.min.x) * Math.hypot(e[0], e[1], e[2]);
        const sy = (bb.max.y - bb.min.y) * Math.hypot(e[4], e[5], e[6]);
        const sz = (bb.max.z - bb.min.z) * Math.hypot(e[8], e[9], e[10]);
        const dims = [sx, sy, sz].sort((a, b) => b - a);
        const area = Math.max(1e-4, dims[0] * dims[1]);
        if (area > 1.5) continue; // Large glowing panels are well sampled by BSDF rays.
        const light = new opts.PointLight(m.emissive?.getHex?.() ?? 0xffffff, (eL * area) / 4, 0, 2);
        const cx = (bb.min.x + bb.max.x) / 2, cy = bb.min.y, cz = (bb.min.z + bb.max.z) / 2;
        light.position.set(
          e[0] * cx + e[4] * cy + e[8] * cz + e[12],
          e[1] * cx + e[5] * cy + e[9] * cz + e[13] - 0.02,
          e[2] * cx + e[6] * cy + e[10] * cz + e[14],
        );
        light.name = `__tl_pt_emissive_${o.name || 'mesh'}`;
        scene.add(light);
        light.updateMatrixWorld?.(true);
        stats.emissiveProxies++;
        undo.push(() => scene.remove(light));
      }
    }

    // 9. Physical equirect environment (+ background) replacing PMREM targets.
    const {tex, kind} = buildEnvironment(viewer, C['Texture'] ?? scene.environment?.constructor);
    stats.environment = kind;
    const prevEnv = scene.environment;
    const prevBg = scene.background;
    const prevInt = scene.environmentIntensity;
    let setEnv: any = prevEnv;
    let setBg: any = prevBg;
    if (tex) {
      if (tex.mapping !== EQUIRECT_MAPPING) {
        const prevMapping = tex.mapping;
        tex.mapping = EQUIRECT_MAPPING;
        tex.needsUpdate = true;
        undo.push(() => {
          tex.mapping = prevMapping;
          tex.needsUpdate = true;
        });
      }
      setEnv = tex;
      // Camera rays that escape (through windows, past the model) should see
      // the same sky/studio that lights the scene, unless a transparent
      // background was requested.
      if (opts.transparentBackground) setBg = null;
      else if (kind === 'daylight' || isCubeTexture(prevBg) || !prevBg) setBg = tex;
      const explicitEnv = viewer.gltf?.asset?.extras?.environmentIntensity;
      const hasExplicit = typeof explicitEnv === 'number' && Number.isFinite(explicitEnv) && Math.abs(explicitEnv - 1) > 1e-4;
      if (kind === 'studio' && !hasExplicit) scene.environmentIntensity = 1;
    } else {
      // No traceable replacement: never hand cube/PMREM textures to the
      // tracers (the legacy backend would try to convert them with shader
      // chunks the host build may not ship).
      if (isCubeTexture(prevEnv)) setEnv = null;
      if (isCubeTexture(prevBg) || opts.transparentBackground) setBg = null;
    }
    if (opts.transparentBackground && prevBg && !prevBg.isTexture) setBg = null;
    scene.environment = setEnv;
    scene.background = setBg;
    const setInt = scene.environmentIntensity;
    undo.push(() => {
      // Only revert what we still own: the host may have swapped the
      // environment (time of day, environment-image) mid-session.
      if (scene.environment === setEnv) scene.environment = prevEnv;
      if (scene.background === setBg) scene.background = prevBg;
      if (scene.environmentIntensity === setInt) scene.environmentIntensity = prevInt;
    });

    // 10. Geometry guard: tracers decorate host geometries in place (the
    // WebGPU backend adds `tangent` attributes, an index for non-indexed
    // geometry, and `boundsTree`s). Undo those so the raster pipeline and
    // later sessions see pristine data. (A non-indirect BVH build may reorder
    // existing index entries in place; that is visually lossless.)
    const geos = new Set<any>();
    const batched: any[] = [];
    scene.traverse((o: any) => {
      if (o.geometry?.attributes) geos.add(o.geometry);
      if (o.isBatchedMesh) batched.push(o);
    });
    const snaps = [...geos].map((g) => ({
      g,
      keys: new Set(Object.keys(g.attributes)),
      index: g.index,
      hadBT: Object.prototype.hasOwnProperty.call(g, 'boundsTree'),
      bt: g.boundsTree,
    }));
    const bsnaps = batched.map((o) => ({o, had: Object.prototype.hasOwnProperty.call(o, 'boundsTrees'), bts: o.boundsTrees}));
    undo.push(() => {
      for (const {g, keys, index, hadBT, bt} of snaps) {
        for (const k of Object.keys(g.attributes)) {
          if (!keys.has(k)) {
            if (typeof g.deleteAttribute === 'function') g.deleteAttribute(k);
            else delete g.attributes[k];
          }
        }
        if (!index && g.index) g.setIndex?.(null);
        if (hadBT) g.boundsTree = bt;
        else delete g.boundsTree;
      }
      for (const {o, had, bts} of bsnaps) {
        if (had) o.boundsTrees = bts;
        else delete o.boundsTrees;
      }
    });

    scene.updateMatrixWorld?.(true);
  } catch (err) {
    session.restore();
    throw err;
  }
  return session;
}
