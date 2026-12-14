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
 * @fileoverview A la carte legacy WebGL path tracer backend bundle
 * (`three-live/pathtracer-webgl`, `dist/three-live-pathtracer-webgl.min.js`).
 *
 * Bundles `WebGLPathTracer` from `three-gpu-pathtracer@0.0.28` (the last
 * WebGL release; upstream is WebGPU-only from 0.0.29) and registers it, so
 * browsers without WebGPU still get path-traced photos and the progressive
 * `pathtrace="idle"` mode.
 */

// @ts-ignore npm alias `three-gpu-pathtracer-webgl` -> `three-gpu-pathtracer@0.0.28`.
import {WebGLPathTracer} from 'three-gpu-pathtracer-webgl';
import {registerPathTracerBackend, registerPathTracerBVHWorker} from './pathtracer-core/backend-registry';
import {InlineMeshBVHWorker} from './pathtracer-core/inline-bvh-worker';

// tslint:disable-next-line:no-any Untyped upstream class.
registerPathTracerBackend(WebGLPathTracer as any);
// Scene BVHs build in an inline (blob:) worker when the page allows it.
registerPathTracerBVHWorker(InlineMeshBVHWorker);

export {InlineMeshBVHWorker, WebGLPathTracer};
