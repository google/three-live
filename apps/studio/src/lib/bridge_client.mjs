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
 * Shared local-bridge HTTP/SSE client and backend settings handlers built on
 * AetherUX `fetch` and `Aether.subscribe` (`A3`).
 */

import {
  normalizeEditSpeedMode,
  normalizeSetupRunner,
  refreshBridgeSetupUi,
} from './bridge_setup.mjs';
import {dispatchSceneEdit} from './edit_dispatch.mjs';
import {writeTextToBlob} from './llm_prompts.mjs';
import {makeUniqueBlobPlaceholder} from './llm_providers.mjs';
import {updateBackendStatus} from './settings_controller.mjs';
import {
  asStr,
  batch,
  callHost,
  getFetch,
  getSubscribe,
  isBridgeProjectActive,
  readArray,
  readBool,
  readStr,
  releaseBlobSafe,
  savePref,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {MAX_HOST_WIRE_BYTES, apiUrl, fitsUtf8Bytes, isLoopbackUrl, normalizeBaseUrl} from './url_utils.mjs';
import {syncBookmarkState} from './viewer_state.mjs';

export function closeProjectEvents() {
  if (sctx.activeProjectUnsub) {
    try {
      sctx.activeProjectUnsub();
    } catch {
      // Ignore.
    }
    sctx.activeProjectUnsub = null;
  }
}

export function closeEditEvents() {
  if (sctx.activeEditUnsub) {
    try {
      sctx.activeEditUnsub();
    } catch {
      // Ignore.
    }
    sctx.activeEditUnsub = null;
  }
}

export function reportPatchFailure(prefix, errMsg) {
  const msg = asStr(errMsg, '') || 'Fast patch was rejected by viewer';
  write('editError', prefix + ': ' + msg);
  showToast(prefix + ': ' + msg);
}

async function applyGlbOnlyLiveUpdate(ev) {
  try {
    if (ev.reason === 'patch' && !ev.rebuilt && ev.patch && typeof ev.patch === 'object') {
      const r = await dispatchSceneEdit({...ev.patch, autoAccept: true});
      if (!r || !r.applied) {
        reportPatchFailure('Patch error', r && r.error);
      }
      if (r && typeof r.undoDepth === 'number') sctx.localPatchUndoDepth = r.undoDepth;
    } else if (ev.reason === 'restore') {
      while (sctx.localPatchUndoDepth > 0) {
        const r = await dispatchSceneEdit({op: 'undo'});
        if (r && typeof r.undoDepth === 'number') sctx.localPatchUndoDepth = r.undoDepth;
        else sctx.localPatchUndoDepth = Math.max(0, sctx.localPatchUndoDepth - 1);
        if (!r || !r.applied) break;
      }
      const pending =
        ev.project && Array.isArray(ev.project.pendingPatches) ? ev.project.pendingPatches : [];
      for (let i = 0; i < pending.length; i++) {
        const p = pending[i];
        if (!p || typeof p !== 'object') continue;
        const r = await dispatchSceneEdit({...p, autoAccept: true});
        if (r && typeof r.undoDepth === 'number') sctx.localPatchUndoDepth = r.undoDepth;
        if (!r || !r.applied) {
          reportPatchFailure('Patch replay failed', r && r.error);
          break;
        }
      }
    }
  } catch (err) {
    reportPatchFailure('Patch error', err && err.message ? err.message : String(err));
  }
}

async function handleBridgeCaptureRequest(base, requestId, maxDimension) {
  const fetchFn = getFetch();
  if (!fetchFn) return;
  const url = apiUrl(base, '/context/capture-result/' + encodeURIComponent(requestId));
  let rawId = '';
  let outId = '';
  try {
    const capEdge = Math.max(64, Math.min(4096, Number(maxDimension) || 768));
    const cap = await callHost('threeLive.capturePhoto', {
      options: {mimeType: 'image/png', scale: 1, maxDimension: capEdge},
    });
    rawId = asStr(cap && cap.blobId, '').trim();
    if (!rawId) throw new Error('Viewer returned empty frame');
    const resized = await callHost('studio.host.image.prepare', {
      op: 'resize',
      blobId: rawId,
      maxEdge: capEdge,
      mimeType: 'image/png',
      name: 'capture.png',
    }).catch(() => null);
    outId = asStr(resized && resized.blobId, '') || rawId;
    const placeholder = makeUniqueBlobPlaceholder(requestId);
    const body = JSON.stringify({
      imageBase64: placeholder,
      mimeType: asStr(resized && resized.mimeType, 'image/png'),
      width: Number(resized && resized.width) || Number(cap && cap.width) || 0,
      height: Number(resized && resized.height) || Number(cap && cap.height) || 0,
      fovDeg: Number(cap && cap.fovDeg) || 30,
    });
    await fetchFn(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body,
      bodyBlobSubstitutions: {[placeholder]: {blobId: outId, encoding: 'base64'}},
    });
  } catch (err) {
    try {
      await fetchFn(url, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({error: asStr(err && err.message, String(err))}),
      });
    } catch { /* ignore */ }
  } finally {
    if (outId && outId !== rawId) await releaseBlobSafe(outId);
    if (rawId) await releaseBlobSafe(rawId);
  }
}

async function handleProjectEvent(ev, base) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'project_updated' && ev.project) {
    if (readBool('isEditing', false)) return;
    if (!readBool('hasModel', false) || !isBridgeProjectActive()) return;
    if (sctx.isRestoringVersion) return;
    const st = await callHost('studio.host.snapshot', {op: 'status'}).catch(() => null);
    if (st && (st.isRestoringVersion || st.hasPendingCompile)) return;
    const nextVer = asStr(ev.versionId !== undefined ? ev.versionId : ev.project.activeVersionId, '');
    const curVer = readStr('activeVersionId', '');
    const nextUrl = ev.project.glbUrl ? apiUrl(base, ev.project.glbUrl) : '';
    const curUrl = readStr('modelUrl', '');
    if (nextVer && nextVer === curVer && nextUrl === curUrl) return;
    if (typeof sreg.applyProject === 'function') {
      await sreg.applyProject(ev.project, base, true);
    }
    if (typeof sreg.notifyScriptModalDiskChange === 'function') {
      void sreg.notifyScriptModalDiskChange(base);
    }
    if (curUrl && nextUrl === curUrl) {
      void applyGlbOnlyLiveUpdate(ev);
    }
    const label = asStr(ev.summary, '') || (nextVer ? 'Updated ' + nextVer : 'Scene reloaded');
    showToast('Live reload · ' + label);
  } else if (ev.type === 'camera' && ev.camera && typeof ev.camera === 'object') {
    if (!isBridgeProjectActive() || !readBool('hasModel', false)) return;
    if (typeof sreg.applyCameraRelay === 'function') void sreg.applyCameraRelay(ev.camera);
  } else if (ev.type === 'capture_request' && typeof ev.requestId === 'string' && ev.requestId) {
    if (!isBridgeProjectActive() || !readBool('hasModel', false)) return;
    void handleBridgeCaptureRequest(base, ev.requestId, Number(ev.maxDimension) || 768);
  } else if (ev.type === 'bookmarks' && Array.isArray(ev.savedBookmarks)) {
    if (!isBridgeProjectActive()) return;
    batch(() => {
      syncBookmarkState(sctx.sceneBookmarkNames, ev.savedBookmarks);
    });
    void callHost('studio.host.snapshot', {
      op: 'syncBookmarks',
      sceneBookmarkNames: sctx.sceneBookmarkNames,
      savedBookmarks: ev.savedBookmarks,
    }).catch(() => {});
  } else if (ev.type === 'watch_error' && ev.message) {
    showToast('Watch build failed: ' + String(ev.message));
  }
}

export function openProjectEvents(base) {
  closeProjectEvents();
  if (!sctx.bridgeCapabilities.has('events')) return;
  const subFn = getSubscribe();
  if (!subFn) return;
  const endpoint = apiUrl(base, '/events');
  try {
    sctx.activeProjectUnsub = subFn({
      endpoint,
      reconnect: true,
      onEvent: (msg) => {
        if (!msg || typeof msg.data !== 'string' || !msg.data) return;
        try {
          const ev = JSON.parse(msg.data);
          void handleProjectEvent(ev, base);
        } catch {
          // Ignore malformed SSE payload.
        }
      },
      onError: () => {
        // Auto-reconnect handles transient bridge disconnects.
      },
    });
  } catch {
    // Ignore if SSE subscribe is unavailable.
  }
}

export function scheduleBridgeContextSync() {
  if (!isBridgeProjectActive() || !readBool('hasModel', false) || !sctx.bridgeCapabilities.has('context')) {
    return;
  }
  if (sctx.contextSyncTimer !== null && typeof clearTimeout === 'function') {
    clearTimeout(sctx.contextSyncTimer);
  }
  sctx.contextSyncTimer = setTimeout(() => {
    sctx.contextSyncTimer = null;
    void flushBridgeContextSync();
  }, 250);
}

async function flushBridgeContextSync() {
  if (!isBridgeProjectActive() || !readBool('hasModel', false) || !sctx.bridgeCapabilities.has('context')) {
    return;
  }
  const fetchFn = getFetch();
  if (!fetchFn) return;
  const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
  if (!base && sctx.platform !== 'web') return;
  const sels = readArray('selections');
  const selection = sels
    .map((s) => (typeof s === 'string' ? s : s && (s.mesh != null || s.name != null) ? String(s.mesh != null ? s.mesh : s.name) : ''))
    .filter(Boolean);
  const lastSel = sels.length > 0 ? sels[sels.length - 1] : null;
  const lastHit =
    lastSel &&
    typeof lastSel.hitX === 'number' &&
    typeof lastSel.hitY === 'number' &&
    typeof lastSel.hitZ === 'number' &&
    Number.isFinite(lastSel.hitX) &&
    Number.isFinite(lastSel.hitY) &&
    Number.isFinite(lastSel.hitZ)
      ? [lastSel.hitX, lastSel.hitY, lastSel.hitZ]
      : null;
  const orbit = readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', '');
  const target = sctx.lastCameraTarget || readStr('pinnedCameraTarget', '');
  const nav = readStr('navigation', 'orbit');
  const bm = readStr('activeBookmark', '');
  const camera =
    orbit || target || nav || bm
      ? {
          ...(orbit ? {orbit} : {}),
          ...(target ? {target} : {}),
          ...(nav ? {navigation: nav} : {}),
          ...(bm ? {bookmark: bm} : {}),
        }
      : null;
  const prompt = readStr('promptText', '');
  try {
    await fetchFn(apiUrl(base, '/context'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({selection, hitPoint: lastHit, camera, prompt}),
    });
  } catch {
    // Ignore transient context sync failures.
  }
}

export async function connectBridge(rawUrl, silent, skipProject, navOpts) {
  const base = normalizeBaseUrl(rawUrl !== undefined ? rawUrl : readStr('bridgeUrl', sctx.defaultBridgeUrl));
  write('bridgeUrl', base);
  refreshBridgeSetupUi(undefined, base);
  if (!base && sctx.platform !== 'web') {
    savePref('bridgeUrl', base);
    return false;
  }
  const fetchFn = getFetch();
  if (!fetchFn) return false;
  try {
    const res = await fetchFn(apiUrl(base, '/health'), {cache: 'no-store'});
    if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'error'));
    const health = await res.json();
    if (!health || health.ok !== true) throw new Error('Unexpected health response');
    savePref('bridgeUrl', base);
    const capsList = Array.isArray(health.capabilities)
      ? health.capabilities.map((c) => asStr(c, '').trim()).filter(Boolean)
      : [];
    sctx.bridgeCapabilities = new Set(capsList);
    sctx.bridgePhotorealLabel =
      health.photoreal && typeof health.photoreal === 'object'
        ? asStr(health.photoreal.label || health.photoreal.model || health.photoreal.provider, '').trim()
        : '';
    sctx.bridgeCyclesLabel =
      health.cycles && typeof health.cycles === 'object'
        ? asStr(health.cycles.label || health.cycles.provider, '').trim()
        : '';
    const liveWatch = Boolean(health.watch || sctx.bridgeCapabilities.has('live-watch'));
    const preserveDirect = Boolean(silent && readStr('backendMode', 'bridge') === 'direct');
    const agent = health.agent != null ? String(health.agent) : '';
    batch(() => {
      write('bridgeConnected', true);
      write('bridgeAgent', agent);
      write('bridgeLiveWatch', liveWatch);
      if (!preserveDirect) write('backendMode', 'bridge');
      write('bridgeError', '');
      if (sctx.bridgeCapabilities.has('auto-frame') && readStr('backendModalContext', '') === 'auto-frame') {
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('frameAutoError', '');
      }
      const hasRunner = sctx.bridgeCapabilities.has('coding-agent') || Boolean(agent);
      const modalCtx = readStr('backendModalContext', '');
      if (hasRunner && (modalCtx === 'create-media' || modalCtx === 'create-prompt')) {
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('backendModalOpen', false);
      }
    });
    if (!preserveDirect) savePref('backendMode', 'bridge');
    updateBackendStatus();
    openProjectEvents(base);
    scheduleBridgeContextSync();
    if (!skipProject && !readBool('createModalOpen', false)) {
      const pRes = await fetchFn(apiUrl(base, '/project'), {cache: 'no-store'});
      if (pRes && pRes.ok) {
        const project = await pRes.json();
        if (typeof sreg.applyProject === 'function') {
          await sreg.applyProject(project, base, false, navOpts);
        }
      }
    }
    if (!silent) {
      showToast('Connected to ' + (agent || (liveWatch ? 'Studio Live Watch' : 'Studio bridge')));
    }
    return true;
  } catch (err) {
    closeProjectEvents();
    sctx.bridgeCapabilities = new Set();
    sctx.bridgePhotorealLabel = '';
    sctx.bridgeCyclesLabel = '';
    batch(() => {
      write('bridgeConnected', false);
      write('bridgeAgent', '');
      write('bridgeLiveWatch', false);
      if (!silent) {
        let msg = 'Could not reach bridge: ' + (err && err.message ? err.message : String(err));
        if (sctx.isHostedCrossOrigin && Boolean(base) && isLoopbackUrl(base) && sctx.origin) {
          msg +=
            '. Make sure the bridge is started with --cors-origin ' +
            sctx.origin +
            ' (and allow local network access if prompted).';
        }
        write('bridgeError', msg);
      }
    });
    updateBackendStatus();
    return false;
  }
}

export function setBridgeUrl(raw) {
  const val = raw !== undefined && raw !== null ? String(raw) : '';
  write('bridgeUrl', val);
  refreshBridgeSetupUi(undefined, val);
}

export function selectBridgeRunner(rawRunner) {
  const runner = normalizeSetupRunner(rawRunner);
  savePref('bridgeSetupRunner', runner);
  refreshBridgeSetupUi(runner);
}

export function setBackendMode(rawMode) {
  const mode = asStr(rawMode, '').trim() || 'bridge';
  write('backendModalTab', '');
  write('backendMode', mode);
  savePref('backendMode', mode);
  if (mode === 'offline') {
    closeProjectEvents();
  } else if (mode === 'bridge' && readBool('bridgeConnected', false)) {
    const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
    if (base || sctx.platform === 'web') openProjectEvents(base);
  }
  updateBackendStatus();
}

export function setEditSpeedMode(rawMode) {
  const mode = normalizeEditSpeedMode(rawMode);
  write('editSpeedMode', mode);
  savePref('editSpeedMode', mode);
}

export function handleSseEvent(ev, base) {
  if (!ev || typeof ev !== 'object') return;
  const steps = readArray('editSteps').slice();
  const logs = readArray('editLogs').slice();

  if (ev.type === 'status') {
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
    }
    steps.push({id: String(ev.seq), message: asStr(ev.message, '') || 'Working...', status: 'running'});
    write('editSteps', steps);
  } else if (ev.type === 'log') {
    logs.push(asStr(ev.line, ''));
    if (logs.length > 10) logs.splice(0, logs.length - 10);
    write('editLogs', logs);
  } else if (ev.type === 'patch' && ev.payload) {
    let parsedObj = null;
    try {
      const parsed = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : {...ev.payload};
      if (parsed && typeof parsed === 'object') {
        if (parsed.autoAccept === undefined) parsed.autoAccept = true;
        parsedObj = parsed;
      }
    } catch {
      parsedObj = null;
    }
    if (parsedObj) {
      sctx.activeBridgePatchWait = dispatchSceneEdit(parsedObj).then(
        (receipt) => ({receipt}),
        (err) => ({err}),
      );
    } else {
      sctx.activeBridgePatchWait = Promise.resolve({
        err: new Error('Invalid patch payload from bridge'),
      });
    }
  } else if (ev.type === 'ready') {
    closeEditEvents();
    const scratchMeta = ev.scratch === true ? sctx.activeScratchEdit : null;
    if (ev.scratch === true) sctx.activeScratchEdit = null;
    const prevModelUrl = readStr('modelUrl', '');
    const nextGlbUrl = ev.project && ev.project.glbUrl ? apiUrl(base, ev.project.glbUrl) : '';
    if (ev.scratch !== true && ev.project && typeof sreg.applyProject === 'function') {
      void sreg.applyProject(ev.project, base, true);
    }
    const patchWait = sctx.activeBridgePatchWait;
    sctx.activeBridgePatchWait = null;
    const expectsLivePatch =
      Boolean(patchWait) &&
      (ev.fastPatch === true || !nextGlbUrl || nextGlbUrl === prevModelUrl);
    if (expectsLivePatch) {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
      }
      steps.push({id: String(ev.seq) + '-apply', message: 'Applying fast patch...', status: 'running'});
      write('editSteps', steps);
      void (async () => {
        const outcome = await patchWait;
        const curSteps = readArray('editSteps').slice();
        const receipt = outcome && outcome.receipt;
        if (receipt && typeof receipt.undoDepth === 'number') {
          sctx.localPatchUndoDepth = receipt.undoDepth;
        }
        if (receipt && receipt.applied) {
          if (ev.scratch === true && ev.patch) {
            const summary = asStr(ev.patch.summary, '') || asStr(scratchMeta && scratchMeta.prompt, '').slice(0, 64) || 'Fast patch';
            await callHost('studio.host.snapshot', {
              op: 'pushLocalVersion',
              kind: 'patch',
              summary,
              patchJson: JSON.stringify(ev.patch),
            }).catch(() => {});
          }
          for (let i = 0; i < curSteps.length; i++) {
            if (curSteps[i].status === 'running') curSteps[i] = {...curSteps[i], status: 'done'};
          }
          curSteps.push({id: String(ev.seq), message: asStr(ev.message, '') || 'Applied fast patch', status: 'done'});
          batch(() => {
            write('editSteps', curSteps);
            write('isEditing', false);
            write('editError', '');
            write('promptText', '');
            if (ev.scratch === true) write('urlBackedScript', false);
          });
          showToast(asStr(ev.message, '') || 'Applied fast patch');
        } else {
          const errMsg =
            (receipt && receipt.error) ||
            (outcome && outcome.err && outcome.err.message) ||
            'Fast patch was rejected by viewer';
          for (let i = 0; i < curSteps.length; i++) {
            if (curSteps[i].status === 'running') curSteps[i] = {...curSteps[i], status: 'error'};
          }
          curSteps.push({id: String(ev.seq), message: 'Patch failed', status: 'error'});
          batch(() => {
            write('editSteps', curSteps);
            write('isEditing', false);
            write('editError', 'Patch error: ' + errMsg);
          });
          showToast('Patch error: ' + errMsg);
        }
      })();
    } else if (ev.scratch === true && ev.changed === true && typeof ev.sourceCode === 'string' && ev.sourceCode.trim()) {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
      }
      steps.push({id: String(ev.seq) + '-compile', message: 'Compiling updated scene...', status: 'running'});
      write('editSteps', steps);
      void (async () => {
        const res = typeof sreg.applyScratchSource === 'function'
          ? await sreg.applyScratchSource(
              ev.sourceCode,
              ev.entryName || (scratchMeta && scratchMeta.entryName) || 'scene.js',
              (scratchMeta && scratchMeta.prompt) || '',
              (scratchMeta && scratchMeta.initialSource) || '',
            )
          : {ok: false, error: 'Scratch source compiler is unavailable'};
        if (res && res.cancelled) return;
        const curSteps = readArray('editSteps').slice();
        if (res && res.ok) {
          for (let i = 0; i < curSteps.length; i++) {
            if (curSteps[i].status === 'running') curSteps[i] = {...curSteps[i], status: 'done'};
          }
          curSteps.push({id: String(ev.seq), message: 'Updated temporary copy', status: 'done'});
          batch(() => {
            write('editSteps', curSteps);
            write('isEditing', false);
            write('editError', '');
            write('promptText', '');
          });
          showToast('Updated temporary copy (not saved to disk)');
        } else {
          const errMsg = asStr(res && res.error, 'Scene edit failed validation');
          for (let i = 0; i < curSteps.length; i++) {
            if (curSteps[i].status === 'running') curSteps[i] = {...curSteps[i], status: 'error'};
          }
          curSteps.push({id: String(ev.seq), message: 'Compile failed', status: 'error'});
          batch(() => {
            write('editSteps', curSteps);
            write('isEditing', false);
            write('editError', errMsg);
          });
          showToast(errMsg);
        }
      })();
    } else {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
      }
      steps.push({id: String(ev.seq), message: asStr(ev.message, '') || 'Updated', status: 'done'});
      batch(() => {
        write('editSteps', steps);
        write('isEditing', false);
        write('editError', '');
        write('promptText', '');
      });
      showToast(asStr(ev.message, '') || 'Scene updated');
    }
  } else if (ev.type === 'error') {
    sctx.activeBridgePatchWait = null;
    sctx.activeScratchEdit = null;
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'error'};
    }
    steps.push({id: String(ev.seq), message: 'Failed', status: 'error'});
    batch(() => {
      write('editSteps', steps);
      write('isEditing', false);
      write('editError', asStr(ev.message, '') || 'Edit failed');
    });
    closeEditEvents();
  }
}

export async function startBridgeEdit(prompt, selections, mode, scratchOpts) {
  const fetchFn = getFetch();
  if (!fetchFn) return;
  const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
  const sels = Array.isArray(selections) ? selections : [];
  const first = sels[0] || null;
  const isScratch = Boolean(scratchOpts && scratchOpts.scratch);
  const payload = {
    prompt,
    selection: sels.map((s) => ({
      mesh: s.mesh,
      nodeIndex: s.nodeIndex,
      hitX: s.hitX,
      hitY: s.hitY,
      hitZ: s.hitZ,
    })),
    hitPoint: first ? {x: first.hitX, y: first.hitY, z: first.hitZ} : null,
    camera: {
      orbit: readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', ''),
      target: sctx.lastCameraTarget || readStr('pinnedCameraTarget', ''),
      navigation: readStr('navigation', 'orbit'),
      bookmark: readStr('activeBookmark', ''),
    },
    mode: mode || 'auto',
  };
  if (isScratch) {
    payload.scratch = true;
    if (scratchOpts.scratchId) payload.scratchId = scratchOpts.scratchId;
    if (typeof scratchOpts.sourceCode === 'string') payload.sourceCode = scratchOpts.sourceCode;
    if (scratchOpts.entryName) payload.entryName = scratchOpts.entryName;
    if (scratchOpts.title) payload.title = scratchOpts.title;
  }

  closeEditEvents();
  sctx.activeBridgePatchWait = null;
  sctx.activeScratchEdit = isScratch
    ? {prompt, initialSource: asStr(scratchOpts.sourceCode, ''), entryName: asStr(scratchOpts.entryName, 'scene.js')}
    : null;
  batch(() => {
    write('isEditing', true);
    write('editError', '');
    write('editSteps', [{id: '0', message: isScratch ? 'Starting temporary edit...' : 'Starting edit...', status: 'running'}]);
    write('editLogs', []);
  });

  let bodyBlobId = '';
  try {
    const body = JSON.stringify(payload);
    const fetchInit = {method: 'POST', headers: {'Content-Type': 'application/json'}};
    if (fitsUtf8Bytes(body, MAX_HOST_WIRE_BYTES)) {
      fetchInit.body = body;
    } else {
      bodyBlobId = await writeTextToBlob(body, 'application/json', 'edit-request.json');
      fetchInit.bodyBlobId = bodyBlobId;
    }
    const res = await fetchFn(apiUrl(base, '/edit'), fetchInit);
    const data = await res.json();
    if (!res.ok) {
      throw new Error((data && data.error) || 'HTTP ' + res.status);
    }
    const streamEndpoint = apiUrl(base, data.streamUrl);
    let lastSeq = 0;
    const dispatchRaw = (rawData) => {
      if (!rawData || typeof rawData !== 'string') return;
      try {
        const parsed = JSON.parse(rawData);
        const ev =
          parsed && parsed.dynamic_state && typeof parsed.dynamic_state.__studioSseEvent === 'string'
            ? JSON.parse(parsed.dynamic_state.__studioSseEvent)
            : parsed;
        if (ev && typeof ev.seq === 'number') {
          if (ev.seq <= lastSeq) return;
          lastSeq = ev.seq;
        }
        handleSseEvent(ev, base);
      } catch {
        // Ignore malformed SSE payload.
      }
    };
    const subFn = getSubscribe();
    if (!subFn) {
      throw new Error('SSE subscribe is unavailable');
    }
    sctx.activeEditUnsub = subFn({
      endpoint: streamEndpoint,
      reconnect: false,
      onEvent: (msg) => dispatchRaw(msg && msg.data),
      onError: (err) => {
        if (readBool('isEditing', false)) {
          handleSseEvent(
            {
              type: 'error',
              seq: lastSeq + 1,
              message: 'Stream disconnected: ' + (err && err.message ? err.message : 'network error'),
            },
            base,
          );
        }
      },
      onClose: () => {
        if (readBool('isEditing', false) && !sctx.activeBridgePatchWait) {
          handleSseEvent({type: 'error', seq: lastSeq + 1, message: 'SSE connection lost'}, base);
        }
      },
    });
  } catch (err) {
    sctx.activeScratchEdit = null;
    batch(() => {
      write('isEditing', false);
      write('editError', err && err.message ? err.message : String(err));
      write('editSteps', [{id: 'err', message: 'Failed to start edit', status: 'error'}]);
    });
  } finally {
    if (bodyBlobId) await releaseBlobSafe(bodyBlobId);
  }
}
