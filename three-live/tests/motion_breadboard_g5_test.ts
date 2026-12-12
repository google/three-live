/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase G5 tests for `THREE.Mechanical.motion` kinematic helpers
 * (`gearTrain`, `crankSlider`, `rackPinion`, `hinge`, `slider`, `compose`) and
 * `THREE.Electronics` breadboard/resistor/wire-harness primitives + frames.
 */

import {
  electronicsKitPlugin,
  framesPlugin,
  installElectronicsKit,
  installMechanicalKit,
  mechanicalKitPlugin,
} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';

registerPlugin(framesPlugin);
registerPlugin(mechanicalKitPlugin);
registerPlugin(electronicsKitPlugin);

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

// Watertight 2-manifold audit (zero open/duplicate half-edges, finite verts, positive signed volume).
// tslint:disable-next-line:no-any
function auditWatertight(geom: any, label: string): void {
  const pos = geom.getAttribute('position');
  const idx = geom.getIndex();
  assert(Boolean(pos && idx && pos.count >= 4 && idx.count >= 12), `${label}: non-empty indexed geometry`);
  if (!pos || !idx) return;
  let allFinite = true;
  for (let i = 0; i < pos.array.length; i++) {
    if (!Number.isFinite(pos.array[i])) {
      allFinite = false;
      break;
    }
  }
  assert(allFinite, `${label}: all vertex coordinates finite`);

  const q = (v: number) => Math.round(v * 1e5);
  const vKey = (i: number) => `${q(pos.getX(i))},${q(pos.getY(i))},${q(pos.getZ(i))}`;
  const halfEdges = new Map<string, number>();
  let deg = 0;
  let vol6 = 0;
  const arr = idx.array;
  for (let t = 0; t < arr.length; t += 3) {
    const a = arr[t], b = arr[t + 1], c = arr[t + 2];
    const ka = vKey(a), kb = vKey(b), kc = vKey(c);
    if (ka === kb || kb === kc || kc === ka) {
      deg++;
      continue;
    }
    for (const e of [`${ka}|${kb}`, `${kb}|${kc}`, `${kc}|${ka}`]) {
      halfEdges.set(e, (halfEdges.get(e) ?? 0) + 1);
    }
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  let open = 0;
  let dup = 0;
  for (const [k, cnt] of halfEdges.entries()) {
    if (cnt > 1) dup += cnt - 1;
    const [u, v] = k.split('|');
    if (!halfEdges.has(`${v}|${u}`)) open++;
  }
  assert(
    open === 0 && dup === 0 && deg === 0 && vol6 > 0,
    `${label}: watertight 2-manifold (open=${open}, dup=${dup}, deg=${deg}, vol=${(vol6 / 6).toExponential(2)})`,
  );
}

// tslint:disable-next-line:no-any Dynamic kit namespaces on THREE proxy.
const T = THREE as any;
const mat = new THREE.MeshStandardMaterial({color: 0x94a3b8, roughness: 0.4, metalness: 0.5});

console.log('=== Running motion_breadboard_g5_test.ts (Phase G5) ===');

// 1. Self-containment via Function.prototype.toString()
for (const [label, installer, nsKey] of [
  ['installMechanicalKit', installMechanicalKit, 'Mechanical'],
  ['installElectronicsKit', installElectronicsKit, 'Electronics'],
] as const) {
  const fn = new Function(`return (${installer.toString()});`)();
  const isoReg: {authorNamespace?: Record<string, unknown>} = {};
  fn(THREE, isoReg);
  assert(Boolean(isoReg.authorNamespace?.[nsKey]), `${label} serializes cleanly via Function.prototype.toString()`);
}

// 2. Mechanical motion helpers
{
  const m = T.Mechanical.motion;
  assert(Boolean(m && Object.isFrozen(m)), 'THREE.Mechanical.motion is installed and frozen');

  // 2a. gearTrain (external + internal ring gear)
  const g1 = new THREE.Mesh(new T.Mechanical.SpurGearGeometry({teeth: 16, module: 0.008}), mat);
  const g2 = new THREE.Mesh(new T.Mechanical.SpurGearGeometry({teeth: 24, module: 0.008}), mat);
  const g3 = new THREE.Mesh(new T.Mechanical.SpurGearGeometry({teeth: 32, module: 0.008}), mat);
  const ring = new THREE.Mesh(new T.Mechanical.InternalRingGearGeometry({teeth: 48, module: 0.008}), mat);
  const m12 = T.Mechanical.gearMeshDistance(g1.geometry, g2.geometry);
  const m23 = T.Mechanical.gearMeshDistance(g2.geometry, g3.geometry);
  const trainFn = m.gearTrain(
    [
      {node: g1},
      {node: g2, mesh: m12},
      {node: g3, mesh: m23},
      {node: ring, internal: true},
    ],
    {omega: Math.PI},
  );
  trainFn(1.0);
  assert(near(g1.rotation.y, Math.PI, 1e-5), 'gearTrain drives input gear at omega * t');
  assert(
    near(g2.rotation.y, m12.phaseOffsetRad - Math.PI * (16 / 24), 1e-5),
    'gearTrain reverses idler direction with -z1/z2 ratio + phaseOffsetRad',
  );
  // Propagated phase for gear 3: m23.phaseOffsetRad + m12.phaseOffsetRad * (-24/32) = 0
  const expectedG3Phase = m23.phaseOffsetRad - m12.phaseOffsetRad * (24 / 32);
  assert(
    near(g3.rotation.y, expectedG3Phase + Math.PI * (16 / 32), 1e-5),
    'gearTrain chains output gear with +z1/z3 ratio and propagated phase offset',
  );
  assert(
    near(ring.rotation.y, expectedG3Phase * (32 / 48) + Math.PI * (16 / 48), 1e-5),
    'gearTrain preserves sign for internal ring gear',
  );

  // Ring driving pinion must co-rotate (internal mesh regardless of driver order)
  const ringDrive = m.gearTrain([{node: ring}, {node: g1}], {omega: 2.0});
  ringDrive(1.0);
  assert(
    near(ring.rotation.y, 2.0, 1e-5) && near(g1.rotation.y, 2.0 * (48 / 16), 1e-5),
    'gearTrain co-rotates when InternalRingGearGeometry drives SpurGearGeometry',
  );

  // Skipping null gears[0] must not zero out the train
  const nullFirst = m.gearTrain([null, {node: g1}, {node: g2}], {omega: 1.5});
  nullFirst(1.0);
  assert(
    near(g1.rotation.y, 1.5, 1e-5) && near(g2.rotation.y, -1.5 * (16 / 24), 1e-5),
    'gearTrain skips leading null entry without zeroing ratios',
  );

  // Stand-in meshes with mesh.ratio fallback
  const standInA = new THREE.Group();
  const standInB = new THREE.Group();
  const ratioFallback = m.gearTrain([{node: standInA}, {node: standInB, mesh: {ratio: 0.5}}], {omega: 4.0});
  ratioFallback(1.0);
  assert(
    near(standInA.rotation.y, 4.0, 1e-5) && near(standInB.rotation.y, -2.0, 1e-5),
    'gearTrain falls back to item.mesh.ratio when teeth metadata is absent',
  );

  // 2b. crankSlider exact closed-form kinematics & adversarial L <= R guard
  const crank = new THREE.Group();
  const rod = new THREE.Group();
  const slider = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.04), mat);
  slider.position.set(0.32, 0.14, 0.03);
  const csFn = m.crankSlider({
    crank,
    rod,
    slider,
    crankRadius: 0.08,
    rodLength: 0.24,
    axisY: 0.14,
    rodZ: 0.04,
    omega: Math.PI,
  });
  csFn(0);
  assert(near(slider.position.x, 0.32, 1e-5) && near(slider.position.z, 0.03, 1e-5), 'crankSlider TDC at t=0 preserves sliderZ');
  csFn(0.5); // theta = pi/2 -> cx = 0, cy = 0.22, sx = sqrt(0.24^2 - 0.08^2)
  const expectedSx = Math.sqrt(0.24 * 0.24 - 0.08 * 0.08);
  assert(
    near(slider.position.x, expectedSx, 1e-5) && near(rod.position.x, 0, 1e-5) && near(rod.position.y, 0.22, 1e-5),
    'crankSlider exact closed-form position at theta=pi/2',
  );
  // Check rigid rod length invariant across full cycle
  let maxRodErr = 0;
  for (let i = 0; i <= 24; i++) {
    csFn(i / 12);
    const wristX = rod.position.x + 0.24 * Math.cos(rod.rotation.z);
    const wristY = rod.position.y + 0.24 * Math.sin(rod.rotation.z);
    maxRodErr = Math.max(maxRodErr, Math.hypot(wristX - slider.position.x, wristY - slider.position.y));
  }
  assert(maxRodErr < 1e-6, `crankSlider connecting rod stays locked to wrist pin (err=${maxRodErr.toExponential(2)})`);

  // Adversarial L < R never yields NaN
  const badCs = m.crankSlider({crank, rod, slider, crankRadius: 0.2, rodLength: 0.05, omega: Math.PI});
  badCs(0.5);
  assert(Number.isFinite(slider.position.x) && Number.isFinite(rod.rotation.z), 'crankSlider clamps L <= R without NaN');

  // 2c. rackPinion, hinge, slider, compose
  const pinion = new THREE.Mesh(new T.Mechanical.SpurGearGeometry({module: 0.005, teeth: 20}), mat);
  const rack = new THREE.Mesh(new T.Mechanical.RackGeometry({module: 0.005, teeth: 16}), mat);
  rack.position.set(0.1, 0, 0);
  const rpFn = m.rackPinion({pinion, rack, omega: 2.0});
  rpFn(1.0); // pitchR = 0.5 * 0.005 * 20 = 0.05 -> dx = 0.10
  assert(near(pinion.rotation.y, 2.0, 1e-5) && near(rack.position.x, 0.2, 1e-5), 'rackPinion translates rack by pitchRadius * omega * t');

  // Explicit module/teeth override trumps geometry parameters.pitchRadius
  rack.position.set(0, 0, 0);
  const rpOverride = m.rackPinion({pinion, rack, module: 0.01, teeth: 20, omega: 1.0});
  rpOverride(1.0); // pitchR = 0.1 -> dx = 0.1
  assert(near(rack.position.x, 0.1, 1e-5), 'rackPinion respects explicit module/teeth override over geometry pitchRadius');

  const door = new THREE.Group();
  const hFn = m.hinge({node: door, axis: 'y', minRad: 0, maxRad: Math.PI * 0.5, period: 2.0});
  const block = new THREE.Group();
  block.position.set(0.5, 0, 0);
  const sFn = m.slider({node: block, axis: 'x', stroke: 0.2, period: 2.0});
  const composed = m.compose(hFn, sFn);
  composed(0);
  assert(near(door.rotation.y, 0, 1e-5) && near(block.position.x, 0.5, 1e-5), 'hinge & slider start at min/origin at t=0');
  composed(1.0);
  assert(
    near(door.rotation.y, Math.PI * 0.5, 1e-5) && near(block.position.x, 0.7, 1e-5),
    'compose drives hinge to maxRad and slider to origin+stroke at half period',
  );
}

// 3. Electronics: axial-resistor, BreadboardGeometry, WireHarnessGeometry
{
  const res = new T.Electronics.DiscreteComponentGeometry({
    kind: 'axial-resistor',
    leadPitch: 0.01016,
    bands: 4,
    origin: 'board',
  });
  auditWatertight(res, 'DiscreteComponentGeometry (axial-resistor 4-band)');
  assert(res.groups.length === 6, `axial-resistor emits 6 material groups (body+leads+4 bands), got ${res.groups.length}`);
  assert(
    Boolean(res.userData.frames?.leadA && res.userData.frames?.leadB && res.userData.frames?.base) &&
      near(res.userData.frames.leadB.position[0] - res.userData.frames.leadA.position[0], 0.01016, 1e-5),
    'axial-resistor leadA/leadB frames span exact leadPitch',
  );

  const bb = new T.Electronics.BreadboardGeometry({columns: 30, rowsPerSide: 5, powerRails: true, origin: 'floor'});
  auditWatertight(bb, 'BreadboardGeometry (30-col with power rails)');
  const h0 = bb.hole(15, 1);
  const h1 = bb.hole(16, -2);
  assert(
    near(h0[0], 0, 1e-6) && near(h0[1], 0.0085, 1e-6) && near(h0[2], 0.00254, 1e-6) &&
      near(h1[0], 0.00254, 1e-6) && near(h1[2], -0.00508, 1e-6),
    'BreadboardGeometry.hole(col, row) lands on exact 2.54 mm grid',
  );
  assert(
    Boolean(bb.userData.frames?.base && bb.userData.frames?.top && bb.userData.frames?.channel && bb.userData.frames?.northRail && bb.userData.frames?.southRail),
    'BreadboardGeometry exposes base/top/channel/northRail/southRail frames',
  );

  const bbNoRails = new T.Electronics.BreadboardGeometry({columns: 12, powerRails: false, origin: 'board'});
  auditWatertight(bbNoRails, 'BreadboardGeometry (12-col board origin, no rails)');
  assert(near(bbNoRails.hole(6, 1)[1], 0, 1e-6), 'BreadboardGeometry(origin=board) puts topY at y=0');

  const wire1 = new T.Electronics.WireHarnessGeometry({
    from: bb.hole(14, -5),
    to: bb.hole(18, 8),
    archHeight: 0.01,
    radius: 0.0005,
    pinDepth: 0.002,
  });
  auditWatertight(wire1, 'WireHarnessGeometry (arched breadboard jumper)');
  assert(
    wire1.boundingBox.max.y >= bb.userData.topY + 0.0095 && wire1.boundingBox.min.y < bb.userData.topY - 0.0015,
    'WireHarnessGeometry arches above archHeight and descends pinDepth into holes',
  );
  assert(Boolean(wire1.userData.frames?.start && wire1.userData.frames?.end), 'WireHarnessGeometry exposes start/end frames');

  const multiWire = new T.Electronics.WireHarnessGeometry({
    wires: [
      {from: [0, 0, 0], to: [0.02, 0, 0], archHeight: 0.006},
      {waypoints: [[0, 0, 0.01], [0.01, 0.008, 0.01], [0.02, 0, 0.01]]},
    ],
  });
  auditWatertight(multiWire, 'WireHarnessGeometry (multi-wire bundle + waypoints)');
  assert(multiWire.userData.wireCount === 2, 'WireHarnessGeometry records wireCount=2');

  // pinDepth: 0 must touch exact from/to endpoints without floating
  const flushWire = new T.Electronics.WireHarnessGeometry({
    from: [0, 0.01, 0],
    to: [0.02, 0.01, 0],
    archHeight: 0.008,
    pinDepth: 0,
    radius: 0.0005,
  });
  auditWatertight(flushWire, 'WireHarnessGeometry (pinDepth=0 flush endpoints)');
  assert(
    flushWire.boundingBox.min.y <= 0.01 + 1e-4,
    `WireHarnessGeometry(pinDepth=0) touches endpoint y=0.01 without floating (minY=${flushWire.boundingBox.min.y.toFixed(5)})`,
  );

  // Vertically stacked endpoints & coincident / 180-deg hairpin waypoints stay watertight
  auditWatertight(
    new T.Electronics.WireHarnessGeometry({from: [0, 0, 0], to: [0, 0.015, 0], archHeight: 0.005, pinDepth: 0}),
    'WireHarnessGeometry (vertically stacked endpoints)',
  );
  auditWatertight(
    new T.Electronics.WireHarnessGeometry({waypoints: [[0, 0, 0], [0, 0, 0]]}),
    'WireHarnessGeometry (coincident waypoints)',
  );
  auditWatertight(
    new T.Electronics.WireHarnessGeometry({waypoints: [[0, 0, 0], [0.02, 0, 0], [0.02, 0.004, 0], [0, 0.004, 0]]}),
    'WireHarnessGeometry (U-turn waypoints)',
  );
}

// 4. Electronics: ConnectorGeometry & EnclosureGeometry frames
{
  for (const kind of ['usb-c', 'usb-a', 'rj45', 'barrel-jack', 'sma', 'hdmi', 'microsd', 'jst-xh', 'terminal-block'] as const) {
    const c = new T.Electronics.ConnectorGeometry({kind});
    assert(Boolean(c.userData.frames?.mount && c.userData.frames?.mate), `ConnectorGeometry(${kind}) exposes mount/mate frames`);
    if (kind === 'jst-xh') {
      assert(c.userData.frames.mate.normal[1] === 1, 'ConnectorGeometry(jst-xh) mate normal points +Y');
    } else {
      assert(c.userData.frames.mate.normal[2] === 1, `ConnectorGeometry(${kind}) mate normal points +Z`);
    }
  }

  const enc = new T.Electronics.EnclosureGeometry({
    part: 'base',
    width: 0.1,
    length: 0.08,
    height: 0.04,
    panelCutouts: [
      {face: 'right', x: -0.005, y: 0.018, width: 0.012, height: 0.007},
      {face: 'front', x: 0.01, y: 0.018, width: 0.012, height: 0.007},
    ],
  });
  const ef = enc.userData.frames;
  assert(
    Boolean(ef?.base && ef?.floor && ef?.lidSeat && ef?.cutout0 && ef?.cutout1),
    'EnclosureGeometry exposes base/floor/lidSeat/cutout0/cutout1 frames',
  );
  assert(ef.cutout0.normal[0] === 1 && ef.cutout1.normal[2] === 1, 'EnclosureGeometry cutout frames match input panelCutouts order & outward normals');
  assert(near(ef.cutout0.position[2], -0.005, 1e-4), 'EnclosureGeometry right-face cutout frame Z matches panel cutout center');
}

// 5. Adversarial fuzzing (NaN, 0 pitch, extreme counts)
{
  auditWatertight(
    new T.Electronics.DiscreteComponentGeometry({
      kind: 'axial-resistor',
      leadPitch: 0,
      bodyLength: NaN,
      bands: 99,
      diameter: -5,
    }),
    'Adversarial axial-resistor (0 pitch, NaN length, 99 bands)',
  );
  auditWatertight(
    new T.Electronics.BreadboardGeometry({
      columns: 9999,
      rowsPerSide: -10,
      pitch: 0,
      thickness: NaN,
    }),
    'Adversarial BreadboardGeometry (9999 cols, 0 pitch, NaN thickness)',
  );
  auditWatertight(
    new T.Electronics.WireHarnessGeometry({
      from: [0, 0, 0],
      to: [0, 0, 0],
      archHeight: 0,
      radius: 0,
      pinDepth: NaN,
    }),
    'Adversarial WireHarnessGeometry (coincident endpoints, 0 radius/arch, NaN pinDepth)',
  );
}

// 6. GLB export & diagnostics check (zero warnings on valid usage, TL210 on typo)
{
  const scene = new THREE.Scene();
  const bb = new THREE.Mesh(new T.Electronics.BreadboardGeometry(), mat);
  const res = new THREE.Mesh(new T.Electronics.DiscreteComponentGeometry({kind: 'axial-resistor'}), mat);
  const wire = new THREE.Mesh(
    new T.Electronics.WireHarnessGeometry({from: [0, 0.0085, 0], to: [0.01016, 0.0085, 0]}),
    mat,
  );
  scene.add(bb, res, wire);
  const glb = parseGLB(sceneToGLB(scene));
  const cleanDiags = getLastConversionDiagnostics().filter((d) => d.code === 'TL210' || d.code === 'TL211');
  assert(cleanDiags.length === 0, 'Valid G5 Electronics geometries emit zero TL210/TL211', JSON.stringify(cleanDiags));
  assert((glb.gltf.meshes?.length ?? 0) === 3, 'G5 Electronics geometries export 3 meshes to GLB');

  const badScene = new THREE.Scene();
  const badNode = new THREE.Group();
  T.Mechanical.motion.hinge({node: badNode, axiss: 'y'});
  badScene.add(badNode);
  sceneToGLB(badScene);
  const badDiags = getLastConversionDiagnostics();
  assert(
    badDiags.some((d) => d.code === 'TL210' && d.symbol === 'motion.hinge.axiss'),
    'motion.hinge emits TL210 on misspelled option key',
  );
}

console.log(`\n=== motion_breadboard_g5_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
