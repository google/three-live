/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Phase G6 tests for Science P0 data contracts:
 * - Bounded 3D grid inputs on `IsoSurfaceGeometry` and `VectorFieldGeometry`
 *   (rectangular dims, resolution cap, non-finite `TL211` rejection, `range`/`unit`/`colormap` metadata)
 * - Stable atom identity, `bondsInferred` / `secondaryStructureInferred` flags, and
 *   instanced `createMoleculeGroup` with `EXT_mesh_gpu_instancing` + `extras.instanceIds` picking.
 */

import {installScienceKit, scienceKitPlugin} from '../src/kits';
import {registerPlugin} from '../src/plugin';
import {THREE} from '../src/three-author';
import {getLastConversionDiagnostics, sceneToGLB} from '../src/three-convert';
import {parseGLB} from '../src/glb-utils';
import {hydrateGLBDataToThree} from '../src/three-hydrate';

registerPlugin(scienceKitPlugin);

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

function near(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

// Watertight 2-manifold audit
// tslint:disable-next-line:no-any
function auditWatertight(geom: any, label: string): void {
  const pos = geom.getAttribute('position');
  const idx = geom.getIndex();
  assert(Boolean(pos && idx && pos.count >= 4 && idx.count >= 12), `${label}: non-empty indexed geometry`);
  if (!pos || !idx) return;
  let allFinite = true;
  for (let i = 0; i < pos.array.length; i++) {
    if (!Number.isFinite(pos.array[i])) {
      allFinite = false;
      break;
    }
  }
  assert(allFinite, `${label}: all vertex coordinates finite`);

  const q = (v: number) => Math.round(v * 1e4);
  const vKey = (i: number) => `${q(pos.getX(i))},${q(pos.getY(i))},${q(pos.getZ(i))}`;
  const halfEdges = new Map<string, number>();
  let deg = 0;
  let vol6 = 0;
  const arr = idx.array;
  for (let t = 0; t < arr.length; t += 3) {
    const a = arr[t],
      b = arr[t + 1],
      c = arr[t + 2];
    const ka = vKey(a),
      kb = vKey(b),
      kc = vKey(c);
    if (ka === kb || kb === kc || kc === ka) {
      deg++;
      continue;
    }
    for (const e of [`${ka}|${kb}`, `${kb}|${kc}`, `${kc}|${ka}`]) {
      halfEdges.set(e, (halfEdges.get(e) ?? 0) + 1);
    }
    const ax = pos.getX(a),
      ay = pos.getY(a),
      az = pos.getZ(a);
    const bx = pos.getX(b),
      by = pos.getY(b),
      bz = pos.getZ(b);
    const cx = pos.getX(c),
      cy = pos.getY(c),
      cz = pos.getZ(c);
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  let open = 0;
  let dup = 0;
  for (const [k, cnt] of halfEdges.entries()) {
    if (cnt > 1) dup += cnt - 1;
    const [u, v] = k.split('|');
    if (!halfEdges.has(`${v}|${u}`)) open++;
  }
  assert(
    open === 0 && dup === 0 && deg === 0 && vol6 > 0,
    `${label}: watertight 2-manifold (open=${open}, dup=${dup}, deg=${deg}, vol=${(vol6 / 6).toExponential(2)})`,
  );
}

// tslint:disable-next-line:no-any
const T = THREE as any;
const mat = new THREE.MeshStandardMaterial({color: 0xffffff, roughness: 0.4, metalness: 0.1});

console.log('=== Running science_grids_atoms_g6_test.ts (Phase G6) ===');

// 1. Self-containment via Function.prototype.toString()
{
  const fn = new Function(`return (${installScienceKit.toString()});`)();
  const isoReg: {authorNamespace?: Record<string, unknown>} = {};
  fn(THREE, isoReg);
  const sci = isoReg.authorNamespace?.Science as Record<string, unknown> | undefined;
  assert(Boolean(sci && typeof sci.createMoleculeGroup === 'function'), 'installScienceKit serializes cleanly via Function.prototype.toString() with createMoleculeGroup');
}

// 2. Bounded 3D scalar grid on IsoSurfaceGeometry (rectangular dims + exact sphere radius)
{
  const nx = 13,
    ny = 15,
    nz = 17;
  const vals = new Float32Array(nx * ny * nz);
  for (let iz = 0; iz < nz; iz++) {
    const z = -1 + (2 * iz) / (nz - 1);
    for (let iy = 0; iy < ny; iy++) {
      const y = -1 + (2 * iy) / (ny - 1);
      for (let ix = 0; ix < nx; ix++) {
        const x = -1 + (2 * ix) / (nx - 1);
        vals[ix + nx * (iy + ny * iz)] = 0.6 * 0.6 - (x * x + y * y + z * z);
      }
    }
  }
  const iso = new T.Science.IsoSurfaceGeometry({
    grid: {dims: [nx, ny, nz], values: vals, bounds: 1.0, unit: 'e/A^3', range: [-1.0, 0.36]},
    isoLevel: 0,
    colormap: 'plasma',
    vertexColors: true,
  });
  auditWatertight(iso, 'IsoSurfaceGeometry (rectangular 13x15x17 scalar grid)');
  assert(
    iso.userData.unit === 'e/A^3' &&
      iso.userData.colormap === 'plasma' &&
      Array.isArray(iso.userData.range) &&
      near(iso.userData.range[0], -1.0) &&
      near(iso.userData.range[1], 0.36) &&
      iso.userData.gridDims?.[0] === 13 &&
      iso.userData.gridDims?.[2] === 17,
    'IsoSurfaceGeometry carries unit, range, colormap, and gridDims metadata',
  );
  const tex = T.Science.colormapTexture({source: iso});
  assert(
    tex.userData?.colormap === 'plasma' && tex.userData?.unit === 'e/A^3' && near(tex.userData?.range?.[0], -1.0),
    'colormapTexture inherits colormap/range/unit from IsoSurfaceGeometry source',
  );
  const legGeom = new THREE.PlaneGeometry(0.1, 1.0, 1, 8);
  T.Science.applyVertexColormap(legGeom, (_x: number, y: number) => y, {source: iso});
  assert(
    legGeom.userData?.colormap === 'plasma' && legGeom.userData?.unit === 'e/A^3',
    'applyVertexColormap inherits colormap/range/unit from IsoSurfaceGeometry source',
  );
  const isoMeshWrap = new THREE.Mesh(iso, mat);
  const texFromMesh = T.Science.colormapTexture({source: isoMeshWrap});
  assert(
    texFromMesh.userData?.colormap === 'plasma' && texFromMesh.userData?.unit === 'e/A^3',
    'colormapTexture inherits metadata from wrapping THREE.Mesh geometry.userData',
  );

  // Physical-unit isoLevel (> 100, e.g. Kelvin 300) is not clamped to [-100, 100] on bounded grids
  const kVals = new Float32Array(7 * 7 * 7);
  for (let iz = 0; iz < 7; iz++) {
    const z = -1 + (2 * iz) / 6;
    for (let iy = 0; iy < 7; iy++) {
      const y = -1 + (2 * iy) / 6;
      for (let ix = 0; ix < 7; ix++) {
        const x = -1 + (2 * ix) / 6;
        kVals[ix + 7 * (iy + 7 * iz)] = 350 - 150 * (x * x + y * y + z * z);
      }
    }
  }
  const kelvinIso = new T.Science.IsoSurfaceGeometry({
    grid: {dims: [7, 7, 7], values: kVals, bounds: 1.0, unit: 'K'},
    isoLevel: 300,
  });
  auditWatertight(kelvinIso, 'IsoSurfaceGeometry (Kelvin-scale isoLevel=300 bounded grid)');
  assert(kelvinIso.userData.isoLevel === 300, `Bounded grid preserves isoLevel=300 (got ${kelvinIso.userData.isoLevel})`);

  // Non-integer dims & > MAX_GRID^3 total cells rejected with TL211
  const floatDimIso = new T.Science.IsoSurfaceGeometry({
    grid: {dims: [3.5, 4, 4] as unknown as [number, number, number], values: new Float32Array(64)},
  });
  assert(floatDimIso.userData.gridRejected === true, 'Non-integer grid.dims rejected with gridRejected=true');
  const hugeDimIso = new T.Science.IsoSurfaceGeometry({
    grid: {dims: [200, 200, 200], values: new Float32Array(16)},
  });
  assert(hugeDimIso.userData.gridRejected === true, 'Oversized > MAX_GRID^3 dims rejected cleanly');
}

// 3. Boundary-touching positive grid closes cleanly via 1-voxel exterior padding
{
  const n = 8;
  const vals = new Float32Array(n * n * n).fill(1.0);
  const boxIso = new T.Science.IsoSurfaceGeometry({
    grid: {dims: [n, n, n], values: vals, bounds: 0.5},
    isoLevel: 0,
  });
  auditWatertight(boxIso, 'IsoSurfaceGeometry (all-positive boundary-touching grid)');
}

// 4. Resolution cap (> MAX_SCI_ISOSURFACE_RES) & non-finite value rejection (TL211)
{
  const bigScene = new THREE.Scene();
  const bigVals = new Float32Array(50 * 4 * 4);
  for (let iz = 0; iz < 4; iz++) {
    for (let iy = 0; iy < 4; iy++) {
      for (let ix = 0; ix < 50; ix++) {
        const u = (ix / 49) * 2 - 1;
        const v = (iy / 3) * 2 - 1;
        const w = (iz / 3) * 2 - 1;
        bigVals[ix + 50 * (iy + 4 * iz)] = 0.5 - (u * u + v * v + w * w);
      }
    }
  }
  const cappedIso = new T.Science.IsoSurfaceGeometry({
    grid: {dims: [50, 4, 4], values: bigVals, bounds: 1.0},
    isoLevel: 0,
  });
  auditWatertight(cappedIso, 'IsoSurfaceGeometry (50x4x4 capped to 48x4x4)');
  assert(cappedIso.userData.gridDims?.[0] === 48, `Oversized grid X dim capped to 48 (got ${cappedIso.userData.gridDims?.[0]})`);

  const nanVals = new Float32Array(6 * 6 * 6).fill(0.2);
  nanVals[42] = Number.NaN;
  const badIso = new T.Science.IsoSurfaceGeometry({
    grid: {dims: [6, 6, 6], values: nanVals, bounds: 1.0},
    isoLevel: 0,
  });
  auditWatertight(badIso, 'IsoSurfaceGeometry (NaN grid rejected safely)');
  assert(badIso.userData.gridRejected === true && badIso.userData.nonFiniteCount === 1, 'IsoSurfaceGeometry flags gridRejected & nonFiniteCount on NaN input');

  const mCap = new THREE.Mesh(cappedIso, mat);
  mCap.name = 'CappedIso';
  const mBad = new THREE.Mesh(badIso, mat);
  mBad.name = 'BadIso';
  bigScene.add(mCap, mBad);
  sceneToGLB(bigScene);
  const diags = getLastConversionDiagnostics();
  assert(
    diags.some((d) => d.code === 'TL211' && d.symbol === 'IsoSurfaceGeometry.grid.dims'),
    'Oversized IsoSurfaceGeometry grid emits TL211 diagnostic',
  );
  assert(
    diags.some((d) => d.code === 'TL211' && d.symbol === 'IsoSurfaceGeometry.grid.values'),
    'Non-finite IsoSurfaceGeometry grid emits TL211 diagnostic',
  );
}

// 5. Bounded 3D vector grid on VectorFieldGeometry (valid + non-finite rejection + colormap)
{
  const gx = 4,
    gy = 4,
    gz = 3;
  const vVals = new Float32Array(gx * gy * gz * 3);
  for (let iz = 0; iz < gz; iz++) {
    for (let iy = 0; iy < gy; iy++) {
      for (let ix = 0; ix < gx; ix++) {
        const off = (ix + gx * (iy + gy * iz)) * 3;
        vVals[off] = -(iy - 1.5);
        vVals[off + 1] = ix - 1.5;
        vVals[off + 2] = 0.25;
      }
    }
  }
  const vf = new T.Science.VectorFieldGeometry({
    grid: {dims: [gx, gy, gz], values: vVals, bounds: [[-1, 1], [-1, 1], [-0.5, 0.5]], unit: 'm/s'},
    colormap: 'turbo',
    vertexColors: true,
  });
  auditWatertight(vf, 'VectorFieldGeometry (4x4x3 bounded vector grid)');
  assert(
    vf.userData.unit === 'm/s' &&
      vf.userData.colormap === 'turbo' &&
      vf.userData.glyphCount === gx * gy * gz &&
      Boolean(vf.getAttribute('color')),
    'VectorFieldGeometry bounded grid sets unit, colormap, glyphCount, and vertex colors',
  );

  const badV = new Float32Array(3 * 3 * 3 * 3).fill(1.0);
  badV[7] = Infinity;
  const badVf = new T.Science.VectorFieldGeometry({
    grid: {dims: [3, 3, 3], values: badV, bounds: 1.0},
  });
  auditWatertight(badVf, 'VectorFieldGeometry (Infinity grid rejected safely)');
  assert(badVf.userData.gridRejected === true && badVf.userData.nonFiniteCount === 1, 'VectorFieldGeometry flags gridRejected on Infinity input');
  const vScene = new THREE.Scene();
  vScene.add(new THREE.Mesh(badVf, mat));
  sceneToGLB(vScene);
  assert(
    getLastConversionDiagnostics().some((d) => d.code === 'TL211' && d.symbol === 'VectorFieldGeometry.grid.values'),
    'Non-finite VectorFieldGeometry grid emits TL211 diagnostic',
  );
}

// 6. MoleculeGeometry inferred bonds & RibbonGeometry inferred SS flags
{
  const inferredMol = new T.Science.MoleculeGeometry({
    atoms: [
      {element: 'O', position: [0, 0, 0], chain: 'A', resSeq: 1, resName: 'HOH', atomName: 'O', recordType: 'HETATM'},
      {element: 'H', position: [0.96, 0, 0], chain: 'A', resSeq: 1, resName: 'HOH', atomName: 'H1', recordType: 'HETATM'},
      {element: 'H', position: [-0.24, 0.93, 0], chain: 'A', resSeq: 1, resName: 'HOH', atomName: 'H2', recordType: 'HETATM'},
    ],
  });
  assert(inferredMol.userData.bondsInferred === true && inferredMol.userData.bondCount === 2, 'MoleculeGeometry flags bondsInferred=true when bonds omitted');
  assert(
    Array.isArray(inferredMol.userData.atomIds) &&
      inferredMol.userData.atomIds[0] === 'A:HOH1:O' &&
      inferredMol.userData.atomIds[2] === 'A:HOH1:H2',
    'MoleculeGeometry derives canonical chain:resName+resSeq:atomName IDs',
  );

  const explicitMol = new T.Science.MoleculeGeometry({
    atoms: [
      {id: 'custom-1', element: 'C', position: [0, 0, 0]},
      {id: 'custom-2', element: 'C', position: [1.54, 0, 0]},
    ],
    bonds: [[0, 1]],
  });
  assert(explicitMol.userData.bondsInferred === false && explicitMol.userData.atomIds[0] === 'custom-1', 'MoleculeGeometry sets bondsInferred=false when bonds provided and honors explicit id');

  const inferredRib = new T.Science.RibbonGeometry({
    points: [[0, 0, 0], [1, 0.5, 0], [2, 1.0, 0.5], [3, 1.5, 0]],
  });
  assert(inferredRib.userData.secondaryStructureInferred === true, 'RibbonGeometry flags secondaryStructureInferred=true when kinds/spans omitted');
  const explicitRib = new T.Science.RibbonGeometry({
    points: [[0, 0, 0], [1, 0.5, 0], [2, 1.0, 0.5], [3, 1.5, 0]],
    spans: [{from: 0, to: 3, kind: 'helix'}],
  });
  assert(explicitRib.userData.secondaryStructureInferred === false, 'RibbonGeometry flags secondaryStructureInferred=false when spans provided');
}

// 7. Instanced createMoleculeGroup + multi-representation + GLB EXT_mesh_gpu_instancing + hydration picking tags
{
  const atoms = [
    {id: 'A:LIG201:C1', element: 'C', position: [0, 0, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C1', scalar: 0.2, recordType: 'HETATM'},
    {id: 'A:LIG201:C2', element: 'C', position: [1.53, 0, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'C2', scalar: 0.6, recordType: 'HETATM'},
    {id: 'A:LIG201:O1', element: 'O', position: [-0.48, 1.35, 0], chain: 'A', resSeq: 201, resName: 'LIG', atomName: 'O1', scalar: 0.95, recordType: 'HETATM'},
  ];
  const molGrp = T.Science.createMoleculeGroup({
    name: 'TestLigand',
    layer: 'ligand',
    atoms,
    bonds: [[0, 1], [0, 2, 2]],
    representations: ['ball-and-stick', 'space-filling', 'licorice'],
    colormap: 'viridis',
    domain: [0, 1],
    scale: 0.1,
  });
  assert(molGrp.children.length === 3, `createMoleculeGroup creates 3 representation sub-groups (got ${molGrp.children.length})`);
  assert(
    molGrp.children[0].visible === true && molGrp.children[1].visible === false && molGrp.children[2].visible === false,
    'createMoleculeGroup shows primary representation and hides alternates',
  );
  const bsAtoms = molGrp.children[0].children.find((c: {name: string}) => c.name === 'TestLigand_ball-and-stick_Atoms');
  const bsBonds = molGrp.children[0].children.find((c: {name: string}) => c.name === 'TestLigand_ball-and-stick_Bonds');
  assert(
    Boolean(bsAtoms?.isInstancedMesh) &&
      bsAtoms.count === 3 &&
      bsAtoms.userData.instanceIds[2] === 'A:LIG201:O1',
    'createMoleculeGroup emits InstancedMesh atoms with exact instanceIds',
  );
  assert(
    Boolean(bsBonds?.isInstancedMesh) && bsBonds.count === 3,
    `createMoleculeGroup emits InstancedMesh bonds (1 single + 1 double = 3 segments, got ${bsBonds?.count})`,
  );

  const scene = new THREE.Scene();
  scene.add(molGrp);
  const glbBytes = sceneToGLB(scene);
  const cleanDiags = getLastConversionDiagnostics().filter((d) => d.code === 'TL210' || d.code === 'TL211');
  assert(cleanDiags.length === 0, 'Valid createMoleculeGroup emits zero TL210/TL211', JSON.stringify(cleanDiags));

  const parsed = parseGLB(glbBytes);
  const atomsNode = parsed.gltf.nodes?.find((n) => n.name === 'TestLigand_ball-and-stick_Atoms');
  assert(
    Boolean(atomsNode?.extensions?.EXT_mesh_gpu_instancing?.attributes?._COLOR_0) &&
      Array.isArray(atomsNode?.extras?.instanceIds) &&
      atomsNode.extras.instanceIds[1] === 'A:LIG201:C2',
    'GLB exports EXT_mesh_gpu_instancing (_COLOR_0) and extras.instanceIds for atom picking',
  );

  const hydrated = hydrateGLBDataToThree(parsed, THREE);
  // tslint:disable-next-line:no-any
  let hydratedAtoms: any = null;
  hydrated.scene.traverse((o: {name?: string}) => {
    if (o.name === 'TestLigand_ball-and-stick_Atoms') hydratedAtoms = o;
  });
  assert(
    Boolean(hydratedAtoms?.isInstancedMesh) &&
      hydratedAtoms.count === 3 &&
      hydratedAtoms.userData?.instanceIds?.[0] === 'A:LIG201:C1' &&
      hydratedAtoms.userData?.instanceIds?.[2] === 'A:LIG201:O1',
    'hydrateGLBDataToThree restores InstancedMesh + userData.instanceIds for ThreeJsView picking',
  );
}

console.log(`\n=== science_grids_atoms_g6_test.ts: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
