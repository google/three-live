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
 * @fileoverview Deferred procedural PBR hydration glue for `ThreeJsView`
 * (`--procedural-textures=defer`): per-viewer abort signals for the primary
 * model (`m`), studio backdrop (`b`), and `<extra-model>`s (`e`), anisotropy
 * refresh per batch, and texture disposal tracking. Installed with
 * `three-live/procedural` and `three-author` (`three-live`, full) next to
 * `proceduralMaterialHost`, so the lean viewer core carries only call sites.
 */

import {getSharedRegistry} from './plugin';

/** Short-key bridge passed by `ThreeJsView` (keeps private mangling intact). */
export interface ProceduralViewCtx {
  /** `true` once the viewer is destroyed. */
  d(): boolean;
  /** Live renderer (anisotropy caps). */
  // tslint:disable-next-line:no-any
  r(): any;
  /** Requested texture anisotropy. */
  a(): number;
  /** `applyTextureAnisotropyToRoot(root, requested, renderer)`. */
  // tslint:disable-next-line:no-any
  x(root: any, requested: number, renderer: any): number;
  /** Viewer-owned texture set disposed on clear. */
  // tslint:disable-next-line:no-any
  s: Set<any>;
  /** Host `THREE` constructors. */
  // tslint:disable-next-line:no-any
  t: Record<string, any>;
  /** Per-batch refresh (mirror invalidation + render request). */
  u(): void;
}

type Signal = {aborted: boolean};
const signals = /*#__PURE__*/ new WeakMap<object, Record<string, Signal>>();

/** Shared deferred procedural view host (see `SharedThreeLiveRegistry.proceduralViewHost`). */
export const proceduralViewHost = {
  /** Aborts and forgets slot `slot`'s in-flight hydration for `view`. */
  abort(view: object, slot: string): void {
    const m = signals.get(view);
    const s = m?.[slot];
    if (s) {
      s.aborted = true;
      delete m![slot];
    }
  },
  /**
   * Hydrates deferred procedural materials under `root`, reusing slot
   * `slot`'s live abort signal (or starting a fresh one). Resolves to the
   * number of hydrated materials (`0` when nothing to do or on failure).
   */
  hydrate(
    view: object,
    slot: string,
    // tslint:disable-next-line:no-any
    root: any,
    gltf: unknown,
    c: ProceduralViewCtx,
    // tslint:disable-next-line:no-any
    sink?: Set<any>,
  ): Promise<number> {
    const host = getSharedRegistry().proceduralMaterialHost;
    if (c.d() || !root || !host) return Promise.resolve(0);
    let m = signals.get(view);
    if (!m) signals.set(view, (m = {}));
    let signal = m[slot];
    if (!signal || signal.aborted) signal = m[slot] = {aborted: false};
    const sig = signal;
    try {
      return host
        .hydrateMaterials(root, gltf, c.t, {
          signal: sig,
          maxAnisotropy: c.x(null, c.a(), c.r()),
          onBatch: () => {
            if (!c.d() && !sig.aborted) {
              c.x(root, c.a(), c.r());
              c.u();
            }
          },
          registerDisposable: (t) => (sink ?? c.s).add(t),
        })
        .catch(() => 0);
    } catch {
      return Promise.resolve(0);
    }
  },
};

/** Installs the deferred procedural view host (idempotent). */
export function installProceduralView(): void {
  const reg = getSharedRegistry();
  if (!reg.proceduralViewHost) reg.proceduralViewHost = proceduralViewHost;
}
