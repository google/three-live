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

// 6-DOF Industrial Robot Arm — Animated Pick & Place Cell
// Articulated charcoal, safety-orange, and machined-steel manipulator on an
// anodized T-slot optical workbench with interactive controls and payload cubes.

// ---------------------------------------------------------------------------
// 1. Dimensions & Kinematic Constants (meters, Y-up, bench rests on y = 0)
// ---------------------------------------------------------------------------
const BENCH_W = 1.56;
const BENCH_D = 0.98;
const BENCH_TOP_Y = 0.14;
const PAD_TOP_Y = 0.148;
const CUBE_SIZE = 0.072;
const CUBE_HALF = CUBE_SIZE * 0.5;
const CUBE_REST_Y = PAD_TOP_Y + CUBE_HALF; // 0.184

const BASE_X = 0.0;
const BASE_Z = -0.06;
const TURRET_Y = 0.165; // local above Base (world 0.305)
const SHOULDER_OFFSET_Y = 0.135; // local above BaseTurret (world 0.440)
const SHOULDER_Y = BENCH_TOP_Y + TURRET_Y + SHOULDER_OFFSET_Y;

const L1 = 0.36; // Shoulder (J2) -> Elbow (J3)
const L2_LOWER = 0.14; // Elbow (J3) -> ForearmRoll (J4)
const L2_UPPER = 0.17; // ForearmRoll (J4) -> Wrist (J5)
const L2 = L2_LOWER + L2_UPPER; // 0.31 total forearm length
const WRIST_TO_ROLL = 0.055; // Wrist (J5) -> WristRoll (J6)
const ROLL_TO_GRIPPER = 0.010; // WristRoll -> Gripper base
const GRIPPER_TO_TCP = 0.098; // Gripper base -> jaw pad center
const TOOL_LEN = WRIST_TO_ROLL + ROLL_TO_GRIPPER + GRIPPER_TO_TCP; // 0.163

const PAD_A_POS = [-0.42, BASE_Z + 0.28]; // [-0.42, 0.22]
const PAD_B_POS = [0.42, BASE_Z + 0.28]; // [0.42, 0.22]
const PAD_RADIUS = Math.hypot(PAD_A_POS[0] - BASE_X, PAD_A_POS[1] - BASE_Z);
const YAW_A = Math.atan2(PAD_A_POS[0] - BASE_X, PAD_A_POS[1] - BASE_Z);
const YAW_B = Math.atan2(PAD_B_POS[0] - BASE_X, PAD_B_POS[1] - BASE_Z);

const FINGER_OPEN_X = 0.054;
const FINGER_CLOSED_X = 0.042; // inner pad face sits at x - 0.006 = 0.036 = CUBE_HALF
const CYCLE_DURATION = 12.0;

// ---------------------------------------------------------------------------
// 2. Helpers
// ---------------------------------------------------------------------------
const Mech = THREE.Mechanical;

function setLayer(root, layerName) {
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    node.userData = node.userData || {};
    node.userData.layer = layerName;
    if (node.isMesh || node.isInstancedMesh) {
      node.castShadow = true;
      node.receiveShadow = true;
    }
    if (node.children) {
      for (let i = 0; i < node.children.length; i++) stack.push(node.children[i]);
    }
  }
}

function addMesh(parent, geo, mat, name, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  if (name) m.name = name;
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function placeBoltRing(parent, boltGeo, mat, name, count, radius, y, axis = 'y', sign = 1, scale = 1, phase = 0) {
  const inst = new THREE.InstancedMesh(boltGeo, mat, count);
  inst.name = name;
  inst.castShadow = true;
  inst.receiveShadow = true;
  const m4 = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3(scale, scale, scale);
  if (axis === 'y' && sign < 0) {
    quat.setFromEuler(new THREE.Euler(Math.PI, 0, 0));
  } else if (axis === 'x') {
    quat.setFromEuler(new THREE.Euler(0, 0, sign > 0 ? -Math.PI / 2 : Math.PI / 2));
  } else if (axis === 'z') {
    quat.setFromEuler(new THREE.Euler(sign > 0 ? Math.PI / 2 : -Math.PI / 2, 0, 0));
  }
  for (let i = 0; i < count; i++) {
    const a = phase + (i / count) * Math.PI * 2;
    const c = Math.cos(a) * radius;
    const s = Math.sin(a) * radius;
    if (axis === 'y') pos.set(c, y, s);
    else if (axis === 'x') pos.set(y, c, s);
    else pos.set(c, s, y);
    m4.compose(pos, quat, scl);
    inst.setMatrixAt(i, m4);
  }
  inst.instanceMatrix.needsUpdate = true;
  parent.add(inst);
  return inst;
}

function roundedRectShape(w, h, r) {
  const s = new THREE.Shape();
  const hw = w * 0.5;
  const hh = h * 0.5;
  const cr = Math.min(r, hw * 0.45, hh * 0.45);
  s.moveTo(-hw + cr, -hh);
  s.lineTo(hw - cr, -hh);
  s.absarc(hw - cr, -hh + cr, cr, -Math.PI / 2, 0, false);
  s.lineTo(hw, hh - cr);
  s.absarc(hw - cr, hh - cr, cr, 0, Math.PI / 2, false);
  s.lineTo(-hw + cr, hh);
  s.absarc(-hw + cr, hh - cr, cr, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hh + cr);
  s.absarc(-hw + cr, -hh + cr, cr, Math.PI, Math.PI * 1.5, false);
  s.closePath();
  return s;
}

function taperedLinkShape(len, r0, r1) {
  const s = new THREE.Shape();
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const a = -Math.PI + (i / steps) * Math.PI;
    const x = Math.cos(a) * r0;
    const y = Math.sin(a) * r0;
    if (i === 0) s.moveTo(x, y);
    else s.lineTo(x, y);
  }
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI;
    s.lineTo(Math.cos(a) * r1, len + Math.sin(a) * r1);
  }
  s.closePath();
  return s;
}

function smooth5(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// ---------------------------------------------------------------------------
// 3. Studio Lighting
// ---------------------------------------------------------------------------
const hemiLight = new THREE.HemisphereLight(0xf1f5f9, 0x262c36, 0.55);
hemiLight.name = 'StudioHemiLight';

const keyLight = new THREE.DirectionalLight(0xfff6ea, 1.85);
keyLight.name = 'StudioKeyLight';
keyLight.position.set(2.4, 3.8, 2.8);
keyLight.castShadow = true;

const rimLight = new THREE.DirectionalLight(0xc7e0ff, 0.85);
rimLight.name = 'StudioRimLight';
rimLight.position.set(-2.6, 2.2, -2.4);

scene.add(hemiLight, keyLight, rimLight);

// ---------------------------------------------------------------------------
// 4. PBR Materials
// ---------------------------------------------------------------------------
const brushedSteelMaps =
  THREE.ProceduralTexture && typeof THREE.ProceduralTexture.brushedMetal === 'function'
    ? THREE.ProceduralTexture.brushedMetal({
        color: 0xd8e0e8,
        roughness: 0.19,
        scale: 2,
        normalStrength: 0.14,
      })
    : { color: 0xd8e0e8, metalness: 0.92, roughness: 0.19 };

const brushedDarkMaps =
  THREE.ProceduralTexture && typeof THREE.ProceduralTexture.brushedMetal === 'function'
    ? THREE.ProceduralTexture.brushedMetal({
        color: 0x2a3240,
        roughness: 0.34,
        scale: 3,
        normalStrength: 0.12,
      })
    : { color: 0x2a3240, metalness: 0.68, roughness: 0.34 };

const charcoalMat = new THREE.MeshPhysicalMaterial({
  color: 0x272e3a,
  metalness: 0.32,
  roughness: 0.36,
  clearcoat: 0.30,
  clearcoatRoughness: 0.22,
});
charcoalMat.name = 'charcoal';

const safetyOrangeMat = new THREE.MeshPhysicalMaterial({
  color: 0xf25c19,
  metalness: 0.16,
  roughness: 0.22,
  clearcoat: 0.78,
  clearcoatRoughness: 0.10,
});
safetyOrangeMat.name = 'safety_orange';

const machinedSteelMat = new THREE.MeshPhysicalMaterial({
  ...brushedSteelMaps,
  metalness: 0.93,
  clearcoat: 0.25,
  clearcoatRoughness: 0.10,
});
machinedSteelMat.name = 'machined_steel';

const anodizedTopMat = new THREE.MeshPhysicalMaterial({
  ...brushedDarkMaps,
  metalness: 0.68,
  clearcoat: 0.22,
  clearcoatRoughness: 0.22,
});
anodizedTopMat.name = 'anodized_dark';

const darkSteelMat = new THREE.MeshStandardMaterial({
  color: 0x151a22,
  metalness: 0.86,
  roughness: 0.28,
});
darkSteelMat.name = 'dark_steel';

const chromeMat = new THREE.MeshPhysicalMaterial({
  color: 0xf0f4f8,
  metalness: 0.97,
  roughness: 0.07,
  clearcoat: 0.2,
});
chromeMat.name = 'chrome_shaft';

const rubberMat = new THREE.MeshStandardMaterial({
  color: 0x14161a,
  metalness: 0.02,
  roughness: 0.84,
});
rubberMat.name = 'matte_rubber';

const brassMat = new THREE.MeshStandardMaterial({
  color: 0xd4963a,
  metalness: 0.92,
  roughness: 0.20,
});
brassMat.name = 'machined_brass';

const hazardYellowMat = new THREE.MeshPhysicalMaterial({
  color: 0xf5b700,
  metalness: 0.12,
  roughness: 0.30,
  clearcoat: 0.45,
});
hazardYellowMat.name = 'hazard_yellow';

const amberGlowMat = new THREE.MeshStandardMaterial({
  color: 0xff7a29,
  emissive: 0xff5a0a,
  emissiveIntensity: 1.45,
  roughness: 0.20,
  metalness: 0.10,
});
amberGlowMat.name = 'glow_amber';

const cyanGlowMat = new THREE.MeshStandardMaterial({
  color: 0x22d3ee,
  emissive: 0x06b6d4,
  emissiveIntensity: 1.45,
  roughness: 0.20,
  metalness: 0.10,
});
cyanGlowMat.name = 'glow_cyan';

const greenGlowMat = new THREE.MeshStandardMaterial({
  color: 0x34d399,
  emissive: 0x10b981,
  emissiveIntensity: 1.55,
  roughness: 0.18,
  metalness: 0.08,
});
greenGlowMat.name = 'glow_green';

const redButtonMat = new THREE.MeshPhysicalMaterial({
  color: 0xdc2626,
  emissive: 0x7f1d1d,
  emissiveIntensity: 0.35,
  roughness: 0.22,
  metalness: 0.08,
  clearcoat: 0.70,
});
redButtonMat.name = 'estop_red';

const statusLedMat = new THREE.MeshStandardMaterial({
  color: 0x22c55e,
  emissive: 0x16a34a,
  emissiveIntensity: 1.65,
  roughness: 0.15,
  metalness: 0.05,
});
statusLedMat.name = 'status_led';

const payloadSilverMat = new THREE.MeshPhysicalMaterial({
  color: 0xdbe3ec,
  metalness: 0.90,
  roughness: 0.18,
  clearcoat: 0.45,
  clearcoatRoughness: 0.08,
});
payloadSilverMat.name = 'payload_aluminum';

const payloadCobaltMat = new THREE.MeshPhysicalMaterial({
  color: 0x2563eb,
  metalness: 0.82,
  roughness: 0.22,
  clearcoat: 0.55,
  clearcoatRoughness: 0.10,
});
payloadCobaltMat.name = 'payload_cobalt';

const payloadGoldMat = new THREE.MeshPhysicalMaterial({
  color: 0xd99b26,
  metalness: 0.88,
  roughness: 0.18,
  clearcoat: 0.55,
  clearcoatRoughness: 0.08,
});
payloadGoldMat.name = 'payload_titanium_gold';

// Shared low-poly mechanical fastener geometry
const boltM8Geo = new Mech.BoltGeometry({
  preset: 'M8',
  headType: 'socket',
  length: 0.016,
  cosmeticThreads: false,
  origin: 'bearing',
  radialSegments: 10,
});

// ---------------------------------------------------------------------------
// 5. Layer Root Groups
// ---------------------------------------------------------------------------
const workbenchGroup = new THREE.Group();
workbenchGroup.name = 'Workbench';
scene.add(workbenchGroup);

const robotGroup = new THREE.Group();
robotGroup.name = 'RobotArm';
robotGroup.position.set(BASE_X, BENCH_TOP_Y, BASE_Z);
scene.add(robotGroup);

const payloadGroup = new THREE.Group();
payloadGroup.name = 'Payload';
scene.add(payloadGroup);

// ---------------------------------------------------------------------------
// 6. Workbench, T-Slot Frame, Pads, Console, Beacon & Junction Box
// ---------------------------------------------------------------------------
// 4 machined leveling feet resting cleanly on y = 0
for (const sx of [-1, 1]) {
  for (const sz of [-1, 1]) {
    const fx = sx * (BENCH_W * 0.5 - 0.12);
    const fz = sz * (BENCH_D * 0.5 - 0.11);
    const footGroup = new THREE.Group();
    footGroup.name = `LevelingFoot_${sx < 0 ? 'L' : 'R'}${sz < 0 ? 'B' : 'F'}`;
    addMesh(footGroup, new THREE.CylinderGeometry(0.056, 0.062, 0.010, 20), rubberMat, 'FootPad', fx, 0.005, fz);
    addMesh(footGroup, new THREE.CylinderGeometry(0.044, 0.054, 0.014, 20), machinedSteelMat, 'FootCollar', fx, 0.017, fz);
    workbenchGroup.add(footGroup);
  }
}

// Heavy charcoal machined sub-frame plinth (y = 0.024 -> 0.096)
addMesh(
  workbenchGroup,
  new THREE.BoxGeometry(BENCH_W - 0.10, 0.072, BENCH_D - 0.10),
  charcoalMat,
  'BenchSubframe',
  0,
  0.060,
  0,
);
// Subtle recessed safety-orange accent trim band around sub-frame
addMesh(
  workbenchGroup,
  new THREE.BoxGeometry(BENCH_W - 0.072, 0.008, BENCH_D - 0.072),
  safetyOrangeMat,
  'BenchAccentTrim',
  0,
  0.036,
  0,
);

// Perimeter T-slot aluminum extrusions using THREE.Mechanical.ProfileExtrusionGeometry
const railSize = 0.042;
const railY = 0.074;
const railLongGeo = new Mech.ProfileExtrusionGeometry({
  profile: 't-slot',
  width: railSize,
  height: railSize,
  length: BENCH_W - railSize * 2,
});
const railShortGeo = new Mech.ProfileExtrusionGeometry({
  profile: 't-slot',
  width: railSize,
  height: railSize,
  length: BENCH_D - railSize * 2,
});

for (const sz of [-1, 1]) {
  const r = addMesh(
    workbenchGroup,
    railLongGeo,
    machinedSteelMat,
    sz > 0 ? 'TSlotRail_Front' : 'TSlotRail_Back',
    0,
    railY,
    sz * (BENCH_D * 0.5 - railSize * 0.5),
  );
  r.rotation.z = Math.PI / 2;
}
for (const sx of [-1, 1]) {
  const r = addMesh(
    workbenchGroup,
    railShortGeo,
    machinedSteelMat,
    sx < 0 ? 'TSlotRail_Left' : 'TSlotRail_Right',
    sx * (BENCH_W * 0.5 - railSize * 0.5),
    railY,
    0,
  );
  r.rotation.x = Math.PI / 2;
}
// Corner machined aluminum blocks
for (const sx of [-1, 1]) {
  for (const sz of [-1, 1]) {
    addMesh(
      workbenchGroup,
      new THREE.BoxGeometry(railSize + 0.004, railSize + 0.004, railSize + 0.004),
      darkSteelMat,
      `CornerBlock_${sx < 0 ? 'L' : 'R'}${sz < 0 ? 'B' : 'F'}`,
      sx * (BENCH_W * 0.5 - railSize * 0.5),
      railY,
      sz * (BENCH_D * 0.5 - railSize * 0.5),
    );
  }
}

// Precision beveled anodized dark optical breadboard tabletop (y = 0.096 -> 0.140)
const topBevel = 0.006;
const topShape = roundedRectShape(BENCH_W - 0.016, BENCH_D - 0.016, 0.028);
const topGeo = new THREE.ExtrudeGeometry(topShape, {
  depth: 0.032,
  bevelEnabled: true,
  bevelThickness: topBevel,
  bevelSize: topBevel,
  bevelSegments: 2,
  curveSegments: 10,
});
topGeo.rotateX(-Math.PI / 2);
addMesh(workbenchGroup, topGeo, anodizedTopMat, 'BreadboardTop', 0, 0.102, 0);

// Instanced optical breadboard threaded inserts grid
const holeCols = 13;
const holeRows = 7;
const holePositions = [];
for (let ix = 0; ix < holeCols; ix++) {
  for (let iz = 0; iz < holeRows; iz++) {
    const hx = lerp(-0.66, 0.66, ix / (holeCols - 1));
    const hz = lerp(-0.36, 0.36, iz / (holeRows - 1));
    if (Math.hypot(hx - BASE_X, hz - BASE_Z) < 0.21) continue;
    holePositions.push([hx, hz]);
  }
}
const holeInst = new THREE.InstancedMesh(
  new THREE.CylinderGeometry(0.005, 0.005, 0.0018, 8),
  darkSteelMat,
  holePositions.length,
);
holeInst.name = 'BreadboardHoles';
{
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3(1, 1, 1);
  const p = new THREE.Vector3();
  for (let i = 0; i < holePositions.length; i++) {
    p.set(holePositions[i][0], BENCH_TOP_Y + 0.0004, holePositions[i][1]);
    m4.compose(p, q, s);
    holeInst.setMatrixAt(i, m4);
  }
  holeInst.instanceMatrix.needsUpdate = true;
}
workbenchGroup.add(holeInst);

// Helper: machined pickup / dropoff pad with glowing status ring & corner guides
function buildWorkPad(name, x, z, glowMat) {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(x, BENCH_TOP_Y, z);

  const baseShape = roundedRectShape(0.188, 0.188, 0.022);
  const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
    depth: 0.006,
    bevelEnabled: true,
    bevelThickness: 0.002,
    bevelSize: 0.002,
    bevelSegments: 1,
    curveSegments: 8,
  });
  baseGeo.rotateX(-Math.PI / 2);
  addMesh(g, baseGeo, darkSteelMat, `${name}_Base`, 0, 0.002, 0);

  // Inner brushed steel landing plate (top exactly at PAD_TOP_Y - BENCH_TOP_Y = 0.008)
  addMesh(g, new THREE.BoxGeometry(0.118, 0.004, 0.118), machinedSteelMat, `${name}_Plate`, 0, 0.006, 0);

  // Glowing perimeter status strip
  const ring = addMesh(g, new THREE.TorusGeometry(0.078, 0.0028, 8, 32), glowMat, `${name}_StatusRing`, 0, 0.009, 0);
  ring.rotation.x = Math.PI / 2;

  // 4 subtle machined corner registration bumpers
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addMesh(g, new THREE.BoxGeometry(0.020, 0.009, 0.008), charcoalMat, `${name}_StopX`, sx * 0.056, 0.0115, sz * 0.064);
      addMesh(g, new THREE.BoxGeometry(0.008, 0.009, 0.020), charcoalMat, `${name}_StopZ`, sx * 0.064, 0.0115, sz * 0.056);
    }
  }
  placeBoltRing(g, boltM8Geo, machinedSteelMat, `${name}_Bolts`, 4, 0.106, 0.0095, 'y', 1, 0.65, Math.PI / 4);
  workbenchGroup.add(g);
  return g;
}

buildWorkPad('PickupPad_A', PAD_A_POS[0], PAD_A_POS[1], amberGlowMat);
buildWorkPad('DropoffPad_B', PAD_B_POS[0], PAD_B_POS[1], cyanGlowMat);

// Compact staging pads for spare payload cubes B and C
function buildStagingPad(name, x, z) {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(x, BENCH_TOP_Y, z);
  addMesh(g, new THREE.BoxGeometry(0.112, 0.008, 0.112), darkSteelMat, `${name}_Base`, 0, 0.004, 0);
  addMesh(g, new THREE.BoxGeometry(0.088, 0.002, 0.088), machinedSteelMat, `${name}_Plate`, 0, 0.008, 0);
  workbenchGroup.add(g);
  return g;
}

buildStagingPad('StagingPad_B', -0.58, -0.14);
buildStagingPad('StagingPad_C', 0.58, -0.14);

// Front-center Control Console
const consoleGroup = new THREE.Group();
consoleGroup.name = 'ControlConsole';
consoleGroup.position.set(0.0, BENCH_TOP_Y, 0.39);
workbenchGroup.add(consoleGroup);

const wedgeShape = new THREE.Shape();
wedgeShape.moveTo(-0.058, 0);
wedgeShape.lineTo(0.058, 0);
wedgeShape.lineTo(0.058, 0.024);
wedgeShape.lineTo(-0.050, 0.052);
wedgeShape.lineTo(-0.058, 0.045);
wedgeShape.closePath();
const wedgeGeo = new THREE.ExtrudeGeometry(wedgeShape, {
  depth: 0.28,
  bevelEnabled: true,
  bevelThickness: 0.004,
  bevelSize: 0.003,
  bevelSegments: 2,
});
wedgeGeo.translate(0, 0, -0.14);
wedgeGeo.rotateY(Math.PI / 2);
addMesh(consoleGroup, wedgeGeo, charcoalMat, 'ConsoleHousing', 0, 0.002, 0);

// Sloped brushed-steel faceplate
const facePlate = new THREE.Group();
facePlate.name = 'ConsoleFaceplate';
facePlate.position.set(0, 0.040, 0.002);
facePlate.rotation.x = Math.atan2(0.028, 0.108); // matches wedge slope (~14.5 deg)
consoleGroup.add(facePlate);

addMesh(facePlate, new THREE.BoxGeometry(0.256, 0.005, 0.092), machinedSteelMat, 'FaceplateMetal', 0, 0, 0);

// Tactile Cycle / Start Button (interactive toggleTransform)
addMesh(facePlate, new THREE.CylinderGeometry(0.032, 0.035, 0.008, 24), darkSteelMat, 'ControlButtonBezel', -0.072, 0.006, 0);
const controlButton = addMesh(
  facePlate,
  new THREE.CylinderGeometry(0.026, 0.027, 0.013, 24),
  greenGlowMat,
  'ControlButton',
  -0.072,
  0.012,
  0,
);

// Status indicator LED (cycles color on ControlButton press)
addMesh(facePlate, new THREE.CylinderGeometry(0.011, 0.012, 0.005, 16), darkSteelMat, 'StatusIndicatorBezel', 0.0, 0.004, -0.014);
const statusIndicator = addMesh(
  facePlate,
  new THREE.SphereGeometry(0.0085, 16, 12),
  statusLedMat,
  'StatusIndicator',
  0.0,
  0.008,
  -0.014,
);
// Secondary decorative display bar
addMesh(facePlate, new THREE.BoxGeometry(0.044, 0.003, 0.012), darkSteelMat, 'ConsoleDisplaySlot', 0.0, 0.0035, 0.016);
addMesh(facePlate, new THREE.BoxGeometry(0.034, 0.0035, 0.005), cyanGlowMat, 'ConsoleDisplayBar', 0.0, 0.0042, 0.016);

// E-Stop Mushroom Button (interactive toggleTransform)
addMesh(facePlate, new THREE.CylinderGeometry(0.032, 0.035, 0.008, 24), hazardYellowMat, 'EStopCollar', 0.072, 0.006, 0);
const estopGroup = new THREE.Group();
estopGroup.name = 'EStopButton';
estopGroup.position.set(0.072, 0.014, 0);
addMesh(estopGroup, new THREE.CylinderGeometry(0.010, 0.010, 0.011, 16), darkSteelMat, 'EStopStem', 0, -0.002, 0);
addMesh(estopGroup, new THREE.CylinderGeometry(0.026, 0.024, 0.013, 24), redButtonMat, 'EStopCap', 0, 0.007, 0);
facePlate.add(estopGroup);

// Safety Beacon Stack-Light Mast (back-left)
const beaconGroup = new THREE.Group();
beaconGroup.name = 'SafetyBeaconMast';
beaconGroup.position.set(-0.62, BENCH_TOP_Y, -0.35);
workbenchGroup.add(beaconGroup);

addMesh(
  beaconGroup,
  new Mech.FlangePlateGeometry({
    outerRadius: 0.044,
    thickness: 0.009,
    boreRadius: 0.014,
    boltCount: 4,
    boltCircleRadius: 0.033,
    boltHoleRadius: 0.0035,
    radialSegments: 24,
  }),
  darkSteelMat,
  'BeaconFlange',
  0,
  0.0045,
  0,
);
addMesh(beaconGroup, new THREE.CylinderGeometry(0.011, 0.013, 0.34, 16), machinedSteelMat, 'BeaconPole', 0, 0.179, 0);
addMesh(beaconGroup, new THREE.CylinderGeometry(0.025, 0.020, 0.018, 20), charcoalMat, 'BeaconHeadBase', 0, 0.355, 0);
addMesh(beaconGroup, new THREE.CylinderGeometry(0.024, 0.024, 0.032, 20), greenGlowMat, 'BeaconTierGreen', 0, 0.382, 0);
addMesh(beaconGroup, new THREE.CylinderGeometry(0.025, 0.025, 0.004, 20), charcoalMat, 'BeaconSep1', 0, 0.400, 0);
addMesh(beaconGroup, new THREE.CylinderGeometry(0.024, 0.024, 0.032, 20), amberGlowMat, 'BeaconTierAmber', 0, 0.418, 0);
addMesh(beaconGroup, new THREE.CylinderGeometry(0.025, 0.025, 0.004, 20), charcoalMat, 'BeaconSep2', 0, 0.436, 0);
const safetyBeaconCap = new THREE.Group();
safetyBeaconCap.name = 'SafetyBeacon';
safetyBeaconCap.position.set(0, 0.454, 0);
addMesh(safetyBeaconCap, new THREE.CylinderGeometry(0.024, 0.024, 0.028, 20), cyanGlowMat, 'BeaconTierTop', 0, 0, 0);
addMesh(safetyBeaconCap, new THREE.SphereGeometry(0.024, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), charcoalMat, 'BeaconCapDome', 0, 0.014, 0);
beaconGroup.add(safetyBeaconCap);

// Rear Junction Box + Flexible Umbilical Cable to Robot Base
const jbox = new THREE.Group();
jbox.name = 'JunctionBox';
jbox.position.set(0.0, BENCH_TOP_Y, -0.37);
workbenchGroup.add(jbox);
addMesh(jbox, new THREE.BoxGeometry(0.24, 0.088, 0.12), charcoalMat, 'JunctionBoxBody', 0, 0.044, 0);
addMesh(jbox, new THREE.BoxGeometry(0.224, 0.008, 0.104), darkSteelMat, 'JunctionBoxLid', 0, 0.090, 0);
addMesh(jbox, new THREE.CylinderGeometry(0.016, 0.018, 0.022, 16), machinedSteelMat, 'CableGland_Box', 0.045, 0.052, 0.068).rotation.x = Math.PI / 2;
addMesh(jbox, new THREE.CylinderGeometry(0.012, 0.014, 0.020, 16), brassMat, 'PneumaticFitting', -0.055, 0.052, 0.068).rotation.x = Math.PI / 2;

const umbilicalCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(0.045, BENCH_TOP_Y + 0.052, -0.30),
  new THREE.Vector3(0.055, BENCH_TOP_Y + 0.036, -0.25),
  new THREE.Vector3(0.025, BENCH_TOP_Y + 0.048, -0.205),
  new THREE.Vector3(0.0, BENCH_TOP_Y + 0.072, -0.178),
]);
addMesh(workbenchGroup, new THREE.TubeGeometry(umbilicalCurve, 20, 0.012, 10, false), rubberMat, 'UmbilicalCable');

const airCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(-0.055, BENCH_TOP_Y + 0.052, -0.30),
  new THREE.Vector3(-0.065, BENCH_TOP_Y + 0.028, -0.245),
  new THREE.Vector3(-0.035, BENCH_TOP_Y + 0.038, -0.20),
  new THREE.Vector3(-0.022, BENCH_TOP_Y + 0.062, -0.178),
]);
addMesh(workbenchGroup, new THREE.TubeGeometry(airCurve, 18, 0.006, 8, false), safetyOrangeMat, 'PneumaticHose');

// ---------------------------------------------------------------------------
// 7. Articulated 6-DOF Industrial Robot Arm
// ---------------------------------------------------------------------------
// --- Fixed Base Pedestal ---
const baseGroup = new THREE.Group();
baseGroup.name = 'Base';
robotGroup.add(baseGroup);

addMesh(
  baseGroup,
  new Mech.FlangePlateGeometry({
    outerRadius: 0.178,
    thickness: 0.020,
    boreRadius: 0.072,
    boltCount: 8,
    boltCircleRadius: 0.148,
    boltHoleRadius: 0.0085,
    radialSegments: 32,
  }),
  darkSteelMat,
  'BaseMountingFlange',
  0,
  0.010,
  0,
);
placeBoltRing(baseGroup, boltM8Geo, machinedSteelMat, 'BaseFlangeBolts', 8, 0.148, 0.020, 'y', 1, 1.25);

// Tapered cast pedestal drum
addMesh(baseGroup, new THREE.CylinderGeometry(0.118, 0.132, 0.115, 32), charcoalMat, 'BasePedestalDrum', 0, 0.0775, 0);
// Front CNC aluminum badge plate
addMesh(baseGroup, new THREE.BoxGeometry(0.088, 0.036, 0.012), machinedSteelMat, 'BaseNameplate', 0, 0.078, 0.124);
addMesh(baseGroup, new THREE.BoxGeometry(0.072, 0.008, 0.014), safetyOrangeMat, 'BaseNameplateStripe', 0, 0.086, 0.124);
// Rear cable bulkhead boss
addMesh(baseGroup, new THREE.BoxGeometry(0.076, 0.056, 0.044), darkSteelMat, 'BaseCablePort', 0, 0.068, -0.115);

// Exposed J1 slewing bearing & internal ring gear collar
addMesh(
  baseGroup,
  new Mech.BearingGeometry({
    innerRadius: 0.094,
    outerRadius: 0.122,
    width: 0.022,
    balls: 14,
    shielded: false,
    radialSegments: 28,
  }),
  machinedSteelMat,
  'BaseSlewBearing',
  0,
  0.146,
  0,
);
addMesh(
  baseGroup,
  new Mech.SpurGearGeometry({
    teeth: 34,
    module: 0.0068,
    thickness: 0.014,
    boreRadius: 0.095,
    profileSamples: 2,
  }),
  darkSteelMat,
  'BaseSlewRingGear',
  0,
  0.135,
  0,
);
// Side-mounted J1 pinion accent gear (animated)
const j1Pinion = addMesh(
  baseGroup,
  new Mech.SpurGearGeometry({
    teeth: 10,
    module: 0.0068,
    thickness: 0.016,
    boreRadius: 0.009,
    profileSamples: 2,
  }),
  brassMat,
  'BaseDrivePinion',
  0.1496,
  0.135,
  0,
);
addMesh(baseGroup, new THREE.CylinderGeometry(0.022, 0.022, 0.052, 16), charcoalMat, 'BasePinionHousing', 0.1496, 0.100, 0);

// --- J1: Base Turret (yaw around +Y) ---
const turretGroup = new THREE.Group();
turretGroup.name = 'BaseTurret';
turretGroup.position.set(0, TURRET_Y, 0);
baseGroup.add(turretGroup);

addMesh(turretGroup, new THREE.CylinderGeometry(0.118, 0.124, 0.036, 32), safetyOrangeMat, 'TurretCollar', 0, 0.012, 0);
addMesh(turretGroup, new THREE.BoxGeometry(0.172, 0.068, 0.168), safetyOrangeMat, 'TurretBlock', 0, 0.056, -0.010);

// Dual sculpted shoulder clevis cheeks
const cheekShape = taperedLinkShape(0.115, 0.078, 0.062);
const cheekGeo = new THREE.ExtrudeGeometry(cheekShape, {
  depth: 0.032,
  bevelEnabled: true,
  bevelThickness: 0.006,
  bevelSize: 0.005,
  bevelSegments: 2,
});
cheekGeo.translate(0, 0, -0.016);
cheekGeo.rotateY(Math.PI / 2);
for (const sx of [-1, 1]) {
  addMesh(turretGroup, cheekGeo, safetyOrangeMat, sx < 0 ? 'TurretCheek_L' : 'TurretCheek_R', sx * 0.078, 0.032, 0);
}

// Rear counterweight / servo drive pod
addMesh(turretGroup, new THREE.CylinderGeometry(0.052, 0.056, 0.115, 24), charcoalMat, 'TurretCounterweight', 0, 0.095, -0.105).rotation.x = Math.PI / 2;
addMesh(turretGroup, new THREE.CylinderGeometry(0.044, 0.044, 0.014, 24), machinedSteelMat, 'TurretRearCap', 0, 0.095, -0.166).rotation.x = Math.PI / 2;

// Side J2 servo motor cylinder + cooling fins
const j2Motor = new THREE.Group();
j2Motor.name = 'ShoulderServoMotor';
j2Motor.position.set(0.148, SHOULDER_OFFSET_Y, 0);
turretGroup.add(j2Motor);
addMesh(j2Motor, new THREE.CylinderGeometry(0.052, 0.052, 0.082, 24), charcoalMat, 'ShoulderMotorBody').rotation.z = Math.PI / 2;
for (let i = -3; i <= 3; i++) {
  addMesh(j2Motor, new THREE.CylinderGeometry(0.056, 0.056, 0.004, 24), darkSteelMat, `ShoulderFin_${i + 4}`, i * 0.010, 0, 0).rotation.z = Math.PI / 2;
}
addMesh(j2Motor, new THREE.CylinderGeometry(0.046, 0.050, 0.012, 24), machinedSteelMat, 'ShoulderMotorEndCap', 0.046, 0, 0).rotation.z = Math.PI / 2;

// Exposed J2 harmonic/bearing caps on both sides
const shoulderBearingGeo = new Mech.BearingGeometry({
  innerRadius: 0.034,
  outerRadius: 0.056,
  width: 0.018,
  balls: 12,
  shielded: false,
  radialSegments: 24,
});
for (const sx of [-1, 1]) {
  const b = addMesh(turretGroup, shoulderBearingGeo, machinedSteelMat, sx < 0 ? 'ShoulderBearing_L' : 'ShoulderBearing_R', sx * 0.102, SHOULDER_OFFSET_Y, 0);
  b.rotation.z = Math.PI / 2;
}
// Outer left J2 flange + bolt ring
const shFlangeL = addMesh(
  turretGroup,
  new Mech.FlangePlateGeometry({
    outerRadius: 0.062,
    thickness: 0.010,
    boreRadius: 0.022,
    boltCount: 6,
    boltCircleRadius: 0.048,
    boltHoleRadius: 0.004,
    radialSegments: 24,
  }),
  darkSteelMat,
  'ShoulderFlange_L',
  -0.114,
  SHOULDER_OFFSET_Y,
  0,
);
shFlangeL.rotation.z = Math.PI / 2;
placeBoltRing(turretGroup, boltM8Geo, machinedSteelMat, 'ShoulderBolts_L', 6, 0.048, -0.119, 'x', -1, 0.72);

// --- J2: Shoulder (pitch around +X; +pitch tilts +Y toward +Z) ---
const shoulderGroup = new THREE.Group();
shoulderGroup.name = 'Shoulder';
shoulderGroup.position.set(0, SHOULDER_OFFSET_Y, 0);
turretGroup.add(shoulderGroup);

// Shoulder pivot hub shaft
addMesh(shoulderGroup, new THREE.CylinderGeometry(0.032, 0.032, 0.25, 20), chromeMat, 'ShoulderAxleShaft').rotation.z = Math.PI / 2;

// Animated exposed J2 drive gear on left side
const j2DriveGear = addMesh(
  shoulderGroup,
  new Mech.SpurGearGeometry({
    teeth: 18,
    module: 0.0038,
    thickness: 0.010,
    boreRadius: 0.012,
    profileSamples: 2,
  }),
  brassMat,
  'ShoulderDriveGear',
  -0.128,
  0,
  0,
);
j2DriveGear.rotation.z = Math.PI / 2;

// Sculpted UpperArm assembly
const upperArmGroup = new THREE.Group();
upperArmGroup.name = 'UpperArm';
shoulderGroup.add(upperArmGroup);

// Central charcoal recessed structural spine
addMesh(upperArmGroup, new THREE.BoxGeometry(0.088, L1 - 0.04, 0.068), charcoalMat, 'UpperArmSpine', 0, L1 * 0.5, 0);

// Twin beveled safety-orange side beams
const upperBeamShape = taperedLinkShape(L1, 0.056, 0.046);
const upperBeamGeo = new THREE.ExtrudeGeometry(upperBeamShape, {
  depth: 0.022,
  bevelEnabled: true,
  bevelThickness: 0.005,
  bevelSize: 0.004,
  bevelSegments: 2,
});
upperBeamGeo.translate(0, 0, -0.011);
upperBeamGeo.rotateY(Math.PI / 2);
for (const sx of [-1, 1]) {
  addMesh(upperArmGroup, upperBeamGeo, safetyOrangeMat, sx < 0 ? 'UpperArmBeam_L' : 'UpperArmBeam_R', sx * 0.044, 0, 0);
}
// Machined steel lightening accent plates along upper arm
for (const sz of [-1, 1]) {
  addMesh(upperArmGroup, new THREE.BoxGeometry(0.054, 0.16, 0.006), machinedSteelMat, sz > 0 ? 'UpperArmPlate_F' : 'UpperArmPlate_B', 0, L1 * 0.5, sz * 0.036);
}
// Flexible black dress-pack conduit along back of upper arm
const armCableCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(-0.026, 0.04, -0.052),
  new THREE.Vector3(-0.038, 0.14, -0.072),
  new THREE.Vector3(-0.036, 0.25, -0.068),
  new THREE.Vector3(-0.022, L1 - 0.02, -0.048),
]);
addMesh(upperArmGroup, new THREE.TubeGeometry(armCableCurve, 16, 0.009, 8, false), rubberMat, 'UpperArmConduit');
// Cable clamps
for (const cy of [0.11, 0.25]) {
  addMesh(upperArmGroup, new THREE.CylinderGeometry(0.013, 0.013, 0.012, 12), machinedSteelMat, 'ConduitClamp', -0.036, cy, -0.069);
}

// --- J3: Elbow (pitch around +X) ---
const elbowGroup = new THREE.Group();
elbowGroup.name = 'Elbow';
elbowGroup.position.set(0, L1, 0);
shoulderGroup.add(elbowGroup);

// Elbow drum housing + bearings
addMesh(elbowGroup, new THREE.CylinderGeometry(0.048, 0.048, 0.132, 24), charcoalMat, 'ElbowDrum').rotation.z = Math.PI / 2;
const elbowBearingGeo = new Mech.BearingGeometry({
  innerRadius: 0.026,
  outerRadius: 0.044,
  width: 0.014,
  balls: 10,
  shielded: false,
  radialSegments: 22,
});
for (const sx of [-1, 1]) {
  addMesh(elbowGroup, elbowBearingGeo, machinedSteelMat, sx < 0 ? 'ElbowBearing_L' : 'ElbowBearing_R', sx * 0.068, 0, 0).rotation.z = Math.PI / 2;
  addMesh(elbowGroup, new THREE.CylinderGeometry(0.042, 0.046, 0.010, 22), darkSteelMat, sx < 0 ? 'ElbowCap_L' : 'ElbowCap_R', sx * 0.079, 0, 0).rotation.z = Math.PI / 2;
  placeBoltRing(elbowGroup, boltM8Geo, machinedSteelMat, sx < 0 ? 'ElbowBolts_L' : 'ElbowBolts_R', 6, 0.034, sx * 0.084, 'x', sx, 0.58);
}
// Rear elbow servo motor counterbalance block
addMesh(elbowGroup, new THREE.CylinderGeometry(0.038, 0.042, 0.086, 20), charcoalMat, 'ElbowMotorBlock', 0, -0.056, 0);
addMesh(elbowGroup, new THREE.CylinderGeometry(0.032, 0.036, 0.010, 20), safetyOrangeMat, 'ElbowMotorCap', 0, -0.102, 0);

// Lower Forearm barrel (J3 -> J4)
const forearmGroup = new THREE.Group();
forearmGroup.name = 'Forearm';
elbowGroup.add(forearmGroup);

addMesh(forearmGroup, new THREE.CylinderGeometry(0.040, 0.048, L2_LOWER - 0.012, 24), safetyOrangeMat, 'ForearmLowerBarrel', 0, L2_LOWER * 0.5, 0);
addMesh(forearmGroup, new THREE.CylinderGeometry(0.043, 0.043, 0.010, 24), machinedSteelMat, 'ForearmTrimCollar', 0, 0.048, 0);

// --- J4: ForearmRoll (roll around +Y) ---
const forearmRollGroup = new THREE.Group();
forearmRollGroup.name = 'ForearmRoll';
forearmRollGroup.position.set(0, L2_LOWER, 0);
forearmGroup.add(forearmRollGroup);

// Harmonic-drive roll collar with exposed gear ring
addMesh(forearmRollGroup, new THREE.CylinderGeometry(0.042, 0.042, 0.018, 24), darkSteelMat, 'J4HarmonicRing', 0, 0.002, 0);
addMesh(
  forearmRollGroup,
  new Mech.SpurGearGeometry({
    teeth: 26,
    module: 0.0034,
    thickness: 0.010,
    boreRadius: 0.028,
    profileSamples: 2,
  }),
  machinedSteelMat,
  'J4IndexGear',
  0,
  0.015,
  0,
);
// Upper tapered forearm barrel (J4 -> J5)
addMesh(forearmRollGroup, new THREE.CylinderGeometry(0.031, 0.039, L2_UPPER - 0.028, 24), safetyOrangeMat, 'ForearmUpperBarrel', 0, 0.020 + (L2_UPPER - 0.028) * 0.5, 0);
// Wrist clevis yoke prongs straddling J5
for (const sx of [-1, 1]) {
  addMesh(forearmRollGroup, new THREE.BoxGeometry(0.012, 0.046, 0.044), charcoalMat, sx < 0 ? 'WristYoke_L' : 'WristYoke_R', sx * 0.028, L2_UPPER - 0.014, 0);
}

// --- J5: Wrist (pitch around +X) ---
const wristGroup = new THREE.Group();
wristGroup.name = 'Wrist';
wristGroup.position.set(0, L2_UPPER, 0);
forearmRollGroup.add(wristGroup);

addMesh(wristGroup, new THREE.CylinderGeometry(0.024, 0.024, 0.048, 20), machinedSteelMat, 'WristPitchDrum').rotation.z = Math.PI / 2;
for (const sx of [-1, 1]) {
  addMesh(wristGroup, new THREE.CylinderGeometry(0.016, 0.016, 0.008, 16), brassMat, sx < 0 ? 'WristBushing_L' : 'WristBushing_R', sx * 0.036, 0, 0).rotation.z = Math.PI / 2;
}
addMesh(wristGroup, new THREE.CylinderGeometry(0.026, 0.030, WRIST_TO_ROLL - 0.004, 20), charcoalMat, 'WristNeck', 0, WRIST_TO_ROLL * 0.5, 0);

// --- J6: WristRoll (roll around +Y tool axis) ---
const wristRollGroup = new THREE.Group();
wristRollGroup.name = 'WristRoll';
wristRollGroup.position.set(0, WRIST_TO_ROLL, 0);
wristGroup.add(wristRollGroup);

addMesh(
  wristRollGroup,
  new Mech.FlangePlateGeometry({
    outerRadius: 0.036,
    thickness: ROLL_TO_GRIPPER,
    boreRadius: 0.012,
    boltCount: 6,
    boltCircleRadius: 0.027,
    boltHoleRadius: 0.0028,
    radialSegments: 24,
  }),
  machinedSteelMat,
  'ISO_ToolFlange',
  0,
  ROLL_TO_GRIPPER * 0.5,
  0,
);
placeBoltRing(wristRollGroup, boltM8Geo, darkSteelMat, 'ToolFlangeBolts', 6, 0.027, ROLL_TO_GRIPPER, 'y', 1, 0.42);

// --- Parallel 2-Finger Gripper ---
const gripperGroup = new THREE.Group();
gripperGroup.name = 'Gripper';
gripperGroup.position.set(0, ROLL_TO_GRIPPER, 0);
wristRollGroup.add(gripperGroup);

addMesh(gripperGroup, new THREE.CylinderGeometry(0.032, 0.034, 0.014, 20), darkSteelMat, 'GripperAdapter', 0, 0.007, 0);
// Glowing interactive status ring around adapter
const gripperStatusRing = addMesh(
  gripperGroup,
  new THREE.TorusGeometry(0.034, 0.0032, 10, 28),
  cyanGlowMat,
  'GripperStatusRing',
  0,
  0.008,
  0,
);
gripperStatusRing.rotation.x = Math.PI / 2;

// Main actuator housing block
const gripBodyShape = roundedRectShape(0.118, 0.056, 0.010);
const gripBodyGeo = new THREE.ExtrudeGeometry(gripBodyShape, {
  depth: 0.036,
  bevelEnabled: true,
  bevelThickness: 0.003,
  bevelSize: 0.003,
  bevelSegments: 1,
  curveSegments: 6,
});
gripBodyGeo.rotateX(-Math.PI / 2);
const gripperBody = addMesh(gripperGroup, gripBodyGeo, charcoalMat, 'GripperBody', 0, 0.016, 0);
// Safety-orange side stripe accents
for (const sz of [-1, 1]) {
  addMesh(gripperGroup, new THREE.BoxGeometry(0.096, 0.008, 0.003), safetyOrangeMat, 'GripperAccent', 0, 0.034, sz * 0.030);
}
// Dual hardened chrome linear guide rails along X
for (const sz of [-1, 1]) {
  addMesh(gripperGroup, new THREE.CylinderGeometry(0.005, 0.005, 0.128, 12), chromeMat, 'GripperGuideRail', 0, 0.054, sz * 0.014).rotation.z = Math.PI / 2;
}

// Helper: machined L-finger with ribbed rubber friction pad
// Inner pad surface sits at local x = -sx * 0.006 so placing finger at ±0.042 grips 0.072 cube flush!
function buildGripperFinger(name, sx) {
  const fg = new THREE.Group();
  fg.name = name;
  // Carriage block on guide rail
  addMesh(fg, new THREE.BoxGeometry(0.020, 0.018, 0.042), machinedSteelMat, `${name}_Carriage`, sx * 0.008, 0.054, 0);
  // Vertical aluminum jaw blade
  addMesh(fg, new THREE.BoxGeometry(0.010, 0.068, 0.034), machinedSteelMat, `${name}_Blade`, sx * 0.003, 0.094, 0);
  // Outer bevel rib
  addMesh(fg, new THREE.BoxGeometry(0.004, 0.048, 0.014), safetyOrangeMat, `${name}_Rib`, sx * 0.009, 0.090, 0);
  // Inner rubber grip pad (thickness 0.006, inner face at -sx * 0.006)
  addMesh(fg, new THREE.BoxGeometry(0.006, 0.044, 0.036), rubberMat, `${name}_Pad`, -sx * 0.003, GRIPPER_TO_TCP, 0);
  gripperGroup.add(fg);
  return fg;
}

const leftFinger = buildGripperFinger('GripperLeftFinger', -1);
const rightFinger = buildGripperFinger('GripperRightFinger', 1);

// ---------------------------------------------------------------------------
// 8. Machined Anodized Payload Cubes (A active, B & C staged)
// ---------------------------------------------------------------------------
function buildPayloadCube(name, bodyMat, bandMat, x, y, z) {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(x, y, z);

  const b = 0.005;
  const s = roundedRectShape(CUBE_SIZE - b * 2, CUBE_SIZE - b * 2, 0.007);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: CUBE_SIZE - b * 2,
    bevelEnabled: true,
    bevelThickness: b,
    bevelSize: b,
    bevelSegments: 2,
    curveSegments: 6,
  });
  geo.center();
  addMesh(g, geo, bodyMat, `${name}_Body`);

  // Recessed-look machined waist band
  addMesh(g, new THREE.BoxGeometry(CUBE_SIZE + 0.001, 0.014, CUBE_SIZE + 0.001), bandMat, `${name}_Band`);

  // Top & bottom alignment boss rings
  for (const sy of [-1, 1]) {
    addMesh(g, new THREE.CylinderGeometry(0.018, 0.020, 0.003, 20), darkSteelMat, `${name}_Boss`, 0, sy * (CUBE_HALF + 0.0005), 0);
    addMesh(g, new THREE.CylinderGeometry(0.009, 0.009, 0.004, 16), bandMat, `${name}_Pin`, 0, sy * (CUBE_HALF + 0.0008), 0);
  }
  payloadGroup.add(g);
  return g;
}

const payloadA = buildPayloadCube('PayloadCube_A', payloadSilverMat, safetyOrangeMat, PAD_A_POS[0], CUBE_REST_Y, PAD_A_POS[1]);
const payloadB = buildPayloadCube('PayloadCube_B', payloadCobaltMat, machinedSteelMat, -0.58, CUBE_REST_Y, -0.14);
const payloadC = buildPayloadCube('PayloadCube_C', payloadGoldMat, darkSteelMat, 0.58, CUBE_REST_Y, -0.14);

// ---------------------------------------------------------------------------
// 9. Assign Layers (`Robot Arm`, `Workbench`, `Payload`)
// ---------------------------------------------------------------------------
setLayer(workbenchGroup, 'Workbench');
setLayer(robotGroup, 'Robot Arm');
setLayer(payloadGroup, 'Payload');

// ---------------------------------------------------------------------------
// 10. Declarative Interactivity (`userData.interactivity` -> KHR_interactivity)
// ---------------------------------------------------------------------------
controlButton.userData.interactivity = {
  onSelect: [
    {
      action: 'toggleTransform',
      property: 'translation',
      from: [-0.072, 0.012, 0],
      to: [-0.072, 0.006, 0],
      duration: 0.14,
    },
    {
      action: 'cycleMaterialColor',
      target: 'StatusIndicator',
      colors: [
        [0.13, 0.77, 0.37, 1.0],
        [0.98, 0.57, 0.12, 1.0],
        [0.08, 0.72, 0.85, 1.0],
      ],
      duration: 0.2,
    },
  ],
};

estopGroup.userData.interactivity = {
  onSelect: [
    {
      action: 'toggleTransform',
      property: 'translation',
      from: [0.072, 0.014, 0],
      to: [0.072, 0.007, 0],
      duration: 0.12,
    },
  ],
};

safetyBeaconCap.userData.interactivity = {
  onSelect: [
    {
      action: 'toggleTransform',
      property: 'translation',
      from: [0, 0.454, 0],
      to: [0, 0.492, 0],
      duration: 0.28,
    },
    {
      action: 'toggleTransform',
      property: 'scale',
      from: [1, 1, 1],
      to: [1.16, 1.16, 1.16],
      duration: 0.28,
    },
  ],
};

gripperBody.userData.interactivity = {
  onSelect: [
    {
      action: 'toggleTransform',
      target: 'GripperStatusRing',
      property: 'scale',
      from: [1, 1, 1],
      to: [1.22, 1.22, 1.45],
      duration: 0.22,
    },
  ],
};

const qSpinPos = [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)];
const qSpinNeg = [0, -Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)];

payloadB.userData.interactivity = {
  onSelect: [
    {
      action: 'toggleTransform',
      property: 'translation',
      from: [-0.58, CUBE_REST_Y, -0.14],
      to: [-0.58, CUBE_REST_Y + 0.085, -0.14],
      duration: 0.35,
    },
    {
      action: 'toggleTransform',
      property: 'rotation',
      from: [0, 0, 0, 1],
      to: qSpinPos,
      duration: 0.35,
    },
  ],
};

payloadC.userData.interactivity = {
  onSelect: [
    {
      action: 'toggleTransform',
      property: 'translation',
      from: [0.58, CUBE_REST_Y, -0.14],
      to: [0.58, CUBE_REST_Y + 0.085, -0.14],
      duration: 0.35,
    },
    {
      action: 'toggleTransform',
      property: 'rotation',
      from: [0, 0, 0, 1],
      to: qSpinNeg,
      duration: 0.35,
    },
  ],
};

// ---------------------------------------------------------------------------
// 11. Analytical 6-DOF IK & Smooth 12s Looping Pick-and-Place Animation
// ---------------------------------------------------------------------------
function solveAndApplyPose(yaw, r, tcpY, gripClose, cubeYaw, carrying, restOnB) {
  // Wrist center directly above TCP so gripper points straight down (-Y)
  const wy = tcpY + TOOL_LEN;
  const dy = wy - SHOULDER_Y;
  const rawD = Math.hypot(r, dy);
  const d = Math.max(Math.abs(L1 - L2) + 0.004, Math.min(L1 + L2 - 0.004, rawD));

  const alpha = Math.atan2(r, dy);
  const cosB = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  const beta = Math.acos(cosB);
  const j2 = alpha - beta; // elbow-up

  const cosC = Math.max(-1, Math.min(1, (L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2)));
  const j3 = Math.PI - Math.acos(cosC);

  const j5 = Math.PI - j2 - j3;
  // With gripper pointing down (Rx(PI)), world yaw = yaw - j6; solve for cubeYaw
  const j6 = yaw - cubeYaw;

  turretGroup.rotation.y = yaw;
  shoulderGroup.rotation.x = j2;
  elbowGroup.rotation.x = j3;
  wristGroup.rotation.x = j5;
  wristRollGroup.rotation.y = j6;

  // Meshing accent gears
  j1Pinion.rotation.y = -yaw * (34 / 10);
  j2DriveGear.rotation.x = j2 * 2.0;

  // Parallel gripper fingers
  const fx = lerp(FINGER_OPEN_X, FINGER_CLOSED_X, gripClose);
  leftFinger.position.x = -fx;
  rightFinger.position.x = fx;

  // Sync active PayloadCube_A with gripper TCP while grasped
  if (carrying) {
    payloadA.position.set(
      BASE_X + Math.sin(yaw) * r,
      tcpY,
      BASE_Z + Math.cos(yaw) * r,
    );
    payloadA.rotation.set(0, cubeYaw, 0);
  } else if (restOnB) {
    payloadA.position.set(PAD_B_POS[0], CUBE_REST_Y, PAD_B_POS[1]);
    payloadA.rotation.set(0, Math.PI / 2, 0);
  } else {
    payloadA.position.set(PAD_A_POS[0], CUBE_REST_Y, PAD_A_POS[1]);
    payloadA.rotation.set(0, 0, 0);
  }
}

const HOVER_Y = 0.36;
const CARRY_Y = 0.43;
const PICK_Y = CUBE_REST_Y;

function animate(t) {
  const u = (((t % CYCLE_DURATION) + CYCLE_DURATION) % CYCLE_DURATION) / CYCLE_DURATION;

  let yaw = YAW_A;
  let r = PAD_RADIUS;
  let tcpY = HOVER_Y;
  let grip = 0;
  let cubeYaw = 0;
  let carrying = false;
  let restOnB = false;

  if (u < 0.07) {
    const s = smooth5(u / 0.07);
    tcpY = lerp(HOVER_Y, PICK_Y, s);
  } else if (u < 0.12) {
    const s = smooth5((u - 0.07) / 0.05);
    tcpY = PICK_Y;
    grip = s;
  } else if (u < 0.19) {
    const s = smooth5((u - 0.12) / 0.07);
    tcpY = lerp(PICK_Y, CARRY_Y, s);
    grip = 1;
    carrying = true;
  } else if (u < 0.33) {
    const s = smooth5((u - 0.19) / 0.14);
    yaw = lerp(YAW_A, YAW_B, s);
    r = PAD_RADIUS - 0.05 * Math.sin(Math.PI * s);
    tcpY = CARRY_Y + 0.055 * Math.sin(Math.PI * s);
    grip = 1;
    cubeYaw = lerp(0, Math.PI / 2, s);
    carrying = true;
  } else if (u < 0.40) {
    const s = smooth5((u - 0.33) / 0.07);
    yaw = YAW_B;
    tcpY = lerp(CARRY_Y, PICK_Y, s);
    grip = 1;
    cubeYaw = Math.PI / 2;
    carrying = true;
  } else if (u < 0.45) {
    const s = smooth5((u - 0.40) / 0.05);
    yaw = YAW_B;
    tcpY = PICK_Y;
    grip = 1 - s;
    cubeYaw = Math.PI / 2;
    restOnB = true;
  } else if (u < 0.50) {
    const s = smooth5((u - 0.45) / 0.05);
    yaw = YAW_B;
    tcpY = lerp(PICK_Y, HOVER_Y, s);
    cubeYaw = Math.PI / 2;
    restOnB = true;
  } else if (u < 0.57) {
    const s = smooth5((u - 0.50) / 0.07);
    yaw = YAW_B;
    tcpY = lerp(HOVER_Y, PICK_Y, s);
    cubeYaw = Math.PI / 2;
    restOnB = true;
  } else if (u < 0.62) {
    const s = smooth5((u - 0.57) / 0.05);
    yaw = YAW_B;
    tcpY = PICK_Y;
    grip = s;
    cubeYaw = Math.PI / 2;
    restOnB = true;
  } else if (u < 0.69) {
    const s = smooth5((u - 0.62) / 0.07);
    yaw = YAW_B;
    tcpY = lerp(PICK_Y, CARRY_Y, s);
    grip = 1;
    cubeYaw = Math.PI / 2;
    carrying = true;
  } else if (u < 0.83) {
    const s = smooth5((u - 0.69) / 0.14);
    yaw = lerp(YAW_B, YAW_A, s);
    r = PAD_RADIUS - 0.05 * Math.sin(Math.PI * s);
    tcpY = CARRY_Y + 0.055 * Math.sin(Math.PI * s);
    grip = 1;
    cubeYaw = lerp(Math.PI / 2, 0, s);
    carrying = true;
  } else if (u < 0.90) {
    const s = smooth5((u - 0.83) / 0.07);
    yaw = YAW_A;
    tcpY = lerp(CARRY_Y, PICK_Y, s);
    grip = 1;
    cubeYaw = 0;
    carrying = true;
  } else if (u < 0.95) {
    const s = smooth5((u - 0.90) / 0.05);
    yaw = YAW_A;
    tcpY = PICK_Y;
    grip = 1 - s;
    cubeYaw = 0;
  } else {
    const s = smooth5((u - 0.95) / 0.05);
    yaw = YAW_A;
    tcpY = lerp(PICK_Y, HOVER_Y, s);
    cubeYaw = 0;
  }

  solveAndApplyPose(yaw, r, tcpY, grip, cubeYaw, carrying, restOnB);
}

// Initialize rest pose to match t = 0 cleanly
animate(0);

// ---------------------------------------------------------------------------
// 12. Scene Metadata, Camera, Bookmarks & Studio Defaults
// ---------------------------------------------------------------------------
scene.userData.animationDuration = CYCLE_DURATION;
scene.userData.animationFps = 24;

scene.userData.bookmarks = [
  {
    name: 'Overview',
    eyePosition: [0.88, 1.15, 1.66],
    target: [0.0, 0.34, 0.02],
  },
  {
    name: 'Gripper Close-Up',
    eyePosition: [-0.06, 0.56, 0.66],
    target: [-0.42, 0.30, 0.22],
  },
  {
    name: 'Workbench Top',
    eyePosition: [0.0, 1.95, 0.28],
    target: [0.0, 0.16, 0.0],
  },
];

scene.userData.threeLive = {
  title: 'Robot Arm',
  subtitle: '6-DOF Pick & Place',
  cameraOptions: {
    cameraOrbit: '28deg 66deg 2.05m',
    cameraTarget: '0m 0.34m 0.02m',
    fieldOfView: '36deg',
    minFieldOfView: '14deg',
    maxFieldOfView: '60deg',
  },
  viewer: {
    autoplay: true,
    toneMapping: 'aces',
    exposure: 'auto',
    iblNeutrality: 0.75,
    shadowMaps: 'auto',
    shadowIntensity: 0.85,
    shadowSoftness: 0.6,
    ambientOcclusion: 'gtao',
    ambientOcclusionIntensity: 0.75,
    bloom: 0.18,
    bloomThreshold: 0.9,
    bloomRadius: 0.45,
  },
};

camera.position.set(0.88, 1.15, 1.66);
camera.lookAt(0.0, 0.34, 0.02);
