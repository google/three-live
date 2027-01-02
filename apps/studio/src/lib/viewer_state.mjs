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
 * Shared pure viewer, solar, sidecar-merge, layer, history-display, and
 * bookmark state helpers driving `<ThreeLive>` reactive props uniformly across
 * Web, Android, and iOS.
 */

import {
  DEFAULT_TIME_OF_DAY,
  DEFAULT_VIEW_EXPOSURE,
  DEFAULT_VIEW_TONE_MAPPING,
  ROBOTICS_DEFAULT_VIEWER_CONFIG,
  localIsoDate,
} from './bridge_setup.mjs';
import {computeLayerState} from './layers.mjs';
import {RAMP_BASE_SHADOW_MAP_SIZE} from './quality_ramp.mjs';
import {computeSunHours, formatHour, localTzOffsetHours} from './solar.mjs';
import {asStr, batch, callHost, readBool, readNum, readStr, sctx, write} from './studio_store.mjs';

export function isNumericMood(raw) {
  const s = asStr(raw, '').trim();
  return Boolean(s) && /^-?\d+(\.\d+)?$/.test(s);
}

export function resolveDefaultFovBounds(cam, viewer) {
  const pick = (key) => {
    if (cam && cam[key] !== undefined && cam[key] !== null && asStr(cam[key], '').trim()) {
      return asStr(cam[key], '').trim();
    }
    if (viewer && viewer[key] !== undefined && viewer[key] !== null && asStr(viewer[key], '').trim()) {
      return asStr(viewer[key], '').trim();
    }
    return '';
  };
  return {minFov: pick('minFieldOfView'), maxFov: pick('maxFieldOfView')};
}

export function mergeSidecarOverGlbDefaults(glbDefaults, sidecar) {
  if (!glbDefaults || typeof glbDefaults !== 'object') return sidecar || null;
  if (!sidecar || typeof sidecar !== 'object') return glbDefaults;
  const out = {...glbDefaults, ...sidecar};
  if (glbDefaults.camera && sidecar.camera) {
    out.camera = {...glbDefaults.camera, ...sidecar.camera};
  }
  if (glbDefaults.viewer && sidecar.viewer) {
    out.viewer = {...glbDefaults.viewer, ...sidecar.viewer};
    if (glbDefaults.viewer.solar && sidecar.viewer.solar) {
      out.viewer.solar = {...glbDefaults.viewer.solar, ...sidecar.viewer.solar};
    }
  }
  return out;
}

/**
 * Merges `viewer.solar` (sidecar / bridge / GLB `extras.threeLive.viewer.solar`)
 * over raw GLB `extras.xr.solar` (matching `bridge/server.mjs`), preserving
 * `northYawDeg`-only overrides when `latitude` is omitted from `viewer.solar`.
 */
export function mergeSolarMeta(glbSolar, viewerSolar) {
  const g = glbSolar && typeof glbSolar === 'object' ? glbSolar : null;
  const v = viewerSolar && typeof viewerSolar === 'object' ? viewerSolar : null;
  if (!g && !v) return null;
  const merged = {...(g || {}), ...(v || {})};
  return Object.keys(merged).length > 0 ? merged : null;
}

export function finiteNumOrNull(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function clearSolarState() {
  write('solarLatitude', '');
  write('solarLongitude', '');
  write('northYaw', '');
  write('timeOfDayExpr', '');
  // Write `hasSolar` last so reactive consumers never observe stale coordinates.
  write('hasSolar', false);
}

/**
 * Applies solar coordinate overrides (including `northYawDeg`-only) without
 * defaulting unset `northYaw` to `0` or clobbering `hasSolar`.
 */
export function applySolarCoordOverrides(solar) {
  const s = solar && typeof solar === 'object' ? solar : null;
  const lat = s ? finiteNumOrNull(s.latitude) : null;
  const lon = s ? finiteNumOrNull(s.longitude) : null;
  const north = s
    ? finiteNumOrNull(s.northYawDeg !== undefined && s.northYawDeg !== null ? s.northYawDeg : s.northYaw)
    : null;
  write('solarLatitude', lat !== null ? String(lat) : '');
  write('solarLongitude', lon !== null ? String(lon) : '');
  write('northYaw', north !== null ? String(north) : '');
}

/**
 * Applies resolved solar ephemeris metadata into `StateStore`, keeping
 * `northYaw` optional (`''` when omitted) and writing `hasSolar` last.
 */
export function applySolarMeta(solar, preserveUserTime) {
  if (!solar || typeof solar !== 'object') return false;
  const lat = finiteNumOrNull(solar.latitude);
  const north = finiteNumOrNull(
    solar.northYawDeg !== undefined && solar.northYawDeg !== null ? solar.northYawDeg : solar.northYaw,
  );
  if (lat === null) {
    // Allow `northYawDeg`-only override without enabling the Sun UI.
    if (north !== null) {
      write('northYaw', String(north));
    }
    return false;
  }
  const lonVal = finiteNumOrNull(solar.longitude);
  const lon = lonVal !== null ? lonVal : 0;
  const tzCandidate = finiteNumOrNull(solar.tzOffsetHours !== undefined ? solar.tzOffsetHours : solar.tz);
  // When a scene specifies solar coordinates without an explicit timezone,
  // derive the offset from the site longitude (matching `daylight.ts`'s
  // `lon / 15` default) instead of the viewer's local browser timezone so
  // 12:00 stays solar noon at the building regardless of where it is opened.
  const lonTz = lonVal !== null ? Math.round(lonVal / 15) : null;
  const fallbackTz =
    tzCandidate !== null
      ? tzCandidate
      : lonTz !== null
        ? (lonTz === 0 ? 0 : lonTz)
        : localTzOffsetHours();
  const tz = preserveUserTime ? readNum('solarTz', fallbackTz) : fallbackTz;
  const fallbackDate = typeof solar.date === 'string' && solar.date.trim() ? solar.date.trim() : localIsoDate();
  const curDate = preserveUserTime ? readStr('solarDate', '').trim() : '';
  const dateStr = curDate || fallbackDate;
  const todCandidate = finiteNumOrNull(solar.timeOfDay);
  const fallbackTod = todCandidate !== null ? todCandidate : DEFAULT_TIME_OF_DAY;
  const tod = preserveUserTime ? readNum('timeOfDay', fallbackTod) : fallbackTod;
  const sun = computeSunHours(lat, lon, tz, dateStr);
  const prevExpr = preserveUserTime ? readStr('timeOfDayExpr', '').trim() : '';

  write('solarLatitude', String(lat));
  write('solarLongitude', String(lon));
  write('solarTz', tz);
  write('northYaw', north !== null ? String(north) : '');
  write('solarDate', dateStr);
  write('timeOfDay', tod);
  write('timeOfDayExpr', prevExpr || String(tod));
  write('timeOfDayLabel', formatHour(tod));
  write('sunriseHour', sun.sunrise);
  write('sunsetHour', sun.sunset);
  write('sunriseLabel', sun.sunriseLabel);
  write('sunsetLabel', sun.sunsetLabel);
  write('hasSolar', true);
  return true;
}

function fmtOptPosBound(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? String(v) : '';
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return '';
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? String(n) : '';
  }
  return '';
}

function fmtOptPosInt(v) {
  const n = finiteNumOrNull(v);
  if (n === null || n < 0) return '';
  return String(Math.round(n));
}

function fmtOptNum(v) {
  const n = finiteNumOrNull(v);
  return n === null ? '' : String(n);
}

export function normalizeViewerAmbientOcclusion(cfg, includeHeavy) {
  if (!includeHeavy || !cfg || typeof cfg !== 'object') {
    return {mode: 'off', intensity: '', radius: '', quality: 'auto'};
  }
  const rawMode = asStr(cfg.ambientOcclusion, '').trim().toLowerCase();
  const mode =
    rawMode === 'gtao' || rawMode === 'bake' || rawMode === 'auto' || rawMode === 'off'
      ? rawMode
      : 'off';
  const rawInt =
    cfg.ambientOcclusionIntensity === undefined ||
    cfg.ambientOcclusionIntensity === null ||
    cfg.ambientOcclusionIntensity === '' ||
    typeof cfg.ambientOcclusionIntensity === 'boolean'
      ? NaN
      : Number(cfg.ambientOcclusionIntensity);
  const intensity = Number.isFinite(rawInt) ? String(Math.max(0, Math.min(2, rawInt))) : '';
  const rawRadStr = asStr(cfg.ambientOcclusionRadius, '').trim().toLowerCase();
  const rawRad = !rawRadStr || rawRadStr === 'auto' ? NaN : Number(rawRadStr.replace(/m$/, ''));
  const radius =
    Number.isFinite(rawRad) && rawRad > 0 ? String(Math.max(0.05, Math.min(10, rawRad))) : '';
  const rawQ = asStr(cfg.ambientOcclusionQuality, '').trim().toLowerCase();
  const quality = rawQ === 'low' || rawQ === 'medium' || rawQ === 'high' ? rawQ : 'auto';
  return {mode, intensity, radius, quality};
}

/**
 * Syncs reactive `<ThreeLive>` viewer & solar state keys from `viewer` config
 * without overriding user-touched exposure/tone-mapping/bloom/mood or setting
 * deferred quality keys before `includeHeavy === true`.
 */
export function applyViewerState(viewer, includeHeavy, opts) {
  const cfg = viewer && typeof viewer === 'object' ? viewer : null;
  const o = opts || {};
  const ao = normalizeViewerAmbientOcclusion(cfg, includeHeavy);
  const expMin = fmtOptPosBound(cfg && cfg.exposureMin);
  const expMax = fmtOptPosBound(cfg && cfg.exposureMax);
  const expSpeed = fmtOptPosBound(cfg && cfg.exposureSpeed);
  const dlRaw = cfg && typeof cfg.daylightLamps === 'string' ? cfg.daylightLamps.trim().toLowerCase() : '';
  const daylightLamps =
    dlRaw === 'auto' || dlRaw === 'all-punctual' || dlRaw === 'on' || dlRaw === 'off' ? dlRaw : '';
  const maxActiveLocalLights = cfg ? fmtOptPosInt(cfg.maxActiveLocalLights) : '';
  const maxLocalShadowLights = cfg ? fmtOptPosInt(cfg.maxLocalShadowLights) : '';
  const hasBaseShadows = includeHeavy || sctx.platform === 'web';
  const smRaw = hasBaseShadows && cfg && typeof cfg.shadowMaps === 'string' ? cfg.shadowMaps.trim().toLowerCase() : '';
  const shadowMaps = smRaw === 'auto' || smRaw === 'pcf' || smRaw === 'off' ? smRaw : '';
  const rawSmSize = cfg ? fmtOptPosInt(cfg.shadowMapSize) : '';
  const shadowsOptedOut = smRaw === 'off' || (cfg && (cfg.shadowIntensity === 0 || cfg.shadowIntensity === '0'));
  const shadowMapSize = includeHeavy
    ? rawSmSize
    : sctx.platform === 'web' && !shadowsOptedOut
      ? String(rawSmSize ? Math.min(Number(rawSmSize), RAMP_BASE_SHADOW_MAP_SIZE) : RAMP_BASE_SHADOW_MAP_SIZE)
      : '';
  const bloomThreshold = includeHeavy && cfg ? fmtOptNum(cfg.bloomThreshold) : '';
  const bloomRadius = includeHeavy && cfg ? fmtOptNum(cfg.bloomRadius) : '';

  batch(() => {
    if (!sctx.userTouchedMood && !o.skipMood) {
      const nextMood = cfg && typeof cfg.mood === 'string' ? cfg.mood.trim() : '';
      if (readStr('viewMood', '').trim() !== nextMood) {
        write('viewMood', nextMood);
      }
    }
    if (!o.skipSolarCoords) {
      if (cfg && cfg.solar && typeof cfg.solar === 'object') {
        applySolarCoordOverrides(cfg.solar);
      } else if (!o.preserveSolarCoordsIfUnset && !readBool('hasSolar', false)) {
        write('solarLatitude', '');
        write('solarLongitude', '');
        write('northYaw', '');
      }
    }
    write('viewAmbientOcclusion', ao.mode);
    write('viewAmbientOcclusionIntensity', ao.intensity);
    write('viewAmbientOcclusionRadius', ao.radius);
    write('viewAmbientOcclusionQuality', ao.quality);
    write('viewExposureMin', expMin);
    write('viewExposureMax', expMax);
    write('viewExposureSpeed', expSpeed);
    write('viewDaylightLamps', daylightLamps);
    write('viewMaxActiveLocalLights', maxActiveLocalLights);
    write('viewMaxLocalShadowLights', maxLocalShadowLights);
    write('viewShadowMaps', shadowMaps);
    write('viewShadowMapSize', shadowMapSize);
    write('viewBloomThreshold', bloomThreshold);
    write('viewBloomRadius', bloomRadius);
    write('viewerAutoplay', Boolean(cfg && cfg.autoplay === true));

    if (!sctx.userTouchedView) {
      const isAutoExp =
        cfg && typeof cfg.exposure === 'string' && cfg.exposure.trim().toLowerCase() === 'auto';
      const nextExp =
        !isAutoExp && cfg && typeof cfg.exposure === 'number' && Number.isFinite(cfg.exposure)
          ? Math.max(0, cfg.exposure)
          : DEFAULT_VIEW_EXPOSURE;
      const nextExpAttr = isAutoExp ? 'auto' : String(nextExp);
      const nextTm =
        cfg && typeof cfg.toneMapping === 'string' && cfg.toneMapping.trim()
          ? cfg.toneMapping.trim()
          : DEFAULT_VIEW_TONE_MAPPING;
      const nextEnv =
        cfg && typeof cfg.environmentImage === 'string' ? cfg.environmentImage.trim() : '';
      const nextBloom =
        includeHeavy && cfg && typeof cfg.bloom === 'number' && Number.isFinite(cfg.bloom) && cfg.bloom > 0
          ? cfg.bloom
          : 0;
      write('viewExposure', nextExp);
      write('viewExposureAuto', Boolean(isAutoExp));
      write('viewExposureAttr', nextExpAttr);
      write('viewExposureLabel', isAutoExp ? 'Auto' : nextExp.toFixed(2));
      write('viewToneMapping', nextTm);
      write('viewEnvironmentImage', nextEnv);
      write('viewBloom', nextBloom);
      write('viewBloomLabel', nextBloom.toFixed(2));
    }
  });
}

export function resolveRoboticsFallbackViewerConfig(existingViewer, explicitConfig, glbCfg) {
  const expV = explicitConfig && explicitConfig.viewer ? explicitConfig.viewer : null;
  const glbV = glbCfg && glbCfg.viewer ? glbCfg.viewer : null;
  const hasExplicitLighting = Boolean(
    (expV && (expV.environmentImage || expV.toneMapping || expV.exposure !== undefined)) ||
      (glbV && (glbV.environmentImage || glbV.toneMapping || glbV.exposure !== undefined)),
  );
  if (hasExplicitLighting) return existingViewer;
  return {...ROBOTICS_DEFAULT_VIEWER_CONFIG, ...(existingViewer || {})};
}

export function resetViewStateKeys() {
  sctx.userTouchedView = false;
  batch(() => {
    write('viewerAutoplay', false);
    write('autoRotate', false);
    write('viewExposure', DEFAULT_VIEW_EXPOSURE);
    write('viewExposureAuto', false);
    write('viewExposureAttr', String(DEFAULT_VIEW_EXPOSURE));
    write('viewExposureLabel', DEFAULT_VIEW_EXPOSURE.toFixed(2));
    write('viewExposureMin', '');
    write('viewExposureMax', '');
    write('viewExposureSpeed', '');
    write('viewToneMapping', DEFAULT_VIEW_TONE_MAPPING);
    write('viewEnvironmentImage', '');
    write('viewBloom', 0);
    write('viewBloomLabel', '0.00');
    write('viewBloomThreshold', '');
    write('viewBloomRadius', '');
    write('viewDaylightLamps', '');
    write('viewShadowMaps', '');
    write('viewShadowMapSize', '');
    write('viewMaxActiveLocalLights', '');
    write('viewMaxLocalShadowLights', '');
    write('viewAmbientOcclusion', 'off');
    write('viewAmbientOcclusionIntensity', '');
    write('viewAmbientOcclusionRadius', '');
    write('viewAmbientOcclusionQuality', 'auto');
    write('explode', 0);
    write('explodeLabel', '0%');
    write('sectionAxis', 'none');
    write('sectionOffset', 0.5);
    write('sectionOffsetLabel', '50%');
    write('sectionFlipped', false);
    write('sectionCap', 'solid');
    write('sectionPlane', 'none');
    write('spatialMeasure', 'none');
    write('measureReadout', '');
    write('xrDepth', 'none');
    write('xrHands', 'none');
    write('arScale', 'auto');
    write('arPlacement', 'floor');
    write('roomPreview', false);
    write('phoneQrOpen', false);
  });
}

export function formatSizeReadout(size) {
  if (!Array.isArray(size) || size.length < 3) return '';
  const dx = Math.max(0, Number(size[0]));
  const dy = Math.max(0, Number(size[1]));
  const dz = Math.max(0, Number(size[2]));
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return '';
  const fmt = (m) => (m < 1 ? (m * 100).toFixed(1) + ' cm' : m.toFixed(2) + ' m');
  return fmt(dx) + ' × ' + fmt(dy) + ' × ' + fmt(dz);
}

export function formatXrTraitsSummary(traits) {
  if (!traits || typeof traits !== 'object') return {summary: '', physicsCount: 0};
  const n = (k) => {
    const v = Number(traits[k]);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  };
  const dyn = n('physicsDynamic');
  const stat = n('physicsStatic');
  const grab = n('grab');
  const scale = n('scale');
  const triggers = n('triggers');
  const passThrough = n('passThrough');
  const noCollider = n('noCollider');
  const parts = [];
  if (dyn > 0) parts.push(dyn + ' dynamic ' + (dyn === 1 ? 'body' : 'bodies'));
  if (stat > 0) parts.push(stat + ' static physics');
  if (grab > 0 && grab === scale) parts.push(grab + ' grabbable & scalable');
  else {
    if (grab > 0) parts.push(grab + ' grabbable');
    if (scale > 0) parts.push(scale + ' scalable');
  }
  if (triggers > 0) parts.push(triggers + ' ' + (triggers === 1 ? 'trigger' : 'triggers'));
  if (passThrough > 0) parts.push(passThrough + ' tap-through');
  if (noCollider > 0) parts.push(noCollider + ' non-colliding');
  return {summary: parts.join(' · '), physicsCount: dyn};
}

export function clearSceneXrState() {
  write('modelSize', '');
  write('xrTraitsSummary', '');
  write('xrPhysicsCount', 0);
}

export function applySceneXrTraits(traits) {
  const info = formatXrTraitsSummary(traits);
  write('xrTraitsSummary', info.summary);
  write('xrPhysicsCount', info.physicsCount);
}

export function refreshModelSizeFromBounds(boundsGen) {
  return callHost('threeLive.getBounds', {})
    .then((b) => {
      if (sctx.viewBoundsGen !== boundsGen || !readBool('hasModel', false)) return;
      const formatted = formatSizeReadout(b && b.size);
      if (formatted) {
        sctx.lastSceneBounds = b;
        write('modelSize', formatted);
      }
    })
    .catch(() => {});
}

export function applyLayerState(layers, hidden, solo, filter) {
  const patch = computeLayerState(layers, hidden, solo, filter);
  write('layerNames', patch.layerNames);
  write('hiddenLayerList', patch.hiddenLayerList);
  write('hiddenLayersStr', patch.hiddenLayersStr);
  write('soloLayer', patch.soloLayer);
  write('layerFilter', patch.layerFilter);
  write('visibleLayerCount', patch.visibleLayerCount);
  write('hiddenLayerCount', patch.hiddenLayerCount);
  write('layerRows', patch.layerRows);
  if (patch.closePopover) write('layersOpen', false);
}

function formatVersionDisplayLabel(label, summary) {
  const base = asStr(label, '').trim();
  const cleanSummary = asStr(summary, '').replace(/\s+/g, ' ').trim();
  if (!cleanSummary || cleanSummary === base) return base;
  return base ? base + ' · ' + cleanSummary : cleanSummary;
}

export function buildHistoryState(versions, activeVersionId) {
  const list = Array.isArray(versions) ? versions : [];
  const items = [];
  let activeLabel = '';
  for (let i = list.length - 1; i >= 0; i--) {
    const v = list[i];
    const id = asStr(v && v.id, '');
    const label = asStr(v && v.label, id);
    const summary = asStr(v && v.summary, '');
    const displayLabel = formatVersionDisplayLabel(label, summary);
    const active = Boolean(v && v.active);
    if (active && !activeLabel) activeLabel = displayLabel;
    items.push({id, label, summary, displayLabel, active});
  }
  if (!activeLabel && activeVersionId) {
    const hit = items.find((item) => item.id === activeVersionId);
    activeLabel = hit ? hit.displayLabel : String(activeVersionId);
  }
  if (!activeLabel && items.length > 0) activeLabel = items[0].displayLabel;
  return {historyItems: items, activeVersionLabel: activeLabel};
}

export function resolveUndoTargetId(versions) {
  const list = Array.isArray(versions) ? versions : [];
  const idx = list.findIndex((v) => v && v.active);
  if (idx < 0) return '';
  const cur = list[idx];
  const explicitParent = cur && typeof cur.parentId === 'string' ? cur.parentId.trim() : '';
  if (explicitParent && list.some((v) => v && v.id === explicitParent)) {
    return explicitParent;
  }
  if (cur && cur.parentId === null) return '';
  if (idx > 0 && list[idx - 1] && list[idx - 1].id) {
    return String(list[idx - 1].id);
  }
  return '';
}

export function syncBookmarkState(sceneList, savedList) {
  const sceneNames = Array.isArray(sceneList)
    ? sceneList.map((n) => asStr(n, '').trim()).filter(Boolean)
    : [];
  const saved = Array.isArray(savedList)
    ? savedList.filter((b) => b && typeof b === 'object' && asStr(b.name, '').trim())
    : [];
  sctx.sceneBookmarkNames = sceneNames;
  sctx.savedBookmarks = saved;
  const merged = [];
  const seen = new Set();
  for (let i = 0; i < sceneNames.length; i++) {
    const nm = sceneNames[i];
    if (!seen.has(nm)) {
      seen.add(nm);
      merged.push(nm);
    }
  }
  for (let i = 0; i < saved.length; i++) {
    const nm = asStr(saved[i].name, '').trim();
    if (!seen.has(nm)) {
      seen.add(nm);
      merged.push(nm);
    }
  }
  write('bookmarkNames', merged);
  write('hasBookmarks', merged.length > 0);
  write('savedBookmarkCount', saved.length);
  const active = readStr('activeBookmark', '').trim();
  if (active && !seen.has(active)) {
    write('activeBookmark', '');
  }
}
