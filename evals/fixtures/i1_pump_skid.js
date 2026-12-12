// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture I1 (Pump & Valve Skid): Centrifugal pump, storage tank, closed piping
// loop, valve with state metadata, and flow-direction indicators.

const skidMat = new THREE.MeshStandardMaterial({
  color: 0x334155,
  metalness: 0.55,
  roughness: 0.5,
});
const pumpMat = new THREE.MeshStandardMaterial({
  color: 0x2563eb,
  metalness: 0.6,
  roughness: 0.35,
});
const pipeMat = new THREE.MeshStandardMaterial({
  color: 0x94a3b8,
  metalness: 0.8,
  roughness: 0.28,
});
const valveMat = new THREE.MeshStandardMaterial({
  color: 0xdc2626,
  metalness: 0.5,
  roughness: 0.38,
});
const tankMat = new THREE.MeshStandardMaterial({
  color: 0xcbd5e1,
  metalness: 0.72,
  roughness: 0.32,
});
const arrowMat = new THREE.MeshStandardMaterial({
  color: 0x22c55e,
  metalness: 0.2,
  roughness: 0.4,
});

const skid = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.12, 1.3), skidMat);
skid.name = 'I1_SkidBase';
skid.position.set(0, 0.06, 0);
skid.userData = {layer: 'structure'};
scene.add(skid);

const tank = new THREE.Mesh(
  new THREE.Industrial.StorageTankGeometry({
    radius: 0.36,
    height: 1.05,
    orientation: 'vertical',
  }),
  tankMat,
);
tank.name = 'I1_ProcessTank';
tank.position.set(-0.78, 0.12, 0);
tank.userData = {layer: 'vessels', tag: 'TK-101'};
scene.add(tank);

const pump = new THREE.Mesh(
  new THREE.Industrial.CentrifugalPumpGeometry({
    scale: 0.9,
  }),
  pumpMat,
);
pump.name = 'I1_CentrifugalPump';
pump.position.set(0.35, 0.12, 0);
pump.userData = {layer: 'rotating', tag: 'P-101'};
scene.add(pump);

const pipeSpec = THREE.Industrial.nominalPipeSpec('DN50');
const suctionPipe = new THREE.Mesh(
  new THREE.Industrial.PipeRunGeometry({
    waypoints: [
      [-0.42, 0.32, 0],
      [0.05, 0.32, 0],
      [0.2, 0.32, 0],
    ],
    outerRadius: pipeSpec.outerRadius,
    radialSegments: 10,
  }),
  pipeMat,
);
suctionPipe.name = 'I1_SuctionLine';
suctionPipe.userData = {layer: 'piping', lineId: 'L-101-SUCTION'};
scene.add(suctionPipe);

const dischargePipe = new THREE.Mesh(
  new THREE.Industrial.PipeRunGeometry({
    waypoints: [
      [0.35, 0.56, 0],
      [0.35, 0.96, 0],
      [0.95, 0.96, 0],
      [0.95, 0.32, 0],
      [-0.42, 0.96, 0],
    ],
    outerRadius: pipeSpec.outerRadius,
    radialSegments: 10,
  }),
  pipeMat,
);
dischargePipe.name = 'I1_DischargeLoop';
dischargePipe.userData = {layer: 'piping', lineId: 'L-102-DISCHARGE'};
scene.add(dischargePipe);

const valve = new THREE.Mesh(
  new THREE.Industrial.ValveGeometry({
    kind: 'gate',
    outerRadius: pipeSpec.outerRadius,
  }),
  valveMat,
);
valve.name = 'I1_IsolationValve';
valve.position.set(0.66, 0.96, 0);
valve.userData = {
  layer: 'valves',
  tag: 'XV-101',
  valveState: 'open',
  xr: {
    tap: {toggle: 'rotateY', angle: 90, duration: 0.35},
  },
};
scene.add(valve);

const flowArrow = new THREE.Mesh(
  new THREE.ConeGeometry(0.05, 0.14, 10),
  arrowMat,
);
flowArrow.name = 'I1_FlowDirectionArrow';
flowArrow.rotation.z = -Math.PI * 0.5;
flowArrow.position.set(-0.12, 0.44, 0);
flowArrow.userData = {layer: 'annotations', flowDirection: [1, 0, 0]};
scene.add(flowArrow);
