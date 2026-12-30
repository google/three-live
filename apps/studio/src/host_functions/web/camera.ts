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

import {
  isOrbitLevel as frameIsLevelOrbit,
  mergeBookmarkNames as mergeBookmarkNameList,
  parseAngleDeg as frameParseAngleDeg,
  parseAutoFrameResponse as parseAutoFrameJson,
  sanitizeCameraRelayPayload as sanitizeCameraRelay,
} from '../../lib/camera_framing.mjs';
import {AUTO_FRAME_SYSTEM_PROMPT} from './constants.ts';
import {
  apiUrl,
  batch,
  ctx,
  isAllowedDirectEndpoint,
  isBridgeProjectActive,
  loadPref,
  normalizeBaseUrl,
  read,
  rt,
  write,
} from './state.ts';
import {base64ToBlob, blobToMaxEdgeBase64, loadBlobAsImage} from './utils.ts';
import {viewportElement} from './viewport.ts';

export function syncWebLensShiftAttr(tl, shift) {
  if (!tl) return;
  const s = Number.isFinite(Number(shift)) ? Number(shift) : 0;
  if (Math.abs(s) > 1e-4) tl.setAttribute('camera-lens-shift', s.toFixed(4));
  else tl.removeAttribute('camera-lens-shift');
}

export function readLiveVfovDeg(tl, isWalk) {
  try {
    const raw = tl && typeof tl.getFieldOfView === 'function' ? Number(tl.getFieldOfView()) : NaN;
    if (Number.isFinite(raw) && raw >= 12 && raw <= 110) return raw;
  } catch {
    // Fall back to stored FOV state.
  }
  if (isWalk) {
    const wf = Number(read('walkFov', 70));
    return Number.isFinite(wf) && wf >= 12 && wf <= 110 ? wf : 70;
  }
  const f = frameParseAngleDeg(String(read('fieldOfView', '')));
  return f !== null && f >= 12 && f <= 110 ? f : 30;
}

export function emitCameraAction(payload) {
  ctx.cameraActionRev += 1;
  const body = JSON.stringify(Object.assign({rev: ctx.cameraActionRev}, payload || {}));
  write('cameraAction', body);
  const tl = viewportElement();
  if (tl) tl.setAttribute('data-camera-action', body);
}

export function bookmarkStorageKey() {
  const id = String(ctx.loadedDemoId || read('modelFile', '') || read('title', '') || 'default').trim();
  return 'bookmarks.' + id.slice(0, 80);
}

export function loadLocalSavedBookmarks() {
  try {
    const raw = loadPref(bookmarkStorageKey(), '');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((b) => b && typeof b.name === 'string' && b.name.trim()) : [];
  } catch {
    return [];
  }
}

export function syncBookmarkState(sceneList, savedList) {
  ctx.sceneBookmarkNames = Array.isArray(sceneList) ? sceneList.slice() : [];
  ctx.savedBookmarks = Array.isArray(savedList) ? savedList.slice() : [];
  const merged = mergeBookmarkNameList(ctx.sceneBookmarkNames, ctx.savedBookmarks);
  write('hasBookmarks', merged.length > 0);
  write('bookmarkNames', merged);
  write('savedBookmarkCount', ctx.savedBookmarks.length);
}

export function exitWalkthroughIfEnteringOrbit(tl, nextNav) {
  if (!tl || nextNav !== 'orbit') return;
  const wt = tl.walkthroughController;
  const curMode =
    typeof tl.getNavigationMode === 'function'
      ? tl.getNavigationMode()
      : wt && typeof wt.getMode === 'function'
        ? wt.getMode()
        : '';
  if (curMode && curMode !== 'orbit') {
    if (typeof tl.setNavigationMode === 'function') tl.setNavigationMode('orbit');
    else if (wt && typeof wt.setNavigationMode === 'function') wt.setNavigationMode('orbit');
  }
  tl.removeAttribute('navigation');
}

export function captureWalkthroughPose(tl, fallbackEyeHeight) {
  const eh = Number.isFinite(Number(fallbackEyeHeight)) ? Number(fallbackEyeHeight) : 1.65;
  try {
    const wt = tl && tl.walkthroughController;
    const pose = wt && typeof wt.getPose === 'function' ? wt.getPose() : null;
    if (pose && Array.isArray(pose.position) && pose.position.length >= 3) {
      const pEh = Number.isFinite(pose.eyeHeight) ? Number(pose.eyeHeight) : eh;
      const out = {
        eyeHeight: pEh,
        eyePosition: [
          Number(pose.position[0]),
          Number(pose.position[1]) + pEh,
          Number(pose.position[2]),
        ],
      };
      if (Number.isFinite(pose.yawDeg)) out.yawDeg = Number(pose.yawDeg);
      if (Number.isFinite(pose.pitchDeg)) out.pitchDeg = Number(pose.pitchDeg);
      return out;
    }
  } catch {
    // Ignore if walkthrough controller is not loaded.
  }
  return null;
}

export function applyCameraRelayPayload(raw) {
  const cam = sanitizeCameraRelay(raw);
  if (Object.keys(cam).length === 0) return;
  const nav = cam.navigation || String(read('navigation', 'orbit'));
  const tl = viewportElement();
  if (tl) {
    tl.removeAttribute('data-bookmark-name');
    if (cam.navigation === 'orbit') {
      exitWalkthroughIfEnteringOrbit(tl, 'orbit');
    } else if (cam.navigation === 'walkthrough' || cam.navigation === 'fly') {
      tl.setAttribute('navigation', cam.navigation);
    }
    if (cam.fovDeg !== undefined) tl.setAttribute('max-field-of-view', '100deg');
  }
  const resetsShift = Boolean(
    cam.orbit || cam.target || cam.eyePosition || cam.pitchDeg !== undefined || cam.navigation,
  );
  batch(() => {
    write('viewerBookmarkName', '');
    if (resetsShift) write('cameraLensShift', 0);
    if (cam.navigation) write('navigation', cam.navigation);
    if (cam.orbit) {
      write('pinnedCameraOrbit', cam.orbit);
      write('lastCameraOrbit', cam.orbit);
      write('frameIsLevel', frameIsLevelOrbit(cam.orbit));
    }
    if (cam.target) {
      write('pinnedCameraTarget', cam.target);
      ctx.lastCameraTarget = cam.target;
    }
    if (cam.pitchDeg !== undefined) ctx.lastWalkPitchDeg = cam.pitchDeg;
    else if (resetsShift) ctx.lastWalkPitchDeg = NaN;
    if (cam.fovDeg !== undefined) {
      write('maxFieldOfView', '100deg');
      if (nav === 'walkthrough' || nav === 'fly') write('walkFov', Math.round(cam.fovDeg));
      else write('fieldOfView', cam.fovDeg + 'deg');
      let bestMm = 0;
      for (const [mm, vfov] of [[18, 67], [24, 53], [35, 38], [50, 27]]) {
        if (Math.abs(vfov - cam.fovDeg) <= 2.0) bestMm = mm;
      }
      write('frameLensMm', bestMm);
    }
    if (cam.eyeHeight !== undefined) write('frameEyeHeight', cam.eyeHeight);
  });
  if (resetsShift) syncWebLensShiftAttr(tl, 0);
  if (tl && cam.fovDeg !== undefined && nav !== 'walkthrough' && nav !== 'fly') {
    tl.setAttribute('field-of-view', cam.fovDeg + 'deg');
  }
  if (cam.orbit || cam.target || cam.eyePosition || cam.eyeHeight !== undefined || cam.jump !== undefined) {
    emitCameraAction({
      orbit: cam.orbit,
      target: cam.target,
      eyePosition: cam.eyePosition,
      yawDeg: cam.yawDeg,
      pitchDeg: cam.pitchDeg,
      eyeHeight: cam.eyeHeight,
      jump: cam.jump !== false,
    });
  }
}

export async function cropBlobToAspect(blob, targetAspect, maxEdge) {
  if (
    !blob ||
    !(targetAspect > 0) ||
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function'
  ) {
    return blob;
  }
  const img = await loadBlobAsImage(blob);
  const sw = Math.max(1, img.naturalWidth || img.width || 1);
  const sh = Math.max(1, img.naturalHeight || img.height || 1);
  const srcAspect = sw / sh;
  if (Math.abs(srcAspect - targetAspect) < 0.005) return blob;
  let cw = sw;
  let ch = sh;
  if (srcAspect > targetAspect) cw = Math.max(1, Math.min(sw, Math.round(sh * targetAspect)));
  else ch = Math.max(1, Math.min(sh, Math.round(sw / targetAspect)));
  if (cw > 2 && cw % 2 === 1) cw -= 1;
  if (ch > 2 && ch % 2 === 1) ch -= 1;
  const sx = Math.max(0, Math.floor((sw - cw) / 2));
  const sy = Math.max(0, Math.floor((sh - ch) / 2));
  let dw = cw;
  let dh = ch;
  if (maxEdge > 0 && Math.max(dw, dh) > maxEdge) {
    const k = maxEdge / Math.max(dw, dh);
    dw = Math.max(2, Math.round((dw * k) / 2) * 2);
    dh = Math.max(2, Math.round((dh * k) / 2) * 2);
  }
  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return blob;
  ctx.drawImage(img, sx, sy, cw, ch, 0, 0, dw, dh);
  const out = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return out || blob;
}

export async function captureViewerBlob(tl, blobOpts) {
  // Prefer synchronous toDataURL so <three-live> calls beginCapture -> readback
  // -> restore within one JS tick (preventing the browser compositor from
  // painting the temporary resized capture canvas while async toBlob encodes).
  if (typeof tl.toDataURL === 'function') {
    try {
      const dataUrl = tl.toDataURL(blobOpts);
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:') && dataUrl.length > 20) {
        return base64ToBlob(dataUrl, (blobOpts && blobOpts.mimeType) || 'image/png');
      }
    } catch {
      // Fall back to async toBlob if synchronous readback throws.
    }
  }
  if (typeof tl.toBlob === 'function') {
    return await tl.toBlob(blobOpts);
  }
  const canvas = tl.shadowRoot ? tl.shadowRoot.querySelector('canvas') : tl.querySelector('canvas');
  if (canvas && typeof canvas.toBlob === 'function') {
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }
  return null;
}

export async function captureSilentViewportSnapshot(maxDimension, orientation) {
  const tl = viewportElement();
  if (!tl) throw new Error('3D viewport is not ready');
  if (typeof requestAnimationFrame === 'function') {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  }
  const cap = Number(maxDimension) || 768;
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
  const hasOrient = orientation === 'portrait' || orientation === 'landscape';
  const targetAspect = orientation === 'portrait' ? 3 / 4 : 4 / 3;
  const cropAfter = hasOrient && vw / vh < targetAspect - 0.01;
  const blobOpts =
    hasOrient && !cropAfter
      ? {
          mimeType: 'image/png',
          width: orientation === 'portrait' ? Math.round((cap * 3) / 4) : cap,
          height: orientation === 'portrait' ? cap : Math.round((cap * 3) / 4),
          maxDimension: cap,
        }
      : {mimeType: 'image/png', scale: 1, maxDimension: cropAfter ? Math.max(cap, 2048) : cap};
  let blob = await captureViewerBlob(tl, blobOpts);
  if (blob && cropAfter) {
    blob = await cropBlobToAspect(blob, targetAspect, cap);
  }
  if (!blob) throw new Error('Viewer returned empty frame');
  const b64 = await blobToMaxEdgeBase64(blob, maxDimension || 768);
  const img = await loadBlobAsImage(blob);
  const cues = rt.harvestVisibleSceneCues(tl);
  return {
    imageBase64: b64,
    mimeType: 'image/png',
    width: img.naturalWidth || img.width || 0,
    height: img.naturalHeight || img.height || 0,
    fovDeg: cues.fovDeg || 30,
  };
}

export async function handleBridgeCaptureRequest(base, requestId, maxDimension) {
  const url = apiUrl(base, '/context/capture-result/' + encodeURIComponent(requestId));
  try {
    const snap = await captureSilentViewportSnapshot(maxDimension);
    await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(snap),
    });
  } catch (err) {
    try {
      await fetch(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({error: (err && err.message) || String(err)}),
      });
    } catch {
      // Ignore postback failure.
    }
  }
}

export async function fetchAutoFrameSceneSummary() {
  if (isBridgeProjectActive()) {
    try {
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const res = await fetch(apiUrl(base, '/project/scene-summary'));
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) return {bounds: data.bounds || null, items: data.items || []};
      }
    } catch {
      // Fall back to lightweight client summary below.
    }
  }
  const tl = viewportElement();
  const names = tl ? rt.harvestVisibleSceneCues(tl).names : [];
  const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
  return {bounds: null, items: (names.length ? names : layers).slice(0, 64).map((name) => ({name}))};
}

export async function callDirectVisionAutoFrame(cfg, imageBase64, mimeType, userText, signal) {
  if (!isAllowedDirectEndpoint(cfg.endpoint)) {
    throw new Error('Endpoint must be https:// or http://localhost');
  }
  if (cfg.provider === 'anthropic') {
    const headers = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
    if (cfg.apiKey) headers['x-api-key'] = cfg.apiKey;
    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: cfg.model || 'claude-sonnet-4-20250514',
        max_tokens: 512,
        system: AUTO_FRAME_SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [
              {type: 'image', source: {type: 'base64', media_type: mimeType, data: imageBase64}},
              {type: 'text', text: userText},
            ],
          },
        ],
      }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error('Anthropic HTTP ' + res.status + ': ' + text.slice(0, 200));
    const parsed = JSON.parse(text);
    const out = (Array.isArray(parsed.content) ? parsed.content : [])
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text)
      .join('');
    return parseAutoFrameJson(out);
  }
  const headers = {'Content-Type': 'application/json'};
  if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
  const body = {
    temperature: 0.2,
    stream: false,
    messages: [
      {role: 'system', content: AUTO_FRAME_SYSTEM_PROMPT},
      {
        role: 'user',
        content: [
          {type: 'text', text: userText},
          {type: 'image_url', image_url: {url: 'data:' + mimeType + ';base64,' + imageBase64}},
        ],
      },
    ],
  };
  if (cfg.model) body.model = cfg.model;
  const res = await fetch(cfg.endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(cfg.label + ' HTTP ' + res.status + ': ' + text.slice(0, 200));
  const parsed = JSON.parse(text);
  const content =
    parsed && parsed.choices && parsed.choices[0] && parsed.choices[0].message
      ? parsed.choices[0].message.content
      : '';
  return parseAutoFrameJson(String(content || ''));
}

export function captureLiveCamera() {
  const tl = document.querySelector('three-live');
  if (!tl) return {orbit: '', target: ''};
  let orbit = '';
  let target = '';
  try {
    if (typeof tl.getCameraOrbit === 'function') {
      const o = tl.getCameraOrbit();
      if (o && Number.isFinite(o.radius) && o.radius > 0.001) {
        orbit = o.theta.toFixed(4) + 'rad ' + o.phi.toFixed(4) + 'rad ' + o.radius.toFixed(4) + 'm';
      }
    }
    if (typeof tl.getCameraTarget === 'function') {
      const t = tl.getCameraTarget();
      if (t && Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.z)) {
        target = t.x.toFixed(4) + 'm ' + t.y.toFixed(4) + 'm ' + t.z.toFixed(4) + 'm';
      }
    }
  } catch {
    // Ignore if viewer not ready.
  }
  return {orbit, target};
}
