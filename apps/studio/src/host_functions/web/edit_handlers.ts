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
  reportPatchFailure,
  startBridgeEdit,
} from './bridge.ts';
import {DIRECT_PROVIDER_DEFAULTS} from './constants.ts';
import {runDirectEdit} from './direct_edit.ts';
import {resolveUndoTargetId} from './history.ts';
import {syncPhotoStageLayout, updateBackendStatus} from './photo.ts';
import {uploadOrOpenEntries} from './project_open.ts';
import {
  aether,
  batch,
  ctx,
  getDirectConfig,
  isAllowedDirectEndpoint,
  isBridgeProjectActive,
  isDirectConfigured,
  normalizeDirectProvider,
  normalizePhotoProvider,
  read,
  savePref,
  showToast,
  write,
} from './state.ts';
import {sanitizeSaveFilename} from './utils.ts';

export const editHandlers = {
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
  'studio.host.openUrl': {
    run: ({args}) => {
      const rawUrl = String((args && args.url) || '');
      if (/[\x00-\x1f\x7f\\]/.test(rawUrl)) return {ok: false};
      const url = rawUrl.trim();
      if (!url || !/^https?:\/\//i.test(url)) return {ok: false};
      const afterScheme = url.slice(url.indexOf('://') + 3);
      const authEnd = afterScheme.search(/[/?#]/);
      const authority = authEnd >= 0 ? afterScheme.slice(0, authEnd) : afterScheme;
      if (!authority || authority.includes('@')) return {ok: false};
      if (args && args.download) {
        const link = document.createElement('a');
        link.href = url;
        link.rel = 'noopener noreferrer';
        const rawFn = String(args.filename || '');
        link.download = rawFn ? sanitizeSaveFilename(rawFn, 'download') : '';
        document.body.appendChild(link);
        link.click();
        link.remove();
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      return {ok: true};
    },
  },
};
