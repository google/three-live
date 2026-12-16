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
 * @fileoverview Tiny zero-import `KHR_interactivity` `event/onTick` fallback
 * supersession checks shared by the lean `ThreeJsView` core (portable baked
 * clip selection) and the opt-in `KHR_animation_pointer` runtime
 * (`khr-animation-pointer.ts`, installed by `three-live/animation`).
 */

/** Keep in sync with `MAX_GRAPH_NODES` / `MAX_VARIABLES` in `plugins/interactivity.ts`. */
export const INTERACTIVITY_MAX_GRAPH_NODES = 1024;
export const INTERACTIVITY_MAX_VARIABLES = 256;

/**
 * Returns `true` when `gltf.extensions.KHR_interactivity` contains an active
 * `event/onTick` node that supersedes baked fallback animation clips marked
 * with `extras.supersededByInteractivity === true`.
 */
// tslint:disable-next-line:no-any
export function gltfHasOnTickInteractivity(gltf: any): boolean {
  const ext = gltf?.extensions?.KHR_interactivity;
  if (!ext || typeof ext !== 'object') return false;
  const graph = Array.isArray(ext.graphs) ? ext.graphs[ext.graph ?? 0] : ext;
  if (!graph || !Array.isArray(graph.nodes)) return false;
  // A graph the runtime VM rejects never runs, so it must not suppress the
  // portable fallback clips (mirrors `InteractivityVM` / native session limits).
  if (graph.nodes.length > INTERACTIVITY_MAX_GRAPH_NODES) return false;
  if (Array.isArray(graph.variables) && graph.variables.length > INTERACTIVITY_MAX_VARIABLES) {
    return false;
  }
  const decls = Array.isArray(graph.declarations) ? graph.declarations : [];
  for (const n of graph.nodes) {
    if (!n || typeof n !== 'object') continue;
    const op =
      typeof n.op === 'string'
        ? n.op
        : typeof n.declaration === 'number'
          ? decls[n.declaration]?.op
          : undefined;
    if (op === 'event/onTick') return true;
  }
  return false;
}

/**
 * Returns `true` when animation clip `animIndex` is a portable baked fallback
 * superseded by an active `KHR_interactivity` `event/onTick` graph.
 */
// tslint:disable-next-line:no-any
export function isAnimationSupersededByInteractivity(gltf: any, animIndex: number): boolean {
  if (!gltf || !Array.isArray(gltf.animations)) return false;
  const anim = gltf.animations[animIndex];
  return Boolean(anim?.extras?.supersededByInteractivity === true) && gltfHasOnTickInteractivity(gltf);
}
