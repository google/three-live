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
 * Thin Web host primitives (`studio.host.*`) paired with the shared `src/lib/`
 * controllers (`S4a`), plus the temporary `S4a->S5` host-to-script FIFO event
 * queue for remaining host-side callers.
 */

import {utf8ByteLength} from '../../lib/url_utils.mjs';
import {attachWebDomListeners} from './boot.ts';
import {
  applyCameraRelayPayload,
  captureLiveCamera,
  emitCameraAction,
  exitWalkthroughIfEnteringOrbit,
  handleBridgeCaptureRequest,
  loadLocalSavedBookmarks,
  syncWebLensShiftAttr,
} from './camera.ts';
import {MAX_LINK_SCRIPT_BYTES} from './constants.ts';
import {syncCreateMediaCapability} from './create.ts';
import {
  applyLocalRestore,
  beginPendingCompile,
  buildRestoreReply,
  captureSceneSnapshot,
  clearPendingCompile,
  completePendingCompile,
  getLocalRestorePlan,
  handleSceneCompileError,
  restoreSceneSnapshot,
} from './history.ts';
import {cancelDirectMediaBuild, dispatchSceneEdit} from './llm_client.ts';
import {syncPhotoStageLayout, updateBackendStatus} from './photo.ts';
import {openLocalScript} from './project.ts';
import {openStandaloneGlb} from './project_open.ts';
import {applyRoomPreview} from './room_preview.ts';
import {arPreflightWeb, exportModelWeb} from './scene_handlers.ts';
import {readSceneThreeLiveFromViewport} from './sidecar.ts';
import {
  batch,
  ctx,
  isBridgeProjectActive,
  isHostedCrossOrigin,
  loadPref,
  normalizePhotoProvider,
  read,
  savePref,
  write,
} from './state.ts';
import {
  decodeLegacyB64Payload,
  revokeCreateMediaBlobUrls,
  revokeSceneBlobUrls,
} from './utils.ts';
import {
  applyCameraAttrs,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearCameraAttrs,
  formatBoundsReadout,
  isViewportLoaded,
  resetViewState,
  viewportElement,
} from './viewport.ts';

const ALLOWED_NON_SECRET_PREFS = new Set([
  'bridgeUrl',
  'backendMode',
  'bridgeSetupRunner',
  'editSpeedMode',
  'directProvider',
  'directEndpoint',
  'directModel',
  'directImageModel',
  'photoProvider',
  'photoImageModel',
]);

const MAX_EVENT_BATCH_BYTES = 180_000;
const MAX_SINGLE_EVENT_BYTES = 240_000;
const MAX_PENDING_HOST_EVENTS = 256;

export const navSnapshots = new Map();

function popEventBatch() {
  const out = [];
  let bytes = 24;
  while (ctx.pendingHostEvents.length > 0) {
    const next = ctx.pendingHostEvents[0];
    let size = 64;
    try {
      size = utf8ByteLength(JSON.stringify(next)) + 2;
    } catch {
      ctx.pendingHostEvents.shift();
      continue;
    }
    if (size > MAX_SINGLE_EVENT_BYTES) {
      ctx.pendingHostEvents.shift();
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[studio] Dropped oversized host event:', next && next.type, size);
      }
      continue;
    }
    if (out.length > 0 && bytes + size > MAX_EVENT_BATCH_BYTES) break;
    ctx.pendingHostEvents.shift();
    out.push(next);
    bytes += size;
  }
  return {events: out, more: ctx.pendingHostEvents.length > 0};
}

export function emitHostEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'syncBridgeContext') {
    const last = ctx.pendingHostEvents[ctx.pendingHostEvents.length - 1];
    if (last && last.type === 'syncBridgeContext') return;
  }
  while (ctx.pendingHostEvents.length >= MAX_PENDING_HOST_EVENTS) {
    ctx.pendingHostEvents.shift();
  }
  ctx.pendingHostEvents.push(ev);
  if (ctx.hostEventWaiter) {
    const batchOut = popEventBatch();
    if (batchOut.events.length > 0) {
      const resolve = ctx.hostEventWaiter;
      ctx.hostEventWaiter = null;
      resolve(batchOut);
    }
  }
}

export function collectPinnedNavBlobUrls() {
  const pinned = new Set();
  for (const snap of navSnapshots.values()) {
    const urls = snap && Array.isArray(snap.blobUrls) ? snap.blobUrls : [];
    for (const u of urls) {
      if (u) pinned.add(u);
    }
  }
  return pinned;
}

export function refreshCurrentLocalNavSnapshotSync() {
  if (ctx.activeLocalNavId > 0 && navSnapshots.has(ctx.activeLocalNavId) && read('hasModel', false)) {
    navSnapshots.set(ctx.activeLocalNavId, captureSceneSnapshot());
  }
}

export function captureAndEmitLocalNav() {
  const navId = ctx.navNextId++;
  navSnapshots.set(navId, captureSceneSnapshot());
  ctx.activeLocalNavId = navId;
  emitHostEvent({type: 'navPushLocal', navId});
  return navId;
}

export function syncDocumentTitleDom(titleOverride) {
  if (typeof document === 'undefined') return;
  try {
    if (typeof titleOverride === 'string' && titleOverride) {
      document.title = titleOverride;
      return;
    }
    const hasModel = Boolean(read('hasModel', false));
    const rawTitle = String(read('title', '') || '').trim();
    document.title =
      hasModel && rawTitle && rawTitle !== 'Three-Live Studio'
        ? rawTitle + ' — Three-Live Studio'
        : 'Three-Live Studio';
  } catch {
    // Ignore read-only document stubs.
  }
}

export const hostPrimitiveHandlers = {
  'studio.host.init': {
    run: () => {
      const crossOriginHost = isHostedCrossOrigin();
      const loc = typeof window !== 'undefined' && window.location ? window.location : null;
      const origin = loc && loc.origin ? String(loc.origin) : '';
      const href = loc && loc.href ? String(loc.href) : '';
      const baseHref =
        typeof document !== 'undefined' && document && document.baseURI ? String(document.baseURI) : href;
      if (ctx.initialized) {
        return {
          alreadyInitialized: true,
          platform: 'web',
          origin,
          href,
          baseHref,
          isHostedCrossOrigin: crossOriginHost,
          defaultBridgeUrl: '',
        };
      }
      ctx.initialized = true;
      const savedUrl = loadPref('bridgeUrl', '');
      const savedMode = loadPref('backendMode', 'bridge');
      const savedSetupRunner = loadPref('bridgeSetupRunner', 'antigravity');
      const savedSpeed = loadPref('editSpeedMode', 'auto');
      const ua = typeof navigator !== 'undefined' && navigator ? String(navigator.userAgent || '') : '';
      const isMobileUa = /Android|iPhone|iPad|iPod/i.test(ua);
      const isHeadsetUa = /OculusBrowser|Quest|Pico|VisionOS|Android XR/i.test(ua);

      const savedDirectProvider = loadPref('directProvider', 'gemini');
      const savedDirectEndpoint = loadPref('directEndpoint', '');
      const savedDirectModel = loadPref('directModel', 'gemini-2.5-flash');
      const savedDirectImageModel = loadPref('directImageModel', '');
      const savedPhotoProvider = normalizePhotoProvider(loadPref('photoProvider', ''));
      const savedPhotoImageModel = loadPref('photoImageModel', '');

      batch(() => {
        write('directProvider', savedDirectProvider);
        write('directEndpoint', savedDirectEndpoint);
        write('directModel', savedDirectModel);
        write('directImageModel', savedDirectImageModel);
        write('directApiKey', '');
        write('photoProvider', savedPhotoProvider);
        write('photoImageModel', savedPhotoImageModel);
        write('photoApiKey', '');
      });
      syncPhotoStageLayout(0, 0);
      attachWebDomListeners(isMobileUa, isHeadsetUa);

      return {
        alreadyInitialized: false,
        platform: 'web',
        origin,
        href,
        baseHref,
        isHostedCrossOrigin: crossOriginHost,
        defaultBridgeUrl: '',
        prefs: {
          bridgeUrl: savedUrl,
          backendMode: savedMode,
          bridgeSetupRunner: savedSetupRunner,
          editSpeedMode: savedSpeed,
          directProvider: savedDirectProvider,
          directEndpoint: savedDirectEndpoint,
          directModel: savedDirectModel,
          directImageModel: savedDirectImageModel,
          photoProvider: savedPhotoProvider,
          photoImageModel: savedPhotoImageModel,
        },
        arAvailable: isMobileUa,
        xrDevice: isHeadsetUa ? 'headset' : isMobileUa ? 'phone' : 'desktop',
        arPill: true,
        arIsStill: /iPhone|iPad|iPod/i.test(ua),
        photoCanNativeShare: false,
        bundledDemos: [],
      };
    },
  },

  'studio.host.drainEvents': {
    run: ({args}) => {
      const a = args || {};
      if (a.cancel) {
        if (ctx.hostEventWaiter) {
          const resolve = ctx.hostEventWaiter;
          ctx.hostEventWaiter = null;
          resolve({events: [], more: false, closed: true});
        }
        return {events: [], more: false, closed: true};
      }
      if (ctx.pendingHostEvents.length > 0 || !a.wait) {
        const batchOut = popEventBatch();
        if (batchOut.events.length > 0 || !a.wait) {
          return batchOut;
        }
      }
      return new Promise((resolve) => {
        if (ctx.hostEventWaiter) {
          ctx.hostEventWaiter({events: [], more: false, closed: true});
        }
        ctx.hostEventWaiter = resolve;
      });
    },
  },

  'studio.host.savePref': {
    run: ({args}) => {
      const key = String((args && args.key) || '');
      const allowed = ALLOWED_NON_SECRET_PREFS.has(key) || (key.startsWith('bookmarks.') && key.length <= 128);
      if (!allowed) return;
      savePref(key, args && args.value !== undefined ? String(args.value) : '');
    },
  },

  'studio.host.setBridgeMeta': {
    run: ({args}) => {
      const a = args || {};
      ctx.bridgeCapabilities = new Set(
        Array.isArray(a.capabilities) ? a.capabilities.map((c) => String(c || '').trim()).filter(Boolean) : [],
      );
      ctx.bridgePhotorealLabel = String(a.photorealLabel || '');
      ctx.bridgeCyclesLabel = String(a.cyclesLabel || '');
      syncCreateMediaCapability();
    },
  },

  'studio.host.getBridgeContextMeta': {
    run: () => {
      const cam = captureLiveCamera();
      return {
        orbit: cam.orbit || '',
        target: cam.target || '',
        isRestoringVersion: Boolean(ctx.isRestoringVersion),
        hasPendingCompile: Boolean(ctx.pendingCompile),
      };
    },
  },

  'studio.host.handleBridgeEvent': {
    run: ({args}) => {
      const a = args || {};
      if (a.type === 'camera' && a.camera && typeof a.camera === 'object') {
        applyCameraRelayPayload(a.camera);
      } else if (a.type === 'capture_request' && typeof a.requestId === 'string' && a.requestId) {
        void handleBridgeCaptureRequest(String(a.base || ''), a.requestId, Number(a.maxDimension) || 768);
      } else if (a.type === 'bookmarks') {
        if (Array.isArray(a.sceneBookmarkNames)) ctx.sceneBookmarkNames = a.sceneBookmarkNames.slice();
        if (Array.isArray(a.savedBookmarks)) ctx.savedBookmarks = a.savedBookmarks.slice();
      } else if (a.type === 'update_backend') {
        updateBackendStatus();
      } else if (a.type === 'sync_lens_shift') {
        syncWebLensShiftAttr(viewportElement(), a.shift);
      } else if (a.type === 'bookmark_camera') {
        const tl = viewportElement();
        if (a.embedded) {
          ctx.lastWalkPitchDeg = NaN;
          if (tl) tl.removeAttribute('camera-lens-shift');
        } else {
          if (tl) {
            tl.removeAttribute('data-bookmark-name');
            exitWalkthroughIfEnteringOrbit(tl, String(a.nav || 'orbit'));
            if (a.fovDeg) tl.setAttribute('max-field-of-view', '100deg');
            syncWebLensShiftAttr(tl, a.lensShift);
          }
          if (a.target) ctx.lastCameraTarget = String(a.target);
          ctx.lastWalkPitchDeg =
            typeof a.pitchDeg === 'number' && Number.isFinite(a.pitchDeg) ? a.pitchDeg : NaN;
          if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        }
      } else if (a.type === 'open_create') {
        ctx.sampleAduReqGen += 1;
        revokeCreateMediaBlobUrls();
        ctx.createOpenEntries = [];
        ctx.createMediaEntries = [];
        syncCreateMediaCapability();
      } else if (a.type === 'clear_create_media') {
        ctx.sampleAduReqGen += 1;
        revokeCreateMediaBlobUrls();
        ctx.createMediaEntries = [];
      } else if (a.type === 'sync_create_cap') {
        syncCreateMediaCapability();
      }
    },
  },

  'studio.host.dispatchSceneEdit': {
    run: async ({args}) => {
      const patch = args && args.patch && typeof args.patch === 'object' ? args.patch : null;
      if (!patch) return {applied: false, error: 'Missing patch'};
      const r = await dispatchSceneEdit(patch);
      return {
        applied: Boolean(r && r.applied),
        error: r && r.error ? String(r.error) : '',
        undoDepth: r && typeof r.undoDepth === 'number' ? r.undoDepth : ctx.localPatchUndoDepth,
      };
    },
  },

  'studio.host.consumePointerMods': {
    run: () => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      ctx.lastMeshClickAt = now;
      const isMulti =
        (ctx.lastPointerMods.shift || ctx.lastPointerMods.ctrl || ctx.lastPointerMods.meta) &&
        now - ctx.lastPointerMods.at < 500;
      return {isMulti: Boolean(isMulti)};
    },
  },

  'studio.host.applySelectionDom': {
    run: ({args}) => {
      const encoded = String((args && args.encoded) || '');
      const tl = typeof document !== 'undefined' ? document.querySelector('three-live') : null;
      if (!tl) return;
      if (!encoded) {
        tl.removeAttribute('selected-meshes');
        if (typeof tl.setSelectedMeshes === 'function') {
          try { tl.setSelectedMeshes([]); } catch { /* ignore */ }
        }
      } else if (tl.getAttribute('selected-meshes') !== encoded) {
        tl.setAttribute('selected-meshes', encoded);
      }
    },
  },

  'studio.host.syncTitle': {
    run: ({args}) => {
      syncDocumentTitleDom(args && typeof args.title === 'string' ? args.title : undefined);
    },
  },

  'studio.host.prepareLoad': {
    run: ({args}) => {
      const a = args || {};
      if (a.mode === 'cancelDirectMedia') {
        cancelDirectMediaBuild(true);
        return {};
      }
      if (a.mode === 'close') {
        cancelDirectMediaBuild(true);
        ctx.pendingImage = null;
        cancelSafetyReveal();
        ctx.lastViewerConfig = null;
        ctx.activeExplicitConfig = null;
        ctx.activeExplicitTitle = false;
        ctx.activeExplicitSubtitle = false;
        ctx.activeSceneThreeLiveApplied = false;
        ctx.hostOpenedScene = false;
        ctx.explicitLayersFromBridge = false;
        ctx.queuedReplayPatches = [];
        ctx.activeBridgePendingPatches = [];
        ctx.localOverrideSession = false;
        ctx.activeDirectSource = '';
        ctx.loadedDemoId = '';
        ctx.loadedDemoSource = '';
        ctx.activeModelConfigUrl = '';
        ctx.frameAutoGen += 1;
        if (ctx.frameAutoAbort) {
          try { ctx.frameAutoAbort.abort(); } catch { /* ignore */ }
          ctx.frameAutoAbort = null;
        }
        ctx.frameUndoPose = null;
        ctx.sceneBookmarkNames = [];
        ctx.savedBookmarks = [];
        ctx.userTouchedMood = false;
        ctx.localPatchUndoDepth = 0;
        ctx.localVersions = [];
        ctx.lastCameraTarget = '';
        ctx.sceneDefaultTarget = '';
        ctx.lastWalkPitchDeg = NaN;
        ctx.scriptCompileStartedAt = 0;
        ctx.activeLocalNavId = 0;
        clearCameraAttrs();
        resetViewState(false);
        revokeSceneBlobUrls();
        clearPendingCompile();
        const tl = viewportElement();
        if (tl) {
          if (tl.hasAttribute('src')) tl.removeAttribute('src');
          if (tl.hasAttribute('code')) tl.removeAttribute('code');
          if (tl.hasAttribute('selected-meshes')) tl.removeAttribute('selected-meshes');
          for (const sa of ['solar-latitude', 'solar-longitude', 'north-yaw']) {
            if (tl.hasAttribute(sa)) tl.removeAttribute(sa);
          }
          try {
            if (typeof tl.clearScene === 'function') tl.clearScene();
          } catch { /* ignore */ }
        }
        return {};
      }
      // mode === 'bridge'
      ctx.lastViewerConfig = a.viewer || null;
      ctx.hostOpenedScene = false;
      ctx.localOverrideSession = false;
      if (!a.preserveView) {
        ctx.activeExplicitConfig = a.explicitConfig || null;
        ctx.activeExplicitTitle = Boolean(a.explicitTitle);
        ctx.activeExplicitSubtitle = Boolean(a.explicitSubtitle);
        ctx.activeSceneThreeLiveApplied = Boolean(a.sceneThreeLiveApplied);
        ctx.userTouchedMood = Boolean(a.userTouchedMood);
        resetViewState(false);
        if (a.sceneDefaultTarget !== undefined) {
          ctx.sceneDefaultTarget = String(a.sceneDefaultTarget || '');
          ctx.lastCameraTarget = String(a.sceneDefaultTarget || '');
          ctx.lastWalkPitchDeg = NaN;
        }
      }
      ctx.explicitLayersFromBridge = Boolean(a.explicitLayersFromBridge);
      ctx.loadedDemoId = '';
      ctx.loadedDemoSource = '';
      ctx.activeModelConfigUrl = '';
      ctx.scriptCompileStartedAt = 0;

      const tl = viewportElement();
      const prevModelUrl = String(a.prevModelUrl || '');
      const resolvedGlb = String(a.resolvedGlb || '');
      const alreadyLoaded = Boolean(
        resolvedGlb &&
          prevModelUrl === resolvedGlb &&
          (isViewportLoaded(tl) ||
            (!read('isLoadingModel', false) && tl && typeof tl.getLoadedModel === 'function' && tl.getLoadedModel())),
      );
      applyViewerAttrs(ctx.lastViewerConfig, tl, alreadyLoaded);
      if (a.camera && typeof a.camera === 'object') {
        applyCameraAttrs(a.camera, tl);
      }
      let capturedOrbit = '';
      let capturedTarget = '';
      if (a.capturePinnedCamera) {
        const cam = captureLiveCamera();
        capturedOrbit = cam.orbit || '';
        capturedTarget = cam.target || '';
      }
      if (a.isSwitchingModel) {
        cancelSafetyReveal();
        ctx.localPatchUndoDepth = 0;
        ctx.localOverrideSession = false;
        ctx.activeDirectSource = '';
        ctx.queuedReplayPatches = Array.isArray(a.queuedReplayPatches) ? a.queuedReplayPatches.slice() : [];
      } else if (!resolvedGlb && !read('inlineCode', '')) {
        cancelSafetyReveal();
      }
      if (Array.isArray(a.activeBridgePendingPatches)) {
        ctx.activeBridgePendingPatches = a.activeBridgePendingPatches.slice();
      }
      return {
        alreadyLoaded,
        localPatchUndoDepth: ctx.localPatchUndoDepth,
        capturedOrbit,
        capturedTarget,
      };
    },
  },

  'studio.host.sceneLoaded': {
    run: ({args}) => {
      const a = args || {};
      const tl = viewportElement();
      if (a.phase === 'read') {
        tl?.setAttribute?.('touch-action', 'none');
        const threeLive = readSceneThreeLiveFromViewport(tl, a.threeLiveJson);
        const hasViewportModel = Boolean(
          isViewportLoaded(tl) ||
            (tl && (tl.sceneThreeLive || (typeof tl.getLoadedModel === 'function' && tl.getLoadedModel()))),
        );
        const hostOpened = Boolean(ctx.hostOpenedScene);
        const bridgeActive = isBridgeProjectActive();
        return {
          threeLive,
          hasViewportModel,
          boundsReadout: formatBoundsReadout(tl),
          liveCameraTarget: captureLiveCamera().target || '',
          compileStartedAt: ctx.scriptCompileStartedAt || 0,
          pendingCompileKind: ctx.pendingCompile ? ctx.pendingCompile.kind : '',
          sceneBookmarkNames: ctx.sceneBookmarkNames.slice(),
          savedBookmarks: bridgeActive ? ctx.savedBookmarks.slice() : loadLocalSavedBookmarks(),
          hostOpenedScene: hostOpened,
          hostLastViewerConfig: hostOpened ? ctx.lastViewerConfig : undefined,
          hostActiveExplicitConfig: hostOpened ? ctx.activeExplicitConfig : undefined,
          hostActiveExplicitTitle: hostOpened ? ctx.activeExplicitTitle : undefined,
          hostActiveExplicitSubtitle: hostOpened ? ctx.activeExplicitSubtitle : undefined,
          hostExplicitLayersFromBridge: ctx.explicitLayersFromBridge,
          hostUserTouchedMood: ctx.userTouchedMood,
          hostUserTouchedView: ctx.userTouchedView,
          hostSceneThreeLiveApplied: ctx.activeSceneThreeLiveApplied,
        };
      }
      // phase === 'commit'
      ctx.hostOpenedScene = false;
      ctx.lastViewerConfig = a.viewer || null;
      ctx.activeSceneThreeLiveApplied = Boolean(a.sceneThreeLiveApplied);
      ctx.scriptCompileStartedAt = 0;
      if (a.resolvedSceneTarget) {
        ctx.sceneDefaultTarget = String(a.resolvedSceneTarget);
        ctx.lastCameraTarget = String(a.resolvedSceneTarget);
      }
      ctx.lastWalkPitchDeg = NaN;
      if (a.camera && typeof a.camera === 'object') {
        applyCameraAttrs(a.camera, tl);
      }
      if (Array.isArray(a.sceneBookmarkNames)) ctx.sceneBookmarkNames = a.sceneBookmarkNames.slice();
      if (Array.isArray(a.savedBookmarks)) ctx.savedBookmarks = a.savedBookmarks.slice();
      // Sync deferred DOM attrs while preserving the merged solar StateStore
      // values already committed by project_lifecycle.mjs.
      applyViewerAttrs(ctx.lastViewerConfig, tl, true, {preserveSolar: true});
      if (tl) {
        const lat = read('solarLatitude', '');
        const lon = read('solarLongitude', '');
        const ny = read('northYaw', '');
        if (lat !== '' && lat !== null && lat !== undefined) tl.setAttribute('solar-latitude', String(lat));
        else if (tl.hasAttribute('solar-latitude')) tl.removeAttribute('solar-latitude');
        if (lon !== '' && lon !== null && lon !== undefined) tl.setAttribute('solar-longitude', String(lon));
        else if (tl.hasAttribute('solar-longitude')) tl.removeAttribute('solar-longitude');
        if (ny !== '' && ny !== null && ny !== undefined) tl.setAttribute('north-yaw', String(ny));
        else if (tl.hasAttribute('north-yaw')) tl.removeAttribute('north-yaw');
      }
      if (a.applyRoomPreview) void applyRoomPreview();
      const completed = completePendingCompile(String(a.elapsedLabel || ''));
      const queued = ctx.queuedReplayPatches.splice(0, ctx.queuedReplayPatches.length);
      return {
        pendingUrlUpdate: completed ? completed.pendingUrlUpdate : null,
        queuedReplayPatches: queued,
      };
    },
  },

  'studio.host.snapshot': {
    run: async ({args}) => {
      const a = args || {};
      if (a.op === 'capture') {
        const navId = Number(a.navId);
        if (Number.isFinite(navId) && navId > 0) {
          if (navId >= ctx.navNextId) ctx.navNextId = navId + 1;
          navSnapshots.set(navId, captureSceneSnapshot());
          ctx.activeLocalNavId = navId;
        }
        return {ok: true};
      }
      if (a.op === 'restore') {
        const navId = Number(a.navId);
        const snap = navSnapshots.get(navId);
        if (!snap) return {restored: false};
        ctx.activeLocalNavId = navId;
        restoreSceneSnapshot(snap, {fromHistory: Boolean(a.fromHistory)});
        return buildRestoreReply();
      }
      if (a.op === 'closePending') {
        const kinds = Array.isArray(a.kinds) ? a.kinds : [];
        if (ctx.pendingCompile && kinds.includes(ctx.pendingCompile.kind)) {
          const prev = ctx.pendingCompile.prev;
          clearPendingCompile();
          restoreSceneSnapshot(prev);
          return buildRestoreReply();
        }
        return {restored: false};
      }
      if (a.op === 'localRestorePlan') {
        return getLocalRestorePlan(a.versionId);
      }
      if (a.op === 'applyLocalRestore') {
        return await applyLocalRestore(a.versionId, Boolean(a.reloadBase), captureLiveCamera);
      }
      if (a.op === 'release') {
        const ids = Array.isArray(a.ids) ? a.ids : [];
        const oldUrls = [];
        for (const id of ids) {
          const old = navSnapshots.get(Number(id));
          navSnapshots.delete(Number(id));
          if (old && Array.isArray(old.blobUrls)) {
            for (const u of old.blobUrls) if (u) oldUrls.push(u);
          }
        }
        if (oldUrls.length > 0) {
          const keep = collectPinnedNavBlobUrls();
          for (const u of ctx.activeSceneBlobUrls) keep.add(u);
          for (const u of oldUrls) {
            if (!keep.has(u)) {
              try { URL.revokeObjectURL(u); } catch { /* ignore */ }
            }
          }
        }
        return {ok: true};
      }
      if (a.op === 'beginPending') {
        const prev = captureSceneSnapshot();
        beginPendingCompile(
          String(a.kind || 'url'),
          prev,
          String(a.name || ''),
          Boolean(a.pushHistory),
          String(a.nextCode || ''),
          a.pendingUrlUpdate || null,
        );
        return {ok: true};
      }
      if (a.op === 'clearPending') {
        clearPendingCompile();
        return {ok: true};
      }
      if (a.op === 'handleError') {
        handleSceneCompileError(String(a.message || 'Scene error'));
        return {ok: true};
      }
      return {ok: false};
    },
  },

  'studio.host.openScene': {
    run: async ({args}) => {
      const a = args || {};
      if (a.op === 'readInput') {
        const id = String(a.id || '');
        const el = id && typeof document !== 'undefined' ? document.getElementById(id) : null;
        return {value: el && typeof el.value === 'string' ? el.value : ''};
      }
      if (a.op === 'decodeLegacyB64') {
        return decodeLegacyB64Payload(a.payload, MAX_LINK_SCRIPT_BYTES);
      }
      if (a.op === 'arPreflight') {
        return await arPreflightWeb();
      }
      if (a.op === 'exportModel') {
        await exportModelWeb(a.format, a.slug);
        return {ok: true};
      }
      if (a.op === 'shareMeta') {
        const src = ctx.activeDirectSource || String(read('inlineCode', ''));
        const bytes = utf8ByteLength(src);
        return {
          undoDepth: ctx.localPatchUndoDepth,
          loadedDemoId: ctx.loadedDemoId,
          isUnmodifiedDemo: Boolean(ctx.loadedDemoId && ctx.activeDirectSource === ctx.loadedDemoSource),
          activeDirectSource: bytes <= 200_000 ? src : '',
          sourceTooLarge: bytes > MAX_LINK_SCRIPT_BYTES,
          activeModelConfigUrl: ctx.activeModelConfigUrl,
        };
      }
      if (a.op === 'executeInline') {
        const code = String(a.code || '');
        const target = String(a.target || 'scene.js');
        const prevInline = String(a.prevInline !== undefined ? a.prevInline : read('inlineCode', ''));
        ctx.activeDirectSource = code;
        ctx.queuedReplayPatches = [];
        ctx.activeBridgePendingPatches = [];
        ctx.scriptCompileStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const tl = viewportElement();
        if (tl && tl.hasAttribute('src')) tl.removeAttribute('src');
        batch(() => {
          write('modelUrl', '');
          write('inlineCode', code);
          write('entryFile', target);
          write('modelFile', '');
          write('canShareLink', true);
        });
        if (tl && prevInline === code && typeof tl.executeScript === 'function') {
          tl.setAttribute('allow-client-scripts', '');
          Promise.resolve(tl.executeScript(code)).catch(() => {});
        }
        return {ok: true};
      }
      if (a.op === 'loadDemoSource') {
        return {error: 'Web loads demos via fetch'};
      }
      if (a.op === 'readGlbHeader') {
        return {threeLive: null};
      }
      if (a.op === 'openScript') {
        ctx.localOverrideSession = !a.demoId;
        openLocalScript(String(a.name || 'scene.js'), String(a.text || ''), {
          title: a.title || undefined,
          subtitle: a.subtitle || undefined,
          demoId: a.demoId || '',
          summary: a.summary || 'Initial script',
          viewerConfig: a.viewerConfig || null,
          sidecar: a.sidecar || null,
          silentLoading: Boolean(a.silentLoading),
          keepBlobUrls: Boolean(a.keepBlobUrls),
          fromController: true,
        });
        return {ok: true};
      }
      if (a.op === 'openModel') {
        openStandaloneGlb(String(a.uri || ''), String(a.name || 'model.glb'), String(a.sizeLabel || ''), {
          silentLoading: Boolean(a.silentLoading),
          keepBlobUrls: Boolean(a.keepBlobUrls),
          sidecar: a.sidecar || null,
          configUrl: a.configUrl || '',
          fromController: true,
        });
        return {ok: true};
      }
      return {ok: false};
    },
  },
};
