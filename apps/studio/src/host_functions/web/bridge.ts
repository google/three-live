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

import {
  applyCameraRelayPayload,
  captureLiveCamera,
  handleBridgeCaptureRequest,
  syncBookmarkState,
} from './camera.ts';
import {
  aether,
  apiUrl,
  batch,
  ctx,
  isBridgeProjectActive,
  isHostedCrossOrigin,
  isLoopbackUrl,
  normalizeBaseUrl,
  read,
  refreshBridgeSetupUi,
  rt,
  savePref,
  showToast,
  write,
} from './state.ts';

export function closeProjectEvents() {
  if (ctx.activeProjectEvents) {
    try {
      ctx.activeProjectEvents.close();
    } catch {
      // Ignore.
    }
    ctx.activeProjectEvents = null;
  }
}

export function reportPatchFailure(prefix, errMsg) {
  const msg = String(errMsg || 'Fast patch was rejected by viewer');
  write('editError', prefix + ': ' + msg);
  showToast(prefix + ': ' + msg);
}

async function applyGlbOnlyLiveUpdate(ev) {
  try {
    if (ev.reason === 'patch' && !ev.rebuilt && ev.patch && typeof ev.patch === 'object') {
      const r = await rt.dispatchSceneEdit({...ev.patch, autoAccept: true});
      if (!r || !r.applied) {
        reportPatchFailure('Patch error', r && r.error);
      }
    } else if (ev.reason === 'restore') {
      while (ctx.localPatchUndoDepth > 0) {
        const r = await rt.dispatchSceneEdit({op: 'undo'});
        if (!r || !r.applied) break;
      }
      const pending = ev.project && Array.isArray(ev.project.pendingPatches) ? ev.project.pendingPatches : [];
      for (const p of pending) {
        if (!p || typeof p !== 'object') continue;
        const r = await rt.dispatchSceneEdit({...p, autoAccept: true});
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

export function openProjectEvents(base) {
  closeProjectEvents();
  if (!ctx.bridgeCapabilities.has('events') || typeof EventSource !== 'function') return;
  try {
    const es = new EventSource(apiUrl(base, '/events'));
    es.onmessage = (m) => {
      try {
        const ev = JSON.parse(m.data);
        if (!ev || typeof ev !== 'object') return;
        if (ev.type === 'project_updated' && ev.project) {
          if (read('isEditing', false) || ctx.isRestoringVersion || ctx.pendingCompile) return;
          if (!read('hasModel', false) || !isBridgeProjectActive()) return;
          const nextVer = String(ev.versionId || ev.project.activeVersionId || '');
          const curVer = String(read('activeVersionId', ''));
          const nextUrl = ev.project.glbUrl ? apiUrl(base, ev.project.glbUrl) : '';
          const curUrl = String(read('modelUrl', ''));
          if (nextVer && nextVer === curVer && nextUrl === curUrl) return;
          rt.applyProject(ev.project, base, true);
          rt.notifyScriptModalDiskChange(base);
          if (curUrl && nextUrl === curUrl) {
            void applyGlbOnlyLiveUpdate(ev);
          }
          const label = ev.summary || (nextVer ? 'Updated ' + nextVer : 'Scene reloaded');
          showToast('Live reload · ' + label);
        } else if (ev.type === 'camera' && ev.camera && typeof ev.camera === 'object') {
          if (!isBridgeProjectActive() || !read('hasModel', false)) return;
          applyCameraRelayPayload(ev.camera);
        } else if (ev.type === 'capture_request' && typeof ev.requestId === 'string' && ev.requestId) {
          if (!isBridgeProjectActive() || !read('hasModel', false)) return;
          void handleBridgeCaptureRequest(base, ev.requestId, Number(ev.maxDimension) || 768);
        } else if (ev.type === 'bookmarks' && Array.isArray(ev.savedBookmarks)) {
          if (!isBridgeProjectActive()) return;
          batch(() => {
            syncBookmarkState(ctx.sceneBookmarkNames, ev.savedBookmarks);
          });
        } else if (ev.type === 'watch_error' && ev.message) {
          showToast('Watch build failed: ' + String(ev.message));
        }
      } catch {
        // Ignore malformed SSE payload.
      }
    };
    ctx.activeProjectEvents = es;
  } catch {
    // Ignore if EventSource unavailable.
  }
}

export function scheduleBridgeContextSync() {
  if (!isBridgeProjectActive() || !read('hasModel', false) || !ctx.bridgeCapabilities.has('context')) return;
  if (ctx.contextSyncTimer) clearTimeout(ctx.contextSyncTimer);
  ctx.contextSyncTimer = setTimeout(() => {
    ctx.contextSyncTimer = null;
    if (!isBridgeProjectActive() || !read('hasModel', false) || !ctx.bridgeCapabilities.has('context')) return;
    const base = normalizeBaseUrl(read('bridgeUrl', ''));
    const sels = read('selections', []);
    const selection = Array.isArray(sels)
      ? sels
          .map((s) => (typeof s === 'string' ? s : s && (s.mesh || s.name) ? String(s.mesh || s.name) : ''))
          .filter(Boolean)
      : [];
    const lastSel = Array.isArray(sels) && sels.length > 0 ? sels[sels.length - 1] : null;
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
    const cam = captureLiveCamera();
    const nav = String(read('navigation', 'orbit') || '');
    const bm = String(read('activeBookmark', '') || '');
    const camera =
      cam.orbit || cam.target || nav || bm
        ? {
            ...(cam.orbit ? {orbit: cam.orbit} : {}),
            ...(cam.target ? {target: cam.target} : {}),
            ...(nav ? {navigation: nav} : {}),
            ...(bm ? {bookmark: bm} : {}),
          }
        : null;
    const prompt = String(read('promptText', '') || '');
    void fetch(apiUrl(base, '/context'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({selection, hitPoint: lastHit, camera, prompt}),
    }).catch(() => {});
  }, 250);
}

export async function connectBridge(rawUrl, silent, skipProject, navOpts) {
  const base = normalizeBaseUrl(rawUrl !== undefined ? rawUrl : read('bridgeUrl', ''));
  write('bridgeUrl', base);
  refreshBridgeSetupUi(undefined, base);
  try {
    const res = await fetch(apiUrl(base, '/health'), {cache: 'no-store'});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const health = await res.json();
    if (!health || health.ok !== true) throw new Error('Unexpected health response');
    savePref('bridgeUrl', base);
    ctx.bridgeCapabilities = new Set(
      Array.isArray(health.capabilities)
        ? health.capabilities.map((c) => String(c || '').trim()).filter(Boolean)
        : [],
    );
    ctx.bridgePhotorealLabel =
      health.photoreal && typeof health.photoreal === 'object'
        ? String(health.photoreal.label || health.photoreal.model || health.photoreal.provider || '').trim()
        : '';
    ctx.bridgeCyclesLabel =
      health.cycles && typeof health.cycles === 'object'
        ? String(health.cycles.label || health.cycles.provider || '').trim()
        : '';
    const liveWatch = Boolean(health.watch || ctx.bridgeCapabilities.has('live-watch'));
    const preserveDirect = Boolean(silent && String(read('backendMode', 'bridge')) === 'direct');
    batch(() => {
      write('bridgeConnected', true);
      write('bridgeAgent', String(health.agent || ''));
      write('bridgeLiveWatch', liveWatch);
      if (!preserveDirect) write('backendMode', 'bridge');
      write('bridgeError', '');
      if (ctx.bridgeCapabilities.has('auto-frame') && read('backendModalContext', '') === 'auto-frame') {
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('frameAutoError', '');
      }
      const hasRunner = ctx.bridgeCapabilities.has('coding-agent') || Boolean(health.agent);
      const modalCtx = read('backendModalContext', '');
      if (hasRunner && (modalCtx === 'create-media' || modalCtx === 'create-prompt')) {
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('backendModalOpen', false);
      }
    });
    if (!preserveDirect) savePref('backendMode', 'bridge');
    rt.updateBackendStatus();
    openProjectEvents(base);
    scheduleBridgeContextSync();
    if (!skipProject && !read('createModalOpen', false)) {
      const pRes = await fetch(apiUrl(base, '/project'), {cache: 'no-store'});
      if (pRes.ok) {
        const project = await pRes.json();
        rt.applyProject(project, base, false, navOpts);
      }
    }
    if (!silent) {
      showToast('Connected to ' + (health.agent || (liveWatch ? 'Studio Live Watch' : 'Studio bridge')));
    }
    return true;
  } catch (err) {
    closeProjectEvents();
    ctx.bridgeCapabilities = new Set();
    ctx.bridgePhotorealLabel = '';
    ctx.bridgeCyclesLabel = '';
    batch(() => {
      write('bridgeConnected', false);
      write('bridgeAgent', '');
      write('bridgeLiveWatch', false);
      if (!silent) {
        let msg = 'Could not reach bridge: ' + (err && err.message ? err.message : String(err));
        if (isHostedCrossOrigin() && Boolean(base) && isLoopbackUrl(base)) {
          msg +=
            '. Make sure the bridge is started with --cors-origin ' +
            window.location.origin +
            ' (and allow local network access if prompted).';
        }
        write('bridgeError', msg);
      }
    });
    rt.updateBackendStatus();
    return false;
  }
}

export function buildCopyPromptText() {
  const prompt = String(read('promptText', '')).trim();
  const selections = Array.isArray(read('selections', [])) ? read('selections', []) : [];
  const cam = captureLiveCamera();
  const orbit = cam.orbit || String(read('lastCameraOrbit', ''));
  const nav = String(read('navigation', 'orbit'));
  const bm = String(read('activeBookmark', ''));
  const lines = [];
  if (prompt) lines.push(prompt);
  if (selections.length > 0) {
    lines.push('');
    lines.push('Target meshes:');
    for (const s of selections) {
      lines.push(
        '- @' + s.mesh + ' (' + Number(s.hitX).toFixed(3) + ', ' + Number(s.hitY).toFixed(3) + ', ' + Number(s.hitZ).toFixed(3) + ')',
      );
    }
  }
  const camParts = ['mode=' + nav];
  if (orbit) camParts.push('orbit=' + orbit);
  if (bm) camParts.push('bookmark=' + bm);
  lines.push('');
  lines.push('Camera: ' + camParts.join(', '));
  return lines.join('\n').trim();
}

function handleSseEvent(ev, base) {
  if (!ev || typeof ev !== 'object') return;
  const steps = Array.isArray(read('editSteps', [])) ? read('editSteps', []).slice() : [];
  const logs = Array.isArray(read('editLogs', [])) ? read('editLogs', []).slice() : [];

  if (ev.type === 'status') {
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
    }
    steps.push({id: String(ev.seq), message: String(ev.message || 'Working...'), status: 'running'});
    write('editSteps', steps);
  } else if (ev.type === 'log') {
    logs.push(String(ev.line || ''));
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
      ctx.activeBridgePatchWait = rt.dispatchSceneEdit(parsedObj).then(
        (receipt) => ({receipt}),
        (err) => ({err}),
      );
    } else {
      ctx.activeBridgePatchWait = Promise.resolve({
        err: new Error('Invalid patch payload from bridge'),
      });
    }
  } else if (ev.type === 'ready') {
    if (ctx.activeUnsub) {
      ctx.activeUnsub();
      ctx.activeUnsub = null;
    }
    const prevModelUrl = String(read('modelUrl', ''));
    const nextGlbUrl = ev.project && ev.project.glbUrl ? apiUrl(base, ev.project.glbUrl) : '';
    if (ev.project) {
      rt.applyProject(ev.project, base, true);
    }
    const patchWait = ctx.activeBridgePatchWait;
    ctx.activeBridgePatchWait = null;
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
        const curSteps = Array.isArray(read('editSteps', [])) ? read('editSteps', []).slice() : [];
        const receipt = outcome && outcome.receipt;
        if (receipt && receipt.applied) {
          for (let i = 0; i < curSteps.length; i++) {
            if (curSteps[i].status === 'running') curSteps[i] = {...curSteps[i], status: 'done'};
          }
          curSteps.push({id: String(ev.seq), message: String(ev.message || 'Applied fast patch'), status: 'done'});
          batch(() => {
            write('editSteps', curSteps);
            write('isEditing', false);
            write('editError', '');
            write('promptText', '');
          });
          showToast(ev.message || 'Applied fast patch');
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
    } else {
      for (let i = 0; i < steps.length; i++) {
        if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'done'};
      }
      steps.push({id: String(ev.seq), message: String(ev.message || 'Updated'), status: 'done'});
      batch(() => {
        write('editSteps', steps);
        write('isEditing', false);
        write('editError', '');
        write('promptText', '');
      });
      showToast(ev.message || 'Scene updated');
    }
  } else if (ev.type === 'error') {
    ctx.activeBridgePatchWait = null;
    for (let i = 0; i < steps.length; i++) {
      if (steps[i].status === 'running') steps[i] = {...steps[i], status: 'error'};
    }
    steps.push({id: String(ev.seq), message: 'Failed', status: 'error'});
    batch(() => {
      write('editSteps', steps);
      write('isEditing', false);
      write('editError', String(ev.message || 'Edit failed'));
    });
    if (ctx.activeUnsub) {
      ctx.activeUnsub();
      ctx.activeUnsub = null;
    }
  }
}

export async function startBridgeEdit(prompt, selections, mode) {
  rt.cancelDirectMediaBuild(true);
  const base = normalizeBaseUrl(read('bridgeUrl', ''));
  const first = selections[0] || null;
  const cam = captureLiveCamera();
  const payload = {
    prompt,
    selection: selections.map((s) => ({
      mesh: s.mesh,
      nodeIndex: s.nodeIndex,
      hitX: s.hitX,
      hitY: s.hitY,
      hitZ: s.hitZ,
    })),
    hitPoint: first ? {x: first.hitX, y: first.hitY, z: first.hitZ} : null,
    camera: {
      orbit: cam.orbit || String(read('lastCameraOrbit', '')),
      target: cam.target || '',
      navigation: String(read('navigation', 'orbit')),
      bookmark: String(read('activeBookmark', '')),
    },
    mode: mode || 'auto',
  };

  if (ctx.activeUnsub) {
    ctx.activeUnsub();
    ctx.activeUnsub = null;
  }
  ctx.activeBridgePatchWait = null;
  batch(() => {
    write('isEditing', true);
    write('editError', '');
    write('editSteps', [{id: '0', message: 'Starting edit...', status: 'running'}]);
    write('editLogs', []);
  });

  try {
    const res = await fetch(apiUrl(base, '/edit'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error((data && data.error) || 'HTTP ' + res.status);
    }
    const streamEndpoint = apiUrl(base, data.streamUrl);
    let lastSeq = 0;
    const onDelta = (delta) => {
      if (!delta || typeof delta.__studioSseEvent !== 'string') return;
      try {
        const ev = JSON.parse(delta.__studioSseEvent);
        if (ev && typeof ev.seq === 'number') {
          if (ev.seq <= lastSeq) return;
          lastSeq = ev.seq;
        }
        handleSseEvent(ev, base);
      } catch {
        // Ignore malformed SSE payload.
      }
    };
    const subFn = aether() && aether().subscribe;
    if (typeof subFn === 'function') {
      ctx.activeUnsub = subFn('studio-' + data.editId, {
        endpoint: streamEndpoint,
        onStateDelta: onDelta,
        onError: (err) => {
          if (read('isEditing', false)) {
            handleSseEvent({type: 'error', seq: lastSeq + 1, message: 'Stream disconnected: ' + (err && err.message ? err.message : 'network error')}, base);
          }
        },
      });
    } else {
      const es = new EventSource(streamEndpoint);
      es.onmessage = (m) => {
        try {
          const ev = JSON.parse(m.data);
          if (ev && ev.dynamic_state) onDelta(ev.dynamic_state);
          else handleSseEvent(ev, base);
        } catch {
          // Ignore.
        }
      };
      es.onerror = () => {
        if (read('isEditing', false)) {
          handleSseEvent({type: 'error', seq: lastSeq + 1, message: 'SSE connection lost'}, base);
        }
      };
      ctx.activeUnsub = () => es.close();
    }
  } catch (err) {
    batch(() => {
      write('isEditing', false);
      write('editError', err && err.message ? err.message : String(err));
      write('editSteps', [{id: 'err', message: 'Failed to start edit', status: 'error'}]);
    });
  }
}
