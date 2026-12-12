// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture E2 (Breadboard Teaching Circuit): power + LED output stage of a 555 circuit on a
// solderless breadboard stand-in (the RA/RB/C timing network is intentionally omitted).
// A DIP-8 NE555 straddles the center channel; an axial 330 ohm resistor (built from
// primitives: the kit has no axial THT resistor), a domed LED, and arched jumper wires
// (TubeGeometry) sit on the 2.54 mm grid using real tie-strip connectivity: holes in the
// same column on the same side of the channel (rows 1..5 north, -2..-6 south) are one
// node; rails are rows +8 (VCC) and -9 (GND). Step-by-step assembly animation drops the
// parts in order: IC -> resistor -> LED -> wires.

const boardMat = new THREE.MeshStandardMaterial({color: 0xf8fafc, metalness: 0.05, roughness: 0.65});
const holeMat = new THREE.MeshStandardMaterial({color: 0x475569, roughness: 0.9});
const icMat = new THREE.MeshStandardMaterial({color: 0x1e293b, metalness: 0.25, roughness: 0.45});
const resistorMat = new THREE.MeshStandardMaterial({color: 0xd6b88a, roughness: 0.6});
const leadMat = new THREE.MeshStandardMaterial({color: 0xcbd5e1, metalness: 0.9, roughness: 0.25});
const ledMat = new THREE.MeshStandardMaterial({color: 0xef4444, emissive: new THREE.Color(0.9, 0.05, 0.05), emissiveIntensity: 0.6, transparent: true, opacity: 0.9});
const redWireMat = new THREE.MeshStandardMaterial({color: 0xef4444, roughness: 0.45});
const blackWireMat = new THREE.MeshStandardMaterial({color: 0x111827, roughness: 0.45});
const yellowWireMat = new THREE.MeshStandardMaterial({color: 0xeab308, roughness: 0.45});

const P = 0.00254; // hole pitch
const BB = {width: 0.0825, depth: 0.055, thickness: 0.0085};
const TOP = BB.thickness;
// Hole grid helper: column c (x), row r (z); row 0 is the center channel's north edge.
const hole = (c, r) => [(c - 15) * P, TOP, r * P];

const breadboard = new THREE.Mesh(new THREE.BoxGeometry(BB.width, BB.thickness, BB.depth), boardMat);
breadboard.name = 'E2_Breadboard';
breadboard.position.set(0, BB.thickness * 0.5, 0);
breadboard.userData = {layer: 'board', pitchMm: 2.54, columns: 30, rows: 10};
scene.add(breadboard);

// Center channel + a few dozen tie-point holes as visual reference (not every hole).
const channel = new THREE.Mesh(new THREE.BoxGeometry(BB.width - 0.004, 0.0004, 0.002), holeMat);
channel.name = 'E2_CenterChannel';
channel.position.set(0, TOP + 0.0002, -0.5 * P);
channel.userData = {layer: 'board'};
scene.add(channel);

// NE555 DIP-8 straddling the channel. The kit authors DIP bodies with the pin rows along Z,
// so rotate 90 deg to run them along the breadboard columns (X).
// Pins 1..4 (GND, TRIG, OUT, RESET) south row r = -2, columns IC_C..IC_C+3;
// pins 8..5 (VCC, DISCH, THRES, CTRL) north row r = 1, columns IC_C..IC_C+3.
const ic = new THREE.Mesh(new THREE.Electronics.IcPackageGeometry({preset: 'DIP-8', origin: 'board'}), icMat);
ic.name = 'E2_TimerIC_U1';
ic.rotation.y = Math.PI * 0.5;
const IC_C = 14; // column of pin 1..4 span center
const IC_POS = [(IC_C + 1.5 - 15) * P, TOP, -0.5 * P];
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

// Axial resistor R1 (330 ohm): U1 pin 3 (OUT) strip -> LED anode strip, 4 holes long.
function axialResistor(name, a, b) {
  const g = new THREE.Group();
  g.name = name;
  const len = Math.hypot(b[0] - a[0], b[2] - a[2]);
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.0063, 16), resistorMat);
  body.name = `${name}_Body`;
  body.rotation.z = Math.PI * 0.5;
  body.position.set(0, 0.003, 0);
  g.add(body);
  for (const sx of [-1, 1]) {
    const lead = new THREE.Mesh(new THREE.CylinderGeometry(0.0003, 0.0003, len * 0.5 - 0.003, 8), leadMat);
    lead.name = `${name}_Lead${sx < 0 ? 'A' : 'B'}`;
    lead.rotation.z = Math.PI * 0.5;
    lead.position.set(sx * (len * 0.25 + 0.0015), 0.003, 0);
    g.add(lead);
  }
  g.position.set((a[0] + b[0]) * 0.5, TOP, (a[2] + b[2]) * 0.5);
  g.rotation.y = -Math.atan2(b[2] - a[2], b[0] - a[0]);
  return g;
}
const r1A = hole(IC_C + 2, -4);
const r1B = hole(IC_C + 6, -4);
const resistor = axialResistor('E2_Resistor_R1', r1A, r1B);
resistor.userData = {layer: 'components', designator: 'R1', value: '330 ohm', nets: ['NET_OUT', 'NET_LED_A']};
scene.add(resistor);

// LED D1 (domed 5 mm): anode in column IC_C+6 (R1 strip), cathode in column IC_C+7.
const led = new THREE.Mesh(new THREE.Electronics.DiscreteComponentGeometry({kind: 'led-domed', diameter: 0.005, origin: 'board'}), ledMat);
led.name = 'E2_LED_D1';
const ledPos = hole(IC_C + 6.5, -5);
led.position.set(ledPos[0], TOP, ledPos[2]);
led.userData = {layer: 'components', designator: 'D1', color: 'red', anode: 'NET_LED_A', cathode: 'GND'};
scene.add(led);

// Arched jumper wires between hole pairs.
// `lift` raises the arch to clear the IC body for wires that cross the channel.
function jumper(name, a, b, mat, net, lift = 0.004) {
  const mid = [(a[0] + b[0]) * 0.5, TOP + Math.max(lift, 0.25 * Math.hypot(b[0] - a[0], b[2] - a[2])), (a[2] + b[2]) * 0.5];
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(a[0], TOP - 0.002, a[2]),
    new THREE.Vector3(a[0], TOP + 0.002, a[2]),
    new THREE.Vector3(mid[0], mid[1], mid[2]),
    new THREE.Vector3(b[0], TOP + 0.002, b[2]),
    new THREE.Vector3(b[0], TOP - 0.002, b[2]),
  ]);
  const wire = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.0005, 6, false), mat);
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
