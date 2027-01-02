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

import {buildHistoryState, resolveUndoTargetId} from '../../lib/viewer_state.mjs';
import {DEFAULT_TIME_OF_DAY} from './constants.ts';
import {batch, ctx, read, rt, showToast, write} from './state.ts';
import {
  applyCameraAttrs,
  applyLayerState,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearCameraAttrs,
  dismissViewportToast,
  viewportElement,
} from './viewport.ts';

export {buildHistoryState, resolveUndoTargetId};

export function syncLocalVersionsUi(activeId) {
  const mapped = ctx.localVersions.map((v) => ({
    id: v.id,
    label: v.label,
    parentId: v.parentId === undefined ? null : v.parentId,
    summary: v.summary,
    glbUrl: '',
    active: v.id === activeId,
  }));
  const historyState = buildHistoryState(mapped, activeId || '');
  batch(() => {
    write('versions', mapped);
    write('historyItems', historyState.historyItems);
    write('activeVersionId', activeId || '');
    write('activeVersionLabel', historyState.activeVersionLabel);
    write('historyOpen', false);
    write('canUndo', Boolean(resolveUndoTargetId(mapped)) || ctx.localPatchUndoDepth > 0);
  });
}

export function resetLocalVersions(kind, code, summary) {
  ctx.localNextVersionId = 1;
  ctx.localPatchUndoDepth = 0;
  const id = 'v' + ctx.localNextVersionId++;
  const baseCode = typeof code === 'string' ? code : null;
  ctx.activeLocalBaseCode = baseCode;
  ctx.activeLocalPatches = [];
  ctx.localVersions = [
    {
      id,
      label: id,
      parentId: null,
      summary: summary || 'Initial',
      kind,
      code: baseCode,
      baseCode,
      patches: [],
    },
  ];
  syncLocalVersionsUi(id);
}

export function pushLocalVersion(kind, code, summary, patchObj) {
  if (ctx.localVersions.length === 0) {
    resetLocalVersions(kind, code, summary);
    if (kind === 'patch' && patchObj) {
      const clean = {...patchObj};
      const id = 'v' + ctx.localNextVersionId++;
      const parent = ctx.localVersions[0];
      const rec = {
        id,
        label: id,
        parentId: parent.id,
        summary: String(summary || 'Edit').slice(0, 72),
        kind: 'patch',
        code: null,
        baseCode: parent.baseCode,
        patches: [clean],
      };
      ctx.localVersions.push(rec);
      ctx.activeLocalBaseCode = rec.baseCode;
      ctx.activeLocalPatches = [JSON.stringify(clean)];
      syncLocalVersionsUi(id);
      return rec;
    }
    return ctx.localVersions[0];
  }
  const activeId = String(read('activeVersionId', ''));
  const parent =
    ctx.localVersions.find((v) => v.id === activeId) || ctx.localVersions[ctx.localVersions.length - 1] || null;
  const id = 'v' + ctx.localNextVersionId++;
  let baseCode = null;
  let patches = [];
  if (kind === 'code') {
    baseCode = typeof code === 'string' ? code : null;
    patches = [];
  } else {
    baseCode = parent ? parent.baseCode : (ctx.activeDirectSource || null);
    patches = parent && Array.isArray(parent.patches) ? parent.patches.slice() : [];
    if (patchObj && typeof patchObj === 'object') {
      patches.push({...patchObj});
    }
  }
  const rec = {
    id,
    label: id,
    parentId: parent ? parent.id : null,
    summary: String(summary || 'Edit').slice(0, 72),
    kind,
    code: kind === 'code' ? baseCode : null,
    baseCode,
    patches,
  };
  ctx.localVersions.push(rec);
  ctx.activeLocalBaseCode = baseCode;
  ctx.activeLocalPatches = patches.map((p) => JSON.stringify(p));
  syncLocalVersionsUi(id);
  return rec;
}

export function captureSceneSnapshot() {
  const cloneArr = (v) => (Array.isArray(v) ? v.slice() : []);
  return {
    hasModel: Boolean(read('hasModel', false)),
    modelUrl: String(read('modelUrl', '')),
    inlineCode: String(read('inlineCode', '')),
    activeDirectSource: ctx.activeDirectSource,
    entryFile: String(read('entryFile', '')),
    modelFile: String(read('modelFile', '')),
    modelBytesLabel: String(read('modelBytesLabel', '0 B')),
    title: String(read('title', 'Three-Live Studio')),
    subtitle: String(read('subtitle', '')),
    activeDemoId: String(read('activeDemoId', '')),
    canShareLink: Boolean(read('canShareLink', false)),
    compileMsLabel: String(read('compileMsLabel', '')),
    loadedDemoId: ctx.loadedDemoId,
    loadedDemoSource: ctx.loadedDemoSource,
    activeModelConfigUrl: ctx.activeModelConfigUrl,
    localOverrideSession: ctx.localOverrideSession,
    activeExplicitConfig: ctx.activeExplicitConfig,
    activeExplicitTitle: ctx.activeExplicitTitle,
    activeExplicitSubtitle: ctx.activeExplicitSubtitle,
    blobUrls: ctx.activeSceneBlobUrls.slice(),
    localVersions: ctx.localVersions.map((v) => ({...v, patches: cloneArr(v.patches)})),
    localNextVersionId: ctx.localNextVersionId,
    localPatchUndoDepth: ctx.localPatchUndoDepth,
    activeLocalBaseCode: ctx.activeLocalBaseCode,
    activeLocalPatches: ctx.activeLocalPatches.slice(),
    queuedReplayPatches: ctx.queuedReplayPatches.slice(),
    activeBridgePendingPatches: ctx.activeBridgePendingPatches.slice(),
    lastViewerConfig: ctx.lastViewerConfig,
    lastCameraTarget: ctx.lastCameraTarget,
    sceneDefaultTarget: ctx.sceneDefaultTarget,
    lastWalkPitchDeg: ctx.lastWalkPitchDeg,
    sceneBookmarkNames: ctx.sceneBookmarkNames.slice(),
    savedBookmarks: ctx.savedBookmarks.slice(),
    versions: cloneArr(read('versions', [])),
    historyItems: cloneArr(read('historyItems', [])),
    activeVersionId: String(read('activeVersionId', '')),
    activeVersionLabel: String(read('activeVersionLabel', '')),
    canUndo: Boolean(read('canUndo', false)),
    files: cloneArr(read('files', [])),
    refFiles: cloneArr(read('refFiles', [])),
    sourceFiles: cloneArr(read('sourceFiles', [])),
    exportsList: cloneArr(read('exportsList', [])),
    extraExportsList: cloneArr(read('extraExportsList', [])),
    primaryGlbExportUrl: String(read('primaryGlbExportUrl', '')),
    primaryGlbSizeLabel: String(read('primaryGlbSizeLabel', '')),
    hasChecks: Boolean(read('hasChecks', false)),
    checksSummary: String(read('checksSummary', '')),
    checksItems: cloneArr(read('checksItems', [])),
    hasSolar: Boolean(read('hasSolar', false)),
    solarLatitude: read('solarLatitude', '') === '' ? '' : String(read('solarLatitude', '')),
    solarLongitude: read('solarLongitude', '') === '' ? '' : String(read('solarLongitude', '')),
    northYaw: read('northYaw', '') === '' ? '' : String(read('northYaw', '')),
    solarDate: String(read('solarDate', '') || ''),
    solarTz: Number(read('solarTz', 0)) || 0,
    timeOfDay: Number(read('timeOfDay', DEFAULT_TIME_OF_DAY)),
    timeOfDayExpr: String(read('timeOfDayExpr', '') || ''),
    timeOfDayLabel: String(read('timeOfDayLabel', '12:00') || '12:00'),
    sunriseHour: Number(read('sunriseHour', 6.0)),
    sunsetHour: Number(read('sunsetHour', 20.0)),
    sunriseLabel: String(read('sunriseLabel', '06:00') || '06:00'),
    sunsetLabel: String(read('sunsetLabel', '20:00') || '20:00'),
    viewMood: String(read('viewMood', '') || ''),
    viewEnvironmentImage: String(read('viewEnvironmentImage', '') || ''),
    viewBloomThreshold: String(read('viewBloomThreshold', '') ?? ''),
    viewBloomRadius: String(read('viewBloomRadius', '') ?? ''),
    viewDaylightLamps: String(read('viewDaylightLamps', '') ?? ''),
    viewShadowMaps: String(read('viewShadowMaps', '') ?? ''),
    viewShadowMapSize: String(read('viewShadowMapSize', '') ?? ''),
    viewMaxActiveLocalLights: String(read('viewMaxActiveLocalLights', '') ?? ''),
    viewMaxLocalShadowLights: String(read('viewMaxLocalShadowLights', '') ?? ''),
    hasWalkable: Boolean(read('hasWalkable', false)),
    hasBookmarks: Boolean(read('hasBookmarks', false)),
    bookmarkNames: cloneArr(read('bookmarkNames', [])),
    savedBookmarkCount: Number(read('savedBookmarkCount', 0)) || 0,
    explicitLayersFromBridge: ctx.explicitLayersFromBridge,
    layerNames: cloneArr(read('layerNames', [])),
    hiddenLayerList: cloneArr(read('hiddenLayerList', [])),
    soloLayer: String(read('soloLayer', '')),
    layerFilter: String(read('layerFilter', '')),
    defaultCameraOrbit: String(read('defaultCameraOrbit', '')),
    defaultCameraTarget: String(read('defaultCameraTarget', '')),
    defaultMinFieldOfView: String(read('defaultMinFieldOfView', '')),
    defaultMaxFieldOfView: String(read('defaultMaxFieldOfView', '')),
    defaultFieldOfView: String(read('defaultFieldOfView', '')),
    pinnedCameraOrbit: String(read('pinnedCameraOrbit', '')),
    pinnedCameraTarget: String(read('pinnedCameraTarget', '')),
    minFieldOfView: String(read('minFieldOfView', '')),
    maxFieldOfView: String(read('maxFieldOfView', '')),
    fieldOfView: String(read('fieldOfView', '')),
    minCameraOrbit: String(read('minCameraOrbit', '')),
    maxCameraOrbit: String(read('maxCameraOrbit', '')),
    navigation: String(read('navigation', 'orbit')),
    activeBookmark: String(read('activeBookmark', '')),
    viewerBookmarkName: String(read('viewerBookmarkName', '')),
    cameraLensShift: Number(read('cameraLensShift', 0)) || 0,
    hiddenMeshList: cloneArr(read('hiddenMeshList', [])),
    hiddenMeshesStr: String(read('hiddenMeshesStr', '')),
    meshCount: Number(read('meshCount', 0)) || 0,
    triCount: Number(read('triCount', 0)) || 0,
  };
}

export function restoreSceneSnapshot(snap, opts) {
  if (!snap) return;
  const o = opts || {};
  const curHasModel = Boolean(read('hasModel', false));
  const curModelUrl = String(read('modelUrl', ''));
  const curInlineCode = String(read('inlineCode', ''));
  const snapModelUrl = String(snap.modelUrl || '');
  const snapInlineCode = String(snap.inlineCode || '');
  const snapHasDirectReplay = Boolean(
    !snapModelUrl && snap.activeDirectSource && snap.activeDirectSource !== snapInlineCode,
  );
  const willReload =
    Boolean(snap.hasModel) &&
    (!curHasModel || curModelUrl !== snapModelUrl || curInlineCode !== snapInlineCode || snapHasDirectReplay);
  const keepSet = rt.collectPinnedNavBlobUrls();
  for (const u of Array.isArray(snap.blobUrls) ? snap.blobUrls : []) {
    if (u) keepSet.add(u);
  }
  for (const u of ctx.activeSceneBlobUrls) {
    if (!keepSet.has(u)) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // Ignore.
      }
    }
  }
  ctx.activeSceneBlobUrls = Array.isArray(snap.blobUrls) ? snap.blobUrls.slice() : [];
  ctx.activeDirectSource = snap.activeDirectSource;
  ctx.loadedDemoId = snap.loadedDemoId;
  ctx.loadedDemoSource = snap.loadedDemoSource;
  ctx.activeModelConfigUrl = String(snap.activeModelConfigUrl || '');
  ctx.localOverrideSession = snap.localOverrideSession;
  ctx.localVersions = Array.isArray(snap.localVersions)
    ? snap.localVersions.map((v) => ({...v, patches: Array.isArray(v.patches) ? v.patches.slice() : []}))
    : [];
  ctx.localNextVersionId = snap.localNextVersionId || 1;
  ctx.localPatchUndoDepth = snap.localPatchUndoDepth || 0;
  ctx.activeLocalBaseCode = snap.activeLocalBaseCode ?? null;
  ctx.activeLocalPatches = Array.isArray(snap.activeLocalPatches) ? snap.activeLocalPatches.slice() : [];
  const savedQueued = Array.isArray(snap.queuedReplayPatches) ? snap.queuedReplayPatches.slice() : [];
  if (savedQueued.length > 0) {
    ctx.queuedReplayPatches = savedQueued;
  } else if (willReload && ctx.activeLocalPatches.length > 0) {
    const replayFromLocal = [];
    for (const raw of ctx.activeLocalPatches) {
      if (raw && typeof raw === 'object') {
        replayFromLocal.push({...raw});
      } else if (typeof raw === 'string' && raw.trim()) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') replayFromLocal.push(parsed);
        } catch {
          // Ignore malformed patch JSON.
        }
      }
    }
    ctx.queuedReplayPatches = replayFromLocal;
    if (replayFromLocal.length > 0) ctx.localPatchUndoDepth = 0;
  } else {
    ctx.queuedReplayPatches = [];
  }
  ctx.activeBridgePendingPatches = Array.isArray(snap.activeBridgePendingPatches)
    ? snap.activeBridgePendingPatches.slice()
    : [];
  ctx.lastViewerConfig = snap.lastViewerConfig || null;
  ctx.activeExplicitConfig = snap.activeExplicitConfig || null;
  ctx.activeExplicitTitle = Boolean(snap.activeExplicitTitle);
  ctx.activeExplicitSubtitle = Boolean(snap.activeExplicitSubtitle);
  ctx.activeSceneThreeLiveApplied = true;
  ctx.userTouchedMood = false;
  write('viewMood', String(snap.viewMood || ''));
  write('viewEnvironmentImage', String(snap.viewEnvironmentImage || ''));
  ctx.lastCameraTarget = snap.lastCameraTarget || '';
  ctx.sceneDefaultTarget = snap.sceneDefaultTarget || '';
  ctx.lastWalkPitchDeg = snap.lastWalkPitchDeg;
  ctx.sceneBookmarkNames = Array.isArray(snap.sceneBookmarkNames) ? snap.sceneBookmarkNames.slice() : [];
  ctx.savedBookmarks = Array.isArray(snap.savedBookmarks) ? snap.savedBookmarks.slice() : [];
  applyViewerAttrs(ctx.lastViewerConfig, null, false, {preserveSolar: true});
  const tl = viewportElement();
  if (tl) {
    if (!snap.modelUrl && tl.hasAttribute('src')) tl.removeAttribute('src');
    if (!snap.inlineCode && tl.hasAttribute('code')) tl.removeAttribute('code');
  }
  batch(() => {
    write('hasModel', snap.hasModel);
    write('modelUrl', snap.modelUrl);
    write('inlineCode', snap.inlineCode);
    write('entryFile', snap.entryFile);
    write('modelFile', snap.modelFile);
    write('modelBytesLabel', snap.modelBytesLabel);
    write('title', snap.title);
    write('subtitle', snap.subtitle);
    write('activeDemoId', snap.activeDemoId);
    write('canShareLink', snap.canShareLink);
    write('compileMsLabel', snap.compileMsLabel);
    write('versions', snap.versions || []);
    write('historyItems', snap.historyItems || []);
    write('activeVersionId', snap.activeVersionId || '');
    write('activeVersionLabel', snap.activeVersionLabel || '');
    write('canUndo', Boolean(snap.canUndo));
    write('files', snap.files || []);
    write('refFiles', snap.refFiles || []);
    write('sourceFiles', snap.sourceFiles || []);
    write('exportsList', snap.exportsList || []);
    write('extraExportsList', snap.extraExportsList || []);
    write('primaryGlbExportUrl', snap.primaryGlbExportUrl || '');
    write('primaryGlbSizeLabel', snap.primaryGlbSizeLabel || '');
    write('hasChecks', Boolean(snap.hasChecks));
    write('checksSummary', snap.checksSummary || '');
    write('checksItems', snap.checksItems || []);
    write('solarLatitude', snap.solarLatitude !== undefined && snap.solarLatitude !== null ? String(snap.solarLatitude) : '');
    write('solarLongitude', snap.solarLongitude !== undefined && snap.solarLongitude !== null ? String(snap.solarLongitude) : '');
    write('northYaw', snap.northYaw !== undefined && snap.northYaw !== null ? String(snap.northYaw) : '');
    if (snap.solarDate !== undefined) write('solarDate', String(snap.solarDate || ''));
    if (snap.solarTz !== undefined) write('solarTz', Number(snap.solarTz) || 0);
    if (snap.timeOfDay !== undefined && Number.isFinite(Number(snap.timeOfDay))) write('timeOfDay', Number(snap.timeOfDay));
    write('timeOfDayExpr', snap.timeOfDayExpr !== undefined ? String(snap.timeOfDayExpr || '') : (snap.hasSolar ? String(snap.timeOfDay ?? DEFAULT_TIME_OF_DAY) : ''));
    if (snap.timeOfDayLabel !== undefined) write('timeOfDayLabel', String(snap.timeOfDayLabel || '12:00'));
    if (snap.sunriseHour !== undefined && Number.isFinite(Number(snap.sunriseHour))) write('sunriseHour', Number(snap.sunriseHour));
    if (snap.sunsetHour !== undefined && Number.isFinite(Number(snap.sunsetHour))) write('sunsetHour', Number(snap.sunsetHour));
    if (snap.sunriseLabel !== undefined) write('sunriseLabel', String(snap.sunriseLabel || '06:00'));
    if (snap.sunsetLabel !== undefined) write('sunsetLabel', String(snap.sunsetLabel || '20:00'));
    write('hasSolar', Boolean(snap.hasSolar));
    if (snap.viewMood !== undefined) write('viewMood', String(snap.viewMood || ''));
    if (snap.viewBloomThreshold !== undefined) write('viewBloomThreshold', String(snap.viewBloomThreshold ?? ''));
    if (snap.viewBloomRadius !== undefined) write('viewBloomRadius', String(snap.viewBloomRadius ?? ''));
    if (snap.viewDaylightLamps !== undefined) write('viewDaylightLamps', String(snap.viewDaylightLamps ?? ''));
    if (snap.viewShadowMaps !== undefined) write('viewShadowMaps', String(snap.viewShadowMaps ?? ''));
    if (snap.viewShadowMapSize !== undefined) write('viewShadowMapSize', String(snap.viewShadowMapSize ?? ''));
    if (snap.viewMaxActiveLocalLights !== undefined) {
      write('viewMaxActiveLocalLights', String(snap.viewMaxActiveLocalLights ?? ''));
    }
    if (snap.viewMaxLocalShadowLights !== undefined) {
      write('viewMaxLocalShadowLights', String(snap.viewMaxLocalShadowLights ?? ''));
    }
    write('hasWalkable', Boolean(snap.hasWalkable));
    write('hasBookmarks', Boolean(snap.hasBookmarks));
    write('bookmarkNames', snap.bookmarkNames || []);
    write('savedBookmarkCount', snap.savedBookmarkCount || 0);
    ctx.explicitLayersFromBridge = Boolean(snap.explicitLayersFromBridge);
    applyLayerState(snap.layerNames || [], snap.hiddenLayerList || [], snap.soloLayer || '', snap.layerFilter || '');
    write('defaultCameraOrbit', snap.defaultCameraOrbit || '');
    write('defaultCameraTarget', snap.defaultCameraTarget || '');
    write('defaultMinFieldOfView', snap.defaultMinFieldOfView || '');
    write('defaultMaxFieldOfView', snap.defaultMaxFieldOfView || '');
    write('defaultFieldOfView', snap.defaultFieldOfView || '');
    write('pinnedCameraOrbit', snap.pinnedCameraOrbit || '');
    write('pinnedCameraTarget', snap.pinnedCameraTarget || '');
    write('minFieldOfView', snap.minFieldOfView || '');
    write('maxFieldOfView', snap.maxFieldOfView || '');
    write('fieldOfView', snap.fieldOfView || '');
    write('minCameraOrbit', snap.minCameraOrbit || '');
    write('maxCameraOrbit', snap.maxCameraOrbit || '');
    write('navigation', snap.navigation || 'orbit');
    write('activeBookmark', snap.activeBookmark || '');
    write('viewerBookmarkName', snap.viewerBookmarkName || '');
    write('cameraLensShift', snap.cameraLensShift || 0);
    write('hiddenMeshList', snap.hiddenMeshList || []);
    write('hiddenMeshesStr', snap.hiddenMeshesStr || '');
    write('meshCount', snap.meshCount || 0);
    write('triCount', snap.triCount || 0);
    write('isLoadingModel', false);
    if (o.fromHistory) {
      write('createModalOpen', false);
      write('scriptModalOpen', false);
      write('drawerOpen', false);
      write('historyOpen', false);
      write('layersOpen', false);
      write('sunOpen', false);
      write('frameOpen', false);
      write('frameSaveOpen', false);
      write('photoMode', false);
      write('photoOpen', false);
    }
  });
  if (o.fromHistory) {
    const camOrbit = snap.pinnedCameraOrbit || snap.defaultCameraOrbit || '';
    const camTarget = snap.pinnedCameraTarget || snap.defaultCameraTarget || '';
    const camFov = snap.fieldOfView || snap.defaultFieldOfView || '';
    if (camOrbit || camTarget || camFov) {
      applyCameraAttrs({orbit: camOrbit, target: camTarget, fieldOfView: camFov}, tl);
    } else {
      clearCameraAttrs();
    }
  }
  rt.emitHostEvent({type: 'updateBackend'});
  rt.syncDocumentTitle();
  if (tl && !snap.hasModel && typeof tl.clearScene === 'function') {
    try { tl.clearScene(); } catch { /* ignore */ }
  }
  if (tl && !snap.modelUrl && snap.activeDirectSource && snap.activeDirectSource !== snap.inlineCode) {
    if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
    if (typeof tl.executeScript === 'function') {
      Promise.resolve(tl.executeScript(snap.activeDirectSource)).catch(() => {});
    }
  }
}

export function clearPendingCompile() {
  ctx.pendingCompile = null;
  if (ctx.pendingCompileTimer) {
    clearTimeout(ctx.pendingCompileTimer);
    ctx.pendingCompileTimer = null;
  }
}

export function beginPendingCompile(kind, prev, name, pushHistory, nextCode, pendingUrlUpdate) {
  clearPendingCompile();
  ctx.pendingCompile = {
    kind,
    prev,
    name,
    pushHistory: Boolean(pushHistory),
    nextCode: nextCode || '',
    pendingUrlUpdate: pendingUrlUpdate || null,
    prevBlobUrls: ctx.activeSceneBlobUrls.slice(),
  };
  ctx.pendingCompileTimer = setTimeout(() => {
    if (!ctx.pendingCompile) return;
    handleSceneCompileError('Timed out while loading ' + (name || 'scene'));
  }, 20000);
}

export function completePendingCompile(elapsedLabel) {
  const pc = ctx.pendingCompile;
  if (!pc) return null;
  clearPendingCompile();
  cancelSafetyReveal();
  dismissViewportToast();
  if (pc.kind !== 'script' && Array.isArray(pc.prevBlobUrls) && pc.prevBlobUrls.length > 0) {
    const curModelUrl = String(read('modelUrl', ''));
    const pinned = rt.collectPinnedNavBlobUrls();
    const revoked = new Set();
    for (const u of pc.prevBlobUrls) {
      if (!u || u === curModelUrl || pinned.has(u)) continue;
      revoked.add(u);
      try {
        URL.revokeObjectURL(u);
      } catch {
        // Ignore.
      }
    }
    if (revoked.size > 0) {
      ctx.activeSceneBlobUrls = ctx.activeSceneBlobUrls.filter((u) => !revoked.has(u));
    }
  }
  const pendingUrlUpdate = pc.pendingUrlUpdate || null;
  if (pc.kind === 'paste' || pc.kind === 'url') {
    batch(() => {
      write('createPasteBusy', false);
      write('createUrlBusy', false);
      write('createError', '');
      write('createModalOpen', false);
      write('isLoadingModel', false);
    });
    showToast(
      pc.kind === 'paste'
        ? 'Compiled ' + pc.name + (elapsedLabel ? ' in ' + elapsedLabel : '')
        : 'Opened ' + pc.name,
    );
  } else if (pc.kind === 'script') {
    if (pc.pushHistory && pc.nextCode) {
      pushLocalVersion('code', pc.nextCode, 'Edited ' + (pc.name.split('/').pop() || pc.name));
    }
    batch(() => {
      write('scriptModalOriginal', pc.nextCode || String(read('scriptModalCode', '')));
      write('scriptModalDiskChanged', false);
      write('scriptModalBusy', false);
      write('scriptModalError', '');
      write('scriptModalOpen', false);
      write('isLoadingModel', false);
    });
    showToast('Recompiled ' + (pc.name.split('/').pop() || pc.name) + (elapsedLabel ? ' in ' + elapsedLabel : ''));
  }
  return {pendingUrlUpdate};
}

export function handleSceneCompileError(message) {
  const msg = String(message || 'Scene error').trim();
  cancelSafetyReveal();
  ctx.scriptCompileStartedAt = 0;
  const pc = ctx.pendingCompile;
  if (pc) {
    clearPendingCompile();
    restoreSceneSnapshot(pc.prev);
    dismissViewportToast();
    if (pc.kind === 'paste' || pc.kind === 'url') {
      batch(() => {
        write('createPasteBusy', false);
        write('createUrlBusy', false);
        write('createError', msg);
        write('createModalOpen', true);
      });
    } else if (pc.kind === 'script') {
      batch(() => {
        write('scriptModalBusy', false);
        write('scriptModalError', msg);
        write('scriptModalOpen', true);
      });
    }
    return;
  }
  write('isLoadingModel', false);
  if (read('scriptModalOpen', false)) {
    write('scriptModalError', msg);
  } else if (read('createModalOpen', false)) {
    write('createError', msg);
  } else if (!ctx.suppressDirectMediaCompileToast) {
    showToast('Scene error: ' + msg);
  }
}

export function buildRestoreReply() {
  return {
    restored: true,
    lastViewerConfig: ctx.lastViewerConfig,
    activeExplicitConfig: ctx.activeExplicitConfig,
    activeExplicitTitle: ctx.activeExplicitTitle,
    activeExplicitSubtitle: ctx.activeExplicitSubtitle,
    explicitLayersFromBridge: ctx.explicitLayersFromBridge,
    localOverrideSession: ctx.localOverrideSession,
    loadedDemoId: ctx.loadedDemoId,
    activeModelConfigUrl: ctx.activeModelConfigUrl,
    localPatchUndoDepth: ctx.localPatchUndoDepth,
    sceneBookmarkNames: ctx.sceneBookmarkNames.slice(),
    savedBookmarks: ctx.savedBookmarks.slice(),
  };
}

export function getLocalRestorePlan(versionId) {
  const id = String(versionId || '');
  const rec = id ? ctx.localVersions.find((v) => v.id === id) : null;
  if (!rec) {
    return {
      found: false,
      undoDepth: ctx.localPatchUndoDepth,
      activeBridgePendingPatches: ctx.activeBridgePendingPatches.slice(),
    };
  }
  const targetPatches = Array.isArray(rec.patches) ? rec.patches.slice() : [];
  return {
    found: true,
    undoDepth: ctx.localPatchUndoDepth,
    sameBase: rec.baseCode === ctx.activeLocalBaseCode,
    targetPatches,
    targetPatchKeys: targetPatches.map((p) => JSON.stringify(p)),
    prevPatchKeys: ctx.activeLocalPatches.slice(),
    hasBaseCode: typeof rec.baseCode === 'string',
  };
}

export async function applyLocalRestore(versionId, reloadBase, captureLiveCameraFn) {
  const rec = ctx.localVersions.find((v) => v.id === String(versionId || ''));
  if (!rec) return {ok: false, undoDepth: ctx.localPatchUndoDepth};
  const targetPatches = Array.isArray(rec.patches) ? rec.patches : [];
  let replayPatches = [];
  if (reloadBase && typeof rec.baseCode === 'string') {
    cancelSafetyReveal();
    const cam = typeof captureLiveCameraFn === 'function' ? captureLiveCameraFn() : {orbit: '', target: ''};
    ctx.activeDirectSource = rec.baseCode;
    const tl = typeof document !== 'undefined' ? document.querySelector('three-live') : null;
    if (tl && typeof tl.executeScript === 'function') {
      if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
      await tl.executeScript(rec.baseCode);
      ctx.localPatchUndoDepth = 0;
      replayPatches = targetPatches.slice();
    } else {
      ctx.localPatchUndoDepth = 0;
      ctx.queuedReplayPatches = targetPatches.slice();
      write('inlineCode', rec.baseCode);
    }
    batch(() => {
      if (cam.orbit) write('pinnedCameraOrbit', cam.orbit);
      if (cam.target) write('pinnedCameraTarget', cam.target);
    });
  }
  ctx.activeLocalBaseCode = rec.baseCode;
  ctx.activeLocalPatches = targetPatches.map((p) => JSON.stringify(p));
  syncLocalVersionsUi(rec.id);
  return {ok: true, undoDepth: ctx.localPatchUndoDepth, replayPatches};
}
