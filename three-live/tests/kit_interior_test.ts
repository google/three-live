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
  installInteriorKit,
  interiorKitPlugin,
  MAX_INT_CUTOUTS,
  MAX_INT_FRONTS,
  MAX_INT_MODULES,
  MAX_INT_SEGMENTS,
} from '../src/kit-interior';
import {mat3NormalFromMat4, mat4Create, resolveNodeWorldMatrices} from '../src/math';
import {InteractivityVM} from '../src/plugins/interactivity';
import {installProceduralExtension} from '../src/plugins/procedural';
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Scene,
  THREE,
} from '../src/three-author';
import {sceneToGLB} from '../src/three-convert';
import {getSharedRegistry} from '../src/plugin';
import {parseGLB} from '../src/glb-utils';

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

function auditGeometry(geom: any, label: string): void {
  const posAttr = geom?.getAttribute?.('position');
  const nrmAttr = geom?.getAttribute?.('normal');
  const uvAttr = geom?.getAttribute?.('uv');
  const idxAttr = geom?.index;

  if (!posAttr || !nrmAttr || !uvAttr || !idxAttr) {
    assert(false, `${label}: missing position/normal/uv/index attribute`);
    return;
  }

  const pos = posAttr.array as Float32Array;
  const nrm = nrmAttr.array as Float32Array;
  const uv = uvAttr.array as Float32Array;
  const idx = idxAttr.array as Uint16Array | Uint32Array;

  const vCount = pos.length / 3;
  const triCount = idx.length / 3;

  let allFinite = vCount > 0 && triCount > 0 && idx.length % 3 === 0;
  for (let i = 0; i < pos.length && allFinite; i++) {
    if (!Number.isFinite(pos[i])) allFinite = false;
  }
  for (let i = 0; i < uv.length && allFinite; i++) {
    if (!Number.isFinite(uv[i])) allFinite = false;
  }

  let badNormals = 0;
  for (let i = 0; i < vCount; i++) {
    const len = Math.hypot(nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]);
    if (!Number.isFinite(len) || Math.abs(len - 1) > 2e-2) badNormals++;
  }

  let outOfBoundsIdx = 0;
  let zeroAreaTris = 0;
  let flippedNormalTris = 0;
  let signedVol6 = 0;

  // 0.1 mm quantization (`1e4`) catches coincident edges across adjacent panels.
  const keyOf = (vi: number): string => {
    const q = 1e4;
    return `${Math.round(pos[vi * 3] * q)},${Math.round(pos[vi * 3 + 1] * q)},${Math.round(pos[vi * 3 + 2] * q)}`;
  };
  const halfEdges = new Map<string, number>();

  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t],
      b = idx[t + 1],
      c = idx[t + 2];
    if (a >= vCount || b >= vCount || c >= vCount) {
      outOfBoundsIdx++;
      continue;
    }
    const ax = pos[a * 3],
      ay = pos[a * 3 + 1],
      az = pos[a * 3 + 2];
    const bx = pos[b * 3],
      by = pos[b * 3 + 1],
      bz = pos[b * 3 + 2];
    const cx = pos[c * 3],
      cy = pos[c * 3 + 1],
      cz = pos[c * 3 + 2];

    const ux = bx - ax,
      uy = by - ay,
      uz = bz - az;
    const vx = cx - ax,
      vy = cy - ay,
      vz = cz - az;
    const fx = uy * vz - uz * vy;
    const fy = uz * vx - ux * vz;
    const fz = ux * vy - uy * vx;
    const area2 = Math.hypot(fx, fy, fz);
    if (area2 < 1e-12) {
      zeroAreaTris++;
      continue;
    }

    const avgNx = (nrm[a * 3] + nrm[b * 3] + nrm[c * 3]) / 3;
    const avgNy = (nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1]) / 3;
    const avgNz = (nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2]) / 3;
    if (fx * avgNx + fy * avgNy + fz * avgNz <= 0) flippedNormalTris++;

    signedVol6 +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);

    const ka = keyOf(a),
      kb = keyOf(b),
      kc = keyOf(c);
    for (const [k0, k1] of [
      [ka, kb],
      [kb, kc],
      [kc, ka],
    ]) {
      const ek = `${k0}->${k1}`;
      halfEdges.set(ek, (halfEdges.get(ek) ?? 0) + 1);
    }
  }

  let unmatchedHalfEdges = 0;
  let duplicateHalfEdges = 0;
  for (const [ek, count] of halfEdges) {
    if (count > 1) duplicateHalfEdges += count - 1;
    const [k0, k1] = ek.split('->');
    if (halfEdges.get(`${k1}->${k0}`) !== count) unmatchedHalfEdges++;
  }
  const vol = signedVol6 / 6;

  const ok =
    allFinite &&
    badNormals === 0 &&
    outOfBoundsIdx === 0 &&
    zeroAreaTris === 0 &&
    unmatchedHalfEdges === 0 &&
    duplicateHalfEdges === 0 &&
    flippedNormalTris === 0 &&
    vol > 1e-8;
  assert(
    ok,
    `${label} (${vCount}v, ${triCount}t, vol=${vol.toExponential(2)})`,
    `finite=${allFinite} badN=${badNormals} oob=${outOfBoundsIdx} zeroA=${zeroAreaTris} openHE=${unmatchedHalfEdges} dupHE=${duplicateHalfEdges} flipNrm=${flippedNormalTris} vol=${vol}`,
  );
}

console.log('🛁 Running THREE.Interior Domain Kit Audit...');

// 1. Plugin registration & strict scoping
const reg = getSharedRegistry();
installInteriorKit(THREE, reg);
const Interior = (reg.authorNamespace as any)?.Interior ?? (THREE as any).Interior;

assert(
  interiorKitPlugin.name === 'kit-interior' && Boolean(Interior),
  'interiorKitPlugin registers strictly scoped THREE.Interior namespace',
);
assert(
  Interior.MAX_INT_MODULES === MAX_INT_MODULES &&
    Interior.MAX_INT_FRONTS === MAX_INT_FRONTS &&
    Interior.MAX_INT_CUTOUTS === MAX_INT_CUTOUTS &&
    Interior.MAX_INT_SEGMENTS === MAX_INT_SEGMENTS,
  'exported quota constants match THREE.Interior limits',
);
assert(
  Object.isFrozen(Interior) && Object.isFrozen(Interior.CabinetGeometry),
  'THREE.Interior and geometry prototypes are frozen against sandbox mutation',
);

const clearances = Interior.standardClearances();
assert(
  Math.abs(clearances.toiletRoughIn - 0.305) < 1e-6 &&
    Math.abs(clearances.kitchenBaseHeight - 0.914) < 1e-6,
  'standardClearances() returns NKBA metric reference specs',
);

// 2. Watertight 2-manifold audit across ALL 9 constructors & variants
const cabShaker = new Interior.CabinetGeometry({
  type: 'base',
  width: 0.9,
  doorStyle: 'shaker',
  hardware: 'bar',
  countertop: {
    backsplashHeight: 0.1,
    cutouts: [{x: 0, z: 0.02, width: 0.45, depth: 0.34, shape: 'rect'}],
  },
});
auditGeometry(cabShaker, 'CabinetGeometry (base shaker + rect countertop cutout)');
assert(
  Array.isArray(cabShaker.userData?.materialSlots) &&
    cabShaker.userData.materialSlots.includes('cabinet_box') &&
    cabShaker.userData.materialSlots.includes('cabinet_front') &&
    cabShaker.userData.materialSlots.includes('countertop') &&
    cabShaker.userData.materialSlots.includes('hardware'),
  'CabinetGeometry emits semantic material slots (cabinet_box/front/countertop/hardware)',
);

auditGeometry(
  new Interior.CabinetGeometry({
    type: 'upper',
    width: 0.76,
    doorStyle: 'slab',
    hardware: 'edge',
  }),
  'CabinetGeometry (upper slab + edge pull)',
);
auditGeometry(
  new Interior.CabinetGeometry({
    type: 'tall',
    width: 0.76,
    doorStyle: 'recessed',
    hardware: 'knob',
  }),
  'CabinetGeometry (tall recessed + knobs)',
);
auditGeometry(
  new Interior.CabinetGeometry({
    type: 'island',
    width: 1.5,
    countertop: {
      cutouts: [{x: 0, z: 0, width: 0.46, depth: 0.36, shape: 'oval'}],
    },
  }),
  'CabinetGeometry (island + oval countertop cutout)',
);

auditGeometry(
  new Interior.CabinetRunGeometry({
    doorStyle: 'shaker',
    hardware: 'bar',
    modules: [
      {width: 0.6, fronts: [{type: 'drawer', height: 0.16}, {type: 'drawer', height: 0.28}, {type: 'drawer'}]},
      {width: 0.9, fronts: [{type: 'drawer', height: 0.16}, {type: 'doors', count: 2}]},
      {width: 0.6, fronts: [{type: 'open'}]},
    ],
    countertop: {
      backsplashHeight: 0.12,
      cutouts: [
        {x: 0, z: 0.02, width: 0.62, depth: 0.40, shape: 'rect'},
        {x: -0.75, z: 0.02, width: 0.28, depth: 0.24, shape: 'oval'},
      ],
    },
  }),
  'CabinetRunGeometry (3-module kitchen run + rect & oval cutouts)',
);

const vanityDouble = new Interior.VanityGeometry({
  width: 1.52,
  basins: 2,
  mounting: 'floating',
  basinStyle: 'undermount',
  mirror: true,
});
auditGeometry(vanityDouble, 'VanityGeometry (double floating undermount + mirror)');
assert(
  vanityDouble.userData?.materialSlots?.includes('ceramic') &&
    vanityDouble.userData?.materialSlots?.includes('glass') &&
    vanityDouble.userData?.materialSlots?.includes('metal'),
  'VanityGeometry exposes ceramic, metal, and glass semantic slots',
);

auditGeometry(
  new Interior.VanityGeometry({
    width: 0.91,
    basins: 1,
    mounting: 'floor',
    basinStyle: 'vessel',
    mirror: false,
  }),
  'VanityGeometry (single floor vessel)',
);

auditGeometry(
  new Interior.ShowerEnclosureGeometry({
    layout: 'alcove',
    doorType: 'hinged',
    doorOpenAngle: 0.35,
    niche: {wall: 'back', width: 0.5, height: 0.35},
  }),
  'ShowerEnclosureGeometry (alcove hinged + open angle + back niche)',
);
auditGeometry(
  new Interior.ShowerEnclosureGeometry({
    layout: 'corner',
    curbHeight: 0,
    doorType: 'sliding',
    fixtureWall: 'right',
    niche: {wall: 'left'},
  }),
  'ShowerEnclosureGeometry (curbless corner sliding + left niche)',
);
auditGeometry(
  new Interior.ShowerEnclosureGeometry({
    layout: 'walkin',
    curbHeight: 0,
    doorType: 'none',
    fixtureWall: 'back',
  }),
  'ShowerEnclosureGeometry (curbless walkin)',
);

auditGeometry(
  new Interior.TubGeometry({style: 'alcove', drainEnd: 'left'}),
  'TubGeometry (alcove skirted)',
);
auditGeometry(
  new Interior.TubGeometry({style: 'freestanding', drainEnd: 'right'}),
  'TubGeometry (freestanding soaking)',
);

auditGeometry(
  new Interior.ToiletGeometry({style: 'standard', bowlShape: 'round'}),
  'ToiletGeometry (standard round)',
);
auditGeometry(
  new Interior.ToiletGeometry({style: 'skirted', bowlShape: 'elongated'}),
  'ToiletGeometry (skirted elongated)',
);

auditGeometry(
  new Interior.SinkGeometry({style: 'undermount', shape: 'rect', bowls: 1}),
  'SinkGeometry (single rect undermount)',
);
auditGeometry(
  new Interior.SinkGeometry({style: 'apron-front', shape: 'rect', width: 0.84, bowls: 2}),
  'SinkGeometry (double apron-front)',
);
auditGeometry(
  new Interior.SinkGeometry({style: 'drop-in', shape: 'oval'}),
  'SinkGeometry (oval drop-in)',
);
auditGeometry(
  new Interior.SinkGeometry({style: 'vessel', shape: 'oval'}),
  'SinkGeometry (oval vessel)',
);

auditGeometry(
  new Interior.FaucetGeometry({style: 'gooseneck', handles: 1}),
  'FaucetGeometry (gooseneck 1-handle)',
);
auditGeometry(
  new Interior.FaucetGeometry({style: 'low-arc', handles: 2}),
  'FaucetGeometry (low-arc 2-handle)',
);
auditGeometry(
  new Interior.FaucetGeometry({style: 'wall-mount', handles: 2}),
  'FaucetGeometry (wall-mount 2-handle)',
);

const fz = new Interior.FinishZoneGeometry({
  width: 2.4,
  height: 0.6,
  tileWidth: 0.3,
  tileHeight: 0.1,
  capTrim: true,
  cutouts: [
    {x: 0, y: 0.34, width: 0.8, height: 0.32},
    {x: -0.9, y: 0.2, width: 0.12, height: 0.08},
  ],
});
auditGeometry(fz, 'FinishZoneGeometry (backsplash + 2 cutouts + capTrim)');
assert(
  fz.boundingBox.min.z >= 0.0019 && fz.boundingBox.max.z <= 0.01,
  'FinishZoneGeometry offsets proud of wall plane to avoid Z-fighting',
);

// 3. GLB round-trip with multi-material semantic groups
const scene = new Scene();
const cabMats = [
  new MeshStandardMaterial({name: 'cabinet_box', color: 0x334155}),
  new MeshStandardMaterial({name: 'cabinet_front', color: 0xf8fafc}),
  new MeshStandardMaterial({name: 'countertop', color: 0xe2e8f0}),
  new MeshStandardMaterial({name: 'hardware', color: 0xd4af37, metalness: 0.9}),
];
const cabMesh = new Mesh(cabShaker, cabMats);
cabMesh.name = 'KitchenBaseCabinet';
scene.add(cabMesh);
const glbBytes = scene.toGLB();
const parsed = parseGLB(glbBytes);
assert(
  parsed.gltf.meshes.length === 1 &&
    parsed.gltf.meshes[0].primitives.length === 4 &&
    parsed.gltf.materials.length === 4,
  'GLB export preserves all 4 semantic material primitives on multi-material CabinetGeometry',
  `prims=${parsed.gltf.meshes[0]?.primitives?.length}, mats=${parsed.gltf.materials?.length}`,
);

const usdzBytes = scene.toUSDZ();
assert(
  usdzBytes[0] === 0x50 && usdzBytes[1] === 0x4b && usdzBytes.byteLength > 1000,
  `Interior assembly exports valid Apple USDZ (${usdzBytes.byteLength} bytes)`,
);

// 4. Adversarial fuzz: extreme counts, NaN/negative inputs, overlapping cutouts stay watertight & bounded
auditGeometry(
  new Interior.CabinetRunGeometry({
    modules: Array.from({length: 50}, () => ({width: 0.4, fronts: Array.from({length: 30}, () => ({type: 'drawer', height: 0.1}))})),
    countertop: {
      cutouts: Array.from({length: 50}, (_, i) => ({x: -2 + i * 0.1, z: 0, width: 0.5, depth: 0.4, shape: i % 2 === 0 ? 'oval' : 'rect'})),
    },
  }),
  'Adversarial fuzz: 50-module run + 50 overlapping cutouts clamped safely',
);
auditGeometry(
  new Interior.FinishZoneGeometry({
    width: 3,
    height: 1.5,
    cutouts: [
      {x: NaN, y: NaN, width: -1, height: 999},
      {x: 0, y: 0.5, width: 0.4, height: 0.4},
      {x: 0.1, y: 0.5, width: 0.4, height: 0.4},
    ],
  }),
  'Adversarial fuzz: FinishZoneGeometry NaN & overlapping cutouts',
);

// 5. Interactive Cabinet Rig (createCabinetGroup): watertightness + KHR_interactivity VM + USDZ
{
  const auditGroup = (grp: any, prefix: string) => {
    const visit = (n: any) => {
      if (n?.geometry) auditGeometry(n.geometry, `${prefix}/${n.name}`);
      for (const ch of n?.children ?? []) visit(ch);
    };
    visit(grp);
  };

  const baseCab = Interior.createCabinetGroup(
    {
      name: 'KitchenBase',
      width: 0.9,
      countertop: {backsplashHeight: 0.1},
      duration: 0.2,
      linkedDoors: true,
    },
    cabMats,
  );
  auditGroup(baseCab, 'createCabinetGroup(base + drawer + linked 2-doors + countertop)');
  const carcassMesh = baseCab.children.find((c: any) => c.name === 'KitchenBase_carcass');
  const drawerMesh = baseCab.children
    .find((c: any) => c.name === 'KitchenBase_drawer0')
    ?.children?.[0];
  assert(
    Array.isArray(carcassMesh?.material) &&
      carcassMesh.material[0] === cabMats[0] &&
      carcassMesh.material[1] === cabMats[2] &&
      Array.isArray(drawerMesh?.material) &&
      drawerMesh.material[0] === cabMats[1] &&
      drawerMesh.material[1] === cabMats[3],
    'createCabinetGroup maps 4-slot material array accurately per sub-mesh semantic slots',
  );

  const drawerStack = Interior.createCabinetGroup({
    name: 'DrawerBank',
    width: 0.6,
    doorStyle: 'slab',
    hardware: 'edge',
    fronts: [{type: 'drawer', height: 0.15}, {type: 'drawer', height: 0.25}, {type: 'drawer'}],
  });
  auditGroup(drawerStack, 'createCabinetGroup(3-drawer bank)');

  const singleDoor = Interior.createCabinetGroup({
    name: 'UpperRight',
    type: 'upper',
    width: 0.45,
    hinge: 'right',
    doorStyle: 'recessed',
    hardware: 'knob',
    duration: 0.2,
  });
  auditGroup(singleDoor, 'createCabinetGroup(upper right-hinged recessed)');

  const rigScene = new Scene();
  rigScene.add(baseCab, singleDoor);
  const rigGlb = sceneToGLB(rigScene);
  const rigGltf = parseGLB(rigGlb).gltf;
  const ext = rigGltf.extensions?.KHR_interactivity;
  const graph = Array.isArray(ext?.graphs) ? ext.graphs[ext.graph ?? 0] : ext;
  const wm = resolveNodeWorldMatrices(rigGltf);
  const vMeshes: any[] = [];
  for (let i = 0; i < (rigGltf.nodes?.length ?? 0); i++) {
    const nd = rigGltf.nodes[i];
    if (typeof nd.mesh === 'number') {
      const transform = mat4Create();
      transform.set(wm[i]);
      const normalMatrix = new Float32Array(9);
      mat3NormalFromMat4(normalMatrix, transform);
      vMeshes.push({
        name: nd.name || `Mesh_${i}`,
        nodeIndex: i,
        transform,
        normalMatrix,
        visible: true,
        primitives: [],
      });
    }
  }
  const rigViewer: any = {
    gltf: rigGltf,
    meshes: vMeshes,
    worldMatrices: wm,
    initialNodeTransforms: rigGltf.nodes.map((n: any) => ({
      t: n.translation ? [...n.translation] : [0, 0, 0],
      r: n.rotation ? [...n.rotation] : [0, 0, 0, 1],
      s: n.scale ? [...n.scale] : [1, 1, 1],
    })),
    render: () => {},
    container: {dispatchEvent: () => true},
  };
  const vm = new InteractivityVM(rigViewer, rigGltf, graph);
  const select = (nm: string) => {
    const m = vMeshes.find((x) => x.name === nm);
    assert(Boolean(m), `Found mesh ${nm} in cabinet GLB`);
    vm.fireOnSelect({meshName: m.name, nodeIndex: m.nodeIndex});
    for (let i = 0; i < 6; i++) vm.tick(0.05);
  };

  // Pull out drawer along +Z and push back closed
  const drawerNode = rigGltf.nodes.find((n: any) => n.name === 'KitchenBase_drawer0');
  select('KitchenBase_drawer0_mesh');
  assert(
    (drawerNode.translation?.[2] ?? 0) > 0.3,
    `createCabinetGroup drawer slides out along +Z on select (z=${drawerNode.translation?.[2]?.toFixed(3)}m)`,
  );
  select('KitchenBase_drawer0_mesh');
  assert(
    Math.abs(drawerNode.translation?.[2] ?? 99) < 1e-3,
    'createCabinetGroup drawer slides back closed on second select',
  );

  // Linked 2-door cabinet swings left door -95deg and right door +95deg outward
  const d0 = rigGltf.nodes.find((n: any) => n.name === 'KitchenBase_door0');
  const d1 = rigGltf.nodes.find((n: any) => n.name === 'KitchenBase_door1');
  select('KitchenBase_door0_mesh');
  assert(
    d0.rotation[1] < -0.6 && d1.rotation[1] > 0.6,
    `createCabinetGroup linked 2-door base swings both leaves outward (q0.y=${d0.rotation[1].toFixed(2)}, q1.y=${d1.rotation[1].toFixed(2)})`,
  );

  // Single right-hinged upper door swings +95deg outward
  const uDoor = rigGltf.nodes.find((n: any) => n.name === 'UpperRight_door0');
  select('UpperRight_door0_mesh');
  assert(
    uDoor.rotation[1] > 0.6,
    `createCabinetGroup right-hinged single door swings outward +Y (q.y=${uDoor.rotation[1].toFixed(2)})`,
  );
  vm.dispose();

  const rigUsdz = rigScene.toUSDZ();
  assert(
    rigUsdz[0] === 0x50 && rigUsdz[1] === 0x4b && rigUsdz.byteLength > 1000,
    `Interactive cabinet rig exports valid Apple USDZ (${rigUsdz.byteLength} bytes)`,
  );
}

// 6. Isolated Worker serialization check (zero outer closure dependencies)
const serialized = new Function('return (' + installInteriorKit.toString() + ');')();
const mockNs: Record<string, unknown> = {
  BufferGeometry,
  BufferAttribute,
  Group,
  Mesh,
};
serialized(mockNs);
const wInt = mockNs['Interior'] as any;
assert(
  Boolean(
    wInt &&
      typeof wInt.CabinetGeometry === 'function' &&
      typeof wInt.createCabinetGroup === 'function' &&
      typeof wInt.ShowerEnclosureGeometry === 'function',
  ),
  'installInteriorKit.toString() executes cleanly in isolated Worker realm with zero outer closures',
);
auditGeometry(new wInt.VanityGeometry({basins: 2, mirror: true}), 'Worker-realm VanityGeometry');
const wCab = wInt.createCabinetGroup({name: 'WorkerCab'});
assert(
  wCab && wCab.children.length >= 3,
  'Worker-realm createCabinetGroup builds interactive rig cleanly',
);

// 7. PR 1: Named-slot material API, finish presets, clearances & bug fixes
{
  assert(
    Object.isFrozen(Interior.FINISH_PRESETS) &&
      Boolean(Interior.FINISH_PRESETS['stainless-steel']) &&
      Boolean(Interior.FINISH_PRESETS['porcelain-white']) &&
      Boolean(Interior.FINISH_PRESETS['brushed-brass']) &&
      Boolean(Interior.FINISH_PRESETS['white-oak']),
    'FINISH_PRESETS is frozen and includes modern plumbing/millwork finishes',
  );

  const brass = Interior.createMaterial('brushed-brass', {roughness: 0.2});
  assert(
    Boolean(brass && brass.metalness >= 0.85 && Math.abs(brass.roughness - 0.2) < 1e-6),
    'createMaterial builds PBR material from preset with overrides',
  );

  const customStone = new MeshStandardMaterial({name: 'custom_calacatta', color: 0xf4f2ed, roughness: 0.25});
  const mappedMats = Interior.materials(cabShaker, {
    cabinet_box: 'white-oak',
    cabinet_front: 'matte-white',
    hardware: 'brushed-brass',
    countertop: customStone,
  });
  const slots: string[] = cabShaker.userData.materialSlots;
  assert(
    mappedMats.length === slots.length &&
      mappedMats[slots.indexOf('countertop')] === customStone &&
      mappedMats[slots.indexOf('hardware')].metalness >= 0.85,
    'materials(geom, slotMap) maps named slots accurately regardless of emission order',
  );

  // Removing hardware shifts slot indices, yet materials() still binds countertop cleanly
  const noHwCab = new Interior.CabinetGeometry({hardware: 'none', countertop: true});
  const noHwMats = Interior.materials(noHwCab, {
    cabinet_front: 'walnut',
    countertop: customStone,
  });
  assert(
    noHwMats.length === 3 &&
      noHwMats[noHwCab.userData.materialSlots.indexOf('countertop')] === customStone,
    'materials() remains slot-accurate when optional slots like hardware are omitted',
  );

  // SinkGeometry parent-slot alias (`basin` -> `ceramic`)
  const ssSink = new Interior.SinkGeometry({style: 'undermount', shape: 'rect', width: 0.76});
  const ssSinkMats = Interior.materials(ssSink, {
    basin: 'stainless-steel',
    metal: 'brushed-stainless',
  });
  assert(
    ssSinkMats.length === 2 && ssSinkMats[0].metalness >= 0.9,
    'materials() resolves basin alias onto SinkGeometry ceramic slot for stainless sinks',
  );

  // createCabinetGroup accepts named-slot map & matches CabinetGeometry unnamed array order
  const namedRig = Interior.createCabinetGroup(
    {name: 'ModernRig', countertop: true},
    {cabinet_box: 'white-oak', cabinet_front: 'charcoal', hardware: 'matte-black', countertop: customStone},
  );
  const namedCarcass = namedRig.children.find((c: any) => c.name === 'ModernRig_carcass');
  assert(
    Array.isArray(namedCarcass?.material) && namedCarcass.material[1] === customStone,
    'createCabinetGroup resolves semantic slot map directly',
  );

  const unnamedMats = [
    new MeshStandardMaterial({color: 0x111111}),
    new MeshStandardMaterial({color: 0x222222}),
    new MeshStandardMaterial({color: 0x333333}), // hardware (index 2)
    customStone, // countertop (index 3)
  ];
  const unnamedRig = Interior.createCabinetGroup({name: 'UnnamedRig', countertop: true}, unnamedMats);
  const unnamedCarcass = unnamedRig.children.find((c: any) => c.name === 'UnnamedRig_carcass');
  assert(
    Array.isArray(unnamedCarcass?.material) && unnamedCarcass.material[1] === customStone,
    'createCabinetGroup unnamed 4-slot array matches CabinetGeometry order (countertop at index 3)',
  );

  // Upper cabinet hardware mounts near bottom; base cabinet door hardware mounts near top
  const upperCab = new Interior.CabinetGeometry({
    type: 'upper',
    width: 0.6,
    height: 0.8,
    hardware: 'knob',
  });
  auditGeometry(upperCab, 'CabinetGeometry (upper bottom-aligned knob)');
  const hwGroupIdx = upperCab.userData.materialSlots.indexOf('hardware');
  const hwGrp = upperCab.groups[hwGroupIdx];
  const uPos = upperCab.getAttribute('position').array as Float32Array;
  const uIdx = upperCab.index.array;
  let hwSumY = 0;
  let hwCount = 0;
  for (let i = hwGrp.start; i < hwGrp.start + hwGrp.count; i++) {
    hwSumY += uPos[uIdx[i] * 3 + 1];
    hwCount++;
  }
  const avgUpperHwY = hwSumY / hwCount;
  assert(
    avgUpperHwY < 0.25,
    `Upper cabinet door hardware mounts near bottom (avgY=${avgUpperHwY.toFixed(3)}m < 0.25m)`,
  );

  // Hollow open-shelf cabinet bay (strictly less volume than solid cabinet)
  const openCab = new Interior.CabinetGeometry({
    type: 'upper',
    width: 0.8,
    height: 0.8,
    depth: 0.35,
    fronts: [{type: 'open', shelves: 2}],
  });
  auditGeometry(openCab, 'CabinetGeometry (hollow open-shelf bay with 2 shelves)');
  const solidUpper = new Interior.CabinetGeometry({
    type: 'upper',
    width: 0.8,
    height: 0.8,
    depth: 0.35,
    hardware: 'none',
    fronts: [{type: 'doors', count: 2}],
  });
  const calcVol = (g: any): number => {
    const p = g.getAttribute('position').array as Float32Array;
    const ix = g.index.array;
    let v6 = 0;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      v6 += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
            p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
            p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    return v6 / 6;
  };
  assert(
    calcVol(openCab) < calcVol(solidUpper) * 0.5,
    'CabinetGeometry open row emits genuine hollow shelf bay instead of solid box',
  );

  // Toilet roughIn wiring
  const toilet10 = new Interior.ToiletGeometry({roughIn: 0.254});
  const toilet14 = new Interior.ToiletGeometry({roughIn: 0.356});
  auditGeometry(toilet10, 'ToiletGeometry (10" rough-in)');
  auditGeometry(toilet14, 'ToiletGeometry (14" rough-in)');
  assert(
    Math.abs(toilet10.userData.roughIn - 0.254) < 1e-6 &&
      toilet14.boundingBox.max.z > toilet10.boundingBox.max.z + 0.03,
    'ToiletGeometry roughIn parameter offsets fixture from wall plane',
  );

  // Oval double-bowl sink bug fix
  const ovalSingle = new Interior.SinkGeometry({style: 'undermount', shape: 'oval', bowls: 1, width: 0.9});
  const ovalDouble = new Interior.SinkGeometry({style: 'undermount', shape: 'oval', bowls: 2, width: 0.9});
  auditGeometry(ovalDouble, 'SinkGeometry (double oval bowls)');
  assert(
    ovalDouble.index.count > ovalSingle.index.count * 1.5,
    'SinkGeometry emits 2 distinct basins for shape="oval" with bowls=2',
  );

  // ADA and Metric EU clearances
  const ada = Interior.standardClearances('ada');
  const eu = Interior.standardClearances('metric-eu');
  assert(
    ada.standard === 'ada' && Math.abs((ada.turningDiameter ?? 0) - 1.524) < 1e-4 &&
      eu.standard === 'metric-eu' && Math.abs((eu.moduleGrid ?? 0) - 0.6) < 1e-4,
    'standardClearances supports ADA and Metric EU standards',
  );
}

// 8. PR 2: Complete cabinetry door styles, hardware types, corners, runs, countertops & interactive rigs
{
  // All 11 door styles watertight audit
  const doorStyles = [
    'slab',
    'shaker',
    'slim-shaker',
    'recessed',
    'raised-panel',
    'beveled',
    'beadboard',
    'fluted',
    'louvered',
    'glass',
    'j-pull',
    'gola',
  ] as const;
  for (const ds of doorStyles) {
    const g = new Interior.CabinetGeometry({
      width: 0.75,
      doorStyle: ds,
      hardware: ds === 'gola' ? 'none' : 'bar',
      mullions: ds === 'glass' ? {cols: 2, rows: 3} : undefined,
    });
    auditGeometry(g, `CabinetGeometry doorStyle=${ds}`);
    if (ds === 'glass') {
      assert(
        g.userData.materialSlots.includes('glass'),
        'Glass-front CabinetGeometry emits semantic glass material slot',
      );
    }
  }

  // All 10 hardware styles watertight audit
  const hwStyles = [
    'none',
    'push-to-open',
    'integrated-j',
    'gola-channel',
    'knob',
    'bar',
    'edge',
    'cup',
    'recessed',
    'ring',
  ] as const;
  for (const hw of hwStyles) {
    auditGeometry(
      new Interior.CabinetGeometry({
        width: 0.8,
        doorStyle: 'slab',
        hardware: hw,
        knobShape: hw === 'knob' ? 't-knob' : undefined,
        barProfile: hw === 'bar' ? 'round' : undefined,
      }),
      `CabinetGeometry hardware=${hw}`,
    );
  }
  auditGeometry(
    new Interior.CabinetGeometry({
      width: 0.8,
      doorStyle: 'shaker',
      doorHardware: 'knob',
      drawerHardware: 'cup',
      knobShape: 'square',
      construction: 'face-frame',
      overlay: 'inset',
      baseStyle: 'tapered-legs',
      endPanels: 'both',
      crownMolding: {profile: 'stepped'},
      lightRail: true,
    }),
    'CabinetGeometry (face-frame inset + tapered legs + mixed door/drawer hardware + trim)',
  );

  // Special cabinet formats: corners, sink-base apron, appliance-tall, bridge, floating, open-shelf, split rows, double-sided island
  auditGeometry(
    new Interior.CabinetGeometry({type: 'corner-diagonal', armWidthX: 0.91, countertop: true}),
    'CabinetGeometry (45° corner-diagonal + pentagonal countertop)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({type: 'corner-l', armWidthX: 0.91, doorStyle: 'slim-shaker', countertop: true}),
    'CabinetGeometry (90° corner-l + L-countertop)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({type: 'corner-blind', width: 1.05, blindSide: 'left', doorStyle: 'slab'}),
    'CabinetGeometry (corner-blind)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({type: 'sink-base', width: 0.91, apronCutoutHeight: 0.22}),
    'CabinetGeometry (sink-base with farmhouse apron cutout)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({type: 'appliance-tall', width: 0.76, doorStyle: 'fluted'}),
    'CabinetGeometry (appliance-tall oven tower)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({type: 'bridge', width: 0.91, fronts: [{type: 'doors', liftUp: true}]}),
    'CabinetGeometry (bridge lift-up upper)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({type: 'floating', width: 1.4, doorStyle: 'fluted', hardware: 'push-to-open'}),
    'CabinetGeometry (floating fluted credenza)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({type: 'open-shelf', width: 0.9, height: 1.8, fronts: [{type: 'open', shelves: 4, dividers: 2}]}),
    'CabinetGeometry (open-shelf bookcase with dividers)',
  );
  auditGeometry(
    new Interior.CabinetGeometry({
      type: 'island',
      width: 2.2,
      doorStyle: 'slab',
      hardware: 'edge',
      fronts: [
        {type: 'split', height: 0.16, columns: [{type: 'drawer'}, {type: 'drawer'}]},
        {type: 'doors', count: 4},
      ],
      backPanelStyle: 'fluted',
      countertop: {waterfall: 'both', edgeProfile: 'mitered-apron', thickness: 0.05},
    }),
    'CabinetGeometry (double-sided split-row island + waterfall mitered countertop)',
  );

  // Shorthand drawers/doors compatibility (used by semantic-document & mobile parity)
  const shorthandCab = new Interior.CabinetGeometry({width: 0.8, drawers: 2, doors: 2});
  auditGeometry(shorthandCab, 'CabinetGeometry (shorthand drawers=2 doors=2)');

  // Standalone CountertopGeometry with all edge profiles & rounded-rect cutout
  for (const edgeProfile of ['square', 'eased', 'beveled', 'bullnose', 'half-bullnose', 'ogee', 'mitered-apron'] as const) {
    auditGeometry(
      new Interior.CountertopGeometry({
        width: 2.2,
        depth: 0.95,
        edgeProfile,
        waterfall: edgeProfile === 'mitered-apron' ? 'both' : 'none',
        backsplashHeight: edgeProfile === 'square' ? 0.12 : 0,
        sideSplash: edgeProfile === 'square' ? 'left' : 'none',
        separateBacksplash: edgeProfile === 'square',
        cutouts: [{x: 0, z: 0.02, width: 0.72, depth: 0.44, shape: 'rounded-rect', cornerRadius: 0.03}],
      }),
      `CountertopGeometry (edgeProfile=${edgeProfile} + rounded-rect cutout)`,
    );
  }

  // CabinetRunGeometry with dishwasher gap, range splitCountertop gap, filler, end-panel & L-shape leg
  const runWithGaps = new Interior.CabinetRunGeometry({
    doorStyle: 'slim-shaker',
    hardware: 'bar',
    modules: [
      {kind: 'end-panel', width: 0.02},
      {kind: 'filler', width: 0.05},
      {width: 0.60, fronts: [{type: 'drawer', height: 0.16}, {type: 'drawer', height: 0.28}, {type: 'drawer'}]},
      {kind: 'gap', width: 0.61}, // dishwasher niche under continuous counter
      {type: 'sink-base', width: 0.91},
      {kind: 'gap', width: 0.76, splitCountertop: true}, // freestanding range split
      {width: 0.60, fronts: [{type: 'pull-out'}]},
    ],
    legs: [
      {
        turn: 'left',
        modules: [{width: 0.90, fronts: [{type: 'drawer', height: 0.16}, {type: 'doors', count: 2}]}],
      },
    ],
    countertop: {backsplashHeight: 0.12, waterfall: 'left'},
  });
  auditGeometry(runWithGaps, 'CabinetRunGeometry (gaps + splitCountertop + filler + end-panel + L-leg)');

  // Interactive lift-up upper cabinet & createCabinetRunGroup
  const liftCab = Interior.createCabinetGroup(
    {
      name: 'LiftUpper',
      type: 'upper',
      width: 0.9,
      doorStyle: 'glass',
      mullions: {cols: 2, rows: 1},
      hardware: 'push-to-open',
      fronts: [{type: 'doors', liftUp: true}],
      interiorShelves: 1,
      duration: 0.2,
    },
    {cabinet_box: 'white-oak', cabinet_front: 'matte-black', glass: 'reeded-glass'},
  );
  const runRig = Interior.createCabinetRunGroup(
    {
      name: 'ModernKitchenRun',
      doorStyle: 'j-pull',
      hardware: 'none',
      modules: [
        {width: 0.6, fronts: [{type: 'drawer', height: 0.16}, {type: 'drawer'}]},
        {kind: 'gap', width: 0.61},
        {width: 0.8, fronts: [{type: 'doors', count: 2}]},
      ],
      countertop: {waterfall: 'both', thickness: 0.04},
      duration: 0.2,
    },
    {cabinet_box: 'white-oak', cabinet_front: 'matte-white', countertop: 'honed-marble'},
  );
  assert(
    Boolean(liftCab.userData?.cabinet?.fronts?.[0]?.kind === 'lift-door') &&
      runRig.children.length >= 3,
    'createCabinetGroup supports lift-up horizontal upper doors and createCabinetRunGroup builds interactive runs',
  );
  const pr2Scene = new Scene();
  pr2Scene.add(liftCab, runRig);
  const pr2Glb = sceneToGLB(pr2Scene);
  assert(pr2Glb.byteLength > 2000, `PR 2 interactive rigs compile to GLB (${pr2Glb.byteLength} bytes)`);
}

// 9. PR 3: Complete kitchen & bath sinks + clean orthogonal faucet styles
{
  // 6 orthogonal sink mounts + drainboard, workstation, consoleLegs, and 60/40 low-divide double bowl
  const sinkCases: Array<[string, Record<string, unknown>]> = [
    ['kitchen apron-front fluted single bowl', {category: 'kitchen', style: 'apron-front', apronStyle: 'fluted', width: 0.84, bowls: 1}],
    ['kitchen apron-front curved 60/40 low-divide double bowl', {category: 'kitchen', style: 'apron-front', apronStyle: 'curved', width: 0.91, bowls: 2, bowlSplit: 0.6, dividerHeight: 'low'}],
    ['kitchen undermount workstation with cutting board & drying rack', {category: 'kitchen', style: 'undermount', workstation: true, width: 0.84, cuttingBoard: true, dryingRack: true, drainPosition: 'rear-right'}],
    ['kitchen drop-in with drainboard & faucet deck', {category: 'kitchen', style: 'drop-in', drainboard: 'right', faucetDeck: true, faucetHoles: 3, width: 1.0}],
    ['kitchen apron-front workstation combo', {category: 'kitchen', style: 'apron-front', workstation: true, cuttingBoard: true, width: 0.84}],
    ['bathroom pedestal oval sink', {category: 'bathroom', style: 'pedestal', shape: 'oval', overflow: true}],
    ['bathroom wall-hung rect sink with exposed trap', {category: 'bathroom', style: 'wall-hung', shape: 'rect', exposedTrap: true, overflow: true}],
    ['bathroom wall-hung console legs sink', {category: 'bathroom', style: 'wall-hung', consoleLegs: true, shape: 'rect', exposedTrap: true}],
    ['bathroom undermount d-shape sink', {category: 'bathroom', style: 'undermount', shape: 'd-shape'}],
    ['bathroom linear trough sink', {category: 'bathroom', style: 'wall-hung', shape: 'trough', width: 1.2}],
    ['bathroom round vessel sink', {category: 'bathroom', style: 'vessel', shape: 'round', width: 0.42}],
  ];
  for (const [label, opts] of sinkCases) {
    const sg = new Interior.SinkGeometry(opts);
    auditGeometry(sg, `SinkGeometry (${label})`);
    assert(
      Boolean(sg.userData?.frames?.faucet_center && sg.userData?.frames?.top_rim),
      `SinkGeometry (${label}) emits faucet_center & top_rim attachment frames`,
    );
  }

  // All 6 faucet styles × categories, sprayHead, spout profiles & handle styles (incl. 1-handle handleStyle)
  const faucetCases: Array<[string, Record<string, unknown>]> = [
    ['gooseneck pull-down kitchen + soap dispenser + air gap', {category: 'kitchen', style: 'gooseneck', sprayHead: 'pull-down', soapDispenser: true, airGap: true}],
    ['gooseneck compact bar-prep kitchen + side sprayer', {category: 'kitchen', style: 'gooseneck', height: 0.28, reach: 0.14, sideSprayer: true}],
    ['commercial-spring kitchen', {category: 'kitchen', style: 'commercial-spring'}],
    ['low-arc flat-waterfall bath (1-handle pin-lever)', {category: 'bathroom', style: 'low-arc', spoutProfile: 'flat-waterfall', handleStyle: 'pin-lever'}],
    ['low-arc 4in centerset bath (single-plate + knob)', {category: 'bathroom', style: 'low-arc', handles: 2, spread: 0.102, escutcheon: 'single-plate', handleStyle: 'knob'}],
    ['low-arc 8in widespread square spout bath', {category: 'bathroom', style: 'low-arc', handles: 2, spread: 0.203, spoutProfile: 'square', handleStyle: 'knob'}],
    ['vessel-tall modern bath (1-handle cross)', {category: 'bathroom', style: 'vessel-tall', spoutProfile: 'square', handleStyle: 'cross'}],
    ['wall-mount rosettes 2-handle bath', {category: 'bathroom', style: 'wall-mount', handles: 2, escutcheon: 'rosettes', handleStyle: 'cross'}],
    ['wall-mount single-handle waterfall bath', {category: 'bathroom', style: 'wall-mount', handles: 1, spoutProfile: 'flat-waterfall', handleStyle: 'pin-lever'}],
    ['floor-tub-filler freestanding + hand shower', {category: 'tub', style: 'floor-tub-filler', handShower: true}],
    ['deck Roman tub gooseneck + hand shower', {category: 'tub', style: 'gooseneck', handles: 2, handShower: true, handleStyle: 'cross'}],
  ];
  for (const [label, opts] of faucetCases) {
    auditGeometry(new Interior.FaucetGeometry(opts), `FaucetGeometry (${label})`);
  }
}

// --- PR 4: Complete Bath Fixtures (Toilets, Vanities, Showers, Tubs, Accessories & Interactive Rigs) ---
{
  // 1. All toilet architectures (wall-hung, tankless, concealed, one-piece, two-piece, flushometer, square-modern)
  const toiletCases: Array<[string, Record<string, unknown>]> = [
    ['wall-hung concealed + rect plate', {mount: 'wall-hung', flush: 'wall-plate-rect'}],
    ['wall-hung square-modern + round plate', {mount: 'wall-hung', style: 'square-modern', flush: 'wall-plate-round', floorClearance: 0.14}],
    ['tankless smart bidet monobody', {mount: 'floor', tank: 'tankless', comfortHeight: true}],
    ['floor back-to-wall concealed + sensor', {mount: 'floor', tank: 'concealed', flush: 'sensor'}],
    ['one-piece modern skirted + top dual button', {tank: 'one-piece', style: 'skirted', bowlShape: 'd-shape', flush: 'top-dual-button'}],
    ['two-piece right lever + raised lid', {tank: 'two-piece', flush: 'lever-right', lidAngleDeg: 75}],
    ['commercial flushometer', {tank: 'flushometer'}],
  ];
  for (const [label, opts] of toiletCases) {
    const tg = new Interior.ToiletGeometry(opts);
    auditGeometry(tg, `ToiletGeometry (${label})`);
    assert(
      tg.userData?.materialSlots?.includes('toilet_seat'),
      `ToiletGeometry (${label}) exposes separate toilet_seat slot`,
    );
  }
  const wallHung = new Interior.ToiletGeometry({mount: 'wall-hung', floorClearance: 0.12});
  wallHung.computeBoundingBox();
  assert(
    (wallHung.boundingBox?.min.y ?? 0) >= 0.115,
    `Wall-hung toilet floats cleanly above floorClearance (min.y=${wallHung.boundingBox?.min.y?.toFixed(3)})`,
  );
  const tankless = new Interior.ToiletGeometry({mount: 'floor', tank: 'tankless', comfortHeight: true});
  tankless.computeBoundingBox();
  assert(
    (tankless.boundingBox?.min.y ?? 1) <= 0.002 && (tankless.boundingBox?.max.y ?? 1) <= 0.465,
    `Tankless toilet is a sleek floor-to-rim monobody with no rear box (y=${tankless.boundingBox?.min.y?.toFixed(3)}..${tankless.boundingBox?.max.y?.toFixed(3)})`,
  );

  // Interactive toilet lid rig
  const toiletRig = Interior.createToiletGroup(
    {name: 'SmartToilet', mount: 'wall-hung', style: 'square-modern'},
    {ceramic: 'porcelain-matte-white', toilet_seat: 'porcelain-white', metal: 'matte-black'},
  );
  assert(Boolean(toiletRig.userData?.toilet?.lidName === 'SmartToilet_lid'), 'createToiletGroup builds interactive lid group');
  const tScene = new THREE.Scene();
  tScene.add(toiletRig);
  const tGlb = sceneToGLB(tScene);
  assert(tGlb.byteLength > 1000, 'createToiletGroup exports cleanly to GLB with KHR_interactivity');

  // 2. Upgraded VanityGeometry (floating, legs, console, integrated-trough, wall-mount faucet, pill/arch/round/backlit/med-cab mirrors)
  const vanityCases: Array<[string, Record<string, unknown>]> = [
    [
      'floating double fluted + integrated-trough + wall-mount faucets + twin backlit arch mirrors',
      {
        width: 1.60,
        basins: 2,
        mounting: 'floating',
        doorStyle: 'fluted',
        hardware: 'edge',
        basinStyle: 'integrated-trough',
        faucet: {style: 'wall-mount', handles: 2},
        mirror: {shape: 'arch', count: 2, backlit: true, frame: 'thin-metal'},
      },
    ],
    [
      'legs vanity + rect undermount + widespread faucet + round mirror',
      {
        width: 1.05,
        basins: 1,
        mounting: 'legs',
        doorStyle: 'slim-shaker',
        basinStyle: 'undermount',
        basinShape: 'rect',
        faucet: {category: 'bathroom', style: 'low-arc', handles: 2, spoutProfile: 'square'},
        mirror: {shape: 'round', frame: 'wood'},
      },
    ],
    [
      'console metal vanity + round vessel + pill medicine cabinet',
      {
        width: 0.90,
        basins: 1,
        mounting: 'console',
        basinStyle: 'vessel',
        basinShape: 'round',
        mirror: {shape: 'pill', medicineCabinet: true, frame: 'none'},
      },
    ],
    [
      'drop-in oval + beveled rounded-rect mirror',
      {
        width: 1.20,
        basins: 1,
        mounting: 'floor',
        basinStyle: 'drop-in',
        basinShape: 'oval',
        mirror: {shape: 'rounded-rect', frame: 'beveled'},
      },
    ],
  ];
  for (const [label, opts] of vanityCases) {
    auditGeometry(new Interior.VanityGeometry(opts), `VanityGeometry (${label})`);
  }

  // Interactive vanity rig with hinged medicine cabinet doors + sliding drawers
  const vanityRig = Interior.createVanityGroup(
    {
      name: 'SpaVanity',
      width: 1.52,
      basins: 2,
      mounting: 'floating',
      doorStyle: 'slab',
      hardware: 'j-pull',
      mirror: {count: 2, medicineCabinet: true, backlit: true},
    },
    {cabinet_front: 'white-oak', countertop: 'honed-marble', hardware: 'brushed-brass'},
  );
  assert(
    Array.isArray(vanityRig.userData?.vanity?.medicineCabinetDoors) &&
      vanityRig.userData.vanity.medicineCabinetDoors.length === 2,
    'createVanityGroup wires interactive twin medicine cabinet doors',
  );
  const vScene = new THREE.Scene();
  vScene.add(vanityRig);
  assert(sceneToGLB(vScene).byteLength > 2000, 'createVanityGroup exports cleanly to GLB');

  // 3. Upgraded ShowerEnclosureGeometry (all 5 layouts × 6 door types × 4 frame styles × rainhead/handheld/jets/bench/multi-niche)
  const showerCases: Array<[string, Record<string, unknown>]> = [
    [
      'curbless walkin Crittall grid-mullion + ceiling rain + handheld + floating bench + LED niche',
      {
        layout: 'walkin',
        curbHeight: 0,
        frameStyle: 'grid-mullion',
        gridCols: 2,
        gridRows: 4,
        drainStyle: 'linear-wall',
        niches: [{wall: 'back', width: 0.70, height: 0.36, shelves: 1, ledStrip: true}],
        bench: {wall: 'right', floating: true},
        fixtures: {showerhead: 'ceiling-rain-square', handheld: true, valveStyle: 'thermostatic-dual', bodyJets: 3},
      },
    ],
    [
      'alcove pivot framed + digital pad + built-in bench',
      {
        layout: 'alcove',
        doorType: 'pivot',
        frameStyle: 'framed',
        drainStyle: 'point-center',
        bench: true,
        fixtures: {showerhead: 'wall-square', valveStyle: 'digital-pad'},
      },
    ],
    [
      'neo-angle corner hinged + semi-frameless',
      {
        layout: 'neo-angle',
        width: 1.05,
        depth: 1.05,
        doorType: 'hinged',
        frameStyle: 'semi-frameless',
        fixtures: {showerhead: 'ceiling-rain-round'},
      },
    ],
    [
      'alcove bifold open',
      {
        layout: 'alcove',
        doorType: 'bifold',
        doorOpenAngle: 0.45,
      },
    ],
    [
      'tub-shower bypass-double',
      {
        layout: 'tub-shower',
        doorType: 'bypass-double',
        frameStyle: 'framed',
      },
    ],
  ];
  for (const [label, opts] of showerCases) {
    auditGeometry(new Interior.ShowerEnclosureGeometry(opts), `ShowerEnclosureGeometry (${label})`);
  }

  // Interactive shower rigs (hinged + sliding)
  const showerHingedRig = Interior.createShowerGroup(
    {name: 'MasterShower', layout: 'alcove', doorType: 'pivot', frameStyle: 'grid-mullion'},
    {shower_pan: 'solid-surface-matte', glass: 'clear-glass', metal: 'matte-black'},
  );
  const showerSlideRig = Interior.createShowerGroup(
    {name: 'GuestShower', layout: 'alcove', doorType: 'sliding'},
    {shower_pan: 'solid-surface-matte', glass: 'clear-glass', metal: 'brushed-nickel'},
  );
  assert(showerHingedRig.userData?.shower?.doorName === 'MasterShower_door', 'createShowerGroup builds pivot door node');
  assert(showerSlideRig.userData?.shower?.doorName === 'GuestShower_door', 'createShowerGroup builds sliding door node');
  const shScene = new THREE.Scene();
  shScene.add(showerHingedRig);
  shScene.add(showerSlideRig);
  assert(sceneToGLB(shScene).byteLength > 2000, 'createShowerGroup exports cleanly to GLB');

  // 4. All 9 TubGeometry styles + fluted apron + floor/deck/wall fillers
  const tubCases: Array<[string, Record<string, unknown>]> = [
    ['freestanding-oval + floor filler', {style: 'freestanding-oval', drainEnd: 'center', filler: 'floor-mount'}],
    ['freestanding-rect fluted + floor filler', {style: 'freestanding-rect', apronStyle: 'fluted', filler: 'floor-mount'}],
    ['freestanding-slipper', {style: 'freestanding-slipper', drainEnd: 'left'}],
    ['alcove fluted + wall filler', {style: 'alcove', apronStyle: 'fluted', filler: 'wall-mount'}],
    ['drop-in + deck filler', {style: 'drop-in', filler: 'deck-mount'}],
    ['undermount', {style: 'undermount'}],
    ['corner soaking', {style: 'corner'}],
    ['clawfoot', {style: 'clawfoot'}],
    ['japanese-soaking ofuro', {style: 'japanese-soaking'}],
  ];
  for (const [label, opts] of tubCases) {
    auditGeometry(new Interior.TubGeometry(opts), `TubGeometry (${label})`);
  }

  // 5. All 7 BathAccessoryGeometry types × round & square profiles
  const accTypes = [
    'towel-bar',
    'heated-towel-rail',
    'towel-ring',
    'tp-holder',
    'robe-hook',
    'grab-bar',
    'floating-shelf',
  ] as const;
  for (const t of accTypes) {
    for (const profile of ['round', 'square'] as const) {
      auditGeometry(
        new Interior.BathAccessoryGeometry({type: t, profile}),
        `BathAccessoryGeometry (${t}, ${profile})`,
      );
    }
  }
}

// --- PR 5: Appliances, Architectural Lighting, Millwork, Fireplaces & Closet Systems ---
{
  // 1. All 10 ApplianceGeometry types & styles (including panel-ready)
  const appCases: Array<[string, Record<string, unknown>]> = [
    ['french-door refrigerator + water dispenser', {type: 'refrigerator', style: 'french-door', counterDepth: true, waterDispenser: true}],
    ['panel-ready column refrigerator', {type: 'refrigerator', style: 'panel-ready', doorStyle: 'fluted', hardware: 'edge'}],
    ['side-by-side refrigerator', {type: 'refrigerator', style: 'side-by-side'}],
    ['wine-cooler tall column', {type: 'wine-cooler', style: 'column'}],
    ['wine-cooler under-counter', {type: 'wine-cooler', style: 'under-counter'}],
    ['pro-style 48" double-oven gas range', {type: 'range', style: 'pro-style', fuel: 'gas', width: 1.22, ovens: 2}],
    ['freestanding induction range + backguard', {type: 'range', style: 'freestanding', fuel: 'induction', backguard: true}],
    ['flush induction cooktop', {type: 'cooktop', fuel: 'induction'}],
    ['gas burner cooktop', {type: 'cooktop', fuel: 'gas'}],
    ['double wall oven', {type: 'wall-oven', style: 'double'}],
    ['single wall oven', {type: 'wall-oven', style: 'single'}],
    ['built-in microwave', {type: 'microwave', style: 'built-in'}],
    ['drawer microwave', {type: 'microwave', style: 'drawer'}],
    ['chimney-wall range hood', {type: 'range-hood', style: 'chimney-wall'}],
    ['island-chimney range hood', {type: 'range-hood', style: 'island-chimney'}],
    ['plaster-angled range hood', {type: 'range-hood', style: 'plaster-angled'}],
    ['under-cabinet range hood', {type: 'range-hood', style: 'under-cabinet'}],
    ['stainless dishwasher top-hidden', {type: 'dishwasher', style: 'stainless', controls: 'top-hidden'}],
    ['panel-ready dishwasher', {type: 'dishwasher', style: 'panel-ready', doorStyle: 'slab', hardware: 'j-pull'}],
    ['stacked front-load laundry tower', {type: 'washer', style: 'front-load', stacked: true}],
    ['front-load dryer on pedestal', {type: 'dryer', style: 'front-load', pedestal: true}],
    ['top-load washer', {type: 'washer', style: 'top-load'}],
  ];
  for (const [label, opts] of appCases) {
    auditGeometry(new Interior.ApplianceGeometry(opts), `ApplianceGeometry (${label})`);
  }

  // 2. All 8 LightFixtureGeometry types + createLightFixtureGroup with real PointLight
  const lightCases: Array<[string, Record<string, unknown>]> = [
    ['recessed round', {type: 'recessed', shape: 'round'}],
    ['recessed square trimless', {type: 'recessed', shape: 'square', trimless: true}],
    ['linear-pendant island bar', {type: 'linear-pendant', width: 1.5}],
    ['pendant globe', {type: 'pendant', shade: 'globe'}],
    ['pendant dome', {type: 'pendant', shade: 'dome'}],
    ['pendant cylinder', {type: 'pendant', shade: 'cylinder'}],
    ['pendant cone', {type: 'pendant', shade: 'cone'}],
    ['pendant ring halo', {type: 'pendant', shade: 'ring'}],
    ['vanity-bar horizontal', {type: 'vanity-bar', orientation: 'horizontal'}],
    ['vanity-bar vertical', {type: 'vanity-bar', orientation: 'vertical'}],
    ['sconce cylinder-updown', {type: 'sconce', style: 'cylinder-updown'}],
    ['sconce globe', {type: 'sconce', style: 'globe'}],
    ['sconce linear-vertical', {type: 'sconce', style: 'linear-vertical'}],
    ['sconce disc', {type: 'sconce', style: 'disc'}],
    ['under-cabinet-strip', {type: 'under-cabinet-strip', width: 0.9}],
    ['track lighting 5 heads', {type: 'track', heads: 5}],
    ['flush-mount disc', {type: 'flush-mount', style: 'disc'}],
    ['flush-mount ring', {type: 'flush-mount', style: 'ring'}],
  ];
  for (const [label, opts] of lightCases) {
    auditGeometry(new Interior.LightFixtureGeometry(opts), `LightFixtureGeometry (${label})`);
  }
  const lightRig = Interior.createLightFixtureGroup(
    {name: 'IslandLinear', type: 'linear-pendant', width: 1.4, light: {intensity: 2.0, colorTempK: 3000}},
    {metal: 'matte-black', emissive: 'warm-led'},
  );
  assert(
    lightRig.userData?.lightFixture?.hasLight === true && lightRig.children.length === 2,
    'createLightFixtureGroup attaches real PointLight alongside fixture mesh',
  );

  // 3. Upgraded FinishZoneGeometry (floor plane, 3D slat wall, board-and-batten, wainscoting, picture-frame, beadboard, trimSides)
  const fzCases: Array<[string, Record<string, unknown>]> = [
    ['3D acoustic wood slat-wall', {pattern: 'slat-wall', width: 2.4, height: 2.7, trimSides: ['left', 'right']}],
    ['board-and-batten accent wall', {pattern: 'board-and-batten', width: 2.4, height: 2.6, panels: 5}],
    ['wainscoting lower millwork', {pattern: 'wainscoting', width: 2.8, height: 1.1, panels: 4}],
    ['picture-frame wall molding', {pattern: 'picture-frame', width: 2.6, height: 2.7, panels: 3}],
    ['beadboard accent wall', {pattern: 'beadboard', width: 1.8, height: 1.2, capTrim: true}],
    ['floor tile zone + perimeter metal trim', {plane: 'floor', width: 2.0, depth: 1.5, trimSides: ['top', 'bottom', 'left', 'right']}],
  ];
  for (const [label, opts] of fzCases) {
    auditGeometry(new Interior.FinishZoneGeometry(opts), `FinishZoneGeometry (${label})`);
  }

  // 4. All 4 FireplaceGeometry styles
  for (const style of ['linear-recessed', 'corner-2sided', 'peninsula-3sided', 'traditional-mantel'] as const) {
    auditGeometry(new Interior.FireplaceGeometry({style}), `FireplaceGeometry (${style})`);
  }

  // 5. ClosetSystemGeometry (default 3-column & custom modular spec)
  auditGeometry(new Interior.ClosetSystemGeometry(), 'ClosetSystemGeometry (default 3-column walk-in)');
  auditGeometry(
    new Interior.ClosetSystemGeometry({
      doorStyle: 'fluted',
      hardware: 'bar',
      columns: [
        {width: 1.0, sections: [{type: 'hanging-double'}]},
        {width: 0.75, sections: [{type: 'shelves', count: 3, height: 1.0}, {type: 'drawers', count: 3, height: 0.65}, {type: 'shoe-rack', count: 2}]},
      ],
    }),
    'ClosetSystemGeometry (custom 2-column fluted)',
  );

  // 6. Bevel / beveled countertop edge profile (45° top chamfer prism) + alias
  auditGeometry(
    new Interior.CountertopGeometry({width: 1.8, depth: 0.65, thickness: 0.04, edgeProfile: 'beveled'}),
    'CountertopGeometry (beveled 45° chamfer edge)',
  );
  auditGeometry(
    new Interior.CountertopGeometry({width: 1.8, depth: 0.65, thickness: 0.04, edgeProfile: 'bevel' as any}),
    'CountertopGeometry (bevel alias)',
  );
  auditGeometry(
    new Interior.CountertopGeometry({width: 1.8, depth: 0.65, thickness: 0.04, edgeProfile: 'eased'}),
    'CountertopGeometry (eased micro-chamfer edge)',
  );

  // 7. Procedural PBR texture enrichment in createMaterial() when ProceduralTexture is installed
  {
    const prevFlatOak = Interior.createMaterial('white-oak');
    assert(!prevFlatOak.map, 'without ProceduralTexture installed, white-oak gracefully falls back to flat PBR');
    installProceduralExtension(THREE, getSharedRegistry());
    const oakMat = Interior.createMaterial('white-oak');
    const marbleMat = Interior.createMaterial('honed-marble');
    const butcherMat = Interior.createMaterial('butcher-block');
    const quartzMat = Interior.createMaterial('white-quartz');
    const flatOak = Interior.createMaterial('white-oak', {textured: false});
    const glassMat = Interior.createMaterial('clear-glass');
    assert(Boolean(oakMat.map && oakMat.roughnessMap), 'white-oak attaches ProceduralTexture wood grain maps');
    assert(
      oakMat.metalness === 0 && oakMat.metalnessMap === oakMat.roughnessMap,
      'zero-metalness textured presets keep metalness=0 and share roughnessMap/metalnessMap for zero-copy ORM export',
    );
    assert(Math.abs((oakMat.map?.rotation ?? 0) - Math.PI * 0.5) < 1e-6, 'white-oak rotates wood grain vertically');
    assert(Boolean(marbleMat.map && quartzMat.map && butcherMat.map), 'countertop presets attach ProceduralTexture maps');
    assert(!flatOak.map, 'textured: false opts out of procedural maps');
    assert(glassMat.transparent === true && glassMat.opacity < 0.5, 'clear-glass stays transparent');

    // Cabinet exterior sides & toe kick inherit cabinet_front when cabinet_box is omitted
    const walnutCab = new Interior.CabinetGeometry({
      type: 'base',
      width: 0.9,
      doorStyle: 'slab',
      hardware: 'edge',
      countertop: {thickness: 0.04, edgeProfile: 'mitered-apron'},
    });
    const walnutMats = Interior.materials(walnutCab, {cabinet_front: 'walnut'});
    const slots = (walnutCab.userData?.materialSlots ?? []) as string[];
    const boxIdx = slots.indexOf('cabinet_box');
    const frontIdx = slots.indexOf('cabinet_front');
    assert(
      boxIdx >= 0 && frontIdx >= 0 && walnutMats[boxIdx]?.name === 'walnut',
      'cabinet_box (sides & toe kick) inherits cabinet_front finish when not overridden',
    );

    // Glass-door cabinets emit a hollow cabinet_interior bay with shelves behind the glass
    const glassUpper = new Interior.CabinetGeometry({
      type: 'upper',
      width: 0.9,
      height: 0.96,
      doorStyle: 'glass',
      mullions: {cols: 2, rows: 2},
    });
    const glassSlots = (glassUpper.userData?.materialSlots ?? []) as string[];
    assert(
      glassSlots.includes('glass') && glassSlots.includes('cabinet_interior'),
      'glass-door cabinet emits hollow cabinet_interior slot behind glass panes',
    );

    // Wall tile presets (including hex mosaic & herringbone) attach procedural maps
    const hexTileMat = Interior.createMaterial('hex-mosaic-tile');
    const herrTileMat = Interior.createMaterial('herringbone-tile');
    assert(
      Boolean(hexTileMat.map && herrTileMat.map),
      'hex-mosaic-tile and herringbone-tile attach ProceduralTexture maps',
    );

    // Gola shadow channels use dedicated 'reveal' slot decoupled from matte-black 'hardware'
    const golaBase = new Interior.CabinetGeometry({
      type: 'base',
      width: 0.9,
      doorStyle: 'gola',
      hardware: 'none',
    });
    const golaUpper = new Interior.CabinetGeometry({
      type: 'upper',
      width: 0.9,
      height: 0.85,
      doorStyle: 'gola',
      hardware: 'none',
      hardwarePosition: 'bottom',
    });
    const golaSlots = (golaBase.userData?.materialSlots ?? []) as string[];
    const golaUpperSlots = (golaUpper.userData?.materialSlots ?? []) as string[];
    const golaRevIdx = golaSlots.indexOf('reveal');
    const golaDefMats = Interior.materials(golaBase, {
      cabinet_front: 'matte-white',
      cabinet_box: 'matte-white',
      hardware: 'matte-black',
    });
    const golaOverrideMats = Interior.materials(golaBase, {
      cabinet_front: 'white-oak',
      reveal: 'brushed-nickel',
    });
    const golaChannelAliasMats = Interior.materials(golaBase, {
      cabinet_front: 'matte-white',
      channel: 'warm-gray',
    });
    assert(
      golaRevIdx >= 0 &&
        !golaSlots.includes('hardware') &&
        golaUpperSlots.includes('reveal') &&
        !golaUpperSlots.includes('hardware') &&
        golaDefMats[golaRevIdx]?.color?.getHex() === 0x7a756e &&
        golaOverrideMats[golaRevIdx]?.name === 'brushed-nickel' &&
        golaOverrideMats[golaRevIdx]?.metalness >= 0.7 &&
        golaChannelAliasMats[golaRevIdx]?.color?.getHex() === 0x9c968e,
      'CabinetGeometry gola routes shadow channel to dedicated reveal slot with soft bounce-lit default and reveal/channel overrides',
    );
    auditGeometry(golaUpper, 'CabinetGeometry upper bottom-pull gola with reveal slot');

    // Audit regressions: VanityGeometry, ClosetSystemGeometry, createCabinetGroup & gola+bar keep reveal decoupled
    const golaVanity = new Interior.VanityGeometry({width: 1.2, doorStyle: 'gola', hardware: 'none'});
    const golaCloset = new Interior.ClosetSystemGeometry({width: 1.8, doorStyle: 'gola', hardware: 'none'});
    const golaWithBar = new Interior.CabinetGeometry({width: 0.75, doorStyle: 'gola', hardware: 'bar'});
    const golaGrp = Interior.createCabinetGroup(
      {name: 'GolaRig', width: 0.8, doorStyle: 'gola', hardware: 'none'},
      {cabinet_front: 'matte-white', hardware: 'matte-black'},
    );
    const vSlots = (golaVanity.userData?.materialSlots ?? []) as string[];
    const cSlots = (golaCloset.userData?.materialSlots ?? []) as string[];
    const wbSlots = (golaWithBar.userData?.materialSlots ?? []) as string[];
    assert(
      vSlots.includes('reveal') &&
        !vSlots.includes('hardware') &&
        cSlots.includes('reveal') &&
        !cSlots.includes('hardware') &&
        wbSlots.includes('reveal') &&
        wbSlots.includes('hardware') &&
        golaGrp.children.length >= 2,
      'VanityGeometry, ClosetSystemGeometry, createCabinetGroup, and gola+bar all route shadow channels to reveal cleanly',
    );
    auditGeometry(golaWithBar, 'CabinetGeometry gola + bar hardware');

    // M3: warm-led finish preset bumped to emissiveIntensity 3.0 for crisp mirror task lighting
    const warmLedMat = Interior.createMaterial('warm-led');
    assert(
      warmLedMat?.emissiveIntensity === 3.0 && warmLedMat?.emissive?.getHex?.() === 0xffe4b5,
      `Interior.createMaterial('warm-led') uses calibrated emissiveIntensity=3.0 (got ${warmLedMat?.emissiveIntensity})`,
    );
  }
}

console.log(`\n🏆 kit-interior Audit Results: ${passed} Passed, ${failed} Failed.`);
if (failed > 0) process.exit(1);
