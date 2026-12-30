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
  SIDECAR_MAX_BYTES,
  SIDECAR_TIMEOUT_MS,
  isPlainObject,
  sanitizeSceneThreeLiveToSidecar,
  sanitizeSidecarConfig,
} from '../../lib/sidecar_config.mjs';
import {batch, ctx, isLoopbackUrl, write} from './state.ts';
import {syncDocumentTitle} from './url.ts';
import {applyCameraAttrs, isViewportLoaded, viewportElement} from './viewport.ts';

export function resolveDefaultFovBounds(cam, viewer) {
  const minFov =
    (cam && cam.minFieldOfView) ||
    (viewer && viewer.minFieldOfView !== undefined && viewer.minFieldOfView !== null
      ? String(viewer.minFieldOfView)
      : '');
  const maxFov =
    (cam && cam.maxFieldOfView) ||
    (viewer && viewer.maxFieldOfView !== undefined && viewer.maxFieldOfView !== null
      ? String(viewer.maxFieldOfView)
      : '');
  return {minFov: String(minFov || '').trim(), maxFov: String(maxFov || '').trim()};
}

function readSceneThreeLiveFromViewport(el, extraJson) {
  let raw = null;
  if (el && el.sceneThreeLive && typeof el.sceneThreeLive === 'object') {
    raw = el.sceneThreeLive;
  } else if (el) {
    try {
      const loaded = typeof el.getLoadedModel === 'function' ? el.getLoadedModel() : el.currentModel;
      const gltf = loaded && typeof loaded === 'object' ? loaded.gltf : null;
      const scenes = gltf && Array.isArray(gltf.scenes) ? gltf.scenes : null;
      const idx =
        typeof gltf?.scene === 'number' && scenes && gltf.scene >= 0 && gltf.scene < scenes.length
          ? gltf.scene
          : 0;
      const cand = scenes && scenes[idx] && scenes[idx].extras && scenes[idx].extras.threeLive;
      if (cand && typeof cand === 'object') raw = cand;
    } catch {
      // Ignore malformed loaded model handles.
    }
  }
  if (!raw && typeof extraJson === 'string' && extraJson.trim()) {
    try {
      const parsed = JSON.parse(extraJson);
      if (parsed && typeof parsed === 'object') raw = parsed;
    } catch {
      // Ignore invalid JSON.
    }
  }
  return sanitizeSceneThreeLiveToSidecar(raw);
}

export function applySceneThreeLiveDefaultsIfNeeded(el, extraJson) {
  if (ctx.activeSceneThreeLiveApplied) return;
  const target = el || viewportElement();
  const hasModelHandle = Boolean(
    target && (target.sceneThreeLive || (typeof target.getLoadedModel === 'function' && target.getLoadedModel())),
  );
  if (!isViewportLoaded(target) && !hasModelHandle && !(typeof extraJson === 'string' && extraJson.trim())) {
    return;
  }
  ctx.activeSceneThreeLiveApplied = true;
  const glbCfg = readSceneThreeLiveFromViewport(target, extraJson);
  if (!glbCfg) return;
  const exp = ctx.activeExplicitConfig && typeof ctx.activeExplicitConfig === 'object' ? ctx.activeExplicitConfig : {};
  const expViewer = exp.viewer && typeof exp.viewer === 'object' ? exp.viewer : null;
  const expCam = exp.camera && typeof exp.camera === 'object' ? exp.camera : null;
  if (glbCfg.viewer) {
    ctx.lastViewerConfig = {...glbCfg.viewer, ...(expViewer || {})};
  }
  const glbCam = glbCfg.camera || null;
  const glbBounds = resolveDefaultFovBounds(glbCam, glbCfg.viewer || null);
  const expBounds = resolveDefaultFovBounds(expCam, expViewer);
  const patchCam = {};
  let titleChanged = false;
  batch(() => {
    if (!ctx.activeExplicitTitle && glbCfg.title) {
      write('title', glbCfg.title);
      titleChanged = true;
    }
    if (!ctx.activeExplicitSubtitle && glbCfg.subtitle) {
      write('subtitle', glbCfg.subtitle);
    }
    if (!(expCam && expCam.orbit) && glbCam && glbCam.orbit) {
      write('defaultCameraOrbit', glbCam.orbit);
      write('pinnedCameraOrbit', glbCam.orbit);
      patchCam.orbit = glbCam.orbit;
    }
    if (!(expCam && expCam.target) && glbCam && glbCam.target) {
      ctx.sceneDefaultTarget = glbCam.target;
      ctx.lastCameraTarget = glbCam.target;
      ctx.lastWalkPitchDeg = NaN;
      write('defaultCameraTarget', glbCam.target);
      write('pinnedCameraTarget', glbCam.target);
      patchCam.target = glbCam.target;
    }
    if (!expBounds.minFov && glbBounds.minFov) {
      write('defaultMinFieldOfView', glbBounds.minFov);
      write('minFieldOfView', glbBounds.minFov);
      patchCam.minFieldOfView = glbBounds.minFov;
    }
    if (!expBounds.maxFov && glbBounds.maxFov) {
      write('defaultMaxFieldOfView', glbBounds.maxFov);
      write('maxFieldOfView', glbBounds.maxFov);
      patchCam.maxFieldOfView = glbBounds.maxFov;
    }
    if (!(expCam && expCam.fieldOfView) && glbCam && glbCam.fieldOfView) {
      write('defaultFieldOfView', glbCam.fieldOfView);
      write('fieldOfView', glbCam.fieldOfView);
      patchCam.fieldOfView = glbCam.fieldOfView;
    }
    if (!(expCam && expCam.minOrbit) && glbCam && glbCam.minOrbit) {
      write('minCameraOrbit', glbCam.minOrbit);
      patchCam.minOrbit = glbCam.minOrbit;
    }
    if (!(expCam && expCam.maxOrbit) && glbCam && glbCam.maxOrbit) {
      write('maxCameraOrbit', glbCam.maxOrbit);
      patchCam.maxOrbit = glbCam.maxOrbit;
    }
  });
  if (Object.keys(patchCam).length > 0) {
    applyCameraAttrs(patchCam, target);
  }
  if (titleChanged) syncDocumentTitle();
}

export async function fetchModelSidecarConfig(sidecarUrl) {
  if (!sidecarUrl) return {ok: false, config: null};
  let timer = null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  try {
    if (controller) {
      timer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // Ignore.
        }
      }, SIDECAR_TIMEOUT_MS);
    }
    const fetchOpts = {
      cache: isLoopbackUrl(sidecarUrl) ? 'no-store' : 'no-cache',
      credentials: 'same-origin',
    };
    if (controller) fetchOpts.signal = controller.signal;
    const res = await fetch(sidecarUrl, fetchOpts);
    if (!res || !res.ok) return {ok: false, config: null};
    const clRaw = res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : null;
    if (clRaw !== null && clRaw !== '') {
      const cl = Number(clRaw);
      if (Number.isFinite(cl) && cl > SIDECAR_MAX_BYTES) return {ok: false, config: null};
    }
    let text = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const step = await reader.read();
          if (!step || step.done) break;
          const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
          total += chunk.byteLength;
          if (total > SIDECAR_MAX_BYTES) {
            try {
              await reader.cancel();
            } catch {
              // Ignore.
            }
            if (controller) {
              try {
                controller.abort();
              } catch {
                // Ignore.
              }
            }
            return {ok: false, config: null};
          }
          chunks.push(chunk);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore.
        }
      }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      text = new TextDecoder('utf-8').decode(merged);
    } else {
      text = await res.text();
      if (new TextEncoder().encode(text).byteLength > SIDECAR_MAX_BYTES) {
        return {ok: false, config: null};
      }
    }
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) return {ok: false, config: null};
    return {ok: true, config: sanitizeSidecarConfig(parsed)};
  } catch {
    return {ok: false, config: null};
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
