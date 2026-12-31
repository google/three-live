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
 * Shared branched version-history restore and undo orchestration across Web,
 * Android, and iOS. Heavy script blobs and atomic snapshot state remain in
 * host memory until `S5` moves `direct_edit` onto `BlobHandle`s.
 */

import {dispatchSceneEdit} from './edit_dispatch.mjs';
import {reportPatchFailure} from './bridge_client.mjs';
import {
  asStr,
  callHost,
  getFetch,
  isBridgeProjectActive,
  readArray,
  readStr,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {apiUrl, normalizeBaseUrl} from './url_utils.mjs';
import {resolveUndoTargetId} from './viewer_state.mjs';

function canonicalizeValue(val, depth, seen) {
  if (depth > 16) throw new Error('depth');
  if (Array.isArray(val)) {
    if (seen.has(val)) throw new Error('cycle');
    seen.add(val);
    try {
      return val.map((item) => canonicalizeValue(item, depth + 1, seen));
    } finally {
      seen.delete(val);
    }
  }
  if (val && typeof val === 'object') {
    if (seen.has(val)) throw new Error('cycle');
    seen.add(val);
    try {
      const out = {};
      for (const k of Object.keys(val).sort()) {
        out[k] = canonicalizeValue(val[k], depth + 1, seen);
      }
      return out;
    } finally {
      seen.delete(val);
    }
  }
  return val;
}

export function canonicalPatchKey(raw) {
  if (typeof raw === 'string') {
    try {
      return JSON.stringify(canonicalizeValue(JSON.parse(raw), 0, new Set()));
    } catch {
      return raw;
    }
  }
  try {
    return JSON.stringify(canonicalizeValue(raw, 0, new Set()));
  } catch {
    try {
      return JSON.stringify(raw);
    } catch {
      return String(raw);
    }
  }
}

export function isPatchPrefix(shorter, longer) {
  if (!Array.isArray(shorter) || !Array.isArray(longer)) return false;
  if (shorter.length > longer.length) return false;
  for (let i = 0; i < shorter.length; i++) {
    if (shorter[i] !== longer[i]) return false;
  }
  return true;
}

/**
 * Reconciles the currently applied patch list (`prevKeys`) toward
 * `targetPatches` using incremental `undo` / `autoAccept` `dispatchSceneEdit`
 * calls. Returns `{error, undoDepth}`.
 */
export async function reconcilePatchSequence(targetPatches, targetKeys, prevKeys, initialUndoDepth) {
  let undoDepth = Number(initialUndoDepth) || 0;
  let error = '';

  const dispatchUndo = async () => {
    const r = await dispatchSceneEdit({op: 'undo'});
    if (r && typeof r.undoDepth === 'number') {
      undoDepth = r.undoDepth;
      sctx.localPatchUndoDepth = undoDepth;
    } else if (undoDepth > 0) {
      undoDepth -= 1;
      sctx.localPatchUndoDepth = undoDepth;
    }
    return r;
  };

  const dispatchPatch = async (patchObj) => {
    const r = await dispatchSceneEdit({...patchObj, autoAccept: true});
    if (r && typeof r.undoDepth === 'number') {
      undoDepth = r.undoDepth;
      sctx.localPatchUndoDepth = undoDepth;
    } else if (r && r.applied) {
      undoDepth += 1;
      sctx.localPatchUndoDepth = undoDepth;
    }
    return r;
  };

  if (isPatchPrefix(targetKeys, prevKeys) && undoDepth >= prevKeys.length - targetKeys.length) {
    const stepsBack = prevKeys.length - targetKeys.length;
    for (let i = 0; i < stepsBack; i++) {
      await dispatchUndo();
    }
    return {error, undoDepth};
  }

  if (isPatchPrefix(prevKeys, targetKeys) && undoDepth === prevKeys.length) {
    for (let i = prevKeys.length; i < targetPatches.length; i++) {
      const r = await dispatchPatch(targetPatches[i]);
      if (!r || !r.applied) {
        error = (r && r.error) || 'Failed to apply saved patch';
        break;
      }
    }
    return {error, undoDepth};
  }

  while (undoDepth > 0) {
    const r = await dispatchUndo();
    if (!r || !r.applied) break;
  }
  for (let i = 0; i < targetPatches.length; i++) {
    const r = await dispatchPatch(targetPatches[i]);
    if (!r || !r.applied) {
      error = (r && r.error) || 'Failed to apply saved patch';
      break;
    }
  }
  return {error, undoDepth};
}

async function restoreLocalVersion(versionId) {
  const plan = await callHost('studio.host.snapshot', {op: 'localRestorePlan', versionId}).catch(() => null);
  if (!plan || !plan.found) return;
  const targetPatches = Array.isArray(plan.targetPatches) ? plan.targetPatches : [];
  const targetKeys = Array.isArray(plan.targetPatchKeys)
    ? plan.targetPatchKeys.map((k) => canonicalPatchKey(asStr(k, '')))
    : targetPatches.map((p) => canonicalPatchKey(p));
  const prevKeys = Array.isArray(plan.prevPatchKeys)
    ? plan.prevPatchKeys.map((k) => canonicalPatchKey(asStr(k, '')))
    : [];
  const sameBase = Boolean(plan.sameBase);
  const undoDepth = sctx.localPatchUndoDepth;
  const hasBaseCode = Boolean(plan.hasBaseCode);

  const canReconcileInPlace =
    sameBase &&
    ((isPatchPrefix(targetKeys, prevKeys) && undoDepth >= prevKeys.length - targetKeys.length) ||
      (isPatchPrefix(prevKeys, targetKeys) && undoDepth === prevKeys.length) ||
      undoDepth >= prevKeys.length);

  let reloadBase = false;
  if (canReconcileInPlace) {
    await reconcilePatchSequence(targetPatches, targetKeys, prevKeys, undoDepth);
  } else if (hasBaseCode) {
    reloadBase = true;
  }

  const applied = await callHost('studio.host.snapshot', {
    op: 'applyLocalRestore',
    versionId,
    reloadBase,
  }).catch(() => null);
  if (reloadBase) {
    sctx.localPatchUndoDepth = 0;
  }
  const replayPatches = Array.isArray(applied && applied.replayPatches) ? applied.replayPatches : [];
  for (let i = 0; i < replayPatches.length; i++) {
    const r = await dispatchSceneEdit({...replayPatches[i], autoAccept: true});
    if (!r || !r.applied) break;
  }
  showToast('Restored ' + versionId);
}

export async function restoreVersion(rawVersionId) {
  if (typeof sreg.cancelDirectMediaBuild === 'function') sreg.cancelDirectMediaBuild(true);
  const versionId = asStr(rawVersionId, '');
  write('historyOpen', false);
  if (!versionId) return;
  if (!isBridgeProjectActive()) {
    await restoreLocalVersion(versionId);
    return;
  }
  const fetchFn = getFetch();
  if (!fetchFn) {
    showToast('Restore failed: network unavailable');
    return;
  }
  const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
  const prevUrl = readStr('modelUrl', '');
  sctx.isRestoringVersion = true;
  try {
    const res = await fetchFn(apiUrl(base, '/versions/' + encodeURIComponent(versionId) + '/restore'), {
      method: 'POST',
    });
    const data = await res.json().catch(() => ({}));
    if (!res || !res.ok) {
      throw new Error((data && data.error) || 'HTTP ' + (res ? res.status : 'error'));
    }
    if (data && data.project) {
      const nextUrl = data.project.glbUrl ? apiUrl(base, data.project.glbUrl) : '';
      let replayErr = '';
      if (nextUrl === prevUrl) {
        const targetPending = Array.isArray(data.project.pendingPatches) ? data.project.pendingPatches : [];
        const depthRes = await callHost('studio.host.snapshot', {op: 'localRestorePlan', versionId: ''}).catch(() => null);
        const curDepth = sctx.localPatchUndoDepth;
        const rawPrev = Array.isArray(sctx.activeBridgePendingPatches) && sctx.activeBridgePendingPatches.length > 0
          ? sctx.activeBridgePendingPatches
          : depthRes && Array.isArray(depthRes.activeBridgePendingPatches)
            ? depthRes.activeBridgePendingPatches
            : [];
        const targetKeys = targetPending.map((p) => canonicalPatchKey(p));
        const prevKeys = rawPrev.map((k) => canonicalPatchKey(k && typeof k === 'object' ? k : asStr(k, '')));
        const reconciled = await reconcilePatchSequence(targetPending, targetKeys, prevKeys, curDepth);
        replayErr = reconciled.error;
      }
      if (typeof sreg.applyProject === 'function') {
        await sreg.applyProject(data.project, base, true);
      }
      if (replayErr) {
        reportPatchFailure('Patch replay failed', replayErr);
        return;
      }
    }
    showToast('Restored ' + versionId);
  } catch (err) {
    showToast('Restore failed: ' + (err && err.message ? err.message : String(err)));
  } finally {
    sctx.isRestoringVersion = false;
  }
}

export async function undoVersion() {
  write('historyOpen', false);
  const versions = readArray('versions');
  const targetId = resolveUndoTargetId(versions);
  if (targetId) {
    await restoreVersion(targetId);
    return;
  }
  if (isBridgeProjectActive()) return;
  let depth = sctx.localPatchUndoDepth;
  if (depth <= 0) {
    const plan = await callHost('studio.host.snapshot', {op: 'localRestorePlan', versionId: ''}).catch(() => null);
    if (plan && typeof plan.undoDepth === 'number') {
      depth = plan.undoDepth;
      sctx.localPatchUndoDepth = depth;
    }
  }
  if (depth > 0) {
    try {
      const r = await dispatchSceneEdit({op: 'undo'});
      if (r && typeof r.undoDepth === 'number') sctx.localPatchUndoDepth = r.undoDepth;
      else sctx.localPatchUndoDepth = Math.max(0, depth - 1);
      showToast('Undid last patch');
    } catch (err) {
      showToast('Undo failed: ' + (err && err.message ? err.message : String(err)));
    }
  }
}
