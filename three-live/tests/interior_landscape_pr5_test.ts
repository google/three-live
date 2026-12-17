/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Comprehensive PR 5 unit tests covering Interior Kit (I1–I4)
 * and Landscape Kit (L1–L4):
 * - I1: Standalone `MirrorGeometry` & `createMirrorGroup` with native
 *   `planarMirror` quad metadata and `xr.lighting` on LED strips, plus
 *   `createVanityGroup` `mirror.planarMirror`.
 * - I2: Dual-head `showerhead: ['ceiling-rain-square', 'wall-round']` &
 *   curbless partial-glass `'wet-room'` (`glassWidth`) enclosures.
 * - I3: Floating shelf integrated LED channels (`'down' | 'up' | 'up-down'`)
 *   and `createBathAccessoryGroup` `xr.lighting` wiring.
 * - I4: Pendant `'saucer' | 'drum' | 'lantern'` shade profiles, exterior
 *   `'path-bollard'` / `'uplight'` fixtures, auto `xr.lighting`, and optional
 *   `pointLight`.
 * - L1: Raised rectangular & polygonal L-shaped `DeckGeometry` with
 *   wood-grain-aligned board UVs, fascia, posts, and skirt.
 * - L2: Matching yard `GateGeometry` & `createGateGroup` (`board | shiplap |
 *   picket`, `doubleSided`, `KHR_interactivity` swing).
 * - L3: `FenceGeometry` regressions (`hLen === postSpacing` exact 1 bay / zero
 *   sliver, shiplap backing clearance >= max(2mm, 0.08 * thickness), 90°
 *   vertical plank UV wood-grain orientation).
 * - L4: Composable `TerrainGeometry` `radialSkirt` & `createTerrainGroup`
 *   auto-tagging `boundsIgnore: true` and `shadow.cast === false`.
 */

import {parseGLB} from '../src/glb-utils';
import {installInteriorKit, interiorKitPlugin} from '../src/kit-interior';
import {installLandscapeKit, landscapeKitPlugin} from '../src/kit-landscape';
import {framesPlugin} from '../src/kits/frames';
import {registerPlugin} from '../src/plugin';
import {
  clearAuthorDiagnostics,
  getAuthorDiagnostics,
  THREE,
} from '../src/three-author';
import {getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';

registerPlugin(framesPlugin);
registerPlugin(interiorKitPlugin);
registerPlugin(landscapeKitPlugin);

// tslint:disable-next-line:no-any Dynamic kit namespaces on THREE proxy.
const T = THREE as any;
const Interior = T.Interior;
const Landscape = T.Landscape;

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string, detail = ''): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`   ❌ [FAIL] ${msg}${detail ? ` — ${detail}` : ''}`);
  }
}

// tslint:disable-next-line:no-any
function assertValidGeometry(geom: any, label: string): {verts: number; tris: number} {
  const pos = geom?.getAttribute?.('position');
  const norm = geom?.getAttribute?.('normal');
  const uv = geom?.getAttribute?.('uv');
  const idx = geom?.index;
  check(Boolean(pos && pos.count >= 3), `${label}: has >= 3 vertices`);
  check(Boolean(norm && norm.count === pos?.count), `${label}: normals match vertex count`);
  check(Boolean(uv && uv.count === pos?.count), `${label}: UVs match vertex count`);
  check(Boolean(idx && idx.count >= 3 && idx.count % 3 === 0), `${label}: valid triangle indices`);
  if (!pos || !norm || !uv || !idx) return {verts: 0, tris: 0};

  let allFinite = true;
  let badNormals = 0;
  let oobIdx = 0;
  for (let i = 0; i < pos.array.length; i++) {
    if (!Number.isFinite(pos.array[i])) {
      allFinite = false;
      break;
    }
  }
  for (let i = 0; i < uv.array.length && allFinite; i++) {
    if (!Number.isFinite(uv.array[i])) allFinite = false;
  }
  for (let i = 0; i < norm.count; i++) {
    const l = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    if (!Number.isFinite(l) || l < 0.9 || l > 1.1) badNormals++;
  }
  for (let i = 0; i < idx.count; i++) {
    const vi = idx.getX(i);
    if (vi < 0 || vi >= pos.count) oobIdx++;
  }
  check(allFinite, `${label}: all position & UV floats finite`);
  check(badNormals === 0, `${label}: all normals unit length`, `bad=${badNormals}`);
  check(oobIdx === 0, `${label}: all indices in range`, `oob=${oobIdx}`);
  return {verts: pos.count, tris: idx.count / 3};
}

// tslint:disable-next-line:no-any
function findNode(root: any, name: string): any {
  let hit: any = null;
  root.traverse((obj: any) => {
    if (!hit && obj.name === name) hit = obj;
  });
  return hit;
}

// tslint:disable-next-line:no-any
function groupBounds(geom: any, slotName: string): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  tris: number;
} | null {
  const slots: string[] = geom.userData?.materialSlots || [];
  const gi = slots.indexOf(slotName);
  if (gi < 0) return null;
  const grp = geom.groups.find((g: any) => g.materialIndex === gi);
  if (!grp) return null;
  const pos = geom.getAttribute('position');
  const idx = geom.index;
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (let i = grp.start; i < grp.start + grp.count; i++) {
    const vi = idx.getX(i);
    const x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return {minX, maxX, minY, maxY, minZ, maxZ, tris: grp.count / 3};
}

console.log('=== Running interior_landscape_pr5_test.ts (PR 5 Interior I1-I4 & Landscape L1-L4) ===');

// ---------------------------------------------------------------------------
// I1: Standalone MirrorGeometry & createMirrorGroup (+ Vanity planarMirror)
// ---------------------------------------------------------------------------
{
  const shapes = ['rect', 'rounded-rect', 'pill', 'round', 'arch'] as const;
  const frames = ['none', 'thin-metal', 'wood', 'beveled'] as const;
  for (const shape of shapes) {
    for (const frame of frames) {
      const g = new Interior.MirrorGeometry({
        shape,
        frame,
        backlit: frame === 'none',
        frontLit: frame === 'thin-metal',
        recessed: frame === 'wood',
        width: 0.8,
        height: 1.0,
      });
      assertValidGeometry(g, `MirrorGeometry(${shape}, ${frame})`);
      check(
        g.userData?.materialSlots?.includes('mirror_glass'),
        `MirrorGeometry(${shape}, ${frame}) uses mirror_glass slot`,
      );
      check(Boolean(g.userData?.frames?.back_bottom), `MirrorGeometry(${shape}, ${frame}) exposes frames.back_bottom`);
    }
  }
  const medGeom = new Interior.MirrorGeometry({medicineCabinet: true, frame: 'thin-metal', frontLit: true});
  assertValidGeometry(medGeom, 'MirrorGeometry(medicineCabinet)');

  // createMirrorGroup with native planarMirror + backlit + frontLit
  const mGrp = Interior.createMirrorGroup({
    name: 'MasterMirror',
    shape: 'arch',
    frame: 'thin-metal',
    width: 0.9,
    height: 1.1,
    planarMirror: true,
    backlit: true,
    frontLit: true,
  });
  const mGlass = findNode(mGrp, 'MasterMirror_mirror_glass');
  const mBody = findNode(mGrp, 'MasterMirror_body');
  const mLed = findNode(mGrp, 'MasterMirror_led');
  check(Boolean(mGlass && mBody && mLed), 'createMirrorGroup separates body, mirror_glass, and led meshes');
  check(!mBody?.userData?.xr?.planarMirror, 'frame body mesh does NOT carry planarMirror trait');
  const pm = mGlass?.userData?.xr?.planarMirror;
  check(
    pm && pm.maxDistance === 4.0 && pm.maxBounces === 2 && pm.occlusionCheck === true && pm.resolution === 512,
    'mirror_glass carries room-scoped planarMirror defaults',
    JSON.stringify(pm),
  );
  // Mirror glass quad is planar facing +Z and >= 5.5 mm clear of body & LED front faces
  mGlass.geometry.computeBoundingBox();
  mBody.geometry.computeBoundingBox();
  mLed.geometry.computeBoundingBox();
  const gBb = mGlass.geometry.boundingBox;
  check(Math.abs(gBb.max.z - gBb.min.z) < 1e-5, 'planarMirror mirror_glass quad has zero Z thickness');
  check(
    gBb.min.z - mBody.geometry.boundingBox.max.z >= 0.0055,
    'mirror_glass clears frame body front face by >= 5.5 mm (TL308-safe)',
    `gap=${((gBb.min.z - mBody.geometry.boundingBox.max.z) * 1000).toFixed(2)}mm`,
  );
  const gNrm = mGlass.geometry.getAttribute('normal');
  check(gNrm.getZ(0) > 0.99, 'mirror_glass normal points +Z');
  const mLight = mLed?.userData?.xr?.lighting;
  check(
    mLight && mLight.role === 'interior-lamp' && mLight.emissivePeak === 1.8,
    'mirror LED strip auto-tags xr.lighting interior-lamp',
    JSON.stringify(mLight),
  );

  // Custom planarMirror + lighting opt-out + medicineCabinet interactive door
  const mCustom = Interior.createMirrorGroup({
    name: 'MedMirror',
    medicineCabinet: true,
    frame: 'wood',
    frontLit: true,
    planarMirror: {resolution: 1024, maxDistance: 6.0},
    lighting: false,
  });
  const medDoor = findNode(mCustom, 'MedMirror_door');
  const medGlass = findNode(mCustom, 'MedMirror_mirror_glass');
  const medLed = findNode(mCustom, 'MedMirror_led');
  check(Boolean(medDoor?.userData?.interactivity?.onSelect?.length), 'medicineCabinet createMirrorGroup has KHR_interactivity door');
  check(medGlass?.userData?.xr?.planarMirror?.resolution === 1024, 'planarMirror options object overrides resolution');
  check(medLed && !medLed.userData?.xr?.lighting, 'lighting: false suppresses xr.lighting on mirror LED');

  // VanityGroup optional mirror.planarMirror
  const vGrp = Interior.createVanityGroup({
    name: 'BathVanity',
    width: 1.5,
    basins: 2,
    mirror: {shape: 'pill', count: 2, planarMirror: true, backlit: true},
  });
  const vGlass0 = findNode(vGrp, 'BathVanity_mirror0_mirror_glass');
  const vGlass1 = findNode(vGrp, 'BathVanity_mirror1_mirror_glass');
  check(
    Boolean(vGlass0?.userData?.xr?.planarMirror && vGlass1?.userData?.xr?.planarMirror),
    'createVanityGroup wires mirror.planarMirror onto twin mirror glass quads',
  );
}

// ---------------------------------------------------------------------------
// I2: Dual-head showers & partial-glass 'wet-room' enclosures
// ---------------------------------------------------------------------------
{
  const singleWall = new Interior.ShowerEnclosureGeometry({
    width: 1.5,
    depth: 0.91,
    fixtureWall: 'back',
    fixtures: {showerhead: 'wall-round'},
  });
  const singleCeil = new Interior.ShowerEnclosureGeometry({
    width: 1.5,
    depth: 0.91,
    fixtureWall: 'back',
    fixtures: {showerhead: 'ceiling-rain-square'},
  });
  const dualHeads = new Interior.ShowerEnclosureGeometry({
    width: 1.5,
    depth: 0.91,
    fixtureWall: 'back',
    fixtures: {showerhead: ['ceiling-rain-square', 'wall-round']},
  });
  assertValidGeometry(dualHeads, 'ShowerEnclosureGeometry(dual-head ceiling-rain-square + wall-round)');
  check(
    dualHeads.index.count > singleWall.index.count && dualHeads.index.count > singleCeil.index.count,
    'Dual-head shower emits geometry for both ceiling rainhead and wall head',
  );
  // Also test on left wall and with two wall heads
  assertValidGeometry(
    new Interior.ShowerEnclosureGeometry({
      width: 1.4,
      depth: 1.0,
      fixtureWall: 'left',
      fixtures: {showerhead: ['ceiling-rain-round', 'wall-square', 'wall-round']},
    }),
    'ShowerEnclosureGeometry(multi-head left wall)',
  );

  // Curbless partial-glass wet-room layout with custom & default glassWidth
  const wetDefault = new Interior.ShowerEnclosureGeometry({
    layout: 'wet-room',
    width: 2.0,
    depth: 1.1,
    height: 2.2,
  });
  assertValidGeometry(wetDefault, 'ShowerEnclosureGeometry(wet-room default glassWidth)');
  const wetGlassDef = groupBounds(wetDefault, 'glass');
  check(
    Boolean(wetGlassDef && wetGlassDef.maxX - wetGlassDef.minX > 0.95 && wetGlassDef.maxX - wetGlassDef.minX < 1.2),
    'wet-room default glassWidth spans ~0.55 * width (~1.1 m)',
    JSON.stringify(wetGlassDef),
  );
  const wetNarrow = new Interior.ShowerEnclosureGeometry({
    layout: 'wet-room',
    width: 2.0,
    depth: 1.1,
    glassWidth: 0.85,
  });
  const wetGlassNarrow = groupBounds(wetNarrow, 'glass');
  check(
    Boolean(wetGlassNarrow && wetGlassNarrow.maxX - wetGlassNarrow.minX < 0.9 && wetGlassNarrow.maxX < 0),
    'wet-room custom glassWidth=0.85 leaves open entry side free of glass',
    JSON.stringify(wetGlassNarrow),
  );
  const wetGrp = Interior.createShowerGroup({
    name: 'WetRoom',
    layout: 'wet-room',
    width: 2.2,
    glassWidth: 1.1,
    fixtures: {showerhead: ['ceiling-rain-square', 'wall-round']},
  });
  check(wetGrp.userData?.shower?.doorType === 'none', 'wet-room defaults to fixed splash-screen (doorType=none)');
}

// ---------------------------------------------------------------------------
// I3: Floating shelves with integrated LED channels
// ---------------------------------------------------------------------------
{
  const shelfNone = new Interior.BathAccessoryGeometry({type: 'floating-shelf', shelfSlot: 'wood', ledStrip: 'none'});
  const shelfDown = new Interior.BathAccessoryGeometry({type: 'floating-shelf', shelfSlot: 'wood', ledStrip: 'down'});
  const shelfUp = new Interior.BathAccessoryGeometry({type: 'floating-shelf', shelfSlot: 'wood', ledStrip: 'up'});
  const shelfBoth = new Interior.BathAccessoryGeometry({type: 'floating-shelf', shelfSlot: 'wood', ledStrip: 'up-down'});
  assertValidGeometry(shelfNone, 'BathAccessoryGeometry(floating-shelf none)');
  assertValidGeometry(shelfDown, 'BathAccessoryGeometry(floating-shelf down)');
  assertValidGeometry(shelfUp, 'BathAccessoryGeometry(floating-shelf up)');
  assertValidGeometry(shelfBoth, 'BathAccessoryGeometry(floating-shelf up-down)');

  check(!shelfNone.userData?.materialSlots?.includes('emissive'), 'floating-shelf ledStrip=none omits emissive slot');
  const bDown = groupBounds(shelfDown, 'emissive');
  const bUp = groupBounds(shelfUp, 'emissive');
  const bBoth = groupBounds(shelfBoth, 'emissive');
  check(Boolean(bDown && bDown.maxY < 0), 'floating-shelf ledStrip=down places diffuser below shelf (y < 0)');
  check(Boolean(bUp && bUp.minY > 0.024), 'floating-shelf ledStrip=up places diffuser above shelf top');
  check(
    Boolean(bBoth && bDown && bUp && bBoth.tris === bDown.tris + bUp.tris),
    'floating-shelf ledStrip=up-down emits both upper and lower LED channels',
  );

  const shelfGrp = Interior.createBathAccessoryGroup({
    name: 'GlowShelf',
    type: 'floating-shelf',
    shelfSlot: 'wood',
    ledStrip: 'up-down',
  });
  const shelfLed = findNode(shelfGrp, 'GlowShelf_led');
  check(
    Boolean(shelfLed && shelfLed.userData?.xr?.lighting?.role === 'interior-lamp'),
    'createBathAccessoryGroup tags floating-shelf LED mesh with xr.lighting',
  );
  const shelfNoLight = Interior.createBathAccessoryGroup({
    name: 'GlowShelfOptOut',
    type: 'floating-shelf',
    ledStrip: 'down',
    lighting: false,
  });
  check(
    !findNode(shelfNoLight, 'GlowShelfOptOut_led')?.userData?.xr?.lighting,
    'createBathAccessoryGroup respects lighting: false opt-out',
  );
}

// ---------------------------------------------------------------------------
// I4: Architectural Light Fixture extensions (saucer/drum/lantern, path-bollard/uplight, xr.lighting, pointLight)
// ---------------------------------------------------------------------------
{
  for (const shade of ['saucer', 'drum', 'lantern'] as const) {
    const g = new Interior.LightFixtureGeometry({type: 'pendant', shade});
    assertValidGeometry(g, `LightFixtureGeometry(pendant ${shade})`);
    check(g.userData?.isExterior === false, `pendant ${shade} marked interior`);
  }
  for (const [label, opts] of [
    ['path-bollard round', {type: 'path-bollard', shape: 'round', height: 0.75}],
    ['path-bollard square', {type: 'path-bollard', shape: 'square', height: 0.65}],
    ['uplight', {type: 'uplight', height: 0.24}],
  ] as const) {
    const g = new Interior.LightFixtureGeometry(opts);
    assertValidGeometry(g, `LightFixtureGeometry(${label})`);
    g.computeBoundingBox();
    check(Math.abs(g.boundingBox.min.y) < 1e-3, `${label} grounded at y=0 (minY=${g.boundingBox.min.y})`);
    check(g.boundingBox.max.y > 0.12, `${label} extends upward above grade`);
    check(g.userData?.isExterior === true, `${label} marked exterior`);
  }

  const bollardGrp = Interior.createLightFixtureGroup({
    name: 'WalkBollard',
    type: 'path-bollard',
    pointLight: {intensity: 1.4, distance: 5.5, color: 0xffd2a1, decay: 2},
  });
  const bollardEm = findNode(bollardGrp, 'WalkBollard_emissive');
  const bollardPt = findNode(bollardGrp, 'WalkBollard_light');
  check(
    bollardEm?.userData?.xr?.lighting?.role === 'exterior-lamp',
    'Exterior bollard emissive child auto-tags role=exterior-lamp',
  );
  check(
    Boolean(bollardPt && bollardPt.isPointLight && bollardPt.userData?.xr?.lighting?.role === 'exterior-lamp'),
    'Exterior bollard pointLight tagged with matching exterior-lamp xr.lighting role',
  );
  check(bollardGrp.children.length === 2, 'createLightFixtureGroup keeps 2 top-level children [body, light]');

  const lanternGrp = Interior.createLightFixtureGroup({
    name: 'DiningLantern',
    type: 'pendant',
    shade: 'lantern',
    pointLight: true,
  });
  check(
    findNode(lanternGrp, 'DiningLantern_emissive')?.userData?.xr?.lighting?.role === 'interior-lamp',
    'Interior lantern emissive child auto-tags role=interior-lamp',
  );
  check(
    findNode(lanternGrp, 'DiningLantern_light')?.userData?.xr?.lighting?.role === 'interior-lamp',
    'Interior lantern pointLight auto-tags role=interior-lamp',
  );

  const optOutFix = Interior.createLightFixtureGroup({
    name: 'ManualLamp',
    type: 'uplight',
    lighting: false,
    pointLight: true,
  });
  check(!findNode(optOutFix, 'ManualLamp_emissive')?.userData?.xr?.lighting, 'lighting: false disables emissive xr.lighting');
  check(!findNode(optOutFix, 'ManualLamp_light')?.userData?.xr?.lighting, 'lighting: false disables pointLight xr.lighting');
}

// ---------------------------------------------------------------------------
// L1: Raised Wood/Composite DeckGeometry (rect & polygonal L-deck)
// ---------------------------------------------------------------------------
{
  const rectX = new Landscape.DeckGeometry({
    width: 4.5,
    depth: 3.0,
    elevation: 0.5,
    boardOrientation: 'x',
    posts: true,
    skirt: true,
  });
  assertValidGeometry(rectX, 'DeckGeometry(rect x + posts + skirt)');
  rectX.computeBoundingBox();
  check(Math.abs(rectX.boundingBox.max.y - 0.5) < 1e-4, 'DeckGeometry top surface sits at elevation=0.5');
  check(Math.abs(rectX.boundingBox.min.y - -0.3) < 1e-4, 'DeckGeometry posts embed down to -embedDepth (-0.3)');
  check(
    JSON.stringify(rectX.userData?.materialSlots) === JSON.stringify(['decking', 'fascia', 'skirt']),
    'DeckGeometry(skirt=true) exposes [decking, fascia, skirt]',
  );
  check(rectX.userData?.xr?.navigable === 'walkable', 'DeckGeometry marked navigable=walkable');

  const rectZ = new Landscape.DeckGeometry({
    width: 4.0,
    depth: 3.0,
    elevation: 0.45,
    boardOrientation: 'z',
    posts: false,
    skirt: false,
  });
  assertValidGeometry(rectZ, 'DeckGeometry(rect z, no posts, no skirt)');
  rectZ.computeBoundingBox();
  check(rectZ.boundingBox.min.y >= -1e-4, 'DeckGeometry(posts=false) stays above y=0');
  check(
    JSON.stringify(rectZ.userData?.materialSlots) === JSON.stringify(['decking', 'fascia']),
    'DeckGeometry(skirt=false) exposes [decking, fascia]',
  );

  // Verify wood-grain UV alignment: u runs along plank length (X for 'x', Z for 'z')
  const checkDeckGrain = (g: any, axis: 'x' | 'z', label: string) => {
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const idx = g.index;
    const grp = g.groups[0];
    let matched = 0;
    for (let i = grp.start; i < grp.start + grp.count; i += 3) {
      const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
      if (nrm.getY(a) < 0.9) continue;
      // Check triangle top edges: |du| should correlate with dX (for 'x') or dZ (for 'z')
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const dx = Math.abs(pos.getX(q) - pos.getX(p));
        const dz = Math.abs(pos.getZ(q) - pos.getZ(p));
        const du = Math.abs(uv.getX(q) - uv.getX(p));
        const dv = Math.abs(uv.getY(q) - uv.getY(p));
        if (axis === 'x' && dx > 0.2 && dz < 1e-3) {
          check(du > dv * 5, `${label}: u runs along X plank length`);
          matched++;
          break;
        }
        if (axis === 'z' && dz > 0.2 && dx < 1e-3) {
          check(du > dv * 5, `${label}: u runs along Z plank length`);
          matched++;
          break;
        }
      }
      if (matched > 0) break;
    }
    check(matched > 0, `${label}: found top-face plank edge for UV check`);
  };
  checkDeckGrain(rectX, 'x', 'DeckGeometry(x)');
  checkDeckGrain(rectZ, 'z', 'DeckGeometry(z)');

  // Polygonal L-deck (verify both CW and CCW input wind identically and notch stays empty)
  const lPoly: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 2],
    [2, 2],
    [2, 4],
    [0, 4],
  ];
  for (const [tag, poly] of [
    ['L-deck CW', lPoly],
    ['L-deck CCW', lPoly.slice().reverse()],
  ] as const) {
    const lg = new Landscape.DeckGeometry({polygon: poly, elevation: 0.45, boardOrientation: 'x', posts: true, skirt: true});
    assertValidGeometry(lg, `DeckGeometry(${tag})`);
    const pos = lg.getAttribute('position');
    let notchHits = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      if (x > 2.05 && z > 2.05) notchHits++;
    }
    check(notchHits === 0, `DeckGeometry(${tag}) has zero vertices inside L-notch`, `hits=${notchHits}`);
  }
}

// ---------------------------------------------------------------------------
// L2: Matching Yard GateGeometry & createGateGroup
// ---------------------------------------------------------------------------
{
  for (const style of ['board', 'shiplap', 'picket'] as const) {
    for (const latch of ['lever', 'thumb', 'none'] as const) {
      const gg = new Landscape.GateGeometry({
        style,
        orientation: style === 'shiplap' ? 'vertical' : 'horizontal',
        doubleSided: style !== 'picket',
        latch,
        hinge: latch === 'thumb' ? 'right' : 'left',
        swingDirection: latch === 'thumb' ? 'out' : 'in',
        openFraction: latch === 'lever' ? 0.25 : 0,
      });
      assertValidGeometry(gg, `GateGeometry(${style}, latch=${latch})`);
      check(
        gg.userData?.materialSlots?.includes('boards') &&
          gg.userData?.materialSlots?.includes('posts') &&
          gg.userData?.materialSlots?.includes('hardware'),
        `GateGeometry(${style}, ${latch}) exposes boards/posts/hardware slots`,
      );
    }
  }

  const gateGrp = Landscape.createGateGroup({
    name: 'SideYardGate',
    style: 'shiplap',
    orientation: 'vertical',
    doubleSided: true,
    width: 1.1,
    height: 1.85,
    hinge: 'left',
    swingDirection: 'in',
    openAngleDeg: 95,
    latch: 'lever',
  });
  const gFrame = findNode(gateGrp, 'SideYardGate_frame');
  const gLeaf = findNode(gateGrp, 'SideYardGate_leaf');
  const gLeafMesh = findNode(gateGrp, 'SideYardGate_leaf_mesh');
  check(Boolean(gFrame && gLeaf && gLeafMesh), 'createGateGroup emits frame, hinged leaf pivot, and leaf mesh');
  check(Math.abs(gLeaf.position.x - -0.55) < 1e-4, 'left-hinged gate leaf pivots at -width/2');
  check(gLeaf.userData?.xr?.interact === 'door', 'gate leaf tagged xr.interact=door');
  const act = gLeaf.userData?.interactivity?.onSelect?.[0];
  check(
    act && act.action === 'toggleTransform' && act.property === 'rotation' && Array.isArray(act.to),
    'createGateGroup wires KHR_interactivity toggleTransform rotation',
  );
  const expectedHalf = (95 * Math.PI) / 360;
  check(
    Math.abs(act.to[1] - Math.sin(expectedHalf)) < 1e-4 && Math.abs(act.to[3] - Math.cos(expectedHalf)) < 1e-4,
    'left-hinged in-swing gate rotates +95 deg around Y',
  );

  // Non-interactive gate omits KHR_interactivity
  const staticGate = Landscape.createGateGroup({name: 'StaticGate', interactive: false});
  check(!findNode(staticGate, 'StaticGate_leaf')?.userData?.interactivity, 'interactive: false omits interactivity');

  // Verify GLB export contains KHR_interactivity
  const gateScene = new THREE.Scene();
  gateScene.add(gateGrp);
  const gateGlb = sceneToGLB(gateScene);
  const parsedGate = parseGLB(gateGlb);
  check(
    Boolean(parsedGate.gltf.extensionsUsed?.includes('KHR_interactivity')),
    'createGateGroup exports KHR_interactivity into GLB',
  );
}

// ---------------------------------------------------------------------------
// L3: FenceGeometry doubleSided & vertical-UV regressions
// ---------------------------------------------------------------------------
{
  // 1. Exact-multiple bay length (hLen === postSpacing & hLen === 2*postSpacing) => zero sliver bays
  const countFencePosts = (g: any): number => {
    // On a flat center-post board fence with topCap=false and 3 horizontal rails per bay:
    // Each post = 12 tris, each bay has 3 rails * 12 tris = 36 tris.
    // For nBays: posts = nBays + 1 => group1 tris = (nBays + 1)*12 + nBays*36 = 48*nBays + 12.
    const grp1 = g.groups[1];
    return Math.round((grp1.count / 3 - 12) / 48);
  };
  const f1 = new Landscape.FenceGeometry({
    path: [[0, 0, 0], [2.4, 0, 0]],
    style: 'board',
    postSpacing: 2.4,
    topCap: false,
  });
  check(countFencePosts(f1) === 1, `hLen=2.4 === postSpacing=2.4 yields exact 1 bay (got ${countFencePosts(f1)})`);

  const f1Eps = new Landscape.FenceGeometry({
    path: [[0, 0, 0], [2.40005, 0, 0]],
    style: 'board',
    postSpacing: 2.4,
    topCap: false,
  });
  check(countFencePosts(f1Eps) === 1, `hLen=2.40005 within 1e-4 epsilon yields exact 1 bay (got ${countFencePosts(f1Eps)})`);

  const f2 = new Landscape.FenceGeometry({
    path: [[0, 0, 0], [4.8, 0, 0]],
    style: 'board',
    postSpacing: 2.4,
    topCap: false,
  });
  check(countFencePosts(f2) === 2, `hLen=4.8 === 2*postSpacing yields exact 2 bays (got ${countFencePosts(f2)})`);

  // 2. Vertical shiplap backing clearance >= max(2 mm, 0.08 * thickness) on 25 m runs (single & doubleSided)
  for (const thickness of [0.025, 0.04]) {
    for (const doubleSided of [false, true]) {
      const f = new Landscape.FenceGeometry({
        path: [[0, 0, 0], [25, 0, 0]],
        style: 'shiplap',
        orientation: 'vertical',
        doubleSided,
        thickness,
        postSpacing: 2.5,
      });
      assertValidGeometry(f, `FenceGeometry(25m vert shiplap t=${thickness}, dbl=${doubleSided})`);
      const pos = f.getAttribute('position');
      const idx = f.index;
      // Extract max +Z of backing face (group 2) and min +Z of front boards (group 0, z > 0 side)
      const backGrp = f.groups[2];
      let backFrontZ = -Infinity;
      for (let i = backGrp.start; i < backGrp.start + backGrp.count; i++) {
        const z = pos.getZ(idx.getX(i));
        if (z > backFrontZ) backFrontZ = z;
      }
      // On +Z side, find the minimum Z of board vertices strictly ahead of backFrontZ
      const boardGrp = f.groups[0];
      let boardBackZ = Infinity;
      for (let i = boardGrp.start; i < boardGrp.start + boardGrp.count; i++) {
        const z = pos.getZ(idx.getX(i));
        if (z > backFrontZ + 1e-5 && z < boardBackZ) boardBackZ = z;
      }
      const gap = boardBackZ - backFrontZ;
      const expectedMin = Math.max(0.002, 0.08 * thickness);
      check(
        gap >= expectedMin - 1e-5,
        `Vertical shiplap backing clearance >= ${(expectedMin * 1000).toFixed(1)}mm (t=${thickness}, dbl=${doubleSided})`,
        `gap=${(gap * 1000).toFixed(3)}mm`,
      );
    }
  }

  // 3. Vertical plank UV rotation: u runs along Y on vertical shiplap, board, and picket (single & doubleSided)
  const checkFenceUvAxis = (g: any, expectVerticalU: boolean, label: string) => {
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const idx = g.index;
    const grp0 = g.groups[0];
    let checked = 0;
    for (let i = grp0.start; i < grp0.start + grp0.count; i += 3) {
      const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
      if (Math.abs(nrm.getZ(a)) < 0.9) continue;
      for (const [p, q] of [[a, b], [b, c], [c, a]]) {
        const dx = Math.abs(pos.getX(q) - pos.getX(p));
        const dy = Math.abs(pos.getY(q) - pos.getY(p));
        const du = Math.abs(uv.getX(q) - uv.getX(p));
        const dv = Math.abs(uv.getY(q) - uv.getY(p));
        if (dy > 0.3 && dx < 1e-3) {
          if (expectVerticalU) {
            check(du > dv * 5, `${label}: vertical edge varies u (vertical wood grain)`);
          } else {
            check(dv > du * 5, `${label}: vertical edge varies v (horizontal plank grain)`);
          }
          checked++;
          break;
        }
      }
      if (checked > 0) break;
    }
    check(checked > 0, `${label}: inspected front-face vertical edge UV`);
  };
  checkFenceUvAxis(
    new Landscape.FenceGeometry({path: [[0, 0, 0], [2.4, 0, 0]], style: 'shiplap', orientation: 'vertical', doubleSided: true}),
    true,
    'Fence(vert shiplap doubleSided)',
  );
  checkFenceUvAxis(
    new Landscape.FenceGeometry({path: [[0, 0, 0], [2.4, 0, 0]], style: 'shiplap', orientation: 'vertical', doubleSided: false}),
    true,
    'Fence(vert shiplap single)',
  );
  checkFenceUvAxis(
    new Landscape.FenceGeometry({path: [[0, 0, 0], [2.4, 0, 0]], style: 'board', doubleSided: true}),
    true,
    'Fence(board doubleSided)',
  );
  checkFenceUvAxis(
    new Landscape.FenceGeometry({path: [[0, 0, 0], [2.4, 0, 0]], style: 'picket'}),
    true,
    'Fence(picket)',
  );
  checkFenceUvAxis(
    new Landscape.FenceGeometry({path: [[0, 0, 0], [2.4, 0, 0]], style: 'shiplap', orientation: 'horizontal', detail: 'low'}),
    false,
    'Fence(horiz shiplap)',
  );
}

// ---------------------------------------------------------------------------
// L4: Composable TerrainGeometry radialSkirt & createTerrainGroup
// ---------------------------------------------------------------------------
{
  const tRaw = new Landscape.TerrainGeometry({
    width: 16,
    depth: 16,
    radialSkirt: {
      innerRadius: 12,
      outerRadius: 60,
      reliefHeight: 4.0,
      falloff: 1.5,
      rings: 8,
      segments: 32,
      seed: 7,
    },
  });
  assertValidGeometry(tRaw, 'TerrainGeometry(with radialSkirt)');
  check(
    tRaw.userData?.materialSlots?.includes('context'),
    'TerrainGeometry(radialSkirt) adds context material slot',
  );
  const ctxBounds = groupBounds(tRaw, 'context');
  check(
    Boolean(ctxBounds && ctxBounds.maxX > 55 && ctxBounds.minX < -55 && ctxBounds.maxY > 0.5),
    'radialSkirt spans out to outerRadius (~60 m) with organic rolling relief',
    JSON.stringify(ctxBounds),
  );

  // Determinism check
  const tRaw2 = new Landscape.TerrainGeometry({
    width: 16,
    depth: 16,
    radialSkirt: {innerRadius: 12, outerRadius: 60, reliefHeight: 4.0, falloff: 1.5, rings: 8, segments: 32, seed: 7},
  });
  check(
    tRaw.getAttribute('position').array.every((v: number, i: number) => v === tRaw2.getAttribute('position').array[i]),
    'TerrainGeometry radialSkirt is 100% deterministic for fixed seed',
  );

  const tGrp = Landscape.createTerrainGroup({
    name: 'SiteYard',
    width: 16,
    depth: 16,
    radialSkirt: {innerRadius: 12, outerRadius: 65, reliefHeight: 3.2, seed: 11},
  });
  const lot = findNode(tGrp, 'SiteYard_lot');
  const skirt = findNode(tGrp, 'SiteYard_context_skirt');
  check(Boolean(lot && skirt), 'createTerrainGroup separates lot and context_skirt meshes');
  check(!lot.userData?.boundsIgnore, 'lot mesh does NOT set boundsIgnore');
  check(skirt.userData?.boundsIgnore === true, 'context_skirt sets userData.boundsIgnore = true');
  check(skirt.userData?.xr?.boundsIgnore === true, 'context_skirt sets userData.xr.boundsIgnore = true');
  check(skirt.castShadow === false && skirt.userData?.shadow?.cast === false, 'context_skirt disables shadow casting');
  // Verify all radial skirt normals point upward (+Y)
  const sNrm = skirt.geometry.getAttribute('normal');
  let downNormals = 0;
  for (let i = 0; i < sNrm.count; i++) {
    if (sNrm.getY(i) <= 0.1) downNormals++;
  }
  check(downNormals === 0, 'radialSkirt normals strictly point upward (+Y)', `down=${downNormals}`);

  // GLB export preserves boundsIgnore & shadow.cast=false cleanly
  const tScene = new THREE.Scene();
  tScene.add(tGrp);
  const tGlb = sceneToGLB(tScene);
  const parsedT = parseGLB(tGlb);
  const gltfSkirt = parsedT.gltf.nodes.find((n: any) => n.name === 'SiteYard_context_skirt');
  check(
    Boolean(
      gltfSkirt &&
        gltfSkirt.extras?.boundsIgnore === true &&
        gltfSkirt.extras?.xr?.boundsIgnore === true &&
        gltfSkirt.extras?.shadow?.cast === false,
    ),
    'createTerrainGroup context_skirt serializes boundsIgnore & shadow.cast=false to GLB extras',
    JSON.stringify(gltfSkirt?.extras),
  );
}

// ---------------------------------------------------------------------------
// Self-containment (Worker / Boa realm) & Zero TL201/TL202/TL210/TL211
// ---------------------------------------------------------------------------
{
  const isoIntFn = new Function(`return (${installInteriorKit.toString()});`)();
  const isoIntReg: {authorNamespace?: Record<string, unknown>} = {};
  isoIntFn(THREE, isoIntReg);
  const isoI = isoIntReg.authorNamespace?.Interior as any;
  check(
    Boolean(
      isoI &&
        typeof isoI.MirrorGeometry === 'function' &&
        typeof isoI.createMirrorGroup === 'function' &&
        typeof isoI.createBathAccessoryGroup === 'function',
    ),
    'installInteriorKit.toString() exposes MirrorGeometry, createMirrorGroup, createBathAccessoryGroup',
  );

  const isoLandFn = new Function(`return (${installLandscapeKit.toString()});`)();
  const isoLandReg: {authorNamespace?: Record<string, unknown>} = {};
  isoLandFn(THREE, isoLandReg);
  const isoL = isoLandReg.authorNamespace?.Landscape as any;
  check(
    Boolean(
      isoL &&
        typeof isoL.DeckGeometry === 'function' &&
        typeof isoL.GateGeometry === 'function' &&
        typeof isoL.createGateGroup === 'function' &&
        typeof isoL.createTerrainGroup === 'function',
    ),
    'installLandscapeKit.toString() exposes DeckGeometry, GateGeometry, createGateGroup, createTerrainGroup',
  );

  // Full combined scene diagnostic check (0 TL201/TL202/TL210/TL211)
  clearAuthorDiagnostics();
  const fullScene = new THREE.Scene();
  fullScene.add(Interior.createMirrorGroup({name: 'M1', planarMirror: true, backlit: true, frontLit: true}));
  fullScene.add(
    Interior.createShowerGroup({
      name: 'S1',
      layout: 'wet-room',
      glassWidth: 1.0,
      fixtures: {showerhead: ['ceiling-rain-square', 'wall-round']},
    }),
  );
  fullScene.add(Interior.createBathAccessoryGroup({name: 'Sh1', type: 'floating-shelf', ledStrip: 'up-down'}));
  fullScene.add(Interior.createLightFixtureGroup({name: 'L1', type: 'pendant', shade: 'saucer', pointLight: true}));
  fullScene.add(Interior.createLightFixtureGroup({name: 'L2', type: 'path-bollard'}));
  fullScene.add(Interior.createLightFixtureGroup({name: 'L3', type: 'uplight'}));
  fullScene.add(new THREE.Mesh(new Landscape.DeckGeometry({elevation: 0.45, skirt: true}), Landscape.materials(new Landscape.DeckGeometry({skirt: true}))));
  fullScene.add(Landscape.createGateGroup({name: 'G1', style: 'shiplap', orientation: 'vertical', doubleSided: true}));
  fullScene.add(Landscape.createTerrainGroup({name: 'T1', width: 16, depth: 16, radialSkirt: true}));
  sceneToGLB(fullScene);
  const badDiags = [
    ...getAuthorDiagnostics(),
    ...getLastConversionDiagnostics(),
  ].filter((d) => ['TL201', 'TL202', 'TL210', 'TL211'].includes(d.code));
  check(
    badDiags.length === 0,
    'Combined PR 5 scene produces ZERO TL201/TL202/TL210/TL211 diagnostics',
    JSON.stringify(badDiags),
  );
}

console.log(`\n=== interior_landscape_pr5_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) {
  process.exit(1);
}
