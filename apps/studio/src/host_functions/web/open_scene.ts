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
 * Thin Web local-scene openers (`openLocalScript`, `openStandaloneGlb`,
 * `openGltfBundle`, `prepareDirectMediaWeb`, `finalizeDirectMediaWeb`).
 */

import {isShareableRemoteModelUrl} from '../../lib/url_utils.mjs';
import {resolveDefaultFovBounds} from '../../lib/viewer_state.mjs';
import {resetLocalVersions} from './history.ts';
import {aether, batch, ctx, read, rt, write} from './state.ts';
import {formatBytes, revokeSceneBlobUrls} from './utils.ts';
import {
  applyCameraAttrs,
  applyLayerState,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearCameraAttrs,
  clearSelection,
  resetViewState,
  viewportElement,
} from './viewport.ts';

function writeCommonResetState(scCam, scFovBounds) {
  const bt = (scCam && scCam.target) || '';
  const bo = (scCam && scCam.orbit) || '';
  const bf = (scCam && scCam.fieldOfView) || '';
  ctx.lastCameraTarget = bt;
  ctx.sceneDefaultTarget = bt;
  ctx.lastWalkPitchDeg = NaN;
  ctx.explicitLayersFromBridge = false;
  write('files', []);
  write('refFiles', []);
  write('sourceFiles', []);
  write('exportsList', []);
  write('extraExportsList', []);
  write('primaryGlbExportUrl', '');
  write('defaultCameraOrbit', bo);
  write('defaultCameraTarget', bt);
  write('defaultMinFieldOfView', scFovBounds ? scFovBounds.minFov : '');
  write('defaultMaxFieldOfView', scFovBounds ? scFovBounds.maxFov : '');
  write('defaultFieldOfView', bf);
  write('pinnedCameraOrbit', bo);
  write('pinnedCameraTarget', bt);
  write('minFieldOfView', scFovBounds ? scFovBounds.minFov : '');
  write('maxFieldOfView', scFovBounds ? scFovBounds.maxFov : '');
  write('fieldOfView', bf);
  write('minCameraOrbit', (scCam && scCam.minOrbit) || '');
  write('maxCameraOrbit', (scCam && scCam.maxOrbit) || '');
  write('navigation', 'orbit');
  write('activeBookmark', '');
  write('viewerBookmarkName', '');
  write('cameraLensShift', 0);
  write('hiddenMeshList', []);
  write('hiddenMeshesStr', '');
  applyLayerState([], [], '', '');
  write('hasChecks', false);
  write('checksSummary', '');
  write('checksItems', []);
  write('hasBookmarks', false);
  write('bookmarkNames', []);
  write('savedBookmarkCount', 0);
}

export function openLocalScript(name, text, opts) {
  const o = opts || {};
  const sidecar = o.sidecar && typeof o.sidecar === 'object' ? o.sidecar : null;
  const scCam = sidecar && sidecar.camera && typeof sidecar.camera === 'object' ? sidecar.camera : null;
  const scViewer = sidecar && sidecar.viewer && typeof sidecar.viewer === 'object' ? sidecar.viewer : null;
  const title = o.title || (sidecar && sidecar.title) || name.replace(/\.m?js$/i, '');
  const demoId = o.demoId || '';
  const summary = o.summary || 'Initial script';
  const prevInline = String(read('inlineCode', ''));
  const scFovBounds = resolveDefaultFovBounds(scCam, scViewer || o.viewerConfig || null);
  cancelSafetyReveal();
  ctx.lastViewerConfig = scViewer || o.viewerConfig || null;
  ctx.activeExplicitConfig = sidecar;
  ctx.activeExplicitTitle = Boolean(o.title || (sidecar && sidecar.title));
  ctx.activeExplicitSubtitle = Boolean((sidecar && sidecar.subtitle) || o.subtitle);
  ctx.activeSceneThreeLiveApplied = false;
  ctx.hostOpenedScene = !o.fromController;
  ctx.userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  resetViewState(false);
  applyViewerAttrs(ctx.lastViewerConfig, null, false);
  clearCameraAttrs();
  if (scCam || scFovBounds.minFov || scFovBounds.maxFov) {
    applyCameraAttrs({...(scCam || {}), minFieldOfView: scFovBounds.minFov, maxFieldOfView: scFovBounds.maxFov});
  }
  clearSelection();
  const preTl = viewportElement();
  if (preTl && preTl.hasAttribute('src')) preTl.removeAttribute('src');
  if (!o.keepBlobUrls) revokeSceneBlobUrls();
  ctx.scriptCompileStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  ctx.queuedReplayPatches = [];
  ctx.activeBridgePendingPatches = [];
  ctx.activeDirectSource = text;
  ctx.loadedDemoId = demoId;
  ctx.loadedDemoSource = demoId ? text : '';
  ctx.activeModelConfigUrl = '';
  if (!o.preserveHistory) resetLocalVersions('code', text, summary);
  batch(() => {
    write('modelUrl', '');
    write('inlineCode', text);
    write('entryFile', name);
    write('modelFile', '');
    write('compileMsLabel', '');
    write('title', title);
    write('subtitle', (sidecar && sidecar.subtitle) || o.subtitle || '');
    write('activeDemoId', demoId);
    write('hasModel', true);
    write('modelBytesLabel', '');
    write('primaryGlbSizeLabel', '');
    write('canShareLink', true);
    if (!o.silentLoading) {
      write('isLoadingModel', true);
      write('loadingLabel', 'Loading ' + (title || name) + '…');
    }
    writeCommonResetState(scCam, scFovBounds);
    if (!(ctx.lastViewerConfig && ctx.lastViewerConfig.solar)) {
      write('solarLatitude', '');
      write('solarLongitude', '');
      write('northYaw', '');
    }
    write('hasSolar', false);
    write('hasWalkable', false);
  });
  rt.emitHostEvent({type: 'updateBackend'});
  rt.syncDocumentTitle();
  const tl = viewportElement();
  if (tl && prevInline === text && typeof tl.executeScript === 'function') {
    tl.removeAttribute('src');
    tl.setAttribute('allow-client-scripts', '');
    Promise.resolve(tl.executeScript(text)).catch(() => {});
  }
}

export function openStandaloneGlb(uri, name, sizeLabel, opts) {
  const o = opts || {};
  const sidecar = o.sidecar && typeof o.sidecar === 'object' ? o.sidecar : null;
  const scCam = sidecar && sidecar.camera && typeof sidecar.camera === 'object' ? sidecar.camera : null;
  const scViewer = sidecar && sidecar.viewer && typeof sidecar.viewer === 'object' ? sidecar.viewer : o.viewerConfig || null;
  const scFovBounds = resolveDefaultFovBounds(scCam, scViewer);
  if (!o.keepBlobUrls) revokeSceneBlobUrls();
  const demoId = String(o.demoId || '').trim();
  ctx.scriptCompileStartedAt = 0;
  ctx.localOverrideSession = !demoId;
  cancelSafetyReveal();
  ctx.lastViewerConfig = scViewer;
  ctx.activeExplicitConfig = sidecar || (o.viewerConfig ? {viewer: o.viewerConfig} : null);
  ctx.activeExplicitTitle = Boolean(sidecar && sidecar.title);
  ctx.activeExplicitSubtitle = Boolean(sidecar && sidecar.subtitle);
  ctx.activeSceneThreeLiveApplied = false;
  ctx.hostOpenedScene = !o.fromController;
  ctx.userTouchedMood = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  resetViewState(false);
  applyViewerAttrs(ctx.lastViewerConfig, null, false);
  clearCameraAttrs();
  if (scCam || scFovBounds.minFov || scFovBounds.maxFov) {
    applyCameraAttrs({...(scCam || {}), minFieldOfView: scFovBounds.minFov, maxFieldOfView: scFovBounds.maxFov});
  }
  clearSelection();
  ctx.activeDirectSource = '';
  ctx.loadedDemoId = demoId;
  ctx.activeModelConfigUrl = isShareableRemoteModelUrl(o.configUrl) ? String(o.configUrl).trim() : '';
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
    write('inlineCode', '');
    write('modelUrl', uri);
    write('entryFile', '');
    write('modelFile', name);
    write('modelBytesLabel', sizeLabel || '');
    const displayTitle = (sidecar && sidecar.title) || name.replace(/\.(glb|gltf)$/i, '');
    write('title', displayTitle);
    write('subtitle', (sidecar && sidecar.subtitle) || '');
    write('activeDemoId', demoId);
    write('hasModel', true);
    write('primaryGlbSizeLabel', sizeLabel || '');
    write('canShareLink', Boolean(demoId) || isShareableRemoteModelUrl(uri));
    write('compileMsLabel', '');
    if (!o.silentLoading) {
      write('isLoadingModel', true);
      write('loadingLabel', 'Loading ' + displayTitle + '…');
    }
    writeCommonResetState(scCam, scFovBounds);
    if (!(ctx.lastViewerConfig && ctx.lastViewerConfig.solar)) {
      write('solarLatitude', '');
      write('solarLongitude', '');
      write('northYaw', '');
    }
    write('hasSolar', false);
    write('hasWalkable', false);
  });
  rt.emitHostEvent({type: 'updateBackend'});
  rt.syncDocumentTitle();
}

export async function openGltfBundleWeb(gltfBlobId, gltfName, entries) {
  const blobs = aether() && aether().blobs;
  if (!blobs || typeof blobs.read !== 'function') return {error: 'Aether.blobs unavailable'};
  const gltfBlob = await blobs.read(gltfBlobId);
  if (!gltfBlob) return {error: 'glTF blob not found'};
  ctx.localOverrideSession = true;
  revokeSceneBlobUrls();
  const assetMap = new Map();
  let totalBytes = Number(gltfBlob.size) || 0;
  for (const entry of entries || []) {
    if (!entry || entry.blobId === gltfBlobId) continue;
    const b = await blobs.read(entry.blobId);
    if (!b) continue;
    const bUrl = URL.createObjectURL(b);
    ctx.activeSceneBlobUrls.push(bUrl);
    totalBytes += Number(b.size) || 0;
    const nm = String(entry.name || '');
    const baseName = nm.split(/[\\/]/).pop() || nm;
    assetMap.set(nm.toLowerCase(), bUrl);
    assetMap.set(baseName.toLowerCase(), bUrl);
  }
  let finalUri = '';
  try {
    const json = JSON.parse(await gltfBlob.text());
    const rewriteUri = (item) => {
      if (!item || typeof item.uri !== 'string' || !item.uri) return;
      const u = item.uri.trim();
      if (/^(data:|https?:|blob:)/i.test(u)) return;
      let decoded = u;
      try { decoded = decodeURIComponent(u); } catch { /* keep raw */ }
      const stripped = decoded.split(/[?#]/)[0].replace(/\\/g, '/').replace(/^\.\//, '');
      const baseName = stripped.split(/[\\/]/).pop() || stripped;
      const mapped = assetMap.get(stripped.toLowerCase()) || assetMap.get(baseName.toLowerCase());
      if (mapped) item.uri = mapped;
    };
    if (Array.isArray(json.buffers)) json.buffers.forEach(rewriteUri);
    if (Array.isArray(json.images)) json.images.forEach(rewriteUri);
    finalUri = URL.createObjectURL(new Blob([JSON.stringify(json)], {type: 'model/gltf+json'}));
  } catch {
    finalUri = URL.createObjectURL(gltfBlob);
  }
  ctx.activeSceneBlobUrls.push(finalUri);
  openStandaloneGlb(finalUri, String(gltfName || 'scene.gltf'), totalBytes > 0 ? formatBytes(totalBytes) : '', {
    keepBlobUrls: true,
    fromController: true,
  });
  return {ok: true};
}

export async function prepareDirectMediaWeb(label, scriptNameOverride) {
  cancelSafetyReveal();
  ctx.localOverrideSession = true;
  ctx.lastViewerConfig = null;
  ctx.userTouchedMood = false;
  ctx.loadedDemoId = '';
  ctx.loadedDemoSource = '';
  ctx.activeModelConfigUrl = '';
  ctx.queuedReplayPatches = [];
  ctx.activeBridgePendingPatches = [];
  ctx.sceneBookmarkNames = [];
  ctx.savedBookmarks = [];
  ctx.activeExplicitConfig = null;
  ctx.activeExplicitTitle = false;
  ctx.activeExplicitSubtitle = false;
  ctx.activeSceneThreeLiveApplied = false;
  write('viewMood', '');
  write('timeOfDayExpr', '');
  resetViewState(false);
  applyViewerAttrs(null, null, false);
  clearCameraAttrs();
  clearSelection();
  const tl = viewportElement();
  if (tl && typeof tl.removeAttribute === 'function') {
    for (const attr of ['src', 'scenesrc', 'code']) {
      if (typeof tl.hasAttribute !== 'function' || tl.hasAttribute(attr)) tl.removeAttribute(attr);
    }
  }
  const stem = String(label || 'scene').replace(/\.[^.]+$/, '') || 'scene';
  const scriptName = scriptNameOverride || stem + '.js';
  batch(() => {
    write('modelUrl', '');
    write('inlineCode', '');
    write('title', stem);
    write('subtitle', '');
    write('activeDemoId', '');
    write('entryFile', scriptName);
    write('modelFile', '');
    write('modelBytesLabel', '');
    write('compileMsLabel', '');
    write('primaryGlbSizeLabel', '');
    write('canShareLink', true);
    write('hasModel', true);
    writeCommonResetState(null, null);
  });
  rt.emitHostEvent({type: 'updateBackend'});
  await Promise.resolve();
}

export function finalizeDirectMediaWeb(code, label, summary) {
  revokeSceneBlobUrls();
  ctx.activeDirectSource = String(code || '');
  resetLocalVersions('code', ctx.activeDirectSource, summary || 'From ' + (label || 'scene'));
}
