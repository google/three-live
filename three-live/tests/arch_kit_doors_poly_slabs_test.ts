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
  checkPocketCavity,
  installArchitectureKit,
  MAX_ARCH_OPENINGS,
  resolveDoorOrientation,
} from '../src/kit-architecture';
import {getSharedRegistry} from '../src/plugin';
import {
  MeshStandardMaterial,
  Scene,
  THREE,
} from '../src/three-author';
import {getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';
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

function groupBounds(geom: Any, matIdx: number): {min: [number, number, number]; max: [number, number, number]; tris: number} {
  const pos = geom.getAttribute('position').array as Float32Array;
  const idx = geom.index.array as Uint16Array | Uint32Array;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let tris = 0;
  for (const gr of (geom.groups || [])) {
    if (gr.materialIndex !== matIdx) continue;
    tris += gr.count / 3;
    for (let t = gr.start; t < gr.start + gr.count; t++) {
      const vi = idx[t] * 3;
      for (let k = 0; k < 3; k++) {
        if (pos[vi + k] < min[k]) min[k] = pos[vi + k];
        if (pos[vi + k] > max[k]) max[k] = pos[vi + k];
      }
    }
  }
  return {min, max, tris};
}

const reg = getSharedRegistry();
architectureKitPlugin.onRegister();
installArchitectureKit(THREE, reg);
const Arch: Any = (THREE as Any).Architecture;

console.log('\n=== PR 3: Architecture Kit A1 (Full-Lite, Sliders, Orientation) & A4 (Poly Slabs, Coves) ===');

// ---------------------------------------------------------------------------
// 1. A1: Full-Lite Glazed Doors
// ---------------------------------------------------------------------------
console.log('\n--- 1. Full-Lite Glazed Doors ---');
{
  const ops = ['swing', 'pocket', 'slider', 'bypass', 'barn', 'bifold', 'sectional'] as const;
  for (const operation of ops) {
    const g = new Arch.DoorGeometry({
      style: 'full-lite',
      operation,
      ...(operation === 'slider' ? {leaves: 3} : {}),
      ...(operation === 'sectional' ? {part: 'leaves'} : {}),
    });
    auditWatertight(g, `DoorGeometry full-lite (${operation})`);
    const gb = groupBounds(g, 1);
    assert(
      gb.tris > 0 && g.parameters.style === 'full-lite' && !(g.__tlKitDiags?.length > 0),
      `DoorGeometry full-lite (${operation}) emits group-1 glazing with zero kit diagnostics`,
      `glassTris=${gb.tris} diags=${JSON.stringify(g.__tlKitDiags)}`,
    );
  }

  // Custom stileWidth / railWidth / bottomRailHeight verification
  const custom = new Arch.DoorGeometry({
    style: 'full-lite',
    operation: 'swing',
    width: 1.0,
    height: 2.2,
    stileWidth: 0.11,
    railWidth: 0.12,
    bottomRailHeight: 0.22,
    part: 'leaves',
    leafIndex: 0,
  });
  auditWatertight(custom, 'DoorGeometry full-lite custom stiles/rails');
  const gb = groupBounds(custom, 1);
  // Leaf clear width = 1.0 - 2*0.003 = 0.994; liteW = 0.994 - 2*0.11 = 0.774 (glass inset 1mm = 0.773)
  // Leaf clear height = 2.2 - 0.003 - 0.004 = 2.193, yLeaf0 = 0.004
  // liteY0 = 0.004 + 0.22 = 0.224; liteH = 2.193 - 0.12 - 0.22 = 1.853
  const glassW = gb.max[0] - gb.min[0];
  const glassH = gb.max[1] - gb.min[1];
  assert(
    Math.abs(glassW - 0.773) < 0.003 &&
      Math.abs(glassH - 1.852) < 0.003 &&
      Math.abs(gb.min[1] - 0.2245) < 0.003 &&
      custom.parameters.stileWidth === 0.11 &&
      custom.parameters.railWidth === 0.12 &&
      custom.parameters.bottomRailHeight === 0.22,
    'full-lite custom stileWidth/railWidth/bottomRailHeight size the glazing pane accurately',
    `glassW=${glassW.toFixed(4)} glassH=${glassH.toFixed(4)} minY=${gb.min[1].toFixed(4)}`,
  );

  // glazing: false omits slot 1 glass completely
  const noGlass = new Arch.DoorGeometry({
    style: 'full-lite',
    operation: 'pocket',
    glazing: false,
  });
  auditWatertight(noGlass, 'DoorGeometry full-lite glazing=false');
  assert(
    groupBounds(noGlass, 1).tris === 0,
    'full-lite with glazing:false omits group-1 glass geometry',
  );

  // splitFrame: true routes exterior +Z to group 0, interior to group 3, glazing to group 1
  const flPlain = new Arch.DoorGeometry({style: 'full-lite', operation: 'swing', width: 0.9});
  const flSplit = new Arch.DoorGeometry({style: 'full-lite', operation: 'swing', width: 0.9, splitFrame: true});
  auditWatertight(flSplit, 'DoorGeometry full-lite splitFrame:true');
  const matsSplit = (flSplit.groups || []).map((gr: Any) => gr.materialIndex);
  assert(
    matsSplit.includes(0) &&
      matsSplit.includes(1) &&
      matsSplit.includes(3) &&
      flSplit.index.count === flPlain.index.count,
    'full-lite splitFrame:true routes exterior(0), glass(1), interior(3) with identical tri count',
  );

  // [P0-1] createDoorGroup full-lite preserves transparent glass slot 1 for ALL material input forms
  const wood = new MeshStandardMaterial({color: 0x8b6b4a});
  const darkExt = new MeshStandardMaterial({color: 0x222222});
  const whiteInt = new MeshStandardMaterial({color: 0xf4f4f2});
  const singleMapRig = Arch.createDoorGroup({style: 'full-lite', name: 'FLSingle'}, {frame: wood});
  const singleLeafMesh = singleMapRig.children.find((c: Any) => c.name === 'FLSingle_leaf0')?.children?.[0];
  const cladRig = Arch.createDoorGroup(
    {style: 'full-lite', operation: 'slider', leaves: 2, name: 'FLClad'},
    {extFrame: darkExt, intFrame: whiteInt},
  );
  const cladLeafMesh = cladRig.children.find((c: Any) => c.name === 'FLClad_leaf0')?.children?.[0];
  assert(
    Array.isArray(singleLeafMesh?.material) &&
      singleLeafMesh.material[1]?.transparent === true &&
      Array.isArray(cladLeafMesh?.material) &&
      cladLeafMesh.material.length === 4 &&
      cladLeafMesh.material[0] === darkExt &&
      cladLeafMesh.material[3] === whiteInt &&
      cladLeafMesh.material[1]?.transparent === true,
    'createDoorGroup full-lite preserves transparent glass slot 1 for {frame} and {extFrame, intFrame}',
  );

  for (const [label, matArg] of [
    ['scalar MeshStandardMaterial', wood],
    ['hex 0x8b6b4a', 0x8b6b4a],
    ['CSS #8b6b4a', '#8b6b4a'],
    ['[wood]', [wood]],
    ['[wood, null]', [wood, null]],
    ['omitted materials', undefined],
  ] as Array<[string, unknown]>) {
    const rig = Arch.createDoorGroup({style: 'full-lite', name: 'FLMat'}, matArg);
    const leafMesh = rig.children.find((c: Any) => c.name === 'FLMat_leaf0')?.children?.[0];
    assert(
      Array.isArray(leafMesh?.material) &&
        leafMesh.material.length >= 2 &&
        leafMesh.material[1]?.transparent === true &&
        leafMesh.material[0] !== leafMesh.material[1],
      `[P0-1] createDoorGroup full-lite preserves transparent slot-1 glass with ${label}`,
      `matLen=${Array.isArray(leafMesh?.material) ? leafMesh.material.length : 'scalar'} slot1Trans=${leafMesh?.material?.[1]?.transparent}`,
    );
  }

  // [P1-1] push-bar brackets anchor on stiles (not glass) & ultra-thin stileWidth clamps hardware
  const pushBarDoor = new Arch.DoorGeometry({
    style: 'full-lite',
    operation: 'swing',
    handle: 'push-bar',
    width: 1.0,
    stileWidth: 0.09,
    part: 'leaves',
    leafIndex: 0,
  });
  auditWatertight(pushBarDoor, '[P1-1] full-lite push-bar');
  const pbGlass = groupBounds(pushBarDoor, 1);
  const pbHw = groupBounds(pushBarDoor, 2);
  // Check bracket bases near the leaf surface (|z| < leafHalfT + 0.025) sit strictly on the stiles, outside glass X span
  const pbPos = pushBarDoor.getAttribute('position').array as Float32Array;
  const pbIdx = pushBarDoor.index.array as Uint16Array | Uint32Array;
  let pbBracketOverGlass = 0;
  let pbBracketOnStile = 0;
  for (const gr of pushBarDoor.groups || []) {
    if (gr.materialIndex !== 2) continue;
    for (let t = gr.start; t < gr.start + gr.count; t++) {
      const vi = pbIdx[t] * 3;
      const vx = pbPos[vi];
      const vz = Math.abs(pbPos[vi + 2]);
      if (vz < 0.045) {
        if (vx > pbGlass.min[0] + 0.002 && vx < pbGlass.max[0] - 0.002) pbBracketOverGlass++;
        else pbBracketOnStile++;
      }
    }
  }
  assert(
    pbHw.tris > 0 &&
      pbHw.min[0] < pbGlass.min[0] &&
      pbHw.max[0] > pbGlass.max[0] &&
      pbBracketOnStile > 0 &&
      pbBracketOverGlass === 0,
    '[P1-1] full-lite push-bar brackets mount strictly on stiles (never floating on glass)',
    `onStile=${pbBracketOnStile} overGlass=${pbBracketOverGlass} hwX=[${pbHw.min[0].toFixed(3)},${pbHw.max[0].toFixed(3)}] glassX=[${pbGlass.min[0].toFixed(3)},${pbGlass.max[0].toFixed(3)}]`,
  );

  for (const handle of ['lever', 'knob', 'pull', 'recessed-pull', 'edge-pull'] as const) {
    const thin = new Arch.DoorGeometry({
      style: 'full-lite',
      operation: handle === 'recessed-pull' || handle === 'edge-pull' ? 'pocket' : 'swing',
      handle,
      stileWidth: 0.03,
      part: 'leaves',
      leafIndex: 0,
    });
    auditWatertight(thin, `[P1-1] full-lite thin stileWidth=0.03 (${handle})`);
    const thGlass = groupBounds(thin, 1);
    const thHw = groupBounds(thin, 2);
    // Check the mounting base/escutcheon touching the door face (|z| < 0.032) sits strictly on the stile
    // (a lever grip naturally projects horizontally inward in front of the glass, while its rosette stays on the stile).
    const thPos = thin.getAttribute('position').array as Float32Array;
    const thIdx = thin.index.array as Uint16Array | Uint32Array;
    let baseMinX = Infinity;
    let baseMaxX = -Infinity;
    for (const gr of thin.groups || []) {
      if (gr.materialIndex !== 2) continue;
      for (let t = gr.start; t < gr.start + gr.count; t++) {
        const vi = thIdx[t] * 3;
        if (Math.abs(thPos[vi + 2]) < 0.032) {
          if (thPos[vi] < baseMinX) baseMinX = thPos[vi];
          if (thPos[vi] > baseMaxX) baseMaxX = thPos[vi];
        }
      }
    }
    const onRightStile = baseMinX >= thGlass.max[0] - 0.003 && baseMaxX > thGlass.max[0];
    const onLeftStile = baseMaxX <= thGlass.min[0] + 0.003 && baseMinX < thGlass.min[0];
    assert(
      thHw.tris > 0 && (onRightStile || onLeftStile),
      `[P1-1] full-lite stileWidth=0.03 keeps ${handle} anchored on latch stile`,
      `baseX=[${baseMinX.toFixed(3)},${baseMaxX.toFixed(3)}] hwX=[${thHw.min[0].toFixed(3)},${thHw.max[0].toFixed(3)}] glassX=[${thGlass.min[0].toFixed(3)},${thGlass.max[0].toFixed(3)}]`,
    );
  }

  // [P2-2] sectional + full-lite respects stileWidth / railWidth / bottomRailHeight
  const secDef = new Arch.DoorGeometry({style: 'full-lite', operation: 'sectional', part: 'leaves'});
  const secWide = new Arch.DoorGeometry({
    style: 'full-lite',
    operation: 'sectional',
    part: 'leaves',
    stileWidth: 0.16,
    railWidth: 0.14,
    bottomRailHeight: 0.24,
  });
  auditWatertight(secWide, '[P2-2] sectional full-lite custom stiles/rails');
  const secDefG = groupBounds(secDef, 1);
  const secWideG = groupBounds(secWide, 1);
  assert(
    secWideG.tris > 0 &&
      secWideG.max[0] - secWideG.min[0] < secDefG.max[0] - secDefG.min[0] - 0.1 &&
      secWideG.min[1] > secDefG.min[1] + 0.05,
    '[P2-2] sectional full-lite respects custom stileWidth/railWidth/bottomRailHeight',
    `defW=${(secDefG.max[0] - secDefG.min[0]).toFixed(3)} wideW=${(secWideG.max[0] - secWideG.min[0]).toFixed(3)} defMinY=${secDefG.min[1].toFixed(3)} wideMinY=${secWideG.min[1].toFixed(3)}`,
  );
}

// ---------------------------------------------------------------------------
// 2. A1: 2-/3-/4-Panel Sliders (OX, XO, OXO, OXXO)
// ---------------------------------------------------------------------------
console.log('\n--- 2. Multi-Panel Door Sliders (OX, XO, OXO, OXXO) ---');
{
  // Default pattern mapping from leaves: 2 -> OX, 3 -> OXO, 4 -> OXXO
  const s2 = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', leaves: 2});
  const s3 = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', leaves: 3});
  const s3Right = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', leaves: 3, slideSide: 'right'});
  const s4 = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', leaves: 4});
  assert(
    s2.parameters.trackPattern === 'OX' &&
      s2.parameters.leaves === 2 &&
      s2.userData.leaves.length === 2 &&
      s2.userData.leaves[0].motion === 'fixed' &&
      s2.userData.leaves[1].motion === 'slide' &&
      s2.userData.leaves[1].axis[0] === -1,
    'slider leaves:2 defaults to OX (panel 0 fixed, panel 1 slides -X)',
  );
  assert(
    s3.parameters.trackPattern === 'OXO' &&
      s3.parameters.leaves === 3 &&
      s3.userData.leaves.length === 3 &&
      s3.userData.leaves[0].motion === 'fixed' &&
      s3.userData.leaves[1].motion === 'slide' &&
      s3.userData.leaves[1].axis[0] === -1 &&
      s3.userData.leaves[2].motion === 'fixed' &&
      s3Right.userData.leaves[1].axis[0] === 1,
    'slider leaves:3 defaults to OXO (center X slides -X, or +X with slideSide:right)',
  );
  assert(
    s4.parameters.trackPattern === 'OXXO' &&
      s4.parameters.leaves === 4 &&
      s4.userData.leaves.length === 4 &&
      s4.userData.leaves[0].motion === 'fixed' &&
      s4.userData.leaves[1].motion === 'slide' &&
      s4.userData.leaves[1].axis[0] === -1 &&
      s4.userData.leaves[2].motion === 'slide' &&
      s4.userData.leaves[2].axis[0] === 1 &&
      s4.userData.leaves[3].motion === 'fixed',
    'slider leaves:4 defaults to OXXO (outer O fixed, inner XX bi-part)',
  );

  // Explicit trackPattern infers leaves count and non-colliding tracks
  for (const [pat, expLeaves, expOperable] of [
    ['OX', 2, 1],
    ['XO', 2, 1],
    ['OXO', 3, 1],
    ['OXXO', 4, 2],
  ] as const) {
    const closed = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', trackPattern: pat, openFraction: 0});
    const open = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', trackPattern: pat, openFraction: 0.75});
    auditWatertight(open, `slider ${pat} openFraction=0.75`);
    const leaves = open.userData.leaves;
    const operable = leaves.filter((lf: Any) => lf.motion === 'slide');
    const fixed = leaves.filter((lf: Any) => lf.motion === 'fixed');
    // Verify non-colliding Z planes between fixed O and operable X panels
    const zSepOk = operable.every((x: Any) =>
      fixed.every((o: Any) => Math.abs(x.pivot[2] - o.pivot[2]) > 0.02),
    );
    const offsetOk = operable.every(
      (x: Any) => Math.abs(x.offset - x.travel * 0.75) < 1e-4 && x.travel > 0.2,
    );
    assert(
      closed.parameters.leaves === expLeaves &&
        open.parameters.trackPattern === pat &&
        operable.length === expOperable &&
        zSepOk &&
        offsetOk,
      `slider ${pat}: infers ${expLeaves} leaves, ${expOperable} operable, non-colliding tracks & travel`,
    );
  }

  // createDoorGroup KHR_interactivity on OX, XO, OXO, OXXO (with linkedLeaves)
  const sliderScene = new Scene();
  const oxoRig = Arch.createDoorGroup({
    name: 'PatioOXO',
    style: 'full-lite',
    operation: 'slider',
    trackPattern: 'OXO',
    openFraction: 0.5,
  });
  const oxxoRig = Arch.createDoorGroup({
    name: 'PatioOXXO',
    style: 'full-lite',
    operation: 'slider',
    leaves: 4,
    linkedLeaves: true,
  });
  oxxoRig.position.x = 5;
  sliderScene.add(oxoRig, oxxoRig);
  const gltf = parseGLB(sceneToGLB(sliderScene)).gltf;
  const graphStr = JSON.stringify(gltf.extensions?.KHR_interactivity ?? {});
  const oxoLeadIdx = gltf.nodes.findIndex((n: Any) => n.name === 'PatioOXO_leaf1');
  const oxoFix0Idx = gltf.nodes.findIndex((n: Any) => n.name === 'PatioOXO_leaf0');
  const oxxoL1Idx = gltf.nodes.findIndex((n: Any) => n.name === 'PatioOXXO_leaf1');
  const oxxoL2Idx = gltf.nodes.findIndex((n: Any) => n.name === 'PatioOXXO_leaf2');
  const oxoActs = oxoRig.children.find((c: Any) => c.name === 'PatioOXO_leaf1')?.userData?.interactivity?.onSelect ?? [];
  const oxxoActs = oxxoRig.children.find((c: Any) => c.name === 'PatioOXXO_leaf1')?.userData?.interactivity?.onSelect ?? [];
  assert(
    gltf.extensionsUsed?.includes('KHR_interactivity') &&
      oxoLeadIdx >= 0 &&
      graphStr.includes(`/nodes/${oxoLeadIdx}/translation`) &&
      !graphStr.includes(`/nodes/${oxoFix0Idx}/translation`) &&
      oxoActs.length === 1 &&
      oxoActs[0].from != null &&
      oxxoActs.length === 2 &&
      graphStr.includes(`/nodes/${oxxoL1Idx}/translation`) &&
      graphStr.includes(`/nodes/${oxxoL2Idx}/translation`),
    'createDoorGroup emits KHR_interactivity translation graphs on all X panels (OXO + linked OXXO)',
  );

  // [P0-2] 3D AABB non-overlap across ALL pairs of slider leaves (including hardware!) at openFraction=0 and 1
  const worldBoundsOf = (geom: Any) => {
    const pos = geom.getAttribute('position').array as Float32Array;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) {
      if (pos[i] < min[0]) min[0] = pos[i];
      if (pos[i] > max[0]) max[0] = pos[i];
      if (pos[i + 1] < min[1]) min[1] = pos[i + 1];
      if (pos[i + 1] > max[1]) max[1] = pos[i + 1];
      if (pos[i + 2] < min[2]) min[2] = pos[i + 2];
      if (pos[i + 2] > max[2]) max[2] = pos[i + 2];
    }
    return {min, max};
  };
  const aabbOverlap = (
    a: {min: [number, number, number]; max: [number, number, number]},
    b: {min: [number, number, number]; max: [number, number, number]},
  ) =>
    Math.min(a.max[0], b.max[0]) - Math.max(a.min[0], b.min[0]) > 1e-4 &&
    Math.min(a.max[1], b.max[1]) - Math.max(a.min[1], b.min[1]) > 1e-4 &&
    Math.min(a.max[2], b.max[2]) - Math.max(a.min[2], b.min[2]) > 1e-4;

  for (const cfg of [
    {label: 'XOX', trackPattern: 'XOX', slideSide: 'left'},
    {label: 'OXO (left)', trackPattern: 'OXO', slideSide: 'left'},
    {label: 'OXO (right)', trackPattern: 'OXO', slideSide: 'right'},
    {label: 'OXXO', trackPattern: 'OXXO', slideSide: 'left'},
    {label: 'OXX', trackPattern: 'OXX', slideSide: 'left'},
    {label: 'XXO', trackPattern: 'XXO', slideSide: 'left'},
    {label: 'OX', trackPattern: 'OX', slideSide: 'left'},
    {label: 'XO', trackPattern: 'XO', slideSide: 'left'},
  ]) {
    for (const openFraction of [0, 1]) {
      const full = new Arch.DoorGeometry({
        operation: 'slider',
        style: 'full-lite',
        trackPattern: cfg.trackPattern,
        slideSide: cfg.slideSide,
        openFraction,
      });
      const nLeaves = full.userData.leaves.length;
      const boxes: Array<{min: [number, number, number]; max: [number, number, number]}> = [];
      for (let li = 0; li < nLeaves; li++) {
        const lg = new Arch.DoorGeometry({
          operation: 'slider',
          style: 'full-lite',
          trackPattern: cfg.trackPattern,
          slideSide: cfg.slideSide,
          openFraction,
          part: 'leaves',
          leafIndex: li,
        });
        boxes.push(worldBoundsOf(lg));
      }
      let collisions = 0;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          if (aabbOverlap(boxes[i], boxes[j])) collisions++;
        }
      }
      assert(
        collisions === 0,
        `[P0-2] slider ${cfg.label} at openFraction=${openFraction} has 0 leaf+hardware 3D AABB overlaps`,
        `collisions=${collisions} boxes=${JSON.stringify(boxes)}`,
      );
    }
  }

  // [P0-2] Verify XOX uses 3 distinct tracks ([1, 0, 2]) so both X panels never share a track
  const xoxFull = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', trackPattern: 'XOX'});
  const xoxZ = xoxFull.userData.leaves.map((lf: Any) => lf.pivot[2]);
  assert(
    Math.abs(xoxZ[0] - xoxZ[1]) > 0.02 &&
      Math.abs(xoxZ[2] - xoxZ[1]) > 0.02 &&
      Math.abs(xoxZ[0] - xoxZ[2]) > 0.02,
    '[P0-2] XOX assigns 3 distinct Z tracks ([1, 0, 2]) so left/right X panels never collide',
    `zPivots=${JSON.stringify(xoxZ)}`,
  );

  // [P0-2] Verify OXXO places pulls on the center meeting stiles (leaf1 right stile, leaf2 left stile)
  const oxxoL1 = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', trackPattern: 'OXXO', part: 'leaves', leafIndex: 1});
  const oxxoL2 = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', trackPattern: 'OXXO', part: 'leaves', leafIndex: 2});
  const oxxoL1Box = worldBoundsOf(oxxoL1);
  const oxxoL2Box = worldBoundsOf(oxxoL2);
  const oxxoL1Hw = groupBounds(oxxoL1, 2);
  const oxxoL2Hw = groupBounds(oxxoL2, 2);
  const l1MidX = (oxxoL1Box.min[0] + oxxoL1Box.max[0]) * 0.5;
  const l2MidX = (oxxoL2Box.min[0] + oxxoL2Box.max[0]) * 0.5;
  assert(
    oxxoL1Hw.tris > 0 &&
      oxxoL2Hw.tris > 0 &&
      (oxxoL1Hw.min[0] + oxxoL1Hw.max[0]) * 0.5 > l1MidX &&
      (oxxoL2Hw.min[0] + oxxoL2Hw.max[0]) * 0.5 < l2MidX,
    '[P0-2] OXXO mounts pulls on the center meeting stiles (leaf1 right, leaf2 left)',
    `l1HwMid=${((oxxoL1Hw.min[0] + oxxoL1Hw.max[0]) * 0.5).toFixed(3)} l1Mid=${l1MidX.toFixed(3)} l2HwMid=${((oxxoL2Hw.min[0] + oxxoL2Hw.max[0]) * 0.5).toFixed(3)} l2Mid=${l2MidX.toFixed(3)}`,
  );

  // [P2-1] Invalid trackPattern falls back to leaves-derived defaultPat (not hardcoded XO) & frameDepth fits all tracks
  const badPat3 = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', leaves: 3, trackPattern: 'ZZZZ' as Any});
  const badPat4 = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', leaves: 4, trackPattern: 'O' as Any});
  const narrowXoxFrame = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', trackPattern: 'XOX', frameDepth: 0.06, part: 'frame'});
  const narrowXoxLeaves = new Arch.DoorGeometry({operation: 'slider', style: 'full-lite', trackPattern: 'XOX', frameDepth: 0.06, part: 'leaves'});
  const nfB = worldBoundsOf(narrowXoxFrame);
  const nlStiles = groupBounds(narrowXoxLeaves, 0);
  assert(
    badPat3.parameters.trackPattern === 'OXO' &&
      badPat3.parameters.leaves === 3 &&
      badPat4.parameters.trackPattern === 'OXXO' &&
      badPat4.parameters.leaves === 4,
    '[P2-1] invalid trackPattern falls back to leaves-derived default (3->OXO, 4->OXXO)',
    `bad3=${badPat3.parameters.trackPattern} bad4=${badPat4.parameters.trackPattern}`,
  );
  // Check leaf panel stile/glass Z fits strictly inside widened frame depth (frame widens beyond 0.06m to contain all 3 tracks)
  const nlGlass = groupBounds(narrowXoxLeaves, 1);
  assert(
    nlStiles.min[2] >= nfB.min[2] - 1e-4 &&
      nlStiles.max[2] <= nfB.max[2] + 1e-4 &&
      nlGlass.min[2] >= nfB.min[2] &&
      nlGlass.max[2] <= nfB.max[2] &&
      nfB.max[2] - nfB.min[2] > 0.08,
    '[P2-1] narrow frameDepth widens cleanly so multi-track XOX panels stay inside frame Z',
    `frameZ=[${nfB.min[2].toFixed(3)},${nfB.max[2].toFixed(3)}] stilesZ=[${nlStiles.min[2].toFixed(3)},${nlStiles.max[2].toFixed(3)}] glassZ=[${nlGlass.min[2].toFixed(3)},${nlGlass.max[2].toFixed(3)}]`,
  );
}

// ---------------------------------------------------------------------------
// 3. A1: resolveDoorOrientation
// ---------------------------------------------------------------------------
console.log('\n--- 3. resolveDoorOrientation ---');
{
  // Verify every cardinal + diagonal + reversed wall direction matches Three.js Y-rotation physics!
  const walls: Array<{
    name: string;
    start: [number, number] | [number, number, number];
    end: [number, number] | [number, number, number];
    hingeDir: [number, number] | [number, number, number];
    swingDir: [number, number] | [number, number, number];
    slideDir: [number, number] | [number, number, number];
  }> = [
    {name: 'East (+X)', start: [0, 0], end: [4, 0], hingeDir: [1, 0], swingDir: [0, 1], slideDir: [-1, 0]},
    {name: 'West (-X reversed)', start: [4, 0], end: [0, 0], hingeDir: [1, 0], swingDir: [0, 1], slideDir: [-1, 0]},
    {name: 'South (+Z)', start: [0, 0], end: [0, 4], hingeDir: [0, 1], swingDir: [-1, 0], slideDir: [0, -1]},
    {name: 'North (-Z reversed)', start: [0, 4], end: [0, 0], hingeDir: [0, 1], swingDir: [-1, 0], slideDir: [0, -1]},
    {name: 'Diagonal NE (3D)', start: [0, 2.5, 0], end: [3, 2.5, -3], hingeDir: [1, 0, -1], swingDir: [-1, 0, -1], slideDir: [-1, 0, 1]},
    {name: 'Diagonal SW (reversed 3D)', start: [3, 0, -3], end: [0, 0, 0], hingeDir: [1, 0, -1], swingDir: [-1, 0, -1], slideDir: [-1, 0, 1]},
  ];
  const xzOf = (v: readonly number[]): [number, number] => [v[0], v.length === 3 ? v[2] : v[1]];
  const rotYVec = (lx: number, lz: number, rY: number): [number, number] => [
    lx * Math.cos(rY) + lz * Math.sin(rY),
    -lx * Math.sin(rY) + lz * Math.cos(rY),
  ];

  for (const tc of walls) {
    const resMod = resolveDoorOrientation(tc.start, tc.end, {
      hingeToward: tc.hingeDir,
      swingToward: tc.swingDir,
      slideToward: tc.slideDir,
    });
    const resKit = Arch.resolveDoorOrientation(tc.start, tc.end, {
      hingeToward: tc.hingeDir,
      swingToward: tc.swingDir,
      slideToward: tc.slideDir,
    });
    const [sx, sz] = xzOf(tc.start);
    const [ex, ez] = xzOf(tc.end);
    const rY = Math.atan2(-(ez - sz), ex - sx);
    // Transform local DoorGeometry axes (+X right, -X left, +Z out, -Z in) into world XZ
    const worldHinge = rotYVec(resKit.hinge === 'right' ? 1 : -1, 0, rY);
    const worldSwing = rotYVec(0, resKit.swingDirection === 'out' ? 1 : -1, rY);
    const worldSlide = rotYVec(resKit.slideSide === 'right' ? 1 : -1, 0, rY);
    const [hx, hz] = xzOf(tc.hingeDir);
    const [wx, wz] = xzOf(tc.swingDir);
    const [lx, lz] = xzOf(tc.slideDir);
    const parityOk =
      resMod.hinge === resKit.hinge &&
      resMod.swingDirection === resKit.swingDirection &&
      resMod.slideSide === resKit.slideSide;
    const dotH = worldHinge[0] * hx + worldHinge[1] * hz;
    const dotW = worldSwing[0] * wx + worldSwing[1] * wz;
    const dotS = worldSlide[0] * lx + worldSlide[1] * lz;
    assert(
      parityOk && dotH > 0.99 && dotW > 0.99 && dotS > 0.99,
      `resolveDoorOrientation (${tc.name}): world axes align exactly after rotationY`,
      `res=${JSON.stringify(resKit)} dots=[${dotH.toFixed(3)},${dotW.toFixed(3)},${dotS.toFixed(3)}]`,
    );
  }

  // Spread directly into DoorGeometry with zero TL210/TL211 warnings
  const orient = Arch.resolveDoorOrientation([0, 0], [0, 4], {
    hingeToward: [0, -1],
    swingToward: [1, 0],
    slideToward: [0, 1],
  });
  const spreadDoor = new Arch.DoorGeometry({style: 'full-lite', ...orient});
  assert(
    !(spreadDoor.__tlKitDiags?.length > 0) &&
      Object.keys(orient).sort().join(',') === 'hinge,slideSide,swingDirection',
    'resolveDoorOrientation result spreads into DoorGeometry with zero TL210/TL211 warnings',
  );

  // [P1-2] Zero & orthogonal vectors preserve exact defaults (hinge:'left', swingDirection:'out', slideSide:'right')
  for (const [label, intent] of [
    ['zero vectors', {hingeToward: [0, 0] as const, swingToward: [0, 0] as const, slideToward: [0, 0] as const}],
    ['orthogonal vectors', {hingeToward: [0, 5] as const, swingToward: [5, 0] as const, slideToward: [0, -5] as const}],
  ] as const) {
    const rm = resolveDoorOrientation([0, 0], [4, 0], intent);
    const rk = Arch.resolveDoorOrientation([0, 0], [4, 0], intent);
    assert(
      rm.hinge === 'left' &&
        rm.swingDirection === 'out' &&
        rm.slideSide === 'right' &&
        rk.hinge === 'left' &&
        rk.swingDirection === 'out' &&
        rk.slideSide === 'right',
      `[P1-2] resolveDoorOrientation preserves defaults on ${label}`,
      `mod=${JSON.stringify(rm)} kit=${JSON.stringify(rk)}`,
    );
  }

  // [P1-2] World-space points (hingePoint / swingPoint / slidePoint) resolve relative to wall midpoint on shifted walls
  const ptFwdMod = resolveDoorOrientation([10, 20], [14, 20], {
    hingePoint: [10.2, 20],
    swingPoint: [12, 18],
    slidePoint: [10.5, 20],
  });
  const ptFwdKit = Arch.resolveDoorOrientation([10, 20], [14, 20], {
    hingePoint: [10.2, 20],
    swingPoint: [12, 18],
    slidePoint: [10.5, 20],
  });
  const ptRevKit = Arch.resolveDoorOrientation([14, 20], [10, 20], {
    hingePoint: [10.2, 20],
    swingPoint: [12, 18],
    slidePoint: [10.5, 20],
  });
  assert(
    ptFwdMod.hinge === 'left' &&
      ptFwdMod.swingDirection === 'in' &&
      ptFwdMod.slideSide === 'left' &&
      ptFwdKit.hinge === 'left' &&
      ptFwdKit.swingDirection === 'in' &&
      ptFwdKit.slideSide === 'left' &&
      ptRevKit.hinge === 'right' &&
      ptRevKit.swingDirection === 'out' &&
      ptRevKit.slideSide === 'right',
    '[P1-2] resolveDoorOrientation resolves hingePoint/swingPoint/slidePoint relative to shifted wall midpoint',
    `fwd=${JSON.stringify(ptFwdKit)} rev=${JSON.stringify(ptRevKit)}`,
  );

  // Error handling
  assertThrows(() => Arch.resolveDoorOrientation([1, 2], [1, 2], {}), 'resolveDoorOrientation throws on degenerate wall');
  assertThrows(() => Arch.resolveDoorOrientation([NaN, 0], [1, 0], {}), 'resolveDoorOrientation throws on non-finite input');

  // 3b. checkPocketCavity (module export & worker-safe Arch parity)
  for (const [label, fn] of [['module', checkPocketCavity], ['Arch', Arch.checkPocketCavity]] as const) {
    const ok = fn({
      name: 'D_Bath',
      wallStart: [0.8, 0.2],
      wallEnd: [4.3, 0.2],
      slideToward: '+X',
      openingDistFromStart: 1.325,
      openingWidth: 0.85,
      wallThickness: 0.14,
    });
    assert(ok.ok && ok.slideSide === 'right', `${label} checkPocketCavity +X passes`);
    const rev = fn({
      wallStart: [4.3, 1.0, 0.2],
      wallEnd: [0.8, 1.0, 0.2],
      slideToward: [1, 0, 0],
      openingDistFromStart: 1.325,
      openingWidth: 0.85,
      wallThickness: 0.14,
    });
    assert(rev.ok && rev.slideSide === 'left', `${label} checkPocketCavity 3D reversed wall resolves left`);
    const soft = fn({
      wallStart: [0, 0],
      wallEnd: [1.5, 0],
      slideToward: '+X',
      openingDistFromStart: 0.5,
      openingWidth: 0.85,
      strict: false,
    });
    assert(!soft.ok && soft.issues.length === 1, `${label} checkPocketCavity non-strict reports shortfall`);
    assertThrows(() => fn({
      wallStart: [0, 0], wallEnd: [1.5, 0], slideToward: '+X', openingDistFromStart: 0.5, openingWidth: 0.85,
    }), `${label} checkPocketCavity throws on shortfall`);
    assertThrows(() => fn({
      wallStart: [0, 0], wallEnd: [4, 0], slideToward: '+X', openingDistFromStart: 1.0, openingWidth: 0.8,
      otherOpenings: [{start: 2.0, width: 0.8}],
    }), `${label} checkPocketCavity throws on overlap`);
    assertThrows(() => fn({
      wallStart: [0, 0], wallEnd: [4, 0], slideToward: '+X', openingDistFromStart: 1.0, openingWidth: 0.8,
      wallThickness: 0.08,
    }), `${label} checkPocketCavity throws on thin wall`);
    assertThrows(() => fn({
      wallStart: [0, 0], wallEnd: [4, 0], slideToward: '+Z', openingDistFromStart: 1.0, openingWidth: 0.8,
    }), `${label} checkPocketCavity throws on perpendicular slideToward`);
    assertThrows(() => fn({
      wallStart: [0, NaN], wallEnd: [4, 0], slideToward: '+X', openingDistFromStart: 1.0, openingWidth: 0.8,
    }), `${label} checkPocketCavity throws on NaN wallStart`);
    for (const protoKey of ['constructor', '__proto__', 'toString']) {
      let caught: unknown = null;
      try {
        fn({wallStart: [0, 0], wallEnd: [4, 0], slideToward: protoKey, openingDistFromStart: 1.0, openingWidth: 0.8});
      } catch (e) { caught = e; }
      assert(caught instanceof RangeError, `${label} checkPocketCavity rejects '${protoKey}' with RangeError (not TypeError)`);
    }
    assertThrows(() => fn({
      wallStart: [0, 0], wallEnd: [4, 0], slideToward: '+X', openingDistFromStart: 1.0, openingWidth: 0.8,
      otherOpenings: {start: 2.0, width: 0.8} as unknown as [],
    }), `${label} checkPocketCavity rejects non-array otherOpenings`);
    const huge = fn({
      wallStart: [0, 0], wallEnd: [1e200, 0], slideToward: [1e200, 0],
      openingDistFromStart: 1e199, openingWidth: 1e199,
    });
    assert(huge.ok && huge.slideSide === 'right', `${label} checkPocketCavity handles large finite coords without dot overflow`);
    const edge = fn({
      wallStart: [0, 0], wallEnd: [4, 0], slideToward: '-X',
      openingDistFromStart: -5e-7, openingWidth: 0.8, strict: false,
    });
    assert(edge.availM === 0 && !Object.is(edge.availM, -0), `${label} checkPocketCavity clamps tiny negative availM to +0`);
  }

  // 3c. Native glazing shadow-free split in createWindowGroup & createDoorGroup
  const rawPicGeo = new Arch.WindowGeometry({style: 'picture', width: 1.6, height: 1.4});
  const rawPicVerts = rawPicGeo.attributes.position.count;
  const rawPicIdx = rawPicGeo.index.count;
  const frameMat = new MeshStandardMaterial({color: 0x22262b, name: 'Frame'});
  const glassMat = new MeshStandardMaterial({color: 0xcfe4f0, transparent: true, opacity: 0.25, name: 'Glass'});
  const picWin = Arch.createWindowGroup({name: 'PicSplit', style: 'picture', width: 1.6, height: 1.4}, [frameMat, glassMat]);
  assert(picWin.children.length === 1, 'fixed window keeps 1 direct child (_frame)');
  const picFrame = picWin.children[0];
  assert(picFrame.name === 'PicSplit_frame' && Array.isArray(picFrame.material), 'frame preserves material array');
  const picGlass = picFrame.children.find((c: {name: string}) => c.name === 'PicSplit_frame_glass');
  assert(
    Boolean(picGlass) &&
      picGlass.castShadow === false &&
      picGlass.receiveShadow === false &&
      picGlass._castShdSet === true &&
      picGlass._recvShdSet === true,
    'fixed window splits shadow-free _glass child with explicit shadow flags',
  );
  assert(!Array.isArray(picGlass.material) && picGlass.material === glassMat, 'compacted 1-slot glass child unwraps material');
  const glassIdxCount = picGlass.geometry.index.count;
  const frameIdxCount = picFrame.geometry.index.count;
  assert(glassIdxCount > 0 && frameIdxCount > 0 && glassIdxCount + frameIdxCount === rawPicIdx, 'compacted split partitions frame and glass indices cleanly');
  assert(
    picGlass.geometry.attributes.position.count < rawPicVerts &&
      picFrame.geometry.attributes.position.count < rawPicVerts &&
      picGlass.geometry.attributes.position.count + picFrame.geometry.attributes.position.count <= rawPicVerts,
    'compacted split does not duplicate vertex buffers',
  );
  const nullOpacityMat = new MeshStandardMaterial({color: 0x888888, name: 'NullOp'});
  (nullOpacityMat as unknown as {opacity: unknown}).opacity = null;
  const nullOpWin = Arch.createWindowGroup({name: 'NullOp', style: 'picture', width: 1.0, height: 1.0}, [frameMat, nullOpacityMat]);
  assert(nullOpWin.children[0].children.length === 0, 'opacity: null is not misclassified as glass');

  const flDoor = Arch.createDoorGroup({name: 'FLSplit', style: 'full-lite', operation: 'swing', width: 0.9, height: 2.1}, [frameMat, glassMat]);
  const flLeafMesh = flDoor.children.find((c: {name: string}) => c.name === 'FLSplit_leaf0')?.children?.[0];
  const flGlass = flLeafMesh?.children?.find((c: {name: string}) => c.name === 'FLSplit_leaf0_mesh_glass');
  assert(Boolean(flGlass) && flGlass.castShadow === false && flGlass.receiveShadow === false, 'full-lite door leaf splits shadow-free _glass child');

  const flushDoor = Arch.createDoorGroup({name: 'FlushNoGlass', style: 'flush', operation: 'swing', width: 0.9, height: 2.1}, [frameMat, glassMat]);
  const flushLeafMesh = flushDoor.children.find((c: {name: string}) => c.name === 'FlushNoGlass_leaf0')?.children?.[0];
  assert(flushLeafMesh && flushLeafMesh.children.length === 0, 'opaque flush door does not spawn empty _glass child');
}

// ---------------------------------------------------------------------------
// 4. A4: Polygonal SlabGeometry & holePolygons
// ---------------------------------------------------------------------------
console.log('\n--- 4. Polygonal SlabGeometry & holePolygons ---');
{
  const lPolyCW: Array<[number, number]> = [
    [0, 0],
    [4, 0], // collinear midpoint on edge!
    [8, 0],
    [8, 4],
    [4, 4],
    [4, 8],
    [0, 8],
  ];
  const lPolyCCW = lPolyCW.slice().reverse();
  const thickness = 0.25;
  const slabCW = new Arch.SlabGeometry({polygon: lPolyCW, thickness, origin: 'top'});
  const slabCCW = new Arch.SlabGeometry({polygon: lPolyCCW, thickness, origin: 'top'});
  const stCW = auditWatertight(slabCW, 'SlabGeometry L-shape CW (with collinear midpoint)');
  const stCCW = auditWatertight(slabCCW, 'SlabGeometry L-shape CCW');
  // L-shape area = 8*8 - 4*4 = 48 m^2 => volume = 12 m^3
  assert(
    Math.abs(stCW.volume - 12.0) < 1e-3 &&
      Math.abs(stCCW.volume - 12.0) < 1e-3 &&
      Math.abs(stCW.min[0] - 0) < 1e-5 &&
      Math.abs(stCW.max[0] - 8) < 1e-5 &&
      Math.abs(stCW.min[1] + 0.25) < 1e-5 &&
      Math.abs(stCW.max[1] - 0) < 1e-5 &&
      Math.abs(stCW.min[2] - 0) < 1e-5 &&
      Math.abs(stCW.max[2] - 8) < 1e-5 &&
      slabCW.parameters.polygonal === true &&
      slabCW.parameters.vertexCount === 6,
    'L-shaped polygonal SlabGeometry matches exact volume (12 m^3), bounds, and strips collinear vertex for both CW/CCW',
  );

  // U-shaped concave footprint with TWO polygonal holes + 1 rectangular opening + 1 circular opening
  const uPoly: Array<[number, number]> = [
    [0, 0],
    [12, 0],
    [12, 8],
    [8, 8],
    [8, 3],
    [4, 3],
    [4, 8],
    [0, 8],
  ];
  // Outer area = 12*8 - 4*5 = 76 m^2
  // Hole 1 (L-shaped stairwell in left wing): area = 2*2 - 1*1 = 3 m^2
  const holeL: Array<[number, number]> = [
    [1, 4],
    [3, 4],
    [3, 5],
    [2, 5],
    [2, 6],
    [1, 6],
  ];
  // Hole 2 (pentagon/quad in right wing): 2x2 = 4 m^2
  const holeR: Array<[number, number]> = [
    [9, 5],
    [11, 5],
    [11, 7],
    [9, 7],
  ];
  // Rect opening in bridge: 2x1 = 2 m^2
  const uSlab = new Arch.SlabGeometry({
    polygon: uPoly,
    thickness: 0.2,
    origin: 'bottom',
    holePolygons: [holeL, holeR.slice().reverse()],
    openings: [{shape: 'rect', x: 6, z: 1.5, width: 2.0, depth: 1.0}],
  });
  const uStats = auditWatertight(uSlab, 'SlabGeometry U-shape + 2 holePolygons + rect opening');
  const expectedVol = (76 - 3 - 4 - 2) * 0.2; // 13.4 m^3
  assert(
    Math.abs(uStats.volume - expectedVol) < 1e-3 &&
      uSlab.parameters.openingCount === 3 &&
      Math.abs(uStats.min[1] - 0) < 1e-5 &&
      Math.abs(uStats.max[1] - 0.2) < 1e-5,
    `U-shaped polygonal SlabGeometry with multiple holePolygons + rect opening has exact volume ${expectedVol}`,
    `got ${uStats.volume.toFixed(4)}`,
  );

  // Validation errors
  assertThrows(
    () => new Arch.SlabGeometry({polygon: lPolyCW, width: 8}),
    'SlabGeometry throws when polygon and width are both given',
    /mutually exclusive/i,
  );
  assertThrows(
    () => new Arch.SlabGeometry({polygon: [[0, 0], [4, 0], [0, 4], [4, 4]]}),
    'SlabGeometry throws on self-intersecting bow-tie polygon',
    /self-intersect/i,
  );
  assertThrows(
    () => new Arch.SlabGeometry({polygon: [[0, 0], [2, 0]]}),
    'SlabGeometry throws on < 3 polygon vertices',
  );
  assertThrows(
    () =>
      new Arch.SlabGeometry({
        width: 6,
        depth: 6,
        holePolygons: [[[2, 2], [5, 2], [5, 5], [2, 5]]],
      }),
    'SlabGeometry throws when holePolygon extends outside footprint',
  );
  // [P2-3] Pinched figure-8, T-junction pinched edge, and 180-deg backtrack all rejected cleanly
  assertThrows(
    () =>
      new Arch.SlabGeometry({
        polygon: [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0], [0, -2], [-2, -2], [-2, 0]],
      }),
    '[P2-3] SlabGeometry rejects pinched figure-8 polygon (non-adjacent duplicate vertex)',
    /self-intersect/i,
  );
  assertThrows(
    () =>
      new Arch.SlabGeometry({
        polygon: [[0, 0], [4, 0], [4, 4], [2, 4], [2, 0], [0, 4]],
      }),
    '[P2-3] SlabGeometry rejects T-junction pinched-edge polygon',
    /self-intersect/i,
  );
  assertThrows(
    () =>
      new Arch.SlabGeometry({
        polygon: [[0, 0], [4, 0], [2, 0], [2, 4], [0, 4]],
      }),
    '[P2-3] SlabGeometry rejects 180-degree collinear backtrack polygon',
    /self-intersect/i,
  );
  // [P2-4] Exceeding MAX_ARCH_OPENINGS with holePolygons throws RangeError
  assertThrows(
    () =>
      new Arch.SlabGeometry({
        width: (MAX_ARCH_OPENINGS + 2) * 2 + 4,
        depth: 4,
        holePolygons: Array.from({length: MAX_ARCH_OPENINGS + 1}, (_, i) => {
          const x0 = -(MAX_ARCH_OPENINGS + 1) + i * 2;
          return [[x0, -0.5], [x0 + 1, -0.5], [x0 + 1, 0.5], [x0, 0.5]] as Array<[number, number]>;
        }),
      }),
    '[P2-4] SlabGeometry throws when holePolygons exceed MAX_ARCH_OPENINGS',
    /MAX_ARCH_OPENINGS|exceeds/i,
  );
}

// ---------------------------------------------------------------------------
// 5. A4: Integrated Upward-Recessed Coves & createCeilingGroup
// ---------------------------------------------------------------------------
console.log('\n--- 5. Integrated Upward-Recessed Ceiling Coves & createCeilingGroup ---');
{
  // Rectangular ceiling with slot, shelf, and recessed-led coves (including rotated cove)
  const rectClg = Arch.createCeilingGroup(
    {
      name: 'LivingCeiling',
      width: 10,
      depth: 8,
      thickness: 0.2,
      ceilingY: 2.8,
      plenumTopY: 3.2,
      coves: [
        {x: -2.2, z: 0, width: 3.0, depth: 2.0, recessDepth: 0.28, style: 'shelf', shelfWidth: 0.10, shelfLift: 0.02, lighting: {emissivePeak: 3.2}},
        {x: 2.2, z: -1.5, width: 2.4, depth: 0.14, recessDepth: 0.14, style: 'slot'},
        {x: 2.2, z: 1.5, width: 1.8, depth: 0.08, recessDepth: 0.05, rotationY: 0.25, style: 'recessed-led'},
      ],
    },
    {ceiling: 0xf5f4f0, led: 0xfff2d6},
  );
  const slabMesh = rectClg.children.find((c: Any) => c.name === 'LivingCeiling_slab');
  const slabAudit = auditWatertight(slabMesh.geometry, 'createCeilingGroup rect slab with 3 cove cutouts');
  const expectedSlabVol = (10 * 8 - 3.0 * 2.0 - 2.4 * 0.14 - 1.8 * 0.08) * 0.2;
  assert(
    Math.abs(slabAudit.volume - expectedSlabVol) < 1e-3 &&
      Math.abs(slabMesh.position.y - 2.8) < 1e-6 &&
      rectClg.userData.ceiling.yClg === 2.8 &&
      rectClg.userData.ceiling.coves.length === 3,
    'createCeilingGroup cuts exact aligned cove footprints out of rectangular slab',
    `vol=${slabAudit.volume.toFixed(4)} expected=${expectedSlabVol.toFixed(4)}`,
  );

  const expectedRecesses = [0.28, 0.14, 0.05];
  for (let i = 0; i < 3; i++) {
    const houseMesh = rectClg.children.find((c: Any) => c.name === `LivingCeiling_cove${i}`);
    const ledMesh = rectClg.children.find((c: Any) => c.name === `LivingCeiling_cove${i}_led`);
    const ha = auditWatertight(houseMesh.geometry, `LivingCeiling_cove${i} housing`);
    const la = auditWatertight(ledMesh.geometry, `LivingCeiling_cove${i}_led strip`);
    const worldMinY = houseMesh.position.y + ha.min[1];
    const worldMaxY = houseMesh.position.y + ha.max[1];
    const ledMinY = ledMesh.position.y + la.min[1];
    const ledMaxY = ledMesh.position.y + la.max[1];
    assert(
      worldMinY >= 2.8 - 1e-5 &&
        worldMinY <= 2.8 + 0.007 &&
        Math.abs(worldMaxY - (2.8 + expectedRecesses[i])) < 1e-5 &&
        ledMinY > 2.8 &&
        ledMaxY < 2.8 + expectedRecesses[i] &&
        ledMesh.userData?.xr?.lighting?.role === 'interior-lamp',
      `LivingCeiling_cove${i} bounds [yClg=${worldMinY.toFixed(3)}, top=${worldMaxY.toFixed(3)}] & xr.lighting`,
    );
  }
  const led0 = rectClg.children.find((c: Any) => c.name === 'LivingCeiling_cove0_led');
  assert(
    led0.userData.xr.lighting.emissivePeak === 3.2,
    'createCeilingGroup preserves custom lighting overrides on cove LED strip',
  );

  // L-shaped polygonal ceiling with upward shelf cove + ledStrip: false option
  const lCeiling = Arch.createCeilingGroup({
    name: 'LCeiling',
    polygon: [
      [0, 0],
      [8, 0],
      [8, 4],
      [4, 4],
      [4, 8],
      [0, 8],
    ],
    thickness: 0.18,
    ceilingY: 3.0,
    plenumTopY: 3.35,
    coves: [
      {x: 2.0, z: 6.0, width: 2.2, depth: 1.8, recessDepth: 0.25, style: 'shelf', shelfLift: 0},
      {x: 6.0, z: 2.0, width: 2.0, depth: 0.15, recessDepth: 0.12, style: 'slot', ledStrip: false},
    ],
  });
  const lSlab = lCeiling.children.find((c: Any) => c.name === 'LCeiling_slab');
  const lSlabAudit = auditWatertight(lSlab.geometry, 'createCeilingGroup L-shaped polygonal slab');
  const lCove0 = lCeiling.children.find((c: Any) => c.name === 'LCeiling_cove0');
  const lCove0Audit = auditWatertight(lCove0.geometry, 'LCeiling_cove0 shelfLift=0');
  const lLed1 = lCeiling.children.find((c: Any) => c.name === 'LCeiling_cove1_led');
  assert(
    Math.abs(lSlabAudit.volume - (48 - 2.2 * 1.8 - 2.0 * 0.15) * 0.18) < 1e-3 &&
      Math.abs(lCove0.position.y + lCove0Audit.min[1] - 3.0) < 1e-5 &&
      Math.abs(lCove0.position.y + lCove0Audit.max[1] - 3.25) < 1e-5 &&
      lLed1 === undefined,
    'L-shaped polygonal createCeilingGroup aligns cutouts, allows shelfLift=0, and honors ledStrip:false',
  );

  // GLB export carries extras.xr.lighting cleanly
  const clgScene = new Scene();
  clgScene.add(rectClg);
  const clgGltf = parseGLB(sceneToGLB(clgScene)).gltf;
  const ledNode = clgGltf.nodes.find((n: Any) => n.name === 'LivingCeiling_cove0_led');
  assert(
    ledNode?.extras?.xr?.lighting?.role === 'interior-lamp' &&
      ledNode?.extras?.xr?.lighting?.emissivePeak === 3.2,
    'createCeilingGroup GLB export preserves extras.xr.lighting on LED strips',
  );

  // Strict validation errors (no inverted downward coves, no negative shelfLift, no plenum breach!)
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 6,
        depth: 6,
        coves: [{x: 0, z: 0, width: 2, depth: 1, recessDepth: 0}],
      }),
    'createCeilingGroup throws on recessDepth === 0',
    /recessDepth/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 6,
        depth: 6,
        coves: [{x: 0, z: 0, width: 2, depth: 1, recessDepth: -0.15}],
      }),
    'createCeilingGroup throws on negative (downward) recessDepth',
    /recessDepth/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 6,
        depth: 6,
        coves: [{x: 0, z: 0, width: 2, depth: 1, recessDepth: 0.2, style: 'shelf', shelfLift: -0.02}],
      }),
    'createCeilingGroup throws on negative shelfLift below ceiling plane',
    /shelfLift/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 6,
        depth: 6,
        ceilingY: 2.8,
        plenumTopY: 3.0,
        coves: [{x: 0, z: 0, width: 2, depth: 1, recessDepth: 0.25}],
      }),
    'createCeilingGroup throws when yClg + recessDepth breaches plenumTopY',
    /plenumTopY/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 6,
        depth: 6,
        maxRecessDepth: 0.15,
        coves: [{x: 0, z: 0, width: 2, depth: 1, recessDepth: 0.2}],
      }),
    'createCeilingGroup throws when recessDepth exceeds maxRecessDepth',
    /maxRecessDepth/i,
  );
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 4,
        depth: 4,
        coves: [{x: 1.5, z: 0, width: 2.0, depth: 1.0, recessDepth: 0.15}],
      }),
    'createCeilingGroup throws when cove footprint extends outside ceiling slab',
  );

  // [P1-3] lighting: false omits userData.xr.lighting in JS AND exported GLB
  const noLightClg = Arch.createCeilingGroup({
    name: 'NoLightClg',
    width: 6,
    depth: 6,
    ceilingY: 2.8,
    coves: [{x: 0, z: 0, width: 2.0, depth: 1.6, recessDepth: 0.16, style: 'shelf', lighting: false}],
  });
  const noLightLed = noLightClg.children.find((c: Any) => c.name === 'NoLightClg_cove0_led');
  const noLightScene = new Scene();
  noLightScene.add(noLightClg);
  const noLightGltf = parseGLB(sceneToGLB(noLightScene)).gltf;
  const noLightLedNode = noLightGltf.nodes.find((n: Any) => n.name === 'NoLightClg_cove0_led');
  assert(
    noLightLed != null &&
      noLightLed.userData?.xr?.lighting === undefined &&
      noLightLedNode?.extras?.xr?.lighting === undefined,
    '[P1-3] createCeilingGroup with lighting:false omits userData.xr.lighting and GLB extras.xr.lighting',
  );

  // [P1-3] Shallow shelf validation: recessDepth: 0.02 throws, recessDepth: 0.04 builds watertight with >= 6mm clearances
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: 6,
        depth: 6,
        coves: [{x: 0, z: 0, width: 2.0, depth: 1.6, recessDepth: 0.02, style: 'shelf'}],
      }),
    '[P1-3] createCeilingGroup throws on ultra-shallow shelf cove (recessDepth=0.02)',
    /too shallow/i,
  );
  const shallowClg = Arch.createCeilingGroup({
    name: 'ShallowShelf',
    width: 6,
    depth: 6,
    ceilingY: 2.8,
    coves: [{x: 0, z: 0, width: 2.0, depth: 1.6, recessDepth: 0.04, style: 'shelf'}],
  });
  const shHouse = shallowClg.children.find((c: Any) => c.name === 'ShallowShelf_cove0');
  const shLed = shallowClg.children.find((c: Any) => c.name === 'ShallowShelf_cove0_led');
  const shHA = auditWatertight(shHouse.geometry, '[P1-3] shallow shelf (recessDepth=0.04) housing');
  const shLA = auditWatertight(shLed.geometry, '[P1-3] shallow shelf (recessDepth=0.04) LED');
  assert(
    shHA.min[1] >= 0.0055 &&
      Math.abs(shHA.max[1] - 0.04) < 1e-5 &&
      shLA.min[1] > shHA.min[1] + 0.0055 &&
      shLA.max[1] < 0.03 - 0.0055,
    '[P1-3] shallow shelf cove (recessDepth=0.04) fits lid, shelf & LED with >= 6mm clearance',
    `houseY=[${shHA.min[1].toFixed(4)},${shHA.max[1].toFixed(4)}] ledY=[${shLA.min[1].toFixed(4)},${shLA.max[1].toFixed(4)}]`,
  );

  // [P1-3] Cove TL210/TL211 diagnostics propagate to root.__tlKitDiags and surface during GLB lowering
  const diagScene = new Scene();
  const badCoveClg = Arch.createCeilingGroup({
    name: 'BadCoveClg',
    width: 6,
    depth: 6,
    coves: [{x: 0, z: 0, width: 2.0, depth: 1.0, recessDepth: 0.14, style: 'bogusStyle' as Any, bogusCoveKey: 123} as Any],
  });
  diagScene.add(badCoveClg);
  sceneToGLB(diagScene);
  const coveConvDiags = getLastConversionDiagnostics();
  assert(
    coveConvDiags.some((d) => d.code === 'TL210' && d.symbol === 'CeilingCove.bogusCoveKey') &&
      coveConvDiags.some((d) => d.code === 'TL211' && d.symbol === 'CeilingCove.style'),
    '[P1-3] createCeilingGroup propagates CeilingCove TL210/TL211 diagnostics to conversion audit',
    `diags=${JSON.stringify(coveConvDiags.map((d) => `${d.code}:${d.symbol}`))}`,
  );

  // [P2-4] shelfLift: 0 perimeter wall drops to y=0 (no 6mm gap underneath outer perimeter wall)
  const flushShelfPos = lCove0.geometry.getAttribute('position').array as Float32Array;
  let outerWallReachesZero = false;
  for (let i = 0; i < flushShelfPos.length; i += 3) {
    if (Math.abs(Math.abs(flushShelfPos[i]) - 1.1) < 1e-3 && Math.abs(flushShelfPos[i + 1]) < 1e-4) {
      outerWallReachesZero = true;
      break;
    }
  }
  assert(
    outerWallReachesZero,
    '[P2-4] shelfLift=0 cove outer perimeter wall reaches y=0 with no 6mm bottom gap',
  );

  // [P2-4] createCeilingGroup throws when total coves + openings exceed MAX_ARCH_OPENINGS (no silent truncation)
  assertThrows(
    () =>
      Arch.createCeilingGroup({
        width: (MAX_ARCH_OPENINGS + 2) * 2 + 4,
        depth: 4,
        coves: Array.from({length: MAX_ARCH_OPENINGS + 1}, (_, i) => ({
          x: -(MAX_ARCH_OPENINGS + 1) + i * 2,
          z: 0,
          width: 1.0,
          depth: 1.0,
          recessDepth: 0.12,
        })),
      }),
    '[P2-4] createCeilingGroup throws when coves exceed MAX_ARCH_OPENINGS (no silent truncation)',
    /MAX_ARCH_OPENINGS|exceeds/i,
  );
}

console.log(`\n🏆 arch_kit_doors_poly_slabs_test Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) {
  process.exit(1);
}
