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
 * Shared mount-time boot orchestration (`studio.host.init`, demo manifest,
 * initial bridge probe, `Aether.router` subscription) and temporary `S4a->S5`
 * FIFO host-event drainer.
 */

import {
  DEFAULT_TIME_OF_DAY,
  localIsoDate,
  normalizeEditSpeedMode,
  normalizeSetupRunner,
  refreshBridgeSetupUi,
} from './bridge_setup.mjs';
import {
  connectBridge,
  scheduleBridgeContextSync,
  startBridgeEdit,
} from './bridge_client.mjs';
import {
  closeCreateDialog,
  compilePastedScript,
  openCreateDialog,
} from './create_controller.mjs';
import {
  computeNavKey,
  parseStudioUrl,
  registerLocalNavEntry,
  subscribeNavigation,
  syncDocumentTitle,
  updateStudioUrl,
} from './navigation.mjs';
import {exitPhotoMode, openAutoFrameAiSettings, reframePhoto} from './photo_controller.mjs';
import {handleDroppedFiles} from './create_queue.mjs';
import {sendEdit} from './direct_edit.mjs';
import {submitCreateFromPrompt} from './create_files.mjs';
import {photorealRender} from './photo_render.mjs';
import {applyProject} from './project_lifecycle.mjs';
import {loadDemoManifest, openFromHash, openFromUrl} from './scene_open.mjs';
import {
  closeScriptModal,
  notifyScriptModalDiskChange,
  recompileScript,
} from './script_controller.mjs';
import {migrateLegacyKeys, refreshStoredKeyFlags, updateBackendStatus} from './settings_controller.mjs';
import {formatHour, localTzOffsetHours} from './solar.mjs';
import {
  asStr,
  batch,
  callHost,
  getFetch,
  getRouter,
  readBool,
  readNum,
  sctx,
  showToast,
  write,
} from './studio_store.mjs';
import {apiUrl} from './url_utils.mjs';

export async function bootStudio() {
  if (sctx.initialized) return;
  sctx.initialized = true;
  const info = await callHost('studio.host.init', {}).catch(() => null);
  if (!info) {
    write('appReady', true);
    return;
  }
  if (info.alreadyInitialized) {
    if (!sctx.booted) {
      sctx.platform = asStr(info.platform, sctx.platform || 'web');
      sctx.origin = asStr(info.origin, '');
      sctx.href = asStr(info.href, '');
      sctx.baseHref = asStr(info.baseHref, sctx.href);
      sctx.isHostedCrossOrigin = Boolean(info.isHostedCrossOrigin);
      sctx.defaultBridgeUrl = asStr(info.defaultBridgeUrl, '');
      sctx.booted = true;
      subscribeNavigation();
      startHostEventLoop();
      void refreshStoredKeyFlags().then(() => updateBackendStatus());
    }
    write('appReady', true);
    return;
  }
  sctx.booted = true;
  sctx.platform = asStr(info.platform, 'web');
  sctx.origin = asStr(info.origin, '');
  sctx.href = asStr(info.href, '');
  sctx.baseHref = asStr(info.baseHref, sctx.href);
  sctx.isHostedCrossOrigin = Boolean(info.isHostedCrossOrigin);
  sctx.defaultBridgeUrl = asStr(info.defaultBridgeUrl, '');

  if (Array.isArray(info.bundledDemos) && info.bundledDemos.length > 0) {
    sctx.demoCatalog = info.bundledDemos;
  }

  const prefs = info.prefs && typeof info.prefs === 'object' ? info.prefs : {};
  const savedUrl = asStr(prefs.bridgeUrl, '');
  const savedMode = asStr(prefs.backendMode, 'bridge') || 'bridge';
  const savedSetupRunner = normalizeSetupRunner(prefs.bridgeSetupRunner || 'antigravity');
  const initialBridgeUrl =
    savedUrl ||
    (sctx.platform === 'web'
      ? (sctx.isHostedCrossOrigin ? 'http://127.0.0.1:4310' : '')
      : sctx.defaultBridgeUrl);
  const initialTod = readNum('timeOfDay', DEFAULT_TIME_OF_DAY);

  batch(() => {
    write('bridgeUrl', initialBridgeUrl);
    write('backendMode', savedMode);
    write('bridgeSetupRunner', savedSetupRunner);
    write('editSpeedMode', normalizeEditSpeedMode(prefs.editSpeedMode || 'auto'));
    if (prefs.directProvider !== undefined) write('directProvider', asStr(prefs.directProvider, 'gemini') || 'gemini');
    if (prefs.directEndpoint !== undefined) write('directEndpoint', asStr(prefs.directEndpoint, ''));
    if (prefs.directModel !== undefined) write('directModel', asStr(prefs.directModel, 'gemini-2.5-flash'));
    if (prefs.directImageModel !== undefined) write('directImageModel', asStr(prefs.directImageModel, ''));
    if (prefs.photoProvider !== undefined) write('photoProvider', asStr(prefs.photoProvider, ''));
    if (prefs.photoImageModel !== undefined) write('photoImageModel', asStr(prefs.photoImageModel, ''));
    write('directApiKey', '');
    write('photoApiKey', '');
    write('solarDate', localIsoDate());
    write('solarTz', localTzOffsetHours());
    write('timeOfDayLabel', formatHour(initialTod));
    if (sctx.platform === 'web') {
      write('arAvailable', Boolean(info.arAvailable));
      write('xrDevice', asStr(info.xrDevice, 'desktop'));
      write('arPill', info.arPill !== false);
      write('arIsStill', Boolean(info.arIsStill));
    } else {
      write('arAvailable', Boolean(info.arAvailable));
      write('arPill', Boolean(info.arPill));
      write('photoCanNativeShare', Boolean(info.photoCanNativeShare));
    }
  });
  await migrateLegacyKeys();
  updateBackendStatus();
  refreshBridgeSetupUi(savedSetupRunner, initialBridgeUrl);
  subscribeNavigation();
  startHostEventLoop();

  const initialUrl = parseStudioUrl();
  if (initialUrl.invalidBridge) {
    showToast('Ignored invalid bridge URL parameter');
  }
  const explicitBridge = Boolean(initialUrl.bridge);
  const shouldConnectBridge =
    explicitBridge ||
    (savedMode !== 'offline' &&
      (sctx.platform !== 'web' ? Boolean(initialBridgeUrl) : (!sctx.isHostedCrossOrigin || Boolean(savedUrl))));
  const targetBridgeUrl = explicitBridge ? initialUrl.bridge : (sctx.platform === 'web' ? savedUrl : initialBridgeUrl);

  if (initialUrl.hasScene) {
    batch(() => {
      write('isLoadingModel', true);
      write('loadingLabel', 'Loading scene...');
    });
  } else if (explicitBridge) {
    batch(() => {
      write('isLoadingModel', true);
      write('loadingLabel', 'Connecting to bridge...');
    });
  }

  const manifestPromise = sctx.platform === 'web' ? loadDemoManifest() : Promise.resolve();
  const bridgePromise = shouldConnectBridge
    ? connectBridge(targetBridgeUrl, !explicitBridge, initialUrl.hasScene)
    : Promise.resolve(false);
  let bridgeTimer = null;
  const bridgeWait = shouldConnectBridge
    ? Promise.race([
        bridgePromise,
        new Promise((resolve) => {
          bridgeTimer = setTimeout(() => {
            bridgeTimer = null;
            resolve(false);
          }, explicitBridge ? 1500 : 600);
        }),
      ]).finally(() => {
        if (bridgeTimer !== null) {
          clearTimeout(bridgeTimer);
          bridgeTimer = null;
        }
      })
    : Promise.resolve(false);

  try {
    await Promise.all([manifestPromise, bridgeWait]);
    const router = getRouter();
    if (initialUrl.hasScene) {
      await openFromHash();
      if (readBool('hasModel', false)) {
        const initKind = initialUrl.sceneCode ? 'shared' : initialUrl.model ? 'url' : 'demo';
        const initState = {studioNav: 'scene', kind: initKind};
        sctx.activeNavKey = computeNavKey(initialUrl, initState);
        if (router && typeof router.replaceLocation === 'function') {
          try {
            router.replaceLocation({state: initState, title: syncDocumentTitle()});
          } catch { /* ignore */ }
        }
      }
    }
    if (!readBool('hasModel', false)) {
      write('isLoadingModel', false);
      if (!initialUrl.hasScene) {
        sctx.activeNavKey = 'home';
        if (router && typeof router.replaceLocation === 'function') {
          try {
            router.replaceLocation({state: {studioNav: 'home'}, title: syncDocumentTitle()});
          } catch { /* ignore */ }
        }
      }
    }
    syncDocumentTitle();
  } finally {
    write('appReady', true);
  }
}

// TEMPORARY(S4a->S5): Drains host-queued events emitted by remaining S4b/S5
// handlers (e.g. direct_edit, uploadOrOpenEntries, restoreVersion, recompile).
async function dispatchHostEvents(events) {
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') continue;
    try {
      if (ev.type === 'applyProject' && ev.project) {
        await applyProject(ev.project, asStr(ev.base, ''), Boolean(ev.preserveView), ev.navOpts);
      } else if (ev.type === 'reloadBridgeProject') {
        const fetchFn = getFetch();
        const base = asStr(ev.base, '');
        if (fetchFn) {
          const pRes = await fetchFn(apiUrl(base, '/project'), {cache: 'no-store'});
          if (pRes && pRes.ok) {
            const proj = await pRes.json();
            await applyProject(proj, base, Boolean(ev.preserveView), ev.navOpts);
          }
        }
      } else if (ev.type === 'startBridgeEdit') {
        await startBridgeEdit(asStr(ev.prompt, ''), ev.selections || [], asStr(ev.mode, 'auto'));
      } else if (ev.type === 'syncBridgeContext') {
        scheduleBridgeContextSync();
      } else if (ev.type === 'navPushLocal') {
        registerLocalNavEntry(ev.navId);
      } else if (ev.type === 'navUpdate' && ev.opts) {
        updateStudioUrl(ev.opts);
      } else if (ev.type === 'syncTitle') {
        syncDocumentTitle();
      } else if (ev.type === 'openFromUrl') {
        await openFromUrl(ev.url);
      } else if (ev.type === 'scriptDiskChange') {
        await notifyScriptModalDiskChange(asStr(ev.base, ''));
      } else if (ev.type === 'openCreateDialog') {
        openCreateDialog(ev.args || ev);
      } else if (ev.type === 'closeCreateDialog') {
        await closeCreateDialog();
      } else if (ev.type === 'closeScriptModal') {
        await closeScriptModal();
      } else if (ev.type === 'compilePastedScript') {
        await compilePastedScript(ev.args || ev);
      } else if (ev.type === 'recompileScript') {
        await recompileScript(ev.args || ev);
      } else if (ev.type === 'reframePhoto') {
        reframePhoto();
      } else if (ev.type === 'exitPhotoMode') {
        exitPhotoMode();
      } else if (ev.type === 'openAutoFrameAiSettings') {
        openAutoFrameAiSettings();
      } else if (ev.type === 'photorealRender') {
        await photorealRender(ev.args || ev);
      } else if (ev.type === 'sendEdit') {
        void sendEdit().catch(() => {});
      } else if (ev.type === 'submitCreateFromPrompt') {
        void submitCreateFromPrompt(ev.args || ev).catch(() => {});
      } else if (ev.type === 'droppedFiles' && Array.isArray(ev.handles)) {
        await handleDroppedFiles(ev.handles);
      } else if (ev.type === 'updateBackend') {
        updateBackendStatus();
      } else if (ev.type === 'syncCamera') {
        if (ev.hasTarget && typeof ev.target === 'string') sctx.lastCameraTarget = ev.target;
        if (ev.hasPitch) {
          const p = ev.pitchDeg;
          sctx.lastWalkPitchDeg =
            p !== null && p !== undefined && p !== '' && typeof p !== 'boolean' && Number.isFinite(Number(p))
              ? Number(p)
              : NaN;
        }
      } else if (ev.type === 'syncUserTouched') {
        if (typeof ev.userTouchedMood === 'boolean') sctx.userTouchedMood = ev.userTouchedMood;
        if (typeof ev.userTouchedView === 'boolean') sctx.userTouchedView = ev.userTouchedView;
      }
    } catch {
      // Isolate a single malformed or failing host event so the loop stays alive.
    }
  }
}

export function startHostEventLoop() {
  if (sctx.drainingEvents) return;
  sctx.drainingEvents = true;
  const myGen = ++sctx.drainLoopGen;
  let backoffMs = 500;
  const isActive = () => sctx.initialized && myGen === sctx.drainLoopGen;
  const stop = () => {
    if (myGen === sctx.drainLoopGen) sctx.drainingEvents = false;
  };
  const step = () => {
    if (!isActive()) {
      stop();
      return;
    }
    callHost('studio.host.drainEvents', {wait: true})
      .then((res) => {
        if (!isActive() || !res || res.closed) {
          stop();
          return;
        }
        backoffMs = 500;
        const events = Array.isArray(res.events) ? res.events : [];
        return dispatchHostEvents(events).then(() => {
          if (isActive()) {
            Promise.resolve().then(step);
          } else {
            stop();
          }
        });
      })
      .catch(() => {
        if (!isActive()) {
          stop();
          return;
        }
        const delay = backoffMs;
        backoffMs = Math.min(5000, backoffMs * 2);
        sctx.drainRetryTimer = setTimeout(() => {
          sctx.drainRetryTimer = null;
          if (isActive()) {
            step();
          } else {
            stop();
          }
        }, delay);
      });
  };
  step();
}

export async function drainHostEvents() {
  const res = await callHost('studio.host.drainEvents', {wait: false}).catch(() => null);
  const events = Array.isArray(res && res.events) ? res.events : [];
  await dispatchHostEvents(events);
  if (res && res.more) {
    await drainHostEvents();
  }
}
