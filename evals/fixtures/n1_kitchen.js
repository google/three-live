// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture N1 (Reduced Kitchen): cabinet run, tall pantry, interactive island
// cabinet with drawers/doors, sink, faucet, tile backsplash, finish variants, and bookmarks.

const oakMat = new THREE.MeshStandardMaterial({
  color: 0xb68b5e,
  roughness: 0.62,
});
const whiteMat = new THREE.MeshStandardMaterial({
  color: 0xf1f5f9,
  roughness: 0.45,
});
const stoneMat = new THREE.MeshStandardMaterial({
  color: 0xe2e8f0,
  roughness: 0.28,
});
const chromeMat = new THREE.MeshStandardMaterial({
  color: 0xdbeafe,
  metalness: 0.9,
  roughness: 0.18,
});
const tileMat = new THREE.MeshStandardMaterial({
  color: 0xf8fafc,
  roughness: 0.35,
});

const floor = new THREE.Mesh(
  new THREE.Architecture.SlabGeometry({width: 5.0, depth: 4.5, thickness: 0.12}),
  new THREE.MeshStandardMaterial({color: 0xcbd5e1, roughness: 0.7}),
);
floor.name = 'N1_Floor';
floor.userData = {layer: 'shell'};
scene.add(floor);

const wallRun = new THREE.Mesh(
  new THREE.Interior.CabinetRunGeometry({
    modules: [
      {width: 0.75, style: 'drawer-bank', drawers: 3},
      {width: 0.9, style: 'sink-base', doors: 2, sinkCutout: true},
      {width: 0.75, style: 'base', doors: 2},
    ],
    countertop: {backsplashHeight: 0.1},
  }),
  oakMat,
);
wallRun.name = 'N1_WallCabinetRun';
wallRun.position.set(-0.4, 0, -1.6);
wallRun.userData = {
  layer: 'millwork',
  variants: {
    Oak: {color: 0xb68b5e, roughness: 0.62},
    MatteWhite: {color: 0xf1f5f9, roughness: 0.45},
  },
};
scene.add(wallRun);

const pantry = new THREE.Mesh(
  new THREE.Interior.CabinetGeometry({
    width: 0.75,
    height: 2.15,
    depth: 0.62,
    doors: 2,
  }),
  oakMat,
);
pantry.name = 'N1_TallPantry';
pantry.position.set(1.25, 0, -1.6);
pantry.userData = {
  layer: 'millwork',
  variants: {
    Oak: {color: 0xb68b5e, roughness: 0.62},
    MatteWhite: {color: 0xf1f5f9, roughness: 0.45},
  },
};
scene.add(pantry);

const sink = new THREE.Mesh(
  new THREE.Interior.SinkGeometry({width: 0.68, depth: 0.46, height: 0.2}),
  chromeMat,
);
sink.name = 'N1_KitchenSink';
sink.position.set(-0.4, 0.91, -1.58);
sink.userData = {layer: 'plumbing'};
scene.add(sink);

const faucet = new THREE.Mesh(
  new THREE.Interior.FaucetGeometry({style: 'gooseneck', height: 0.32}),
  chromeMat,
);
faucet.name = 'N1_KitchenFaucet';
faucet.position.set(-0.4, 0.91, -1.82);
faucet.userData = {layer: 'plumbing'};
scene.add(faucet);

const backsplash = new THREE.Mesh(
  new THREE.Interior.FinishZoneGeometry({width: 2.4, height: 0.55, thickness: 0.015}),
  tileMat,
);
backsplash.name = 'N1_Backsplash';
backsplash.position.set(-0.4, 1.25, -1.91);
backsplash.userData = {layer: 'millwork'};
scene.add(backsplash);

const island = THREE.Interior.createCabinetGroup(
  {
    name: 'N1_IslandCab',
    width: 1.5,
    height: 0.9,
    depth: 0.85,
    drawers: 1,
    doors: 2,
    countertop: true,
    linkedDoors: true,
  },
  whiteMat,
);
island.position.set(-0.2, 0, 0.25);
island.userData = {layer: 'island'};
scene.add(island);

// Countertop accent slab on island
const islandTop = new THREE.Mesh(
  new THREE.Architecture.SlabGeometry({width: 1.6, depth: 0.95, thickness: 0.035}),
  stoneMat,
);
islandTop.name = 'N1_IslandCountertop';
islandTop.position.set(-0.2, 0.935, 0.25);
islandTop.userData = {layer: 'island'};
scene.add(islandTop);

scene.userData.threeLive = {
  bookmarks: [
    {name: 'overview', mode: 'orbit', eye: [2.2, 1.65, 2.4], target: [-0.2, 0.9, -0.8]},
    {name: 'island', mode: 'walk', eye: [1.4, 1.3, 1.5], target: [-0.2, 0.85, 0.25]},
    {name: 'sink', mode: 'walk', eye: [-0.4, 1.45, -0.3], target: [-0.4, 0.95, -1.7]},
  ],
};
