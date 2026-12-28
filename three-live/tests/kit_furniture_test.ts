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

  // Full under-table tuck (tuck=1.0) insets armless chair center under tabletop (~4cm backrest clearance)
  const tucked = F.createDiningSet({
    name: 'TuckedDining',
    table: {width: 1.8, depth: 0.95, height: 0.75},
    chair: {arms: 'none', depth: 0.52},
    chairCount: 4,
    tuck: 1.0,
    detail: 'low',
  });
  const untucked = F.createDiningSet({
    name: 'UntuckedDining',
    table: {width: 1.8, depth: 0.95, height: 0.75},
    chair: {arms: 'none', depth: 0.52},
    chairCount: 4,
    tuck: 0.0,
    detail: 'low',
  });
  const tuckedInst = tucked.children.find((c: any) => c.isInstancedMesh);
  const untuckedInst = untucked.children.find((c: any) => c.isInstancedMesh);
  const tuckedZ = Math.abs(tuckedInst.instanceMatrix.array[14]);
  const untuckedZ = Math.abs(untuckedInst.instanceMatrix.array[14]);
  assert.ok(
    tuckedZ < 0.95 * 0.5 - 0.10,
    `tuck=1.0 armless chair center must tuck well under tabletop edge (|z|=${tuckedZ.toFixed(3)} vs edge 0.475)`,
  );
  assert.ok(
    untuckedZ > 0.95 * 0.5 + 0.52 * 0.5 + 0.20,
    `tuck=0.0 chair stays pulled out cleanly (|z|=${untuckedZ.toFixed(3)})`,
  );

  // Armed chairs at tuck=1.0 must stop outside the tabletop/apron instead of clipping arms into apron
  const armedTucked = F.createDiningSet({
    name: 'ArmedTuckedDining',
    table: {width: 1.8, depth: 0.95, height: 0.75, apron: true},
    chair: {arms: 'open', depth: 0.52},
    chairCount: 4,
    tuck: 1.0,
    detail: 'low',
  });
  const armedInst = armedTucked.children.find((c: any) => c.isInstancedMesh);
  const armedZ = Math.abs(armedInst.instanceMatrix.array[14]);
  assert.ok(
    armedZ > tuckedZ + 0.20,
    `Armed chair at tuck=1.0 must clear table apron (armed |z|=${armedZ.toFixed(3)} > armless ${tuckedZ.toFixed(3)})`,
  );

  // Round pedestal table at tuck=1.0 clears solid pedestal footR (0.33m) and adjacent chairs cleanly
  const roundTucked = F.createDiningSet({
    name: 'RoundTucked',
    table: {topShape: 'round', width: 1.1, base: 'pedestal'},
    chair: {arms: 'none', width: 0.48, depth: 0.52},
    chairCount: 4,
    tuck: 1.0,
    detail: 'low',
  });
  const rtInst = roundTucked.children.find((c: any) => c.isInstancedMesh);
  const rtR = Math.hypot(rtInst.instanceMatrix.array[12], rtInst.instanceMatrix.array[14]);
  assert.ok(
    rtR - 0.52 * 0.5 >= 0.33,
    `Round pedestal table tuck=1.0 front legs must clear footR=0.33m (front r=${(rtR - 0.26).toFixed(3)})`,
  );

  // Audit regressions: edge-crossing scan catches single-segment solid/mesh/tall-crest backrests
  // and armed chairs on low tables without piercing the tabletop.
  for (const [label, tOpts, cOpts] of [
    ['solid-back', {width: 1.8, depth: 0.95, height: 0.75}, {back: 'solid', height: 0.82, depth: 0.52}],
    ['mesh-back', {width: 1.8, depth: 0.95, height: 0.75}, {back: 'mesh', height: 0.90, depth: 0.52}],
    ['tall-crest', {width: 1.8, depth: 0.95, height: 0.75}, {back: 'crest', height: 0.96, depth: 0.52}],
    ['low-table-arms', {width: 1.6, depth: 0.90, height: 0.58, apron: true}, {arms: 'open', depth: 0.52}],
  ] as const) {
    const s = F.createDiningSet({name: `Edge_${label}`, table: tOpts, chair: cOpts, chairCount: 4, tuck: 1.0, detail: 'low'});
    const ci = s.children.find((c: any) => c.isInstancedMesh);
    const cz = Math.abs(ci.instanceMatrix.array[14]);
    const edgeZ = (tOpts.depth as number) * 0.5;
    if (label === 'low-table-arms') {
      assert.ok(cz > edgeZ + 0.10, `${label}: armrests must not pierce low tabletop (|z|=${cz.toFixed(3)})`);
    } else {
      assert.ok(
        cz < edgeZ - 0.10 && cz > edgeZ - 0.24,
        `${label}: backrest must tuck cleanly ~4cm clear of edge (|z|=${cz.toFixed(3)}, edge=${edgeZ})`,
      );
    }
  }

  // 6-chair & 8-chair rectangular dining sets at tuck=1.0 must have zero corner chair overlap
  for (const [tw, count] of [[1.8, 6], [2.2, 8]] as const) {
    const s = F.createDiningSet({
      name: `NoOverlap_${count}`,
      table: {width: tw, depth: 0.95, height: 0.75},
      chair: {arms: 'none', width: 0.48, depth: 0.52},
      chairCount: count,
      tuck: 1.0,
      detail: 'low',
    });
    const ci = s.children.find((c: any) => c.isInstancedMesh);
    const boxes: Array<[number, number, number, number]> = [];
    for (let i = 0; i < ci.count; i++) {
      const m = ci.instanceMatrix.array;
      const px = m[i * 16 + 12];
      const pz = m[i * 16 + 14];
      const isEnd = Math.abs(m[i * 16]) < 0.5; // rotated ±90 deg
      const hx = (isEnd ? 0.52 : 0.48) * 0.5;
      const hz = (isEnd ? 0.48 : 0.52) * 0.5;
      boxes.push([px - hx, px + hx, pz - hz, pz + hz]);
    }
    for (let a = 0; a < boxes.length; a++) {
      for (let b = a + 1; b < boxes.length; b++) {
        const ox = Math.min(boxes[a][1], boxes[b][1]) - Math.max(boxes[a][0], boxes[b][0]);
        const oz = Math.min(boxes[a][3], boxes[b][3]) - Math.max(boxes[a][2], boxes[b][2]);
        assert.ok(
          ox <= 0.005 || oz <= 0.005,
          `${count}-chair rect tuck=1.0 chairs ${a}&${b} overlap by (${ox.toFixed(3)}, ${oz.toFixed(3)})`,
        );
      }
    }
  }

  // Elongated oval dining set at tuck=1.0 tucks under tabletop without adjacent chair collision
  const ovalSet = F.createDiningSet({
    name: 'OvalTucked',
    table: {topShape: 'oval', width: 2.0, depth: 0.95, height: 0.75, base: 'four-leg'},
    chair: {arms: 'none', width: 0.48, depth: 0.52},
    chairCount: 6,
    tuck: 1.0,
    detail: 'low',
  });
  const ovalInst = ovalSet.children.find((c: any) => c.isInstancedMesh);
  const ovalMinYAxisR = Math.min(
    ...[0, 1, 2, 3, 4, 5].map((i) =>
      Math.hypot(ovalInst.instanceMatrix.array[i * 16 + 12], ovalInst.instanceMatrix.array[i * 16 + 14]),
    ),
  );
  assert.ok(
    ovalMinYAxisR < 0.95 * 0.5 + 0.10,
    `Elongated oval tuck=1.0 must tuck cleanly instead of over-constraining by min(tw,td) (minR=${ovalMinYAxisR.toFixed(3)})`,
  );

  // Table with lowerShelf keeps tucked chair front legs cleanly outside shelf
  const shelfSet = F.createDiningSet({
    name: 'ShelfDining',
    table: {width: 1.8, depth: 0.95, height: 0.75, lowerShelf: true},
    chair: {arms: 'none', width: 0.48, depth: 0.52},
    chairCount: 4,
    tuck: 1.0,
    detail: 'low',
  });
  const shelfInst = shelfSet.children.find((c: any) => c.isInstancedMesh);
  const shelfZ = Math.abs(shelfInst.instanceMatrix.array[14]);
  assert.ok(
    shelfZ - 0.52 * 0.5 >= 0.95 * 0.38,
    `lowerShelf dining table must keep chair front legs outside shelf (frontZ=${(shelfZ - 0.26).toFixed(3)})`,
  );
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

test('Phase 1b: base frames use normal [0,-1,0] & up key (never tangent), Frames.attach mounts upright, createPlanter forwards bark/foliage', () => {
  // 1. All 12 constructors expose base.normal = [0, -1, 0] and use `up`, never `tangent`
  const geoms = [
    new F.SofaGeometry({detail: 'low'}),
    new F.LoungeChairGeometry({detail: 'low'}),
    new F.BedGeometry({detail: 'low'}),
    new F.NightstandGeometry({detail: 'low'}),
    new F.TableGeometry({detail: 'low'}),
    new F.ChairGeometry({detail: 'low'}),
    new F.DeskGeometry({detail: 'low'}),
    new F.StoolGeometry({detail: 'low'}),
    new F.CredenzaGeometry({detail: 'low'}),
    new F.RugGeometry({detail: 'low'}),
    new F.LampGeometry({detail: 'low'}),
    new F.PlanterGeometry({detail: 'low'}),
  ];
  for (const g of geoms) {
    const frames = g.userData?.frames || {};
    assert.deepStrictEqual(
      frames.base?.normal,
      [0, -1, 0],
      `Expected base.normal [0,-1,0] on ${g.userData?.asset?.id || 'furniture'}`,
    );
    for (const [fname, f] of Object.entries(frames)) {
      // tslint:disable-next-line:no-any
      const frame = f as any;
      assert.strictEqual(frame.tangent, undefined, `Frame "${fname}" must use 'up', not 'tangent'`);
      assert.ok(Array.isArray(frame.up) && frame.up.length === 3, `Frame "${fname}" missing 'up' vector`);
    }
  }

  // 2. Frames.attach(lamp, 'base', nightstand, 'top') keeps lamp upright (identity rotation)
  const nsGeo = new F.NightstandGeometry({height: 0.58, detail: 'low'});
  const nsMesh = new T.Mesh(nsGeo, F.materials(nsGeo));
  nsMesh.position.set(2, 0, -1);
  const lampGroup = F.createLampGroup({mount: 'table', height: 0.5, detail: 'low'});
  T.Frames.attach(lampGroup, 'base', nsMesh, 'top');
  assert.strictEqual(lampGroup.parent, nsMesh, 'Default Frames.attach should reparent lamp onto nightstand');
  assert.ok(Math.abs(lampGroup.position.x) < 1e-4, `Lamp local X mismatch: ${lampGroup.position.x}`);
  assert.ok(Math.abs(lampGroup.position.y - 0.58) < 1e-3, `Lamp local Y mismatch: ${lampGroup.position.y}`);
  assert.ok(Math.abs(lampGroup.position.z) < 1e-4, `Lamp local Z mismatch: ${lampGroup.position.z}`);
  // Check local +Y maps to world +Y (not flipped upside down!)
  const upVec = new T.Vector3(0, 1, 0).applyQuaternion(lampGroup.quaternion);
  assert.ok(upVec.y > 0.999, `Lamp flipped upside down! upVec.y = ${upVec.y}`);

  // Also test reparent: false preserves world coordinates + upright orientation
  const lampWorld = F.createLampGroup({mount: 'table', height: 0.5, detail: 'low'});
  T.Frames.attach(lampWorld, 'base', nsMesh, 'top', {reparent: false});
  assert.ok(Math.abs(lampWorld.position.x - 2) < 1e-4, `World lamp X mismatch: ${lampWorld.position.x}`);
  assert.ok(Math.abs(lampWorld.position.y - 0.58) < 1e-3, `World lamp Y mismatch: ${lampWorld.position.y}`);
  assert.ok(Math.abs(lampWorld.position.z - -1) < 1e-4, `World lamp Z mismatch: ${lampWorld.position.z}`);
  const upVecWorld = new T.Vector3(0, 1, 0).applyQuaternion(lampWorld.quaternion);
  assert.ok(upVecWorld.y > 0.999, `World-attached lamp flipped upside down! upVecWorld.y = ${upVecWorld.y}`);

  // 3. Frames.attach(plant, 'base', planter, 'plantMount') keeps plant upright
  const planterGeo = new F.PlanterGeometry({height: 0.45, detail: 'low'});
  const planterMesh = new T.Mesh(planterGeo, F.materials(planterGeo));
  const plantGeo = new T.Landscape.PlantGeometry({kind: 'shrub', detail: 'low'});
  const plantMesh = new T.Mesh(plantGeo, T.Landscape.materials(plantGeo));
  T.Frames.attach(plantMesh, 'base', planterMesh, 'plantMount');
  const plantUp = new T.Vector3(0, 1, 0).applyQuaternion(plantMesh.quaternion);
  assert.ok(plantUp.y > 0.999, `Plant attached to planter flipped! plantUp.y = ${plantUp.y}`);

  // 4. Horizontal wall attachment keeps sofa upright (world +Y preserved)
  const sofaGeo = new F.SofaGeometry({detail: 'low'});
  const sofaMesh = new T.Mesh(sofaGeo, F.materials(sofaGeo));
  const wallProxy = new T.Object3D();
  wallProxy.userData.frames = {
    face: {position: [0, 0, -3], normal: [0, 0, 1], up: [0, 1, 0]},
  };
  T.Frames.attach(sofaMesh, 'back', wallProxy, 'face');
  const sofaUp = new T.Vector3(0, 1, 0).applyQuaternion(sofaMesh.quaternion);
  assert.ok(sofaUp.y > 0.999, `Wall-attached sofa rolled sideways! sofaUp.y = ${sofaUp.y}`);

  // 5. createPlanter forwards caller bark/foliage and stem/leaves materials to plant & tree
  const customBark = new T.MeshStandardMaterial({color: 0x5c4033, roughness: 0.9});
  const customFoliage = new T.MeshStandardMaterial({color: 0x2f5e32, roughness: 0.75});
  const customCeramic = new T.MeshStandardMaterial({color: 0xeae5dc, roughness: 0.45});
  const shrubPlanter = F.createPlanter(
    {name: 'CustomShrubPlanter', plant: {kind: 'shrub', detail: 'low'}, detail: 'low'},
    {ceramic: customCeramic, bark: customBark, foliage: customFoliage},
  );
  // tslint:disable-next-line:no-any
  const shrubChild = shrubPlanter.children.find((c: any) => c.name === 'CustomShrubPlanter_plant');
  assert.ok(shrubChild, 'Expected shrub plant mesh inside planter');
  assert.ok(Array.isArray(shrubChild.material), 'Shrub mesh should receive [foliage, bark] material array');
  assert.strictEqual(shrubChild.material[0], customFoliage, 'Shrub slot 0 (foliage) must use caller foliage material');
  assert.strictEqual(shrubChild.material[1], customBark, 'Shrub slot 1 (bark) must use caller bark material');

  const treePlanter = F.createPlanter(
    {name: 'CustomTreePlanter', plant: {habit: 'multi-stem', height: 1.6, spread: 0.9, detail: 'low'}, detail: 'low'},
    {stem: customBark, leaves: customFoliage},
  );
  // tslint:disable-next-line:no-any
  const treeChild = treePlanter.children.find((c: any) => c.name === 'CustomTreePlanter_plant');
  assert.ok(treeChild && Array.isArray(treeChild.material), 'Expected multi-stem tree mesh with [bark, foliage] materials inside planter');
  assert.strictEqual(treeChild.material[0], customBark, 'Tree planter slot 0 (bark) must use caller stem/bark material');
  assert.strictEqual(treeChild.material[1], customFoliage, 'Tree planter slot 1 (foliage) must use caller leaves/foliage material');

  // 6. Audit regression: hex numbers (including 0x000000) & plain {color, roughness} objects resolve exact colors + DoubleSide foliage
  const hexPlanter = F.createPlanter(
    {name: 'HexPlanter', plant: {kind: 'shrub', detail: 'low'}, detail: 'low'},
    {ceramic: 0xeae5dc, bark: 0x5a4230, foliage: 0x2f5e32},
  );
  // tslint:disable-next-line:no-any
  const hexPot = hexPlanter.children.find((c: any) => c.name === 'HexPlanter_pot');
  // tslint:disable-next-line:no-any
  const hexPlant = hexPlanter.children.find((c: any) => c.name === 'HexPlanter_plant');
  assert.strictEqual(hexPot.material[0].color.getHex(), 0xeae5dc, 'Hex ceramic color must not fall back to default beige');
  assert.strictEqual(hexPlant.material[0].color.getHex(), 0x2f5e32, 'Hex foliage color must be preserved');
  assert.strictEqual(hexPlant.material[0].side, T.DoubleSide, 'Hex foliage material must preserve DoubleSide');
  assert.strictEqual(hexPlant.material[1].color.getHex(), 0x5a4230, 'Hex bark color must be preserved');

  const objPlanter = F.createPlanter(
    {name: 'ObjPlanter', plant: {kind: 'shrub', detail: 'low'}, detail: 'low'},
    {bark: 0x000000, foliage: {color: 0x3b6e3c, roughness: 0.78}},
  );
  // tslint:disable-next-line:no-any
  const objPlant = objPlanter.children.find((c: any) => c.name === 'ObjPlanter_plant');
  assert.strictEqual(objPlant.material[0].color.getHex(), 0x3b6e3c, 'Plain options object foliage color must be preserved');
  assert.strictEqual(objPlant.material[0].side, T.DoubleSide, 'Plain options object foliage must default to DoubleSide');
  assert.strictEqual(objPlant.material[1].color.getHex(), 0x000000, 'Black 0x000000 bark color must not be dropped as falsy');
});

test('LampGeometry shades and PlanterGeometry vessels are watertight double-walled shells under FrontSide', () => {
  const countOpenEdges = (geo: THREE.BufferGeometry): {open: number; vol: number} => {
    const pos = geo.getAttribute('position')!.array as Float32Array;
    const idx = geo.getIndex()?.array;
    const nVert = pos.length / 3;
    const nTri = (idx ? idx.length : nVert) / 3;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nVert; i++) {
      for (let k = 0; k < 3; k++) {
        const v = pos[i * 3 + k];
        if (v < lo[k]) lo[k] = v;
        if (v > hi[k]) hi[k] = v;
      }
    }
    const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2], 1e-6);
    const q = 1e5 / span;
    const vk = new Array<string>(nVert);
    for (let i = 0; i < nVert; i++) {
      vk[i] = `${Math.round((pos[i * 3] - lo[0]) * q)},${Math.round((pos[i * 3 + 1] - lo[1]) * q)},${Math.round((pos[i * 3 + 2] - lo[2]) * q)}`;
    }
    const dir = new Map<string, number>();
    let vol6 = 0;
    for (let t = 0; t < nTri; t++) {
      const a = idx ? idx[t * 3] : t * 3;
      const b = idx ? idx[t * 3 + 1] : t * 3 + 1;
      const c = idx ? idx[t * 3 + 2] : t * 3 + 2;
      const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
      const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
      const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
      vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      const ka = vk[a], kb = vk[b], kc = vk[c];
      if (ka === kb || kb === kc || kc === ka) continue;
      for (const [u, v] of [[ka, kb], [kb, kc], [kc, ka]]) {
        const k = `${u}>${v}`;
        dir.set(k, (dir.get(k) || 0) + 1);
      }
    }
    let open = 0;
    for (const [k, cnt] of dir) {
      const [u, v] = k.split('>');
      const rev = dir.get(`${v}>${u}`) || 0;
      if (cnt > rev) open += cnt - rev;
    }
    return {open, vol: vol6 / 6};
  };

  for (const shade of ['drum', 'empire', 'dome', 'globe', 'lantern', 'cone', 'cylinder']) {
    const g = new F.LampGeometry({shade, detail: 'low'});
    const r = countOpenEdges(g);
    assert.strictEqual(r.open, 0, `LampGeometry(shade=${shade}) should be watertight (openEdges=${r.open})`);
    assert.ok(r.vol > 0, `LampGeometry(shade=${shade}) should have positive outward volume (vol=${r.vol})`);
  }
  for (const shape of ['cylinder', 'tapered', 'bowl', 'fluted']) {
    const g = new F.PlanterGeometry({shape, saucer: true, soil: false, detail: 'low'});
    const r = countOpenEdges(g);
    assert.strictEqual(r.open, 0, `PlanterGeometry(shape=${shape}, saucer=true, soil=false) should be watertight (openEdges=${r.open})`);
    assert.ok(r.vol > 0, `PlanterGeometry(shape=${shape}) should have positive outward volume (vol=${r.vol})`);
  }
});

console.log(`All ${passed} kit-furniture tests passed!`);
