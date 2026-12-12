// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0
//
// Fixture M1 (Reduced Gearbox): 3-gear meshing train, shafts, bearings,
// fasteners, and housing plate with explode offsets, layers, and gear-ratio animation.
// Kit gears, shafts, bearings, flange plates, and bolts are authored along +Y, so the
// whole train uses vertical shafts (gears turn about +Y) on a horizontal housing plate.

const steelMat = new THREE.MeshStandardMaterial({
  color: 0x94a3b8,
  metalness: 0.85,
  roughness: 0.28,
});
const brassMat = new THREE.MeshStandardMaterial({
  color: 0xd4a34a,
  metalness: 0.82,
  roughness: 0.32,
});
const housingMat = new THREE.MeshStandardMaterial({
  color: 0x334155,
  metalness: 0.45,
  roughness: 0.5,
});

const mod = 0.008;
const g1 = new THREE.Mechanical.SpurGearGeometry({
  teeth: 16,
  module: mod,
  faceWidth: 0.03,
  boreRadius: 0.014,
});
const g2 = new THREE.Mechanical.SpurGearGeometry({
  teeth: 24,
  module: mod,
  faceWidth: 0.03,
  boreRadius: 0.016,
});
const g3 = new THREE.Mechanical.SpurGearGeometry({
  teeth: 32,
  module: mod,
  faceWidth: 0.03,
  boreRadius: 0.018,
});

const mesh12 = THREE.Mechanical.gearMeshDistance(g1, g2);
const mesh23 = THREE.Mechanical.gearMeshDistance(g2, g3);
const x1 = 0;
const x2 = mesh12.centerDistance;
const x3 = x2 + mesh23.centerDistance;

const gear1 = new THREE.Mesh(g1, brassMat);
gear1.name = 'M1_Gear_Input_16T';
gear1.position.set(x1, 0.16, 0);
gear1.userData = {
  layer: 'drivetrain',
  partId: 'gear-16t',
  xr: {explode: {offset: [0, 0.12, 0]}},
};
scene.add(gear1);

const gear2 = new THREE.Mesh(g2, steelMat);
gear2.name = 'M1_Gear_Idler_24T';
gear2.position.set(x2, 0.16, 0);
gear2.rotation.y = mesh12.phaseOffsetRad;
gear2.userData = {
  layer: 'drivetrain',
  partId: 'gear-24t',
  xr: {explode: {offset: [0, 0.12, 0]}},
};
scene.add(gear2);

const gear3 = new THREE.Mesh(g3, brassMat);
gear3.name = 'M1_Gear_Output_32T';
gear3.position.set(x3, 0.16, 0);
gear3.rotation.y = mesh23.phaseOffsetRad;
gear3.userData = {
  layer: 'drivetrain',
  partId: 'gear-32t',
  xr: {explode: {offset: [0, 0.12, 0]}},
};
scene.add(gear3);

const shaftPositions = [x1, x2, x3];
const shaftRadii = [0.013, 0.015, 0.017];
for (let i = 0; i < 3; i++) {
  const shaft = new THREE.Mesh(
    new THREE.Mechanical.ShaftGeometry({
      radius: shaftRadii[i],
      length: 0.12,
    }),
    steelMat,
  );
  shaft.name = `M1_Shaft_${i}`;
  shaft.position.set(shaftPositions[i], 0.16, 0);
  shaft.userData = {layer: 'drivetrain', xr: {explode: {offset: [0, 0.22, 0]}}};
  scene.add(shaft);

  const bearing = new THREE.Mesh(
    new THREE.Mechanical.BearingGeometry({
      innerRadius: shaftRadii[i],
      outerRadius: shaftRadii[i] + 0.014,
      width: 0.018,
    }),
    steelMat,
  );
  bearing.name = `M1_Bearing_${i}`;
  bearing.position.set(shaftPositions[i], 0.109, 0); // 18 mm wide, seated on the plate top (y = 0.10)
  bearing.userData = {layer: 'drivetrain', xr: {explode: {offset: [0, 0.06, 0]}}};
  scene.add(bearing);
}

const housing = new THREE.Mesh(
  new THREE.Mechanical.FlangePlateGeometry({
    outerRadius: x3 * 0.65 + 0.1,
    innerRadius: 0.02,
    thickness: 0.02,
    boltCount: 4,
  }),
  housingMat,
);
housing.name = 'M1_HousingPlate';
housing.position.set(x2, 0.09, 0);
housing.userData = {layer: 'housing', xr: {explode: {offset: [0, -0.12, 0]}}};
scene.add(housing);

const boltSpec = THREE.Mechanical.metricFastener('M8x25');
const boltGeom = new THREE.Mechanical.BoltGeometry(boltSpec);
for (let i = 0; i < 4; i++) {
  const ang = (i * Math.PI) / 2 + Math.PI / 4;
  const r = 0.22;
  const bolt = new THREE.Mesh(boltGeom, steelMat);
  bolt.name = `M1_Bolt_${i}`;
  bolt.position.set(x2 + Math.cos(ang) * r, 0.1, Math.sin(ang) * r); // head on the plate top
  bolt.userData = {layer: 'fasteners', xr: {explode: {offset: [0, 0.3, 0]}}};
  scene.add(bolt);
}

const r12 = -16 / 24;
const r13 = 16 / 32;
scene.userData.animate = (t) => {
  const theta = t * Math.PI * 0.5;
  gear1.rotation.y = theta;
  gear2.rotation.y = mesh12.phaseOffsetRad + theta * r12;
  gear3.rotation.y = mesh23.phaseOffsetRad + theta * r13;
};
scene.userData.animationDuration = 4.0;
scene.userData.animationFps = 15;
