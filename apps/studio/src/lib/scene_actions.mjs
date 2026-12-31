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
 * Shared AR launch, model export dispatch (`threeLive.exportModel` +
 * `studio.host.files.save` via `A5`/`A7`), and validated URL opening across
 * Web, Android, and iOS.
 */

import {resolveCurrentSource} from './direct_edit.mjs';
import {writeTextToBlob} from './llm_prompts.mjs';
import {
  asStr,
  callHost,
  isBridgeProjectActive,
  readArray,
  readBool,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
} from './studio_store.mjs';
import {fitsHostJson, normalizeBaseUrl, parseHttpUrl} from './url_utils.mjs';

export function slugifyFilename(raw, fallback = 'scene') {
  const s = asStr(raw, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || fallback;
}

export function openUrl(args) {
  const a = args || {};
  const rawInput = asStr(a.url, '');
  if (/[\x00-\x1f\x7f\\]/.test(rawInput)) return false;
  const raw = rawInput.trim();
  if (!raw || raw.startsWith('//')) return false;
  const base =
    sctx.platform === 'web'
      ? sctx.baseHref || sctx.href
      : normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
  const parsed = parseHttpUrl(raw, base || undefined);
  if (!parsed) return false;
  void callHost('studio.host.openUrl', {
    url: parsed.href,
    download: Boolean(a.download),
    filename: asStr(a.filename, ''),
  }).catch(() => {});
  return true;
}

export async function exportModel(rawFormat) {
  const format = asStr(rawFormat, 'glb').trim().toLowerCase() || 'glb';
  if (!readBool('hasModel', false)) {
    showToast('Open a model before exporting');
    return;
  }
  const slug = slugifyFilename(
    readStr('title', '') || readStr('modelFile', '') || readStr('entryFile', ''),
    'scene',
  );
  if (format === 'js') {
    let srcInfo = null;
    let tempBlobId = '';
    try {
      srcInfo = await resolveCurrentSource();
      const code = asStr(srcInfo && srcInfo.code, '');
      const srcBlobId = asStr(srcInfo && srcInfo.blobId, '');
      if (!code.trim() && !srcBlobId) {
        showToast('No scene script available to download');
        return;
      }
      const rawEntry = readStr('entryFile', '').trim();
      const fn = (rawEntry ? rawEntry.split('/').pop() : '') || slug + '.js';
      const mimeType = 'text/javascript;charset=utf-8';
      let payload;
      if (srcBlobId) {
        payload = {blobId: srcBlobId, filename: fn, mimeType};
      } else {
        const inlinePayload = {text: code, filename: fn, mimeType};
        if (fitsHostJson(inlinePayload)) {
          payload = inlinePayload;
        } else {
          tempBlobId = await writeTextToBlob(code, 'text/javascript', fn);
          payload = {blobId: tempBlobId, filename: fn, mimeType};
        }
      }
      await callHost('studio.host.files.save', payload);
    } catch (err) {
      showToast('Export failed: ' + asStr(err && err.message, String(err)));
    } finally {
      if (tempBlobId) await releaseBlobSafe(tempBlobId);
      if (srcInfo && srcInfo.owned && srcInfo.blobId) await releaseBlobSafe(srcInfo.blobId);
    }
    return;
  }
  if (format !== 'glb' && format !== 'usdz') {
    showToast('Unsupported export format: ' + format);
    return;
  }
  if (sctx.platform === 'web') {
    const primaryUrl = readStr('primaryGlbExportUrl', '').trim();
    if (format === 'glb' && primaryUrl) {
      const fn = readStr('modelFile', '').trim() || slug + '.glb';
      if (openUrl({url: primaryUrl, download: true, filename: fn})) {
        showToast('Downloading ' + fn);
      }
      return;
    }
  } else if (isBridgeProjectActive()) {
    const exportsList = readArray('exportsList');
    let matchUrl = '';
    for (let i = 0; i < exportsList.length; i++) {
      const ex = exportsList[i];
      const fn = asStr(ex && ex.filename, '').toLowerCase();
      if (fn.endsWith('.' + format)) {
        matchUrl = asStr(ex && ex.url, '');
        break;
      }
    }
    if (!matchUrl && format === 'glb') {
      matchUrl = readStr('modelUrl', '');
    }
    if (matchUrl && openUrl({url: matchUrl})) return;
  }

  const filename = slug + '.' + format;
  const fallbackMime = format === 'usdz' ? 'model/vnd.usdz+zip' : 'model/gltf-binary';
  showToast('Exporting ' + filename + '...');
  let blobId = '';
  try {
    const exported = await callHost('threeLive.exportModel', {format});
    blobId = asStr(exported && exported.blobId, '').trim();
    if (!blobId) throw new Error('Export returned no file data');
    const saved = await callHost('studio.host.files.save', {
      blobId,
      filename,
      mimeType: asStr(exported && exported.mimeType, fallbackMime) || fallbackMime,
      toastPrefix: 'Exported ',
    });
    if (saved && saved.error) {
      throw new Error(asStr(saved.error, 'Save failed'));
    }
  } catch (err) {
    showToast('Export failed: ' + ((err && err.message) || String(err)));
  } finally {
    if (blobId) await releaseBlobSafe(blobId);
  }
}

export async function activateAR() {
  if (sctx.platform === 'web') {
    const pre = await callHost('studio.host.viewport', {op: 'arPreflight'}).catch(() => null);
    if (pre && pre.blockedMessage) {
      showToast(asStr(pre.blockedMessage, 'AR is unavailable on this device'), Number(pre.durationMs) || 9000);
      return;
    }
  }
  try {
    const res = await callHost('threeLive.activateAR', {});
    if (res && res.supported === false) {
      if (sctx.platform === 'android') {
        showToast('Use the AR button in the viewport to launch Scene Viewer');
      } else if (sctx.platform === 'ios') {
        showToast('Use the AR button in the viewport to launch Quick Look');
      } else {
        showToast('AR is unavailable on this device');
      }
      return;
    }
    if (res && res.activated === false) {
      showToast(asStr(res.reason || res.error || res.status, 'AR session did not start'));
    }
  } catch (err) {
    if (sctx.platform === 'android') {
      showToast('Use the AR button in the viewport to launch Scene Viewer');
    } else if (sctx.platform === 'ios') {
      showToast('Use the AR button in the viewport to launch Quick Look');
    } else {
      showToast('AR unavailable: ' + ((err && err.message) || String(err)));
    }
  }
}

export async function setRoomPreview(args) {
  const on = Boolean(args && args.on);
  await callHost('studio.host.roomPreview.set', {on}).catch(() => {});
}
