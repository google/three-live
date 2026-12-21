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

// Minimalist Sunlit Living Room with Fluted Ceramic & Brushed Brass Table Lamp
const room = new THREE.Group();
room.name = "LivingRoom";
scene.add(room);

// Lighting: warm daylight through the left window + soft interior fill + glowing lamp bulb
const amb = new THREE.AmbientLight(0xfff7ed, 0.42);
const hemi = new THREE.HemisphereLight(0xfef9f0, 0x8b7355, 0.45);
const sun = new THREE.DirectionalLight(0xfff2dc, 1.55);
sun.name = "WindowSunlight";
sun.position.set(-4.2, 4.4, 2.2);
sun.castShadow = true;
const lampLight = new THREE.PointLight(0xffb454, 1.35, 3.8);
lampLight.name = "TableLampLight";
lampLight.position.set(1.28, 0.89, -0.78);
scene.add(amb, hemi, sun, lampLight);

// Materials
const woodProps =
  THREE.ProceduralTexture && typeof THREE.ProceduralTexture.wood === "function"
    ? THREE.ProceduralTexture.wood({ color: 0xc9a87c, darkColor: 0x9b7950, roughness: 0.46, scale: 3 })
    : { color: 0xbfa078, roughness: 0.48, metalness: 0.04 };
const oakFloorMat = new THREE.MeshStandardMaterial(woodProps);

const walnutProps =
  THREE.ProceduralTexture && typeof THREE.ProceduralTexture.wood === "function"
    ? THREE.ProceduralTexture.wood({ color: 0x5c3c24, darkColor: 0x3b2313, roughness: 0.34, scale: 2 })
    : { color: 0x52341e, roughness: 0.36, metalness: 0.06 };
const walnutMat = new THREE.MeshStandardMaterial(walnutProps);

const plasterMat = new THREE.MeshStandardMaterial({ color: 0xf1ece3, roughness: 0.84, metalness: 0.01 });
const trimMat = new THREE.MeshStandardMaterial({ color: 0xfbf9f5, roughness: 0.55, metalness: 0.02 });
const rugMat = new THREE.MeshStandardMaterial({ color: 0xe6dfd3, roughness: 0.94, metalness: 0.0 });
const rugBorderMat = new THREE.MeshStandardMaterial({ color: 0xc9beac, roughness: 0.92, metalness: 0.0 });
const linenMat = new THREE.MeshStandardMaterial({ color: 0xdfd8cc, roughness: 0.88, metalness: 0.0 });
const terracottaPillowMat = new THREE.MeshStandardMaterial({ color: 0xb85d43, roughness: 0.84, metalness: 0.0 });
const sagePillowMat = new THREE.MeshStandardMaterial({ color: 0x6f8272, roughness: 0.86, metalness: 0.0 });
const cognacLeatherMat = new THREE.MeshPhysicalMaterial({ color: 0x9c552d, roughness: 0.42, metalness: 0.04, clearcoat: 0.18 });
const travertineMat = new THREE.MeshStandardMaterial({ color: 0xe4dccb, roughness: 0.52, metalness: 0.02 });
const terracottaMat = new THREE.MeshStandardMaterial({ color: 0xb45c3e, roughness: 0.72, metalness: 0.02 });
const foliageMat = new THREE.MeshStandardMaterial({ color: 0x3d6b47, roughness: 0.56, metalness: 0.02 });
const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x22262c, metalness: 0.82, roughness: 0.30 });
const glassWindowMat = new THREE.MeshPhysicalMaterial({
  color: 0xdbeafe,
  emissive: 0xfff7e6,
  emissiveIntensity: 0.22,
  roughness: 0.08,
  metalness: 0.02,
  transmission: 0.72,
  transparent: true,
  opacity: 0.45,
});

// 1. Hardwood Floor & Architectural Corner Walls (cutaway on +Z and +X for open orbit viewing)
const W = 4.4;
const D = 3.6;
const H = 2.6;
const T = 0.14;

const floor = new THREE.Mesh(new THREE.BoxGeometry(W, 0.10, D), oakFloorMat);
floor.name = "HardwoodFloor";
floor.position.set(0, -0.05, 0);
floor.receiveShadow = true;
room.add(floor);

// Back wall (-Z)
const backWall = new THREE.Mesh(new THREE.BoxGeometry(W, H, T), plasterMat);
backWall.name = "BackWall";
backWall.position.set(0, H / 2, -D / 2 + T / 2);
backWall.receiveShadow = true;
room.add(backWall);

const baseboardBack = new THREE.Mesh(new THREE.BoxGeometry(W - T, 0.11, 0.024), trimMat);
baseboardBack.name = "BaseboardBack";
baseboardBack.position.set(T / 2, 0.055, -D / 2 + T + 0.012);
room.add(baseboardBack);

// Left wall (-X) with recessed window opening (z in [-0.75, 0.85], y in [0.72, 2.22])
const leftX = -W / 2 + T / 2;
const wallSegments = [
  { name: "LeftWallBackPier", w: T, h: H, d: 1.05, y: H / 2, z: -1.275 },
  { name: "LeftWallFrontPier", w: T, h: H, d: 0.95, y: H / 2, z: 1.325 },
  { name: "LeftWallWindowSillWall", w: T, h: 0.72, d: 1.60, y: 0.36, z: 0.05 },
  { name: "LeftWallWindowHeader", w: T, h: 0.38, d: 1.60, y: 2.41, z: 0.05 },
];
for (const seg of wallSegments) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(seg.w, seg.h, seg.d), plasterMat);
  m.name = seg.name;
  m.position.set(leftX, seg.y, seg.z);
  m.receiveShadow = true;
  m.castShadow = true;
  room.add(m);
}

const baseboardLeft = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.11, D - T), trimMat);
baseboardLeft.name = "BaseboardLeft";
baseboardLeft.position.set(-W / 2 + T + 0.012, 0.055, T / 2);
room.add(baseboardLeft);

// Window casing, sill, mullions & sunlit glass
const windowGroup = new THREE.Group();
windowGroup.name = "LivingRoomWindow";
const winSill = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.036, 1.68), trimMat);
winSill.name = "WindowSill";
winSill.position.set(leftX + 0.02, 0.735, 0.05);
const winTop = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.045, 1.64), darkMetalMat);
winTop.position.set(leftX, 2.20, 0.05);
const winLeft = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.50, 0.045), darkMetalMat);
winLeft.position.set(leftX, 1.47, -0.73);
const winRight = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.50, 0.045), darkMetalMat);
winRight.position.set(leftX, 1.47, 0.83);
const winMullionV = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.46, 0.035), darkMetalMat);
winMullionV.position.set(leftX, 1.47, 0.05);
const winMullionH = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.03, 1.56), darkMetalMat);
winMullionH.position.set(leftX, 1.62, 0.05);
const winGlass = new THREE.Mesh(new THREE.BoxGeometry(0.016, 1.46, 1.54), glassWindowMat);
winGlass.name = "WindowGlass";
winGlass.position.set(leftX, 1.47, 0.05);
windowGroup.add(winSill, winTop, winLeft, winRight, winMullionV, winMullionH, winGlass);
room.add(windowGroup);

// 2. Woven Area Rug
const rugBorder = new THREE.Mesh(new THREE.BoxGeometry(2.96, 0.014, 2.16), rugBorderMat);
rugBorder.name = "AreaRugBorder";
rugBorder.position.set(0.05, 0.007, 0.12);
rugBorder.receiveShadow = true;
const rugInner = new THREE.Mesh(new THREE.BoxGeometry(2.74, 0.018, 1.94), rugMat);
rugInner.name = "AreaRug";
rugInner.position.set(0.05, 0.009, 0.12);
rugInner.receiveShadow = true;
room.add(rugBorder, rugInner);

// 3. Mid-Century Walnut & Linen 3-Seat Sofa
const sofa = new THREE.Group();
sofa.name = "MidCenturySofa";
sofa.position.set(-0.22, 0, -1.02);

const sofaPlinth = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.09, 0.88), walnutMat);
sofaPlinth.name = "SofaWalnutBase";
sofaPlinth.position.set(0, 0.21, 0);
sofaPlinth.castShadow = true;
sofaPlinth.receiveShadow = true;
sofa.add(sofaPlinth);

for (const lx of [-1.02, 1.02]) {
  for (const lz of [-0.34, 0.34]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.015, 0.17, 14), walnutMat);
    leg.position.set(lx, 0.085, lz);
    leg.castShadow = true;
    sofa.add(leg);
  }
}

const sofaBackShell = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.56, 0.14), linenMat);
sofaBackShell.name = "SofaBackFrame";
sofaBackShell.position.set(0, 0.53, -0.37);
sofaBackShell.castShadow = true;
sofaBackShell.receiveShadow = true;
sofa.add(sofaBackShell);

for (const side of [-1, 1]) {
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.38, 0.88), linenMat);
  arm.name = side < 0 ? "SofaLeftArm" : "SofaRightArm";
  arm.position.set(side * 1.06, 0.44, 0);
  arm.castShadow = true;
  arm.receiveShadow = true;
  sofa.add(arm);
}

for (let i = 0; i < 3; i++) {
  const cx = (i - 1) * 0.65;
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.63, 0.15, 0.74), linenMat);
  seat.name = `SofaSeatCushion_${i + 1}`;
  seat.position.set(cx, 0.33, 0.05);
  seat.castShadow = true;
  seat.receiveShadow = true;
  sofa.add(seat);

  const backCush = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.38, 0.16), linenMat);
  backCush.name = `SofaBackCushion_${i + 1}`;
  backCush.position.set(cx, 0.58, -0.23);
  backCush.rotation.x = -0.14;
  backCush.castShadow = true;
  backCush.receiveShadow = true;
  sofa.add(backCush);
}

const pillow1 = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.34, 0.11), terracottaPillowMat);
pillow1.name = "AccentPillowTerracotta";
pillow1.position.set(-0.78, 0.54, -0.06);
pillow1.rotation.set(-0.18, 0.35, 0.08);
pillow1.castShadow = true;

const pillow2 = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.32, 0.10), sagePillowMat);
pillow2.name = "AccentPillowSage";
pillow2.position.set(0.76, 0.53, -0.07);
pillow2.rotation.set(-0.16, -0.32, -0.06);
pillow2.castShadow = true;
sofa.add(pillow1, pillow2);
room.add(sofa);

// 4. Framed Abstract Artwork on Back Wall
const artGroup = new THREE.Group();
artGroup.name = "WallArtwork";
artGroup.position.set(-0.22, 1.56, -D / 2 + T + 0.025);
const artFrame = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.84, 0.036), walnutMat);
artFrame.name = "ArtworkFrame";
artFrame.castShadow = true;
const artCanvas = new THREE.Mesh(
  new THREE.BoxGeometry(1.10, 0.76, 0.042),
  new THREE.MeshStandardMaterial({ color: 0xf7f2e8, roughness: 0.85 })
);
artCanvas.name = "ArtworkCanvas";
const artCircle = new THREE.Mesh(
  new THREE.CylinderGeometry(0.22, 0.22, 0.012, 32),
  new THREE.MeshStandardMaterial({ color: 0xc26d4a, roughness: 0.75 })
);
artCircle.rotation.x = Math.PI / 2;
artCircle.position.set(-0.16, 0.06, 0.022);
const artArch = new THREE.Mesh(
  new THREE.BoxGeometry(0.34, 0.46, 0.012),
  new THREE.MeshStandardMaterial({ color: 0x3b4d5e, roughness: 0.78 })
);
artArch.position.set(0.20, -0.06, 0.022);
artGroup.add(artFrame, artCanvas, artCircle, artArch);
room.add(artGroup);

// 5. Travertine & Walnut Coffee Table with Art Books and Ceramic Mug
const coffeeTable = new THREE.Group();
coffeeTable.name = "CoffeeTable";
coffeeTable.position.set(-0.15, 0, 0.16);

const tableTop = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.046, 0.68), travertineMat);
tableTop.name = "CoffeeTableTop";
tableTop.position.set(0, 0.38, 0);
tableTop.castShadow = true;
tableTop.receiveShadow = true;
coffeeTable.add(tableTop);

for (const sx of [-0.42, 0.42]) {
  const slab = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.355, 0.50), walnutMat);
  slab.position.set(sx, 0.178, 0);
  slab.castShadow = true;
  slab.receiveShadow = true;
  coffeeTable.add(slab);
}
const stretcher = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.04, 0.12), walnutMat);
stretcher.position.set(0, 0.14, 0);
coffeeTable.add(stretcher);

// Coffee table books + ceramic mug
const bookBottom = new THREE.Mesh(
  new THREE.BoxGeometry(0.28, 0.026, 0.22),
  new THREE.MeshStandardMaterial({ color: 0x2d3a4b, roughness: 0.65 })
);
bookBottom.name = "CoffeeTableBookBottom";
bookBottom.position.set(-0.26, 0.416, 0.04);
bookBottom.rotation.y = 0.08;
bookBottom.castShadow = true;

const bookTop = new THREE.Mesh(
  new THREE.BoxGeometry(0.24, 0.022, 0.19),
  new THREE.MeshStandardMaterial({ color: 0xd9cbb8, roughness: 0.7 })
);
bookTop.name = "CoffeeTableBookTop";
bookTop.position.set(-0.25, 0.440, 0.03);
bookTop.rotation.y = -0.06;
bookTop.castShadow = true;

const mug = new THREE.Mesh(
  new THREE.CylinderGeometry(0.042, 0.038, 0.088, 24),
  new THREE.MeshPhysicalMaterial({ color: 0xf4efe6, roughness: 0.22, clearcoat: 0.55 })
);
mug.name = "CeramicCoffeeMug";
mug.position.set(0.24, 0.447, -0.08);
mug.castShadow = true;
coffeeTable.add(bookBottom, bookTop, mug);
room.add(coffeeTable);

// 6. Walnut Round Side Table + Signature Fluted Ceramic & Brushed Brass Table Lamp
const sideTable = new THREE.Group();
sideTable.name = "WalnutSideTable";
sideTable.position.set(1.28, 0, -0.78);

const sideTop = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.032, 36), walnutMat);
sideTop.name = "SideTableTop";
sideTop.position.y = 0.544;
sideTop.castShadow = true;
sideTop.receiveShadow = true;
sideTable.add(sideTop);

const sideShelf = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.022, 32), walnutMat);
sideShelf.position.y = 0.22;
sideShelf.receiveShadow = true;
sideTable.add(sideShelf);

for (let i = 0; i < 3; i++) {
  const a = (i / 3) * Math.PI * 2 + 0.35;
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.013, 0.54, 14), walnutMat);
  leg.position.set(Math.cos(a) * 0.20, 0.27, Math.sin(a) * 0.20);
  leg.castShadow = true;
  sideTable.add(leg);
}
room.add(sideTable);

// Fluted Ceramic & Brushed Brass Table Lamp (resting cleanly on SideTableTop at y = 0.56)
const lamp = new THREE.Group();
lamp.name = "TableLamp";
lamp.position.set(1.28, 0.56, -0.78);
lamp.scale.setScalar(1.12);

const ceramicMat = new THREE.MeshPhysicalMaterial({
  color: 0xf4efe6,
  roughness: 0.20,
  metalness: 0.04,
  clearcoat: 0.65,
  clearcoatRoughness: 0.10,
});
const brassMat = new THREE.MeshPhysicalMaterial({
  color: 0xd4af37,
  metalness: 0.95,
  roughness: 0.11,
  clearcoat: 0.35,
});

const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.092, 0.098, 0.018, 48), brassMat);
plinth.name = "BrassPlinthBase";
plinth.position.y = 0.009;
plinth.castShadow = true;
const plinthStep = new THREE.Mesh(new THREE.CylinderGeometry(0.080, 0.086, 0.014, 48), brassMat);
plinthStep.position.y = 0.024;

const bodyCore = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.074, 0.185, 48), ceramicMat);
bodyCore.name = "FlutedCeramicBody";
bodyCore.position.y = 0.12;
bodyCore.castShadow = true;
for (let i = 0; i < 20; i++) {
  const ang = (i / 20) * Math.PI * 2;
  const flute = new THREE.Mesh(new THREE.CylinderGeometry(0.0075, 0.0095, 0.180, 12), ceramicMat);
  flute.position.set(Math.cos(ang) * 0.065, 0.12, Math.sin(ang) * 0.065);
  lamp.add(flute);
}

const upperCapRing = new THREE.Mesh(new THREE.CylinderGeometry(0.070, 0.073, 0.012, 48), brassMat);
upperCapRing.position.y = 0.212;
const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.068, 0.026, 48), brassMat);
collar.position.y = 0.228;
const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.11, 32), brassMat);
stem.position.y = 0.285;

const shadeGeo = new THREE.SphereGeometry(0.188, 64, 32, 0, Math.PI * 2, 0, Math.PI * 0.57);
const shadeMat = new THREE.MeshPhysicalMaterial({
  color: 0xfff8eb,
  emissive: 0xffb85c,
  emissiveIntensity: 0.48,
  roughness: 0.14,
  metalness: 0.02,
  transmission: 0.45,
  clearcoat: 0.90,
  clearcoatRoughness: 0.06,
});
const shade = new THREE.Mesh(shadeGeo, shadeMat);
shade.name = "WarmGlassDomeShade";
shade.scale.set(1.0, 0.70, 1.0);
shade.position.y = 0.295;
shade.castShadow = true;

const underGlow = new THREE.Mesh(
  new THREE.SphereGeometry(0.072, 32, 20),
  new THREE.MeshStandardMaterial({ color: 0xfffbeb, emissive: 0xffaa33, emissiveIntensity: 1.75, roughness: 0.1 })
);
underGlow.name = "WarmFilamentBulb";
underGlow.position.y = 0.305;

const finialWasher = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.036, 0.008, 32), brassMat);
finialWasher.position.y = 0.425;
const finial = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.022, 0.022, 32), brassMat);
finial.name = "BrassTopFinial";
finial.position.y = 0.438;

lamp.add(plinth, plinthStep, bodyCore, upperCapRing, collar, stem, shade, underGlow, finialWasher, finial);
room.add(lamp);

// 7. Cognac Leather & Walnut Lounge Chair (angled toward coffee table)
const chair = new THREE.Group();
chair.name = "AccentLoungeChair";
chair.position.set(1.16, 0, 0.86);
chair.rotation.y = -2.35;

for (const lx of [-0.30, 0.30]) {
  for (const lz of [-0.28, 0.28]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.013, 0.34, 14), walnutMat);
    leg.position.set(lx, 0.17, lz);
    leg.castShadow = true;
    chair.add(leg);
  }
  const armRail = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.045, 0.64), walnutMat);
  armRail.position.set(lx, 0.56, 0);
  armRail.castShadow = true;
  const frontPost = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.24, 12), walnutMat);
  frontPost.position.set(lx, 0.44, 0.28);
  const backPost = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.24, 12), walnutMat);
  backPost.position.set(lx, 0.44, -0.28);
  chair.add(armRail, frontPost, backPost);
}
const chairSeat = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.12, 0.58), cognacLeatherMat);
chairSeat.name = "LoungeChairSeat";
chairSeat.position.set(0, 0.35, 0.02);
chairSeat.rotation.x = -0.06;
chairSeat.castShadow = true;
chairSeat.receiveShadow = true;
const chairBack = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.42, 0.11), cognacLeatherMat);
chairBack.name = "LoungeChairBack";
chairBack.position.set(0, 0.58, -0.24);
chairBack.rotation.x = -0.24;
chairBack.castShadow = true;
chair.add(chairSeat, chairBack);
room.add(chair);

// 8. Potted Botanical Plant in Sunlit Corner
const plant = new THREE.Group();
plant.name = "CornerPlant";
plant.position.set(-1.66, 0, -1.16);

const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.16, 0.36, 28), terracottaMat);
pot.name = "TerracottaPlanter";
pot.position.y = 0.18;
pot.castShadow = true;
pot.receiveShadow = true;
const soil = new THREE.Mesh(
  new THREE.CylinderGeometry(0.195, 0.195, 0.02, 24),
  new THREE.MeshStandardMaterial({ color: 0x3b2d22, roughness: 0.95 })
);
soil.position.y = 0.35;
plant.add(pot, soil);

for (let i = 0; i < 9; i++) {
  const a = (i / 9) * Math.PI * 2 + (i % 2) * 0.25;
  const h = 0.48 + (i % 3) * 0.16;
  const tilt = 0.24 + (i % 3) * 0.14;
  const stemMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.011, h, 8), foliageMat);
  stemMesh.position.set(Math.cos(a) * 0.06, 0.34 + h * 0.46, Math.sin(a) * 0.06);
  stemMesh.rotation.set(Math.sin(a) * tilt, 0, -Math.cos(a) * tilt);
  plant.add(stemMesh);

  const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), foliageMat);
  leaf.name = `PlantLeaf_${i + 1}`;
  leaf.scale.set(0.75, 0.16, 1.35);
  leaf.position.set(Math.cos(a) * (0.14 + tilt * 0.35), 0.34 + h * 0.92, Math.sin(a) * (0.14 + tilt * 0.35));
  leaf.rotation.set(Math.sin(a) * 0.45, -a + Math.PI / 2, -Math.cos(a) * 0.35);
  leaf.castShadow = true;
  plant.add(leaf);
}
room.add(plant);
