/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase G4 tests covering Industrial valve rigs & flow arrows,
 * Interior corner/filler/scribe runs & closet interior/exterior slots, and
 * complete author-time `userData.frames` across Industrial, Interior, and Mechanical kits.
 */

import {
  framesPlugin,
  furnitureKitPlugin,
  industrialKitPlugin,
  installFurnitureKit,
  installIndustrialKit,
  installInteriorKit,
  installLandscapeKit,
  installMechanicalKit,
  interiorKitPlugin,
  landscapeKitPlugin,
  mechanicalKitPlugin,
} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';

registerPlugin(framesPlugin);
registerPlugin(industrialKitPlugin);
registerPlugin(interiorKitPlugin);
registerPlugin(landscapeKitPlugin);
registerPlugin(furnitureKitPlugin);
registerPlugin(mechanicalKitPlugin);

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

function near(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

// tslint:disable-next-line:no-any Dynamic kit namespaces on THREE proxy.
const T = THREE as any;
const mat = new THREE.MeshStandardMaterial({color: 0x94a3b8, roughness: 0.4, metalness: 0.5});

console.log('=== Running kit_frames_rigs_g4_test.ts (Phase G4) ===');

// 1. Self-containment via Function.prototype.toString()
for (const [label, installer, nsKey] of [
  ['installIndustrialKit', installIndustrialKit, 'Industrial'],
  ['installInteriorKit', installInteriorKit, 'Interior'],
  ['installLandscapeKit', installLandscapeKit, 'Landscape'],
  ['installFurnitureKit', installFurnitureKit, 'Furniture'],
  ['installMechanicalKit', installMechanicalKit, 'Mechanical'],
] as const) {
  const fn = new Function(`return (${installer.toString()});`)();
  const isoReg: {authorNamespace?: Record<string, unknown>} = {};
  fn(THREE, isoReg);
  assert(
    Boolean(isoReg.authorNamespace?.[nsKey]),
    `${label} remains self-contained via Function.prototype.toString()`,
  );
}

// 2. Industrial: createValveGroup across all 5 kinds
{
  const scene = new THREE.Scene();
  const pipe = new THREE.Mesh(
    new T.Industrial.PipeRunGeometry({size: 'DN50', waypoints: [[0, 0, 0], [1.0, 0, 0]]}),
    mat,
  );
  scene.add(pipe);

  for (const kind of ['butterfly', 'ball-lever', 'gate-handwheel', 'pneumatic-control', 'check'] as const) {
    const v = T.Industrial.createValveGroup(
      {name: `V_${kind}`, kind, size: 'DN50', layer: 'valves', tag: `XV-${kind}`},
      mat,
    );
    assert(v.name === `V_${kind}`, `createValveGroup(${kind}) sets group name`);
    const frames = T.Frames.getFrames(v);
    assert(
      Boolean(frames?.inlet && frames?.outlet && frames?.actuator),
      `createValveGroup(${kind}) carries inlet/outlet/actuator frames`,
    );
    if (kind === 'check') {
      assert(!v.userData.interactivity, 'createValveGroup(check) has no moving external actuator interactivity');
    } else {
      const act = v.userData.interactivity?.onSelect?.[0];
      assert(
        act?.action === 'toggleTransform' && typeof act?.target === 'string',
        `createValveGroup(${kind}) wires KHR_interactivity toggleTransform`,
      );
    }
    scene.add(v);
    if (kind === 'butterfly') {
      T.Frames.attach(v, 'inlet', pipe, 'outlet');
      scene.updateMatrixWorld(true);
      const pOut = new THREE.Vector3(...T.Frames.getFrames(pipe).outlet.position).applyMatrix4(pipe.matrixWorld);
      const vIn = new THREE.Vector3(...T.Frames.getFrames(v).inlet.position).applyMatrix4(v.matrixWorld);
      assert(pOut.distanceTo(vIn) < 1e-4, 'createValveGroup attaches flush to PipeRun outlet via THREE.Frames.attach');
    }
  }

  // Closed initial state starts rotated and toggles back to identity
  const closedValve = T.Industrial.createValveGroup(
    {name: 'V_Closed', kind: 'ball-lever', size: 'DN50', initialState: 'closed', openAngleDeg: 90},
    {body: mat, actuator: mat},
  );
  const closedLever = closedValve.children.find((c: {name: string}) => c.name === 'V_Closed_Lever');
  assert(
    Boolean(closedLever && Math.abs(closedLever.quaternion.y - Math.SQRT1_2) < 1e-3),
    'createValveGroup(initialState=closed) pre-rotates lever 90 deg',
  );
  assert(
    JSON.stringify(closedValve.userData.interactivity?.onSelect?.[0]?.to) === JSON.stringify([0, 0, 0, 1]),
    'createValveGroup(initialState=closed) toggles back to identity quaternion',
  );
  scene.add(closedValve);

  const glbBytes = sceneToGLB(scene);
  const parsed = parseGLB(glbBytes);
  const diags = getLastConversionDiagnostics().filter((d) => d.code === 'TL210' || d.code === 'TL211');
  assert(diags.length === 0, 'createValveGroup emits zero TL210/TL211 diagnostics', JSON.stringify(diags));
  assert(Boolean(parsed.gltf.extensions?.KHR_interactivity), 'createValveGroup exports KHR_interactivity in GLB');
}

// 3. Industrial: flowArrowsAlongRun
{
  const runGeom = new T.Industrial.PipeRunGeometry({
    size: 'DN80',
    waypoints: [
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
    ],
  });
  const runMesh = new THREE.Mesh(runGeom, mat);
  runMesh.position.set(1, 0.5, 0);
  const arrowsFromMesh = T.Industrial.flowArrowsAlongRun(
    runMesh,
    {count: 3, namePrefix: 'FlowM', layer: 'annotations', radialOffset: 0.12},
    mat,
  );
  assert(arrowsFromMesh.children.length === 3, 'flowArrowsAlongRun(mesh, count=3) creates 3 arrows');
  const firstDir = arrowsFromMesh.children[0].userData.flowDirection as number[];
  assert(near(firstDir[0], 1, 0.05) && near(firstDir[1], 0, 0.05), 'first arrow points along +X pipe run');
  assert(arrowsFromMesh.children[0].position.x > 1.0 && near(arrowsFromMesh.children[0].position.z, 0.12, 1e-3), 'flowArrowsAlongRun applies mesh world transform & radialOffset');

  const revArrows = T.Industrial.flowArrowsAlongRun(runGeom, {count: 1, reverse: true, namePrefix: 'RevArrow'}, mat);
  assert(revArrows.children.length === 1 && revArrows.children[0].name === 'RevArrow', 'flowArrowsAlongRun(count=1) names single mesh directly');
  const revDir = revArrows.children[0].userData.flowDirection as number[];
  assert(revDir[0] <= 0.05 && revDir[1] <= 0.05, 'flowArrowsAlongRun(reverse=true) flips flow tangent');

  const wpArrows = T.Industrial.flowArrowsAlongRun(
    {waypoints: [[0, 0, 0], [0, 3, 0]], size: 'DN80'},
    {spacing: 1.0, namePrefix: 'VertArrow'},
    mat,
  );
  assert(wpArrows.children.length === 3, 'flowArrowsAlongRun({waypoints, size}, spacing=1) spaces 3 arrows along 3m pipe');

  // Multi-bend pipe: single arrow lands on a straight segment, not diagonally inside an elbow
  const uPipe = new T.Industrial.PipeRunGeometry({
    size: 'DN50',
    waypoints: [[-0.02, 1.45, 0], [-0.35, 1.45, 0], [-0.35, 1.15, 0], [-0.7, 1.15, 0]],
  });
  const uArrow = T.Industrial.flowArrowsAlongRun(uPipe, {count: 1, namePrefix: 'UArrow'}, mat);
  const uDir = uArrow.children[0].userData.flowDirection as number[];
  const maxAxis = Math.max(Math.abs(uDir[0]), Math.abs(uDir[1]), Math.abs(uDir[2]));
  assert(maxAxis > 0.99, `flowArrowsAlongRun lands on straight pipe run, not elbow bend (dir=${JSON.stringify(uDir)})`);

  // Pneumatic valve inlet/outlet frames sit at exact flange faces (±bodyLength/2), not diaphragm dome bbox
  const pneu = T.Industrial.createValveGroup({name: 'V_PneuCheck', kind: 'pneumatic-control', size: 'DN50'}, mat);
  const pneuFrames = T.Frames.getFrames(pneu);
  const dn50Od = T.Industrial.nominalPipeSpec('DN50').outerDiameter;
  assert(
    near(pneuFrames.inlet.position[0], -dn50Od * 1.2, 1e-4) && near(pneuFrames.outlet.position[0], dn50Od * 1.2, 1e-4),
    'pneumatic-control valve inlet/outlet frames sit on exact flange faces (no diaphragm dome offset)',
  );
}

// 4. Industrial: PipeFittingGeometry, PalletRackGeometry, ConveyorGeometry, StorageTankGeometry frames
{
  for (const kind of ['elbow-90', 'elbow-45', 'tee', 'cross', 'reducer', 'eccentric-reducer', 'cap'] as const) {
    const g = new T.Industrial.PipeFittingGeometry({kind, size: 'DN80'});
    const f = g.userData.frames;
    assert(Boolean(f?.inlet), `PipeFittingGeometry(${kind}) has inlet frame`);
    if (kind !== 'cap') assert(Boolean(f?.outlet), `PipeFittingGeometry(${kind}) has outlet frame`);
    if (kind === 'tee' || kind === 'cross') assert(Boolean(f?.branch), `PipeFittingGeometry(${kind}) has branch frame`);
    if (kind === 'cross') assert(Boolean(f?.branch2), 'PipeFittingGeometry(cross) has branch2 frame');
  }

  const rack = new T.Industrial.PalletRackGeometry({bays: 3, levels: 2, origin: 'floor'});
  assert(
    Boolean(rack.userData.frames?.base && rack.userData.frames?.bay0 && rack.userData.frames?.bay1 && rack.userData.frames?.bay2),
    'PalletRackGeometry exposes base and bay0..bay2 frames',
  );
  const rackCentered = new T.Industrial.PalletRackGeometry({bays: 2, height: 4.0, origin: 'center'});
  assert(near(rackCentered.userData.frames.base.position[1], -2.0, 1e-4), 'PalletRackGeometry(origin=center) shifts base frame');

  const conv = new T.Industrial.ConveyorGeometry({kind: 'belt', length: 4.0, height: 1.2, inclineDeg: 15});
  const cf = conv.userData.frames;
  assert(Boolean(cf?.infeed && cf?.outfeed && cf?.beltTop && cf?.base), 'ConveyorGeometry exposes infeed/outfeed/beltTop/base frames');
  assert(cf.outfeed.position[1] > cf.infeed.position[1] + 0.5, 'ConveyorGeometry inclined outfeed sits higher than infeed');
  const dot = cf.beltTop.normal[0] * cf.outfeed.normal[0] + cf.beltTop.normal[1] * cf.outfeed.normal[1];
  assert(near(dot, 0, 1e-4), 'ConveyorGeometry beltTop normal is orthogonal to outfeed tangent');

  for (const kind of ['vertical-dished', 'horizontal-saddle', 'cone-hopper', 'flat-api650'] as const) {
    const tank = new T.Industrial.StorageTankGeometry({kind, radius: 0.8, shellHeight: 2.0, nozzles: true, manway: true});
    const tf = tank.userData.frames;
    assert(
      Boolean(tf?.base && tf?.inlet && tf?.outlet && tf?.manway),
      `StorageTankGeometry(${kind}) exposes base/inlet/outlet/manway frames`,
    );
    if (kind === 'cone-hopper') {
      assert(Boolean(tf?.bottomOutlet), 'StorageTankGeometry(cone-hopper) exposes bottomOutlet frame');
    }
  }
  const lowSaddle = new T.Industrial.StorageTankGeometry({
    kind: 'horizontal-saddle',
    radius: 1.0,
    shellHeight: 3.0,
    legHeight: 0.1,
    nozzles: true,
  });
  assert(
    lowSaddle.userData.frames.outlet.position[1] >= 0 && lowSaddle.userData.frames.outlet.position[0] < 0.6,
    'horizontal-saddle bottom outlet nozzle clears saddles and never protrudes below y=0',
  );
}

// 5. Interior: Vanity, Closet, Tub, Shower, Toilet frames + CabinetRun corner/filler/scribe + Closet slots
{
  const vanity = new T.Interior.VanityGeometry({width: 1.52, basins: 2, mirror: true});
  const vf = vanity.userData.frames;
  assert(
    Boolean(vf?.back && vf?.left && vf?.right && vf?.countertop && vf?.basin0 && vf?.basin1 && vf?.mirrorAnchor),
    'VanityGeometry exposes back/left/right/countertop/basin0/basin1/mirrorAnchor frames',
  );
  assert(vf.basin0.position[0] < 0 && vf.basin1.position[0] > 0, 'Double vanity basin0/basin1 sit on opposite sides');

  const closet = new T.Interior.ClosetSystemGeometry();
  const clf = closet.userData.frames;
  assert(
    Boolean(clf?.back && clf?.left && clf?.right && clf?.base && clf?.back_bottom),
    'ClosetSystemGeometry exposes back/left/right/base frames',
  );
  assert(
    closet.userData.materialSlots.includes('cabinet_box') && closet.userData.materialSlots.includes('cabinet_interior'),
    'ClosetSystemGeometry separates cabinet_box (exterior) and cabinet_interior (interior) slots',
  );
  const customCloset = new T.Interior.ClosetSystemGeometry({
    carcassExterior: 'wood',
    carcassInterior: 'cabinet_interior',
  });
  assert(
    customCloset.userData.materialSlots.includes('wood') && customCloset.userData.materialSlots.includes('cabinet_interior'),
    'ClosetSystemGeometry respects carcassExterior & carcassInterior slot overrides',
  );

  const tub = new T.Interior.TubGeometry({style: 'freestanding-oval', drainEnd: 'right', filler: 'floor-mount'});
  assert(
    Boolean(tub.userData.frames?.base && tub.userData.frames?.drain && tub.userData.frames?.filler),
    'TubGeometry exposes base/drain/filler frames',
  );
  assert(tub.userData.frames.drain.position[0] > 0, 'TubGeometry(drainEnd=right) places drain frame on +X');

  const shower = new T.Interior.ShowerEnclosureGeometry({fixtureWall: 'right', drainStyle: 'linear-wall'});
  assert(
    Boolean(shower.userData.frames?.base && shower.userData.frames?.drain && shower.userData.frames?.fixtureWall),
    'ShowerEnclosureGeometry exposes base/drain/fixtureWall frames',
  );
  assert(
    shower.userData.frames.fixtureWall.normal[0] === -1,
    'ShowerEnclosureGeometry(fixtureWall=right) points fixtureWall normal inward (-X)',
  );

  const toilet = new T.Interior.ToiletGeometry({roughIn: 0.305});
  assert(
    Boolean(toilet.userData.frames?.base && toilet.userData.frames?.back && toilet.userData.frames?.roughIn),
    'ToiletGeometry exposes base/back/roughIn frames',
  );

  // Corner modules + explicit fillerWidth / scribeLeft / scribeRight on CabinetRunGeometry & createCabinetRunGroup
  const runGeom = new T.Interior.CabinetRunGeometry({
    fillerWidth: 0.09,
    scribeLeft: 0.05,
    scribeRight: 0.04,
    modules: [
      {kind: 'corner-l', armWidthX: 0.92, armWidthZ: 0.92},
      {kind: 'filler'},
      {kind: 'corner-blind', width: 1.05, blindSide: 'right'},
    ],
  });
  const runSpanX = runGeom.boundingBox.max.x - runGeom.boundingBox.min.x;
  // Expected width >= 0.05 + 0.92 + 0.09 + 1.05 + 0.04 = 2.15 (plus countertop side overhang)
  assert(runSpanX >= 2.14 && runSpanX <= 2.30, `CabinetRunGeometry corner+filler+scribe total width (${runSpanX.toFixed(3)} m)`);
  assert(
    runGeom.boundingBox.min.z >= -0.34,
    `CabinetRunGeometry keeps corner-l back wall flush at -d/2 (min.z=${runGeom.boundingBox.min.z.toFixed(3)})`,
  );

  const leftRun = new T.Interior.CabinetRunGeometry({
    align: 'left',
    modules: [{width: 0.60}, {width: 0.60}],
  });
  assert(
    near(leftRun.userData.frames.back_bottom.position[0], 0.60, 0.02),
    'CabinetRunGeometry(align=left) centers back_bottom frame at run midpoint',
  );

  const runGroup = T.Interior.createCabinetRunGroup({
    name: 'G4_CornerRun',
    fillerWidth: 0.08,
    scribeLeft: 0.05,
    scribeRight: 0.05,
    modules: [
      {kind: 'corner-l', armWidthX: 0.90, armWidthZ: 0.90},
      {kind: 'filler'},
      {kind: 'corner-blind', width: 1.0, blindSide: 'right'},
      {width: 0.60, fronts: [{type: 'drawer', height: 0.18}, {type: 'doors', count: 2}]},
    ],
  });
  assert(
    near(runGroup.userData.cabinetRun.totalWidth, 0.05 + 0.90 + 0.08 + 1.0 + 0.60 + 0.05, 1e-4),
    'createCabinetRunGroup computes exact width with corner-l, fillerWidth, corner-blind, scribeLeft, scribeRight',
  );
  const cornerMod = runGroup.children.find((c: {name: string}) => c.name === 'G4_CornerRun_mod1');
  assert(
    cornerMod?.userData?.cabinet?.type === 'corner-l' &&
      cornerMod.userData.cabinet.fronts?.length === 2 &&
      cornerMod.userData.cabinet.fronts.every((f: {kind: string}) => f.kind === 'door'),
    'createCabinetRunGroup builds dedicated L-corner rig with 2 interactive inside doors',
  );
  const blindMod = runGroup.children.find((c: {name: string}) => c.name === 'G4_CornerRun_mod3');
  assert(
    Boolean(blindMod && blindMod.userData?.cabinet?.fronts?.every((f: {pivot: number[]}) => f.pivot[0] < 0.15)),
    'createCabinetRunGroup corner-blind keeps interactive fronts off the blind panel side',
  );
  assert(
    Boolean(runGroup.userData.frames?.back && runGroup.userData.frames?.base && runGroup.userData.frames.top.position[1] > 0.90),
    'createCabinetRunGroup exposes frames with countertop-adjusted top Y',
  );
  const intScene = new THREE.Scene();
  intScene.add(runGroup);
  intScene.add(new THREE.Mesh(runGeom, mat));
  intScene.add(new THREE.Mesh(customCloset, mat));
  sceneToGLB(intScene);
  const intDiags = getLastConversionDiagnostics().filter((d) => d.code === 'TL210' || d.code === 'TL211');
  assert(intDiags.length === 0, 'Interior G4 corner/filler/scribe & closet slots emit zero TL210/TL211 diagnostics', JSON.stringify(intDiags));
}

// 6. Mechanical: Shaft, Bearing, SpurGear, FlangePlate, Bolt, Nut, PillowBlock frames
{
  const shaft = new T.Mechanical.ShaftGeometry({
    segments: [
      {diameter: 0.02, length: 0.04},
      {diameter: 0.032, length: 0.06},
      {diameter: 0.02, length: 0.04},
    ],
  });
  const sf = shaft.userData.frames;
  assert(
    Boolean(sf?.start && sf?.end && sf?.center && sf?.shoulder0 && sf?.shoulder1),
    'Stepped ShaftGeometry exposes start/end/center/shoulder0/shoulder1 frames',
  );
  assert(near(sf.shoulder0.position[1], -0.03, 1e-4) && near(sf.shoulder1.position[1], 0.03, 1e-4), 'ShaftGeometry shoulder frames sit at exact step transitions');

  const dShaft = new T.Mechanical.ShaftGeometry({diameter: 0.02, length: 0.1, dCut: 0.002});
  assert(Boolean(dShaft.userData.frames?.start && dShaft.userData.frames?.end), 'D-cut ShaftGeometry exposes start/end frames');

  const bearing = new T.Mechanical.BearingGeometry({innerDiameter: 0.02, outerDiameter: 0.052, width: 0.015});
  assert(
    Boolean(bearing.userData.frames?.bore && bearing.userData.frames?.frontFace && bearing.userData.frames?.backFace && bearing.userData.frames?.outerRim),
    'BearingGeometry exposes bore/frontFace/backFace/outerRim frames',
  );
  assert(near(bearing.userData.frames.outerRim.position[0], 0.026, 1e-4), 'BearingGeometry outerRim sits at outerRadius');

  const gear = new T.Mechanical.SpurGearGeometry({module: 0.004, teeth: 20, thickness: 0.016});
  assert(
    Boolean(gear.userData.frames?.bore && gear.userData.frames?.frontFace && gear.userData.frames?.backFace && gear.userData.frames?.pitchContact),
    'SpurGearGeometry exposes bore/frontFace/backFace/pitchContact frames',
  );

  const flange = new T.Mechanical.FlangePlateGeometry({outerRadius: 0.08, bore: 0.03, boltCount: 6, boltCircleRadius: 0.06});
  const ff = flange.userData.frames;
  assert(
    Boolean(ff?.bore && ff?.frontFace && ff?.backFace && ff?.bolt0 && ff?.bolt5),
    'FlangePlateGeometry exposes bore/frontFace/backFace/bolt0..bolt5 frames',
  );
  assert(near(Math.hypot(ff.bolt1.position[0], ff.bolt1.position[2]), 0.06, 1e-4), 'FlangePlateGeometry bolt frames lie on boltCircleRadius');

  const bolt = new T.Mechanical.BoltGeometry({preset: 'M8', length: 0.03});
  assert(
    Boolean(bolt.userData.frames?.seat && bolt.userData.frames?.tip && bolt.userData.frames?.headTop && bolt.userData.frames?.axis),
    'BoltGeometry exposes seat/tip/headTop/axis frames',
  );

  const nut = new T.Mechanical.NutGeometry({preset: 'M8', flanged: true});
  assert(
    Boolean(nut.userData.frames?.base && nut.userData.frames?.top && nut.userData.frames?.bore && nut.userData.frames?.seat),
    'NutGeometry exposes base/top/bore/seat frames',
  );

  const pb = new T.Mechanical.PillowBlockGeometry({bore: 0.025});
  const pbf = pb.userData.frames;
  assert(
    Boolean(pbf?.base && pbf?.bore && pbf?.frontFace && pbf?.backFace && pbf?.bolt0 && pbf?.bolt1),
    'PillowBlockGeometry exposes base/bore/frontFace/backFace/bolt0/bolt1 frames',
  );
  // Verify attaching a Bolt to PillowBlock bolt0 aligns bolt seat with base top!
  const mechScene = new THREE.Scene();
  const pbMesh = new THREE.Mesh(pb, mat);
  const boltMesh = new THREE.Mesh(bolt, mat);
  mechScene.add(pbMesh);
  T.Frames.attach(boltMesh, 'seat', pbMesh, 'bolt0');
  mechScene.updateMatrixWorld(true);
  const pbBoltW = new THREE.Vector3(...T.Frames.getFrames(pbMesh).bolt0.position).applyMatrix4(pbMesh.matrixWorld);
  const boltSeatW = new THREE.Vector3(...T.Frames.getFrames(boltMesh).seat.position).applyMatrix4(boltMesh.matrixWorld);
  assert(pbBoltW.distanceTo(boltSeatW) < 1e-4, 'Bolt seat aligns flush with PillowBlock bolt0 via THREE.Frames.attach');
}

// 7. Diagnostics catch misspelled options on new G4 helpers
{
  const scene = new THREE.Scene();
  const badValve = T.Industrial.createValveGroup({kind: 'gate', bogusKey: 123}, mat);
  const badArrows = T.Industrial.flowArrowsAlongRun(
    {waypoints: [[0, 0, 0], [1, 0, 0]]},
    {counts: 2},
    mat,
  );
  scene.add(badValve, badArrows);
  sceneToGLB(scene);
  const diags = getLastConversionDiagnostics();
  assert(
    diags.some((d) => d.code === 'TL211' && d.symbol === 'createValveGroup.kind'),
    'createValveGroup emits TL211 on invalid kind',
  );
  assert(
    diags.some((d) => d.code === 'TL210' && d.symbol === 'createValveGroup.bogusKey'),
    'createValveGroup emits TL210 on unknown key',
  );
  assert(
    diags.some((d) => d.code === 'TL210' && d.symbol === 'flowArrowsAlongRun.counts'),
    'flowArrowsAlongRun emits TL210 on misspelled key (counts -> count)',
  );
}

console.log(`\n=== kit_frames_rigs_g4_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
