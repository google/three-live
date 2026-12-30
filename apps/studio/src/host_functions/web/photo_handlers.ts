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
  exitPhotoMode,
  openAutoFrameBackendModal,
  reframePhoto,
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
  'studio.enterPhotoMode': {
    run: () => {
      if (!read('hasModel', false)) {
        showToast('Open a model before opening Photo mode');
        return;
      }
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
        write('photoMode', true);
        write('photoOpen', false);
        write('photoOrientation', orient);
        write('photoCanNativeShare', canShare);
        write('layersOpen', false);
        write('sunOpen', false);
        write('frameOpen', false);
        write('frameSaveOpen', false);
        write('frameAutoError', '');
        write('photoError', '');
      });
      updateBackendStatus();
      syncPhotoStageLayout(0, 0);
    },
  },
  'studio.reframePhoto': {
    run: () => {
      reframePhoto();
    },
  },
  'studio.exitPhotoMode': {
    run: () => {
      exitPhotoMode();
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
  'studio.setPhotoOrientation': {
    run: async ({args}) => {
      const raw = args && args.orientation !== undefined ? String(args.orientation) : '';
      const next = resolvePhotoCaptureOrientation(raw);
      if (
        String(read('photoOrientation', '')) === next &&
        read('photoOpen', false) &&
        !read('photoBusy', false)
      ) {
        return;
      }
      if (read('photoOpen', false) && read('hasModel', false)) {
        await startPhotoCapture(next, true);
      } else {
        write('photoOrientation', next);
        syncPhotoStageLayout(0, 0);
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
  'studio.openPhotoAiSettings': {
    run: () => {
      // Reuse the single AI Backend dialog on top of Photo Preview without
      // closing the captured photo or changing the Edit pane's `backendMode`.
      batch(() => {
        write('backendModalTab', '');
        write('backendModalNotice', '');
        write('backendModalContext', '');
        write('photoSettingsOpen', true);
        write('backendModalOpen', true);
      });
      updateBackendStatus();
    },
  },
  'studio.openAutoFrameAiSettings': {
    run: () => {
      // Open the single AI Backend dialog without changing live or persisted
      // `backendMode` (so dismissing preserves Bridge/Offline).
      openAutoFrameBackendModal();
    },
  },
  'studio.dismissPhotoError': {
    run: () => {
      batch(() => {
        write('photoError', '');
        write('photoErrorSource', '');
      });
      if (read('photoOpen', false)) syncPhotoStageLayout();
    },
  },
};
