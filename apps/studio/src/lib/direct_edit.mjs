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
 * Shared Direct LLM edit controller (Tier 1 fast patch, Tier 2 full script
 * edit, pending image attachment, and bridge/direct dispatch) across Web,
 * Android, and iOS.
 */

import {startBridgeEdit} from './bridge_client.mjs';
import {
  compileCandidateScript,
  extractCodeFromReply,
  runDirectMediaBuild,
} from './direct_media.mjs';
import {
  cancelSceneCompileWait,
  dispatchSceneEdit,
  setEditStep,
} from './edit_dispatch.mjs';
import {callDirectTextLlm} from './llm_chat.mjs';
import {
  TIER1_PATCH_SYSTEM_PROMPT,
  TIER2_EDIT_SYSTEM_PROMPT,
  classifyEditTier,
  guessMediaMime,
  parsePatchJson,
  readBlobUtf8Chunked,
  writeTextToBlob,
} from './llm_prompts.mjs';
import {getDirectConfigMeta, isDirectConfiguredMeta} from './llm_providers.mjs';
import {applySelection} from './selection.mjs';
import {
  asStr,
  batch,
  callHost,
  formatBytes,
  getFetch,
  isBridgeProjectActive,
  readArray,
  readBool,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {MAX_HOST_WIRE_BYTES, apiUrl, fitsHostJson, fitsUtf8Bytes, normalizeBaseUrl} from './url_utils.mjs';
import {buildHistoryState, resolveUndoTargetId} from './viewer_state.mjs';

export function clearPendingImage() {
  const prev = sctx.pendingImageBlobId;
  sctx.pendingImageBlobId = '';
  sctx.pendingImageName = '';
  sctx.pendingImageMime = '';
  write('directPendingImage', '');
  if (prev) void releaseBlobSafe(prev);
}

export function cancelDirectMediaBuild(resetEditing = true) {
  const hadActive = Boolean(sctx.directMediaAbort || sctx.pendingCompileWaiter);
  sctx.directMediaJobGen += 1;
  if (sctx.directMediaAbort) {
    try { sctx.directMediaAbort.abort(); } catch { /* ignore */ }
    sctx.directMediaAbort = null;
  }
  cancelSceneCompileWait('Cancelled');
  if (resetEditing && hadActive) {
    clearPendingImage();
    batch(() => {
      write('isEditing', false);
      write('isLoadingModel', false);
    });
  }
}

export async function resolveCurrentSource() {
  const meta = await callHost('studio.host.openScene', {op: 'resolveSource'}).catch(() => null);
  const inline = asStr(meta && meta.code, '') || readStr('inlineCode', '');
  const blobId = asStr(meta && meta.blobId, '').trim();
  if (inline.trim() || blobId) return {code: inline, blobId, owned: Boolean(meta && meta.owned)};
  if (isBridgeProjectActive()) {
    const entry = readStr('entryFile', '').trim();
    const fetchFn = getFetch();
    if (entry && fetchFn) {
      const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
      const url = apiUrl(base, '/files/' + entry.split('/').map(encodeURIComponent).join('/'));
      try {
        const res = await fetchFn(url, {cache: 'no-store'});
        if (res && res.ok) return {code: await res.text(), blobId: '', owned: false};
      } catch {
        // Ignore fetch failure.
      }
    }
  }
  return {code: '', blobId: '', owned: false};
}

async function releaseOwnedJobItems(job) {
  if (!job || !job.ownsBlobs || !Array.isArray(job.items)) return;
  for (let i = 0; i < job.items.length; i++) {
    const bid = asStr(job.items[i] && job.items[i].blobId, '').trim();
    if (bid) await releaseBlobSafe(bid);
  }
}

export async function runDirectEdit(prompt, selections, speedMode, directMediaJobOverride) {
  const cfg = getDirectConfigMeta();
  if (!isDirectConfiguredMeta(cfg)) {
    await releaseOwnedJobItems(directMediaJobOverride);
    write('backendModalOpen', true);
    showToast('Configure your Direct API provider, endpoint, and key first.');
    return;
  }
  cancelDirectMediaBuild(false);
  const myGen = ++sctx.directMediaJobGen;
  batch(() => {
    write('isEditing', true);
    write('editError', '');
    write('editSteps', []);
    write('editLogs', []);
  });

  const tempBlobs = [];
  let handedOffOverride = false;
  let tierAc = null;
  try {
    if (directMediaJobOverride) {
      handedOffOverride = true;
      await runDirectMediaBuild(cfg, directMediaJobOverride, prompt, myGen);
      return;
    }
    if (sctx.pendingImageBlobId) {
      const bid = sctx.pendingImageBlobId;
      const name = sctx.pendingImageName || 'image.png';
      const mime = sctx.pendingImageMime || guessMediaMime(name, 'image/png');
      sctx.pendingImageBlobId = '';
      sctx.pendingImageName = '';
      sctx.pendingImageMime = '';
      await runDirectMediaBuild(
        cfg,
        {items: [{blobId: bid, name, mimeType: mime, isPdf: false}], workflow: 'general', ownsBlobs: true},
        prompt,
        myGen,
      );
      return;
    }

    tierAc = typeof AbortController === 'function' ? new AbortController() : null;
    sctx.directMediaAbort = tierAc;
    const tierSignal = tierAc ? tierAc.signal : undefined;
    const srcInfo = await resolveCurrentSource();
    if (srcInfo.owned && srcInfo.blobId) tempBlobs.push(srcInfo.blobId);
    if (myGen !== sctx.directMediaJobGen) return;
    const source = srcInfo.code || '';
    const hasSource = Boolean(source.trim() || srcInfo.blobId);
    const hasModel = readBool('hasModel', false);
    const safeSels = Array.isArray(selections) ? selections : [];
    const tier = classifyEditTier(prompt, safeSels, speedMode, hasSource);

    if (tier === 'tier1' && hasModel) {
      setEditStep('Planning fast patch...', 'running');
      const selLines = safeSels.map(
        (s) => '- ' + asStr(s.mesh, '') + ' at (' + Number(s.hitX).toFixed(3) + ', ' + Number(s.hitY).toFixed(3) + ', ' + Number(s.hitZ).toFixed(3) + ')',
      );
      const userMsg = [
        'Request: ' + prompt,
        selLines.length ? 'Selected meshes:\n' + selLines.join('\n') : 'No mesh selected (whole scene).',
      ].join('\n\n');
      let patch = null;
      let patchErr = null;
      try {
        const reply = await callDirectTextLlm(cfg, TIER1_PATCH_SYSTEM_PROMPT, userMsg, tierSignal);
        if (reply && reply.blobId) tempBlobs.push(reply.blobId);
        if (myGen !== sctx.directMediaJobGen) return;
        let replyText = reply && reply.text ? reply.text : '';
        if (!replyText && reply && reply.blobId) {
          replyText = await readBlobUtf8Chunked(reply.blobId, 512 * 1024);
          if (myGen !== sctx.directMediaJobGen) return;
        }
        patch = parsePatchJson(replyText);
      } catch (e) {
        if (myGen !== sctx.directMediaJobGen) return;
        patchErr = e;
      }

      if (patch) {
        setEditStep('Applying ' + patch.op + ' patch...', 'running');
        const receipt = await dispatchSceneEdit({...patch, autoAccept: true});
        if (myGen !== sctx.directMediaJobGen) return;
        if (receipt && receipt.applied) {
          sctx.localPatchUndoDepth =
            typeof receipt.undoDepth === 'number' && Number.isFinite(receipt.undoDepth)
              ? receipt.undoDepth
              : sctx.localPatchUndoDepth + 1;
          const summary = asStr(patch.summary, '') || asStr(prompt, '').slice(0, 64);
          if (isBridgeProjectActive()) {
            setEditStep('Saving patch snapshot...', 'running');
            const fetchFn = getFetch();
            const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
            if (fetchFn) {
              try {
                const pRes = await fetchFn(apiUrl(base, '/project/patches'), {
                  method: 'POST',
                  headers: {'Content-Type': 'application/json'},
                  body: JSON.stringify({...patch, summary}),
                });
                if (myGen !== sctx.directMediaJobGen) return;
                if (pRes && pRes.ok) {
                  const pJson = await pRes.json();
                  if (myGen !== sctx.directMediaJobGen) return;
                  if (pJson && pJson.project && Array.isArray(pJson.project.versions)) {
                    const mapped = pJson.project.versions.map((v, idx, arr) => ({
                      id: v.id,
                      label: v.label || v.id,
                      parentId: v.parentId !== undefined ? v.parentId || null : idx > 0 ? arr[idx - 1].id : null,
                      summary: v.summary || '',
                      glbUrl: v.glbUrl ? apiUrl(base, v.glbUrl) : '',
                      active: Boolean(v.active),
                    }));
                    const files = (Array.isArray(pJson.project.files) ? pJson.project.files : []).map((f) => ({
                      path: f.path,
                      name: f.name,
                      kind: f.kind,
                      bytes: f.bytes || 0,
                      sizeLabel: formatBytes(f.bytes || 0),
                      url: apiUrl(base, f.url),
                    }));
                    sctx.activeBridgePendingPatches = Array.isArray(pJson.project.pendingPatches)
                      ? pJson.project.pendingPatches.map((p) => JSON.stringify(p))
                      : [];
                    const nextActiveId = pJson.project.activeVersionId || '';
                    const historyState = buildHistoryState(mapped, nextActiveId);
                    batch(() => {
                      write('files', files);
                      write('refFiles', files.filter((f) => f.kind === 'reference'));
                      write('sourceFiles', files.filter((f) => f.kind === 'source'));
                      write('versions', mapped);
                      write('historyItems', historyState.historyItems);
                      write('activeVersionId', nextActiveId);
                      write('activeVersionLabel', historyState.activeVersionLabel);
                      write('historyOpen', false);
                      write('canUndo', Boolean(resolveUndoTargetId(mapped)) || sctx.localPatchUndoDepth > 0);
                    });
                  }
                }
              } catch {
                // Keep live preview even if persistence fails.
              }
            }
          } else {
            await callHost('studio.host.snapshot', {
              op: 'pushLocalVersion',
              kind: 'patch',
              summary,
              patchJson: JSON.stringify(patch),
            }).catch(() => {});
          }
          if (patch.op === 'remove') {
            const removed = new Set(
              (Array.isArray(patch.targets) ? patch.targets : patch.target ? [patch.target] : []).map(String),
            );
            const curSels = readArray('selections');
            const remaining = curSels.filter((s) => !removed.has(String(s && s.mesh)));
            if (remaining.length !== curSels.length) applySelection(remaining);
          }
          if (myGen !== sctx.directMediaJobGen) return;
          setEditStep('Applied fast patch', 'done');
          batch(() => {
            write('isEditing', false);
            write('promptText', '');
          });
          showToast('Fast patch applied: ' + summary);
          return;
        }
        patchErr = new Error(asStr(receipt && receipt.error, 'Fast patch was rejected'));
      }
      if (speedMode === 'fast' || !hasSource) throw patchErr || new Error('Fast patch failed');
      setEditStep('Falling back to full edit...', 'running');
    }

    if (!hasSource) {
      throw new Error('Open a .js scene script for full edits, or switch Speed to Fast for .glb patches.');
    }

    setEditStep('Editing scene via ' + cfg.label + '...', 'running');
    const sourceText = source.trim() ? source : srcInfo.blobId ? await readBlobUtf8Chunked(srcInfo.blobId) : '';
    if (myGen !== sctx.directMediaJobGen) return;
    const selNames = safeSels.map((s) => asStr(s && s.mesh, '')).filter(Boolean);
    const userMsg =
      (selNames.length ? 'Selected meshes: ' + selNames.join(', ') + '\n\n' : '') +
      'Instruction: ' + prompt + '\n\nCurrent script:\n```js\n' + sourceText + '\n```';
    const reply = await callDirectTextLlm(cfg, TIER2_EDIT_SYSTEM_PROMPT, userMsg, tierSignal);
    if (reply && reply.blobId) tempBlobs.push(reply.blobId);
    if (myGen !== sctx.directMediaJobGen) return;
    const extracted = await extractCodeFromReply(reply, tempBlobs);
    if (myGen !== sctx.directMediaJobGen) return;
    if (!extracted.code.trim() && !extracted.blobId) throw new Error('Model returned an empty script');
    let outBlobId = extracted.blobId || '';
    if (!outBlobId && !fitsHostJson({op: 'executeScript', code: extracted.code, blobId: '', name: 'scene.js', summary: ''})) {
      outBlobId = await writeTextToBlob(extracted.code, 'text/javascript', 'scene.js');
      tempBlobs.push(outBlobId);
      if (myGen !== sctx.directMediaJobGen) return;
    }

    const cam = await callHost('threeLive.readCamera', {}).catch(() => null);
    if (myGen !== sctx.directMediaJobGen) return;
    const entryName = readStr('entryFile', '').trim() || 'scene.js';
    const compiled = await compileCandidateScript(extracted.code, outBlobId, entryName, asStr(prompt, '').slice(0, 64), myGen);
    if (compiled.cancelled || myGen !== sctx.directMediaJobGen) return;
    if (!compiled.ok) throw new Error(asStr(compiled.error, 'Scene edit failed validation'));

    sctx.localPatchUndoDepth = 0;
    let syncedToBridge = false;
    if (isBridgeProjectActive()) {
      setEditStep('Saving updated script to bridge...', 'running');
      const fetchFn = getFetch();
      const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
      const targetName = entryName.split('/').pop() || 'scene.js';
      const uploadCode = extracted.code || (outBlobId ? await readBlobUtf8Chunked(outBlobId, 4 * 1024 * 1024).catch(() => '') : '');
      if (myGen !== sctx.directMediaJobGen) return;
      if (fetchFn && uploadCode) {
        let upBodyBlobId = '';
        try {
          const upBody = JSON.stringify({
            rebuild: true,
            summary: asStr(prompt, '').slice(0, 72),
            files: [{path: entryName, name: targetName, kind: 'source', content: uploadCode, activate: true}],
          });
          const upInit = {method: 'POST', headers: {'Content-Type': 'application/json'}};
          if (fitsUtf8Bytes(upBody, MAX_HOST_WIRE_BYTES)) {
            upInit.body = upBody;
          } else {
            upBodyBlobId = await writeTextToBlob(upBody, 'application/json', 'project-files.json');
            upInit.bodyBlobId = upBodyBlobId;
          }
          const upRes = await fetchFn(apiUrl(base, '/project/files?rebuild=1'), upInit);
          if (myGen !== sctx.directMediaJobGen) return;
          if (upRes && upRes.ok) {
            const upJson = await upRes.json();
            if (myGen !== sctx.directMediaJobGen) return;
            if (upJson && upJson.project && typeof sreg.applyProject === 'function') {
              await sreg.applyProject(upJson.project, base, true, {skipCancelDirect: true});
              if (myGen !== sctx.directMediaJobGen) return;
              if (typeof sreg.notifyScriptModalDiskChange === 'function') {
                void sreg.notifyScriptModalDiskChange(base);
              }
              syncedToBridge = true;
            }
          }
        } catch {
          // Keep hot-swapped preview even if bridge persistence fails.
        } finally {
          if (upBodyBlobId) await releaseBlobSafe(upBodyBlobId);
        }
      }
      if (!syncedToBridge) write('modelUrl', '');
    } else {
      const pushArgs = {
        op: 'pushLocalVersion',
        kind: 'code',
        code: outBlobId ? '' : extracted.code,
        blobId: outBlobId,
        initialSource: source,
        summary: asStr(prompt, '').slice(0, 64),
      };
      if (!fitsHostJson(pushArgs, MAX_HOST_WIRE_BYTES)) pushArgs.initialSource = '';
      await callHost('studio.host.snapshot', pushArgs).catch(() => {});
      if (myGen !== sctx.directMediaJobGen) return;
    }
    await callHost('studio.host.snapshot', {
      op: 'setActiveDirectSource',
      code: outBlobId ? '' : extracted.code,
      blobId: outBlobId,
    }).catch(() => {});
    if (myGen !== sctx.directMediaJobGen) return;
    batch(() => {
      if (cam && cam.orbit) write('pinnedCameraOrbit', String(cam.orbit));
      if (cam && cam.target) write('pinnedCameraTarget', String(cam.target));
      if (!syncedToBridge && sctx.platform !== 'web' && extracted.code) write('inlineCode', extracted.code);
      write('hasModel', true);
      write('isEditing', false);
      write('promptText', '');
    });
    setEditStep('Updated scene', 'done');
    showToast(
      isBridgeProjectActive() && !syncedToBridge
        ? 'Scene updated locally (bridge rebuild unavailable)'
        : 'Scene updated via ' + cfg.label,
    );
  } catch (err) {
    if (myGen !== sctx.directMediaJobGen) return;
    setEditStep('Failed', 'error');
    batch(() => {
      if (!sctx.pendingImageBlobId) write('directPendingImage', '');
      write('isEditing', false);
      write('editError', asStr(err && err.message, String(err)));
    });
  } finally {
    if (tierAc && sctx.directMediaAbort === tierAc) sctx.directMediaAbort = null;
    if (!handedOffOverride) await releaseOwnedJobItems(directMediaJobOverride);
    const seen = new Set();
    for (let i = 0; i < tempBlobs.length; i++) {
      const id = tempBlobs[i];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      await releaseBlobSafe(id);
    }
  }
}

export async function applyScratchSource(code, entryName, prompt, initialSource) {
  const nextCode = asStr(code, '');
  if (!nextCode.trim()) return {ok: false, error: 'Bridge returned an empty script'};
  cancelDirectMediaBuild(false);
  const myGen = ++sctx.directMediaJobGen;
  let outBlobId = '';
  try {
    const name = asStr(entryName, '').trim() || readStr('entryFile', '').trim() || 'scene.js';
    const summary = asStr(prompt, '').trim().slice(0, 64) || 'Scratch edit';
    if (!fitsHostJson({op: 'executeScript', code: nextCode, blobId: '', name, summary})) {
      outBlobId = await writeTextToBlob(nextCode, 'text/javascript', name);
      if (myGen !== sctx.directMediaJobGen) return {ok: false, cancelled: true};
    }
    const cam = await callHost('threeLive.readCamera', {}).catch(() => null);
    if (myGen !== sctx.directMediaJobGen) return {ok: false, cancelled: true};
    const compiled = await compileCandidateScript(nextCode, outBlobId, name, summary, myGen);
    if (compiled.cancelled || myGen !== sctx.directMediaJobGen) return {ok: false, cancelled: true};
    if (!compiled.ok) return {ok: false, error: asStr(compiled.error, 'Scene edit failed validation')};

    sctx.localPatchUndoDepth = 0;
    const pushArgs = {
      op: 'pushLocalVersion',
      kind: 'code',
      code: outBlobId ? '' : nextCode,
      blobId: outBlobId,
      initialSource: asStr(initialSource, ''),
      summary,
    };
    if (!fitsHostJson(pushArgs, MAX_HOST_WIRE_BYTES)) pushArgs.initialSource = '';
    await callHost('studio.host.snapshot', pushArgs).catch(() => {});
    if (myGen !== sctx.directMediaJobGen) return {ok: false, cancelled: true};
    await callHost('studio.host.snapshot', {
      op: 'setActiveDirectSource',
      code: outBlobId ? '' : nextCode,
      blobId: outBlobId,
    }).catch(() => {});
    if (myGen !== sctx.directMediaJobGen) return {ok: false, cancelled: true};
    batch(() => {
      if (cam && cam.orbit) write('pinnedCameraOrbit', String(cam.orbit));
      if (cam && cam.target) write('pinnedCameraTarget', String(cam.target));
      if (sctx.platform !== 'web') write('inlineCode', nextCode);
      write('hasModel', true);
      write('urlBackedScript', false);
    });
    return {ok: true};
  } catch (err) {
    return {ok: false, error: asStr(err && err.message, String(err))};
  } finally {
    if (outBlobId) await releaseBlobSafe(outBlobId);
  }
}

export async function sendEdit() {
  const prompt = readStr('promptText', '').trim();
  if (!prompt || readBool('isEditing', false)) return;
  const connected = readBool('bridgeConnected', false);
  const bridgeActive = isBridgeProjectActive();
  const mode = readStr('backendMode', 'bridge');
  const selections = readArray('selections');
  const speedMode = readStr('editSpeedMode', 'auto');
  if (mode === 'direct') {
    await runDirectEdit(prompt, selections, speedMode);
    return;
  }
  if (mode === 'bridge' && connected && !bridgeActive && sctx.bridgeCapabilities.has('scratch-edit')) {
    const srcInfo = await resolveCurrentSource();
    let sourceCode = srcInfo.code || '';
    try {
      if (!sourceCode.trim() && srcInfo.blobId) {
        sourceCode = await readBlobUtf8Chunked(srcInfo.blobId, 2 * 1024 * 1024);
      }
    } finally {
      if (srcInfo.owned && srcInfo.blobId) await releaseBlobSafe(srcInfo.blobId);
    }
    const demoId = readStr('activeDemoId', '').trim();
    const title = readStr('title', '').trim();
    const entryName = readStr('entryFile', '').trim() || (demoId ? demoId + '.js' : 'scene.js');
    const sceneKey = demoId || title || entryName;
    if (sctx.activeScratchKey !== sceneKey || !sctx.activeScratchId) {
      sctx.activeScratchKey = sceneKey;
      const slug = sceneKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24) || 'scene';
      sctx.activeScratchId = slug + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    }
    await startBridgeEdit(prompt, selections, speedMode === 'fast' ? 'patch' : speedMode, {
      scratch: true,
      scratchId: sctx.activeScratchId,
      sourceCode,
      entryName,
      title,
    });
    return;
  }
  if (mode !== 'bridge' || !bridgeActive) {
    const isDetachedBridge = connected && !bridgeActive;
    batch(() => {
      write(
        'backendModalNotice',
        isDetachedBridge
          ? 'Demo and standalone scenes are local — switch to Direct API to edit this scene, or reopen your Bridge project.'
          : 'Connect a bridge, configure Direct API, or use Copy Prompt.',
      );
      write('backendModalContext', isDetachedBridge ? 'edit-local-scene' : 'edit');
      write('backendModalTab', isDetachedBridge ? 'bridge' : '');
      write('backendModalOpen', true);
    });
    return;
  }
  await startBridgeEdit(prompt, selections, speedMode === 'fast' ? 'patch' : speedMode);
}
