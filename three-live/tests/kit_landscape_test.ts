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

import {parseGLB} from '../src/glb-utils';
import {installLandscapeKit, landscapeKitPlugin} from '../src/kit-landscape';
import {framesPlugin} from '../src/kits/frames';
import {
  landscapeSemanticPack,
  STANDARD_SEMANTIC_DOMAIN_PACKS,
} from '../src/kits/semantic-domain-types';
import {registerPlugin} from '../src/plugin';
import {SemanticDocumentStore} from '../src/semantic-document';
import {
  clearAuthorDiagnostics,
  clearAuthorWarnings,
  getAuthorDiagnostics,
  getAuthorWarnings,
  THREE,
} from '../src/three-author';
import {getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';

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

console.log(`\n=== kit_landscape_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
