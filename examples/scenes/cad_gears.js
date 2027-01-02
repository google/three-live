// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

// CNC-Machined Planetary Gearbox (CSG Billet Carrier + 16-Tooth Involute Gears + Instanced Bolts)
const WITH_SUN = true;

const gunmetalMat = new THREE.MeshPhysicalMaterial({
  color: 0x3b495e,
  metalness: 0.88,
  roughness: 0.22,
  clearcoat: 0.25
});
const machinedSteelMat = new THREE.MeshPhysicalMaterial({
  color: 0xe2e8f0,
  metalness: 0.95,
  roughness: 0.12,
  clearcoat: 0.3
});
const darkAlloyMat = new THREE.MeshPhysicalMaterial({
  color: 0x1e293b,
  metalness: 0.90,
  roughness: 0.22
});
const bronzeBushingMat = new THREE.MeshPhysicalMaterial({
  color: 0xd97706,
  metalness: 0.92,
  roughness: 0.15
});
const tinGoldMat = new THREE.MeshPhysicalMaterial({
  color: 0xf59e0b,
  metalness: 0.96,
  roughness: 0.10,
  clearcoat: 0.45,
  clearcoatRoughness: 0.08
});

function createMachinedGear(teeth, outerR, innerR, pitchR, boreR, thickness, mat, bossMat, markerMat, namePrefix) {
  const group = new THREE.Group();
  group.name = namePrefix;
  const shape = new THREE.Shape();
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    const a0 = a;
    const a1 = a + step * 0.16;
    const a2 = a + step * 0.26;
    const a3 = a + step * 0.46;
    const a4 = a + step * 0.56;
    const a5 = a + step * 0.84;
    if (i === 0) shape.moveTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
    else shape.lineTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
    shape.lineTo(Math.cos(a1) * pitchR, Math.sin(a1) * pitchR);
    shape.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
    shape.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
    shape.lineTo(Math.cos(a4) * pitchR, Math.sin(a4) * pitchR);
    shape.lineTo(Math.cos(a5) * innerR, Math.sin(a5) * innerR);
  }
  shape.closePath();

  const bore = new THREE.Path();
  bore.absarc(0, 0, boreR, 0, Math.PI * 2, true);
  shape.holes.push(bore);

  const holeRingR = (innerR + boreR) * 0.53;
  const holeR = (innerR - boreR) * 0.22;
  for (let h = 0; h < 6; h++) {
    const ha = (h / 6) * Math.PI * 2;
    const hp = new THREE.Path();
    hp.absarc(Math.cos(ha) * holeRingR, Math.sin(ha) * holeRingR, holeR, 0, Math.PI * 2, true);
    shape.holes.push(hp);
  }

  const gearMesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shape, {
      depth: thickness,
      bevelEnabled: true,
      bevelThickness: 0.018,
      bevelSize: 0.014,
      bevelSegments: 1,
      curveSegments: 8
    }),
    mat
  );
  gearMesh.name = namePrefix + "_Rim";
  gearMesh.rotation.x = -Math.PI / 2;
  gearMesh.position.y = -thickness / 2;
  group.add(gearMesh);

  const hubBoss = new THREE.Mesh(
    new THREE.CylinderGeometry(boreR * 1.42, boreR * 1.48, thickness + 0.08, 24),
    bossMat
  );
  const bushing = new THREE.Mesh(
    new THREE.CylinderGeometry(boreR * 1.18, boreR * 1.18, thickness + 0.10, 24),
    bronzeBushingMat
  );
  const timingBar = new THREE.Mesh(
    new THREE.BoxGeometry(innerR * 1.55, 0.032, 0.055),
    markerMat
  );
  timingBar.position.y = thickness / 2 + 0.025;
  group.add(hubBoss, bushing, timingBar);

  return group;
}

const baseProfile = new THREE.Shape();
baseProfile.absarc(0, 0, 1.88, 0, Math.PI * 2, false);
const centerHole = new THREE.Path();
centerHole.absarc(0, 0, 0.34, 0, Math.PI * 2, true);
baseProfile.holes.push(centerHole);

const rawCarrier = new THREE.Mesh(
  new THREE.ExtrudeGeometry(baseProfile, {
    depth: 0.28,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.025,
    bevelSegments: 1,
    curveSegments: 28
  }),
  gunmetalMat
);
rawCarrier.rotation.x = -Math.PI / 2;
rawCarrier.position.set(0, -0.34, 0);

const ch1 = new THREE.Mesh(new THREE.BoxGeometry(3.9, 0.16, 0.28), gunmetalMat);
ch1.position.set(0, -0.08, 0);
const ch2 = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.16, 3.9), gunmetalMat);
ch2.position.set(0, -0.08, 0);
const step1 = THREE.CSG.subtract(rawCarrier, ch1);
const carrier = THREE.CSG.subtract(step1, ch2);
carrier.name = "CNCBilletCarrierHousing";
scene.add(carrier);

const outerRim = new THREE.Mesh(new THREE.TorusGeometry(1.74, 0.045, 14, 48), darkAlloyMat);
outerRim.rotation.x = Math.PI / 2;
outerRim.position.y = -0.04;
scene.add(outerRim);

const boltCount = 12;
const bolts = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.055, 0.055, 0.12, 12),
  machinedSteelMat,
  boltCount
);
bolts.name = "InstancedSocketBolts";
const m4 = new THREE.Matrix4();
const bPos = new THREE.Vector3();
const bQuat = new THREE.Quaternion();
const bScl = new THREE.Vector3(1, 1, 1);
for (let i = 0; i < boltCount; i++) {
  const a = (i / boltCount) * Math.PI * 2 + Math.PI / 12;
  bPos.set(Math.cos(a) * 1.74, -0.01, Math.sin(a) * 1.74);
  m4.compose(bPos, bQuat, bScl);
  bolts.setMatrixAt(i, m4);
}
scene.add(bolts);

const orbitR = 1.12;
const planets = [];
for (let i = 0; i < 3; i++) {
  const orbitAngle = (i / 3) * Math.PI * 2 + Math.PI / 6;
  const px = Math.cos(orbitAngle) * orbitR;
  const pz = Math.sin(orbitAngle) * orbitR;

  const planet = createMachinedGear(16, 0.62, 0.47, 0.55, 0.16, 0.22, machinedSteelMat, darkAlloyMat, bronzeBushingMat, "PlanetGear_" + (i + 1));
  planet.position.set(px, 0.10, pz);
  const baseRotY = -orbitAngle + Math.PI / 16;
  planet.rotation.y = baseRotY;
  scene.add(planet);
  planets.push({ group: planet, baseRotY });

  const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.48, 20), darkAlloyMat);
  pin.position.set(px, 0.06, pz);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.05, 6), machinedSteelMat);
  cap.position.set(px, 0.31, pz);
  scene.add(pin, cap);
}

let sunGear = null;
let keywayBar = null;
if (!WITH_SUN) {
  const emptySleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.26, 28), darkAlloyMat);
  emptySleeve.name = "UnloadedCentralBore";
  emptySleeve.position.set(0, -0.18, 0);
  scene.add(emptySleeve);
} else {
  sunGear = createMachinedGear(16, 0.62, 0.47, 0.55, 0.18, 0.26, tinGoldMat, darkAlloyMat, machinedSteelMat, "SunGear_TiN");
  sunGear.position.set(0, 0.10, 0);
  scene.add(sunGear);

  const driveShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.62, 24), machinedSteelMat);
  driveShaft.position.set(0, 0.10, 0);
  keywayBar = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.045, 0.065), tinGoldMat);
  keywayBar.name = "KeywayBar";
  keywayBar.position.set(0, 0.41, 0);
  scene.add(driveShaft, keywayBar);
}

function buildYRotTrack(targetName, durationSec, baseAngle, deltaAngle, steps) {
  const times = [];
  const values = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const half = (baseAngle + deltaAngle * u) * 0.5;
    times.push(durationSec * u);
    values.push(0, Math.sin(half), 0, Math.cos(half));
  }
  return new THREE.QuaternionKeyframeTrack(targetName + ".quaternion", times, values);
}

function buildGearboxClip(name, durationSec) {
  const steps = 8;
  const tracks = [];
  if (sunGear) {
    tracks.push(buildYRotTrack(sunGear.name, durationSec, 0, Math.PI * 2, steps));
  }
  if (keywayBar) {
    tracks.push(buildYRotTrack(keywayBar.name, durationSec, 0, Math.PI * 2, steps));
  }
  for (const p of planets) {
    tracks.push(buildYRotTrack(p.group.name, durationSec, p.baseRotY, -Math.PI * 2, steps));
  }
  return new THREE.AnimationClip(name, durationSec, tracks);
}

scene.animations = [
  buildGearboxClip("Standard Drive", 4.0),
  buildGearboxClip("Slow Inspect", 10.0),
];
