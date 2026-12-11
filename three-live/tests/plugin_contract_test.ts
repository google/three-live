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
 * @fileoverview Automated third-party plugin contract verification test.
 *
 * Enforces the normative rules in `docs/third-party-plugins.md`:
 * 1. `registerPlugin` + `registerWorkerExtensionInstaller` scoped namespace
 *    registration with zero root `THREE` or `globalThis` leaks.
 * 2. `Function.prototype.toString()` self-containment (zero module closures)
 *    for Web Worker sandbox serialization.
 * 3. Single `THREE.BufferGeometry` prototype identity with headless Three.js r171
 *    and frozen namespace / constructor prototypes.
 * 4. Deterministic GLB and Apple USDZ export with zero lowering diagnostics,
 *    preserving `node.extras` while keeping `geometry.userData.frames` author-time.
 * 5. Adversarial parameter clamping (`NaN`, `Infinity`, negative, extreme counts).
 */

import {
  getSharedRegistry,
  registerPlugin,
  registerWorkerExtensionInstaller,
  type ThreeLivePlugin,
} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics} from '../src/three-convert';
import {parseGLB} from '../src/three-view';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail = ''): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

/**
 * Self-contained third-party extension installer following `docs/third-party-plugins.md`.
 * Deliberately uses zero module-scope references so `Function.prototype.toString()`
 * serialization succeeds in an isolated worker scope.
 */
// tslint:disable-next-line:no-any Third-party extension installer contract signature.
function installThirdPartyFixture(threeNs: any, reg?: any): Record<string, unknown> {
  const {BufferGeometry, BufferAttribute} = threeNs;

  class ParametricBlockGeometry extends BufferGeometry {
    constructor(opts: {width?: number; height?: number; depth?: number} = {}) {
      super();
      const clamp = (v: unknown, def: number, lo: number, hi: number): number => {
        const n = typeof v === 'number' && Number.isFinite(v) ? v : def;
        return n < lo ? lo : n > hi ? hi : n;
      };
      const w = clamp(opts.width, 1.0, 0.05, 50);
      const h = clamp(opts.height, 0.5, 0.05, 50);
      const d = clamp(opts.depth, 0.8, 0.05, 50);
      const hx = w * 0.5;
      const hz = d * 0.5;

      // 6 outward CCW faces (24 verts, 36 indices), watertight unit box scaled to (w, h, d).
      const faces: Array<[number[], [number, number, number]]> = [
        [[-hx, 0, hz, hx, 0, hz, hx, h, hz, -hx, h, hz], [0, 0, 1]],
        [[hx, 0, -hz, -hx, 0, -hz, -hx, h, -hz, hx, h, -hz], [0, 0, -1]],
        [[hx, 0, hz, hx, 0, -hz, hx, h, -hz, hx, h, hz], [1, 0, 0]],
        [[-hx, 0, -hz, -hx, 0, hz, -hx, h, hz, -hx, h, -hz], [-1, 0, 0]],
        [[-hx, h, hz, hx, h, hz, hx, h, -hz, -hx, h, -hz], [0, 1, 0]],
        [[-hx, 0, -hz, hx, 0, -hz, hx, 0, hz, -hx, 0, hz], [0, -1, 0]],
      ];
      const pos: number[] = [];
      const nrm: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      let v = 0;
      for (const [pts, n] of faces) {
        for (let i = 0; i < pts.length; i++) pos.push(pts[i]);
        for (let k = 0; k < 4; k++) nrm.push(n[0], n[1], n[2]);
        uv.push(0, 0, 1, 0, 1, 1, 0, 1);
        idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
        v += 4;
      }

      this.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      this.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
      this.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
      this.setIndex(new BufferAttribute(new Uint16Array(idx), 1));
      this.userData = {
        frames: {
          base: {position: [0, 0, 0], normal: [0, -1, 0], up: [0, 0, 1]},
          top: {position: [0, h, 0], normal: [0, 1, 0], up: [0, 0, 1]},
        },
      };
    }
  }

  Object.freeze(ParametricBlockGeometry.prototype);
  const ThirdPartyFixture = Object.freeze({ParametricBlockGeometry});

  if (reg && typeof reg === 'object') {
    if (!reg.authorNamespace) reg.authorNamespace = {};
    reg.authorNamespace.ThirdPartyFixture = ThirdPartyFixture;
  }
  return {ThirdPartyFixture};
}

const thirdPartyFixturePlugin: ThreeLivePlugin = {
  name: 'third-party-fixture-contract-test',
  onRegister(): void {
    registerWorkerExtensionInstaller(installThirdPartyFixture);
    const reg = getSharedRegistry();
    const threeNs =
      reg.threeNamespace ??
      (typeof globalThis !== 'undefined'
        ? (globalThis as Record<string, unknown>)['THREE']
        : undefined);
    if (threeNs) {
      installThirdPartyFixture(threeNs, reg);
    }
  },
};

console.log('=== Running plugin_contract_test.ts (Third-Party Plugin Contract) ===');

// 1. Register plugin and verify scoped namespace attachment + zero leaks
registerPlugin(thirdPartyFixturePlugin);
const reg = getSharedRegistry();
// tslint:disable-next-line:no-any Dynamic third-party namespace on THREE proxy.
const FixtureNs = (THREE as any).ThirdPartyFixture;
assert(
  Boolean(FixtureNs && typeof FixtureNs.ParametricBlockGeometry === 'function'),
  'registerPlugin exposes scoped THREE.ThirdPartyFixture namespace',
);
assert(
  !('ParametricBlockGeometry' in (reg.authorNamespace ?? {})) &&
    !('ThirdPartyFixture' in (globalThis as Record<string, unknown>)),
  'extension does not leak root THREE aliases or globalThis properties',
);
assert(
  Object.isFrozen(FixtureNs) &&
    Object.isFrozen(FixtureNs.ParametricBlockGeometry.prototype),
  'extension namespace and constructor prototype are frozen against sandbox mutation',
);

// 2. Verify Function.prototype.toString() self-containment (Web Worker sandbox path)
const serializedSource = installThirdPartyFixture.toString();
const rehydratedInstaller = new Function(`return (${serializedSource});`)() as (
  threeNs: unknown,
  reg?: unknown,
) => Record<string, unknown>;
const isolatedReg: {authorNamespace?: Record<string, unknown>} = {};
const rehydratedOut = rehydratedInstaller(THREE, isolatedReg);
// tslint:disable-next-line:no-any Dynamic rehydrated namespace.
const RehydratedNs = rehydratedOut.ThirdPartyFixture as any;
const rehydratedGeom = new RehydratedNs.ParametricBlockGeometry({
  width: 2.0,
  height: 1.0,
  depth: 1.5,
});
assert(
  rehydratedGeom instanceof THREE.BufferGeometry &&
    rehydratedGeom.attributes.position.count === 24,
  'Function.prototype.toString() rehydrated installer runs in isolated scope with single BufferGeometry identity',
);

// 3. Author scene -> GLB + USDZ determinism, node.extras preservation, and author-time frames
function buildFixtureScene(): {glb: Uint8Array; usdz: Uint8Array} {
  const scene = new THREE.Scene();
  scene.name = 'ThirdPartyContractScene';
  const geom = new FixtureNs.ParametricBlockGeometry({
    width: 1.2,
    height: 0.6,
    depth: 0.9,
  });
  assert(
    Boolean(geom.userData?.frames?.base && geom.userData?.frames?.top),
    'constructor attaches author-time geometry.userData.frames',
  );
  const mesh = new THREE.Mesh(
    geom,
    new THREE.MeshStandardMaterial({color: 0x3b82f6, roughness: 0.4}),
  );
  mesh.name = 'ThirdPartyPart_01';
  mesh.userData = {
    partId: 'TP-42',
    domain: 'fixture',
    net: 'VCC_3V3',
  };
  scene.add(mesh);
  return {glb: scene.toGLB(), usdz: scene.toUSDZ()};
}

const runA = buildFixtureScene();
const runB = buildFixtureScene();
const diagnostics = getLastConversionDiagnostics();
const fatalDiags = diagnostics.filter((d) => d.severity === 'error');
assert(
  fatalDiags.length === 0,
  'third-party extension compiles with zero lowering errors',
  `errors=${JSON.stringify(fatalDiags)}`,
);

let bytesEqual = runA.glb.byteLength === runB.glb.byteLength && runA.glb.byteLength > 256;
for (let i = 0; bytesEqual && i < runA.glb.byteLength; i++) {
  if (runA.glb[i] !== runB.glb[i]) bytesEqual = false;
}
assert(
  bytesEqual,
  `repeated compilation is byte-for-byte deterministic (${runA.glb.byteLength} B GLB)`,
);
assert(
  runA.usdz[0] === 0x50 && runA.usdz[1] === 0x4b && runA.usdz.byteLength > 512,
  `third-party extension exports valid Apple USDZ (${runA.usdz.byteLength} B)`,
);

const parsed = parseGLB(runA.glb.buffer.slice(runA.glb.byteOffset, runA.glb.byteOffset + runA.glb.byteLength));
const partNode = parsed.gltf.nodes?.find((n: {name?: string}) => n.name === 'ThirdPartyPart_01');
assert(
  partNode?.extras?.partId === 'TP-42' &&
    partNode?.extras?.net === 'VCC_3V3' &&
    !('frames' in (partNode?.extras ?? {})),
  'GLB preserves node.extras domain metadata while keeping geometry.userData.frames author-time only',
);

// 4. Adversarial parameter clamping
const advGeom = new FixtureNs.ParametricBlockGeometry({
  width: Number.NaN,
  height: -999,
  depth: Number.POSITIVE_INFINITY,
});
const advPos = advGeom.getAttribute('position').array as Float32Array;
let advFinite = advPos.length === 72;
for (let i = 0; advFinite && i < advPos.length; i++) {
  if (!Number.isFinite(advPos[i])) advFinite = false;
}
assert(
  advFinite,
  'adversarial parameters (NaN, negative, Infinity) clamp cleanly to finite geometry',
);

// Teardown temporary test registration from shared registry
if (reg.authorNamespace) {
  delete reg.authorNamespace.ThirdPartyFixture;
}
if (reg.workerExtensionInstallers) {
  const idx = reg.workerExtensionInstallers.indexOf(installThirdPartyFixture);
  if (idx >= 0) reg.workerExtensionInstallers.splice(idx, 1);
}

console.log(`\n🏆 Third-Party Plugin Contract Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) {
  process.exit(1);
}
