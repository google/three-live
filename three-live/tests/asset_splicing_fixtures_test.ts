/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview End-to-end `AssetResolver` multi-node splicing tests using the
 * vendored glTF fixtures in `evals/assets/` (an articulated 6-DOF robot arm and
 * a multi-layer PCB). These fixtures stand in for GLBs exported by any external
 * glTF 2.0 tool and verify that spliced nodes keep their `extras` metadata
 * (joints, layers, designators, nets) alongside the host scene.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {resolveAssetsInGlb} from '../src/asset-resolver';
import {industrialKitPlugin} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';

registerPlugin(industrialKitPlugin);

let repoRoot = process.env['THREE_LIVE_REPO_ROOT'] || __dirname;
while (!fs.existsSync(path.join(repoRoot, 'evals', 'assets'))) {
  const parent = path.dirname(repoRoot);
  if (parent === repoRoot) {
    repoRoot = process.cwd();
    break;
  }
  repoRoot = parent;
}
const ASSETS_DIR = path.join(repoRoot, 'evals', 'assets');
const FIXTURES_DIR = path.join(repoRoot, 'evals', 'fixtures');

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

function runSceneScript(script: string): ArrayBuffer {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
  const fn = new Function('THREE', 'scene', 'camera', script);
  fn(THREE, scene, camera);
  return sceneToGLB(scene);
}

type GltfNode = {name?: string; extras?: Record<string, unknown>};

async function run(): Promise<void> {
  console.log('\n=== AssetResolver splicing with vendored glTF fixtures ===\n');

  // 1. Articulated robot arm spliced into fixture I2.
  const i2Script = fs.readFileSync(path.join(FIXTURES_DIR, 'i2_conveyor_cell.js'), 'utf8');
  const i2BaseGlb = runSceneScript(i2Script);
  const armBytes = fs.readFileSync(path.join(ASSETS_DIR, 'urdf-6dof-arm.glb'));
  const i2Resolved = await resolveAssetsInGlb(i2BaseGlb, (id) =>
    id === 'urdf-6dof-arm' ? armBytes : null,
  );
  assert(i2Resolved.resolved.length === 1, 'I2 resolves 1 robot-arm asset placeholder');
  assert(
    i2Resolved.diagnostics.length === 0,
    'I2 resolution emits 0 diagnostics',
    JSON.stringify(i2Resolved.diagnostics),
  );
  const i2Nodes = (i2Resolved.model.gltf as {nodes?: GltfNode[]}).nodes ?? [];
  assert(
    i2Nodes.some((n) => n.name === 'j1_base_yaw' && Boolean(n.extras?.['urdfJoint'])),
    'I2 spliced arm keeps per-joint extras (j1_base_yaw.urdfJoint)',
  );
  assert(
    i2Nodes.some((n) => n.name === 'j8_gripper_right'),
    'I2 spliced arm includes end-effector joint j8_gripper_right',
  );
  assert(
    i2Nodes.some((n) => n.name === 'I2_GuardGate'),
    'I2 resolution preserves existing host nodes (I2_GuardGate)',
  );

  // 2. Multi-layer PCB spliced into a minimal host enclosure.
  const pcbPlaceholderScript = `
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.01, 0.08), new THREE.MeshStandardMaterial());
    base.name = 'EnclosureBase';
    scene.add(base);
    const board = new THREE.Group();
    board.name = 'PcbBoard';
    board.userData.asset = {id: 'tscircuit-mcu-board'};
    scene.add(board);
  `;
  const pcbBaseGlb = runSceneScript(pcbPlaceholderScript);
  const pcbBytes = fs.readFileSync(path.join(ASSETS_DIR, 'tscircuit-mcu-board.glb'));
  const pcbResolved = await resolveAssetsInGlb(pcbBaseGlb, (id) =>
    id === 'tscircuit-mcu-board' ? pcbBytes : null,
  );
  assert(pcbResolved.resolved.length === 1, 'Resolves 1 PCB asset placeholder');
  assert(
    pcbResolved.diagnostics.length === 0,
    'PCB resolution emits 0 diagnostics',
    JSON.stringify(pcbResolved.diagnostics),
  );
  const pcbNodes = (pcbResolved.model.gltf as {nodes?: GltfNode[]}).nodes ?? [];
  assert(
    pcbNodes.some((n) => n.name === 'Comp_U1' && n.extras?.['designator'] === 'U1'),
    'Spliced PCB keeps component designator extras (Comp_U1)',
  );
  assert(
    pcbNodes.some((n) => n.name === 'Pour_B.Cu_GND' && n.extras?.['layer'] === 'B.Cu'),
    'Spliced PCB keeps copper layer extras (Pour_B.Cu_GND)',
  );
  assert(
    pcbNodes.some((n) => n.name === 'EnclosureBase'),
    'PCB resolution preserves existing host nodes (EnclosureBase)',
  );

  console.log(`\nasset_splicing_fixtures_test: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
