// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture A1 (Sanitized Multi-Storey Example House): multi-storey walls, slabs
// with stairwell opening, gable roof, interactive door/window/elevator rigs,
// named bookmarks, layers, all 4 stair types (U-shape, L-shape, winder, spiral),
// a trimless bypass closet, and a cable guard rail around the stairwell.

const stuccoMat = new THREE.MeshStandardMaterial({
  color: 0xe8e4dc,
  roughness: 0.82,
});
const floorMat = new THREE.MeshStandardMaterial({
  color: 0xc4a484,
  roughness: 0.65,
});
const stairMat = new THREE.MeshStandardMaterial({
  color: 0x9c7a56,
  roughness: 0.58,
});
const roofMat = new THREE.MeshStandardMaterial({
  color: 0x475569,
  roughness: 0.72,
});
const trimMat = new THREE.MeshStandardMaterial({
  color: 0xf8fafc,
  roughness: 0.45,
});

// Ground slab (12m x 9m)
const groundSlab = new THREE.Mesh(
  new THREE.Architecture.SlabGeometry({width: 12.0, depth: 9.0, thickness: 0.2}),
  floorMat,
);
groundSlab.name = 'A1_GroundSlab';
groundSlab.userData = {layer: 'ground'};
scene.add(groundSlab);

// Upper slab at y = 2.8m with stairwell cutout
const upperSlab = new THREE.Mesh(
  new THREE.Architecture.SlabGeometry({
    width: 12.0,
    depth: 9.0,
    thickness: 0.22,
    openings: [{shape: 'rect', x: -3.2, z: -1.2, width: 2.6, depth: 3.4}],
  }),
  floorMat,
);
upperSlab.name = 'A1_UpperSlab';
upperSlab.position.set(0, 2.8, 0);
upperSlab.userData = {layer: 'upper'};
scene.add(upperSlab);

// Ground-floor perimeter walls via WallNetworkGeometry (auto-mitered L/T corners)
const groundWalls = new THREE.Mesh(
  new THREE.Architecture.WallNetworkGeometry({
    walls: [
      {id: 'north', start: [-6, -4.5], end: [6, -4.5], thickness: 0.22, height: 2.8},
      {id: 'east', start: [6, -4.5], end: [6, 4.5], thickness: 0.22, height: 2.8},
      {
        id: 'south',
        start: [6, 4.5],
        end: [-6, 4.5],
        thickness: 0.22,
        height: 2.8,
        openings: [
          {x: 0, y: 0, width: 1.0, height: 2.15},
          {x: 3.2, y: 0.9, width: 1.4, height: 1.35},
        ],
      },
      {id: 'west', start: [-6, 4.5], end: [-6, -4.5], thickness: 0.22, height: 2.8},
      {id: 'interior_div', start: [0.5, -4.5], end: [0.5, 1.5], thickness: 0.14, height: 2.8},
    ],
  }),
  stuccoMat,
);
groundWalls.name = 'A1_GroundWalls';
groundWalls.userData = {layer: 'ground'};
scene.add(groundWalls);

// Gable roof on separate layer for clean top-down plan cuts
const roof = new THREE.Mesh(
  new THREE.Architecture.RoofGeometry({
    style: 'gable',
    width: 12.4,
    depth: 9.4,
    pitchDeg: 26,
    overhang: 0.4,
  }),
  roofMat,
);
roof.name = 'A1_Roof';
roof.position.set(0, 5.6, 0);
roof.userData = {layer: 'roof'};
scene.add(roof);

// All 4 required stair types (rise = 2.0m; kept compact for <500ms Boa budget)
const stairU = new THREE.Mesh(
  new THREE.Architecture.StaircaseGeometry({
    mode: 'u-shape',
    turn: 'right',
    rise: 2.0,
    width: 1.0,
    topLanding: true,
  }),
  stairMat,
);
stairU.name = 'A1_Stair_U';
stairU.position.set(-3.2, 0, -2.4);
stairU.userData = {layer: 'stairs'};
scene.add(stairU);

const stairL = new THREE.Mesh(
  new THREE.Architecture.StaircaseGeometry({
    mode: 'l-shape',
    turn: 'right',
    rise: 2.0,
    width: 0.95,
    topLanding: true,
  }),
  stairMat,
);
stairL.name = 'A1_Stair_L';
stairL.position.set(1.8, 0, -3.2);
stairL.userData = {layer: 'stairs'};
scene.add(stairL);

const stairWinder = new THREE.Mesh(
  new THREE.Architecture.StaircaseGeometry({
    mode: 'winder-l',
    turn: 'left',
    rise: 2.0,
    width: 0.95,
    winderSteps: 3,
    topLanding: true,
  }),
  stairMat,
);
stairWinder.name = 'A1_Stair_Winder';
stairWinder.position.set(-4.6, 0, 1.2);
stairWinder.userData = {layer: 'stairs'};
scene.add(stairWinder);

const stairSpiral = new THREE.Mesh(
  new THREE.Architecture.StaircaseGeometry({
    mode: 'spiral',
    turn: 'right',
    rise: 2.0,
    width: 0.85,
    turns: 0.75,
    topLanding: true,
  }),
  stairMat,
);
stairSpiral.name = 'A1_Stair_Spiral';
stairSpiral.position.set(4.2, 0, 1.8);
stairSpiral.userData = {layer: 'stairs'};
scene.add(stairSpiral);

// Interactive door, window, and residential elevator rigs
const entryDoor = THREE.Architecture.createDoorGroup(
  {name: 'A1_EntryDoor', width: 0.95, height: 2.1},
  trimMat,
);
entryDoor.position.set(0, 0, 4.5);
entryDoor.userData = {layer: 'ground'};
scene.add(entryDoor);

const livingWin = THREE.Architecture.createWindowGroup(
  {name: 'A1_LivingWindow', width: 1.35, height: 1.3, style: 'double-hung'},
  trimMat,
);
livingWin.position.set(-3.2, 0.9, 4.5);
livingWin.userData = {layer: 'ground'};
scene.add(livingWin);

const lift = THREE.Architecture.createElevatorGroup(
  {name: 'A1_HouseLift', floors: [0, 2.8]},
  trimMat,
);
lift.position.set(4.2, 0, -2.8);
lift.userData = {layer: 'stairs'};
scene.add(lift);

// Upper hall: trimless 2-panel bypass closet + cable guard around the stairwell
const upperCloset = THREE.Architecture.createDoorGroup(
  {name: 'A1_UpperCloset', operation: 'bypass', trimless: true, width: 1.8, height: 2.2},
  trimMat,
);
upperCloset.position.set(-1.0, 2.8, -4.3);
upperCloset.userData = {layer: 'upper'};
scene.add(upperCloset);

const stairwellRail = new THREE.Mesh(
  new THREE.Architecture.RailingGeometry({
    style: 'cable',
    path: [
      [-1.9, 0, -2.9],
      [-1.9, 0, 0.5],
      [-4.5, 0, 0.5],
    ],
  }),
  roofMat,
);
stairwellRail.name = 'A1_StairwellCableRail';
stairwellRail.position.set(0, 2.8, 0);
stairwellRail.userData = {layer: 'upper'};
scene.add(stairwellRail);

scene.userData.threeLive = {
  bookmarks: [
    {name: 'approach', mode: 'orbit', eye: [0, 3.3, 11.5], target: [0, 2.0, 0]},
    {name: 'living', mode: 'walk', eye: [2.4, 1.65, 3.0], target: [-1.5, 1.3, -1.5]},
    {name: 'stairs_u', mode: 'walk', eye: [-1.2, 1.65, 0.8], target: [-3.2, 1.4, -2.0]},
    {name: 'upper_hall', mode: 'walk', eye: [0, 4.45, 2.0], target: [-2.0, 3.8, -1.5]},
  ],
};
