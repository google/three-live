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
import {createQualityRampController, RAMP_BASE_SHADOW_MAP_SIZE} from '../../lib/quality_ramp.mjs';
import {
  DEFAULT_SHADOW_INTENSITY,
  DEFAULT_VIEW_EXPOSURE,
  DEFAULT_VIEW_TONE_MAPPING,
  DEFERRED_QUALITY_KEYS,
  VIEWER_ATTR_MAP,
} from './constants.ts';
import {clearRoomPreview} from './room_preview.ts';
import {batch, ctx, read, rt, write} from './state.ts';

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

export function removeAttrIfPresent(el, attr) {
  if (el.hasAttribute(attr)) el.removeAttribute(attr);
}

let activeRampGen = -1;

export function cancelQualityRamp() {
  activeRampGen = -1;
  if (ctx.qualityRamp && typeof ctx.qualityRamp.cancel === 'function') {
    ctx.qualityRamp.cancel();
  }
}

function scheduleCurtainReveal(gen) {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (gen === ctx.safetyRevealGen) write('isLoadingModel', false);
      }),
    );
  } else {
    write('isLoadingModel', false);
  }
}

export function startQualityRamp(viewer, el, opts) {
  const target = el || viewportElement();
  const o = opts || {};
  const gen = ctx.safetyRevealGen;
  if (!target) {
    if (o.reveal) scheduleCurtainReveal(gen);
    return;
  }
  if (ctx.safeMode) {
    cancelQualityRamp();
    applyViewerAttrs(viewer, target, false, {preserveSolar: true});
    if (o.reveal) scheduleCurtainReveal(gen);
    return;
  }
  if (ctx.userTouchedView) {
    cancelQualityRamp();
    applyViewerAttrs(viewer, target, true, {preserveSolar: true});
    if (o.reveal) scheduleCurtainReveal(gen);
    return;
  }
  if (!ctx.qualityRamp) {
    ctx.qualityRamp = createQualityRampController({
      applyStage: (step) => {
        const cur = viewportElement() || target;
        applyViewerAttrs(step.viewer, cur, step.includeHeavy, {preserveSolar: true});
      },
      onReveal: () => {
        if (activeRampGen === ctx.safetyRevealGen) write('isLoadingModel', false);
      },
      requestRender: () => {
        const cur = viewportElement() || target;
        cur?.viewer?.requestRender?.();
      },
      getPerfStats: () => {
        const cur = viewportElement() || target;
        return typeof cur?.getPerfStats === 'function' ? cur.getPerfStats() : null;
      },
      shouldCancel: () => {
        const cur = viewportElement() || target;
        if (ctx.safeMode || ctx.userTouchedView) return true;
        if (cur?.viewer && typeof cur.viewer.isContextLost === 'function' && cur.viewer.isContextLost()) {
          return true;
        }
        return false;
      },
      isPaused: () => {
        const cur = viewportElement() || target;
        if (typeof document !== 'undefined' && document.hidden) return true;
        if (read('photoRendering', false) || read('photoBusy', false)) return true;
        if (cur?.viewer && cur.viewer.inCapture) return true;
        return false;
      },
    });
  }
  activeRampGen = gen;
  ctx.qualityRamp.start(viewer, {
    reveal: Boolean(o.reveal),
    preserveProgress: Boolean(o.preserveProgress),
  });
}

export function cancelSafetyReveal() {
  ctx.safetyRevealGen += 1;
  cancelQualityRamp();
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

export function isNumericMood(raw) {
  const s = String(raw ?? '').trim();
  return Boolean(s) && /^-?\d+(\.\d+)?$/.test(s);
}

export function activeNamedMood(fallback) {
  const cur = String(read('viewMood', '') || '').trim();
  if (cur && !isNumericMood(cur)) return cur;
  return String(fallback || '').trim();
}

export function applyViewerAttrs(viewer, el, includeHeavy, opts) {
  const target = el || viewportElement();
  if (!target) return;
  const o = opts || {};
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
  const heavy = Boolean(includeHeavy) && !ctx.safeMode;
  const hasRaf = typeof requestAnimationFrame === 'function';
  const hasBaseShadows = !ctx.safeMode && (heavy || hasRaf);
  const cfgSm = cfg && typeof cfg.shadowMaps === 'string' ? cfg.shadowMaps.trim().toLowerCase() : '';
  const cfgSi = cfg ? cfg.shadowIntensity : undefined;
  const cfgShadowsOptedOut = cfgSm === 'off' || cfgSi === 0 || cfgSi === '0';
  const isShadowKey = (k) =>
    k === 'shadowMaps' || k === 'shadowIntensity' || k === 'shadowSoftness' || k === 'shadowMapSize';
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
    if (
      ctx.safeMode &&
      (key === 'quality' || key === 'maxActiveLocalLights' || key === 'maxLocalShadowLights')
    ) {
      // Keep `quality="auto"` so the adaptive DPR ladder (1.0 -> 0.75 -> 0.5)
      // stays enabled during drag while capping DPR and local lights to low-tier values.
      if (key === 'quality') setAttrIfChanged(target, attr, 'auto');
      else if (key === 'maxActiveLocalLights') setAttrIfChanged(target, attr, '8');
      else setAttrIfChanged(target, attr, '1');
      continue;
    }
    if (
      ctx.isMobile &&
      !ctx.safeMode &&
      (key === 'maxActiveLocalLights' || key === 'maxLocalShadowLights') &&
      (!cfg || cfg[key] === undefined || cfg[key] === null || cfg[key] === '')
    ) {
      setAttrIfChanged(target, attr, key === 'maxActiveLocalLights' ? '8' : '1');
      continue;
    }
    if (!cfg || (!heavy && DEFERRED_QUALITY_KEYS.has(key) && !(hasBaseShadows && isShadowKey(key)))) {
      removeAttrIfPresent(target, attr);
      continue;
    }
    if (!heavy && hasBaseShadows && key === 'shadowMapSize') {
      if (cfgShadowsOptedOut) {
        removeAttrIfPresent(target, attr);
        continue;
      }
      const n = Number(cfg.shadowMapSize);
      const capped = Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), RAMP_BASE_SHADOW_MAP_SIZE) : RAMP_BASE_SHADOW_MAP_SIZE;
      setAttrIfChanged(target, attr, capped);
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
  if (ctx.safeMode) {
    setAttrIfChanged(target, 'max-dpr', '1');
    target.viewer?.setMaxDpr?.(1);
    setAttrIfChanged(target, 'ambient-occlusion', 'off');
    setAttrIfChanged(target, 'shadow-maps', 'off');
  } else if (ctx.isMobile && !target.hasAttribute('max-dpr')) {
    setAttrIfChanged(target, 'max-dpr', '1.5');
    target.viewer?.setMaxDpr?.(1.5);
  }
  if (hasBaseShadows) {
    // Match Android/iOS (`shadowMapsMode = "auto"`) and DEMO_VIEWER_CONFIG:
    // Web defaults `shadowIntensity` to 0 (disabling shadow maps completely),
    // which lets directional sunlight pass through walls on standalone GLBs
    // and scripts unless a scene explicitly opts out with `shadowIntensity: 0`
    // or `shadowMaps: "off"`. Keeping base 1024 shadows active before load
    // avoids flipping WebGPU's shadowMap.enabled cache key from 0 -> 1.
    const sm = cfg && typeof cfg.shadowMaps === 'string' ? cfg.shadowMaps.trim().toLowerCase() : '';
    const si = cfg ? cfg.shadowIntensity : undefined;
    const hasExplicitSi = si !== undefined && si !== null && si !== '';
    const shadowsOptedOut = sm === 'off' || si === 0 || si === '0';
    if (!shadowsOptedOut) {
      if (!hasExplicitSi) {
        setAttrIfChanged(target, 'shadow-intensity', DEFAULT_SHADOW_INTENSITY);
      }
      if (!heavy) {
        const n = Number(cfg && cfg.shadowMapSize);
        const capped = Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), RAMP_BASE_SHADOW_MAP_SIZE) : RAMP_BASE_SHADOW_MAP_SIZE;
        setAttrIfChanged(target, 'shadow-map-size', capped);
      }
    }
  }
  if (!ctx.userTouchedMood) {
    const nextMood = cfg && typeof cfg.mood === 'string' ? cfg.mood.trim() : '';
    if (String(read('viewMood', '') || '').trim() !== nextMood) {
      write('viewMood', nextMood);
    }
  }
  if (!o.preserveSolar) {
    const s = cfg && cfg.solar && typeof cfg.solar === 'object' ? cfg.solar : null;
    const solarEntries = [
      ['solar-latitude', 'solarLatitude', s && s.latitude],
      ['solar-longitude', 'solarLongitude', s && s.longitude],
      ['north-yaw', 'northYaw', s && s.northYawDeg],
    ];
    for (const [attr, stateKey, val] of solarEntries) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        setAttrIfChanged(target, attr, val);
        write(stateKey, String(val));
      } else {
        removeAttrIfPresent(target, attr);
        if (!read('hasSolar', false)) write(stateKey, '');
      }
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
  const nextAo = normalizeViewerAmbientOcclusion(cfg, heavy);
  const fmtInt = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? String(Math.round(v)) : '');
  const fmtNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
  const dlRaw = cfg && typeof cfg.daylightLamps === 'string' ? cfg.daylightLamps.trim().toLowerCase() : '';
  const smRaw = hasBaseShadows && cfg && typeof cfg.shadowMaps === 'string' ? cfg.shadowMaps.trim().toLowerCase() : '';
  const rawSmSize = cfg ? fmtInt(cfg.shadowMapSize) : '';
  const shadowsOptedOut = smRaw === 'off' || (cfg && (cfg.shadowIntensity === 0 || cfg.shadowIntensity === '0'));
  const nextSmSize = ctx.safeMode
    ? ''
    : heavy
      ? rawSmSize
      : hasBaseShadows && !shadowsOptedOut
        ? String(rawSmSize ? Math.min(Number(rawSmSize), RAMP_BASE_SHADOW_MAP_SIZE) : RAMP_BASE_SHADOW_MAP_SIZE)
        : '';
  batch(() => {
    write('viewAmbientOcclusion', nextAo.mode);
    write('viewAmbientOcclusionIntensity', nextAo.intensity);
    write('viewAmbientOcclusionRadius', nextAo.radius);
    write('viewAmbientOcclusionQuality', nextAo.quality);
    write('viewExposureMin', nextExpMin);
    write('viewExposureMax', nextExpMax);
    write('viewExposureSpeed', nextExpSpeed);
    write('viewDaylightLamps', dlRaw === 'auto' || dlRaw === 'all-punctual' || dlRaw === 'on' || dlRaw === 'off' ? dlRaw : '');
    write(
      'viewMaxActiveLocalLights',
      ctx.safeMode ? '8' : cfg && fmtInt(cfg.maxActiveLocalLights) ? fmtInt(cfg.maxActiveLocalLights) : ctx.isMobile ? '8' : '',
    );
    write(
      'viewMaxLocalShadowLights',
      ctx.safeMode ? '1' : cfg && fmtInt(cfg.maxLocalShadowLights) ? fmtInt(cfg.maxLocalShadowLights) : ctx.isMobile ? '1' : '',
    );
    write('viewShadowMaps', ctx.safeMode ? 'off' : (smRaw === 'auto' || smRaw === 'pcf' || smRaw === 'off' ? smRaw : ''));
    write('viewShadowMapSize', nextSmSize);
    write('viewBloomThreshold', heavy && cfg ? fmtNum(cfg.bloomThreshold) : '');
    write('viewBloomRadius', heavy && cfg ? fmtNum(cfg.bloomRadius) : '');
  });
  if (nextExpMin) setAttrIfChanged(target, 'exposure-min', nextExpMin);
  else removeAttrIfPresent(target, 'exposure-min');
  if (nextExpMax) setAttrIfChanged(target, 'exposure-max', nextExpMax);
  else removeAttrIfPresent(target, 'exposure-max');
  if (nextExpSpeed) setAttrIfChanged(target, 'exposure-speed', nextExpSpeed);
  else removeAttrIfPresent(target, 'exposure-speed');
  if (!ctx.userTouchedView) {
    const isAutoExp =
      !ctx.safeMode && cfg && typeof cfg.exposure === 'string' && cfg.exposure.trim().toLowerCase() === 'auto';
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
      heavy && cfg && typeof cfg.bloom === 'number' && Number.isFinite(cfg.bloom) && cfg.bloom > 0
        ? cfg.bloom
        : 0;
    batch(() => {
      write('viewExposure', nextExp);
      write('viewExposureAuto', Boolean(isAutoExp));
      write('viewExposureAttr', nextExpAttr);
      write('viewExposureLabel', isAutoExp ? 'Auto' : nextExp.toFixed(2));
      write('viewToneMapping', nextTm);
      write('viewEnvironmentImage', nextEnv);
      write('viewBloom', nextBloom);
      write('viewBloomLabel', nextBloom.toFixed(2));
    });
    setAttrIfChanged(target, 'exposure', nextExpAttr);
    setAttrIfChanged(target, 'tone-mapping', nextTm);
    if (nextEnv) setAttrIfChanged(target, 'environment-image', nextEnv);
    else removeAttrIfPresent(target, 'environment-image');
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
    write('viewEnvironmentImage', '');
    write('viewAmbientOcclusion', 'off');
    write('viewAmbientOcclusionIntensity', '');
    write('viewAmbientOcclusionRadius', '');
    write('viewAmbientOcclusionQuality', 'auto');
    write('viewBloomThreshold', '');
    write('viewBloomRadius', '');
    write('viewDaylightLamps', '');
    write('viewShadowMaps', '');
    write('viewShadowMapSize', '');
    write('viewMaxActiveLocalLights', '');
    write('viewMaxLocalShadowLights', '');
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
  cancelQualityRamp();
  if (reapplyConfig) {
    applyViewerAttrs(ctx.lastViewerConfig, null, isViewportLoaded(viewportElement()));
  } else {
    const vp = viewportElement();
    if (vp) {
      removeAttrIfPresent(vp, 'exposure-min');
      removeAttrIfPresent(vp, 'exposure-max');
      removeAttrIfPresent(vp, 'exposure-speed');
      removeAttrIfPresent(vp, 'environment-image');
    }
  }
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
  rt.emitHostEvent({type: 'syncBridgeContext'});
}

export function clearSelection() {
  const prev = read('selections', []);
  const hadSel = Array.isArray(prev) && prev.length > 0;
  const hadMesh = Boolean(read('selectedMeshes', ''));
  if (!hadSel && !hadMesh) return false;
  applySelection([]);
  return true;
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
