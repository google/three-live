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

import {captureLiveCamera} from './camera.ts';
import {DIRECT_MEDIA_VISUAL_TURNS, TIER1_PATCH_SYSTEM_PROMPT} from './constants.ts';
import {runDirectMediaBuild} from './direct_media.ts';
import {
  appendEditLog,
  buildHistoryState,
  captureSceneSnapshot,
  pushLocalVersion,
  resetLocalVersions,
  resolveUndoTargetId,
  restoreSceneSnapshot,
  setEditStep,
  updateRunningStep,
} from './history.ts';
import {
  buildDirectProvider,
  cancelDirectMediaBuild,
  dispatchSceneEdit,
  finalizeDirectMediaScene,
  prepareViewportForDirectMedia,
  resolveCurrentSource,
} from './llm_client.ts';
import {applyProject} from './project.ts';
import {
  apiUrl,
  batch,
  ctx,
  getDirectConfig,
  isBridgeProjectActive,
  isDirectConfigured,
  normalizeBaseUrl,
  read,
  showToast,
  write,
} from './state.ts';
import {classifyEditTier, entryToBlob, formatBytes, parsePatchJson} from './utils.ts';
import {applySelection} from './viewport.ts';

export async function runDirectEdit(prompt, selections, speedMode, directMediaJobOverride) {
  const cfg = getDirectConfig();
  if (!isDirectConfigured(cfg)) {
    write('backendModalOpen', true);
    showToast('Configure your Direct API provider, endpoint, and key first.');
    return;
  }
  const tl = document.querySelector('three-live');
  const bundle = window.ThreeLiveBundle;
  const activeJob = directMediaJobOverride || ctx.pendingMediaJob;
  if (!tl || (!activeJob && !bundle)) {
    showToast('3D viewer is still initializing.');
    return;
  }
  cancelDirectMediaBuild(false);

  batch(() => {
    write('isEditing', true);
    write('editError', '');
    write('editSteps', []);
    write('editLogs', []);
  });

  const provider = buildDirectProvider(cfg, {
    onProgress: (p) => {
      if (p && p.chars > 0) {
        updateRunningStep(
          (p.phase === 'thinking' ? 'Thinking... ' : 'Generating... ') + p.chars + ' chars',
        );
      }
    },
    onStatus: (msg) => appendEditLog(msg),
  });

  try {
    if (activeJob) {
      await runDirectMediaBuild(cfg, tl, activeJob, prompt);
      return;
    }
    if (ctx.pendingImage) {
      const imgName = ctx.pendingImage.name;
      const imgDataUrl = ctx.pendingImage.dataUrl;
      ctx.pendingImage = null;
      if (!bundle || typeof bundle.compileFromImage !== 'function' || !/\.(png|jpe?g|webp)$/i.test(imgName)) {
        const blob = await entryToBlob({name: imgName, uri: imgDataUrl});
        await runDirectMediaBuild(cfg, tl, {items: [{name: imgName, file: blob, isPdf: false}], workflow: 'general'}, prompt);
        return;
      }
      const prevSnap = captureSceneSnapshot();
      const myGen = ++ctx.directMediaJobGen;
      setEditStep('Generating 3D scene from ' + imgName + '...', 'running');
      await prepareViewportForDirectMedia(tl, imgName);
      if (myGen !== ctx.directMediaJobGen) return;
      if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
      const onImgProgress = (ev) => {
        const d = (ev && ev.detail) || {};
        const total = Number(d.totalVisualTurns) || DIRECT_MEDIA_VISUAL_TURNS;
        if (d.phase === 'compile') {
          setEditStep('Compiled draft — refining visually (1/' + total + ')...', 'running');
          appendEditLog('Initial compile complete; starting ' + total + ' visual refinement pass(es)');
        } else if (d.phase === 'visual') {
          const turn = Number(d.turn) || 1;
          setEditStep(
            'Visual refinement ' + turn + '/' + total + '...',
            turn < total ? 'running' : 'done',
          );
          appendEditLog('Completed visual refinement pass ' + turn + '/' + total);
        }
      };
      if (typeof tl.addEventListener === 'function') {
        tl.addEventListener('three-live-image-progress', onImgProgress);
      }
      let result;
      try {
        result = await bundle.compileFromImage(tl, imgDataUrl, {
          provider,
          prompt,
          visualTurns: DIRECT_MEDIA_VISUAL_TURNS,
        });
      } catch (err) {
        if (myGen !== ctx.directMediaJobGen) return;
        restoreSceneSnapshot(prevSnap);
        throw err;
      } finally {
        if (typeof tl.removeEventListener === 'function') {
          tl.removeEventListener('three-live-image-progress', onImgProgress);
        }
      }
      if (myGen !== ctx.directMediaJobGen) return;
      if (!result || !result.applied) {
        restoreSceneSnapshot(prevSnap);
        throw new Error((result && result.error) || 'Image-to-3D generation failed');
      }
      finalizeDirectMediaScene(result.code, imgName, 'From ' + imgName);
      setEditStep('Generated from image', 'done');
      showToast('Generated 3D scene from ' + imgName);
      return;
    }

    const source = await resolveCurrentSource();
    const hasSource = Boolean(source && source.trim());
    const hasModel = Boolean(read('hasModel', false));
    const tier = classifyEditTier(prompt, selections, speedMode, hasSource);

    if (tier === 'tier1' && hasModel) {
      setEditStep('Planning fast patch...', 'running');
      const selLines = selections.map(
        (s) => '- ' + s.mesh + ' at (' + Number(s.hitX).toFixed(3) + ', ' + Number(s.hitY).toFixed(3) + ', ' + Number(s.hitZ).toFixed(3) + ')',
      );
      const userMsg = [
        'Request: ' + prompt,
        selLines.length ? 'Selected meshes:\n' + selLines.join('\n') : 'No mesh selected (whole scene).',
      ].join('\n\n');
      let patch = null;
      let patchErr = null;
      try {
        const rawReply = await provider.complete({
          messages: [
            {role: 'system', content: TIER1_PATCH_SYSTEM_PROMPT},
            {role: 'user', content: userMsg},
          ],
        });
        patch = parsePatchJson(rawReply);
      } catch (e) {
        patchErr = e;
      }

      if (patch) {
        setEditStep('Applying ' + patch.op + ' patch...', 'running');
        const receipt = await dispatchSceneEdit({...patch, autoAccept: true});
        if (receipt && receipt.applied) {
          ctx.localPatchUndoDepth = Number(receipt.undoDepth) || ctx.localPatchUndoDepth + 1;
          const summary = patch.summary || prompt.slice(0, 64);
          if (isBridgeProjectActive()) {
            setEditStep('Saving patch snapshot...', 'running');
            const base = normalizeBaseUrl(read('bridgeUrl', ''));
            try {
              const pRes = await fetch(apiUrl(base, '/project/patches'), {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({...patch, summary}),
              });
              if (pRes.ok) {
                const pJson = await pRes.json();
                if (pJson && pJson.project && Array.isArray(pJson.project.versions)) {
                  const mapped = pJson.project.versions.map((v, idx, arr) => ({
                    id: v.id,
                    label: v.label || v.id,
                    parentId: v.parentId !== undefined ? (v.parentId || null) : (idx > 0 ? arr[idx - 1].id : null),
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
                  ctx.activeBridgePendingPatches = Array.isArray(pJson.project.pendingPatches)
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
                    write('canUndo', Boolean(resolveUndoTargetId(mapped)) || ctx.localPatchUndoDepth > 0);
                  });
                }
              }
            } catch {
              // Keep live preview even if persistence fails; user still has undo.
            }
          } else {
            pushLocalVersion('patch', null, summary, patch);
          }
          if (patch.op === 'remove') {
            const removed = new Set(
              (Array.isArray(patch.targets) ? patch.targets : patch.target ? [patch.target] : []).map(String),
            );
            const curSels = Array.isArray(read('selections', [])) ? read('selections', []) : [];
            const remaining = curSels.filter((s) => !removed.has(String(s.mesh)));
            if (remaining.length !== curSels.length) applySelection(remaining);
          }
          setEditStep('Applied fast patch', 'done');
          batch(() => {
            write('isEditing', false);
            write('promptText', '');
          });
          showToast('Fast patch applied: ' + summary);
          return;
        }
        patchErr = new Error((receipt && receipt.error) || 'Fast patch was rejected');
      }

      if (speedMode === 'fast' || !hasSource) {
        throw patchErr || new Error('Fast patch failed');
      }
      setEditStep('Falling back to full edit...', 'running');
    }

    if (!hasSource) {
      throw new Error('Open a .js scene script for full edits, or switch Speed to Fast for .glb patches.');
    }

    if (typeof bundle.editScene !== 'function') {
      throw new Error('three-live-ai editScene unavailable in viewer bundle');
    }
    setEditStep('Editing scene via ' + cfg.label + '...', 'running');
    if (typeof tl.setAttribute === 'function') tl.setAttribute('allow-client-scripts', '');
    const cam = captureLiveCamera();
    const result = await bundle.editScene(tl, prompt, {
      provider,
      source,
      selection: selections.map((s) => s.mesh),
    });
    if (!result || !result.applied) {
      throw new Error((result && result.error) || 'Scene edit failed validation');
    }
    ctx.activeDirectSource = result.code;
    ctx.localPatchUndoDepth = 0;
    let syncedToBridge = false;
    if (isBridgeProjectActive()) {
      setEditStep('Saving updated script to bridge...', 'running');
      const base = normalizeBaseUrl(read('bridgeUrl', ''));
      const targetPath = String(read('entryFile', '') || '').trim() || 'scene.js';
      const targetName = targetPath.split('/').pop() || 'scene.js';
      try {
        const upRes = await fetch(apiUrl(base, '/project/files?rebuild=1'), {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            rebuild: true,
            summary: prompt.slice(0, 72),
            files: [
              {
                path: targetPath,
                name: targetName,
                kind: 'source',
                content: result.code,
                activate: true,
              },
            ],
          }),
        });
        if (upRes.ok) {
          const upJson = await upRes.json();
          if (upJson && upJson.project) {
            applyProject(upJson.project, base, true);
            syncedToBridge = true;
          }
        }
      } catch {
        // Keep hot-swapped preview even if bridge persistence fails.
      }
      if (!syncedToBridge) {
        // Clear stale modelUrl so restoring v1 sees nextUrl !== prevUrl and reloads cleanly.
        write('modelUrl', '');
      }
    } else {
      if (ctx.localVersions.length === 0) resetLocalVersions('code', source, 'Initial script');
      pushLocalVersion('code', result.code, prompt.slice(0, 64));
    }
    // Note: when not synced to a rebuilt bridge GLB, editScene() already
    // hot-swapped result.code into `tl` without overwriting inlineCode.
    batch(() => {
      if (cam.orbit) write('pinnedCameraOrbit', cam.orbit);
      if (cam.target) write('pinnedCameraTarget', cam.target);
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
    setEditStep('Failed', 'error');
    batch(() => {
      if (!ctx.pendingImage && !ctx.pendingMediaJob) write('directPendingImage', '');
      write('isEditing', false);
      write('editError', err && err.message ? err.message : String(err));
    });
  }
}
