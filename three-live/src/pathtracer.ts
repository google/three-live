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
 * @fileoverview Standalone a la carte Web Path Tracer bundle
 * (`three-live/pathtracer`, `dist/three-live-pathtracer.min.js`).
 */

import {registerPlugin} from './plugin';
import {
  DEFAULT_PT_BOUNCES,
  DEFAULT_PT_IDLE_MS,
  DEFAULT_PT_SAMPLES,
  DEFAULT_PT_SCALE,
  MAX_PT_BOUNCES,
  MAX_PT_RESOLUTION,
  MAX_PT_SAMPLES,
  parsePathTraceMode,
  pathTracerPlugin,
  readPathTracerConfig,
  registerPathTracerBackend,
  renderPhoto,
  resetPathTracer,
  resolvePathTracerBackend,
  stepPathTracer,
  syncPathTracerScene,
  type PathTraceMode,
  type PathTraceProgressDetail,
  type PathTracerConfig,
  type RenderPhotoOptions,
  type WebGLPathTracerConstructor,
  type WebGLPathTracerLike,
} from './plugins/pathtracer';

registerPlugin(pathTracerPlugin);

export {
  DEFAULT_PT_BOUNCES,
  DEFAULT_PT_IDLE_MS,
  DEFAULT_PT_SAMPLES,
  DEFAULT_PT_SCALE,
  MAX_PT_BOUNCES,
  MAX_PT_RESOLUTION,
  MAX_PT_SAMPLES,
  parsePathTraceMode,
  pathTracerPlugin,
  readPathTracerConfig,
  registerPathTracerBackend,
  renderPhoto,
  resetPathTracer,
  resolvePathTracerBackend,
  stepPathTracer,
  syncPathTracerScene,
  type PathTraceMode,
  type PathTraceProgressDetail,
  type PathTracerConfig,
  type RenderPhotoOptions,
  type WebGLPathTracerConstructor,
  type WebGLPathTracerLike,
};
