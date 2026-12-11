/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Cross-platform Phase N6 tests for `three-live/explode` and
 * `three-live/measure`: sub-mm units (`um`, `nm`, `angstrom`), source-scale,
 * authored point-to-point dimensions with extension lines, vector glyphs, and
 * `<three-live>` explode scrub round-trip / multi-instance isolation.
 */

import * as assert from 'assert';
import {
  computeExplodedNodeOffset,
  computeLayerFactor,
  explodedViewPlugin,
  getExplodedViewController,
  resolveExplodedViewConfig,
} from '../src/explode';
import {
  buildPointToPointCallout,
  buildVectorLabelGeometry,
  formatSpatialDimension,
  getSpatialMeasureController,
  parseDimensions,
  resolveSpatialMeasureConfig,
  spatialMeasurePlugin,
} from '../src/measure';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n`, err);
  }
}

test('formatSpatialDimension supports mm, um, nm, angstrom, and source scale', () => {
  assert.strictEqual(formatSpatialDimension(0.6, 'mm'), '600 mm');
  assert.strictEqual(formatSpatialDimension(0.02, 'mm'), '20 mm');
  assert.strictEqual(formatSpatialDimension(12.5e-6, 'um'), '12.5 µm');
  assert.strictEqual(formatSpatialDimension(45e-9, 'nm'), '45.0 nm');
  assert.strictEqual(formatSpatialDimension(1.54e-10, 'angstrom'), '1.54 Å');
  // Molecule authored at 1 m = 1 Å using source scale 1e-10
  assert.strictEqual(
    formatSpatialDimension(1.54, 'angstrom', 1e-10),
    '1.54 Å',
  );
  // Auto unit selection for sub-millimeter values
  assert.strictEqual(formatSpatialDimension(1.54e-10, 'auto'), '1.54 Å');
  assert.strictEqual(formatSpatialDimension(45e-9, 'auto'), '45.0 nm');
  assert.strictEqual(formatSpatialDimension(12.5e-6, 'auto'), '12.5 µm');
  assert.strictEqual(formatSpatialDimension(0, 'auto'), '0.0 cm');
});

test('parseDimensions parses um/nm/angstrom, scale, and authored point-to-point specs', () => {
  const dims = parseDimensions({
    unit: 'angstrom',
    sourceScale: 1e-10,
    points: [
      {from: [0, 0, 0], to: [1.54, 0, 0]},
      {from: [0, 0, 0], to: [0, 1, 0], label: '90°', offset: 0.08},
    ],
  });
  assert.ok(dims);
  assert.strictEqual(dims.unit, 'angstrom');
  assert.strictEqual(dims.scale, 1e-10);
  // Default axes is empty when authored points are provided without explicit axes
  assert.deepStrictEqual(dims.axes, []);
  assert.strictEqual(dims.points.length, 2);
  assert.strictEqual(dims.points[1].label, '90°');
  assert.strictEqual(dims.points[1].offset, 0.08);
});

test('buildPointToPointCallout produces extension lines, ticks, and formatted labels', () => {
  const bond = buildPointToPointCallout([0, 0, 0], [1.54, 0, 0], {
    unit: 'angstrom',
    scale: 1e-10,
    offset: 0.1,
  });
  assert.ok(Math.abs(bond.lengthMeters - 1.54) < 1e-6);
  assert.strictEqual(bond.formattedLabel, '1.54 Å');
  // Extension lines start near endpoints and reach past the dimension line
  assert.ok(bond.extStartA[1] > 0 && bond.extStartB[1] > bond.start[1]);
  assert.ok(bond.extEndA[1] > 0 && bond.extEndB[1] > bond.end[1]);
  assert.ok(Math.abs(bond.start[1] - 0.1) < 1e-6);
  assert.ok(Math.abs(bond.end[1] - 0.1) < 1e-6);

  const angle = buildPointToPointCallout([0, 0, 0], [0.2, 0.2, 0], {
    label: '90°',
  });
  assert.strictEqual(angle.formattedLabel, '90°');
});

test('buildVectorLabelGeometry renders glyphs for Å, µ, nm, and °', () => {
  for (const label of ['600 mm', '20 mm', '1.54 Å', '12.5 µm', '45.0 nm', '90°']) {
    const geo = buildVectorLabelGeometry(label);
    assert.ok(
      geo.positions.length > 0 && geo.indices.length > 0,
      `Expected non-empty glyph geometry for "${label}"`,
    );
  }
});

test('resolveSpatialMeasureConfig parses measure-unit and measure-scale on <three-live>', () => {
  const attrs = new Map<string, string>([
    ['spatial-measure', 'bounds'],
    ['measure-unit', 'angstrom'],
    ['measure-scale', '1e-10'],
  ]);
  const mockEl = {
    hasAttribute: (k: string) => attrs.has(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
  };
  const cfg = resolveSpatialMeasureConfig(mockEl);
  assert.strictEqual(cfg.boundsEnabled, true);
  assert.strictEqual(cfg.defaultUnit, 'angstrom');
  assert.strictEqual(cfg.defaultScale, 1e-10);
});

test('explode scrub 0 -> 1 -> 0 recovers exact rest transforms and isolates instances', () => {
  assert.strictEqual(computeLayerFactor(0, 1, 3), 0);
  assert.strictEqual(computeLayerFactor(1, 3, 3), 1);
  const off = computeExplodedNodeOffset({
    restPosition: [0.5, 0, 0],
    assemblyCenter: [0, 0, 0],
    assemblyRadius: 1,
    factor: 1,
    mode: 'radial',
    explodeScale: 1.0,
  });
  assert.ok(off[0] > 0);
  const offZero = computeExplodedNodeOffset({
    restPosition: [0.5, 0, 0],
    assemblyCenter: [0, 0, 0],
    assemblyRadius: 1,
    factor: 0,
    mode: 'radial',
    explodeScale: 1.0,
  });
  assert.deepStrictEqual(offZero, [0, 0, 0]);

  const elA = {
    hasAttribute: (k: string) => k === 'explode',
    getAttribute: (k: string) => (k === 'explode' ? '0.75' : null),
  };
  const elB = {
    hasAttribute: () => false,
    getAttribute: () => null,
  };
  const cfgA = resolveExplodedViewConfig(elA);
  const cfgB = resolveExplodedViewConfig(elB);
  assert.strictEqual(cfgA.targetFactor, 0.75);
  assert.strictEqual(cfgB.targetFactor, 0);

  const ctrlA = getExplodedViewController(elA);
  const ctrlB = getExplodedViewController(elB);
  assert.notStrictEqual(ctrlA, ctrlB);
  assert.ok(explodedViewPlugin.name === 'xr-live-exploded-view');
  assert.ok(spatialMeasurePlugin.name === 'xr-live-spatial-measure');
  assert.notStrictEqual(
    getSpatialMeasureController(elA),
    getSpatialMeasureController(elB),
  );
});

console.log(`explode_measure_n6_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
