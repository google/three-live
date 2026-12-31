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

import {dedupeSceneCues as dedupePhotoSceneCues} from '../../lib/photoreal_prompt.mjs';
import {batch, read, rt, write} from './state.ts';

export function resolvePhotoCaptureOrientation(override) {
  const raw = override !== undefined ? override : read('photoOrientation', '');
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'portrait' || s === '3:4') return 'portrait';
  if (s === 'landscape' || s === '4:3') return 'landscape';
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Number(window.innerWidth)
      : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0
      ? Number(window.innerHeight)
      : 800;
  return vh > vw ? 'portrait' : 'landscape';
}

export function canWebNativeSharePhoto() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && typeof File === 'function') {
      return Boolean(navigator.canShare({files: [new File([new Uint8Array(1)], 'photo.png', {type: 'image/png'})]}));
    }
  } catch {
    // Ignore unsupported navigator.canShare.
  }
  return false;
}

export function syncPhotoStageLayout(photoWidthOverride, photoHeightOverride) {
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Number(window.innerWidth)
      : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0
      ? Number(window.innerHeight)
      : 800;
  const compact = vw < 640 || vh < 560;
  const pw = photoWidthOverride !== undefined ? Number(photoWidthOverride) : Number(read('photoWidth', 0));
  const ph = photoHeightOverride !== undefined ? Number(photoHeightOverride) : Number(read('photoHeight', 0));
  const aspect = Math.max(0.25, Math.min(4.0, (pw > 0 ? pw : vw) / (ph > 0 ? ph : vh)));
  const hasExtraRow =
    (Boolean(read('photoRealDataUrl', '')) && read('photoRenderSource', '') !== 'cycles') ||
    Boolean(read('photoError', '')) ||
    Boolean(read('frameAutoError', ''));
  const chromeH = compact ? (hasExtraRow ? 184 : 124) : hasExtraRow ? 188 : 128;
  const availW = compact
    ? Math.max(120, Math.floor(vw - 24))
    : Math.max(360, Math.floor(Math.min(vw * 0.92, 1280) - 44));
  const availH = compact
    ? Math.max(80, Math.floor(vh - chromeH))
    : Math.max(240, Math.floor(vh * 0.92 - chromeH));
  let stageW = availW;
  let stageH = stageW / aspect;
  if (stageH > availH) {
    stageH = availH;
    stageW = stageH * aspect;
  }
  const minStage = compact ? 80 : 160;
  const finalW = Math.max(minStage, Math.min(availW, Math.round(stageW)));
  const finalH = Math.max(minStage, Math.min(availH, Math.round(stageH)));
  const orient = resolvePhotoCaptureOrientation(undefined);
  const vfAspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  const rvw = Math.round(vw);
  const rvh = Math.round(vh);
  let vfW = rvw;
  let vfH = rvh;
  if (rvw / rvh > vfAspect) vfW = Math.max(1, Math.min(rvw, Math.round(rvh * vfAspect)));
  else if (rvw / rvh < vfAspect) vfH = Math.max(1, Math.min(rvh, Math.round(rvw / vfAspect)));
  batch(() => {
    write('photoStageW', finalW + 'px');
    write('photoStageH', finalH + 'px');
    write('vfPadX', Math.max(0, Math.floor((rvw - vfW) / 2)) + 'px');
    write('vfPadY', Math.max(0, Math.floor((rvh - vfH) / 2)) + 'px');
    write('vfFrameW', vfW + 'px');
    write('vfFrameH', vfH + 'px');
  });
}

// TEMPORARY(S5a->S5b): Notify shared `settings_controller.mjs` when remaining
// host-side callers (project_open, history, llm_client) mutate backend inputs.
export function updateBackendStatus() {
  if (typeof rt.syncCreateMediaCapability === 'function') rt.syncCreateMediaCapability();
  if (typeof rt.emitHostEvent === 'function') rt.emitHostEvent({type: 'updateBackend'});
}

function multiplyMat4(a, b) {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    const c = col * 4;
    const b0 = b[c];
    const b1 = b[c + 1];
    const b2 = b[c + 2];
    const b3 = b[c + 3];
    out[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

// TEMPORARY(S5a->S5b): Still used by `captureSilentViewportSnapshot` until S5b.
export function harvestVisibleSceneCues(tl) {
  let fovDeg;
  const frustumNames = [];
  const fallbackNames = [];
  try {
    const viewer = tl && tl.viewer;
    const cam = viewer && viewer.camera;
    if (cam && Number.isFinite(Number(cam.fov)) && Number(cam.fov) > 0) fovDeg = Number(cam.fov);
    const scene = viewer && viewer.scene;
    let projScreen = null;
    let camPos = null;
    if (cam && cam.projectionMatrix?.elements && cam.matrixWorldInverse?.elements) {
      projScreen = multiplyMat4(cam.projectionMatrix.elements, cam.matrixWorldInverse.elements);
      if (cam.matrixWorld?.elements) {
        const ce = cam.matrixWorld.elements;
        camPos = [ce[12], ce[13], ce[14]];
      }
    }
    if (scene && typeof scene.traverse === 'function') {
      scene.traverse((obj) => {
        if (!obj || !obj.isMesh) return;
        let cur = obj;
        while (cur) {
          if (cur.visible === false) return;
          cur = cur.parent;
        }
        const localNames = [];
        if (obj.name) localNames.push(obj.name);
        if (obj.parent && obj.parent.name) localNames.push(obj.parent.name);
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        for (const m of mats) if (m && m.name) localNames.push(m.name);
        if (localNames.length === 0) return;
        for (const n of localNames) fallbackNames.push(n);
        if (!projScreen || !obj.matrixWorld?.elements) {
          for (const n of localNames) frustumNames.push(n);
          return;
        }
        const me = obj.matrixWorld.elements;
        let wx = me[12];
        let wy = me[13];
        let wz = me[14];
        let rad = 0;
        const geom = obj.geometry;
        if (geom) {
          if (!geom.boundingSphere && typeof geom.computeBoundingSphere === 'function') {
            try { geom.computeBoundingSphere(); } catch { /* ignore */ }
          }
          if (geom.boundingSphere?.center) {
            const c = geom.boundingSphere.center;
            wx = me[0] * c.x + me[4] * c.y + me[8] * c.z + me[12];
            wy = me[1] * c.x + me[5] * c.y + me[9] * c.z + me[13];
            wz = me[2] * c.x + me[6] * c.y + me[10] * c.z + me[14];
            rad = (Number(geom.boundingSphere.radius) || 0) * Math.max(Math.hypot(me[0], me[1], me[2]), Math.hypot(me[4], me[5], me[6]), Math.hypot(me[8], me[9], me[10]), 1);
          }
        }
        if (camPos && rad > 0 && Math.hypot(wx - camPos[0], wy - camPos[1], wz - camPos[2]) <= rad * 1.15) {
          for (const n of localNames) frustumNames.push(n);
          return;
        }
        const cw = projScreen[3] * wx + projScreen[7] * wy + projScreen[11] * wz + projScreen[15];
        if (cw > 1e-4) {
          const rNdc = Math.min(2.0, (rad * 1.4) / cw);
          const nx = (projScreen[0] * wx + projScreen[4] * wy + projScreen[8] * wz + projScreen[12]) / cw;
          const ny = (projScreen[1] * wx + projScreen[5] * wy + projScreen[9] * wz + projScreen[13]) / cw;
          const nz = (projScreen[2] * wx + projScreen[6] * wy + projScreen[10] * wz + projScreen[14]) / cw;
          if (nx >= -1.15 - rNdc && nx <= 1.15 + rNdc && ny >= -1.15 - rNdc && ny <= 1.15 + rNdc && nz >= -1.15 - rNdc && nz <= 1.15 + rNdc) {
            for (const n of localNames) frustumNames.push(n);
          }
        }
      });
    }
  } catch {
    // Fall back gracefully.
  }
  const layers = Array.isArray(read('layerNames', [])) ? read('layerNames', []) : [];
  const raw = frustumNames.length > 0 ? frustumNames : fallbackNames.concat(layers);
  return {fovDeg, names: dedupePhotoSceneCues(raw, 20)};
}
