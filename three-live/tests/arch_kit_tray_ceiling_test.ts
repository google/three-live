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

import {
  architectureKitPlugin,
  installArchitectureKit,
} from '../src/kit-architecture';
import {getSharedRegistry} from '../src/plugin';
import {
  MeshStandardMaterial,
  Scene,
  THREE,
} from '../src/three-author';
import {
  auditSceneForLowering,
  getLastConversionDiagnostics,
  sceneToGLB,
} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';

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
    if (fl > 1e-10) {
      const avgNx = (nrm[i0 * 3] + nrm[i1 * 3] + nrm[i2 * 3]) / 3;
      const avgNy = (nrm[i0 * 3 + 1] + nrm[i1 * 3 + 1] + nrm[i2 * 3 + 1]) / 3;
      const avgNz = (nrm[i0 * 3 + 2] + nrm[i1 * 3 + 2] + nrm[i2 * 3 + 2]) / 3;
      if ((fnx * avgNx + fny * avgNy + fnz * avgNz) / fl < 0.05) flipped++;
    }
    const keys = [qKey(i0), qKey(i1), qKey(i2)];
    for (let e = 0; e < 3; e++) {
      const ka = keys[e];
      const kb = keys[(e + 1) % 3];
      if (ka === kb) continue;
      const hk = `${ka}->${kb}`;
      halfEdges.set(hk, (halfEdges.get(hk) ?? 0) + 1);
    }
  }
  let unmatched = 0;
  let dupEdges = 0;
  for (const [hk, cnt] of halfEdges) {
    if (cnt > 1) dupEdges++;
    const [ka, kb] = hk.split('->');
    if (halfEdges.get(`${kb}->${ka}`) !== cnt) unmatched++;
  }
  const volume = vol6 / 6;
  assert(
    finite && badNrm === 0 && flipped === 0 && volume > 1e-7 && unmatched === 0 && dupEdges === 0,
    `${label}: watertight 2-manifold (tris=${triCount}, vol=${volume.toFixed(4)})`,
    `finite=${finite} badNrm=${badNrm} flipped=${flipped} vol=${volume} unmatched=${unmatched} dup=${dupEdges}`,
  );
  return {vCount, triCount, volume, min, max};
}

/**
 * Verifies sloped triangles on a beveled tray ceiling against the outer boundary loop:
 * - Downward-sloped interior faces (`-0.98 < ny < -0.05`) point strictly INWARD
 *   (moving +0.02m along horizontal normal increases distance to `outerPolyXZ`).
 * - Upward-sloped exterior faces (`0.05 < ny < 0.98`) point strictly OUTWARD
 *   (moving +0.02m along horizontal normal decreases distance to `outerPolyXZ`).
 */
function distToPolyXZ(x: number, z: number, poly: ReadonlyArray<readonly [number, number]>): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz;
    const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)) : 0;
    const d = Math.hypot(a[0] + t * dx - x, a[1] + t * dz - z);
    if (d < best) best = d;
  }
  return best;
}

function auditBevelSlopes(
  geom: Any,
  outerPolyXZ: ReadonlyArray<readonly [number, number]>,
  minInteriorTris: number,
  label: string,
): void {
  const pos = geom.getAttribute('position').array as Float32Array;
  const nrm = geom.getAttribute('normal').array as Float32Array;
  const idx = geom.index.array as Uint16Array | Uint32Array;
  let intSloped = 0;
  let extSloped = 0;
  let badDir = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const cx = (pos[i0 * 3] + pos[i1 * 3] + pos[i2 * 3]) / 3;
    const cz = (pos[i0 * 3 + 2] + pos[i1 * 3 + 2] + pos[i2 * 3 + 2]) / 3;
    const nx = (nrm[i0 * 3] + nrm[i1 * 3] + nrm[i2 * 3]) / 3;
    const ny = (nrm[i0 * 3 + 1] + nrm[i1 * 3 + 1] + nrm[i2 * 3 + 1]) / 3;
    const nz = (nrm[i0 * 3 + 2] + nrm[i1 * 3 + 2] + nrm[i2 * 3 + 2]) / 3;
    const hl = Math.hypot(nx, nz);
    if (Math.abs(ny) > 0.05 && Math.abs(ny) < 0.999 && hl > 0.03) {
      const d0 = distToPolyXZ(cx, cz, outerPolyXZ);
      const d1 = distToPolyXZ(cx + (nx / hl) * 0.02, cz + (nz / hl) * 0.02, outerPolyXZ);
      if (ny < -0.05) {
        intSloped++;
        if (d1 <= d0 + 1e-4) badDir++;
      } else if (ny > 0.05) {
        extSloped++;
        if (d1 >= d0 - 1e-4) badDir++;
      }
    }
  }
  assert(
    intSloped >= minInteriorTris && extSloped >= minInteriorTris && badDir === 0,
    `${label}: sloped normals point inward+downward (int=${intSloped}, ext=${extSloped}, bad=${badDir})`,
    `int=${intSloped} ext=${extSloped} bad=${badDir}`,
  );
}

const rectPolyXZ = (w: number, d: number): Array<[number, number]> => [
  [-w * 0.5, -d * 0.5],
  [w * 0.5, -d * 0.5],
  [w * 0.5, d * 0.5],
  [-w * 0.5, d * 0.5],
];

const reg = getSharedRegistry();
architectureKitPlugin.onRegister();
installArchitectureKit(THREE, reg);
const Arch: Any = (THREE as Any).Architecture;

console.log('\n=== PR 7: Architecture Kit First-Class Tray Ceilings ===');

// ---------------------------------------------------------------------------
// 1. Default shorthand `tray: true` on rectangular room & SlabGeometry cutout
// ---------------------------------------------------------------------------
console.log('\n--- 1. Default Shorthand tray: true & SlabGeometry Cutout ---');
{
  const clg = Arch.createCeilingGroup({
    name: 'LivingTray',
    width: 6,
    depth: 5,
    thickness: 0.2,
    ceilingY: 2.8,
    plenumTopY: 3.2,
    tray: true,
  });
  const slab = clg.children.find((c: Any) => c.name === 'LivingTray_slab');
  const tray = clg.children.find((c: Any) => c.name === 'LivingTray_tray');
  const led = clg.children.find((c: Any) => c.name === 'LivingTray_tray_led');
  const sa = auditWatertight(slab.geometry, 'tray:true slab');
  const ta = auditWatertight(tray.geometry, 'tray:true housing');
  const la = auditWatertight(led.geometry, 'tray:true LED');
  const innerW = 6 - 2 * 0.55;
  const innerD = 5 - 2 * 0.55;
  const expSlabVol = (6 * 5 - innerW * innerD) * 0.2;
  const trayMinY = tray.position.y + ta.min[1];
  const trayMaxY = tray.position.y + ta.max[1];
  const ledMinY = led.position.y + la.min[1];
  const ledMaxY = led.position.y + la.max[1];
  assert(
    Math.abs(sa.volume - expSlabVol) < 1e-3 &&
      Math.abs(ta.max[0] - innerW * 0.5) < 1e-4 &&
      Math.abs(ta.max[2] - innerD * 0.5) < 1e-4 &&
      trayMinY >= 2.8 - 1e-5 &&
      Math.abs(trayMaxY - 3.05) < 1e-5 &&
      ledMinY > 2.8 &&
      ledMaxY < 3.05 &&
      led.userData?.xr?.lighting?.role === 'interior-lamp' &&
      led.userData?.xr?.lighting?.duskThreshold === 10 &&
      led.userData?.xr?.lighting?.fadeWidth === 12 &&
      led.userData?.xr?.lighting?.emissivePeak === 2.5 &&
      clg.userData?.ceiling?.tray?.profile === 'stepped' &&
      clg.userData?.ceiling?.tray?.tiers === 1 &&
      clg.userData?.ceiling?.tray?.ledStrip === true,
    'tray: true cuts exact default inset (0.55m), rises to yClg+0.25m, and emits xr.lighting LED',
    `slabVol=${sa.volume.toFixed(4)} exp=${expSlabVol.toFixed(4)} trayY=[${trayMinY.toFixed(4)},${trayMaxY.toFixed(4)}]`,
  );

  // Direct SlabGeometry({ tray: true }) matches identically
  const directSlab = new Arch.SlabGeometry({width: 6, depth: 5, thickness: 0.2, tray: true});
  const dsa = auditWatertight(directSlab, 'SlabGeometry direct tray:true');
  assert(
    Math.abs(dsa.volume - expSlabVol) < 1e-3 && directSlab.parameters?.tray === true,
    'SlabGeometry({ tray: true }) punches aligned tray cutout directly',
  );

  // Non-default origin ('top' and 'center') aligns yClg cleanly
  const topClg = Arch.createCeilingGroup({name: 'TopOrg', width: 5, depth: 4, thickness: 0.2, origin: 'top', ceilingY: 3.0, tray: true});
  const topTray = topClg.children.find((c: Any) => c.name === 'TopOrg_tray');
  const topTA = auditWatertight(topTray.geometry, 'origin=top tray');
  assert(
    Math.abs(topClg.userData.ceiling.yClg - 2.8) < 1e-5 &&
      Math.abs(topTray.position.y + topTA.max[1] - 3.05) < 1e-5,
    'origin: "top" aligns tray bottom to finished soffit plane yClg = ceilingY - thickness',
  );
}

// ---------------------------------------------------------------------------
// 2. Rectangular [insetX, insetZ], Stepped 1/2-Tier & Beveled (Default & Custom)
// ---------------------------------------------------------------------------
console.log('\n--- 2. Rectangular [insetX, insetZ], Stepped 1/2-Tier & Beveled ---');
{
  // Asymmetric [insetX, insetZ] stepped 1-tier
  const rect1 = Arch.createCeilingGroup({
    name: 'RectAsym1',
    width: 8,
    depth: 6,
    ceilingY: 2.7,
    tray: {inset: [0.8, 0.45], recessDepth: 0.28, profile: 'stepped', tiers: 1},
  });
  const r1Slab = auditWatertight(rect1.children.find((c: Any) => c.name === 'RectAsym1_slab').geometry, 'rect [0.8,0.45] slab');
  const r1Tray = auditWatertight(rect1.children.find((c: Any) => c.name === 'RectAsym1_tray').geometry, 'rect [0.8,0.45] tray');
  const r1Led = auditWatertight(rect1.children.find((c: Any) => c.name === 'RectAsym1_tray_led').geometry, 'rect [0.8,0.45] LED');
  const expR1Vol = (8 * 6 - (8 - 1.6) * (6 - 0.9)) * 0.2;
  assert(
    Math.abs(r1Slab.volume - expR1Vol) < 1e-3 &&
      Math.abs(r1Tray.max[0] - 3.2) < 1e-4 &&
      Math.abs(r1Tray.max[2] - 2.55) < 1e-4 &&
      Math.abs(r1Tray.max[1] - 0.28) < 1e-5 &&
      r1Led.max[1] < 0.28,
    'rectangular [insetX, insetZ] stepped 1-tier aligns slab cutout and tray bounds',
  );

  // Stepped 2-tier
  const rect2 = Arch.createCeilingGroup({
    name: 'RectStep2',
    width: 8,
    depth: 6,
    ceilingY: 2.8,
    tray: {inset: [0.6, 0.5], recessDepth: 0.32, profile: 'stepped', tiers: 2, tierInset: 0.4},
  });
  const r2TrayMesh = rect2.children.find((c: Any) => c.name === 'RectStep2_tray');
  const r2LedMesh = rect2.children.find((c: Any) => c.name === 'RectStep2_tray_led');
  const r2TA = auditWatertight(r2TrayMesh.geometry, 'rect stepped 2-tier housing');
  const r2LA = auditWatertight(r2LedMesh.geometry, 'rect stepped 2-tier LED');
  // Verify LED sits strictly inside Tier 1 (below yMid - soffitT = 0.16 - 0.0125 = 0.1475)
  // AND Tier 2 upper cap vertices span strictly inside loop2Out (X <= 3.4 - 0.4 = 3.0)
  const r2Pos = r2TrayMesh.geometry.getAttribute('position').array as Float32Array;
  let topCapMaxX = 0;
  for (let i = 0; i < r2Pos.length; i += 3) {
    if (r2Pos[i + 1] > 0.30) topCapMaxX = Math.max(topCapMaxX, Math.abs(r2Pos[i]));
  }
  assert(
    Math.abs(r2TA.max[1] - 0.32) < 1e-5 &&
      r2LA.max[1] < 0.14 &&
      Math.abs(topCapMaxX - 3.0) < 1e-3 &&
      rect2.userData.ceiling.tray.tiers === 2 &&
      rect2.userData.ceiling.tray.tierInset === 0.4,
    'stepped 2-tier builds two clean upward steps with LED clear below Tier 1 soffit & Tier 2',
    `topCapMaxX=${topCapMaxX.toFixed(4)} ledMaxY=${r2LA.max[1].toFixed(4)}`,
  );

  // Beveled 1-tier (default 45° bevelWidth)
  const rectBevDef = Arch.createCeilingGroup({
    name: 'RectBevDef',
    width: 7,
    depth: 5.5,
    ceilingY: 2.8,
    tray: {inset: 0.55, recessDepth: 0.28, profile: 'beveled'},
  });
  const bDefMesh = rectBevDef.children.find((c: Any) => c.name === 'RectBevDef_tray');
  const bDefLed = rectBevDef.children.find((c: Any) => c.name === 'RectBevDef_tray_led');
  const bDefTA = auditWatertight(bDefMesh.geometry, 'rect beveled default housing');
  const bDefLA = auditWatertight(bDefLed.geometry, 'rect beveled default LED');
  auditBevelSlopes(
    bDefMesh.geometry,
    rectPolyXZ(7, 5.5),
    8,
    'rect beveled default',
  );
  // Check sloped vertices start >= 6mm above LED max Y
  const bPos = bDefMesh.geometry.getAttribute('position').array as Float32Array;
  const bNrm = bDefMesh.geometry.getAttribute('normal').array as Float32Array;
  let minSlopeY = Infinity;
  for (let i = 0; i < bPos.length; i += 3) {
    if (bNrm[i + 1] < -0.1 && bNrm[i + 1] > -0.95) {
      if (bPos[i + 1] < minSlopeY) minSlopeY = bPos[i + 1];
    }
  }
  assert(
    Math.abs(bDefTA.max[1] - 0.28) < 1e-5 && minSlopeY - bDefLA.max[1] >= 0.006,
    'beveled default tray has >= 6mm vertical separation between LED strip and angled slope',
    `minSlopeY=${minSlopeY.toFixed(4)} ledMaxY=${bDefLA.max[1].toFixed(4)}`,
  );

  // Beveled 1-tier with custom bevelWidth AND ledStrip: false (full-height bevel)
  const rectBevCust = Arch.createCeilingGroup({
    name: 'RectBevCust',
    width: 7,
    depth: 5,
    ceilingY: 2.8,
    tray: {inset: 0.5, recessDepth: 0.3, style: 'beveled', bevelWidth: 0.45, ledStrip: false},
  });
  const bCustMesh = rectBevCust.children.find((c: Any) => c.name === 'RectBevCust_tray');
  auditWatertight(bCustMesh.geometry, 'rect beveled custom bevelWidth (ledStrip:false)');
  auditBevelSlopes(
    bCustMesh.geometry,
    rectPolyXZ(7, 5),
    8,
    'rect beveled custom bevelWidth',
  );
  assert(
    rectBevCust.children.find((c: Any) => c.name === 'RectBevCust_tray_led') === undefined &&
      rectBevCust.userData.ceiling.tray.bevelWidth === 0.45,
    'beveled custom bevelWidth honors style alias and ledStrip: false',
  );

  // Beveled 2-tier
  const rectBev2 = Arch.createCeilingGroup({
    name: 'RectBev2',
    width: 8,
    depth: 6,
    ceilingY: 2.8,
    tray: {inset: 0.5, recessDepth: 0.34, profile: 'beveled', tiers: 2, tierInset: 0.35},
  });
  const b2Mesh = rectBev2.children.find((c: Any) => c.name === 'RectBev2_tray');
  auditWatertight(b2Mesh.geometry, 'rect beveled 2-tier housing');
  auditWatertight(rectBev2.children.find((c: Any) => c.name === 'RectBev2_tray_led').geometry, 'rect beveled 2-tier LED');
  auditBevelSlopes(
    b2Mesh.geometry,
    rectPolyXZ(8, 6),
    16,
    'rect beveled 2-tier',
  );

  // Oversized bevelWidth clamps safely leaving a positive raised flat ceiling field
  const rectBevClamp = Arch.createCeilingGroup({
    name: 'RectBevClamp',
    width: 3.0,
    depth: 3.0,
    tray: {inset: 0.5, recessDepth: 0.25, profile: 'beveled', bevelWidth: 4.0},
  });
  auditWatertight(rectBevClamp.children.find((c: Any) => c.name === 'RectBevClamp_tray').geometry, 'clamped bevelWidth tray');
  assert(
    rectBevClamp.userData.ceiling.tray.bevelWidth < 1.0 && rectBevClamp.userData.ceiling.tray.bevelWidth > 0.5,
    'oversized bevelWidth clamps safely so raised flat ceiling field stays positive',
    `clampedBw=${rectBevClamp.userData.ceiling.tray.bevelWidth}`,
  );
}

// ---------------------------------------------------------------------------
// 3. Polygonal L-Shaped Room (CW & CCW Winding): Stepped 1/2-Tier & Beveled
// ---------------------------------------------------------------------------
console.log('\n--- 3. Polygonal L-Shaped Room (CW & CCW): Stepped 1/2-Tier & Beveled ---');
{
  const lPolyCW: Array<[number, number]> = [
    [0, 0],
    [8, 0],
    [8, 4],
    [4, 4],
    [4, 8],
    [0, 8],
  ];
  const lPolyCCW = lPolyCW.slice().reverse();
  // Inner L-room after inset 0.5: [0.5..7.5, 0.5..3.5] U [0.5..3.5, 3.5..7.5]
  // Area = 7*3 + 3*4 = 21 + 12 = 33 m^2; outer L area = 48 m^2; slab area = 15 m^2
  const expLSlabVol = (48 - 33) * 0.18;

  const lCw = Arch.createCeilingGroup({
    name: 'LTrayCW',
    polygon: lPolyCW,
    thickness: 0.18,
    ceilingY: 2.9,
    tray: {inset: 0.5, recessDepth: 0.25, profile: 'stepped', tiers: 1},
  });
  const lCcw = Arch.createCeilingGroup({
    name: 'LTrayCCW',
    polygon: lPolyCCW,
    thickness: 0.18,
    ceilingY: 2.9,
    tray: {inset: 0.5, recessDepth: 0.25, profile: 'stepped', tiers: 1},
  });
  const lCwSlab = auditWatertight(lCw.children.find((c: Any) => c.name === 'LTrayCW_slab').geometry, 'L-room CW slab');
  const lCcwSlab = auditWatertight(lCcw.children.find((c: Any) => c.name === 'LTrayCCW_slab').geometry, 'L-room CCW slab');
  const lCwTray = auditWatertight(lCw.children.find((c: Any) => c.name === 'LTrayCW_tray').geometry, 'L-room CW stepped 1-tier tray');
  const lCcwTray = auditWatertight(lCcw.children.find((c: Any) => c.name === 'LTrayCCW_tray').geometry, 'L-room CCW stepped 1-tier tray');
  const lCwLed = auditWatertight(lCw.children.find((c: Any) => c.name === 'LTrayCW_tray_led').geometry, 'L-room CW LED');
  assert(
    Math.abs(lCwSlab.volume - expLSlabVol) < 1e-3 &&
      Math.abs(lCcwSlab.volume - expLSlabVol) < 1e-3 &&
      Math.abs(lCwTray.volume - lCcwTray.volume) < 1e-4 &&
      Math.abs(lCwTray.min[0] - 0.5) < 1e-4 &&
      Math.abs(lCwTray.max[0] - 7.5) < 1e-4 &&
      Math.abs(lCwTray.min[2] - 0.5) < 1e-4 &&
      Math.abs(lCwTray.max[2] - 7.5) < 1e-4 &&
      lCwLed.min[0] > 0.5 &&
      lCwLed.max[0] < 7.5 &&
      lCwLed.min[2] > 0.5 &&
      lCwLed.max[2] < 7.5,
    'L-shaped room CW & CCW produce identical watertight cutout, tray & perimeter LED',
    `cwVol=${lCwSlab.volume.toFixed(4)} exp=${expLSlabVol.toFixed(4)}`,
  );

  // L-shaped room stepped 2-tier
  const lStep2 = Arch.createCeilingGroup({
    name: 'LTrayStep2',
    polygon: lPolyCW,
    thickness: 0.18,
    ceilingY: 2.9,
    tray: {inset: 0.5, recessDepth: 0.3, profile: 'stepped', tiers: 2, tierInset: 0.35},
  });
  auditWatertight(lStep2.children.find((c: Any) => c.name === 'LTrayStep2_slab').geometry, 'L-room stepped 2-tier slab');
  auditWatertight(lStep2.children.find((c: Any) => c.name === 'LTrayStep2_tray').geometry, 'L-room stepped 2-tier housing');
  auditWatertight(lStep2.children.find((c: Any) => c.name === 'LTrayStep2_tray_led').geometry, 'L-room stepped 2-tier LED');

  // L-shaped room beveled (both 1-tier and 2-tier!)
  const lBev1 = Arch.createCeilingGroup({
    name: 'LTrayBev1',
    polygon: lPolyCCW,
    thickness: 0.18,
    ceilingY: 2.9,
    tray: {inset: 0.5, recessDepth: 0.25, profile: 'beveled'},
  });
  const lBev1Mesh = lBev1.children.find((c: Any) => c.name === 'LTrayBev1_tray');
  auditWatertight(lBev1.children.find((c: Any) => c.name === 'LTrayBev1_slab').geometry, 'L-room beveled 1-tier slab');
  auditWatertight(lBev1Mesh.geometry, 'L-room beveled 1-tier housing');
  auditWatertight(lBev1.children.find((c: Any) => c.name === 'LTrayBev1_tray_led').geometry, 'L-room beveled 1-tier LED');
  auditBevelSlopes(lBev1Mesh.geometry, lPolyCW, 12, 'L-room beveled 1-tier (all 6 edges)');

  const lBev2 = Arch.createCeilingGroup({
    name: 'LTrayBev2',
    polygon: lPolyCW,
    thickness: 0.18,
    ceilingY: 2.9,
    tray: {inset: 0.5, recessDepth: 0.32, profile: 'beveled', tiers: 2, tierInset: 0.3},
  });
  const lBev2Mesh = lBev2.children.find((c: Any) => c.name === 'LTrayBev2_tray');
  auditWatertight(lBev2Mesh.geometry, 'L-room beveled 2-tier housing');
  auditBevelSlopes(lBev2Mesh.geometry, lPolyCW, 24, 'L-room beveled 2-tier');

  // Non-overlapping cove in perimeter soffit alongside tray ceiling
  const combo = Arch.createCeilingGroup({
    name: 'TrayPlusCove',
    width: 10,
    depth: 8,
    ceilingY: 2.8,
    tray: {inset: 1.5, recessDepth: 0.24},
    coves: [{x: 4.25, z: 0, width: 0.3, depth: 3.0, recessDepth: 0.12, style: 'slot'}],
  });
  auditWatertight(combo.children.find((c: Any) => c.name === 'TrayPlusCove_slab').geometry, 'tray + non-overlapping soffit cove slab');
  auditWatertight(combo.children.find((c: Any) => c.name === 'TrayPlusCove_tray').geometry, 'tray + cove tray housing');
  auditWatertight(combo.children.find((c: Any) => c.name === 'TrayPlusCove_cove0').geometry, 'tray + cove cove housing');
}

// ---------------------------------------------------------------------------
// 4. LED / Lighting Options, shelfLift: 0, GLB Extras & Materials
// ---------------------------------------------------------------------------
console.log('\n--- 4. LED / Lighting Options, GLB Extras & Materials ---');
{
  // lighting: false omits userData.xr.lighting in JS and GLB
  const noLight = Arch.createCeilingGroup({
    name: 'TrayNoLight',
    width: 6,
    depth: 5,
    ceilingY: 2.8,
    tray: {recess: 0.22, lighting: false, shelfLift: 0},
  });
  const nlTray = noLight.children.find((c: Any) => c.name === 'TrayNoLight_tray');
  const nlLed = noLight.children.find((c: Any) => c.name === 'TrayNoLight_tray_led');
  const nlTA = auditWatertight(nlTray.geometry, 'shelfLift=0 tray');
  const nlScene = new Scene();
  nlScene.add(noLight);
  const nlGltf = parseGLB(sceneToGLB(nlScene)).gltf;
  const nlLedNode = nlGltf.nodes.find((n: Any) => n.name === 'TrayNoLight_tray_led');
  assert(
    nlLed != null &&
      nlLed.userData?.xr?.lighting === undefined &&
      nlLedNode?.extras?.xr?.lighting === undefined &&
      Math.abs(nlTA.min[1]) < 1e-5 &&
      Math.abs(nlTA.max[1] - 0.22) < 1e-5,
    'lighting: false omits xr.lighting in JS & GLB, recess alias & shelfLift: 0 reach y=0 cleanly',
  );

  // Custom lighting override preserved in JS & GLB
  const custLight = Arch.createCeilingGroup({
    name: 'TrayCustLight',
    width: 6,
    depth: 5,
    ceilingY: 2.8,
    tray: {lighting: {emissivePeak: 4.0, duskThreshold: 8}},
  });
  const clLed = custLight.children.find((c: Any) => c.name === 'TrayCustLight_tray_led');
  const clScene = new Scene();
  clScene.add(custLight);
  const clGltf = parseGLB(sceneToGLB(clScene)).gltf;
  const clLedNode = clGltf.nodes.find((n: Any) => n.name === 'TrayCustLight_tray_led');
  assert(
    clLed.userData.xr.lighting.emissivePeak === 4.0 &&
      clLedNode?.extras?.xr?.lighting?.emissivePeak === 4.0 &&
      clLedNode?.extras?.xr?.lighting?.duskThreshold === 8,
    'custom lighting overrides survive JS and GLB export on <name>_tray_led',
  );

  // Materials: omitted, scalar, array, { ceiling, cove, emissive }
  const mOmit = Arch.createCeilingGroup({name: 'MatOmit', width: 5, depth: 4, tray: true});
  const mScalar = Arch.createCeilingGroup({name: 'MatScalar', width: 5, depth: 4, tray: true}, 0xdcd7ce);
  const mTop = new MeshStandardMaterial({color: 0xaaaaaa});
  const mSof = new MeshStandardMaterial({color: 0xf0ede6});
  const mEdg = new MeshStandardMaterial({color: 0xdddddd});
  const mCov = new MeshStandardMaterial({color: 0xe6e1d8});
  const mLed = new MeshStandardMaterial({color: 0xffe8b0, emissive: 0xffd080, emissiveIntensity: 3.0});
  const mArr = Arch.createCeilingGroup({name: 'MatArr', width: 5, depth: 4, tray: true}, [mTop, mSof, mEdg, mCov, mLed]);
  const mObj = Arch.createCeilingGroup(
    {name: 'MatObj', width: 5, depth: 4, tray: true},
    {ceiling: 0xf4f3ef, cove: 0xe2ddd4, emissive: 0xffdfaa},
  );
  const getM = (grp: Any, suffix: string) => grp.children.find((c: Any) => c.name.endsWith(suffix)).material;
  assert(
    getM(mOmit, '_tray_led').emissiveIntensity > 1 &&
      getM(mScalar, '_tray').color.getHex() === 0xdcd7ce &&
      getM(mScalar, '_tray_led').emissiveIntensity > 1 &&
      getM(mArr, '_tray') === mCov &&
      getM(mArr, '_tray_led') === mLed &&
      getM(mObj, '_slab')[1].color.getHex() === 0xf4f3ef &&
      getM(mObj, '_tray').color.getHex() === 0xe2ddd4 &&
      getM(mObj, '_tray_led').emissive.getHex() === 0xffdfaa &&
      getM(mObj, '_tray_led').emissiveIntensity > 1,
    'materials honored across omitted, scalar, array, and { ceiling, cove, emissive } specs',
  );
}

// ---------------------------------------------------------------------------
// 5. Validation Errors & TL210/TL211 Diagnostics via auditSceneForLowering
// ---------------------------------------------------------------------------
console.log('\n--- 5. Error Validation & TL210/TL211 Diagnostics ---');
{
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {recessDepth: 0}}),
    'throws on recessDepth === 0',
    /recessDepth/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {recessDepth: -0.2}}),
    'throws on negative recessDepth',
    /recessDepth/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, ceilingY: 2.8, plenumTopY: 3.0, tray: {recessDepth: 0.25}}),
    'throws when tray breaches plenumTopY',
    /plenumTopY/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, maxRecessDepth: 0.18, tray: {recessDepth: 0.25}}),
    'throws when tray exceeds maxRecessDepth',
    /maxRecessDepth/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 2.0, depth: 2.0, tray: {inset: 1.05}}),
    'throws when inset is too large for rectangular room',
    /inset/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        polygon: [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]],
        tray: {inset: 1.05},
      }),
    'throws when inset collapses narrow L-arm',
    /inset/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 4.0, depth: 4.0, tray: {inset: 0.6, tiers: 2, tierInset: 1.5}}),
    'throws when tierInset collapses tier 2 (rectangular)',
    /tierInset/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        polygon: [[0, 0], [8, 0], [8, 4], [4, 4], [4, 8], [0, 8]],
        tray: {inset: 0.5, tiers: 2, tierInset: 1.6},
      }),
    'throws when tierInset collapses tier 2 (L-room)',
    /tierInset/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {shelfLift: -0.01}}),
    'throws on negative shelfLift',
    /shelfLift/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {recessDepth: 0.02}}),
    'throws on ultra-shallow tray with LED shelf',
    /too shallow/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {tiers: 3 as Any}}),
    'throws on unsupported tiers value (3)',
    /tiers/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 6,
        depth: 6,
        tray: {inset: 0.5},
        coves: [{x: 0, z: 0, width: 1.0, depth: 1.0, recessDepth: 0.12}],
      }),
    'throws when cove overlaps tray cutout',
    /overlaps/i,
  );

  // TL210 (unknown key) & TL211 (bogus profile enum) surface via auditSceneForLowering AND sceneToGLB
  const badClg = Arch.createCeilingGroup({
    name: 'BadTrayDiag',
    width: 6,
    depth: 5,
    tray: {profile: 'arched' as Any, bogusTrayKey: 99} as Any,
  });
  const diagScene = new Scene();
  diagScene.add(badClg);
  const auditDiags = auditSceneForLowering(diagScene);
  sceneToGLB(diagScene);
  const convDiags = getLastConversionDiagnostics();
  assert(
    auditDiags.some((d) => d.code === 'TL210' && d.symbol === 'CeilingTray.bogusTrayKey') &&
      auditDiags.some((d) => d.code === 'TL211' && d.symbol === 'CeilingTray.profile') &&
      convDiags.some((d) => d.code === 'TL210' && d.symbol === 'CeilingTray.bogusTrayKey') &&
      convDiags.some((d) => d.code === 'TL211' && d.symbol === 'CeilingTray.profile'),
    'CeilingTray TL210/TL211 diagnostics merge onto root.__tlKitDiags and surface via auditSceneForLowering',
    `audit=${JSON.stringify(auditDiags.map((d) => `${d.code}:${d.symbol}`))}`,
  );
}

// ---------------------------------------------------------------------------
// 6. Audit Regressions (P1.1–P1.5, P2.1, P2.3, PR #388 glass physical)
// ---------------------------------------------------------------------------
console.log('\n--- 6. Audit Regressions (P1.1–P1.5, P2.1, P2.3) ---');
{
  // [P1.1] tiers: 2 + beveled clamps jointly across both tiers (oversized bevelWidth & omitted bevelWidth on tight room)
  const bev2Over = Arch.createCeilingGroup({
    name: 'Bev2Over',
    width: 6,
    depth: 6,
    tray: {inset: 0.55, recessDepth: 0.36, profile: 'beveled', tiers: 2, tierInset: 0.35, bevelWidth: 4.0},
  });
  const bev2OverMesh = bev2Over.children.find((c: Any) => c.name === 'Bev2Over_tray');
  auditWatertight(bev2OverMesh.geometry, '[P1.1] tiers:2 beveled oversized bevelWidth:4.0');
  auditBevelSlopes(bev2OverMesh.geometry, rectPolyXZ(6, 6), 16, '[P1.1] tiers:2 beveled oversized bevelWidth');
  const overBw = bev2Over.userData.ceiling.tray.bevelWidth;
  // Expected top cap half-width = 3 - 0.55 - overBw - 0.35 - overBw = 2.1 - 2*overBw
  const overPos = bev2OverMesh.geometry.getAttribute('position').array as Float32Array;
  let overTopMaxX = 0;
  for (let i = 0; i < overPos.length; i += 3) {
    if (overPos[i + 1] > 0.35) overTopMaxX = Math.max(overTopMaxX, Math.abs(overPos[i]));
  }
  assert(
    overBw > 0.9 && overBw < 1.06 && Math.abs(overTopMaxX - (3 - 0.55 - 0.35 - 2 * overBw)) < 1e-3,
    '[P1.1] tiers:2 beveled clamps oversized bevelWidth:4.0 jointly with matching tier bevels & accurate trayMeta.bevelWidth',
    `overBw=${overBw} overTopMaxX=${overTopMaxX.toFixed(4)} exp=${(3 - 0.55 - 0.35 - 2 * overBw).toFixed(4)}`,
  );

  const bev2Tight = Arch.createCeilingGroup({
    name: 'Bev2Tight',
    width: 2.4,
    depth: 2.4,
    tray: {inset: 0.55, recessDepth: 1.0, profile: 'beveled', tiers: 2, tierInset: 0.35},
  });
  const bev2TightMesh = bev2Tight.children.find((c: Any) => c.name === 'Bev2Tight_tray');
  auditWatertight(bev2TightMesh.geometry, '[P1.1] 2.4x2.4 recessDepth=1.0 tiers:2 beveled omitted bevelWidth');
  auditBevelSlopes(bev2TightMesh.geometry, rectPolyXZ(2.4, 2.4), 16, '[P1.1] 2.4x2.4 tiers:2 beveled');
  const tightBw = bev2Tight.userData.ceiling.tray.bevelWidth;
  assert(
    tightBw > 0.05 && tightBw < 0.16,
    '[P1.1] 2.4x2.4 recessDepth=1.0 tiers:2 beveled clamps default bevelWidth cleanly instead of crashing tier 2',
    `tightBw=${tightBw}`,
  );

  // [P1.2] polyBevelShell interior slope UV orientation (U = horizontal perimeter, V = perpendicular slant hypot(bw, dy))
  const uvClg = Arch.createCeilingGroup({
    name: 'BevelUVCheck',
    width: 6,
    depth: 4,
    tray: {inset: 0.5, recessDepth: 0.3, profile: 'beveled', bevelWidth: 0.4, ledStrip: false},
  });
  const uvGeom = uvClg.children.find((c: Any) => c.name === 'BevelUVCheck_tray').geometry;
  const uvPos = uvGeom.getAttribute('position').array as Float32Array;
  const uvNrm = uvGeom.getAttribute('normal').array as Float32Array;
  const uvArr = uvGeom.getAttribute('uv').array as Float32Array;
  const uvIdx = uvGeom.index.array as Uint16Array | Uint32Array;
  const expSlant = Math.hypot(0.4, 0.3 - 0.0125 - 2e-4 - 0.006);
  let horizEdgesChecked = 0;
  let slantEdgesChecked = 0;
  let uvMismatch = 0;
  for (let t = 0; t < uvIdx.length; t += 3) {
    const tri = [uvIdx[t], uvIdx[t + 1], uvIdx[t + 2]];
    const ny = (uvNrm[tri[0] * 3 + 1] + uvNrm[tri[1] * 3 + 1] + uvNrm[tri[2] * 3 + 1]) / 3;
    if (!(ny < -0.05 && ny > -0.95)) continue;
    for (let e = 0; e < 3; e++) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const dy = Math.abs(uvPos[b * 3 + 1] - uvPos[a * 3 + 1]);
      const dHoriz = Math.hypot(uvPos[b * 3] - uvPos[a * 3], uvPos[b * 3 + 2] - uvPos[a * 3 + 2]);
      const du = Math.abs(uvArr[b * 2] - uvArr[a * 2]);
      const dv = Math.abs(uvArr[b * 2 + 1] - uvArr[a * 2 + 1]);
      if (dy < 1e-4 && dHoriz > 0.5) {
        horizEdgesChecked++;
        if (du < 0.5 || dv > 1e-4) uvMismatch++;
      } else if (dy > 0.1 && du < 1e-4) {
        slantEdgesChecked++;
        if (Math.abs(dv - expSlant) > 2e-3) uvMismatch++;
      }
    }
  }
  assert(
    horizEdgesChecked >= 8 && slantEdgesChecked >= 4 && uvMismatch === 0,
    '[P1.2] polyBevelShell interior slope maps horizontal perimeter to U and perpendicular slant hypot(bw, dy) to V',
    `horiz=${horizEdgesChecked} slant=${slantEdgesChecked} mismatch=${uvMismatch} expSlant=${expSlant.toFixed(4)}`,
  );

  // [P1.3] RoofGeometry hip triangular slope apex UV is centered (0.5, 1)
  const hipRoof = new Arch.RoofGeometry({style: 'hip', width: 6, depth: 6});
  auditWatertight(hipRoof, '[P1.3] RoofGeometry hip 6x6');
  const rPos = hipRoof.getAttribute('position').array as Float32Array;
  const rUv = hipRoof.getAttribute('uv').array as Float32Array;
  let rMaxY = -Infinity;
  for (let i = 1; i < rPos.length; i += 3) if (rPos[i] > rMaxY) rMaxY = rPos[i];
  let apexCount = 0;
  let badApexUv = 0;
  for (let i = 0; i < rPos.length / 3; i++) {
    if (Math.abs(rPos[i * 3 + 1] - rMaxY) < 1e-4) {
      apexCount++;
      if (Math.abs(rUv[i * 2] - 0.5) > 1e-5 || Math.abs(rUv[i * 2 + 1] - 1.0) > 1e-5) badApexUv++;
    }
  }
  assert(
    apexCount === 4 && badApexUv === 0,
    '[P1.3] RoofGeometry hip triangular slope apex UVs stay centered at (0.5, 1)',
    `apexCount=${apexCount} badApexUv=${badApexUv}`,
  );

  // [P1.4] Narrow beveled tray drops shelf cleanly (no phantom vertical skirt, trayMeta.shelfWidth===0) + clamped shelfWidth + ledStrip:false
  const narrowBev = Arch.createCeilingGroup({
    name: 'NarrowBev',
    width: 1.18,
    depth: 1.18,
    tray: {inset: 0.55, recessDepth: 0.25, profile: 'beveled', ledStrip: true},
  });
  const nbMesh = narrowBev.children.find((c: Any) => c.name === 'NarrowBev_tray');
  auditWatertight(nbMesh.geometry, '[P1.4] narrow beveled tray (1.18x1.18, inset=0.55)');
  const nbPos = nbMesh.geometry.getAttribute('position').array as Float32Array;
  const nbNrm = nbMesh.geometry.getAttribute('normal').array as Float32Array;
  const nbIdx = nbMesh.geometry.index.array as Uint16Array | Uint32Array;
  let phantomVertTris = 0;
  for (let t = 0; t < nbIdx.length; t += 3) {
    const i0 = nbIdx[t], i1 = nbIdx[t + 1], i2 = nbIdx[t + 2];
    const avgY = (nbPos[i0 * 3 + 1] + nbPos[i1 * 3 + 1] + nbPos[i2 * 3 + 1]) / 3;
    const ny = (nbNrm[i0 * 3 + 1] + nbNrm[i1 * 3 + 1] + nbNrm[i2 * 3 + 1]) / 3;
    if (avgY < 0.20 && Math.abs(ny) < 0.05) phantomVertTris++;
  }
  assert(
    narrowBev.children.find((c: Any) => c.name === 'NarrowBev_tray_led') === undefined &&
      phantomVertTris === 0 &&
      narrowBev.userData.ceiling.tray.shelfWidth === 0 &&
      narrowBev.userData.ceiling.tray.shelfLift === 0 &&
      narrowBev.userData.ceiling.tray.ledStrip === false,
    '[P1.4] narrow beveled tray drops shelf cleanly with zero phantom vertical skirt & shelfWidth/shelfLift===0',
    `phantomVertTris=${phantomVertTris} meta=${JSON.stringify(narrowBev.userData.ceiling.tray)}`,
  );

  const clampedSw = Arch.createCeilingGroup({
    name: 'ClampedSw',
    width: 2.2,
    depth: 2.2,
    tray: {inset: 0.55, shelfWidth: 2.0},
  });
  const noLedMeta = Arch.createCeilingGroup({
    name: 'NoLedMeta',
    width: 5,
    depth: 4,
    tray: {ledStrip: false},
  });
  const zeroSwLed = Arch.createCeilingGroup({
    name: 'ZeroSwLed',
    width: 5,
    depth: 4,
    tray: {shelfWidth: 0, ledStrip: true},
  });
  assert(
    clampedSw.userData.ceiling.tray.shelfWidth > 0.4 &&
      clampedSw.userData.ceiling.tray.shelfWidth < 0.6 &&
      noLedMeta.userData.ceiling.tray.shelfWidth === 0 &&
      noLedMeta.userData.ceiling.tray.shelfLift === 0 &&
      zeroSwLed.userData.ceiling.tray.shelfWidth === 0.02,
    '[P1.4] trayMeta.shelfWidth and shelfLift report actual built/clamped dimensions (0 when omitted)',
    `clamped=${clampedSw.userData.ceiling.tray.shelfWidth} noLed=${JSON.stringify(noLedMeta.userData.ceiling.tray)} zeroSw=${zeroSwLed.userData.ceiling.tray.shelfWidth}`,
  );

  // [P1.5] 20-degree acute room beveled tray has exact parallel offset & planar bevel quads (n1 · n2 > 0.999)
  const rad20 = (20 * Math.PI) / 180;
  const acutePoly: Array<[number, number]> = [
    [0, 0],
    [10, 0],
    [10 * Math.cos(rad20), 10 * Math.sin(rad20)],
  ];
  const acuteClg = Arch.createCeilingGroup({
    name: 'Acute20Tray',
    polygon: acutePoly,
    tray: {inset: 0.25, recessDepth: 0.25, profile: 'beveled', bevelWidth: 0.15, ledStrip: false},
  });
  const acuteMesh = acuteClg.children.find((c: Any) => c.name === 'Acute20Tray_tray');
  auditWatertight(acuteMesh.geometry, '[P1.5] 20-degree acute room beveled tray');
  auditBevelSlopes(acuteMesh.geometry, acutePoly, 6, '[P1.5] 20-degree acute room beveled slopes');
  const aNrm = acuteMesh.geometry.getAttribute('normal').array as Float32Array;
  const aIdx = acuteMesh.geometry.index.array as Uint16Array | Uint32Array;
  // Every pair of consecutive sloped interior/exterior triangles forming a bevel quad must be planar (dot > 0.999)
  const slopedFaceNrms: Array<[number, number, number]> = [];
  for (let t = 0; t < aIdx.length; t += 3) {
    const i0 = aIdx[t];
    const ny = aNrm[i0 * 3 + 1];
    if (Math.abs(ny) > 0.05 && Math.abs(ny) < 0.98) {
      slopedFaceNrms.push([aNrm[i0 * 3], ny, aNrm[i0 * 3 + 2]]);
    }
  }
  let nonPlanarQuads = 0;
  for (let k = 0; k + 1 < slopedFaceNrms.length; k += 2) {
    const a = slopedFaceNrms[k], b = slopedFaceNrms[k + 1];
    if (a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < 0.999) nonPlanarQuads++;
  }
  assert(
    slopedFaceNrms.length === 12 && nonPlanarQuads === 0,
    '[P1.5] 20-degree acute room beveled tray keeps exact parallel offsets & planar bevel quads (n1·n2 > 0.999)',
    `slopedTris=${slopedFaceNrms.length} nonPlanar=${nonPlanarQuads}`,
  );

  // [P2.1] Strict numeric validation rejects booleans, null, empty strings, malformed inset tuples & invalid tierInset on tiers: 1
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {recessDepth: true as Any}}),
    '[P2.1] throws on recessDepth: true',
    /recessDepth/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {recessDepth: null as Any}}),
    '[P2.1] throws on recessDepth: null',
    /recessDepth/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {shelfLift: null as Any}}),
    '[P2.1] throws on shelfLift: null',
    /shelfLift/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {inset: [0.5] as Any}}),
    '[P2.1] throws on 1-element inset tuple [0.5]',
    /\[insetX, insetZ\]/,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {inset: [0.5, undefined] as Any}}),
    '[P2.1] throws on inset: [0.5, undefined]',
    /\[insetX, insetZ\]/,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {inset: [0.5, 0.4, 0.3] as Any}}),
    '[P2.1] throws on 3-element inset tuple',
    /\[insetX, insetZ\]/,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, tray: {tiers: 1, tierInset: -5}}),
    '[P2.1] throws on negative tierInset even when tiers: 1',
    /tierInset/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, plenumTopY: null as Any, tray: true}),
    '[P2.1] throws on plenumTopY: null',
    /plenumTopY/i,
  );
  assertThrows(
    () => Arch.createCeilingGroup({width: 6, depth: 6, maxRecessDepth: true as Any, tray: true}),
    '[P2.1] throws on maxRecessDepth: true',
    /maxRecessDepth/i,
  );

  // [P2.3] archMaterials(geom, false) keeps default per-slot materials (and PR #388 physical clearcoat glass!)
  const doorGeo = new Arch.DoorGeometry({style: 'full-lite'});
  const defMats = Arch.materials(doorGeo);
  const falseMats = Arch.materials(doorGeo, false);
  assert(
    Array.isArray(falseMats) &&
      falseMats.length === defMats.length &&
      falseMats[0].color.getHex() === defMats[0].color.getHex() &&
      falseMats[1].transparent === true &&
      falseMats[1].clearcoat === 0.35 &&
      falseMats[1].clearcoatRoughness === 0.08 &&
      falseMats[2].color.getHex() === defMats[2].color.getHex() &&
      falseMats[0].color.getHex() !== falseMats[2].color.getHex(),
    '[P2.3] Arch.materials(geom, false) preserves default per-slot materials & PR #388 glass clearcoat',
  );
}

console.log(`\n🏆 arch_kit_tray_ceiling_test Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) {
  process.exit(1);
}
