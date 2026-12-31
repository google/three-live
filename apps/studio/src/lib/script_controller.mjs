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
 * Shared Scene Script modal controller (open, close, reload from disk,
 * disk-change polling, recompile, and download) across Web, Android, and iOS.
 */

import {
  asStr,
  batch,
  callHost,
  getFetch,
  isBridgeProjectActive,
  nowMs,
  readBool,
  readStr,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {apiUrl, fitsUtf8Bytes, normalizeBaseUrl} from './url_utils.mjs';

const MAX_MOBILE_SCRIPT_BYTES = 240_000;
const MAX_MOBILE_HOST_ARGS_BYTES = 256 * 1024 - 2048;

function encodeBridgeRelPath(rel) {
  return asStr(rel, '').replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
}

function sanitizeDownloadName(raw) {
  const leaf = (asStr(raw, '').replace(/\\/g, '/').split('/').pop() || 'scene.js').trim();
  if (!leaf || leaf === '.' || leaf === '..') return 'scene.js';
  return leaf.replace(/[\x00-\x1f\x7f]/g, '_');
}

export async function openScriptModal(args) {
  const a = args || {};
  const reqGen = ++sctx.scriptModalReqGen;
  const requested = asStr(a.path, readStr('entryFile', '')).trim();
  const bridgeActive = isBridgeProjectActive();
  const isBridgeScript = Boolean(bridgeActive && requested);
  batch(() => {
    write('scriptModalPath', requested || 'scene.js');
    write('scriptModalIsBridge', isBridgeScript);
    write('scriptModalDiskChanged', false);
    write('scriptModalError', '');
    write('scriptModalBusy', false);
    write('scriptModalOpen', true);
  });

  if (isBridgeScript) {
    write('scriptModalLoading', true);
    const fetchFn = getFetch();
    try {
      if (!fetchFn) throw new Error('Network unavailable');
      const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
      const res = await fetchFn(apiUrl(base, '/files/' + encodeBridgeRelPath(requested)), {
        cache: 'no-store',
      });
      if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'error'));
      const text = await res.text();
      if (
        reqGen !== sctx.scriptModalReqGen ||
        !readBool('scriptModalOpen', false) ||
        readStr('scriptModalPath', '').trim() !== requested
      ) {
        return;
      }
      if (sctx.platform !== 'web' && !fitsUtf8Bytes(text, MAX_MOBILE_SCRIPT_BYTES)) {
        batch(() => {
          write('scriptModalCode', '');
          write('scriptModalOriginal', '');
          write('scriptModalLoading', false);
          write('scriptModalError', 'Script is too large to open in the editor on mobile (> 240 KB).');
        });
        return;
      }
      batch(() => {
        write('scriptModalCode', text);
        write('scriptModalOriginal', text);
        write('scriptModalLoading', false);
      });
    } catch (err) {
      if (reqGen !== sctx.scriptModalReqGen || !readBool('scriptModalOpen', false)) return;
      batch(() => {
        write('scriptModalCode', '');
        write('scriptModalOriginal', '');
        write('scriptModalLoading', false);
        write('scriptModalError', 'Failed to load ' + requested + ': ' + ((err && err.message) || String(err)));
      });
    }
    return;
  }

  let code = '';
  const meta = await callHost('studio.host.openScene', {op: 'shareMeta'}).catch(() => null);
  if (reqGen !== sctx.scriptModalReqGen || !readBool('scriptModalOpen', false)) return;
  if (meta && typeof meta.activeDirectSource === 'string' && meta.activeDirectSource) {
    code = meta.activeDirectSource;
  } else {
    code = readStr('inlineCode', '');
  }
  batch(() => {
    write('scriptModalIsBridge', false);
    write('scriptModalCode', code);
    write('scriptModalOriginal', code);
    write('scriptModalLoading', false);
  });
}

export async function closeScriptModal() {
  sctx.scriptModalReqGen += 1;
  const restored = await callHost('studio.host.snapshot', {
    op: 'closePending',
    kinds: ['script'],
  }).catch(() => null);
  if (restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
    sreg.syncLifecycleFromRestore(restored);
  }
  batch(() => {
    write('scriptModalOpen', false);
    write('scriptModalBusy', false);
    write('scriptModalError', '');
    write('scriptModalDiskChanged', false);
  });
}

export async function downloadScript(args) {
  const a = args || {};
  const code = typeof a.code === 'string' && a.code ? a.code : readStr('scriptModalCode', '');
  const filename = sanitizeDownloadName(
    a.filename || readStr('scriptModalPath', '') || readStr('entryFile', 'scene.js'),
  );
  const savePayload = {
    filename,
    text: code,
    mimeType: 'text/javascript;charset=utf-8',
  };
  if (sctx.platform !== 'web' && !fitsUtf8Bytes(JSON.stringify(savePayload), MAX_MOBILE_HOST_ARGS_BYTES)) {
    showToast('Script exceeds 256 KB IPC limit for in-app export');
    return;
  }
  await callHost('studio.host.files.save', savePayload).catch((err) => {
    showToast('Download failed: ' + ((err && err.message) || String(err)));
  });
}

export async function reloadScriptFromDisk() {
  const target = (readStr('scriptModalPath', '') || readStr('entryFile', '')).trim();
  if (!isBridgeProjectActive() || !target) return;
  const reqGen = ++sctx.scriptModalReqGen;
  write('scriptModalLoading', true);
  write('scriptModalError', '');
  const fetchFn = getFetch();
  try {
    if (!fetchFn) throw new Error('Network unavailable');
    const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
    const res = await fetchFn(apiUrl(base, '/files/' + encodeBridgeRelPath(target)), {
      cache: 'no-store',
    });
    if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'error'));
    const text = await res.text();
    if (
      reqGen !== sctx.scriptModalReqGen ||
      !readBool('scriptModalOpen', false) ||
      readStr('scriptModalPath', '').trim() !== target
    ) {
      return;
    }
    if (sctx.platform !== 'web' && !fitsUtf8Bytes(text, MAX_MOBILE_SCRIPT_BYTES)) {
      batch(() => {
        write('scriptModalLoading', false);
        write('scriptModalError', 'Script is too large to open in the editor on mobile (> 240 KB).');
      });
      return;
    }
    batch(() => {
      write('scriptModalCode', text);
      write('scriptModalOriginal', text);
      write('scriptModalDiskChanged', false);
      write('scriptModalLoading', false);
    });
  } catch (err) {
    if (reqGen !== sctx.scriptModalReqGen || !readBool('scriptModalOpen', false)) return;
    batch(() => {
      write('scriptModalLoading', false);
      write('scriptModalError', 'Reload failed: ' + ((err && err.message) || String(err)));
    });
  }
}

export async function recompileScript(args) {
  if (readBool('scriptModalBusy', false)) return;
  const reqGen = sctx.scriptModalReqGen;
  batch(() => {
    write('scriptModalBusy', true);
    write('scriptModalError', '');
  });
  const a = args || {};
  let code = typeof a.code === 'string' && a.code ? a.code : '';
  if (!code && sctx.platform === 'web') {
    const inp = await callHost('studio.host.openScene', {
      op: 'readInput',
      id: 'studio_script_modal_input',
    }).catch(() => null);
    if (reqGen !== sctx.scriptModalReqGen || !readBool('scriptModalOpen', false)) {
      if (reqGen === sctx.scriptModalReqGen) write('scriptModalBusy', false);
      return;
    }
    if (inp && typeof inp.value === 'string' && inp.value) code = inp.value;
  }
  if (!code) code = readStr('scriptModalCode', '');
  const target =
    asStr(a.path, readStr('scriptModalPath', '') || readStr('entryFile', 'scene.js')).trim() || 'scene.js';
  if (!code.trim()) {
    batch(() => {
      write('scriptModalBusy', false);
      write('scriptModalError', 'Script is empty');
    });
    return;
  }
  write('scriptModalCode', code);

  if (isBridgeProjectActive()) {
    const fetchFn = getFetch();
    const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
    const baseName = target.split('/').pop() || target;
    const entry = readStr('entryFile', '').trim();
    const isEntry = entry
      ? entry.replace(/\\/g, '/') === target.replace(/\\/g, '/')
      : !readStr('modelFile', '').trim();
    try {
      if (!fetchFn) throw new Error('Network unavailable');
      const res = await fetchFn(apiUrl(base, '/project/files'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          path: target,
          content: code,
          activate: isEntry,
          rebuild: true,
          summary: 'Edited ' + baseName,
        }),
      });
      if (reqGen !== sctx.scriptModalReqGen) return;
      const data = await res.json().catch(() => ({}));
      if (!res || !res.ok) throw new Error((data && data.error) || 'HTTP ' + (res ? res.status : 'error'));
      if (reqGen !== sctx.scriptModalReqGen) return;
      if (data && data.project && typeof sreg.applyProject === 'function') {
        await sreg.applyProject(data.project, base, true);
      }
      if (reqGen !== sctx.scriptModalReqGen) return;
      batch(() => {
        write('scriptModalOriginal', code);
        write('scriptModalDiskChanged', false);
        write('scriptModalBusy', false);
        write('scriptModalOpen', false);
      });
      showToast('Saved & recompiled ' + baseName);
    } catch (err) {
      if (reqGen === sctx.scriptModalReqGen) {
        batch(() => {
          write('scriptModalBusy', false);
          write('scriptModalError', (err && err.message) || String(err));
        });
      }
    }
    return;
  }

  const beginPayload = {
    op: 'beginPending',
    kind: 'script',
    name: target,
    pushHistory: true,
    nextCode: code,
  };
  const execPayload = {
    op: 'executeInline',
    code,
    target,
  };
  if (
    sctx.platform !== 'web' &&
    (!fitsUtf8Bytes(JSON.stringify(beginPayload), MAX_MOBILE_HOST_ARGS_BYTES) ||
      !fitsUtf8Bytes(JSON.stringify(execPayload), MAX_MOBILE_HOST_ARGS_BYTES))
  ) {
    batch(() => {
      write('scriptModalBusy', false);
      write('scriptModalError', 'Script exceeds 256 KB IPC limit for in-app recompile — edit via a local Bridge.');
    });
    return;
  }

  let pendingStarted = false;
  try {
    await callHost('studio.host.snapshot', beginPayload);
    pendingStarted = true;
    if (reqGen !== sctx.scriptModalReqGen) {
      const restored = await callHost('studio.host.snapshot', {op: 'closePending', kinds: ['script']}).catch(
        () => null,
      );
      if (restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
        sreg.syncLifecycleFromRestore(restored);
      }
      return;
    }
    sctx.scriptCompileStartedAt = nowMs();
    await callHost('studio.host.openScene', execPayload);
  } catch (err) {
    if (pendingStarted) {
      const restored = await callHost('studio.host.snapshot', {
        op: 'closePending',
        kinds: ['script'],
      }).catch(() => null);
      if (restored && restored.restored && typeof sreg.syncLifecycleFromRestore === 'function') {
        sreg.syncLifecycleFromRestore(restored);
      }
    }
    if (reqGen === sctx.scriptModalReqGen) {
      batch(() => {
        write('scriptModalBusy', false);
        write('scriptModalError', (err && err.message) || String(err));
      });
    }
  }
}

export async function notifyScriptModalDiskChange(baseRaw) {
  if (!readBool('scriptModalOpen', false) || !readBool('scriptModalIsBridge', false)) return;
  const target = (readStr('scriptModalPath', '') || readStr('entryFile', '')).trim();
  if (!target) return;
  const fetchFn = getFetch();
  if (!fetchFn) return;
  const reqGen = sctx.scriptModalReqGen;
  const base = normalizeBaseUrl(asStr(baseRaw, readStr('bridgeUrl', sctx.defaultBridgeUrl)));
  try {
    const res = await fetchFn(apiUrl(base, '/files/' + encodeBridgeRelPath(target)), {
      cache: 'no-store',
    });
    if (!res || !res.ok) return;
    const text = await res.text();
    if (
      reqGen !== sctx.scriptModalReqGen ||
      !readBool('scriptModalOpen', false) ||
      readStr('scriptModalPath', '').trim() !== target
    ) {
      return;
    }
    if (sctx.platform !== 'web' && !fitsUtf8Bytes(text, MAX_MOBILE_SCRIPT_BYTES)) {
      write('scriptModalDiskChanged', true);
      return;
    }
    const orig = readStr('scriptModalOriginal', '');
    const cur = readStr('scriptModalCode', '');
    if (text === orig) return;
    if (cur === orig) {
      batch(() => {
        write('scriptModalCode', text);
        write('scriptModalOriginal', text);
        write('scriptModalDiskChanged', false);
      });
    } else {
      write('scriptModalDiskChanged', true);
    }
  } catch {
    // Ignore transient reload poll failures.
  }
}
