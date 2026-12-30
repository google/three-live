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
  appendPhotoPromptTweak,
  formatPhotorealError,
} from '../../lib/photoreal_prompt.mjs';
import {captureLiveCamera, captureWalkthroughPose} from './camera.ts';
import {DIRECT_PROVIDER_DEFAULTS} from './constants.ts';
import {
  resolvePhotoCapability,
  resolvePhotoCaptureOrientation,
  syncPhotoStageLayout,
  updateBackendStatus,
} from './photo.ts';
import {
  apiUrl,
  batch,
  ctx,
  getPhotoDirectConfig,
  isAllowedDirectEndpoint,
  isBridgeProjectActive,
  normalizeBaseUrl,
  read,
  showToast,
  write,
} from './state.ts';
import {base64ToBlob, blobToMaxEdgeBase64} from './utils.ts';
import {activeNamedMood, viewportElement} from './viewport.ts';

export async function runPhotorealRender(args) {
  if (read('photoRendering', false)) return;
  if (!ctx.photo3dBlob && !ctx.photo3dUploadBase64) {
    showToast('Capture a 3D photo first');
    return;
  }
  updateBackendStatus();
  const cap = resolvePhotoCapability();
  if (!cap.canPhotoreal) {
    if (String(read('backendMode', 'bridge')).trim().toLowerCase() === 'offline') {
      showToast('Switch out of Offline mode in AI settings to render photoreal');
    }
    batch(() => {
      write('backendModalTab', '');
      write('backendModalNotice', '');
      write('backendModalContext', '');
      write('photoSettingsOpen', true);
      write('backendModalOpen', true);
    });
    return;
  }
  const basePrompt = String((args && args.prompt !== undefined ? args.prompt : read('photoScenePrompt', '')) || '').trim();
  const tweak = String((args && args.tweak !== undefined ? args.tweak : read('photoTweak', '')) || '').trim();
  const fullPrompt = appendPhotoPromptTweak(basePrompt, tweak);
  const gen = ++ctx.photoRenderGen;
  batch(() => {
    write('photoRendering', true);
    write('photoPendingSource', 'photoreal');
    write('photoError', '');
    write('photoErrorSource', '');
  });
  if (read('photoOpen', false)) syncPhotoStageLayout();
  try {
    const uploadB64 =
      ctx.photo3dUploadBase64 || (ctx.photo3dBlob ? await blobToMaxEdgeBase64(ctx.photo3dBlob, 1600) : '');
    if (!uploadB64) throw new Error('Could not encode captured photo');
    let result = null;
    if (cap.provider === 'gemini') {
      const cfg = getPhotoDirectConfig('gemini');
      result = await callDirectGeminiPhotoreal(cfg, uploadB64, fullPrompt);
    } else if (cap.provider === 'openai') {
      const cfg = getPhotoDirectConfig('openai');
      result = await callDirectOpenAiPhotoreal(cfg, uploadB64, fullPrompt);
    } else if (cap.provider === 'bridge') {
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const res = await fetch(apiUrl(base, '/project/photoreal'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          imageBase64: uploadB64,
          mimeType: 'image/png',
          prompt: basePrompt,
          tweak,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data || !data.imageBase64) {
        throw new Error((data && data.error) || 'Bridge HTTP ' + res.status);
      }
      result = {
        blob: base64ToBlob(String(data.imageBase64), String(data.mimeType || 'image/png')),
      };
    } else {
      throw new Error('Unsupported photoreal provider');
    }
    if (gen !== ctx.photoRenderGen) return;
    const realBlob = result && result.blob;
    if (!realBlob) throw new Error('Image model returned no image');
    const previewB64 = await blobToMaxEdgeBase64(realBlob, 1600);
    if (gen !== ctx.photoRenderGen) return;
    const nextDataUrl = 'data:image/png;base64,' + previewB64;
    ctx.photoRealBlob = realBlob;
    batch(() => {
      write('photoRealDataUrl', nextDataUrl);
      write('photoRenderSource', 'photoreal');
      write('photoPendingSource', '');
      write('photoViewMode', 'split');
      write('photoSplitPct', 50);
      write('photoRendering', false);
      write('photoError', '');
      write('photoErrorSource', '');
    });
    syncPhotoStageLayout();
    showToast('Photoreal render ready');
  } catch (err) {
    if (gen !== ctx.photoRenderGen) return;
    const friendly = formatPhotorealError(err && err.message ? err.message : String(err));
    batch(() => {
      write('photoRendering', false);
      write('photoPendingSource', '');
      write('photoError', friendly);
      write('photoErrorSource', 'photoreal');
    });
    if (read('photoOpen', false)) syncPhotoStageLayout();
    else showToast(friendly);
  }
}

export async function runCyclesRender(args) {
  if (read('photoRendering', false)) return;
  updateBackendStatus();
  if (!Boolean(read('bridgeConnected', false)) || !ctx.bridgeCapabilities.has('cycles')) {
    showToast('Start the local bridge with --blender-bin blender to render with Cycles');
    return;
  }
  if (!isBridgeProjectActive()) {
    showToast('Cycles rendering requires an active bridge project');
    return;
  }
  const orient = resolvePhotoCaptureOrientation(undefined);
  const width = orient === 'portrait' ? 960 : 1280;
  const height = orient === 'portrait' ? 1280 : 960;
  const nav = String(read('navigation', 'orbit') || 'orbit');
  const tl = viewportElement();
  const liveCamFov = Number(tl && tl.viewer && tl.viewer.camera && tl.viewer.camera.fov);
  const rawFieldFov = Number.parseFloat(String(read('fieldOfView', '') || ''));
  const rawWalkFov = Number(read('walkFov', 70));
  const fovDeg =
    Number.isFinite(liveCamFov) && liveCamFov > 0
      ? liveCamFov
      : nav === 'walkthrough' || nav === 'fly'
        ? Number.isFinite(rawWalkFov) && rawWalkFov > 0
          ? rawWalkFov
          : 70
        : Number.isFinite(rawFieldFov) && rawFieldFov > 0
          ? rawFieldFov
          : 30;
  const rawShift = Number(read('cameraLensShift', 0));
  const lensShiftY = Number.isFinite(rawShift) ? rawShift : 0;
  const rawSamples = Number(args && args.samples);
  const samples = Number.isFinite(rawSamples) && rawSamples > 0 ? Math.max(1, Math.min(512, Math.round(rawSamples))) : 64;
  const live = captureLiveCamera();
  const payload = {
    width,
    height,
    samples,
    fovDeg,
    lensShiftY,
    orbit: live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', '')),
    targetStr: live.target || String(read('pinnedCameraTarget', '')),
    mood: activeNamedMood(ctx.lastViewerConfig && ctx.lastViewerConfig.mood),
    timeoutMs: 180000,
  };
  if (Boolean(read('hasSolar', false))) {
    const tod = Number(read('timeOfDay', 12));
    if (Number.isFinite(tod)) payload.timeOfDay = tod;
  }
  const rawExp = Number(read('viewExposure', 1.0));
  if (Number.isFinite(rawExp) && rawExp > 0) payload.exposure = rawExp;
  if (nav === 'walkthrough' || nav === 'fly') {
    const wt = captureWalkthroughPose(tl, Number(read('frameEyeHeight', 1.65)));
    if (wt && Array.isArray(wt.eyePosition) && Number.isFinite(wt.yawDeg) && Number.isFinite(wt.pitchDeg)) {
      const yaw = (wt.yawDeg * Math.PI) / 180;
      const pitch = (wt.pitchDeg * Math.PI) / 180;
      const cp = Math.cos(pitch);
      const ex = wt.eyePosition[0];
      const ey = wt.eyePosition[1];
      const ez = wt.eyePosition[2];
      payload.position = [ex, ey, ez];
      payload.target = [ex - Math.sin(yaw) * cp * 5, ey + Math.sin(pitch) * 5, ez - Math.cos(yaw) * cp * 5];
    }
  }
  const gen = ++ctx.photoRenderGen;
  batch(() => {
    write('photoRendering', true);
    write('photoPendingSource', 'cycles');
    write('photoError', '');
    write('photoErrorSource', '');
  });
  if (read('photoOpen', false)) syncPhotoStageLayout();
  try {
    const base = normalizeBaseUrl(read('bridgeUrl', ''));
    const res = await fetch(apiUrl(base, '/project/render-cycles'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data || !data.imageBase64) {
      throw new Error((data && data.error) || 'Bridge HTTP ' + res.status);
    }
    if (gen !== ctx.photoRenderGen) return;
    const realBlob = base64ToBlob(String(data.imageBase64), String(data.mimeType || 'image/png'));
    const previewB64 = await blobToMaxEdgeBase64(realBlob, 1600);
    if (gen !== ctx.photoRenderGen) return;
    ctx.photoRealBlob = realBlob;
    batch(() => {
      write('photoRealDataUrl', 'data:image/png;base64,' + previewB64);
      write('photoRenderSource', 'cycles');
      write('photoPendingSource', '');
      write('photoViewMode', 'split');
      write('photoSplitPct', 50);
      write('photoRendering', false);
      write('photoError', '');
      write('photoErrorSource', '');
    });
    syncPhotoStageLayout();
    showToast('Cycles render ready');
  } catch (err) {
    if (gen !== ctx.photoRenderGen) return;
    const msg = err && err.message ? err.message : String(err);
    batch(() => {
      write('photoRendering', false);
      write('photoPendingSource', '');
      write('photoError', msg);
      write('photoErrorSource', 'cycles');
    });
    if (read('photoOpen', false)) {
      syncPhotoStageLayout();
    } else {
      showToast(msg);
    }
  }
}

export function resolveGeminiModelEndpoint(cfg, modelOverride, allowDirectEndpoint) {
  const rawModel = String(modelOverride || (cfg && cfg.model) || DIRECT_PROVIDER_DEFAULTS.gemini.model).trim();
  const model = rawModel.replace(/^models\//i, '');
  const custom = allowDirectEndpoint ? String(read('directEndpoint', '') || '').trim() : '';
  if (custom && /:generateContent(?:\?|$)/i.test(custom)) {
    if (modelOverride) {
      return custom.replace(/\/models\/[^/?:]+:generateContent/i, '/models/' + encodeURIComponent(model) + ':generateContent');
    }
    return custom;
  }
  if (custom) {
    try {
      const u = new URL(custom);
      let prefix = u.pathname.replace(/\/+$/, '');
      const v1Idx = prefix.search(/\/v1beta(?:\/|$)/i);
      const oaIdx = prefix.search(/\/openai(?:\/|$)/i);
      if (v1Idx >= 0) prefix = prefix.slice(0, v1Idx);
      else if (oaIdx >= 0) prefix = prefix.slice(0, oaIdx);
      else if (/\/chat\/completions$/i.test(prefix)) prefix = prefix.replace(/\/chat\/completions$/i, '');
      return u.origin + prefix + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    } catch {
      // Fall through.
    }
  }
  return 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
}

function resolveGeminiImageEndpoint(cfg) {
  return resolveGeminiModelEndpoint(
    cfg,
    (cfg && cfg.imageModel) || DEFAULT_IMAGE_MODELS.gemini,
    Boolean(cfg && cfg.allowDirectEndpoint),
  );
}

function resolveOpenAiImageEditEndpoint(cfg) {
  const custom = cfg && cfg.allowDirectEndpoint ? String(read('directEndpoint', '') || '').trim() : '';
  if (custom && /\/images\/edits(?:\?|$)/i.test(custom)) return custom;
  if (custom) {
    try {
      const u = new URL(custom);
      return u.origin + '/v1/images/edits';
    } catch {
      // Fall through.
    }
  }
  return 'https://api.openai.com/v1/images/edits';
}

async function callDirectGeminiPhotoreal(cfg, uploadB64, fullPrompt) {
  if (!cfg.apiKey) throw new Error('Gemini API key required');
  const url = resolveGeminiImageEndpoint(cfg);
  if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cfg.apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {text: fullPrompt},
            {inlineData: {mimeType: 'image/png', data: uploadB64}},
          ],
        },
      ],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
      },
    }),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // Handled below.
  }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
    throw new Error('Gemini HTTP ' + res.status + ': ' + msg);
  }
  const candidates = Array.isArray(json && json.candidates) ? json.candidates : [];
  for (const cand of candidates) {
    const parts = Array.isArray(cand && cand.content && cand.content.parts) ? cand.content.parts : [];
    for (const part of parts) {
      const inline = part && (part.inlineData || part.inline_data);
      if (inline && typeof inline.data === 'string' && inline.data.length > 0) {
        return {
          blob: base64ToBlob(inline.data, String(inline.mimeType || inline.mime_type || 'image/png')),
        };
      }
    }
  }
  throw new Error('Gemini returned no image data');
}

async function callDirectOpenAiPhotoreal(cfg, uploadB64, fullPrompt) {
  if (!cfg.apiKey) throw new Error('OpenAI API key required');
  const url = resolveOpenAiImageEditEndpoint(cfg);
  if (!isAllowedDirectEndpoint(url)) throw new Error('Endpoint must be https:// or http://localhost');
  const model = String(cfg.imageModel || DEFAULT_IMAGE_MODELS.openai).trim();
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', fullPrompt);
  const uploadBlob = base64ToBlob(uploadB64, 'image/png');
  form.append('image', new File([uploadBlob], 'scene.png', {type: 'image/png'}));
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + cfg.apiKey,
    },
    body: form,
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    // Handled below.
  }
  if (!res.ok) {
    const msg = (json && json.error && json.error.message) || raw.slice(0, 240) || 'HTTP ' + res.status;
    throw new Error('OpenAI HTTP ' + res.status + ': ' + msg);
  }
  const item = Array.isArray(json && json.data) ? json.data[0] : null;
  if (item && typeof item.b64_json === 'string' && item.b64_json.length > 0) {
    return {blob: base64ToBlob(item.b64_json, 'image/png')};
  }
  if (item && typeof item.url === 'string' && item.url.length > 0) {
    const imgRes = await fetch(item.url);
    if (!imgRes.ok) throw new Error('Failed to fetch OpenAI output image: HTTP ' + imgRes.status);
    return {blob: await imgRes.blob()};
  }
  throw new Error('OpenAI returned no image data');
}
