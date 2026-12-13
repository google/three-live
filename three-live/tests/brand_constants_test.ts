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

import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import {
  BRAND_NAME,
  BRAND_SLUG,
  LOG_PREFIX,
  LOG_PREFIX_LOWER,
  MODEL_VIEWER_ELEMENT_TAG,
  PRIMARY_ELEMENT_TAG,
  SHADOW_CLASS_PREFIX,
  shadowClass,
  SHARED_REGISTRY_KEY,
} from '../src/brand';
import {getSharedRegistry} from '../src/plugin';
import {buildSandboxWorkerSource} from '../src/sandbox-runner';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string): void {
  if (cond) {
    passed++;
    console.log(`   ✅ [PASS] ${msg}`);
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}`);
  }
}

function findRepoRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'three-live', 'package.json'))
    ) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return process.cwd();
}

console.log('=== Testing Centralized Brand Constants (three-live/src/brand.ts) ===');

assert(BRAND_NAME === 'Three-Live', 'BRAND_NAME is Three-Live');
assert(BRAND_SLUG === 'three-live', 'BRAND_SLUG is three-live');
assert(PRIMARY_ELEMENT_TAG === 'three-live', 'PRIMARY_ELEMENT_TAG is three-live');
assert(MODEL_VIEWER_ELEMENT_TAG === 'model-viewer', 'MODEL_VIEWER_ELEMENT_TAG is model-viewer');
assert(LOG_PREFIX === '[Three-Live]', 'LOG_PREFIX is [Three-Live]');
assert(LOG_PREFIX_LOWER === '[three-live]', 'LOG_PREFIX_LOWER is [three-live]');
assert(SHARED_REGISTRY_KEY === '__THREE_LIVE_REGISTRY__', 'SHARED_REGISTRY_KEY is __THREE_LIVE_REGISTRY__');
assert(SHADOW_CLASS_PREFIX === 'tl', 'SHADOW_CLASS_PREFIX is tl');
assert(shadowClass('stage') === 'tl-stage', 'shadowClass("stage") === "tl-stage"');

// Verify plugin.ts stores the shared registry under globalThis[SHARED_REGISTRY_KEY]
const reg = getSharedRegistry();
assert(
  (globalThis as Record<string, unknown>)[SHARED_REGISTRY_KEY] === reg,
  'getSharedRegistry() stores singleton under globalThis[SHARED_REGISTRY_KEY]',
);

// Verify buildSandboxWorkerSource() executes cleanly in an isolated realm with
// ZERO module-scoped closures (e.g. no ReferenceError on SHARED_REGISTRY_KEY).
{
  const prevInstallers = reg.workerExtensionInstallers;
  let installerGotRegistry = false;
  const fakeReg = {sentinel: 42};
  try {
    reg.workerExtensionInstallers = [
      function (_threeNs: unknown, workerReg: unknown) {
        if ((workerReg as any)?.sentinel === 42) {
          (self as any).__installerPassed = true;
        }
      },
    ];
    const workerSrc = buildSandboxWorkerSource('engine.js', 'brand-test-nonce');
    const posted: unknown[] = [];
    const fakeSelf: Record<string, unknown> = {
      [SHARED_REGISTRY_KEY]: fakeReg,
      THREE: {Scene() {}},
      importScripts() {},
      postMessage(msg: unknown) {
        posted.push(msg);
      },
      location: {href: 'https://three-live.local/worker.js'},
    };
    fakeSelf.self = fakeSelf;
    // Execute in a true isolated VM context with zero closure over module scope
    vm.runInNewContext(workerSrc, fakeSelf);
    installerGotRegistry = fakeSelf.__installerPassed === true;
    const gotReady = posted.some(
      (m: any) => m?.type === 'READY' && m?.nonce === 'brand-test-nonce',
    );
    assert(
      gotReady,
      'buildSandboxWorkerSource() boots and posts READY in isolated realm with zero ReferenceError',
    );
    assert(
      installerGotRegistry,
      'sandboxWorkerMain passes self[cfg.registryKey] to workerExtensionInstallers',
    );
  } finally {
    reg.workerExtensionInstallers = prevInstallers;
  }
}

// Verify core viewer & entrypoint modules do not hardcode brand literals outside brand.ts
const root = findRepoRoot();
for (const rel of [
  'three-live/src/plugin.ts',
  'three-live/src/capabilities.ts',
  'three-live/src/glb-utils.ts',
  'three-live/src/three-live-element.ts',
  'three-live/src/three-author.ts',
  'three-live/src/sandbox-runner.ts',
  'three-live/src/compiler-bundle.ts',
  'three-live/src/explode.ts',
  'three-live/src/measure.ts',
  'three-live/src/xr/xr-plugin.ts',
  'three-live/src/xr/plugins/index.ts',
]) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8');
  assert(
    !src.includes("'__THREE_LIVE_REGISTRY__'") &&
      !src.includes('"__THREE_LIVE_REGISTRY__"'),
    `${rel} uses SHARED_REGISTRY_KEY from brand.ts instead of hardcoding literal`,
  );
  assert(
    !src.includes('[Three-Live]') && !src.includes('[three-live]'),
    `${rel} uses LOG_PREFIX/LOG_PREFIX_LOWER from brand.ts instead of hardcoding literal`,
  );
}

// Guard against hardcoded Shadow DOM / UI classes & tag queries in three-live-element.ts
{
  const elSrc = fs.readFileSync(
    path.join(root, 'three-live/src/three-live-element.ts'),
    'utf8',
  );
  for (const forbidden of [
    "'tl-stage'",
    "'tl-canvas'",
    "'tl-poster'",
    "'tl-progress-bar'",
    "'tl-progress-fill'",
    "'tl-overlay'",
    "'tl-ui-root'",
    "'three-live-ar-button'",
    "'three-live-toast'",
    "'three-live-sr-status'",
    "'three-live-a11y-style'",
    "customElements.define('three-live'",
    "querySelectorAll('three-live'",
  ]) {
    assert(
      !elSrc.includes(forbidden),
      `three-live-element.ts avoids hardcoded brand literal ${forbidden}`,
    );
  }
}

console.log(`Brand constants tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
