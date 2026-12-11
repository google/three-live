/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase N7 cross-platform tests for bounded/sanitized selection
 * `extras`, part-level hide/isolate/restore in `LayersController`, and
 * multi-instance isolation.
 */

import * as assert from 'assert';
import {sanitizeSelectionExtras} from '../src/glb-utils';
import {LayersController, type LayersHostElement} from '../src/layers';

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

function makeMockViewer(names: string[]) {
  const meshes = names.map((name, idx) => ({
    name,
    nodeIndex: idx,
    meshIndex: idx,
    visible: true,
    extras: {layer: idx < 2 ? 'Fasteners' : 'Housing'},
  }));
  const gltf = {
    nodes: names.map((name, idx) => ({
      name,
      mesh: idx,
      extras: {layer: idx < 2 ? 'Fasteners' : 'Housing'},
    })),
  };
  let renders = 0;
  return {
    meshes,
    gltf,
    render() {
      renders++;
    },
    get renders() {
      return renders;
    },
  };
}

test('sanitizeSelectionExtras strips prototype-pollution and internal __tl keys and bounds size', () => {
  const malicious = JSON.parse(
    '{"partId":"M6_Bolt","__proto__":{"polluted":true},"constructor":"bad","__tlMeshIndex":3,"torqueNm":12.5}',
  );
  const clean = sanitizeSelectionExtras(malicious);
  assert.ok(clean);
  assert.strictEqual(clean.partId, 'M6_Bolt');
  assert.strictEqual(clean.torqueNm, 12.5);
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(clean, '__proto__'),
    false,
  );
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(clean, 'constructor'),
    false,
  );
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(clean, '__tlMeshIndex'),
    false,
  );

  // Oversized payload is truncated safely
  const huge: Record<string, string> = {};
  for (let i = 0; i < 30; i++) huge[`k_${i}`] = 'x'.repeat(400);
  const bounded = sanitizeSelectionExtras(huge);
  assert.ok(bounded);
  assert.strictEqual(bounded._truncated, true);
});

test('LayersController hidePart/showPart/isolatePart/restoreParts preserves siblings and layer state', () => {
  const viewer = makeMockViewer(['Bolt_A', 'Bolt_B', 'Cover_Top', 'Base_Plate']);
  const host = {viewer} as unknown as LayersHostElement;
  const ctrl = new LayersController(host);

  // Hide Bolt_A without affecting sibling Bolt_B in the same Fasteners layer
  assert.strictEqual(ctrl.hidePart('Bolt_A'), true);
  assert.strictEqual(viewer.meshes[0].visible, false);
  assert.strictEqual(viewer.meshes[1].visible, true);
  assert.strictEqual(viewer.meshes[2].visible, true);
  assert.strictEqual(viewer.meshes[3].visible, true);

  // Show Bolt_A again
  assert.strictEqual(ctrl.showPart('Bolt_A'), true);
  assert.strictEqual(viewer.meshes[0].visible, true);

  // Isolate Cover_Top by name
  assert.strictEqual(ctrl.isolatePart('Cover_Top'), true);
  assert.strictEqual(viewer.meshes[0].visible, false);
  assert.strictEqual(viewer.meshes[1].visible, false);
  assert.strictEqual(viewer.meshes[2].visible, true);
  assert.strictEqual(viewer.meshes[3].visible, false);

  // Restore parts recovers exact visibility
  ctrl.restoreParts();
  assert.ok(viewer.meshes.every((m) => m.visible === true));

  // Hide by numeric nodeIndex
  assert.strictEqual(ctrl.hidePart(1), true);
  assert.strictEqual(viewer.meshes[1].visible, false);
  assert.strictEqual(viewer.meshes[0].visible, true);
  ctrl.restoreParts();
  assert.strictEqual(viewer.meshes[1].visible, true);

  // Unknown part returns false
  assert.strictEqual(ctrl.hidePart('Does_Not_Exist'), false);
});

test('Two LayersController instances on one page share zero state', () => {
  const v1 = makeMockViewer(['Bolt_A', 'Bolt_B', 'Cover_Top']);
  const v2 = makeMockViewer(['Bolt_A', 'Bolt_B', 'Cover_Top']);
  const c1 = new LayersController({viewer: v1} as unknown as LayersHostElement);
  const c2 = new LayersController({viewer: v2} as unknown as LayersHostElement);

  assert.strictEqual(c1.isolatePart('Bolt_A'), true);
  assert.strictEqual(v1.meshes[0].visible, true);
  assert.strictEqual(v1.meshes[1].visible, false);
  // Second viewer is completely unaffected
  assert.strictEqual(v2.meshes[0].visible, true);
  assert.strictEqual(v2.meshes[1].visible, true);
  assert.strictEqual(v2.meshes[2].visible, true);
  c1.dispose();
  c2.dispose();
});

console.log(`selection_and_part_isolate_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
