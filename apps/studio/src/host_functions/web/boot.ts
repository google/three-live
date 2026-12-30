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

import {formatHour, localTzOffsetHours} from '../../lib/solar.mjs';
import {connectBridge, scheduleBridgeContextSync} from './bridge.ts';
import {DEFAULT_TIME_OF_DAY} from './constants.ts';
import {
  closeCreateDialog,
  closeScriptModal,
  handleCreateOpenPicked,
  queueCreateMediaEntries,
} from './create.ts';
import {exitPhotoMode, reframePhoto, syncPhotoStageLayout, updateBackendStatus} from './photo.ts';
import {openFromHash, uploadOrOpenEntries} from './project_open.ts';
import {loadDemoManifest} from './project.ts';
import {applySceneThreeLiveDefaultsIfNeeded} from './sidecar.ts';
import {
  aether,
  batch,
  ctx,
  isHostedCrossOrigin,
  loadPref,
  normalizePhotoProvider,
  normalizeSetupRunner,
  read,
  refreshBridgeSetupUi,
  showToast,
  write,
} from './state.ts';
import {computeNavKey, handleHistoryNavigation, parseStudioUrl, syncDocumentTitle} from './url.ts';
import {localIsoDate} from './utils.ts';
import {
  applyCameraAttrs,
  applyViewerAttrs,
  cancelSafetyReveal,
  clearSelection,
  isViewportEvent,
  isViewportLoaded,
} from './viewport.ts';

export const bootHandlers = {
  'studio.init': {
    run: () => {
      if (ctx.initialized) return;
      ctx.initialized = true;

      const savedUrl = loadPref('bridgeUrl', '');
      const savedMode = loadPref('backendMode', 'bridge');
      const savedSetupRunner = normalizeSetupRunner(loadPref('bridgeSetupRunner', 'antigravity'));
      const crossOriginHost = isHostedCrossOrigin();
      const initialBridgeUrl = savedUrl || (crossOriginHost ? 'http://127.0.0.1:4310' : '');
      const isMobileUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
      const isHeadsetUa = /OculusBrowser|Quest|Pico|VisionOS|Android XR/i.test(navigator.userAgent || '');
      batch(() => {
        write('bridgeUrl', initialBridgeUrl);
        write('backendMode', savedMode);
        write('bridgeSetupRunner', savedSetupRunner);
        write('directProvider', loadPref('directProvider', 'gemini'));
        write('directEndpoint', loadPref('directEndpoint', ''));
        write('directModel', loadPref('directModel', 'gemini-2.5-flash'));
        write('directImageModel', loadPref('directImageModel', ''));
        write('directApiKey', loadPref('directApiKey', ''));
        write('photoProvider', normalizePhotoProvider(loadPref('photoProvider', '')));
        write('photoImageModel', loadPref('photoImageModel', ''));
        write('photoApiKey', loadPref('photoApiKey', ''));
        write('editSpeedMode', loadPref('editSpeedMode', 'auto'));
        write('arAvailable', isMobileUa);
        write('xrDevice', isHeadsetUa ? 'headset' : isMobileUa ? 'phone' : 'desktop');
        write('arPill', true);
        write('arIsStill', /iPhone|iPad|iPod/i.test(navigator.userAgent || ''));
        write('solarDate', localIsoDate());
        write('solarTz', localTzOffsetHours());
        write('timeOfDayLabel', formatHour(read('timeOfDay', DEFAULT_TIME_OF_DAY)));
      });
      refreshBridgeSetupUi(savedSetupRunner, initialBridgeUrl);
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
      updateBackendStatus();
      syncPhotoStageLayout(0, 0);

      window.addEventListener('resize', () => {
        if (read('photoOpen', false) || read('photoMode', false)) {
          syncPhotoStageLayout();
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
          const mapped = list.map((file) => ({name: file.name, file}));
          const onlyMedia = mapped.every((it) => /\.(png|jpe?g|webp|gif|pdf)$/i.test(it.name));
          if (read('createModalOpen', false)) {
            const tab = String(read('createTab', 'open'));
            if (tab === 'media' || onlyMedia) {
              queueCreateMediaEntries(mapped.filter((it) => /\.(png|jpe?g|webp|gif|pdf)$/i.test(it.name)));
              write('createTab', 'media');
            } else {
              void handleCreateOpenPicked(mapped);
            }
          } else if (!read('hasModel', false) && onlyMedia) {
            queueCreateMediaEntries(mapped);
            batch(() => {
              write('createModalIntent', 'create');
              write('createTab', 'media');
              write('createError', '');
              write('createModalOpen', true);
            });
          } else {
            void uploadOrOpenEntries(mapped);
          }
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
            const fn = aether() && aether().host;
            if (typeof fn === 'function') {
              fn('studio.photorealRender', {
                tweak: String(targetEl.value !== undefined ? targetEl.value : read('photoTweak', '')),
                prompt: String(read('photoScenePrompt', '')),
              });
            }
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
          const fn = aether() && aether().host;
          if (typeof fn === 'function') fn('studio.sendEdit', {});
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
          const fn = aether() && aether().host;
          if (typeof fn === 'function') fn('studio.openFromUrl', {url: val});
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
          const fn = aether() && aether().host;
          if (typeof fn === 'function') {
            fn('studio.submitCreateFromPrompt', {prompt: val});
          }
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
          const fn = aether() && aether().host;
          if (typeof fn === 'function') {
            fn('studio.compilePastedScript', {code: val, filename: String(read('createPasteFilename', 'scene.js'))});
          }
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
            const fn = aether() && aether().host;
            if (typeof fn === 'function') {
              fn('studio.recompileScript', {
                code: val,
                path: String(read('scriptModalPath', '') || read('entryFile', 'scene.js')),
              });
            }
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
              const fn = aether() && aether().host;
              if (typeof fn === 'function') fn('studio.openCreateDialog', {intent: 'create', tab: 'prompt'});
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
            closeScriptModal();
          } else if (read('createModalOpen', false)) {
            closeCreateDialog();
          } else if (read('photoOpen', false)) {
            if (read('photoMode', false)) reframePhoto();
            else write('photoOpen', false);
          } else if (read('frameSaveOpen', false)) {
            write('frameSaveOpen', false);
          } else if (read('frameOpen', false)) write('frameOpen', false);
          else if (read('sunOpen', false)) write('sunOpen', false);
          else if (read('photoMode', false)) exitPhotoMode();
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

      const initialUrl = parseStudioUrl();
      if (initialUrl.invalidBridge) {
        showToast('Ignored invalid bridge URL parameter');
      }
      const explicitBridge = Boolean(initialUrl.bridge);
      // On hosted HTTPS origins (e.g. GitHub Pages) with no previously saved bridgeUrl
      // and no explicit ?bridge= param, don't auto-probe loopback on first load
      // (avoids unsolicited Local Network Access prompts).
      const shouldConnectBridge =
        explicitBridge || (savedMode !== 'offline' && (!crossOriginHost || Boolean(savedUrl)));
      const targetBridgeUrl = explicitBridge ? initialUrl.bridge : savedUrl;
      if (initialUrl.hasScene) {
        batch(() => {
          write('isLoadingModel', true);
          write('loadingLabel', 'Loading scene...');
        });
      } else if (explicitBridge) {
        batch(() => {
          write('isLoadingModel', true);
          write('loadingLabel', 'Connecting to bridge...');
        });
      }
      const manifestPromise = loadDemoManifest();
      const bridgePromise = shouldConnectBridge
        ? connectBridge(targetBridgeUrl, !explicitBridge, initialUrl.hasScene)
        : Promise.resolve(false);
      let bridgeTimer = null;
      const bridgeWait = shouldConnectBridge
        ? Promise.race([
            bridgePromise,
            new Promise((resolve) => {
              bridgeTimer = setTimeout(() => {
                bridgeTimer = null;
                resolve(false);
              }, explicitBridge ? 1500 : 600);
            }),
          ]).finally(() => {
            if (bridgeTimer !== null) {
              clearTimeout(bridgeTimer);
              bridgeTimer = null;
            }
          })
        : Promise.resolve(false);
      void (async () => {
        try {
          await Promise.all([manifestPromise, bridgeWait]);
          if (initialUrl.hasScene) {
            await openFromHash();
            if (read('hasModel', false)) {
              const initKind = initialUrl.sceneCode ? 'shared' : initialUrl.model ? 'url' : 'demo';
              const initState = {studioNav: 'scene', kind: initKind};
              ctx.activeNavKey = computeNavKey(initialUrl, initState);
              try {
                if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
                  const curPath =
                    String(window.location.pathname || '') +
                    String(window.location.search || '') +
                    String(window.location.hash || '');
                  history.replaceState(initState, '', curPath);
                }
              } catch {
                // Ignore history errors in opaque/sandboxed origins.
              }
            }
          }
          if (!read('hasModel', false)) {
            write('isLoadingModel', false);
            if (!initialUrl.hasScene) {
              ctx.activeNavKey = 'home';
              try {
                if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
                  const curPath =
                    String(window.location.pathname || '') +
                    String(window.location.search || '') +
                    String(window.location.hash || '');
                  history.replaceState({studioNav: 'home'}, '', curPath);
                }
              } catch {
                // Ignore history errors in opaque/sandboxed origins.
              }
            }
          }
          syncDocumentTitle();
        } finally {
          write('appReady', true);
        }
      })();
      window.addEventListener('hashchange', () => {
        void handleHistoryNavigation(null);
      });
      window.addEventListener('popstate', (ev) => {
        void handleHistoryNavigation(ev && ev.state ? ev.state : null);
      });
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
          const gen = ctx.safetyRevealGen;
          applySceneThreeLiveDefaultsIfNeeded(tl);
          applyViewerAttrs(ctx.lastViewerConfig, tl, true);
          if (!(ctx.lastViewerConfig && ctx.lastViewerConfig.autoplay === true) && typeof tl.pause === 'function') {
            try {
              tl.pause();
            } catch {
              // Ignore.
            }
          }
          // Wait two animation frames so deferred shadows/AO/bloom render behind
          // the loading curtain before revealing the viewport.
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                if (gen === ctx.safetyRevealGen) write('isLoadingModel', false);
              }),
            );
          } else {
            write('isLoadingModel', false);
          }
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
            write('loadingLabel', 'Hydrating textures...');
            scheduleSafetyReveal(12000);
          } else if (p >= 0) {
            cancelSafetyReveal();
            if (p > 0) {
              write('loadingLabel', 'Loading ' + String(read('title', 'model')) + '... ' + Math.round(p * 100) + '%');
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
        tl.addEventListener('camera-change', () => {
          scheduleBridgeContextSync();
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
    },
  },
};
