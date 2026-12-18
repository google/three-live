/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Comprehensive audit & parity test suite for `kit-landscape`
 * (`THREE.Landscape`): all 6 geometry constructors, 2 instanced group helpers,
 * determinism, detail/triangle budgets, grounding & frames, `userData.asset`,
 * `userData.xr.navigable`, `TL210`/`TL211` option validation, self-contained
 * worker/Boa installer isolation, `landscapeSemanticPack`, and the `L1` front
 * yard fixture strict limits check.
 */

import * as assert from 'assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {AOBaker} from '../src/ao-baker';
import {parseGLB} from '../src/glb-utils';
import {installLandscapeKit, landscapeKitPlugin} from '../src/kit-landscape';
import {framesPlugin} from '../src/kits/frames';
import {
  landscapeSemanticPack,
  STANDARD_SEMANTIC_DOMAIN_PACKS,
} from '../src/kits/semantic-domain-types';
import {registerPlugin} from '../src/plugin';
import {proceduralPlugin} from '../src/plugins/procedural';
import {SemanticDocumentStore} from '../src/semantic-document';
import {
  clearAuthorDiagnostics,
  clearAuthorWarnings,
  getAuthorDiagnostics,
  getAuthorWarnings,
  THREE,
} from '../src/three-author';
import {generateUSDA, getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';

registerPlugin(framesPlugin);
registerPlugin(landscapeKitPlugin);

// tslint:disable-next-line:no-any Dynamic kit namespace on THREE proxy.
const T = THREE as any;
const L = T.Landscape;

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
  const pos = geom.attributes?.position;
  const norm = geom.attributes?.normal;
  const uv = geom.attributes?.uv;
  const idx = geom.index;
  check(Boolean(pos && pos.count >= 3), `${label}: has >= 3 vertices`);
  check(Boolean(norm && norm.count === pos.count), `${label}: normals match positions`);
  check(Boolean(uv && uv.count === pos.count), `${label}: UVs match positions`);
  check(Boolean(idx && idx.count >= 3 && idx.count % 3 === 0), `${label}: valid triangle index buffer`);
  let finite = true;
  let normUnit = true;
  for (let i = 0; i < pos.array.length; i++) {
    if (!Number.isFinite(pos.array[i])) {
      finite = false;
      break;
    }
  }
  for (let i = 0; i < norm.count; i++) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const len = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(len) || len < 0.9 || len > 1.1) {
      normUnit = false;
      break;
    }
  }
  check(finite, `${label}: all position floats are finite`);
  check(normUnit, `${label}: all normals are unit length`);
  let inRange = true;
  for (let i = 0; i < idx.count; i++) {
    const vi = idx.getX(i);
    if (vi < 0 || vi >= pos.count) {
      inRange = false;
      break;
    }
  }
  check(inRange, `${label}: all triangle indices in range`);
  check(Boolean(geom.userData?.frames?.base), `${label}: exposes userData.frames.base`);
  return {verts: pos.count, tris: idx.count / 3};
}

console.log('=== Running kit_landscape_test.ts (THREE.Landscape Kit Audit) ===');

// 1. Self-containment via Function.prototype.toString() (Worker / Boa realm safety)
{
  const fn = new Function(`return (${installLandscapeKit.toString()});`)();
  const isoReg: {authorNamespace?: Record<string, unknown>} = {};
  fn(THREE, isoReg);
  // tslint:disable-next-line:no-any
  const isoL = isoReg.authorNamespace?.Landscape as any;
  check(Boolean(isoL && typeof isoL.TreeGeometry === 'function' && typeof isoL.createTree === 'function'),
    'installLandscapeKit is 100% self-contained via Function.prototype.toString()');
  const g = new isoL.TerrainGeometry({width: 6, depth: 6, detail: 'low'});
  check(g.attributes.position.count > 16, 'Isolated installer builds valid TerrainGeometry');
}

// 2. TreeGeometry & createTree across all 6 habits + options + determinism + budgets
{
  const habits = ['spreading', 'oval', 'columnar', 'conifer', 'multi-stem', 'palm'] as const;
  for (const habit of habits) {
    const geom = new L.TreeGeometry({habit, seed: 42, detail: 'medium'});
    const stats = assertValidGeometry(geom, `TreeGeometry(${habit})`);
    check(stats.tris > 50, `TreeGeometry(${habit}) has > 50 triangles (${stats.tris})`);
    check(
      geom.userData?.asset?.id === `tree/${habit}` &&
        geom.userData?.asset?.fit === 'contain' &&
        geom.userData?.asset?.anchor === 'bottom',
      `TreeGeometry(${habit}) sets userData.asset = {id: 'tree/${habit}', fit: 'contain', anchor: 'bottom'}`,
    );
    check(
      Boolean(geom.userData?.frames?.trunkTop && geom.userData?.frames?.canopyCenter && geom.userData?.frames?.canopyTop),
      `TreeGeometry(${habit}) exposes trunkTop/canopyCenter/canopyTop frames`,
    );
    geom.computeBoundingBox();
    check(Math.abs(geom.boundingBox.min.y) < 0.05, `TreeGeometry(${habit}) grounded near y = 0 (minY=${geom.boundingBox.min.y.toFixed(3)})`);

    const grp = L.createTree({habit, seed: 42, detail: 'medium'});
    check(grp.userData?.asset?.id === `tree/${habit}`, `createTree(${habit}) sets userData.asset`);
    check(Boolean(grp.userData?.frames?.base), `createTree(${habit}) sets userData.frames.base`);
    let hasInstanced = false;
    // tslint:disable-next-line:no-any
    grp.traverse((o: any) => {
      if (o.isInstancedMesh && o.count > 0) hasInstanced = true;
    });
    check(hasInstanced, `createTree(${habit}) uses InstancedMesh for foliage`);
  }

  // Determinism: identical seed -> byte-identical positions; different seed -> distinct positions
  const tA = new L.TreeGeometry({habit: 'spreading', seed: 777, detail: 'low'});
  const tB = new L.TreeGeometry({habit: 'spreading', seed: 777, detail: 'low'});
  const tC = new L.TreeGeometry({habit: 'spreading', seed: 778, detail: 'low'});
  check(
    tA.attributes.position.array.length === tB.attributes.position.array.length &&
      Buffer.from(tA.attributes.position.array.buffer).equals(Buffer.from(tB.attributes.position.array.buffer)),
    'TreeGeometry is deterministic for identical seeds',
  );
  check(
    !Buffer.from(tA.attributes.position.array.buffer).equals(Buffer.from(tC.attributes.position.array.buffer)),
    'TreeGeometry varies cleanly across seeds',
  );

  // Crown clearHeight & prune
  const cleared = L.createTree({
    habit: 'spreading',
    height: 8,
    spread: 7,
    crown: {clearHeight: 3.2, prune: {maxX: 2.2, minX: -2.2}},
    seed: 12,
    detail: 'medium',
  });
  let maxLeafX = -Infinity;
  let minLeafY = Infinity;
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  // tslint:disable-next-line:no-any
  cleared.traverse((o: any) => {
    if (!o.isInstancedMesh) return;
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m);
      p.setFromMatrixPosition(m);
      if (p.x > maxLeafX) maxLeafX = p.x;
      if (p.y < minLeafY) minLeafY = p.y;
    }
  });
  check(minLeafY >= 3.15, `createTree crown.clearHeight lifts foliage >= 3.2m (minY=${minLeafY.toFixed(2)})`);
  check(maxLeafX <= 2.25, `createTree crown.prune clips foliage X <= 2.2m (maxX=${maxLeafX.toFixed(2)})`);

  // Real-world leaf proportions stay bounded on large trees (canopy scales via sprig count, not giant leaves)
  const smallOak = L.createTree({habit: 'spreading', height: 4.5, spread: 4.0, seed: 31, detail: 'medium'});
  const largeOak = L.createTree({habit: 'spreading', height: 14.0, spread: 13.0, seed: 31, detail: 'medium'});
  const inspectTreeSprigs = (grp: any) => {
    let count = 0;
    let maxScale = 0;
    let protoTris = 0;
    const mat4 = new THREE.Matrix4();
    const posV = new THREE.Vector3();
    const quatV = new THREE.Quaternion();
    const scaleV = new THREE.Vector3();
    grp.traverse((o: any) => {
      if (!o.isInstancedMesh) return;
      count += o.count;
      if (o.geometry?.index) protoTris = Math.max(protoTris, o.geometry.index.count / 3);
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, mat4);
        mat4.decompose(posV, quatV, scaleV);
        const s = Math.max(scaleV.x, scaleV.y, scaleV.z);
        if (s > maxScale) maxScale = s;
      }
    });
    return {count, maxScale, protoTris};
  };
  const smStats = inspectTreeSprigs(smallOak);
  const lgStats = inspectTreeSprigs(largeOak);
  check(
    lgStats.maxScale <= 1.65,
    `Large oak (spread=13m) keeps sprig scale bounded (maxScale=${lgStats.maxScale.toFixed(2)} <= 1.65)`,
  );
  check(
    lgStats.count > smStats.count * 1.4,
    `Large oak scales canopy volume by sprig count (large=${lgStats.count} > 1.4 * small=${smStats.count})`,
  );
  check(
    lgStats.protoTris >= 200,
    `Medium instanced broadleaf sprig has dense multi-leaflet prototype (${lgStats.protoTris} tris >= 200)`,
  );

  // Explicit crown.leafSize scales leaflet geometry cleanly (fine vs broad leaves)
  const fineLeafTree = L.createTree({
    habit: 'spreading',
    height: 10,
    spread: 9,
    crown: {leafSize: 0.08},
    seed: 17,
    detail: 'medium',
  });
  const broadLeafTree = L.createTree({
    habit: 'spreading',
    height: 10,
    spread: 9,
    crown: {leafSize: 0.36},
    seed: 17,
    detail: 'medium',
  });
  const protoExtent = (grp: any): number => {
    let ext = 0;
    grp.traverse((o: any) => {
      if (!o.isInstancedMesh || !o.geometry) return;
      o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      if (bb) {
        const dx = bb.max.x - bb.min.x;
        const dy = bb.max.y - bb.min.y;
        const dz = bb.max.z - bb.min.z;
        ext = Math.max(ext, Math.hypot(dx, dy, dz));
      }
    });
    return ext;
  };
  const fineExt = protoExtent(fineLeafTree);
  const broadExt = protoExtent(broadLeafTree);
  check(
    broadExt > fineExt * 1.12,
    `crown.leafSize controls broadleaf leaflet scale cleanly (broad=${broadExt.toFixed(3)} > fine=${fineExt.toFixed(3)})`,
  );

  // Custom named-object limbs + foliage: false
  const bareCustom = new L.TreeGeometry({
    habit: 'spreading',
    foliage: false,
    limbs: [
      {azimuthDeg: 0, elevationDeg: 35, length: 3.0},
      {azimuthDeg: 120, elevationDeg: 40, length: 2.8},
      {azimuthDeg: 240, elevationDeg: 30, length: 3.2},
    ],
    seed: 5,
    detail: 'low',
  });
  assertValidGeometry(bareCustom, 'TreeGeometry(custom limbs, foliage=false)');
  check(bareCustom.groups.length === 1, 'TreeGeometry(foliage=false) emits only bark material group');

  // Detail scaling + maxTriangles cap
  const tLow = new L.TreeGeometry({habit: 'oval', detail: 'low', seed: 9});
  const tHigh = new L.TreeGeometry({habit: 'oval', detail: 'high', seed: 9});
  check(tLow.index.count < tHigh.index.count, `TreeGeometry detail low (${tLow.index.count / 3} tris) < high (${tHigh.index.count / 3} tris)`);

  const tCapped = new L.TreeGeometry({habit: 'spreading', detail: 'high', maxTriangles: 700, seed: 9});
  assertValidGeometry(tCapped, 'TreeGeometry(maxTriangles=700)');
  check(tCapped.index.count / 3 <= 750, `TreeGeometry honors maxTriangles cap (${tCapped.index.count / 3} tris)`);
}

// 3. PlantGeometry & createPlantPatch across all 4 kinds
{
  const kinds = ['shrub', 'grass', 'fern', 'groundcover'] as const;
  for (const kind of kinds) {
    const geom = new L.PlantGeometry({kind, seed: 11, detail: 'medium'});
    assertValidGeometry(geom, `PlantGeometry(${kind})`);
    check(
      geom.userData?.asset?.id === `plant/${kind}` &&
        geom.userData?.asset?.fit === 'contain' &&
        geom.userData?.asset?.anchor === 'bottom',
      `PlantGeometry(${kind}) sets userData.asset`,
    );
    geom.computeBoundingBox();
    check(geom.boundingBox.min.y >= -0.05 && geom.boundingBox.max.y > 0.05,
      `PlantGeometry(${kind}) grounded cleanly [${geom.boundingBox.min.y.toFixed(3)}, ${geom.boundingBox.max.y.toFixed(3)}]`);
  }

  // Polygon patch with elevationFn
  const polyPatch = L.createPlantPatch({
    kind: 'fern',
    polygon: [[-2, -1], [2, -1], [2, 1], [-2, 1]],
    count: 14,
    elevationFn: (x: number, z: number) => 0.5 + 0.1 * x + 0.05 * z,
    seed: 21,
    detail: 'medium',
  });
  check(polyPatch.userData?.asset?.id === 'plant/fern', 'createPlantPatch sets userData.asset');
  let instTotal = 0;
  let allInside = true;
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  // tslint:disable-next-line:no-any
  polyPatch.traverse((o: any) => {
    if (!o.isInstancedMesh) return;
    instTotal += o.count;
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m);
      p.setFromMatrixPosition(m);
      const expectedY = 0.5 + 0.1 * p.x + 0.05 * p.z;
      if (p.x < -2.01 || p.x > 2.01 || p.z < -1.01 || p.z > 1.01 || Math.abs(p.y - expectedY) > 1e-3) {
        allInside = false;
      }
    }
  });
  check(instTotal >= 1 && instTotal <= 14, `createPlantPatch(polygon) instantiated ${instTotal} plants`);
  check(allInside, 'createPlantPatch(polygon) keeps all instances inside polygon and on elevationFn');
}

// 4. TerrainGeometry (heights, gradePoints, elevationFn, skirt, walkable, +Y normals)
{
  const tgGrade = new L.TerrainGeometry({
    width: 10,
    depth: 10,
    segmentsX: 10,
    segmentsZ: 10,
    gradePoints: [
      [-5, 0, -5],
      [5, 2, -5],
      [-5, 0, 5],
      [5, 2, 5],
    ],
    skirtDepth: 0.5,
  });
  assertValidGeometry(tgGrade, 'TerrainGeometry(gradePoints)');
  check(tgGrade.userData?.xr?.navigable === 'walkable', 'TerrainGeometry marks userData.xr.navigable = walkable');
  check(tgGrade.groups.length === 2, 'TerrainGeometry with skirtDepth > 0 emits 2 material groups');
  // Verify top surface vertices have +Y normals
  const topVerts = 11 * 11;
  let allUp = true;
  for (let i = 0; i < topVerts; i++) {
    if (tgGrade.attributes.normal.getY(i) <= 0.5) {
      allUp = false;
      break;
    }
  }
  check(allUp, 'TerrainGeometry top surface normals point outward (+Y)');

  const tg2D = new L.TerrainGeometry({
    width: 8,
    depth: 8,
    heights: [
      [0, 0.5, 1.0],
      [0, 0.5, 1.0],
      [0, 0.5, 1.0],
    ],
    skirtDepth: 0,
    detail: 'low',
  });
  assertValidGeometry(tg2D, 'TerrainGeometry(2D heights, no skirt)');
  check(tg2D.groups.length === 1, 'TerrainGeometry(skirtDepth=0) emits 1 material group');

  const tgCapped = new L.TerrainGeometry({width: 20, depth: 20, detail: 'high', maxTriangles: 200});
  assertValidGeometry(tgCapped, 'TerrainGeometry(maxTriangles=200)');
  check(tgCapped.index.count / 3 <= 240, `TerrainGeometry respects maxTriangles (${tgCapped.index.count / 3} tris)`);
}

// 5. RetainingWallGeometry
{
  const wall = new L.RetainingWallGeometry({
    path: [[-4, 0, 0], [0, 0.2, 0.8], [4, 0.4, 0]],
    height: [0.8, 1.2, 0.8],
    thickness: 0.3,
    coping: true,
    footingDepth: 0,
  });
  assertValidGeometry(wall, 'RetainingWallGeometry(coping)');
  check(wall.groups.length === 2, 'RetainingWallGeometry(coping=true) emits wall + coping groups');
  wall.computeBoundingBox();
  check(Math.abs(wall.boundingBox.min.y) < 1e-4, `RetainingWallGeometry grounded at y=0 (minY=${wall.boundingBox.min.y})`);

  const wallNoCoping = new L.RetainingWallGeometry({path: [[-2, 0], [2, 0]], coping: false});
  assertValidGeometry(wallNoCoping, 'RetainingWallGeometry(coping=false)');
  check(wallNoCoping.groups.length === 1, 'RetainingWallGeometry(coping=false) emits 1 group');
}

// 6. PathGeometry
{
  const pathCurb = new L.PathGeometry({
    path: [[0, 0, -4], [0.5, 0.3, 0], [0, 0.7, 4]],
    width: [1.8, 1.4, 2.0],
    thickness: 0.08,
    crown: 0.02,
    curb: true,
  });
  assertValidGeometry(pathCurb, 'PathGeometry(curb+crown)');
  check(pathCurb.groups.length === 2, 'PathGeometry(curb=true) emits surface + curb groups');
  check(pathCurb.userData?.xr?.navigable === 'walkable', 'PathGeometry marks userData.xr.navigable = walkable');
  pathCurb.computeBoundingBox();
  check(Math.abs(pathCurb.boundingBox.min.y) < 1e-4, `PathGeometry grounded at y=0 (minY=${pathCurb.boundingBox.min.y})`);
}

// 7. FenceGeometry (all 3 styles x 2 grade modes)
{
  for (const style of ['board', 'shiplap', 'picket'] as const) {
    for (const gradeMode of ['stepped', 'raked'] as const) {
      const fg = new L.FenceGeometry({
        path: [[-3, 0, 0], [0, 0.45, 0], [3, 0.9, 1.5]],
        style,
        gradeMode,
        detail: 'medium',
      });
      assertValidGeometry(fg, `FenceGeometry(${style}, ${gradeMode})`);
      fg.computeBoundingBox();
      check(Math.abs(fg.boundingBox.min.y) < 1e-4, `FenceGeometry(${style}, ${gradeMode}) grounded at y=0`);
    }
  }
  const fLow = new L.FenceGeometry({style: 'board', detail: 'low', maxTriangles: 150});
  assertValidGeometry(fLow, 'FenceGeometry(low, maxTriangles=150)');
}

// 8. Structured option validation (TL210 unknown key / bad enum; zero diags on valid options)
{
  clearAuthorDiagnostics();
  const sOk = new THREE.Scene();
  sOk.add(L.createTree({habit: 'conifer', seed: 3, detail: 'low'}));
  sOk.add(L.createPlantPatch({kind: 'grass', radius: 1, count: 4, seed: 3, detail: 'low'}));
  sOk.add(new THREE.Mesh(new L.TerrainGeometry({width: 6, depth: 6, detail: 'low'}), new THREE.MeshStandardMaterial()));
  sOk.add(new THREE.Mesh(new L.RetainingWallGeometry({}), new THREE.MeshStandardMaterial()));
  sOk.add(new THREE.Mesh(new L.PathGeometry({}), new THREE.MeshStandardMaterial()));
  sOk.add(new THREE.Mesh(new L.FenceGeometry({}), new THREE.MeshStandardMaterial()));
  sceneToGLB(sOk);
  const okDiags = [
    ...getAuthorDiagnostics(),
    ...getLastConversionDiagnostics(),
  ].filter((d) => d.code === 'TL210' || d.code === 'TL211');
  check(okDiags.length === 0, 'Valid landscape options emit zero TL210/TL211 diagnostics', JSON.stringify(okDiags));

  clearAuthorDiagnostics();
  const sBad = new THREE.Scene();
  sBad.add(
    new THREE.Mesh(
      new L.TreeGeometry({habit: 'oak-invalid', bogusOpt: 123, detail: 'low'}),
      new THREE.MeshStandardMaterial(),
    ),
  );
  sceneToGLB(sBad);
  const badDiags = [
    ...getAuthorDiagnostics(),
    ...getLastConversionDiagnostics(),
  ];
  check(badDiags.some((d) => d.code === 'TL210'), 'Unknown TreeGeometry option emits TL210');
  check(badDiags.some((d) => d.code === 'TL211'), 'Invalid TreeGeometry habit enum emits TL211');
}

// 9. Pluggable Semantic Domain Pack (`landscape.tree`, `landscape.plantPatch`, `landscape.terrain`)
{
  check(
    STANDARD_SEMANTIC_DOMAIN_PACKS.some((p) => p.name === 'landscape'),
    'STANDARD_SEMANTIC_DOMAIN_PACKS includes landscapeSemanticPack',
  );
  const store = new SemanticDocumentStore('land_doc', {domainPacks: [landscapeSemanticPack]});
  const types = store.listTypes();
  check(
    types.includes('landscape.tree') &&
      types.includes('landscape.plantPatch') &&
      types.includes('landscape.terrain'),
    'landscapeSemanticPack registers landscape.tree, landscape.plantPatch, landscape.terrain',
  );
  const tx = store.apply({
    baseRevision: 0,
    ops: [
      {op: 'addNode', node: {id: 'yard', type: 'landscape.terrain', props: {width: 14, depth: 12, detail: 'low'}}},
      {op: 'addNode', node: {id: 'oak', type: 'landscape.tree', props: {habit: 'spreading', height: 7.5, seed: 7, detail: 'low'}, transform: {position: [-2, 0, -1]}}},
      {op: 'addNode', node: {id: 'ferns', type: 'landscape.plantPatch', props: {kind: 'fern', radius: 1.5, count: 6, seed: 9, detail: 'low'}, transform: {position: [2, 0, 1]}}},
    ],
  });
  check(tx.ok, 'SemanticDocumentStore accepts landscape nodes', tx.error ?? '');
  const script = store.toScript();
  check(
    script.includes('THREE.Landscape.createTree') &&
      script.includes('THREE.Landscape.createPlantPatch') &&
      script.includes('THREE.Landscape.TerrainGeometry'),
    'landscape semantic pack emits expected THREE.Landscape script calls',
  );
  const builtScene = store.buildScene(THREE);
  const builtGlb = sceneToGLB(builtScene);
  check(builtGlb.byteLength > 1000, `Semantic landscape buildScene exports valid GLB (${builtGlb.byteLength} B)`);

  // Also execute emitted script and export to GLB
  const scriptScene = new THREE.Scene();
  new Function('THREE', 'scene', script)(THREE, scriptScene);
  const scriptGlb = sceneToGLB(scriptScene);
  const parsed = parseGLB(scriptGlb.buffer.slice(scriptGlb.byteOffset, scriptGlb.byteOffset + scriptGlb.byteLength));
  const nodeNames = (parsed.gltf.nodes ?? []).map((n: {name?: string}) => n.name);
  check(
    nodeNames.includes('yard') && nodeNames.includes('oak') && nodeNames.includes('ferns'),
    'Emitted landscape semantic script compiles all 3 semantic nodes into GLB',
  );
}

// 10. L1 Front Yard Fixture strict scene limits (100k unique verts / 1,000 meshes) at detail: 'medium'
{
  let repoRoot = __dirname;
  while (!fs.existsSync(path.join(repoRoot, 'evals/fixtures/l1_front_yard.js'))) {
    const parent = path.dirname(repoRoot);
    if (parent === repoRoot) break;
    repoRoot = parent;
  }
  const src = fs.readFileSync(path.join(repoRoot, 'evals/fixtures/l1_front_yard.js'), 'utf8');
  clearAuthorWarnings();
  clearAuthorDiagnostics();
  const scene = new THREE.Scene();
  new Function('THREE', 'scene', src)(THREE, scene);
  const warnings = getAuthorWarnings();
  check(warnings.length === 0, 'L1 front yard fixture compiles with zero author warnings', warnings.join('; '));

  const seenGeoms = new Set<unknown>();
  let uniqueVerts = 0;
  let meshCount = 0;
  let instancedMeshes = 0;
  // tslint:disable-next-line:no-any
  scene.traverse((o: any) => {
    if (o.isMesh || o.isInstancedMesh) {
      meshCount++;
      if (o.isInstancedMesh) instancedMeshes++;
      if (o.geometry && !seenGeoms.has(o.geometry)) {
        seenGeoms.add(o.geometry);
        uniqueVerts += o.geometry.attributes?.position?.count ?? 0;
      }
    }
  });
  check(
    uniqueVerts < 100000,
    `L1 front yard (6 trees + 4 plant patches + grading, detail=medium) stays well within 100k vertex limit (${uniqueVerts} unique verts)`,
  );
  check(
    meshCount < 1000,
    `L1 front yard stays well within 1,000 mesh limit (${meshCount} meshes, ${instancedMeshes} InstancedMeshes)`,
  );
  const glb = sceneToGLB(scene);
  check(glb.byteLength > 4000, `L1 front yard exports valid GLB (${glb.byteLength} B)`);
  console.log(`   ℹ️  L1 Front Yard metrics: ${uniqueVerts} unique verts, ${meshCount} meshes (${instancedMeshes} instanced), ${glb.byteLength} B GLB`);
}

// 11. Adversarial edge-case regressions (short fence bay, disjoint prune, null array entries, empty foliage[], limb gnarl, odd terrain center, high-detail curve subdivision)
{
  // Short fence segment (< postSize) must not create inverted panels
  const shortFence = new L.FenceGeometry({
    path: [[0, 0, 0], [0.04, 0, 0], [2.4, 0, 0]],
    style: 'board',
    postSize: 0.1,
  });
  assertValidGeometry(shortFence, 'FenceGeometry(short segment < postSize)');
  shortFence.computeBoundingBox();
  check(shortFence.boundingBox.min.x >= -0.06, `Short fence segment does not protrude inverted (${shortFence.boundingBox.min.x.toFixed(3)})`);

  // Stepped fence on slope has zero degenerate triangles
  const slopedStepped = new L.FenceGeometry({
    path: [[0, 0, 0], [2.4, 0.8, 0], [4.8, 0.1, 0]],
    style: 'shiplap',
    gradeMode: 'stepped',
  });
  assertValidGeometry(slopedStepped, 'FenceGeometry(stepped sloped prism)');
  {
    const pos = slopedStepped.attributes.position;
    const idx = slopedStepped.index;
    let degen = 0;
    for (let i = 0; i < idx.count; i += 3) {
      const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
      const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
      const abx = pos.getX(b) - ax, aby = pos.getY(b) - ay, abz = pos.getZ(b) - az;
      const acx = pos.getX(c) - ax, acy = pos.getY(c) - ay, acz = pos.getZ(c) - az;
      const cx = aby * acz - abz * acy;
      const cy = abz * acx - abx * acz;
      const cz = abx * acy - aby * acx;
      if (Math.hypot(cx, cy, cz) < 1e-9) degen++;
    }
    check(degen === 0, `Stepped sloped fence emits zero degenerate triangles (got ${degen})`);
  }

  // Disjoint crown.prune box must prune branches cleanly, not stretch them to x=100
  const disjointPrune = new L.TreeGeometry({
    habit: 'spreading',
    crown: {prune: {minX: 100, maxX: 101}},
    seed: 1,
    detail: 'low',
  });
  assertValidGeometry(disjointPrune, 'TreeGeometry(disjoint prune box)');
  disjointPrune.computeBoundingBox();
  check(disjointPrune.boundingBox.max.x < 10, `Disjoint prune does not stretch tree to x=100 (maxX=${disjointPrune.boundingBox.max.x.toFixed(2)})`);

  // Malformed null array elements must not throw
  let malformedThrew = false;
  try {
    new L.TreeGeometry({limbs: [null, {azimuthDeg: 0, elevationDeg: 30, length: 2.5}], detail: 'low'});
    L.createPlantPatch({polygon: [[0, 0], null, [2, 0], [2, 2]], detail: 'low'});
    new L.TerrainGeometry({heights: [[0, 1], null, [1, 2]], detail: 'low'});
    new L.TerrainGeometry({gradePoints: [[0, 1, 0], null], detail: 'low'});
  } catch {
    malformedThrew = true;
  }
  check(!malformedThrew, 'Malformed null elements in limbs/polygon/heights/gradePoints never throw');

  // Empty materials.foliage: [] falls back to valid default materials
  const emptyFolTree = L.createTree({habit: 'oval', detail: 'low'}, {foliage: []});
  const emptyFolPatch = L.createPlantPatch({kind: 'shrub', count: 3, detail: 'low'}, {foliage: []});
  let hasUndefinedMat = false;
  // tslint:disable-next-line:no-any
  for (const grp of [emptyFolTree, emptyFolPatch]) {
    grp.traverse((o: any) => {
      if (o.isMesh || o.isInstancedMesh) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        if (mats.some((mm: unknown) => !mm)) hasUndefinedMat = true;
      }
    });
  }
  check(!hasUndefinedMat, 'Empty materials.foliage=[] falls back to default materials cleanly');

  // TreeLimbSpec.gnarl actually affects limb curvature
  const g0 = new L.TreeGeometry({
    foliage: false,
    limbs: [{azimuthDeg: 0, elevationDeg: 25, length: 3.0, gnarl: 0}],
    gnarl: 0,
    seed: 5,
    detail: 'low',
  });
  const g1 = new L.TreeGeometry({
    foliage: false,
    limbs: [{azimuthDeg: 0, elevationDeg: 25, length: 3.0, gnarl: 1}],
    gnarl: 0,
    seed: 5,
    detail: 'low',
  });
  check(
    !Buffer.from(g0.attributes.position.array.buffer).equals(Buffer.from(g1.attributes.position.array.buffer)),
    'TreeLimbSpec.gnarl varies limb geometry cleanly',
  );

  // Odd-segment TerrainGeometry computes exact center frame height at (0, 0)
  const oddTerrain = new L.TerrainGeometry({
    width: 10,
    depth: 10,
    segmentsX: 1,
    segmentsZ: 1,
    heights: [[0, 2], [0, 2]],
  });
  check(
    Math.abs(oddTerrain.userData.frames.base.position[1] - 1.0) < 1e-4,
    `TerrainGeometry(1x1) frames.base uses interpolated center Y=1.0 (got ${oddTerrain.userData.frames.base.position[1]})`,
  );

  // High-detail curved wall & path subdivide smoothly
  const wallMed = new L.RetainingWallGeometry({path: [[-3, 0, 0], [0, 0, 1], [3, 0, 0]], detail: 'medium'});
  const wallHigh = new L.RetainingWallGeometry({path: [[-3, 0, 0], [0, 0, 1], [3, 0, 0]], detail: 'high'});
  check(wallHigh.index.count > wallMed.index.count, 'RetainingWallGeometry detail=high subdivides curved polylines');
}

// =========================================================================
// 11. Phase 1b: base normals, materialSlots + Landscape.materials(),
//     vertical opaque shiplap / postSide / postEmbedDepth / skirtHeight,
//     and createTree crown.clearZones + clipped limb tip taper
// =========================================================================
{
  // 11a. Base frame normals are [0, -1, 0] and materialSlots match geometry.groups
  const allLandscapeGeoms = [
    {label: 'TreeGeometry', g: new L.TreeGeometry({detail: 'low'}), expectedSlots: ['bark', 'foliage']},
    {label: 'PlantGeometry(shrub)', g: new L.PlantGeometry({kind: 'shrub', detail: 'low'}), expectedSlots: ['foliage', 'bark']},
    {label: 'PlantGeometry(fern)', g: new L.PlantGeometry({kind: 'fern', detail: 'low'}), expectedSlots: ['foliage']},
    {label: 'TerrainGeometry', g: new L.TerrainGeometry({width: 6, depth: 6, detail: 'low'}), expectedSlots: ['surface', 'skirt']},
    {label: 'RetainingWallGeometry', g: new L.RetainingWallGeometry({path: [[0, 0, 0], [4, 0, 0]], detail: 'low'}), expectedSlots: ['wall', 'coping']},
    {label: 'PathGeometry', g: new L.PathGeometry({path: [[0, 0, 0], [0, 0, 4]], curb: true, detail: 'low'}), expectedSlots: ['surface', 'curb']},
    {label: 'FenceGeometry(default)', g: new L.FenceGeometry({path: [[0, 0, 0], [4, 0, 0]], detail: 'low'}), expectedSlots: ['boards', 'posts']},
  ];
  for (const {label, g, expectedSlots} of allLandscapeGeoms) {
    const base = g.userData?.frames?.base;
    check(
      Array.isArray(base?.normal) && base.normal[0] === 0 && base.normal[1] === -1 && base.normal[2] === 0,
      `${label} base.normal is [0, -1, 0]`,
      JSON.stringify(base?.normal),
    );
    check(
      JSON.stringify(g.userData?.materialSlots) === JSON.stringify(expectedSlots),
      `${label} userData.materialSlots === ${JSON.stringify(expectedSlots)}`,
      JSON.stringify(g.userData?.materialSlots),
    );
  }

  // Group helpers also have base.normal = [0, -1, 0] and attach upright via Frames.attach
  const treeGrp = L.createTree({habit: 'spreading', detail: 'low'});
  const patchGrp = L.createPlantPatch({kind: 'grass', count: 4, detail: 'low'});
  check(
    JSON.stringify(treeGrp.userData?.frames?.base?.normal) === JSON.stringify([0, -1, 0]),
    'createTree base.normal is [0, -1, 0]',
  );
  check(
    JSON.stringify(patchGrp.userData?.frames?.base?.normal) === JSON.stringify([0, -1, 0]),
    'createPlantPatch base.normal is [0, -1, 0]',
  );
  const groundProxy = new T.Object3D();
  groundProxy.userData.frames = {top: {position: [1, 0.5, -2], normal: [0, 1, 0], up: [0, 0, 1]}};
  T.Frames.attach(treeGrp, 'base', groundProxy, 'top');
  const treeUp = new T.Vector3(0, 1, 0).applyQuaternion(treeGrp.quaternion);
  check(treeUp.y > 0.999, `Frames.attach(tree, 'base', ground, 'top') keeps tree upright (up.y=${treeUp.y})`);

  // 11b. THREE.Landscape.materials(geo, spec) maps named slots cleanly
  check(typeof L.materials === 'function', 'THREE.Landscape.materials is exported');
  const customBoards = new T.MeshStandardMaterial({color: 0x8b6b4a, roughness: 0.8});
  const customPosts = new T.MeshStandardMaterial({color: 0x2c2e30, roughness: 0.6});
  const customSkirt = new T.MeshStandardMaterial({color: 0x5c4835, roughness: 0.85});
  const customBacking = new T.MeshStandardMaterial({color: 0x1a1816, roughness: 0.95});
  const vFence = new L.FenceGeometry({
    path: [[0, 0, 0], [6, 0.9, 0]],
    style: 'shiplap',
    orientation: 'vertical',
    gradeMode: 'stepped',
    postSide: 'back',
    postEmbedDepth: 0.35,
    skirtHeight: 0.16,
    height: 1.8,
    postSpacing: 2.0,
    detail: 'medium',
  });
  assertValidGeometry(vFence, 'FenceGeometry(vertical-shiplap-back-skirt)');
  check(
    JSON.stringify(vFence.userData?.materialSlots) === JSON.stringify(['boards', 'posts', 'skirt', 'backing']),
    'FenceGeometry shiplap with skirtHeight exposes 4 materialSlots [boards, posts, skirt, backing]',
    JSON.stringify(vFence.userData?.materialSlots),
  );
  check(vFence.groups.length === 4, `FenceGeometry shiplap with skirtHeight has 4 groups (got ${vFence.groups.length})`);
  // When 'backing' is omitted, Landscape.materials() defaults it to 'posts' for backwards compatibility.
  const mappedMats = L.materials(vFence, {boards: customBoards, posts: customPosts, skirt: customSkirt});
  check(
    Array.isArray(mappedMats) &&
      mappedMats.length === 4 &&
      mappedMats[0] === customBoards &&
      mappedMats[1] === customPosts &&
      mappedMats[2] === customSkirt &&
      mappedMats[3] === customPosts,
    'THREE.Landscape.materials defaults omitted shiplap backing slot to posts material',
  );
  // Explicit 'backing' material maps independently to group 3 (shadow groove).
  const backingMats = L.materials(vFence, {
    boards: customBoards,
    posts: customPosts,
    skirt: customSkirt,
    backing: customBacking,
  });
  check(
    Array.isArray(backingMats) && backingMats.length === 4 && backingMats[3] === customBacking,
    'THREE.Landscape.materials assigns explicit backing material to shiplap groove slot',
  );
  // Positional 3-element array [boards, posts, skirt] defaults 4th backing slot to posts (index 1).
  const posArrMats = L.materials(vFence, [customBoards, customPosts, customSkirt]);
  check(
    Array.isArray(posArrMats) && posArrMats.length === 4 && posArrMats[3] === customPosts,
    'THREE.Landscape.materials positional array defaults omitted backing to posts',
  );
  // Horizontal shiplap without skirt exposes ['boards', 'posts', 'backing'] (3 groups)
  const hShiplap = new L.FenceGeometry({path: [[0, 0, 0], [4, 0, 0]], style: 'shiplap', detail: 'medium'});
  check(
    JSON.stringify(hShiplap.userData?.materialSlots) === JSON.stringify(['boards', 'posts', 'backing']) &&
      hShiplap.groups.length === 3,
    'Horizontal shiplap FenceGeometry exposes 3 materialSlots [boards, posts, backing]',
  );
  // Verify shiplap 'backing' slot ONLY contains the board-facing groove face (2 tris/bay),
  // leaving the neighbor-facing back face and all 4 edges in group 0 ('boards').
  for (const orient of ['vertical', 'horizontal'] as const) {
    for (const postSide of ['back', 'front', 'center'] as const) {
      const f = new L.FenceGeometry({
        path: [[0, 0, 0], [4, 0, 0]], // +X => bay.az = (0, 0, +1), 2 bays at postSpacing=2
        style: 'shiplap',
        orientation: orient,
        postSide,
        height: 1.8,
        thickness: 0.04,
        postSpacing: 2.0,
        detail: 'medium',
      });
      const slots: string[] = f.userData?.materialSlots ?? [];
      const backingIdx = slots.indexOf('backing');
      const backingGrp = f.groups.find((g: any) => g.materialIndex === backingIdx);
      const boardsGrp = f.groups.find((g: any) => g.materialIndex === 0);
      const posArr = f.attributes.position.array as Float32Array;
      const idxArr = f.index.array as Uint16Array | Uint32Array;
      const cleanSign = postSide === 'front' ? -1 : 1;
      const expectedBackingTris = 2 * 2; // 1 groove quad (2 tris) per bay * 2 bays
      let allFaceBoards = true;
      let grooveZ = NaN;
      for (let t = 0; t < backingGrp.count; t += 3) {
        const i0 = idxArr[backingGrp.start + t] * 3;
        const i1 = idxArr[backingGrp.start + t + 1] * 3;
        const i2 = idxArr[backingGrp.start + t + 2] * 3;
        grooveZ = (posArr[i0 + 2] + posArr[i1 + 2] + posArr[i2 + 2]) / 3;
        const e1x = posArr[i1] - posArr[i0], e1y = posArr[i1 + 1] - posArr[i0 + 1], e1z = posArr[i1 + 2] - posArr[i0 + 2];
        const e2x = posArr[i2] - posArr[i0], e2y = posArr[i2 + 1] - posArr[i0 + 1], e2z = posArr[i2 + 2] - posArr[i0 + 2];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-8 || (nz / nl) * cleanSign < 0.99) allFaceBoards = false;
      }
      // Verify the neighbor-facing back face of the backing panel (2 * backHT behind groove face)
      // is emitted in group 0 (boards), NOT in 'backing'.
      const expectedOuterBackZ = grooveZ - cleanSign * (2 * 0.04 * 0.22);
      let backFaceInBoardsTris = 0;
      for (let t = 0; t < boardsGrp.count; t += 3) {
        const i0 = idxArr[boardsGrp.start + t] * 3;
        const i1 = idxArr[boardsGrp.start + t + 1] * 3;
        const i2 = idxArr[boardsGrp.start + t + 2] * 3;
        const zAvg = (posArr[i0 + 2] + posArr[i1 + 2] + posArr[i2 + 2]) / 3;
        if (Math.abs(zAvg - expectedOuterBackZ) > 0.002) continue;
        const e1x = posArr[i1] - posArr[i0], e1y = posArr[i1 + 1] - posArr[i0 + 1], e1z = posArr[i1 + 2] - posArr[i0 + 2];
        const e2x = posArr[i2] - posArr[i0], e2y = posArr[i2 + 1] - posArr[i0 + 1], e2z = posArr[i2 + 2] - posArr[i0 + 2];
        const nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, nz);
        if (nl > 1e-8 && (nz / nl) * -cleanSign > 0.99) backFaceInBoardsTris++;
      }
      check(
        backingGrp &&
          backingGrp.count === expectedBackingTris * 3 &&
          allFaceBoards &&
          backFaceInBoardsTris === expectedBackingTris,
        `Shiplap (${orient}, postSide=${postSide}) puts only board-facing groove face in backing (tris=${backingGrp?.count / 3}) and neighbor-facing back face in boards (tris=${backFaceInBoardsTris})`,
      );
    }
  }
  // Also verify raked vertical shiplap with skirtHeight + detail:'low' keeps backing strictly 2 tris/bay facing boards.
  const rakedLow = new L.FenceGeometry({
    path: [[0, 0, 0], [4, 0.5, 0]],
    style: 'shiplap',
    orientation: 'vertical',
    postSide: 'back',
    gradeMode: 'raked',
    skirtHeight: 0.16,
    postSpacing: 2.0,
    detail: 'low',
  });
  const rlBacking = rakedLow.groups.find((g: any) => g.materialIndex === 3);
  check(
    rlBacking && rlBacking.count === 12,
    `Raked detail:low vertical shiplap with skirt emits exactly 4 backing groove tris (got ${rlBacking ? rlBacking.count / 3 : 0})`,
  );

  // Default fallback, hex color, CSS hex string (strict proxy safe), plain material options, & empty array
  const defaultMats = L.materials(vFence, {boards: 0x775533, posts: '#222222'});
  check(
    Array.isArray(defaultMats) && defaultMats.length === 4 && defaultMats[0].color.getHex() === 0x775533 && defaultMats[1].color.getHex() === 0x222222 && defaultMats[3].color.getHex() === 0x222222,
    'THREE.Landscape.materials supports hex colors, CSS strings (strict-proxy safe), and default slot fallbacks',
  );
  const singleOptsMats = L.materials(vFence, {color: 0x446633, roughness: 0.9});
  check(
    Array.isArray(singleOptsMats) && singleOptsMats.length === 4 && singleOptsMats[0].color.getHex() === 0x446633,
    'THREE.Landscape.materials handles plain {color, roughness} single-material options',
  );
  const emptyArrMats = L.materials(vFence, []);
  check(
    Array.isArray(emptyArrMats) && emptyArrMats.length === 4 && emptyArrMats[0].color.getHex() !== 0xffffff,
    'THREE.Landscape.materials([]) falls back to per-slot defaults instead of white',
  );

  // 90-degree corner vertical shiplap fence with postSide='back' keeps mitered corner post behind boards
  const cornerFence = new L.FenceGeometry({
    path: [[0, 0, 0], [4, 0, 0], [4, 0, 4]],
    style: 'shiplap',
    orientation: 'vertical',
    postSide: 'back',
    skirtHeight: 0.14,
    detail: 'medium',
  });
  assertValidGeometry(cornerFence, 'FenceGeometry(90deg-corner-vertical-shiplap)');

  // Verify postEmbedDepth extends fence below lowest grade y = 0
  vFence.computeBoundingBox();
  check(
    vFence.boundingBox.min.y <= -0.34,
    `FenceGeometry postEmbedDepth=0.35 embeds posts below y=0 (min.y=${vFence.boundingBox.min.y.toFixed(3)})`,
  );

  // Verify postSide='back' vs 'front' mirrors post/rail overhang on opposite Z sides
  const vFenceFront = new L.FenceGeometry({
    path: [[0, 0, 0], [6, 0.9, 0]],
    style: 'shiplap',
    orientation: 'vertical',
    gradeMode: 'stepped',
    postSide: 'front',
    postEmbedDepth: 0.35,
    skirtHeight: 0.16,
    height: 1.8,
    postSpacing: 2.0,
    detail: 'medium',
  });
  assertValidGeometry(vFenceFront, 'FenceGeometry(vertical-shiplap-front-skirt)');
  vFenceFront.computeBoundingBox();
  check(
    vFence.boundingBox.min.z < -vFence.boundingBox.max.z && vFenceFront.boundingBox.max.z > -vFenceFront.boundingBox.min.z,
    'FenceGeometry postSide=back extends toward -Z and postSide=front extends toward +Z',
    `back=[${vFence.boundingBox.min.z.toFixed(3)}, ${vFence.boundingBox.max.z.toFixed(3)}] front=[${vFenceFront.boundingBox.min.z.toFixed(3)}, ${vFenceFront.boundingBox.max.z.toFixed(3)}]`,
  );

  // Verify raked vertical shiplap + skirt + center postSide also builds cleanly
  const rakedVertFence = new L.FenceGeometry({
    path: [[0, 0, 0], [5, 0.8, 0]],
    style: 'shiplap',
    orientation: 'vertical',
    gradeMode: 'raked',
    postSide: 'center',
    skirtHeight: 0.14,
    detail: 'low',
  });
  assertValidGeometry(rakedVertFence, 'FenceGeometry(raked-vertical-shiplap)');
  check(rakedVertFence.groups.length === 4, 'Raked vertical shiplap with skirt has 4 groups (boards, posts, skirt, backing)');

  // Verify shiplap without skirt exposes 3 groups (boards, posts, backing), while non-shiplap keeps 2
  const noSkirtFence = new L.FenceGeometry({
    path: [[0, 0, 0], [4, 0, 0]],
    style: 'shiplap',
    orientation: 'vertical',
    detail: 'low',
  });
  assertValidGeometry(noSkirtFence, 'FenceGeometry(vertical-shiplap-no-skirt)');
  check(noSkirtFence.groups.length === 3, 'Vertical shiplap without skirt has 3 groups (boards, posts, backing)');
  const boardNoSkirtFence = new L.FenceGeometry({
    path: [[0, 0, 0], [4, 0, 0]],
    style: 'board',
    detail: 'low',
  });
  check(boardNoSkirtFence.groups.length === 2, 'Non-shiplap board fence without skirt keeps 2 groups');

  // Verify TL211 on invalid orientation / postSide
  clearAuthorDiagnostics();
  new L.FenceGeometry({path: [[0, 0, 0], [4, 0, 0]], orientation: 'diagonal', postSide: 'sideways'} as any);
  const fDiags = getAuthorDiagnostics();
  check(
    fDiags.filter((d) => d.code === 'TL211').length >= 2,
    'Invalid FenceGeometry orientation & postSide emit TL211 diagnostics',
  );
  clearAuthorDiagnostics();

  // 11b2. FenceGeometry doubleSided good-neighbor mode (shiplap H/V + board x front/back/center)
  {
    // Local watertight/winding/coplanar geometry auditor (matches kit_architecture_test.ts).
    // tslint:disable-next-line:no-any
    const auditFence = (geom: any, label: string) => {
      assertValidGeometry(geom, label);
      const pos = geom.attributes.position.array as Float32Array;
      const nrm = geom.attributes.normal.array as Float32Array;
      const idx = geom.index.array as Uint16Array | Uint32Array;
      const halfEdges = new Map<string, number>();
      const keyOf = (vi: number) =>
        `${Math.round(pos[vi * 3] * 1e5)},${Math.round(pos[vi * 3 + 1] * 1e5)},${Math.round(pos[vi * 3 + 2] * 1e5)}`;
      let zeroArea = 0;
      let flipped = 0;
      let signedVol6 = 0;
      interface ZFace { z: number; nz: number; x0: number; x1: number; y0: number; y1: number; pts: [number, number][]; }
      const zFaces: ZFace[] = [];
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t], b = idx[t + 1], c = idx[t + 2];
        const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
        const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
        const cx = pos[c * 3], cy = pos[c * 3 + 1], cz = pos[c * 3 + 2];
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        const fx = e1y * e2z - e1z * e2y;
        const fy = e1z * e2x - e1x * e2z;
        const fz = e1x * e2y - e1y * e2x;
        const fLen = Math.hypot(fx, fy, fz);
        if (fLen < 1e-10) {
          zeroArea++;
          continue;
        }
        const vnx = nrm[a * 3] + nrm[b * 3] + nrm[c * 3];
        const vny = nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1];
        const vnz = nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2];
        if (fx * vnx + fy * vny + fz * vnz <= 0.05 * fLen) flipped++;
        signedVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
        const ka = keyOf(a), kb = keyOf(b), kc = keyOf(c);
        for (const [u, v] of [[ka, kb], [kb, kc], [kc, ka]] as const) {
          const ek = `${u}|${v}`;
          halfEdges.set(ek, (halfEdges.get(ek) ?? 0) + 1);
        }
        // Track axis-aligned Z-facing triangles (for straight +X runs) to verify zero coplanar Z overlap.
        if (Math.abs(fz) / fLen > 0.999) {
          const pts: [number, number][] = fz > 0 ? [[ax, ay], [bx, by], [cx, cy]] : [[ax, ay], [cx, cy], [bx, by]];
          zFaces.push({
            z: (az + bz + cz) / 3,
            nz: fz > 0 ? 1 : -1,
            x0: Math.min(ax, bx, cx),
            x1: Math.max(ax, bx, cx),
            y0: Math.min(ay, by, cy),
            y1: Math.max(ay, by, cy),
            pts,
          });
        }
      }
      let unmatched = 0;
      for (const [ek, cnt] of halfEdges.entries()) {
        const sep = ek.indexOf('|');
        const rev = `${ek.slice(sep + 1)}|${ek.slice(0, sep)}`;
        if ((halfEdges.get(rev) ?? 0) !== cnt) unmatched += Math.abs(cnt - (halfEdges.get(rev) ?? 0));
      }
      // Exact 2D SAT interior overlap check on coplanar Z-facing triangles (same or opposite normal).
      const hasSepEdge = (t1: [number, number][], t2: [number, number][]) => {
        for (let e = 0; e < 3; e++) {
          const p = t1[e], q = t1[(e + 1) % 3];
          const dx = q[0] - p[0], dy = q[1] - p[1];
          const tol = 1e-4 * Math.hypot(dx, dy);
          if (
            dx * (t2[0][1] - p[1]) - dy * (t2[0][0] - p[0]) <= tol &&
            dx * (t2[1][1] - p[1]) - dy * (t2[1][0] - p[0]) <= tol &&
            dx * (t2[2][1] - p[1]) - dy * (t2[2][0] - p[0]) <= tol
          ) {
            return true;
          }
        }
        return false;
      };
      let coplanarOpp = 0;
      let coplanarSame = 0;
      for (let i = 0; i < zFaces.length; i++) {
        const fi = zFaces[i];
        for (let j = i + 1; j < zFaces.length; j++) {
          const fj = zFaces[j];
          if (Math.abs(fi.z - fj.z) > 1e-4) continue;
          if (fi.x1 <= fj.x0 + 1e-4 || fj.x1 <= fi.x0 + 1e-4 || fi.y1 <= fj.y0 + 1e-4 || fj.y1 <= fi.y0 + 1e-4) continue;
          if (hasSepEdge(fi.pts, fj.pts) || hasSepEdge(fj.pts, fi.pts)) continue;
          if (fi.nz !== fj.nz) coplanarOpp++;
          else coplanarSame++;
        }
      }
      check(
        zeroArea === 0 && flipped === 0 && unmatched === 0 && signedVol6 > 0 && coplanarOpp === 0 && coplanarSame === 0,
        `${label}: auditGeometry clean (0 degenerate, 0 flipped, 0 boundary, +vol, 0 coplanar Z overlap)`,
        `zeroArea=${zeroArea} flipped=${flipped} unmatched=${unmatched} vol=${(signedVol6 / 6).toFixed(4)} coplanarSame=${coplanarSame} coplanarOpp=${coplanarOpp}`,
      );
    };

    // tslint:disable-next-line:no-any
    const groupZBounds = (geom: any, matIdx: number): {minZ: number; maxZ: number; minY: number; maxY: number; tris: number} => {
      const grp = geom.groups.find((g: any) => g.materialIndex === matIdx);
      if (!grp) return {minZ: Infinity, maxZ: -Infinity, minY: Infinity, maxY: -Infinity, tris: 0};
      const pos = geom.attributes.position.array as Float32Array;
      const idx = geom.index.array as Uint16Array | Uint32Array;
      let minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let t = 0; t < grp.count; t++) {
        const vi = idx[grp.start + t] * 3;
        const y = pos[vi + 1], z = pos[vi + 2];
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      return {minZ, maxZ, minY, maxY, tris: grp.count / 3};
    };

    // 1. doubleSided: false is byte-identical to omitted
    const baseOpts = {
      path: [[0, 0, 0], [4, 0.4, 0]] as const,
      style: 'shiplap' as const,
      orientation: 'vertical' as const,
      postSide: 'back' as const,
      gradeMode: 'stepped' as const,
      skirtHeight: 0.16,
      thickness: 0.04,
      postSpacing: 2.0,
      detail: 'medium' as const,
    };
    const gOmitted = new L.FenceGeometry(baseOpts);
    const gFalse = new L.FenceGeometry({...baseOpts, doubleSided: false});
    const posEq =
      Buffer.from(gOmitted.attributes.position.array.buffer, gOmitted.attributes.position.array.byteOffset, gOmitted.attributes.position.array.byteLength)
        .equals(Buffer.from(gFalse.attributes.position.array.buffer, gFalse.attributes.position.array.byteOffset, gFalse.attributes.position.array.byteLength));
    const idxEq =
      Buffer.from(gOmitted.index.array.buffer, gOmitted.index.array.byteOffset, gOmitted.index.array.byteLength)
        .equals(Buffer.from(gFalse.index.array.buffer, gFalse.index.array.byteOffset, gFalse.index.array.byteLength));
    check(posEq && idxEq && JSON.stringify(gOmitted.groups) === JSON.stringify(gFalse.groups),
      'FenceGeometry doubleSided:false is byte-identical to omitted');

    // 2. Matrix: (shiplap vertical, shiplap horizontal, board) x (front, back, center)
    const variants: Array<{style: 'shiplap' | 'board'; orientation?: 'vertical' | 'horizontal'; topCap: boolean}> = [
      {style: 'shiplap', orientation: 'vertical', topCap: true},
      {style: 'shiplap', orientation: 'horizontal', topCap: true},
      {style: 'board', topCap: true},
    ];
    for (const v of variants) {
      for (const postSide of ['front', 'back', 'center'] as const) {
        const label = `doubleSided(${v.style}${v.orientation ? ':' + v.orientation : ''}, postSide=${postSide})`;
        clearAuthorDiagnostics();
        const opts = {
          path: [[0, 0, 0], [4, 0, 0]],
          style: v.style,
          ...(v.orientation ? {orientation: v.orientation} : {}),
          postSide,
          topCap: v.topCap,
          height: 1.8,
          postSize: 0.1,
          thickness: 0.04,
          postSpacing: 2.0,
          detail: 'medium',
        };
        const single = new L.FenceGeometry(opts);
        const dbl = new L.FenceGeometry({...opts, doubleSided: true});
        const dsDiags = getAuthorDiagnostics();
        check(dsDiags.length === 0 && !(dbl.__tlKitDiags?.length), `${label}: emits zero diagnostics`);
        auditFence(dbl, label);

        const sBoards = groupZBounds(single, 0);
        const dBoards = groupZBounds(dbl, 0);
        const sPosts = groupZBounds(single, 1);
        const dPosts = groupZBounds(dbl, 1);

        // Posts/rails/cap NOT duplicated
        check(dPosts.tris === sPosts.tris, `${label}: posts/rails/cap tri count matches single-sided (${dPosts.tris} === ${sPosts.tris})`);
        // Boards group doubles cleanly
        check(dBoards.tris === sBoards.tris * 2, `${label}: boards tri count doubles (${dBoards.tris} === ${sBoards.tris * 2})`);
        // Symmetric Z bounds around post centerline z=0, and top cap spans >= outer board faces on both sides
        dbl.computeBoundingBox();
        const bb = dbl.boundingBox;
        check(
          Math.abs(bb.min.z + bb.max.z) < 1e-5 && Math.abs(dBoards.minZ + dBoards.maxZ) < 1e-5,
          `${label}: symmetric Z bounds around z=0`,
          `bbox=[${bb.min.z.toFixed(4)}, ${bb.max.z.toFixed(4)}] boards=[${dBoards.minZ.toFixed(4)}, ${dBoards.maxZ.toFixed(4)}]`,
        );
        check(
          dPosts.minZ < dBoards.minZ - 0.005 && dPosts.maxZ > dBoards.maxZ + 0.005,
          `${label}: single widened top cap overhangs outer board faces on both +Z and -Z`,
          `cap=[${dPosts.minZ.toFixed(4)}, ${dPosts.maxZ.toFixed(4)}] boards=[${dBoards.minZ.toFixed(4)}, ${dBoards.maxZ.toFixed(4)}]`,
        );

        // For shiplap: backing group has outward +Z AND -Z groove faces with strict Z separation
        if (v.style === 'shiplap') {
          const slots: string[] = dbl.userData?.materialSlots ?? [];
          const backingIdx = slots.indexOf('backing');
          const bGrp = dbl.groups.find((g: any) => g.materialIndex === backingIdx);
          const pos = dbl.attributes.position.array as Float32Array;
          const idx = dbl.index.array as Uint16Array | Uint32Array;
          let posZTris = 0, negZTris = 0;
          const posZs: number[] = [];
          const negZs: number[] = [];
          for (let t = 0; t < bGrp.count; t += 3) {
            const i0 = idx[bGrp.start + t] * 3;
            const i1 = idx[bGrp.start + t + 1] * 3;
            const i2 = idx[bGrp.start + t + 2] * 3;
            const zAvg = (pos[i0 + 2] + pos[i1 + 2] + pos[i2 + 2]) / 3;
            const e1x = pos[i1] - pos[i0], e1y = pos[i1 + 1] - pos[i0 + 1], e1z = pos[i1 + 2] - pos[i0 + 2];
            const e2x = pos[i2] - pos[i0], e2y = pos[i2 + 1] - pos[i0 + 1], e2z = pos[i2 + 2] - pos[i0 + 2];
            const nx = e1y * e2z - e1z * e2y;
            const ny = e1z * e2x - e1x * e2z;
            const nz = e1x * e2y - e1y * e2x;
            const nl = Math.hypot(nx, ny, nz);
            if (nz / nl > 0.99 && zAvg > 0.01) { posZTris++; posZs.push(zAvg); }
            else if (nz / nl < -0.99 && zAvg < -0.01) { negZTris++; negZs.push(zAvg); }
          }
          const minSep = posZs.length && negZs.length ? Math.min(...posZs) - Math.max(...negZs) : 0;
          check(
            bGrp.count === 24 && posZTris === 4 && negZTris === 4 && minSep > 0.02,
            `${label}: backing emits 4 +Z and 4 -Z outward groove tris with strict separation (${minSep.toFixed(4)}m)`,
            `total=${bGrp.count / 3} +Z=${posZTris} -Z=${negZTris} sep=${minSep.toFixed(4)}`,
          );
        }
      }
    }

    // 3. Default thickness postSide:'center' keeps exposed posts proud of boards without needlessly widening cap
    const centerSlim = new L.FenceGeometry({
      path: [[0, 0, 0], [4, 0, 0]],
      style: 'shiplap',
      orientation: 'vertical',
      postSide: 'center',
      postSize: 0.1,
      thickness: 0.025,
      detail: 'medium',
      doubleSided: true,
    });
    const csBoards = groupZBounds(centerSlim, 0);
    const csPosts = groupZBounds(centerSlim, 1);
    check(
      csBoards.maxZ < 0.05 && Math.abs(csPosts.maxZ - 0.05 * 1.15) < 1e-4,
      `doubleSided center default keeps boards recessed inside 10cm posts (maxZ=${csBoards.maxZ.toFixed(4)}) and preserves 1.15*halfP cap (${csPosts.maxZ.toFixed(4)})`,
    );

    // 4. Stepped & raked sloped ground + skirt + postEmbedDepth (both with and without skirt)
    for (const gradeMode of ['stepped', 'raked'] as const) {
      for (const skirtHeight of [0.16, 0]) {
        const sOpts = {
          path: [[0, 0, 0], [6, 0.9, 0]],
          style: 'shiplap',
          orientation: 'vertical',
          postSide: 'back',
          gradeMode,
          skirtHeight,
          postEmbedDepth: 0.35,
          thickness: 0.03,
          postSpacing: 2.0,
          detail: 'medium',
        };
        const s1 = new L.FenceGeometry(sOpts);
        const s2 = new L.FenceGeometry({...sOpts, doubleSided: true});
        const lbl = `doubleSided(${gradeMode}, skirt=${skirtHeight})`;
        auditFence(s2, lbl);
        const p1 = groupZBounds(s1, 1);
        const p2 = groupZBounds(s2, 1);
        check(p2.tris === p1.tris, `${lbl}: group 1 posts/rails/cap tri count matches single-sided (${p2.tris} === ${p1.tris})`);
        if (skirtHeight > 0) {
          const sk1 = groupZBounds(s1, 2);
          const sk2 = groupZBounds(s2, 2);
          check(
            sk2.tris === sk1.tris * 2 &&
              Math.abs(sk2.minZ + sk2.maxZ) < 1e-5 &&
              Math.abs(sk2.minY - sk1.minY) < 1e-4 &&
              Math.abs(sk2.maxY - sk1.maxY) < 1e-4,
            `${lbl}: skirt + stepped wedges emitted symmetrically on both sides with matching Y bounds`,
            `tris=${sk2.tris}/${sk1.tris} z=[${sk2.minZ.toFixed(3)},${sk2.maxZ.toFixed(3)}] y=[${sk2.minY.toFixed(3)},${sk2.maxY.toFixed(3)}]`,
          );
        }
        s2.computeBoundingBox();
        check(
          Math.abs(s2.boundingBox.min.z + s2.boundingBox.max.z) < 1e-5 && s2.boundingBox.min.y <= -0.34,
          `${lbl}: symmetric Z and embedded posts (min.y=${s2.boundingBox.min.y.toFixed(3)})`,
        );
      }
    }

    // 5. 90-degree corner double-sided fence & detail:'low' simplified boards
    const dblCorner = new L.FenceGeometry({
      path: [[0, 0, 0], [4, 0, 0], [4, 0, 4]],
      style: 'shiplap',
      orientation: 'vertical',
      postSide: 'back',
      skirtHeight: 0.14,
      doubleSided: true,
      detail: 'medium',
    });
    assertValidGeometry(dblCorner, 'FenceGeometry(doubleSided-90deg-corner)');
    const dblLow = new L.FenceGeometry({
      path: [[0, 0, 0], [4, 0, 0]],
      style: 'shiplap',
      orientation: 'vertical',
      postSide: 'front',
      postSpacing: 2.0,
      doubleSided: true,
      detail: 'low',
    });
    auditFence(dblLow, 'doubleSided(vertical-shiplap, detail=low)');
    check(groupZBounds(dblLow, 2).tris === 8, 'doubleSided detail:low vertical shiplap emits 8 backing tris (4/bay)');

    // 6. THREE.Landscape.materials slot mapping for doubleSided shiplap (explicit backing + fallback to posts)
    const dsMatGeo = new L.FenceGeometry({
      path: [[0, 0, 0], [4, 0, 0]],
      style: 'shiplap',
      orientation: 'vertical',
      postSide: 'back',
      doubleSided: true,
    });
    const mExplicit = L.materials(dsMatGeo, {boards: customBoards, posts: customPosts, backing: customBacking});
    const mFallback = L.materials(dsMatGeo, {boards: customBoards, posts: customPosts});
    check(
      JSON.stringify(dsMatGeo.userData?.materialSlots) === JSON.stringify(['boards', 'posts', 'backing']) &&
        mExplicit[0] === customBoards && mExplicit[1] === customPosts && mExplicit[2] === customBacking &&
        mFallback[2] === customPosts,
      'THREE.Landscape.materials maps [boards, posts, backing] accurately for doubleSided shiplap',
    );

    // 7. Non-applicable style ('picket') emits clean kd() TL211 warning and preserves valid geometry
    const picketSingle = new L.FenceGeometry({path: [[0, 0, 0], [4, 0, 0]], style: 'picket', detail: 'medium'});
    const picketDbl = new L.FenceGeometry({path: [[0, 0, 0], [4, 0, 0]], style: 'picket', doubleSided: true, detail: 'medium'});
    assertValidGeometry(picketDbl, 'FenceGeometry(picket, doubleSided:true)');
    const pDiags: Array<{code: string; message: string}> = picketDbl.__tlKitDiags ?? [];
    check(
      pDiags.some((d) => d.code === 'TL211' && d.message.includes('doubleSided')) &&
        picketDbl.index.count === picketSingle.index.count,
      'FenceGeometry style=picket with doubleSided:true emits TL211 warning and keeps single-sided geometry',
      JSON.stringify(pDiags),
    );

    // 8. P1-1: Horizontal shiplap with boardSpanH <= boardGap never produces inverted/zero-area planks or negative UVs
    for (const skirtH of [0.10, 0.15]) {
      for (const detail of ['low', 'medium'] as const) {
        const tightH = new L.FenceGeometry({
          path: [[0, 0, 0], [4, 0, 0]],
          style: 'shiplap',
          orientation: 'horizontal',
          postSide: 'back',
          height: 0.4,
          skirtHeight: skirtH,
          boardGap: 0.3,
          doubleSided: true,
          detail,
        });
        auditFence(tightH, `doubleSided(P1-1 tight horiz skirt=${skirtH}, detail=${detail})`);
        const uvArr = tightH.attributes.uv.array as Float32Array;
        let hasNegUv = false;
        for (let i = 0; i < uvArr.length; i++) {
          if (uvArr[i] < -1e-6) { hasNegUv = true; break; }
        }
        check(!hasNegUv, `P1-1 tight horiz (skirt=${skirtH}, detail=${detail}): zero negative UVs`);
        // Confirm +Z outer planks have +Z normals (not inverted)
        const bGrp = tightH.groups.find((g: any) => g.materialIndex === 0);
        const pos = tightH.attributes.position.array as Float32Array;
        const nrm = tightH.attributes.normal.array as Float32Array;
        const idx = tightH.index.array as Uint16Array | Uint32Array;
        const {maxZ: bMaxZ} = groupZBounds(tightH, 0);
        let outerPlankPosOk = 0, outerPlankBad = 0;
        for (let t = 0; t < bGrp.count; t += 3) {
          const a = idx[bGrp.start + t], b = idx[bGrp.start + t + 1], c = idx[bGrp.start + t + 2];
          const zAvg = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
          if (Math.abs(zAvg - bMaxZ) < 1e-4) {
            if (nrm[a * 3 + 2] > 0.99) outerPlankPosOk++;
            else outerPlankBad++;
          }
        }
        check(
          outerPlankPosOk >= 2 && outerPlankBad === 0,
          `P1-1 tight horiz (skirt=${skirtH}, detail=${detail}): outer +Z planks have outward +Z normals (ok=${outerPlankPosOk}, bad=${outerPlankBad})`,
        );
      }
    }

    // 9. P1-2: Long doubleSided fences cover 100% of bays symmetrically without stripping trailing bays
    {
      // (i) 128-bay horizontal shiplap (2 segments x 64 capped bays)
      const h128 = new L.FenceGeometry({
        path: [[0, 0, 0], [64, 0, 0], [128, 0, 0]],
        style: 'shiplap',
        orientation: 'horizontal',
        postSide: 'back',
        postSpacing: 0.5,
        height: 1.8,
        doubleSided: true,
        detail: 'low',
      });
      assertValidGeometry(h128, 'P1-2(128-bay horiz shiplap doubleSided)');
      const h128Grp = h128.groups.find((g: any) => g.materialIndex === 0);
      const hPos = h128.attributes.position.array as Float32Array;
      const hIdx = h128.index.array as Uint16Array | Uint32Array;
      const {maxZ: hMaxZ, minZ: hMinZ} = groupZBounds(h128, 0);
      const coveredPos = new Set<number>();
      const coveredNeg = new Set<number>();
      for (let t = 0; t < h128Grp.count; t += 3) {
        const a = hIdx[h128Grp.start + t], b = hIdx[h128Grp.start + t + 1], c = hIdx[h128Grp.start + t + 2];
        const zAvg = (hPos[a * 3 + 2] + hPos[b * 3 + 2] + hPos[c * 3 + 2]) / 3;
        const xAvg = (hPos[a * 3] + hPos[b * 3] + hPos[c * 3]) / 3;
        const bayIdx = Math.floor(xAvg);
        if (Math.abs(zAvg - hMaxZ) < 1e-4) coveredPos.add(bayIdx);
        else if (Math.abs(zAvg - hMinZ) < 1e-4) coveredNeg.add(bayIdx);
      }
      check(
        coveredPos.size === 128 && coveredNeg.size === 128 && Math.abs(hMinZ + hMaxZ) < 1e-5,
        `P1-2 128-bay horiz shiplap covers all 128 bays symmetrically (+Z=${coveredPos.size}, -Z=${coveredNeg.size})`,
      );

      // (ii) 90m & 1000m capped-segment board fence (postSpacing: 0.5 -> 64 bays with horizLen > postSpacing)
      for (const runLen of [90, 1000]) {
        const longB = new L.FenceGeometry({
          path: [[0, 0, 0], [runLen, 0, 0]],
          style: 'board',
          postSide: 'back',
          postSpacing: 0.5,
          height: 1.8,
          doubleSided: true,
          detail: 'medium',
        });
        assertValidGeometry(longB, `P1-2(${runLen}m board postSpacing=0.5 doubleSided)`);
        const bGrp = longB.groups.find((g: any) => g.materialIndex === 0);
        const p = longB.attributes.position.array as Float32Array;
        const ix = longB.index.array as Uint16Array | Uint32Array;
        let maxXPos = -Infinity, maxXNeg = -Infinity, posTris = 0, negTris = 0;
        for (let t = 0; t < bGrp.count; t += 3) {
          const a = ix[bGrp.start + t], b = ix[bGrp.start + t + 1], c = ix[bGrp.start + t + 2];
          const zAvg = (p[a * 3 + 2] + p[b * 3 + 2] + p[c * 3 + 2]) / 3;
          const xMax = Math.max(p[a * 3], p[b * 3], p[c * 3]);
          if (zAvg > 0) { posTris++; if (xMax > maxXPos) maxXPos = xMax; }
          else if (zAvg < 0) { negTris++; if (xMax > maxXNeg) maxXNeg = xMax; }
        }
        check(
          Math.abs(maxXPos - runLen) < 1e-2 && Math.abs(maxXNeg - runLen) < 1e-2 && posTris === negTris,
          `P1-2 ${runLen}m board doubleSided reaches full length symmetrically (maxX +Z=${maxXPos.toFixed(2)}, -Z=${maxXNeg.toFixed(2)}, tris=${posTris}/${negTris})`,
        );
      }
    }

    // 10. P1-3: Strict boolean check (doubleSided: 'false' stays single-sided & emits no TL211 on picket)
    {
      const sBase = {path: [[0, 0, 0], [4, 0, 0]], style: 'shiplap', orientation: 'vertical', postSide: 'back', detail: 'medium'};
      const gStrFalse = new L.FenceGeometry({...sBase, doubleSided: 'false'} as any);
      const gDefault = new L.FenceGeometry(sBase);
      check(
        gStrFalse.index.count === gDefault.index.count &&
          JSON.stringify(gStrFalse.groups) === JSON.stringify(gDefault.groups),
        `P1-3 doubleSided:'false' string stays single-sided`,
      );
      const pStrFalse = new L.FenceGeometry({path: [[0, 0, 0], [4, 0, 0]], style: 'picket', doubleSided: 'false', detail: 'low'} as any);
      check(
        !(pStrFalse.__tlKitDiags && pStrFalse.__tlKitDiags.length > 0),
        `P1-3 picket with doubleSided:'false' emits no TL211 warning`,
        JSON.stringify(pStrFalse.__tlKitDiags),
      );
    }

    // 11. P1-4: Closed square has zero duplicate seam post; 90-deg L-turn closes outer corner with zero inner board/cap overlap
    {
      // Helper: exact 2D SAT interior overlap check on horizontal (+Y) top-cap faces
      // tslint:disable-next-line:no-any
      const countTopCapOverlaps = (geom: any, capTopY: number): number => {
        const grp = geom.groups.find((g: any) => g.materialIndex === 1);
        const pos = geom.attributes.position.array as Float32Array;
        const idx = geom.index.array as Uint16Array | Uint32Array;
        const tris: [number, number][][] = [];
        for (let t = 0; t < grp.count; t += 3) {
          const a = idx[grp.start + t], b = idx[grp.start + t + 1], c = idx[grp.start + t + 2];
          const ay = pos[a * 3 + 1], by = pos[b * 3 + 1], cy = pos[c * 3 + 1];
          if (Math.abs((ay + by + cy) / 3 - capTopY) > 1e-3) continue;
          const ax = pos[a * 3], az = pos[a * 3 + 2];
          const bx = pos[b * 3], bz = pos[b * 3 + 2];
          const cx = pos[c * 3], cz = pos[c * 3 + 2];
          const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
          if (Math.abs(cross) < 1e-10) continue;
          tris.push(cross > 0 ? [[ax, az], [bx, bz], [cx, cz]] : [[ax, az], [cx, cz], [bx, bz]]);
        }
        const sep = (t1: [number, number][], t2: [number, number][]) => {
          for (let e = 0; e < 3; e++) {
            const p = t1[e], q = t1[(e + 1) % 3];
            const dx = q[0] - p[0], dy = q[1] - p[1];
            const tol = 1e-4 * Math.hypot(dx, dy);
            if (
              dx * (t2[0][1] - p[1]) - dy * (t2[0][0] - p[0]) <= tol &&
              dx * (t2[1][1] - p[1]) - dy * (t2[1][0] - p[0]) <= tol &&
              dx * (t2[2][1] - p[1]) - dy * (t2[2][0] - p[0]) <= tol
            ) return true;
          }
          return false;
        };
        let ov = 0;
        for (let i = 0; i < tris.length; i++) {
          for (let j = i + 1; j < tris.length; j++) {
            if (!sep(tris[i], tris[j]) && !sep(tris[j], tris[i])) ov++;
          }
        }
        return ov;
      };

      // Closed square: 4 sides x 4m at postSpacing=2 -> 8 bays, 8 posts (NOT 9!), 4 corner caps
      const sq = new L.FenceGeometry({
        path: [[0, 0, 0], [4, 0, 0], [4, 0, 4], [0, 0, 4], [0, 0, 0]],
        style: 'shiplap',
        orientation: 'horizontal',
        postSide: 'back',
        postSpacing: 2.0,
        postSize: 0.1,
        thickness: 0.04,
        height: 1.8,
        topCap: true,
        doubleSided: true,
        detail: 'medium',
      });
      assertValidGeometry(sq, 'P1-4(closed square doubleSided)');
      // Group 1 = 8 posts + 4 corner caps + 8 bay caps = 20 boxes = 240 tris (no duplicate 9th seam post!)
      const sqPosts = groupZBounds(sq, 1);
      check(
        sqPosts.tris === 240 && countTopCapOverlaps(sq, 1.84) === 0,
        `P1-4 closed square: 8 unique posts + 4 corner caps + 8 bay caps (tris=${sqPosts.tris}, capOverlaps=${countTopCapOverlaps(sq, 1.84)})`,
      );

      // 90-deg L-turn: outer corner closed at (4 + dblOuterFace, y, -dblOuterFace), zero inner board/cap overlap
      const lTurn = new L.FenceGeometry({
        path: [[0, 0, 0], [4, 0, 0], [4, 0, 4]],
        style: 'shiplap',
        orientation: 'vertical',
        postSide: 'back',
        postSpacing: 2.0,
        postSize: 0.1,
        thickness: 0.04,
        skirtHeight: 0.16,
        height: 1.8,
        topCap: true,
        doubleSided: true,
        detail: 'medium',
      });
      assertValidGeometry(lTurn, 'P1-4(90deg L-turn doubleSided)');
      const dblOuter = 0.05 + 2 * (0.04 * 0.56) + 0.002; // 0.0968
      // Verify boards (group 0) never enter the corner post box (x > 4 - dblOuter && z < dblOuter)
      const lbGrp = lTurn.groups.find((g: any) => g.materialIndex === 0);
      const lPos = lTurn.attributes.position.array as Float32Array;
      const lIdx = lTurn.index.array as Uint16Array | Uint32Array;
      let boardInCorner = 0;
      for (let t = 0; t < lbGrp.count; t += 3) {
        const a = lIdx[lbGrp.start + t], b = lIdx[lbGrp.start + t + 1], c = lIdx[lbGrp.start + t + 2];
        const cx = (lPos[a * 3] + lPos[b * 3] + lPos[c * 3]) / 3;
        const cz = (lPos[a * 3 + 2] + lPos[b * 3 + 2] + lPos[c * 3 + 2]) / 3;
        if (cx > 4 - dblOuter + 1e-4 && cz < dblOuter - 1e-4) boardInCorner++;
      }
      // Verify outer corner post vertex exists at (4 + dblOuter, mid, -dblOuter)
      const lpGrp = lTurn.groups.find((g: any) => g.materialIndex === 1);
      let hasOuterCorner = false;
      for (let t = 0; t < lpGrp.count; t++) {
        const vi = lIdx[lpGrp.start + t] * 3;
        if (
          Math.abs(lPos[vi] - (4 + dblOuter)) < 1e-4 &&
          Math.abs(lPos[vi + 2] - -dblOuter) < 1e-4 &&
          lPos[vi + 1] < 1.8
        ) {
          hasOuterCorner = true;
          break;
        }
      }
      const lCapOv = countTopCapOverlaps(lTurn, 1.84);
      check(
        hasOuterCorner && boardInCorner === 0 && lCapOv === 0,
        `P1-4 90deg L-turn closes outer corner cleanly with zero inner board intrusion or cap overlap (outer=${hasOuterCorner}, intr=${boardInCorner}, capOv=${lCapOv})`,
      );
    }

    // 12. Downward stepped slope (y: 1.5 -> 0) double-sided with & without skirt
    for (const skirtHeight of [0.16, 0]) {
      const downOpts = {
        path: [[0, 1.5, 0], [6, 0, 0]],
        style: 'shiplap',
        orientation: 'vertical',
        postSide: 'back',
        gradeMode: 'stepped',
        skirtHeight,
        postEmbedDepth: 0.3,
        thickness: 0.03,
        postSpacing: 2.0,
        detail: 'medium',
      };
      const d1 = new L.FenceGeometry(downOpts);
      const d2 = new L.FenceGeometry({...downOpts, doubleSided: true});
      auditFence(d2, `doubleSided(downward stepped 1.5->0, skirt=${skirtHeight})`);
      check(
        groupZBounds(d2, 1).tris === groupZBounds(d1, 1).tris &&
          groupZBounds(d2, 0).tris === groupZBounds(d1, 0).tris * 2,
        `doubleSided downward stepped (skirt=${skirtHeight}): matches single-sided posts and doubles boards`,
      );
      if (skirtHeight > 0) {
        const sk1 = groupZBounds(d1, 2), sk2 = groupZBounds(d2, 2);
        check(
          sk2.tris === sk1.tris * 2 && Math.abs(sk2.minZ + sk2.maxZ) < 1e-5 && Math.abs(sk2.minY - 0) < 1e-4,
          `doubleSided downward stepped skirt/wedges doubled, symmetric, and reach y=0`,
        );
      }
    }
  }

  // 11c. createTree crown.clearZones raises only the specified zone & keeps opposite side low
  const baseTree = L.createTree({
    habit: 'spreading',
    height: 10,
    spread: 8,
    forkHeight: 0.22,
    crown: {clearHeight: 2.0},
    seed: 42,
    detail: 'medium',
  });
  const zonedTree = L.createTree({
    habit: 'spreading',
    height: 10,
    spread: 8,
    forkHeight: 0.22,
    crown: {
      clearHeight: 2.0,
      clearZones: [{minX: 0.8, maxX: 6.0, clearHeight: 7.0}],
    },
    seed: 42,
    detail: 'medium',
  });
  const dappledTree = L.createTree({
    habit: 'spreading',
    height: 10,
    spread: 8,
    forkHeight: 0.22,
    crown: {
      clearHeight: 2.0,
      clearZones: [{minX: 0.8, maxX: 6.0, clearHeight: 7.0, keepFraction: 0.45, minKeepHeight: 3.0}],
    },
    seed: 42,
    detail: 'medium',
  });

  // tslint:disable-next-line:no-any
  function collectSprigCenters(tree: any): Array<{x: number; y: number; z: number}> {
    const out: Array<{x: number; y: number; z: number}> = [];
    for (const c of tree.children || []) {
      if (c.isInstancedMesh && c.instanceMatrix?.array) {
        const arr = c.instanceMatrix.array;
        for (let i = 0; i < c.count; i++) {
          out.push({x: arr[i * 16 + 12], y: arr[i * 16 + 13], z: arr[i * 16 + 14]});
        }
      }
    }
    return out;
  }

  const baseSprigs = collectSprigCenters(baseTree);
  const zonedSprigs = collectSprigCenters(zonedTree);
  const dappledSprigs = collectSprigCenters(dappledTree);

  const baseLowInZone = baseSprigs.filter((p) => p.x >= 0.8 && p.y < 6.5).length;
  const zonedLowInZone = zonedSprigs.filter((p) => p.x >= 0.8 && p.y < 6.5).length;
  const zonedLowOpposite = zonedSprigs.filter((p) => p.x <= -0.8 && p.y < 6.5).length;
  const dappledMidInZone = dappledSprigs.filter((p) => p.x >= 0.8 && p.y >= 2.8 && p.y < 6.8).length;

  check(baseLowInZone >= 10, `Baseline tree has low sprigs in x>=0.8 zone (got ${baseLowInZone})`);
  check(
    zonedLowInZone === 0,
    `clearZones clears low foliage in x>=0.8 below clearHeight=7.0 (got ${zonedLowInZone})`,
  );
  check(
    zonedLowOpposite >= 10,
    `clearZones preserves low foliage on non-cleared side x<=-0.8 (got ${zonedLowOpposite})`,
  );
  check(
    dappledMidInZone > 0 && dappledMidInZone < baseLowInZone,
    `clearZones keepFraction retains partial dappled sprays in [3.0, 7.0] (got ${dappledMidInZone} vs baseline ${baseLowInZone})`,
  );

  // Verify bare woody limbs also respect strict clearZone (no bare sticks poking into x>=1.2, y<6.0)
  // tslint:disable-next-line:no-any
  const zonedTrunk = zonedTree.children.find((c: any) => !c.isInstancedMesh && c.geometry?.attributes?.position);
  let bareLimbVertsInZone = 0;
  if (zonedTrunk) {
    const pArr = zonedTrunk.geometry.attributes.position.array;
    for (let i = 0; i < pArr.length; i += 3) {
      if (pArr[i] >= 1.2 && pArr[i] <= 6.0 && pArr[i + 1] >= 1.0 && pArr[i + 1] < 6.0) {
        bareLimbVertsInZone++;
      }
    }
  }
  check(
    bareLimbVertsInZone === 0,
    `Strict clearZone prevents bare woody limbs poking into x>=1.2, y<6.0 (got ${bareLimbVertsInZone} verts)`,
  );

  // Clipped limb tip taper: aggressively pruned tree builds valid geometry and exports cleanly
  const prunedTreeGeo = new L.TreeGeometry({
    habit: 'spreading',
    height: 9,
    spread: 8,
    crown: {prune: {maxX: 1.1}, clearZones: [{minX: 0.5, clearHeight: 5.0}]},
    seed: 99,
    detail: 'medium',
  });
  assertValidGeometry(prunedTreeGeo, 'TreeGeometry(pruned+clearZones)');

  // Verify Phase 1b scene compiles cleanly via sceneToGLB with zero errors
  const p1bScene = new T.Scene();
  p1bScene.add(new T.Mesh(vFence, L.materials(vFence, {boards: customBoards, posts: customPosts, skirt: customSkirt, backing: customBacking})));
  p1bScene.add(zonedTree);
  const p1bGlb = sceneToGLB(p1bScene);
  check(p1bGlb.byteLength > 2000, `Phase 1b landscape scene exports valid GLB (${p1bGlb.byteLength} B)`);

  // 12. Landscape polish: detail:'low' lushness + crown.density, forkHeight/lean at fork, sprig cache
  const oakMed = L.createTree({habit: 'spreading', height: 15, spread: 13, seed: 101, detail: 'medium'});
  const oakLow = L.createTree({habit: 'spreading', height: 15, spread: 13, seed: 101, detail: 'low'});
  const oakLowSparse = L.createTree({
    habit: 'spreading',
    height: 15,
    spread: 13,
    crown: {density: 0.35},
    seed: 101,
    detail: 'low',
  });
  const oakLowDense = L.createTree({
    habit: 'spreading',
    height: 15,
    spread: 13,
    crown: {density: 1.8},
    seed: 101,
    detail: 'low',
  });
  const countSprigs = (tree: any): number =>
    (tree.children || []).reduce((acc: number, c: any) => acc + (c.isInstancedMesh ? c.count : 0), 0);
  const countDrawTris = (tree: any): number =>
    (tree.children || []).reduce((acc: number, c: any) => {
      if (!c.isInstancedMesh) return acc;
      const idx = c.geometry?.index?.count ?? 0;
      return acc + (idx / 3) * c.count;
    }, 0);
  const medTris = countDrawTris(oakMed);
  const lowTris = countDrawTris(oakLow);
  const lowSprigs = countSprigs(oakLow);
  const sparseSprigs = countSprigs(oakLowSparse);
  const denseSprigs = countSprigs(oakLowDense);
  check(
    lowSprigs >= 90 && lowTris < medTris * 0.7 && lowTris > medTris * 0.18,
    `detail:'low' 15m oak stays lush (${lowSprigs} sprigs, ${Math.round(lowTris)} vs ${Math.round(medTris)} draw tris)`,
  );
  check(
    sparseSprigs < lowSprigs && lowSprigs < denseSprigs,
    `crown.density scales foliage count monotonically (sparse=${sparseSprigs} < default=${lowSprigs} < dense=${denseSprigs})`,
  );

  // forkHeight < 0.28 on spreading habit is honored directly, and lean applies at fork height
  const lowForkOak = L.createTree({
    habit: 'spreading',
    height: 16.0,
    spread: 12.0,
    forkHeight: 0.14,
    lean: [-1.1, 0.35],
    gnarl: 0.1,
    seed: 7,
    detail: 'low',
  });
  const trunkTop = lowForkOak.userData?.frames?.trunkTop?.position;
  check(
    Array.isArray(trunkTop) && Math.abs(trunkTop[1] - 16.0 * 0.14) < 0.15,
    `spreading forkHeight=0.14 places trunkTop at ~2.24m (got ${trunkTop?.[1]?.toFixed(3)})`,
  );
  check(
    Array.isArray(trunkTop) && Math.abs(trunkTop[0] - -1.1) < 0.15 && Math.abs(trunkTop[2] - 0.35) < 0.15,
    `spreading lean=[-1.1, 0.35] applies directly at crown fork (got [${trunkTop?.[0]?.toFixed(3)}, ${trunkTop?.[2]?.toFixed(3)}])`,
  );

  // createTree caches/reuses sprig BufferGeometry for matching (habit, detail, localLeafLen) across seeds
  const oakSeedA = L.createTree({habit: 'spreading', height: 12, spread: 10, seed: 11, detail: 'low'});
  const oakSeedB = L.createTree({habit: 'spreading', height: 12, spread: 10, seed: 22, detail: 'low'});
  const oakBroadLeaf = L.createTree({
    habit: 'spreading',
    height: 12,
    spread: 10,
    crown: {leafSize: 0.38},
    seed: 22,
    detail: 'low',
  });
  const firstFolGeo = (tree: any) => tree.children.find((c: any) => c.isInstancedMesh)?.geometry;
  check(
    firstFolGeo(oakSeedA) && firstFolGeo(oakSeedA) === firstFolGeo(oakSeedB),
    'createTree shares cached sprig BufferGeometry across seeds with matching (habit, detail, localLeafLen)',
  );
  check(
    firstFolGeo(oakBroadLeaf) && firstFolGeo(oakBroadLeaf) !== firstFolGeo(oakSeedA),
    'createTree uses a distinct sprig BufferGeometry when leafSize changes',
  );

  // Audit regressions: shared sprig cache survives dispose() eviction, AOBaker does not poison cache, and bare leaning tree clamps canopyCenter
  const cachedGeoBeforeDispose = firstFolGeo(oakSeedA);
  const aoScene = new T.Scene();
  const oakForAO = L.createTree({habit: 'spreading', height: 12, spread: 10, seed: 44, detail: 'low'});
  aoScene.add(oakForAO);
  AOBaker.bake(aoScene, {samples: 4, maxEdgeLength: 0});
  const oakAfterAO = L.createTree({habit: 'spreading', height: 12, spread: 10, seed: 55, detail: 'low'});
  check(
    firstFolGeo(oakAfterAO) === cachedGeoBeforeDispose &&
      !cachedGeoBeforeDispose.getAttribute?.('color') &&
      Boolean(firstFolGeo(oakForAO)?.getAttribute?.('color')),
    'AOBaker clones __sharedSprigTemplate before baking vertex colors so cached sprig template stays unpoisoned',
  );
  cachedGeoBeforeDispose.dispose?.();
  const oakAfterDispose = L.createTree({habit: 'spreading', height: 12, spread: 10, seed: 33, detail: 'low'});
  check(
    firstFolGeo(oakAfterDispose) && firstFolGeo(oakAfterDispose) !== cachedGeoBeforeDispose,
    'Disposing a cached sprig BufferGeometry evicts it so future createTree calls get a fresh geometry',
  );
  const bareLeaning = L.createTree({
    habit: 'spreading',
    height: 10,
    forkHeight: 0.08,
    lean: [10, 0],
    foliage: false,
    seed: 5,
    detail: 'low',
  });
  const bareTT = bareLeaning.userData?.frames?.trunkTop?.position;
  const bareCC = bareLeaning.userData?.frames?.canopyCenter?.position;
  check(
    Array.isArray(bareTT) && Array.isArray(bareCC) && Math.abs(bareCC[0] - bareTT[0]) < 1e-4,
    'Bare foliage:false leaning tree aligns canopyCenter.x with clamped trunkTop.x',
  );
}

// 12. General trunk realism: diameter-aware tessellation, C1 flare seam-welded smooth normals,
//     metric integer-tiled barkUvScale UVs, asymmetric flutes/ridges, neutral grayscale COLOR_0 AO.
console.log('\n[12] Trunk tessellation, seam-welded flare normals, metric UVs & neutral vertex AO');
{
  const thin = L.createTree({
    habit: 'spreading',
    height: 5,
    trunkDiameter: 0.2,
    rootFlare: 1.8,
    limbs: [],
    foliage: false,
    seed: 12,
    detail: 'medium',
  });
  const thick = L.createTree({
    habit: 'spreading',
    height: 12,
    trunkDiameter: 1.2,
    forkHeight: 0.4,
    rootFlare: 1.85,
    gnarl: 0.3,
    foliage: false,
    seed: 12,
    detail: 'medium',
  });
  const thinGeo = thin.children.find((c: any) => c.name === 'Trunk').geometry;
  const thickMesh = thick.children.find((c: any) => c.name === 'Trunk');
  const thickGeo = thickMesh.geometry;
  assertValidGeometry(thinGeo, 'thin trunk');
  assertValidGeometry(thickGeo, 'thick trunk');
  check(
    thickGeo.attributes.position.count > thinGeo.attributes.position.count,
    `Diameter-aware tessellation scales up vertices (thin=${thinGeo.attributes.position.count}, thick=${thickGeo.attributes.position.count})`,
  );

  // Inspect first trunk ring (y=0, stride = trunkSegs + 1) on thick trunk (1.2m -> trunkSegs=20, circum~3.05m, default barkUvScale=1.25 -> uReps=2)
  const pos = thickGeo.attributes.position.array as Float32Array;
  const norm = thickGeo.attributes.normal.array as Float32Array;
  const uv = thickGeo.attributes.uv.array as Float32Array;
  const col = thickGeo.attributes.color?.array as Float32Array | undefined;
  let segs = 0;
  for (let j = 1; j < 40; j++) {
    if (Math.abs(uv[j * 2 + 1]) > 1e-6) {
      segs = j - 1;
      break;
    }
  }
  check(segs >= 16, `1.2m medium trunk uses >=16 radial segments (got ${segs})`);
  const uMax = uv[segs * 2];
  check(
    Math.abs(uv[0]) < 1e-6 &&
      Math.abs(uv[1]) < 1e-6 &&
      uMax === 2 &&
      Math.abs(uMax - Math.round(uMax)) < 1e-5,
    `1.2m trunk with default barkUvScale=1.25m starts at (0,0) with seamless integer uReps=2 (got ${uMax})`,
  );
  // Seam wrap position, normal, and vertex color welded identically on ALL rings (incl. twisted upper rings)
  const stride = segs + 1;
  let maxSeamPos = 0, maxSeamNorm = 0, maxSeamCol = 0;
  for (let r = 0; r <= 12; r++) {
    const i0 = r * stride * 3, iS = (r * stride + segs) * 3;
    if (iS + 2 >= pos.length) break;
    maxSeamPos = Math.max(maxSeamPos, Math.hypot(pos[i0] - pos[iS], pos[i0 + 1] - pos[iS + 1], pos[i0 + 2] - pos[iS + 2]));
    maxSeamNorm = Math.max(maxSeamNorm, Math.hypot(norm[i0] - norm[iS], norm[i0 + 1] - norm[iS + 1], norm[i0 + 2] - norm[iS + 2]));
    if (col) maxSeamCol = Math.max(maxSeamCol, Math.abs(col[i0] - col[iS]));
  }
  check(
    maxSeamPos < 1e-5 && maxSeamNorm < 1e-5 && maxSeamCol < 1e-6,
    `Trunk wrap seam welded across all rings (pos=${maxSeamPos}, norm=${maxSeamNorm}, col=${maxSeamCol})`,
  );

  // Area-weighted smooth normals on flared lower rings tilt upward (+Y > 0.08) instead of flat horizontal radial (ny≈0)
  let sumFlareNy = 0;
  for (let j = 0; j < segs; j++) sumFlareNy += norm[j * 3 + 1];
  const avgFlareNy = sumFlareNy / segs;
  check(avgFlareNy > 0.08, `Flared trunk base normals tilt upward (avgNy=${avgFlareNy.toFixed(3)})`);

  // Ring 1 clustered tighter near root flare than uniform 1/steps spacing (ring average) & never folds below y=0
  const ringAvgY = (r: number) => {
    let s = 0;
    for (let j = 0; j < segs; j++) s += pos[(r * stride + j) * 3 + 1];
    return s / segs;
  };
  const yRing1 = ringAvgY(1);
  const yRing2 = ringAvgY(2);
  check(yRing1 > 0 && yRing2 - yRing1 > yRing1 * 1.02, `Flare rings cluster tighter near base (y1=${yRing1.toFixed(3)}, dy2=${(yRing2 - yRing1).toFixed(3)})`);

  // Ground-damped flare rings never dip below y=0 or invert normals on gnarled/leaning hero trunks
  for (const cfg of [
    {height: 12, trunkDiameter: 1.2, rootFlare: 1.85, gnarl: 0.4, lean: 0, detail: 'high' as const, seed: 12},
    {height: 8, trunkDiameter: 0.9, rootFlare: 2.2, gnarl: 0.5, lean: [1.8, -1.1] as [number, number], detail: 'high' as const, seed: 7},
    {height: 10, trunkDiameter: 2.0, rootFlare: 2.5, gnarl: 0.4, lean: [1.2, 0.8] as [number, number], detail: 'medium' as const, seed: 3},
  ]) {
    const t = L.createTree({habit: 'spreading', ...cfg, foliage: false});
    const tg = t.children.find((c: any) => c.name === 'Trunk').geometry;
    const tp = tg.attributes.position.array as Float32Array;
    const tn = tg.attributes.normal.array as Float32Array;
    const tu = tg.attributes.uv.array as Float32Array;
    let tSegs = 0;
    while (tSegs + 1 < tp.length / 3 && tu[(tSegs + 1) * 2] > tu[tSegs * 2]) tSegs++;
    const tSt = tSegs + 1;
    let minY = Infinity, minR1Y = Infinity, minRadDot = Infinity;
    for (let i = 0; i < tp.length; i += 3) if (tp[i + 1] < minY) minY = tp[i + 1];
    for (let j = 0; j < tSegs; j++) {
      const y1 = tp[(tSt + j) * 3 + 1];
      if (y1 < minR1Y) minR1Y = y1;
      // Ring 0 centered at (0, 0, 0): radial outward dot must stay positive
      const rx = tp[j * 3], rz = tp[j * 3 + 2];
      const rl = Math.hypot(rx, rz) || 1;
      const d = (rx * tn[j * 3] + rz * tn[j * 3 + 2]) / rl;
      if (d < minRadDot) minRadDot = d;
    }
    check(
      minY >= -1e-6 && minR1Y > 0.01 && minRadDot > 0.1,
      `Grounded flare stays >=0 with outward normals (d=${cfg.trunkDiameter}, minY=${minY.toFixed(4)}, r1Y=${minR1Y.toFixed(3)}, radDot=${minRadDot.toFixed(3)})`,
    );
  }

  // Multi-harmonic flutes create asymmetric radii (not pure 5-fold symmetry at 2*pi/5)
  const r0 = Math.hypot(pos[0], pos[2]);
  const rStep = Math.hypot(pos[Math.round(segs / 5) * 3], pos[Math.round(segs / 5) * 3 + 2]);
  check(Math.abs(r0 - rStep) > 0.01, `Multi-harmonic flare breaks robotic 5-fold symmetry (|r0-r1|=${Math.abs(r0 - rStep).toFixed(4)})`);

  // Custom barkUvScale increases uReps proportionally without shifting skeleton geometry, and clamps invalid inputs cleanly
  const legacyUv = L.createTree({
    habit: 'spreading',
    height: 12,
    trunkDiameter: 1.2,
    forkHeight: 0.4,
    rootFlare: 1.85,
    gnarl: 0.3,
    barkUvScale: 0.9,
    foliage: false,
    seed: 12,
    detail: 'medium',
  });
  const fineUv = L.createTree({
    habit: 'spreading',
    height: 12,
    trunkDiameter: 1.2,
    forkHeight: 0.4,
    rootFlare: 1.85,
    gnarl: 0.3,
    barkUvScale: 0.45,
    foliage: false,
    seed: 12,
    detail: 'medium',
  });
  const legacyGeo = legacyUv.children.find((c: any) => c.name === 'Trunk').geometry;
  const fineGeo = fineUv.children.find((c: any) => c.name === 'Trunk').geometry;
  const legacyUMax = (legacyGeo.attributes.uv.array as Float32Array)[segs * 2];
  const fineUMax = (fineGeo.attributes.uv.array as Float32Array)[segs * 2];
  const finePos = fineGeo.attributes.position.array as Float32Array;
  let maxSkeletonDiff = 0;
  for (let i = 0; i < pos.length; i++) maxSkeletonDiff = Math.max(maxSkeletonDiff, Math.abs(pos[i] - finePos[i]));
  check(
    legacyUMax === 3 &&
      fineUMax > legacyUMax &&
      uMax < legacyUMax &&
      Math.abs(fineUMax - Math.round(fineUMax)) < 1e-5 &&
      finePos.length === pos.length &&
      maxSkeletonDiff < 1e-6,
    `Default barkUvScale=1.25m reduces tile repeats vs 0.9m/0.45m (${uMax} < ${legacyUMax} < ${fineUMax}) with zero skeleton shift (${maxSkeletonDiff})`,
  );
  for (const badScale of [0, -1, NaN, Infinity, 100]) {
    const bt = L.createTree({habit: 'spreading', height: 8, trunkDiameter: 0.8, barkUvScale: badScale, foliage: false, seed: 2, detail: 'low'});
    const buv = bt.children.find((c: any) => c.name === 'Trunk').geometry.attributes.uv.array as Float32Array;
    check(Number.isFinite(buv[0]) && Number.isFinite(buv[10]), `barkUvScale=${badScale} clamps cleanly without NaN/Inf`);
  }

  // Per-limb deterministic (uOff, vOff) breaks inter-branch bark repetition while keeping exact integer uReps wrap on every limb
  {
    const limbCfg = {
      habit: 'spreading' as const,
      height: 8,
      spread: 7,
      trunkDiameter: 0.8,
      limbs: [
        {azimuthDeg: 0, elevationDeg: 30, length: 3.2, radius: 0.24},
        {azimuthDeg: 90, elevationDeg: 32, length: 3.0, radius: 0.22},
        {azimuthDeg: 180, elevationDeg: 28, length: 3.1, radius: 0.23},
        {azimuthDeg: 270, elevationDeg: 34, length: 2.9, radius: 0.21},
      ],
      foliage: false,
      seed: 17,
      detail: 'low' as const,
      maxTriangles: 1000, // forces maxOrder=1, trunkSegs=6, trunkSteps=6, limbSegs=4, limbSteps=4
    };
    const tA = L.createTree(limbCfg);
    const tB = L.createTree(limbCfg);
    const gA = tA.children.find((c: any) => c.name === 'Trunk').geometry;
    const gB = tB.children.find((c: any) => c.name === 'Trunk').geometry;
    const uvA = gA.attributes.uv.array as Float32Array;
    const uvB = gB.attributes.uv.array as Float32Array;
    // Trunk: (6 + 3) * (6 + 1) = 63 verts; each of the 4 limbs: (4 + 3) * (4 + 1) = 35 verts.
    const trunkVerts = (6 + 3) * (6 + 1);
    const limbVerts = (4 + 3) * (4 + 1);
    check(
      gA.attributes.position.count === trunkVerts + 4 * limbVerts,
      `Per-limb UV test tree has expected vertex layout (${gA.attributes.position.count})`,
    );
    const limbOrigins: string[] = [];
    let allSeamsInteger = true;
    let allInUnitPhase = true;
    for (let li = 0; li < 4; li++) {
      const baseV = trunkVerts + li * limbVerts;
      const u0 = uvA[baseV * 2];
      const v0 = uvA[baseV * 2 + 1];
      const uEnd = uvA[(baseV + 4) * 2];
      const vEnd = uvA[(baseV + 4) * 2 + 1];
      const span = uEnd - u0;
      const rounded = Math.round(span);
      if (rounded < 1 || Math.abs(span - rounded) > 1e-5 || Math.abs(vEnd - v0) > 1e-5) {
        allSeamsInteger = false;
      }
      if (u0 < 0 || u0 >= 1 || v0 < 0 || v0 >= 1) allInUnitPhase = false;
      limbOrigins.push(`${u0.toFixed(5)},${v0.toFixed(5)}`);
    }
    const uniqueOrigins = new Set(limbOrigins).size;
    let maxUvDetDiff = 0;
    for (let i = 0; i < uvA.length; i++) maxUvDetDiff = Math.max(maxUvDetDiff, Math.abs(uvA[i] - uvB[i]));
    check(
      Math.abs(uvA[0]) < 1e-6 &&
        Math.abs(uvA[1]) < 1e-6 &&
        uniqueOrigins === 4 &&
        allSeamsInteger &&
        allInUnitPhase &&
        maxUvDetDiff === 0,
      `Sibling scaffold limbs get 4 distinct deterministic [0,1)^2 UV phases with exact integer uReps wrap (${limbOrigins.join(' | ')})`,
    );
    // Multi-stem trees keep primary stem 0 at (0,0) and offset secondary stems deterministically
    const ms = L.createTree({habit: 'multi-stem', height: 6, spread: 5, foliage: false, seed: 5, detail: 'low'});
    const msUv = ms.children.find((c: any) => c.name === 'Trunk').geometry.attributes.uv.array as Float32Array;
    let msSegs = 0;
    while (msSegs + 1 < 40 && Math.abs(msUv[(msSegs + 1) * 2 + 1]) < 1e-6) msSegs++;
    const stemVerts = (8 + 3) * (msSegs + 1); // detail='low' -> trunkSteps=8
    const s1u = msUv[stemVerts * 2], s1v = msUv[stemVerts * 2 + 1];
    const s2u = msUv[stemVerts * 2 * 2], s2v = msUv[stemVerts * 2 * 2 + 1];
    check(
      Math.abs(msUv[0]) < 1e-6 &&
        Math.abs(msUv[1]) < 1e-6 &&
        (s1u > 0 || s1v > 0) &&
        (s2u > 0 || s2v > 0) &&
        (Math.abs(s1u - s2u) > 1e-4 || Math.abs(s1v - s2v) > 1e-4),
      `Multi-stem secondary trunks get distinct non-zero UV offsets (s1=${s1u.toFixed(3)},${s1v.toFixed(3)}; s2=${s2u.toFixed(3)},${s2v.toFixed(3)})`,
    );
  }

  // Neutral grayscale vertex-color AO (COLOR_0): darker at base than mid-trunk, R===G===B in [0.48, 1]
  check(Boolean(col && col.length === pos.length), 'Trunk emits vertex-color AO (color attribute)');
  check(thickMesh.material?.vertexColors === true, 'createTree default bark material enables vertexColors');
  let neutralOk = true;
  let baseAoSum = 0;
  let midAoSum = 0;
  const midRing = 7 * stride;
  for (let i = 0; i < pos.length; i += 3) {
    const r = col![i], g = col![i + 1], b = col![i + 2];
    if (Math.abs(r - g) > 1e-6 || Math.abs(g - b) > 1e-6 || r < 0.4799 || r > 1.0001) {
      neutralOk = false;
      break;
    }
  }
  for (let j = 0; j < segs; j++) {
    baseAoSum += col![j * 3];
    midAoSum += col![(midRing + j) * 3];
  }
  check(neutralOk, 'Trunk vertex-color AO is strictly neutral grayscale in [0.48, 1]');
  check(
    baseAoSum / segs < 0.65 && midAoSum / segs > 0.9,
    `Basal AO darkens ground contact cleanly (base=${(baseAoSum / segs).toFixed(3)}, mid=${(midAoSum / segs).toFixed(3)})`,
  );

  // Baked TreeGeometry forwards COLOR_0 on bark and fills 1.0 on ALL foliage vertices; non-tree geometries stay color-free
  const bakedTree = new L.TreeGeometry({habit: 'oval', seed: 4, detail: 'low'});
  const bCol = bakedTree.attributes.color?.array as Float32Array | undefined;
  const bIdx = bakedTree.index.array;
  const folGrp = bakedTree.groups.find((g: any) => g.materialIndex === 1);
  let allFolOne = Boolean(folGrp && bCol);
  if (folGrp && bCol) {
    for (let k = folGrp.start; k < folGrp.start + folGrp.count; k++) {
      const vi = bIdx[k] * 3;
      if (bCol[vi] !== 1 || bCol[vi + 1] !== 1 || bCol[vi + 2] !== 1) { allFolOne = false; break; }
    }
  }
  check(
    Boolean(bCol && bCol.length === bakedTree.attributes.position.array.length && bCol[0] < 0.7 && allFolOne),
    'Baked TreeGeometry carries bark AO and leaves all foliage vertices at 1.0',
  );
  const bakedMats = L.materials(bakedTree);
  const hexMats = L.materials(bakedTree, {bark: 0x554433, foliage: 0x336633});
  const optOutMats = L.materials(bakedTree, {bark: {color: 0x554433, vertexColors: false}});
  const nullArrMats = L.materials(bakedTree, [null, 0x00ff00]);
  check(
    bakedMats[0]?.vertexColors === true &&
      !bakedMats[1]?.vertexColors &&
      hexMats[0]?.vertexColors === true &&
      !hexMats[1]?.vertexColors &&
      optOutMats[0]?.vertexColors === false &&
      nullArrMats[0]?.color?.getHex?.() === 0x6c5846 &&
      nullArrMats[0]?.vertexColors === true,
    'materials() enables vertexColors on bark fallback & overrides, honors opt-out, and preserves array null fallback',
  );
  for (const [label, g] of [
    ['FenceGeometry', new L.FenceGeometry({path: [[0, 0, 0], [2, 0, 0]], detail: 'low'})],
    ['PlantGeometry', new L.PlantGeometry({kind: 'shrub', detail: 'low'})],
    ['TerrainGeometry', new L.TerrainGeometry({width: 4, depth: 4, detail: 'low'})],
    ['RetainingWallGeometry', new L.RetainingWallGeometry({path: [[0, 0, 0], [2, 0, 0]], detail: 'low'})],
    ['PathGeometry', new L.PathGeometry({path: [[0, 0, 0], [2, 0, 0]], detail: 'low'})],
  ] as const) {
    check(!g.attributes.color, `${label} emits no extra color attribute`);
  }
}

// 13. Custom textured bark keeps COLOR_0 vertex AO automatically (Web/Rust/Android via
//     glTF COLOR_0 × baseColorTexture; iOS via USD primvars:displayOcclusion → occlusion),
//     and procedural texture images are stored as GLB bufferViews (no data: URIs).
{
  const px = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    px[i * 4] = 90 + (i % 7) * 9;
    px[i * 4 + 1] = 70 + (i % 5) * 7;
    px[i * 4 + 2] = 50;
    px[i * 4 + 3] = 255;
  }
  const barkTex = new T.DataTexture(px, 8, 8);
  barkTex.needsUpdate = true;
  const texturedBark = new T.MeshStandardMaterial({map: barkTex, roughness: 0.9, name: 'TexturedBark'});
  const t1 = L.createTree({habit: 'oval', height: 6, foliage: false, seed: 11, detail: 'low'}, {bark: texturedBark});
  const t2 = L.createTree({habit: 'oval', height: 5, foliage: false, seed: 12, detail: 'low'}, {bark: texturedBark});
  // tslint:disable-next-line:no-any
  const trunkOf = (g: any) => g.getObjectByName('Trunk');
  const m1 = trunkOf(t1)?.material;
  const m2 = trunkOf(t2)?.material;
  check(m1?.vertexColors === true && m1?.map === barkTex, 'createTree textured custom bark gets a vertexColors clone keeping map');
  check(m1 === m2 && m1 !== texturedBark, 'Bark AO clone is shared across trees and leaves the caller material untouched');
  check(texturedBark.vertexColors !== true && m1?.name === 'TexturedBark', 'Caller bark keeps vertexColors=false; clone keeps material name');

  const optOut = new T.MeshStandardMaterial({map: barkTex});
  optOut.userData.vertexAO = false;
  const t3 = L.createTree({habit: 'oval', foliage: false, seed: 13, detail: 'low'}, {bark: optOut});
  check(trunkOf(t3)?.material === optOut, 'userData.vertexAO=false opts out of the bark AO clone');
  const vcBark = new T.MeshStandardMaterial({color: 0x664422, vertexColors: true});
  const t4 = L.createTree({habit: 'oval', foliage: false, seed: 14, detail: 'low'}, {bark: vcBark});
  check(trunkOf(t4)?.material === vcBark, 'Bark materials already using vertexColors are used as-is');

  const tScene = new T.Scene();
  tScene.add(t1);
  const tGlb = sceneToGLB(tScene);
  const tParsed = parseGLB(tGlb);
  // tslint:disable-next-line:no-any
  const tj = tParsed.gltf as any;
  const trunkNode = tj.nodes.find((n: any) => n.name === 'Trunk' && n.mesh !== undefined);
  const trunkPrim = trunkNode ? tj.meshes[trunkNode.mesh].primitives[0] : undefined;
  check(trunkPrim?.attributes?.COLOR_0 !== undefined, 'Exported textured Trunk primitive carries COLOR_0 vertex AO');
  check(
    tj.materials?.[trunkPrim?.material]?.pbrMetallicRoughness?.baseColorTexture !== undefined,
    'Exported textured Trunk keeps baseColorTexture alongside COLOR_0',
  );
  const imgs = tj.images ?? [];
  check(
    imgs.length > 0 &&
      imgs.every((im: any) => im.uri === undefined && typeof im.bufferView === 'number' && im.mimeType === 'image/png'),
    'GLB images are stored as BIN bufferViews with mimeType (no data: URIs)',
    JSON.stringify(imgs),
  );
  const ibv = imgs[0] ? tj.bufferViews[imgs[0].bufferView] : undefined;
  const sig = ibv && tParsed.bin
    ? Array.from(new Uint8Array(tParsed.bin, ibv.byteOffset ?? 0, 4))
    : [];
  check(
    sig.join(',') === '137,80,78,71' && (ibv?.byteOffset ?? 0) % 4 === 0,
    'Image bufferView is 4-byte aligned and holds PNG bytes',
    sig.join(','),
  );

  const usda = generateUSDA(tScene);
  check(/float\[\] primvars:displayOcclusion = \[/.test(usda), 'USDA textured bark emits primvars:displayOcclusion');
  check(
    /float inputs:occlusion\.connect = <[^>]*VertexOcclusionReader\.outputs:result>/.test(usda) &&
      /varname = "displayOcclusion"/.test(usda),
    'USDA textured bark wires displayOcclusion into UsdPreviewSurface occlusion',
  );
  const plainScene = new T.Scene();
  plainScene.add(L.createTree({habit: 'oval', foliage: false, seed: 11, detail: 'low'}));
  const plainUsda = generateUSDA(plainScene);
  check(
    !/displayOcclusion/.test(plainUsda) && /DisplayColorReader/.test(plainUsda),
    'Untextured default bark keeps displayColor diffuse path (no displayOcclusion)',
  );
}

// 14. Default tree realism polish: damped lower-trunk S-wiggle, calm botanical palettes +
//     Shadow/Mid/Sun roughness progression, untextured fallback, and auto-wired shared
//     ProceduralTexture.bark across all 6 habits + L1 (embed & defer).
console.log('\n[14] Default tree realism polish (trunk wiggle, botanical palettes, auto-wired bark)');
{
  // 14a. Lower-trunk S-wiggle is damped while scaffold limbs retain full gnarl
  const trunkOnly = L.createTree({
    habit: 'spreading',
    height: 12,
    spread: 10,
    forkHeight: 0.38,
    gnarl: 0.7,
    foliage: false,
    seed: 42,
    detail: 'medium',
  });
  const tGeo = trunkOnly.getObjectByName('Trunk').geometry;
  const tPos = tGeo.attributes.position.array as Float32Array;
  const tUv = tGeo.attributes.uv.array as Float32Array;
  let segs = 0;
  for (let j = 1; j < 40; j++) {
    if (Math.abs(tUv[j * 2 + 1]) > 1e-6) {
      segs = j - 1;
      break;
    }
  }
  const stride = segs + 1;
  const uMax = tUv[segs * 2];
  let maxTrunkDeflect = 0;
  let prevRingY = 0;
  let measuredRings = 0;
  for (let r = 1; r < 30; r++) {
    const base = r * stride;
    if ((base + segs) * 3 + 2 >= tPos.length) break;
    if (Math.abs(tUv[base * 2]) > 1e-6 || Math.abs(tUv[(base + segs) * 2] - uMax) > 1e-5) break;
    let sx = 0, sy = 0, sz = 0;
    for (let j = 0; j < segs; j++) {
      const idx = (base + j) * 3;
      sx += tPos[idx];
      sy += tPos[idx + 1];
      sz += tPos[idx + 2];
    }
    const ry = sy / segs;
    if (ry <= prevRingY + 1e-4) break;
    prevRingY = ry;
    measuredRings++;
    maxTrunkDeflect = Math.max(maxTrunkDeflect, Math.hypot(sx / segs, sz / segs));
  }
  check(
    measuredRings >= 8 && maxTrunkDeflect > 0.005 && maxTrunkDeflect < 0.22,
    `Damped lower-trunk wiggle at gnarl=0.7 stays organic yet sturdy (rings=${measuredRings}, maxDeflect=${maxTrunkDeflect.toFixed(4)}m)`,
  );

  // Scaffold limbs still respond strongly to full gnarl (0 vs 0.7)
  const straightLimbs = new L.TreeGeometry({
    habit: 'spreading',
    height: 12,
    spread: 10,
    forkHeight: 0.38,
    gnarl: 0,
    foliage: false,
    seed: 42,
    detail: 'low',
  });
  const gnarledLimbs = new L.TreeGeometry({
    habit: 'spreading',
    height: 12,
    spread: 10,
    forkHeight: 0.38,
    gnarl: 0.7,
    foliage: false,
    seed: 42,
    detail: 'low',
  });
  const spA = straightLimbs.attributes.position.array as Float32Array;
  const spB = gnarledLimbs.attributes.position.array as Float32Array;
  let maxUpperDiff = 0;
  for (let i = 0; i < Math.min(spA.length, spB.length); i += 3) {
    if (spA[i + 1] > 12 * 0.42) {
      maxUpperDiff = Math.max(maxUpperDiff, Math.hypot(spA[i] - spB[i], spA[i + 1] - spB[i + 1], spA[i + 2] - spB[i + 2]));
    }
  }
  check(
    maxUpperDiff > 0.45,
    `Scaffold limbs retain full gnarl deflection (maxUpperDiff=${maxUpperDiff.toFixed(3)}m)`,
  );

  // 14b. Calm botanical foliage palettes + [0.88, 0.84, 0.76] Shadow/Mid/Sun roughness
  const expectedTones: Record<string, [number, number, number]> = {
    spreading: [0x364f2c, 0x4f6e3e, 0x7e9d5d],
    oval: [0x3a542f, 0x547443, 0x82a260],
    conifer: [0x2a4530, 0x3f6145, 0x628562],
    columnar: [0x2f4b32, 0x456847, 0x6c9067],
    'multi-stem': [0x3f5834, 0x5b7a4a, 0x88a668],
    palm: [0x3e5c2d, 0x5a7f40, 0x89ab60],
  };
  const expRough = [0.88, 0.84, 0.76];
  const bucketNames = ['FoliageShadow', 'FoliageMid', 'FoliageSun'];
  for (const [habit, tones] of Object.entries(expectedTones)) {
    const tr = L.createTree({habit, seed: 77, detail: 'medium'});
    for (let b = 0; b < 3; b++) {
      const m = tr.getObjectByName(bucketNames[b])?.material;
      if (!m) continue;
      check(
        m.color?.getHex?.() === tones[b] && Math.abs((m.roughness ?? 0) - expRough[b]) < 1e-6,
        `${habit} ${bucketNames[b]} uses calm tone 0x${tones[b].toString(16)} and roughness=${expRough[b]}`,
      );
    }
  }
  // Caller-provided materials.foliage remains untouched
  const customFol = new T.MeshStandardMaterial({color: 0xcc5522, roughness: 0.42});
  const customFolTree = L.createTree({habit: 'spreading', seed: 19, detail: 'low'}, {foliage: customFol});
  check(
    customFolTree.getObjectByName('FoliageMid')?.material === customFol &&
      Math.abs(customFol.roughness - 0.42) < 1e-6,
    'Caller-provided materials.foliage is preserved untouched',
  );

  // 14c. Clean untextured fallback BEFORE proceduralPlugin is registered
  const fallbackTree = L.createTree({habit: 'spreading', foliage: false, seed: 5, detail: 'low'});
  const fbMat = fallbackTree.getObjectByName('Trunk').material;
  check(
    !fbMat.map && !fbMat.normalMap && !fbMat.aoMap && fbMat.vertexColors === true && Math.abs(fbMat.roughness - 0.92) < 1e-6,
    'Without ProceduralTexture installed, createTree falls back cleanly to flat vertexColors bark (roughness=0.92)',
  );

  // 14d. Auto-wired shared ProceduralTexture.bark AFTER proceduralPlugin is registered
  registerPlugin(proceduralPlugin);
  const allHabits = ['spreading', 'oval', 'columnar', 'conifer', 'multi-stem', 'palm'] as const;
  const sixScene = new T.Scene();
  // tslint:disable-next-line:no-any
  const barkMats: any[] = [];
  for (let i = 0; i < allHabits.length; i++) {
    const t = L.createTree({habit: allHabits[i], seed: 100 + i, detail: 'low'});
    t.position.set(i * 6, 0, 0);
    sixScene.add(t);
    barkMats.push(t.getObjectByName('Trunk').material);
  }
  check(
    barkMats.every(
      (m) =>
        Boolean(m.map) &&
        Boolean(m.normalMap) &&
        Boolean(m.roughnessMap) &&
        m.roughnessMap === m.metalnessMap &&
        m.aoMap === m.roughnessMap &&
        m.vertexColors === true &&
        Math.abs(m.roughness - 1.0) < 1e-6 &&
        Math.abs(m.metalness) < 1e-6,
    ),
    'With ProceduralTexture installed, all 6 habits auto-wire shared ORM bark maps + vertexColors=true',
  );
  check(
    barkMats.every(
      (m) => m.map === barkMats[0].map && m.normalMap === barkMats[0].normalMap && m.aoMap === barkMats[0].aoMap,
    ),
    'All 6 habits share identical ProceduralTexture.bark texture objects',
  );
  const distinctBarkHexes = new Set(barkMats.map((m) => m.color?.getHex?.()));
  check(distinctBarkHexes.size === 6, `All 6 habits keep distinct calibrated bark tints (got ${distinctBarkHexes.size})`);

  // Embed mode: 6-habit scene uses strictly <= 3 images total (fits SECURITY_3D_MAX_TEXTURES=16)
  const sixEmbGlb = sceneToGLB(sixScene);
  const sixEmbParsed = parseGLB(sixEmbGlb);
  // tslint:disable-next-line:no-any
  const sixEmbJ = sixEmbParsed.gltf as any;
  check(
    (sixEmbJ.images?.length ?? 0) === 3,
    `6-habit createTree embed GLB emits exactly 3 shared bark images (got ${sixEmbJ.images?.length ?? 0})`,
  );
  // Defer mode: 0 images, deferred=true, preset='bark', baseTint, COLOR_0 preserved, no double-darkening in USDA
  const sixDefGlb = sceneToGLB(sixScene, {proceduralTextures: 'defer'});
  const sixDefParsed = parseGLB(sixDefGlb);
  // tslint:disable-next-line:no-any
  const sixDefJ = sixDefParsed.gltf as any;
  const defBarkMats = (sixDefJ.materials ?? []).filter((m: any) => m.extras?.xr?.material?.preset === 'bark');
  check(
    (sixDefJ.images?.length ?? 0) === 0 &&
      defBarkMats.length === 6 &&
      defBarkMats.every(
        (m: any) =>
          m.extras?.xr?.material?.deferred === true &&
          Array.isArray(m.extras?.xr?.material?.baseTint),
      ),
    `6-habit createTree defer GLB emits 0 images and 6 deferred bark recipes with per-habit baseTint`,
  );
  const defUsda = generateUSDA(sixDefGlb);
  const spreadDefBc = defBarkMats[0]?.pbrMetallicRoughness?.baseColorFactor as number[] | undefined;
  const fbRgbs = Array.from(
    defUsda.matchAll(/DisplayColorReader[\s\S]*?float3 inputs:fallback = \(([^,]+),\s*([^,]+),\s*([^)]+)\)/g),
    (m) => [Number(m[1]), Number(m[2]), Number(m[3])],
  );
  const spreadFb =
    spreadDefBc &&
    fbRgbs.find(
      (rgb) =>
        Math.abs(rgb[0] - spreadDefBc[0]) < 0.01 &&
        Math.abs(rgb[1] - spreadDefBc[1]) < 0.01 &&
        Math.abs(rgb[2] - spreadDefBc[2]) < 0.01,
    );
  const allBarkFbsMatch = defBarkMats.every((m: any) => {
    const bc = m?.pbrMetallicRoughness?.baseColorFactor as number[] | undefined;
    return Boolean(
      bc &&
        fbRgbs.some(
          (rgb) =>
            Math.abs(rgb[0] - bc[0]) < 0.01 &&
            Math.abs(rgb[1] - bc[1]) < 0.01 &&
            Math.abs(rgb[2] - bc[2]) < 0.01,
        ),
    );
  });
  check(
    Boolean(
      defUsda.includes('DisplayColorReader') &&
        !defUsda.includes('nan') &&
        spreadFb &&
        spreadFb[0] > 0.11 &&
        allBarkFbsMatch,
    ),
    `Untextured GLB->USDA fallback from deferred createTree GLB matches baseColorFactor without double-darkening (spreading=${spreadFb?.map((v) => v.toFixed(4)).join(', ')} vs bc=${spreadDefBc?.slice(0, 3).map((v) => v.toFixed(4)).join(', ')}, matched=${fbRgbs.length})`,
  );

  // Guarded ProceduralTexture.bark mock resilience: throwing bark() or empty {} falls back cleanly
  for (const [label, mockBark] of [
    ['throwing bark()', () => { throw new Error('boom'); }],
    ['empty {} bark()', () => ({})],
  ] as const) {
    const mockReg: {authorNamespace: Record<string, unknown>} = {
      authorNamespace: {ProceduralTexture: {bark: mockBark}},
    };
    const mockNs = installLandscapeKit(THREE, mockReg) as {Landscape: typeof L};
    const tMock = mockNs.Landscape.createTree({habit: 'spreading', foliage: false, seed: 5, detail: 'low'});
    const mMock = tMock.getObjectByName('Trunk').material;
    check(
      !mMock.map && !mMock.normalMap && mMock.vertexColors === true && Math.abs(mMock.roughness - 0.92) < 1e-6,
      `Malformed ProceduralTexture.${label} falls back cleanly to flat vertexColors bark (roughness=0.92)`,
    );
  }

  // L1 Front Yard with ProceduralTexture installed compiles within strict 16-texture limit (=== 3 images!)
  let repoRoot = __dirname;
  while (!fs.existsSync(path.join(repoRoot, 'evals/fixtures/l1_front_yard.js'))) {
    const parent = path.dirname(repoRoot);
    if (parent === repoRoot) break;
    repoRoot = parent;
  }
  const l1Src = fs.readFileSync(path.join(repoRoot, 'evals/fixtures/l1_front_yard.js'), 'utf8');
  const l1Scene = new T.Scene();
  new Function('THREE', 'scene', l1Src)(T, l1Scene);
  const l1Glb = sceneToGLB(l1Scene);
  const l1Parsed = parseGLB(l1Glb);
  // tslint:disable-next-line:no-any
  const l1J = l1Parsed.gltf as any;
  const l1Diags = getLastConversionDiagnostics();
  check(
    (l1J.images?.length ?? 0) <= 3 && !l1Diags.some((d) => d.severity === 'error' || d.code === 'TL105'),
    `L1 front yard with auto-wired procedural bark emits <= 3 images (${l1J.images?.length ?? 0}) and 0 errors`,
  );
}

console.log(`\n=== kit_landscape_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
