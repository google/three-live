// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture I1 (Pump & Valve Skid): vertical process tank, end-suction pump, and a
// closed DN50 piping loop (tank outlet -> pump suction, pump discharge -> isolation
// valve -> tank inlet) assembled from kit frames, an interactive quarter-turn valve
// lever, and flow-direction arrows on every run.

const skidMat = new THREE.MeshStandardMaterial({color: 0x334155, metalness: 0.55, roughness: 0.5});
const pumpMat = new THREE.MeshStandardMaterial({color: 0x2563eb, metalness: 0.6, roughness: 0.35});
const pipeMat = new THREE.MeshStandardMaterial({color: 0x94a3b8, metalness: 0.8, roughness: 0.28});
const valveMat = new THREE.MeshStandardMaterial({color: 0xdc2626, metalness: 0.5, roughness: 0.38});
const tankMat = new THREE.MeshStandardMaterial({color: 0xcbd5e1, metalness: 0.72, roughness: 0.32});
const arrowMat = new THREE.MeshStandardMaterial({color: 0x22c55e, metalness: 0.2, roughness: 0.4});

const SKID_TOP = 0.12;
const PIPE = 'DN50';

// World-space position of a named kit frame on a placed mesh.
function frameAt(obj, name) {
  obj.updateWorldMatrix(true, false);
  const f = THREE.Frames.getFrames(obj)[name];
  const v = new THREE.Vector3(f.position[0], f.position[1], f.position[2]);
  v.applyMatrix4(obj.matrixWorld);
  return [v.x, v.y, v.z];
}

const skid = new THREE.Mesh(new THREE.BoxGeometry(3.0, SKID_TOP, 1.4), skidMat);
skid.name = 'I1_SkidBase';
skid.position.set(-0.2, SKID_TOP * 0.5, 0);
skid.userData = {layer: 'structure'};
scene.add(skid);

const tank = new THREE.Mesh(
  new THREE.Industrial.StorageTankGeometry({
    kind: 'vertical-dished',
    radius: 0.4,
    shellHeight: 0.9,
    nozzles: true,
    nozzleSize: PIPE,
  }),
  tankMat,
);
tank.name = 'I1_ProcessTank';
tank.position.set(-1.1, SKID_TOP, 0);
tank.userData = {layer: 'vessels', tag: 'TK-101'};
scene.add(tank);

// Pump discharge nozzle sits at +Z of the shaft; offset the pump so the loop stays in z = 0.
const pumpGeom = new THREE.Industrial.CentrifugalPumpGeometry({
  suctionSize: PIPE,
  dischargeSize: PIPE,
  motorPowerKw: 5.5,
});
const pump = new THREE.Mesh(pumpGeom, pumpMat);
pump.name = 'I1_CentrifugalPump';
pump.position.set(0.55, SKID_TOP, -pumpGeom.userData.frames.discharge.position[2]);
pump.userData = {layer: 'rotating', tag: 'P-101'};
scene.add(pump);

const tankOut = frameAt(tank, 'outlet');
const tankIn = frameAt(tank, 'inlet');
const pumpSuc = frameAt(pump, 'suction');
const pumpDis = frameAt(pump, 'discharge');

// Suction: tank outlet -> rolling-offset drop to the pump shaft line -> pump suction flange.
const midX = (tankOut[0] + pumpSuc[0]) * 0.5;
const suctionPipe = new THREE.Mesh(
  new THREE.Industrial.PipeRunGeometry({
    size: PIPE,
    waypoints: [tankOut, [midX, tankOut[1], 0], [midX, pumpSuc[1], pumpSuc[2]], pumpSuc],
  }),
  pipeMat,
);
suctionPipe.name = 'I1_SuctionLine';
suctionPipe.userData = {layer: 'piping', lineId: 'L-101-SUCTION', from: 'TK-101.outlet', to: 'P-101.suction'};
scene.add(suctionPipe);

// Discharge A: pump discharge -> up to header -> horizontal toward the valve.
const HEADER_Y = 1.45;
const valveInletX = 0.05;
const dischargeA = new THREE.Mesh(
  new THREE.Industrial.PipeRunGeometry({
    size: PIPE,
    waypoints: [pumpDis, [pumpDis[0], HEADER_Y, 0], [valveInletX, HEADER_Y, 0]],
  }),
  pipeMat,
);
dischargeA.name = 'I1_DischargeLine';
dischargeA.userData = {layer: 'piping', lineId: 'L-102-DISCHARGE', from: 'P-101.discharge', to: 'XV-101.inlet'};
scene.add(dischargeA);

// Quarter-turn isolation valve rig: body + separately pivoting lever.
const valveBodyGeom = new THREE.Industrial.ValveGeometry({kind: 'butterfly', size: PIPE});
const valve = new THREE.Group();
valve.name = 'I1_IsolationValve';
valve.userData = {frames: valveBodyGeom.userData.frames};
const valveBody = new THREE.Mesh(valveBodyGeom, valveMat);
valveBody.name = 'I1_IsolationValve_Body';
valve.add(valveBody);
const actuator = valveBodyGeom.userData.frames.actuator.position;
const lever = new THREE.Group();
lever.name = 'I1_IsolationValve_Lever';
lever.position.set(actuator[0], actuator[1], actuator[2]);
const leverBar = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.018, 0.03), valveMat);
leverBar.name = 'I1_IsolationValve_LeverBar';
leverBar.position.set(0.1, 0.012, 0);
lever.add(leverBar);
valve.add(lever);
scene.add(valve);
THREE.Frames.attach(valve, 'inlet', dischargeA, 'outlet');
delete valve.userData.frames;
const s45 = Math.SQRT1_2;
valve.userData = {
  layer: 'valves',
  tag: 'XV-101',
  valveType: 'butterfly',
  // Lever parallel to the pipe = open; select toggles it 90 degrees (closed).
  valveState: 'open',
  interactivity: {
    onSelect: [
      {action: 'toggleTransform', target: 'I1_IsolationValve_Lever', property: 'rotation', to: [0, s45, 0, s45], duration: 0.35},
    ],
  },
};

// Discharge B: valve outlet -> header -> down to tank inlet nozzle.
const valveOut = frameAt(valveBody, 'outlet');
const returnX = tankIn[0] + 0.35;
const returnPipe = new THREE.Mesh(
  new THREE.Industrial.PipeRunGeometry({
    size: PIPE,
    waypoints: [valveOut, [returnX, HEADER_Y, 0], [returnX, tankIn[1], 0], tankIn],
  }),
  pipeMat,
);
returnPipe.name = 'I1_ReturnLine';
returnPipe.userData = {layer: 'piping', lineId: 'L-103-RETURN', from: 'XV-101.outlet', to: 'TK-101.inlet'};
scene.add(returnPipe);

// Flow-direction arrows (cone tips point along flow).
const arrows = [
  {name: 'I1_FlowArrow_Suction', at: [midX + 0.18, pumpSuc[1], pumpSuc[2]], dir: [1, 0, 0]},
  {name: 'I1_FlowArrow_Discharge', at: [pumpDis[0], HEADER_Y - 0.3, 0], dir: [0, 1, 0]},
  {name: 'I1_FlowArrow_Return', at: [returnX, (HEADER_Y + tankIn[1]) * 0.5, 0], dir: [0, -1, 0]},
];
for (const a of arrows) {
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.12, 12), arrowMat);
  cone.name = a.name;
  cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(a.dir[0], a.dir[1], a.dir[2]));
  // Offset the arrow off the pipe centerline (+Z) so it stays visible.
  cone.position.set(a.at[0], a.at[1], a.at[2] + 0.09);
  cone.userData = {layer: 'annotations', flowDirection: a.dir};
  scene.add(cone);
}

scene.userData.bookmarks = [
  {name: 'Skid', position: [1.8, 1.6, 2.6], target: [-0.2, 0.7, 0]},
  {name: 'Valve', position: [0.4, 1.8, 0.9], target: [-0.05, HEADER_Y, 0]},
];
