// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture I2 (Conveyor & Robot Pick-and-Place Cell): Conveyor belt, safety
// barrier, pallet rack, URDF robot placeholder (`userData.asset`), and moving tote.

const frameMat = new THREE.MeshStandardMaterial({
  color: 0x475569,
  metalness: 0.65,
  roughness: 0.4,
});
const safetyMat = new THREE.MeshStandardMaterial({
  color: 0xfacc15,
  metalness: 0.25,
  roughness: 0.45,
});
const toteMat = new THREE.MeshStandardMaterial({
  color: 0x0284c7,
  metalness: 0.15,
  roughness: 0.5,
});
const placeholderMat = new THREE.MeshStandardMaterial({
  color: 0xf97316,
  metalness: 0.4,
  roughness: 0.45,
});

const conveyor = new THREE.Mesh(
  new THREE.Industrial.ConveyorGeometry({
    length: 3.2,
    width: 0.62,
    height: 0.82,
  }),
  frameMat,
);
conveyor.name = 'I2_MainConveyor';
conveyor.position.set(0, 0, 0);
conveyor.userData = {layer: 'conveyor'};
scene.add(conveyor);

const barrier = new THREE.Mesh(
  new THREE.Industrial.SafetyBarrierGeometry({
    length: 3.4,
    height: 1.15,
  }),
  safetyMat,
);
barrier.name = 'I2_SafetyGuard';
barrier.position.set(0, 0, 0.95);
barrier.userData = {
  layer: 'safety',
  xr: {tap: {toggle: 'rotateY', angle: 85, duration: 0.45}},
};
scene.add(barrier);

const rack = new THREE.Mesh(
  new THREE.Industrial.PalletRackGeometry({
    bays: 2,
    levels: 2,
    bayWidth: 1.2,
    depth: 0.8,
    height: 2.1,
  }),
  frameMat,
);
rack.name = 'I2_BufferRack';
rack.position.set(-1.3, 0, -1.25);
rack.userData = {layer: 'storage'};
scene.add(rack);

// Host-resolved URDF robot arm placeholder (resolved via AssetResolver / --asset-dir).
const robotPlaceholder = new THREE.Mesh(
  new THREE.BoxGeometry(0.55, 1.35, 0.55),
  placeholderMat,
);
robotPlaceholder.name = 'I2_RobotArm_URDF';
robotPlaceholder.position.set(0.35, 0.675, -0.95);
robotPlaceholder.userData = {
  layer: 'robotics',
  asset: {
    id: 'urdf-6dof-arm',
    fit: 'contain',
    anchor: 'bottom',
    provenance: 'urdf-loader',
    license: 'Apache-2.0',
  },
};
scene.add(robotPlaceholder);

const tote = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.24, 0.36), toteMat);
tote.name = 'I2_MovingTote';
tote.position.set(-1.2, 0.96, 0);
tote.userData = {layer: 'payload', sku: 'TOTE-042'};
scene.add(tote);

scene.userData.animate = (t) => {
  const u = (t % 2.0) / 2.0;
  tote.position.set(-1.3 + u * 2.6, 0.96, 0);
};
scene.userData.animationDuration = 2.0;
scene.userData.animationFps = 12;
