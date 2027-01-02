/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Shared types and strict display-safe allowlist sanitizer for
 * `scenes[0].extras.threeLive` (authored via `scene.userData.threeLive`).
 *
 * Mirrors `apps/studio/src/sidecar_config.mjs`: drops all bridge-only,
 * execution, and credential keys (`entry`, `buildCmd`, `checkCmd`,
 * `photorealCmd`, `photorealApiKey`, `photorealEndpoint`, `exports`, `watch`,
 * `corsOrigin`, etc.) as well as prototype-pollution keys.
 */

export interface SceneCameraOptionsExtra {
  cameraOrbit?: string;
  cameraTarget?: string;
  fieldOfView?: string;
  minFieldOfView?: string;
  maxFieldOfView?: string;
  minCameraOrbit?: string;
  maxCameraOrbit?: string;
  autoRotate?: boolean;
  rotationPerSecond?: string;
  cameraControls?: boolean;
  disablePan?: boolean;
  disableZoom?: boolean;
}

export interface SceneSolarExtra {
  latitude?: number;
  longitude?: number;
  northYawDeg?: number;
}

export interface SceneViewerExtra {
  [key: string]: string | number | boolean | SceneSolarExtra | undefined;
  renderer?: 'webgl2' | 'webgpu' | 'auto';
  autoplay?: boolean;
  exposure?: number | 'auto';
  toneMapping?: string;
  bloom?: number;
  solar?: SceneSolarExtra;
}

export interface SceneThreeLiveExtra {
  title?: string;
  subtitle?: string;
  cameraOptions?: SceneCameraOptionsExtra;
  viewer?: SceneViewerExtra;
  bookmarks?: unknown[];
}

export const THREE_LIVE_MAX_TITLE_LEN = 120;
export const THREE_LIVE_MAX_SUBTITLE_LEN = 200;

/** Must stay in lockstep with `SIDECAR_VIEWER_ATTR_KEYS` in `apps/studio/src/sidecar_config.mjs`. */
export const SCENE_VIEWER_ATTR_KEYS: readonly string[] =
  'shadowMaps shadowIntensity shadowSoftness shadowMapSize ambientOcclusion ambientOcclusionIntensity ambientOcclusionRadius ambientOcclusionQuality screenSpaceContactShadows screenSpaceContactShadowDistance screenSpaceContactShadowIntensity bloomThreshold bloomRadius exposureMin exposureMax exposureSpeed daylightLamps sky skyClouds iblNeutrality fog mood quality maxActiveLocalLights maxLocalShadowLights autoOpenDoors dragLook hoverRing collision collisionMaxMeshTris interactDistance minFieldOfView maxFieldOfView'.split(
    ' ',
  );

const CAM_STR_KEYS =
  'cameraOrbit cameraTarget fieldOfView minFieldOfView maxFieldOfView minCameraOrbit maxCameraOrbit rotationPerSecond'.split(
    ' ',
  );
const CAM_BOOL_KEYS = 'autoRotate cameraControls disablePan disableZoom'.split(' ');
const POS_NUM_KEYS = new Set(['exposureMin', 'exposureMax', 'exposureSpeed']);
const RENDERER_VALUES = new Set(['webgl2', 'webgpu', 'auto']);
const SOLAR_KEYS = ['latitude', 'longitude', 'northYawDeg'] as const;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return !FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  if (proto === Object.prototype || proto === null) return true;
  // Accept plain objects created inside another JS realm (e.g. Node `vm`).
  return (
    Object.getPrototypeOf(proto) === null &&
    (proto as {constructor?: {name?: unknown}}).constructor?.name === 'Object'
  );
}

export function camelToKebabAttr(key: string): string {
  return key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
}

export function sanitizeSceneCameraOptions(raw: unknown): SceneCameraOptionsExtra | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const k of CAM_STR_KEYS) {
    if (!hasOwn(raw, k)) continue;
    const v = raw[k];
    if (typeof v === 'string') {
      const t = v.trim();
      if (t) {
        out[k] = t;
        count++;
      }
    }
  }
  for (const k of CAM_BOOL_KEYS) {
    if (!hasOwn(raw, k)) continue;
    const v = raw[k];
    if (typeof v === 'boolean') {
      out[k] = v;
      count++;
    }
  }
  return count > 0 ? (out as SceneCameraOptionsExtra) : undefined;
}

export function sanitizeSceneViewer(raw: unknown): SceneViewerExtra | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const k of SCENE_VIEWER_ATTR_KEYS) {
    if (!hasOwn(raw, k)) continue;
    const v = raw[k];
    if (POS_NUM_KEYS.has(k)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out[k] = v;
        count++;
      }
      continue;
    }
    if (typeof v === 'string') {
      const t = v.trim();
      if (t) {
        out[k] = t;
        count++;
      }
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
      count++;
    } else if (typeof v === 'boolean') {
      out[k] = v;
      count++;
    }
  }
  if (hasOwn(raw, 'renderer') && typeof raw.renderer === 'string') {
    const r = raw.renderer.trim().toLowerCase();
    if (RENDERER_VALUES.has(r)) {
      out.renderer = r;
      count++;
    }
  }
  if (hasOwn(raw, 'autoplay') && typeof raw.autoplay === 'boolean') {
    out.autoplay = raw.autoplay;
    count++;
  }
  if (hasOwn(raw, 'exposure')) {
    const ev = raw.exposure;
    if (typeof ev === 'number' && Number.isFinite(ev)) {
      out.exposure = Math.max(0, ev);
      count++;
    } else if (typeof ev === 'string' && ev.trim().toLowerCase() === 'auto') {
      out.exposure = 'auto';
      count++;
    }
  }
  if (hasOwn(raw, 'toneMapping') && typeof raw.toneMapping === 'string') {
    const tm = raw.toneMapping.trim();
    if (tm) {
      out.toneMapping = tm;
      count++;
    }
  }
  if (hasOwn(raw, 'bloom') && typeof raw.bloom === 'number' && Number.isFinite(raw.bloom)) {
    out.bloom = raw.bloom;
    count++;
  }
  if (hasOwn(raw, 'solar') && isPlainObject(raw.solar)) {
    const solar: SceneSolarExtra = {};
    let sCount = 0;
    for (const sk of SOLAR_KEYS) {
      if (!hasOwn(raw.solar, sk)) continue;
      const sv = raw.solar[sk];
      if (typeof sv === 'number' && Number.isFinite(sv)) {
        solar[sk] = sv;
        sCount++;
      }
    }
    if (sCount > 0) {
      out.solar = solar;
      count++;
    }
  }
  return count > 0 ? (out as SceneViewerExtra) : undefined;
}

export function sanitizeSceneThreeLiveExtra(raw: unknown): SceneThreeLiveExtra | null {
  if (!isPlainObject(raw)) return null;
  const out: SceneThreeLiveExtra = {};
  if (hasOwn(raw, 'title') && typeof raw.title === 'string') {
    const t = raw.title.trim().slice(0, THREE_LIVE_MAX_TITLE_LEN);
    if (t) out.title = t;
  }
  if (hasOwn(raw, 'subtitle') && typeof raw.subtitle === 'string') {
    const s = raw.subtitle.trim().slice(0, THREE_LIVE_MAX_SUBTITLE_LEN);
    if (s) out.subtitle = s;
  }
  if (hasOwn(raw, 'cameraOptions')) {
    const cam = sanitizeSceneCameraOptions(raw.cameraOptions);
    if (cam) out.cameraOptions = cam;
  }
  if (hasOwn(raw, 'viewer')) {
    const viewer = sanitizeSceneViewer(raw.viewer);
    if (viewer) out.viewer = viewer;
  }
  return Object.keys(out).length > 0 ? out : null;
}
