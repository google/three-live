// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture E2 (Breadboard Teaching Circuit): Prototyping board, DIP IC,
// discrete LED/resistor components, colored jumper wires, and step-by-step assembly.

const boardMat = new THREE.MeshStandardMaterial({
  color: 0xf8fafc,
  metalness: 0.05,
  roughness: 0.65,
});
const icMat = new THREE.MeshStandardMaterial({
  color: 0x1e293b,
  metalness: 0.25,
  roughness: 0.45,
});
const resistorMat = new THREE.MeshStandardMaterial({
  color: 0xd97706,
  metalness: 0.2,
  roughness: 0.5,
});
const redWireMat = new THREE.MeshStandardMaterial({
  color: 0xef4444,
  metalness: 0.1,
  roughness: 0.45,
});
const blueWireMat = new THREE.MeshStandardMaterial({
  color: 0x3b82f6,
  metalness: 0.1,
  roughness: 0.45,
});

const breadboard = new THREE.Mesh(
  new THREE.Electronics.PcbBoardGeometry({
    width: 0.085,
    depth: 0.055,
    thickness: 0.008,
  }),
  boardMat,
);
breadboard.name = 'E2_Breadboard';
breadboard.position.set(0, 0.004, 0);
breadboard.userData = {layer: 'board'};
scene.add(breadboard);

const ic = new THREE.Mesh(
  new THREE.Electronics.IcPackageGeometry({
    package: 'DIP-8',
    origin: 'board',
  }),
  icMat,
);
ic.name = 'E2_TimerIC_U1';
ic.position.set(-0.01, 0.008, 0);
ic.userData = {
  layer: 'components',
  designator: 'U1',
  part: 'NE555',
  pinLabels: ['GND', 'TRIG', 'OUT', 'RESET', 'CTRL', 'THRES', 'DISCH', 'VCC'],
};
scene.add(ic);

const resistor = new THREE.Mesh(
  new THREE.Electronics.DiscreteComponentGeometry({
    kind: 'resistor',
  }),
  resistorMat,
);
resistor.name = 'E2_Resistor_R1';
resistor.position.set(0.018, 0.011, 0);
resistor.userData = {layer: 'components', designator: 'R1', value: '330 Ohm'};
scene.add(resistor);

const wireVcc = new THREE.Mesh(
  new THREE.BoxGeometry(0.022, 0.002, 0.002),
  redWireMat,
);
wireVcc.name = 'E2_Jumper_VCC';
wireVcc.position.set(-0.01, 0.013, -0.016);
wireVcc.userData = {layer: 'wires', net: 'VCC_5V'};
scene.add(wireVcc);

const wireGnd = new THREE.Mesh(
  new THREE.BoxGeometry(0.022, 0.002, 0.002),
  blueWireMat,
);
wireGnd.name = 'E2_Jumper_GND';
wireGnd.position.set(-0.01, 0.013, 0.016);
wireGnd.userData = {layer: 'wires', net: 'GND'};
scene.add(wireGnd);

// Step-by-step assembly drop-in animation.
scene.userData.animate = (t) => {
  const dropIc = Math.max(0, 1 - t * 2);
  const dropRes = Math.max(0, 1 - Math.max(0, t - 0.5) * 2);
  ic.position.y = 0.008 + dropIc * 0.03;
  resistor.position.y = 0.011 + dropRes * 0.03;
};
scene.userData.animationDuration = 1.5;
scene.userData.animationFps = 10;
