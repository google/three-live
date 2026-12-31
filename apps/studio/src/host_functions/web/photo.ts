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

import {batch, read, write} from './state.ts';

function resolveOrientation() {
  const s = String(read('photoOrientation', '') || '').trim().toLowerCase();
  if (s === 'portrait' || s === '3:4') return 'portrait';
  if (s === 'landscape' || s === '4:3') return 'landscape';
  const vw = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
  const vh = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
  return vh > vw ? 'portrait' : 'landscape';
}

export function canWebNativeSharePhoto() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && typeof File === 'function') {
      return Boolean(navigator.canShare({files: [new File([new Uint8Array(1)], 'photo.png', {type: 'image/png'})]}));
    }
  } catch { /* ignore */ }
  return false;
}

export function syncPhotoStageLayout(photoWidthOverride, photoHeightOverride) {
  const vw = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
  const vh = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
  const compact = vw < 640 || vh < 560;
  const pw = photoWidthOverride !== undefined ? Number(photoWidthOverride) : Number(read('photoWidth', 0));
  const ph = photoHeightOverride !== undefined ? Number(photoHeightOverride) : Number(read('photoHeight', 0));
  const aspect = Math.max(0.25, Math.min(4.0, (pw > 0 ? pw : vw) / (ph > 0 ? ph : vh)));
  const hasExtraRow =
    (Boolean(read('photoRealDataUrl', '')) && read('photoRenderSource', '') !== 'cycles') ||
    Boolean(read('photoError', '')) ||
    Boolean(read('frameAutoError', ''));
  const chromeH = compact ? (hasExtraRow ? 184 : 124) : hasExtraRow ? 188 : 128;
  const availW = compact ? Math.max(120, Math.floor(vw - 24)) : Math.max(360, Math.floor(Math.min(vw * 0.92, 1280) - 44));
  const availH = compact ? Math.max(80, Math.floor(vh - chromeH)) : Math.max(240, Math.floor(vh * 0.92 - chromeH));
  let stageW = availW;
  let stageH = stageW / aspect;
  if (stageH > availH) {
    stageH = availH;
    stageW = stageH * aspect;
  }
  const minStage = compact ? 80 : 160;
  const finalW = Math.max(minStage, Math.min(availW, Math.round(stageW)));
  const finalH = Math.max(minStage, Math.min(availH, Math.round(stageH)));
  const vfAspect = resolveOrientation() === 'portrait' ? 3 / 4 : 4 / 3;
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
