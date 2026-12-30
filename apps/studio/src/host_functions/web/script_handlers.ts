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

import {closeScriptModal} from './create.ts';
import {beginPendingCompile, captureSceneSnapshot, handleSceneCompileError} from './history.ts';
import {applyProject} from './project.ts';
import {
  apiUrl,
  batch,
  ctx,
  isBridgeProjectActive,
  normalizeBaseUrl,
  read,
  showToast,
  write,
} from './state.ts';
import {downloadTextScript} from './utils.ts';

export const scriptHandlers = {
  'studio.openScriptModal': {
    run: async ({args}) => {
      const reqGen = ++ctx.scriptModalReqGen;
      const requested = String((args && args.path) || read('entryFile', '')).trim();
      const bridgeActive = isBridgeProjectActive();
      batch(() => {
        write('scriptModalPath', requested || 'scene.js');
        write('scriptModalIsBridge', Boolean(bridgeActive && requested));
        write('scriptModalDiskChanged', false);
        write('scriptModalError', '');
        write('scriptModalBusy', false);
        write('scriptModalOpen', true);
      });
      if (bridgeActive && requested) {
        write('scriptModalLoading', true);
        try {
          const base = normalizeBaseUrl(read('bridgeUrl', ''));
          const rel = requested.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
          const res = await fetch(apiUrl(base, '/files/' + rel), {cache: 'no-store'});
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const text = await res.text();
          if (
            reqGen !== ctx.scriptModalReqGen ||
            !read('scriptModalOpen', false) ||
            String(read('scriptModalPath', '')).trim() !== requested
          ) {
            return;
          }
          batch(() => {
            write('scriptModalCode', text);
            write('scriptModalOriginal', text);
            write('scriptModalLoading', false);
          });
        } catch (err) {
          if (reqGen !== ctx.scriptModalReqGen || !read('scriptModalOpen', false)) return;
          batch(() => {
            write('scriptModalCode', '');
            write('scriptModalOriginal', '');
            write('scriptModalLoading', false);
            write('scriptModalError', 'Failed to load ' + requested + ': ' + ((err && err.message) || String(err)));
          });
        }
        return;
      }
      const code = String(ctx.activeDirectSource || read('inlineCode', ''));
      batch(() => {
        write('scriptModalIsBridge', false);
        write('scriptModalCode', code);
        write('scriptModalOriginal', code);
        write('scriptModalLoading', false);
      });
    },
  },
  'studio.closeScriptModal': {
    run: () => {
      closeScriptModal();
    },
  },
  'studio.downloadScript': {
    run: ({args}) => {
      const code = String((args && typeof args.code === 'string' ? args.code : '') || read('scriptModalCode', ''));
      const rawName = String((args && args.filename) || read('scriptModalPath', '') || read('entryFile', 'scene.js'));
      const fn = (rawName.split('/').pop() || 'scene.js').trim();
      downloadTextScript(code, fn);
    },
  },
  'studio.reloadScriptFromDisk': {
    run: async () => {
      const target = String(read('scriptModalPath', '') || read('entryFile', '')).trim();
      if (!isBridgeProjectActive() || !target) return;
      const reqGen = ++ctx.scriptModalReqGen;
      write('scriptModalLoading', true);
      write('scriptModalError', '');
      try {
        const base = normalizeBaseUrl(read('bridgeUrl', ''));
        const rel = target.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
        const res = await fetch(apiUrl(base, '/files/' + rel), {cache: 'no-store'});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const text = await res.text();
        if (
          reqGen !== ctx.scriptModalReqGen ||
          !read('scriptModalOpen', false) ||
          String(read('scriptModalPath', '')).trim() !== target
        ) {
          return;
        }
        batch(() => {
          write('scriptModalCode', text);
          write('scriptModalOriginal', text);
          write('scriptModalDiskChanged', false);
          write('scriptModalLoading', false);
        });
      } catch (err) {
        if (reqGen !== ctx.scriptModalReqGen || !read('scriptModalOpen', false)) return;
        batch(() => {
          write('scriptModalLoading', false);
          write('scriptModalError', 'Reload failed: ' + ((err && err.message) || String(err)));
        });
      }
    },
  },
  'studio.recompileScript': {
    run: async ({args}) => {
      const ta = typeof document !== 'undefined' ? document.getElementById('studio_script_modal_input') : null;
      const code = String(
        (args && typeof args.code === 'string' ? args.code : '') ||
          (ta && typeof ta.value === 'string' ? ta.value : read('scriptModalCode', '')),
      );
      const target = String((args && args.path) || read('scriptModalPath', '') || read('entryFile', 'scene.js')).trim() || 'scene.js';
      if (!code.trim()) {
        write('scriptModalError', 'Script is empty');
        return;
      }
      batch(() => {
        write('scriptModalCode', code);
        write('scriptModalBusy', true);
        write('scriptModalError', '');
      });
      if (isBridgeProjectActive()) {
        const base = normalizeBaseUrl(read('bridgeUrl', ''));
        const baseName = target.split('/').pop() || target;
        const entry = String(read('entryFile', '')).trim();
        const isEntry = entry
          ? entry.replace(/\\/g, '/') === target.replace(/\\/g, '/')
          : !String(read('modelFile', '')).trim();
        try {
          const res = await fetch(apiUrl(base, '/project/files'), {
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
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error((data && data.error) || 'HTTP ' + res.status);
          if (data && data.project) applyProject(data.project, base, true);
          batch(() => {
            write('scriptModalOriginal', code);
            write('scriptModalDiskChanged', false);
            write('scriptModalBusy', false);
            write('scriptModalOpen', false);
          });
          showToast('Saved & recompiled ' + baseName);
        } catch (err) {
          batch(() => {
            write('scriptModalBusy', false);
            write('scriptModalError', (err && err.message) || String(err));
          });
        }
        return;
      }
      const prev = captureSceneSnapshot();
      beginPendingCompile('script', prev, target, true, code);
      ctx.activeDirectSource = code;
      ctx.queuedReplayPatches = [];
      ctx.activeBridgePendingPatches = [];
      const tl = document.querySelector('three-live');
      const prevInline = String(read('inlineCode', ''));
      ctx.scriptCompileStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (tl && tl.hasAttribute('src')) tl.removeAttribute('src');
      batch(() => {
        write('modelUrl', '');
        write('inlineCode', code);
        write('entryFile', target);
        write('modelFile', '');
        write('canShareLink', true);
      });
      if (tl && prevInline === code && typeof tl.executeScript === 'function') {
        tl.setAttribute('allow-client-scripts', '');
        Promise.resolve(tl.executeScript(code)).catch(() => {});
      }
    },
  },
  'studio.onSceneError': {
    run: ({args}) => {
      const msg = String((args && args.message) || 'Failed to load scene').trim();
      handleSceneCompileError(msg);
    },
  },
};
