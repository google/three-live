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

import {formatLoadingLabel} from '../../lib/loading_label.mjs';
import {syncPhotoStageLayout} from './photo.ts';
import {aether, batch, ctx, isBridgeProjectActive, read, rt, showToast, write} from './state.ts';
import {
  applyCameraAttrs,
  applyViewerAttrs,
  cancelQualityRamp,
  cancelSafetyReveal,
  clearSelection,
  isViewportEvent,
  isViewportLoaded,
  startQualityRamp,
} from './viewport.ts';

export function attachWebDomListeners(isMobileUa, isHeadsetUa) {
      ctx.isMobile = Boolean(isMobileUa && !isHeadsetUa);
      const enableArIfSupported = () => {
        const tl = document.querySelector('three-live');
        if (tl) tl.setAttribute('ar', '');
      };
      if (isMobileUa && !isHeadsetUa) {
        enableArIfSupported();
      } else if (navigator.xr && typeof navigator.xr.isSessionSupported === 'function') {
        const supports = (mode) => navigator.xr.isSessionSupported(mode).catch(() => false);
        Promise.all([supports('immersive-ar'), supports('immersive-vr')]).then(([ar, vr]) => {
          if (!ar && !vr) return;
          // A desktop browser with a headset attached behaves like the headset.
          batch(() => {
            write('arAvailable', true);
            write('xrDevice', 'headset');
            write('xrEnterLabel', ar ? 'Enter AR' : 'Enter VR');
          });
          enableArIfSupported();
        });
      }

      window.addEventListener('resize', () => {
        if (read('photoOpen', false) || read('photoMode', false)) {
          syncPhotoStageLayout();
        }
      });

      window.addEventListener('beforeunload', (e) => {
        if (!read('hasModel', false)) return;
        const busy =
          Boolean(read('isEditing', false)) ||
          Boolean(read('frameAutoBusy', false)) ||
          Boolean(read('createMediaBusy', false));
        const hasLocalEdits =
          !isBridgeProjectActive() &&
          (Boolean(read('canUndo', false)) ||
            (Boolean(String(read('inlineCode', '') || '').trim()) &&
              !String(read('activeDemoId', '') || '').trim() &&
              !Boolean(read('urlBackedScript', false))));
        if (busy || hasLocalEdits) {
          e.preventDefault();
          e.returnValue = '';
        }
      });

      window.addEventListener('dragenter', (e) => {
        e.preventDefault();
        ctx.dragDepth++;
        write('isDraggingFile', true);
      });
      window.addEventListener('dragover', (e) => {
        e.preventDefault();
      });
      window.addEventListener('dragleave', () => {
        ctx.dragDepth = Math.max(0, ctx.dragDepth - 1);
        if (ctx.dragDepth === 0) write('isDraggingFile', false);
      });
      window.addEventListener('drop', (e) => {
        e.preventDefault();
        ctx.dragDepth = 0;
        write('isDraggingFile', false);
        const list = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        if (list.length > 0 && !read('createMediaBusy', false)) {
          const blobs = aether() && aether().blobs;
          if (!blobs || typeof blobs.register !== 'function') return;
          void (async () => {
            const handles = [];
            for (const file of list) {
              try {
                const h = await blobs.register(file, {
                  mimeType: file.type || 'application/octet-stream',
                  name: file.name || 'file',
                });
                if (h && h.blobId) {
                  handles.push({
                    blobId: h.blobId,
                    name: file.name || h.name || 'file',
                    mimeType: file.type || h.mimeType || '',
                    byteLength: Number(h.byteLength || file.size) || 0,
                  });
                }
              } catch { /* ignore individual drop failure */ }
            }
            if (handles.length > 0) rt.emitHostEvent({type: 'droppedFiles', handles});
          })();
        }
      });

      window.addEventListener(
        'pointerdown',
        (e) => {
          if (read('layersOpen', false)) {
            const target = e.target;
            const insideLayers =
              target && typeof target.closest === 'function' && Boolean(target.closest('#studio_layers_hud'));
            if (!insideLayers) {
              write('layersOpen', false);
            }
          }
          ctx.lastPointerMods = {
            shift: Boolean(e.shiftKey),
            ctrl: Boolean(e.ctrlKey),
            meta: Boolean(e.metaKey),
            at: performance.now(),
          };
          ctx.lastPointerDown = {
            x: e.clientX,
            y: e.clientY,
            button: e.button,
            onViewport: isViewportEvent(e),
          };
        },
        true,
      );
      window.addEventListener(
        'pointerup',
        (e) => {
          const now = performance.now();
          ctx.lastPointerMods = {
            shift: Boolean(e.shiftKey),
            ctrl: Boolean(e.ctrlKey),
            meta: Boolean(e.metaKey),
            at: now,
          };
          const down = ctx.lastPointerDown;
          ctx.lastPointerDown = null;
          if (!down || !down.onViewport || down.button !== 0) return;
          const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
          const isMulti = Boolean(e.shiftKey || e.ctrlKey || e.metaKey);
          if (dist < 5 && !isMulti) {
            setTimeout(() => {
              if (ctx.lastMeshClickAt < now) {
                clearSelection();
              }
            }, 30);
          }
        },
        true,
      );
      window.addEventListener(
        'click',
        (e) => {
          ctx.lastPointerMods = {
            shift: Boolean(e.shiftKey),
            ctrl: Boolean(e.ctrlKey),
            meta: Boolean(e.metaKey),
            at: performance.now(),
          };
        },
        true,
      );

      window.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        const targetEl = e.target;
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          targetEl &&
          targetEl.id === 'studio_photo_tweak_input' &&
          read('photoOpen', false) &&
          read('photoCanPhotoreal', false)
        ) {
          e.preventDefault();
          if (!read('photoRendering', false) && !read('photoBusy', false)) {
            rt.emitHostEvent({
              type: 'photorealRender',
              args: {
                tweak: String(targetEl.value !== undefined ? targetEl.value : read('photoTweak', '')),
                prompt: String(read('photoScenePrompt', '')),
              },
            });
          }
          return;
        }
        if (
          e.key === 'Enter' &&
          (e.metaKey || e.ctrlKey) &&
          targetEl &&
          targetEl.id === 'studio_prompt_input' &&
          read('drawerOpen', false) &&
          String(read('activeTab', 'edit')) === 'edit' &&
          !read('isEditing', false)
        ) {
          e.preventDefault();
          if (typeof targetEl.value === 'string') write('promptText', targetEl.value);
          rt.emitHostEvent({type: 'sendEdit'});
          return;
        }
        if (
          e.key === 'Enter' &&
          !e.shiftKey &&
          targetEl &&
          targetEl.id === 'studio_create_url_input' &&
          read('createModalOpen', false) &&
          !read('createUrlBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('createUrl', ''));
          write('createUrl', val);
          rt.emitHostEvent({type: 'openFromUrl', url: val});
          return;
        }
        if (
          (e.metaKey || e.ctrlKey) &&
          e.key === 'Enter' &&
          targetEl &&
          targetEl.id === 'studio_create_prompt_input' &&
          read('createModalOpen', false) &&
          !read('createPromptBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('createPromptText', ''));
          write('createPromptText', val);
          rt.emitHostEvent({type: 'submitCreateFromPrompt', prompt: val});
          return;
        }
        if (
          (e.metaKey || e.ctrlKey) &&
          (e.key === 'Enter' || (e.key && e.key.toLowerCase() === 's')) &&
          targetEl &&
          targetEl.id === 'studio_create_paste_input' &&
          read('createModalOpen', false) &&
          !read('createPasteBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('createPasteCode', ''));
          write('createPasteCode', val);
          rt.emitHostEvent({
            type: 'compilePastedScript',
            filename: String(read('createPasteFilename', 'scene.js')),
          });
          return;
        }
        if (
          (e.metaKey || e.ctrlKey) &&
          (e.key === 'Enter' || (e.key && e.key.toLowerCase() === 's')) &&
          targetEl &&
          targetEl.id === 'studio_script_modal_input' &&
          read('scriptModalOpen', false) &&
          !read('scriptModalBusy', false)
        ) {
          e.preventDefault();
          const val = String(targetEl.value !== undefined ? targetEl.value : read('scriptModalCode', ''));
          write('scriptModalCode', val);
          if (val !== String(read('scriptModalOriginal', '')) || read('scriptModalError', '')) {
            rt.emitHostEvent({
              type: 'recompileScript',
              path: String(read('scriptModalPath', '') || read('entryFile', 'scene.js')),
            });
          }
          return;
        }
        const tag = targetEl && targetEl.tagName ? String(targetEl.tagName).toLowerCase() : '';
        const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(e.target && e.target.isContentEditable);
        if ((e.metaKey || e.ctrlKey) && e.key && e.key.toLowerCase() === 'k') {
          const open = Boolean(read('drawerOpen', false));
          const tab = String(read('activeTab', 'edit'));
          if (!open && !read('hasModel', false)) {
            if (!read('createModalOpen', false) && !read('backendModalOpen', false)) {
              e.preventDefault();
              rt.emitHostEvent({type: 'openCreateDialog', intent: 'create', tab: 'prompt'});
            }
            return;
          }
          e.preventDefault();
          if (open && tab === 'edit') {
            write('drawerOpen', false);
            clearSelection();
          } else {
            batch(() => {
              write('drawerOpen', true);
              write('activeTab', 'edit');
            });
          }
          return;
        }
        if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'i' || e.key === 'I')) {
          const open = Boolean(read('drawerOpen', false));
          const tab = String(read('activeTab', 'edit'));
          if (!open && !read('hasModel', false)) return;
          e.preventDefault();
          clearSelection();
          if (open && tab === 'inspect') {
            write('drawerOpen', false);
          } else {
            batch(() => {
              write('drawerOpen', true);
              write('activeTab', 'inspect');
              write('historyOpen', false);
            });
          }
          return;
        }
        if (e.key === 'Escape') {
          if (e.defaultPrevented) return;
          if (read('backendModalOpen', false)) {
            batch(() => {
              write('backendModalTab', '');
              write('backendModalNotice', '');
              write('backendModalContext', '');
              write('backendModalOpen', false);
            });
          } else if (read('scriptModalOpen', false)) {
            rt.emitHostEvent({type: 'closeScriptModal'});
          } else if (read('createModalOpen', false)) {
            rt.emitHostEvent({type: 'closeCreateDialog'});
          } else if (read('photoOpen', false)) {
            if (read('photoMode', false)) rt.emitHostEvent({type: 'reframePhoto'});
            else write('photoOpen', false);
          } else if (read('frameSaveOpen', false)) {
            write('frameSaveOpen', false);
          } else if (read('frameOpen', false)) write('frameOpen', false);
          else if (read('sunOpen', false)) write('sunOpen', false);
          else if (read('photoMode', false)) rt.emitHostEvent({type: 'exitPhotoMode'});
          else if (read('layersOpen', false)) write('layersOpen', false);
          else if (clearSelection()) return;
          else if (read('navigation', 'orbit') !== 'orbit') {
            batch(() => {
              write('navigation', 'orbit');
              write('fieldOfView', String(read('defaultFieldOfView', '')));
            });
          }
          else if (read('drawerOpen', false)) write('drawerOpen', false);
          return;
        }
      });
      // Capture-phase modal guard: runs strictly before bubble-phase ThreeLiveElement
      // and WalkthroughController window listeners regardless of warm-cache script load
      // order. Stops Orbit + Walkthrough keys without calling preventDefault() so native
      // modal <button> Space activation continues to work.
      window.addEventListener(
        'keydown',
        (e) => {
          const target = e.target;
          const tag = target && target.tagName ? target.tagName.toUpperCase() : '';
          const typing =
            tag === 'INPUT' ||
            tag === 'TEXTAREA' ||
            tag === 'SELECT' ||
            Boolean(target && target.isContentEditable);
          if (
            typing ||
            e.metaKey ||
            !(
              read('backendModalOpen', false) ||
              read('scriptModalOpen', false) ||
              read('createModalOpen', false) ||
              read('photoOpen', false) ||
              read('frameSaveOpen', false)
            )
          ) {
            return;
          }
          const k = String(e.key || '');
          const c = String(e.code || '');
          if (e.ctrlKey && c !== 'ControlLeft' && c !== 'ControlRight') return;
          if (
            c === 'Space' ||
            c === 'ControlLeft' ||
            c === 'ControlRight' ||
            /^Key[WASDQERCFP]$/.test(c) ||
            /^(?:[wasdqercfpWASDQERCFP +\-=_]$|Arrow|Home$|Page(?:Up|Down)$)/.test(k)
          ) {
            if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          }
        },
        true,
      );

      // Re-apply viewer config & disable autoplay as soon as <three-live> materializes.
      const attachViewport = (tl) => {
        if (!tl || tl.__studioAttached) return;
        tl.__studioAttached = true;
        applyViewerAttrs(ctx.lastViewerConfig, tl, false);
        const defOrbit = String(read('pinnedCameraOrbit', '') || read('defaultCameraOrbit', ''));
        const defTarget = String(read('pinnedCameraTarget', '') || read('defaultCameraTarget', ''));
        const defFov = String(read('fieldOfView', '') || read('defaultFieldOfView', ''));
        const defMinFov = String(read('minFieldOfView', '') || read('defaultMinFieldOfView', ''));
        const defMaxFov = String(read('maxFieldOfView', '') || read('defaultMaxFieldOfView', ''));
        if (defOrbit || defTarget || defFov || defMinFov || defMaxFov) {
          applyCameraAttrs({
            orbit: defOrbit,
            target: defTarget,
            minFieldOfView: defMinFov,
            maxFieldOfView: defMaxFov,
            fieldOfView: defFov,
          }, tl);
        }
        const finishLoad = () => {
          cancelSafetyReveal();
          if (!(ctx.lastViewerConfig && ctx.lastViewerConfig.autoplay === true) && typeof tl.pause === 'function') {
            try {
              tl.pause();
            } catch {
              // Ignore.
            }
          }
          // Reveal the loading curtain right after Stage 0 renders, then ramp
          // deferred heavy effects (shadows, AO, bloom, full local lights) only
          // while settled frame times stay within budget.
          startQualityRamp(ctx.lastViewerConfig, tl, {reveal: true});
        };
        if (isViewportLoaded(tl)) {
          finishLoad();
        }
        const scheduleSafetyReveal = (delayMs) => {
          if (ctx.safetyTimer) return;
          const gen = ctx.safetyRevealGen;
          ctx.safetyTimer = setTimeout(() => {
            ctx.safetyTimer = null;
            if (gen !== ctx.safetyRevealGen || !read('isLoadingModel', false)) return;
            if (isViewportLoaded(tl) || (typeof tl.getLoadedModel === 'function' && tl.getLoadedModel())) {
              finishLoad();
            } else {
              // Model is still parsing/prewarming shaders; keep checking rather
              // than dropping deferred shadow/AO/bloom attributes or the curtain.
              scheduleSafetyReveal(2000);
            }
          }, delayMs);
        };
        tl.addEventListener('progress', (ev) => {
          if (!read('isLoadingModel', false)) return;
          const p = ev && ev.detail && typeof ev.detail.totalProgress === 'number' ? ev.detail.totalProgress : -1;
          if (p >= 0.94) {
            write('loadingLabel', formatLoadingLabel(read('title', 'model'), p));
            scheduleSafetyReveal(12000);
          } else if (p >= 0) {
            cancelSafetyReveal();
            if (p > 0) {
              write('loadingLabel', formatLoadingLabel(read('title', 'model'), p));
            }
          }
        });
        tl.addEventListener('load', finishLoad);
        tl.addEventListener('measurecancel', () => {
          write('measureReadout', '');
        });
        tl.addEventListener('measureclear', () => {
          write('measureReadout', '');
        });
        tl.addEventListener('flight-change', (ev) => {
          const flying = Boolean(ev && ev.detail && ev.detail.flying);
          showToast(flying ? 'Fly mode — press Shift+F or click Walk to walk' : 'Walk mode');
        });
        tl.addEventListener('camera-change', () => {
          ctx.qualityRamp?.notifyInteraction();
          if (read('bridgeConnected', false)) {
            rt.emitHostEvent({type: 'syncBridgeContext'});
          }
        });
        const clearContextLostTimer = () => {
          if (ctx.contextLostTimer) {
            clearTimeout(ctx.contextLostTimer);
            ctx.contextLostTimer = null;
          }
        };
        tl.addEventListener('three-renderer-fallback', (ev) => {
          const detail = ev && ev.detail;
          if (!detail || detail.to !== 'webgl2') return;
          ctx.safeMode = true;
          cancelQualityRamp();
          applyViewerAttrs(ctx.lastViewerConfig, tl, false, {preserveSolar: true});
          showToast('WebGPU unavailable — switched to WebGL2 (reduced quality).');
        });
        tl.addEventListener('three-context-lost', (ev) => {
          const api = ev && ev.detail && ev.detail.api;
          ctx.safeMode = true;
          cancelQualityRamp();
          applyViewerAttrs(ctx.lastViewerConfig, tl, false, {preserveSolar: true});
          clearContextLostTimer();
          if (api !== 'webgpu') {
            showToast('Graphics context lost — restoring at reduced quality…');
            ctx.contextLostTimer = setTimeout(() => {
              ctx.contextLostTimer = null;
              if (tl.viewer && typeof tl.viewer.isContextLost === 'function' && tl.viewer.isContextLost()) {
                showToast('Graphics context lost — reload or close the scene.');
              }
            }, 3000);
          } else {
            if (read('hasModel', false)) {
              batch(() => {
                write('isLoadingModel', true);
                write('loadingLabel', 'Restoring view…');
              });
            }
            ctx.contextLostTimer = setTimeout(() => {
              ctx.contextLostTimer = null;
              if (!tl.viewer || (typeof tl.viewer.isContextLost === 'function' && tl.viewer.isContextLost())) {
                write('isLoadingModel', false);
                showToast('WebGPU device lost — reload to recover.');
              }
            }, 1500);
          }
        });
        tl.addEventListener('three-context-restored', (ev) => {
          clearContextLostTimer();
          const detail = ev && ev.detail;
          if (ctx.safeMode) {
            applyViewerAttrs(ctx.lastViewerConfig, tl, false, {preserveSolar: true});
          }
          if (read('isLoadingModel', false)) {
            if (!read('hasModel', false) || isViewportLoaded(tl)) {
              write('isLoadingModel', false);
            } else {
              scheduleSafetyReveal(4000);
            }
          }
          if (detail && detail.fallback === 'webgl2') {
            showToast('WebGPU lost — switched to WebGL2 (reduced quality).');
          } else if (ctx.safeMode) {
            showToast('Graphics context restored (reduced quality).');
          }
        });
      };
      const existingTl = document.querySelector('three-live');
      if (existingTl) {
        attachViewport(existingTl);
      } else {
        const bootObs = new MutationObserver(() => {
          const tl = document.querySelector('three-live');
          if (!tl) return;
          attachViewport(tl);
          bootObs.disconnect();
        });
        bootObs.observe(document.body || document.documentElement, {childList: true, subtree: true});
      }

      // Surface <three-live> decode/load errors cleanly in the UI.
      document.addEventListener(
        'error',
        (ev) => {
          const target = ev && ev.target;
          if (target && target.tagName && String(target.tagName).toLowerCase() === 'three-live') {
            cancelSafetyReveal();
            write('isLoadingModel', false);
            const msg = (ev.detail && (ev.detail.message || ev.detail.error)) || 'Failed to load 3D model';
            showToast(String(msg));
          }
        },
        true,
      );
}
