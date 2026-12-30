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

import {deriveSidecarUrl} from '../../lib/sidecar_config.mjs';
import {DEMO_VIEWER_CONFIG} from './constants.ts';
import {beginPendingCompile, captureSceneSnapshot, resetLocalVersions} from './history.ts';
import {applyProject, loadDemoManifest, openLocalScript} from './project.ts';
import {isShareableRemoteModelUrl} from './qr.ts';
import {fetchModelSidecarConfig, resolveDefaultFovBounds} from './sidecar.ts';
import {
  apiUrl,
  batch,
  ctx,
  isBridgeProjectActive,
  normalizeBaseUrl,
  read,
  rt,
  showToast,
  write,
} from './state.ts';
import {
  parseStudioUrl,
  pushLocalNavEntry,
  refreshCurrentLocalNavSnapshot,
  resolveConfigParamUrl,
  resolveModelParamUrl,
  syncDocumentTitle,
  updateStudioUrl,
} from './url.ts';
import {
  decodeSceneParam,
  findDemo,
  formatBytes,
  readFileAsDataUrl,
  revokeSceneBlobUrls,
  sceneAssetUrl,
} from './utils.ts';
import {
  applyCameraAttrs,
  applyLayerState,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearCameraAttrs,
  clearSelection,
  resetViewState,
} from './viewport.ts';

function openStandaloneGlb(uri, name, sizeLabel, opts) {
  const o = opts || {};
  const sidecar = o.sidecar && typeof o.sidecar === 'object' ? o.sidecar : null;
  const scCam = sidecar && sidecar.camera && typeof sidecar.camera === 'object' ? sidecar.camera : null;
  const scViewer = sidecar && sidecar.viewer && typeof sidecar.viewer === 'object' ? sidecar.viewer : (o.viewerConfig || null);
  const scFovBounds = resolveDefaultFovBounds(scCam, scViewer);
  rt.cancelDirectMediaBuild(true);
  if (!o.keepBlobUrls) revokeSceneBlobUrls();
  ctx.scriptCompileStartedAt = 0;
  ctx.localOverrideSession = true;
  cancelSafetyReveal();
  ctx.lastViewerConfig = scViewer;
  ctx.activeExplicitConfig = sidecar || (o.viewerConfig ? {viewer: o.viewerConfig} : null);
  ctx.activeExplicitTitle = Boolean(sidecar && sidecar.title);
  ctx.activeExplicitSubtitle = Boolean(sidecar && sidecar.subtitle);
  ctx.activeSceneThreeLiveApplied = false;
  ctx.userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  resetViewState(false);
  applyViewerAttrs(ctx.lastViewerConfig, null, false);
  clearCameraAttrs();
  if (scCam || scFovBounds.minFov || scFovBounds.maxFov) {
    applyCameraAttrs({
      ...(scCam || {}),
      minFieldOfView: scFovBounds.minFov,
      maxFieldOfView: scFovBounds.maxFov,
    });
  }
  clearSelection();
  ctx.activeDirectSource = '';
  ctx.loadedDemoId = '';
  ctx.activeModelConfigUrl = isShareableRemoteModelUrl(o.configUrl) ? String(o.configUrl).trim() : '';
  ctx.frameAutoGen += 1;
  if (ctx.frameAutoAbort) {
    try {
      ctx.frameAutoAbort.abort();
    } catch {
      // Ignore.
    }
    ctx.frameAutoAbort = null;
  }
  ctx.frameUndoPose = null;
  ctx.sceneBookmarkNames = [];
  ctx.savedBookmarks = [];
  ctx.loadedDemoSource = '';
  ctx.queuedReplayPatches = [];
  ctx.activeBridgePendingPatches = [];
  resetLocalVersions('patch', null, 'Initial model');
  batch(() => {
    write('frameOpen', false);
    write('frameAutoBusy', false);
    write('frameAutoStatus', '');
    write('frameAutoError', '');
    write('frameHasUndo', false);
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('savedBookmarkCount', 0);
    write('inlineCode', '');
    write('modelUrl', uri);
    write('entryFile', '');
    write('modelFile', name);
    write('modelBytesLabel', sizeLabel || '');
    write('title', (sidecar && sidecar.title) || name.replace(/\.(glb|gltf)$/i, ''));
    write('subtitle', (sidecar && sidecar.subtitle) || '');
    write('activeDemoId', '');
    write('hasModel', true);
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', sizeLabel || '');
    write('canShareLink', isShareableRemoteModelUrl(uri));
    write('compileMsLabel', '');
    if (!o.silentLoading) {
      write('isLoadingModel', true);
      write('loadingLabel', 'Loading ' + ((sidecar && sidecar.title) || name) + '...');
    }
    const bt = (scCam && scCam.target) || '';
    const bo = (scCam && scCam.orbit) || '';
    const bf = (scCam && scCam.fieldOfView) || '';
    ctx.lastCameraTarget = bt;
    ctx.sceneDefaultTarget = bt;
    ctx.lastWalkPitchDeg = NaN;
    write('defaultCameraOrbit', bo);
    write('defaultCameraTarget', bt);
    write('defaultMinFieldOfView', scFovBounds.minFov);
    write('defaultMaxFieldOfView', scFovBounds.maxFov);
    write('defaultFieldOfView', bf);
    write('pinnedCameraOrbit', bo);
    write('pinnedCameraTarget', bt);
    write('minFieldOfView', scFovBounds.minFov);
    write('maxFieldOfView', scFovBounds.maxFov);
    write('fieldOfView', bf);
    write('minCameraOrbit', (scCam && scCam.minOrbit) || '');
    write('maxCameraOrbit', (scCam && scCam.maxOrbit) || '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('viewerBookmarkName', '');
    ctx.explicitLayersFromBridge = false;
    applyLayerState([], [], '', '');
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('hasSolar', false);
    write('hasWalkable', false);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
  });
  rt.updateBackendStatus();
  syncDocumentTitle();
}

export async function openModelFromUrl(rawUrl, updateUrl, opts) {
  const o = opts || {};
  let resolved;
  try {
    resolved = resolveModelParamUrl(rawUrl, {allowExternalJs: Boolean(o.allowExternalJs)});
  } catch (err) {
    const msg = (err && err.message) || 'Invalid model URL';
    if (!o.silentToast) showToast(msg);
    if (o.throwOnError) throw new Error(msg);
    return false;
  }
  const gen = ++ctx.hashLoadGen;
  const pageOrigin = typeof window !== 'undefined' && window.location && window.location.origin ? window.location.origin : '';
  let isSameOrigin = false;
  try {
    isSameOrigin = Boolean(pageOrigin) && pageOrigin !== 'null' && new URL(resolved.url).origin === pageOrigin;
  } catch {
    isSameOrigin = false;
  }
  const shouldUpdateUrl = Boolean(updateUrl) && (resolved.kind === 'glb' || isSameOrigin);
  const rawConfig = String(o.config || '').trim();
  const urlUpdatePayload = shouldUpdateUrl
    ? (rawConfig
        ? {model: String(rawUrl).trim(), config: rawConfig, push: true}
        : {model: String(rawUrl).trim(), push: true})
    : Boolean(updateUrl)
      ? {clearScene: true, push: true, recordLocalNav: true}
      : null;
  let resolvedConfigUrl = '';
  const loadSidecar = async () => {
    if (rawConfig) {
      let resolvedCfg;
      try {
        resolvedCfg = resolveConfigParamUrl(rawConfig);
      } catch (err) {
        if (gen === ctx.hashLoadGen && !o.silentToast) {
          showToast('Ignored config URL: ' + ((err && err.message) || 'invalid'));
        }
        return null;
      }
      if (isShareableRemoteModelUrl(resolvedCfg)) resolvedConfigUrl = resolvedCfg;
      const r = await fetchModelSidecarConfig(resolvedCfg);
      if (!r.ok && gen === ctx.hashLoadGen && !o.silentToast) {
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
    const prevUrl = String(read('modelUrl', ''));
    if (o.trackPending && prevUrl && resolved.url === prevUrl) {
      if (urlUpdatePayload && !urlUpdatePayload.recordLocalNav) {
        updateStudioUrl({...urlUpdatePayload, push: false});
      }
      batch(() => {
        write('createUrlBusy', false);
        write('createError', '');
        write('createModalOpen', false);
      });
      showToast(resolved.name + ' is already open');
      return true;
    }
    const sidecar = await loadSidecar();
    if (gen !== ctx.hashLoadGen) return false;
    refreshCurrentLocalNavSnapshot();
    const prevSnap = o.trackPending ? captureSceneSnapshot() : null;
    if (o.trackPending) {
      beginPendingCompile(
        'url',
        prevSnap,
        resolved.name,
        false,
        '',
        urlUpdatePayload,
      );
    }
    openStandaloneGlb(resolved.url, resolved.name, '', {
      silentLoading: Boolean(o.silentLoading),
      keepBlobUrls: Boolean(o.trackPending),
      sidecar,
      configUrl: resolvedConfigUrl,
    });
    if (urlUpdatePayload && !o.trackPending) {
      if (urlUpdatePayload.recordLocalNav) pushLocalNavEntry();
      else updateStudioUrl(urlUpdatePayload);
    }
    return true;
  }
  try {
    const [res, sidecar] = await Promise.all([
      fetch(resolved.url, {cache: 'no-store'}),
      loadSidecar(),
    ]);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const code = await res.text();
    if (gen !== ctx.hashLoadGen) return false;
    refreshCurrentLocalNavSnapshot();
    const prevSnap = o.trackPending ? captureSceneSnapshot() : null;
    if (o.trackPending) {
      beginPendingCompile(
        'url',
        prevSnap,
        resolved.name,
        false,
        '',
        urlUpdatePayload,
      );
    }
    ctx.localOverrideSession = true;
    openLocalScript(resolved.name, code, {
      title: (sidecar && sidecar.title) || undefined,
      summary: 'URL scene',
      viewerConfig: (sidecar && sidecar.viewer) || DEMO_VIEWER_CONFIG,
      sidecar,
      silentLoading: Boolean(o.silentLoading),
      keepBlobUrls: Boolean(o.trackPending),
    });
    if (urlUpdatePayload && !o.trackPending) {
      if (urlUpdatePayload.recordLocalNav) pushLocalNavEntry();
      else updateStudioUrl(urlUpdatePayload);
    }
    return true;
  } catch (err) {
    const rawMsg = err && err.message ? err.message : String(err);
    const msg = /failed to fetch|networkerror|load failed/i.test(rawMsg)
      ? 'Could not fetch ' + resolved.name + ' (network error or CORS blocked)'
      : 'Failed to load ' + resolved.name + ': ' + rawMsg;
    if (gen === ctx.hashLoadGen && !o.silentToast) showToast(msg);
    if (o.throwOnError) throw new Error(msg);
    return false;
  }
}

export async function loadDemoById(id, updateHash) {
  const preset = findDemo(id);
  if (!preset) {
    showToast('Unknown demo "' + String(id || '') + '"');
    return false;
  }
  rt.cancelDirectMediaBuild(true);
  const gen = ++ctx.hashLoadGen;
  try {
    const res = await fetch(sceneAssetUrl(preset.file), {cache: 'no-store'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const code = await res.text();
    if (gen !== ctx.hashLoadGen) return false;
    refreshCurrentLocalNavSnapshot();
    openLocalScript(preset.file, code, {
      title: preset.name,
      subtitle: preset.description,
      demoId: preset.id,
      summary: 'Demo: ' + preset.name,
      viewerConfig: DEMO_VIEWER_CONFIG,
    });
    if (updateHash) updateStudioUrl({demo: preset.id, push: true});
    showToast('Loaded ' + preset.name);
    return true;
  } catch (err) {
    if (gen === ctx.hashLoadGen) {
      showToast('Failed to load ' + preset.name + ': ' + (err && err.message ? err.message : String(err)));
    }
    return false;
  }
}

export async function openFromHash() {
  const parsed = parseStudioUrl();
  if (!parsed.hasScene) return false;
  if (parsed.sceneCode) {
    const gen = ++ctx.hashLoadGen;
    try {
      const code = await decodeSceneParam(parsed.sceneCode);
      if (gen !== ctx.hashLoadGen) return false;
      openLocalScript('shared.js', code, {
        title: 'Shared scene',
        summary: 'Shared link',
        viewerConfig: DEMO_VIEWER_CONFIG,
      });
      showToast('Loaded shared scene');
      return true;
    } catch (err) {
      if (gen === ctx.hashLoadGen) {
        showToast('Could not open link: ' + (err && err.message ? err.message : String(err)));
      }
      return false;
    }
  }
  if (parsed.model) {
    return await openModelFromUrl(parsed.model, false, {config: parsed.config});
  }
  if (parsed.demo) {
    if (ctx.demoCatalog.length === 0) await loadDemoManifest();
    return await loadDemoById(parsed.demo, false);
  }
  return false;
}

export async function uploadOrOpenEntries(entries, opts) {
  if (!entries || entries.length === 0) return false;
  const o = opts || {};
  const connected = o.forceLocal
    ? false
    : o.forceBridge
      ? Boolean(read('bridgeConnected', false))
      : isBridgeProjectActive();
  const base = normalizeBaseUrl(read('bridgeUrl', ''));

  const isJsName = (n) => /\.(m?js)$/i.test(String(n || ''));
  const isModelName = (n) => /\.(glb|gltf)$/i.test(String(n || ''));
  const isGltfName = (n) => /\.gltf$/i.test(String(n || ''));
  const isImageName = (n) => /\.(png|jpe?g|webp|gif)$/i.test(String(n || ''));
  const isPdfName = (n) => /\.pdf$/i.test(String(n || ''));

  if (connected) {
    const modelItems = entries.filter((e) => isModelName(e.name));
    const jsItems = entries.filter((e) => isJsName(e.name));
    const hasModelInBatch = modelItems.length > 0;
    const primaryJs =
      o.entryName
        ? jsItems.find((e) => e.name === o.entryName) || rt.pickPrimaryJsEntry(jsItems)
        : rt.pickPrimaryJsEntry(jsItems);
    const primaryModel = modelItems[modelItems.length - 1] || null;
    const primary = primaryModel || primaryJs || null;
    // Upload supporting/linked files first so the bridge triggers a single
    // rebuild/snapshot once the primary entry or model lands last.
    const ordered = primary ? entries.filter((e) => e !== primary).concat([primary]) : entries.slice();
    let lastProject = null;
    for (let i = 0; i < ordered.length; i++) {
      const entry = ordered[i];
      const name = String(entry.name || 'file');
      const isJs = isJsName(name);
      const isModel = isModelName(name);
      const isPrimary = entry === primary;
      const isLast = i === ordered.length - 1;
      const kind = o.forceKind
        ? String(o.forceKind)
        : isModel
          ? 'model'
          : isJs
            ? 'source'
            : hasModelInBatch
              ? 'asset'
              : 'reference';
      const blob = entry.file ? entry.file : await (await fetch(entry.uri)).blob();
      showToast('Uploading ' + name + '...');
      const shouldRebuild = !o.skipRebuild && isLast && isJs && isPrimary;
      const safeHeaderName = name.replace(/[^\x20-\x7e]/g, '_') || 'upload.bin';
      const headers = {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': safeHeaderName,
        'X-File-Kind': kind,
        'X-File-Activate': isPrimary || (!primary && (isModel || isJs)) ? '1' : '0',
      };
      if (isLast && ordered.length > 1) {
        headers['X-File-Summary'] = ('Uploaded ' + ordered.map((e) => e.name).join(', '))
          .replace(/[^\x20-\x7e]/g, ' ')
          .slice(0, 72);
      }
      const url = apiUrl(base, '/project/files' + (shouldRebuild ? '?rebuild=1' : ''));
      const res = await fetch(url, {method: 'POST', headers, body: blob});
      if (!res.ok) {
        let msg = 'HTTP ' + res.status;
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch {
          // Ignore.
        }
        showToast('Upload failed: ' + msg);
        if (o.throwOnError) throw new Error(msg);
        return false;
      }
      const data = await res.json();
      if (data && data.project) lastProject = data.project;
    }
    if (lastProject && !o.skipApplyProject) {
      applyProject(lastProject, base, false, {pushHistory: !read('hasModel', false)});
      showToast('Uploaded ' + entries.map((e) => e.name).join(', '));
    }
    return true;
  }

  // Offline local open
  const modelItems = entries.filter((e) => isModelName(e.name));
  const jsItems = entries.filter((e) => isJsName(e.name));

  // If a .gltf was dropped/picked alongside linked .bin / texture assets,
  // rewrite its relative URIs to local blob URLs before opening.
  const gltfEntry = modelItems.find((e) => isGltfName(e.name));
  if (gltfEntry && entries.length > 1) {
    refreshCurrentLocalNavSnapshot();
    ctx.localOverrideSession = true;
    revokeSceneBlobUrls();
    const assetMap = new Map();
    let totalBytes = (gltfEntry.file && gltfEntry.file.size) || 0;
    for (const entry of entries) {
      if (entry === gltfEntry) continue;
      const nm = String(entry.name || '');
      const bUrl = entry.file ? URL.createObjectURL(entry.file) : entry.uri;
      if (typeof bUrl === 'string' && bUrl.startsWith('blob:')) ctx.activeSceneBlobUrls.push(bUrl);
      if (entry.file && entry.file.size) totalBytes += entry.file.size;
      const baseName = nm.split(/[\\/]/).pop() || nm;
      assetMap.set(nm.toLowerCase(), bUrl);
      assetMap.set(baseName.toLowerCase(), bUrl);
    }
    const rawText = gltfEntry.file
      ? await gltfEntry.file.text()
      : await (await fetch(gltfEntry.uri)).text();
    let finalUri = '';
    try {
      const json = JSON.parse(rawText);
      const rewriteUri = (item) => {
        if (!item || typeof item.uri !== 'string' || !item.uri) return;
        const u = item.uri.trim();
        if (/^(data:|https?:|blob:)/i.test(u)) return;
        let decoded = u;
        try {
          decoded = decodeURIComponent(u);
        } catch {
          // Keep raw.
        }
        const stripped = decoded.split(/[?#]/)[0].replace(/\\/g, '/').replace(/^\.\//, '');
        const baseName = stripped.split(/[\\/]/).pop() || stripped;
        const mapped = assetMap.get(stripped.toLowerCase()) || assetMap.get(baseName.toLowerCase());
        if (mapped) item.uri = mapped;
      };
      if (Array.isArray(json.buffers)) json.buffers.forEach(rewriteUri);
      if (Array.isArray(json.images)) json.images.forEach(rewriteUri);
      const blob = new Blob([JSON.stringify(json)], {type: 'model/gltf+json'});
      finalUri = URL.createObjectURL(blob);
      ctx.activeSceneBlobUrls.push(finalUri);
    } catch {
      finalUri = gltfEntry.file ? URL.createObjectURL(gltfEntry.file) : gltfEntry.uri;
      if (typeof finalUri === 'string' && finalUri.startsWith('blob:')) ctx.activeSceneBlobUrls.push(finalUri);
    }
    openStandaloneGlb(finalUri, String(gltfEntry.name), totalBytes > 0 ? formatBytes(totalBytes) : '', {
      keepBlobUrls: true,
    });
    pushLocalNavEntry();
    showToast('Opened ' + gltfEntry.name + ' with ' + (entries.length - 1) + ' linked asset(s)');
    return true;
  }

  if (modelItems.length > 0) {
    refreshCurrentLocalNavSnapshot();
    ctx.localOverrideSession = true;
    const entry = modelItems[modelItems.length - 1];
    const name = String(entry.name || 'model.glb');
    const uri = entry.file ? URL.createObjectURL(entry.file) : entry.uri;
    revokeSceneBlobUrls();
    if (typeof uri === 'string' && uri.startsWith('blob:')) ctx.activeSceneBlobUrls.push(uri);
    const sizeLabel = entry.file && entry.file.size ? formatBytes(entry.file.size) : '';
    openStandaloneGlb(uri, name, sizeLabel, {keepBlobUrls: true});
    pushLocalNavEntry();
    showToast('Opened ' + name + ' locally');
    return true;
  }

  if (jsItems.length > 0) {
    refreshCurrentLocalNavSnapshot();
    ctx.localOverrideSession = true;
    const entry =
      (o.entryName && jsItems.find((e) => e.name === o.entryName)) || rt.pickPrimaryJsEntry(jsItems) || jsItems[0];
    const name = String(entry.name || 'scene.js');
    const text = entry.file ? await entry.file.text() : await (await fetch(entry.uri)).text();
    openLocalScript(name, text, {summary: 'Initial script'});
    pushLocalNavEntry();
    if (jsItems.length > 1) {
      showToast('Loaded ' + name + ' (multi-file .js imports require a local bridge)');
    } else {
      showToast('Loaded ' + name + ' in local sandbox');
    }
    return true;
  }

  // Only images / PDFs offline: route into Create -> Images / PDF when appropriate.
  const mediaItems = entries.filter((e) => isImageName(e.name) || isPdfName(e.name));
  if (mediaItems.length > 0) {
    if (!read('hasModel', false) || read('createModalOpen', false) || o.preferCreateMedia) {
      rt.queueCreateMediaEntries(mediaItems);
      batch(() => {
        write('createModalIntent', read('hasModel', false) ? 'replace' : 'create');
        write('createTab', 'media');
        write('createError', '');
        write('createModalOpen', true);
      });
      return true;
    }
    const firstImg = mediaItems.find((e) => isImageName(e.name));
    if (firstImg && mediaItems.length === 1) {
      const dataUrl = firstImg.file ? await readFileAsDataUrl(firstImg.file) : firstImg.uri;
      ctx.pendingImage = {name: firstImg.name, dataUrl};
      ctx.pendingMediaJob = null;
      batch(() => {
        write('directPendingImage', firstImg.name);
        write('drawerOpen', true);
        write('activeTab', 'edit');
      });
      showToast(
        String(read('backendMode', 'bridge')) === 'direct'
          ? 'Attached ' + firstImg.name + ' — describe the 3D scene and press Send'
          : 'Attached ' + firstImg.name + ' (switch AI Backend to Direct API or connect a bridge)',
      );
      return true;
    }
    rt.queueCreateMediaEntries(mediaItems);
    batch(() => {
      write('createModalIntent', 'replace');
      write('createTab', 'media');
      write('createError', '');
      write('createModalOpen', true);
    });
    return true;
  }

  showToast('Unsupported file: ' + String(entries[0].name || 'file'));
  return false;
}
