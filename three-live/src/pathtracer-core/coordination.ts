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
 * @fileoverview Per-viewer mutual exclusion between path-traced photos and
 * the progressive idle mode.
 *
 * Scene sessions mutate the live scene and must be strictly nested, so at most
 * one photo runs per viewer at a time (later calls queue), and idle mode is
 * ended before a photo starts and stays suspended until it finishes.
 */

// tslint:disable:no-any

const activePhotos = new WeakMap<object, number>();
const queues = new WeakMap<object, Promise<void>>();
const photoStartHooks = new Set<(viewer: any) => void>();

/** Registers a hook run (synchronously) right before each photo starts. */
export function onPhotoStart(hook: (viewer: any) => void): () => void {
  photoStartHooks.add(hook);
  return () => photoStartHooks.delete(hook);
}

/** True while a photo is rendering on `viewer` (idle mode must stand down). */
export function isPhotoActive(viewer: object | null | undefined): boolean {
  return Boolean(viewer && (activePhotos.get(viewer) ?? 0) > 0);
}

/** Runs `fn` after every earlier photo on `viewer` settles, flagged as active. */
export async function runExclusivePhoto<T>(viewer: object, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(viewer) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const mine = prev.then(() => gate);
  queues.set(viewer, mine);
  await prev;
  activePhotos.set(viewer, (activePhotos.get(viewer) ?? 0) + 1);
  try {
    for (const hook of photoStartHooks) {
      try {
        hook(viewer);
      } catch {
        // A failing hook must not block the photo.
      }
    }
    return await fn();
  } finally {
    activePhotos.set(viewer, Math.max(0, (activePhotos.get(viewer) ?? 1) - 1));
    release();
    if (queues.get(viewer) === mine) queues.delete(viewer);
  }
}
