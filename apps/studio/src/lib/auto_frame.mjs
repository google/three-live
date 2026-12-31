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
 * Shared multi-step vision Auto-frame controller (with `AbortController`
 * cancellation and single-step undo) across Web, Android, and iOS using
 * `threeLive.capturePhoto`, `threeLive.readCamera`, `Aether.blobs`, and
 * `Aether.secureStorage`.
 */

import {resolveLiveOrbitAndTarget} from './camera_controller.mjs';
import {parseAutoFrameResponse} from './camera_framing.mjs';
import {
  callDirectVisionAutoFrame,
  getDirectConfigMeta,
  isDirectConfiguredMeta,
  makeUniqueBlobPlaceholder,
} from './llm_providers.mjs';
import {
  openAutoFrameAiSettings,
  resolveEffectiveOrientation,
  startPhotoCapture,
} from './photo_controller.mjs';
import {
  asStr,
  batch,
  callHost,
  getFetch,
  isBridgeProjectActive,
  readArray,
  readBool,
  readNum,
  readStr,
  releaseBlobSafe,
  sctx,
  showToast,
  sreg,
  write,
} from './studio_store.mjs';
import {apiUrl, normalizeBaseUrl} from './url_utils.mjs';

function syncStageIfOpen() {
  if (!readBool('photoOpen', false)) return;
  void callHost('studio.host.viewport', {
    op: 'syncPhotoStage',
    photoWidth: readNum('photoWidth', 0),
    photoHeight: readNum('photoHeight', 0),
  }).catch(() => {});
}

function abortableDelay(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve(undefined);
      return;
    }
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        try { signal.removeEventListener('abort', finish); } catch { /* ignore */ }
      }
      resolve(undefined);
    };
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', finish, {once: true});
    }
    timer = setTimeout(finish, ms);
  });
}

async function fetchAutoFrameSceneSummary(visibleNames) {
  if (isBridgeProjectActive()) {
    const fetchFn = getFetch();
    if (fetchFn) {
      try {
        const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
        const res = await fetchFn(apiUrl(base, '/project/scene-summary'));
        if (res && res.ok) {
          const data = await res.json();
          if (data && data.ok) return {bounds: data.bounds || null, items: data.items || []};
        }
      } catch {
        // Fall back to lightweight client summary below.
      }
    }
  }
  const names = Array.isArray(visibleNames) && visibleNames.length > 0 ? visibleNames : readArray('layerNames');
  return {
    bounds: null,
    items: names
      .slice(0, 64)
      .map((n) => ({name: asStr(n, '')}))
      .filter((x) => x.name),
  };
}

export function cancelAutoFrame() {
  sctx.frameAutoGen += 1;
  if (sctx.frameAutoAbort) {
    try { sctx.frameAutoAbort.abort(); } catch { /* ignore */ }
    sctx.frameAutoAbort = null;
  }
  batch(() => {
    write('frameAutoBusy', false);
    write('frameAutoStatus', 'Auto-frame canceled');
  });
}

export function undoFrame() {
  const prev = sctx.frameUndoPose;
  sctx.frameUndoPose = null;
  if (!prev || typeof prev !== 'object') return;
  const prevNav = asStr(prev.navigation, '').trim() || 'orbit';
  const orbit = asStr(prev.orbit, '');
  const target = asStr(prev.target, '');
  const fov = asStr(prev.fieldOfView, '');
  const maxFov = asStr(prev.maxFieldOfView, '');
  const prevShift = Number(prev.cameraLensShift) || 0;
  const pitchDeg = typeof prev.pitchDeg === 'number' && Number.isFinite(prev.pitchDeg) ? prev.pitchDeg : NaN;
  const yawDeg = typeof prev.yawDeg === 'number' && Number.isFinite(prev.yawDeg) ? prev.yawDeg : NaN;
  const eyeHeight = typeof prev.eyeHeight === 'number' && Number.isFinite(prev.eyeHeight) ? prev.eyeHeight : NaN;
  sctx.lastCameraTarget = target || readStr('defaultCameraTarget', '') || sctx.sceneDefaultTarget;
  sctx.lastWalkPitchDeg = pitchDeg;
  batch(() => {
    write('viewerBookmarkName', '');
    write('navigation', prevNav);
    write('pinnedCameraOrbit', orbit);
    write('lastCameraOrbit', orbit);
    write('pinnedCameraTarget', target);
    write('fieldOfView', fov);
    write('maxFieldOfView', maxFov);
    write('walkFov', Number(prev.walkFov) || 70);
    write('frameEyeHeight', Number.isFinite(eyeHeight) ? eyeHeight : 1.65);
    write('cameraLensShift', prevShift);
    write('frameLensMm', Number(prev.frameLensMm) || 0);
    write('frameIsLevel', Boolean(prev.frameIsLevel));
    write('activeBookmark', asStr(prev.activeBookmark, ''));
    write('frameHasUndo', false);
    write('frameAutoStatus', 'Restored previous view');
    write('frameAutoError', '');
  });
  const isWalk = prevNav === 'walkthrough' || prevNav === 'fly';
  const hasEyePos = Array.isArray(prev.eyePosition) && prev.eyePosition.length >= 3;
  let action = null;
  if (orbit || target || (isWalk && hasEyePos)) {
    action = {jump: true};
    if (sctx.platform !== 'android' || !isWalk || !hasEyePos) {
      if (orbit) action.orbit = orbit;
      if (target) action.target = target;
    }
    if (isWalk) {
      if (hasEyePos) action.eyePosition = prev.eyePosition;
      if (Number.isFinite(yawDeg)) action.yawDeg = yawDeg;
      if (Number.isFinite(pitchDeg)) action.pitchDeg = pitchDeg;
      if (Number.isFinite(eyeHeight)) action.eyeHeight = eyeHeight;
    }
  }
  const photoOpen = readBool('photoOpen', false);
  void callHost('studio.host.viewport', {
    op: 'applyUndoFrame',
    nav: prevNav,
    fieldOfView: fov,
    maxFieldOfView: maxFov,
    shift: prevShift,
    target: sctx.lastCameraTarget,
    pitchDeg: Number.isFinite(pitchDeg) ? pitchDeg : null,
    action,
    photoOpen,
  }).catch(() => {});
  if (photoOpen && typeof setTimeout === 'function') {
    setTimeout(() => {
      if (readBool('photoOpen', false)) {
        void startPhotoCapture(undefined, true);
      }
    }, 150);
  }
}

function copyWalkPoseFields(dst, wp) {
  if (!wp || typeof wp !== 'object' || !Array.isArray(wp.eyePosition) || wp.eyePosition.length < 3) return;
  dst.eyePosition = wp.eyePosition.slice(0, 3).map(Number);
  if (Number.isFinite(Number(wp.yawDeg))) dst.yawDeg = Number(wp.yawDeg);
  if (Number.isFinite(Number(wp.pitchDeg))) dst.pitchDeg = Number(wp.pitchDeg);
  if (Number.isFinite(Number(wp.eyeHeight))) dst.eyeHeight = Number(wp.eyeHeight);
}

export async function autoFrameShot() {
  if (!readBool('hasModel', false) || readBool('frameAutoBusy', false)) return;
  const useBridge = isBridgeProjectActive() && sctx.bridgeCapabilities.has('auto-frame');
  const directCfg = getDirectConfigMeta();
  const useDirect = isDirectConfiguredMeta(directCfg);
  if (!useBridge && !useDirect) {
    write(
      'frameAutoError',
      'Connect a Direct API key or bridge --frame-cmd in AI Settings to use Auto-frame.',
    );
    syncStageIfOpen();
    openAutoFrameAiSettings();
    return;
  }
  const vp = await callHost('studio.host.viewport', {op: 'photoViewport'}).catch(() => null);
  const orient = resolveEffectiveOrientation(undefined, vp);
  const aspectRatio = orient === 'portrait' ? '3:4' : '4:3';
  const targetAspect = orient === 'portrait' ? 3 / 4 : 4 / 3;
  const gen = ++sctx.frameAutoGen;
  if (sctx.frameAutoAbort) {
    try { sctx.frameAutoAbort.abort(); } catch { /* ignore */ }
  }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  sctx.frameAutoAbort = ctrl;
  const signal = ctrl ? ctrl.signal : undefined;

  const live0 = await callHost('threeLive.readCamera', {}).catch(() => null);
  if (gen !== sctx.frameAutoGen) return;
  const {orbit: orbit0, target: target0} = resolveLiveOrbitAndTarget(live0);
  const nav0 = readStr('navigation', 'orbit') || 'orbit';
  const eh0 = readNum('frameEyeHeight', 1.65);
  const undoPose = {
    navigation: nav0,
    orbit: orbit0 || readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', ''),
    target: target0 || readStr('pinnedCameraTarget', ''),
    fieldOfView: readStr('fieldOfView', ''),
    maxFieldOfView: readStr('maxFieldOfView', ''),
    walkFov: readNum('walkFov', 70),
    eyeHeight: eh0,
    cameraLensShift: readNum('cameraLensShift', 0),
    frameLensMm: readNum('frameLensMm', 0),
    frameIsLevel: readBool('frameIsLevel', false),
    activeBookmark: readStr('activeBookmark', ''),
  };
  if (nav0 === 'walkthrough' || nav0 === 'fly') {
    copyWalkPoseFields(undoPose, (live0 && live0.walkPose) || sctx.lastWalkPose);
  }
  sctx.frameUndoPose = undoPose;
  batch(() => {
    write('frameAutoBusy', true);
    write('frameAutoError', '');
    write('frameAutoStatus', 'Step 1/4 · Inspecting scene…');
    write('frameHasUndo', true);
    if (readBool('photoMode', false)) {
      write('frameOpen', false);
      write('sunOpen', false);
    }
  });
  syncStageIfOpen();

  const history = [];
  let sceneSummary = null;
  let appliedAny = false;
  let appliedOnLastStep = false;
  let lastNote = '';
  let hadError = false;
  try {
    const fetchFn = getFetch();
    for (let step = 1; step <= 4; step++) {
      if (gen !== sctx.frameAutoGen || (signal && signal.aborted)) return;
      write('frameAutoStatus', 'Step ' + step + '/4 · Capturing view…');
      if (sctx.platform === 'web' && typeof requestAnimationFrame === 'function') {
        await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      }
      if (gen !== sctx.frameAutoGen || (signal && signal.aborted)) return;
      let rawBlobId = '';
      let snapBlobId = '';
      try {
        const cap = await callHost('threeLive.capturePhoto', {
          options: {mimeType: 'image/png', scale: 1, maxDimension: 2048},
        });
        rawBlobId = asStr(cap && cap.blobId, '').trim();
        if (gen !== sctx.frameAutoGen || (signal && signal.aborted)) return;
        if (!rawBlobId) throw new Error('Viewer returned empty frame');
        if (step === 1 && (nav0 === 'walkthrough' || nav0 === 'fly') && !undoPose.eyePosition) {
          copyWalkPoseFields(undoPose, cap && cap.walkPose);
        }
        const resized = await callHost('studio.host.image.prepare', {
          op: 'resize',
          blobId: rawBlobId,
          aspectRatio: targetAspect,
          maxEdge: 768,
          mimeType: 'image/png',
          name: 'autoframe.png',
        });
        snapBlobId = asStr(resized && resized.blobId, '').trim() || rawBlobId;
        if (gen !== sctx.frameAutoGen || (signal && signal.aborted)) return;
        const snapMime = asStr(resized && resized.mimeType, 'image/png') || 'image/png';
        const snapFov = Number.isFinite(Number(cap && cap.fovDeg)) && Number(cap.fovDeg) > 0 ? Number(cap.fovDeg) : 30;
        if (!sceneSummary) {
          sceneSummary = await fetchAutoFrameSceneSummary(cap && cap.visibleNames);
          if (gen !== sctx.frameAutoGen || (signal && signal.aborted)) return;
        }
        const live = await callHost('threeLive.readCamera', {}).catch(() => null);
        if (gen !== sctx.frameAutoGen || (signal && signal.aborted)) return;
        const {orbit: curOrbit, target: curTarget} = resolveLiveOrbitAndTarget(live);
        const nav = readStr('navigation', 'orbit') || 'orbit';
        const sels = readArray('selections')
          .map((s) => (s && s.mesh ? asStr(s.mesh, '') : ''))
          .filter(Boolean)
          .slice(0, 8);
        write('frameAutoStatus', 'Step ' + step + '/4 · Evaluating framing…');
        let proposal;
        if (useBridge) {
          if (!fetchFn) throw new Error('Network fetch unavailable');
          const base = normalizeBaseUrl(readStr('bridgeUrl', sctx.defaultBridgeUrl));
          const metaPayload = {
            step,
            maxSteps: 4,
            navigation: nav,
            orbit: curOrbit || readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', ''),
            target: curTarget || readStr('pinnedCameraTarget', ''),
            fovDeg: snapFov,
            orientation: orient,
            aspectRatio,
            activeBookmark: readStr('activeBookmark', ''),
            selection: sels,
            history,
            sceneSummary,
          };
          const placeholder = makeUniqueBlobPlaceholder(JSON.stringify(metaPayload));
          const res = await fetchFn(apiUrl(base, '/project/frame'), {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            signal,
            body: JSON.stringify({
              imageBase64: placeholder,
              mimeType: snapMime,
              ...metaPayload,
            }),
            bodyBlobSubstitutions: {[placeholder]: {blobId: snapBlobId, encoding: 'base64'}},
          });
          const data = await res.json();
          if (!res.ok || !data || !data.ok) {
            throw new Error(asStr(data && data.error, 'Auto-frame HTTP ' + res.status));
          }
          proposal = parseAutoFrameResponse(data.proposal);
        } else {
          const userText =
            'Evaluate the attached viewport screenshot and return the next camera JSON:\n' +
            JSON.stringify({
              step,
              maxSteps: 4,
              navigation: nav,
              orbit: curOrbit || readStr('lastCameraOrbit', '') || readStr('pinnedCameraOrbit', ''),
              target: curTarget || readStr('pinnedCameraTarget', ''),
              fovDeg: snapFov,
              orientation: orient,
              aspectRatio,
              activeBookmark: readStr('activeBookmark', ''),
              selection: sels,
              previousCritiques: history.slice(-4),
              sceneSummary,
            });
          proposal = await callDirectVisionAutoFrame(directCfg, snapBlobId, snapMime, userText, signal);
        }
        if (gen !== sctx.frameAutoGen || (signal && signal.aborted)) return;
        if (proposal.orbit || proposal.target || proposal.eyePosition || proposal.fovDeg !== undefined) {
          if (typeof sreg.applyCameraRelay === 'function') {
            await sreg.applyCameraRelay({...proposal, jump: true});
          }
          appliedAny = true;
          appliedOnLastStep = true;
        } else {
          appliedOnLastStep = false;
        }
        const note = proposal.critique || (proposal.done ? 'Framing complete' : 'Adjusted camera');
        lastNote = note;
        history.push(note);
        write('frameAutoStatus', note);
        if (proposal.done) break;
      } finally {
        if (snapBlobId && snapBlobId !== rawBlobId) await releaseBlobSafe(snapBlobId);
        if (rawBlobId) await releaseBlobSafe(rawBlobId);
      }
      await abortableDelay(350, signal);
      appliedOnLastStep = false;
    }
  } catch (err) {
    if (gen !== sctx.frameAutoGen) return;
    hadError = true;
    const msg = err && err.message ? err.message : asStr(err, 'Auto-frame failed');
    write('frameAutoError', msg.slice(0, 220));
    write('frameAutoStatus', '');
    syncStageIfOpen();
  } finally {
    if (gen === sctx.frameAutoGen) {
      sctx.frameAutoAbort = null;
      write('frameAutoBusy', false);
      if (!appliedAny) {
        sctx.frameUndoPose = null;
        write('frameHasUndo', false);
      }
    }
  }
  if (gen === sctx.frameAutoGen && !hadError) {
    if (appliedAny && readBool('photoOpen', false)) {
      if (appliedOnLastStep) {
        await abortableDelay(150, undefined);
      }
      if (gen === sctx.frameAutoGen && readBool('photoOpen', false)) {
        await startPhotoCapture(orient, true);
      }
    } else if (!appliedAny) {
      showToast(lastNote || 'Framing already looks balanced');
    }
  }
}
