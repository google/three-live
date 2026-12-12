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
 * @fileoverview Phase N11 cross-platform domain fixture test suite
 * (M2, I1, I2, S1, S2, E1, E2, N2 — completing all 11 vertical fixtures).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import {electronicsKitPlugin} from '../src/kit-electronics';
import {industrialKitPlugin} from '../src/kit-industrial';
import {interiorKitPlugin} from '../src/kit-interior';
import {mechanicalKitPlugin} from '../src/kit-mechanical';
import {scienceKitPlugin} from '../src/kit-science';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';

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
registerPlugin(industrialKitPlugin);
registerPlugin(scienceKitPlugin);
registerPlugin(electronicsKitPlugin);
registerPlugin(interiorKitPlugin);

let repoRoot = __dirname;
while (!fs.existsSync(path.join(repoRoot, 'evals/prompts/fixtures_n11.json'))) {
  const parent = path.dirname(repoRoot);
  if (parent === repoRoot) {
    repoRoot = process.cwd();
    break;
  }
  repoRoot = parent;
}
const manifestPath = path.join(repoRoot, 'evals/prompts/fixtures_n11.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
  id: string;
  title: string;
  fixture: string;
  expectedNodes: string[];
}>;

console.log(
  '=== Running domain_fixtures_n11_test.ts (Phase N11 Fixtures: M2, I1, I2, S1, S2, E1, E2, N2) ===',
);
assert(
  manifest.length === 8,
  `fixtures_n11.json defines 8 fixtures (got ${manifest.length})`,
);

for (const entry of manifest) {
  const scriptPath = path.join(repoRoot, entry.fixture);
  const src = fs.readFileSync(scriptPath, 'utf8');
  const scene = new THREE.Scene();
  scene.name = `Fixture_${entry.id}`;

  const run = new Function('THREE', 'scene', src);
  run(THREE, scene);

  const glb: Uint8Array = scene.toGLB();
  const diags = getLastConversionDiagnostics().filter(
    (d) => d.severity === 'error',
  );
  assert(
    diags.length === 0,
    `${entry.id}: compiles with zero lowering errors`,
    `errors=${JSON.stringify(diags)}`,
  );
  assert(
    glb.byteLength > 1000 && glb[0] === 0x67 && glb[1] === 0x6c,
    `${entry.id}: exports valid GLB (${glb.byteLength} B)`,
  );

  const usdz: Uint8Array = scene.toUSDZ();
  assert(
    usdz.byteLength > 1000 && usdz[0] === 0x50 && usdz[1] === 0x4b,
    `${entry.id}: exports valid Apple USDZ (${usdz.byteLength} B)`,
  );

  const parsed = parseGLB(
    glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength),
  );
  const nodes = (parsed.gltf.nodes ?? []) as Array<{
    name?: string;
    extras?: Record<string, any>;
  }>;
  const nodeNames = new Set(nodes.map((n) => n.name));
  const missing = entry.expectedNodes.filter((n) => !nodeNames.has(n));
  assert(
    missing.length === 0,
    `${entry.id}: all ${entry.expectedNodes.length} expected nodes present in GLB`,
    `missing=${JSON.stringify(missing)}`,
  );

  if (entry.id === 'M2') {
    assert(
      (parsed.gltf.animations?.length ?? 0) >= 1,
      'M2: closed-form crank-slider animation track present in GLB',
    );
    // Verify closed-form kinematics at theta = pi/2 (t = 0.5): x = sqrt(L^2 - r^2).
    const animateFn = scene.userData.animate as ((t: number) => void) | undefined;
    assert(typeof animateFn === 'function', 'M2: animate(t) callback defined');
    if (animateFn) {
      animateFn(0.5);
      const slider = scene.getObjectByName('M2_PistonSlider');
      const expectedX = Math.sqrt(0.24 * 0.24 - 0.08 * 0.08);
      assert(
        slider != null && Math.abs(slider.position.x - expectedX) < 1e-5,
        `M2: slider position at t=0.5 matches closed-form sqrt(L^2 - r^2) (${expectedX.toFixed(5)})`,
      );
    }
  } else if (entry.id === 'I1') {
    const valveNode = nodes.find((n) => n.name === 'I1_IsolationValve');
    assert(
      valveNode?.extras?.tag === 'XV-101',
      'I1: isolation valve preserves equipment tag in GLB extras',
    );
  } else if (entry.id === 'I2') {
    const robotNode = nodes.find((n) => n.name === 'I2_RobotArm_URDF');
    assert(
      robotNode?.extras?.asset?.id === 'urdf-6dof-arm',
      'I2: URDF robot placeholder carries userData.asset.id in GLB extras',
    );
    assert(
      (parsed.gltf.animations?.length ?? 0) >= 1,
      'I2: conveyor tote animation track present in GLB',
    );
  } else if (entry.id === 'S1') {
    const lig = nodes.find((n) => n.name === 'S1_HetatmLigand');
    assert(
      lig?.extras?.recordType === 'HETATM' && lig?.extras?.resName === 'LIG',
      'S1: confirmed HETATM ligand metadata preserved in GLB extras',
    );
    assert(
      lig?.extras?.xr?.dimensions?.[0]?.unit === 'angstrom',
      'S1: Angstrom bond dimension callout preserved in GLB extras',
    );
  } else if (entry.id === 'S2') {
    const iso = nodes.find((n) => n.name === 'S2_ScalarIsosurface');
    assert(
      iso?.extras?.colormap === 'viridis' && iso?.extras?.unit === 'e/A^3',
      'S2: scalar field colormap and unit metadata preserved in GLB extras',
    );
  } else if (entry.id === 'E1') {
    const board = nodes.find((n) => n.name === 'E1_TscircuitBoard');
    assert(
      board?.extras?.asset?.id === 'tscircuit-mcu-board' &&
        Array.isArray(board?.extras?.nets),
      'E1: tscircuit board placeholder carries asset.id and nets in GLB extras',
    );
  } else if (entry.id === 'E2') {
    const ic = nodes.find((n) => n.name === 'E2_TimerIC_U1');
    assert(
      Array.isArray(ic?.extras?.pinLabels) && ic!.extras!.pinLabels.length === 8,
      'E2: DIP-8 IC preserves all 8 pinLabels in GLB extras',
    );
    assert(
      (parsed.gltf.animations?.length ?? 0) >= 1,
      'E2: step-by-step assembly animation present in GLB',
    );
  } else if (entry.id === 'N2') {
    const bookmarks = parsed.gltf.scenes?.[0]?.extras?.bookmarks;
    assert(
      Array.isArray(bookmarks) && bookmarks.length === 3,
      `N2: 3 camera bookmarks exported in scene.extras (got ${bookmarks?.length ?? 0})`,
    );
    const hasVariants = Boolean(
      parsed.gltf.extensions?.['KHR_materials_variants'],
    );
    assert(hasVariants, 'N2: KHR_materials_variants exported for vanity finishes');
  }
}

console.log(
  `\n=== domain_fixtures_n11_test.ts: ${passed} passed, ${failed} failed ===`,
);
if (failed > 0) process.exit(1);
