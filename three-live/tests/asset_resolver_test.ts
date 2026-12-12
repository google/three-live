/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase N8 cross-platform tests for `userData.asset` placeholder
 * convention and deduplicated lossless host GLB resolver (`three-live/assets`).
 */

import * as assert from 'assert';
import {
  createCachedAssetResolver,
  createUrlAssetResolver,
  findAssetPlaceholders,
  isSafeAssetId,
  parseAssetCatalog,
  parseAssetPlaceholder,
  resolveAssetsInGlb,
} from '../src/asset-resolver';
import {
  getAssetResolver,
  setAssetResolver,
  setAssetResolverLimits,
} from '../src/assets';
import {isGLBData, packGLBDataToArrayBuffer, parseGLB, type GLBData} from '../src/glb-utils';
import {getSharedRegistry} from '../src/plugin';
import {ThreeLiveSandbox} from '../src/sandbox';
import {ThreeLiveElement} from '../src/three-live-element';

function approx(a: number, b: number, eps = 1e-4): void {
  assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (eps=${eps})`);
}

function makeBoxGlb(
  min: [number, number, number],
  max: [number, number, number],
  opts: {
    name?: string;
    omitMinMax?: boolean;
    materials?: Array<Record<string, unknown>>;
    variants?: string[];
    variantMappings?: Array<{variants: number[]; material: number}>;
    extras?: Record<string, unknown>;
    scale?: [number, number, number];
    imageUri?: string;
  } = {},
): ArrayBuffer {
  const pos = new Float32Array([
    min[0], min[1], min[2],
    max[0], min[1], min[2],
    max[0], max[1], max[2],
  ]);
  const idx = new Uint16Array([0, 1, 2]);
  const bin = new Uint8Array(pos.byteLength + idx.byteLength);
  bin.set(new Uint8Array(pos.buffer), 0);
  bin.set(new Uint8Array(idx.buffer), pos.byteLength);
  const prim: Record<string, unknown> = {attributes: {POSITION: 0}, indices: 1};
  if (opts.materials?.length) prim['material'] = 0;
  if (opts.variantMappings?.length) {
    prim['extensions'] = {KHR_materials_variants: {mappings: opts.variantMappings}};
  }
  const gltf: Record<string, unknown> = {
    asset: {version: '2.0'},
    scene: 0,
    scenes: [{nodes: [0]}],
    nodes: [
      {
        name: opts.name ?? 'Box',
        mesh: 0,
        ...(opts.scale ? {scale: opts.scale} : {}),
        ...(opts.extras ? {extras: opts.extras} : {}),
      },
    ],
    meshes: [{name: 'BoxMesh', primitives: [prim]}],
    ...(opts.materials ? {materials: opts.materials} : {}),
    ...(opts.imageUri ? {images: [{uri: opts.imageUri}]} : {}),
    ...(opts.variants
      ? {
          extensionsUsed: ['KHR_materials_variants'],
          extensions: {
            KHR_materials_variants: {variants: opts.variants.map((name) => ({name}))},
          },
        }
      : {}),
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
        ...(opts.omitMinMax ? {} : {min, max}),
      },
      {bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR'},
    ],
  };
  return packGLBDataToArrayBuffer({gltf, bin} as unknown as GLBData);
}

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

  await test('isSafeAssetId rejects dot segments and parseAssetPlaceholder sanitizes variant & materialOverrides', () => {
    assert.strictEqual(isSafeAssetId('.'), false);
    assert.strictEqual(isSafeAssetId('./chair'), false);
    assert.strictEqual(isSafeAssetId('a/./b'), false);
    const raw = JSON.parse(
      '{"id":"sofa","variant":"Velvet","materialOverrides":{"__proto__":{"roughness":0},"*":{"roughness":0.85},"Fabric":{"color":"#ff8000","metalness":0.1,"opacity":0.5,"emissive":[2,1,0]}}}',
    );
    const spec = parseAssetPlaceholder(raw)!;
    assert.strictEqual(spec.variant, 'Velvet');
    assert.ok(spec.materialOverrides);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(spec.materialOverrides, '__proto__'), false);
    assert.strictEqual(spec.materialOverrides['*']?.roughness, 0.85);
    assert.strictEqual(spec.materialOverrides['Fabric']?.color, '#ff8000');
    assert.strictEqual(spec.materialOverrides['Fabric']?.opacity, 0.5);
  });

  await test('true glTF mesh/buffer deduplication across 8 repeated chairs', async () => {
    const chairGlb = makeBoxGlb([-0.25, 0, -0.25], [0.25, 0.9, 0.25], {
      name: 'DiningChairGeo',
      materials: [{name: 'Oak', pbrMetallicRoughness: {baseColorFactor: [0.5, 0.35, 0.2, 1]}}],
    });
    const baseGlb = makeMinimalGlb(
      Array.from({length: 8}, (_, i) => ({
        name: `Chair_${i}`,
        extras: {asset: {id: 'furniture/chair', fit: 'none', anchor: 'origin'}},
      })),
    );
    const baseParsed = parseGLB(baseGlb);
    const chairParsed = parseGLB(chairGlb);
    let calls = 0;
    const res = await resolveAssetsInGlb(baseGlb, () => {
      calls++;
      return chairGlb;
    });
    assert.strictEqual(calls, 1);
    assert.strictEqual(res.resolved.length, 8);
    assert.strictEqual(res.resolved.filter((r) => r.deduped).length, 7);
    const g = res.model.gltf;
    // Geometry, bufferViews, accessors, and materials merged ONCE, not 8x.
    assert.strictEqual(g.meshes.length, baseParsed.gltf.meshes.length + 1);
    assert.strictEqual(g.bufferViews.length, baseParsed.gltf.bufferViews.length + 2);
    assert.strictEqual(g.accessors.length, baseParsed.gltf.accessors.length + 2);
    assert.strictEqual(g.materials.length, 1);
    const expectedBinMax =
      (baseParsed.bin?.byteLength ?? 0) + (chairParsed.bin?.byteLength ?? 0) + 8;
    assert.ok((res.model.bin?.byteLength ?? 0) <= expectedBinMax);
  });

  await test('fit (contain/cover/stretch/none) and anchor (bottom/center/origin) + non-uniform scale + omitted min/max', async () => {
    // Asset spans x:[-1,1] (w=2), y:[0,0.9] (h=0.9), z:[-0.45,0.45] (d=0.9), omit min/max to exercise BIN scan!
    const assetGlb = makeBoxGlb([-1, 0, -0.45], [1, 0.9, 0.45], {
      name: 'SofaAsset',
      omitMinMax: true,
    });
    // Helper to evaluate wrapper transform applied to asset min/max in placeholder local space.
    const checkFit = async (
      fit: string,
      anchor: string,
      pMin: [number, number, number],
      pMax: [number, number, number],
      pScale?: [number, number, number],
    ) => {
      const sceneGlb = makeBoxGlb(pMin, pMax, {
        name: 'Slot',
        scale: pScale,
        extras: {asset: {id: 'sofa', fit, anchor}},
      });
      const res = await resolveAssetsInGlb(sceneGlb, () => assetGlb);
      assert.strictEqual(res.diagnostics.length, 0);
      const slot = res.model.gltf.nodes[0];
      assert.strictEqual(slot.mesh, undefined);
      assert.strictEqual(slot.extras?.asset, undefined);
      const child = res.model.gltf.nodes[slot.children[0]];
      const s = child.scale ?? [1, 1, 1];
      const t = child.translation ?? [0, 0, 0];
      return {
        childName: child.name,
        s,
        t,
        outMin: [-1 * s[0] + t[0], 0 * s[1] + t[1], -0.45 * s[2] + t[2]],
        outMax: [1 * s[0] + t[0], 0.9 * s[1] + t[1], 0.45 * s[2] + t[2]],
      };
    };

    // contain + bottom into [2.4, 0.8, 0.96] centered at 0 (y: -0.4..0.4): k = 0.8/0.9
    const c = await checkFit('contain', 'bottom', [-1.2, -0.4, -0.48], [1.2, 0.4, 0.48]);
    approx(c.s[0], 0.8 / 0.9);
    approx(c.s[1], 0.8 / 0.9);
    approx(c.s[2], 0.8 / 0.9);
    approx(c.outMin[1], -0.4);
    approx(c.outMax[1], 0.4);

    // cover + center: k = max(2.4/2.0, 0.8/0.9, 0.96/0.9) = 1.2
    const cov = await checkFit('cover', 'center', [-1.2, -0.4, -0.48], [1.2, 0.4, 0.48]);
    approx(cov.s[0], 1.2);
    approx(cov.s[1], 1.2);
    approx((cov.outMin[1] + cov.outMax[1]) / 2, 0);

    // stretch + bottom: exact per-axis match
    const st = await checkFit('stretch', 'bottom', [-1.2, -0.4, -0.48], [1.2, 0.4, 0.48]);
    approx(st.s[0], 1.2);
    approx(st.s[1], 0.8 / 0.9);
    approx(st.s[2], 0.96 / 0.9);
    approx(st.outMin[1], -0.4);

    // none + origin: no fit wrapper node emitted
    const no = await checkFit('none', 'origin', [-1.2, -0.4, -0.48], [1.2, 0.4, 0.48]);
    assert.strictEqual(no.childName, 'SofaAsset');

    // Non-uniformly scaled unit cube [2.4, 0.8, 0.96] with contain: effective world scale is uniform 0.8/0.9!
    const nu = await checkFit(
      'contain',
      'bottom',
      [-0.5, -0.5, -0.5],
      [0.5, 0.5, 0.5],
      [2.4, 0.8, 0.96],
    );
    approx(nu.s[0] * 2.4, 0.8 / 0.9);
    approx(nu.s[1] * 0.8, 0.8 / 0.9);
    approx(nu.s[2] * 0.96, 0.8 / 0.9);
    approx(nu.outMin[1], -0.5);
  });

  await test('KHR_materials_variants baking, materialOverrides (sRGB->linear, opacity, HDR emissive), and override caching', async () => {
    const sofaGlb = makeBoxGlb([0, 0, 0], [1, 1, 1], {
      name: 'VariantSofa',
      materials: [
        {name: 'Linen', pbrMetallicRoughness: {baseColorFactor: [0.8, 0.8, 0.75, 1], roughnessFactor: 0.9}},
        {name: 'Velvet', pbrMetallicRoughness: {baseColorFactor: [0.1, 0.2, 0.4, 1], roughnessFactor: 0.6}},
      ],
      variants: ['LinenLook', 'VelvetLook'],
      variantMappings: [
        {variants: [0], material: 0},
        {variants: [1], material: 1},
      ],
    });
    const sceneGlb = makeMinimalGlb([
      {name: 'Default', extras: {asset: {id: 'sofa', fit: 'none', anchor: 'origin'}}},
      {name: 'VelvetOnly', extras: {asset: {id: 'sofa', fit: 'none', anchor: 'origin', variant: 'VelvetLook'}}},
      {
        name: 'CustomA',
        extras: {
          asset: {
            id: 'sofa',
            fit: 'none',
            anchor: 'origin',
            variant: 'VelvetLook',
            materialOverrides: {
              '*': {roughness: 0.42},
              Velvet: {color: '#800000', opacity: 0.6, emissive: [2, 1, 0]},
            },
          },
        },
      },
      {
        name: 'CustomB',
        extras: {
          asset: {
            id: 'sofa',
            fit: 'none',
            anchor: 'origin',
            variant: 'VelvetLook',
            materialOverrides: {
              Velvet: {color: '#800000', opacity: 0.6, emissive: [2, 1, 0]},
              '*': {roughness: 0.42},
            },
          },
        },
      },
      {name: 'BadVar', extras: {asset: {id: 'sofa', fit: 'none', anchor: 'origin', variant: 'Missing'}}},
    ]);
    const res = await resolveAssetsInGlb(sceneGlb, () => sofaGlb);
    assert.strictEqual(res.resolved.length, 5);
    assert.strictEqual(res.diagnostics.length, 1);
    assert.strictEqual(res.diagnostics[0].code, 'ASSET_VARIANT_NOT_FOUND');

    const g = res.model.gltf;
    const meshOf = (slotIdx: number) => g.nodes[g.nodes[slotIdx].children[0]].mesh;
    const matOf = (slotIdx: number) => g.materials[g.meshes[meshOf(slotIdx)].primitives[0].material];

    assert.strictEqual(matOf(0).name, 'Linen'); // untouched!
    assert.strictEqual(matOf(1).name, 'Velvet'); // variant baked!
    assert.strictEqual(g.meshes[meshOf(1)].primitives[0].extensions, undefined); // variant stripped!
    assert.strictEqual(meshOf(2), meshOf(3)); // identical overrides share cloned mesh!
    const customMat = matOf(2);
    // sRGB 0x80 (128/255) -> linear ~0.21586
    approx(customMat.pbrMetallicRoughness.baseColorFactor[0], 0.21586, 1e-3);
    approx(customMat.pbrMetallicRoughness.baseColorFactor[3], 0.6);
    assert.strictEqual(customMat.alphaMode, 'BLEND');
    approx(customMat.pbrMetallicRoughness.roughnessFactor, 0.42);
    approx(customMat.emissiveFactor[0], 1.0);
    approx(customMat.emissiveFactor[1], 0.5);
    approx(customMat.extensions.KHR_materials_emissive_strength.emissiveStrength, 2.0);
    assert.ok(g.extensionsUsed.includes('KHR_materials_emissive_strength'));
    // Original Velvet material unchanged
    approx(g.materials[1].pbrMetallicRoughness.baseColorFactor[0], 0.1);
  });

  await test('security: rejects external image URI, blocks recursive extras.asset, preserves rawImages, unnamed/duplicate nodes, nested parent-child & AbortSignal', async () => {
    const evilGlb = makeBoxGlb([0, 0, 0], [1, 1, 1], {imageUri: 'https://evil.example/track.png'});
    const nestedSelfGlb = makeBoxGlb([0, 0, 0], [1, 1, 1], {
      name: 'Inner',
      extras: {asset: {id: 'self'}},
    });
    const baseModel: GLBData = {
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0, 1, 2, 4]}],
        nodes: [
          {name: '', extras: {asset: {id: 'evil'}}},
          {name: 'Dup', extras: {asset: {id: 'self', fit: 'none', anchor: 'origin'}}},
          {name: 'Dup', extras: {asset: {id: 'self', fit: 'none', anchor: 'origin'}}},
          // Child (idx 3) comes BEFORE parent (idx 4) in nodes[]!
          {name: 'ChildPh', extras: {asset: {id: 'should_not_fetch'}}},
          {name: 'ParentPh', children: [3], extras: {asset: {id: 'self', fit: 'none', anchor: 'origin'}}},
        ],
        images: [{mimeType: 'image/png'}],
      },
      bin: new ArrayBuffer(0),
      rawImages: [{width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255])}],
    };
    const fetched: string[] = [];
    const res = await resolveAssetsInGlb(
      baseModel,
      (id) => {
        fetched.push(id);
        return id === 'evil' ? evilGlb : nestedSelfGlb;
      },
      {skipPackGlb: true},
    );
    assert.deepStrictEqual(fetched, ['evil', 'self']); // child skipped, no recursion!
    assert.strictEqual(res.glb.byteLength, 0); // skipPackGlb respected
    assert.strictEqual(res.resolved.length, 3);
    assert.strictEqual(res.diagnostics.length, 1);
    assert.strictEqual(res.diagnostics[0].code, 'ASSET_INVALID_GLB');
    assert.strictEqual(res.model.rawImages?.length, 1);

    // AbortSignal stops cleanly
    const ac = new AbortController();
    ac.abort(new Error('cancelled'));
    await assert.rejects(
      () => resolveAssetsInGlb(baseModel, () => nestedSelfGlb, {signal: ac.signal}),
      /cancelled/,
    );
  });

  await test('parseAssetCatalog, createCachedAssetResolver (LRU + error non-caching), and createUrlAssetResolver', async () => {
    const cat = parseAssetCatalog({
      version: 1,
      assets: [
        {id: 'sofa', file: 'models/cloud_sofa.glb', size: [2.4, 0.8, 0.96], frontAxis: '+z', license: 'CC0'},
        {id: 'missing', file: 'missing.glb'},
        {id: 'big', file: 'big.glb'},
        {id: 'bad-ext', file: 'models/secret.json'},
        {id: 'bad-file', file: '../escape.glb'},
        {id: '../bad', file: 'bad.glb'},
        {id: 'a/.hidden', file: 'h.glb'},
      ],
    });
    assert.strictEqual(cat.assets.length, 3);
    assert.strictEqual(cat.byId.has('bad-ext'), false);
    assert.strictEqual(cat.byId.has('bad-file'), false);
    assert.strictEqual(cat.byId.has('a/.hidden'), false);
    assert.strictEqual(cat.byId.get('sofa')?.file, 'models/cloud_sofa.glb');
    assert.deepStrictEqual(cat.byId.get('sofa')?.size, [2.4, 0.8, 0.96]);

    // Cached resolver: coalesces in-flight, clones buffers, does not cache errors or null misses, evicts LRU
    let count = 0;
    let failNext = true;
    const cached = createCachedAssetResolver(async (id) => {
      count++;
      if (id === 'flaky' && failNext) {
        failNext = false;
        throw new Error('transient');
      }
      if (id === 'nope') return null;
      return new Uint8Array([id.charCodeAt(0)]).buffer;
    }, 2);
    const dummySpec = parseAssetPlaceholder({id: 'a'})!;
    const [a1, a2] = await Promise.all([cached('a', dummySpec), cached('a', dummySpec)]);
    assert.strictEqual(count, 1);
    assert.ok(a1 && a2);
    // Mutating returned buffer must NOT poison cache entry
    new Uint8Array(a1 as ArrayBuffer)[0] = 0xff;
    const a3 = await cached('a', dummySpec);
    assert.strictEqual(new Uint8Array(a3 as ArrayBuffer)[0], 'a'.charCodeAt(0));
    // Missing (`null`) does not evict cached entries by default
    assert.strictEqual(await cached('nope', dummySpec), null);
    assert.strictEqual(cached.size, 1);
    await assert.rejects(() => cached('flaky', dummySpec), /transient/);
    assert.ok(await cached('flaky', dummySpec)); // retried!
    await cached('b', dummySpec); // evicts 'a' (cap=2)
    assert.strictEqual(cached.size, 2);
    const beforeA = count;
    await cached('a', dummySpec);
    assert.strictEqual(count, beforeA + 1);
    cached.clear();
    assert.strictEqual(cached.size, 0);

    // URL resolver: blocks non-http(s) & creds, strips query/hash before trailing '/', enforces catalog allowlist
    assert.throws(() => createUrlAssetResolver('file:///etc/'), /SecurityError/);
    assert.throws(() => createUrlAssetResolver('https://u:p@cdn.example.com/assets'), /SecurityError/);
    const seenUrls: string[] = [];
    const seenRedirects: Array<string | undefined> = [];
    const bigPayload = new Uint8Array(2048);
    const okGlb = makeBoxGlb([0, 0, 0], [1, 1, 1]);
    const urlResolver = createUrlAssetResolver('https://cdn.example.com/assets?v=1#frag', {
      catalog: cat,
      maxBytes: 1024,
      fetch: (async (input: string, init?: RequestInit) => {
        seenUrls.push(input);
        seenRedirects.push(init?.redirect);
        if (input.endsWith('missing.glb')) return {status: 404, ok: false};
        if (input.endsWith('big.glb')) {
          return {
            status: 200,
            ok: true,
            headers: {get: () => null},
            arrayBuffer: async () => bigPayload.buffer,
          };
        }
        return {
          status: 200,
          ok: true,
          headers: {get: () => String(okGlb.byteLength)},
          arrayBuffer: async () => okGlb,
        };
      }) as unknown as typeof fetch,
    });
    assert.ok(await urlResolver('sofa', dummySpec));
    assert.strictEqual(seenUrls[0], 'https://cdn.example.com/assets/models/cloud_sofa.glb');
    assert.strictEqual(seenRedirects[0], 'error');
    // Uncatalogued ID is blocked without calling fetch
    const callsBefore = seenUrls.length;
    assert.strictEqual(await urlResolver('assets-private/secret', dummySpec), null);
    assert.strictEqual(seenUrls.length, callsBefore);
    // Without catalog, query/hash baseUrl still keeps trailing '/' preventing sibling prefix escape
    const openSeen: string[] = [];
    const openUrlResolver = createUrlAssetResolver('https://cdn.example.com/assets?v=1', {
      fetch: (async (input: string) => {
        openSeen.push(input);
        return {status: 404, ok: false};
      }) as unknown as typeof fetch,
    });
    await openUrlResolver('assets-private/secret', dummySpec);
    assert.strictEqual(
      openSeen[0],
      'https://cdn.example.com/assets/assets-private/secret.glb',
    );
    assert.strictEqual(await urlResolver('missing', dummySpec), null);
    const bigScene = makeMinimalGlb([{name: 'Big', extras: {asset: {id: 'big'}}}]);
    const bigRes = await resolveAssetsInGlb(bigScene, urlResolver, {maxAssetBytes: 1024});
    assert.strictEqual(bigRes.diagnostics[0]?.code, 'ASSET_LIMIT_EXCEEDED');
  });

  await test('ThreeLiveSandbox and ThreeLiveElement integrate with three-live/assets cleanly and fail closed', async () => {
    const chairGlb = makeBoxGlb([0, 0, 0], [0.5, 0.9, 0.5], {name: 'ResolvedChair'});
    const sceneGlb = makeMinimalGlb([
      {name: 'ChairSlot', extras: {asset: {id: 'chair', fit: 'contain', anchor: 'bottom'}}},
    ]);
    const fakeRunner = {
      execute(_code: string, _mode: any, cb: any) {
        cb.onModelReady(parseGLB(sceneGlb));
        return Promise.resolve({terminate() {}});
      },
    };
    const sandbox = new ThreeLiveSandbox({
      runner: fakeRunner as any,
      transfer: 'glb',
      assetResolver: (id) => (id === 'chair' ? chairGlb : null),
    });
    const compiled = await sandbox.compile('// stub');
    assert.strictEqual(compiled.resolvedAssets?.length, 1);
    assert.strictEqual(compiled.assetDiagnostics?.length, 0);
    assert.ok(compiled.glbBuffer && compiled.glbBuffer.byteLength > 0);
    assert.ok(
      compiled.glbData.gltf.nodes.some((n: any) => n.name === 'ResolvedChair'),
    );

    // Clear registered splicer to verify fail-closed error when three-live/assets isn't loaded
    const reg = getSharedRegistry();
    const savedFn = reg.assetResolveGlb;
    try {
      delete reg.assetResolveGlb;
      await assert.rejects(() => sandbox.compile('// stub'), /three-live\/assets/);
      // Passing explicit resolveAssets still succeeds without global registration
      const explicit = await sandbox.compile('// stub', {resolveAssets: resolveAssetsInGlb});
      assert.strictEqual(explicit.resolvedAssets?.length, 1);
    } finally {
      reg.assetResolveGlb = savedFn;
    }

    // setAssetResolver / ThreeLiveElement fail closed & never expose HTML attribute
    assert.strictEqual(
      ThreeLiveElement.observedAttributes.some((a) => a.includes('asset')),
      false,
    );
    assert.throws(() => {
      (ThreeLiveElement as any).assetResolver = 'https://evil.example/';
    }, /SecurityError/);
    setAssetResolver((id) => (id === 'chair' ? chairGlb : null));
    assert.strictEqual(typeof getAssetResolver(), 'function');
    assert.strictEqual(ThreeLiveElement.assetResolver, getAssetResolver());

    // Exercise ThreeLiveElement.loadModelInto via lightweight prototype instance
    let loadedData: any = null;
    let loadedLimits: any = null;
    const events: any[] = [];
    const el: any = Object.create(ThreeLiveElement.prototype);
    el.viewer = {
      loadGLBData: async (d: any, l: any) => {
        loadedData = d;
        loadedLimits = l;
      },
      whenTexturesReady: async () => {},
      render: () => {},
    };
    el.dispatchEvent = (ev: any) => {
      events.push(ev);
      return true;
    };
    el.getAttribute = () => null;
    el.hasAttribute = () => false;
    el.setAttribute = () => {};
    el.removeAttribute = () => {};
    el.updateProgress = () => {};
    el.dismissPoster = () => {};
    el.showToast = () => {};
    el.emitError = () => {};
    el.applyPostLoadAttributes = () => {};
    el.pendingRestoreSnapshot = null;

    await el.loadModelInto(
      parseGLB(sceneGlb),
      {maxMeshes: 1, maxTextures: 0, maxVertices: 3, maxIndices: 3},
      new AbortController(),
    );
    assert.ok(loadedData.gltf.nodes.some((n: any) => n.name === 'ResolvedChair'));
    // Base scene had 1 mesh; spliced host asset added 1 mesh -> effective maxMeshes bumped to 2!
    assert.strictEqual(loadedLimits.maxMeshes, 2);
    assert.strictEqual(el.lastAssetResolution?.resolved.length, 1);
    assert.strictEqual(events.some((e) => e.type === 'assets-resolved'), true);

    // Over-budget base scene is STILL rejected before splicing trusted assets
    await assert.rejects(
      () =>
        el.loadModelInto(
          parseGLB(sceneGlb),
          {maxMeshes: 0, maxTextures: 0, maxVertices: 0, maxIndices: 0},
          new AbortController(),
        ),
      /sandbox limits/,
    );

    // Cleanup global registry state
    setAssetResolver(null);
    setAssetResolverLimits(null);
  });

  await test('empty-Group placeholder with anchor=bottom centers asset bottom on origin & streaming maxBytes aborts cleanly', async () => {
    const assetGlb = makeBoxGlb([2, 1, 4], [4, 3, 6], {name: 'OffCenterChair'});
    const emptyGroupScene: GLBData = {
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0]}],
        nodes: [{name: 'FloorMarker', extras: {asset: {id: 'chair', fit: 'none', anchor: 'bottom'}}}],
      },
      bin: new ArrayBuffer(0),
    };
    const res = await resolveAssetsInGlb(emptyGroupScene, () => assetGlb);
    assert.strictEqual(res.diagnostics.length, 0);
    const wrap = res.model.gltf.nodes[res.model.gltf.nodes[0].children[0]];
    // aCenter=(3, 1, 5) bottom -> translation = [-3, -1, -5]
    approx(wrap.translation[0], -3);
    approx(wrap.translation[1], -1);
    approx(wrap.translation[2], -5);
    assert.strictEqual(wrap.scale, undefined);

    // Streaming body exceeding maxBytes cancels reader and emits ASSET_LIMIT_EXCEEDED
    let cancelled = false;
    const streamResolver = createUrlAssetResolver('https://cdn.example.com/a/', {
      maxBytes: 1024,
      fetch: (async () => ({
        status: 200,
        ok: true,
        headers: {get: () => null},
        body: {
          getReader() {
            let sent = 0;
            return {
              async read() {
                if (sent++ < 4) return {done: false, value: new Uint8Array(400)};
                return {done: true, value: undefined};
              },
              async cancel() {
                cancelled = true;
              },
            };
          },
        },
      })) as unknown as typeof fetch,
    });
    const streamRes = await resolveAssetsInGlb(emptyGroupScene, streamResolver, {
      maxAssetBytes: 1024,
    });
    assert.strictEqual(cancelled, true);
    assert.strictEqual(streamRes.diagnostics[0]?.code, 'ASSET_LIMIT_EXCEEDED');
  });

  await test('createR3FAdapter forwards assetResolver & surfaces resolvedAssets/assetDiagnostics', async () => {
    const THREE = await import('three');
    const {createR3FAdapter} = await import('../src/r3f');
    const chairGlb = makeBoxGlb([0, 0, 0], [0.5, 0.9, 0.5], {name: 'R3FChair'});
    const sceneGlb = makeMinimalGlb([
      {name: 'ChairSlot', extras: {asset: {id: 'chair'}}},
      {name: 'MissingSlot', extras: {asset: {id: 'nope'}}},
    ]);
    const states: any[] = [];
    let stateIdx = 0;
    const refs: any[] = [];
    let refIdx = 0;
    const effects: Array<() => void> = [];
    const fakeReact: any = {
      useState(init: any) {
        const i = stateIdx++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (v: any) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }];
      },
      useRef(init: any) {
        const i = refIdx++;
        if (!(i in refs)) refs[i] = {current: init};
        return refs[i];
      },
      useEffect(fn: () => void) { effects.push(fn); },
      useCallback(fn: any) { return fn; },
      createElement: () => null,
    };
    const fakeRunner = {
      execute(_c: string, _m: any, cb: any) {
        cb.onModelReady(parseGLB(sceneGlb));
        return Promise.resolve({terminate() {}});
      },
    };
    const {useSandboxedScene} = createR3FAdapter({
      React: fakeReact,
      THREE,
      r3f: {useFrame() {}},
      resolveAssets: resolveAssetsInGlb,
    });
    useSandboxedScene('// stub', {
      runner: fakeRunner as any,
      assetResolver: (id) => (id === 'chair' ? chairGlb : null),
    });
    effects[0]();
    await new Promise((r) => setTimeout(r, 30));
    stateIdx = 0;
    refIdx = 0;
    effects.length = 0;
    const out = useSandboxedScene('// stub', {
      runner: fakeRunner as any,
      assetResolver: (id) => (id === 'chair' ? chairGlb : null),
    });
    assert.strictEqual(out.status, 'ready');
    assert.strictEqual(out.resolvedAssets.length, 1);
    assert.strictEqual(out.resolvedAssets[0].id, 'chair');
    assert.strictEqual(out.assetDiagnostics.length, 1);
    assert.strictEqual(out.assetDiagnostics[0].code, 'ASSET_MISSING');
    out.scene?.dispose();

    // Circular AbortSignal reason in assetResolverLimits must NOT throw during render
    const circAc = new AbortController();
    const circ: any = {};
    circ.self = circ;
    circAc.abort(circ);
    stateIdx = 0;
    refIdx = 0;
    effects.length = 0;
    assert.doesNotThrow(() =>
      useSandboxedScene('// stub', {
        runner: fakeRunner as any,
        assetResolverLimits: {maxAssetBytes: 4096, signal: circAc.signal},
      }),
    );
  });

  await test('adversarial hardening: baseColorFactor string, empty bin, meshopt fallback, Draco, cycles, OOB indices, 2nd-pass recursion, alphaMode, limits, and sandbox races', async () => {
    // 1. Non-array baseColorFactor must not throw TypeError; non-number array entries rejected
    const badSpec = parseAssetPlaceholder({
      id: 'chair',
      materialOverrides: {
        Fabric: {baseColorFactor: '#ff0000', color: [null, false, ''], roughness: 0.5},
      },
    });
    assert.ok(badSpec);
    assert.strictEqual(badSpec.materialOverrides?.['Fabric']?.baseColorFactor, undefined);
    assert.strictEqual(badSpec.materialOverrides?.['Fabric']?.color, undefined);
    assert.strictEqual(badSpec.materialOverrides?.['Fabric']?.roughness, 0.5);

    // 2. Empty-bin scene produces valid ArrayBuffer(0) passing isGLBData()
    const emptyBase: GLBData = {
      gltf: {asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0]}], nodes: [{name: 'Empty', extras: {asset: {id: 'missing'}}}]},
      bin: new ArrayBuffer(0),
      lights: [],
    };
    const emptyRes = await resolveAssetsInGlb(emptyBase, () => null, {skipPackGlb: true});
    assert.ok(emptyRes.model.bin instanceof ArrayBuffer);
    assert.strictEqual(emptyRes.model.bin.byteLength, 0);
    assert.strictEqual(isGLBData(emptyRes.model), true);

    // 3. Draco & Meshopt (with fallback buffer[1]) splice without legacy decoder check & preserve bv.byteOffset
    const meshoptGlb = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0', extras: {lights: ['evil-overwrite'], author: 'vendor'}},
        extensionsUsed: ['EXT_meshopt_compression', 'KHR_draco_mesh_compression', 'EXT_texture_avif'],
        extensionsRequired: ['EXT_meshopt_compression', 'KHR_draco_mesh_compression'],
        buffers: [
          {byteLength: 16},
          {byteLength: 128, extensions: {EXT_meshopt_compression: {fallback: true}}},
        ],
        bufferViews: [
          {
            buffer: 1,
            byteOffset: 0,
            byteLength: 64,
            extensions: {
              EXT_meshopt_compression: {buffer: 0, byteOffset: 4, byteLength: 12, byteStride: 4, count: 3, mode: 'ATTRIBUTES'},
            },
          },
        ],
        images: [{uri: 'data:image/avif;base64,AAAA'}],
        textures: [{extensions: {EXT_texture_avif: {source: 0}}}],
        accessors: [{bufferView: 0, componentType: 5126, type: 'VEC3', count: 3, min: [0, 0, 0], max: [1, 1, 1]}],
        meshes: [{primitives: [{attributes: {POSITION: 0}, extensions: {KHR_draco_mesh_compression: {bufferView: 0, attributes: {POSITION: 0}}}}]}],
        scene: 0,
        scenes: [{nodes: [0]}],
        nodes: [{name: 'Compressed', mesh: 0, extensions: {MSFT_lod: {ids: [0]}}, extras: {asset: {id: 'recursive'}}}],
      },
      bin: new ArrayBuffer(16),
      lights: [],
    });
    const baseWithExtras: GLBData = {
      gltf: {
        asset: {version: '2.0', extras: {lights: ['keep-base']}},
        buffers: [{byteLength: 8}],
        bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 8}],
        images: [{uri: 'data:image/png;base64,AA=='}],
        scene: 0,
        scenes: [{nodes: [0, 2]}],
        nodes: [
          {name: 'Slot', skin: 0, weights: [1], children: [1, 2], extras: {asset: {id: 'comp', fit: 'none', anchor: 'origin'}}},
          {name: 'DetachedLight', camera: 0, extensions: {KHR_lights_punctual: {light: 0}}, extras: {secret: 1}},
          {name: 'SharedRoot', extras: {keep: true}},
        ],
      },
      bin: new ArrayBuffer(8),
      lights: [],
    };
    const compRes = await resolveAssetsInGlb(baseWithExtras, (id) => (id === 'comp' ? meshoptGlb : null), {skipPackGlb: true});
    assert.strictEqual(compRes.resolved.length, 1, JSON.stringify(compRes.diagnostics));
    const cg = compRes.model.gltf;
    // Meshopt bv.byteOffset stayed 0 (not shifted by 8!), extension byteOffset shifted 4->12, fallback buffer remapped to 1
    assert.strictEqual(cg.bufferViews[1].buffer, 1);
    assert.strictEqual(cg.bufferViews[1].byteOffset, 0);
    assert.strictEqual(cg.bufferViews[1].extensions.EXT_meshopt_compression.byteOffset, 12);
    assert.strictEqual(cg.buffers.length, 2);
    assert.strictEqual(cg.textures[0].extensions.EXT_texture_avif.source, 1);
    // Base asset.extras.lights preserved while new key copied
    assert.deepStrictEqual(cg.asset.extras.lights, ['keep-base']);
    assert.strictEqual(cg.asset.extras.author, 'vendor');
    // Placeholder skin/weights stripped; detached descendant camera/light stripped; shared scene root preserved
    assert.strictEqual(cg.nodes[0].skin, undefined);
    assert.strictEqual(cg.nodes[0].weights, undefined);
    assert.strictEqual(cg.nodes[1].camera, undefined);
    assert.strictEqual(cg.nodes[1].extensions, undefined);
    assert.deepStrictEqual(cg.nodes[2].extras, {keep: true});
    // Embedded extras.asset stripped so 2nd-pass resolution finds 0 placeholders, MSFT_lod shifted
    assert.strictEqual(cg.nodes[3].extras, undefined);
    assert.deepStrictEqual(cg.nodes[3].extensions.MSFT_lod.ids, [3]);
    assert.strictEqual(findAssetPlaceholders(compRes.model).length, 0);

    // 4. Reject cyclic nodes, multi-parent nodes, OOB indices, image MIME on buffer, unmerged required root ext
    const makeBad = (gltf: Record<string, unknown>) =>
      packGLBDataToArrayBuffer({gltf: {asset: {version: '2.0'}, ...gltf}, bin: new ArrayBuffer(0), lights: []});
    const badAssets: Record<string, ArrayBuffer> = {
      cycle: makeBad({nodes: [{children: [1]}, {children: [0]}]}),
      multiparent: makeBad({nodes: [{children: [2]}, {children: [2]}, {}]}),
      oobskin: makeBad({nodes: [{skin: 0}]}),
      bufimg: makeBad({buffers: [{uri: 'data:image/png;base64,AA==', byteLength: 1}], nodes: [{}]}),
      reqroot: makeBad({extensionsRequired: ['KHR_interactivity'], extensions: {KHR_interactivity: {}}, nodes: [{}]}),
    };
    const badScene: GLBData = {
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0, 1, 2, 3, 4]}],
        nodes: Object.keys(badAssets).map((id) => ({name: id, extras: {asset: {id}}})),
      },
      bin: new ArrayBuffer(0),
      lights: [],
    };
    const badRes = await resolveAssetsInGlb(badScene, (id) => badAssets[id], {skipPackGlb: true});
    assert.strictEqual(badRes.resolved.length, 0);
    assert.strictEqual(badRes.diagnostics.length, 5);
    assert.ok(badRes.diagnostics.every((d) => d.code === 'ASSET_INVALID_GLB'));

    // 5. maxTotalBytes below 16 MiB is honored (incl. inline data-URI JSON size!) & maxAssetRefs: 0 disables resolution
    const dataUriGlb = makeBad({
      images: [{uri: 'data:image/png;base64,' + 'A'.repeat(2000)}],
      nodes: [{name: 'BigJson'}],
    });
    const limScene: GLBData = {
      gltf: {asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0]}], nodes: [{name: 'S', extras: {asset: {id: 'dj'}}}]},
      bin: new ArrayBuffer(0),
      lights: [],
    };
    const limRes = await resolveAssetsInGlb(limScene, () => dataUriGlb, {maxTotalBytes: 1500, skipPackGlb: true});
    assert.strictEqual(limRes.diagnostics[0]?.code, 'ASSET_LIMIT_EXCEEDED');
    const zeroRefRes = await resolveAssetsInGlb(limScene, () => makeBoxGlb([0, 0, 0], [1, 1, 1]), {maxAssetRefs: 0, skipPackGlb: true});
    assert.strictEqual(zeroRefRes.resolved.length, 0);
    assert.strictEqual(zeroRefRes.diagnostics[0]?.code, 'ASSET_LIMIT_EXCEEDED');

    // 6. alphaMode MASK->BLEND, textured BLEND preserved unless explicit opacity, multi-prim variant strip
    const varMatGlb = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        extensionsUsed: ['KHR_materials_variants'],
        extensions: {KHR_materials_variants: {variants: [{name: 'Alt'}, {name: 'Other'}]}},
        images: [{uri: 'data:image/png;base64,AA=='}],
        textures: [{source: 0}],
        materials: [
          {name: 'Leaf', alphaMode: 'MASK', alphaCutoff: 0.5, pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 1]}},
          {name: 'Glass', alphaMode: 'BLEND', pbrMetallicRoughness: {baseColorFactor: [1, 1, 1, 0.5], baseColorTexture: {index: 0}}},
        ],
        meshes: [{
          primitives: [
            {material: 0, extensions: {KHR_materials_variants: {mappings: [{variants: [0], material: 1}]}}},
            {material: 1, extensions: {KHR_materials_variants: {mappings: [{variants: [1], material: 0}]}}},
          ],
        }],
        nodes: [{name: 'Multi', mesh: 0}],
      },
      bin: new ArrayBuffer(0),
      lights: [],
    });
    const vmScene: GLBData = {
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0, 1]}],
        nodes: [
          {name: 'A', extras: {asset: {id: 'vm', fit: 'none', anchor: 'origin', variant: 'Alt', materialOverrides: {Glass: {baseColorFactor: [1, 0, 0, 1]}}}}},
          {name: 'B', extras: {asset: {id: 'vm', fit: 'none', anchor: 'origin', materialOverrides: {Leaf: {opacity: 0.4}, Glass: {opacity: 1}}}}},
        ],
      },
      bin: new ArrayBuffer(0),
      lights: [],
    };
    const vmRes = await resolveAssetsInGlb(vmScene, () => varMatGlb, {skipPackGlb: true});
    const meshA = vmRes.model.gltf.meshes[vmRes.model.gltf.nodes[vmRes.model.gltf.nodes[0].children[0]].mesh];
    // Both prims stripped of KHR_materials_variants when variant='Alt' baked (even prim 1 which had no Alt mapping)
    assert.strictEqual(meshA.primitives[0].extensions?.KHR_materials_variants, undefined);
    assert.strictEqual(meshA.primitives[1].extensions?.KHR_materials_variants, undefined);
    // Textured Glass tinted with baseColorFactor alpha=1 stays BLEND
    assert.strictEqual(vmRes.model.gltf.materials[meshA.primitives[1].material].alphaMode, 'BLEND');
    const meshB = vmRes.model.gltf.meshes[vmRes.model.gltf.nodes[vmRes.model.gltf.nodes[1].children[0]].mesh];
    // Leaf MASK -> BLEND (alphaCutoff cleared); Glass explicit opacity: 1 -> OPAQUE
    const leafB = vmRes.model.gltf.materials[meshB.primitives[0].material];
    const glassB = vmRes.model.gltf.materials[meshB.primitives[1].material];
    assert.strictEqual(leafB.alphaMode, 'BLEND');
    assert.strictEqual(leafB.alphaCutoff, undefined);
    assert.strictEqual(glassB.alphaMode, 'OPAQUE');

    // 7. setAssetResolver validates limits atomically; ThreeLiveSandbox ignores late onError & aborts on dispose()
    const prevR = getAssetResolver();
    assert.throws(() => setAssetResolver(() => null, 'bad' as any), /SecurityError/);
    assert.strictEqual(getAssetResolver(), prevR);
    let resolveAsset!: (v: ArrayBuffer) => void;
    let triggerLateErr!: (e: Error) => void;
    const raceSandbox = new ThreeLiveSandbox({
      runner: {
        execute(_c: string, _m: any, cb: any) {
          triggerLateErr = cb.onError;
          cb.onModelReady(parseGLB(makeMinimalGlb([{name: 'P', extras: {asset: {id: 'c'}}}])));
          return Promise.resolve({terminate() {}});
        },
      } as any,
      assetResolver: () => new Promise((r) => { resolveAsset = r; }),
    });
    const pending = raceSandbox.compile('// stub');
    await new Promise((r) => setTimeout(r, 5));
    triggerLateErr(new Error('late worker shutdown')); // must be ignored after onModelReady!
    resolveAsset(makeBoxGlb([0, 0, 0], [1, 1, 1]));
    const okRace = await pending;
    assert.strictEqual(okRace.resolvedAssets?.length, 1);

    // dispose() aborts in-flight resolution & propagates signal to resolver context
    let seenAborted = false;
    const dispSandbox = new ThreeLiveSandbox({
      runner: {
        execute(_c: string, _m: any, cb: any) {
          cb.onModelReady(parseGLB(makeMinimalGlb([{name: 'P', extras: {asset: {id: 'c'}}}])));
          return Promise.resolve({terminate() {}});
        },
      } as any,
      assetResolver: (_id, _spec, ctx) =>
        new Promise((_r, rej) => {
          ctx?.signal?.addEventListener('abort', () => {
            seenAborted = true;
            rej(new Error('aborted'));
          });
        }),
    });
    const dispP = dispSandbox.compile('// stub');
    await new Promise((r) => setTimeout(r, 5));
    dispSandbox.dispose();
    await assert.rejects(() => dispP, /aborted|disposed/);
    assert.strictEqual(seenAborted, true);

    // Invalid assetResolver fails closed with SecurityError
    await assert.rejects(
      () => raceSandbox.compile('// stub', {assetResolver: 'not-a-fn' as any}),
      /SecurityError/,
    );
  });

  await test('TS/Rust parity: EXT_mesh_gpu_instancing max attr count and dual-mode meshopt bufferView bounds/shift', async () => {
    // 1. Multi-attribute EXT_mesh_gpu_instancing: first attr count=1, second count=500 -> rejected under maxAssetTriangles=100
    const instGlb = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0]}],
        buffers: [{byteLength: 36}],
        bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 36}],
        accessors: [
          {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'},
          {componentType: 5126, count: 1, type: 'SCALAR'},
          {componentType: 5126, count: 500, type: 'VEC3'},
        ],
        meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
        nodes: [{
          name: 'Inst',
          mesh: 0,
          extensions: {EXT_mesh_gpu_instancing: {attributes: {_AAA: 1, TRANSLATION: 2}}},
        }],
      },
      bin: new ArrayBuffer(36),
      lights: [],
    });
    const instBase = parseGLB(makeMinimalGlb([{name: 'P', extras: {asset: {id: 'inst'}}}]));
    const instRes = await resolveAssetsInGlb(instBase, () => instGlb, {
      skipPackGlb: true,
      maxTriangles: 100,
    });
    assert.strictEqual(instRes.resolved.length, 0);
    assert.ok(instRes.diagnostics.some((d) => d.code === 'ASSET_TOO_COMPLEX' || d.code === 'ASSET_LIMIT_EXCEEDED'));

    // 2. Meshopt fallback bufferView exceeding fallback buffer byteLength is rejected
    const badMeshopt = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0]}],
        buffers: [
          {byteLength: 16},
          {byteLength: 32, extensions: {EXT_meshopt_compression: {fallback: true}}},
        ],
        bufferViews: [{
          buffer: 1,
          byteOffset: 0,
          byteLength: 64,
          extensions: {EXT_meshopt_compression: {buffer: 0, byteOffset: 0, byteLength: 8}},
        }],
        nodes: [{name: 'Bad'}],
      },
      bin: new ArrayBuffer(16),
      lights: [],
    });
    const badRes = await resolveAssetsInGlb(instBase, () => badMeshopt, {skipPackGlb: true});
    assert.strictEqual(badRes.resolved.length, 0);
    assert.ok(badRes.diagnostics.length > 0);

    // 3. Dual-mode meshopt on non-fallback buffer[0] shifts bv.byteOffset alongside extension.byteOffset
    const dualMeshopt = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0]}],
        buffers: [{byteLength: 24}],
        bufferViews: [{
          buffer: 0,
          byteOffset: 4,
          byteLength: 12,
          extensions: {EXT_meshopt_compression: {buffer: 0, byteOffset: 16, byteLength: 8}},
        }],
        nodes: [{name: 'Dual'}],
      },
      bin: new ArrayBuffer(24),
      lights: [],
    });
    const dualBase = parseGLB(makeMinimalGlb([{name: 'P', extras: {asset: {id: 'dual'}}}]));
    const dualRes = await resolveAssetsInGlb(dualBase, () => dualMeshopt, {skipPackGlb: true});
    assert.strictEqual(dualRes.resolved.length, 1);
    const bvs = (dualRes.model.gltf as any).bufferViews;
    const mergedBv = bvs[bvs.length - 1];
    assert.ok(mergedBv.byteOffset > 4, `expected shifted dual-mode bv.byteOffset > 4, got ${mergedBv.byteOffset}`);
    assert.strictEqual(
      mergedBv.extensions.EXT_meshopt_compression.byteOffset - mergedBv.byteOffset,
      12,
    );

    // 4. Hardening backport: corrupt base buffer[0].uri fails closed; non-zero base64 pad bits rejected
    const small = makeBoxGlb([0, 0, 0], [1, 1, 0]);
    const badBase: GLBData = {
      gltf: {
        asset: {version: '2.0'},
        nodes: [{name: 'P', extras: {asset: {id: 's'}}}],
        buffers: [{byteLength: 4, uri: 'data:application/octet-stream;base64,!!!BAD!!!'}],
      },
      bin: new ArrayBuffer(0),
      lights: [],
    };
    const badBaseRes = await resolveAssetsInGlb(badBase, () => small, {skipPackGlb: true});
    assert.strictEqual(badBaseRes.resolved.length, 0);
    assert.strictEqual(badBaseRes.diagnostics[0]?.code, 'ASSET_INVALID_GLB');
    assert.strictEqual(
      (badBaseRes.model.gltf as any).buffers[0].uri,
      'data:application/octet-stream;base64,!!!BAD!!!',
    );

    const badPadAsset = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        nodes: [{name: 'N'}],
        buffers: [{byteLength: 1, uri: 'data:application/octet-stream;base64,AB=='}],
      },
      bin: new ArrayBuffer(0),
      lights: [],
    });
    const badPadRes = await resolveAssetsInGlb(instBase, () => badPadAsset, {skipPackGlb: true});
    assert.strictEqual(badPadRes.resolved.length, 0);
    assert.strictEqual(badPadRes.diagnostics[0]?.code, 'ASSET_INVALID_GLB');

    // 5. Meshopt fallback on buffers[0] with byteLength > binLen is rejected
    const badBuf0Fb = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        buffers: [{byteLength: 1024, extensions: {EXT_meshopt_compression: {fallback: true}}}],
        bufferViews: [{
          buffer: 0,
          byteOffset: 0,
          byteLength: 1024,
          extensions: {EXT_meshopt_compression: {buffer: 0, byteOffset: 0, byteLength: 4}},
        }],
        nodes: [{name: 'B0'}],
      },
      bin: new ArrayBuffer(8),
      lights: [],
    });
    assert.strictEqual(
      (await resolveAssetsInGlb(instBase, () => badBuf0Fb, {skipPackGlb: true})).diagnostics[0]?.code,
      'ASSET_INVALID_GLB',
    );

    // 6. Reverse-indexed 140-node chain rejected by 2-pass roots-first DFS
    const deepNodes: Array<Record<string, unknown>> = [{name: 'n0'}];
    for (let i = 1; i < 140; i++) deepNodes.push({children: [i - 1]});
    const deepGlb = packGLBDataToArrayBuffer({
      gltf: {asset: {version: '2.0'}, nodes: deepNodes},
      bin: new ArrayBuffer(0),
      lights: [],
    });
    assert.strictEqual(
      (await resolveAssetsInGlb(instBase, () => deepGlb, {skipPackGlb: true})).diagnostics[0]?.code,
      'ASSET_INVALID_GLB',
    );

    // 7. Rejected cumulative-triangle asset does NOT leak BIN or extensionsRequired
    const twoBase = parseGLB(makeMinimalGlb([
      {name: 'A', extras: {asset: {id: 'a'}}},
      {name: 'B', extras: {asset: {id: 'b'}}},
    ]));
    const leakB = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        extensionsRequired: ['KHR_draco_mesh_compression'],
        buffers: [{byteLength: 512}],
        accessors: [{componentType: 5126, count: 3, type: 'VEC3'}],
        meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
        nodes: [{name: 'Leak', mesh: 0}],
      },
      bin: new ArrayBuffer(512),
      lights: [],
    });
    const leakRes = await resolveAssetsInGlb(twoBase, (id) => (id === 'a' ? small : leakB), {
      skipPackGlb: true,
      maxTotalTriangles: 1,
    });
    assert.strictEqual(leakRes.resolved.length, 1);
    assert.strictEqual(leakRes.diagnostics[0]?.code, 'ASSET_LIMIT_EXCEEDED');
    assert.strictEqual((leakRes.model.gltf as any).extensionsRequired, undefined);
    assert.ok(leakRes.model.bin.byteLength < 500, `unexpected leaked BIN size ${leakRes.model.bin.byteLength}`);

    // 8. Blank-only variants do not emit empty root table; >128-char variants dedupe & match
    const blankVarGlb = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        extensions: {KHR_materials_variants: {variants: [{name: '   '}]}},
        nodes: [{name: 'N'}],
      },
      bin: new ArrayBuffer(0),
      lights: [],
    });
    const blankVarRes = await resolveAssetsInGlb(instBase, () => blankVarGlb, {skipPackGlb: true});
    assert.strictEqual((blankVarRes.model.gltf as any).extensions, undefined);

    const longVar = 'V'.repeat(140);
    const longVarGlb = packGLBDataToArrayBuffer({
      gltf: {
        asset: {version: '2.0'},
        extensions: {KHR_materials_variants: {variants: [{name: ` ${longVar} `}]}},
        materials: [{name: 'M0'}],
        meshes: [{primitives: [{material: 0, extensions: {KHR_materials_variants: {mappings: [{variants: [0], material: 0}]}}}]}],
        nodes: [{name: 'N', mesh: 0}],
      },
      bin: new ArrayBuffer(0),
      lights: [],
    });
    const lvBase = parseGLB(makeMinimalGlb([
      {name: 'V1', extras: {asset: {id: 'v1', variant: longVar}}},
      {name: 'V2', extras: {asset: {id: 'v2', variant: longVar}}},
    ]));
    const lvRes = await resolveAssetsInGlb(lvBase, () => longVarGlb, {skipPackGlb: true});
    assert.strictEqual(lvRes.resolved.length, 2);
    assert.strictEqual(lvRes.diagnostics.length, 0);
    assert.strictEqual((lvRes.model.gltf as any).extensions.KHR_materials_variants.variants.length, 1);
  });

  console.log(`asset_resolver_test: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
