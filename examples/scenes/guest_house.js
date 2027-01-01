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

// Guest House — Modernist Backyard Home (8.6 m x 6.2 m centerline, 11° shed roof).
// Coordinates: right-handed Y-up meters (+X = East, -Z = North, Y = 0 = Interior FFE).

const Arch = THREE.Architecture;
const Furn = THREE.Furniture;
const Int = THREE.Interior;
const Land = THREE.Landscape;

// ---------------------------------------------------------------------------
// 1. Shared Datums & Closed-Chain Checks
// ---------------------------------------------------------------------------
const W = 8.6;
const D = 6.2;
const HW = W / 2; // 4.30
const HD = D / 2; // 3.10
const T_EXT = 0.20;
const T_INT = 0.14;
const H_CLG = 2.90;
const T_SLAB = 0.28;
const Y_GRADE = -T_SLAB; // -0.28
const EMBED = 0.003;

const X_SLEEP = 0.80; // Living/Kitchen (west) | Bedroom/Bath (east)
const Z_BATH = 0.35;  // Bedroom (north) | Bathroom (south)

const ROOF_PITCH_DEG = 11;
const ROOF_SLOPE = Math.tan((ROOF_PITCH_DEG * Math.PI) / 180);
const ROOF_OVERHANG = 0.72;
const ROOF_THK = 0.24;
const WEDGE_FASCIA = 0.08;

function assertChain(label, segs, expected) {
  let sum = 0;
  for (let i = 0; i < segs.length; i++) sum += segs[i];
  if (Math.abs(sum - expected) > 0.0064) {
    throw new Error(`Chain ${label}: ${sum.toFixed(4)} != ${expected.toFixed(4)}`);
  }
}
assertChain(
  'E-W',
  [T_EXT, (X_SLEEP - T_INT / 2) - (-HW + T_EXT / 2), T_INT, (HW - T_EXT / 2) - (X_SLEEP + T_INT / 2), T_EXT],
  W + T_EXT,
);
assertChain(
  'N-S East',
  [T_EXT, (Z_BATH - T_INT / 2) - (-HD + T_EXT / 2), T_INT, (HD - T_EXT / 2) - (Z_BATH + T_INT / 2), T_EXT],
  D + T_EXT,
);

// ---------------------------------------------------------------------------
// 2. Helpers: Procedural PBR Materials, Layers, Shadows & Lighting Tags
// ---------------------------------------------------------------------------
let PT = null;
try {
  if ('ProceduralTexture' in THREE && THREE.ProceduralTexture) {
    PT = THREE.ProceduralTexture;
  }
} catch (_e) {
  PT = null;
}

function stdMat(name, color, roughness, metalness = 0, extra = {}) {
  const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
  m.name = name;
  return m;
}

function procMat(name, preset, procOpts, matOpts = {}) {
  const base = { roughness: 0.75, metalness: 0, ...matOpts };
  if (PT && typeof PT.create === 'function') {
    try {
      const maps = PT.create(preset, { size: 128, seed: 7, ...procOpts });
      if (maps && typeof maps === 'object') {
        if (typeof procOpts.rotation === 'number' && procOpts.rotation !== 0) {
          const texKeys = ['map', 'normalMap', 'roughnessMap', 'aoMap', 'metalnessMap'];
          for (let i = 0; i < texKeys.length; i++) {
            const t = maps[texKeys[i]];
            if (t) t.rotation = procOpts.rotation;
          }
        }
        if (maps.map) {
          base.map = maps.map;
          base.color = 0xffffff;
        }
        if (maps.normalMap) {
          base.normalMap = maps.normalMap;
          if (typeof procOpts.normalScale === 'number' && THREE.Vector2) {
            base.normalScale = new THREE.Vector2(procOpts.normalScale, procOpts.normalScale);
          }
        }
        if (maps.roughnessMap) base.roughnessMap = maps.roughnessMap;
        if (maps.aoMap) base.aoMap = maps.aoMap;
        if (maps.metalnessMap) base.metalnessMap = maps.metalnessMap;
      }
    } catch (_e) {
      // Fall back to solid PBR parameters below.
    }
  }
  const m = new THREE.MeshStandardMaterial(base);
  m.name = name;
  return m;
}

function setCastReceive(obj, cast, receive) {
  obj.traverse((n) => {
    if (n.isMesh) {
      n.castShadow = cast;
      n.receiveShadow = receive;
    }
  });
  return obj;
}

function makeGlazingShadowFree(root) {
  const isGlass = (mat) => Boolean(mat && (mat.transparent || mat.opacity < 0.99 || /glass|glaz/i.test(mat.name || '')));
  const meshes = [];
  root.traverse((obj) => {
    if (obj.isMesh && obj.material) meshes.push(obj);
  });
  for (let i = 0; i < meshes.length; i++) {
    const obj = meshes[i];
    if (Array.isArray(obj.material)) {
      if (obj.material.every(isGlass)) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      } else if (obj.material.some(isGlass) && obj.geometry && Array.isArray(obj.geometry.groups)) {
        const g = obj.geometry;
        const opaqueGroups = [];
        const glassGroups = [];
        for (let k = 0; k < g.groups.length; k++) {
          const grp = g.groups[k];
          if (isGlass(obj.material[grp.materialIndex])) {
            glassGroups.push({ start: grp.start, count: grp.count, materialIndex: grp.materialIndex });
          } else {
            opaqueGroups.push({ start: grp.start, count: grp.count, materialIndex: grp.materialIndex });
          }
        }
        if (opaqueGroups.length && glassGroups.length && obj.parent) {
          const glassGeo = new THREE.BufferGeometry();
          if (g.attributes) {
            const keys = Object.keys(g.attributes);
            for (let a = 0; a < keys.length; a++) {
              glassGeo.setAttribute(keys[a], g.attributes[keys[a]]);
            }
          }
          if (g.index) glassGeo.setIndex(g.index);
          for (let k = 0; k < glassGroups.length; k++) {
            const grp = glassGroups[k];
            glassGeo.addGroup(grp.start, grp.count, grp.materialIndex);
          }
          g.clearGroups();
          for (let k = 0; k < opaqueGroups.length; k++) {
            const grp = opaqueGroups[k];
            g.addGroup(grp.start, grp.count, grp.materialIndex);
          }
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
    } else if (isGlass(obj.material)) {
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  }
}

function tagLighting(root, role, duskThreshold, fadeWidth, emissivePeak) {
  const trait = { role, duskThreshold, fadeWidth, emissivePeak };
  root.traverse((n) => {
    n.userData = n.userData || {};
    n.userData.xr = { ...(n.userData.xr || {}), lighting: trait };
  });
  return root;
}

function markWalkable(mesh) {
  mesh.userData = mesh.userData || {};
  mesh.userData.walkable = true;
  mesh.userData.xr = { ...(mesh.userData.xr || {}), navigable: 'walkable' };
  return mesh;
}

function makeLayer(name) {
  const g = new THREE.Group();
  g.name = name;
  g.userData = { layer: name };
  scene.add(g);
  return g;
}

// ---------------------------------------------------------------------------
// 3. Semantic Procedural PBR Palette
// ---------------------------------------------------------------------------
const M = {
  // Architectural envelope
  extStucco: procMat(
    'Ext_Cladding_Stucco',
    'stucco',
    { color: 0xe9e2d6, color2: 0xd9d0c1, roughness: 0.88, scale: 5, normalStrength: 0.45, repeat: [2.5, 2.5], seed: 11 },
    { color: 0xe9e2d6, roughness: 0.88 },
  ),
  extCedar: procMat(
    'Ext_Cladding_Cedar',
    'shiplap',
    { color: 0xa46f45, color2: 0x764b2b, roughness: 0.72, scale: 8, buttJoints: 0, normalStrength: 0.50, rotation: Math.PI / 2, repeat: [2.0, 2.0], seed: 17 },
    { color: 0xa46f45, roughness: 0.72 },
  ),
  cedarSoffit: procMat(
    'Ext_Roof_CedarSoffit',
    'shiplap',
    { color: 0xab774c, color2: 0x7e5130, roughness: 0.68, scale: 6, buttJoints: 0, normalStrength: 0.35, repeat: [4.0, 3.0], seed: 19 },
    { color: 0xab774c, roughness: 0.68 },
  ),
  roofMetal: procMat(
    'Ext_Roof_StandingSeam',
    'brushedMetal',
    { color: 0x2d3238, color2: 0x202429, roughness: 0.46, scale: 3, normalStrength: 0.2, repeat: [4.0, 4.0], seed: 23 },
    { color: 0x2d3238, roughness: 0.46, metalness: 0.62 },
  ),
  fasciaMetal: stdMat('Ext_Roof_Fascia', 0x23272c, 0.44, 0.65),
  intPlaster: procMat(
    'Int_Wall_Plaster',
    'stucco',
    { color: 0xf4f0e8, color2: 0xebe6dc, roughness: 0.90, scale: 6, normalStrength: 0.15, repeat: [3.0, 2.0], seed: 29 },
    { color: 0xf4f0e8, roughness: 0.90 },
  ),
  ceiling: stdMat('Int_Ceiling_Plaster', 0xf8f6f1, 0.92),
  baseboard: stdMat('Int_Trim_Baseboard', 0xfaf8f4, 0.56),
  floorOak: procMat(
    'Floor_Living_Oak',
    'wood',
    { color: 0xc59f75, color2: 0x9b764e, roughness: 0.52, scale: 4, normalStrength: 0.35, repeat: [4.5, 3.5], seed: 31 },
    { color: 0xc59f75, roughness: 0.52 },
  ),
  floorTile: procMat(
    'Floor_Bath_Tile',
    'stackedTile',
    { color: 0xd5d0c7, color2: 0xb5afa5, roughness: 0.48, scale: 3, normalStrength: 0.35, repeat: [4.0, 3.2], seed: 37 },
    { color: 0xd5d0c7, roughness: 0.48 },
  ),
  showerTile: procMat(
    'Wall_Shower_Tile',
    'subwayTile',
    { color: 0xe6e1d7, color2: 0xc7c1b6, roughness: 0.40, scale: 3, normalStrength: 0.35, repeat: [3.0, 3.0], seed: 41 },
    { color: 0xe6e1d7, roughness: 0.40 },
  ),
  concrete: procMat(
    'Ext_Concrete_Slab',
    'concrete',
    { color: 0xa5a097, color2: 0x878279, roughness: 0.86, scale: 3, normalStrength: 0.4, repeat: [3.0, 1.0], seed: 43 },
    { color: 0xa5a097, roughness: 0.86 },
  ),
  paver: procMat(
    'Site_Paver_Stone',
    'concrete',
    { color: 0xc9c2b5, color2: 0xa79f91, roughness: 0.78, scale: 4, normalStrength: 0.35, repeat: [1.5, 1.0], seed: 47 },
    { color: 0xc9c2b5, roughness: 0.78 },
  ),
  deckCedar: procMat(
    'Ext_Deck_Cedar',
    'wood',
    { color: 0x9f6f48, color2: 0x754d2f, roughness: 0.68, scale: 5, normalStrength: 0.40, repeat: [3.5, 2.0], seed: 53 },
    { color: 0x9f6f48, roughness: 0.68 },
  ),
  fenceCedar: procMat(
    'Site_Fence_Cedar',
    'wood',
    { color: 0x926440, color2: 0x674327, roughness: 0.74, scale: 5, normalStrength: 0.40, repeat: [2.5, 1.5], seed: 59 },
    { color: 0x926440, roughness: 0.74 },
  ),
  fenceBacking: stdMat('Site_Fence_Backing', 0x2c231b, 0.90),
  frameDark: stdMat('Window_Frame_Black', 0x22252a, 0.38, 0.72),
  doorOak: procMat(
    'Door_Leaf_Oak',
    'wood',
    { color: 0xb58d62, color2: 0x8a653f, roughness: 0.54, scale: 3, normalStrength: 0.28, repeat: [1.2, 2.2], seed: 61 },
    { color: 0xb58d62, roughness: 0.54 },
  ),
  walnut: procMat(
    'Furn_Walnut',
    'wood',
    { color: 0x5d3e28, color2: 0x3b2415, roughness: 0.38, scale: 3, normalStrength: 0.25, repeat: [2.0, 2.0], seed: 67 },
    { color: 0x5d3e28, roughness: 0.38 },
  ),
  whiteOak: procMat(
    'Furn_WhiteOak',
    'wood',
    { color: 0xc29c72, color2: 0x96724c, roughness: 0.50, scale: 3, normalStrength: 0.22, repeat: [2.0, 2.0], seed: 71 },
    { color: 0xc29c72, roughness: 0.50 },
  ),
  brass: stdMat('Hardware_BrushedBrass', 0xc9a55a, 0.28, 0.88),
  matteBlack: stdMat('Hardware_MatteBlack', 0x202226, 0.36, 0.78),
  glassClear: stdMat('Glazing_Clear', 0xc9e0ec, 0.06, 0.08, {
    transparent: true,
    opacity: 0.26,
    depthWrite: false,
  }),
  glassFrosted: stdMat('Glazing_Frosted', 0xdde6ea, 0.52, 0.02, {
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
  }),
  glassBacker: stdMat('Clerestory_ShadowBacker', 0x1e2228, 0.75, 0.1),
  quartz: procMat(
    'Countertop_Quartz',
    'marble',
    { color: 0xf1eee8, color2: 0xd9d4ca, roughness: 0.28, scale: 3, normalStrength: 0.08, repeat: [2.0, 1.0], seed: 73 },
    { color: 0xf1eee8, roughness: 0.28 },
  ),
  linenOat: procMat(
    'Furn_Linen_Oat',
    'fabric',
    { color: 0xdfd7ca, color2: 0xc9bfb0, roughness: 0.90, scale: 8, normalStrength: 0.30, repeat: [3.0, 3.0], seed: 79 },
    { color: 0xdfd7ca, roughness: 0.90 },
  ),
  linenCharcoal: procMat(
    'Furn_Linen_Sage',
    'fabric',
    { color: 0x6f7e6f, color2: 0x566456, roughness: 0.88, scale: 8, normalStrength: 0.28, repeat: [2.0, 2.0], seed: 83 },
    { color: 0x6f7e6f, roughness: 0.88 },
  ),
  terracottaFabric: procMat(
    'Furn_Accent_Terracotta',
    'fabric',
    { color: 0xb66246, color2: 0x914932, roughness: 0.86, scale: 7, normalStrength: 0.25, repeat: [2.0, 2.0], seed: 89 },
    { color: 0xb66246, roughness: 0.86 },
  ),
  cognacLeather: procMat(
    'Furn_Leather_Cognac',
    'leather',
    { color: 0x96512b, color2: 0x6e381b, roughness: 0.44, scale: 5, normalStrength: 0.28, repeat: [2.0, 2.0], seed: 97 },
    { color: 0x96512b, roughness: 0.44, metalness: 0.04 },
  ),
  rugCream: procMat(
    'Furn_Rug_Cream',
    'fabric',
    { color: 0xe4dcd0, color2: 0xcbc1b2, roughness: 0.95, scale: 10, normalStrength: 0.38, repeat: [4.0, 3.0], seed: 101 },
    { color: 0xe4dcd0, roughness: 0.95 },
  ),
  rugBorder: stdMat('Furn_Rug_Border', 0xbdb19f, 0.94),
  bedLinen: procMat(
    'Furn_Bed_Linen',
    'fabric',
    { color: 0xede8df, color2: 0xd8d1c5, roughness: 0.90, scale: 8, normalStrength: 0.22, repeat: [3.0, 3.0], seed: 103 },
    { color: 0xede8df, roughness: 0.90 },
  ),
  lawn: procMat(
    'Site_Lawn_Turf',
    'turf',
    { color: 0x637a4c, color2: 0x4b6037, roughness: 0.95, scale: 5, normalStrength: 0.35, repeat: [10.0, 8.0], seed: 107 },
    { color: 0x637a4c, roughness: 0.95 },
  ),
  contextGround: stdMat('Site_Ground_Context', 0x707d60, 0.96),
  mulch: procMat(
    'Site_Planter_Mulch',
    'soil',
    { color: 0x403125, color2: 0x2b2017, roughness: 0.96, scale: 6, normalStrength: 0.45, repeat: [6.0, 2.0], seed: 109 },
    { color: 0x403125, roughness: 0.96 },
  ),
  gravel: procMat(
    'Site_Walk_Gravel',
    'concrete',
    { color: 0x6e6a63, color2: 0x4f4c46, roughness: 0.94, scale: 12, normalStrength: 0.55, repeat: [3.0, 4.0], seed: 113 },
    { color: 0x6e6a63, roughness: 0.94 },
  ),
  steelEdging: stdMat('Site_Steel_Edging', 0x2b2d30, 0.52, 0.72),
  ceramicWhite: stdMat('Furn_Ceramic_White', 0xf3efe8, 0.24, 0.02),
  terracottaPot: stdMat('Furn_Terracotta_Pot', 0xb35d40, 0.72),
  lampBulbWarm: stdMat('Fixture_LED_Warm', 0xfff3dc, 0.3, 0, {
    emissive: 0xffc470,
    emissiveIntensity: 1.6,
  }),
  stainless: stdMat('Appliance_Stainless', 0xc7cacf, 0.32, 0.85),
  artCanvas: stdMat('Art_Canvas', 0xf6f1e7, 0.88),
  artOchre: stdMat('Art_Accent_Ochre', 0xc07447, 0.78),
  artSlate: stdMat('Art_Accent_Slate', 0x3b4d5c, 0.80),
  artSage: stdMat('Art_Accent_Sage', 0x738570, 0.82),
  foliageDeep: stdMat('Site_Foliage_Deep', 0x355034, 0.74),
  foliageMid: stdMat('Site_Foliage_Mid', 0x4e6e44, 0.70),
  foliageOlive: stdMat('Site_Foliage_Olive', 0x6d8057, 0.72),
  grassBlade: stdMat('Site_Grass_Blade', 0x7c8f56, 0.72),
};

// ---------------------------------------------------------------------------
// 4. Scene Layers (7 required semantic layers)
// ---------------------------------------------------------------------------
const L_ROOF = makeLayer('Roof & Ceiling');
const L_WALLS = makeLayer('Exterior Walls');
const L_OPENINGS = makeLayer('Windows & Doors');
const L_FURN = makeLayer('Furniture');
const L_KITCHEN_BATH = makeLayer('Kitchen & Bath');
const L_LIGHT = makeLayer('Lighting');
const L_SITE = makeLayer('Landscaping & Fence');

// ---------------------------------------------------------------------------
// 5. Floor Slab, Foundation Plinth & Walls (`Exterior Walls`)
// ---------------------------------------------------------------------------
const plinth = new THREE.Mesh(
  new THREE.BoxGeometry(W + T_EXT + 0.02, T_SLAB - 0.02, D + T_EXT + 0.02),
  M.concrete,
);
plinth.name = 'Foundation_Concrete_Plinth';
plinth.position.set(0, -(T_SLAB + 0.02) / 2, 0);
plinth.castShadow = true;
plinth.receiveShadow = true;
L_WALLS.add(plinth);

const floorSlab = new THREE.Mesh(
  new Arch.SlabGeometry({ width: W + T_EXT, depth: D + T_EXT, thickness: 0.04, origin: 'top' }),
  M.floorOak,
);
floorSlab.name = 'Floor_F1_OakSlab';
floorSlab.position.set(0, 0, 0);
floorSlab.receiveShadow = true;
markWalkable(floorSlab);
L_WALLS.add(floorSlab);

// Bath tile finish overlay (8 mm thick so Y+ is >= 5 mm above oak slab)
const bathTile = new THREE.Mesh(new THREE.BoxGeometry(3.32, 0.008, 2.57), M.floorTile);
bathTile.name = 'Floor_Bath_TileFinish';
bathTile.position.set(2.535, 0.004, 1.71);
bathTile.receiveShadow = true;
markWalkable(bathTile);
L_KITCHEN_BATH.add(bathTile);

const wallYBot = -EMBED;
const wallH = H_CLG + 2 * EMBED;

const wallNet = Arch.buildWallNetwork(
  {
    levelY: 0,
    walls: [
      {
        id: 'ext-n',
        start: [-HW, -HD],
        end: [HW, -HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'int',
        backMaterial: 'stucco',
        returnSplit: 0.5,
        baseboardHeight: 0.10,
        baseboardProjection: 0.016,
        baseboardSide: 'front',
        openings: [
          { id: 'W1_Kitchen', x: -2.20, y: 1.08 + EMBED, width: 2.10, height: 1.15 },
          { id: 'W2_Bed_North', x: 2.55, y: 1.55 + EMBED, width: 1.80, height: 0.72 },
        ],
      },
      {
        id: 'ext-s-west',
        start: [-HW, HD],
        end: [X_SLEEP, HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'cedar',
        backMaterial: 'int',
        returnSplit: 0.5,
        baseboardHeight: 0.10,
        baseboardProjection: 0.016,
        baseboardSide: 'back',
        openings: [
          { id: 'D1_Terrace', x: 0.0, y: EMBED, width: 3.20, height: 2.35, allowFlushEdges: true },
        ],
      },
      {
        id: 'ext-s-east',
        start: [X_SLEEP, HD],
        end: [HW, HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'stucco',
        backMaterial: 'int',
        returnSplit: 0.5,
        baseboardHeight: 0.10,
        baseboardProjection: 0.016,
        baseboardSide: 'back',
        openings: [
          { id: 'W5_Bath_South', x: 0.0, y: 1.78 + EMBED, width: 1.40, height: 0.52 },
        ],
      },
      {
        id: 'ext-w',
        start: [-HW, -HD],
        end: [-HW, HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'stucco',
        backMaterial: 'int',
        returnSplit: 0.5,
        baseboardHeight: 0.10,
        baseboardProjection: 0.016,
        baseboardSide: 'back',
        openings: [
          { id: 'W6_Living_West', x: 0.65, y: 0.55 + EMBED, width: 1.80, height: 1.75 },
        ],
      },
      {
        id: 'ext-e',
        start: [HW, -HD],
        end: [HW, HD],
        thickness: T_EXT,
        baseY: wallYBot,
        height: wallH,
        frontMaterial: 'int',
        backMaterial: 'stucco',
        returnSplit: 0.5,
        baseboardHeight: 0.10,
        baseboardProjection: 0.016,
        baseboardSide: 'front',
        openings: [
          { id: 'W3_Bed_East', x: -1.25, y: 0.55 + EMBED, width: 1.65, height: 1.75 },
          { id: 'W4_Bath_East', x: 1.70, y: 1.65 + EMBED, width: 1.30, height: 0.65 },
        ],
      },
      {
        id: 'part-sleep',
        start: [X_SLEEP, -HD],
        end: [X_SLEEP, HD],
        thickness: T_INT,
        baseY: wallYBot,
        height: wallH,
        materialKey: 'int',
        baseboardHeight: 0.10,
        baseboardProjection: 0.016,
        baseboardSide: 'both',
        openings: [
          { id: 'D2_Bedroom', x: -0.55, y: EMBED, width: 0.90, height: 2.15, allowFlushEdges: true },
        ],
      },
      {
        id: 'part-bath',
        start: [X_SLEEP, Z_BATH],
        end: [HW, Z_BATH],
        thickness: T_INT,
        baseY: wallYBot,
        height: wallH,
        materialKey: 'int',
        baseboardHeight: 0.10,
        baseboardProjection: 0.016,
        baseboardSide: 'both',
        openings: [
          { id: 'D3_Bath', x: -0.80, y: EMBED, width: 0.80, height: 2.15, allowFlushEdges: true },
        ],
      },
    ],
  },
  { stucco: M.extStucco, cedar: M.extCedar, int: M.intPlaster, trim: M.baseboard, default: M.intPlaster },
);
wallNet.name = 'WallNetwork_F1';
setCastReceive(wallNet, true, true);
L_WALLS.add(wallNet);

// Crisp vertical dark-metal reveal strip separating cedar siding and stucco on south facade
const claddingReveal = new THREE.Mesh(new THREE.BoxGeometry(0.032, H_CLG, 0.02), M.frameDark);
claddingReveal.name = 'Ext_South_CladdingReveal';
claddingReveal.position.set(X_SLEEP, H_CLG / 2, HD + T_EXT / 2 + 0.008);
claddingReveal.castShadow = true;
L_WALLS.add(claddingReveal);

// ---------------------------------------------------------------------------
// 6. Windows & Doors (`Windows & Doors` — shadow-free split glazing)
// ---------------------------------------------------------------------------
const ops = wallNet.userData.openings || {};

function placeOpening(group, meta, yOverride, flipOut = false) {
  if (!meta) return group;
  group.position.set(meta.position[0], yOverride != null ? yOverride : meta.position[1], meta.position[2]);
  group.rotation.y = meta.rotationY + (flipOut ? Math.PI : 0);
  makeGlazingShadowFree(group);
  L_OPENINGS.add(group);
  return group;
}

// Wide 3-panel OXO sliding glass terrace door
placeOpening(
  Arch.createDoorGroup(
    {
      name: 'D1_Terrace',
      style: 'full-lite',
      operation: 'slider',
      trackPattern: 'OXO',
      width: 3.20,
      height: 2.35,
      frameDepth: T_EXT,
      stileWidth: 0.065,
      railWidth: 0.065,
      bottomRailHeight: 0.10,
      handle: 'pull',
      linkedLeaves: true,
    },
    { frame: M.frameDark, leaf: M.frameDark, glass: M.glassClear, hardware: M.matteBlack, track: M.frameDark },
  ),
  ops.D1_Terrace,
  0,
);

// Interior oak bedroom swing door
const d2Orient = Arch.resolveDoorOrientation([X_SLEEP, -HD], [X_SLEEP, HD], {
  hingeToward: [0, 1],
  swingToward: [1, 0],
});
placeOpening(
  Arch.createDoorGroup(
    {
      name: 'D2_Bedroom',
      style: 'flush',
      operation: 'swing',
      width: 0.90,
      height: 2.15,
      frameDepth: T_INT,
      hinge: d2Orient.hinge,
      swingDirection: d2Orient.swingDirection,
      handle: 'lever',
      grainDirection: 'vertical',
    },
    { frame: M.doorOak, leaf: M.doorOak, glass: M.glassClear, hardware: M.brass },
  ),
  ops.D2_Bedroom,
  0,
);

// Interior oak bathroom pocket door (slides east into solid 2.05 m cavity)
if (typeof Arch.checkPocketCavity === 'function') {
  const pocketCheck = Arch.checkPocketCavity({
    name: 'D3_Bath',
    wallStart: [X_SLEEP, Z_BATH],
    wallEnd: [HW, Z_BATH],
    openingDistFromStart: 0.55,
    openingWidth: 0.80,
    slideToward: [1, 0],
  });
  if (pocketCheck && pocketCheck.ok === false) {
    throw new Error(`Pocket cavity invalid: ${pocketCheck.reason || 'insufficient cavity'}`);
  }
}
const d3Orient = Arch.resolveDoorOrientation([X_SLEEP, Z_BATH], [HW, Z_BATH], { slideToward: [1, 0] });
placeOpening(
  Arch.createDoorGroup(
    {
      name: 'D3_Bath',
      style: 'flush',
      operation: 'pocket',
      pocketRecess: 'flush',
      width: 0.80,
      height: 2.15,
      frameDepth: T_INT,
      slideSide: d3Orient.slideSide,
      handle: 'recessed-pull',
      grainDirection: 'vertical',
    },
    { frame: M.doorOak, leaf: M.doorOak, glass: M.glassClear, hardware: M.brass, track: M.frameDark },
  ),
  ops.D3_Bath,
  0,
);

// Windows (flipOut = true on North/East walls whose outward normal is local -Z)
const winClearMats = { extFrame: M.frameDark, intFrame: M.frameDark, glass: M.glassClear };
const winFrostMats = { extFrame: M.frameDark, intFrame: M.frameDark, glass: M.glassFrosted };

placeOpening(
  Arch.createWindowGroup(
    { name: 'W1_Kitchen', style: 'slider', trackPattern: 'XO', width: 2.10, height: 1.15, frameDepth: T_EXT, origin: 'sill' },
    winClearMats,
  ),
  ops.W1_Kitchen,
  1.08,
  true,
);
placeOpening(
  Arch.createWindowGroup(
    { name: 'W2_Bed_North', style: 'awning', width: 1.80, height: 0.72, frameDepth: T_EXT, origin: 'sill' },
    winClearMats,
  ),
  ops.W2_Bed_North,
  1.55,
  true,
);
placeOpening(
  Arch.createWindowGroup(
    { name: 'W3_Bed_East', style: 'casement', leaves: 2, width: 1.65, height: 1.75, frameDepth: T_EXT, origin: 'sill' },
    winClearMats,
  ),
  ops.W3_Bed_East,
  0.55,
  true,
);
placeOpening(
  Arch.createWindowGroup(
    { name: 'W4_Bath_East', style: 'awning', width: 1.30, height: 0.65, frameDepth: T_EXT, origin: 'sill' },
    winFrostMats,
  ),
  ops.W4_Bath_East,
  1.65,
  true,
);
placeOpening(
  Arch.createWindowGroup(
    { name: 'W5_Bath_South', style: 'picture', mullionsX: 1, width: 1.40, height: 0.52, frameDepth: T_EXT, origin: 'sill' },
    winFrostMats,
  ),
  ops.W5_Bath_South,
  1.78,
  false,
);
placeOpening(
  Arch.createWindowGroup(
    { name: 'W6_Living_West', style: 'picture', mullionsX: 2, width: 1.80, height: 1.75, frameDepth: T_EXT, origin: 'sill' },
    winClearMats,
  ),
  ops.W6_Living_West,
  0.55,
  false,
);

// ---------------------------------------------------------------------------
// 7. Sloped Shed Roof, Cedar Soffit, Standing Seams & Ceiling (`Roof & Ceiling`)
// ---------------------------------------------------------------------------
const ceilingSlab = new THREE.Mesh(
  new Arch.SlabGeometry({ width: W + T_EXT - 0.08, depth: D + T_EXT - 0.08, thickness: 0.028, origin: 'bottom' }),
  M.ceiling,
);
ceilingSlab.name = 'Ceiling_F1_Plane';
ceilingSlab.position.set(0, H_CLG - 0.028, 0);
ceilingSlab.receiveShadow = true;
L_ROOF.add(ceilingSlab);

const outerW = W + T_EXT; // 8.80
const outerD = D + T_EXT; // 6.40

const roofWedge = new THREE.Mesh(
  new Arch.RoofGeometry({
    style: 'shed',
    width: outerD,
    depth: outerW,
    height: outerD * ROOF_SLOPE,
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

// South clerestory ribbon transoms (architectural accent band along the high south wedge face)
const clereY = H_CLG + 0.62;
const clereH = 0.56;
const clereZ = outerD / 2 + 0.012;
const clereSpecs = [
  { name: 'Clerestory_West', x: -1.75, w: 4.30, divs: 3 },
  { name: 'Clerestory_East', x: 2.55, w: 2.60, divs: 2 },
];
for (let i = 0; i < clereSpecs.length; i++) {
  const cs = clereSpecs[i];
  const cg = new THREE.Group();
  cg.name = cs.name;
  cg.position.set(cs.x, clereY, clereZ);

  const backer = new THREE.Mesh(new THREE.BoxGeometry(cs.w - 0.08, clereH - 0.08, 0.014), M.glassBacker);
  backer.name = `${cs.name}_Backer`;
  backer.position.set(0, 0, -0.004);
  cg.add(backer);

  const pane = new THREE.Mesh(new THREE.BoxGeometry(cs.w - 0.08, clereH - 0.08, 0.008), M.glassClear);
  pane.name = `${cs.name}_Glass`;
  pane.position.set(0, 0, 0.010);
  pane.castShadow = false;
  pane.receiveShadow = false;
  cg.add(pane);

  const topBar = new THREE.Mesh(new THREE.BoxGeometry(cs.w, 0.045, 0.045), M.frameDark);
  topBar.name = `${cs.name}_Head`;
  topBar.position.set(0, clereH / 2 - 0.0225, 0.012);
  const botBar = new THREE.Mesh(new THREE.BoxGeometry(cs.w, 0.045, 0.055), M.frameDark);
  botBar.name = `${cs.name}_Sill`;
  botBar.position.set(0, -clereH / 2 + 0.0225, 0.016);
  cg.add(topBar, botBar);

  for (let m = 0; m <= cs.divs; m++) {
    const mx = -cs.w / 2 + (m / cs.divs) * cs.w;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.042, clereH, 0.045), M.frameDark);
    post.name = `${cs.name}_Mullion_${m}`;
    post.position.set(mx, 0, 0.012);
    cg.add(post);
  }
  L_ROOF.add(cg);
}

const roofSpanD = outerD + 2 * ROOF_OVERHANG;
const roofSpanW = outerW + 2 * ROOF_OVERHANG;
const roofRise = roofSpanD * ROOF_SLOPE;
const roofBaseY = H_CLG + WEDGE_FASCIA - ROOF_OVERHANG * ROOF_SLOPE;

// RoofGeometry upDownSides groups: 0 = top (standing seam), 1 = bottom (cedar soffit), 2 = sides (fascia)
const roofDeck = new THREE.Mesh(
  new Arch.RoofGeometry({
    style: 'shed',
    width: outerD,
    depth: outerW,
    height: roofRise,
    overhang: ROOF_OVERHANG,
    thickness: ROOF_THK,
    fasciaHeight: ROOF_THK,
    solid: false,
  }),
  [M.roofMetal, M.cedarSoffit, M.fasciaMetal],
);
roofDeck.name = 'Roof_Shed_StandingSeamDeck';
roofDeck.rotation.y = -Math.PI / 2;
roofDeck.position.set(0, roofBaseY, 0);
roofDeck.castShadow = true;
roofDeck.receiveShadow = true;
L_ROOF.add(roofDeck);

// Instanced standing-seam metal ribs along the sloped roof plane
const ribCount = 24;
const slopeLen = Math.hypot(roofSpanD, roofRise) - 0.06;
const pitchRad = (ROOF_PITCH_DEG * Math.PI) / 180;
const ribGeo = new THREE.BoxGeometry(0.024, 0.032, slopeLen);
const ribInst = new THREE.InstancedMesh(ribGeo, M.fasciaMetal, ribCount);
ribInst.name = 'Roof_StandingSeam_Ribs';
ribInst.castShadow = true;
ribInst.receiveShadow = true;
const dummyMat = new THREE.Matrix4();
const dummyQuat = new THREE.Quaternion();
const dummyPos = new THREE.Vector3();
const dummyScale = new THREE.Vector3(1, 1, 1);
const dummyEuler = new THREE.Euler(-pitchRad, 0, 0);
dummyQuat.setFromEuler(dummyEuler);
const roofTopMidY = roofBaseY + ROOF_THK + roofRise / 2 + 0.014;
for (let i = 0; i < ribCount; i++) {
  const rx = -roofSpanW / 2 + 0.16 + (i / (ribCount - 1)) * (roofSpanW - 0.32);
  dummyPos.set(rx, roofTopMidY, 0);
  dummyMat.compose(dummyPos, dummyQuat, dummyScale);
  ribInst.setMatrixAt(i, dummyMat);
}
if (ribInst.instanceMatrix) ribInst.instanceMatrix.needsUpdate = true;
L_ROOF.add(ribInst);

// ---------------------------------------------------------------------------
// 8. Kitchen & Bath (`Kitchen & Bath` — real THREE.Interior kit builders)
// ---------------------------------------------------------------------------
const kitchenRun = Int.createCabinetRunGroup(
  {
    name: 'Kitchen_BaseRun',
    type: 'base',
    height: 0.88,
    depth: 0.62,
    doorStyle: 'gola',
    hardware: 'none',
    continuousToeKick: true,
    countertop: {
      thickness: 0.035,
      frontOverhang: 0.025,
      backsplashHeight: 0.14,
      separateBacksplash: false,
      cutouts: [{ x: -0.60, z: 0.01, width: 0.66, depth: 0.38, shape: 'rounded-rect', cornerRadius: 0.02 }],
    },
    modules: [
      { kind: 'cabinet', type: 'base', width: 0.55, drawers: 3 },
      { kind: 'cabinet', type: 'sink-base', width: 0.90, doors: 2 },
      { kind: 'cabinet', type: 'base', width: 0.55, drawers: 3 },
      { kind: 'gap', width: 0.78, splitCountertop: true },
      { kind: 'cabinet', type: 'base', width: 0.42, drawers: 2 },
    ],
  },
  {
    cabinet_box: M.whiteOak,
    cabinet_front: M.whiteOak,
    cabinet_interior: 'maple-interior',
    toe_kick: M.matteBlack,
    countertop: M.quartz,
    hardware: M.brass,
  },
);
// Total width = 0.55 + 0.90 + 0.55 + 0.78 + 0.42 = 3.20 m. Start at x = -3.32 -> center -1.72.
kitchenRun.position.set(-1.72, 0, -2.67);
setCastReceive(kitchenRun, true, true);
L_KITCHEN_BATH.add(kitchenRun);

// Counter-depth French-door refrigerator (x = -4.16..-3.32 -> center -3.74)
const fridgeGeo = new Int.ApplianceGeometry({
  type: 'refrigerator',
  style: 'french-door',
  width: 0.84,
  height: 1.98,
  counterDepth: true,
  waterDispenser: false,
});
const fridge = new THREE.Mesh(
  fridgeGeo,
  Int.materials(fridgeGeo, { appliance_body: M.stainless, appliance_trim: M.matteBlack, hardware: M.stainless }),
);
fridge.name = 'Kitchen_Refrigerator';
fridge.position.set(-3.74, 0, -2.64);
fridge.castShadow = true;
fridge.receiveShadow = true;
L_KITCHEN_BATH.add(fridge);

// Bridge cabinet above refrigerator
const fridgeCabGeo = new Int.CabinetGeometry({
  type: 'bridge',
  width: 0.84,
  height: 0.46,
  depth: 0.62,
  doors: 2,
  doorStyle: 'gola',
  hardware: 'none',
});
const fridgeCab = new THREE.Mesh(
  fridgeCabGeo,
  Int.materials(fridgeCabGeo, { cabinet_box: M.whiteOak, cabinet_front: M.whiteOak }),
);
fridgeCab.name = 'Kitchen_BridgeCabinet';
fridgeCab.position.set(-3.74, 2.02, -2.67);
fridgeCab.castShadow = true;
fridgeCab.receiveShadow = true;
L_KITCHEN_BATH.add(fridgeCab);

// 30" Induction Range in the 0.78 m gap (gap center = -3.32 + 2.00 + 0.39 = -0.93)
const rangeGeo = new Int.ApplianceGeometry({
  type: 'range',
  fuel: 'induction',
  width: 0.76,
  height: 0.91,
  depth: 0.64,
  burners: 4,
  ovens: 1,
  backguard: false,
});
const range = new THREE.Mesh(
  rangeGeo,
  Int.materials(rangeGeo, { appliance_body: M.stainless, appliance_trim: M.matteBlack, hardware: M.stainless }),
);
range.name = 'Kitchen_Range';
range.position.set(-0.93, 0, -2.65);
range.castShadow = true;
range.receiveShadow = true;
L_KITCHEN_BATH.add(range);

// Wall-mounted chimney range hood above range
const hoodGeo = new Int.ApplianceGeometry({
  type: 'range-hood',
  style: 'chimney-wall',
  width: 0.76,
  height: 0.40,
  chimneyHeight: 0.76,
});
const hood = new THREE.Mesh(
  hoodGeo,
  Int.materials(hoodGeo, { appliance_body: M.matteBlack, appliance_trim: M.matteBlack }),
);
hood.name = 'Kitchen_RangeHood';
hood.position.set(-0.93, 1.72, -2.73);
hood.castShadow = true;
L_KITCHEN_BATH.add(hood);

// Drop-in stainless kitchen sink + pull-down gooseneck faucet (sink-base center = -2.32)
const sinkGeo = new Int.SinkGeometry({
  category: 'kitchen',
  style: 'drop-in',
  width: 0.70,
  depth: 0.42,
  height: 0.21,
  bowls: 1,
  drainPosition: 'rear',
});
const kSink = new THREE.Mesh(
  sinkGeo,
  Int.materials(sinkGeo, { basin: M.stainless, ceramic: M.stainless, hardware: M.stainless }),
);
kSink.name = 'Kitchen_Sink';
kSink.position.set(-2.32, 0.71, -2.66);
L_KITCHEN_BATH.add(kSink);

const faucetGeo = new Int.FaucetGeometry({
  category: 'kitchen',
  sprayHead: 'pull-down',
  height: 0.36,
  reach: 0.21,
  handles: 1,
  handlePosition: 'right',
});
const kFaucet = new THREE.Mesh(
  faucetGeo,
  Int.materials(faucetGeo, { hardware: M.brass, metal: M.brass }),
);
kFaucet.name = 'Kitchen_Faucet';
kFaucet.position.set(-2.32, 0.915, -2.89);
kFaucet.castShadow = true;
L_KITCHEN_BATH.add(kFaucet);

// Bathroom: Shower tiled accent walls (east + north corner, offset clear of baseboard & wall face)
const showerWallE = new THREE.Mesh(new THREE.BoxGeometry(0.016, 2.28, 1.56), M.showerTile);
showerWallE.name = 'Bath_ShowerTile_East';
showerWallE.position.set(4.182, 1.15, 1.22);
showerWallE.receiveShadow = true;
const showerWallN = new THREE.Mesh(new THREE.BoxGeometry(1.06, 2.28, 0.016), M.showerTile);
showerWallN.name = 'Bath_ShowerTile_North';
showerWallN.position.set(3.64, 1.15, 0.438);
showerWallN.receiveShadow = true;
L_KITCHEN_BATH.add(showerWallE, showerWallN);

// Walk-in frameless glass shower enclosure (east corner, facing -X)
const shower = Int.createShowerGroup(
  {
    name: 'Bath_Shower',
    layout: 'corner',
    width: 1.56,
    depth: 1.06,
    height: 2.15,
    curbHeight: 0.06,
    frameStyle: 'frameless',
    doorType: 'pivot',
    fixtureWall: 'back',
    drainStyle: 'linear-wall',
    includeFixtures: true,
  },
  {
    glass: M.glassClear,
    hardware: M.brass,
    metal: M.brass,
    shower_pan: M.floorTile,
    tile: M.showerTile,
  },
);
shower.rotation.y = -Math.PI / 2;
shower.position.set(3.64, 0.008, 1.22);
makeGlazingShadowFree(shower);
L_KITCHEN_BATH.add(shower);

// Floating fluted-oak bathroom vanity along south wall (facing -Z)
const vanity = Int.createVanityGroup(
  {
    name: 'Bath_Vanity',
    width: 1.32,
    height: 0.84,
    depth: 0.52,
    mounting: 'floating',
    mountClearance: 0.24,
    basins: 1,
    basinStyle: 'undermount',
    basinShape: 'rect',
    doorStyle: 'fluted',
    hardware: 'none',
    faucet: true,
    mirror: false,
    backsplashHeight: 0.10,
  },
  {
    cabinet_box: M.whiteOak,
    cabinet_front: M.whiteOak,
    countertop: M.quartz,
    basin: M.ceramicWhite,
    ceramic: M.ceramicWhite,
    hardware: M.brass,
    metal: M.brass,
  },
);
vanity.rotation.y = Math.PI;
vanity.position.set(2.22, 0.008, 2.71);
setCastReceive(vanity, true, true);
L_KITCHEN_BATH.add(vanity);

// Backlit rounded-rectangle mirror below south clerestory window (sill 1.78 m)
const mirror = Int.createMirrorGroup(
  {
    name: 'Bath_Mirror',
    shape: 'rounded-rect',
    frame: 'thin-metal',
    backlit: true,
    width: 1.06,
    height: 0.68,
    planarMirror: false,
    lighting: { role: 'interior', duskThreshold: 14, fadeWidth: 10, emissivePeak: 1.8 },
  },
  {
    mirror_frame: M.brass,
    mirror_glass: stdMat('Bath_Mirror_Glass', 0xd8e4ea, 0.05, 0.92),
    emissive: M.lampBulbWarm,
  },
);
mirror.rotation.y = Math.PI;
mirror.position.set(2.22, 1.34, 2.96);
L_KITCHEN_BATH.add(mirror);

// Modern skirted one-piece toilet against west bath partition (facing +X)
const toilet = Int.createToiletGroup(
  {
    name: 'Bath_Toilet',
    tank: 'one-piece',
    style: 'skirted',
    bowlShape: 'elongated',
    flush: 'top-dual-button',
  },
  {
    ceramic: M.ceramicWhite,
    toilet_seat: M.ceramicWhite,
    hardware: M.brass,
  },
);
toilet.rotation.y = Math.PI / 2;
toilet.position.set(1.24, 0.008, 1.68);
setCastReceive(toilet, true, true);
L_KITCHEN_BATH.add(toilet);

// Heated towel rail & TP holder
const towelRail = Int.createBathAccessoryGroup(
  { name: 'Bath_TowelRail', type: 'heated-towel-rail', profile: 'round', width: 0.54, height: 0.88, bars: 7 },
  { hardware: M.brass, metal: M.brass },
);
towelRail.rotation.y = Math.PI;
towelRail.position.set(3.55, 1.18, 2.96);
L_KITCHEN_BATH.add(towelRail);

const tpHolder = Int.createBathAccessoryGroup(
  { name: 'Bath_TPHolder', type: 'tp-holder', profile: 'round' },
  { hardware: M.brass, metal: M.brass },
);
tpHolder.rotation.y = Math.PI / 2;
tpHolder.position.set(0.89, 0.68, 2.18);
L_KITCHEN_BATH.add(tpHolder);

// ---------------------------------------------------------------------------
// 9. Furniture (`Furniture` — real THREE.Furniture kit builders)
// ---------------------------------------------------------------------------
function addFurnMesh(name, geom, slotMap, x, y, z, rotY = 0) {
  const m = new THREE.Mesh(geom, Furn.materials(geom, slotMap));
  m.name = name;
  m.position.set(x, y, z);
  m.rotation.y = rotY;
  m.castShadow = true;
  m.receiveShadow = true;
  L_FURN.add(m);
  return m;
}

// Living room woven area rug (lifted 2 mm above floor slab to prevent z-fighting)
const livRug = addFurnMesh(
  'Liv_AreaRug',
  new Furn.RugGeometry({
    width: 2.90,
    depth: 2.20,
    thickness: 0.014,
    shape: 'rectangle',
    cornerRadius: 0.04,
    border: true,
    borderWidth: 0.14,
    detail: 'low',
  }),
  { rug: M.rugCream, rug_border: M.rugBorder },
  -2.22,
  0.006,
  0.80,
);
livRug.castShadow = false;
if (livRug.geometry && livRug.geometry.userData && livRug.geometry.userData.xr) {
  delete livRug.geometry.userData.xr.walkable;
}

// 3-seat oat linen sofa with tapered walnut legs and sage throw pillows
addFurnMesh(
  'Liv_Sofa',
  new Furn.SofaGeometry({
    seats: 3,
    width: 2.22,
    depth: 0.92,
    height: 0.80,
    seatHeight: 0.42,
    arms: 'track',
    back: 'cushioned',
    legs: 'tapered',
    throwPillows: 3,
    detail: 'medium',
  }),
  { upholstery: M.linenOat, accent_fabric: M.linenCharcoal, wood: M.walnut },
  -3.36,
  0.020,
  0.80,
  Math.PI / 2,
);

// Oval walnut & travertine/quartz coffee table
addFurnMesh(
  'Liv_CoffeeTable',
  new Furn.TableGeometry({
    width: 1.24,
    depth: 0.66,
    height: 0.38,
    topShape: 'oval',
    topEdge: 'beveled',
    base: 'tapered-leg',
    detail: 'medium',
  }),
  { top: M.quartz, wood: M.walnut, metal: M.walnut },
  -2.12,
  0.020,
  0.80,
  Math.PI / 2,
);

// Cognac leather & walnut accent lounge chair angled toward coffee table
addFurnMesh(
  'Liv_LoungeChair',
  new Furn.LoungeChairGeometry({
    type: 'accent',
    width: 0.78,
    depth: 0.80,
    height: 0.78,
    arms: 'wood-open',
    legs: 'tapered',
    reclineDeg: 14,
    throwPillow: true,
    detail: 'medium',
  }),
  { upholstery: M.cognacLeather, accent_fabric: M.linenOat, wood: M.walnut },
  -1.15,
  0.020,
  1.66,
  -2.25,
);

// Fluted walnut credenza along east partition wall
const credenza = Furn.createCredenzaGroup(
  {
    name: 'Liv_Credenza',
    width: 1.66,
    depth: 0.44,
    height: 0.68,
    bays: 4,
    layout: 'doors-center-drawers',
    base: 'tapered-legs',
    frontStyle: 'fluted',
    hardware: 'none',
    detail: 'medium',
  },
  { wood: M.walnut, top: M.walnut, hardware: M.brass, metal: M.matteBlack },
);
credenza.rotation.y = -Math.PI / 2;
credenza.position.set(0.47, 0, 1.32);
setCastReceive(credenza, true, true);
L_FURN.add(credenza);

// Compact round pedestal dining set (table + 4 wishbone chairs)
const diningSet = Furn.createDiningSet(
  {
    name: 'Dining_Set',
    table: {
      width: 1.06,
      depth: 1.06,
      height: 0.74,
      topShape: 'round',
      base: 'pedestal',
      topEdge: 'beveled',
    },
    chair: {
      back: 'wishbone',
      base: 'tapered-leg',
      seat: 'upholstered',
      width: 0.50,
      depth: 0.48,
    },
    chairCount: 4,
    tuck: 0.52,
    detail: 'low',
  },
  { top: M.whiteOak, wood: M.whiteOak, upholstery: M.linenOat },
);
diningSet.position.set(-1.35, 0, -1.28);
setCastReceive(diningSet, true, true);
L_FURN.add(diningSet);

// Bedroom area rug
const bedRug = addFurnMesh(
  'Bed_AreaRug',
  new Furn.RugGeometry({
    width: 2.52,
    depth: 2.16,
    thickness: 0.012,
    shape: 'rectangle',
    cornerRadius: 0.03,
    border: true,
    borderWidth: 0.10,
    detail: 'low',
  }),
  { rug: M.rugCream, rug_border: M.rugBorder },
  2.55,
  0.006,
  -1.56,
);
bedRug.castShadow = false;
if (bedRug.geometry && bedRug.geometry.userData && bedRug.geometry.userData.xr) {
  delete bedRug.geometry.userData.xr.walkable;
}

// Queen slatted-headboard platform bed with layered bedding & terracotta throw
addFurnMesh(
  'Bed_Queen',
  new Furn.BedGeometry({
    size: 'queen',
    frame: 'platform',
    headboard: 'slatted',
    headboardHeight: 1.15,
    legs: 'tapered',
    bedding: true,
    pillows: 4,
    bolster: true,
    throwBlanket: true,
    detail: 'medium',
  }),
  { wood: M.whiteOak, upholstery: M.linenOat, bedding: M.bedLinen, accent_fabric: M.terracottaFabric },
  2.55,
  0.018,
  -1.88,
  0,
);

// Matching fluted oak nightstands
const nsL = Furn.createNightstandGroup(
  {
    name: 'Bed_Nightstand_L',
    width: 0.50,
    depth: 0.42,
    height: 0.54,
    storage: 'drawer-shelf',
    base: 'tapered-legs',
    frontStyle: 'fluted',
    hardware: 'knob',
    detail: 'medium',
  },
  { wood: M.whiteOak, top: M.whiteOak, hardware: M.brass },
);
nsL.position.set(1.42, 0.018, -2.74);
setCastReceive(nsL, true, true);
L_FURN.add(nsL);

const nsR = Furn.createNightstandGroup(
  {
    name: 'Bed_Nightstand_R',
    width: 0.50,
    depth: 0.42,
    height: 0.54,
    storage: 'drawer-shelf',
    base: 'tapered-legs',
    frontStyle: 'fluted',
    hardware: 'knob',
    detail: 'medium',
  },
  { wood: M.whiteOak, top: M.whiteOak, hardware: M.brass },
);
nsR.position.set(3.68, 0.018, -2.74);
setCastReceive(nsR, true, true);
L_FURN.add(nsR);

// Indoor potted plants via Furniture.createPlanter
const plantLivSW = Furn.createPlanter(
  {
    name: 'Plant_Living_Corner',
    shape: 'fluted',
    stand: 'wood-cross',
    diameter: 0.38,
    height: 0.42,
    soil: true,
    detail: 'low',
    plant: { kind: 'shrub', height: 0.95, spread: 0.62, seed: 12, foliageColor: 0x3f6340 },
  },
  { ceramic: M.ceramicWhite, wood: M.walnut, soil: M.mulch },
);
plantLivSW.position.set(-3.68, 0, 2.48);
setCastReceive(plantLivSW, true, true);
L_FURN.add(plantLivSW);

const plantLivSE = Furn.createPlanter(
  {
    name: 'Plant_Living_Credenza',
    shape: 'tapered',
    stand: 'none',
    diameter: 0.30,
    height: 0.32,
    soil: true,
    detail: 'low',
    plant: { kind: 'fern', height: 0.58, spread: 0.50, seed: 24, foliageColor: 0x4b7049 },
  },
  { ceramic: M.terracottaPot, soil: M.mulch },
);
plantLivSE.position.set(0.36, 0, 2.58);
setCastReceive(plantLivSE, true, true);
L_FURN.add(plantLivSE);

const plantBed = Furn.createPlanter(
  {
    name: 'Plant_Bedroom_Corner',
    shape: 'cylinder',
    stand: 'wood-cross',
    diameter: 0.34,
    height: 0.38,
    soil: true,
    detail: 'low',
    plant: { kind: 'shrub', height: 0.85, spread: 0.55, seed: 36, foliageColor: 0x426643 },
  },
  { ceramic: M.ceramicWhite, wood: M.whiteOak, soil: M.mulch },
);
plantBed.position.set(3.72, 0, -0.18);
setCastReceive(plantBed, true, true);
L_FURN.add(plantBed);

// Subtle framed wall art (thin mitered frame + geometric minimalist canvas)
function addFramedArt(name, w, h, x, y, z, rotY, accentMat1, accentMat2) {
  const g = new THREE.Group();
  g.name = name;
  g.position.set(x, y, z);
  g.rotation.y = rotY;
  const frameT = 0.024;
  const frameD = 0.028;

  const top = new THREE.Mesh(new THREE.BoxGeometry(w, frameT, frameD), M.walnut);
  top.name = `${name}_FrameTop`;
  top.position.set(0, h / 2 - frameT / 2, 0);
  const bot = new THREE.Mesh(new THREE.BoxGeometry(w, frameT, frameD), M.walnut);
  bot.name = `${name}_FrameBot`;
  bot.position.set(0, -h / 2 + frameT / 2, 0);
  const lft = new THREE.Mesh(new THREE.BoxGeometry(frameT, h - 2 * frameT, frameD), M.walnut);
  lft.name = `${name}_FrameLeft`;
  lft.position.set(-w / 2 + frameT / 2, 0, 0);
  const rgt = new THREE.Mesh(new THREE.BoxGeometry(frameT, h - 2 * frameT, frameD), M.walnut);
  rgt.name = `${name}_FrameRight`;
  rgt.position.set(w / 2 - frameT / 2, 0, 0);

  const canvas = new THREE.Mesh(new THREE.PlaneGeometry(w - 2 * frameT, h - 2 * frameT), M.artCanvas);
  canvas.name = `${name}_Canvas`;
  canvas.position.set(0, 0, 0.006);

  const block = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.30, h * 0.42), accentMat2);
  block.name = `${name}_Block`;
  block.position.set(w * 0.16, -h * 0.08, 0.012);

  const disc = new THREE.Mesh(new THREE.CircleGeometry(Math.min(w, h) * 0.24, 24), accentMat1);
  disc.name = `${name}_Disc`;
  disc.position.set(-w * 0.14, h * 0.08, 0.018);

  g.add(top, bot, lft, rgt, canvas, disc, block);
  L_FURN.add(g);
}

addFramedArt('Art_Living_Credenza', 1.12, 0.78, 0.71, 1.56, 1.32, -Math.PI / 2, M.artOchre, M.artSlate);
addFramedArt('Art_Bedroom_West', 0.84, 0.62, 0.89, 1.52, -1.88, Math.PI / 2, M.artSage, M.artOchre);

// ---------------------------------------------------------------------------
// 10. Lighting (`Lighting` — tagged for daylightLamps: 'auto', 10 local lights)
// ---------------------------------------------------------------------------
// Base ambient/sun rig (Studio's daylight controller manages `role: 'sun'` automatically)
const sunLight = new THREE.DirectionalLight(0xfff1dc, 2.2);
sunLight.name = 'Sun_Directional';
sunLight.position.set(12, 16, 14);
sunLight.castShadow = true;
sunLight.userData = { xr: { lighting: { role: 'sun' } } };
L_LIGHT.add(sunLight);

const hemiLight = new THREE.HemisphereLight(0xf6f8fc, 0x7b7263, 0.55);
hemiLight.name = 'Sky_Hemisphere';
L_LIGHT.add(hemiLight);

function addInteriorFixture(opts, x, y, z, rotY = 0, role = 'interior') {
  const g = Int.createLightFixtureGroup(
    {
      ...opts,
      lighting: { role, duskThreshold: 12, fadeWidth: 10, emissivePeak: 2.2 },
    },
    { hardware: M.brass, metal: M.matteBlack, emissive: M.lampBulbWarm, glass: M.ceramicWhite },
  );
  g.position.set(x, y, z);
  g.rotation.y = rotY;
  tagLighting(g, role, 12, 10, 2.2);
  L_LIGHT.add(g);
  return g;
}

const Y_CLG_FACE = H_CLG - 0.028;

// 1. Dining dome pendant (1 PointLight)
addInteriorFixture(
  {
    name: 'Lamp_Pendant_Dining',
    type: 'pendant',
    shade: 'dome',
    diameter: 0.42,
    dropLength: 0.90,
    light: { intensity: 1.8, color: 0xffc87c, distance: 6.0, decay: 2, castShadow: false },
  },
  -1.35,
  Y_CLG_FACE,
  -1.28,
);

// 2. Kitchen sink pendant (1 PointLight)
addInteriorFixture(
  {
    name: 'Lamp_Pendant_Kitchen',
    type: 'pendant',
    shade: 'cone',
    diameter: 0.24,
    dropLength: 0.66,
    light: { intensity: 1.5, color: 0xffd292, distance: 5.5, decay: 2, castShadow: false },
  },
  -2.32,
  Y_CLG_FACE,
  -2.54,
);

// 3. Recessed ceiling cans (3 with PointLights, 3 geometry/emissive-only)
addInteriorFixture(
  {
    name: 'Lamp_Recessed_Living_1',
    type: 'recessed',
    trimless: true,
    diameter: 0.10,
    light: { intensity: 1.6, color: 0xffcf8b, distance: 6.5, decay: 2, castShadow: false },
  },
  -2.45,
  Y_CLG_FACE,
  0.80,
);
addInteriorFixture({ name: 'Lamp_Recessed_Living_2', type: 'recessed', trimless: true, diameter: 0.10, light: false }, -0.75, Y_CLG_FACE, 1.15);
addInteriorFixture({ name: 'Lamp_Recessed_Kitchen', type: 'recessed', trimless: true, diameter: 0.10, light: false }, -1.00, Y_CLG_FACE, -2.10);
addInteriorFixture(
  {
    name: 'Lamp_Recessed_Bedroom',
    type: 'recessed',
    trimless: true,
    diameter: 0.10,
    light: { intensity: 1.4, color: 0xffcf8b, distance: 5.5, decay: 2, castShadow: false },
  },
  2.55,
  Y_CLG_FACE,
  -1.45,
);
addInteriorFixture(
  {
    name: 'Lamp_Recessed_Bath',
    type: 'recessed',
    trimless: true,
    diameter: 0.10,
    light: { intensity: 1.5, color: 0xffe0b2, distance: 5.0, decay: 2, castShadow: false },
  },
  2.35,
  Y_CLG_FACE,
  1.72,
);
addInteriorFixture({ name: 'Lamp_Recessed_Shower', type: 'recessed', trimless: true, diameter: 0.10, light: false }, 3.65, Y_CLG_FACE, 1.22);

// 4. Living floor lamp (1 PointLight)
const floorLamp = Furn.createLampGroup(
  {
    name: 'Lamp_Floor_Living',
    mount: 'floor',
    base: 'weighted-disc',
    shade: 'globe',
    height: 1.52,
    shadeRadius: 0.14,
    lit: true,
    light: true,
    lightIntensity: 1.4,
    lightDistance: 5.0,
    lightColor: 0xffbe66,
    interactive: true,
    detail: 'low',
  },
  { metal: M.brass, shade: M.ceramicWhite, emissive: M.lampBulbWarm },
);
floorLamp.position.set(-3.72, 0, -0.78);
tagLighting(floorLamp, 'interior', 14, 10, 2.2);
L_LIGHT.add(floorLamp);

// 5 & 6. Nightstand ceramic table lamps (2 PointLights)
function addNightstandLamp(name, x, z) {
  const lamp = Furn.createLampGroup(
    {
      name,
      mount: 'table',
      base: 'ceramic-vase',
      shade: 'drum',
      height: 0.42,
      shadeRadius: 0.13,
      lit: true,
      light: true,
      lightIntensity: 1.1,
      lightDistance: 4.0,
      lightColor: 0xffb95e,
      interactive: true,
      detail: 'low',
    },
    { ceramic: M.ceramicWhite, metal: M.brass, shade: M.linenOat, emissive: M.lampBulbWarm },
  );
  lamp.position.set(x, 0.558, z);
  tagLighting(lamp, 'interior', 14, 10, 2.2);
  L_LIGHT.add(lamp);
}
addNightstandLamp('Lamp_Nightstand_L', 1.42, -2.74);
addNightstandLamp('Lamp_Nightstand_R', 3.68, -2.74);

// 7 & 8. Exterior entry sconces flanking the sliding glass door (2 PointLights)
addInteriorFixture(
  {
    name: 'Sconce_Entry_L',
    type: 'sconce',
    shade: 'cylinder',
    height: 0.28,
    diameter: 0.08,
    light: { intensity: 1.6, color: 0xffc470, distance: 6.0, decay: 2, castShadow: false },
  },
  -3.78,
  1.92,
  HD + T_EXT / 2 + 0.02,
  0,
  'exterior',
);
addInteriorFixture(
  {
    name: 'Sconce_Entry_R',
    type: 'sconce',
    shade: 'cylinder',
    height: 0.28,
    diameter: 0.08,
    light: { intensity: 1.6, color: 0xffc470, distance: 6.0, decay: 2, castShadow: false },
  },
  0.28,
  1.92,
  HD + T_EXT / 2 + 0.02,
  0,
  'exterior',
);

// ---------------------------------------------------------------------------
// 11. Landscaping, Entry Deck, Pavers & Perimeter Fence (`Landscaping & Fence`)
// ---------------------------------------------------------------------------
// Wide outer surround skirt (boundsIgnore keeps camera & shadows locked on yard)
const outerGround = new THREE.Mesh(new THREE.BoxGeometry(44, 0.04, 38), M.contextGround);
outerGround.name = 'Site_Outer_Ground';
outerGround.position.set(0, Y_GRADE - 0.04, 0.8);
outerGround.receiveShadow = true;
outerGround.userData = { boundsIgnore: true, walkable: true, xr: { boundsIgnore: true, navigable: 'walkable' } };
L_SITE.add(outerGround);

// Fenced inner yard lawn (16.0 m x 13.0 m, x in [-8, 8], z in [-5.6, 7.4])
const lawn = new THREE.Mesh(new THREE.BoxGeometry(16.0, 0.04, 13.0), M.lawn);
lawn.name = 'Site_Yard_Lawn';
lawn.position.set(0, Y_GRADE - 0.02, 0.90);
lawn.receiveShadow = true;
markWalkable(lawn);
L_SITE.add(lawn);

// Slatted cedar entry deck with wide floating step
const deckGeo = new Land.DeckGeometry({
  width: 4.60,
  depth: 1.75,
  elevation: T_SLAB - 0.02,
  boardWidth: 0.14,
  boardGap: 0.008,
  boardThickness: 0.028,
  boardOrientation: 'x',
  fasciaHeight: 0.18,
  posts: false,
  skirt: true,
  detail: 'medium',
});
const entryDeck = new THREE.Mesh(
  deckGeo,
  Land.materials(deckGeo, { decking: M.deckCedar, fascia: M.fasciaMetal, skirt: M.fasciaMetal }),
);
entryDeck.name = 'Ext_EntryDeck';
entryDeck.position.set(-1.75, Y_GRADE, HD + T_EXT / 2 + 0.875);
entryDeck.castShadow = true;
entryDeck.receiveShadow = true;
markWalkable(entryDeck);
L_SITE.add(entryDeck);

const stepGeo = new Land.DeckGeometry({
  width: 2.60,
  depth: 0.36,
  elevation: (T_SLAB - 0.02) * 0.5,
  boardWidth: 0.11,
  boardGap: 0.008,
  boardThickness: 0.028,
  boardOrientation: 'x',
  fasciaHeight: 0.10,
  posts: false,
  skirt: true,
  detail: 'low',
});
const deckStep = new THREE.Mesh(
  stepGeo,
  Land.materials(stepGeo, { decking: M.deckCedar, fascia: M.fasciaMetal, skirt: M.fasciaMetal }),
);
deckStep.name = 'Ext_EntryDeck_Step';
deckStep.position.set(-1.75, Y_GRADE, HD + T_EXT / 2 + 1.75 + 0.18);
deckStep.castShadow = true;
deckStep.receiveShadow = true;
markWalkable(deckStep);
L_SITE.add(deckStep);

// Stone paver walkway from front gate to deck step (on subtle dark gravel strip)
const gravelStrip = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.012, 2.75), M.gravel);
gravelStrip.name = 'Site_Walkway_Gravel';
gravelStrip.position.set(-1.75, Y_GRADE + 0.006, 6.68);
gravelStrip.receiveShadow = true;
L_SITE.add(gravelStrip);

const paverZs = [5.62, 6.18, 6.74, 7.30, 7.86, 8.42];
const paverGeo = new THREE.BoxGeometry(1.38, 0.036, 0.44);
const paverInst = new THREE.InstancedMesh(paverGeo, M.paver, paverZs.length);
paverInst.name = 'Site_Walkway_Pavers';
paverInst.castShadow = true;
paverInst.receiveShadow = true;
markWalkable(paverInst);
const idQuat = new THREE.Quaternion();
for (let i = 0; i < paverZs.length; i++) {
  dummyPos.set(-1.75, Y_GRADE + 0.030, paverZs[i]);
  dummyMat.compose(dummyPos, idQuat, dummyScale);
  paverInst.setMatrixAt(i, dummyMat);
}
if (paverInst.instanceMatrix) paverInst.instanceMatrix.needsUpdate = true;
L_SITE.add(paverInst);

// Horizontal cedar-slat perimeter fence + interactive gate
const FENCE_H = 1.85;
const fenceMatsSpec = {
  boards: M.fenceCedar,
  posts: M.fasciaMetal,
  cap: M.fenceCedar,
  backing: M.fenceBacking,
  skirt: M.fenceCedar,
  hardware: M.matteBlack,
};

const fenceRuns = [
  {
    name: 'Site_Fence_SouthEast',
    path: [[-1.025, 7.40], [8.00, 7.40], [8.00, -5.60]],
  },
  {
    name: 'Site_Fence_NorthWest',
    path: [[8.00, -5.60], [-8.00, -5.60], [-8.00, 7.40], [-2.475, 7.40]],
  },
];
for (let i = 0; i < fenceRuns.length; i++) {
  const fr = fenceRuns[i];
  const fGeo = new Land.FenceGeometry({
    path: fr.path,
    style: 'shiplap',
    orientation: 'horizontal',
    doubleSided: true,
    height: FENCE_H,
    postSpacing: 2.0,
    postSize: 0.10,
    postEmbedDepth: 0.08,
    boardWidth: 0.14,
    boardGap: 0.014,
    topCap: true,
    detail: 'low',
    maxTriangles: 14000,
  });
  const fMesh = new THREE.Mesh(fGeo, Land.materials(fGeo, fenceMatsSpec));
  fMesh.name = fr.name;
  fMesh.position.set(0, Y_GRADE, 0);
  fMesh.castShadow = true;
  fMesh.receiveShadow = true;
  L_SITE.add(fMesh);
}

const entryGate = Land.createGateGroup(
  {
    name: 'Site_EntryGate',
    width: 1.25,
    height: FENCE_H,
    style: 'shiplap',
    orientation: 'horizontal',
    doubleSided: true,
    postSize: 0.10,
    postEmbedDepth: 0.08,
    boardWidth: 0.14,
    boardGap: 0.014,
    topCap: true,
    hinge: 'left',
    swingDirection: 'in',
    latch: 'lever',
    interactive: true,
    detail: 'low',
  },
  fenceMatsSpec,
);
entryGate.position.set(-1.75, Y_GRADE, 7.40);
setCastReceive(entryGate, true, true);
L_SITE.add(entryGate);

// Dark mulch planter beds (non-overlapping rectangular beds meeting cleanly at corners)
function addPlanterBed(name, w, d, x, z) {
  const bed = new THREE.Mesh(new THREE.BoxGeometry(w, 0.028, d), M.mulch);
  bed.name = name;
  bed.position.set(x, Y_GRADE + 0.020, z);
  bed.receiveShadow = true;
  L_SITE.add(bed);
}
addPlanterBed('Planter_FrontEast', 3.60, 1.15, 2.60, 3.80);
addPlanterBed('Planter_FrontWest', 2.20, 1.15, -5.54, 3.80);
addPlanterBed('Planter_SouthFence', 6.40, 1.10, 3.44, 6.75);
addPlanterBed('Planter_EastFence', 1.25, 11.60, 7.28, 1.48);
addPlanterBed('Planter_WestFence', 1.25, 11.60, -7.28, 1.48);
addPlanterBed('Planter_NorthFence', 15.80, 1.15, 0.0, -4.92);

// Layered ornamental trees (`detail: 'low'` keeps total triangle count crisp for mobile)
const treeSpecs = [
  {
    name: 'Tree_Hero_MultiStem',
    x: 6.45,
    z: 4.20,
    opts: { habit: 'multi-stem', height: 4.4, spread: 3.1, seed: 11, detail: 'low', maxTriangles: 4500, crown: { clearHeight: 1.5, density: 0.85 } },
    foliage: [M.foliageDeep, M.foliageMid, M.foliageOlive],
  },
  {
    name: 'Tree_NW_Columnar',
    x: -7.05,
    z: -4.45,
    opts: { habit: 'columnar', height: 5.0, spread: 1.3, seed: 23, detail: 'low', maxTriangles: 3200 },
  },
  {
    name: 'Tree_NE_Columnar',
    x: 7.10,
    z: -4.35,
    opts: { habit: 'columnar', height: 4.6, spread: 1.25, seed: 37, detail: 'low', maxTriangles: 3200 },
  },
  {
    name: 'Tree_West_Oval',
    x: -6.95,
    z: 1.10,
    opts: { habit: 'oval', height: 4.1, spread: 2.5, seed: 41, detail: 'low', maxTriangles: 4000, crown: { clearHeight: 1.6, density: 0.8 } },
  },
  {
    name: 'Tree_East_MultiStem',
    x: 6.95,
    z: -1.25,
    opts: { habit: 'multi-stem', height: 3.5, spread: 2.2, seed: 53, detail: 'low', maxTriangles: 3800, crown: { clearHeight: 1.3, density: 0.8 } },
  },
];
for (let i = 0; i < treeSpecs.length; i++) {
  const ts = treeSpecs[i];
  const tree = Land.createTree(ts.opts, ts.foliage ? { foliage: ts.foliage } : undefined);
  tree.name = ts.name;
  tree.position.set(ts.x, Y_GRADE, ts.z);
  setCastReceive(tree, true, true);
  L_SITE.add(tree);
}

// Instanced shrubs, ferns & ornamental grasses
function addPatch(name, opts, x, z, foliage) {
  const p = Land.createPlantPatch({ detail: 'low', ...opts }, foliage ? { foliage } : undefined);
  p.name = name;
  p.position.set(x, Y_GRADE + 0.02, z);
  setCastReceive(p, true, true);
  L_SITE.add(p);
}

function rectPoly(hw, hd) {
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
}

addPatch('Patch_FrontEast_Grass', { kind: 'grass', height: 0.56, spread: 0.55, count: 9, polygon: rectPoly(1.55, 0.35), seed: 101 }, 2.60, 4.00, M.grassBlade);
addPatch('Patch_FrontEast_Shrub', { kind: 'shrub', height: 0.62, spread: 0.65, count: 4, polygon: rectPoly(1.45, 0.25), seed: 103 }, 2.60, 3.52, [M.foliageDeep, M.foliageOlive]);
addPatch('Patch_FrontWest_Grass', { kind: 'grass', height: 0.52, spread: 0.50, count: 6, polygon: rectPoly(0.92, 0.35), seed: 107 }, -5.54, 3.85, M.grassBlade);
addPatch('Patch_SouthFence_Shrub', { kind: 'shrub', height: 0.72, spread: 0.75, count: 6, polygon: rectPoly(3.20, 0.32), seed: 109 }, 4.00, 6.80, [M.foliageDeep, M.foliageMid]);
addPatch('Patch_SouthFence_Grass', { kind: 'grass', height: 0.55, spread: 0.52, count: 7, polygon: rectPoly(2.80, 0.28), seed: 113 }, 3.20, 6.42, M.grassBlade);
addPatch('Patch_EastFence_Fern', { kind: 'fern', height: 0.50, spread: 0.60, count: 7, polygon: rectPoly(0.40, 4.20), seed: 127 }, 7.25, 0.20, M.foliageMid);
addPatch('Patch_WestFence_Shrub', { kind: 'shrub', height: 0.78, spread: 0.80, count: 7, polygon: rectPoly(0.42, 4.80), seed: 131 }, -7.25, 0.80, [M.foliageDeep, M.foliageOlive]);
addPatch('Patch_NorthFence_Shrub', { kind: 'shrub', height: 0.80, spread: 0.85, count: 8, polygon: rectPoly(6.20, 0.38), seed: 137 }, 0.0, -4.92, [M.foliageDeep, M.foliageMid]);

// ---------------------------------------------------------------------------
// 12. Camera Framing, Embedded threeLive Config & 6 Curated Bookmarks
// ---------------------------------------------------------------------------
if (typeof camera !== 'undefined' && camera && camera.position) {
  camera.position.set(8.55, 5.23, 13.69);
  if (typeof camera.lookAt === 'function') camera.lookAt(0, 1.8, 0);
}

scene.userData.xr = {
  solar: { latitude: 37.77, longitude: -122.42, northYawDeg: 0 },
};

scene.userData.threeLive = {
  title: 'Guest House',
  subtitle: 'Modernist Backyard Home',
  cameraOptions: {
    cameraOrbit: '32deg 78deg 16.5m',
    cameraTarget: '0m 1.8m 0m',
    fieldOfView: '38deg',
    minFieldOfView: '14deg',
    maxFieldOfView: '60deg',
  },
  viewer: {
    autoOpenDoors: true,
    iblNeutrality: 0.78,
    daylightLamps: 'auto',
    shadowMaps: 'auto',
    ambientOcclusion: 'gtao',
    bloom: 0.22,
    solar: { latitude: 37.77, longitude: -122.42, northYawDeg: 0 },
  },
};

scene.userData.bookmarks = [
  { name: 'Exterior', eyePosition: [8.55, 4.2, 13.69], target: [0, 1.8, 0] },
  { name: 'Entry Deck', eyePosition: [-4.1, 1.55, 6.8], target: [-0.8, 1.45, 2.8] },
  { name: 'Living & Kitchen', eyePosition: [-2.6, 1.32, 2.55], target: [-1.4, 1.15, -1.8] },
  { name: 'Bedroom', eyePosition: [1.35, 1.30, -0.15], target: [2.85, 1.05, -2.2] },
  { name: 'Bathroom', eyePosition: [1.45, 1.32, 0.90], target: [2.85, 1.15, 2.35] },
  { name: 'Floor Plan', eyePosition: [0, 14.5, 0.8], target: [0, 0.4, 0] },
];
