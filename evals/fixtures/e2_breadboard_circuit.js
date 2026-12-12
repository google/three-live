// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture E2 (Breadboard Teaching Circuit): power + LED output stage of a 555 circuit on a
// parametric THREE.Electronics.BreadboardGeometry (the RA/RB/C timing network is omitted).
// A DIP-8 NE555 straddles the center channel; an axial 330 ohm resistor
// (DiscreteComponentGeometry kind='axial-resistor' with Orange-Orange-Brown-Gold bands),
// a domed LED, and arched jumper wires (WireHarnessGeometry) sit on the 2.54 mm grid using
// real tie-strip connectivity: holes in the same column on the same side of the channel
// (rows 1..5 north, -2..-6 south) are one node; rails are rows +8 (VCC) and -9 (GND).
// Step-by-step assembly animation drops the parts in order: IC -> resistor -> LED -> wires.

const boardMat = new THREE.MeshStandardMaterial({color: 0xf8fafc, metalness: 0.05, roughness: 0.65});
const icMat = new THREE.MeshStandardMaterial({color: 0x1e293b, metalness: 0.25, roughness: 0.45});
const resistorMat = new THREE.MeshStandardMaterial({color: 0xd6b88a, roughness: 0.6});
const leadMat = new THREE.MeshStandardMaterial({color: 0xcbd5e1, metalness: 0.9, roughness: 0.25});
const bandOrangeMat = new THREE.MeshStandardMaterial({color: 0xf97316, roughness: 0.45});
const bandBrownMat = new THREE.MeshStandardMaterial({color: 0x78350f, roughness: 0.45});
const bandGoldMat = new THREE.MeshStandardMaterial({color: 0xd97706, metalness: 0.8, roughness: 0.3});
const ledMat = new THREE.MeshStandardMaterial({color: 0xef4444, emissive: new THREE.Color(0.9, 0.05, 0.05), emissiveIntensity: 0.6, transparent: true, opacity: 0.9});
const redWireMat = new THREE.MeshStandardMaterial({color: 0xef4444, roughness: 0.45});
const blackWireMat = new THREE.MeshStandardMaterial({color: 0x111827, roughness: 0.45});
const yellowWireMat = new THREE.MeshStandardMaterial({color: 0xeab308, roughness: 0.45});

const bbGeom = new THREE.Electronics.BreadboardGeometry({
  columns: 30,
  rowsPerSide: 5,
  powerRails: true,
  origin: 'floor',
});
const P = bbGeom.userData.pitch;
const TOP = bbGeom.userData.topY;
const hole = (c, r) => bbGeom.hole(c, r);

const breadboard = new THREE.Mesh(bbGeom, boardMat);
breadboard.name = 'E2_Breadboard';
breadboard.userData = {layer: 'board', pitchMm: 2.54, columns: 30, rows: 10};
scene.add(breadboard);

// NE555 DIP-8 straddling the channel. The kit authors DIP bodies with the pin rows along Z,
// so rotate 90 deg to run them along the breadboard columns (X).
// Pins 1..4 (GND, TRIG, OUT, RESET) south row r = -2, columns IC_C..IC_C+3;
// pins 8..5 (VCC, DISCH, THRES, CTRL) north row r = 1, columns IC_C..IC_C+3.
const ic = new THREE.Mesh(new THREE.Electronics.IcPackageGeometry({preset: 'DIP-8', origin: 'board'}), icMat);
ic.name = 'E2_TimerIC_U1';
ic.rotation.y = Math.PI * 0.5;
const IC_C = 14; // column of pin 1..4 span center
const IC_POS = hole(IC_C + 1.5, -0.5);
ic.position.set(IC_POS[0], IC_POS[1], IC_POS[2]);
ic.userData = {
  layer: 'components',
  designator: 'U1',
  part: 'NE555',
  package: 'DIP-8',
  pinLabels: ['GND', 'TRIG', 'OUT', 'RESET', 'CTRL', 'THRES', 'DISCH', 'VCC'],
  pinHoles: {
    1: [IC_C, -2], 2: [IC_C + 1, -2], 3: [IC_C + 2, -2], 4: [IC_C + 3, -2],
    5: [IC_C + 3, 1], 6: [IC_C + 2, 1], 7: [IC_C + 1, 1], 8: [IC_C, 1],
  },
};
scene.add(ic);

// Axial resistor R1 (330 ohm = Orange-Orange-Brown-Gold): U1 pin 3 (OUT) strip -> LED anode strip, 4 holes long.
const r1A = hole(IC_C + 2, -4);
const r1B = hole(IC_C + 6, -4);
const r1Len = Math.hypot(r1B[0] - r1A[0], r1B[2] - r1A[2]);
const resistor = new THREE.Mesh(
  new THREE.Electronics.DiscreteComponentGeometry({
    kind: 'axial-resistor',
    leadPitch: r1Len,
    bands: 4,
    origin: 'board',
  }),
  [resistorMat, leadMat, bandOrangeMat, bandOrangeMat, bandBrownMat, bandGoldMat],
);
resistor.name = 'E2_Resistor_R1';
resistor.position.set((r1A[0] + r1B[0]) * 0.5, TOP, (r1A[2] + r1B[2]) * 0.5);
resistor.rotation.y = -Math.atan2(r1B[2] - r1A[2], r1B[0] - r1A[0]);
resistor.userData = {layer: 'components', designator: 'R1', value: '330 ohm', nets: ['NET_OUT', 'NET_LED_A']};
scene.add(resistor);

// LED D1 (domed 5 mm): anode in column IC_C+6 (R1 strip), cathode in column IC_C+7.
const led = new THREE.Mesh(new THREE.Electronics.DiscreteComponentGeometry({kind: 'led-domed', diameter: 0.005, origin: 'board'}), ledMat);
led.name = 'E2_LED_D1';
const ledPos = hole(IC_C + 6.5, -5);
led.position.set(ledPos[0], TOP, ledPos[2]);
led.userData = {layer: 'components', designator: 'D1', color: 'red', anode: 'NET_LED_A', cathode: 'GND'};
scene.add(led);

// Arched jumper wires routed via THREE.Electronics.WireHarnessGeometry.
function jumper(name, a, b, mat, net, lift = 0.004) {
  const wire = new THREE.Mesh(
    new THREE.Electronics.WireHarnessGeometry({
      from: a,
      to: b,
      archHeight: lift,
      radius: 0.0005,
      pinDepth: 0.002,
    }),
    mat,
  );
  wire.name = name;
  wire.userData = {layer: 'wires', net, from: a, to: b};
  return wire;
}
const IC_CLEAR = 0.0095; // arch apex above board top that clears the DIP body
const wires = [
  jumper('E2_Jumper_VCC', hole(IC_C, 3), hole(IC_C, 8), redWireMat, 'VCC_5V'),
  jumper('E2_Jumper_GND', hole(IC_C, -4), hole(IC_C, -9), blackWireMat, 'GND'),
  jumper('E2_Jumper_RESET', hole(IC_C + 3, -5), hole(IC_C + 4, 8), redWireMat, 'VCC_5V', IC_CLEAR),
  jumper('E2_Jumper_TRIG_THRES', hole(IC_C + 1, -5), hole(IC_C + 2, 3), yellowWireMat, 'NET_TIMING', IC_CLEAR),
  jumper('E2_Jumper_LED_GND', hole(IC_C + 7, -3), hole(IC_C + 7, -9), blackWireMat, 'GND'),
];
const wireGroup = new THREE.Group();
wireGroup.name = 'E2_Wires';
wireGroup.userData = {layer: 'wires'};
for (const w of wires) wireGroup.add(w);
scene.add(wireGroup);

// Step-by-step assembly: each part drops 30 mm into place during its own quarter.
const DROP = 0.03;
const step = (t, i) => Math.max(0, Math.min(1, t * 4 - i)); // 0..1 progress of step i over [0,1]
const ease = (u) => u * u * (3 - 2 * u);
scene.userData.animate = (t) => {
  const u = t / 2.0; // 2 s total
  ic.position.y = TOP + DROP * (1 - ease(step(u, 0)));
  resistor.position.y = TOP + DROP * (1 - ease(step(u, 1)));
  led.position.y = TOP + DROP * (1 - ease(step(u, 2)));
  wireGroup.position.y = DROP * (1 - ease(step(u, 3)));
};
scene.userData.animationDuration = 2.0;
scene.userData.animationFps = 12;
