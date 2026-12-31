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
 * Shared AI Photoreal and bridge Blender Cycles render orchestration across
 * Web, Android, and iOS using `Aether.blobs` (`bodyBlobSubstitutions`,
 * `bodyMultipart`, `responseType: 'blob'`) and `Aether.secureStorage`
 * (`secretHeaders`).
 */

import {resolveLiveOrbitAndTarget} from './camera_controller.mjs';
import {
  activeNamedMood,
  callDirectGeminiPhotoreal,
  callDirectOpenAiPhotoreal,
  getPhotoDirectConfigMeta,
  makeUniqueBlobPlaceholder,
  readBlobErrorSnippet,
} from './llm_providers.mjs';
import {
  appendPhotoPromptTweak,
  formatPhotoFilename,
  formatPhotorealError,
} from './photoreal_prompt.mjs';
import {resolvePhotoCapability, updateBackendStatus} from './settings_controller.mjs';
import {
  asStr,
  batch,
  blobUrlSafe,
  callHost,
  getFetch,
  isBridgeProjectActive,
  readBool,
  readNum,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';
import {apiUrl, normalizeBaseUrl} from './url_utils.mjs';

function syncStageIfOpen() {
  if (!readBool('photoOpen', false)) return;
  void callHost('studio.host.viewport', {
    op: 'syncPhotoStage',
    photoWidth: readNum('photoWidth', 0),
    photoHeight: readNum('photoHeight', 0),
  }).catch(() => {});
}

export function openPhotoSettingsPrompt() {
  if (readStr('backendMode', 'bridge').trim().toLowerCase() === 'offline') {
    showToast('Switch out of Offline mode in AI settings to render photoreal');
  }
  batch(() => {
    write('backendModalTab', '');
    write('backendModalNotice', '');
    write('backendModalContext', '');
    write('photoSettingsOpen', true);
    write('backendModalOpen', true);
  });
}

async function commitPhotoResultBlob(blobId, source, gen, toastText) {
  const url = await blobUrlSafe(blobId);
  if (gen !== sctx.photoRenderGen) {
    await releaseBlobSafe(blobId);
    return false;
  }
  if (!url) {
    await releaseBlobSafe(blobId);
    throw new Error('Could not build preview URL for rendered image');
  }
  if (gen !== sctx.photoRenderGen) {
    await releaseBlobSafe(blobId);
    return false;
  }
  const prevReal = sctx.photoRealBlobId;
  sctx.photoRealBlobId = blobId;
  batch(() => {
    write('photoRealDataUrl', url);
    write('photoRenderSource', source);
    write('photoPendingSource', '');
    write('photoViewMode', 'split');
    write('photoSplitPct', 50);
    write('photoRendering', false);
    write('photoError', '');
    write('photoErrorSource', '');
  });
  if (prevReal && prevReal !== blobId) {
    await releaseBlobSafe(prevReal);
  }
  void callHost('studio.host.viewport', {
    op: 'syncPhotoStage',
    photoWidth: readNum('photoWidth', 0),
    photoHeight: readNum('photoHeight', 0),
  }).catch(() => {});
  if (gen === sctx.photoRenderGen) showToast(toastText);
  return true;
}

export async function photorealRender(args) {
  if (readBool('photoRendering', false)) return;
  const srcBlobId = sctx.photo3dUploadBlobId || sctx.photo3dBlobId;
  if (!srcBlobId) {
    showToast('Capture a 3D photo first');
    return;
  }
  updateBackendStatus();
  const cap = resolvePhotoCapability();
  if (!cap.canPhotoreal) {
    openPhotoSettingsPrompt();
    return;
  }
  const a = args || {};
  const basePrompt = asStr(a.prompt !== undefined ? a.prompt : readStr('photoScenePrompt', ''), '').trim();
  const tweak = asStr(a.tweak !== undefined ? a.tweak : readStr('photoTweak', ''), '').trim();
  const fullPrompt = appendPhotoPromptTweak(basePrompt, tweak);
  const outputName = formatPhotoFilename(readStr('title', 'scene'), 'photoreal');
  const gen = ++sctx.photoRenderGen;
  batch(() => {
    write('photoRendering', true);
    write('photoPendingSource', 'photoreal');
    write('photoError', '');
    write('photoErrorSource', '');
  });
  syncStageIfOpen();

  let tempUploadBlobId = '';
  let resultBlobId = '';
  let committed = false;
  try {
    let uploadBlobId = sctx.photo3dUploadBlobId;
    if (!uploadBlobId) {
      const resized = await callHost('studio.host.image.prepare', {
        op: 'resize',
        blobId: sctx.photo3dBlobId,
        maxEdge: 1600,
        mimeType: 'image/png',
        name: 'scene-upload.png',
      });
      if (!resized || !resized.blobId) throw new Error('Could not encode captured photo');
      uploadBlobId = asStr(resized.blobId, '');
      tempUploadBlobId = uploadBlobId;
      if (gen !== sctx.photoRenderGen) return;
    }

    if (cap.provider === 'gemini') {
      const cfg = getPhotoDirectConfigMeta('gemini');
      const res = await callDirectGeminiPhotoreal(cfg, uploadBlobId, fullPrompt, outputName);
      resultBlobId = asStr(res && res.blobId, '');
    } else if (cap.provider === 'openai') {
      const cfg = getPhotoDirectConfigMeta('openai');
      const res = await callDirectOpenAiPhotoreal(cfg, uploadBlobId, fullPrompt, outputName);
      resultBlobId = asStr(res && res.blobId, '');
    } else if (cap.provider === 'bridge') {
      const fetchFn = getFetch();
      if (!fetchFn) throw new Error('Network fetch unavailable');
      const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
      const placeholder = makeUniqueBlobPlaceholder(basePrompt + tweak);
      const body = JSON.stringify({
        imageBase64: placeholder,
        mimeType: 'image/png',
        prompt: basePrompt,
        tweak,
      });
      const res = await fetchFn(apiUrl(base, '/project/photoreal'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body,
        bodyBlobSubstitutions: {[placeholder]: {blobId: uploadBlobId, encoding: 'base64'}},
        responseType: 'blob',
        maxBytes: 32 * 1024 * 1024,
        timeoutMs: 180000,
      });
      const respBlobId = res && res.blob ? asStr(res.blob.blobId, '') : '';
      try {
        if (!res || !res.ok) {
          const snippet = await readBlobErrorSnippet(respBlobId, 'Bridge HTTP ' + (res ? res.status : 'error'));
          throw new Error(snippet);
        }
        if (!respBlobId) throw new Error('Bridge HTTP ' + res.status);
        const extracted = await callHost('studio.host.image.prepare', {
          op: 'extractJsonBase64',
          blobId: respBlobId,
          path: 'imageBase64',
          mimeField: 'mimeType',
          fallbackMime: 'image/png',
          name: outputName,
        });
        if (!extracted || !extracted.blobId) {
          throw new Error(asStr(extracted && extracted.error, 'Bridge HTTP ' + res.status));
        }
        resultBlobId = asStr(extracted.blobId, '');
      } finally {
        await releaseBlobSafe(respBlobId);
      }
    } else {
      throw new Error('Unsupported photoreal provider');
    }

    if (gen !== sctx.photoRenderGen) return;
    if (!resultBlobId) throw new Error('Image model returned no image');
    committed = await commitPhotoResultBlob(resultBlobId, 'photoreal', gen, 'Photoreal render ready');
  } catch (err) {
    if (gen !== sctx.photoRenderGen) return;
    const friendly = formatPhotorealError(err && err.message ? err.message : String(err));
    batch(() => {
      write('photoRendering', false);
      write('photoPendingSource', '');
      write('photoError', friendly);
      write('photoErrorSource', 'photoreal');
    });
    if (readBool('photoOpen', false)) syncStageIfOpen();
    else showToast(friendly);
  } finally {
    if (tempUploadBlobId) await releaseBlobSafe(tempUploadBlobId);
    if (!committed && resultBlobId && resultBlobId !== sctx.photoRealBlobId) {
      await releaseBlobSafe(resultBlobId);
    }
  }
}

export async function renderCycles(args) {
  if (readBool('photoRendering', false)) return;
  updateBackendStatus();
  if (!readBool('bridgeConnected', false) || !sctx.bridgeCapabilities.has('cycles')) {
    showToast('Start the local bridge with --blender-bin blender to render with Cycles');
    return;
  }
  if (!isBridgeProjectActive()) {
    showToast('Cycles rendering requires an active bridge project');
    return;
  }
  const fetchFn = getFetch();
  if (!fetchFn) {
    showToast('Network fetch unavailable');
    return;
  }
  const vp = await callHost('studio.host.viewport', {op: 'photoViewport'}).catch(() => null);
  const rawOrient = readStr('photoOrientation', '').trim().toLowerCase();
  const orient =
    rawOrient === 'portrait' || rawOrient === '3:4'
      ? 'portrait'
      : rawOrient === 'landscape' || rawOrient === '4:3'
        ? 'landscape'
        : vp && Number(vp.height) > Number(vp.width)
          ? 'portrait'
          : 'landscape';
  const width = orient === 'portrait' ? 960 : 1280;
  const height = orient === 'portrait' ? 1280 : 960;
  const nav = readStr('navigation', 'orbit') || 'orbit';
  const live = await callHost('threeLive.readCamera', {}).catch(() => null);
  const liveFov = live && typeof live.fovDeg === 'number' ? live.fovDeg : NaN;
  const rawFieldFov = parseFloat(readStr('fieldOfView', ''));
  const rawWalkFov = readNum('walkFov', 70);
  const fovDeg =
    Number.isFinite(liveFov) && liveFov > 0
      ? liveFov
      : Number.isFinite(sctx.lastCapturedFovDeg) && sctx.lastCapturedFovDeg > 0
        ? sctx.lastCapturedFovDeg
        : nav === 'walkthrough' || nav === 'fly'
          ? Number.isFinite(rawWalkFov) && rawWalkFov > 0
            ? rawWalkFov
            : 70
          : Number.isFinite(rawFieldFov) && rawFieldFov > 0
            ? rawFieldFov
            : 30;
  const rawShift = readNum('cameraLensShift', 0);
  const lensShiftY = Number.isFinite(rawShift) ? rawShift : 0;
  const a = args || {};
  const rawSamples = Number(a.samples);
  const samples =
    Number.isFinite(rawSamples) && rawSamples > 0 ? Math.max(1, Math.min(512, Math.round(rawSamples))) : 64;
  const {orbit: liveOrbit, target: liveTarget} = resolveLiveOrbitAndTarget(live);
  const payload = {
    width,
    height,
    samples,
    fovDeg,
    lensShiftY,
    orbit: liveOrbit || readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', ''),
    targetStr: liveTarget || sctx.lastCameraTarget || readStr('pinnedCameraTarget', ''),
    mood: activeNamedMood(sctx.lastViewerConfig && sctx.lastViewerConfig.mood),
    timeoutMs: 180000,
  };
  if (readBool('hasSolar', false)) {
    const tod = readNum('timeOfDay', 12);
    if (Number.isFinite(tod)) payload.timeOfDay = tod;
  }
  const rawExp = readNum('viewExposure', 1.0);
  if (Number.isFinite(rawExp) && rawExp > 0) payload.exposure = rawExp;
  if (nav === 'walkthrough' || nav === 'fly') {
    const wt =
      live && live.walkPose && typeof live.walkPose === 'object' ? live.walkPose : sctx.lastWalkPose;
    if (
      wt &&
      Array.isArray(wt.eyePosition) &&
      wt.eyePosition.length >= 3 &&
      Number.isFinite(Number(wt.yawDeg)) &&
      Number.isFinite(Number(wt.pitchDeg))
    ) {
      const yaw = (Number(wt.yawDeg) * Math.PI) / 180;
      const pitch = (Number(wt.pitchDeg) * Math.PI) / 180;
      const cp = Math.cos(pitch);
      const ex = Number(wt.eyePosition[0]);
      const ey = Number(wt.eyePosition[1]);
      const ez = Number(wt.eyePosition[2]);
      payload.position = [ex, ey, ez];
      payload.target = [ex - Math.sin(yaw) * cp * 5, ey + Math.sin(pitch) * 5, ez - Math.cos(yaw) * cp * 5];
    }
  }
  const gen = ++sctx.photoRenderGen;
  batch(() => {
    write('photoRendering', true);
    write('photoPendingSource', 'cycles');
    write('photoError', '');
    write('photoErrorSource', '');
  });
  syncStageIfOpen();

  let respBlobId = '';
  let resultBlobId = '';
  let committed = false;
  try {
    const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
    const res = await fetchFn(apiUrl(base, '/project/render-cycles'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
      responseType: 'blob',
      maxBytes: 32 * 1024 * 1024,
      timeoutMs: 190000,
    });
    respBlobId = res && res.blob ? asStr(res.blob.blobId, '') : '';
    if (!res || !res.ok) {
      const snippet = await readBlobErrorSnippet(respBlobId, 'Bridge HTTP ' + (res ? res.status : 'error'));
      throw new Error(snippet);
    }
    if (!respBlobId) throw new Error('Bridge HTTP ' + res.status);
    if (gen !== sctx.photoRenderGen) return;
    const extracted = await callHost('studio.host.image.prepare', {
      op: 'extractJsonBase64',
      blobId: respBlobId,
      path: 'imageBase64',
      mimeField: 'mimeType',
      fallbackMime: 'image/png',
      name: formatPhotoFilename(readStr('title', 'scene'), 'cycles'),
    });
    if (!extracted || !extracted.blobId) {
      throw new Error(asStr(extracted && extracted.error, 'Bridge HTTP ' + res.status));
    }
    resultBlobId = asStr(extracted.blobId, '');
    if (gen !== sctx.photoRenderGen) return;
    committed = await commitPhotoResultBlob(resultBlobId, 'cycles', gen, 'Cycles render ready');
  } catch (err) {
    if (gen !== sctx.photoRenderGen) return;
    const msg = err && err.message ? err.message : String(err);
    batch(() => {
      write('photoRendering', false);
      write('photoPendingSource', '');
      write('photoError', msg);
      write('photoErrorSource', 'cycles');
    });
    if (readBool('photoOpen', false)) syncStageIfOpen();
    else showToast(msg);
  } finally {
    if (respBlobId) await releaseBlobSafe(respBlobId);
    if (!committed && resultBlobId && resultBlobId !== sctx.photoRealBlobId) {
      await releaseBlobSafe(resultBlobId);
    }
  }
}
