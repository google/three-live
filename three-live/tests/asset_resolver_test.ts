/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase N8 cross-platform tests for `userData.asset` placeholder
 * convention and deduplicated host GLB resolver built on `prepareSceneEdit`.
 */

import * as assert from 'assert';
import {
  findAssetPlaceholders,
  isSafeAssetId,
  parseAssetPlaceholder,
  resolveAssetsInGlb,
} from '../src/asset-resolver';
import {packGLBDataToArrayBuffer, parseGLB, type GLBData} from '../src/glb-utils';

function makeMinimalGlb(
  nodes: Array<{name: string; extras?: Record<string, unknown>}>,
): ArrayBuffer {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const idx = new Uint16Array([0, 1, 2]);
  const bin = new Uint8Array(pos.byteLength + idx.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(idx.buffer), pos.byteLength);
  const gltf = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: nodes.map((_, i) => i)}],
    nodes: nodes.map((n) => ({
      name: n.name,
      mesh: 0,
      ...(n.extras ? {extras: n.extras} : {}),
    })),
    meshes: [
      {
        name: 'Mesh0',
        primitives: [{attributes: {POSITION: 0}, indices: 1}],
      },
    ],
    buffers: [{byteLength: bin.byteLength}],
    bufferViews: [
      {buffer: 0, byteOffset: 0, byteLength: pos.byteLength},
      {buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength},
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
      {bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR'},
    ],
  };
  return packGLBDataToArrayBuffer({gltf, bin} as unknown as GLBData);
}

let passed = 0;
let failed = 0;

async function runTests(): Promise<void> {
  async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
    try {
      await fn();
      passed++;
    } catch (err) {
      failed++;
      console.error(`FAIL: ${name}\n`, err);
    }
  }

  await test('isSafeAssetId rejects traversal, absolute paths, and URL schemes', () => {
    assert.strictEqual(isSafeAssetId('furniture/chair_01'), true);
    assert.strictEqual(isSafeAssetId('pcb/usb_c.v2'), true);
    assert.strictEqual(isSafeAssetId('../secret'), false);
    assert.strictEqual(isSafeAssetId('/etc/passwd'), false);
    assert.strictEqual(isSafeAssetId('https://evil.example/a.glb'), false);
    assert.strictEqual(isSafeAssetId('a\\b'), false);
  });

  await test('parseAssetPlaceholder parses id, fit, anchor, provenance, and license', () => {
    const spec = parseAssetPlaceholder({
      id: 'furniture/chair_01',
      fit: 'cover',
      anchor: 'center',
      provenance: 'catalog-v1',
      license: 'CC0',
    });
    assert.ok(spec);
    assert.strictEqual(spec.id, 'furniture/chair_01');
    assert.strictEqual(spec.fit, 'cover');
    assert.strictEqual(spec.anchor, 'center');
    assert.strictEqual(spec.provenance, 'catalog-v1');
    assert.strictEqual(spec.license, 'CC0');
  });

  await test('resolveAssetsInGlb deduplicates resolver calls, splices via prepareSceneEdit, and emits diagnostics', async () => {
    const sceneGlb = makeMinimalGlb([
      {
        name: 'Chair_1',
        extras: {asset: {id: 'chair', fit: 'contain', license: 'CC0'}},
      },
      {name: 'Chair_2', extras: {asset: {id: 'chair', fit: 'contain'}}},
      {name: 'Missing_Lamp', extras: {asset: {id: 'missing_lamp'}}},
      {name: 'Bad_Asset', extras: {asset: {id: '../escape'}}},
    ]);
    const chairGlb = makeMinimalGlb([{name: 'ChairAsset'}]);

    const placeholders = findAssetPlaceholders(sceneGlb);
    assert.strictEqual(placeholders.length, 4);

    const calls: string[] = [];
    const res = await resolveAssetsInGlb(sceneGlb, (id) => {
      calls.push(id);
      return id === 'chair' ? chairGlb : null;
    });

    // Deduplicated: resolver called only once for 'chair' and once for 'missing_lamp'
    assert.deepStrictEqual(calls, ['chair', 'missing_lamp']);
    assert.strictEqual(res.resolved.length, 2);
    assert.strictEqual(res.resolved[0].deduped, false);
    assert.strictEqual(res.resolved[1].deduped, true);
    assert.strictEqual(res.resolved[0].license, 'CC0');
    assert.strictEqual(res.diagnostics.length, 2);
    assert.strictEqual(res.diagnostics[0].code, 'ASSET_MISSING');
    assert.strictEqual(res.diagnostics[1].code, 'ASSET_INVALID_ID');

    // Resulting GLB parses cleanly and preserves missing/invalid placeholders
    const reparsed = parseGLB(res.glb);
    const names = ((reparsed.gltf as {nodes?: Array<{name?: string}>}).nodes ?? []).map(
      (n) => n.name,
    );
    assert.ok(names.includes('Missing_Lamp'));
    assert.ok(names.includes('Bad_Asset'));
  });

  console.log(`asset_resolver_test: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
