// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture I2 (Conveyor & Robot Pick-and-Place Cell): belt conveyor with side guides,
// tote looping infeed -> outfeed, guard fence with an interactive hinged access gate,
// buffer pallet rack, and a host-resolved URDF robot placeholder (`userData.asset`).

const frameMat = new THREE.MeshStandardMaterial({color: 0x475569, metalness: 0.65, roughness: 0.4});
const safetyMat = new THREE.MeshStandardMaterial({color: 0xfacc15, metalness: 0.25, roughness: 0.45});
const meshMat = new THREE.MeshStandardMaterial({color: 0x1f2937, metalness: 0.4, roughness: 0.5});
const toteMat = new THREE.MeshStandardMaterial({color: 0x0284c7, metalness: 0.15, roughness: 0.5});
const placeholderMat = new THREE.MeshStandardMaterial({color: 0xf97316, metalness: 0.4, roughness: 0.45});

const BELT_TOP = 0.82;
const CONV_LEN = 3.2;
const TOTE = [0.42, 0.24, 0.36];

const conveyor = new THREE.Mesh(
  new THREE.Industrial.ConveyorGeometry({
    kind: 'belt',
    length: CONV_LEN,
    width: 0.62,
    height: BELT_TOP,
    sideGuides: true,
  }),
  frameMat,
);
conveyor.name = 'I2_MainConveyor';
conveyor.userData = {layer: 'conveyor', infeedX: -CONV_LEN * 0.5, outfeedX: CONV_LEN * 0.5};
scene.add(conveyor);

// Guard fence along +Z with a 0.9 m access opening closed by a hinged gate.
const FENCE_Z = 0.85;
const GATE_W = 0.9;
const fence = new THREE.Mesh(
  new THREE.Industrial.SafetyBarrierGeometry({kind: 'guardrail-double', length: 2.4, height: 1.15}),
  safetyMat,
);
fence.name = 'I2_SafetyFence';
fence.position.set(-0.5, 0, FENCE_Z);
fence.userData = {layer: 'safety'};
scene.add(fence);

const gate = new THREE.Group();
gate.name = 'I2_GuardGate';
gate.position.set(0.82, 0, FENCE_Z); // hinge just past the fence end post baseplate
const gatePanel = new THREE.Mesh(new THREE.BoxGeometry(GATE_W, 1.0, 0.03), meshMat);
gatePanel.name = 'I2_GuardGate_Panel';
gatePanel.position.set(GATE_W * 0.5, 0.6, 0);
gate.add(gatePanel);
const gateRail = new THREE.Mesh(new THREE.BoxGeometry(GATE_W, 0.05, 0.05), safetyMat);
gateRail.name = 'I2_GuardGate_TopRail';
gateRail.position.set(GATE_W * 0.5, 1.12, 0);
gate.add(gateRail);
const s45 = Math.SQRT1_2;
gate.userData = {
  layer: 'safety',
  interlock: 'gate-switch',
  // Select swings the gate 90 degrees outward (-Y rotation opens toward +Z).
  interactivity: {
    onSelect: [{action: 'toggleTransform', property: 'rotation', to: [0, -s45, 0, s45], duration: 0.45}],
  },
};
scene.add(gate);

const rack = new THREE.Mesh(
  new THREE.Industrial.PalletRackGeometry({bays: 2, levels: 2, bayWidth: 1.2, depth: 0.8, height: 2.1}),
  frameMat,
);
rack.name = 'I2_BufferRack';
rack.position.set(-1.6, 0, -1.5);
rack.userData = {layer: 'storage'};
scene.add(rack);

// Host-resolved URDF robot (AssetResolver / CLI --asset-dir). The box is the visible
// placeholder footprint until the host splices the approved GLB.
const robotPlaceholder = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.35, 0.55), placeholderMat);
robotPlaceholder.name = 'I2_RobotArm_URDF';
robotPlaceholder.position.set(0.6, 0.675, -0.85);
robotPlaceholder.userData = {
  layer: 'robotics',
  reachRadius: 1.3,
  asset: {id: 'urdf-6dof-arm', fit: 'contain', anchor: 'bottom', provenance: 'vendored-test-fixture', license: 'Apache-2.0'},
};
scene.add(robotPlaceholder);

const tote = new THREE.Mesh(new THREE.BoxGeometry(TOTE[0], TOTE[1], TOTE[2]), toteMat);
tote.name = 'I2_MovingTote';
const TOTE_Y = BELT_TOP + TOTE[1] * 0.5;
const X0 = -CONV_LEN * 0.5 + TOTE[0] * 0.5;
const X1 = CONV_LEN * 0.5 - TOTE[0] * 0.5;
tote.position.set(X0, TOTE_Y, 0);
tote.userData = {layer: 'payload', sku: 'TOTE-042'};
scene.add(tote);

// Constant belt speed infeed -> outfeed over the 4 s loop (t = 0 matches the authored pose).
// The final keyframe lands on the outfeed (no `%` wrap), so looping restarts cleanly at
// the infeed instead of interpolating a backward sweep through the last frame.
const LOOP_S = 4.0;
scene.userData.animate = (t) => {
  const u = Math.max(0, Math.min(1, t / LOOP_S));
  tote.position.set(X0 + u * (X1 - X0), TOTE_Y, 0);
};
scene.userData.animationDuration = LOOP_S;
scene.userData.animationFps = 12;

scene.userData.threeLive = {
  bookmarks: [
    {name: 'Cell', eye: [3.2, 2.4, 3.4], target: [0, 0.8, -0.3]},
    {name: 'Gate', eye: [1.2, 1.5, 2.6], target: [1.2, 0.8, FENCE_Z]},
  ],
};
