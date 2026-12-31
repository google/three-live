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
 * Shared JS-side viewer edit dispatch (`editPayload`/`editRevision` <->
 * `onEditResult`), native scene-compile waiters, and edit progress log helpers.
 * Replaces the former host-side `studio.host.dispatchSceneEdit` latches.
 */

import {
  asBool,
  asStr,
  batch,
  readArray,
  readNum,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {resolveUndoTargetId} from './viewer_state.mjs';

export function appendEditLog(msg) {
  const prev = readArray('editLogs');
  const next = prev.slice(-199);
  next.push(asStr(msg, ''));
  write('editLogs', next);
}

export function setEditStep(message, status) {
  const prev = readArray('editSteps');
  const next = [];
  for (let i = 0; i < prev.length; i++) {
    const item = prev[i];
    if (item && item.status === 'running') {
      next.push({id: asStr(item.id, String(i + 1)), message: asStr(item.message, ''), status: 'done'});
    } else if (item) {
      next.push({id: asStr(item.id, String(i + 1)), message: asStr(item.message, ''), status: asStr(item.status, 'done')});
    }
  }
  next.push({id: String(next.length + 1) + '-' + Date.now(), message: asStr(message, ''), status: asStr(status, 'running')});
  write('editSteps', next);
}

export function updateRunningStep(message) {
  const prev = readArray('editSteps');
  const next = [];
  let updated = false;
  for (let i = prev.length - 1; i >= 0; i--) {
    const item = prev[i];
    if (!updated && item && item.status === 'running') {
      next.unshift({id: asStr(item.id, String(i + 1)), message: asStr(message, ''), status: 'running'});
      updated = true;
    } else if (item) {
      next.unshift({id: asStr(item.id, String(i + 1)), message: asStr(item.message, ''), status: asStr(item.status, 'done')});
    }
  }
  if (!updated) next.push({id: '1-' + Date.now(), message: asStr(message, ''), status: 'running'});
  write('editSteps', next);
}

export function dispatchSceneEdit(payloadObj) {
  const rev = Math.floor(readNum('editRevision', 0)) + 1;
  if (sctx.pendingEditPromise) {
    const stale = sctx.pendingEditPromise;
    sctx.pendingEditPromise = null;
    stale.clear();
    stale.reject(new Error('Superseded by newer scene edit'));
  }
  return new Promise((resolve, reject) => {
    const timer =
      typeof setTimeout === 'function'
        ? setTimeout(() => {
            if (sctx.pendingEditPromise && sctx.pendingEditPromise.revision === rev) {
              sctx.pendingEditPromise = null;
              reject(new Error('Timed out waiting for viewer edit receipt'));
            }
          }, 30000)
        : null;
    const clear = () => {
      if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
    };
    sctx.pendingEditPromise = {
      revision: rev,
      clear,
      resolve: (receipt) => {
        clear();
        resolve(receipt);
      },
      reject: (err) => {
        clear();
        reject(err);
      },
    };
    batch(() => {
      write('editPayload', JSON.stringify(payloadObj));
      write('editRevision', rev);
    });
  });
}

export function onEditResult(args) {
  const raw = args && typeof args === 'object' ? args : {};
  const receipt = {
    applied: asBool(raw.applied, false),
    op: asStr(raw.op, ''),
    error: asStr(raw.error, ''),
    undoDepth:
      raw.undoDepth !== undefined && raw.undoDepth !== null && raw.undoDepth !== ''
        ? Number(raw.undoDepth)
        : undefined,
  };
  if (typeof receipt.undoDepth === 'number' && Number.isFinite(receipt.undoDepth) && receipt.undoDepth >= 0) {
    sctx.localPatchUndoDepth = Math.floor(receipt.undoDepth);
    const versions = readArray('versions');
    write('canUndo', Boolean(resolveUndoTargetId(versions)) || sctx.localPatchUndoDepth > 0);
  }
  if (sctx.pendingEditPromise) {
    const hasRev =
      raw.revision !== undefined && raw.revision !== null && raw.revision !== '' && typeof raw.revision !== 'boolean';
    const incomingRev = hasRev ? Number(raw.revision) : NaN;
    if (Number.isFinite(incomingRev) && incomingRev !== sctx.pendingEditPromise.revision) {
      return;
    }
    const pending = sctx.pendingEditPromise;
    sctx.pendingEditPromise = null;
    pending.resolve(receipt);
    return;
  }
  if (receipt.op && receipt.op !== 'undo') {
    if (receipt.applied) {
      showToast('Patch applied (' + receipt.op + ')');
    } else if (receipt.error) {
      if (typeof sreg.reportPatchFailure === 'function') {
        sreg.reportPatchFailure('Patch error', receipt.error);
      } else {
        showToast('Patch error: ' + receipt.error);
      }
    }
  }
}

export function beginSceneCompileWait(timeoutMs = 25000) {
  cancelSceneCompileWait('Superseded');
  return new Promise((resolve) => {
    const timer =
      typeof setTimeout === 'function'
        ? setTimeout(() => {
            if (sctx.pendingCompileWaiter) {
              sctx.pendingCompileWaiter = null;
              resolve({ok: false, error: 'Timed out while compiling scene script'});
            }
          }, timeoutMs)
        : null;
    const clear = () => {
      if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
    };
    sctx.pendingCompileWaiter = {
      clear,
      resolve: (res) => {
        clear();
        resolve(res);
      },
    };
  });
}

export function notifySceneCompileResult(ok, errorMsg) {
  const waiter = sctx.pendingCompileWaiter;
  if (!waiter) return false;
  sctx.pendingCompileWaiter = null;
  waiter.resolve({ok: Boolean(ok), error: ok ? '' : asStr(errorMsg, 'Scene compile error')});
  return true;
}

export function cancelSceneCompileWait(reason) {
  const waiter = sctx.pendingCompileWaiter;
  if (!waiter) return;
  sctx.pendingCompileWaiter = null;
  waiter.clear();
  waiter.resolve({ok: false, error: asStr(reason, 'Cancelled'), cancelled: true});
}
