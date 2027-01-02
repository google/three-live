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

// Pacific ADU — Reference Architectural Scene (8.6 m x 6.2 m centerline, 14° shed roof).
// Coordinates: right-handed Y-up meters (+X = East, -Z = North, Y = 0 = F1 FFE).
// Matches examples/architecture/pacific-adu/cd_manifest.json and sheets/A1–A5.

const Arch = THREE.Architecture;

// ---------------------------------------------------------------------------
// 1. Shared Datums & Closed-Chain Checks
// ---------------------------------------------------------------------------
const W = 8.6;
const D = 6.2;
const HW = W / 2; // 4.3
const HD = D / 2; // 3.1
const T_EXT = 0.20;
const T_INT = 0.14;
const H_CLG = 2.90;
const T_SLAB = 0.25;
const EMBED = 0.003;
const X_SLEEP = 0.80;
const Z_BATH = 0.20;
const ROOF_PITCH_DEG = 14;
const ROOF_OVERHANG = 0.55;
const ROOF_THK = 0.26;

function assertChain(label, segs, expected) {
  const sum = segs.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - expected) > 0.0064) {
    throw new Error(`Chain ${label}: ${sum.toFixed(4)} != ${expected.toFixed(4)}`);
  }
}
assertChain('E-W', [T_EXT, (X_SLEEP - T_INT / 2) - (-HW + T_EXT / 2), T_INT, (HW - T_EXT / 2) - (X_SLEEP + T_INT / 2), T_EXT], W + T_EXT);
assertChain('N-S East', [T_EXT, (Z_BATH - T_INT / 2) - (-HD + T_EXT / 2), T_INT, (HD - T_EXT / 2) - (Z_BATH + T_INT / 2), T_EXT], D + T_EXT);

// ---------------------------------------------------------------------------
// 2. Semantic Materials (Nordic Oak / Warm Stucco neutral defaults)
// ---------------------------------------------------------------------------
function stdMat(name, color, roughness, metalness = 0, extra = {}) {
  const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  m.name = name;
  return m;
}
function texPreset(mat, preset, tile) {
  mat.userData = mat.userData || {};
  mat.userData.xr = {
    ...(mat.userData.xr || {}),
    material: { preset, uvSpace: 'world-metric', tileSizeMeters: tile },
  };
  return mat;
}

const M = {
  extStucco: texPreset(stdMat('Ext_Cladding_Stucco', 0xeae5dc, 0.86), 'stucco', [3.0, 3.0]),
  intDrywall: stdMat('Int_Wall_Drywall', 0xf3f1ec, 0.90),
  ceiling: stdMat('Int_Ceiling_Drywall', 0xf7f6f2, 0.92),
  floorOak: texPreset(stdMat('Floor_Living_Oak', 0xc9a882, 0.62), 'wood-plank', [2.0, 2.0]),
  floorTile: texPreset(stdMat('Floor_Bath_Tile', 0xd6d3cd, 0.52), 'ceramic-tile', [1.2, 1.2]),
  slabEdge: stdMat('Ext_Concrete_Slab', 0xb0ada6, 0.85),
  roofMetal: stdMat('Ext_Roof_StandingSeam', 0x3b424c, 0.48, 0.55),
  deckWood: texPreset(stdMat('Ext_Deck_Cedar', 0xa67c52, 0.72), 'wood-plank', [1.8, 1.8]),
  frameDark: stdMat('Window_Frame_Aluminum', 0x2b2f36, 0.42, 0.65),
  doorOak: stdMat('Door_Leaf_Oak', 0xb68d63, 0.58),
  doorWhite: stdMat('Door_Leaf_Painted', 0xefede8, 0.55),
  hardware: stdMat('Hardware_BrushedNickel', 0xc4c7cc, 0.30, 0.85),
  glass: stdMat('Glazing_Clear', 0xcfe4f0, 0.08, 0.05, { transparent: true, opacity: 0.28, depthWrite: false }),
  cabinet: stdMat('Cabinet_Primary_Oak', 0xc29e76, 0.58),
  counter: stdMat('Countertop_Quartz', 0xf2f0eb, 0.32),
  sofaFabric: stdMat('Furn_Sofa_Linen', 0x7e878e, 0.88),
  bedLinen: stdMat('Furn_Bed_Linen', 0xe6e1d8, 0.90),
  fixtureMetal: stdMat('Fixture_Brass', 0xc2a15f, 0.32, 0.82),
  fixtureBulb: stdMat('Fixture_Diffuser_LED', 0xfff3dc, 0.4, 0, { emissive: 0xffdfad, emissiveIntensity: 1.2 }),
  ground: stdMat('Site_Ground_Turf', 0x7b8c6b, 0.95),
};

// Ensure transparent glazing never casts opaque shadows (including multi-material kit meshes).
// Uses explicit attribute/index copying for Node + Boa sandbox compatibility.
function makeGlazingShadowFree(root) {
  const isGlassMat = (mat) => Boolean(mat && (mat.transparent || mat.opacity < 0.99 || /glass|glaz/i.test(mat.name || '')));
  const meshes = [];
  root.traverse((obj) => { if (obj.isMesh && obj.material) meshes.push(obj); });
  for (const obj of meshes) {
    if (Array.isArray(obj.material)) {
      if (obj.material.every(isGlassMat)) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      } else if (obj.material.some(isGlassMat) && obj.geometry && Array.isArray(obj.geometry.groups)) {
        const g = obj.geometry;
        const opaqueGroups = [];
        const glassGroups = [];
        for (const grp of g.groups) {
          if (isGlassMat(obj.material[grp.materialIndex])) glassGroups.push({ start: grp.start, count: grp.count, materialIndex: grp.materialIndex });
          else opaqueGroups.push({ start: grp.start, count: grp.count, materialIndex: grp.materialIndex });
        }
        if (opaqueGroups.length && glassGroups.length && obj.parent) {
          const glassGeo = new THREE.BufferGeometry();
          if (g.attributes) {
            for (const key of Object.keys(g.attributes)) {
              glassGeo.setAttribute(key, g.attributes[key]);
            }
          }
          if (g.index) glassGeo.setIndex(g.index);
          for (const grp of glassGroups) glassGeo.addGroup(grp.start, grp.count, grp.materialIndex);
          g.clearGroups();
          for (const grp of opaqueGroups) g.addGroup(grp.start, grp.count, grp.materialIndex);
          const glassMesh = new THREE.Mesh(glassGeo, obj.material);
          glassMesh.name = `${obj.name || 'Opening'}_Glass`;
          glassMesh.position.set(obj.position.x, obj.position.y, obj.position.z);
          glassMesh.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);
          glassMesh.scale.set(obj.scale.x, obj.scale.y, obj.scale.z);
          glassMesh.castShadow = false;
          glassMesh.receiveShadow = false;
          obj.parent.add(glassMesh);
          obj.castShadow = true;
          obj.receiveShadow = true;
        } else if (opaqueGroups.length) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      }
    } else if (isGlassMat(obj.material)) {
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  }
}

function makeLayer(name) {
  const g = new THREE.Group();
  g.name = name;
  g.userData = { layer: name };
  scene.add(g);
  return g;
}

const L_F1 = makeLayer('Floor 1');
const L_ROOF = makeLayer('Roof');
const L_INT = makeLayer('Interiors');
const L_FURN = makeLayer('Furnishings');
const L_LIGHT = makeLayer('Lighting');
const L_SITE = makeLayer('Site & Ground');

// ---------------------------------------------------------------------------
// 3. Floor Slab & Ceiling Plane (Floor 1)
// ---------------------------------------------------------------------------
const floorSlab = new THREE.Mesh(
  new Arch.SlabGeometry({ width: W + T_EXT, depth: D + T_EXT, thickness: T_SLAB, origin: 'top' }),
  M.floorOak,
);
floorSlab.name = 'Floor_F1_Slab';
floorSlab.position.set(0, 0, 0);
floorSlab.receiveShadow = true;
floorSlab.userData.walkable = true;
L_F1.add(floorSlab);

// Bath tile finish overlay (flush at y = +0.002 m)
const bathTile = new THREE.Mesh(new THREE.BoxGeometry(3.32, 0.004, 2.72), M.floorTile);
bathTile.name = 'Floor_Bath_Finish';
bathTile.position.set(2.535, 0.002, 1.635);
bathTile.receiveShadow = true;
bathTile.userData.walkable = true;
L_INT.add(bathTile);

// Flat finished ceiling slab at Y = 2.90 m (recessed beneath shed roof assembly)
const ceilingSlab = new THREE.Mesh(
  new Arch.SlabGeometry({ width: W + T_EXT, depth: D + T_EXT, thickness: 0.04, origin: 'bottom' }),
  M.ceiling,
);
ceilingSlab.name = 'Ceiling_F1_Plane';
ceilingSlab.position.set(0, H_CLG, 0);
ceilingSlab.receiveShadow = true;
L_F1.add(ceilingSlab);

// ---------------------------------------------------------------------------
// 4. Walls & Openings (embedded ±3 mm into slab/ceiling for watertight joins)
// ---------------------------------------------------------------------------
const wallYBot = -EMBED;
const wallH = H_CLG + 2 * EMBED;

const wallNet = Arch.buildWallNetwork(
  {
    levelY: 0,
    walls: [
      {
        id: 'adu-ext-n',
        start: [-HW, -HD],
        end: [HW, -HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'int',
        backMaterial: 'ext',
        returnMaterial: 'ext',
        openings: [{ id: 'W1_Rear', x: -1.70, y: 1.00 + EMBED, width: 1.80, height: 1.30 }],
      },
      {
        id: 'adu-ext-s',
        start: [-HW, HD],
        end: [HW, HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'ext',
        backMaterial: 'int',
        returnMaterial: 'ext',
        openings: [
          { id: 'D1_Front', x: -2.10, y: EMBED, width: 1.05, height: 2.15, allowFlushEdges: true },
          { id: 'W2_Front', x: -0.40, y: 0.75 + EMBED, width: 1.60, height: 1.55 },
        ],
      },
      {
        id: 'adu-ext-w',
        start: [-HW, -HD],
        end: [-HW, HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'ext',
        backMaterial: 'int',
        returnMaterial: 'ext',
      },
      {
        id: 'adu-ext-e',
        start: [HW, -HD],
        end: [HW, HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'int',
        backMaterial: 'ext',
        returnMaterial: 'ext',
        openings: [
          { id: 'W3_East_Bed', x: -1.45, y: 0.90 + EMBED, width: 1.40, height: 1.30 },
          { id: 'W4_East_Bath', x: 1.65, y: 1.40 + EMBED, width: 1.00, height: 0.90 },
        ],
      },
      {
        id: 'adu-part-sleep',
        start: [X_SLEEP, -HD],
        end: [X_SLEEP, HD],
        thickness: T_INT,
        baseY: wallYBot,
        height: wallH,
        materialKey: 'int',
        openings: [{ id: 'D2_Bedroom', x: -0.90, y: EMBED, width: 0.95, height: 2.10, allowFlushEdges: true }],
      },
      {
        id: 'adu-part-bath',
        start: [X_SLEEP, Z_BATH],
        end: [HW, Z_BATH],
        thickness: T_INT,
        baseY: wallYBot,
        height: wallH,
        materialKey: 'int',
        openings: [{ id: 'D3_Bath', x: 0.0, y: EMBED, width: 0.85, height: 2.10, allowFlushEdges: true }],
      },
    ],
  },
  { ext: M.extStucco, int: M.intDrywall, default: M.intDrywall },
);
wallNet.name = 'WallNetwork_F1';
wallNet.traverse((o) => {
  if (o.isMesh) {
    o.castShadow = true;
    o.receiveShadow = true;
  }
});
L_F1.add(wallNet);

const ops = wallNet.userData.openings || {};

function placeOpening(group, meta, yOverride, flipOut = false) {
  group.position.set(meta.position[0], yOverride != null ? yOverride : meta.position[1], meta.position[2]);
  group.rotation.y = meta.rotationY + (flipOut ? Math.PI : 0);
  makeGlazingShadowFree(group);
  L_F1.add(group);
  return group;
}

// Doors (world-space orientation via native resolveDoorOrientation)
const d1Orient = Arch.resolveDoorOrientation([-HW, HD], [HW, HD], { hingeToward: [-1, 0], swingToward: [0, -1] });
placeOpening(
  Arch.createDoorGroup(
    {
      name: 'D1_Front',
      style: 'half-lite',
      operation: 'swing',
      width: 1.05,
      height: 2.15,
      frameDepth: T_EXT,
      hinge: d1Orient.hinge,
      swingDirection: d1Orient.swingDirection,
    },
    [M.doorOak, M.glass, M.hardware],
  ),
  ops.D1_Front,
  0,
);

const d2Orient = Arch.resolveDoorOrientation([X_SLEEP, -HD], [X_SLEEP, HD], { hingeToward: [0, -1], swingToward: [1, 0] });
placeOpening(
  Arch.createDoorGroup(
    {
      name: 'D2_Bedroom',
      style: 'panel-2',
      operation: 'swing',
      width: 0.95,
      height: 2.10,
      frameDepth: T_INT,
      hinge: d2Orient.hinge,
      swingDirection: d2Orient.swingDirection,
    },
    [M.doorWhite, M.glass, M.hardware],
  ),
  ops.D2_Bedroom,
  0,
);

const d3Orient = Arch.resolveDoorOrientation([X_SLEEP, Z_BATH], [HW, Z_BATH], { slideToward: [1, 0] });
placeOpening(
  Arch.createDoorGroup(
    {
      name: 'D3_Bath',
      style: 'flush',
      operation: 'pocket',
      width: 0.85,
      height: 2.10,
      frameDepth: T_INT,
      slideSide: d3Orient.slideSide,
    },
    [M.doorWhite, M.glass, M.hardware],
  ),
  ops.D3_Bath,
  0,
);

// Windows (flipOut=true on North/East walls so exterior sill & outward sash face outside)
placeOpening(
  Arch.createWindowGroup({ name: 'W1_Rear', style: 'casement', width: 1.80, height: 1.30, frameDepth: T_EXT }, [M.frameDark, M.glass]),
  ops.W1_Rear,
  1.00,
  true,
);
placeOpening(
  Arch.createWindowGroup({ name: 'W2_Front', style: 'picture', mullionsX: 2, width: 1.60, height: 1.55, frameDepth: T_EXT }, [M.frameDark, M.glass]),
  ops.W2_Front,
  0.75,
);
placeOpening(
  Arch.createWindowGroup({ name: 'W3_East_Bed', style: 'double-hung', width: 1.40, height: 1.30, frameDepth: T_EXT }, [M.frameDark, M.glass]),
  ops.W3_East_Bed,
  0.90,
  true,
);
placeOpening(
  Arch.createWindowGroup({ name: 'W4_East_Bath', style: 'awning', width: 1.00, height: 0.90, frameDepth: T_EXT }, [M.frameDark, M.glass]),
  ops.W4_East_Bath,
  1.40,
  true,
);

// ---------------------------------------------------------------------------
// 5. Shed Roof (low on North -Z, high on South +Z, 14° pitch, 0.55 m overhang)
// ---------------------------------------------------------------------------
// Solid shed wedge closes the clerestory triangle cleanly above the 2.90 m ceiling plane.
// Pass explicit `height` so RoofGeometry uses full-span rise (D * tan(14°)).
const ROOF_SLOPE = Math.tan((ROOF_PITCH_DEG * Math.PI) / 180);
const WEDGE_FASCIA = 0.08;
const roofWedge = new THREE.Mesh(
  new Arch.RoofGeometry({
    style: 'shed',
    width: D + T_EXT,
    depth: W + T_EXT,
    height: (D + T_EXT) * ROOF_SLOPE,
    overhang: 0,
    fasciaHeight: WEDGE_FASCIA,
    solid: true,
  }),
  M.extStucco,
);
roofWedge.name = 'Roof_Shed_ClerestoryWedge';
roofWedge.rotation.y = -Math.PI / 2;
roofWedge.position.set(0, H_CLG, 0);
roofWedge.castShadow = true;
roofWedge.receiveShadow = true;
L_ROOF.add(roofWedge);

const roofDeck = new THREE.Mesh(
  new Arch.RoofGeometry({
    style: 'shed',
    width: D + T_EXT,
    depth: W + T_EXT,
    height: (D + T_EXT + 2 * ROOF_OVERHANG) * ROOF_SLOPE,
    overhang: ROOF_OVERHANG,
    thickness: ROOF_THK,
    fasciaHeight: ROOF_THK,
    solid: false,
  }),
  M.roofMetal,
);
roofDeck.name = 'Roof_Shed_StandingSeam';
roofDeck.rotation.y = -Math.PI / 2;
roofDeck.position.set(0, H_CLG + WEDGE_FASCIA - ROOF_OVERHANG * ROOF_SLOPE, 0);
roofDeck.castShadow = true;
roofDeck.receiveShadow = true;
L_ROOF.add(roofDeck);

// ---------------------------------------------------------------------------
// 6. Built-In Millwork (Interiors) & Minimal Furnishings (Furnishings)
// ---------------------------------------------------------------------------
const kitBase = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.88, 0.62), M.cabinet);
kitBase.name = 'Kitchen_BaseCabinets';
kitBase.position.set(-1.7, 0.44, -2.69);
kitBase.castShadow = true;
kitBase.receiveShadow = true;
L_INT.add(kitBase);

const kitTop = new THREE.Mesh(new THREE.BoxGeometry(3.44, 0.04, 0.66), M.counter);
kitTop.name = 'Kitchen_Countertop';
kitTop.position.set(-1.7, 0.90, -2.67);
kitTop.castShadow = true;
kitTop.receiveShadow = true;
L_INT.add(kitTop);

const bathVanity = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.84, 0.52), M.cabinet);
bathVanity.name = 'Bath_Vanity';
bathVanity.position.set(2.5, 0.42, 2.74);
bathVanity.castShadow = true;
bathVanity.receiveShadow = true;
L_INT.add(bathVanity);

const bathTop = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.04, 0.55), M.counter);
bathTop.name = 'Bath_VanityTop';
bathTop.position.set(2.5, 0.86, 2.71);
L_INT.add(bathTop);

const sofa = new THREE.Group();
sofa.name = 'Liv_Sofa';
const sofaSeat = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.42, 2.08), M.sofaFabric);
sofaSeat.position.set(0, 0.21, 0);
sofaSeat.castShadow = true;
sofaSeat.receiveShadow = true;
const sofaBack = new THREE.Mesh(new THREE.BoxGeometry(0.20, 0.40, 2.08), M.sofaFabric);
sofaBack.position.set(-0.36, 0.58, 0);
sofaBack.castShadow = true;
sofa.add(sofaSeat, sofaBack);
sofa.position.set(-3.25, 0, 0.1);
L_FURN.add(sofa);

const bed = new THREE.Group();
bed.name = 'Bed_Queen';
const bedBase = new THREE.Mesh(new THREE.BoxGeometry(1.60, 0.30, 2.04), M.doorOak);
bedBase.position.set(0, 0.15, 0);
bedBase.castShadow = true;
const mattress = new THREE.Mesh(new THREE.BoxGeometry(1.54, 0.26, 1.98), M.bedLinen);
mattress.position.set(0, 0.43, 0);
mattress.castShadow = true;
const headboard = new THREE.Mesh(new THREE.BoxGeometry(1.64, 0.95, 0.10), M.doorOak);
headboard.position.set(0, 0.52, -0.98);
bed.add(bedBase, mattress, headboard);
bed.position.set(2.9, 0, -1.6);
L_FURN.add(bed);

// ---------------------------------------------------------------------------
// 7. RCP-Scheduled Fixtures Only (Sheet A5: L1, L2, L3)
// ---------------------------------------------------------------------------
function addPendant(name, x, y, z) {
  const g = new THREE.Group();
  g.name = name;
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, H_CLG - y, 8), M.fixtureMetal);
  stem.position.set(0, (H_CLG - y) / 2, 0);
  const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.20, 0.14, 16), M.fixtureMetal);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 10), M.fixtureBulb);
  bulb.position.set(0, -0.05, 0);
  g.add(stem, shade, bulb);
  g.position.set(x, y, z);
  g.userData.xr = { lighting: { role: 'interior' } };
  L_LIGHT.add(g);
}
addPendant('Pendant_Living', -1.8, 2.35, 0.0);
addPendant('Pendant_Bedroom', 2.5, 2.40, -1.5);

const sconce = new THREE.Group();
sconce.name = 'Sconce_Bath';
const sBack = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.08, 0.04), M.fixtureMetal);
const sTube = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.42, 10), M.fixtureBulb);
sTube.rotation.z = Math.PI / 2;
sTube.position.set(0, 0, -0.04);
sconce.add(sBack, sTube);
sconce.position.set(2.5, 1.85, 2.98);
sconce.userData.xr = { lighting: { role: 'interior' } };
L_LIGHT.add(sconce);

// ---------------------------------------------------------------------------
// 8. Entry Deck & Ground Skirt (Site & Ground)
// ---------------------------------------------------------------------------
const entryDeck = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.22, 1.1), M.deckWood);
entryDeck.name = 'Ext_EntryDeck';
entryDeck.position.set(-2.1, -0.14, HD + T_EXT / 2 + 0.55);
entryDeck.castShadow = true;
entryDeck.receiveShadow = true;
entryDeck.userData.walkable = true;
L_SITE.add(entryDeck);

const groundPlane = new THREE.Mesh(new THREE.BoxGeometry(36, 0.04, 32), M.ground);
groundPlane.name = 'Site_Ground_Skirt';
groundPlane.position.set(0, -T_SLAB - 0.02, 0);
groundPlane.receiveShadow = true;
groundPlane.userData.walkable = true;
groundPlane.userData.boundsIgnore = true;
groundPlane.userData.xr = { boundsIgnore: true };
L_SITE.add(groundPlane);

// ---------------------------------------------------------------------------
// 9. Camera Framing, Solar Metadata & Curated Bookmarks
// ---------------------------------------------------------------------------
if (typeof camera !== 'undefined' && camera && camera.position) {
  camera.position.set(9.5, 5.2, 13.8);
  if (typeof camera.lookAt === 'function') camera.lookAt(0, 1.8, 0);
}

scene.userData.xr = {
  solar: { latitude: 37.77, longitude: -122.42, northYawDeg: 0 },
};

scene.userData.threeLive = {
  bookmarks: [
    { name: 'Exterior 3/4', mode: 'orbit', eye: [7.8, 3.6, 11.8], target: [0, 1.7, 0] },
    { name: 'South Entry', mode: 'walk', eye: [-2.1, 1.65, 10.5], target: [-1.4, 1.65, 3.1] },
    { name: 'Rear Garden', mode: 'walk', eye: [-6.5, 2.1, -10.0], target: [0, 1.6, 0] },
    { name: 'Living & Kitchen', mode: 'walk', eye: [-1.9, 1.30, 2.2], target: [-1.7, 1.30, -2.5] },
    { name: 'Bedroom Suite', mode: 'walk', eye: [1.35, 1.30, -0.45], target: [3.2, 1.30, -1.8] },
    { name: 'Bath', mode: 'walk', eye: [1.45, 1.30, 1.05], target: [2.8, 1.30, 2.7] },
  ],
};
