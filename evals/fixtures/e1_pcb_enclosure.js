// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture E1 (MCU Board in Parametric Enclosure): kit enclosure base + lid, M3 standoffs
// on the board's mounting holes, and a host-resolved tscircuit board placeholder
// (`userData.asset`). Until the host splices the tscircuit GLB, the placeholder is a
// stand-in 1.6 mm PCB with per-layer groups (F.Cu / B.Cu / F.SilkS) and net/pin `extras`,
// i.e. the metadata shape the tscircuit -> extras bridge is expected to emit.

const enclosureMat = new THREE.MeshStandardMaterial({color: 0x1e293b, metalness: 0.35, roughness: 0.52});
const lidMat = new THREE.MeshStandardMaterial({color: 0x334155, metalness: 0.3, roughness: 0.5, transparent: true, opacity: 0.6});
const brassMat = new THREE.MeshStandardMaterial({color: 0xc9a227, metalness: 0.9, roughness: 0.3});
const fr4Mat = new THREE.MeshStandardMaterial({color: 0x15803d, metalness: 0.15, roughness: 0.55});
const copperMat = new THREE.MeshStandardMaterial({color: 0xd4a017, metalness: 0.9, roughness: 0.25});
const silkMat = new THREE.MeshStandardMaterial({color: 0xf8fafc, roughness: 0.8});
const goldMat = new THREE.MeshStandardMaterial({color: 0xeab308, metalness: 0.9, roughness: 0.22});

const ENC = {width: 0.11, depth: 0.085, height: 0.03, wall: 0.0025};
const BOARD = {width: 0.095, depth: 0.07, thickness: 0.0016, holeInset: 0.0045};
const STANDOFF_LEN = 0.006;
const FLOOR_TOP = ENC.wall;
const BOARD_Y = FLOOR_TOP + STANDOFF_LEN + BOARD.thickness * 0.5; // board mid-plane
const BOARD_TOP = BOARD_Y + BOARD.thickness * 0.5;

const enclosure = new THREE.Mesh(
  new THREE.Electronics.EnclosureGeometry({
    part: 'base',
    width: ENC.width,
    depth: ENC.depth,
    height: ENC.height,
    wallThickness: ENC.wall,
    pcbStandoffs: false,
    panelCutouts: [{face: 'front', x: 0, y: 0.012, width: 0.012, height: 0.006}],
  }),
  enclosureMat,
);
enclosure.name = 'E1_EnclosureBase';
enclosure.userData = {layer: 'enclosure', xr: {explode: {offset: [0, -0.03, 0]}}};
scene.add(enclosure);

const lid = new THREE.Mesh(
  new THREE.Electronics.EnclosureGeometry({part: 'lid', width: ENC.width, depth: ENC.depth, height: ENC.height, wallThickness: ENC.wall}),
  lidMat,
);
lid.name = 'E1_EnclosureLid';
lid.position.set(0, ENC.height, 0);
lid.userData = {layer: 'enclosure', xr: {explode: {offset: [0, 0.06, 0]}}};
scene.add(lid);

// Mounting holes (board-local x/z) shared by the PCB and the standoffs.
const hx = BOARD.width * 0.5 - BOARD.holeInset;
const hz = BOARD.depth * 0.5 - BOARD.holeInset;
const holes = [[-hx, -hz], [hx, -hz], [-hx, hz], [hx, hz]];
holes.forEach(([x, z], i) => {
  const st = new THREE.Mesh(
    new THREE.Electronics.StandoffSpacerGeometry({shape: 'hex', thread: 'M3', length: STANDOFF_LEN, origin: 'floor'}),
    brassMat,
  );
  st.name = `E1_Standoff_${i}`;
  st.position.set(x, FLOOR_TOP, z);
  st.userData = {layer: 'hardware', thread: 'M3', xr: {explode: {offset: [0, -0.012, 0]}}};
  scene.add(st);
});

// --- tscircuit board placeholder (stand-in until the host resolves the GLB) ---
const board = new THREE.Group();
board.name = 'E1_TscircuitBoard';
board.position.set(0, BOARD_Y, 0);
board.userData = {
  layer: 'pcb',
  boardThicknessMm: 1.6,
  asset: {id: 'tscircuit-mcu-board', fit: 'none', anchor: 'center', provenance: 'tscircuit', license: 'MIT'},
  xr: {explode: {offset: [0, 0.02, 0]}},
};
scene.add(board);

const substrate = new THREE.Mesh(
  new THREE.Electronics.PcbBoardGeometry({
    width: BOARD.width,
    depth: BOARD.depth,
    thickness: BOARD.thickness,
    holes: holes.map(([x, z]) => ({x, z, diameter: 0.0032})),
  }),
  fr4Mat,
);
substrate.name = 'E1_Board_Substrate';
substrate.userData = {layer: 'pcb'};
board.add(substrate);

// Header J1: 2x4, 2.54 mm pitch; pin positions/nets are exported for net highlighting.
const PITCH = 0.00254;
const J1_POS = [0, -0.026];
const header = new THREE.Mesh(new THREE.Electronics.PinHeaderGeometry({rows: 2, cols: 4, pitch: PITCH}), goldMat);
header.name = 'E1_Header_J1';
header.position.set(J1_POS[0], BOARD.thickness * 0.5, J1_POS[1]);
const j1Nets = ['VCC_3V3', 'GND', 'SPI_SCK', 'SPI_MOSI', 'SPI_MISO', 'SPI_CS', 'GND', 'VCC_3V3'];
header.userData = {
  layer: 'F.Cu',
  designator: 'J1',
  pins: j1Nets.map((net, k) => {
    const col = k % 4;
    const row = Math.floor(k / 4);
    return {id: `J1.${k + 1}`, net, position: [J1_POS[0] + (col - 1.5) * PITCH, BOARD_TOP, J1_POS[1] + (row - 0.5) * PITCH]};
  }),
};
board.add(header);

// Copper layers: one top-side trace per J1 signal net + a bottom ground pour.
const fCu = new THREE.Group();
fCu.name = 'E1_Layer_F.Cu';
fCu.userData = {layer: 'F.Cu'};
board.add(fCu);
['SPI_SCK', 'SPI_MOSI', 'SPI_MISO', 'SPI_CS'].forEach((net, i) => {
  const trace = new THREE.Mesh(new THREE.BoxGeometry(0.0003, 0.000035, 0.03), copperMat);
  trace.name = `E1_Trace_${net}`;
  trace.position.set((i - 1.5) * PITCH, BOARD.thickness * 0.5 + 0.0000175, J1_POS[1] + 0.017);
  trace.userData = {layer: 'F.Cu', net};
  fCu.add(trace);
});
const bCu = new THREE.Mesh(new THREE.BoxGeometry(BOARD.width - 0.004, 0.000035, BOARD.depth - 0.004), copperMat);
bCu.name = 'E1_Layer_B.Cu_GND';
bCu.position.set(0, -BOARD.thickness * 0.5 - 0.0000175, 0);
bCu.userData = {layer: 'B.Cu', net: 'GND'};
board.add(bCu);
const silk = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.00002, 0.0015), silkMat);
silk.name = 'E1_Silk_J1';
silk.position.set(J1_POS[0], BOARD.thickness * 0.5 + 0.00005, J1_POS[1] + 0.005);
silk.userData = {layer: 'F.SilkS', text: 'J1 SPI'};
board.add(silk);

scene.userData.bookmarks = [
  {name: 'Enclosure', position: [0.16, 0.13, 0.18], target: [0, 0.015, 0]},
  {name: 'Header J1', position: [0.03, 0.05, 0.02], target: [0, BOARD_TOP, -0.026]},
];
