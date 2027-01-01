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
 * Shared provider settings, write-only API-key storage (`A4`
 * `Aether.secureStorage`), and unified backend/photoreal capability status
 * across Web, Android, and iOS.
 */

import {
  DIRECT_PROVIDERS,
  DIRECT_PROVIDER_DEFAULTS,
  PHOTO_PROVIDERS,
  computeDirectAllowedHosts,
  computePhotoAllowedHosts,
  directSecretKey,
  getDirectConfigMeta,
  hasDirectKeyFor,
  hasPhotoKeyFor,
  isDirectConfiguredMeta,
  normalizeDirectProvider,
  normalizePhotoProvider,
  photoSecretKey,
} from './llm_providers.mjs';
import {DEFAULT_IMAGE_MODELS} from './photoreal_prompt.mjs';
import {
  asStr,
  batch,
  callHost,
  getSecureStorage,
  isBridgeProjectActive,
  readBool,
  readNum,
  readStr,
  savePref,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {isAllowedDirectEndpoint, isLoopbackUrl, normalizeBaseUrl} from './url_utils.mjs';

function syncHasKeyFlags() {
  const dProv = normalizeDirectProvider(readStr('directProvider', 'gemini'));
  const savedP = normalizePhotoProvider(readStr('photoProvider', ''));
  const effP = savedP || (dProv === 'openai' ? 'openai' : 'gemini');
  sctx.directHasKey = hasDirectKeyFor(dProv);
  sctx.photoHasKey = hasPhotoKeyFor(effP);
  batch(() => {
    write('directHasKey', sctx.directHasKey);
    write('photoHasKey', sctx.photoHasKey);
  });
}

const PRINTABLE_ASCII_SECRET_RE = /^[\x20-\x7e]{1,16384}$/;

function isPrintableAsciiSecret(val) {
  return typeof val === 'string' && val.length > 0 && val.length <= 16384 && PRINTABLE_ASCII_SECRET_RE.test(val);
}

export async function refreshStoredKeyFlags() {
  const sec = getSecureStorage();
  const nextDirect = {};
  const nextPhoto = {};
  if (sec && typeof sec.has === 'function') {
    for (let i = 0; i < DIRECT_PROVIDERS.length; i++) {
      const p = DIRECT_PROVIDERS[i];
      try {
        nextDirect[p] = Boolean(await sec.has(directSecretKey(p)));
      } catch {
        nextDirect[p] = false;
      }
    }
    for (let i = 0; i < PHOTO_PROVIDERS.length; i++) {
      const p = PHOTO_PROVIDERS[i];
      try {
        nextPhoto[p] = Boolean(await sec.has(photoSecretKey(p)));
      } catch {
        nextPhoto[p] = false;
      }
    }
  }
  sctx.directHasKeys = nextDirect;
  sctx.photoHasKeys = nextPhoto;
  syncHasKeyFlags();
}

export async function migrateLegacyKeys() {
  const dProv = normalizeDirectProvider(readStr('directProvider', 'gemini'));
  const dEndpoint = readStr('directEndpoint', '').trim();
  const pProv = normalizePhotoProvider(readStr('photoProvider', ''));
  const effP = pProv || (dProv === 'gemini' || dProv === 'openai' ? dProv : 'gemini');
  await callHost('studio.host.keys.migrateLegacy', {
    op: 'migrate',
    directProvider: dProv,
    directSecretKey: directSecretKey(dProv),
    directAllowedHosts: computeDirectAllowedHosts(dProv, dEndpoint),
    photoSecretKey: photoSecretKey(effP),
    photoAllowedHosts: computePhotoAllowedHosts(effP),
  }).catch(() => null);
  await refreshStoredKeyFlags();
}

export function resolvePhotoCapability() {
  const mode = readStr('backendMode', 'bridge').trim().toLowerCase();
  const connected = readBool('bridgeConnected', false);
  const editAgent = readStr('bridgeAgent', '').trim();
  const direct = getDirectConfigMeta();
  const pProv = normalizePhotoProvider(readStr('photoProvider', ''));
  const pImgModel = readStr('photoImageModel', '').trim();

  if (mode === 'bridge' && connected && sctx.bridgeCapabilities.has('photoreal')) {
    return {
      canPhotoreal: true,
      state: 'ready',
      reason: '',
      provider: 'bridge',
      model: sctx.bridgePhotorealLabel,
      backendLabel: sctx.bridgePhotorealLabel ? 'Bridge · ' + sctx.bridgePhotorealLabel : 'Bridge Photoreal',
    };
  }

  if (mode !== 'offline') {
    const effDedicatedProv =
      pProv || (direct.provider === 'gemini' || direct.provider === 'openai' ? direct.provider : 'gemini');
    if (hasPhotoKeyFor(effDedicatedProv)) {
      const model =
        pImgModel ||
        (effDedicatedProv === direct.provider ? direct.imageModel : '') ||
        DEFAULT_IMAGE_MODELS[effDedicatedProv];
      const provName = effDedicatedProv === 'gemini' ? 'Gemini' : 'OpenAI';
      return {
        canPhotoreal: true,
        state: 'ready',
        reason: '',
        provider: effDedicatedProv,
        model,
        backendLabel: provName + ' · ' + model,
      };
    }
    if ((direct.provider === 'gemini' || direct.provider === 'openai') && direct.hasKey) {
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
      (direct.provider === 'anthropic' && direct.hasKey) ||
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
  const mode = readStr('backendMode', 'bridge');
  const connected = readBool('bridgeConnected', false);
  const agent = readStr('bridgeAgent', '');
  const liveWatch = readBool('bridgeLiveWatch', false);
  const url = normalizeBaseUrl(readStr('bridgeUrl', ''));
  let dot = '#94a3b8';
  let label = 'Offline';
  if (mode === 'direct') {
    const cfg = getDirectConfigMeta();
    const ready = isDirectConfiguredMeta(cfg);
    dot = ready ? '#38bdf8' : '#94a3b8';
    label = ready ? 'Direct · ' + cfg.label : 'Direct API (setup)';
  } else if (mode === 'offline') {
    dot = '#94a3b8';
    label = 'Offline';
  } else if (connected) {
    const isRemote = Boolean(url && !isLoopbackUrl(url));
    const activeLabel = agent || (liveWatch ? 'Live Watch' : '');
    dot = activeLabel ? '#22c55e' : '#f59e0b';
    label = activeLabel
      ? isRemote
        ? 'Remote · ' + activeLabel
        : 'Local · ' + activeLabel
      : 'Bridge (no agent)';
  }
  const photoCap = resolvePhotoCapability();
  const hasCycles = connected && sctx.bridgeCapabilities.has('cycles');
  batch(() => {
    write('backendDotColor', dot);
    write('backendStatusLabel', label);
    write('bridgeHasAgent', connected && (sctx.bridgeCapabilities.has('coding-agent') || Boolean(agent) || liveWatch));
    write('bridgeHasPhotoreal', connected && sctx.bridgeCapabilities.has('photoreal'));
    write('bridgeHasAutoFrame', connected && sctx.bridgeCapabilities.has('auto-frame'));
    write('bridgeHasCycles', hasCycles);
    write('canRenderCycles', hasCycles && isBridgeProjectActive());
    write(
      'bridgeScratchActive',
      connected && mode === 'bridge' && !isBridgeProjectActive() && sctx.bridgeCapabilities.has('scratch-edit'),
    );
    write('bridgeCyclesLabel', hasCycles ? sctx.bridgeCyclesLabel || 'Blender Cycles' : 'Blender Cycles');
    write('photoCanPhotoreal', photoCap.canPhotoreal);
    write('photoBackendLabel', photoCap.backendLabel);
  });
  if (readBool('photoOpen', false)) {
    void callHost('studio.host.viewport', {
      op: 'syncPhotoStage',
      photoWidth: readNum('photoWidth', 0),
      photoHeight: readNum('photoHeight', 0),
    }).catch(() => {});
  }
  if (typeof sreg.syncCreateMediaCapability === 'function') sreg.syncCreateMediaCapability();
}

export function selectDirectProvider(rawProvider) {
  const provider = normalizeDirectProvider(rawProvider);
  const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
  batch(() => {
    write('directProvider', provider);
    write('directModel', def.model);
    write('directImageModel', '');
    write('directApiKey', '');
    if (provider !== 'openai-compatible') write('directEndpoint', '');
  });
  syncHasKeyFlags();
  updateBackendStatus();
}

export async function saveDirectSettings(opts) {
  const clearKey = Boolean(opts && opts.clearKey);
  const provider = normalizeDirectProvider(readStr('directProvider', 'gemini'));
  const endpoint = readStr('directEndpoint', '').trim();
  const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
  if (endpoint && (/[\x00-\x1f\x7f\\]/.test(endpoint) || !isAllowedDirectEndpoint(endpoint))) {
    showToast('Endpoint must be https:// or http://localhost');
    return;
  }
  const allowedHosts = computeDirectAllowedHosts(provider, endpoint);
  const draftKey = asStr(opts && opts.apiKey !== undefined ? opts.apiKey : readStr('directApiKey', ''), '').trim();
  const slot = directSecretKey(provider);
  const sec = getSecureStorage();

  if (clearKey) {
    if (sec && typeof sec.remove === 'function') {
      await sec.remove(slot).catch(() => {});
    }
    sctx.directHasKeys[provider] = false;
    write('directApiKey', '');
    syncHasKeyFlags();
    updateBackendStatus();
    showToast('Cleared saved ' + def.label + ' API key');
    return;
  }

  if (draftKey.length > 0) {
    if (allowedHosts.length === 0) {
      showToast('Enter a valid endpoint URL before saving an API key');
      return;
    }
    if (!isPrintableAsciiSecret(draftKey)) {
      showToast('API key must contain printable ASCII characters');
      return;
    }
    if (!sec || typeof sec.set !== 'function') {
      showToast('Secure storage is unavailable in this environment');
      return;
    }
    try {
      await sec.set(slot, draftKey, {allowedHosts});
      sctx.directHasKeys[provider] = true;
    } catch (err) {
      showToast('Could not save API key: ' + asStr(err && err.message, 'storage error'));
      return;
    }
    write('directApiKey', '');
  } else if (
    hasDirectKeyFor(provider) &&
    (provider === 'gemini' || provider === 'openai' || provider === 'anthropic')
  ) {
    // Rebind the existing key for the same direct provider; the host derives
    // and validates the allowed host strictly from `secretKey` + `endpoint`.
    let rebindRes = null;
    try {
      rebindRes = await callHost('studio.host.keys.migrateLegacy', {
        op: 'rebind',
        secretKey: slot,
        endpoint,
      });
    } catch (err) {
      showToast('Could not update API key endpoint: ' + asStr(err && err.message, 'rebind failed'));
      return;
    }
    if (!rebindRes || !rebindRes.ok) {
      showToast('Could not update API key endpoint: ' + asStr(rebindRes && rebindRes.error, 'rebind rejected'));
      return;
    }
  }

  savePref('directProvider', provider);
  savePref('directEndpoint', endpoint);
  savePref('directModel', readStr('directModel', def.model));
  savePref('directImageModel', readStr('directImageModel', '').trim());
  savePref('backendMode', 'direct');
  syncHasKeyFlags();

  const modalCtx = readStr('backendModalContext', '');
  const wasAutoFrame = modalCtx === 'auto-frame';
  const wasCreateAi = modalCtx === 'create-media' || modalCtx === 'create-prompt';
  const directReady = isDirectConfiguredMeta(getDirectConfigMeta());
  batch(() => {
    write('directProvider', provider);
    write('backendMode', 'direct');
    write('backendModalTab', '');
    write('backendModalNotice', '');
    write('backendModalContext', '');
    write('photoError', '');
  });
  updateBackendStatus();
  if (
    ((readBool('photoOpen', false) || readBool('photoMode', false)) && readBool('photoCanPhotoreal', false)) ||
    (wasAutoFrame && directReady) ||
    (wasCreateAi && directReady)
  ) {
    write('backendModalOpen', false);
  }
  if (wasAutoFrame && directReady) {
    write('frameAutoError', '');
  }
  if (readBool('photoOpen', false)) {
    void callHost('studio.host.viewport', {
      op: 'syncPhotoStage',
      photoWidth: readNum('photoWidth', 0),
      photoHeight: readNum('photoHeight', 0),
    }).catch(() => {});
  }
  showToast(
    wasAutoFrame && directReady
      ? 'Saved Direct API settings — ready for Auto-frame'
      : 'Saved Direct API settings locally',
  );
}

export function selectPhotoProvider(rawProvider) {
  const provider = normalizePhotoProvider(rawProvider) || 'gemini';
  batch(() => {
    write('photoProvider', provider);
    write('photoImageModel', '');
    write('photoApiKey', '');
  });
  savePref('photoProvider', provider);
  syncHasKeyFlags();
  updateBackendStatus();
}

export async function savePhotoAiSettings(opts) {
  const clearKey = Boolean(opts && opts.clearKey);
  const directProv = normalizeDirectProvider(readStr('directProvider', 'gemini'));
  const rawProv = normalizePhotoProvider(readStr('photoProvider', ''));
  const effProv = rawProv || (directProv === 'openai' ? 'openai' : 'gemini');
  const model = readStr('photoImageModel', '').trim();
  const draftKey = asStr(opts && opts.apiKey !== undefined ? opts.apiKey : readStr('photoApiKey', ''), '').trim();
  const slot = photoSecretKey(effProv);
  const sec = getSecureStorage();

  if (clearKey) {
    if (sec && typeof sec.remove === 'function') {
      await sec.remove(slot).catch(() => {});
    }
    sctx.photoHasKeys[effProv] = false;
    batch(() => {
      write('photoApiKey', '');
      write('photoProvider', '');
    });
    savePref('photoProvider', '');
    savePref('photoImageModel', model);
    syncHasKeyFlags();
    updateBackendStatus();
    write('photoError', '');
    showToast('Cleared dedicated Photo Image AI key');
    return;
  }

  let savedNew = false;
  if (draftKey.length > 0) {
    if (!isPrintableAsciiSecret(draftKey)) {
      showToast('API key must contain printable ASCII characters');
      return;
    }
    if (!sec || typeof sec.set !== 'function') {
      showToast('Secure storage is unavailable in this environment');
      return;
    }
    try {
      await sec.set(slot, draftKey, {allowedHosts: computePhotoAllowedHosts(effProv)});
      sctx.photoHasKeys[effProv] = true;
      savedNew = true;
    } catch (err) {
      showToast('Could not save API key: ' + asStr(err && err.message, 'storage error'));
      return;
    }
    write('photoApiKey', '');
  }

  const hasDedicated = hasPhotoKeyFor(effProv);
  const nextProvider = hasDedicated ? effProv : '';
  write('photoProvider', nextProvider);
  savePref('photoProvider', nextProvider);
  savePref('photoImageModel', model);
  syncHasKeyFlags();
  // Preserve `backendMode` so saving Image AI settings never alters the Edit pane's active backend.
  updateBackendStatus();
  write('photoError', '');
  if ((readBool('photoOpen', false) || readBool('photoMode', false)) && readBool('photoCanPhotoreal', false)) {
    batch(() => {
      write('backendModalTab', '');
      write('backendModalNotice', '');
      write('backendModalContext', '');
      write('backendModalOpen', false);
    });
  }
  if (readBool('photoOpen', false)) {
    void callHost('studio.host.viewport', {
      op: 'syncPhotoStage',
      photoWidth: readNum('photoWidth', 0),
      photoHeight: readNum('photoHeight', 0),
    }).catch(() => {});
  }
  showToast(
    savedNew || hasDedicated
      ? 'Saved Photo Image AI settings locally'
      : 'Saved Photo Image AI settings (no dedicated key)',
  );
}
