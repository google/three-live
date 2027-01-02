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
 * @fileoverview Phase N2 cross-platform domain fixture test suite (M1, N1, A1).
 *
 * Executes `evals/fixtures/{m1_gearbox,n1_kitchen,a1_house}.js` through real
 * headless Three.js r171 with domain kits installed, verifying GLB + USDZ export,
 * expected nodes, animations, KHR_materials_variants, KHR_interactivity, and bookmarks.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import {architectureKitPlugin} from '../src/kit-architecture';
import {interiorKitPlugin} from '../src/kit-interior';
import {mechanicalKitPlugin} from '../src/kit-mechanical';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {parseExplode} from '../src/xr-trait-schema';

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

registerPlugin(mechanicalKitPlugin);
registerPlugin(architectureKitPlugin);
registerPlugin(interiorKitPlugin);

let repoRoot = __dirname;
while (!fs.existsSync(path.join(repoRoot, 'evals/prompts/fixtures_n2.json'))) {
  const parent = path.dirname(repoRoot);
  if (parent === repoRoot) {
    repoRoot = process.cwd();
    break;
  }
  repoRoot = parent;
}
const manifestPath = path.join(repoRoot, 'evals/prompts/fixtures_n2.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
  id: string;
  title: string;
  fixture: string;
  expectedNodes: string[];
}>;

console.log('=== Running domain_fixtures_test.ts (Phase N2 Fixtures: M1, N1, A1) ===');
assert(manifest.length === 3, `fixtures_n2.json defines 3 fixtures (got ${manifest.length})`);

for (const entry of manifest) {
  const scriptPath = path.join(repoRoot, entry.fixture);
  const src = fs.readFileSync(scriptPath, 'utf8');
  const scene = new THREE.Scene();
  scene.name = `Fixture_${entry.id}`;

  const run = new Function('THREE', 'scene', src);
  run(THREE, scene);

  const glb: Uint8Array = scene.toGLB();
  const diags = getLastConversionDiagnostics().filter((d) => d.severity === 'error');
  assert(
    diags.length === 0,
    `${entry.id}: compiles with zero lowering errors`,
    `errors=${JSON.stringify(diags)}`,
  );
  assert(
    glb.byteLength > 2000 && glb[0] === 0x67 && glb[1] === 0x6c,
    `${entry.id}: exports valid GLB (${glb.byteLength} B)`,
  );

  const usdz: Uint8Array = scene.toUSDZ();
  assert(
    usdz.byteLength > 2000 && usdz[0] === 0x50 && usdz[1] === 0x4b,
    `${entry.id}: exports valid Apple USDZ (${usdz.byteLength} B)`,
  );

  const parsed = parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
  const nodeNames = new Set((parsed.gltf.nodes ?? []).map((n: {name?: string}) => n.name));
  const missing = entry.expectedNodes.filter((n) => !nodeNames.has(n));
  assert(
    missing.length === 0,
    `${entry.id}: all ${entry.expectedNodes.length} expected nodes present in GLB`,
    `missing=${JSON.stringify(missing)}`,
  );

  if (entry.id === 'M1') {
    assert(
      (parsed.gltf.animations?.length ?? 0) >= 1,
      'M1: baked gear-ratio animation track present in GLB',
    );
    const g1Node = parsed.gltf.nodes.find((n: {name?: string}) => n.name === 'M1_Gear_Input_16T');
    const ex = parseExplode(g1Node?.extras?.xr?.explode);
    assert(
      ex !== null && ex.direction !== null && Math.abs(ex.direction[1] - 1) < 1e-6 && Math.abs(ex.distance - 0.12) < 1e-6,
      'M1: gear explode trait parses to +Y, 0.12 m (object form; arrays are ignored)',
    );
    // Gears are authored along +Y, so every gear must turn about +Y (quaternion x = z = 0).
    const g1Idx = parsed.gltf.nodes.indexOf(g1Node);
    const rotCh = (parsed.gltf.animations ?? [])
      .flatMap((a: {channels: Array<{target: {node: number; path: string}}>}) => a.channels)
      .find((c: {target: {node: number; path: string}}) => c.target.node === g1Idx && c.target.path === 'rotation');
    assert(Boolean(rotCh), 'M1: input gear has a baked rotation channel');
    const g1 = scene.getObjectByName('M1_Gear_Input_16T');
    const bearing = scene.getObjectByName('M1_Bearing_0');
    const housing = scene.getObjectByName('M1_HousingPlate');
    scene.updateMatrixWorld(true);
    const bb = (o: unknown) => new THREE.Box3().setFromObject(o as never);
    const gSize = bb(g1).getSize(new THREE.Vector3());
    assert(gSize.y < gSize.x * 0.5, 'M1: gear faces are horizontal (axis +Y, matching the vertical shafts)');
    assert(Math.abs(bb(bearing).min.y - bb(housing).max.y) < 2e-3, 'M1: bearings are seated on the housing plate');
  } else if (entry.id === 'N1') {
    const ext = parsed.gltf.extensions ?? {};
    assert(
      Boolean(ext['KHR_materials_variants']),
      'N1: KHR_materials_variants extension present for finish switching',
    );
    assert(
      Boolean(ext['KHR_interactivity']),
      'N1: KHR_interactivity extension present for island drawers/doors',
    );
    const bookmarks = parsed.gltf.scenes?.[0]?.extras?.threeLive?.bookmarks ?? [];
    assert(
      bookmarks.length === 3,
      `N1: exports 3 camera bookmarks (got ${bookmarks.length})`,
    );
  } else if (entry.id === 'A1') {
    const ext = parsed.gltf.extensions ?? {};
    assert(
      Boolean(ext['KHR_interactivity']),
      'A1: KHR_interactivity extension present for door/window/elevator rigs',
    );
    const bookmarks = parsed.gltf.scenes?.[0]?.extras?.threeLive?.bookmarks ?? [];
    assert(
      bookmarks.length === 4,
      `A1: exports 4 camera bookmarks (got ${bookmarks.length})`,
    );
  }
}

console.log(`\n🏆 Phase N2 Domain Fixtures Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) {
  process.exit(1);
}
