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

import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {
  HIGH_RES_GTAO_PIXEL_THRESHOLD,
  resolveGTAOQualityConfig,
  webgpuSsaoProvider,
} from '../src/plugins/lighting';
import {ThreeLiveElement} from '../src/three-live-element';
import {ThreeView} from '../src/three-view';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

// 1. `max-dpr` attribute & ThreeLiveElement integration
assert(
  ThreeLiveElement.observedAttributes.includes('max-dpr'),
  'ThreeLiveElement observes max-dpr attribute',
);

{
  const attrs = new Map<string, string>();
  let lastMaxDpr = -1;
  let renderCalls = 0;
  // tslint:disable-next-line:no-any
  const fakeEl: any = Object.create(ThreeLiveElement.prototype);
  fakeEl.getAttribute = (k: string) => attrs.get(k) ?? null;
  fakeEl.setAttribute = (k: string, v: string) => {
    const old = attrs.get(k) ?? null;
    attrs.set(k, v);
    ThreeLiveElement.prototype.attributeChangedCallback.call(fakeEl, k, old, v);
  };
  fakeEl.removeAttribute = (k: string) => {
    const old = attrs.get(k) ?? null;
    attrs.delete(k);
    ThreeLiveElement.prototype.attributeChangedCallback.call(
      fakeEl,
      k,
      old,
      null,
    );
  };
  fakeEl.viewer = {
    setMaxDpr(v: number) {
      lastMaxDpr = v;
    },
    render() {
      renderCalls++;
    },
  };

  assert(fakeEl.maxDpr === 2, 'default el.maxDpr is 2');
  fakeEl.setAttribute('max-dpr', '1.5');
  assert(fakeEl.maxDpr === 1.5, 'el.maxDpr reflects max-dpr="1.5"');
  assert(lastMaxDpr === 1.5, 'attributeChangedCallback forwards max-dpr to viewer.setMaxDpr');
  assert(renderCalls === 1, 'attributeChangedCallback triggers viewer.render on max-dpr change');

  fakeEl.maxDpr = 1;
  assert(attrs.get('max-dpr') === '1', 'setting el.maxDpr updates max-dpr attribute');
  assert(lastMaxDpr === 1, 'setting el.maxDpr updates viewer');
  assert(renderCalls === 2, 'setting el.maxDpr triggers render');

  fakeEl.removeAttribute('max-dpr');
  assert(fakeEl.maxDpr === 2, 'removing max-dpr restores default 2');
  assert(lastMaxDpr === 2, 'removing max-dpr resets viewer to 2');
}

// 2. ThreeView.setMaxDpr clamping & resize() backing canvas sizing
{
  const prevWin = (globalThis as Record<string, unknown>)['window'];
  try {
    (globalThis as Record<string, unknown>)['window'] = {devicePixelRatio: 3};
    // tslint:disable-next-line:no-any
    const fakeView: any = Object.create(ThreeView.prototype);
    fakeView.maxDpr = 2;
    fakeView.canvas = {
      width: 0,
      height: 0,
      getBoundingClientRect: () => ({width: 1000, height: 500}),
    };
    fakeView.xrSessionActive = true;
    fakeView.projMatrix = new Float32Array(16);
    fakeView.resizePickingFbo = () => {};
    fakeView.refreshAutoFitDistance = () => {};
    fakeView.syncCameraMatrices = () => {};

    ThreeView.prototype.resize.call(fakeView);
    assert(
      fakeView.canvas.width === 2000 && fakeView.canvas.height === 1000,
      'default maxDpr=2 caps dpr=3 to 2000x1000',
    );

    ThreeView.prototype.setMaxDpr.call(fakeView, 1);
    assert(fakeView.maxDpr === 1, 'setMaxDpr(1) stores 1');
    assert(
      fakeView.canvas.width === 1000 && fakeView.canvas.height === 500,
      'maxDpr=1 resizes canvas to 1000x500',
    );

    ThreeView.prototype.setMaxDpr.call(fakeView, 1.5);
    assert(
      fakeView.canvas.width === 1500 && fakeView.canvas.height === 750,
      'maxDpr=1.5 resizes canvas to 1500x750',
    );

    ThreeView.prototype.setMaxDpr.call(fakeView, 10);
    assert(fakeView.maxDpr === 4, 'setMaxDpr clamps upper bound to 4');
    assert(
      fakeView.canvas.width === 3000 && fakeView.canvas.height === 1500,
      'maxDpr=4 allows full dpr=3 (3000x1500)',
    );

    ThreeView.prototype.setMaxDpr.call(fakeView, 0.05);
    assert(fakeView.maxDpr === 0.25, 'setMaxDpr clamps lower bound to 0.25');
    assert(
      fakeView.canvas.width === 250 && fakeView.canvas.height === 125,
      'maxDpr=0.25 scales canvas to 250x125',
    );

    ThreeView.prototype.setMaxDpr.call(fakeView, Number.NaN);
    assert(fakeView.maxDpr === 2, 'setMaxDpr(NaN) falls back to 2');

    ThreeView.prototype.setMaxDpr.call(fakeView, -2);
    assert(fakeView.maxDpr === 2, 'setMaxDpr(-2) falls back to 2');
  } finally {
    if (prevWin === undefined) {
      delete (globalThis as Record<string, unknown>)['window'];
    } else {
      (globalThis as Record<string, unknown>)['window'] = prevWin;
    }
  }
}

// 3. Automatic >1440p GTAO half-res safeguard (WebGL2 & WebGPU)
assert(
  HIGH_RES_GTAO_PIXEL_THRESHOLD === 2560 * 1440,
  'HIGH_RES_GTAO_PIXEL_THRESHOLD is 2560*1440',
);

{
  const q1080 = resolveGTAOQualityConfig('high', false, 1920 * 1080);
  assert(
    q1080.dirs === 4 && q1080.steps === 6 && q1080.halfRes === false,
    '1080p high GTAO stays full-res (4 dirs, 6 steps)',
  );

  const q1440 = resolveGTAOQualityConfig('high', false, 2560 * 1440);
  assert(
    q1440.dirs === 4 && q1440.steps === 6 && q1440.halfRes === false,
    '1440p exact threshold high GTAO stays full-res',
  );

  const q4k = resolveGTAOQualityConfig('high', false, 3840 * 2160);
  assert(
    q4k.dirs === 4 && q4k.steps === 6 && q4k.halfRes === true,
    '4K high GTAO switches to halfRes while keeping 4 dirs x 6 steps',
  );

  const qBoundary = resolveGTAOQualityConfig('high', false, 2560 * 1440 + 1);
  assert(
    qBoundary.halfRes === true,
    'pixelCount > 2560*1440 triggers high-res GTAO halfRes safeguard',
  );

  const gpu1440 = webgpuSsaoProvider.isEnabled({
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'high',
    ambientOcclusionIntensity: 1,
    canvas: {width: 2560, height: 1440},
  });
  assert(
    gpu1440.enabled === true && gpu1440.halfRes === false,
    'WebGPU GTAO high at 1440p stays full-res',
  );

  const gpu4k = webgpuSsaoProvider.isEnabled({
    ambientOcclusion: 'gtao',
    ambientOcclusionQuality: 'high',
    ambientOcclusionIntensity: 1,
    canvas: {width: 3840, height: 2160},
  });
  assert(
    gpu4k.enabled === true && gpu4k.halfRes === true,
    'WebGPU GTAO high at 4K enables halfRes safeguard',
  );
}

// 4. GPU benchmark harness CLI dry-run validation
{
  const repoRoot = path.resolve(process.cwd());
  const scriptPath = path.join(repoRoot, 'scripts/bench-gpu.mjs');
  const raw = execFileSync(
    process.execPath,
    [
      scriptPath,
      '--dry-run',
      '--res',
      '1080p,1440p,4k,1280x720@2',
      '--scenes',
      'hero,interior,dense',
      '--features',
      'baseline,pcss,pcss+gtao-high',
      '--motion',
      'static,orbit',
    ],
    {encoding: 'utf8'},
  );
  const report = JSON.parse(raw) as {
    dryRun: boolean;
    totalCells: number;
    scenes: Array<{id: string; triangles: number; glbBytes: number}>;
    resolutions: Array<{id: string; width: number; height: number; dpr: number}>;
  };
  assert(report.dryRun === true, 'bench-gpu.mjs --dry-run succeeds');
  assert(report.scenes.length === 3, 'bench-gpu.mjs builds all 3 corpus scenes');
  assert(report.resolutions.length === 4, 'bench-gpu.mjs parses named and custom WxH@DPR resolutions');
  assert(report.totalCells === 3 * 4 * 3 * 2, 'bench-gpu.mjs computes exact matrix cell count');

  const byId = Object.fromEntries(report.scenes.map((s) => [s.id, s]));
  assert(
    byId['hero'].triangles >= 5000 && byId['hero'].glbBytes > 1000,
    `hero scene has >=5K tris (${byId['hero'].triangles}) and valid GLB`,
  );
  assert(
    byId['interior'].triangles >= 30000 && byId['interior'].glbBytes > 1000,
    `interior scene has >=30K tris (${byId['interior'].triangles}) and valid GLB`,
  );
  assert(
    byId['dense'].triangles >= 200000 && byId['dense'].glbBytes > 1000,
    `dense scene has >=200K instanced tris (${byId['dense'].triangles}) and valid GLB`,
  );
}

console.log(`high_res_tuning_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
