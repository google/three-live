// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture M2 (Crank-Slider Mechanism): crank (r = 80 mm) on a bearing-supported
// shaft, connecting rod (L = 240 mm), and a piston slider on a supported guide rail.
// The mechanism moves in the XY plane about the +Z crank axis. Animation bakes the
// exact closed-form kinematics: x(theta) = r cos(theta) + sqrt(L^2 - (r sin(theta))^2).

const steelMat = new THREE.MeshStandardMaterial({color: 0x94a3b8, metalness: 0.85, roughness: 0.28});
const crankMat = new THREE.MeshStandardMaterial({color: 0xd97706, metalness: 0.78, roughness: 0.3});
const pistonMat = new THREE.MeshStandardMaterial({color: 0x38bdf8, metalness: 0.65, roughness: 0.32});
const baseMat = new THREE.MeshStandardMaterial({color: 0x334155, metalness: 0.4, roughness: 0.55});

const R = 0.08; // crank radius (m)
const L = 0.24; // connecting rod length, pin to pin (m)
const AXIS_Y = 0.14; // crank axis / slider line height (m)
const BASE_T = 0.03;
const SLIDER_H = 0.048;
const RAIL_T = 0.016;

const base = new THREE.Mesh(new THREE.BoxGeometry(0.5, BASE_T, 0.16), baseMat);
base.name = 'M2_BasePlate';
base.position.set(0.15, BASE_T * 0.5, 0);
base.userData = {layer: 'frame'};
scene.add(base);

// Bearing pedestal from base top up to the bearing.
const pedestalH = AXIS_Y - 0.032 - BASE_T;
const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.07, pedestalH, 0.04), baseMat);
pedestal.name = 'M2_BearingPedestal';
pedestal.position.set(0, BASE_T + pedestalH * 0.5, -0.02);
pedestal.userData = {layer: 'frame'};
scene.add(pedestal);

// Kit bearings & shafts are authored along +Y; rotate both onto the +Z crank axis.
const mainBearing = new THREE.Mesh(
  new THREE.Mechanical.BearingGeometry({innerRadius: 0.015, outerRadius: 0.032, width: 0.02}),
  steelMat,
);
mainBearing.name = 'M2_MainBearing';
mainBearing.rotation.x = Math.PI * 0.5;
mainBearing.position.set(0, AXIS_Y, -0.02);
mainBearing.userData = {layer: 'drivetrain', xr: {explode: {offset: [0, 0, -0.06]}}};
scene.add(mainBearing);

const crankShaft = new THREE.Mesh(
  new THREE.Mechanical.ShaftGeometry({radius: 0.015, length: 0.08}),
  steelMat,
);
crankShaft.name = 'M2_CrankShaft';
crankShaft.rotation.x = Math.PI * 0.5;
crankShaft.position.set(0, AXIS_Y, -0.01);
crankShaft.userData = {layer: 'drivetrain', xr: {explode: {offset: [0, 0, -0.09]}}};
scene.add(crankShaft);

// Crank arm pivots about the shaft axis; its pin sits at local (+R, 0).
const crankArm = new THREE.Group();
crankArm.name = 'M2_CrankArm';
crankArm.position.set(0, AXIS_Y, 0.025);
crankArm.userData = {layer: 'drivetrain', crankRadius: R, xr: {explode: {offset: [0, 0, 0.05]}}};
const armBar = new THREE.Mesh(new THREE.BoxGeometry(R + 0.03, 0.026, 0.014), crankMat);
armBar.name = 'M2_CrankArmBar';
armBar.position.set(R * 0.5, 0, 0);
crankArm.add(armBar);
const crankPin = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.03, 16), steelMat);
crankPin.name = 'M2_CrankPin';
crankPin.rotation.x = Math.PI * 0.5;
crankPin.position.set(R, 0, 0.012);
crankArm.add(crankPin);
scene.add(crankArm);

// Connecting rod origin at the crank pin; slider (wrist) pin at local (+L, 0).
const conRod = new THREE.Group();
conRod.name = 'M2_ConnectingRod';
conRod.position.set(R, AXIS_Y, 0.042);
conRod.userData = {layer: 'drivetrain', rodLength: L, xr: {explode: {offset: [0, 0, 0.1]}}};
const rodBar = new THREE.Mesh(new THREE.BoxGeometry(L, 0.018, 0.012), steelMat);
rodBar.name = 'M2_ConnectingRodBar';
rodBar.position.set(L * 0.5, 0, 0);
conRod.add(rodBar);
scene.add(conRod);

// Guide rail top face carries the slider; two posts support it from the base.
const railTop = AXIS_Y - SLIDER_H * 0.5;
const guideRail = new THREE.Mesh(new THREE.BoxGeometry(0.26, RAIL_T, 0.065), baseMat);
guideRail.name = 'M2_GuideRail';
guideRail.position.set(0.24, railTop - RAIL_T * 0.5, 0.032);
// Stroke callout on the static rail: slider-center travel from BDC (L - R) to TDC (L + R).
guideRail.userData = {
  layer: 'frame',
  xr: {
    dimensions: {
      unit: 'mm',
      points: [{from: [L - R - 0.24, 0.06, 0], to: [L + R - 0.24, 0.06, 0], label: 'Stroke'}],
    },
  },
};
scene.add(guideRail);
const postH = railTop - RAIL_T - BASE_T;
for (const [i, px] of [0.14, 0.34].entries()) {
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.02, postH, 0.04), baseMat);
  post.name = `M2_RailPost_${i}`;
  post.position.set(px, BASE_T + postH * 0.5, 0.032);
  post.userData = {layer: 'frame'};
  scene.add(post);
}

const slider = new THREE.Mesh(new THREE.BoxGeometry(0.06, SLIDER_H, 0.048), pistonMat);
slider.name = 'M2_PistonSlider';
slider.position.set(R + L, AXIS_Y, 0.032);
slider.userData = {
  layer: 'slider',
  // Stroke = 2R between bottom dead center (L - R) and top dead center (L + R).
  stroke: 2 * R,
  xr: {explode: {offset: [0.08, 0, 0.08]}},
};
scene.add(slider);

function crankSliderX(theta) {
  const s = R * Math.sin(theta);
  return R * Math.cos(theta) + Math.sqrt(L * L - s * s);
}

// One full crank revolution per 2 s loop (theta = pi * t); 24 fps keeps the baked
// linear keyframes within 1 mm of the exact closed-form slider position.
scene.userData.animate = (t) => {
  const theta = t * Math.PI;
  const cx = R * Math.cos(theta);
  const cy = R * Math.sin(theta);
  const sx = crankSliderX(theta);
  crankArm.rotation.z = theta;
  conRod.position.set(cx, AXIS_Y + cy, 0.042);
  conRod.rotation.z = Math.atan2(-cy, sx - cx);
  slider.position.set(sx, AXIS_Y, 0.032);
};
scene.userData.animationDuration = 2.0;
scene.userData.animationFps = 24;
