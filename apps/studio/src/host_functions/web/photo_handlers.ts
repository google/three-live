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
  applyCapturedPhotoBlob,
  resolvePhotoCapability,
  resolvePhotoCaptureOrientation,
  saveCurrentPhoto,
  shareCurrentPhoto,
  startPhotoCapture,
  syncPhotoStageLayout,
  updateBackendStatus,
} from './photo.ts';
import {runCyclesRender, runPhotorealRender} from './photoreal.ts';
import {batch, ctx, isBridgeProjectActive, read, showToast, write} from './state.ts';
import {clearSelection} from './viewport.ts';

export const photoHandlers = {
  'studio.host.photo': {
    run: async ({args}) => {
      const a = args || {};
      const op = String(a.op || '');
      if (op === 'enter') {
        const orient = resolvePhotoCaptureOrientation(undefined);
        let canShare = false;
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' && typeof File === 'function') {
            canShare = Boolean(navigator.canShare({files: [new File([new Uint8Array(1)], 'photo.png', {type: 'image/png'})]}));
          }
        } catch {
          canShare = false;
        }
        batch(() => {
          write('photoOrientation', orient);
          write('photoCanNativeShare', canShare);
        });
        updateBackendStatus();
        syncPhotoStageLayout(0, 0);
        return {ok: true};
      }
      if (op === 'reframe') {
        ctx.photoCaptureGen += 1;
        ctx.photoRenderGen += 1;
        syncPhotoStageLayout(0, 0);
        return {ok: true};
      }
      if (op === 'exit') {
        ctx.frameAutoGen += 1;
        if (ctx.frameAutoAbort) {
          try { ctx.frameAutoAbort.abort(); } catch { /* ignore */ }
          ctx.frameAutoAbort = null;
        }
        ctx.photoCaptureGen += 1;
        ctx.photoRenderGen += 1;
        return {ok: true};
      }
      if (op === 'setOrientation') {
        const raw = typeof a.orientation === 'string' && a.orientation ? a.orientation : undefined;
        const next = resolvePhotoCaptureOrientation(raw);
        if (String(read('photoOrientation', '')) === next && read('photoOpen', false) && !read('photoBusy', false)) {
          return {ok: true};
        }
        if (a.recapture) {
          await startPhotoCapture(next, true);
        } else {
          write('photoOrientation', next);
          syncPhotoStageLayout(0, 0);
        }
        return {ok: true};
      }
      if (op === 'syncStage') {
        syncPhotoStageLayout();
        return {ok: true};
      }
      if (op === 'startCapture') {
        void startPhotoCapture(undefined);
        return {ok: true};
      }
      return {ok: false};
    },
  },
  'studio.shootPhoto': {
    run: async ({args}) => {
      if (!read('hasModel', false)) {
        showToast('Open a model before capturing a photo');
        return;
      }
      if (read('photoBusy', false) || read('photoRendering', false) || read('frameAutoBusy', false)) return;
      const action = String((args && args.action) || 'photoreal').trim().toLowerCase();
      if (action === 'photoreal') {
        updateBackendStatus();
        const cap = resolvePhotoCapability();
        if (!cap.canPhotoreal) {
          if (String(read('backendMode', 'bridge')).trim().toLowerCase() === 'offline') {
            showToast('Switch out of Offline mode in AI settings to render photoreal');
          }
          batch(() => {
            write('backendModalTab', '');
            write('backendModalNotice', '');
            write('backendModalContext', '');
            write('photoSettingsOpen', true);
            write('backendModalOpen', true);
          });
          return;
        }
      }
      if (action === 'cycles') {
        updateBackendStatus();
        if (!Boolean(read('bridgeConnected', false)) || !ctx.bridgeCapabilities.has('cycles')) {
          showToast('Start the local bridge with --blender-bin blender to render with Cycles');
          return;
        }
        if (!isBridgeProjectActive()) {
          showToast('Cycles rendering requires an active bridge project');
          return;
        }
      }
      clearSelection();
      batch(() => {
        write('frameOpen', false);
        write('frameSaveOpen', false);
        write('sunOpen', false);
        write('frameAutoError', '');
      });
      const opensOverlay = action === 'photoreal' || action === 'cycles';
      const ok = await startPhotoCapture(undefined, opensOverlay);
      if (!ok) {
        if (opensOverlay && read('photoMode', false)) {
          write('photoOpen', false);
        }
        return;
      }
      if (action === 'photoreal') {
        await runPhotorealRender({tweak: '', prompt: String(read('photoScenePrompt', '') || '')});
      } else if (action === 'cycles') {
        await runCyclesRender();
      } else if (action === 'save') {
        await saveCurrentPhoto('3d');
      } else if (action === 'share') {
        await shareCurrentPhoto('3d');
      }
    },
  },
  'studio.onPhotoCaptured': {
    run: async ({args}) => {
      const ev = args || {};
      const gen = ctx.photoCaptureGen;
      if (ev.error) {
        write('photoBusy', false);
        showToast('Photo capture failed: ' + String(ev.error));
        return;
      }
      const filePath = String(ev.filePath || '').trim();
      if (!filePath) {
        write('photoBusy', false);
        return;
      }
      try {
        const res = await fetch(filePath);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const blob = await res.blob();
        if (gen !== ctx.photoCaptureGen) return;
        let visibleNames = [];
        try {
          if (typeof ev.visibleNamesJson === 'string' && ev.visibleNamesJson) {
            visibleNames = JSON.parse(ev.visibleNamesJson);
          }
        } catch {
          // Ignore.
        }
        const fov = Number(ev.fovDeg);
        await applyCapturedPhotoBlob(blob, gen, Number.isFinite(fov) && fov > 0 ? fov : undefined, visibleNames);
      } catch (err) {
        if (gen !== ctx.photoCaptureGen) return;
        write('photoBusy', false);
        showToast('Photo load failed: ' + (err && err.message ? err.message : String(err)));
      }
    },
  },
  'studio.photorealRender': {
    run: async ({args}) => {
      await runPhotorealRender(args);
    },
  },
  'studio.renderCycles': {
    run: async ({args}) => {
      await runCyclesRender(args);
    },
  },
  'studio.savePhoto': {
    run: async ({args}) => {
      await saveCurrentPhoto(args && args.variant);
    },
  },
  'studio.sharePhoto': {
    run: async ({args}) => {
      await shareCurrentPhoto(args && args.variant);
    },
  },
};
