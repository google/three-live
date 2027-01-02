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
 * Shared project application, `onSceneLoaded` (sidecar > GLB `extras.threeLive`
 * > defaults, deferred quality, merged solar + `northYawDeg`-only overrides),
 * `onSceneError`, and `closeProjectToHome` across Web, Android, and iOS.
 */

import {connectBridge, reportPatchFailure} from './bridge_client.mjs';
import {dispatchSceneEdit, notifySceneCompileResult} from './edit_dispatch.mjs';
import {parseTargetMeters as frameParseTargetMeters} from './camera_framing.mjs';
import {
  captureLocalSnapshotBeforeClose,
  parseStudioUrl,
  pushLocalNavEntry,
  refreshCurrentLocalNavSnapshot,
  syncDocumentTitle,
  updateStudioUrl,
} from './navigation.mjs';
import {releasePhotoBlobs} from './photo_controller.mjs';
import {clearDetectedPluginsOnClose, resetAllPluginStates, syncDetectedPluginsOnSceneLoaded} from './plugin_sync.mjs';
import {clearPendingRoboticsRecording} from './robotics_controller.mjs';
import {clearSelection} from './selection.mjs';
import {resetSliderDragChannels} from './slider_throttle.mjs';
import {updateBackendStatus} from './settings_controller.mjs';
import {sanitizeSceneThreeLiveToSidecar} from './sidecar_config.mjs';
import {
  asStr,
  batch,
  callHost,
  formatBytes,
  isBridgeProjectActive,
  nowMs,
  readArray,
  readBool,
  readNum,
  readStr,
  sctx,
  sreg,
  write,
} from './studio_store.mjs';
import {apiUrl} from './url_utils.mjs';
import {
  applyLayerState,
  applySolarMeta,
  applySceneXrTraits,
  applyViewerState,
  buildHistoryState,
  clearSceneXrState,
  clearSolarState,
  finiteNumOrNull,
  isNumericMood,
  mergeSidecarOverGlbDefaults,
  mergeSolarMeta,
  refreshModelSizeFromBounds,
  resetViewStateKeys,
  resolveDefaultFovBounds,
  resolveUndoTargetId,
  syncBookmarkState,
} from './viewer_state.mjs';

export async function applyProject(project, base, preserveView, navOpts) {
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
  const prevModelUrl = readStr('modelUrl', '');
  const projCam = project.camera && typeof project.camera === 'object' ? project.camera : null;
  const projViewer = project.viewer && typeof project.viewer === 'object' ? project.viewer : null;
  const projFovBounds = resolveDefaultFovBounds(projCam, projViewer);
  sctx.lastViewerConfig = projViewer;

  if (!preserveView) {
    sctx.activeExplicitConfig = {
      ...(project.title ? {title: project.title} : {}),
      ...(project.subtitle ? {subtitle: project.subtitle} : {}),
      ...(projCam ? {camera: projCam} : {}),
      ...(projViewer ? {viewer: projViewer} : {}),
    };
    sctx.activeExplicitTitle = Boolean(project.title);
    sctx.activeExplicitSubtitle = Boolean(project.subtitle);
    sctx.activeSceneThreeLiveApplied = false;
    sctx.userTouchedMood = false;
    sctx.lastSceneBounds = null;
    sctx.viewBoundsGen += 1;
    sctx.lastWalkPitchDeg = NaN;
    if (sctx.photo3dBlobId || sctx.photo3dUploadBlobId || sctx.photoRealBlobId) {
      void releasePhotoBlobs(true);
    }
    const projTarget = projCam && typeof projCam.target === 'string' ? projCam.target.trim() : '';
    sctx.sceneDefaultTarget = projTarget;
    sctx.lastCameraTarget = projTarget;
    write('viewMood', '');
    clearSceneXrState();
    write('timeOfDayExpr', '');
    resetViewStateKeys();
  }
  sctx.loadedDemoId = '';
  sctx.activeModelConfigUrl = '';
  sctx.scriptCompileStartedAt = 0;

  const isSwitchingModel = Boolean(resolvedGlb && prevModelUrl !== resolvedGlb);
  const prepCam = !preserveView && (projCam || projFovBounds.minFov || projFovBounds.maxFov)
    ? {...(projCam || {}), minFieldOfView: projFovBounds.minFov, maxFieldOfView: projFovBounds.maxFov}
    : null;
  const hasExplicitLayers = Array.isArray(project.layerNames) && project.layerNames.length > 0;
  const nextExplicitLayers = hasExplicitLayers ? true : (preserveView ? sctx.explicitLayersFromBridge : false);

  const nextPendingPatchKeys = Array.isArray(project.pendingPatches)
    ? project.pendingPatches.map((p) => JSON.stringify(p))
    : [];
  sctx.activeBridgePendingPatches = nextPendingPatchKeys;
  if (!(navOpts && navOpts.skipCancelDirect) && typeof sreg.cancelDirectMediaBuild === 'function') sreg.cancelDirectMediaBuild(true);
  const prep = await callHost('studio.host.prepareLoad', {
    mode: 'bridge',
    preserveView: Boolean(preserveView),
    prevModelUrl,
    resolvedGlb,
    viewer: projViewer,
    camera: prepCam,
    explicitConfig: sctx.activeExplicitConfig,
    explicitTitle: sctx.activeExplicitTitle,
    explicitSubtitle: sctx.activeExplicitSubtitle,
    sceneThreeLiveApplied: sctx.activeSceneThreeLiveApplied,
    explicitLayersFromBridge: nextExplicitLayers,
    loadedDemoId: '',
    activeModelConfigUrl: '',
    resetView: !preserveView,
    userTouchedMood: sctx.userTouchedMood,
    isSwitchingModel,
    localOverrideSession: isSwitchingModel ? false : undefined,
    queuedReplayPatches: isSwitchingModel && Array.isArray(project.pendingPatches) ? project.pendingPatches : undefined,
    activeBridgePendingPatches: nextPendingPatchKeys,
    sceneDefaultTarget: !preserveView ? asStr(projCam && projCam.target, '') : undefined,
    capturePinnedCamera: Boolean(preserveView && prevModelUrl && resolvedGlb && prevModelUrl !== resolvedGlb),
  }).catch(() => null);

  const alreadyLoaded = Boolean(prep && prep.alreadyLoaded);
  sctx.localOverrideSession = false;
  if (isSwitchingModel) {
    sctx.localPatchUndoDepth = 0;
    resetAllPluginStates();
  }

  applyViewerState(projViewer, alreadyLoaded, {
    skipSolarCoords: Boolean(project.hasSolar && project.solar),
    preserveSolarCoordsIfUnset: Boolean(preserveView),
  });

  batch(() => {
    const primaryExport = exportsList.find((ex) => ex.id === 'primary') || null;
    const extraExports = exportsList.filter((ex) => ex.id !== 'primary');
    write('title', project.title || 'Three-Live Studio');
    write('subtitle', project.subtitle || '');
    write('reopenBridgeTitle', project.title || 'Bridge Project');
    write('activeDemoId', '');
    write('urlBackedScript', false);
    write('entryFile', project.entryFile || '');
    write('modelFile', project.modelFile || '');
    write('modelBytesLabel', formatBytes(project.modelBytes || 0));
    write('compileMsLabel', '');
    if (typeof project.meshCount === 'number' && project.meshCount > 0) {
      write('meshCount', project.meshCount);
    }
    if (typeof project.triCount === 'number' && project.triCount > 0) {
      write('triCount', project.triCount);
    }
    const sourceFiles = files.filter((f) => f.kind === 'source');
    const entryStr = asStr(project.entryFile, '');
    const nonPatchSources = sourceFiles.filter(
      (f) => asStr(f.path, '').replace(/\\/g, '/') !== 'src/patches.js',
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
    const activeVersionId = asStr(project.activeVersionId, '');
    const historyState = buildHistoryState(versions, activeVersionId);
    write('versions', versions);
    write('historyItems', historyState.historyItems);
    write('activeVersionId', activeVersionId);
    write('activeVersionLabel', historyState.activeVersionLabel);
    write('historyOpen', false);
    write('canUndo', Boolean(resolveUndoTargetId(versions)) || sctx.localPatchUndoDepth > 0);

    if (project.checks && typeof project.checks === 'object') {
      write('hasChecks', true);
      write('checksOk', Boolean(project.checks.ok));
      write('checksSummary', asStr(project.checks.summary, ''));
      write('checksItems', Array.isArray(project.checks.items) ? project.checks.items : []);
    } else if (!preserveView) {
      write('hasChecks', false);
      write('checksSummary', '');
      write('checksItems', []);
    }

    if (project.hasSolar && project.solar) {
      applySolarMeta(project.solar, Boolean(preserveView));
    } else if (!preserveView) {
      clearSolarState();
    }

    const projSavedBms = Array.isArray(project.savedBookmarks) ? project.savedBookmarks : null;
    if (Array.isArray(project.bookmarkNames) && project.bookmarkNames.length > 0) {
      syncBookmarkState(project.bookmarkNames, projSavedBms || sctx.savedBookmarks);
    } else if (projSavedBms && projSavedBms.length > 0) {
      syncBookmarkState([], projSavedBms);
    } else if (!preserveView) {
      syncBookmarkState([], []);
    }

    if (hasExplicitLayers) {
      const hidden = preserveView
        ? readArray('hiddenLayerList').filter((l) => project.layerNames.includes(asStr(l, '')))
        : [];
      const curSolo = readStr('soloLayer', '');
      const solo = preserveView && project.layerNames.includes(curSolo) ? curSolo : '';
      const filter = preserveView ? readStr('layerFilter', '') : '';
      sctx.explicitLayersFromBridge = true;
      applyLayerState(project.layerNames, hidden, solo, filter);
    } else if (!preserveView) {
      sctx.explicitLayersFromBridge = false;
      applyLayerState([], [], '', '');
    }

    if (!preserveView) {
      const bt = asStr(projCam && projCam.target, '');
      const bo = asStr(projCam && projCam.orbit, '');
      const bf = asStr(projCam && projCam.fieldOfView, '');
      write('defaultCameraOrbit', bo);
      write('defaultCameraTarget', bt);
      write('defaultMinFieldOfView', projFovBounds.minFov);
      write('defaultMaxFieldOfView', projFovBounds.maxFov);
      write('defaultFieldOfView', bf);
      write('minFieldOfView', projFovBounds.minFov);
      write('maxFieldOfView', projFovBounds.maxFov);
      write('fieldOfView', bf);
      write('minCameraOrbit', asStr(projCam && projCam.minOrbit, ''));
      write('maxCameraOrbit', asStr(projCam && projCam.maxOrbit, ''));
      if (bo) write('pinnedCameraOrbit', bo);
      if (bt) write('pinnedCameraTarget', bt);
    }

    if (resolvedGlb) {
      if (prep && prep.capturedOrbit) write('pinnedCameraOrbit', prep.capturedOrbit);
      if (prep && prep.capturedTarget) write('pinnedCameraTarget', prep.capturedTarget);
      if (prevModelUrl !== resolvedGlb) {
        write('isLoadingModel', true);
        write('loadingLabel', (preserveView ? 'Updating ' : 'Loading ') + (project.title || 'model') + '…');
      }
      write('inlineCode', '');
      write('modelUrl', resolvedGlb);
      write('hasModel', true);
    } else if (!readStr('inlineCode', '')) {
      write('isLoadingModel', false);
      write('hasModel', false);
    }
  });

  void callHost('studio.host.snapshot', {
    op: 'syncBookmarks',
    sceneBookmarkNames: sctx.sceneBookmarkNames,
    savedBookmarks: sctx.savedBookmarks,
  }).catch(() => {});
  updateBackendStatus();

  const nOpts = navOpts && typeof navOpts === 'object' ? navOpts : {};
  if (resolvedGlb) {
    if (nOpts.pushHistory) {
      updateStudioUrl({
        clearScene: true,
        push: true,
        navState: {studioNav: 'scene', kind: 'bridge', bridgeUrl: base},
      });
    } else if (!preserveView && !nOpts.fromHistory && !sctx.activeNavKey) {
      updateStudioUrl({
        clearScene: false,
        push: false,
        navState: {studioNav: 'scene', kind: 'bridge', bridgeUrl: base},
      });
    } else {
      syncDocumentTitle();
    }
  } else {
    syncDocumentTitle();
  }
}


export async function onSceneLoaded(rawEv) {
  const ev = rawEv || {};
  const meta = await callHost('studio.host.sceneLoaded', {
    phase: 'read',
    threeLiveJson: typeof ev.threeLiveJson === 'string' ? ev.threeLiveJson : '',
  }).catch(() => null);

  let layers = [];
  let bookmarks = [];
  let glbSolar = null;
  try {
    if (typeof ev.layerNamesJson === 'string') layers = JSON.parse(ev.layerNamesJson);
  } catch { /* ignore */ }
  try {
    if (typeof ev.bookmarkNamesJson === 'string') bookmarks = JSON.parse(ev.bookmarkNamesJson);
  } catch { /* ignore */ }
  try {
    if (typeof ev.solarMetaJson === 'string' && ev.solarMetaJson !== '{}') {
      glbSolar = JSON.parse(ev.solarMetaJson);
    }
  } catch { /* ignore */ }

  let rawThreeLive = meta && meta.threeLive && typeof meta.threeLive === 'object' ? meta.threeLive : null;
  if (!rawThreeLive && typeof ev.threeLiveJson === 'string' && ev.threeLiveJson.trim() && ev.threeLiveJson.trim() !== '{}') {
    try {
      const parsedTl = JSON.parse(ev.threeLiveJson);
      if (parsedTl && typeof parsedTl === 'object') rawThreeLive = parsedTl;
    } catch { /* ignore */ }
  }
  const glbCfg = sanitizeSceneThreeLiveToSidecar(rawThreeLive);

  // Sync host-managed explicit config if a remaining S4b/S5 host path (e.g. local
  // drop/file pick) opened the scene directly without calling openModelFromUrl.
  if (meta && meta.hostActiveExplicitConfig !== undefined) {
    sctx.activeExplicitConfig = meta.hostActiveExplicitConfig;
  }
  if (meta && typeof meta.hostActiveExplicitTitle === 'boolean') {
    sctx.activeExplicitTitle = meta.hostActiveExplicitTitle;
  }
  if (meta && typeof meta.hostActiveExplicitSubtitle === 'boolean') {
    sctx.activeExplicitSubtitle = meta.hostActiveExplicitSubtitle;
  }
  if (meta && meta.hostOpenedScene) write('urlBackedScript', false);
  updateBackendStatus();
  if (meta && meta.hostLastViewerConfig !== undefined && (meta.hostOpenedScene || !sctx.lastViewerConfig)) {
    sctx.lastViewerConfig = meta.hostLastViewerConfig;
  }
  if (meta && typeof meta.hostExplicitLayersFromBridge === 'boolean') {
    sctx.explicitLayersFromBridge = meta.hostExplicitLayersFromBridge;
  }
  if (meta && typeof meta.hostUserTouchedMood === 'boolean') {
    sctx.userTouchedMood = meta.hostUserTouchedMood;
  }
  if (meta && typeof meta.hostUserTouchedView === 'boolean') {
    sctx.userTouchedView = meta.hostUserTouchedView;
  }
  if (meta && typeof meta.hostSceneThreeLiveApplied === 'boolean' && !meta.hostSceneThreeLiveApplied) {
    sctx.activeSceneThreeLiveApplied = false;
  }

  let patchCam = null;
  let titleChanged = false;
  let mergedSidecar = null;
  if (!sctx.activeSceneThreeLiveApplied && (glbCfg || (meta && meta.hasViewportModel))) {
    sctx.activeSceneThreeLiveApplied = true;
    if (glbCfg) {
      const exp = sctx.activeExplicitConfig && typeof sctx.activeExplicitConfig === 'object'
        ? sctx.activeExplicitConfig
        : {};
      const expViewer = exp.viewer && typeof exp.viewer === 'object' ? exp.viewer : null;
      const expCam = exp.camera && typeof exp.camera === 'object' ? exp.camera : null;
      mergedSidecar = mergeSidecarOverGlbDefaults(glbCfg, exp);
      if (glbCfg.viewer) {
        const mergedViewer = {...glbCfg.viewer, ...(expViewer || {})};
        if (glbCfg.viewer.solar || (expViewer && expViewer.solar)) {
          mergedViewer.solar = mergeSolarMeta(glbCfg.viewer.solar, expViewer && expViewer.solar);
        }
        sctx.lastViewerConfig = mergedViewer;
      }
      const glbCam = glbCfg.camera || null;
      const glbBounds = resolveDefaultFovBounds(glbCam, glbCfg.viewer || null);
      const expBounds = resolveDefaultFovBounds(expCam, expViewer);
      const camObj = {};
      batch(() => {
        if (!sctx.activeExplicitTitle && glbCfg.title) {
          write('title', glbCfg.title);
          titleChanged = true;
        }
        if (!sctx.activeExplicitSubtitle && glbCfg.subtitle) {
          write('subtitle', glbCfg.subtitle);
        }
        if (!(expCam && expCam.orbit) && glbCam && glbCam.orbit) {
          write('defaultCameraOrbit', glbCam.orbit);
          write('pinnedCameraOrbit', glbCam.orbit);
          camObj.orbit = glbCam.orbit;
        }
        if (!(expCam && expCam.target) && glbCam && glbCam.target) {
          write('defaultCameraTarget', glbCam.target);
          write('pinnedCameraTarget', glbCam.target);
          camObj.target = glbCam.target;
        }
        if (!expBounds.minFov && glbBounds.minFov) {
          write('defaultMinFieldOfView', glbBounds.minFov);
          write('minFieldOfView', glbBounds.minFov);
          camObj.minFieldOfView = glbBounds.minFov;
        }
        if (!expBounds.maxFov && glbBounds.maxFov) {
          write('defaultMaxFieldOfView', glbBounds.maxFov);
          write('maxFieldOfView', glbBounds.maxFov);
          camObj.maxFieldOfView = glbBounds.maxFov;
        }
        if (!(expCam && expCam.fieldOfView) && glbCam && glbCam.fieldOfView) {
          write('defaultFieldOfView', glbCam.fieldOfView);
          write('fieldOfView', glbCam.fieldOfView);
          camObj.fieldOfView = glbCam.fieldOfView;
        }
        if (!(expCam && expCam.minOrbit) && glbCam && glbCam.minOrbit) {
          write('minCameraOrbit', glbCam.minOrbit);
          camObj.minOrbit = glbCam.minOrbit;
        }
        if (!(expCam && expCam.maxOrbit) && glbCam && glbCam.maxOrbit) {
          write('maxCameraOrbit', glbCam.maxOrbit);
          camObj.maxOrbit = glbCam.maxOrbit;
        }
      });
      if (Object.keys(camObj).length > 0) patchCam = camObj;
    }
  }

  syncDetectedPluginsOnSceneLoaded(ev.detectedPluginsJson, glbCfg);
  applyViewerState(sctx.lastViewerConfig, sctx.platform !== 'web', {skipSolarCoords: true});

  const hadSolar = readBool('hasSolar', false);
  const filteredLayers = (Array.isArray(layers) ? layers : []).filter(
    (n) => typeof n === 'string' && !n.startsWith('Batch_'),
  );
  const effectiveLayers = sctx.explicitLayersFromBridge ? readArray('layerNames') : filteredLayers;
  const existingHidden = readArray('hiddenLayerList');
  const existingSolo = readStr('soloLayer', '');
  const existingFilter = readStr('layerFilter', '');

  const rawSceneTarget = asStr(ev.cameraTarget, '').trim();
  const liveTarget = asStr(meta && meta.liveCameraTarget, '').trim();
  const resolvedSceneTarget = frameParseTargetMeters(rawSceneTarget)
    ? rawSceneTarget
    : frameParseTargetMeters(liveTarget)
      ? liveTarget
      : '';

  if (resolvedSceneTarget) {
    sctx.sceneDefaultTarget = resolvedSceneTarget;
    sctx.lastCameraTarget = resolvedSceneTarget;
  }
  sctx.lastWalkPitchDeg = NaN;
  sctx.lastSceneBounds = null;
  sctx.viewBoundsGen += 1;
  sctx.frameAutoGen += 1;
  if (sctx.frameAutoAbort) {
    try { sctx.frameAutoAbort.abort(); } catch { /* ignore */ }
    sctx.frameAutoAbort = null;
  }
  sctx.frameUndoPose = null;
  sctx.photoCaptureGen += 1;
  sctx.photoRenderGen += 1;
  void releasePhotoBlobs(true);

  const compileStart = sctx.scriptCompileStartedAt || (meta && Number(meta.compileStartedAt)) || 0;
  const pendingKind = asStr(meta && meta.pendingCompileKind, '');
  let elapsedLabel = '';
  if (compileStart > 0 && (readStr('inlineCode', '') || (pendingKind && pendingKind !== 'url'))) {
    const ms = Math.max(1, Math.round(nowMs() - compileStart));
    elapsedLabel = ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms';
  }
  sctx.scriptCompileStartedAt = 0;

  const bridgeActive = isBridgeProjectActive();
  const hostSceneBms = Array.isArray(meta && meta.sceneBookmarkNames)
    ? meta.sceneBookmarkNames
    : sctx.sceneBookmarkNames;
  const hostSavedBms = Array.isArray(meta && meta.savedBookmarks)
    ? meta.savedBookmarks
    : sctx.savedBookmarks;
  const loadedBms = Array.isArray(bookmarks) && bookmarks.length > 0
    ? bookmarks
    : (bridgeActive ? hostSceneBms : []);
  const boundsReadout = asStr(meta && meta.boundsReadout, '');
  const boundsGen = sctx.viewBoundsGen;

  // Merge viewer.solar (sidecar / bridge / extras.threeLive) on top of raw GLB
  // extras.xr.solar (matching bridge/server.mjs), including northYawDeg-only.
  const viewerSolar =
    sctx.lastViewerConfig && sctx.lastViewerConfig.solar && typeof sctx.lastViewerConfig.solar === 'object'
      ? sctx.lastViewerConfig.solar
      : null;
  const rawSolarObj = Boolean(ev.hasSolar === true || ev.hasSolar === 'true') && glbSolar ? glbSolar : null;
  const mergedSolar = mergeSolarMeta(rawSolarObj, viewerSolar);

  batch(() => {
    if (elapsedLabel) write('compileMsLabel', elapsedLabel);
    const mc = Number(ev.meshCount);
    const tc = Number(ev.triCount);
    write('meshCount', Number.isFinite(mc) && mc > 0 ? mc : readNum('meshCount', 0));
    write('triCount', Number.isFinite(tc) && tc > 0 ? tc : readNum('triCount', 0));
    write('hasWalkable', Boolean(ev.hasWalkable === true || ev.hasWalkable === 'true'));
    write('viewerBookmarkName', '');
    syncBookmarkState(loadedBms, hostSavedBms);
    applyLayerState(effectiveLayers, existingHidden, existingSolo, existingFilter);
    if (readStr('spatialMeasure', 'none') === 'bounds' && boundsReadout) {
      write('measureReadout', boundsReadout);
    }
    if (mergedSolar && applySolarMeta(mergedSolar, hadSolar)) {
      // Solar coords + hasSolar=true applied.
    } else if (!hadSolar || sctx.platform === 'web') {
      if (mergedSolar && (mergedSolar.northYawDeg !== undefined || mergedSolar.northYaw !== undefined)) {
        const rawNy =
          mergedSolar.northYawDeg !== undefined && mergedSolar.northYawDeg !== null
            ? mergedSolar.northYawDeg
            : mergedSolar.northYaw;
        const ny = finiteNumOrNull(rawNy);
        write('solarLatitude', '');
        write('solarLongitude', '');
        write('northYaw', ny !== null ? String(ny) : '');
        write('timeOfDayExpr', '');
        write('hasSolar', false);
      } else {
        clearSolarState();
      }
      const curMood = readStr('viewMood', '').trim();
      if (isNumericMood(curMood) || !sctx.userTouchedMood) {
        const baseMood =
          sctx.lastViewerConfig && typeof sctx.lastViewerConfig.mood === 'string'
            ? sctx.lastViewerConfig.mood.trim()
            : '';
        write('viewMood', baseMood);
      }
    }
    if (boundsReadout || sctx.platform === 'web') {
      write('modelSize', boundsReadout);
    }
    applySceneXrTraits(meta && meta.xrTraits);
    if (sctx.platform !== 'web') {
      write('isLoadingModel', false);
    }
  });

  if (!boundsReadout) void refreshModelSizeFromBounds(boundsGen);

  if (titleChanged) syncDocumentTitle();

  const commit = await callHost('studio.host.sceneLoaded', {
    phase: 'commit',
    viewer: sctx.lastViewerConfig,
    camera: patchCam,
    mergedSidecar,
    sceneThreeLiveApplied: sctx.activeSceneThreeLiveApplied,
    resolvedSceneTarget: resolvedSceneTarget || (patchCam && patchCam.target) || '',
    elapsedLabel,
    sceneBookmarkNames: sctx.sceneBookmarkNames,
    savedBookmarks: sctx.savedBookmarks,
    applyRoomPreview: readBool('roomPreview', false),
  }).catch(() => null);

  if (commit && commit.pendingUrlUpdate) {
    if (commit.pendingUrlUpdate.recordLocalNav) {
      await pushLocalNavEntry();
    } else {
      updateStudioUrl(commit.pendingUrlUpdate);
    }
  }

  notifySceneCompileResult(true, '');
  const replayPatches = Array.isArray(commit && commit.queuedReplayPatches)
    ? commit.queuedReplayPatches
    : [];
  if (replayPatches.length > 0 && !sctx.isReplayingPatches) {
    sctx.isReplayingPatches = true;
    void (async () => {
      let replayErr = '';
      try {
        for (let i = 0; i < replayPatches.length; i++) {
          const r = await dispatchSceneEdit({...replayPatches[i], autoAccept: true});
          if (r && typeof r.undoDepth === 'number') sctx.localPatchUndoDepth = r.undoDepth;
          if (!r || !r.applied) {
            replayErr = (r && r.error) || 'Failed to apply saved patch';
            break;
          }
        }
      } catch (err) {
        replayErr = (err && err.message) || String(err);
      } finally {
        sctx.isReplayingPatches = false;
      }
      if (replayErr) reportPatchFailure('Patch replay failed', replayErr);
    })();
  }
}

export async function onSceneError(ev) {
  const message = asStr(ev && ev.message, '').trim() || 'Scene error';
  sctx.scriptCompileStartedAt = 0;
  clearDetectedPluginsOnClose();
  if (notifySceneCompileResult(false, message)) return;
  await callHost('studio.host.snapshot', {op: 'handleError', message}).catch(() => {});
}

export function syncLifecycleFromRestore(res) {
  if (!res || typeof res !== 'object') return;
  clearPendingRoboticsRecording();
  sctx.pendingAnimationName = '';
  sctx.pendingVariantName = '';
  resetSliderDragChannels();
  sctx.lastViewerConfig = res.lastViewerConfig || null;
  sctx.activeExplicitConfig = res.activeExplicitConfig || null;
  sctx.activeExplicitTitle = Boolean(res.activeExplicitTitle);
  sctx.activeExplicitSubtitle = Boolean(res.activeExplicitSubtitle);
  sctx.activeSceneThreeLiveApplied = true;
  sctx.explicitLayersFromBridge = Boolean(res.explicitLayersFromBridge);
  sctx.localOverrideSession = Boolean(res.localOverrideSession);
  sctx.loadedDemoId = asStr(res.loadedDemoId, '');
  sctx.activeModelConfigUrl = asStr(res.activeModelConfigUrl, '');
  sctx.localPatchUndoDepth = Number(res.localPatchUndoDepth) || 0;
  sctx.sceneBookmarkNames = Array.isArray(res.sceneBookmarkNames) ? res.sceneBookmarkNames : [];
  sctx.savedBookmarks = Array.isArray(res.savedBookmarks) ? res.savedBookmarks : [];
  sctx.userTouchedMood = false;
  sctx.lastSceneBounds = null;
  sctx.viewBoundsGen += 1;
  sctx.lastWalkPitchDeg = NaN;
}

export async function closeProjectToHome(opts) {
  const o = opts || {};
  const wasOpen = readBool('hasModel', false) || parseStudioUrl().hasScene;
  sctx.hashLoadGen += 1;
  sctx.lastViewerConfig = null;
  sctx.activeExplicitConfig = null;
  sctx.activeExplicitTitle = false;
  sctx.activeExplicitSubtitle = false;
  sctx.activeSceneThreeLiveApplied = false;
  sctx.localOverrideSession = false;
  sctx.explicitLayersFromBridge = false;
  sctx.loadedDemoId = '';
  sctx.activeModelConfigUrl = '';
  sctx.userTouchedMood = false;
  sctx.localPatchUndoDepth = 0;
  sctx.activeBridgePendingPatches = [];
  sctx.sceneBookmarkNames = [];
  sctx.savedBookmarks = [];
  sctx.scriptCompileStartedAt = 0;
  sctx.activeLocalNavId = 0;
  sctx.activeNavKey = 'home';
  sctx.lastCameraTarget = '';
  sctx.sceneDefaultTarget = '';
  sctx.lastWalkPitchDeg = NaN;
  sctx.lastSceneBounds = null;
  sctx.viewBoundsGen += 1;
  sctx.frameAutoGen += 1;
  if (sctx.frameAutoAbort) {
    try { sctx.frameAutoAbort.abort(); } catch { /* ignore */ }
    sctx.frameAutoAbort = null;
  }
  sctx.frameUndoPose = null;
  sctx.photoCaptureGen += 1;
  sctx.photoRenderGen += 1;
  void releasePhotoBlobs(true);
  if (typeof sreg.cancelDirectMediaBuild === 'function') sreg.cancelDirectMediaBuild(true);

  await callHost('studio.host.prepareLoad', {mode: 'close'}).catch(() => {});
  clearSelection();
  clearDetectedPluginsOnClose();
  resetViewStateKeys();

  batch(() => {
    write('appReady', true);
    write('hasModel', false);
    write('isLoadingModel', false);
    write('directPendingImage', '');
    write('modelUrl', '');
    write('inlineCode', '');
    write('activeDemoId', '');
    write('urlBackedScript', false);
    write('title', 'Three-Live Studio');
    write('subtitle', '');
    write('entryFile', '');
    write('modelFile', '');
    write('modelBytesLabel', '0 B');
    write('compileMsLabel', '');
    write('createModalOpen', false);
    write('leaveConfirmOpen', false);
    write('scriptModalOpen', false);
    write('scriptModalError', '');
    write('scriptModalDiskChanged', false);
    write('meshCount', 0);
    write('triCount', 0);
    clearSceneXrState();
    write('drawerOpen', false);
    write('historyOpen', false);
    write('layersOpen', false);
    write('sunOpen', false);
    write('frameOpen', false);
    write('frameSaveOpen', false);
    write('frameAutoBusy', false);
    write('frameAutoStatus', '');
    write('frameAutoError', '');
    write('frameHasUndo', false);
    write('photoMode', false);
    write('photoOpen', false);
    write('viewMood', '');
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
    write('savedBookmarkCount', 0);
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
    applyLayerState([], [], '', '');
    clearSolarState();
  });

  updateBackendStatus();
  if (o.pushHistory && wasOpen) {
    updateStudioUrl({clearScene: true, push: true, navState: {studioNav: 'home'}});
  } else if (o.replaceHistory) {
    updateStudioUrl({clearScene: true, push: false, navState: {studioNav: 'home'}});
  } else {
    syncDocumentTitle();
  }
}

export function closeProject() {
  return captureLocalSnapshotBeforeClose().then(() => closeProjectToHome({pushHistory: true}));
}

export function reopenBridgeProject() {
  return refreshCurrentLocalNavSnapshot().then(() => {
    const url = readStr('bridgeUrl', sctx.defaultBridgeUrl);
    return connectBridge(url, false, false, {pushHistory: true});
  });
}
