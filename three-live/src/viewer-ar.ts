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
 * @fileoverview Lean native AR handoff (`quick-look` via on-device `glbToUSDZ`
 * + `scene-viewer`) for `three-live-viewer.min.js`. Intentionally excludes
 * `WebXRSessionManager` (WebXR stays in `three-live` / `xr-live-viewer`) and
 * `three-author` (no Scene compiler).
 */

import {
  isQuickLookSupported,
  isSceneViewerSupported,
  launchQuickLook,
  launchSceneViewer,
  type QuickLookOptions,
  type SceneViewerOptions,
} from './ar-handoff';
import type {GLBData} from './glb-utils';
import {checkPluginCapability} from './plugin';
import {glbToUSDZ, type USDZOptions} from './three-convert';
import type {ARLaunchOptions, ARLaunchResult, ARMode} from './three-live-element';

/** Converts a loaded `.glb` / `GLBData` into an in-memory `model/vnd.usdz+zip` Blob. */
export function createGLBUSDZBlob(
  model: GLBData | ArrayBuffer | ArrayBufferView,
  options?: USDZOptions,
): Blob {
  const bytes = glbToUSDZ(model, options);
  return new Blob([bytes as BlobPart], {type: 'model/vnd.usdz+zip'});
}

/**
 * Launches native mobile AR (`quick-look` on iOS with automatic on-device
 * `glbToUSDZ` conversion when `ios-src` is omitted, or `scene-viewer` on
 * Android) without pulling in WebXR or the authoring compiler.
 */
export async function activateViewerAR(
  options: ARLaunchOptions & {
    element?: unknown;
    arScale?: 'auto' | 'fixed';
    arPlacement?: 'floor' | 'wall';
    arUsdzMaxTextureSize?: number;
    prepareUSDZ?: () => Promise<string>;
    quickLookOptions?: QuickLookOptions;
  },
): Promise<ARLaunchResult> {
  const quickLook = isQuickLookSupported();
  const sceneViewer = isSceneViewerSupported();
  const preferred = options.preferredModes ?? ['quick-look', 'scene-viewer'];

  let selectedMode: ARMode | null = null;
  for (const mode of preferred) {
    if (mode === 'quick-look' && quickLook) {
      selectedMode = 'quick-look';
      break;
    }
    if (mode === 'scene-viewer' && sceneViewer) {
      selectedMode = 'scene-viewer';
      break;
    }
  }
  if (!selectedMode) {
    if (quickLook) selectedMode = 'quick-look';
    else if (sceneViewer) selectedMode = 'scene-viewer';
  }

  if (!selectedMode) {
    return {
      mode: 'quick-look',
      success: false,
      error: new Error(
        'No native AR mode (iOS Quick Look or Android Scene Viewer) is supported on this device.',
      ),
    };
  }

  const qlOptions: QuickLookOptions = {
    host: options.element,
    ...options.quickLookOptions,
    allowScale: options.arScale === 'fixed' ? false : options.quickLookOptions?.allowScale,
  };
  const usdzOpts: USDZOptions = {
    includeAnchoringProperties: options.arPlacement !== 'wall',
    maxTextureSize: options.arUsdzMaxTextureSize,
  };
  const svOptions: SceneViewerOptions = {
    host: options.element,
    resizable: options.arScale === 'fixed' ? false : undefined,
    enableVerticalPlacement: options.arPlacement === 'wall' ? true : undefined,
  };

  try {
    if (selectedMode === 'quick-look') {
      if (options.iosSrc) {
        if (
          checkPluginCapability(options.element, 'remote_content', 'iosSrc', {
            url: options.iosSrc,
          })
        ) {
          launchQuickLook(options.iosSrc, qlOptions);
          return {mode: 'quick-look', success: true};
        }
      }

      if (typeof options.prepareUSDZ === 'function') {
        const objectUrl = await options.prepareUSDZ();
        if (objectUrl) {
          launchQuickLook(objectUrl, {...qlOptions, download: 'model.usdz', revokeUrl: true});
          return {mode: 'quick-look', success: true};
        }
      }

      if (
        options.model instanceof Blob &&
        options.model.type === 'model/vnd.usdz+zip'
      ) {
        launchQuickLook(options.model, {...qlOptions, download: 'model.usdz'});
        return {mode: 'quick-look', success: true};
      }

      if (typeof options.model === 'string') {
        if (options.model.toLowerCase().split(/[?#]/)[0].endsWith('.usdz')) {
          launchQuickLook(options.model, qlOptions);
          return {mode: 'quick-look', success: true};
        }
        if (
          !checkPluginCapability(options.element, 'remote_content', 'quick-look', {
            url: options.model,
          })
        ) {
          throw new Error(
            "Capability 'remote_content' or 'network' denied for GLB-to-USDZ AR fetch.",
          );
        }
        const res = await fetch(options.model);
        if (!res.ok) {
          throw new Error(`Failed to fetch GLB for Quick Look: HTTP ${res.status}`);
        }
        const buf = await res.arrayBuffer();
        launchQuickLook(createGLBUSDZBlob(buf, usdzOpts), {
          ...qlOptions,
          download: 'model.usdz',
        });
        return {mode: 'quick-look', success: true};
      }

      const usdzBlob = createGLBUSDZBlob(
        options.model as GLBData | ArrayBuffer | ArrayBufferView,
        usdzOpts,
      );
      launchQuickLook(usdzBlob, {...qlOptions, download: 'model.usdz'});
      return {mode: 'quick-look', success: true};
    }

    // Android Scene Viewer
    const glbUrl =
      options.glbUrl ||
      (typeof options.model === 'string' ? options.model : null);
    if (!glbUrl) {
      throw new Error(
        'Android Scene Viewer requires a hosted GLB URL (set the src attribute or glbUrl option).',
      );
    }
    launchSceneViewer(glbUrl, svOptions);
    return {mode: 'scene-viewer', success: true};
  } catch (err: unknown) {
    return {
      mode: selectedMode,
      success: false,
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }
}
