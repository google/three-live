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
 * Shared Photo Mode, Viewfinder, capture (`A7` `threeLive.capturePhoto`),
 * save (`studio.host.files.save`), share (`A5` `Aether.share`), and
 * `Aether.blobs` lifecycle controller across Web, Android, and iOS.
 */

import {DEFAULT_TIME_OF_DAY} from './bridge_setup.mjs';
import {activeNamedMood} from './llm_providers.mjs';
import {openPhotoSettingsPrompt, photorealRender, renderCycles} from './photo_render.mjs';
import {
  buildPhotorealScenePrompt,
  formatPhotoFilename,
  normalizePhotoOrientation,
} from './photoreal_prompt.mjs';
import {clearSelection} from './selection.mjs';
import {resolvePhotoCapability, updateBackendStatus} from './settings_controller.mjs';
import {localTzOffsetHours} from './solar.mjs';
import {
  asStr,
  batch,
  blobUrlSafe,
  callHost,
  isBridgeProjectActive,
  readBool,
  readNum,
  readStr,
  releaseBlobSafe,
  sctx,
  shareNative,
  showToast,
  write,
} from './studio_store.mjs';

export function resolveEffectiveOrientation(rawOverride, viewport) {
  const raw = rawOverride !== undefined && rawOverride !== null ? asStr(rawOverride, '') : readStr('photoOrientation', '');
  const s = raw.trim().toLowerCase();
  if (s === 'portrait' || s === '3:4') return 'portrait';
  if (s === 'landscape' || s === '4:3') return 'landscape';
  const vw = viewport && Number(viewport.width) > 0 ? Number(viewport.width) : 1280;
  const vh = viewport && Number(viewport.height) > 0 ? Number(viewport.height) : 800;
  return vh > vw ? 'portrait' : 'landscape';
}

export async function releasePhotoBlobs(clearState = false) {
  const ids = new Set();
  if (sctx.photo3dBlobId) ids.add(sctx.photo3dBlobId);
  if (sctx.photo3dUploadBlobId) ids.add(sctx.photo3dUploadBlobId);
  if (sctx.photoRealBlobId) ids.add(sctx.photoRealBlobId);
  sctx.photo3dBlobId = '';
  sctx.photo3dUploadBlobId = '';
  sctx.photoRealBlobId = '';
  sctx.lastWalkPose = null;
  sctx.lastCapturedFovDeg = NaN;
  if (clearState) {
    batch(() => {
      write('photo3dDataUrl', '');
      write('photoRealDataUrl', '');
      write('photoRenderSource', '');
      write('photoPendingSource', '');
      write('photoErrorSource', '');
      write('photoError', '');
      write('photoTweak', '');
      write('photoViewMode', '3d');
      write('photoWidth', 0);
      write('photoHeight', 0);
    });
  }
  const list = Array.from(ids);
  for (let i = 0; i < list.length; i++) {
    await releaseBlobSafe(list[i]);
  }
}

export async function enterPhotoMode() {
  if (!readBool('hasModel', false)) {
    showToast('Open a model before opening Photo mode');
    return;
  }
  const vp = await callHost('studio.host.viewport', {op: 'photoViewport'}).catch(() => null);
  const orient = resolveEffectiveOrientation(undefined, vp);
  const canShare = vp ? Boolean(vp.canNativeShare) : sctx.platform !== 'web';
  batch(() => {
    write('photoMode', true);
    write('photoOpen', false);
    write('layersOpen', false);
    write('sunOpen', false);
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('frameAutoError', '');
    write('photoError', '');
    write('photoOrientation', orient);
    write('photoCanNativeShare', canShare);
  });
  updateBackendStatus();
  void callHost('studio.host.viewport', {op: 'syncPhotoStage', photoWidth: 0, photoHeight: 0}).catch(() => {});
}

export function reframePhoto() {
  sctx.photoCaptureGen += 1;
  sctx.photoRenderGen += 1;
  batch(() => {
    write('photoRendering', false);
    write('photoBusy', false);
    write('photoOpen', false);
    write('photoError', '');
  });
  void callHost('studio.host.viewport', {op: 'syncPhotoStage', photoWidth: 0, photoHeight: 0}).catch(() => {});
}

export function exitPhotoMode() {
  sctx.frameAutoGen += 1;
  if (sctx.frameAutoAbort) {
    try { sctx.frameAutoAbort.abort(); } catch { /* ignore */ }
    sctx.frameAutoAbort = null;
  }
  sctx.photoCaptureGen += 1;
  sctx.photoRenderGen += 1;
  const keepSel = readBool('drawerOpen', false) && readStr('activeTab', 'edit') === 'edit';
  batch(() => {
    write('photoMode', false);
    write('photoOpen', false);
    write('photoBusy', false);
    write('photoRendering', false);
    write('photoError', '');
    write('photoErrorSource', '');
    write('photoPendingSource', '');
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('sunOpen', false);
    write('frameAutoBusy', false);
    write('frameAutoError', '');
    write('frameAutoStatus', '');
  });
  if (!keepSel) clearSelection();
  void releasePhotoBlobs(true);
}

export async function setPhotoOrientation(rawOrientation) {
  const raw = rawOrientation !== undefined && rawOrientation !== null ? asStr(rawOrientation, '').trim() : '';
  const cur = readStr('photoOrientation', '');
  const open = readBool('photoOpen', false);
  const busy = readBool('photoBusy', false);
  const vp = await callHost('studio.host.viewport', {op: 'photoViewport'}).catch(() => null);
  const next =
    raw === 'landscape' || raw === 'portrait'
      ? normalizePhotoOrientation(raw)
      : resolveEffectiveOrientation(raw || undefined, vp);
  if (cur === next && open && !busy) return;
  if (open && readBool('hasModel', false)) {
    await startPhotoCapture(next, true);
    return;
  }
  write('photoOrientation', next);
  void callHost('studio.host.viewport', {op: 'syncPhotoStage', photoWidth: 0, photoHeight: 0}).catch(() => {});
}

async function applyCapturedPhoto(cap, orient, targetAspect, gen, canShare) {
  const rawBlobId = asStr(cap && cap.blobId, '').trim();
  if (!rawBlobId) throw new Error('Viewer returned empty photo');
  const fullName = formatPhotoFilename(readStr('title', 'scene'), '3d');
  let fullBlobId = '';
  let uploadBlobId = '';
  let committed = false;
  try {
    const resized = await callHost('studio.host.image.prepare', {
      op: 'resize',
      blobId: rawBlobId,
      aspectRatio: targetAspect,
      maxEdge: 2048,
      mimeType: 'image/png',
      name: fullName,
    });
    if (gen !== sctx.photoCaptureGen) return false;
    fullBlobId = asStr(resized && resized.blobId, '') || rawBlobId;
    const width = Number(resized && resized.width) || Number(cap && cap.width) || (orient === 'portrait' ? 1440 : 1920);
    const height = Number(resized && resized.height) || Number(cap && cap.height) || (orient === 'portrait' ? 1920 : 1440);
    if (Math.max(width, height) > 1600) {
      const up = await callHost('studio.host.image.prepare', {
        op: 'resize',
        blobId: fullBlobId,
        maxEdge: 1600,
        mimeType: 'image/png',
        name: 'scene-upload.png',
      });
      if (gen !== sctx.photoCaptureGen) return false;
      uploadBlobId = asStr(up && up.blobId, '') || fullBlobId;
    } else {
      uploadBlobId = fullBlobId;
    }
    const previewUrl = await blobUrlSafe(fullBlobId);
    if (gen !== sctx.photoCaptureGen) return false;
    if (!previewUrl) throw new Error('Could not build preview URL for captured photo');

    const wp = cap && cap.walkPose && typeof cap.walkPose === 'object' ? cap.walkPose : null;
    const nextWalkPose = wp && Array.isArray(wp.eyePosition) && wp.eyePosition.length >= 3 ? wp : null;
    const rawFov = Number(cap && cap.fovDeg);
    const nextCapturedFov = Number.isFinite(rawFov) && rawFov > 0 ? rawFov : NaN;
    const nav = readStr('navigation', 'orbit') || 'orbit';
    const rawFieldFov = parseFloat(readStr('fieldOfView', ''));
    const resolvedFov =
      Number.isFinite(rawFov) && rawFov > 0
        ? rawFov
        : nav === 'walkthrough' || nav === 'fly'
          ? readNum('walkFov', 70) || 70
          : Number.isFinite(rawFieldFov) && rawFieldFov > 0
            ? rawFieldFov
            : 30;
    const visibleNames = Array.isArray(cap && cap.visibleNames) ? cap.visibleNames : [];
    const latRaw = readStr('solarLatitude', '');
    const lonRaw = readStr('solarLongitude', '');
    const scenePrompt = buildPhotorealScenePrompt({
      title: readStr('title', ''),
      subtitle: readStr('subtitle', ''),
      fovDeg: resolvedFov,
      navigation: nav,
      bookmarkName: readStr('activeBookmark', ''),
      hasSolar: readBool('hasSolar', false),
      solarDate: readStr('solarDate', ''),
      timeOfDay: readNum('timeOfDay', DEFAULT_TIME_OF_DAY),
      solarLatitude: latRaw === '' ? 37.8 : Number(latRaw),
      solarLongitude: lonRaw === '' ? -122.25 : Number(lonRaw),
      solarTz: readNum('solarTz', localTzOffsetHours()),
      mood: activeNamedMood(sctx.lastViewerConfig && sctx.lastViewerConfig.mood),
      visibleNames,
    });

    if (gen !== sctx.photoCaptureGen) return false;
    const prev3d = sctx.photo3dBlobId;
    const prevUp = sctx.photo3dUploadBlobId;
    sctx.lastWalkPose = nextWalkPose;
    sctx.lastCapturedFovDeg = nextCapturedFov;
    sctx.photo3dBlobId = fullBlobId;
    sctx.photo3dUploadBlobId = uploadBlobId;
    committed = true;
    batch(() => {
      write('photo3dDataUrl', previewUrl);
      write('photoWidth', width);
      write('photoHeight', height);
      write('photoScenePrompt', scenePrompt);
      write('photoCanNativeShare', canShare);
      write('photoBusy', false);
    });
    if (prev3d && prev3d !== fullBlobId && prev3d !== uploadBlobId) await releaseBlobSafe(prev3d);
    if (prevUp && prevUp !== prev3d && prevUp !== fullBlobId && prevUp !== uploadBlobId) await releaseBlobSafe(prevUp);
    void callHost('studio.host.viewport', {op: 'syncPhotoStage', photoWidth: width, photoHeight: height}).catch(() => {});
    return true;
  } finally {
    if (rawBlobId && rawBlobId !== fullBlobId && rawBlobId !== uploadBlobId) {
      await releaseBlobSafe(rawBlobId);
    }
    if (!committed) {
      if (uploadBlobId && uploadBlobId !== fullBlobId && uploadBlobId !== rawBlobId) {
        await releaseBlobSafe(uploadBlobId);
      }
      if (fullBlobId && fullBlobId !== rawBlobId) {
        await releaseBlobSafe(fullBlobId);
      }
      if (rawBlobId) await releaseBlobSafe(rawBlobId);
    }
  }
}

export async function startPhotoCapture(orientationOverride, openOverlay = true) {
  if (!readBool('hasModel', false)) {
    showToast('Open a model before capturing a photo');
    return false;
  }
  updateBackendStatus();
  const vp = await callHost('studio.host.viewport', {op: 'photoViewport'}).catch(() => null);
  const orient = resolveEffectiveOrientation(orientationOverride, vp);
  const canShare = vp ? Boolean(vp.canNativeShare) : sctx.platform !== 'web';
  const targetW = orient === 'portrait' ? 1440 : 1920;
  const targetH = orient === 'portrait' ? 1920 : 1440;
  const targetAspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  const gen = ++sctx.photoCaptureGen;
  sctx.photoRenderGen += 1;
  const prevReal = sctx.photoRealBlobId;
  sctx.photoRealBlobId = '';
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
    write('photoCanNativeShare', canShare);
  });
  if (prevReal) void releaseBlobSafe(prevReal);
  void callHost('studio.host.viewport', {op: 'syncPhotoStage', photoWidth: targetW, photoHeight: targetH}).catch(() => {});
  try {
    if (sctx.platform === 'web' && typeof requestAnimationFrame === 'function') {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
    if (gen !== sctx.photoCaptureGen) return false;
    const cap = await callHost('threeLive.capturePhoto', {
      options: {
        mimeType: 'image/png',
        scale: 2,
        maxDimension: sctx.platform === 'web' ? 4096 : 2048,
      },
    });
    if (gen !== sctx.photoCaptureGen) {
      if (cap && cap.blobId) await releaseBlobSafe(cap.blobId);
      return false;
    }
    return await applyCapturedPhoto(cap, orient, targetAspect, gen, canShare);
  } catch (err) {
    if (gen !== sctx.photoCaptureGen) return false;
    write('photoBusy', false);
    showToast('Photo capture failed: ' + (err && err.message ? err.message : String(err)));
    return false;
  }
}

export async function shootPhoto(args) {
  if (!readBool('hasModel', false)) {
    showToast('Open a model before capturing a photo');
    return;
  }
  if (readBool('photoBusy', false) || readBool('photoRendering', false) || readBool('frameAutoBusy', false)) {
    return;
  }
  const action = asStr(args && args.action, 'photoreal').trim().toLowerCase() || 'photoreal';
  if (action === 'photoreal') {
    updateBackendStatus();
    if (!resolvePhotoCapability().canPhotoreal) {
      openPhotoSettingsPrompt();
      return;
    }
  }
  if (action === 'cycles') {
    updateBackendStatus();
    if (!readBool('bridgeConnected', false) || !sctx.bridgeCapabilities.has('cycles')) {
      showToast('Start the local bridge with --blender-bin blender to render with Cycles');
      return;
    }
    if (!isBridgeProjectActive()) {
      showToast('Cycles rendering requires an active bridge project');
      return;
    }
  }
  clearSelection();
  batch(() => {
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('sunOpen', false);
    write('frameAutoError', '');
  });
  const opensOverlay = action === 'photoreal' || action === 'cycles';
  const ok = await startPhotoCapture(undefined, opensOverlay);
  if (!ok) {
    if (opensOverlay && readBool('photoMode', false)) write('photoOpen', false);
    return;
  }
  if (action === 'photoreal') {
    await photorealRender({tweak: '', prompt: readStr('photoScenePrompt', '')});
  } else if (action === 'cycles') {
    await renderCycles({});
  } else if (action === 'save') {
    await savePhoto({variant: '3d'});
  } else if (action === 'share') {
    await sharePhoto({variant: '3d'});
  }
}

export async function onPhotoCaptured(args) {
  const ev = args || {};
  // TEMPORARY(S5a->S5b): Forward mobile silent captures triggered by S5b
  // DirectLlm visual turns and bridge capture requests to the host waiter.
  const hasRev =
    ev.revision !== undefined && ev.revision !== null && ev.revision !== '' && typeof ev.revision !== 'boolean';
  const rev = hasRev ? Number(ev.revision) : NaN;
  if (sctx.platform !== 'web' && Number.isFinite(rev) && rev >= 0) {
    const res = await callHost('studio.host.viewport', {
      op: 'silentCapture',
      revision: rev,
      filePath: asStr(ev.filePath, ''),
      width: Number(ev.width) || 0,
      height: Number(ev.height) || 0,
      fovDeg: Number(ev.fovDeg) || 30,
      visibleNamesJson: asStr(ev.visibleNamesJson, ''),
      walkPoseJson: asStr(ev.walkPoseJson, ''),
      error: asStr(ev.error, ''),
    }).catch(() => null);
    if (res && res.consumed) {
      const bid = asStr(ev.blobId, '').trim();
      if (bid) await releaseBlobSafe(bid);
      return;
    }
  }
  const blobId = asStr(ev.blobId, '').trim();
  if (blobId) {
    const gen = sctx.photoCaptureGen;
    const orient = resolveEffectiveOrientation(undefined, null);
    let visibleNames = [];
    try {
      if (typeof ev.visibleNamesJson === 'string' && ev.visibleNamesJson) {
        visibleNames = JSON.parse(ev.visibleNamesJson);
      }
    } catch { /* ignore */ }
    let walkPose = null;
    try {
      if (typeof ev.walkPoseJson === 'string' && ev.walkPoseJson) {
        walkPose = JSON.parse(ev.walkPoseJson);
      }
    } catch { /* ignore */ }
    try {
      await applyCapturedPhoto(
        {
          blobId,
          width: Number(ev.width) || 0,
          height: Number(ev.height) || 0,
          fovDeg: Number(ev.fovDeg) || 30,
          visibleNames,
          walkPose,
        },
        orient,
        orient === 'portrait' ? 3 / 4 : 4 / 3,
        gen,
        readBool('photoCanNativeShare', sctx.platform !== 'web'),
      );
    } catch (err) {
      write('photoBusy', false);
      showToast('Photo load failed: ' + (err && err.message ? err.message : String(err)));
    }
  }
}

function selectActivePhotoTarget(variantRaw) {
  const requested = asStr(variantRaw, '3d').trim().toLowerCase();
  const useReal = requested === 'photoreal' && Boolean(sctx.photoRealBlobId);
  const blobId = useReal ? sctx.photoRealBlobId : sctx.photo3dBlobId;
  const variantTag = useReal ? (readStr('photoRenderSource', '') === 'cycles' ? 'cycles' : 'photoreal') : '3d';
  const filename = formatPhotoFilename(readStr('title', 'scene'), variantTag);
  return {blobId, filename};
}

export async function savePhoto(args) {
  const {blobId, filename} = selectActivePhotoTarget(args && args.variant);
  if (!blobId) {
    showToast('No photo to save');
    return;
  }
  try {
    const res = await callHost('studio.host.files.save', {
      blobId,
      filename,
      mimeType: 'image/png',
    });
    if (res && res.error) {
      showToast('Save failed: ' + asStr(res.error, 'error'));
    }
  } catch (err) {
    showToast('Save failed: ' + (err && err.message ? err.message : String(err)));
  }
}

export async function sharePhoto(args) {
  const {blobId, filename} = selectActivePhotoTarget(args && args.variant);
  if (!blobId) {
    showToast('No photo to share');
    return;
  }
  const title = readStr('title', 'Three-Live Studio') || 'Three-Live Studio';
  if (sctx.platform !== 'web' || readBool('photoCanNativeShare', false)) {
    try {
      await shareNative({blobId, title});
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (sctx.platform !== 'web') {
        showToast('Share failed: ' + (err && err.message ? err.message : String(err)));
        return;
      }
    }
  }
  if (sctx.platform === 'web') {
    const copied = await callHost('studio.host.viewport', {op: 'copyImage', blobId}).catch(() => null);
    if (copied && copied.copied) {
      showToast('Copied PNG to clipboard');
      return;
    }
    try {
      await callHost('studio.host.files.save', {
        blobId,
        filename,
        mimeType: 'image/png',
        toastPrefix: 'Clipboard unavailable — saved ',
      });
    } catch (err) {
      showToast('Share failed: ' + (err && err.message ? err.message : String(err)));
    }
  }
}

export function openPhotoAiSettings() {
  batch(() => {
    write('backendModalTab', '');
    write('backendModalNotice', '');
    write('backendModalContext', '');
    write('photoSettingsOpen', true);
    write('backendModalOpen', true);
  });
  updateBackendStatus();
}

export function openAutoFrameAiSettings() {
  const connected = readBool('bridgeConnected', false);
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

export function dismissPhotoError() {
  batch(() => {
    write('photoError', '');
    write('photoErrorSource', '');
  });
  if (readBool('photoOpen', false)) {
    void callHost('studio.host.viewport', {
      op: 'syncPhotoStage',
      photoWidth: readNum('photoWidth', 0),
      photoHeight: readNum('photoHeight', 0),
    }).catch(() => {});
  }
}
