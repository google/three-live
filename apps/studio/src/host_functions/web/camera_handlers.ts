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
  parseAutoFrameResponse as parseAutoFrameJson,
} from '../../lib/camera_framing.mjs';
import {
  applyCameraRelayPayload,
  callDirectVisionAutoFrame,
  captureLiveCamera,
  captureSilentViewportSnapshot,
  captureWalkthroughPose,
  emitCameraAction,
  exitWalkthroughIfEnteringOrbit,
  fetchAutoFrameSceneSummary,
  syncWebLensShiftAttr,
} from './camera.ts';
import {
  resolvePhotoCaptureOrientation,
  startPhotoCapture,
  syncPhotoStageLayout,
} from './photo.ts';
import {
  apiUrl,
  batch,
  ctx,
  getDirectConfig,
  isBridgeProjectActive,
  isDirectConfigured,
  normalizeBaseUrl,
  read,
  rt,
  showToast,
  write,
} from './state.ts';
import {
  applyCameraAttrs,
  ensureCameraOutsideRoomForAutoRotate,
  removeAttrIfPresent,
  resetViewState,
  setAttrIfChanged,
  viewportElement,
} from './viewport.ts';

export const cameraHandlers = {
  'studio.host.camera': {
    run: ({args}) => {
      const a = args || {};
      const op = String(a.op || '');
      const tl = viewportElement();
      if (op === 'syncCamera') {
        if (a.hasTarget && typeof a.target === 'string') ctx.lastCameraTarget = a.target;
        if (a.hasPitch) {
          ctx.lastWalkPitchDeg = typeof a.pitchDeg === 'number' && Number.isFinite(a.pitchDeg) ? a.pitchDeg : NaN;
        }
        return {ok: true};
      }
      if (op === 'setNavigation') {
        ctx.lastWalkPitchDeg = NaN;
        syncWebLensShiftAttr(tl, 0);
        return {ok: true};
      }
      if (op === 'level') {
        if (tl) tl.removeAttribute('data-bookmark-name');
        if (typeof a.target === 'string' && a.target) ctx.lastCameraTarget = a.target;
        else if (a.isWalk && a.hasShift) ctx.lastWalkPitchDeg = 0;
        if (a.hasShift) syncWebLensShiftAttr(tl, Number(a.shift) || 0);
        if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        return {ok: true};
      }
      if (op === 'setLens') {
        const deg = Number(a.deg);
        if (tl) {
          tl.setAttribute('max-field-of-view', '100deg');
          if (a.nav !== 'walkthrough' && a.nav !== 'fly' && Number.isFinite(deg)) {
            tl.setAttribute('field-of-view', deg + 'deg');
          }
        }
        return {ok: true};
      }
      if (op === 'action') {
        if (tl && a.clearShift) tl.removeAttribute('data-bookmark-name');
        if (typeof a.target === 'string' && a.target) ctx.lastCameraTarget = a.target;
        if (a.clearShift) {
          ctx.lastWalkPitchDeg = NaN;
          syncWebLensShiftAttr(tl, 0);
        }
        if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        return {ok: true};
      }
      if (op === 'resetCamera') {
        const defTarget = String(a.target || '');
        const defMinFov = String(a.minFieldOfView || '');
        const defMaxFov = String(a.maxFieldOfView || '');
        ctx.lastCameraTarget = defTarget || ctx.sceneDefaultTarget;
        ctx.lastWalkPitchDeg = NaN;
        syncWebLensShiftAttr(tl, 0);
        if (tl) {
          if (defMinFov) setAttrIfChanged(tl, 'min-field-of-view', defMinFov);
          else removeAttrIfPresent(tl, 'min-field-of-view');
          if (defMaxFov) setAttrIfChanged(tl, 'max-field-of-view', defMaxFov);
          else removeAttrIfPresent(tl, 'max-field-of-view');
          if (typeof tl.resetTurntableRotation === 'function') {
            try { tl.resetTurntableRotation(0); } catch { /* ignore */ }
          }
        }
        if (a.orbit || a.target || a.fieldOfView || defMinFov || defMaxFov) {
          applyCameraAttrs({
            orbit: String(a.orbit || ''),
            target: defTarget,
            minFieldOfView: defMinFov,
            maxFieldOfView: defMaxFov,
            fieldOfView: String(a.fieldOfView || ''),
          });
        }
        return {ok: true};
      }
      if (op === 'cancelAutoFrame') {
        ctx.frameAutoGen += 1;
        if (ctx.frameAutoAbort) {
          try { ctx.frameAutoAbort.abort(); } catch { /* ignore */ }
          ctx.frameAutoAbort = null;
        }
        return {ok: true};
      }
      if (op === 'popUndoFrame') {
        const pose = ctx.frameUndoPose || null;
        ctx.frameUndoPose = null;
        return {pose};
      }
      if (op === 'applyUndoFrame') {
        const nav = String(a.nav || 'orbit');
        if (tl) {
          tl.removeAttribute('data-bookmark-name');
          if (nav === 'orbit') exitWalkthroughIfEnteringOrbit(tl, 'orbit');
          else if (nav === 'walkthrough' || nav === 'fly') tl.setAttribute('navigation', nav);
          if (a.maxFieldOfView) tl.setAttribute('max-field-of-view', String(a.maxFieldOfView));
          else tl.removeAttribute('max-field-of-view');
          if (nav === 'orbit') {
            if (a.fieldOfView) tl.setAttribute('field-of-view', String(a.fieldOfView));
            else tl.removeAttribute('field-of-view');
          }
          syncWebLensShiftAttr(tl, Number(a.shift) || 0);
        }
        if (typeof a.target === 'string') ctx.lastCameraTarget = a.target;
        ctx.lastWalkPitchDeg = typeof a.pitchDeg === 'number' && Number.isFinite(a.pitchDeg) ? a.pitchDeg : NaN;
        if (a.action && typeof a.action === 'object') emitCameraAction(a.action);
        if (a.photoOpen) syncPhotoStageLayout();
        return {ok: true};
      }
      if (op === 'syncUserTouched') {
        if (typeof a.userTouchedMood === 'boolean') ctx.userTouchedMood = a.userTouchedMood;
        if (typeof a.userTouchedView === 'boolean') ctx.userTouchedView = a.userTouchedView;
        return {ok: true};
      }
      if (op === 'autoRotate') {
        ctx.userTouchedView = true;
        if (a.enabled) ensureCameraOutsideRoomForAutoRotate();
        return {ok: true};
      }
      if (op === 'setExposureAttr') {
        ctx.userTouchedView = true;
        if (tl && a.value !== undefined) setAttrIfChanged(tl, 'exposure', String(a.value));
        return {ok: true};
      }
      if (op === 'resetView') {
        resetViewState(true);
        return {ok: true};
      }
      return {ok: false};
    },
  },
  'studio.autoFrameShot': {
    run: async () => {
      if (!read('hasModel', false) || read('frameAutoBusy', false)) return;
      const useBridge = isBridgeProjectActive() && ctx.bridgeCapabilities.has('auto-frame');
      const directCfg = getDirectConfig();
      const useDirect = isDirectConfigured(directCfg);
      if (!useBridge && !useDirect) {
        write(
          'frameAutoError',
          'Connect a Direct API key or bridge --frame-cmd in AI Settings to use Auto-frame.',
        );
        if (read('photoOpen', false)) syncPhotoStageLayout();
        rt.emitHostEvent({type: 'openAutoFrameAiSettings'});
        return;
      }
      const orient = resolvePhotoCaptureOrientation(undefined);
      const aspectRatio = orient === 'portrait' ? '3:4' : '4:3';
      const gen = ++ctx.frameAutoGen;
      if (ctx.frameAutoAbort) {
        try {
          ctx.frameAutoAbort.abort();
        } catch {
          // Ignore.
        }
      }
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      ctx.frameAutoAbort = ctrl;
      const live0 = captureLiveCamera();
      const nav0 = String(read('navigation', 'orbit'));
      const eh0 = Number(read('frameEyeHeight', 1.65));
      ctx.frameUndoPose = {
        navigation: nav0,
        orbit: live0.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', '')),
        target: live0.target || String(read('pinnedCameraTarget', '')),
        fieldOfView: String(read('fieldOfView', '')),
        maxFieldOfView: String(read('maxFieldOfView', '')),
        walkFov: Number(read('walkFov', 70)),
        eyeHeight: eh0,
        cameraLensShift: Number(read('cameraLensShift', 0)),
        frameLensMm: Number(read('frameLensMm', 0)),
        frameIsLevel: Boolean(read('frameIsLevel', false)),
        activeBookmark: String(read('activeBookmark', '')),
      };
      if (nav0 === 'walkthrough' || nav0 === 'fly') {
        const wtPose = captureWalkthroughPose(viewportElement(), eh0);
        if (wtPose) Object.assign(ctx.frameUndoPose, wtPose);
      }
      batch(() => {
        write('frameAutoBusy', true);
        write('frameAutoError', '');
        write('frameAutoStatus', 'Step 1/4 · Inspecting scene…');
        write('frameHasUndo', true);
        if (read('photoMode', false)) {
          write('frameOpen', false);
          write('sunOpen', false);
        }
      });
      if (read('photoOpen', false)) syncPhotoStageLayout();
      const history = [];
      let sceneSummary = null;
      let appliedAny = false;
      let appliedOnLastStep = false;
      let lastNote = '';
      let hadError = false;
      try {
        for (let step = 1; step <= 4; step++) {
          if (gen !== ctx.frameAutoGen) return;
          write('frameAutoStatus', 'Step ' + step + '/4 · Capturing view…');
          const snap = await captureSilentViewportSnapshot(768, orient);
          if (gen !== ctx.frameAutoGen) return;
          if (!sceneSummary) {
            sceneSummary = await fetchAutoFrameSceneSummary();
            if (gen !== ctx.frameAutoGen) return;
          }
          const live = captureLiveCamera();
          const nav = String(read('navigation', 'orbit'));
          const curOrbit = live.orbit || String(read('lastCameraOrbit', '') || read('pinnedCameraOrbit', ''));
          const curTarget = live.target || String(read('pinnedCameraTarget', ''));
          const sels = Array.isArray(read('selections', []))
            ? read('selections', []).map((s) => s && s.mesh).filter(Boolean).slice(0, 8)
            : [];
          write('frameAutoStatus', 'Step ' + step + '/4 · Evaluating framing…');
          let proposal;
          if (useBridge) {
            const base = normalizeBaseUrl(read('bridgeUrl', ''));
            const res = await fetch(apiUrl(base, '/project/frame'), {
              method: 'POST',
              headers: {'Content-Type': 'application/json'},
              signal: ctrl ? ctrl.signal : undefined,
              body: JSON.stringify({
                imageBase64: snap.imageBase64,
                mimeType: snap.mimeType,
                step,
                maxSteps: 4,
                navigation: nav,
                orbit: curOrbit,
                target: curTarget,
                fovDeg: snap.fovDeg,
                orientation: orient,
                aspectRatio,
                activeBookmark: String(read('activeBookmark', '')),
                selection: sels,
                history,
                sceneSummary,
              }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
              throw new Error((data && data.error) || 'Auto-frame HTTP ' + res.status);
            }
            proposal = parseAutoFrameJson(data.proposal);
          } else {
            const userText =
              'Evaluate the attached viewport screenshot and return the next camera JSON:\n' +
              JSON.stringify({
                step,
                maxSteps: 4,
                navigation: nav,
                orbit: curOrbit,
                target: curTarget,
                fovDeg: snap.fovDeg,
                orientation: orient,
                aspectRatio,
                activeBookmark: String(read('activeBookmark', '')),
                selection: sels,
                previousCritiques: history.slice(-4),
                sceneSummary,
              });
            proposal = await callDirectVisionAutoFrame(
              directCfg,
              snap.imageBase64,
              snap.mimeType,
              userText,
              ctrl ? ctrl.signal : undefined,
            );
          }
          if (gen !== ctx.frameAutoGen) return;
          if (proposal.orbit || proposal.target || proposal.eyePosition || proposal.fovDeg !== undefined) {
            applyCameraRelayPayload({...proposal, jump: true});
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
          await new Promise((resolve) => setTimeout(resolve, 350));
          appliedOnLastStep = false;
        }
      } catch (err) {
        if (gen !== ctx.frameAutoGen) return;
        hadError = true;
        const msg = err && err.message ? err.message : String(err || 'Auto-frame failed');
        write('frameAutoError', msg.slice(0, 220));
        write('frameAutoStatus', '');
        if (read('photoOpen', false)) syncPhotoStageLayout();
      } finally {
        if (gen === ctx.frameAutoGen) {
          ctx.frameAutoAbort = null;
          write('frameAutoBusy', false);
          if (!appliedAny) {
            ctx.frameUndoPose = null;
            write('frameHasUndo', false);
          }
        }
      }
      if (gen === ctx.frameAutoGen && !hadError) {
        if (appliedAny && read('photoOpen', false)) {
          if (appliedOnLastStep) {
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
          if (gen === ctx.frameAutoGen && read('photoOpen', false)) {
            await startPhotoCapture(orient);
          }
        } else if (!appliedAny) {
          showToast(lastNote || 'Framing already looks balanced');
        }
      }
    },
  },
};
