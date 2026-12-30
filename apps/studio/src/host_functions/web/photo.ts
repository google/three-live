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
  DEFAULT_IMAGE_MODELS,
  buildPhotorealScenePrompt as buildPhotoScenePrompt,
  dedupeSceneCues as dedupePhotoSceneCues,
  formatPhotoFilename,
} from '../../lib/photoreal_prompt.mjs';
import {localTzOffsetHours} from '../../lib/solar.mjs';
import {captureViewerBlob, cropBlobToAspect} from './camera.ts';
import {DEFAULT_TIME_OF_DAY} from './constants.ts';
import {
  batch,
  ctx,
  getDirectConfig,
  isBridgeProjectActive,
  isDirectConfigured,
  normalizeBaseUrl,
  normalizePhotoProvider,
  read,
  rt,
  showToast,
  write,
} from './state.ts';
import {blobToMaxEdgeBase64, ensurePngBlob, loadBlobAsImage, triggerBlobDownload} from './utils.ts';
import {activeNamedMood, clearSelection, viewportElement} from './viewport.ts';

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

export function openAutoFrameBackendModal() {
  const connected = Boolean(read('bridgeConnected', false));
  const bridgeActive = isBridgeProjectActive();
  const tab = connected && bridgeActive ? 'bridge' : 'direct';
  const notice =
    connected && bridgeActive
      ? 'Auto-frame needs a vision backend. Restart your bridge with --frame-cmd, or switch to Direct API to add a key.'
      : connected
        ? 'Auto-frame uses Direct API on local or demo scenes. Add a key below, or reopen your bridge project.'
        : 'Auto-frame needs a vision backend. Add a Direct API key below, or connect a bridge started with --frame-cmd.';
  batch(() => {
    write('photoSettingsOpen', false);
    write('bridgeSetupOpen', false);
    write('backendModalTab', tab);
    write('backendModalNotice', notice);
    write('backendModalContext', 'auto-frame');
    write('backendModalOpen', true);
  });
  updateBackendStatus();
}

function computePhotoStageLayout(photoWidth, photoHeight, hasExtraRow) {
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Number(window.innerWidth)
      : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0
      ? Number(window.innerHeight)
      : 800;
  const compact = vw < 640 || vh < 560;
  const pw = Number(photoWidth) > 0 ? Number(photoWidth) : vw;
  const ph = Number(photoHeight) > 0 ? Number(photoHeight) : vh;
  const aspect = Math.max(0.25, Math.min(4.0, pw / ph));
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
  return {
    widthPx: finalW + 'px',
    heightPx: finalH + 'px',
  };
}

export function syncPhotoStageLayout(photoWidthOverride, photoHeightOverride) {
  const pw =
    photoWidthOverride !== undefined ? Number(photoWidthOverride) : Number(read('photoWidth', 0));
  const ph =
    photoHeightOverride !== undefined ? Number(photoHeightOverride) : Number(read('photoHeight', 0));
  const hasExtraRow =
    (Boolean(read('photoRealDataUrl', '')) && read('photoRenderSource', '') !== 'cycles') ||
    Boolean(read('photoError', '')) ||
    Boolean(read('frameAutoError', ''));
  const layout = computePhotoStageLayout(pw, ph, hasExtraRow);
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Math.round(Number(window.innerWidth))
      : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0
      ? Math.round(Number(window.innerHeight))
      : 800;
  const orient = resolvePhotoCaptureOrientation(undefined);
  const vfAspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  let vfW = vw;
  let vfH = vh;
  if (vw / vh > vfAspect) vfW = Math.max(1, Math.min(vw, Math.round(vh * vfAspect)));
  else if (vw / vh < vfAspect) vfH = Math.max(1, Math.min(vh, Math.round(vw / vfAspect)));
  const vfX = Math.max(0, Math.floor((vw - vfW) / 2));
  const vfY = Math.max(0, Math.floor((vh - vfH) / 2));
  batch(() => {
    write('photoStageW', layout.widthPx);
    write('photoStageH', layout.heightPx);
    write('vfPadX', vfX + 'px');
    write('vfPadY', vfY + 'px');
    write('vfFrameW', vfW + 'px');
    write('vfFrameH', vfH + 'px');
  });
}

export function resolvePhotoCapability() {
  const mode = String(read('backendMode', 'bridge')).trim().toLowerCase();
  const connected = Boolean(read('bridgeConnected', false));
  const editAgent = String(read('bridgeAgent', '')).trim();
  const direct = getDirectConfig();
  const pProv = normalizePhotoProvider(read('photoProvider', ''));
  const pKey = String(read('photoApiKey', '')).trim();
  const pImgModel = String(read('photoImageModel', '')).trim();

  if (mode === 'bridge' && connected && ctx.bridgeCapabilities.has('photoreal')) {
    return {
      canPhotoreal: true,
      state: 'ready',
      reason: '',
      provider: 'bridge',
      model: ctx.bridgePhotorealLabel,
      backendLabel: ctx.bridgePhotorealLabel ? 'Bridge · ' + ctx.bridgePhotorealLabel : 'Bridge Photoreal',
    };
  }

  if (mode !== 'offline') {
    if (pKey.length > 0) {
      const effProv =
        pProv || (direct.provider === 'gemini' || direct.provider === 'openai' ? direct.provider : 'gemini');
      const model =
        pImgModel ||
        (effProv === direct.provider ? direct.imageModel : '') ||
        DEFAULT_IMAGE_MODELS[effProv];
      const provName = effProv === 'gemini' ? 'Gemini' : 'OpenAI';
      return {
        canPhotoreal: true,
        state: 'ready',
        reason: '',
        provider: effProv,
        model,
        backendLabel: provName + ' · ' + model,
      };
    }
    if ((direct.provider === 'gemini' || direct.provider === 'openai') && direct.apiKey.length > 0) {
      const model =
        (!pProv || pProv === direct.provider ? pImgModel : '') ||
        direct.imageModel ||
        DEFAULT_IMAGE_MODELS[direct.provider];
      const provName = direct.provider === 'gemini' ? 'Gemini' : 'OpenAI';
      return {
        canPhotoreal: true,
        state: 'ready',
        reason: '',
        provider: direct.provider,
        model,
        backendLabel: provName + ' · ' + model,
      };
    }
  }

  if (mode === 'bridge' && connected) {
    const agentName = editAgent || 'Studio Bridge';
    return {
      canPhotoreal: false,
      state: 'text-only',
      reason:
        'Edit pane uses ' +
        agentName +
        ' (3D code edits, not image generation) — Copy Scene Prompt for any image tool, or configure Image AI in Settings.',
      provider: 'bridge',
      model: '',
      backendLabel: '',
    };
  }

  if (mode === 'direct') {
    if (
      (direct.provider === 'anthropic' && direct.apiKey.length > 0) ||
      (direct.provider === 'openai-compatible' && direct.endpoint.length > 0)
    ) {
      const label = direct.provider === 'anthropic' ? 'Anthropic' : 'Custom';
      return {
        canPhotoreal: false,
        state: 'text-only',
        reason:
          'Edit provider (' +
          label +
          ') is text-only — Copy Scene Prompt for any image tool, or configure Image AI in Settings.',
        provider: direct.provider,
        model: '',
        backendLabel: '',
      };
    }
    return {canPhotoreal: false, state: 'offline', reason: '', provider: direct.provider, model: '', backendLabel: ''};
  }

  return {canPhotoreal: false, state: 'offline', reason: '', provider: '', model: '', backendLabel: ''};
}

export function updateBackendStatus() {
  const mode = String(read('backendMode', 'bridge'));
  const connected = Boolean(read('bridgeConnected', false));
  const agent = String(read('bridgeAgent', ''));
  const liveWatch = Boolean(read('bridgeLiveWatch', false));
  const url = normalizeBaseUrl(read('bridgeUrl', ''));
  if (mode === 'direct') {
    const cfg = getDirectConfig();
    const ready = isDirectConfigured(cfg);
    write('backendDotColor', ready ? '#38bdf8' : '#94a3b8');
    write('backendStatusLabel', ready ? 'Direct · ' + cfg.label : 'Direct API (setup)');
  } else if (mode === 'offline') {
    write('backendDotColor', '#94a3b8');
    write('backendStatusLabel', 'Offline');
  } else if (connected) {
    const isRemote = Boolean(url && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(url));
    const activeLabel = agent || (liveWatch ? 'Live Watch' : '');
    write('backendDotColor', activeLabel ? '#22c55e' : '#f59e0b');
    write(
      'backendStatusLabel',
      activeLabel ? (isRemote ? 'Remote · ' + activeLabel : 'Local · ' + activeLabel) : 'Bridge (no agent)',
    );
  } else {
    write('backendDotColor', '#94a3b8');
    write('backendStatusLabel', 'Offline');
  }
  const photoCap = resolvePhotoCapability();
  write('bridgeHasAgent', connected && (ctx.bridgeCapabilities.has('coding-agent') || Boolean(agent) || liveWatch));
  write('bridgeHasPhotoreal', connected && ctx.bridgeCapabilities.has('photoreal'));
  write('bridgeHasAutoFrame', connected && ctx.bridgeCapabilities.has('auto-frame'));
  const hasCycles = connected && ctx.bridgeCapabilities.has('cycles');
  write('bridgeHasCycles', hasCycles);
  write('canRenderCycles', hasCycles && isBridgeProjectActive());
  write('bridgeCyclesLabel', hasCycles ? ctx.bridgeCyclesLabel || 'Blender Cycles' : 'Blender Cycles');
  write('photoCanPhotoreal', photoCap.canPhotoreal);
  write('photoBackendLabel', photoCap.backendLabel);
  if (read('photoOpen', false)) {
    syncPhotoStageLayout();
  }
  rt.syncCreateMediaCapability();
}

export function reframePhoto() {
  ++ctx.photoCaptureGen;
  ++ctx.photoRenderGen;
  batch(() => {
    write('photoRendering', false);
    write('photoBusy', false);
    write('photoOpen', false);
    write('photoError', '');
  });
  syncPhotoStageLayout(0, 0);
}

export function exitPhotoMode() {
  ++ctx.frameAutoGen;
  if (ctx.frameAutoAbort) {
    try {
      ctx.frameAutoAbort.abort();
    } catch {
      // Ignore.
    }
    ctx.frameAutoAbort = null;
  }
  ++ctx.photoCaptureGen;
  ++ctx.photoRenderGen;
  batch(() => {
    write('photoMode', false);
    write('photoOpen', false);
    write('photoBusy', false);
    write('photoRendering', false);
    write('photoError', '');
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('sunOpen', false);
    write('frameAutoBusy', false);
    write('frameAutoError', '');
    write('frameAutoStatus', '');
  });
  if (!(read('drawerOpen', false) && String(read('activeTab', 'edit')) === 'edit')) {
    clearSelection();
  }
}

export async function saveCurrentPhoto(variant) {
  const requested = String(variant || '3d').toLowerCase();
  const useReal = requested === 'photoreal' && Boolean(ctx.photoRealBlob);
  const blob = useReal ? ctx.photoRealBlob : ctx.photo3dBlob;
  if (!blob) {
    showToast('No photo to save');
    return;
  }
  const pngBlob = await ensurePngBlob(blob);
  const variantTag = useReal ? (read('photoRenderSource', '') === 'cycles' ? 'cycles' : 'photoreal') : '3d';
  const filename = formatPhotoFilename(read('title', 'scene'), variantTag);
  triggerBlobDownload(URL.createObjectURL(pngBlob), filename, true);
  showToast('Saved ' + filename);
}

export async function shareCurrentPhoto(variant) {
  const requested = String(variant || '3d').toLowerCase();
  const useReal = requested === 'photoreal' && Boolean(ctx.photoRealBlob);
  const blob = useReal ? ctx.photoRealBlob : ctx.photo3dBlob;
  if (!blob) {
    showToast('No photo to share');
    return;
  }
  const pngBlob = await ensurePngBlob(blob);
  const variantTag = useReal ? (read('photoRenderSource', '') === 'cycles' ? 'cycles' : 'photoreal') : '3d';
  const filename = formatPhotoFilename(read('title', 'scene'), variantTag);
  const canShare = Boolean(read('photoCanNativeShare', false));
  if (canShare && typeof navigator.share === 'function' && typeof File === 'function') {
    try {
      const file = new File([pngBlob], filename, {type: 'image/png'});
      await navigator.share({
        files: [file],
        title: String(read('title', 'Three-Live Studio') || 'Three-Live Studio'),
      });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  try {
    if (navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem === 'function') {
      await navigator.clipboard.write([new ClipboardItem({'image/png': pngBlob})]);
      showToast('Copied PNG to clipboard');
      return;
    }
  } catch {
    // Fall through to download fallback.
  }
  triggerBlobDownload(URL.createObjectURL(pngBlob), filename, true);
  showToast('Clipboard unavailable — saved ' + filename);
}

export async function startPhotoCapture(orientationOverride, openOverlay = true) {
  if (!read('hasModel', false)) {
    showToast('Open a model before capturing a photo');
    return false;
  }
  updateBackendStatus();
  const orient = resolvePhotoCaptureOrientation(orientationOverride);
  const targetW = orient === 'portrait' ? 1440 : 1920;
  const targetH = orient === 'portrait' ? 1920 : 1440;
  const targetAspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  const vw =
    typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
  const vh =
    typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
  const cropAfter = vw / vh < targetAspect - 0.01;
  const gen = ++ctx.photoCaptureGen;
  ++ctx.photoRenderGen;
  ctx.photoRealBlob = null;
  const initialLayout = computePhotoStageLayout(targetW, targetH, false);
  batch(() => {
    if (openOverlay) write('photoOpen', true);
    write('photoBusy', true);
    write('photoRendering', false);
    write('photoError', '');
    write('photoTweak', '');
    write('photoViewMode', '3d');
    write('photoSplitPct', 50);
    write('photoRealDataUrl', '');
    write('photoRenderSource', '');
    write('photoPendingSource', '');
    write('photoErrorSource', '');
    write('photoOrientation', orient);
    write('photoWidth', targetW);
    write('photoHeight', targetH);
    write('photoStageW', initialLayout.widthPx);
    write('photoStageH', initialLayout.heightPx);
  });
  const tl = viewportElement();
  if (!tl) {
    write('photoBusy', false);
    showToast('3D viewer is still initializing');
    return false;
  }
  try {
    try {
      if (tl.viewer && typeof tl.viewer.flushDaylightIbl === 'function') {
        tl.viewer.flushDaylightIbl();
      }
    } catch {
      // Non-fatal if viewer has no solar IBL.
    }
    if (typeof requestAnimationFrame === 'function') {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
    let blob = await captureViewerBlob(
      tl,
      cropAfter
        ? {mimeType: 'image/png', scale: 2, maxDimension: 4096}
        : {
            mimeType: 'image/png',
            width: targetW,
            height: targetH,
            maxDimension: 2048,
            supersample: 2,
          },
    );
    if (gen !== ctx.photoCaptureGen) return false;
    if (!blob) throw new Error('Viewer returned empty photo');
    if (cropAfter) {
      blob = await cropBlobToAspect(blob, targetAspect, 2048);
      if (gen !== ctx.photoCaptureGen) return false;
    }
    const cues = harvestVisibleSceneCues(tl);
    await applyCapturedPhotoBlob(blob, gen, cues.fovDeg, cues.names);
    return gen === ctx.photoCaptureGen && Boolean(ctx.photo3dBlob);
  } catch (err) {
    if (gen !== ctx.photoCaptureGen) return false;
    write('photoBusy', false);
    showToast('Photo capture failed: ' + (err && err.message ? err.message : String(err)));
    return false;
  }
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

export function harvestVisibleSceneCues(tl) {
  let fovDeg;
  const frustumNames = [];
  const fallbackNames = [];
  try {
    const viewer = tl && tl.viewer;
    const cam = viewer && viewer.camera;
    if (cam && Number.isFinite(Number(cam.fov)) && Number(cam.fov) > 0) {
      fovDeg = Number(cam.fov);
    }
    const scene = viewer && viewer.scene;
    let projScreen = null;
    let camPos = null;
    if (cam && cam.projectionMatrix && cam.projectionMatrix.elements && cam.matrixWorldInverse && cam.matrixWorldInverse.elements) {
      projScreen = multiplyMat4(cam.projectionMatrix.elements, cam.matrixWorldInverse.elements);
      if (cam.matrixWorld && cam.matrixWorld.elements) {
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
        for (const m of mats) {
          if (m && m.name) localNames.push(m.name);
        }
        if (localNames.length === 0) return;
        for (const n of localNames) fallbackNames.push(n);
        if (!projScreen || !obj.matrixWorld || !obj.matrixWorld.elements) {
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
            try {
              geom.computeBoundingSphere();
            } catch {
              // Ignore.
            }
          }
          if (geom.boundingSphere && geom.boundingSphere.center) {
            const c = geom.boundingSphere.center;
            wx = me[0] * c.x + me[4] * c.y + me[8] * c.z + me[12];
            wy = me[1] * c.x + me[5] * c.y + me[9] * c.z + me[13];
            wz = me[2] * c.x + me[6] * c.y + me[10] * c.z + me[14];
            const sx = Math.hypot(me[0], me[1], me[2]);
            const sy = Math.hypot(me[4], me[5], me[6]);
            const sz = Math.hypot(me[8], me[9], me[10]);
            rad = (Number(geom.boundingSphere.radius) || 0) * Math.max(sx, sy, sz, 1);
          }
        }
        if (camPos && rad > 0) {
          const dist = Math.hypot(wx - camPos[0], wy - camPos[1], wz - camPos[2]);
          if (dist <= rad * 1.15) {
            for (const n of localNames) frustumNames.push(n);
            return;
          }
        }
        const cx = projScreen[0] * wx + projScreen[4] * wy + projScreen[8] * wz + projScreen[12];
        const cy = projScreen[1] * wx + projScreen[5] * wy + projScreen[9] * wz + projScreen[13];
        const cz = projScreen[2] * wx + projScreen[6] * wy + projScreen[10] * wz + projScreen[14];
        const cw = projScreen[3] * wx + projScreen[7] * wy + projScreen[11] * wz + projScreen[15];
        if (cw > 1e-4) {
          const rNdc = Math.min(2.0, (rad * 1.4) / cw);
          const nx = cx / cw;
          const ny = cy / cw;
          const nz = cz / cw;
          if (
            nx >= -1.15 - rNdc &&
            nx <= 1.15 + rNdc &&
            ny >= -1.15 - rNdc &&
            ny <= 1.15 + rNdc &&
            nz >= -1.15 - rNdc &&
            nz <= 1.15 + rNdc
          ) {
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

export async function applyCapturedPhotoBlob(blob, gen, fovDegOverride, visibleNames) {
  const img = await loadBlobAsImage(blob);
  if (gen !== ctx.photoCaptureGen) return;
  const width = img.naturalWidth || img.width || 0;
  const height = img.naturalHeight || img.height || 0;
  const uploadB64 = await blobToMaxEdgeBase64(blob, 1600);
  if (gen !== ctx.photoCaptureGen) return;
  let canShare = false;
  try {
    if (typeof navigator.canShare === 'function' && typeof File === 'function') {
      canShare = Boolean(navigator.canShare({files: [new File([blob], 'photo.png', {type: 'image/png'})]}));
    }
  } catch {
    canShare = false;
  }
  const nav = String(read('navigation', 'orbit') || 'orbit');
  const rawFieldFov = parseFloat(String(read('fieldOfView', '') || ''));
  const resolvedFov =
    Number.isFinite(Number(fovDegOverride)) && Number(fovDegOverride) > 0
      ? Number(fovDegOverride)
      : nav === 'walkthrough'
        ? Number(read('walkFov', 70)) || 70
        : Number.isFinite(rawFieldFov) && rawFieldFov > 0
          ? rawFieldFov
          : 30;
  const scenePrompt = buildPhotoScenePrompt({
    title: read('title', ''),
    subtitle: read('subtitle', ''),
    fovDeg: resolvedFov,
    navigation: nav,
    bookmarkName: read('activeBookmark', ''),
    hasSolar: Boolean(read('hasSolar', false)),
    solarDate: read('solarDate', ''),
    timeOfDay: Number(read('timeOfDay', DEFAULT_TIME_OF_DAY)),
    solarLatitude: read('solarLatitude', '') === '' ? 37.8 : Number(read('solarLatitude', 37.8)),
    solarLongitude: read('solarLongitude', '') === '' ? -122.25 : Number(read('solarLongitude', -122.25)),
    solarTz: Number(read('solarTz', localTzOffsetHours())),
    mood: activeNamedMood(ctx.lastViewerConfig && ctx.lastViewerConfig.mood),
    visibleNames,
  });
  const previewDataUrl = 'data:image/png;base64,' + uploadB64;
  const layout = computePhotoStageLayout(
    width,
    height,
    (Boolean(read('photoRealDataUrl', '')) && read('photoRenderSource', '') !== 'cycles') ||
      Boolean(read('photoError', '')) ||
      Boolean(read('frameAutoError', '')),
  );
  ctx.photo3dBlob = blob;
  ctx.photo3dUploadBase64 = uploadB64;
  batch(() => {
    write('photo3dDataUrl', previewDataUrl);
    write('photoWidth', width);
    write('photoHeight', height);
    write('photoStageW', layout.widthPx);
    write('photoStageH', layout.heightPx);
    write('photoScenePrompt', scenePrompt);
    write('photoCanNativeShare', canShare);
    write('photoBusy', false);
  });
}
