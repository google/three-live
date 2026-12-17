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

import {AOBaker} from '../src/ao-baker';
import {parseGLB} from '../src/glb-utils';
import {
  architectureKitPlugin,
  installArchitectureKit,
} from '../src/kit-architecture';
import {getSharedRegistry} from '../src/plugin';
import {
  Mesh,
  MeshStandardMaterial,
  Scene,
  THREE,
} from '../src/three-author';
import {
  extractMeshesFromGLB,
  getLastConversionDiagnostics,
  sceneToGLB,
} from '../src/three-convert';

// tslint:disable-next-line:no-any
type Any = any;

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string, detail = ''): void {
  if (cond) {
    console.log(`   ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`   ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

function assertThrows(fn: () => void, name: string, match?: RegExp): void {
  try {
    fn();
    assert(false, name, 'expected function to throw');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    assert(!match || match.test(msg), name, `unexpected error message: ${msg}`);
  }
}

interface AuditStats {
  vCount: number;
  triCount: number;
  volume: number;
  min: [number, number, number];
  max: [number, number, number];
}

function auditWatertight(geom: Any, label: string): AuditStats {
  const posAttr = geom?.getAttribute?.('position');
  const nrmAttr = geom?.getAttribute?.('normal');
  const uvAttr = geom?.getAttribute?.('uv');
  const idxAttr = geom?.index;
  if (!posAttr || !nrmAttr || !uvAttr || !idxAttr) {
    assert(false, `${label}: missing geometry attributes`);
    return {vCount: 0, triCount: 0, volume: 0, min: [0, 0, 0], max: [0, 0, 0]};
  }
  const pos = posAttr.array as Float32Array;
  const nrm = nrmAttr.array as Float32Array;
  const uv = uvAttr.array as Float32Array;
  const idx = idxAttr.array as Uint16Array | Uint32Array;
  const vCount = pos.length / 3;
  const triCount = idx.length / 3;

  let finite = vCount > 0 && triCount > 0 && idx.length % 3 === 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) finite = false;
    if (x < min[0]) min[0] = x;
    if (x > max[0]) max[0] = x;
    if (y < min[1]) min[1] = y;
    if (y > max[1]) max[1] = y;
    if (z < min[2]) min[2] = z;
    if (z > max[2]) max[2] = z;
  }
  for (let i = 0; i < uv.length && finite; i++) {
    if (!Number.isFinite(uv[i])) finite = false;
  }
  let badNrm = 0;
  for (let i = 0; i < vCount; i++) {
    const l = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]);
    if (!Number.isFinite(l) || Math.abs(l - 1) > 2e-2) badNrm++;
  }

  let vol6 = 0;
  let flipped = 0;
  let degen = 0;
  const qKey = (vi: number) =>
    `${Math.round(pos[vi * 3] * 1e4)},${Math.round(pos[vi * 3 + 1] * 1e4)},${Math.round(pos[vi * 3 + 2] * 1e4)}`;
  const halfEdges = new Map<string, number>();
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
    const bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
    const cx = pos[i2 * 3], cy = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];
    vol6 +=
      ax * (by * cz - bz * cy) -
      ay * (bx * cz - bz * cx) +
      az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const fnx = uy * vz - uz * vy;
    const fny = uz * vx - ux * vz;
    const fnz = ux * vy - uy * vx;
    const fl = Math.hypot(fnx, fny, fnz);
    if (fl <= 1e-12) {
      degen++;
    } else {
      for (const vi of [i0, i1, i2]) {
        const dp = fnx * nrm[vi * 3] + fny * nrm[vi * 3 + 1] + fnz * nrm[vi * 3 + 2];
        if (dp <= 0) {
          flipped++;
          break;
        }
      }
    }
    const ks = [qKey(i0), qKey(i1), qKey(i2)];
    for (let e = 0; e < 3; e++) {
      const ka = ks[e], kb = ks[(e + 1) % 3];
      if (ka === kb) continue;
      const key = `${ka}|${kb}`;
      halfEdges.set(key, (halfEdges.get(key) ?? 0) + 1);
    }
  }
  let unmatched = 0;
  for (const [k, cnt] of halfEdges) {
    const [ka, kb] = k.split('|');
    if (halfEdges.get(`${kb}|${ka}`) !== cnt) unmatched++;
  }
  const volume = vol6 / 6;
  const ok = finite && badNrm === 0 && flipped === 0 && degen === 0 && unmatched === 0 && volume > 1e-8;
  assert(
    ok,
    `${label}: watertight 2-manifold (tris=${triCount}, vol=${volume.toFixed(4)})`,
    `finite=${finite} badNrm=${badNrm} flipped=${flipped} degen=${degen} unmatched=${unmatched} vol=${volume}`,
  );
  return {vCount, triCount, volume, min, max};
}

function groupBoundsY(geom: Any, matIdx: number): {minY: number; maxY: number; tris: number} {
  const pos = geom.getAttribute('position').array as Float32Array;
  const idx = geom.index.array as Uint16Array | Uint32Array;
  let minY = Infinity;
  let maxY = -Infinity;
  let tris = 0;
  for (const g of geom.groups ?? []) {
    if (g.materialIndex !== matIdx) continue;
    for (let i = g.start; i < g.start + g.count; i++) {
      const y = pos[idx[i] * 3 + 1];
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    tris += g.count / 3;
  }
  return {minY, maxY, tris};
}

const reg = getSharedRegistry();
architectureKitPlugin.onRegister?.();
const Arch = installArchitectureKit(THREE, reg).Architecture;

console.log('=== PR 4 Architecture Kit II: Railings, Stairs & WallHandrail Tests ===');

// ---------------------------------------------------------------------------
// 1. A3 — RailingGeometry: 'pony-wall', 'glass', 'spindle' & balusterProfile
// ---------------------------------------------------------------------------
{
  console.log('\n--- 1. RailingGeometry: pony-wall ---');
  const pwOverhang = new Arch.RailingGeometry({
    style: 'pony-wall',
    length: 3.0,
    height: 1.07,
    wallThickness: 0.12,
    capStyle: 'overhang',
    capThickness: 0.025,
    capOverhang: 0.02,
  });
  const stOv = auditWatertight(pwOverhang, 'RailingGeometry pony-wall straight overhang');
  assert(
    Math.abs(stOv.min[1]) < 1e-5 &&
      Math.abs(stOv.max[1] - 1.07) < 1e-5 &&
      Math.abs(stOv.min[2] - -0.08) < 1e-4 &&
      Math.abs(stOv.max[2] - 0.08) < 1e-4 &&
      Math.abs(stOv.min[0] - -1.52) < 1e-4 &&
      Math.abs(stOv.max[0] - 1.52) < 1e-4,
    'pony-wall overhang exact bounds (wall 0.12 + cap overhang 0.02 per side)',
    `min=${stOv.min} max=${stOv.max}`,
  );
  assert(
    JSON.stringify(pwOverhang.userData.materialSlots) === JSON.stringify(['wall', 'cap']) &&
      pwOverhang.groups.length === 2,
    'pony-wall overhang exposes materialSlots ["wall", "cap"] and 2 groups',
  );
  const pwMats = Arch.materials(pwOverhang, {wall: 0xf4f2ee, cap: 0x8b6b4a});
  assert(
    pwMats.length === 2 &&
      pwMats[0]?.color?.getHex() === 0xf4f2ee &&
      pwMats[1]?.color?.getHex() === 0x8b6b4a,
    'THREE.Architecture.materials maps { wall, cap } onto pony-wall slots',
  );

  const pwFlush = new Arch.RailingGeometry({
    style: 'pony-wall',
    length: 2.5,
    height: 1.0,
    wallThickness: 0.14,
    capStyle: 'flush',
  });
  const stFl = auditWatertight(pwFlush, 'RailingGeometry pony-wall flush cap');
  assert(
    Math.abs(stFl.max[2] - 0.07) < 1e-4 &&
      Math.abs(stFl.max[0] - 1.25) < 1e-4 &&
      JSON.stringify(pwFlush.userData.materialSlots) === JSON.stringify(['wall', 'cap']),
    'pony-wall flush cap matches wallThickness with zero overhang',
  );

  const pwNone = new Arch.RailingGeometry({
    style: 'pony-wall',
    length: 2.0,
    height: 0.95,
    capStyle: 'none',
  });
  const stNo = auditWatertight(pwNone, 'RailingGeometry pony-wall capStyle=none');
  assert(
    Math.abs(stNo.max[1] - 0.95) < 1e-4 &&
      JSON.stringify(pwNone.userData.materialSlots) === JSON.stringify(['wall']) &&
      pwNone.groups.length === 1,
    'pony-wall capStyle=none emits single wall slot reaching full height',
  );

  // Level L-corner & sloped stair + landing mitered polyline
  const pwLevelL = new Arch.RailingGeometry({
    style: 'pony-wall',
    path: [
      [0, 0, 0],
      [2.4, 0, 0],
      [2.4, 0, 1.8],
    ],
    height: 1.05,
    wallThickness: 0.12,
    capStyle: 'overhang',
  });
  auditWatertight(pwLevelL, 'RailingGeometry pony-wall level L-corner mitered');

  const pwSloped = new Arch.RailingGeometry({
    style: 'pony-wall',
    path: [
      [0, 0, 0],
      [2.8, 1.75, 0],
      [3.9, 1.75, 0],
      [3.9, 1.75, 1.4],
    ],
    height: 0.95,
    capStyle: 'overhang',
  });
  const stSl = auditWatertight(pwSloped, 'RailingGeometry pony-wall sloped stair + landing + turn');
  assert(
    Math.abs(stSl.min[1]) < 1e-4 && Math.abs(stSl.max[1] - (1.75 + 0.95)) < 0.03,
    'sloped pony-wall climbs smoothly to landing + guard height',
    `y=[${stSl.min[1]}, ${stSl.max[1]}]`,
  );

  // Safe thickness clamping
  const pwClampLo = new Arch.RailingGeometry({style: 'pony-wall', wallThickness: 0.002, capStyle: 'none', length: 1.5});
  const pwClampHi = new Arch.RailingGeometry({style: 'pony-wall', wallThickness: 1.5, capStyle: 'none', length: 1.5});
  const sLo = auditWatertight(pwClampLo, 'pony-wall clamped wallThickness min');
  const sHi = auditWatertight(pwClampHi, 'pony-wall clamped wallThickness max');
  assert(
    Math.abs(sLo.max[2] - 0.02) < 1e-4 && Math.abs(sHi.max[2] - 0.225) < 1e-4,
    'pony-wall clamps wallThickness safely to [0.04, 0.45]',
  );
}

{
  console.log('\n--- 2. RailingGeometry: glass ---');
  const gSpigot = new Arch.RailingGeometry({
    style: 'glass',
    length: 3.0,
    height: 1.07,
    mountStyle: 'spigot',
    topRail: false,
  });
  const stSp = auditWatertight(gSpigot, 'RailingGeometry glass spigot frameless');
  assert(
    Math.abs(stSp.min[1]) < 1e-4 &&
      Math.abs(stSp.max[1] - 1.07) < 1e-4 &&
      JSON.stringify(gSpigot.userData.materialSlots) === JSON.stringify(['frame', 'glass', 'hardware']) &&
      gSpigot.groups.some((g: Any) => g.materialIndex === 1) &&
      gSpigot.groups.some((g: Any) => g.materialIndex === 2) &&
      !gSpigot.groups.some((g: Any) => g.materialIndex === 0),
    'frameless glass spigot emits glass (slot 1) + hardware (slot 2) and omits top rail (slot 0)',
  );

  // Materials: default, partial map, and scalar hex ALWAYS keep glass transparent
  const defGlassMats = Arch.materials(gSpigot);
  const hwGlassMats = Arch.materials(gSpigot, {hardware: 0xc0c4c8});
  const scalarGlassMats = Arch.materials(gSpigot, 0x222222);
  assert(
    defGlassMats[1]?.transparent === true &&
      hwGlassMats[1]?.transparent === true &&
      hwGlassMats[2]?.color?.getHex() === 0xc0c4c8 &&
      scalarGlassMats[1]?.transparent === true &&
      scalarGlassMats[2]?.color?.getHex() === 0x222222,
    'glass railing slot 1 stays transparent glass under default, partial map, and scalar frame color',
  );

  const gChannelTop = new Arch.RailingGeometry({
    style: 'glass',
    path: [
      [0, 0, 0],
      [2.6, 1.6, 0],
      [3.8, 1.6, 0],
      [3.8, 1.6, 1.8],
    ],
    height: 1.07,
    mountStyle: 'channel',
    topRail: true,
    glassThickness: 0.015,
  });
  auditWatertight(gChannelTop, 'RailingGeometry glass channel + topRail sloped corner');
  assert(
    gChannelTop.groups.some((g: Any) => g.materialIndex === 0) &&
      gChannelTop.groups.some((g: Any) => g.materialIndex === 1) &&
      gChannelTop.groups.some((g: Any) => g.materialIndex === 2),
    'glass channel with topRail=true emits all 3 groups [frame, glass, hardware]',
  );

  const gStandoff = new Arch.RailingGeometry({
    style: 'glass',
    length: 2.8,
    height: 1.07,
    mountStyle: 'standoff',
    topRail: false,
  });
  auditWatertight(gStandoff, 'RailingGeometry glass standoff buttons');
  assert(
    gStandoff.groups.some((g: Any) => g.materialIndex === 1) &&
      gStandoff.groups.some((g: Any) => g.materialIndex === 2),
    'glass standoff emits glass panels + standoff hardware buttons',
  );
}

{
  console.log('\n--- 3. RailingGeometry: baluster / spindle & balusterProfile ---');
  const bSq = new Arch.RailingGeometry({style: 'baluster', length: 2.4, height: 1.07});
  const sDef = new Arch.RailingGeometry({style: 'spindle', length: 2.4, height: 1.07});
  const sTurn = new Arch.RailingGeometry({
    style: 'spindle',
    balusterProfile: 'turned',
    length: 2.4,
    height: 1.07,
  });
  const sTurnSloped = new Arch.RailingGeometry({
    style: 'spindle',
    balusterProfile: 'turned',
    path: [
      [0, 0, 0],
      [2.4, 1.5, 0],
      [3.4, 1.5, 0],
    ],
    height: 1.07,
  });
  const bRndSloped = new Arch.RailingGeometry({
    style: 'baluster',
    balusterProfile: 'round',
    path: [
      [0, 0, 0],
      [2.4, 1.5, 0],
    ],
    height: 1.07,
  });

  const stSq = auditWatertight(bSq, 'RailingGeometry baluster square');
  const stRd = auditWatertight(sDef, 'RailingGeometry spindle default (round)');
  const stTn = auditWatertight(sTurn, 'RailingGeometry spindle turned (straight)');
  auditWatertight(sTurnSloped, 'RailingGeometry spindle turned (sloped path)');
  auditWatertight(bRndSloped, 'RailingGeometry baluster round (sloped path)');
  assert(
    stRd.vCount > stSq.vCount && stTn.vCount > stRd.vCount,
    'balusterProfile vertex progression: square < round < turned',
    `sq=${stSq.vCount} rd=${stRd.vCount} tn=${stTn.vCount}`,
  );
  // Vertex budget guard on long turned spindle railing
  const longTurned = new Arch.RailingGeometry({
    style: 'spindle',
    balusterProfile: 'turned',
    path: [
      [0, 0, 0],
      [30, 0, 0],
    ],
    balusterSpacing: 0.08,
  });
  auditWatertight(longTurned, 'RailingGeometry long turned spindle (thinned safely)');
  assert(
    longTurned.getAttribute('position').count <= 42000,
    'long turned spindle railing respects 40k vertex budget',
    `verts=${longTurned.getAttribute('position').count}`,
  );
}

// ---------------------------------------------------------------------------
// 2. A2 — StaircaseGeometry: underside profiles & per-side railings
// ---------------------------------------------------------------------------
{
  console.log('\n--- 4. StaircaseGeometry: underside profiles (solid, sloped, stepped) ---');
  // Backwards compatibility with solid: boolean + underside precedence
  const stDef = new Arch.StaircaseGeometry({mode: 'straight', rise: 2.8});
  const stOpen = new Arch.StaircaseGeometry({mode: 'straight', rise: 2.8, solid: false});
  const stPrec = new Arch.StaircaseGeometry({
    mode: 'straight',
    rise: 2.8,
    solid: false,
    underside: 'sloped',
    waistThickness: 0.2,
  });
  assert(
    stDef.parameters.underside === 'solid' &&
      stOpen.parameters.underside === 'stepped' &&
      stPrec.parameters.underside === 'sloped' &&
      stPrec.parameters.waistThickness === 0.2 &&
      stDef.userData.materialSlots === undefined,
    'StaircaseGeometry underside defaults & precedence (underside wins over solid; legacy stays ungrouped)',
  );

  // All staircase modes with underside: 'sloped'
  const slopedStraight = new Arch.StaircaseGeometry({
    mode: 'straight',
    rise: 2.8,
    width: 1.1,
    underside: 'sloped',
    waistThickness: 0.18,
    topLanding: true,
  });
  const slopedL = new Arch.StaircaseGeometry({
    mode: 'l-shape',
    turn: 'right',
    rise: 2.8,
    width: 1.05,
    underside: 'sloped',
    waistThickness: 0.18,
  });
  const slopedU = new Arch.StaircaseGeometry({
    mode: 'u-shape',
    turn: 'right',
    rise: 2.8,
    width: 1.05,
    underside: 'sloped',
    waistThickness: 0.18,
    topLanding: 1.0,
  });
  const slopedSpiralR = new Arch.StaircaseGeometry({
    mode: 'spiral',
    turn: 'right',
    rise: 2.8,
    width: 0.9,
    underside: 'sloped',
    waistThickness: 0.16,
    topLanding: true,
  });
  const slopedSpiralL = new Arch.StaircaseGeometry({
    mode: 'spiral',
    turn: 'left',
    rise: 2.8,
    width: 0.9,
    underside: 'sloped',
    waistThickness: 0.16,
  });
  const slopedWinderL = new Arch.StaircaseGeometry({
    mode: 'winder-l',
    turn: 'left',
    rise: 2.8,
    width: 1.0,
    underside: 'sloped',
  });
  const slopedWinderU = new Arch.StaircaseGeometry({
    mode: 'winder-u',
    turn: 'right',
    rise: 2.8,
    width: 1.0,
    underside: 'sloped',
  });
  const slopedMulti = new Arch.StaircaseGeometry({
    mode: 'multi-flight',
    rise: 3.4,
    width: 1.0,
    underside: 'sloped',
    topLanding: true,
  });

  for (const [g, lbl] of [
    [slopedStraight, 'StaircaseGeometry straight sloped + topLanding'],
    [slopedL, 'StaircaseGeometry l-shape sloped'],
    [slopedU, 'StaircaseGeometry u-shape sloped + topLanding'],
    [slopedSpiralR, 'StaircaseGeometry spiral right sloped + topLanding'],
    [slopedSpiralL, 'StaircaseGeometry spiral left sloped'],
    [slopedWinderL, 'StaircaseGeometry winder-l sloped'],
    [slopedWinderU, 'StaircaseGeometry winder-u sloped'],
    [slopedMulti, 'StaircaseGeometry multi-flight sloped'],
  ] as const) {
    auditWatertight(g, lbl);
    assert(
      Array.isArray(g.userData.materialSlots) &&
        g.userData.materialSlots[0] === 'stair' &&
        g.userData.materialSlots.includes('soffit'),
      `${lbl}: exposes ['stair', 'soffit'] materialSlots`,
    );
  }

  // Verify waistThickness actually controls soffit depth on sloped stair
  const thinWaist = new Arch.StaircaseGeometry({
    mode: 'u-shape',
    rise: 2.8,
    underside: 'sloped',
    waistThickness: 0.1,
  });
  const thickWaist = new Arch.StaircaseGeometry({
    mode: 'u-shape',
    rise: 2.8,
    underside: 'sloped',
    waistThickness: 0.36,
  });
  const stThin = auditWatertight(thinWaist, 'u-shape sloped thin waist=0.10');
  const stThick = auditWatertight(thickWaist, 'u-shape sloped thick waist=0.36');
  assert(
    stThick.volume > stThin.volume,
    'thicker waistThickness increases sloped stair volume',
    `thin=${stThin.volume.toFixed(4)} thick=${stThick.volume.toFixed(4)}`,
  );

  // Verify seamless soffit continuity between flight 1, landing underside & flight 2 on U-stair
  {
    const s = new Arch.StaircaseGeometry({
      mode: 'u-shape',
      turn: 'right',
      rise: 2.8,
      width: 1.05,
      underside: 'sloped',
      waistThickness: 0.18,
    });
    const sofIdx = (s.userData.materialSlots as string[]).indexOf('soffit');
    const sofGrp = s.groups.find((g: Any) => g.materialIndex === sofIdx);
    const pArr = s.getAttribute('position').array as Float32Array;
    const nArr = s.getAttribute('normal').array as Float32Array;
    const iArr = s.index.array as Uint16Array | Uint32Array;
    let hasSlopedDown = false;
    let hasFlatDown = false;
    let badUpNormal = false;
    for (let i = sofGrp.start; i < sofGrp.start + sofGrp.count; i++) {
      const vi = iArr[i];
      const ny = nArr[vi * 3 + 1];
      if (ny >= -0.05) badUpNormal = true;
      if (ny < -0.98) hasFlatDown = true;
      else if (ny < -0.5) hasSlopedDown = true;
    }
    assert(
      !badUpNormal && hasSlopedDown && hasFlatDown,
      'U-stair sloped soffit emits exclusively downward-facing sloped flight + flat landing soffit normals',
    );
    // Check that flight soffit meets landing underside at landY - landT
    const landY = Math.floor(s.parameters.steps / 2) * s.parameters.riserHeight;
    const invCos = Math.hypot(s.parameters.riserHeight, s.parameters.treadDepth) / s.parameters.treadDepth;
    const expectedLandSoffitY = landY - 0.18 * invCos;
    let minFlatDist = Infinity;
    for (let i = sofGrp.start; i < sofGrp.start + sofGrp.count; i++) {
      const vi = iArr[i];
      if (nArr[vi * 3 + 1] < -0.98) {
        minFlatDist = Math.min(minFlatDist, Math.abs(pArr[vi * 3 + 1] - expectedLandSoffitY));
      }
    }
    assert(
      minFlatDist < 1e-3,
      `U-stair landing soffit elevation matches sloped flight soffit seamlessly (expectedY=${expectedLandSoffitY.toFixed(4)}, err=${minFlatDist.toFixed(5)})`,
    );
  }
}

{
  console.log('\n--- 5. StaircaseGeometry: per-side railings & railingStyle ---');
  // U-stair with center pony-wall (rightRailing on turn:'right') + outer wall-handrail (leftRailing)
  const uMixed = new Arch.StaircaseGeometry({
    mode: 'u-shape',
    turn: 'right',
    rise: 2.8,
    width: 1.1,
    underside: 'sloped',
    waistThickness: 0.18,
    rightRailing: {style: 'pony-wall', wallThickness: 0.12, capStyle: 'overhang'},
    leftRailing: {style: 'wall-handrail', profile: 'round', returns: true},
  });
  auditWatertight(uMixed, 'U-stair sloped + center pony-wall + outer wall-handrail');
  const uSlots: string[] = uMixed.userData.materialSlots ?? [];
  assert(
    uSlots.includes('stair') &&
      uSlots.includes('soffit') &&
      uSlots.includes('wall') &&
      uSlots.includes('cap') &&
      uSlots.includes('rail') &&
      uSlots.includes('hardware'),
    'U-stair mixed railings exposes full materialSlots [stair, soffit, wall, cap, rail, hardware]',
    `slots=${JSON.stringify(uSlots)}`,
  );
  const uMats = Arch.materials(uMixed, {
    stair: 0xb6956c,
    soffit: 0xf4f2ee,
    wall: 0xece9e3,
    cap: 0x8b6b4a,
    rail: 0x26292d,
    hardware: 0xc0c4c8,
  });
  assert(
    uMats.length === uSlots.length &&
      uMats[uSlots.indexOf('soffit')]?.color?.getHex() === 0xf4f2ee &&
      uMats[uSlots.indexOf('cap')]?.color?.getHex() === 0x8b6b4a,
    'Architecture.materials maps all slots cleanly onto mixed U-stair',
  );

  // Upper-flight-only guard (flights: [1])
  const upperOnly = new Arch.StaircaseGeometry({
    mode: 'u-shape',
    turn: 'right',
    rise: 2.8,
    width: 1.05,
    leftRailing: 'none',
    rightRailing: {style: 'glass', mountStyle: 'spigot', flights: [1]},
  });
  auditWatertight(upperOnly, 'U-stair upper-flight-only glass guard (flights: [1])');
  const glassSlotIdx = (upperOnly.userData.materialSlots as string[]).indexOf('glass');
  const glassBnd = groupBoundsY(upperOnly, glassSlotIdx);
  const landY = Math.floor(upperOnly.parameters.steps / 2) * upperOnly.parameters.riserHeight;
  assert(
    glassBnd.tris > 0 && glassBnd.minY >= landY - 0.01 && glassBnd.maxY > 2.8 + 0.85,
    'flights:[1] emits glass guard ONLY on upper flight (no panels on lower flight 0)',
    `landY=${landY.toFixed(3)} glassY=[${glassBnd.minY.toFixed(3)}, ${glassBnd.maxY.toFixed(3)}]`,
  );

  // Straight stair with glass channel + wall-handrail LED, L-stair with turned spindle, Spiral with glass
  const straightGlassWh = new Arch.StaircaseGeometry({
    mode: 'straight',
    rise: 2.8,
    width: 1.1,
    underside: 'sloped',
    leftRailing: {style: 'glass', mountStyle: 'channel', topRail: true},
    rightRailing: {style: 'wall-handrail', profile: 'square', ledStrip: true},
    topLanding: 1.0,
  });
  auditWatertight(straightGlassWh, 'Straight stair sloped + glass channel + square wall-handrail LED');
  assert(
    (straightGlassWh.userData.materialSlots as string[]).includes('glass') &&
      (straightGlassWh.userData.materialSlots as string[]).includes('emissive'),
    'Straight stair with glass + wall-handrail LED exposes glass & emissive slots',
  );

  const lSpindle = new Arch.StaircaseGeometry({
    mode: 'l-shape',
    turn: 'left',
    rise: 2.8,
    width: 1.05,
    underside: 'sloped',
    railingStyle: 'cable',
    leftRailing: {style: 'spindle', balusterProfile: 'turned'},
    rightRailing: true,
    origin: 'center',
  });
  const stLS = auditWatertight(lSpindle, 'L-stair sloped + turned spindle + cable (origin:center)');
  assert(
    Math.abs((stLS.min[0] + stLS.max[0]) * 0.5) < 1e-4 &&
      Math.abs((stLS.min[1] + stLS.max[1]) * 0.5) < 1e-4 &&
      Math.abs((stLS.min[2] + stLS.max[2]) * 0.5) < 1e-4,
    'L-stair with custom railings & origin:center centers bounding box cleanly',
  );

  const spiralGlass = new Arch.StaircaseGeometry({
    mode: 'spiral',
    turn: 'right',
    rise: 2.8,
    width: 0.95,
    underside: 'sloped',
    rightRailing: {style: 'glass', mountStyle: 'spigot'},
  });
  auditWatertight(spiralGlass, 'Spiral stair sloped + outer glass spigot balustrade');

  // Symmetric turn:'left' U-stair (left=center pony-wall, right=outer wall-handrail) & stepped underside
  const uLeft = new Arch.StaircaseGeometry({
    mode: 'u-shape',
    turn: 'left',
    rise: 2.8,
    width: 1.05,
    underside: 'stepped',
    leftRailing: {style: 'pony-wall', wallThickness: 0.12, capStyle: 'overhang'},
    rightRailing: {style: 'wall-handrail', profile: 'round', returns: true},
  });
  auditWatertight(uLeft, 'U-stair turn:left stepped + center pony-wall + outer wall-handrail');

  // Option validation: unknown key / invalid side style emit TL210/TL211 diagnostics cleanly
  const badStair = new Arch.StaircaseGeometry({
    mode: 'straight',
    leftRailing: 'bogus-style' as Any,
  });
  const badDiags: Any[] = (badStair as Any).__tlKitDiags ?? [];
  assert(
    badDiags.some((d) => d.code === 'TL211' && String(d.symbol).includes('leftRailing')),
    'StaircaseGeometry invalid leftRailing style emits TL211 diagnostic',
  );
}

// ---------------------------------------------------------------------------
// 3. A2 — WallHandrailGeometry & createWallHandrailGroup
// ---------------------------------------------------------------------------
{
  console.log('\n--- 6. WallHandrailGeometry & createWallHandrailGroup ---');
  const whRound = new Arch.WallHandrailGeometry({
    path: [
      [0, 0.9, 0],
      [2.8, 2.65, 0],
    ],
    wallNormal: [0, 0, 1],
    profile: 'round',
    diameter: 0.038,
    wallClearance: 0.05,
    bracketSpacing: 1.2,
    returns: true,
  });
  const stWhR = auditWatertight(whRound, 'WallHandrailGeometry sloped round + ADA returns');
  assert(
    Math.abs(stWhR.min[2]) < 1e-4 &&
      Math.abs(stWhR.max[2] - (0.05 + 0.038)) < 2e-3 &&
      whRound.parameters.brackets >= 3 &&
      JSON.stringify(whRound.userData.materialSlots) === JSON.stringify(['rail', 'hardware']),
    'sloped round WallHandrail anchors flush at wall z=0 and projects to wallClearance+diameter',
    `z=[${stWhR.min[2].toFixed(4)}, ${stWhR.max[2].toFixed(4)}] brackets=${whRound.parameters.brackets}`,
  );

  const whNoRet = new Arch.WallHandrailGeometry({
    path: [
      [0, 0.9, 0],
      [2.4, 0.9, 0],
    ],
    wallNormal: [0, 0, 1],
    profile: 'square',
    diameter: 0.04,
    wallClearance: 0.05,
    returns: false,
    ledStrip: true,
  });
  auditWatertight(whNoRet, 'WallHandrailGeometry level square no-returns + ledStrip');
  const railGrp = whNoRet.groups.find((g: Any) => g.materialIndex === 0);
  const posArr = whNoRet.getAttribute('position').array as Float32Array;
  const idxArr = whNoRet.index.array as Uint16Array | Uint32Array;
  let railMinZ = Infinity;
  for (let i = railGrp.start; i < railGrp.start + railGrp.count; i++) {
    const z = posArr[idxArr[i] * 3 + 2];
    if (z < railMinZ) railMinZ = z;
  }
  assert(
    Math.abs(railMinZ - 0.05) < 1e-4 &&
      JSON.stringify(whNoRet.userData.materialSlots) === JSON.stringify(['rail', 'hardware', 'emissive']) &&
      whNoRet.groups.some((g: Any) => g.materialIndex === 2),
    'returns:false keeps rail inner edge at wallClearance (0.05m) and ledStrip emits emissive slot 2',
    `railMinZ=${railMinZ.toFixed(4)}`,
  );

  // Multi-segment level L-wall handrail (interior 90° miter)
  const whCorner = new Arch.WallHandrailGeometry({
    path: [
      [0, 0.9, 0],
      [2.5, 0.9, 0],
      [2.5, 0.9, 2.0],
    ],
    wallNormal: [0, 0, 1],
    profile: 'round',
    returns: true,
    ledStrip: true,
  });
  auditWatertight(whCorner, 'WallHandrailGeometry multi-segment level L-wall + LED');

  // createWallHandrailGroup with userData.xr.lighting and lighting: false
  const whGrp = Arch.createWallHandrailGroup(
    {
      name: 'MainStairRail',
      path: [
        [0, 0.9, 0],
        [3.0, 2.7, 0],
      ],
      wallNormal: [0, 0, 1],
      profile: 'round',
      returns: true,
      ledStrip: true,
      lighting: {emissivePeak: 3.2},
    },
    {rail: 0x8b6b4a, hardware: 0x26292d, led: 0xfff4df},
  );
  const railChild = whGrp.children.find((c: Any) => c.name === 'MainStairRail_rail');
  const ledChild = whGrp.children.find((c: Any) => c.name === 'MainStairRail_led');
  assert(
    Boolean(railChild) &&
      Boolean(ledChild) &&
      ledChild.userData?.xr?.lighting?.role === 'interior-lamp' &&
      ledChild.userData?.xr?.lighting?.emissivePeak === 3.2 &&
      railChild.userData?.xr?.lighting === undefined,
    'createWallHandrailGroup tags ONLY LED strip mesh with userData.xr.lighting + overrides',
  );
  auditWatertight(railChild.geometry, 'createWallHandrailGroup rail mesh');
  auditWatertight(ledChild.geometry, 'createWallHandrailGroup led mesh');

  const whGrpNoLight = Arch.createWallHandrailGroup({
    name: 'NoLightRail',
    path: [
      [0, 0.9, 0],
      [2.0, 0.9, 0],
    ],
    wallNormal: [0, 0, 1],
    ledStrip: true,
    lighting: false,
  });
  const noLightLed = whGrpNoLight.children.find((c: Any) => c.name === 'NoLightRail_led');
  assert(
    Boolean(noLightLed) && noLightLed.userData?.xr?.lighting === undefined,
    'createWallHandrailGroup lighting:false omits userData.xr.lighting',
  );

  // Validation guards
  assertThrows(
    () => new Arch.WallHandrailGeometry({path: [[0, 1, 0], [2, 1, 0]], wallNormal: [0, 0, 0]}),
    'WallHandrailGeometry throws on zero wallNormal',
    /wallNormal/i,
  );
  assertThrows(
    () => new Arch.WallHandrailGeometry({path: [[0, 1, 0], [2, 1, 0]], wallNormal: [0, 1, 0]}),
    'WallHandrailGeometry throws on vertical-only wallNormal',
    /wallNormal/i,
  );
  assertThrows(
    () => new Arch.WallHandrailGeometry({path: [[0, 1, 0]], wallNormal: [0, 0, 1]}),
    'WallHandrailGeometry throws on < 2 path points',
    /path/i,
  );
}

// ---------------------------------------------------------------------------
// 4. AOBaker & KHR_mesh_quantization Compatibility
// ---------------------------------------------------------------------------
{
  console.log('\n--- 7. AOBaker & KHR_mesh_quantization compatibility ---');
  const scene = new Scene();

  const uStairGeo = new Arch.StaircaseGeometry({
    mode: 'u-shape',
    turn: 'right',
    rise: 2.8,
    width: 1.05,
    underside: 'sloped',
    waistThickness: 0.18,
    rightRailing: {style: 'pony-wall', wallThickness: 0.12, capStyle: 'overhang'},
    leftRailing: {style: 'wall-handrail', profile: 'round', returns: true},
  });
  const uStairMesh = new Mesh(
    uStairGeo,
    Arch.materials(uStairGeo, {
      stair: 0xb6956c,
      soffit: 0xf4f2ee,
      wall: 0xece9e3,
      cap: 0x8b6b4a,
      rail: 0x26292d,
      hardware: 0xc0c4c8,
    }),
  );
  uStairMesh.name = 'SlopedUStair';
  scene.add(uStairMesh);

  const glassGeo = new Arch.RailingGeometry({
    style: 'glass',
    mountStyle: 'spigot',
    length: 2.6,
    height: 1.07,
  });
  const glassMesh = new Mesh(glassGeo, Arch.materials(glassGeo, {hardware: 0xc0c4c8}));
  glassMesh.name = 'GlassBalustrade';
  glassMesh.position.set(4, 0, 0);
  scene.add(glassMesh);

  const whGroup = Arch.createWallHandrailGroup(
    {
      name: 'HallHandrail',
      path: [
        [0, 0.9, -2],
        [2.8, 2.5, -2],
      ],
      wallNormal: [0, 0, 1],
      profile: 'round',
      returns: true,
      ledStrip: true,
    },
    {rail: 0x8b6b4a, hardware: 0x26292d, led: 0xfff4df},
  );
  scene.add(whGroup);

  // 7a. AOBaker bake check
  const aoRes = AOBaker.bake(scene, {samples: 8, radius: 0.8, maxEdgeLength: 0});
  let colorOk = aoRes.meshCount >= 3 && Number.isFinite(aoRes.averageAO) && aoRes.averageAO > 0.05 && aoRes.averageAO <= 1.0;
  for (const ch of [uStairMesh, whGroup.children[0]]) {
    const col = ch.geometry.getAttribute('color');
    if (!col || col.count !== ch.geometry.getAttribute('position').count) {
      colorOk = false;
    } else {
      for (let i = 0; i < col.array.length; i++) {
        const v = col.array[i];
        if (!Number.isFinite(v) || v < -1e-4 || v > 1.0001) {
          colorOk = false;
          break;
        }
      }
    }
  }
  assert(
    colorOk,
    `AOBaker succeeds cleanly on sloped U-stair, glass balustrade & WallHandrail (meshes=${aoRes.meshCount}, avgAO=${aoRes.averageAO.toFixed(3)})`,
  );

  // 7b. GLB export + KHR_mesh_quantization round-trip check
  const rawGlb = sceneToGLB(scene);
  const convDiags = getLastConversionDiagnostics();
  const badDiags = convDiags.filter((d: Any) => d.severity === 'error' || d.code === 'TL210' || d.code === 'TL211');
  assert(
    badDiags.length === 0,
    'sceneToGLB emits 0 errors / 0 TL210 / 0 TL211 on PR 4 scene',
    JSON.stringify(badDiags),
  );

  const quantGlb = sceneToGLB(scene, {compress: 'quantize'});
  const parsed = parseGLB(quantGlb);
  const extsUsed: string[] = parsed.gltf.extensionsUsed ?? [];
  const extsReq: string[] = parsed.gltf.extensionsRequired ?? [];
  const extracted = extractMeshesFromGLB({gltf: parsed.gltf, bin: parsed.bin});
  let decodedOk = extracted.length >= 3;
  for (const m of extracted) {
    for (let i = 0; i < m.positions.length; i++) {
      if (!Number.isFinite(m.positions[i])) {
        decodedOk = false;
        break;
      }
    }
    if (m.normals) {
      for (let i = 0; i < m.normals.length; i += 3) {
        const l = Math.hypot(m.normals[i], m.normals[i + 1], m.normals[i + 2]);
        if (!Number.isFinite(l) || Math.abs(l - 1) > 0.05) {
          decodedOk = false;
          break;
        }
      }
    }
  }
  const ledNode = (parsed.gltf.nodes ?? []).find((n: Any) => n.name === 'HallHandrail_led');
  assert(
    quantGlb.byteLength < rawGlb.byteLength &&
      extsUsed.includes('KHR_mesh_quantization') &&
      extsReq.includes('KHR_mesh_quantization') &&
      decodedOk &&
      ledNode?.extras?.xr?.lighting?.role === 'interior-lamp',
    `KHR_mesh_quantization compresses PR 4 scene cleanly (${rawGlb.byteLength} -> ${quantGlb.byteLength} B) & preserves extras.xr.lighting`,
  );
}

// ---------------------------------------------------------------------------
// 5. Audit Regression Probes (P0-1..2, P1-1..4, P2-2..5)
// ---------------------------------------------------------------------------
{
  console.log('\n--- 8. Audit Regression Probes (P0/P1/P2) ---');

  const slotBBox = (geom: Any, slotName: string) => {
    const slots: string[] = geom.userData?.materialSlots ?? [];
    const mi = slots.indexOf(slotName);
    const pos = geom.getAttribute('position').array as Float32Array;
    const idx = geom.index.array as Uint16Array | Uint32Array;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    let tris = 0;
    for (const g of geom.groups ?? []) {
      if (g.materialIndex !== mi) continue;
      for (let t = g.start; t < g.start + g.count; t += 3) {
        tris++;
        for (let k = 0; k < 3; k++) {
          const vi = idx[t + k] * 3;
          for (let a = 0; a < 3; a++) {
            const v = pos[vi + a];
            if (v < min[a]) min[a] = v;
            if (v > max[a]) max[a] = v;
          }
        }
      }
    }
    return {min, max, tris};
  };

  // [P0-1] L-shape outer railing on default square landing AND extended landingDepth > width
  for (const [landD, tag] of [[undefined, 'default square landing'], [1.6, 'extended landingDepth=1.6']] as const) {
    for (const style of ['wall-handrail', 'pony-wall', 'glass', 'baluster'] as const) {
      const lGeo = new Arch.StaircaseGeometry({
        mode: 'l-shape',
        turn: 'right',
        rise: 2.8,
        width: 1.0,
        ...(landD !== undefined ? {landingDepth: landD} : {}),
        leftRailing: style === 'glass' ? {style: 'glass', mountStyle: 'channel'} : style,
        rightRailing: 'none',
      });
      auditWatertight(lGeo, `[P0-1] l-shape outer ${style} (${tag})`);
      const p = lGeo.parameters;
      const s1 = Math.floor(p.steps / 2);
      const landY = s1 * p.riserHeight;
      const run1 = s1 * p.treadDepth;
      const effLandD = landD ?? 1.0;
      const pos = lGeo.getAttribute('position').array as Float32Array;
      const idx = lGeo.index.array as Uint16Array | Uint32Array;
      const slots: string[] = lGeo.userData?.materialSlots ?? [];
      const railSlotSet = new Set<number>();
      for (let si = 0; si < slots.length; si++) {
        if (slots[si] !== 'stair' && slots[si] !== 'soffit') railSlotSet.add(si);
      }
      // Probe railing geometry along the landing back edge (z > run1 + effLandD - 0.25)
      // checking triangles whose X-span covers the landing center (x ∈ [-0.48, 0.48]) to
      // verify the railing sits flat at landY (zero diagonal mid-air float toward rise!).
      let minRailYOnLanding = Infinity;
      let maxRailYOnLanding = -Infinity;
      let maxRailXOverLanding = -Infinity;
      let sampled = 0;
      for (const g of lGeo.groups ?? []) {
        if (!railSlotSet.has(g.materialIndex)) continue;
        for (let t = g.start; t < g.start + g.count; t += 3) {
          const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
          const xs = [pos[i0], pos[i1], pos[i2]];
          const ys = [pos[i0 + 1], pos[i1 + 1], pos[i2 + 1]];
          const zs = [pos[i0 + 2], pos[i1 + 2], pos[i2 + 2]];
          const tMinX = Math.min(...xs), tMaxX = Math.max(...xs);
          const tMinZ = Math.min(...zs), tMaxZ = Math.max(...zs);
          // Triangle sits on landing back edge and straddles/lies within landing X span [-0.48, +0.48]
          if (tMaxZ > run1 + effLandD - 0.22 && tMinZ > run1 + 0.05 && tMinX < 0.35 && tMaxX > -0.2) {
            sampled++;
            for (const vy of ys) {
              if (vy < minRailYOnLanding) minRailYOnLanding = vy;
              if (vy > maxRailYOnLanding) maxRailYOnLanding = vy;
            }
          }
          if (landD !== undefined && style === 'pony-wall' && tMaxZ > run1 + effLandD - 0.22 && g.materialIndex === slots.indexOf('wall')) {
            if (tMaxX > maxRailXOverLanding) maxRailXOverLanding = tMaxX;
          }
        }
      }
      const expectedMinY = style === 'wall-handrail' ? landY + 0.72 : landY - 0.01;
      const maxAllowedMinY = style === 'wall-handrail' ? landY + 0.96 : style === 'baluster' ? landY + 0.1 : landY + 0.02;
      const maxAllowedMaxY = landY + 1.05;
      assert(
        sampled > 0 &&
          minRailYOnLanding >= expectedMinY &&
          minRailYOnLanding <= maxAllowedMinY &&
          maxRailYOnLanding <= maxAllowedMaxY,
        `[P0-1] l-shape outer ${style} (${tag}) sits flat at landY=${landY.toFixed(2)} (y=[${minRailYOnLanding.toFixed(3)}, ${maxRailYOnLanding.toFixed(3)}], n=${sampled})`,
      );
      if (landD !== undefined && style === 'pony-wall') {
        assert(
          maxRailXOverLanding <= 0.5 + 1e-4,
          `[P0-1] l-shape extended landing pony-wall stays inside landing edge x<=0.5 (maxX=${maxRailXOverLanding.toFixed(4)})`,
        );
      }
    }
  }

  // [P0-2] Arch.materials array glass/emissive protection & legacy {tread, riser, stringer} stair maps
  {
    const wood = new MeshStandardMaterial({color: 0x8b6b4a});
    const glassRail = new Arch.RailingGeometry({style: 'glass', mountStyle: 'spigot', length: 2.0});
    const gmShort = Arch.materials(glassRail, [wood]);
    const gmSparse = Arch.materials(glassRail, [wood, null]);
    const gIdx = glassRail.userData.materialSlots.indexOf('glass');
    assert(
      Array.isArray(gmShort) && gmShort[gIdx]?.transparent === true &&
        Array.isArray(gmSparse) && gmSparse[gIdx]?.transparent === true,
      '[P0-2] Arch.materials short/sparse array preserves transparent glass on RailingGeometry(glass)',
    );

    const stairGlass = new Arch.StaircaseGeometry({
      mode: 'straight',
      rise: 2.0,
      leftRailing: {style: 'glass', mountStyle: 'spigot'},
      rightRailing: 'none',
    });
    const sgMats = Arch.materials(stairGlass, [wood]);
    const sgGlassIdx = stairGlass.userData.materialSlots.indexOf('glass');
    assert(
      Array.isArray(sgMats) && sgMats[sgGlassIdx]?.transparent === true,
      '[P0-2] Arch.materials short array preserves transparent glass on StaircaseGeometry(glass)',
    );

    const whLed = new Arch.WallHandrailGeometry({
      path: [[0, 0.9, 0], [2.0, 0.9, 0]],
      wallNormal: [0, 0, 1],
      ledStrip: true,
    });
    const whMats = Arch.materials(whLed, [wood]);
    const whEmIdx = whLed.userData.materialSlots.indexOf('emissive');
    assert(
      Array.isArray(whMats) && whMats[whEmIdx]?.emissiveIntensity > 0,
      '[P0-2] Arch.materials short array preserves emissive LED slot on WallHandrailGeometry',
    );

    const stSloped = new Arch.StaircaseGeometry({mode: 'straight', rise: 2.0, underside: 'sloped'});
    for (const [k, hex] of [['tread', 0x775533], ['riser', 0x664422], ['stringer', 0x553311]] as const) {
      const mArr = Arch.materials(stSloped, {[k]: hex, soffit: 0xeeeeee});
      const gotHex = mArr[0]?.color?.getHex?.();
      assert(
        Array.isArray(mArr) && gotHex === hex && mArr[1]?.color?.getHex?.() === 0xeeeeee,
        `[P0-2] Arch.materials honors legacy { ${k} } key for stair slot 0 (got 0x${gotHex?.toString(16)})`,
      );
    }
  }

  // [P1-1] Closed-loop pony-wall & glass channel, short-thick wallThickness=0.45, and 180° hairpin
  {
    const verifyHorizontalCapNormals = (geom: Any, label: string) => {
      const pos = geom.getAttribute('position').array as Float32Array;
      const idx = geom.index.array as Uint16Array | Uint32Array;
      const bb = auditWatertight(geom, label);
      let topChecked = 0, botChecked = 0, badTop = 0, badBot = 0;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        const ay = pos[i0 + 1], by = pos[i1 + 1], cy = pos[i2 + 1];
        const ux = pos[i1] - pos[i0], uy = by - ay, uz = pos[i1 + 2] - pos[i0 + 2];
        const vx = pos[i2] - pos[i0], vy = cy - ay, vz = pos[i2 + 2] - pos[i0 + 2];
        const fnx = uy * vz - uz * vy, fny = uz * vx - ux * vz, fnz = ux * vy - uy * vx;
        const fl = Math.hypot(fnx, fny, fnz);
        if (fl <= 1e-12) continue;
        const ny = fny / fl;
        const yMax = Math.max(ay, by, cy), yMin = Math.min(ay, by, cy);
        if (Math.abs(yMax - yMin) < 1e-4 && Math.abs(ny) > 0.5) {
          if (Math.abs(yMax - bb.max[1]) < 1e-3) {
            topChecked++;
            if (ny < 0.9) badTop++;
          } else if (Math.abs(yMin - bb.min[1]) < 1e-3) {
            botChecked++;
            if (ny > -0.9) badBot++;
          }
        }
      }
      assert(
        topChecked > 0 && botChecked > 0 && badTop === 0 && badBot === 0,
        `${label}: every top cap ny>+0.9 (${topChecked}, bad=${badTop}) & bottom cap ny<-0.9 (${botChecked}, bad=${badBot})`,
      );
    };

    const closedLoopPath: [number, number, number][] = [
      [0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2], [0, 0, 0],
    ];
    const closedPony = new Arch.RailingGeometry({
      style: 'pony-wall',
      path: closedLoopPath,
      wallThickness: 0.14,
      capStyle: 'overhang',
      height: 1.0,
    });
    verifyHorizontalCapNormals(closedPony, '[P1-1] closed-loop pony-wall');
    // Closed loop has 4 segments -> 4*(right+left+top+bot) = 16 quads = 32 tris per wall/cap = 64 tris total (zero buried end caps!)
    assert(
      closedPony.index.count / 3 === 64,
      `[P1-1] closed-loop pony-wall omits interior seam end-caps cleanly (tris=${closedPony.index.count / 3})`,
    );

    const closedGlass = new Arch.RailingGeometry({
      style: 'glass',
      mountStyle: 'channel',
      topRail: true,
      path: closedLoopPath,
      height: 1.07,
    });
    verifyHorizontalCapNormals(closedGlass, '[P1-1] closed-loop glass channel+topRail');

    const shortThick = new Arch.RailingGeometry({
      style: 'pony-wall',
      path: [[0, 0, 0], [0.22, 0, 0], [0.22, 0, 0.22], [0, 0, 0.22]],
      wallThickness: 0.45,
      capStyle: 'flush',
      height: 1.0,
    });
    verifyHorizontalCapNormals(shortThick, '[P1-1] short-thick pony-wall (L=0.22, wallThickness=0.45)');

    const hairpin = new Arch.RailingGeometry({
      style: 'pony-wall',
      path: [[0, 0, 0], [1.5, 0, 0], [0, 0, 0]],
      wallThickness: 0.14,
      capStyle: 'overhang',
      height: 1.0,
    });
    verifyHorizontalCapNormals(hairpin, '[P1-1] 180-deg hairpin pony-wall');
  }

  // [P1-2] Zero Riser-0 coplanar cap, non-buried glass channel/spigot, sloped standalone spigot clearance, & inward standoff barrels
  {
    const ponyStair = new Arch.StaircaseGeometry({
      mode: 'straight',
      rise: 2.5,
      width: 1.0,
      leftRailing: {style: 'pony-wall', wallThickness: 0.12, capStyle: 'flush'},
      rightRailing: 'none',
    });
    auditWatertight(ponyStair, '[P1-2] straight stair pony-wall');
    const wallBB = slotBBox(ponyStair, 'wall');
    assert(
      wallBB.min[2] >= 0.007,
      `[P1-2] Flight 0 pony-wall starts cleanly behind Riser 0 (minZ=${wallBB.min[2].toFixed(4)} >= 0.007)`,
    );

    for (const ms of ['channel', 'spigot'] as const) {
      const gStair = new Arch.StaircaseGeometry({
        mode: 'straight',
        rise: 2.5,
        width: 1.0,
        leftRailing: {style: 'glass', mountStyle: ms},
        rightRailing: 'none',
      });
      auditWatertight(gStair, `[P1-2] straight stair glass (${ms})`);
      const hwBB = slotBBox(gStair, 'hardware');
      const rH = gStair.parameters.riserHeight;
      assert(
        hwBB.min[2] >= 0.007 && hwBB.min[1] >= rH - 0.002,
        `[P1-2] stair glass ${ms} mounts above Step 0 tread & clear of Riser 0 (minY=${hwBB.min[1].toFixed(4)} >= ${rH.toFixed(4)}, minZ=${hwBB.min[2].toFixed(4)})`,
      );
    }

    // Sloped standalone glass spigot: verify hardware neck vertices sit strictly below sloped glass bottom plane
    const slopedSpigot = new Arch.RailingGeometry({
      style: 'glass',
      mountStyle: 'spigot',
      path: [[0, 0, 0], [3.0, 2.1, 0]],
      height: 1.07,
      glassThickness: 0.012,
    });
    auditWatertight(slopedSpigot, '[P1-2] sloped standalone glass spigot');
    const spPos = slopedSpigot.getAttribute('position').array as Float32Array;
    const spIdx = slopedSpigot.index.array as Uint16Array | Uint32Array;
    const spHwIdx = slopedSpigot.userData.materialSlots.indexOf('hardware');
    const slopeM = 2.1 / 3.0;
    const glassBotOff = 0.045;
    let neckPenetrations = 0;
    for (const g of slopedSpigot.groups ?? []) {
      if (g.materialIndex !== spHwIdx) continue;
      for (let t = g.start; t < g.start + g.count; t++) {
        const vi = spIdx[t] * 3;
        const vx = spPos[vi], vy = spPos[vi + 1], vz = spPos[vi + 2];
        // Inside the glass thickness slab |z| < 0.0055 (i.e. base & neck, excluding exterior clamp jaws at |z| >= 0.0065)
        if (Math.abs(vz) < 0.0055 && vy > slopeM * vx + glassBotOff - 1e-4) {
          neckPenetrations++;
        }
      }
    }
    assert(
      neckPenetrations === 0,
      `[P1-2] sloped standalone spigot necks never penetrate glass bottom (penetrations=${neckPenetrations})`,
    );

    // Standoff barrels on BOTH leftRailing and rightRailing point strictly inward toward stair cheeks
    for (const [sideOpt, expectedSign] of [
      [{leftRailing: {style: 'glass', mountStyle: 'standoff'}, rightRailing: 'none'}, -1],
      [{leftRailing: 'none', rightRailing: {style: 'glass', mountStyle: 'standoff'}}, 1],
    ] as const) {
      const sGeo = new Arch.StaircaseGeometry({
        mode: 'straight',
        rise: 2.4,
        width: 1.0,
        ...(sideOpt as Any),
      });
      auditWatertight(sGeo, `[P1-2] straight stair glass standoff (${expectedSign < 0 ? 'left' : 'right'})`);
      const glassBB = slotBBox(sGeo, 'glass');
      const hwBB = slotBBox(sGeo, 'hardware');
      const glassMidX = (glassBB.min[0] + glassBB.max[0]) * 0.5;
      if (expectedSign < 0) {
        // Left side: glass at ~-0.547, barrel reaches INWARD to ~-0.5005, cap only ~10.5mm outward (~-0.5635)
        const inwardSpan = hwBB.max[0] - glassMidX;
        const outwardSpan = glassMidX - hwBB.min[0];
        assert(
          inwardSpan > 0.035 && outwardSpan < 0.022 && hwBB.max[0] <= -0.499,
          `[P1-2] leftRailing standoff barrels point INWARD into stair cheek (in=${inwardSpan.toFixed(4)}, out=${outwardSpan.toFixed(4)}, maxX=${hwBB.max[0].toFixed(4)})`,
        );
      } else {
        // Right side: glass at ~+0.547, barrel reaches INWARD to ~+0.5005, cap only ~10.5mm outward (~+0.5635)
        const inwardSpan = glassMidX - hwBB.min[0];
        const outwardSpan = hwBB.max[0] - glassMidX;
        assert(
          inwardSpan > 0.035 && outwardSpan < 0.022 && hwBB.min[0] >= 0.499,
          `[P1-2] rightRailing standoff barrels point INWARD into stair cheek (in=${inwardSpan.toFixed(4)}, out=${outwardSpan.toFixed(4)}, minX=${hwBB.min[0].toFixed(4)})`,
        );
      }
    }
  }

  // [P1-3] Continuous stitched multi-flight / winder-u polylines & spiral wall-handrail radial inward normal
  {
    const winderWh = new Arch.StaircaseGeometry({
      mode: 'winder-u',
      turn: 'right',
      rise: 2.8,
      width: 1.0,
      topLanding: 0.9,
      leftRailing: {style: 'wall-handrail', profile: 'round', returns: true, bracketSpacing: 2.5},
      rightRailing: 'none',
    });
    auditWatertight(winderWh, '[P1-3] winder-u stitched outer wall-handrail + topLanding');
    // Compare tri count against a broken 5-segment rail: stitched rail has only 2 end return elbows, not 10!
    const mfWh = new Arch.StaircaseGeometry({
      mode: 'multi-flight',
      rise: 3.0,
      width: 1.0,
      topLanding: 0.9,
      leftRailing: {style: 'pony-wall', wallThickness: 0.12, capStyle: 'overhang'},
      rightRailing: {style: 'wall-handrail', profile: 'round', returns: true},
    });
    auditWatertight(mfWh, '[P1-3] multi-flight stitched pony-wall + wall-handrail');

    // Low-rise full-turn spiral with wall-handrail must stay strictly inside rOut = innerRadius + width
    const spLow = new Arch.StaircaseGeometry({
      mode: 'spiral',
      turn: 'right',
      rise: 0.5,
      turns: 1.0,
      width: 1.0,
      innerRadius: 0.12,
      underside: 'sloped',
      rightRailing: {style: 'wall-handrail', profile: 'round', returns: true},
    });
    auditWatertight(spLow, '[P1-3 + P2-5] low-rise 1-turn spiral sloped + wall-handrail');
    const rOut = 0.12 + 1.0;
    const spPos = spLow.getAttribute('position').array as Float32Array;
    const spIdx = spLow.index.array as Uint16Array | Uint32Array;
    const spSlots: string[] = spLow.userData?.materialSlots ?? [];
    const railSi = spSlots.indexOf('rail');
    const hwSi = spSlots.indexOf('hardware');
    let maxRailR = 0;
    for (const g of spLow.groups ?? []) {
      if (g.materialIndex !== railSi && g.materialIndex !== hwSi) continue;
      for (let t = g.start; t < g.start + g.count; t++) {
        const vi = spIdx[t] * 3;
        const r = Math.hypot(spPos[vi], spPos[vi + 2]);
        if (r > maxRailR) maxRailR = r;
      }
    }
    assert(
      maxRailR > 0.5 && maxRailR <= rOut + 1e-4,
      `[P1-3] spiral (rise=0.5, turns=1.0) wall-handrail stays strictly inside rOut=${rOut} (maxR=${maxRailR.toFixed(4)})`,
    );
    // [P2-5] Verify spiral sloped soffit stays below step 0 underside (riserH - treadT)
    const sofBB = slotBBox(spLow, 'soffit');
    assert(
      sofBB.tris > 0 && sofBB.min[1] >= -1e-4 && sofBB.min[1] < spLow.parameters.riserHeight - 0.04,
      `[P2-5] low-rise spiral sloped soffit clamps cleanly below step 0 underside (sofMinY=${sofBB.min[1].toFixed(4)})`,
    );
  }

  // [P1-4] WallHandrailGeometry (round + ledStrip: true) zero stem-vs-rail penetration & zero inner wall overhang
  {
    for (const [label, pathPts, diam] of [
      ['level d=0.038', [[0, 0.9, 0], [2.4, 0.9, 0]], 0.038],
      ['sloped d=0.038', [[0, 0.9, 0], [2.4, 2.5, 0]], 0.038],
      ['sloped min d=0.020', [[0, 0.9, 0], [2.4, 2.5, 0]], 0.02],
    ] as const) {
      const wh = new Arch.WallHandrailGeometry({
        path: pathPts as Any,
        wallNormal: [0, 0, 1],
        profile: 'round',
        diameter: diam,
        wallClearance: 0.05,
        returns: true,
        ledStrip: true,
      });
      auditWatertight(wh, `[P1-4] WallHandrail round+ledStrip (${label})`);
      const r = diam * 0.5;
      const railZ = 0.05 + r;
      const mSlope = (pathPts[1][1] - pathPts[0][1]) / (pathPts[1][0] - pathPts[0][0]);
      const invCos = Math.hypot(1, mSlope);
      const pos = wh.getAttribute('position').array as Float32Array;
      const idx = wh.index.array as Uint16Array | Uint32Array;
      const hwMi = wh.userData.materialSlots.indexOf('hardware');
      let pierced = 0;
      for (const g of wh.groups ?? []) {
        if (g.materialIndex !== hwMi) continue;
        for (let t = g.start; t < g.start + g.count; t++) {
          const vi = idx[t] * 3;
          const vx = pos[vi], vy = pos[vi + 1], vz = pos[vi + 2];
          // Exclude start/end return wall rosettes (z <= 0.01)
          if (vz <= 0.012) continue;
          const yAxis = pathPts[0][1] + mSlope * vx;
          const du = vz - railZ;
          // Perpendicular distance to sloped cylinder axis
          const dyPerp = (vy - yAxis) / invCos;
          const dist = Math.hypot(du, dyPerp);
          if (dist < r - 1e-4) pierced++;
        }
      }
      assert(
        pierced === 0,
        `[P1-4] WallHandrail round+ledStrip (${label}): zero hardware vertices pierce round rail cylinder (pierced=${pierced})`,
      );
    }
  }

  // [P2-2] Straight-length turned spindle emits TL211 when thinned & stays <= 40k verts
  {
    const longTurned = new Arch.RailingGeometry({
      style: 'spindle',
      balusterProfile: 'turned',
      length: 30,
      balusterSpacing: 0.08,
    });
    const diags: Any[] = longTurned.__tlKitDiags ?? [];
    assert(
      longTurned.getAttribute('position').count <= 40000 &&
        diags.some((d) => d.code === 'TL211' && /thinned/i.test(d.message)),
      `[P2-2] straight turned spindle thins cleanly under vertex budget & emits TL211 (verts=${longTurned.getAttribute('position').count})`,
    );
  }

  // [P2-3] StairSideRailingConfig width alias works for wall-handrail without TL210
  {
    const stWhWidth = new Arch.StaircaseGeometry({
      mode: 'straight',
      rise: 2.4,
      leftRailing: {style: 'wall-handrail', width: 0.05},
      rightRailing: 'none',
    });
    auditWatertight(stWhWidth, '[P2-3] StaircaseGeometry wall-handrail width alias');
    const bad = (stWhWidth.__tlKitDiags ?? []).filter((d: Any) => d.code === 'TL210' || d.code === 'TL211');
    assert(bad.length === 0, '[P2-3] StairSideRailingConfig width alias emits 0 TL210/TL211');
  }

  // [P2-4] buildWinder90 left-vs-right turn sloped volume symmetry
  {
    const wL = new Arch.StaircaseGeometry({mode: 'winder-l', turn: 'left', rise: 2.8, width: 1.0, underside: 'sloped'});
    const wR = new Arch.StaircaseGeometry({mode: 'winder-l', turn: 'right', rise: 2.8, width: 1.0, underside: 'sloped'});
    const sL = auditWatertight(wL, '[P2-4] winder-l sloped left');
    const sR = auditWatertight(wR, '[P2-4] winder-l sloped right');
    assert(
      Math.abs(sL.volume - sR.volume) < 1e-4,
      `[P2-4] winder-l left vs right sloped volumes match symmetrically (volL=${sL.volume.toFixed(6)}, volR=${sR.volume.toFixed(6)})`,
    );
  }
}

console.log(`\n🏆 arch_kit_stairs_railings_test Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) process.exit(1);
