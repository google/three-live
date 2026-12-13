// Fixture L1: Front Yard Landscape with 6 Trees, Plant Patches, and Site Grading
// Exercises THREE.Landscape at detail: 'medium' within strict 100k vertex / 1,000 mesh limits:
// TerrainGeometry (gradePoints), RetainingWallGeometry (curved w/ coping),
// PathGeometry (sloped entry walkway w/ curbs), FenceGeometry (stepped shiplap),
// 6 instanced trees via createTree across all 6 habits, and 4 instanced plant patches.

const gradePts = [
  [-12, 0.0, 9],
  [0, 0.0, 9],
  [12, 0.0, 9],
  [-12, 0.45, 0],
  [0, 0.5, 0],
  [12, 0.55, 0],
  [-12, 1.15, -9],
  [0, 1.2, -9],
  [12, 1.25, -9],
];

// Deterministic grade sampler matching TerrainGeometry IDW profile for placement.
function gradeY(x, z) {
  let wSum = 0;
  let ySum = 0;
  for (let i = 0; i < gradePts.length; i++) {
    const dx = x - gradePts[i][0];
    const dz = z - gradePts[i][2];
    const d2 = dx * dx + dz * dz;
    if (d2 < 1e-8) return gradePts[i][1];
    const w = 1 / (d2 + 0.04);
    wSum += w;
    ySum += w * gradePts[i][1];
  }
  return ySum / wSum;
}

const lawnMat = new THREE.MeshStandardMaterial({color: 0x5c7c3e, roughness: 0.92, metalness: 0.0});
const earthMat = new THREE.MeshStandardMaterial({color: 0x5b4636, roughness: 0.95, metalness: 0.0});
const wallMat = new THREE.MeshStandardMaterial({color: 0x9b9488, roughness: 0.88, metalness: 0.0});
const copingMat = new THREE.MeshStandardMaterial({color: 0xc2bbb0, roughness: 0.78, metalness: 0.0});
const paverMat = new THREE.MeshStandardMaterial({color: 0xb6aea0, roughness: 0.84, metalness: 0.0});
const curbMat = new THREE.MeshStandardMaterial({color: 0x8d877d, roughness: 0.85, metalness: 0.0});
const cedarMat = new THREE.MeshStandardMaterial({color: 0x8f623d, roughness: 0.82, metalness: 0.0});
const frameMat = new THREE.MeshStandardMaterial({color: 0x3b332d, roughness: 0.86, metalness: 0.05});

// 1. Graded front yard terrain (walkable)
const terrain = new THREE.Mesh(
  new THREE.Landscape.TerrainGeometry({
    width: 24,
    depth: 18,
    gradePoints: gradePts,
    skirtDepth: 0.65,
    uvScale: 2.5,
    detail: 'medium',
  }),
  [lawnMat, earthMat],
);
terrain.name = 'L1_Terrain';
terrain.userData.layer = 'site';
scene.add(terrain);

// 2. Curved retaining wall with coping along front terrace transition
const wallPath = [
  [-9.5, gradeY(-9.5, 2.8), 2.8],
  [-5.5, gradeY(-5.5, 3.2), 3.2],
  [-2.0, gradeY(-2.0, 3.0), 3.0],
];
const retainingWall = new THREE.Mesh(
  new THREE.Landscape.RetainingWallGeometry({
    path: wallPath,
    height: [0.65, 0.85, 0.65],
    thickness: 0.32,
    coping: true,
    copingHeight: 0.07,
    copingOverhang: 0.04,
    footingDepth: 0.2,
    detail: 'medium',
  }),
  [wallMat, copingMat],
);
retainingWall.name = 'L1_RetainingWall';
retainingWall.userData.layer = 'hardscape';
scene.add(retainingWall);

// 3. Sloped entry walkway from street (+Z) up to front entry (-Z)
const pathPts = [
  [0.6, gradeY(0.6, 8.2), 8.2],
  [0.2, gradeY(0.2, 4.0), 4.0],
  [-0.3, gradeY(-0.3, 0.0), 0.0],
  [0.0, gradeY(0.0, -4.5), -4.5],
  [0.0, gradeY(0.0, -7.8), -7.8],
];
const entryPath = new THREE.Mesh(
  new THREE.Landscape.PathGeometry({
    path: pathPts,
    width: [2.2, 1.7, 1.6, 1.6, 2.0],
    thickness: 0.08,
    crown: 0.015,
    curb: true,
    curbWidth: 0.12,
    curbHeight: 0.08,
    detail: 'medium',
  }),
  [paverMat, curbMat],
);
entryPath.name = 'L1_EntryPath';
entryPath.userData.layer = 'hardscape';
scene.add(entryPath);

// 4. Stepped shiplap perimeter fence along west boundary
const fencePath = [
  [-11.2, gradeY(-11.2, 7.5), 7.5],
  [-11.2, gradeY(-11.2, 2.5), 2.5],
  [-11.2, gradeY(-11.2, -2.5), -2.5],
  [-11.2, gradeY(-11.2, -7.5), -7.5],
];
const sideFence = new THREE.Mesh(
  new THREE.Landscape.FenceGeometry({
    path: fencePath,
    style: 'shiplap',
    gradeMode: 'stepped',
    height: 1.8,
    postSpacing: 2.5,
    topCap: true,
    detail: 'medium',
  }),
  [cedarMat, frameMat],
);
sideFence.name = 'L1_SideFence';
sideFence.userData.layer = 'hardscape';
scene.add(sideFence);

// 5. Six trees (all 6 botanical habits, instanced foliage, medium detail)
const treeSpecs = [
  {
    name: 'L1_Tree_Spreading',
    x: -6.2,
    z: -1.5,
    opts: {
      habit: 'spreading',
      height: 7.4,
      spread: 7.0,
      forkHeight: 0.3,
      crown: {clearHeight: 2.1},
      seed: 101,
      detail: 'medium',
    },
  },
  {
    name: 'L1_Tree_Oval',
    x: 6.4,
    z: 3.4,
    opts: {habit: 'oval', height: 6.8, spread: 4.5, seed: 202, detail: 'medium'},
  },
  {
    name: 'L1_Tree_Columnar',
    x: 9.2,
    z: -3.2,
    opts: {habit: 'columnar', height: 8.2, spread: 2.0, seed: 303, detail: 'medium'},
  },
  {
    name: 'L1_Tree_Conifer',
    x: -8.6,
    z: -6.2,
    opts: {habit: 'conifer', height: 9.2, spread: 3.8, seed: 404, detail: 'medium'},
  },
  {
    name: 'L1_Tree_MultiStem',
    x: 4.4,
    z: -2.2,
    opts: {habit: 'multi-stem', height: 4.6, spread: 4.0, seed: 505, detail: 'medium'},
  },
  {
    name: 'L1_Tree_Palm',
    x: 8.4,
    z: 6.2,
    opts: {habit: 'palm', height: 6.5, spread: 3.6, lean: [0.45, 0.2], seed: 606, detail: 'medium'},
  },
];

for (let i = 0; i < treeSpecs.length; i++) {
  const sp = treeSpecs[i];
  const tree = THREE.Landscape.createTree(sp.opts);
  tree.name = sp.name;
  tree.position.set(sp.x, gradeY(sp.x, sp.z), sp.z);
  tree.userData.layer = 'trees';
  scene.add(tree);
}

// 6. Four instanced plant patches (polygon + radius, hugging grade)
const shrubPatch = THREE.Landscape.createPlantPatch({
  kind: 'shrub',
  polygon: [
    [-8.5, 1.0],
    [-2.4, 1.0],
    [-2.4, 2.4],
    [-8.5, 2.2],
  ],
  count: 10,
  height: 0.85,
  spread: 1.05,
  elevationFn: gradeY,
  seed: 701,
  detail: 'medium',
});
shrubPatch.name = 'L1_Patch_Shrubs';
shrubPatch.userData.layer = 'planting';
scene.add(shrubPatch);

const grassPatch = THREE.Landscape.createPlantPatch({
  kind: 'grass',
  polygon: [
    [1.6, 1.5],
    [4.4, 1.5],
    [4.4, 6.2],
    [1.8, 6.2],
  ],
  count: 16,
  height: 0.6,
  spread: 0.65,
  elevationFn: gradeY,
  seed: 702,
  detail: 'medium',
});
grassPatch.name = 'L1_Patch_Grass';
grassPatch.userData.layer = 'planting';
scene.add(grassPatch);

const fernPatch = THREE.Landscape.createPlantPatch({
  kind: 'fern',
  radius: 2.2,
  count: 12,
  height: 0.5,
  spread: 0.8,
  elevationFn: (lx, lz) => gradeY(-6.2 + lx, -1.5 + lz),
  seed: 703,
  detail: 'medium',
});
fernPatch.name = 'L1_Patch_Ferns';
fernPatch.position.set(-6.2, 0, -1.5);
fernPatch.userData.layer = 'planting';
scene.add(fernPatch);

const groundcoverPatch = THREE.Landscape.createPlantPatch({
  kind: 'groundcover',
  radius: 2.0,
  count: 18,
  height: 0.14,
  spread: 0.58,
  elevationFn: (lx, lz) => gradeY(4.4 + lx, -2.2 + lz),
  seed: 704,
  detail: 'medium',
});
groundcoverPatch.name = 'L1_Patch_Groundcover';
groundcoverPatch.position.set(4.4, 0, -2.2);
groundcoverPatch.userData.layer = 'planting';
scene.add(groundcoverPatch);
