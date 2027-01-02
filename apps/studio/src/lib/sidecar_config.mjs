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
 * Pure deterministic `<stem>.studio.json` sidecar URL derivation and strict
 * allowlist sanitization shared by Three-Live Studio's test suite (mirrored
 * standalone in `host_functions/{web,android,ios}`).
 *
 * Strictly drops bridge-only / local-execution fields (such as `buildCmd`,
 * `checkCmd`, `photorealCmd`, `photorealEndpoint`, `photorealApiKey`, `entry`,
 * `exports`, `corsOrigin`, `assetDir`, `watch`) and prototype-pollution keys.
 */

import {isStrictLoopbackHost, parseHttpUrl} from './url_utils.mjs';

export const SIDECAR_MAX_BYTES = 64 * 1024;
export const SIDECAR_TIMEOUT_MS = 8000;
export const SIDECAR_MAX_TITLE_LEN = 120;
export const SIDECAR_MAX_SUBTITLE_LEN = 200;

export const SIDECAR_CAMERA_KEYS = Object.freeze([
  'orbit',
  'target',
  'fieldOfView',
  'minFieldOfView',
  'maxFieldOfView',
  'minOrbit',
  'maxOrbit',
]);

/** Must stay in lockstep with `VIEWER_ATTR_MAP` keys in `host_functions/web/`. */
export const SIDECAR_VIEWER_ATTR_KEYS = Object.freeze([
  'shadowMaps',
  'shadowIntensity',
  'shadowSoftness',
  'shadowMapSize',
  'ambientOcclusion',
  'ambientOcclusionIntensity',
  'ambientOcclusionRadius',
  'ambientOcclusionQuality',
  'screenSpaceContactShadows',
  'screenSpaceContactShadowDistance',
  'screenSpaceContactShadowIntensity',
  'bloomThreshold',
  'bloomRadius',
  'exposureMin',
  'exposureMax',
  'exposureSpeed',
  'daylightLamps',
  'sky',
  'skyClouds',
  'iblNeutrality',
  'fog',
  'mood',
  'quality',
  'maxActiveLocalLights',
  'maxLocalShadowLights',
  'autoOpenDoors',
  'dragLook',
  'hoverRing',
  'collision',
  'collisionMaxMeshTris',
  'interactDistance',
  'minFieldOfView',
  'maxFieldOfView',
]);

export const SIDECAR_SOLAR_KEYS = Object.freeze([
  'latitude',
  'longitude',
  'northYawDeg',
]);

export const SIDECAR_RENDERER_VALUES = Object.freeze(['webgl2', 'webgpu', 'auto']);

const MODEL_EXT_RE = /[^/]+\.(glb|gltf|m?js)$/i;
const POSITIVE_NUMBER_VIEWER_KEYS = new Set(['exposureMin', 'exposureMax', 'exposureSpeed']);
const FINAL_EXT_RE = /\.(glb|gltf|m?js)$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasOwn(obj, key) {
  return Boolean(obj) && !FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key);
}

export function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Given a resolved `http:`/`https:` model URL ending in `.glb`, `.gltf`, `.js`,
 * or `.mjs` (case-insensitive), strips query/hash and replaces the final
 * extension with `.studio.json`. Returns `null` for `blob:`, `data:`, non-HTTP
 * schemes, empty stems, or unsupported extensions.
 */
export function deriveSidecarUrl(modelUrl, baseUrl) {
  const raw = String(modelUrl || '').trim();
  if (!raw) return null;
  const u = parseHttpUrl(raw, baseUrl);
  if (!u) return null;
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!MODEL_EXT_RE.test(u.pathname)) return null;
  const nextPath = u.pathname.replace(FINAL_EXT_RE, '.studio.json');
  return u.origin + nextPath;
}

/**
 * Strictly allowlists display-safe sidecar fields (`title`, `subtitle`,
 * `camera`, `viewer`). Returns a fresh plain object, or `null` when no allowed
 * fields are present.
 */
export function sanitizeSidecarConfig(raw, viewerAttrKeys = SIDECAR_VIEWER_ATTR_KEYS) {
  if (!isPlainObject(raw)) return null;
  const out = {};

  if (hasOwn(raw, 'title') && typeof raw.title === 'string') {
    const t = raw.title.trim().slice(0, SIDECAR_MAX_TITLE_LEN);
    if (t) out.title = t;
  }
  if (hasOwn(raw, 'subtitle') && typeof raw.subtitle === 'string') {
    const s = raw.subtitle.trim().slice(0, SIDECAR_MAX_SUBTITLE_LEN);
    if (s) out.subtitle = s;
  }

  if (hasOwn(raw, 'camera') && isPlainObject(raw.camera)) {
    const cam = {};
    let camCount = 0;
    for (const key of SIDECAR_CAMERA_KEYS) {
      if (!hasOwn(raw.camera, key)) continue;
      const v = raw.camera[key];
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed) {
          cam[key] = trimmed;
          camCount++;
        }
      }
    }
    if (camCount > 0) out.camera = cam;
  }

  if (hasOwn(raw, 'viewer') && isPlainObject(raw.viewer)) {
    const rv = raw.viewer;
    const viewer = {};
    let vCount = 0;
    for (const key of viewerAttrKeys) {
      if (!hasOwn(rv, key)) continue;
      const v = rv[key];
      if (POSITIVE_NUMBER_VIEWER_KEYS.has(key)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
          viewer[key] = v;
          vCount++;
        }
        continue;
      }
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed) {
          viewer[key] = trimmed;
          vCount++;
        }
      } else if (typeof v === 'number' && Number.isFinite(v)) {
        viewer[key] = v;
        vCount++;
      } else if (typeof v === 'boolean') {
        viewer[key] = v;
        vCount++;
      }
    }
    if (hasOwn(rv, 'renderer') && typeof rv.renderer === 'string') {
      const r = rv.renderer.trim().toLowerCase();
      if (SIDECAR_RENDERER_VALUES.includes(r)) {
        viewer.renderer = r;
        vCount++;
      }
    }
    if (hasOwn(rv, 'autoplay') && typeof rv.autoplay === 'boolean') {
      viewer.autoplay = rv.autoplay;
      vCount++;
    }
    if (hasOwn(rv, 'exposure')) {
      if (typeof rv.exposure === 'number' && Number.isFinite(rv.exposure)) {
        viewer.exposure = Math.max(0, rv.exposure);
        vCount++;
      } else if (typeof rv.exposure === 'string' && rv.exposure.trim().toLowerCase() === 'auto') {
        viewer.exposure = 'auto';
        vCount++;
      }
    }
    if (hasOwn(rv, 'toneMapping') && typeof rv.toneMapping === 'string') {
      const tm = rv.toneMapping.trim();
      if (tm) {
        viewer.toneMapping = tm;
        vCount++;
      }
    }
    if (hasOwn(rv, 'environmentImage') && typeof rv.environmentImage === 'string') {
      const rawEnv = rv.environmentImage;
      if (!/[\x00-\x1f\x7f\\]|[^\x20-\x7e]/.test(rawEnv)) {
        const envStr = rawEnv.trim();
        const envLower = envStr.toLowerCase();
        if (envLower === 'neutral' || envLower === 'legacy') {
          viewer.environmentImage = envLower;
          vCount++;
        } else if (envStr && !/\s/.test(envStr)) {
          const u = parseHttpUrl(envStr);
          if (u && (u.protocol === 'https:' || (u.protocol === 'http:' && isStrictLoopbackHost(u.hostname)))) {
            viewer.environmentImage = u.href;
            vCount++;
          }
        }
      }
    }
    if (hasOwn(rv, 'bloom') && typeof rv.bloom === 'number' && Number.isFinite(rv.bloom)) {
      viewer.bloom = rv.bloom;
      vCount++;
    }
    if (hasOwn(rv, 'solar') && isPlainObject(rv.solar)) {
      const solar = {};
      let sCount = 0;
      for (const sk of SIDECAR_SOLAR_KEYS) {
        if (!hasOwn(rv.solar, sk)) continue;
        const sv = rv.solar[sk];
        if (typeof sv === 'number' && Number.isFinite(sv)) {
          solar[sk] = sv;
          sCount++;
        }
      }
      if (sCount > 0) {
        viewer.solar = solar;
        vCount++;
      }
    }
    if (vCount > 0) out.viewer = viewer;
  }

  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Converts a sanitized/raw `scenes[0].extras.threeLive` object (which uses
 * `cameraOptions` with `cameraOrbit`/`cameraTarget`/`minCameraOrbit`/
 * `maxCameraOrbit`) into the canonical sidecar shape (`{title, subtitle,
 * camera, viewer}`), strictly sanitized via `sanitizeSidecarConfig`.
 */
export function sanitizeSceneThreeLiveToSidecar(raw, viewerAttrKeys = SIDECAR_VIEWER_ATTR_KEYS) {
  if (!isPlainObject(raw)) return null;
  const adapted = {};
  if (hasOwn(raw, 'title')) adapted.title = raw.title;
  if (hasOwn(raw, 'subtitle')) adapted.subtitle = raw.subtitle;
  if (hasOwn(raw, 'viewer')) adapted.viewer = raw.viewer;
  if (hasOwn(raw, 'cameraOptions') && isPlainObject(raw.cameraOptions)) {
    const co = raw.cameraOptions;
    const cam = {};
    if (hasOwn(co, 'cameraOrbit')) cam.orbit = co.cameraOrbit;
    if (hasOwn(co, 'cameraTarget')) cam.target = co.cameraTarget;
    if (hasOwn(co, 'fieldOfView')) cam.fieldOfView = co.fieldOfView;
    if (hasOwn(co, 'minFieldOfView')) cam.minFieldOfView = co.minFieldOfView;
    if (hasOwn(co, 'maxFieldOfView')) cam.maxFieldOfView = co.maxFieldOfView;
    if (hasOwn(co, 'minCameraOrbit')) cam.minOrbit = co.minCameraOrbit;
    if (hasOwn(co, 'maxCameraOrbit')) cam.maxOrbit = co.maxCameraOrbit;
    adapted.camera = cam;
  }
  return sanitizeSidecarConfig(adapted, viewerAttrKeys);
}
