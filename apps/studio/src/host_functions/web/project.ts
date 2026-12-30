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

import {captureLiveCamera, syncBookmarkState} from './camera.ts';
import {
  buildHistoryState,
  clearPendingCompile,
  resetLocalVersions,
  resolveUndoTargetId,
} from './history.ts';
import {resolveDefaultFovBounds} from './sidecar.ts';
import {apiUrl, batch, ctx, read, rt, write} from './state.ts';
import {syncDocumentTitle, updateStudioUrl} from './url.ts';
import {formatBytes, hasSceneHash, revokeSceneBlobUrls, sceneAssetUrl} from './utils.ts';
import {
  applyCameraAttrs,
  applyLayerState,
  applySolarMeta,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearCameraAttrs,
  clearSelection,
  isViewportLoaded,
  resetViewState,
  viewportElement,
} from './viewport.ts';

export function applyProject(project, base, preserveView, navOpts) {
  if (!project || typeof project !== 'object') return;
  const files = (Array.isArray(project.files) ? project.files : []).map((f) => ({
    path: f.path,
    name: f.name,
    kind: f.kind,
    bytes: f.bytes || 0,
    sizeLabel: formatBytes(f.bytes || 0),
    url: apiUrl(base, f.url),
  }));
  const exportsList = (Array.isArray(project.exports) ? project.exports : []).map((ex) => ({
    id: ex.id,
    label: ex.label,
    filename: ex.filename,
    sizeLabel: formatBytes(ex.bytes || 0),
    url: apiUrl(base, ex.url),
  }));
  const versions = (Array.isArray(project.versions) ? project.versions : []).map((v, idx, arr) => ({
    id: v.id,
    label: v.label || v.id,
    parentId: v.parentId !== undefined ? (v.parentId || null) : (idx > 0 ? arr[idx - 1].id : null),
    summary: v.summary || '',
    glbUrl: v.glbUrl ? apiUrl(base, v.glbUrl) : '',
    active: Boolean(v.active),
  }));
  const resolvedGlb = project.glbUrl ? apiUrl(base, project.glbUrl) : '';
  const prevModelUrl = String(read('modelUrl', ''));
  const projCam = project.camera && typeof project.camera === 'object' ? project.camera : null;
  const projViewer = project.viewer && typeof project.viewer === 'object' ? project.viewer : null;
  const projFovBounds = resolveDefaultFovBounds(projCam, projViewer);
  ctx.lastViewerConfig = projViewer;
  if (!preserveView) {
    ctx.activeExplicitConfig = {
      ...(project.title ? {title: project.title} : {}),
      ...(project.subtitle ? {subtitle: project.subtitle} : {}),
      ...(projCam ? {camera: projCam} : {}),
      ...(projViewer ? {viewer: projViewer} : {}),
    };
    ctx.activeExplicitTitle = Boolean(project.title);
    ctx.activeExplicitSubtitle = Boolean(project.subtitle);
    ctx.activeSceneThreeLiveApplied = false;
    ctx.userTouchedMood = false;
    write('viewMood', '');
    write('timeOfDayExpr', '');
    resetViewState(false);
  }
  ctx.loadedDemoId = '';
  ctx.loadedDemoSource = '';
  ctx.activeModelConfigUrl = '';

  // Apply base viewer & initial camera attributes before updating modelUrl so
  // <three-live> frames on the very first load; defer heavy shadow/AO/bloom
  // passes until `load` (or the safety timeout) so procedural texture hydration
  // doesn't re-run full shadow/post-processing frames on every micro-batch.
  // If the same GLB is already loaded, apply heavy attrs immediately since no
  // new `load` event will fire.
  const tl = viewportElement();
  const alreadyLoaded = Boolean(
    resolvedGlb &&
      prevModelUrl === resolvedGlb &&
      (isViewportLoaded(tl) ||
        (!read('isLoadingModel', false) && tl && typeof tl.getLoadedModel === 'function' && tl.getLoadedModel())),
  );
  applyViewerAttrs(projViewer, tl, alreadyLoaded);
  if (!preserveView && (projCam || projFovBounds.minFov || projFovBounds.maxFov)) {
    applyCameraAttrs({
      ...(projCam || {}),
      minFieldOfView: projFovBounds.minFov,
      maxFieldOfView: projFovBounds.maxFov,
    });
  }

  batch(() => {
    const primaryExport = exportsList.find((ex) => ex.id === 'primary') || null;
    const extraExports = exportsList.filter((ex) => ex.id !== 'primary');
    write('title', project.title || 'Three-Live Studio');
    write('subtitle', project.subtitle || '');
    write('reopenBridgeTitle', project.title || 'Bridge Project');
    write('activeDemoId', '');
    write('entryFile', project.entryFile || '');
    write('modelFile', project.modelFile || '');
    write('modelBytesLabel', formatBytes(project.modelBytes || 0));
    write('compileMsLabel', '');
    ctx.scriptCompileStartedAt = 0;
    if (typeof project.meshCount === 'number' && project.meshCount > 0) {
      write('meshCount', project.meshCount);
    }
    if (typeof project.triCount === 'number' && project.triCount > 0) {
      write('triCount', project.triCount);
    }
    const sourceFiles = files.filter((f) => f.kind === 'source');
    const entryStr = String(project.entryFile || '');
    const nonPatchSources = sourceFiles.filter(
      (f) => String(f.path || '').replace(/\\/g, '/') !== 'src/patches.js',
    );
    const canShareBridge = Boolean(
      entryStr && /\.m?js$/i.test(entryStr) && nonPatchSources.length <= 1,
    );
    write('files', files);
    write('refFiles', files.filter((f) => f.kind === 'reference'));
    write('sourceFiles', sourceFiles);
    write('exportsList', exportsList);
    write('extraExportsList', extraExports);
    write('primaryGlbExportUrl', primaryExport ? primaryExport.url : '');
    write('primaryGlbSizeLabel', primaryExport ? primaryExport.sizeLabel : formatBytes(project.modelBytes || 0));
    write('canShareLink', canShareBridge);
    const activeVersionId = project.activeVersionId || '';
    const historyState = buildHistoryState(versions, activeVersionId);
    write('versions', versions);
    write('historyItems', historyState.historyItems);
    write('activeVersionId', activeVersionId);
    write('activeVersionLabel', historyState.activeVersionLabel);
    write('historyOpen', false);
    write('canUndo', Boolean(resolveUndoTargetId(versions)) || ctx.localPatchUndoDepth > 0);
    if (project.checks && typeof project.checks === 'object') {
      write('hasChecks', true);
      write('checksOk', Boolean(project.checks.ok));
      write('checksSummary', String(project.checks.summary || ''));
      write('checksItems', Array.isArray(project.checks.items) ? project.checks.items : []);
    } else if (!preserveView) {
      write('hasChecks', false);
      write('checksSummary', '');
      write('checksItems', []);
    }
    if (project.hasSolar && project.solar) {
      applySolarMeta(project.solar, preserveView);
    } else if (!preserveView && !resolvedGlb) {
      write('hasSolar', false);
    }
    const projSavedBms = Array.isArray(project.savedBookmarks) ? project.savedBookmarks : null;
    if (Array.isArray(project.bookmarkNames) && project.bookmarkNames.length > 0) {
      syncBookmarkState(project.bookmarkNames, projSavedBms || ctx.savedBookmarks);
    } else if (projSavedBms && projSavedBms.length > 0) {
      syncBookmarkState([], projSavedBms);
    } else if (!preserveView) {
      syncBookmarkState([], []);
    }
    if (Array.isArray(project.layerNames) && project.layerNames.length > 0) {
      const hidden = preserveView && Array.isArray(read('hiddenLayerList', []))
        ? read('hiddenLayerList', []).filter((l) => project.layerNames.includes(l))
        : [];
      const solo = preserveView && project.layerNames.includes(String(read('soloLayer', '')))
        ? String(read('soloLayer', ''))
        : '';
      const filter = preserveView ? String(read('layerFilter', '')) : '';
      ctx.explicitLayersFromBridge = true;
      applyLayerState(project.layerNames, hidden, solo, filter);
    } else if (!preserveView) {
      ctx.explicitLayersFromBridge = false;
      applyLayerState([], [], '', '');
    }
    if (!preserveView) {
      const bt = (projCam && projCam.target) || '';
      ctx.sceneDefaultTarget = bt;
      ctx.lastCameraTarget = bt;
      ctx.lastWalkPitchDeg = NaN;
      write('defaultCameraOrbit', (projCam && projCam.orbit) || '');
      write('defaultCameraTarget', (projCam && projCam.target) || '');
      write('defaultMinFieldOfView', projFovBounds.minFov);
      write('defaultMaxFieldOfView', projFovBounds.maxFov);
      write('defaultFieldOfView', (projCam && projCam.fieldOfView) || '');
      write('minFieldOfView', projFovBounds.minFov);
      write('maxFieldOfView', projFovBounds.maxFov);
      write('fieldOfView', (projCam && projCam.fieldOfView) || '');
      write('minCameraOrbit', (projCam && projCam.minOrbit) || '');
      write('maxCameraOrbit', (projCam && projCam.maxOrbit) || '');
      if (projCam && projCam.orbit) write('pinnedCameraOrbit', projCam.orbit);
      if (projCam && projCam.target) write('pinnedCameraTarget', projCam.target);
    }
    if (resolvedGlb) {
      if (preserveView && prevModelUrl && prevModelUrl !== resolvedGlb) {
        const cam = captureLiveCamera();
        if (cam.orbit) write('pinnedCameraOrbit', cam.orbit);
        if (cam.target) write('pinnedCameraTarget', cam.target);
      }
      if (prevModelUrl !== resolvedGlb) {
        cancelSafetyReveal();
        ctx.localPatchUndoDepth = 0;
        ctx.localOverrideSession = false;
        ctx.activeDirectSource = '';
        ctx.queuedReplayPatches = Array.isArray(project.pendingPatches) ? project.pendingPatches.slice() : [];
        write('isLoadingModel', true);
        write('loadingLabel', (preserveView ? 'Updating ' : 'Loading ') + (project.title || 'model') + '...');
      }
      ctx.activeBridgePendingPatches = Array.isArray(project.pendingPatches)
        ? project.pendingPatches.map((p) => JSON.stringify(p))
        : [];
      write('inlineCode', '');
      write('modelUrl', resolvedGlb);
      write('hasModel', true);
    } else if (!read('inlineCode', '')) {
      cancelSafetyReveal();
      write('isLoadingModel', false);
      write('hasModel', false);
    }
  });
  rt.updateBackendStatus();
  const nOpts = navOpts && typeof navOpts === 'object' ? navOpts : {};
  if (resolvedGlb) {
    if (nOpts.pushHistory) {
      updateStudioUrl({
        clearScene: true,
        push: true,
        navState: {studioNav: 'scene', kind: 'bridge', bridgeUrl: base, title: project.title || ''},
      });
    } else if (!preserveView && !nOpts.fromHistory && !ctx.activeNavKey) {
      updateStudioUrl({
        clearScene: false,
        push: false,
        navState: {studioNav: 'scene', kind: 'bridge', bridgeUrl: base, title: project.title || ''},
      });
    } else {
      syncDocumentTitle();
    }
  } else {
    syncDocumentTitle();
  }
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
  rt.cancelDirectMediaBuild(true);
  cancelSafetyReveal();
  ctx.lastViewerConfig = scViewer || o.viewerConfig || null;
  ctx.activeExplicitConfig = sidecar;
  ctx.activeExplicitTitle = Boolean(o.title || (sidecar && sidecar.title));
  ctx.activeExplicitSubtitle = Boolean((sidecar && sidecar.subtitle) || o.subtitle);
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
  // Remove any active GLB `src` BEFORE Aether updates `code` + `scenesrc` in
  // the same batch; otherwise `scenesrc=""` can remove `src` after `code`
  // triggers `executeScript()` and abort the incoming script compilation.
  const preTl = viewportElement();
  if (preTl && preTl.hasAttribute('src')) {
    preTl.removeAttribute('src');
  }
  const silentLoading = Boolean(o.silentLoading);
  const preserveHistory = Boolean(o.preserveHistory);
  if (!o.keepBlobUrls) revokeSceneBlobUrls();
  ctx.scriptCompileStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  ctx.queuedReplayPatches = [];
  ctx.activeBridgePendingPatches = [];
  ctx.activeDirectSource = text;
  ctx.loadedDemoId = demoId;
  ctx.loadedDemoSource = demoId ? text : '';
  ctx.activeModelConfigUrl = '';
  if (!preserveHistory) resetLocalVersions('code', text, summary);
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
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', '');
    write('canShareLink', true);
    if (!silentLoading) {
      write('isLoadingModel', true);
      write('loadingLabel', 'Loading ' + (title || name) + '...');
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
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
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
  const tl = document.querySelector('three-live');
  if (tl && prevInline === text && typeof tl.executeScript === 'function') {
    tl.removeAttribute('src');
    tl.setAttribute('allow-client-scripts', '');
    Promise.resolve(tl.executeScript(text)).catch(() => {});
  }
}

export async function loadDemoManifest() {
  try {
    const res = await fetch(sceneAssetUrl('manifest.json'), {cache: 'no-store'});
    if (!res.ok) return;
    const list = await res.json();
    if (!Array.isArray(list)) return;
    ctx.demoCatalog = list
      .filter((p) => p && typeof p.id === 'string' && typeof p.file === 'string')
      .map((p) => ({
        id: String(p.id),
        file: String(p.file),
        thumb: typeof p.thumb === 'string' ? p.thumb : '',
        thumbUrl: typeof p.thumb === 'string' && p.thumb ? sceneAssetUrl(p.thumb) : '',
        tag: typeof p.tag === 'string' ? p.tag : '',
        name: String(p.name || p.id),
        description: String(p.description || ''),
        aliases: Array.isArray(p.aliases) ? p.aliases.map(String) : [],
        featured: p.featured !== false,
      }));
    write('demoScenes', ctx.demoCatalog.filter((p) => p.featured));
  } catch {
    // Demos are optional when served without a scenes/ directory.
  }
}

export function closeProjectToHome(opts) {
  const o = opts || {};
  const wasOpen = Boolean(read('hasModel', false) || hasSceneHash());
  ctx.hashLoadGen += 1;
  rt.cancelDirectMediaBuild(true);
  ctx.pendingImage = null;
  write('directPendingImage', '');
  cancelSafetyReveal();
  ctx.lastViewerConfig = null;
  ctx.queuedReplayPatches = [];
  ctx.activeBridgePendingPatches = [];
  ctx.localOverrideSession = false;
  ctx.activeDirectSource = '';
  ctx.loadedDemoId = '';
  ctx.activeModelConfigUrl = '';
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
  write('frameOpen', false);
  write('frameAutoBusy', false);
  write('frameAutoStatus', '');
  write('frameAutoError', '');
  write('frameHasUndo', false);
  write('cameraLensShift', 0);
  write('hiddenMeshList', []);
  write('hiddenMeshesStr', '');
  write('savedBookmarkCount', 0);
  write('viewMood', '');
  write('timeOfDayExpr', '');
  ctx.userTouchedMood = false;
  ctx.loadedDemoSource = '';
  ctx.localPatchUndoDepth = 0;
  ctx.localVersions = [];
  ctx.lastViewerConfig = null;
  ctx.activeExplicitConfig = null;
  ctx.activeExplicitTitle = false;
  ctx.activeExplicitSubtitle = false;
  ctx.activeSceneThreeLiveApplied = false;
  clearSelection();
  clearCameraAttrs();
  resetViewState(false);
  revokeSceneBlobUrls();
  clearPendingCompile();
  ctx.scriptCompileStartedAt = 0;
  const tl = viewportElement();
  if (tl) {
    if (tl.hasAttribute('src')) tl.removeAttribute('src');
    if (tl.hasAttribute('code')) tl.removeAttribute('code');
    try {
      if (typeof tl.clearScene === 'function') tl.clearScene();
    } catch {
      // Ignore if viewer not ready.
    }
  }
  ctx.activeLocalNavId = 0;
  ctx.activeNavKey = 'home';
  batch(() => {
    write('appReady', true);
    write('hasModel', false);
    write('isLoadingModel', false);
    write('modelUrl', '');
    write('inlineCode', '');
    write('activeDemoId', '');
    write('title', 'Three-Live Studio');
    write('subtitle', '');
    write('entryFile', '');
    write('modelFile', '');
    write('modelBytesLabel', '0 B');
    write('compileMsLabel', '');
    write('createModalOpen', false);
    write('scriptModalOpen', false);
    write('scriptModalError', '');
    write('scriptModalDiskChanged', false);
    write('meshCount', 0);
    write('triCount', 0);
    write('drawerOpen', false);
    write('historyOpen', false);
    write('layersOpen', false);
    write('sunOpen', false);
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('photoMode', false);
    write('photoOpen', false);
    ctx.lastCameraTarget = '';
    ctx.sceneDefaultTarget = '';
    ctx.lastWalkPitchDeg = NaN;
    write('defaultCameraOrbit', '');
    write('defaultCameraTarget', '');
    write('defaultMinFieldOfView', '');
    write('defaultMaxFieldOfView', '');
    write('defaultFieldOfView', '');
    write('pinnedCameraOrbit', '');
    write('pinnedCameraTarget', '');
    write('minFieldOfView', '');
    write('maxFieldOfView', '');
    write('fieldOfView', '');
    write('minCameraOrbit', '');
    write('maxCameraOrbit', '');
    write('navigation', 'orbit');
    write('activeBookmark', '');
    write('viewerBookmarkName', '');
    write('cameraLensShift', 0);
    write('hiddenMeshList', []);
    write('hiddenMeshesStr', '');
    write('hasSolar', false);
    write('hasWalkable', false);
    write('hasBookmarks', false);
    write('bookmarkNames', []);
    write('hasChecks', false);
    write('checksSummary', '');
    write('checksItems', []);
    write('files', []);
    write('refFiles', []);
    write('sourceFiles', []);
    write('exportsList', []);
    write('extraExportsList', []);
    write('primaryGlbExportUrl', '');
    write('primaryGlbSizeLabel', '');
    write('canShareLink', false);
    write('versions', []);
    write('historyItems', []);
    write('activeVersionId', '');
    write('activeVersionLabel', '');
    write('canUndo', false);
    ctx.explicitLayersFromBridge = false;
    applyLayerState([], [], '', '');
  });
  rt.updateBackendStatus();
  if (o.pushHistory && wasOpen) {
    updateStudioUrl({clearScene: true, push: true, navState: {studioNav: 'home'}});
  } else if (o.replaceHistory) {
    updateStudioUrl({clearScene: true, push: false, navState: {studioNav: 'home'}});
  } else {
    syncDocumentTitle();
  }
}
