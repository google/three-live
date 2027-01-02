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
 * Shared demo catalog/loading, sidecar fetch (8s AbortController + 64 KB cap),
 * and URL / hash / `#s=` scene-opening orchestration across Web, Android, iOS.
 */

import {DEMO_VIEWER_CONFIG, ROBOTICS_DEFAULT_VIEWER_CONFIG} from './bridge_setup.mjs';
import {
  currentUrlEnv,
  parseStudioUrl,
  pushLocalNavEntry,
  refreshCurrentLocalNavSnapshot,
  updateStudioUrl,
} from './navigation.mjs';
import {
  SIDECAR_MAX_BYTES,
  SIDECAR_TIMEOUT_MS,
  deriveSidecarUrl,
  isPlainObject,
  sanitizeSceneThreeLiveToSidecar,
  sanitizeSidecarConfig,
} from './sidecar_config.mjs';
import {resetAllPluginStates} from './plugin_sync.mjs';
import {
  clearPendingRoboticsRecording, loadRobotRecordingBlob, loadRobotRecordingUrl,
  resetRobotPose, unloadRobotRecording,
} from './robotics_controller.mjs';
import {decodeSceneLinkPayload} from './share_link.mjs';
import {
  asStr,
  batch,
  callHost,
  getFetch,
  nowMs,
  readArray,
  readBool,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {
  getQueryParam,
  isLoopbackUrl,
  isShareableRemoteModelUrl,
  resolveConfigParamUrl,
  resolveModelParamUrl,
  resolveStudioAssetUrl,
  utf8ByteLength,
} from './url_utils.mjs';
import {mergeSidecarOverGlbDefaults} from './viewer_state.mjs';

function sceneAssetUrl(rel) {
  return resolveStudioAssetUrl('scenes/' + rel, sctx.baseHref || sctx.href);
}

export function findDemo(rawId) {
  const id = asStr(rawId, '').trim().toLowerCase();
  if (!id) return null;
  for (let i = 0; i < sctx.demoCatalog.length; i++) {
    const d = sctx.demoCatalog[i];
    if (!d) continue;
    if (asStr(d.id, '').trim().toLowerCase() === id) return d;
    if (Array.isArray(d.aliases)) {
      for (let j = 0; j < d.aliases.length; j++) {
        if (asStr(d.aliases[j], '').trim().toLowerCase() === id) return d;
      }
    }
    if (asStr(d.name, '').trim().toLowerCase() === id) return d;
  }
  return null;
}

export function normalizeDemoCatalogEntries(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (!p || typeof p !== 'object') continue;
    const id = asStr(p.id, '').trim();
    const file = asStr(p.file, '').trim();
    if (!id || !file) continue;
    const rawAliases = Array.isArray(p.aliases) ? p.aliases : [];
    const aliases = [];
    for (let j = 0; j < rawAliases.length; j++) {
      const a = asStr(rawAliases[j], '').trim();
      if (a) aliases.push(a);
    }
    const camRaw = p.camera && typeof p.camera === 'object' && !Array.isArray(p.camera) ? p.camera : null;
    const camOrbit = camRaw ? asStr(camRaw.orbit, '').trim() : '';
    const camTarget = camRaw ? asStr(camRaw.target, '').trim() : '';
    const camera = camOrbit || camTarget
      ? {...(camOrbit ? {orbit: camOrbit} : {}), ...(camTarget ? {target: camTarget} : {})}
      : null;
    out.push({
      id,
      file,
      recording: asStr(p.recording, '').trim(),
      autoplay: p.autoplay === true,
      ...(camera ? {camera} : {}),
      thumb: asStr(p.thumb, ''),
      thumbUrl: asStr(p.thumbUrl, ''),
      tag: asStr(p.tag, ''),
      name: asStr(p.name, '') || id,
      description: asStr(p.description, ''),
      aliases,
      featured: p.featured !== false,
    });
  }
  return out;
}

export function resolveStudioPlatform() {
  if (sctx.platform && sctx.platform !== 'web') return sctx.platform;
  const sysPlat = readStr('sys.platform', '').trim().toLowerCase();
  if (sysPlat === 'ios' || sysPlat === 'macos') {
    sctx.platform = 'ios';
    return 'ios';
  }
  if (sysPlat === 'android') {
    sctx.platform = 'android';
    return 'android';
  }
  return sctx.platform || 'web';
}

export function hydrateDemoCatalogFromState() {
  const out = normalizeDemoCatalogEntries(readArray('demoScenes'));
  if (out.length === 0) return false;
  sctx.demoCatalog = out;
  return true;
}

export async function fetchModelSidecarConfig(sidecarUrl) {
  const fetchFn = sidecarUrl ? getFetch() : null;
  if (!fetchFn) return {ok: false, config: null};
  let timer = null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  try {
    if (controller) timer = setTimeout(() => { try { controller.abort(); } catch { /* ignore */ } }, SIDECAR_TIMEOUT_MS);
    const res = await fetchFn(sidecarUrl, {
      cache: isLoopbackUrl(sidecarUrl) ? 'no-store' : 'no-cache',
      credentials: 'same-origin',
      timeoutMs: SIDECAR_TIMEOUT_MS,
      maxBytes: SIDECAR_MAX_BYTES,
      ...(controller ? {signal: controller.signal} : {}),
    });
    if (!res || !res.ok) return {ok: false, config: null};
    const clRaw = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
    if (clRaw !== null && clRaw !== '' && Number(clRaw) > SIDECAR_MAX_BYTES) return {ok: false, config: null};
    let text = '';
    if (res.body && typeof res.body.getReader === 'function' && typeof TextDecoder === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const step = await reader.read();
          if (!step || step.done) break;
          const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
          total += chunk.byteLength;
          if (total > SIDECAR_MAX_BYTES) {
            try { await reader.cancel(); } catch { /* ignore */ }
            if (controller) { try { controller.abort(); } catch { /* ignore */ } }
            return {ok: false, config: null};
          }
          chunks.push(chunk);
        }
      } finally {
        try { reader.releaseLock(); } catch { /* ignore */ }
      }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
      text = new TextDecoder('utf-8').decode(merged);
    } else {
      text = await res.text();
      if (utf8ByteLength(text) > SIDECAR_MAX_BYTES) return {ok: false, config: null};
    }
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) ? {ok: true, config: sanitizeSidecarConfig(parsed)} : {ok: false, config: null};
  } catch {
    return {ok: false, config: null};
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function resetSceneOpenContext(opts) {
  const o = opts || {};
  sctx.lastViewerConfig = o.viewerConfig !== undefined ? o.viewerConfig : null;
  sctx.activeExplicitConfig = o.explicitConfig !== undefined ? o.explicitConfig : null;
  sctx.activeExplicitTitle = Boolean(o.explicitTitle);
  sctx.activeExplicitSubtitle = Boolean(o.explicitSubtitle);
  sctx.activeSceneThreeLiveApplied = false;
  sctx.userTouchedMood = false;
  sctx.userTouchedView = false;
  if (o.localOverrideSession !== undefined) sctx.localOverrideSession = Boolean(o.localOverrideSession);
  sctx.explicitLayersFromBridge = false;
  sctx.loadedDemoId = o.demoId || '';
  if (o.configUrl !== undefined) sctx.activeModelConfigUrl = o.configUrl;
  write('viewerAutoplay', Boolean(o.viewerConfig && o.viewerConfig.autoplay));
  resetAllPluginStates();
}

export async function loadDemoManifest() {
  const fallback = () => { if (sctx.demoCatalog.length === 0) hydrateDemoCatalogFromState(); };
  if (resolveStudioPlatform() !== 'web') return fallback();
  const fetchFn = getFetch();
  if (!fetchFn) return fallback();
  try {
    const res = await fetchFn(sceneAssetUrl('manifest.json'), {cache: 'no-store'});
    if (!res || !res.ok) return fallback();
    const list = await res.json();
    if (!Array.isArray(list)) return fallback();
    sctx.demoCatalog = normalizeDemoCatalogEntries(list).map((p) => ({
      ...p,
      thumbUrl: p.thumb ? sceneAssetUrl(p.thumb) : '',
    }));
    write('demoScenes', sctx.demoCatalog.filter((p) => p.featured));
  } catch {
    fallback();
  }
}


export async function openModelFromUrl(rawUrl, updateUrl, opts) {
  const o = opts || {};
  const env = currentUrlEnv();
  let resolved;
  try {
    resolved = resolveModelParamUrl(rawUrl, {allowExternalJs: Boolean(o.allowExternalJs)}, env);
  } catch (err) {
    const msg = (err && err.message) || 'Invalid model URL';
    if (!o.silentToast) showToast(msg);
    if (o.throwOnError) throw new Error(msg);
    return false;
  }
  if (resolved.ext === 'gltf' && sctx.platform !== 'web') {
    const label = sctx.platform === 'ios' ? 'iOS' : 'Android';
    const msg = 'Direct .gltf URLs aren\'t supported on ' + label + ' yet — use .glb or connect a local Bridge.';
    if (!o.silentToast) showToast(msg);
    if (o.throwOnError) throw new Error(msg);
    return false;
  }
  const gen = ++sctx.hashLoadGen;
  const shouldUpdateUrl = Boolean(updateUrl) && (resolved.kind === 'glb' || resolved.isSameOrigin);
  const rawConfig = asStr(o.config, '').trim();
  const rawRecording = asStr(o.recording, '').trim();
  const urlUpdatePayload = shouldUpdateUrl
    ? {
        model: asStr(rawUrl, '').trim(),
        ...(rawConfig ? {config: rawConfig} : {}),
        ...(rawRecording ? {recording: rawRecording} : {}),
        push: true,
      }
    : Boolean(updateUrl)
      ? {clearScene: true, push: true, recordLocalNav: true}
      : null;

  let resolvedConfigUrl = '';
  const loadSidecar = async () => {
    if (rawConfig) {
      let resolvedCfg;
      try {
        resolvedCfg = resolveConfigParamUrl(rawConfig, env);
      } catch (err) {
        if (gen === sctx.hashLoadGen && !o.silentToast) {
          showToast('Ignored config URL: ' + ((err && err.message) || 'invalid'));
        }
        return null;
      }
      if (isShareableRemoteModelUrl(resolvedCfg)) resolvedConfigUrl = resolvedCfg;
      const r = await fetchModelSidecarConfig(resolvedCfg);
      if (!r.ok && gen === sctx.hashLoadGen && !o.silentToast) {
        showToast('Could not load config ' + rawConfig);
      }
      return r.config;
    }
    const autoUrl = deriveSidecarUrl(resolved.url);
    if (!autoUrl) return null;
    const r = await fetchModelSidecarConfig(autoUrl);
    return r.config;
  };

  if (resolved.kind === 'glb') {
    const prevUrl = readStr('modelUrl', '');
    if (prevUrl && resolved.url === prevUrl && !readStr('activeDemoId', '').trim()) {
      if (urlUpdatePayload && !urlUpdatePayload.recordLocalNav) {
        updateStudioUrl({...urlUpdatePayload, push: Boolean(o.trackPending)});
      }
      batch(() => {
        write('createUrlBusy', false);
        write('createError', '');
        write('createModalOpen', false);
      });
      if (readBool('roboticsReady', false)) {
        if (rawRecording) {
          await loadRobotRecordingUrl(rawRecording, {silentErrorToast: Boolean(o.silentToast)});
          return true;
        }
        if (readBool('roboticsHasRecording', false)) {
          await unloadRobotRecording();
          return true;
        }
      }
      if (o.trackPending) showToast(resolved.name + ' is already open');
      return true;
    }
    const sidecar = await loadSidecar();
    if (gen !== sctx.hashLoadGen) return false;

    let effectiveSidecar = sidecar;
    if (sctx.platform !== 'web') {
      const hdr = await callHost('studio.host.openScene', {
        op: 'readGlbHeader',
        url: resolved.url,
      }).catch(() => null);
      if (gen !== sctx.hashLoadGen) return false;
      const glbDefaults = hdr && hdr.threeLive ? sanitizeSceneThreeLiveToSidecar(hdr.threeLive) : null;
      if (glbDefaults) {
        effectiveSidecar = mergeSidecarOverGlbDefaults(glbDefaults, sidecar);
      }
    }

    await refreshCurrentLocalNavSnapshot();
    if (gen !== sctx.hashLoadGen) return false;
    if (o.trackPending) {
      await callHost('studio.host.snapshot', {
        op: 'beginPending',
        kind: 'url',
        name: resolved.name,
        pushHistory: false,
        nextCode: '',
        pendingUrlUpdate: urlUpdatePayload,
      });
    }
    const scViewer = effectiveSidecar && effectiveSidecar.viewer ? effectiveSidecar.viewer : null;
    resetSceneOpenContext({
      viewerConfig: scViewer,
      explicitConfig: sidecar || null,
      explicitTitle: sidecar && sidecar.title,
      explicitSubtitle: sidecar && sidecar.subtitle,
      localOverrideSession: true,
      configUrl: resolvedConfigUrl,
    });
    sctx.pendingRoboticsRecordingUrl = rawRecording;
    sctx.pendingAnimationName = asStr(o.animation, '').trim();
    sctx.pendingVariantName = asStr(o.variant, '').trim();
    sctx.scriptCompileStartedAt = 0;
    write('urlBackedScript', false);

    await callHost('studio.host.openScene', {
      op: 'openModel',
      uri: resolved.url,
      name: resolved.name,
      sizeLabel: '',
      silentLoading: Boolean(o.silentLoading),
      keepBlobUrls: Boolean(o.trackPending),
      sidecar: effectiveSidecar,
      explicitSidecar: sidecar,
      configUrl: resolvedConfigUrl,
    });
    if (urlUpdatePayload && !o.trackPending) {
      if (urlUpdatePayload.recordLocalNav) await pushLocalNavEntry();
      else updateStudioUrl(urlUpdatePayload);
    }
    return true;
  }

  const fetchFn = getFetch();
  if (!fetchFn) {
    if (o.throwOnError) throw new Error('Fetch unavailable');
    return false;
  }
  try {
    const [res, sidecar] = await Promise.all([
      fetchFn(resolved.url, {cache: 'no-store'}),
      loadSidecar(),
    ]);
    if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'error'));
    const code = await res.text();
    if (gen !== sctx.hashLoadGen) return false;
    await refreshCurrentLocalNavSnapshot();
    if (gen !== sctx.hashLoadGen) return false;
    if (o.trackPending) {
      await callHost('studio.host.snapshot', {
        op: 'beginPending',
        kind: 'url',
        name: resolved.name,
        pushHistory: false,
        nextCode: '',
        pendingUrlUpdate: urlUpdatePayload,
      });
    }
    const viewerConfig = (sidecar && sidecar.viewer) || DEMO_VIEWER_CONFIG;
    resetSceneOpenContext({
      viewerConfig,
      explicitConfig: sidecar || null,
      explicitTitle: sidecar && sidecar.title,
      explicitSubtitle: sidecar && sidecar.subtitle,
      localOverrideSession: true,
      configUrl: '',
    });
    sctx.scriptCompileStartedAt = nowMs();
    write('urlBackedScript', true);

    await callHost('studio.host.openScene', {
      op: 'openScript',
      name: resolved.name,
      text: code,
      title: (sidecar && sidecar.title) || '',
      subtitle: (sidecar && sidecar.subtitle) || '',
      summary: 'URL scene',
      demoId: '',
      viewerConfig,
      sidecar,
      silentLoading: Boolean(o.silentLoading),
      keepBlobUrls: Boolean(o.trackPending),
    });
    if (urlUpdatePayload && !o.trackPending) {
      if (urlUpdatePayload.recordLocalNav) await pushLocalNavEntry();
      else updateStudioUrl(urlUpdatePayload);
    }
    return true;
  } catch (err) {
    const rawMsg = err && err.message ? err.message : String(err);
    const msg = /failed to fetch|networkerror|load failed/i.test(rawMsg)
      ? 'Could not fetch ' + resolved.name + ' (network error or CORS blocked)'
      : 'Failed to load ' + resolved.name + ': ' + rawMsg;
    if (gen === sctx.hashLoadGen && !o.silentToast) showToast(msg);
    if (o.throwOnError) throw new Error(msg);
    return false;
  }
}

export async function loadDemoSource(preset) {
  if (!preset || !preset.file) throw new Error('Invalid demo preset');
  if (resolveStudioPlatform() === 'web') {
    const fetchFn = getFetch();
    if (!fetchFn) throw new Error('Fetch unavailable');
    const res = await fetchFn(sceneAssetUrl(preset.file), {cache: 'no-store'});
    if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'error'));
    return await res.text();
  }
  const loaded = await callHost('studio.host.openScene', {
    op: 'loadDemoSource',
    id: preset.id,
    file: preset.file,
  });
  if (!loaded || typeof loaded.code !== 'string') {
    throw new Error((loaded && loaded.error) || 'Could not read bundled demo');
  }
  return loaded.code;
}

export async function loadDemoById(id, updateHash, opts) {
  const o = opts || {};
  if (sctx.demoCatalog.length === 0) await loadDemoManifest();
  const preset = findDemo(id);
  if (!preset) {
    showToast('Unknown demo "' + asStr(id, '') + '"');
    return false;
  }
  const gen = ++sctx.hashLoadGen;
  let pendingBlobToRelease = '';
  try {
    if (/\.(glb|gltf)$/i.test(preset.file)) {
      let modelUri = '';
      let recUrl = '';
      let recBlobId = '';
      if (resolveStudioPlatform() === 'web') {
        modelUri = sceneAssetUrl(preset.file);
        recUrl = preset.recording ? sceneAssetUrl(preset.recording) : '';
      } else {
        const loaded = await callHost('studio.host.openScene', {
          op: 'loadDemoSource',
          id: preset.id,
          file: preset.file,
        });
        modelUri = asStr(loaded && loaded.uri, '').trim();
        recBlobId = asStr(loaded && loaded.recordingBlobId, '').trim();
        recUrl = asStr(loaded && loaded.recordingUrl, '').trim();
        pendingBlobToRelease = recBlobId;
        if (!modelUri) {
          throw new Error((loaded && loaded.error) || 'Could not resolve bundled GLB demo');
        }
      }
      if (gen !== sctx.hashLoadGen) {
        if (pendingBlobToRelease) void releaseBlobSafe(pendingBlobToRelease);
        return false;
      }
      if (
        readBool('hasModel', false) &&
        readStr('modelUrl', '') === modelUri &&
        readStr('activeDemoId', '') === preset.id &&
        readBool('roboticsReady', false)
      ) {
        pendingBlobToRelease = '';
        await resetRobotPose();
        if (gen !== sctx.hashLoadGen) {
          if (recBlobId) void releaseBlobSafe(recBlobId);
          return false;
        }
        if (recBlobId) {
          await loadRobotRecordingBlob(recBlobId, preset.recording || '', {silentErrorToast: true});
        } else if (recUrl) {
          await loadRobotRecordingUrl(recUrl, {silentErrorToast: true});
        }
        if (gen !== sctx.hashLoadGen) return false;
        if (updateHash) updateStudioUrl({demo: preset.id, push: true});
        return true;
      }
      await refreshCurrentLocalNavSnapshot();
      if (gen !== sctx.hashLoadGen) {
        if (pendingBlobToRelease) void releaseBlobSafe(pendingBlobToRelease);
        return false;
      }
      const baseCfg = preset.recording ? ROBOTICS_DEFAULT_VIEWER_CONFIG : null;
      const viewerCfg = preset.autoplay === true ? {...(baseCfg || {}), autoplay: true} : baseCfg;
      const sidecar = {
        title: preset.name,
        subtitle: preset.description,
        ...(preset.camera ? {camera: preset.camera} : {}),
        ...(viewerCfg ? {viewer: viewerCfg} : {}),
      };
      resetSceneOpenContext({
        viewerConfig: viewerCfg,
        explicitConfig: sidecar,
        explicitTitle: true,
        explicitSubtitle: preset.description,
        localOverrideSession: false,
        demoId: preset.id,
        configUrl: '',
      });
      sctx.pendingRoboticsRecordingUrl = recBlobId ? '' : recUrl;
      sctx.pendingRoboticsRecordingBlobId = recBlobId;
      sctx.pendingRoboticsRecordingName = preset.recording || '';
      sctx.pendingAnimationName = asStr(o.animation, '').trim();
      sctx.pendingVariantName = asStr(o.variant, '').trim();
      pendingBlobToRelease = '';
      sctx.scriptCompileStartedAt = 0;
      write('urlBackedScript', false);

      await callHost('studio.host.openScene', {
        op: 'openModel',
        uri: modelUri,
        name: preset.file,
        sizeLabel: '',
        demoId: preset.id,
        silentLoading: false,
        keepBlobUrls: false,
        sidecar,
        explicitSidecar: sidecar,
        configUrl: '',
      });
      if (gen !== sctx.hashLoadGen) return false;
      if (updateHash) updateStudioUrl({demo: preset.id, push: true});
      showToast('Loaded ' + preset.name);
      return true;
    }

    const code = await loadDemoSource(preset);
    if (gen !== sctx.hashLoadGen) return false;
    await refreshCurrentLocalNavSnapshot();
    if (gen !== sctx.hashLoadGen) return false;
    const demoViewerCfg = preset.autoplay
      ? {...DEMO_VIEWER_CONFIG, autoplay: true}
      : DEMO_VIEWER_CONFIG;
    resetSceneOpenContext({
      viewerConfig: demoViewerCfg,
      explicitTitle: true,
      explicitSubtitle: preset.description,
      demoId: preset.id,
      configUrl: '',
    });
    sctx.pendingAnimationName = asStr(o.animation, '').trim();
    sctx.pendingVariantName = asStr(o.variant, '').trim();
    sctx.scriptCompileStartedAt = nowMs();
    write('urlBackedScript', false);

    await callHost('studio.host.openScene', {
      op: 'openScript',
      name: preset.file,
      text: code,
      title: preset.name,
      subtitle: preset.description,
      demoId: preset.id,
      summary: 'Demo: ' + preset.name,
      viewerConfig: demoViewerCfg,
      sidecar: null,
      silentLoading: false,
      keepBlobUrls: false,
    });
    if (gen !== sctx.hashLoadGen) return false;
    if (updateHash) updateStudioUrl({demo: preset.id, push: true});
    showToast('Loaded ' + preset.name);
    return true;
  } catch (err) {
    if (pendingBlobToRelease) void releaseBlobSafe(pendingBlobToRelease);
    if (gen === sctx.hashLoadGen) {
      clearPendingRoboticsRecording();
      showToast('Failed to load ' + preset.name + ': ' + (err && err.message ? err.message : String(err)));
    }
    return false;
  }
}

async function openDemoFromCreateUrl(demoId, gen) {
  if (sctx.demoCatalog.length === 0) await loadDemoManifest();
  if (gen !== sctx.hashLoadGen) return;
  if (!findDemo(demoId)) {
    batch(() => {
      write('createUrlBusy', false);
      write('createError', 'Unknown demo "' + demoId + '"');
    });
    return;
  }
  const ok = await loadDemoById(demoId, true);
  write('createUrlBusy', false);
  if (ok) write('createModalOpen', false);
  else write('createError', 'Failed to load demo "' + demoId + '"');
}

export async function openFromUrl(rawArg) {
  if (readBool('createUrlBusy', false) || readBool('createPasteBusy', false)) return;
  let raw = asStr(rawArg, '').trim();
  if (!raw) {
    const inp = await callHost('studio.host.viewport', {
      op: 'readInput',
      id: 'studio_create_url_input',
    }).catch(() => null);
    raw = asStr(inp && inp.value, '').trim() || readStr('createUrl', '').trim();
  }
  if (!raw) {
    write('createError', 'Enter a .glb, .gltf, or .js URL');
    return;
  }
  const gen = ++sctx.hashLoadGen;
  if (typeof sreg.cancelDirectMediaBuild === 'function') sreg.cancelDirectMediaBuild(true);
  batch(() => {
    write('createUrl', raw);
    write('createUrlBusy', true);
    write('createError', '');
  });
  try {
    const hashIdx = raw.indexOf('#');
    const beforeHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
    const beforeHashPath = beforeHash.split('?')[0];
    let targetRaw = raw;
    let explicitConfig = '';
    let explicitRecording = '';
    if (hashIdx >= 0 && !/\.(glb|gltf|m?js)$/i.test(beforeHashPath)) {
      const frag = raw.slice(hashIdx + 1);
      const sParam = getQueryParam(frag, 's');
      if (sParam) {
        const decodedCode = await decodeSceneLinkPayload(sParam);
        if (gen !== sctx.hashLoadGen) return;
        await refreshCurrentLocalNavSnapshot();
        if (gen !== sctx.hashLoadGen) return;
        await callHost('studio.host.snapshot', {
          op: 'beginPending',
          kind: 'url',
          name: 'shared.js',
          pushHistory: false,
          nextCode: '',
          pendingUrlUpdate: {sceneCode: sParam, push: true},
        });
        resetSceneOpenContext({
          viewerConfig: DEMO_VIEWER_CONFIG,
          explicitTitle: true,
          localOverrideSession: true,
        });
        sctx.scriptCompileStartedAt = nowMs();
        write('urlBackedScript', true);
        await callHost('studio.host.openScene', {
          op: 'openScript',
          name: 'shared.js',
          text: decodedCode,
          title: 'Shared scene',
          subtitle: '',
          demoId: '',
          summary: 'Shared link',
          viewerConfig: DEMO_VIEWER_CONFIG,
          sidecar: null,
          silentLoading: true,
          keepBlobUrls: true,
        });
        return;
      }
      const pParam = getQueryParam(frag, 'p');
      if (pParam) {
        await openDemoFromCreateUrl(pParam, gen);
        return;
      }
    }
    const qIdx = beforeHash.indexOf('?');
    if (qIdx >= 0 && !/\.(glb|gltf|m?js)$/i.test(beforeHashPath)) {
      const qs = beforeHash.slice(qIdx + 1);
      const qModel = asStr(getQueryParam(qs, 'model'), '').trim();
      const qConfig = asStr(getQueryParam(qs, 'config'), '').trim();
      const qRecording = asStr(getQueryParam(qs, 'recording'), '').trim();
      const qDemo = asStr(getQueryParam(qs, 'demo'), '').trim();
      if (!qModel && qDemo) {
        await openDemoFromCreateUrl(qDemo, gen);
        return;
      }
      if (qModel) {
        targetRaw = qModel;
        explicitConfig = qConfig;
        explicitRecording = qRecording;
      }
    }
    await openModelFromUrl(targetRaw, true, {
      allowExternalJs: true,
      silentToast: true,
      throwOnError: true,
      silentLoading: true,
      trackPending: true,
      config: explicitConfig,
      recording: explicitRecording,
      animation: qIdx >= 0 ? asStr(getQueryParam(beforeHash.slice(qIdx + 1), 'animation'), '').trim() : '',
      variant: qIdx >= 0 ? asStr(getQueryParam(beforeHash.slice(qIdx + 1), 'variant'), '').trim() : '',
    });
  } catch (err) {
    await callHost('studio.host.snapshot', {op: 'clearPending'}).catch(() => {});
    batch(() => {
      write('createUrlBusy', false);
      write('createError', (err && err.message) || String(err));
    });
  }
}

export async function openFromHash() {
  const parsed = parseStudioUrl();
  if (!parsed.hasScene) return false;
  if (parsed.sceneCode) {
    const gen = ++sctx.hashLoadGen;
    try {
      const decodedCode = await decodeSceneLinkPayload(parsed.sceneCode);
      if (gen !== sctx.hashLoadGen) return false;
      resetSceneOpenContext({
        viewerConfig: DEMO_VIEWER_CONFIG,
        explicitTitle: true,
      });
      sctx.scriptCompileStartedAt = nowMs();
      write('urlBackedScript', true);
      await callHost('studio.host.openScene', {
        op: 'openScript',
        name: 'shared.js',
        text: decodedCode,
        title: 'Shared scene',
        subtitle: '',
        demoId: '',
        summary: 'Shared link',
        viewerConfig: DEMO_VIEWER_CONFIG,
        sidecar: null,
        silentLoading: false,
        keepBlobUrls: false,
      });
      showToast('Loaded shared scene');
      return true;
    } catch (err) {
      if (gen === sctx.hashLoadGen) {
        showToast('Could not open link: ' + (err && err.message ? err.message : String(err)));
      }
      return false;
    }
  }
  if (parsed.model) {
    return await openModelFromUrl(parsed.model, false, {
      config: parsed.config, recording: parsed.recording,
      animation: parsed.animation, variant: parsed.variant,
    });
  }
  if (parsed.demo) {
    if (sctx.demoCatalog.length === 0) await loadDemoManifest();
    return await loadDemoById(parsed.demo, false, {
      animation: parsed.animation, variant: parsed.variant,
    });
  }
  return false;
}
