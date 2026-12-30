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

import {computeLayerState} from '../../lib/layers.mjs';
import {computeSunHours, formatHour, localTzOffsetHours} from '../../lib/solar.mjs';
import {
  DEFAULT_SHADOW_INTENSITY,
  DEFAULT_TIME_OF_DAY,
  DEFAULT_VIEW_EXPOSURE,
  DEFAULT_VIEW_TONE_MAPPING,
  DEFERRED_QUALITY_KEYS,
  VIEWER_ATTR_MAP,
} from './constants.ts';
import {clearRoomPreview} from './room_preview.ts';
import {batch, ctx, read, rt, write} from './state.ts';
import {localIsoDate} from './utils.ts';

export function viewportElement() {
  return document.querySelector('three-live') || document.getElementById('studio_viewport');
}

export function isViewportEvent(ev) {
  if (!ev) return false;
  if (typeof ev.composedPath === 'function') {
    const path = ev.composedPath();
    for (let i = 0; i < path.length; i++) {
      const n = path[i];
      if (n && n.tagName && String(n.tagName).toLowerCase() === 'three-live') return true;
    }
    return false;
  }
  const t = ev.target;
  return Boolean(t && t.closest && t.closest('three-live'));
}

export function isViewportLoaded(el) {
  return Boolean(el && (el.loaded || el.isModelLoaded));
}

export function setAttrIfChanged(el, attr, value) {
  const next = String(value);
  if (el.getAttribute(attr) !== next) el.setAttribute(attr, next);
}

function removeAttrIfPresent(el, attr) {
  if (el.hasAttribute(attr)) el.removeAttribute(attr);
}

export function cancelSafetyReveal() {
  ctx.safetyRevealGen += 1;
  if (ctx.safetyTimer) {
    clearTimeout(ctx.safetyTimer);
    ctx.safetyTimer = null;
  }
}

function normalizeViewerAmbientOcclusion(cfg, includeHeavy) {
  if (!includeHeavy || !cfg || typeof cfg !== 'object') {
    return {mode: 'off', intensity: '', radius: '', quality: 'auto'};
  }
  const rawMode = String(cfg.ambientOcclusion ?? '').trim().toLowerCase();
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
  const rawRadStr = String(cfg.ambientOcclusionRadius ?? '').trim().toLowerCase();
  const rawRad =
    !rawRadStr || rawRadStr === 'auto' ? NaN : Number(rawRadStr.replace(/m$/, ''));
  const radius =
    Number.isFinite(rawRad) && rawRad > 0 ? String(Math.max(0.05, Math.min(10, rawRad))) : '';
  const rawQ = String(cfg.ambientOcclusionQuality ?? '').trim().toLowerCase();
  const quality = rawQ === 'low' || rawQ === 'medium' || rawQ === 'high' ? rawQ : 'auto';
  return {mode, intensity, radius, quality};
}

export function normalizeSolarMood(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s || s === 'off' || s === 'none' || s === 'false' || /^-?\d+(\.\d+)?$/.test(s)) return '';
  return /^[a-z][a-z0-9_-]{0,31}$/.test(s) ? s : '';
}

export function isNumericMood(raw) {
  const s = String(raw ?? '').trim();
  return Boolean(s) && /^-?\d+(\.\d+)?$/.test(s);
}

export function activeNamedMood(fallback) {
  const cur = String(read('viewMood', '') || '').trim();
  if (cur && !isNumericMood(cur)) return cur;
  return String(fallback || '').trim();
}

export function applyViewerAttrs(viewer, el, includeHeavy) {
  const target = el || viewportElement();
  if (!target) return;
  const cfg = viewer && typeof viewer === 'object' ? viewer : null;
  const wantAutoplay = Boolean(cfg && cfg.autoplay === true);
  if (wantAutoplay) {
    setAttrIfChanged(target, 'autoplay', '');
  } else {
    removeAttrIfPresent(target, 'autoplay');
    if (typeof target.pause === 'function') {
      try {
        target.pause();
      } catch {
        // Ignore if viewer not ready.
      }
    }
  }
  const isMaterialized = Boolean(
    target.tagName && String(target.tagName).toLowerCase() === 'three-live',
  );
  if (isMaterialized && ctx.defaultRendererAttr === null) {
    ctx.defaultRendererAttr = String(target.getAttribute('renderer') || '')
      .trim()
      .toLowerCase();
  }
  if (isMaterialized) {
    const desiredRenderer =
      cfg && cfg.renderer ? String(cfg.renderer).trim().toLowerCase() : '';
    if (
      desiredRenderer === 'webgl2' ||
      desiredRenderer === 'webgpu' ||
      desiredRenderer === 'auto'
    ) {
      // Stay on webgl2 when the browser/loader fell back from webgpu so we
      // never trigger a redundant rehydration or missing-bundle warning.
      const nextRenderer =
        desiredRenderer === 'webgpu' && ctx.defaultRendererAttr === 'webgl2'
          ? 'webgl2'
          : desiredRenderer;
      setAttrIfChanged(target, 'renderer', nextRenderer);
    } else if (ctx.defaultRendererAttr) {
      setAttrIfChanged(target, 'renderer', ctx.defaultRendererAttr);
    }
  }
  for (const [key, attr] of Object.entries(VIEWER_ATTR_MAP)) {
    // Keep `mood`, `exposureMin`/`Max`/`Speed`, and `min/maxFieldOfView` in
    // VIEWER_ATTR_MAP for sidecar allowlisting, but drive them via validated
    // state / `applyCameraAttrs` so `onSceneLoaded` cannot strip an active
    // solar mood preset, write raw non-numeric exposure bounds, or wipe FOV
    // bounds sourced from `cameraOptions` / Frame lens controls.
    if (
      key === 'mood' ||
      key === 'exposureMin' ||
      key === 'exposureMax' ||
      key === 'exposureSpeed' ||
      key === 'minFieldOfView' ||
      key === 'maxFieldOfView'
    ) continue;
    if (!cfg || (!includeHeavy && DEFERRED_QUALITY_KEYS.has(key))) {
      removeAttrIfPresent(target, attr);
      continue;
    }
    const val = cfg[key];
    if (val === undefined || val === null || val === '') {
      removeAttrIfPresent(target, attr);
    } else if (typeof val === 'boolean') {
      if (val) setAttrIfChanged(target, attr, 'true');
      else removeAttrIfPresent(target, attr);
    } else {
      setAttrIfChanged(target, attr, val);
    }
  }
  if (includeHeavy) {
    // Match Android/iOS (`shadowMapsMode = "auto"`) and DEMO_VIEWER_CONFIG:
    // Web defaults `shadowIntensity` to 0 (disabling shadow maps completely),
    // which lets directional sunlight pass through walls on standalone GLBs
    // and scripts unless a scene explicitly opts out with `shadowIntensity: 0`
    // or `shadowMaps: "off"`.
    const sm = cfg && typeof cfg.shadowMaps === 'string' ? cfg.shadowMaps.trim().toLowerCase() : '';
    const si = cfg ? cfg.shadowIntensity : undefined;
    const hasExplicitSi = si !== undefined && si !== null && si !== '';
    if (sm !== 'off' && !hasExplicitSi) {
      setAttrIfChanged(target, 'shadow-intensity', DEFAULT_SHADOW_INTENSITY);
    }
  }
  if (!ctx.userTouchedMood) {
    const nextMood = cfg && typeof cfg.mood === 'string' ? cfg.mood.trim() : '';
    write('viewMood', nextMood);
  }
  const s = cfg && cfg.solar && typeof cfg.solar === 'object' ? cfg.solar : null;
  const solarEntries = [
    ['solar-latitude', s && s.latitude],
    ['solar-longitude', s && s.longitude],
    ['north-yaw', s && s.northYawDeg],
  ];
  for (const [attr, val] of solarEntries) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      setAttrIfChanged(target, attr, val);
    } else {
      removeAttrIfPresent(target, attr);
    }
  }
  const fmtOptBound = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? String(v) : '';
    if (typeof v === 'string') {
      const s = v.trim();
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return '';
      const n = Number(s);
      return Number.isFinite(n) && n > 0 ? String(n) : '';
    }
    return '';
  };
  const nextExpMin = fmtOptBound(cfg && cfg.exposureMin);
  const nextExpMax = fmtOptBound(cfg && cfg.exposureMax);
  const nextExpSpeed = fmtOptBound(cfg && cfg.exposureSpeed);
  const nextAo = normalizeViewerAmbientOcclusion(cfg, includeHeavy);
  batch(() => {
    write('viewAmbientOcclusion', nextAo.mode);
    write('viewAmbientOcclusionIntensity', nextAo.intensity);
    write('viewAmbientOcclusionRadius', nextAo.radius);
    write('viewAmbientOcclusionQuality', nextAo.quality);
    write('viewExposureMin', nextExpMin);
    write('viewExposureMax', nextExpMax);
    write('viewExposureSpeed', nextExpSpeed);
  });
  if (nextExpMin) setAttrIfChanged(target, 'exposure-min', nextExpMin);
  else removeAttrIfPresent(target, 'exposure-min');
  if (nextExpMax) setAttrIfChanged(target, 'exposure-max', nextExpMax);
  else removeAttrIfPresent(target, 'exposure-max');
  if (nextExpSpeed) setAttrIfChanged(target, 'exposure-speed', nextExpSpeed);
  else removeAttrIfPresent(target, 'exposure-speed');
  if (!ctx.userTouchedView) {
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
    const nextBloom =
      includeHeavy && cfg && typeof cfg.bloom === 'number' && Number.isFinite(cfg.bloom) && cfg.bloom > 0
        ? cfg.bloom
        : 0;
    batch(() => {
      write('viewExposure', nextExp);
      write('viewExposureAuto', Boolean(isAutoExp));
      write('viewExposureAttr', nextExpAttr);
      write('viewExposureLabel', isAutoExp ? 'Auto' : nextExp.toFixed(2));
      write('viewToneMapping', nextTm);
      write('viewBloom', nextBloom);
      write('viewBloomLabel', nextBloom.toFixed(2));
    });
    setAttrIfChanged(target, 'exposure', nextExpAttr);
    setAttrIfChanged(target, 'tone-mapping', nextTm);
    if (nextBloom > 0) setAttrIfChanged(target, 'bloom', nextBloom);
    else removeAttrIfPresent(target, 'bloom');
  }
}

export function formatBoundsReadout(tl) {
  const b = tl && tl.viewer && tl.viewer.bounds;
  if (b && b.min && b.min.length >= 3 && b.max && b.max.length >= 3) {
    const dx = Math.max(0, Number(b.max[0]) - Number(b.min[0]));
    const dy = Math.max(0, Number(b.max[1]) - Number(b.min[1]));
    const dz = Math.max(0, Number(b.max[2]) - Number(b.min[2]));
    if (Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz)) {
      const fmtDim = (m) => (m < 1 ? (m * 100).toFixed(1) + ' cm' : m.toFixed(2) + ' m');
      return fmtDim(dx) + ' × ' + fmtDim(dy) + ' × ' + fmtDim(dz);
    }
  }
  return '';
}

export function resetViewState(reapplyConfig) {
  ctx.userTouchedView = false;
  batch(() => {
    write('autoRotate', false);
    write('viewExposure', DEFAULT_VIEW_EXPOSURE);
    write('viewExposureAuto', false);
    write('viewExposureAttr', String(DEFAULT_VIEW_EXPOSURE));
    write('viewExposureLabel', DEFAULT_VIEW_EXPOSURE.toFixed(2));
    write('viewExposureMin', '');
    write('viewExposureMax', '');
    write('viewExposureSpeed', '');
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
    write('roomPreview', false);
    write('phoneQrOpen', false);
  });
  clearRoomPreview();
  if (reapplyConfig) {
    applyViewerAttrs(ctx.lastViewerConfig, null, isViewportLoaded(viewportElement()));
  } else {
    const vp = viewportElement();
    if (vp) {
      removeAttrIfPresent(vp, 'exposure-min');
      removeAttrIfPresent(vp, 'exposure-max');
      removeAttrIfPresent(vp, 'exposure-speed');
    }
  }
}

export function resetCameraToDefault() {
  const defOrbit = String(read('defaultCameraOrbit', ''));
  const defTarget = String(read('defaultCameraTarget', ''));
  const defFov = String(read('defaultFieldOfView', ''));
  const defMinFov = String(read('defaultMinFieldOfView', ''));
  const defMaxFov = String(read('defaultMaxFieldOfView', ''));
  ctx.lastCameraTarget = defTarget || ctx.sceneDefaultTarget;
  ctx.lastWalkPitchDeg = NaN;
  clearSelection();
  batch(() => {
    write('navigation', 'orbit');
    write('pinnedCameraOrbit', defOrbit);
    write('pinnedCameraTarget', defTarget);
    write('minFieldOfView', defMinFov);
    write('maxFieldOfView', defMaxFov);
    write('fieldOfView', defFov);
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('frameLensMm', 0);
    write('frameIsLevel', false);
    write('cameraResetKey', Number(read('cameraResetKey', 0)) + 1);
  });
  const tl = viewportElement();
  rt.syncWebLensShiftAttr(tl, 0);
  if (tl) {
    if (defMinFov) setAttrIfChanged(tl, 'min-field-of-view', defMinFov);
    else removeAttrIfPresent(tl, 'min-field-of-view');
    if (defMaxFov) setAttrIfChanged(tl, 'max-field-of-view', defMaxFov);
    else removeAttrIfPresent(tl, 'max-field-of-view');
  }
  if (tl && typeof tl.resetTurntableRotation === 'function') {
    try {
      tl.resetTurntableRotation(0);
    } catch {
      // Ignore if viewer not ready.
    }
  }
  if (defOrbit || defTarget || defFov || defMinFov || defMaxFov) {
    applyCameraAttrs({
      orbit: defOrbit,
      target: defTarget,
      minFieldOfView: defMinFov,
      maxFieldOfView: defMaxFov,
      fieldOfView: defFov,
    });
  }
}

export function computeSectionPlaneValue(axis, normOffset, flipped = false) {
  const t = Math.max(0, Math.min(1, Number(normOffset)));
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
    return {spec: 'none', label: '50%'};
  }
  const signedAxis = flipped ? '-' + axis : axis;
  const tl = viewportElement();
  try {
    const center = tl && typeof tl.getBoundingBoxCenter === 'function' ? tl.getBoundingBoxCenter() : null;
    const dims = tl && typeof tl.getDimensions === 'function' ? tl.getDimensions() : null;
    const c = center ? Number(center[axis]) : NaN;
    const d = dims ? Number(dims[axis]) : NaN;
    if (Number.isFinite(c) && Number.isFinite(d) && d > 1e-4) {
      const minV = c - d * 0.5;
      const val = minV + t * d;
      return {spec: signedAxis + ':' + val.toFixed(3), label: val.toFixed(2) + ' m'};
    }
  } catch {
    // Fall back to model-midpoint bare axis or normalized offset.
  }
  if (Math.abs(t - 0.5) < 0.005) {
    return {spec: signedAxis, label: '50%'};
  }
  const fallbackVal = (t - 0.5) * 10;
  return {spec: signedAxis + ':' + fallbackVal.toFixed(2), label: Math.round(t * 100) + '%'};
}

export function ensureCameraOutsideRoomForAutoRotate() {
  const tl = viewportElement();
  if (!tl) return;
  const viewer = tl.viewer;
  if (!viewer || typeof viewer.isAutoRotateBlockedByBounds !== 'function') return;
  if (!viewer.isAutoRotateBlockedByBounds()) return;
  try {
    const dims = typeof tl.getDimensions === 'function' ? tl.getDimensions() : null;
    const center = typeof tl.getBoundingBoxCenter === 'function' ? tl.getBoundingBoxCenter() : null;
    const orbit = typeof tl.getCameraOrbit === 'function' ? tl.getCameraOrbit() : null;
    if (!dims || !center) return;
    const halfDiag = Math.hypot(Number(dims.x) || 0, Number(dims.z) || 0) * 0.5;
    if (!Number.isFinite(halfDiag) || halfDiag <= 0) return;
    const thetaDeg = orbit && Number.isFinite(orbit.theta) ? (orbit.theta * 180) / Math.PI : 0;
    const rawPhiDeg = orbit && Number.isFinite(orbit.phi) ? (orbit.phi * 180) / Math.PI : 70;
    const phiDeg = Math.max(20, Math.min(76, rawPhiDeg));
    const sinPhi = Math.max(0.3, Math.sin((phiDeg * Math.PI) / 180));
    const minRadius = Math.max(
      orbit && Number.isFinite(orbit.radius) ? orbit.radius : 0,
      (halfDiag + 0.6) / sinPhi,
    );
    // Use transient viewer camera setters so `initialTheta`/`initialPhi`/
    // `initialDistance` (and `initialCustomTarget`) stay untouched and Reset
    // still returns to the scene's original framing on demos and local GLBs.
    if (typeof viewer.setTarget === 'function' && typeof viewer.setCamera === 'function') {
      viewer.setTarget(Number(center.x), Number(center.y), Number(center.z));
      viewer.setCamera(thetaDeg, phiDeg, minRadius);
      if (typeof viewer.jumpCameraToGoal === 'function') viewer.jumpCameraToGoal();
    }
  } catch {
    // Ignore if camera API is not yet ready.
  }
}

export function applyCameraAttrs(cam, el) {
  if (!cam || typeof cam !== 'object') return;
  const target = el || viewportElement();
  if (!target) return;
  if (cam.minFieldOfView) target.setAttribute('min-field-of-view', String(cam.minFieldOfView));
  if (cam.maxFieldOfView) target.setAttribute('max-field-of-view', String(cam.maxFieldOfView));
  if (cam.fieldOfView) target.setAttribute('field-of-view', String(cam.fieldOfView));
  if (cam.orbit) target.setAttribute('camera-orbit', String(cam.orbit));
  if (cam.target) target.setAttribute('camera-target', String(cam.target));
  if (cam.minOrbit) target.setAttribute('min-camera-orbit', String(cam.minOrbit));
  if (cam.maxOrbit) target.setAttribute('max-camera-orbit', String(cam.maxOrbit));
}

export function clearCameraAttrs(el) {
  const target = el || viewportElement();
  if (!target) return;
  for (const attr of [
    'camera-orbit',
    'camera-target',
    'field-of-view',
    'camera-lens-shift',
    'min-field-of-view',
    'max-field-of-view',
    'min-camera-orbit',
    'max-camera-orbit',
  ]) {
    if (target.hasAttribute(attr)) target.removeAttribute(attr);
  }
  if (typeof target.resetTurntableRotation === 'function') {
    try {
      target.resetTurntableRotation(0);
    } catch {
      // Ignore.
    }
  }
  const v = target.viewer;
  if (v) {
    try {
      v.clearTarget?.();
      v.setInitialTarget?.(null);
      v.setInitialCamera?.(0, 75);
      v.useDefaultDistance?.();
    } catch {
      // Ignore.
    }
  }
}

function serializeSelectedMeshes(selections) {
  const names = [];
  if (Array.isArray(selections)) {
    for (const s of selections) {
      const m = typeof s === 'string' ? s : s && typeof s.mesh === 'string' ? s.mesh : '';
      if (m && !names.includes(m)) names.push(m.slice(0, 200));
      if (names.length >= 50) break;
    }
  }
  if (names.length === 0) return '';
  return names.length === 1 && names[0].trim()[0] !== '[' ? names[0] : JSON.stringify(names);
}

export function applySelection(next) {
  const encoded = serializeSelectedMeshes(next);
  batch(() => {
    write('selections', next);
    write('selectedMeshes', encoded);
  });
  const tl = document.querySelector('three-live');
  if (tl) {
    if (!encoded) {
      tl.removeAttribute('selected-meshes');
      if (typeof tl.setSelectedMeshes === 'function') {
        try {
          tl.setSelectedMeshes([]);
        } catch {
          // Ignore.
        }
      }
    } else if (tl.getAttribute('selected-meshes') !== encoded) {
      tl.setAttribute('selected-meshes', encoded);
    }
  }
  rt.scheduleBridgeContextSync();
}

export function clearSelection() {
  const prev = read('selections', []);
  const hadSel = Array.isArray(prev) && prev.length > 0;
  const hadMesh = Boolean(read('selectedMeshes', ''));
  if (!hadSel && !hadMesh) return false;
  applySelection([]);
  return true;
}

export function applySolarMeta(solar, preserveUserTime) {
  if (!solar || typeof solar !== 'object' || typeof solar.latitude !== 'number') {
    return;
  }
  const lat = solar.latitude;
  const lon = typeof solar.longitude === 'number' ? solar.longitude : 0;
  const fallbackTz =
    typeof solar.tzOffsetHours === 'number' && Number.isFinite(solar.tzOffsetHours)
      ? solar.tzOffsetHours
      : typeof solar.tz === 'number' && Number.isFinite(solar.tz)
        ? solar.tz
        : localTzOffsetHours();
  const tz = preserveUserTime ? Number(read('solarTz', fallbackTz)) : fallbackTz;
  const north = typeof solar.northYawDeg === 'number' ? solar.northYawDeg : (typeof solar.northYaw === 'number' ? solar.northYaw : 0);
  const fallbackDate =
    typeof solar.date === 'string' && solar.date.trim() ? solar.date.trim() : localIsoDate();
  const curDate = preserveUserTime ? String(read('solarDate', '') || '').trim() : '';
  const dateStr = curDate || fallbackDate;
  const fallbackTod =
    typeof solar.timeOfDay === 'number' && Number.isFinite(solar.timeOfDay)
      ? solar.timeOfDay
      : DEFAULT_TIME_OF_DAY;
  const tod = preserveUserTime ? Number(read('timeOfDay', fallbackTod)) : fallbackTod;
  const sun = computeSunHours(lat, lon, tz, dateStr);
  write('hasSolar', true);
  write('solarLatitude', lat);
  write('solarLongitude', lon);
  write('solarTz', tz);
  write('northYaw', north);
  write('solarDate', dateStr);
  const prevExpr = preserveUserTime ? String(read('timeOfDayExpr', '') || '').trim() : '';
  write('timeOfDay', tod);
  write('timeOfDayExpr', prevExpr || String(tod));
  write('timeOfDayLabel', formatHour(tod));
  write('sunriseHour', sun.sunrise);
  write('sunsetHour', sun.sunset);
  write('sunriseLabel', sun.sunriseLabel);
  write('sunsetLabel', sun.sunsetLabel);
}

export function dismissViewportToast() {
  const tl = viewportElement();
  const root = tl && (tl.shadowRoot || tl);
  if (!root || typeof root.querySelector !== 'function') return;
  const toast = root.querySelector('[part="toast"], .three-live-toast');
  if (toast && typeof toast.remove === 'function') toast.remove();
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
