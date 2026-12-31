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

import {PUBLIC_STUDIO_URL} from './constants.ts';
import {resolveCurrentSource} from './llm_client.ts';
import {browserHasLiveAr, buildShareUrl, qrDataUrl, shareBaseUrl} from './qr.ts';
import {applyRoomPreview, clearRoomPreview} from './room_preview.ts';
import {batch, ctx, read, showToast, write} from './state.ts';
import {downloadTextScript, triggerBlobDownload} from './utils.ts';
import {viewportElement} from './viewport.ts';

export async function exportModelWeb(format, slug) {
  const fmt = String(format || 'glb').trim().toLowerCase();
  const baseSlug = String(slug || 'scene') || 'scene';
  if (fmt === 'js') {
    const code = await resolveCurrentSource();
    if (!code || !code.trim()) {
      showToast('No scene script available to download');
      return;
    }
    const rawEntry = String(read('entryFile', '')).trim();
    const fn = (rawEntry ? rawEntry.split('/').pop() : '') || baseSlug + '.js';
    downloadTextScript(code, fn);
    return;
  }
  const tl = document.querySelector('three-live');
  if (!tl) {
    showToast('3D viewer is still initializing');
    return;
  }
  if (fmt === 'glb') {
    if (typeof tl.exportScene !== 'function') {
      showToast('GLB export unavailable');
      return;
    }
    showToast('Exporting ' + baseSlug + '.glb...');
    const blob = await tl.exportScene({binary: true});
    triggerBlobDownload(URL.createObjectURL(blob), baseSlug + '.glb', true);
    showToast('Exported ' + baseSlug + '.glb');
  } else if (fmt === 'usdz') {
    showToast('Exporting ' + baseSlug + '.usdz...');
    let url = '';
    if (typeof tl.prepareUSDZ === 'function') {
      url = await tl.prepareUSDZ();
    }
    if (!url) {
      const createUsdz = window.ThreeLiveBundle && window.ThreeLiveBundle.createUSDZBlob;
      if (typeof createUsdz !== 'function' || typeof tl.exportScene !== 'function') {
        showToast('USDZ export unavailable');
        return;
      }
      const raw = typeof tl.getLoadedModel === 'function' ? tl.getLoadedModel() : null;
      const src = raw || (await (await tl.exportScene({binary: true})).arrayBuffer());
      url = URL.createObjectURL(createUsdz(src));
    }
    triggerBlobDownload(url, baseSlug + '.usdz', true);
    showToast('Exported ' + baseSlug + '.usdz');
  } else {
    showToast('Unsupported export format: ' + fmt);
  }
}

export async function arPreflightWeb() {
  const tl = document.querySelector('three-live');
  if (!tl || typeof tl.activateAR !== 'function') {
    return {blockedMessage: 'AR is unavailable on this device', durationMs: 4000};
  }
  if (/Android/i.test(navigator.userAgent || '') && !(await browserHasLiveAr())) {
    if (!/^https?:/i.test(String(read('modelUrl', '')))) {
      return {
        blockedMessage:
          'This browser says AR is not available. Install or update Google Play Services for AR, then reload in Chrome. Work profiles may block it.',
        durationMs: 9000,
      };
    }
  }
  tl.setAttribute('ar', '');
  return {ok: true};
}

export const sceneHandlers = {
  'studio.openOnPhone': {
    run: async () => {
      if (Boolean(read('phoneQrOpen', false))) {
        write('phoneQrOpen', false);
        return;
      }
      // A phone cannot reach this computer's localhost.
      const host = window.location ? window.location.hostname : '';
      const base = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(host) ? PUBLIC_STUDIO_URL : shareBaseUrl();
      let qr = '';
      let note = '';
      try {
        const link = await buildShareUrl(base);
        if (!link) {
          note = 'This model is a file on your computer, so a phone cannot open it from a link. Open the file in Studio on your phone instead.';
        } else {
          qr = qrDataUrl(link.url);
          note = qr
            ? 'Point your phone camera at the code, then tap View in AR.'
            : 'This scene is too long for a QR code. Copy the link from the Project tab and send it to your phone.';
          if (qr && ctx.localPatchUndoDepth > 0) note += ' Fast patches are not included.';
        }
      } catch (err) {
        note = 'Could not make a link: ' + (err && err.message ? err.message : String(err));
      }
      batch(() => {
        write('phoneQr', qr);
        write('phoneQrNote', note);
        write('phoneQrOpen', true);
      });
    },
  },
  'studio.setRoomPreview': {
    run: async ({args}) => {
      if (args && args.on) {
        if (viewportElement()?.viewer?.bounds) await applyRoomPreview();
      } else {
        write('roomPreview', false);
        write('roomBusy', false);
        clearRoomPreview();
      }
    },
  },
};
