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

// Commercial E61 Espresso Machine (Brushed Stainless Steel & Slate)
const bodyMat = new THREE.MeshPhysicalMaterial({ ...THREE.ProceduralTexture.brushedMetal({ color: 0xdce4ec, roughness: 0.17, scale: 1, normalStrength: 0.18 }), clearcoat: 0.25, clearcoatRoughness: 0.08 });
const woodAccentMat = new THREE.MeshPhysicalMaterial({ color: 0x1e293b, metalness: 0.55, roughness: 0.24, clearcoat: 0.4 });
const brassOrChromeMat = new THREE.MeshPhysicalMaterial({ color: 0xe2e8f0, metalness: 0.95, roughness: 0.09, clearcoat: 0.2 });
const mirrorChromeMat = new THREE.MeshPhysicalMaterial({ color: 0xf1f5f9, metalness: 0.96, roughness: 0.07, clearcoat: 0.25 });
const darkSteelMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.8, roughness: 0.28 });
const ceramicMat = new THREE.MeshPhysicalMaterial({ color: 0xf8fafc, metalness: 0.02, roughness: 0.10, clearcoat: 0.95, clearcoatRoughness: 0.05 });
const cremaMat = new THREE.MeshPhysicalMaterial({ color: 0xc27129, roughness: 0.18, metalness: 0.04, clearcoat: 0.6 });

const machine = new THREE.Group();
scene.add(machine);

// Barista Counter Pedestal Base
const pedestal = new THREE.Mesh(
  new THREE.CylinderGeometry(1.05, 1.12, 0.08, 48),
  new THREE.MeshPhysicalMaterial({ color: 0x1a202c, metalness: 0.35, roughness: 0.28, clearcoat: 0.35 })
);
pedestal.name = "BaristaCounterBase";
pedestal.position.set(0, -0.56, 0.08);
machine.add(pedestal);

const pedestalRim = new THREE.Mesh(new THREE.TorusGeometry(1.06, 0.014, 12, 48), brassOrChromeMat);
pedestalRim.rotation.x = Math.PI / 2;
pedestalRim.position.set(0, -0.525, 0.08);
machine.add(pedestalRim);

// Main Lower Body with Curved Cylindrical Flanks & Side Cheeks
const centerBody = new THREE.Mesh(new THREE.BoxGeometry(0.60, 0.82, 0.56), bodyMat);
centerBody.name = "EspressoMainChassis";
centerBody.position.set(0, -0.06, -0.08);
machine.add(centerBody);

for (const side of [-1, 1]) {
  const cornerCol = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.82, 32), bodyMat);
  cornerCol.position.set(side * 0.30, -0.06, -0.08);
  machine.add(cornerCol);

  const cheekGeo = new THREE.CylinderGeometry(0.292, 0.292, 0.68, 32, 1, false, side > 0 ? 0.22 : Math.PI + 0.22, Math.PI - 0.44);
  const cheek = new THREE.Mesh(cheekGeo, woodAccentMat);
  cheek.name = side > 0 ? "RightSideAccentCheek" : "LeftSideAccentCheek";
  cheek.position.set(side * 0.30, -0.05, -0.08);
  machine.add(cheek);

  for (const ty of [-0.39, 0.29]) {
    const trimArc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.296, 0.296, 0.018, 32, 1, false, side > 0 ? 0.20 : Math.PI + 0.20, Math.PI - 0.40),
      brassOrChromeMat
    );
    trimArc.position.set(side * 0.30, ty, -0.08);
    machine.add(trimArc);
  }

  for (const fz of [-0.24, 0.24]) {
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.042, 0.06, 20), brassOrChromeMat);
    foot.position.set(side * 0.36, -0.49, fz);
    machine.add(foot);
  }
}

// Seamless Stadium-Capsule Cantilevered Upper Brew Hood
const hoodCenter = new THREE.Mesh(new THREE.BoxGeometry(0.60, 0.2204, 0.78), bodyMat);
hoodCenter.name = "UpperBrewHood";
hoodCenter.position.set(0, 0.36, 0.03);
const hoodSideBridge = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.2202, 0.22), bodyMat);
hoodSideBridge.position.set(0, 0.36, 0.03);
machine.add(hoodCenter, hoodSideBridge);

for (const side of [-1, 1]) {
  const hoodSide = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.22, 32), bodyMat);
  hoodSide.position.set(side * 0.30, 0.36, 0.14);
  const hoodBack = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.22, 32), bodyMat);
  hoodBack.position.set(side * 0.30, 0.36, -0.08);
  machine.add(hoodSide, hoodBack);
}

// Polished Metallic Belt Molding under Upper Hood
const beltBar = new THREE.Mesh(new THREE.BoxGeometry(0.60, 0.024, 0.792), brassOrChromeMat);
beltBar.position.set(0, 0.245, 0.03);
const beltBridge = new THREE.Mesh(new THREE.BoxGeometry(1.172, 0.024, 0.22), brassOrChromeMat);
beltBridge.position.set(0, 0.245, 0.03);
machine.add(beltBar, beltBridge);
for (const side of [-1, 1]) {
  const beltCapF = new THREE.Mesh(new THREE.CylinderGeometry(0.286, 0.286, 0.024, 32), brassOrChromeMat);
  beltCapF.position.set(side * 0.30, 0.245, 0.14);
  const beltCapB = new THREE.Mesh(new THREE.CylinderGeometry(0.286, 0.286, 0.024, 32), brassOrChromeMat);
  beltCapB.position.set(side * 0.30, 0.245, -0.08);
  machine.add(beltCapF, beltCapB);
}

// Mirror-Chrome Recessed Backsplash & Central Precision Pressure Gauge
const backSplash = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.56, 0.04), mirrorChromeMat);
backSplash.position.set(0, -0.05, 0.21);
machine.add(backSplash);

const gaugeBezel = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.010, 16, 32), brassOrChromeMat);
gaugeBezel.position.set(0, 0.36, 0.425);
const gaugeDial = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.064, 0.016, 24), darkSteelMat);
gaugeDial.name = "BoilerPressureGauge";
gaugeDial.rotation.x = Math.PI / 2;
gaugeDial.position.set(0, 0.36, 0.42);
const gaugeCap = new THREE.Mesh(new THREE.SphereGeometry(0.014, 16, 16), brassOrChromeMat);
gaugeCap.position.set(0, 0.36, 0.432);
machine.add(gaugeBezel, gaugeDial, gaugeCap);

// Two Turned Steam & Water Knobs
for (const side of [-1, 1]) {
  const kx = side * 0.34;
  const mount = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.024, 20), brassOrChromeMat);
  mount.rotation.x = Math.PI / 2;
  mount.position.set(kx, 0.36, 0.425);
  const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.036, 0.042, 24), woodAccentMat);
  knob.rotation.x = Math.PI / 2;
  knob.position.set(kx, 0.36, 0.45);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.046, 20), brassOrChromeMat);
  cap.rotation.x = Math.PI / 2;
  cap.position.set(kx, 0.36, 0.452);
  machine.add(mount, knob, cap);
}

// Forward Brushed-Steel Drip Tray with Top Grate
const trayCenter = new THREE.Mesh(new THREE.BoxGeometry(0.60, 0.1404, 0.36), bodyMat);
trayCenter.name = "DripTray";
trayCenter.position.set(0, -0.41, 0.36);
machine.add(trayCenter);
for (const side of [-1, 1]) {
  const trayCorner = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.14, 28), bodyMat);
  trayCorner.position.set(side * 0.30, -0.41, 0.36);
  const trayTrim = new THREE.Mesh(new THREE.CylinderGeometry(0.184, 0.184, 0.022, 28), brassOrChromeMat);
  trayTrim.position.set(side * 0.30, -0.46, 0.36);
  machine.add(trayCorner, trayTrim);
}
const trayFrontTrim = new THREE.Mesh(new THREE.BoxGeometry(0.60, 0.0222, 0.368), brassOrChromeMat);
trayFrontTrim.position.set(0, -0.46, 0.36);
machine.add(trayFrontTrim);

for (let i = -4; i <= 4; i++) {
  const slot = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.012, 0.22), darkSteelMat);
  slot.position.set(i * 0.068, -0.338, 0.36);
  machine.add(slot);
}

// Saturated E61 Group Head & Turned Brew Paddle
const groupUpper = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.15, 0.12, 32), mirrorChromeMat);
groupUpper.name = "E61BrewGroupHead";
groupUpper.position.set(0, 0.17, 0.32);
const groupRing = new THREE.Mesh(new THREE.TorusGeometry(0.146, 0.016, 14, 32), brassOrChromeMat);
groupRing.rotation.x = Math.PI / 2;
groupRing.position.set(0, 0.11, 0.32);
const groupLower = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.115, 0.07, 32), darkSteelMat);
groupLower.position.set(0, 0.07, 0.32);
machine.add(groupUpper, groupRing, groupLower);

const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.04, 24), brassOrChromeMat);
turret.position.set(0, 0.49, 0.30);
const paddleShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.14, 16), mirrorChromeMat);
paddleShaft.rotation.x = Math.PI / 2.2;
paddleShaft.rotation.z = -0.38;
paddleShaft.position.set(0.03, 0.51, 0.36);
const paddleGrip = new THREE.Mesh(new THREE.SphereGeometry(0.034, 24, 24), woodAccentMat);
paddleGrip.position.set(0.06, 0.52, 0.42);
machine.add(turret, paddleShaft, paddleGrip);

// Locked-In Portafilter with Ergonomic Turned Handle & Dual Spouts
const pfGroup = new THREE.Group();
pfGroup.position.set(0, 0.03, 0.32);
pfGroup.rotation.y = 0.32;
const pfCup = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.098, 0.075, 28), mirrorChromeMat);
const pfCollar = new THREE.Mesh(new THREE.TorusGeometry(0.116, 0.012, 12, 28), brassOrChromeMat);
pfCollar.rotation.x = Math.PI / 2;
pfCollar.position.y = 0.025;
for (const sx of [-0.032, 0.032]) {
  const spout = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.009, 0.045, 16), brassOrChromeMat);
  spout.position.set(sx, -0.05, 0);
  pfGroup.add(spout);
}
const pfFerrule = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.09, 20), brassOrChromeMat);
pfFerrule.rotation.x = Math.PI / 2 + 0.14;
pfFerrule.position.set(0, 0.0, 0.14);
const pfHandle = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.038, 0.28, 24), woodAccentMat);
pfHandle.name = "PortafilterHandle";
pfHandle.rotation.x = Math.PI / 2 + 0.14;
pfHandle.position.set(0, -0.025, 0.31);
const pfPommel = new THREE.Mesh(new THREE.SphereGeometry(0.038, 24, 24), brassOrChromeMat);
pfPommel.position.set(0, -0.045, 0.45);
pfGroup.add(pfCup, pfCollar, pfFerrule, pfHandle, pfPommel);
machine.add(pfGroup);

// Articulated Steam Wand (Left) & Hot Water Spout (Right)
const steamJoint = new THREE.Mesh(new THREE.SphereGeometry(0.030, 20, 20), brassOrChromeMat);
steamJoint.position.set(-0.28, 0.18, 0.25);
const steamPipe1 = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.22, 16), mirrorChromeMat);
steamPipe1.position.set(-0.30, 0.08, 0.28);
steamPipe1.rotation.z = 0.18;
steamPipe1.rotation.x = -0.20;
const steamPipe2 = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.010, 0.24, 16), mirrorChromeMat);
steamPipe2.position.set(-0.29, -0.12, 0.32);
steamPipe2.rotation.z = -0.14;
const steamTip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.012, 0.035, 16), brassOrChromeMat);
steamTip.position.set(-0.275, -0.23, 0.32);
machine.add(steamJoint, steamPipe1, steamPipe2, steamTip);

const waterJoint = new THREE.Mesh(new THREE.SphereGeometry(0.028, 20, 20), brassOrChromeMat);
waterJoint.position.set(0.28, 0.18, 0.25);
const waterPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.22, 16), mirrorChromeMat);
waterPipe.position.set(0.29, 0.07, 0.28);
waterPipe.rotation.z = -0.10;
machine.add(waterJoint, waterPipe);

// Top Cup-Warmer Rail
const railArc = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.012, 12, 36, Math.PI * 1.15), brassOrChromeMat);
railArc.rotation.x = Math.PI / 2;
railArc.rotation.z = Math.PI * 0.925;
railArc.position.set(0, 0.51, -0.02);
machine.add(railArc);

// Porcelain Demitasse Cup & Saucer with Golden Crema
const cupGroup = new THREE.Group();
cupGroup.position.set(0, -0.34, 0.32);
const saucer = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.095, 0.020, 28), ceramicMat);
saucer.position.y = 0.010;
const cupLower = new THREE.Mesh(new THREE.CylinderGeometry(0.084, 0.058, 0.130, 28), ceramicMat);
cupLower.name = "DemitasseCup";
cupLower.position.y = 0.080;
const cupRim = new THREE.Mesh(new THREE.TorusGeometry(0.081, 0.007, 12, 28), ceramicMat);
cupRim.rotation.x = Math.PI / 2;
cupRim.position.y = 0.146;
const cupHandle = new THREE.Mesh(new THREE.TorusGeometry(0.036, 0.010, 12, 20), ceramicMat);
cupHandle.position.set(-0.088, 0.085, 0);
const crema = new THREE.Mesh(new THREE.CylinderGeometry(0.077, 0.077, 0.010, 24), cremaMat);
crema.position.y = 0.145;
for (const sx of [-0.028, 0.028]) {
  const stream = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.004, 0.16, 12), cremaMat);
  stream.position.set(sx, 0.22, 0);
  cupGroup.add(stream);
}
cupGroup.add(saucer, cupLower, cupRim, cupHandle, crema);
machine.add(cupGroup);

// KHR_materials_variants: 3 alternate commercial E61 finishes (Default = Brushed Steel & Slate)
const variantSets = {
  "Matte Black & Walnut": {
    body: new THREE.MeshPhysicalMaterial({ color: 0x1e232a, metalness: 0.35, roughness: 0.42, clearcoat: 0.08, clearcoatRoughness: 0.35 }),
    accent: new THREE.MeshPhysicalMaterial({ color: 0x5c3a21, metalness: 0.04, roughness: 0.38, clearcoat: 0.35, clearcoatRoughness: 0.22 }),
    trim: new THREE.MeshPhysicalMaterial({ color: 0xd4a24c, metalness: 0.92, roughness: 0.18, clearcoat: 0.20 }),
  },
  "Copper & Brass": {
    body: new THREE.MeshPhysicalMaterial({ color: 0xc86d44, metalness: 0.92, roughness: 0.16, clearcoat: 0.35, clearcoatRoughness: 0.10 }),
    accent: new THREE.MeshPhysicalMaterial({ color: 0x3b2314, metalness: 0.06, roughness: 0.32, clearcoat: 0.45, clearcoatRoughness: 0.18 }),
    trim: new THREE.MeshPhysicalMaterial({ color: 0xeab34d, metalness: 0.96, roughness: 0.10, clearcoat: 0.25 }),
  },
  "Alabaster & Chrome": {
    body: new THREE.MeshPhysicalMaterial({ color: 0xf1f5f9, metalness: 0.04, roughness: 0.18, clearcoat: 0.85, clearcoatRoughness: 0.06 }),
    accent: new THREE.MeshPhysicalMaterial({ color: 0xc7a47c, metalness: 0.02, roughness: 0.44, clearcoat: 0.18, clearcoatRoughness: 0.30 }),
    trim: new THREE.MeshPhysicalMaterial({ color: 0xf8fafc, metalness: 0.97, roughness: 0.06, clearcoat: 0.25 }),
  },
};

const variantNames = Object.keys(variantSets);
machine.traverse((obj) => {
  if (!obj || !obj.isMesh) return;
  const role =
    obj.material === bodyMat ? "body"
      : obj.material === woodAccentMat ? "accent"
      : obj.material === brassOrChromeMat ? "trim"
      : null;
  if (!role) return;
  const map = {};
  for (const vName of variantNames) map[vName] = variantSets[vName][role];
  obj.userData.variants = map;
});
