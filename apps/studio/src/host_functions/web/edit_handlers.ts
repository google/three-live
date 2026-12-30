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
  buildCopyPromptText,
  closeProjectEvents,
  connectBridge,
  openProjectEvents,
  reportPatchFailure,
  startBridgeEdit,
} from './bridge.ts';
import {captureLiveCamera} from './camera.ts';
import {DIRECT_PROVIDER_DEFAULTS} from './constants.ts';
import {runDirectEdit} from './direct_edit.ts';
import {resolveUndoTargetId, syncLocalVersionsUi} from './history.ts';
import {cancelDirectMediaBuild, dispatchSceneEdit} from './llm_client.ts';
import {syncPhotoStageLayout, updateBackendStatus} from './photo.ts';
import {uploadOrOpenEntries} from './project_open.ts';
import {applyProject} from './project.ts';
import {
  aether,
  apiUrl,
  batch,
  ctx,
  getDirectConfig,
  isAllowedDirectEndpoint,
  isBridgeProjectActive,
  isDirectConfigured,
  normalizeBaseUrl,
  normalizeDirectProvider,
  normalizePhotoProvider,
  normalizeSetupRunner,
  read,
  refreshBridgeSetupUi,
  savePref,
  showToast,
  write,
} from './state.ts';
import {writeClipboardText} from './utils.ts';
import {cancelSafetyReveal} from './viewport.ts';

export const editHandlers = {
  'studio.connect': {
    run: ({args}) => {
      const url = args && args.url !== undefined ? args.url : read('bridgeUrl', '');
      void connectBridge(url, false);
    },
  },
  'studio.setBridgeUrl': {
    run: ({args}) => {
      const raw = args && args.url !== undefined ? String(args.url) : '';
      write('bridgeUrl', raw);
      refreshBridgeSetupUi(undefined, raw);
    },
  },
  'studio.selectBridgeRunner': {
    run: ({args}) => {
      const runner = normalizeSetupRunner(args && args.runner);
      savePref('bridgeSetupRunner', runner);
      refreshBridgeSetupUi(runner);
    },
  },
  'studio.setBackendMode': {
    run: ({args}) => {
      const mode = String((args && args.mode) || 'bridge');
      write('backendModalTab', '');
      write('backendMode', mode);
      savePref('backendMode', mode);
      if (mode === 'offline') {
        closeProjectEvents();
      } else if (mode === 'bridge' && read('bridgeConnected', false)) {
        openProjectEvents(normalizeBaseUrl(read('bridgeUrl', '')));
      }
      updateBackendStatus();
    },
  },
  'studio.selectDirectProvider': {
    run: ({args}) => {
      const provider = normalizeDirectProvider(args && args.provider);
      const def = DIRECT_PROVIDER_DEFAULTS[provider] || DIRECT_PROVIDER_DEFAULTS.gemini;
      batch(() => {
        write('directProvider', provider);
        write('directModel', def.model);
        write('directImageModel', '');
        if (provider !== 'openai-compatible') write('directEndpoint', '');
      });
      updateBackendStatus();
    },
  },
  'studio.saveDirectSettings': {
    run: () => {
      const provider = normalizeDirectProvider(read('directProvider', 'gemini'));
      const endpoint = String(read('directEndpoint', '')).trim();
      if (endpoint && !isAllowedDirectEndpoint(endpoint)) {
        showToast('Endpoint must be https:// or http://localhost');
        return;
      }
      savePref('directProvider', provider);
      savePref('directEndpoint', endpoint);
      savePref('directModel', read('directModel', DIRECT_PROVIDER_DEFAULTS[provider].model));
      savePref('directImageModel', String(read('directImageModel', '')).trim());
      savePref('directApiKey', read('directApiKey', ''));
      write('backendMode', 'direct');
      savePref('backendMode', 'direct');
      const wasAutoFrame = read('backendModalContext', '') === 'auto-frame';
      const wasCreateAi =
        read('backendModalContext', '') === 'create-media' ||
        read('backendModalContext', '') === 'create-prompt';
      const directReady = isDirectConfigured(getDirectConfig());
      batch(() => {
        write('backendModalTab', '');
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('photoError', '');
      });
      updateBackendStatus();
      if (
        ((read('photoOpen', false) || read('photoMode', false)) && read('photoCanPhotoreal', false)) ||
        (wasAutoFrame && directReady) ||
        (wasCreateAi && directReady)
      ) {
        write('backendModalOpen', false);
      }
      if (wasAutoFrame && directReady) {
        write('frameAutoError', '');
      }
      if (read('photoOpen', false)) syncPhotoStageLayout();
      showToast(
        wasAutoFrame && directReady
          ? 'Saved Direct API settings — ready for Auto-frame'
          : 'Saved Direct API settings locally',
      );
    },
  },
  'studio.selectPhotoProvider': {
    run: ({args}) => {
      const provider = normalizePhotoProvider(args && args.provider) || 'gemini';
      batch(() => {
        write('photoProvider', provider);
        write('photoImageModel', '');
      });
      savePref('photoProvider', provider);
      updateBackendStatus();
    },
  },
  'studio.savePhotoAiSettings': {
    run: () => {
      const key = String(read('photoApiKey', '')).trim();
      const model = String(read('photoImageModel', '')).trim();
      const directProv = normalizeDirectProvider(read('directProvider', 'gemini'));
      const rawProv = normalizePhotoProvider(read('photoProvider', ''));
      const provider = key ? rawProv || (directProv === 'openai' ? 'openai' : 'gemini') : '';
      write('photoProvider', provider);
      savePref('photoProvider', provider);
      savePref('photoImageModel', model);
      savePref('photoApiKey', key);
      // Intentionally preserve `backendMode` so saving Image AI settings never
      // disconnects or alters the Edit pane's active backend (e.g. Local Bridge).
      updateBackendStatus();
      write('photoError', '');
      if ((read('photoOpen', false) || read('photoMode', false)) && read('photoCanPhotoreal', false)) {
        batch(() => {
          write('backendModalTab', '');
          write('backendModalNotice', '');
          write('backendModalContext', '');
          write('backendModalOpen', false);
        });
      }
      if (read('photoOpen', false)) syncPhotoStageLayout();
      showToast(key ? 'Saved Photo Image AI settings locally' : 'Cleared dedicated Photo Image AI key');
    },
  },
  'studio.setEditSpeedMode': {
    run: ({args}) => {
      const raw = String((args && args.mode) || 'auto').toLowerCase();
      const mode = raw === 'fast' || raw === 'full' ? raw : 'auto';
      write('editSpeedMode', mode);
      savePref('editSpeedMode', mode);
    },
  },
  'studio.clearPendingImage': {
    run: () => {
      ctx.pendingImage = null;
      ctx.pendingMediaJob = null;
      write('directPendingImage', '');
    },
  },
  'studio.onEditResult': {
    run: ({args}) => {
      const receipt = args || {};
      if (typeof receipt.undoDepth === 'number' && receipt.undoDepth >= 0) {
        ctx.localPatchUndoDepth = receipt.undoDepth;
        const versions = Array.isArray(read('versions', [])) ? read('versions', []) : [];
        write('canUndo', Boolean(resolveUndoTargetId(versions)) || ctx.localPatchUndoDepth > 0);
      }
      if (ctx.pendingEditPromise) {
        const pending = ctx.pendingEditPromise;
        ctx.pendingEditPromise = null;
        pending.resolve(receipt);
      } else if (receipt.op && receipt.op !== 'undo') {
        if (receipt.applied) {
          showToast('Patch applied (' + receipt.op + ')');
        } else if (receipt.error) {
          reportPatchFailure('Patch error', receipt.error);
        }
      }
    },
  },
  'studio.pickFiles': {
    run: async ({args}) => {
      const mode = String((args && args.mode) || 'all');
      const mimeTypes =
        mode === 'model'
          ? ['.glb', '.gltf', '.js', '.mjs', '.bin', 'model/gltf-binary', 'model/gltf+json', 'text/javascript', 'image/*']
          : mode === 'source'
            ? ['.js', '.mjs', 'application/javascript', 'text/javascript']
            : mode === 'reference'
              ? ['.pdf', 'application/pdf', 'image/*']
              : ['.glb', '.gltf', '.js', '.mjs', '.bin', '.pdf', 'image/*', 'model/gltf-binary', 'application/pdf'];
      const picker = aether() && aether().device && aether().device.showFilePicker;
      if (typeof picker !== 'function') {
        showToast('File picker unavailable');
        return;
      }
      try {
        const res = await picker({mimeTypes, multiple: true});
        if (res && res.status === 'picked' && Array.isArray(res.files) && res.files.length > 0) {
          await uploadOrOpenEntries(res.files);
        }
      } catch (err) {
        showToast('File picker error: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },
  'studio.sendEdit': {
    run: async () => {
      const prompt = String(read('promptText', '')).trim();
      if (!prompt) return;
      if (read('isEditing', false)) return;
      const connected = Boolean(read('bridgeConnected', false));
      const bridgeActive = isBridgeProjectActive();
      const mode = String(read('backendMode', 'bridge'));
      const selections = Array.isArray(read('selections', [])) ? read('selections', []) : [];
      const speedMode = String(read('editSpeedMode', 'auto'));
      if (mode === 'direct') {
        await runDirectEdit(prompt, selections, speedMode);
        return;
      }
      if (mode !== 'bridge' || !bridgeActive) {
        write('backendModalOpen', true);
        showToast(
          connected && !bridgeActive
            ? 'Demo scenes are local — switch to Direct API to edit, or reopen your Bridge project.'
            : 'Connect a bridge, configure Direct API, or use Copy Prompt.',
        );
        return;
      }
      await startBridgeEdit(prompt, selections, speedMode === 'fast' ? 'patch' : speedMode);
    },
  },
  'studio.restoreVersion': {
    run: async ({args}) => {
      cancelDirectMediaBuild(true);
      const versionId = String((args && args.versionId) || '');
      write('historyOpen', false);
      if (!versionId) return;
      if (!isBridgeProjectActive()) {
        const rec = ctx.localVersions.find((v) => v.id === versionId);
        if (!rec) return;
        const targetPatches = Array.isArray(rec.patches) ? rec.patches : [];
        const targetKeys = targetPatches.map((p) => JSON.stringify(p));
        const prevKeys = ctx.activeLocalPatches;
        const sameBase = rec.baseCode === ctx.activeLocalBaseCode;
        const isPrefix = (shorter, longer) =>
          shorter.length <= longer.length && shorter.every((v, i) => v === longer[i]);

        const reloadBaseAndReplay = async (codeStr) => {
          cancelSafetyReveal();
          const cam = captureLiveCamera();
          ctx.activeDirectSource = codeStr;
          const tl = document.querySelector('three-live');
          if (tl && typeof tl.executeScript === 'function') {
            if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
            await tl.executeScript(codeStr);
            ctx.localPatchUndoDepth = 0;
            for (const p of targetPatches) {
              const r = await dispatchSceneEdit({...p, autoAccept: true});
              if (!r || !r.applied) break;
            }
          } else {
            ctx.localPatchUndoDepth = 0;
            ctx.queuedReplayPatches = targetPatches.slice();
            write('inlineCode', codeStr);
          }
          batch(() => {
            if (cam.orbit) write('pinnedCameraOrbit', cam.orbit);
            if (cam.target) write('pinnedCameraTarget', cam.target);
          });
        };

        if (sameBase) {
          if (isPrefix(targetKeys, prevKeys) && ctx.localPatchUndoDepth >= prevKeys.length - targetKeys.length) {
            const stepsBack = prevKeys.length - targetKeys.length;
            for (let i = 0; i < stepsBack; i++) {
              await dispatchSceneEdit({op: 'undo'});
            }
          } else if (isPrefix(prevKeys, targetKeys) && ctx.localPatchUndoDepth === prevKeys.length) {
            for (let i = prevKeys.length; i < targetPatches.length; i++) {
              const r = await dispatchSceneEdit({...targetPatches[i], autoAccept: true});
              if (!r || !r.applied) break;
            }
          } else if (ctx.localPatchUndoDepth >= prevKeys.length) {
            while (ctx.localPatchUndoDepth > 0) {
              const r = await dispatchSceneEdit({op: 'undo'});
              if (!r || !r.applied) break;
            }
            for (const p of targetPatches) {
              const r = await dispatchSceneEdit({...p, autoAccept: true});
              if (!r || !r.applied) break;
            }
          } else if (typeof rec.baseCode === 'string') {
            await reloadBaseAndReplay(rec.baseCode);
          }
        } else if (typeof rec.baseCode === 'string') {
          await reloadBaseAndReplay(rec.baseCode);
        }
        ctx.activeLocalBaseCode = rec.baseCode;
        ctx.activeLocalPatches = targetKeys;
        syncLocalVersionsUi(rec.id);
        showToast('Restored ' + rec.id);
        return;
      }
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const prevUrl = String(read('modelUrl', ''));
      ctx.isRestoringVersion = true;
      try {
        const res = await fetch(apiUrl(base, '/versions/' + encodeURIComponent(versionId) + '/restore'), {
          method: 'POST',
        });
        const data = await res.json();
        if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
        if (data && data.project) {
          const nextUrl = data.project.glbUrl ? apiUrl(base, data.project.glbUrl) : '';
          let replayErr = '';
          if (nextUrl === prevUrl) {
            const targetPending = Array.isArray(data.project.pendingPatches) ? data.project.pendingPatches : [];
            const targetKeys = targetPending.map((p) => JSON.stringify(p));
            const prevKeys = ctx.activeBridgePendingPatches;
            const isPrefix = (shorter, longer) =>
              shorter.length <= longer.length && shorter.every((v, i) => v === longer[i]);
            if (isPrefix(targetKeys, prevKeys) && ctx.localPatchUndoDepth >= prevKeys.length - targetKeys.length) {
              const stepsBack = prevKeys.length - targetKeys.length;
              for (let i = 0; i < stepsBack; i++) {
                await dispatchSceneEdit({op: 'undo'});
              }
            } else if (isPrefix(prevKeys, targetKeys) && ctx.localPatchUndoDepth === prevKeys.length) {
              for (let i = prevKeys.length; i < targetPending.length; i++) {
                const r = await dispatchSceneEdit({...targetPending[i], autoAccept: true});
                if (!r || !r.applied) {
                  replayErr = (r && r.error) || 'Failed to apply saved patch';
                  break;
                }
              }
            } else {
              while (ctx.localPatchUndoDepth > 0) {
                const r = await dispatchSceneEdit({op: 'undo'});
                if (!r || !r.applied) break;
              }
              for (const p of targetPending) {
                const r = await dispatchSceneEdit({...p, autoAccept: true});
                if (!r || !r.applied) {
                  replayErr = (r && r.error) || 'Failed to apply saved patch';
                  break;
                }
              }
            }
          }
          applyProject(data.project, base, true);
          if (replayErr) {
            reportPatchFailure('Patch replay failed', replayErr);
            return;
          }
        }
        showToast('Restored ' + versionId);
      } catch (err) {
        showToast('Restore failed: ' + (err && err.message ? err.message : String(err)));
      } finally {
        ctx.isRestoringVersion = false;
      }
    },
  },
  'studio.undoVersion': {
    run: async () => {
      write('historyOpen', false);
      const versions = Array.isArray(read('versions', [])) ? read('versions', []) : [];
      const targetId = resolveUndoTargetId(versions);
      if (targetId) {
        const fn = aether() && aether().host;
        if (typeof fn === 'function') {
          fn('studio.restoreVersion', {versionId: targetId});
        }
        return;
      }
      if (!isBridgeProjectActive() && ctx.localPatchUndoDepth > 0) {
        try {
          await dispatchSceneEdit({op: 'undo'});
          showToast('Undid last patch');
        } catch (err) {
          showToast('Undo failed: ' + (err && err.message ? err.message : String(err)));
        }
      }
    },
  },
  'studio.copyPrompt': {
    run: async () => {
      const text = buildCopyPromptText();
      if (!text) return;
      try {
        await writeClipboardText(text);
        showToast('Copied context prompt');
      } catch {
        showToast('Could not write to clipboard');
      }
    },
  },
  'studio.openUrl': {
    run: ({args}) => {
      const url = String((args && args.url) || '');
      if (!url) return;
      if (args && args.download) {
        const link = document.createElement('a');
        link.href = url;
        link.download = String(args.filename || '');
        document.body.appendChild(link);
        link.click();
        link.remove();
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    },
  },
};
