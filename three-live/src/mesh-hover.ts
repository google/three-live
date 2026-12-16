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
 * @fileoverview Throttled mouse / pen hover raycast for plugins implementing
 * `onMeshHover` (e.g. `KHR_interactivity` `pointer/onHoverIn|Out`). Installed
 * with `three-live/interactivity` (and the bundles that ship it, plus
 * `three-live`), so the lean `three-live-viewer` core carries no hover timers.
 * Per-viewer state lives in a `WeakMap`; the viewer exposes only a tiny
 * short-key bridge (`d`: destroyed, `b`: busy, `t`: taps disabled, `l`: late
 * plugin sync).
 */

import {getRegisteredPlugins, getSharedRegistry, wakeLiveViewers, type ThreeLivePlugin} from './plugin';

/** Bridge passed by `ThreeJsView` (short keys keep private mangling intact). */
export interface MeshHoverBridge {
  /** `true` once the viewer is destroyed. */
  d(): boolean;
  /** `true` while destroyed, a pointer is down, or the camera is dragging. */
  b(): boolean;
  /** `true` when taps / picking are disabled (`disable-tap`). */
  t(): boolean;
  /** Runs late plugin hydration before raycasting. */
  l(): void;
}

interface HoverState {
  node: number;
  gltf: unknown;
  last: number;
  timer: ReturnType<typeof setTimeout> | null;
  xy: [number, number] | null;
}

const states = /*#__PURE__*/ new WeakMap<object, HoverState>();
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// tslint:disable-next-line:no-any
function plugins(view: any): ThreeLivePlugin[] {
  return getRegisteredPlugins().filter(
    (p) => typeof p.onMeshHover === 'function' && (p.wantsMeshHover?.(view) ?? true),
  );
}

// tslint:disable-next-line:no-any
function stateOf(view: any): HoverState {
  let s = states.get(view);
  if (!s) states.set(view, (s = {node: -1, gltf: null, last: -Infinity, timer: null, xy: null}));
  return s;
}

// tslint:disable-next-line:no-any
function setNode(view: any, br: MeshHoverBridge, nodeIndex: number): void {
  const s = stateOf(view);
  if (s.gltf !== view.gltf) {
    // New model: the previous hover target no longer exists.
    s.gltf = view.gltf;
    s.node = -1;
  }
  if (s.node === nodeIndex) return;
  s.node = nodeIndex;
  const ps = plugins(view);
  for (const plugin of ps) {
    plugin.onMeshHover?.(view, nodeIndex);
    if (br.d()) return;
  }
  if (ps.length) view.requestRender();
}

// tslint:disable-next-line:no-any
function raycastAt(view: any, br: MeshHoverBridge, x: number, y: number): void {
  stateOf(view).last = now();
  br.l();
  if (br.d()) return;
  if (!plugins(view).length) {
    setNode(view, br, -1);
    return;
  }
  const hit = view.raycastFromScreenPoint(x, y);
  setNode(view, br, hit && typeof hit.nodeIndex === 'number' ? hit.nodeIndex : -1);
}

// tslint:disable-next-line:no-any
function cancel(view: any): void {
  const s = states.get(view);
  if (!s) return;
  if (s.timer !== null) clearTimeout(s.timer);
  s.timer = null;
  s.xy = null;
}

/** Shared hover host (see `SharedThreeLiveRegistry.meshHover`). */
export const meshHoverHost = {
  /**
   * Pointer-move hover: mouse / pen only, never while a pointer is down,
   * throttled to ~30 Hz with one trailing raycast at the last throttled
   * position (so a final move off a node is never dropped).
   */
  // tslint:disable-next-line:no-any
  move(view: any, e: PointerEvent, br: MeshHoverBridge): void {
    if ((e.pointerType || 'mouse') === 'touch' || br.t() || br.b()) return;
    const s = stateOf(view);
    const wait = 33 - (now() - s.last);
    if (wait > 0) {
      s.xy = [e.clientX, e.clientY];
      if (s.timer === null && typeof setTimeout === 'function') {
        s.timer = setTimeout(() => {
          s.timer = null;
          const xy = s.xy;
          s.xy = null;
          if (!xy || br.b()) return;
          raycastAt(view, br, xy[0], xy[1]);
        }, wait);
      }
      return;
    }
    // A fresh raycast supersedes any pending trailing one.
    s.xy = null;
    raycastAt(view, br, e.clientX, e.clientY);
  },
  /** Pointer left the canvas: cancel the trailing raycast and clear hover. */
  // tslint:disable-next-line:no-any
  leave(view: any, br: MeshHoverBridge): void {
    cancel(view);
    setNode(view, br, -1);
  },
  /** Viewer teardown: cancel the trailing raycast. */
  cancel,
};

/**
 * Installs the mesh hover host (`onMeshHover` plugins) on the shared registry
 * (idempotent). Called by `installInteractivity()` and `three-live`; call it
 * directly when registering a custom `onMeshHover` plugin on the lean viewer.
 */
export function installMeshHover(): void {
  const reg = getSharedRegistry();
  if (reg.meshHover) return;
  reg.meshHover = meshHoverHost;
  wakeLiveViewers();
}
