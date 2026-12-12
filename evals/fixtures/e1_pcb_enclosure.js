// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture E1 (tscircuit MCU Board in Parametric Enclosure): Electronics enclosure,
// standoffs, pin header, heatsink, host-resolved tscircuit PCB GLB placeholder,
// copper-layer metadata, net/pin extras, and explode offsets.

const enclosureMat = new THREE.MeshStandardMaterial({
  color: 0x1e293b,
  metalness: 0.35,
  roughness: 0.52,
});
const aluminumMat = new THREE.MeshStandardMaterial({
  color: 0xcbd5e1,
  metalness: 0.85,
  roughness: 0.28,
});
const goldMat = new THREE.MeshStandardMaterial({
  color: 0xeab308,
  metalness: 0.9,
  roughness: 0.22,
});
const pcbPlaceholderMat = new THREE.MeshStandardMaterial({
  color: 0x15803d,
  metalness: 0.2,
  roughness: 0.45,
});

const enclosure = new THREE.Mesh(
  new THREE.Electronics.EnclosureGeometry({
    width: 0.11,
    depth: 0.085,
    height: 0.036,
    wallThickness: 0.003,
  }),
  enclosureMat,
);
enclosure.name = 'E1_EnclosureBase';
enclosure.position.set(0, 0, 0);
enclosure.userData = {layer: 'enclosure', xr: {explode: [0, -0.04, 0]}};
scene.add(enclosure);

const standoffGeom = new THREE.Electronics.StandoffSpacerGeometry({
  height: 0.008,
  outerRadius: 0.003,
  innerRadius: 0.0015,
});
const standoffOffsets = [
  [-0.042, 0.003, -0.03],
  [0.042, 0.003, -0.03],
  [-0.042, 0.003, 0.03],
  [0.042, 0.003, 0.03],
];
for (let i = 0; i < standoffOffsets.length; i++) {
  const [sx, sy, sz] = standoffOffsets[i];
  const st = new THREE.Mesh(standoffGeom, aluminumMat);
  st.name = `E1_Standoff_${i}`;
  st.position.set(sx, sy, sz);
  st.userData = {layer: 'hardware', xr: {explode: [0, -0.015, 0]}};
  scene.add(st);
}

// Host-resolved tscircuit microcontroller board GLB placeholder.
const board = new THREE.Mesh(
  new THREE.BoxGeometry(0.095, 0.0016, 0.07),
  pcbPlaceholderMat,
);
board.name = 'E1_TscircuitBoard';
board.position.set(0, 0.012, 0);
board.userData = {
  layer: 'F.Cu',
  boardThicknessMm: 1.6,
  nets: ['VCC_3V3', 'GND', 'SPI_SCK', 'SPI_MOSI'],
  asset: {
    id: 'tscircuit-mcu-board',
    fit: 'contain',
    anchor: 'center',
    provenance: 'tscircuit',
    license: 'MIT',
  },
  xr: {explode: [0, 0.015, 0]},
};
scene.add(board);

const header = new THREE.Mesh(
  new THREE.Electronics.PinHeaderGeometry({
    pins: 8,
    rows: 2,
    pitch: 0.00254,
  }),
  goldMat,
);
header.name = 'E1_GpioHeader_J1';
header.position.set(0, 0.013, -0.028);
header.userData = {
  layer: 'F.Cu',
  designator: 'J1',
  net: 'VCC_3V3',
  xr: {explode: [0, 0.04, 0]},
};
scene.add(header);

const heatsink = new THREE.Mesh(
  new THREE.Electronics.HeatsinkGeometry({
    width: 0.022,
    depth: 0.022,
    height: 0.012,
    fins: 6,
  }),
  aluminumMat,
);
heatsink.name = 'E1_McuHeatsink';
heatsink.position.set(0, 0.016, 0);
heatsink.userData = {layer: 'thermal', xr: {explode: [0, 0.065, 0]}};
scene.add(heatsink);
