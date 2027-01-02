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

/**
 * @fileoverview Phase N11 domain fixture suite (M2, I1, I2, S1, S2, E1, E2, N2).
 *
 * Beyond "compiles + exports", each fixture is checked for the properties that make
 * it a usable reference scene: authored traits parse (explode/dimensions), parts touch
 * where they should (no floating or interpenetrating assemblies), kit frames line up,
 * baked animation matches closed-form values, analytic fields reproduce known geometry,
 * and interactive rigs are wired.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import {readAccessorAsFloat32} from '../src/accessor';
import {furnitureKitPlugin} from '../src/kit-furniture';
import {industrialKitPlugin} from '../src/kit-industrial';
import {interiorKitPlugin} from '../src/kit-interior';
import {landscapeKitPlugin} from '../src/kit-landscape';
import {mechanicalKitPlugin} from '../src/kit-mechanical';
import {scienceKitPlugin} from '../src/kit-science';
import {framesPlugin} from '../src/kits/frames';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {parseDimensions, parseExplode} from '../src/xr-trait-schema';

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

for (const p of [mechanicalKitPlugin, industrialKitPlugin, scienceKitPlugin, interiorKitPlugin, landscapeKitPlugin, furnitureKitPlugin, framesPlugin]) {
  // tslint:disable-next-line:no-any
  registerPlugin(p as any);
}

let repoRoot = __dirname;
while (!fs.existsSync(path.join(repoRoot, 'evals/prompts/fixtures_n11.json'))) {
  const parent = path.dirname(repoRoot);
  if (parent === repoRoot) {
    repoRoot = process.cwd();
    break;
  }
  repoRoot = parent;
}
const manifest = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'evals/prompts/fixtures_n11.json'), 'utf8'),
) as Array<{id: string; fixture: string; expectedNodes: string[]}>;

// tslint:disable:no-any
type Obj = any;
const V = (a: number[]) => new (THREE as Obj).Vector3(a[0], a[1], a[2]);
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
const dist3 = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function box(o: Obj): Obj {
  o.updateWorldMatrix(true, true);
  return new (THREE as Obj).Box3().setFromObject(o);
}
function frameWorld(o: Obj, name: string): number[] {
  o.updateWorldMatrix(true, false);
  const f = (THREE as Obj).Frames.getFrames(o)[name];
  if (!f) return [NaN, NaN, NaN];
  const v = V(f.position).applyMatrix4(o.matrixWorld);
  return [v.x, v.y, v.z];
}
function boxesOverlap(a: Obj, b: Obj, eps = 1e-3): boolean {
  return (
    a.min.x < b.max.x - eps && a.max.x > b.min.x + eps &&
    a.min.y < b.max.y - eps && a.max.y > b.min.y + eps &&
    a.min.z < b.max.z - eps && a.max.z > b.min.z + eps
  );
}
function positions(o: Obj): number[][] {
  const out: number[][] = [];
  o.updateWorldMatrix(true, true);
  o.traverse((m: Obj) => {
    const pos = m.geometry?.attributes?.position;
    if (!pos) return;
    for (let i = 0; i < pos.count; i++) {
      const v = new (THREE as Obj).Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m.matrixWorld);
      out.push([v.x, v.y, v.z]);
    }
  });
  return out;
}
/** Samples the baked translation track for `nodeName` as [{t, p}] keyframes. */
function bakedTranslation(glb: Obj, nodeName: string): Array<{t: number; p: number[]}> {
  const g = glb.gltf;
  const nodeIdx = (g.nodes ?? []).findIndex((n: Obj) => n.name === nodeName);
  for (const anim of g.animations ?? []) {
    for (const ch of anim.channels ?? []) {
      if (ch.target?.node !== nodeIdx || ch.target?.path !== 'translation') continue;
      const s = anim.samplers[ch.sampler];
      const times = readAccessorAsFloat32(g, glb.bin, g.accessors[s.input], 1)!;
      const vals = readAccessorAsFloat32(g, glb.bin, g.accessors[s.output], 3)!;
      const out: Array<{t: number; p: number[]}> = [];
      for (let i = 0; i < times.length; i++) out.push({t: times[i], p: [vals[i * 3], vals[i * 3 + 1], vals[i * 3 + 2]]});
      return out;
    }
  }
  return [];
}

console.log('=== Running domain_fixtures_n11_test.ts (Phase N11 Fixtures: M2, I1, I2, S1, S2, N2, L1, F1) ===');
assert(manifest.length === 8, `fixtures_n11.json defines 8 fixtures (got ${manifest.length})`);

for (const entry of manifest) {
  const src = fs.readFileSync(path.join(repoRoot, entry.fixture), 'utf8');
  const scene = new (THREE as Obj).Scene();
  scene.name = `Fixture_${entry.id}`;
  new Function('THREE', 'scene', src)(THREE, scene);
  const byName = (n: string) => scene.getObjectByName(n);

  const glbBytes: Uint8Array = scene.toGLB();
  const diags = getLastConversionDiagnostics().filter((d) => d.severity === 'error');
  assert(diags.length === 0, `${entry.id}: compiles with zero lowering errors`, `errors=${JSON.stringify(diags)}`);
  assert(glbBytes.byteLength > 1000 && glbBytes[0] === 0x67, `${entry.id}: exports valid GLB (${glbBytes.byteLength} B)`);
  const usdz: Uint8Array = scene.toUSDZ();
  assert(usdz.byteLength > 1000 && usdz[0] === 0x50 && usdz[1] === 0x4b, `${entry.id}: exports valid Apple USDZ (${usdz.byteLength} B)`);
  const glb = parseGLB(glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength));
  const gNodes = (glb.gltf.nodes ?? []) as Obj[];
  const gNode = (n: string) => gNodes.find((x) => x.name === n);
  const missing = entry.expectedNodes.filter((n) => !gNode(n));
  assert(missing.length === 0, `${entry.id}: all ${entry.expectedNodes.length} expected nodes present`, `missing=${JSON.stringify(missing)}`);

  // Authored traits must use the parsed shapes (arrays are silently ignored by the schema).
  let badTraits: string[] = [];
  scene.traverse((o: Obj) => {
    const xr = o.userData?.xr;
    if (!xr) return;
    if (xr.explode !== undefined && !parseExplode(xr.explode)?.direction) badTraits.push(`${o.name}.explode`);
    if (xr.dimensions !== undefined && !(parseDimensions(xr.dimensions)?.points.length)) badTraits.push(`${o.name}.dimensions`);
  });
  assert(badTraits.length === 0, `${entry.id}: every xr.explode has a direction and every xr.dimensions has points`, badTraits.join(', '));

  if (entry.id === 'M2') {
    const R = 0.08;
    const L = 0.24;
    const exact = (theta: number) => R * Math.cos(theta) + Math.sqrt(L * L - (R * Math.sin(theta)) ** 2);
    const keys = bakedTranslation(glb, 'M2_PistonSlider');
    // scene.userData.animationDuration = 2 s at animationFps = 24 -> up to 49 samples (RDP-decimated) ending at t = 2.
    assert(keys.length >= 2 && keys.length <= 49 && near(keys[keys.length - 1].t, 2.0, 1e-5), `M2: bake honors scene animationDuration/animationFps (<= 49 keys to t = 2 s, got ${keys.length})`);
    const maxKeyErr = Math.max(...keys.map((k) => Math.abs(k.p[0] - exact(k.t * Math.PI))));
    assert(maxKeyErr < 1e-5, `M2: every baked slider keyframe matches x(theta) closed form (max err ${maxKeyErr.toExponential(2)} m)`);
    let maxMidErr = 0;
    for (let i = 0; i + 1 < keys.length; i++) {
      const tm = (keys[i].t + keys[i + 1].t) * 0.5;
      maxMidErr = Math.max(maxMidErr, Math.abs((keys[i].p[0] + keys[i + 1].p[0]) * 0.5 - exact(tm * Math.PI)));
    }
    assert(maxMidErr < 1e-3, `M2: linear playback between keyframes stays within 1 mm of closed form (max ${(maxMidErr * 1000).toFixed(3)} mm)`);
    const xs = keys.map((k) => k.p[0]);
    assert(near(Math.max(...xs) - Math.min(...xs), 2 * R, 2e-3), `M2: baked stroke equals 2R = 160 mm`);
    const bb = box(byName('M2_MainBearing'));
    const sz = bb.getSize(V([0, 0, 0]));
    assert(sz.z < sz.x * 0.5 && sz.z < sz.y * 0.5, 'M2: main bearing axis is aligned with the +Z crank axis');
    assert(near(box(byName('M2_GuideRail')).max.y, box(byName('M2_PistonSlider')).min.y, 1e-6), 'M2: slider rests on the guide rail (no gap)');
    assert(near(box(byName('M2_BearingPedestal')).max.y, bb.min.y, 1e-3), 'M2: bearing is seated on its pedestal');
    assert(near(box(byName('M2_BearingPedestal')).min.y, box(byName('M2_BasePlate')).max.y, 1e-6), 'M2: pedestal stands on the base plate');
  } else if (entry.id === 'I1') {
    const conns: Array<[string, string, string, string]> = [
      ['I1_SuctionLine', 'inlet', 'I1_ProcessTank', 'outlet'],
      ['I1_SuctionLine', 'outlet', 'I1_CentrifugalPump', 'suction'],
      ['I1_DischargeLine', 'inlet', 'I1_CentrifugalPump', 'discharge'],
      ['I1_IsolationValve_Body', 'inlet', 'I1_DischargeLine', 'outlet'],
      ['I1_ReturnLine', 'inlet', 'I1_IsolationValve_Body', 'outlet'],
      ['I1_ReturnLine', 'outlet', 'I1_ProcessTank', 'inlet'],
    ];
    for (const [a, fa, b, fb] of conns) {
      const d = dist3(frameWorld(byName(a), fa), frameWorld(byName(b), fb));
      assert(d < 1e-4, `I1: ${a}.${fa} meets ${b}.${fb} (closed loop, gap ${(d * 1000).toFixed(3)} mm)`);
    }
    const valve = gNode('I1_IsolationValve');
    const act = valve?.extras?.interactivity?.onSelect?.[0];
    assert(act?.action === 'toggleTransform' && act?.target === 'I1_IsolationValve_Lever' && !!gNode('I1_IsolationValve_Lever'), 'I1: selecting the valve toggles its lever (quarter turn)');
    assert(Boolean(glb.gltf.extensions?.KHR_interactivity), 'I1: KHR_interactivity exported for the valve rig');
    const skidTop = box(byName('I1_SkidBase')).max.y;
    assert(near(box(byName('I1_ProcessTank')).min.y, skidTop, 1e-6) && near(box(byName('I1_CentrifugalPump')).min.y, skidTop, 1e-6), 'I1: tank legs and pump skid stand on the skid base');
    const arrows = gNodes.filter((n) => /^I1_FlowArrow_/.test(n.name ?? ''));
    assert(arrows.length === 3 && arrows.every((n) => Array.isArray(n.extras?.flowDirection)), 'I1: one flow-direction arrow per pipe run');
  } else if (entry.id === 'I2') {
    const tote = box(byName('I2_MovingTote'));
    assert(near(tote.min.y, 0.82, 1e-6), 'I2: tote sits on the belt surface');
    const keys = bakedTranslation(glb, 'I2_MovingTote');
    assert(keys.length >= 2 && keys[keys.length - 1].p[0] > keys[0].p[0] + 2.5, 'I2: tote travels infeed -> outfeed without a backward wrap in the last keyframe');
    const conv = box(byName('I2_MainConveyor'));
    assert(keys.every((k) => k.p[0] - 0.21 >= conv.min.x - 1e-6 && k.p[0] + 0.21 <= conv.max.x + 1e-6), 'I2: tote stays on the conveyor for the whole loop');
    const gate = gNode('I2_GuardGate');
    assert(gate?.extras?.interactivity?.onSelect?.[0]?.action === 'toggleTransform', 'I2: guard gate swings on select');
    assert(gNode('I2_RobotArm_URDF')?.extras?.asset?.id === 'urdf-6dof-arm', 'I2: robot placeholder carries userData.asset');
    assert(!boxesOverlap(box(byName('I2_RobotArm_URDF')), box(byName('I2_BufferRack'))) && !boxesOverlap(box(byName('I2_RobotArm_URDF')), conv), 'I2: robot footprint clears the rack and conveyor');
  } else if (entry.id === 'S1') {
    const ribbon = byName('S1_ProteinRibbon');
    const res = ribbon.userData.residues as Obj[];
    assert(res.length === 22 && res.filter((r) => r.ss === 'helix').length === 10 && res.filter((r) => r.ss === 'sheet').length === 8, 'S1: 22 residues with helix/coil/sheet assignments');
    const lig = byName('S1_HetatmLigand');
    const lg = gNode('S1_HetatmLigand');
    assert(lg?.extras?.recordType === 'HETATM' && lg?.extras?.atoms?.length === 7, 'S1: HETATM ligand exports per-atom names/serials');
    const ligAtomsNode = gNode('S1_HetatmLigand_ball-and-stick_Atoms');
    assert(
      Boolean(ligAtomsNode?.extensions?.EXT_mesh_gpu_instancing) &&
        Array.isArray(ligAtomsNode?.extras?.instanceIds) &&
        ligAtomsNode.extras.instanceIds[0] === 'A:LIG201:C1' &&
        ligAtomsNode.extras.instanceIds.length === 7,
      'S1: HETATM ligand exports instanced atoms with stable instanceIds for N10 picking',
    );
    const dims = parseDimensions(lig.userData.xr.dimensions)!;
    const p0 = dims.points[0];
    const angstrom = dist3(p0.from as number[], p0.to as number[]) * dims.scale * 1e10;
    assert(dims.unit === 'angstrom' && near(angstrom, 1.53, 0.005), `S1: C1-C2 callout reads 1.53 Å (got ${angstrom.toFixed(3)} Å)`);
    assert(!!gNode('S1_CalphaTrace') && gNode('S1_CalphaTrace').extras?.layer === 'trace' && gNode('S1_ProteinRibbon').extras?.layer === 'ribbon', 'S1: cartoon and C-alpha representations live on separate layers');
  } else if (entry.id === 'S2') {
    const pts = positions(byName('S2_ScalarIsosurface'));
    const cell = 2.0 / 16;
    const maxErr = Math.max(...pts.map((p) => Math.abs(Math.hypot(p[0], p[1], p[2]) - 0.6)));
    assert(pts.length > 100 && maxErr < cell * 0.5, `S2: isosurface vertices lie on the analytic sphere r = 0.6 (max err ${maxErr.toFixed(4)} < half cell ${(cell / 2).toFixed(4)})`);
    const isoNode = gNode('S2_ScalarIsosurface');
    assert(
      isoNode?.extras?.unit === 'm^2' &&
        Array.isArray(isoNode?.extras?.gridDims) &&
        isoNode.extras.gridDims[0] === 17 &&
        isoNode?.extras?.colormap === 'viridis',
      'S2: bounded-grid isosurface exports unit, gridDims, range, and colormap metadata',
    );
    const sPts = positions(byName('S2_Streamlines'));
    const radii = [0.3, 0.5, 0.8];
    const worst = Math.max(...sPts.map((p) => Math.min(...radii.map((r) => Math.abs(Math.hypot(p[0], p[1]) - r)))));
    assert(sPts.length > 100 && worst < 0.03, `S2: streamlines of v = (-y, x, 0) keep their seed radii (worst ${worst.toFixed(4)} m)`);
    const legend = byName('S2_ColormapLegend');
    const col = legend.geometry.attributes.color;
    assert(!!col && col.count > 2 && (col.getX(0) !== col.getX(col.count - 1) || col.getZ(0) !== col.getZ(col.count - 1)), 'S2: legend bar carries a colormap gradient');
  } else if (entry.id === 'N2') {
    const parts = ['N2_SoakingTub', 'N2_WalkInShower', 'N2_Toilet', 'N2_DoubleVanity', 'N2_DressingWardrobe', 'N2_Washer', 'N2_Dryer'];
    const boxes = parts.map((n) => box(byName(n)));
    const clashes: string[] = [];
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) if (boxesOverlap(boxes[i], boxes[j])) clashes.push(`${parts[i]}~${parts[j]}`);
    assert(clashes.length === 0, 'N2: no fixtures/furniture interpenetrate', clashes.join(', '));
    const outside = parts.filter((_, i) => boxes[i].min.x < -2.1 - 1e-3 || boxes[i].max.x > 2.1 + 1e-3 || boxes[i].min.z < -1.5 - 1e-3 || boxes[i].max.z > 1.5 + 1e-3);
    assert(outside.length === 0, 'N2: every fixture stays inside the room walls', outside.join(', '));
    const inter = new Set(gNodes.filter((n) => n.extras?.interactivity).map((n) => n.name));
    assert(inter.has('N2_WalkInShower_door') && inter.has('N2_Toilet_lid') && [...inter].some((n) => /^N2_DoubleVanity_.*drawer/.test(n)), 'N2: shower door, toilet lid, and vanity drawers are interactive');
    const variants = (glb.gltf.extensions?.KHR_materials_variants?.variants ?? []).map((v: Obj) => v.name);
    assert(variants.includes('WarmWalnut') && variants.includes('SageMatte'), `N2: finish variants exported (${variants.join(', ')})`);
    assert((glb.gltf.scenes?.[0]?.extras?.threeLive?.bookmarks?.length ?? 0) === 3, 'N2: 3 camera bookmarks exported');
    assert((glb.gltf.extensions?.KHR_lights_punctual?.lights?.length ?? 0) >= 1, 'N2: cove light exported as a punctual light');
  } else if (entry.id === 'L1') {
    const seenGeoms = new Set<unknown>();
    let uniqueVerts = 0;
    let meshCount = 0;
    scene.traverse((o: Obj) => {
      if (o.isMesh || o.isInstancedMesh) {
        meshCount++;
        if (o.geometry && !seenGeoms.has(o.geometry)) {
          seenGeoms.add(o.geometry);
          uniqueVerts += o.geometry.attributes?.position?.count ?? 0;
        }
      }
    });
    assert(uniqueVerts < 100000 && meshCount < 1000, `L1: within strict limits (${uniqueVerts} verts, ${meshCount} meshes)`);
    assert(
      gNode('L1_Terrain')?.extras?.xr?.navigable === 'walkable' &&
        gNode('L1_EntryPath')?.extras?.xr?.navigable === 'walkable',
      'L1: terrain and entry path export xr.navigable = walkable',
    );
    const treeIds = [
      ['L1_Tree_Spreading', 'tree/spreading'],
      ['L1_Tree_Oval', 'tree/oval'],
      ['L1_Tree_Columnar', 'tree/columnar'],
      ['L1_Tree_Conifer', 'tree/conifer'],
      ['L1_Tree_MultiStem', 'tree/multi-stem'],
      ['L1_Tree_Palm', 'tree/palm'],
    ];
    assert(
      treeIds.every(([n, id]) => gNode(n)?.extras?.asset?.id === id),
      'L1: all 6 trees carry userData.asset swap hooks matching their habit',
    );
  } else if (entry.id === 'F1') {
    const seenGeoms = new Set<unknown>();
    let uniqueVerts = 0;
    let meshCount = 0;
    scene.traverse((o: Obj) => {
      if (o.isMesh || o.isInstancedMesh) {
        meshCount++;
        if (o.geometry && !seenGeoms.has(o.geometry)) {
          seenGeoms.add(o.geometry);
          uniqueVerts += o.geometry.attributes?.position?.count ?? 0;
        }
      }
    });
    assert(uniqueVerts < 100000 && meshCount < 1000, `F1: within strict limits (${uniqueVerts} verts, ${meshCount} meshes)`);
    assert(
      gNode('F1_Sofa')?.extras?.asset?.id === 'furniture/sofa' &&
        gNode('F1_Sofa')?.extras?.clearance?.margins?.front === 0.9,
      'F1: sofa exports asset swap hook and architectural clearance box',
    );
    assert(
      gNode('F1_LivingRug')?.extras?.xr?.walkable === true,
      'F1: living rug exports walkable floor flag',
    );
    assert(
      Boolean(glb.gltf.extensions?.KHR_interactivity) &&
        Boolean(glb.gltf.extensionsUsed?.includes('EXT_mesh_gpu_instancing')),
      'F1: exports KHR_interactivity for rigs and EXT_mesh_gpu_instancing for dining chairs',
    );
  }
}

console.log(`\n=== domain_fixtures_n11_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
