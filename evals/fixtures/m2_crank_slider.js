// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture M2 (Crank-Slider Mechanism): Rotating crank, connecting rod,
// guided piston slider, bearing, and closed-form kinematic animation.

const steelMat = new THREE.MeshStandardMaterial({
  color: 0x94a3b8,
  metalness: 0.85,
  roughness: 0.28,
});
const crankMat = new THREE.MeshStandardMaterial({
  color: 0xd97706,
  metalness: 0.78,
  roughness: 0.3,
});
const pistonMat = new THREE.MeshStandardMaterial({
  color: 0x38bdf8,
  metalness: 0.65,
  roughness: 0.32,
});
const baseMat = new THREE.MeshStandardMaterial({
  color: 0x334155,
  metalness: 0.4,
  roughness: 0.55,
});

const crankRadius = 0.08;
const rodLength = 0.24;

const base = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.03, 0.14), baseMat);
base.name = 'M2_BasePlate';
base.position.set(0.16, 0.015, 0);
base.userData = {layer: 'frame', xr: {explode: [0, -0.06, 0]}};
scene.add(base);

const mainBearing = new THREE.Mesh(
  new THREE.Mechanical.BearingGeometry({
    innerRadius: 0.016,
    outerRadius: 0.032,
    width: 0.02,
  }),
  steelMat,
);
mainBearing.name = 'M2_MainBearing';
mainBearing.position.set(0, 0.14, 0);
mainBearing.userData = {layer: 'drivetrain', xr: {explode: [0, 0, -0.06]}};
scene.add(mainBearing);

const crankShaft = new THREE.Mesh(
  new THREE.Mechanical.ShaftGeometry({radius: 0.015, length: 0.08}),
  steelMat,
);
crankShaft.name = 'M2_CrankShaft';
crankShaft.rotation.x = Math.PI * 0.5;
crankShaft.position.set(0, 0.14, 0);
crankShaft.userData = {layer: 'drivetrain', xr: {explode: [0, 0, -0.08]}};
scene.add(crankShaft);

const crankArm = new THREE.Group();
crankArm.name = 'M2_CrankArm';
crankArm.position.set(0, 0.14, 0.025);
crankArm.userData = {
  layer: 'drivetrain',
  crankRadius,
  rodLength,
  xr: {explode: [0, 0, 0.05]},
};
const armBar = new THREE.Mesh(
  new THREE.BoxGeometry(crankRadius + 0.02, 0.026, 0.014),
  crankMat,
);
armBar.position.set(crankRadius * 0.5, 0, 0);
crankArm.add(armBar);
scene.add(crankArm);

const conRod = new THREE.Group();
conRod.name = 'M2_ConnectingRod';
conRod.position.set(crankRadius, 0.14, 0.042);
conRod.userData = {layer: 'drivetrain', xr: {explode: [0, 0, 0.1]}};
const rodBar = new THREE.Mesh(
  new THREE.BoxGeometry(rodLength, 0.018, 0.012),
  steelMat,
);
rodBar.position.set(rodLength * 0.5, 0, 0);
conRod.add(rodBar);
scene.add(conRod);

const slider = new THREE.Mesh(
  new THREE.BoxGeometry(0.06, 0.048, 0.048),
  pistonMat,
);
slider.name = 'M2_PistonSlider';
slider.position.set(crankRadius + rodLength, 0.14, 0.032);
slider.userData = {
  layer: 'slider',
  xr: {
    explode: [0.08, 0, 0.08],
    dimensions: [
      {
        from: [0, 0.14, 0.05],
        to: [crankRadius + rodLength, 0.14, 0.05],
        label: 'TDC Stroke',
        unit: 'mm',
      },
    ],
  },
};
scene.add(slider);

const guideRail = new THREE.Mesh(
  new THREE.BoxGeometry(0.24, 0.016, 0.065),
  baseMat,
);
guideRail.name = 'M2_GuideRail';
guideRail.position.set(0.25, 0.105, 0.032);
guideRail.userData = {layer: 'frame', xr: {explode: [0, -0.04, 0.04]}};
scene.add(guideRail);

// Exact closed-form crank-slider kinematics: x(theta) = r*cos(theta) + sqrt(L^2 - (r*sin(theta))^2).
scene.userData.animate = (t) => {
  const theta = t * Math.PI;
  const cx = crankRadius * Math.cos(theta);
  const cy = crankRadius * Math.sin(theta);
  const sx = cx + Math.sqrt(Math.max(1e-6, rodLength * rodLength - cy * cy));
  const rodAngle = Math.atan2(-cy, sx - cx);

  crankArm.rotation.z = theta;
  conRod.position.set(cx, 0.14 + cy, 0.042);
  conRod.rotation.z = rodAngle;
  slider.position.set(sx, 0.14, 0.032);
};
scene.userData.animationDuration = 2.0;
scene.userData.animationFps = 12;
