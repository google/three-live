/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview `ThreeLivePlugin` owning the `ambient-occlusion*` attributes
 * (shared by the WebGL and WebGPU screen-space AO providers).
 */

import {AMBIENT_OCCLUSION_ATTRIBUTES} from './ao-config';
import {
  getSharedRegistry,
  registerPlugin,
  type ScreenSpaceAOProvider,
  type ThreeLivePlugin,
} from './plugin';

/** Observes `ambient-occlusion*` and re-renders when they change. */
export const screenSpaceAOPlugin: ThreeLivePlugin = {
  name: 'screen-space-ao',
  observedAttributes: AMBIENT_OCCLUSION_ATTRIBUTES,
  onAttributeChanged(element) {
    const v = element?.viewer;
    if (typeof v?.requestRender === 'function') v.requestRender();
    else v?.render?.();
  },
  onDispose(viewer) {
    getSharedRegistry().screenSpaceAO?.dispose?.(viewer);
  },
};

/**
 * Registers a backend-specific AO provider and installs a dispatcher on the
 * shared registry, so a page loading both `three-live-full` (WebGL
 * `GTAOPass`) and `three-live-webgpu` (`three/tsl` `ao()`) picks the right
 * one per viewer renderer.
 */
export function installScreenSpaceAOProvider(
  kind: 'webgl' | 'webgpu',
  provider: ScreenSpaceAOProvider,
): void {
  const reg = getSharedRegistry();
  const map = (reg.screenSpaceAOProviders ??= {});
  map[kind] = provider;
  reg.screenSpaceAO = {
    render(params) {
      const isWebGPU = Boolean(
        (params.renderer as {isWebGPURenderer?: boolean} | null)?.isWebGPURenderer,
      );
      return map[isWebGPU ? 'webgpu' : 'webgl']?.render(params) ?? false;
    },
    dispose(viewer) {
      map.webgl?.dispose?.(viewer);
      map.webgpu?.dispose?.(viewer);
    },
  };
  if (!reg.plugins.some((p) => p.name === screenSpaceAOPlugin.name)) {
    registerPlugin(screenSpaceAOPlugin);
  }
}
