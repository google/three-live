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
 * @fileoverview `GenerateMeshBVHWorker` that works from `<script>` bundles.
 *
 * Upstream loads its worker via `new URL('./generateMeshBVH.worker.js',
 * import.meta.url)` (module worker) or fetches a sibling bundled file, neither
 * of which exists inside an IIFE bundle served from a CDN. This subclass
 * inlines three-mesh-bvh's own pre-bundled worker script (three.js included)
 * at build time and starts it from a Blob URL, with no network fetch.
 */

// @ts-ignore Untyped three-mesh-bvh worker entry point.
import {GenerateMeshBVHWorker} from 'three-mesh-bvh/worker';
// @ts-ignore Inlined as a string by esbuild's import-attribute text loader.
import WORKER_SOURCE from 'three-mesh-bvh/src/workers/generateMeshBVH.bundled.worker.js' with {type: 'text'};

let workerUrl: string | null = null;

function inlineWorkerUrl(): string {
  if (!workerUrl) {
    workerUrl = URL.createObjectURL(new Blob([WORKER_SOURCE as string], {type: 'text/javascript'}));
  }
  return workerUrl;
}

/** Off-main-thread BVH builder whose worker script ships inside the bundle. */
export class InlineMeshBVHWorker extends GenerateMeshBVHWorker {
  constructor() {
    super();
    (this as unknown as {name: string}).name = 'InlineMeshBVHWorker';
  }

  getWorker(): Worker {
    // Classic (non-module) worker: the bundled script is a self-contained IIFE.
    return new Worker(inlineWorkerUrl(), {name: 'three-live-bvh'});
  }

  async getFallbackWorker(): Promise<Worker> {
    // No network fallback: if a CSP blocks blob: workers, callers build on
    // the main thread instead (see `canUseBVHWorker`).
    throw new Error('InlineMeshBVHWorker: blob: workers are unavailable on this page.');
  }
}
