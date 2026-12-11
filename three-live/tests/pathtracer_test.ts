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
  MAX_PT_BOUNCES,
  MAX_PT_RESOLUTION,
  MAX_PT_SAMPLES,
  parsePathTraceMode,
  pathTracerPlugin,
  readPathTracerConfig,
  registerPathTracerBackend,
  renderPhoto,
  resetPathTracer,
  stepPathTracer,
  syncPathTracerScene,
  type PathTraceProgressDetail,
  type WebGLPathTracerLike,
} from '../src/plugins/pathtracer';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) passed++;
  else {
    failed++;
    console.error(`FAIL: ${msg}`);
  }
}

console.log('=== Testing PR 3: Opt-In Web Path Tracer (three-live-pathtracer) ===');

// 1. Mode & config parsing + TDR clamping
assert(parsePathTraceMode('off') === 'off', 'mode off');
assert(parsePathTraceMode('idle') === 'idle', 'mode idle');
assert(parsePathTraceMode('always') === 'always', 'mode always');
assert(parsePathTraceMode('invalid') === 'off', 'invalid -> off');

const attrs = new Map<string, string>([
  ['pathtrace', 'idle'],
  ['pathtrace-samples', '99999'],
  ['pathtrace-bounces', '99'],
  ['pathtrace-idle-ms', '200'],
  ['pathtrace-scale', '0.5'],
]);
const mockHost = {
  getAttribute: (k: string) => attrs.get(k) ?? null,
  dispatchEvent: (_ev: unknown) => true,
} as unknown as HTMLElement;

const cfg = readPathTracerConfig(mockHost);
assert(cfg.mode === 'idle', 'cfg.mode === idle');
assert(cfg.samples === MAX_PT_SAMPLES, 'samples clamped to MAX_PT_SAMPLES');
assert(cfg.bounces === MAX_PT_BOUNCES, 'bounces clamped to MAX_PT_BOUNCES');
assert(cfg.idleMs === 200, 'idleMs parsed');
assert(cfg.scale === 0.5, 'scale parsed');

// 2. Mock WebGLPathTracer lifecycle: idle debounce, progressive convergence, 0% idle halt, reset on camera move
let sampleCalls = 0;
let resetCalls = 0;
let disposeCalls = 0;
let lightsSyncCalls = 0;
let lastTiles: [number, number] = [0, 0];
let lastBounces = 0;

class MockWebGLPathTracer implements WebGLPathTracerLike {
  public bounces = 5;
  public renderScale = 1;
  public samples = 0;
  public tiles = {
    set: (x: number, y: number) => {
      lastTiles = [x, y];
    },
  };
  constructor(_renderer: unknown) {}
  setScene(_scene: unknown, _camera: unknown): void {
    this.samples = 0;
  }
  updateCamera(): void {}
  updateLights(): void {
    lightsSyncCalls++;
  }
  reset(): void {
    this.samples = 0;
    resetCalls++;
  }
  renderSample(): void {
    lastBounces = this.bounces;
    this.samples++;
    sampleCalls++;
  }
  dispose(): void {
    disposeCalls++;
  }
}

registerPathTracerBackend(MockWebGLPathTracer);
attrs.set('pathtrace-samples', '3');
attrs.set('pathtrace-bounces', '6');

const mockViewer = {
  backendName: 'threejs',
  renderer: {setSize: () => {}},
  scene: {},
  camera: {
    position: {x: 0, y: 1, z: 3},
    quaternion: {x: 0, y: 0, z: 0, w: 1},
    fov: 45,
    aspect: 1,
    updateProjectionMatrix: () => {},
  },
  container: {parentElement: mockHost},
  canvas: {width: 800, height: 600},
  xrSessionActive: false,
  playingAnimation: false,
  resize: () => {},
  render: () => {},
};

// Initial call detects camera sig change -> waits for idleMs (200ms)
assert(stepPathTracer(mockViewer, 1000) === null, 'waits during initial camera sig');
assert(stepPathTracer(mockViewer, 1100) === null, 'waits before idleMs elapses');
assert(sampleCalls === 0, 'no samples rendered before idleMs');

// After idleMs -> converges in 3 samples, then halts (0% idle GPU)
const d1 = stepPathTracer(mockViewer, 1250)!;
assert(d1.sample === 1 && !d1.converged, 'sample 1/3');
assert(lastBounces === 6 && lastTiles[0] === 2 && lastTiles[1] === 2, 'applies bounces & 2x2 tiles');
const d2 = stepPathTracer(mockViewer, 1266)!;
assert(d2.sample === 2 && !d2.converged, 'sample 2/3');
const d3 = stepPathTracer(mockViewer, 1282)!;
assert(d3.sample === 3 && d3.converged, 'sample 3/3 converged');

const d4 = stepPathTracer(mockViewer, 1300)!;
assert(d4.converged && sampleCalls === 3, '0% idle GPU: no extra renderSample after convergence');

// Light sync updates tracer and resets convergence
syncPathTracerScene(mockViewer, 'lights');
assert(lightsSyncCalls === 1 && resetCalls >= 1, 'syncPathTracerScene calls updateLights & reset');

// Camera move immediately cancels & resets
mockViewer.camera.position.x = 1.5;
assert(stepPathTracer(mockViewer, 1600) === null, 'camera move cancels tracing in idle mode');

// WebXR stereo stays on rasterizer
mockViewer.xrSessionActive = true;
assert(stepPathTracer(mockViewer, 2000) === null, 'WebXR stereo stays on rasterizer');
mockViewer.xrSessionActive = false;

// 3. renderPhoto() tiled capture + progress + TDR cap + disposal
const progressLog: PathTraceProgressDetail[] = [];
const resizedTo: Array<[number, number]> = [];
mockViewer.renderer.setSize = (w: number, h: number) => resizedTo.push([w, h]);

async function runAsyncTests() {
  const blob = await renderPhoto(mockViewer, {
    width: 9999,
    height: 9999,
    samples: 4,
    bounces: 12,
    format: 'webp',
    onProgress: (p) => progressLog.push(p),
  });
  assert(blob instanceof Blob && blob.type === 'image/webp', 'renderPhoto returns webp Blob');
  assert(
    resizedTo[0][0] === MAX_PT_RESOLUTION && resizedTo[0][1] === MAX_PT_RESOLUTION,
    'renderPhoto clamps resolution to MAX_PT_RESOLUTION',
  );
  assert(lastTiles[0] === 4 && lastTiles[1] === 4, 'renderPhoto uses 4x4 tiles above 720p');
  assert(lastBounces === MAX_PT_BOUNCES, 'renderPhoto clamps bounces to MAX_PT_BOUNCES');
  assert(
    progressLog.length === 4 && progressLog[3].converged,
    'renderPhoto reports progress through convergence',
  );

  // Graceful fallback when backend is absent vs strict: true
  registerPathTracerBackend(null);
  const fallbackBlob = await renderPhoto(mockViewer, {format: 'png'});
  assert(fallbackBlob instanceof Blob && fallbackBlob.type === 'image/png', 'fallback returns png Blob');

  let threwStrict = false;
  try {
    await renderPhoto(mockViewer, {strict: true});
  } catch {
    threwStrict = true;
  }
  assert(threwStrict, 'strict: true throws when backend is absent');

  // Plugin cleanup disposes tracer
  pathTracerPlugin.onDispose?.(mockViewer as never);
  assert(disposeCalls >= 2, 'dispose cleans up both interactive & photo tracers');

  resetPathTracer(mockViewer);
  console.log(`Path Tracer tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runAsyncTests();
