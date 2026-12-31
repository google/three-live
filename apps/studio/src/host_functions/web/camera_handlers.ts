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
  emitCameraAction,
  exitWalkthroughIfEnteringOrbit,
  syncWebLensShiftAttr,
} from './camera.ts';
import {syncPhotoStageLayout} from './photo.ts';
import {ctx} from './state.ts';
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
};
