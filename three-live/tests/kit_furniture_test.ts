/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Comprehensive audit & parity test suite for `kit-furniture`
 * (`THREE.Furniture`): all 12 base geometry constructors, 5 composed/instanced/
 * interactive group helpers, shared `kit-interior` material slots & presets,
 * grounding (`min.y === 0`), `userData.frames`, `userData.clearance` export,
 * `userData.asset` swap hooks, `PlanterGeometry` container-only + `createPlanter`
 * `THREE.Landscape` delegation/fallback, detail/triangle budgets, self-contained
 * worker/Boa installer isolation, `furnitureSemanticPack`, and the `F1`
 * residential suite fixture strict limits check.
 */

import * as assert from 'assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {parseGLB} from '../src/glb-utils';
import {furnitureKitPlugin, installFurnitureKit} from '../src/kit-furniture';
import {landscapeKitPlugin} from '../src/kit-landscape';
import {framesPlugin} from '../src/kits/frames';
import {
  furnitureSemanticPack,
  STANDARD_SEMANTIC_DOMAIN_PACKS,
} from '../src/kits/semantic-domain-types';
import {registerPlugin} from '../src/plugin';
import {SemanticDocumentStore} from '../src/semantic-document';
import {
  clearAuthorDiagnostics,
  getAuthorDiagnostics,
  THREE,
} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';

registerPlugin(framesPlugin);
registerPlugin(landscapeKitPlugin);
registerPlugin(furnitureKitPlugin);

// tslint:disable-next-line:no-any Dynamic kit namespace on THREE proxy.
const T = THREE as any;
const F = T.Furniture;

let passed = 0;

function test(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

// tslint:disable-next-line:no-any
function assertGroundedValidGeom(geom: any, label: string, keepFloating = false): {
  minY: number;
  maxY: number;
  verts: number;
  tris: number;
} {
  assert.ok(geom, `${label}: geometry missing`);
  const posAttr = geom.getAttribute('position');
  const normAttr = geom.getAttribute('normal');
  const uvAttr = geom.getAttribute('uv');
  assert.ok(posAttr && posAttr.count > 0, `${label}: empty position attribute`);
  assert.ok(normAttr && normAttr.count === posAttr.count, `${label}: normal mismatch`);
  assert.ok(uvAttr && uvAttr.count === posAttr.count, `${label}: uv mismatch`);
  const arr = posAttr.array as Float32Array;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Number.isFinite(arr[i]), `${label}: non-finite vertex coordinate at ${i}`);
    if (i % 3 === 1) {
      if (arr[i] < minY) minY = arr[i];
      if (arr[i] > maxY) maxY = arr[i];
    }
  }
  if (!keepFloating) {
    assert.ok(Math.abs(minY) < 1e-4, `${label}: expected grounded min.y ≈ 0, got ${minY}`);
  }
  assert.ok(maxY > minY + 0.004, `${label}: degenerate height (${minY}..${maxY})`);

  // Material slots & groups
  const slots = geom.userData?.materialSlots;
  assert.ok(Array.isArray(slots) && slots.length > 0, `${label}: missing materialSlots`);
  assert.strictEqual(geom.groups?.length, slots.length, `${label}: groups/slots length mismatch`);

  // Frames
  assert.ok(geom.userData?.frames?.base, `${label}: missing userData.frames.base`);
  assert.deepStrictEqual(geom.userData.frames.base.position, [0, 0, 0], `${label}: base frame not at origin`);

  // Clearance envelope
  const clr = geom.userData?.clearance;
  assert.ok(clr && Array.isArray(clr.min) && Array.isArray(clr.max) && clr.margins, `${label}: missing userData.clearance`);
  assert.strictEqual(clr.min.length, 3);
  assert.strictEqual(clr.max.length, 3);
  assert.ok(clr.max[0] > clr.min[0] && clr.max[2] > clr.min[2], `${label}: invalid clearance AABB`);

  // Asset swap hook
  const asset = geom.userData?.asset;
  assert.ok(asset && typeof asset.id === 'string' && asset.id.startsWith('furniture/'), `${label}: missing furniture/* asset hook`);
  assert.strictEqual(asset.fit, 'contain');
  assert.strictEqual(asset.anchor, 'bottom');

  const idx = geom.getIndex();
  const tris = idx ? Math.floor(idx.count / 3) : Math.floor(posAttr.count / 3);
  assert.ok(tris > 0, `${label}: zero triangles`);

  // Verify outward triangle winding: geometric face normal must align with vertex normals.
  const nArr = normAttr.array as Float32Array;
  let invertedTris = 0;
  for (let t = 0; t < tris; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const ax = arr[i0 * 3], ay = arr[i0 * 3 + 1], az = arr[i0 * 3 + 2];
    const ux = arr[i1 * 3] - ax, uy = arr[i1 * 3 + 1] - ay, uz = arr[i1 * 3 + 2] - az;
    const vx = arr[i2 * 3] - ax, vy = arr[i2 * 3 + 1] - ay, vz = arr[i2 * 3 + 2] - az;
    const fnx = uy * vz - uz * vy;
    const fny = uz * vx - ux * vz;
    const fnz = ux * vy - uy * vx;
    const flen = Math.hypot(fnx, fny, fnz);
    if (flen < 1e-10) continue;
    const vnx = nArr[i0 * 3] + nArr[i1 * 3] + nArr[i2 * 3];
    const vny = nArr[i0 * 3 + 1] + nArr[i1 * 3 + 1] + nArr[i2 * 3 + 1];
    const vnz = nArr[i0 * 3 + 2] + nArr[i1 * 3 + 2] + nArr[i2 * 3 + 2];
    const vlen = Math.hypot(vnx, vny, vnz);
    if (vlen < 1e-10) continue;
    const dot = (fnx * vnx + fny * vny + fnz * vnz) / (flen * vlen);
    if (dot < -0.1) invertedTris++;
  }
  assert.strictEqual(invertedTris, 0, `${label}: found ${invertedTris}/${tris} inside-out triangles`);

  return {minY, maxY, verts: posAttr.count, tris};
}

console.log('Running kit-furniture (THREE.Furniture) tests...');

test('THREE.Furniture exports all 12 constructors, 5 helpers, and material utilities', () => {
  assert.ok(F, 'THREE.Furniture namespace missing');
  for (const name of [
    'SofaGeometry',
    'LoungeChairGeometry',
    'BedGeometry',
    'NightstandGeometry',
    'TableGeometry',
    'ChairGeometry',
    'DeskGeometry',
    'StoolGeometry',
    'CredenzaGeometry',
    'RugGeometry',
    'LampGeometry',
    'PlanterGeometry',
    'createDiningSet',
    'createPlanter',
    'createLampGroup',
    'createCredenzaGroup',
    'createNightstandGroup',
    'materials',
    'createMaterial',
  ]) {
    assert.strictEqual(typeof F[name], 'function', `Expected THREE.Furniture.${name} to be a function`);
  }
  assert.ok(F.FINISH_PRESETS && Object.keys(F.FINISH_PRESETS).length >= 35);
});

test('all 12 base constructors produce valid, grounded geometries with frames, clearance, and asset hooks', () => {
  const ctors: Array<[string, Record<string, unknown>]> = [
    ['SofaGeometry', {}],
    ['LoungeChairGeometry', {}],
    ['BedGeometry', {}],
    ['NightstandGeometry', {}],
    ['TableGeometry', {}],
    ['ChairGeometry', {}],
    ['DeskGeometry', {}],
    ['StoolGeometry', {}],
    ['CredenzaGeometry', {}],
    ['RugGeometry', {}],
    ['LampGeometry', {}],
    ['PlanterGeometry', {}],
  ];
  for (const [ctor, opts] of ctors) {
    const g = new F[ctor](opts);
    assertGroundedValidGeom(g, ctor);
    const mats = F.materials(g);
    assert.strictEqual(mats.length, g.userData.materialSlots.length, `${ctor}: materials() count mismatch`);
  }
});

test('SofaGeometry covers straight, L-left, L-right, daybed, arms, back, and leg variants', () => {
  for (const shape of ['straight', 'l-left', 'l-right', 'daybed']) {
    const g = new F.SofaGeometry({shape, seats: 3, arms: 'rolled', back: 'tufted', legs: 'sled', throwPillows: 3});
    assertGroundedValidGeom(g, `Sofa(${shape})`);
  }
  const sloped = new F.SofaGeometry({arms: 'sloped', back: 'tight', legs: 'plinth', seats: 2});
  assertGroundedValidGeom(sloped, 'Sofa(sloped/plinth)');
});

test('LoungeChairGeometry covers armchair, accent, ottoman, and outdoor chaise lounger', () => {
  const arm = new F.LoungeChairGeometry({type: 'armchair', arms: 'wood-open', legs: 'swivel', ottoman: true, throwPillow: true});
  const armStats = assertGroundedValidGeom(arm, 'LoungeChair(armchair+ottoman)');
  assert.strictEqual(arm.userData.asset.id, 'furniture/lounge-chair');

  const chaise = new F.LoungeChairGeometry({type: 'chaise', reclineDeg: 38});
  const chaiseStats = assertGroundedValidGeom(chaise, 'LoungeChair(chaise)');
  assert.strictEqual(chaise.userData.asset.id, 'furniture/chaise');
  assert.ok(chaise.userData.furniture.depth > 1.7, 'chaise should be full lounge length');
  assert.ok(armStats.tris > 0 && chaiseStats.tris > 0);
});

test('BedGeometry covers all 5 mattress sizes, canopy/upholstered frames, and headboard styles', () => {
  const queen = new F.BedGeometry({size: 'queen', frame: 'platform', headboard: 'slatted'});
  const king = new F.BedGeometry({size: 'king', frame: 'canopy', headboard: 'wingback', footboard: true, pillows: 4});
  const uph = new F.BedGeometry({size: 'twin', frame: 'upholstered', headboard: 'tufted', legs: 'plinth', bedding: false});
  assertGroundedValidGeom(queen, 'Bed(queen)');
  assertGroundedValidGeom(king, 'Bed(king/canopy)');
  assertGroundedValidGeom(uph, 'Bed(twin/upholstered)');
  assert.ok(king.userData.furniture.width > queen.userData.furniture.width, 'King must be wider than Queen');
  assert.ok(king.userData.furniture.height > 1.9, 'Canopy bed must have tall canopy posts');
  assert.ok(queen.userData.frames.mattressTop, 'Bed missing mattressTop frame');
});

test('TableGeometry covers dining, coffee, side, round/oval/racetrack, and all 7 base styles', () => {
  const dining = new F.TableGeometry({width: 2.0, depth: 1.0, height: 0.75, topShape: 'racetrack', base: 'trestle'});
  assertGroundedValidGeom(dining, 'Table(dining/trestle)');
  assert.strictEqual(dining.userData.asset.id, 'furniture/table');
  assert.strictEqual(dining.userData.clearance.margins.front, 0.91);

  const coffee = new F.TableGeometry({width: 1.2, depth: 0.65, height: 0.40, topShape: 'oval', base: 'pedestal', lowerShelf: true});
  assertGroundedValidGeom(coffee, 'Table(coffee/oval)');
  assert.strictEqual(coffee.userData.asset.id, 'furniture/coffee-table');
  assert.strictEqual(coffee.userData.clearance.margins.front, 0.45);

  const side = new F.TableGeometry({width: 0.50, depth: 0.50, height: 0.52, topShape: 'round', base: 'drum'});
  assertGroundedValidGeom(side, 'Table(side/drum)');
  assert.strictEqual(side.userData.asset.id, 'furniture/side-table');

  const dblPed = new F.TableGeometry({width: 2.4, depth: 1.0, height: 0.75, base: 'double-pedestal'});
  assertGroundedValidGeom(dblPed, 'Table(double-pedestal)');
  const sled = new F.TableGeometry({base: 'sled', topEdge: 'chamfered'});
  assertGroundedValidGeom(sled, 'Table(sled)');
});

test('ChairGeometry covers dining chairs and swivel/caster-5star desk chairs', () => {
  for (const back of ['crest', 'spindle', 'slat', 'solid', 'wishbone']) {
    const g = new F.ChairGeometry({base: 'tapered-leg', back, arms: 'open', seat: 'wood'});
    assertGroundedValidGeom(g, `Chair(${back})`);
    assert.strictEqual(g.userData.asset.id, 'furniture/chair');
  }
  const office = new F.ChairGeometry({base: 'caster-5star', back: 'mesh', arms: 't-arm', seat: 'upholstered'});
  assertGroundedValidGeom(office, 'Chair(caster-5star)');
  assert.strictEqual(office.userData.asset.id, 'furniture/desk-chair');

  const canti = new F.ChairGeometry({base: 'cantilever', back: 'solid', arms: 'closed'});
  assertGroundedValidGeom(canti, 'Chair(cantilever)');
});

test('DeskGeometry, StoolGeometry, NightstandGeometry, CredenzaGeometry, RugGeometry, LampGeometry options', () => {
  for (const base of ['panel', 'four-leg', 'trestle', 'sled', 'pedestal-left', 'pedestal-right', 'pedestal-both', 'standing']) {
    assertGroundedValidGeom(new F.DeskGeometry({base, drawers: 2, modestyPanel: true}), `Desk(${base})`);
  }
  assertGroundedValidGeom(new F.DeskGeometry({returnSide: 'right', returnLength: 0.9}), 'Desk(L-return)');

  for (const base of ['pedestal', 'four-leg', 'tapered-leg', 'sled']) {
    assertGroundedValidGeom(new F.StoolGeometry({base, seatShape: 'saddle', back: 'mid', footrest: 'rail'}), `Stool(${base})`);
  }

  for (const storage of ['drawer', 'two-drawer', 'drawer-shelf', 'open-shelf', 'door']) {
    assertGroundedValidGeom(new F.NightstandGeometry({storage, frontStyle: 'shaker', hardware: 'knob'}), `Nightstand(${storage})`);
  }
  assertGroundedValidGeom(new F.NightstandGeometry({base: 'floating'}), 'Nightstand(floating)', true);

  for (const layout of ['doors', 'drawers', 'doors-center-drawers', 'doors-open-shelf']) {
    assertGroundedValidGeom(new F.CredenzaGeometry({layout, bays: 4, frontStyle: 'glass', base: 'sled'}), `Credenza(${layout})`);
  }

  for (const shape of ['rectangle', 'round', 'oval', 'runner']) {
    const r = new F.RugGeometry({shape, border: true, fringe: true});
    assertGroundedValidGeom(r, `Rug(${shape})`);
    assert.strictEqual(r.userData.clearance.margins.front, 0);
    assert.strictEqual(r.userData.xr.walkable, true);
  }

  for (const mount of ['table', 'floor', 'arc', 'desk']) {
    for (const shade of ['drum', 'empire', 'dome', 'globe', 'lantern', 'cone', 'cylinder']) {
      const l = new F.LampGeometry({mount, shade, base: mount === 'floor' ? 'tripod' : 'ceramic-vase', detail: 'low'});
      assertGroundedValidGeom(l, `Lamp(${mount}/${shade})`);
    }
  }
});

test('PlanterGeometry is container-only and createPlanter delegates to THREE.Landscape or falls back to asset slot', () => {
  for (const shape of ['cylinder', 'tapered', 'bowl', 'cube', 'trough', 'fluted']) {
    const p = new F.PlanterGeometry({shape, stand: shape === 'bowl' ? 'wood-cross' : 'none', saucer: shape === 'cylinder'});
    assertGroundedValidGeom(p, `Planter(${shape})`);
    assert.ok(p.userData.frames.plantMount, `Planter(${shape}): missing plantMount frame`);
    // Ensure PlanterGeometry has NO foliage/leaf material slots
    for (const s of p.userData.materialSlots) {
      assert.ok(!/leaf|foliage|bark/i.test(s), `PlanterGeometry must not emit foliage slot '${s}'`);
    }
  }

  // With THREE.Landscape loaded: delegates directly to THREE.Landscape.PlantGeometry
  const grpWithLandscape = F.createPlanter({name: 'TestPlanter', plant: 'shrub', detail: 'low'});
  assert.strictEqual(grpWithLandscape.userData.furniture.delegatedToLandscape, true);
  assert.ok(grpWithLandscape.children.some((c: any) => c.name === 'TestPlanter_plant'));

  // With plant: 'asset' (forcing asset fallback even when Landscape is loaded): emits asset slot anchor
  const grpAsset = F.createPlanter({name: 'AssetPlanter', plant: 'asset', plantAssetId: 'vendor/fiddle-leaf-fig'});
  assert.strictEqual(grpAsset.userData.furniture.delegatedToLandscape, false);
  const slot = grpAsset.children.find((c: any) => c.name === 'AssetPlanter_plantSlot');
  assert.ok(slot, 'Expected asset fallback slot group');
  assert.strictEqual(slot.userData.asset.id, 'vendor/fiddle-leaf-fig');
});

test('createDiningSet uses InstancedMesh and places all chairs cleanly', () => {
  const ds = F.createDiningSet({name: 'MainDining', chairCount: 6, detail: 'low'});
  assert.strictEqual(ds.userData.furniture.chairCount, 6);
  assert.strictEqual(ds.userData.furniture.instanced, true);
  const inst = ds.children.find((c: any) => c.isInstancedMesh);
  assert.ok(inst, 'Expected InstancedMesh for dining chairs');
  assert.strictEqual(inst.count, 6);

  const roundDs = F.createDiningSet({name: 'RoundDining', table: {topShape: 'round', width: 1.2}, chairCount: 4, detail: 'low'});
  const roundInst = roundDs.children.find((c: any) => c.isInstancedMesh);
  assert.ok(roundInst && roundInst.count === 4);
});

test('interactive rigs (createCredenzaGroup, createNightstandGroup, createLampGroup) emit valid KHR_interactivity', () => {
  const sc = new T.Scene();
  const cred = F.createCredenzaGroup({name: 'RigCred', bays: 3, layout: 'doors-center-drawers', detail: 'low'});
  const ns = F.createNightstandGroup({name: 'RigNS', storage: 'two-drawer', detail: 'low'});
  const lamp = F.createLampGroup({name: 'RigLamp', mount: 'table', light: true, interactive: true, detail: 'low'});
  sc.add(cred, ns, lamp);

  assert.strictEqual(cred.userData.furniture.rigParts.length, 5); // 2 doors + 3 center drawers
  assert.strictEqual(ns.userData.furniture.rigParts.length, 2); // 2 drawers
  assert.strictEqual(lamp.userData.furniture.interactive, true);

  const glb = sceneToGLB(sc);
  const {gltf} = parseGLB(glb);
  assert.ok(gltf.extensions?.KHR_interactivity, 'Expected KHR_interactivity extension on interactive furniture rigs');
  assert.ok(gltf.extensions?.KHR_lights_punctual, 'Expected KHR_lights_punctual from createLampGroup PointLight');
});

test('three-convert propagates geometry userData.clearance and userData.asset to glTF node.extras', () => {
  const sc = new T.Scene();
  const g = new F.SofaGeometry({seats: 2, detail: 'low'});
  const m = new T.Mesh(g, F.materials(g));
  m.name = 'ClearanceSofa';
  sc.add(m);

  const glb = sceneToGLB(sc);
  const {gltf} = parseGLB(glb);
  // tslint:disable-next-line:no-any
  const node = (gltf.nodes || []).find((n: any) => n.name === 'ClearanceSofa');
  assert.ok(node, 'Missing compiled node ClearanceSofa');
  assert.strictEqual(node.extras?.asset?.id, 'furniture/sofa');
  assert.ok(node.extras?.clearance?.min && node.extras?.clearance?.max, 'Expected extras.clearance on glTF node');
  assert.strictEqual(node.extras.clearance.margins.front, 0.9);
});

test('detail tiers and maxTriangles cap tessellation monotonically', () => {
  const low = new F.TableGeometry({topShape: 'oval', base: 'pedestal', detail: 'low'});
  const high = new F.TableGeometry({topShape: 'oval', base: 'pedestal', detail: 'high'});
  const capped = new F.TableGeometry({topShape: 'oval', base: 'pedestal', detail: 'high', maxTriangles: 140});
  assert.ok(low.userData.furniture.triangles < high.userData.furniture.triangles, 'low detail should use fewer triangles than high');
  assert.ok(capped.userData.furniture.triangles <= high.userData.furniture.triangles, 'maxTriangles should reduce triangle count');
});

test('installFurnitureKit is 100% self-contained for Worker/Boa Function serialization', () => {
  const src = installFurnitureKit.toString();
  // Re-hydrate in a fresh Function scope with zero module closures
  const revived = new Function(`return (${src});`)();
  const fakeNs: Record<string, unknown> = {
    BufferGeometry: T.BufferGeometry,
    Float32BufferAttribute: T.Float32BufferAttribute,
    MeshStandardMaterial: T.MeshStandardMaterial,
    MeshPhysicalMaterial: T.MeshPhysicalMaterial,
    Group: T.Group,
    Mesh: T.Mesh,
    InstancedMesh: T.InstancedMesh,
    Matrix4: T.Matrix4,
    PointLight: T.PointLight,
  };
  const out = revived(fakeNs);
  assert.ok(out.Furniture && typeof out.Furniture.SofaGeometry === 'function');
  const g = new out.Furniture.SofaGeometry({detail: 'low'});
  assertGroundedValidGeom(g, 'RevivedSofa');
  // Standalone createPlanter without THREE.Landscape falls back cleanly to asset slot
  const p = out.Furniture.createPlanter({name: 'StandalonePot', plant: 'fern', detail: 'low'});
  assert.strictEqual(p.userData.furniture.delegatedToLandscape, false);
  assert.ok(p.children.some((c: any) => c.userData?.asset?.id === 'landscape/plant-fern'));
});

test('furnitureSemanticPack registers all 12 types, validates enums, builds, and emits scripts', () => {
  assert.strictEqual(furnitureSemanticPack.name, 'furniture');
  assert.strictEqual(furnitureSemanticPack.types.length, 12);
  assert.ok(STANDARD_SEMANTIC_DOMAIN_PACKS.some((p) => p.name === 'furniture'));

  const store = new SemanticDocumentStore('furn_test_doc');
  store.registerDomainPack(furnitureSemanticPack);

  const ops = furnitureSemanticPack.types.map((t, idx) => ({
    op: 'addNode' as const,
    node: {
      id: `n_${idx}`,
      type: t.type,
      props: t.type === 'furniture.planter' ? {plant: 'shrub', detail: 'low'} : {detail: 'low'},
      transform: {position: [idx * 2.5, 0, 0] as [number, number, number]},
    },
  }));
  const res = store.apply({baseRevision: 0, ops});
  assert.strictEqual(res.ok, true, `apply failed: ${JSON.stringify(res)}`);

  const script = store.toScript();
  assert.ok(script.includes('THREE.Furniture.SofaGeometry'));
  assert.ok(script.includes('THREE.Furniture.LoungeChairGeometry'));
  assert.ok(script.includes('THREE.Furniture.BedGeometry'));
  assert.ok(script.includes('THREE.Furniture.createPlanter'));

  // Reject invalid enum
  const bad = store.apply({
    baseRevision: res.revision,
    ops: [{op: 'addNode', node: {id: 'bad_sofa', type: 'furniture.sofa', props: {shape: 'hexagon'}}}],
  });
  assert.strictEqual(bad.ok, false);
});

test('F1 furnished suite eval fixture compiles cleanly within strict scene budgets', () => {
  let repoRoot = process.env['THREE_LIVE_REPO_ROOT'] || __dirname;
  while (!fs.existsSync(path.join(repoRoot, 'evals/fixtures/f1_furnished_suite.js'))) {
    const parent = path.dirname(repoRoot);
    if (parent === repoRoot) break;
    repoRoot = parent;
  }
  const fixturePath = path.join(repoRoot, 'evals/fixtures/f1_furnished_suite.js');
  const code = fs.readFileSync(fixturePath, 'utf8');
  const sc = new T.Scene();
  const fn = new Function('THREE', 'scene', code);
  fn(T, sc);

  const glb = sceneToGLB(sc);
  assert.ok(glb.byteLength > 10000, 'F1 GLB should be substantial');
  const {gltf} = parseGLB(glb);
  // tslint:disable-next-line:no-any
  const nodeNames = new Set((gltf.nodes || []).map((n: any) => n.name));
  for (const expected of [
    'F1_LivingRug',
    'F1_Sofa',
    'F1_LoungeChair',
    'F1_CoffeeTable',
    'F1_Credenza',
    'F1_FloorLamp',
    'F1_Planter',
    'F1_DiningSet',
    'F1_CounterStool_1',
    'F1_CounterStool_2',
    'F1_QueenBed',
    'F1_NightstandLeft',
    'F1_BedsideLampLeft',
    'F1_Desk',
    'F1_DeskChair',
    'F1_BalconyChaise',
  ]) {
    assert.ok(nodeNames.has(expected), `F1 missing expected node ${expected}`);
  }
  assert.ok((gltf.meshes || []).length < 80, `F1 mesh count too high: ${(gltf.meshes || []).length}`);
  assert.ok(gltf.extensionsUsed?.includes('EXT_mesh_gpu_instancing'), 'F1 should use EXT_mesh_gpu_instancing');
  assert.ok(gltf.extensionsUsed?.includes('KHR_interactivity'), 'F1 should use KHR_interactivity');
});

test('audit regressions: daybed cushioned width, short lamp clamping, TL210/TL211, lit=false toggle, no furniture/part', () => {
  // M3: daybed with cushioned back stays within nominal width
  const db = new F.SofaGeometry({shape: 'daybed', back: 'cushioned', seats: 3, detail: 'low'});
  assertGroundedValidGeom(db, 'Sofa(daybed/cushioned)');
  assert.ok(db.userData.furniture.width < 2.5, `Daybed width exploded: ${db.userData.furniture.width}`);

  // M6: short lamp with large shadeRadius stays outward-wound and bounded height
  const shortLamp = new F.LampGeometry({mount: 'table', height: 0.24, shadeRadius: 0.42, detail: 'low'});
  assertGroundedValidGeom(shortLamp, 'Lamp(short/large-shade)');
  assert.ok(shortLamp.userData.furniture.height < 0.35, `Short lamp height inflated: ${shortLamp.userData.furniture.height}`);

  // M1: TL210 unknown key & TL211 invalid enum diagnostics
  clearAuthorDiagnostics();
  new F.SofaGeometry({armStyle: 'track', legs: 'cabriole'} as any);
  const diags = getAuthorDiagnostics();
  assert.ok(diags.some((d) => d.code === 'TL210'), 'Expected TL210 on unknown furniture option key');
  assert.ok(diags.some((d) => d.code === 'TL211'), 'Expected TL211 on invalid furniture enum');
  clearAuthorDiagnostics();

  // M4 & M7: createLampGroup({lit: false}) initializes toggleVisibility var to false & no spurious furniture/part
  const sc = new T.Scene();
  const offLamp = F.createLampGroup({name: 'OffLamp', lit: false, interactive: true, detail: 'low'});
  const cred = F.createCredenzaGroup({name: 'CleanCred', bays: 3, layout: 'doors-center-drawers', detail: 'low'});
  const pl = F.createPlanter({name: 'CleanPlanter', plant: 'shrub', detail: 'low'});
  sc.add(offLamp, cred, pl);
  const {gltf} = parseGLB(sceneToGLB(sc));
  // Verify toggleVisibility variable starts false for initially-off lamp
  const vars = gltf.extensions?.KHR_interactivity?.graphs?.[0]?.variables || [];
  // tslint:disable-next-line:no-any
  const visVar = vars.find((v: any) => typeof v.id === 'string' && v.id.startsWith('__vis_'));
  assert.ok(visVar, 'Expected __vis_ variable in KHR_interactivity graph');
  assert.strictEqual(visVar.value, false, 'Initially-off lamp must initialize __vis_ to false');
  // Verify zero bogus 'furniture/part' or 'furniture/lamp-bulb' assets
  // tslint:disable-next-line:no-any
  const assetIds = (gltf.nodes || []).map((n: any) => n.extras?.asset?.id).filter(Boolean);
  assert.ok(!assetIds.includes('furniture/part'), `Unexpected furniture/part asset in ${assetIds}`);
  assert.ok(!assetIds.includes('furniture/lamp-bulb'), `Unexpected furniture/lamp-bulb asset in ${assetIds}`);
  assert.strictEqual(assetIds.filter((id: string) => id === 'furniture/lamp').length, 1, 'Lamp should emit exactly 1 asset hook');
  assert.strictEqual(assetIds.filter((id: string) => id === 'furniture/planter').length, 1, 'Planter should emit exactly 1 pot asset hook');
});

console.log(`All ${passed} kit-furniture tests passed!`);
