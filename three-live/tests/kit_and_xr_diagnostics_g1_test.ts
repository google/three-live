/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase G1 tests for structured kit option validation (`TL210` unknown
 * key with "Did you mean?" hint, `TL211` invalid enum value) and `userData.xr`
 * malformed shape diagnostics (`TL202` for array `explode`/`dimensions` and `xr.tap`),
 * plus a zero-warning check across all 11 domain fixtures (`M1`–`N2`).
 */

import * as assert from 'assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {architectureKitPlugin} from '../src/kit-architecture';
import {electronicsKitPlugin} from '../src/kit-electronics';
import {industrialKitPlugin} from '../src/kit-industrial';
import {interiorKitPlugin} from '../src/kit-interior';
import {mechanicalKitPlugin} from '../src/kit-mechanical';
import {scienceKitPlugin} from '../src/kit-science';
import {framesPlugin} from '../src/kits/frames';
import {registerPlugin} from '../src/plugin';
import {THREE, clearAuthorDiagnostics, getAuthorDiagnostics} from '../src/three-author';
import {getLastConversionDiagnostics} from '../src/three-convert';
import {parseDimensions} from '../src/xr-trait-schema';

for (const p of [
  mechanicalKitPlugin,
  architectureKitPlugin,
  industrialKitPlugin,
  scienceKitPlugin,
  electronicsKitPlugin,
  interiorKitPlugin,
  framesPlugin,
]) {
  // tslint:disable-next-line:no-any
  registerPlugin(p as any);
}

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void): void {
  clearAuthorDiagnostics();
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n`, err);
  }
}

test('TL210 flags unknown kit option keys with closest suggestion and never throws', () => {
  const scene = new THREE.Scene();
  const pipe = new THREE.Mesh(
    new THREE.Industrial.PipeRunGeometry({
      size: 'DN50',
      outerRadius: 0.05,
      waypoints: [[0, 0, 0], [1, 0, 0]],
    }),
    new THREE.MeshStandardMaterial(),
  );
  pipe.name = 'BadPipe';
  scene.add(pipe);

  const ic = new THREE.Mesh(
    new THREE.Electronics.IcPackageGeometry({package: 'DIP-8'}),
    new THREE.MeshStandardMaterial(),
  );
  ic.name = 'BadIC';
  scene.add(ic);

  scene.toGLB();
  const diags = getLastConversionDiagnostics();
  const pipeDiag = diags.find(
    (d) => d.code === 'TL210' && d.symbol === 'PipeRunGeometry.outerRadius',
  );
  assert.ok(pipeDiag, 'expected TL210 for PipeRunGeometry.outerRadius');
  assert.strictEqual(pipeDiag!.nodeName, 'BadPipe');
  assert.ok(
    pipeDiag!.hint?.includes('outerDiameter'),
    `expected hint to suggest outerDiameter, got: ${pipeDiag!.hint}`,
  );

  const icDiag = diags.find(
    (d) => d.code === 'TL210' && d.symbol === 'IcPackageGeometry.package',
  );
  assert.ok(icDiag, 'expected TL210 for IcPackageGeometry.package');
  assert.strictEqual(icDiag!.nodeName, 'BadIC');
});

test('TL211 flags invalid kit enum values with allowed choices', () => {
  const scene = new THREE.Scene();
  const valve = new THREE.Mesh(
    new THREE.Industrial.ValveGeometry({kind: 'gate', size: 'DN50'}),
    new THREE.MeshStandardMaterial(),
  );
  valve.name = 'BadValve';
  scene.add(valve);

  const iso = new THREE.Mesh(
    new THREE.Science.IsoSurfaceGeometry({preset: 'metaballs', resolution: 8}),
    new THREE.MeshStandardMaterial(),
  );
  iso.name = 'BadIso';
  scene.add(iso);

  const res = new THREE.Mesh(
    new THREE.Electronics.DiscreteComponentGeometry({kind: 'resistor'}),
    new THREE.MeshStandardMaterial(),
  );
  res.name = 'BadRes';
  scene.add(res);

  scene.toGLB();
  const diags = getLastConversionDiagnostics();
  assert.ok(
    diags.some(
      (d) =>
        d.code === 'TL211' &&
        d.symbol === 'ValveGeometry.kind' &&
        d.hint?.includes('gate-handwheel'),
    ),
    'expected TL211 for ValveGeometry.kind=gate',
  );
  assert.ok(
    diags.some(
      (d) =>
        d.code === 'TL211' &&
        d.symbol === 'IsoSurfaceGeometry.preset' &&
        d.hint?.includes('gyroid'),
    ),
    'expected TL211 for IsoSurfaceGeometry.preset=metaballs',
  );
  assert.ok(
    diags.some(
      (d) =>
        d.code === 'TL211' &&
        d.symbol === 'DiscreteComponentGeometry.kind' &&
        d.hint?.includes('smd-chip'),
    ),
    'expected TL211 for DiscreteComponentGeometry.kind=resistor',
  );
});

test('TL202 flags malformed array xr.explode, array xr.dimensions, and xr.tap', () => {
  const scene = new THREE.Scene();
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial(),
  );
  box.name = 'BadTraits';
  box.userData = {
    xr: {
      explode: [0, 0, 0.2],
      dimensions: [{from: [0, 0, 0], to: [1, 0, 0]}],
      tap: {toggle: 'rotateY', angle: 90},
    },
  };
  scene.add(box);
  scene.toGLB();
  const diags = getLastConversionDiagnostics();
  assert.ok(
    diags.some((d) => d.code === 'TL202' && d.message.includes('explode')),
    'expected TL202 for array xr.explode',
  );
  assert.ok(
    diags.some((d) => d.code === 'TL202' && d.message.includes('dimensions')),
    'expected TL202 for array xr.dimensions',
  );
  assert.ok(
    diags.some((d) => d.code === 'TL202' && d.message.includes('tap')),
    'expected TL202 for xr.tap',
  );
  const tl202s = diags.filter((d) => d.code === 'TL202');
  assert.strictEqual(
    tl202s.length,
    3,
    `expected exactly 3 non-duplicate TL202 diagnostics, got ${tl202s.length}: ${JSON.stringify(tl202s)}`,
  );
  assert.ok(
    tl202s.every((d) => d.nodeName === 'BadTraits'),
    `expected nodeName=BadTraits on all TL202 diagnostics: ${JSON.stringify(tl202s)}`,
  );
  assert.strictEqual(
    parseDimensions([{from: [0, 0, 0], to: [1, 0, 0]}]),
    null,
    'expected parseDimensions to reject array inputs',
  );
});

test('WallNetworkGeometry validation, spec passthroughs, and case-insensitive colormaps', () => {
  const badScene = new THREE.Scene();
  const badWall = new THREE.Mesh(
    new THREE.Architecture.WallNetworkGeometry({
      walls: [],
      bogusWallOpt: true,
      baseboardSide: 'left',
    } as any),
    new THREE.MeshStandardMaterial(),
  );
  badWall.name = 'BadWallNet';
  badScene.add(badWall);
  badScene.toGLB();
  const badDiags = getLastConversionDiagnostics();
  assert.ok(
    badDiags.some(
      (d) =>
        d.code === 'TL210' &&
        d.symbol === 'WallNetworkGeometry.bogusWallOpt' &&
        d.nodeName === 'BadWallNet',
    ),
    'expected TL210 for WallNetworkGeometry.bogusWallOpt',
  );
  assert.ok(
    badDiags.some(
      (d) =>
        d.code === 'TL211' &&
        d.symbol === 'WallNetworkGeometry.baseboardSide',
    ),
    'expected TL211 for WallNetworkGeometry.baseboardSide',
  );

  // Spec helper passthroughs and case-insensitive science colormaps emit zero TL210/TL211.
  clearAuthorDiagnostics();
  const goodScene = new THREE.Scene();
  goodScene.add(
    new THREE.Mesh(
      new THREE.Industrial.PipeRunGeometry(
        THREE.Industrial.nominalPipeSpec('DN50') as any,
      ),
      new THREE.MeshStandardMaterial(),
    ),
  );
  goodScene.add(
    new THREE.Mesh(
      new THREE.Electronics.IcPackageGeometry(
        THREE.Electronics.jedecPackageSpec('SOIC-8') as any,
      ),
      new THREE.MeshStandardMaterial(),
    ),
  );
  goodScene.add(
    new THREE.Mesh(
      new THREE.Architecture.StaircaseGeometry(
        THREE.Architecture.codeStairSpec(2.8) as any,
      ),
      new THREE.MeshStandardMaterial(),
    ),
  );
  goodScene.add(
    new THREE.Mesh(
      new THREE.Science.IsoSurfaceGeometry({
        preset: 'gyroid',
        resolution: 8,
        colormap: 'Viridis',
      }),
      new THREE.MeshStandardMaterial(),
    ),
  );
  goodScene.toGLB();
  const goodDiags = [
    ...getLastConversionDiagnostics(),
    ...getAuthorDiagnostics(),
  ].filter((d) => d.code === 'TL210' || d.code === 'TL211');
  assert.strictEqual(
    goodDiags.length,
    0,
    `expected zero TL210/TL211 for spec passthroughs & uppercase colormap, got: ${JSON.stringify(goodDiags)}`,
  );
});

test('create*Group rig helpers do not emit spurious inner TL210 warnings and still flag bad group options', () => {
  const scene = new THREE.Scene();
  const goodDoor = THREE.Architecture.createDoorGroup(
    {name: 'GoodDoor', width: 0.9, height: 2.1, duration: 0.4, linkedLeaves: false},
    new THREE.MeshStandardMaterial(),
  );
  scene.add(goodDoor);
  scene.toGLB();
  const goodDiags = getLastConversionDiagnostics().filter(
    (d) => d.code === 'TL210' || d.code === 'TL211',
  );
  assert.strictEqual(
    goodDiags.length,
    0,
    `expected zero kit diagnostics for valid createDoorGroup, got: ${JSON.stringify(goodDiags)}`,
  );

  const badScene = new THREE.Scene();
  const badDoor = THREE.Architecture.createDoorGroup(
    {name: 'BadDoor', bogusOption: 123} as any,
    new THREE.MeshStandardMaterial(),
  );
  badScene.add(badDoor);
  badScene.toGLB();
  const badDiags = getLastConversionDiagnostics();
  assert.ok(
    badDiags.some(
      (d) => d.code === 'TL210' && d.symbol === 'createDoorGroup.bogusOption',
    ),
    'expected TL210 for createDoorGroup.bogusOption',
  );
});

test('all 11 domain fixtures (M1-N2) compile with zero TL202/TL210/TL211 warnings', () => {
  let repoRoot = process.env['THREE_LIVE_REPO_ROOT'] || __dirname;
  while (!fs.existsSync(path.join(repoRoot, 'evals/prompts/fixtures_n11.json'))) {
    const parent = path.dirname(repoRoot);
    if (parent === repoRoot) {
      repoRoot = process.cwd();
      break;
    }
    repoRoot = parent;
  }
  const manifests = [
    ...JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'evals/prompts/fixtures_n2.json'), 'utf8'),
    ),
    ...JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'evals/prompts/fixtures_n11.json'), 'utf8'),
    ),
  ] as Array<{id: string; fixture: string}>;

  assert.strictEqual(manifests.length, 11);
  for (const entry of manifests) {
    clearAuthorDiagnostics();
    const src = fs.readFileSync(path.join(repoRoot, entry.fixture), 'utf8');
    const scene = new THREE.Scene();
    new Function('THREE', 'scene', src)(THREE, scene);
    scene.toGLB();
    const convDiags = getLastConversionDiagnostics().filter(
      (d) => d.code === 'TL202' || d.code === 'TL210' || d.code === 'TL211',
    );
    const authDiags = getAuthorDiagnostics().filter(
      (d) => d.code === 'TL202' || d.code === 'TL210' || d.code === 'TL211',
    );
    assert.strictEqual(
      convDiags.length + authDiags.length,
      0,
      `fixture ${entry.id} emitted kit/xr warnings: ${JSON.stringify([...convDiags, ...authDiags])}`,
    );
  }
});

console.log(`kit_and_xr_diagnostics_g1_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
