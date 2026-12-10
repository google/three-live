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
  AOBaker,
  computeVertexAO,
  installAOBakerExtension,
} from '../src/ao-baker';
import {
  buildFlatBVH,
  MAX_BVH_TRIANGLES,
  MAX_TRUSTED_BVH_TRIANGLES,
} from '../src/bvh';
import {
  DEFAULT_COLLISION_MAX_MESH_TRIS,
  raycastWalkthroughScene,
} from '../src/plugins/walkthrough';
import THREE from '../src/three-author';
import {sceneToGLB, sceneToUSDZ} from '../src/three-convert';
import {parseGLB} from '../src/three-view';
import {
  buildXRSceneCoreExtension,
  flattenXRTraitsForUsd,
  normalizeXRTraits,
  parseColliderMode,
  validateXRTraits,
} from '../src/xr-trait-schema';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

// 1. Canonical `userData.xr.collider` schema normalization, validation & serialization
assert(parseColliderMode(false) === false, 'parseColliderMode(false) -> false');
assert(parseColliderMode('none') === false, 'parseColliderMode("none") -> false');
assert(parseColliderMode(true) === true, 'parseColliderMode(true) -> true');
assert(parseColliderMode('mesh') === true, 'parseColliderMode("mesh") -> true');
assert(parseColliderMode('box') === 'box', 'parseColliderMode("box") -> "box"');
assert(parseColliderMode('OBB') === 'box', 'parseColliderMode("OBB") -> "box"');
assert(parseColliderMode('capsule') === 'capsule', 'parseColliderMode("capsule") -> "capsule"');
assert(parseColliderMode('only') === 'only', 'parseColliderMode("only") -> "only"');
assert(parseColliderMode('proxy') === 'only', 'parseColliderMode("proxy") -> "only"');
assert(parseColliderMode('invalid') === undefined, 'parseColliderMode("invalid") -> undefined');

for (const mode of [false, true, 'box', 'capsule', 'only'] as const) {
  const norm = normalizeXRTraits({collider: mode});
  assert(norm?.collider === mode, `normalizeXRTraits preserves collider=${String(mode)}`);
  const issues = validateXRTraits({collider: mode});
  assert(
    issues.length === 0,
    `validateXRTraits accepts collider=${String(mode)} with 0 warnings (got ${issues.length})`,
  );
  const sc = buildXRSceneCoreExtension(norm!);
  assert(
    sc['collider'] === mode,
    `buildXRSceneCoreExtension emits collider=${String(mode)}`,
  );
  const usd = flattenXRTraitsForUsd(norm!);
  assert(usd['collider'] === mode, `flattenXRTraitsForUsd emits collider=${String(mode)}`);
}

// 2. USDZ export emits visibility="invisible" + PhysicsCollisionAPI for collider: 'only'
{
  const scene = new THREE.Scene();
  const proxy = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 0.2),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  proxy.name = 'InvisibleBarrier';
  proxy.userData.xr = {collider: 'only'};
  scene.add(proxy);

  const usdz = sceneToUSDZ(scene);
  const usdaText = new TextDecoder().decode(usdz);
  assert(
    usdaText.includes('uniform token visibility = "invisible"'),
    'USDZ emits visibility = "invisible" for collider="only"',
  );
  assert(
    usdaText.includes('"PhysicsCollisionAPI"'),
    'USDZ emits PhysicsCollisionAPI for collider="only"',
  );
  assert(
    usdaText.includes('bool physics:collisionEnabled = true'),
    'USDZ emits physics:collisionEnabled = true for collider="only"',
  );
  assert(
    usdaText.includes('string collider = "only"'),
    'USDZ customData.xr records collider = "only"',
  );

  // Also verify GLB round-trip keeps `extras.xr.collider === 'only'`
  const glb = sceneToGLB(scene);
  const parsed = parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength));
  const node = parsed.gltf.nodes?.find((n: {name?: string}) => n.name === 'InvisibleBarrier');
  assert(
    node?.extras?.xr?.collider === 'only',
    'GLB preserves nodes[].extras.xr.collider="only"',
  );
}

// 3. Walkthrough raycast: collider=false, 'box' (rotated + scaled OBB), 'capsule', 'only', and auto-proxy threshold
{
  // Helper: hollow frame made of 2 small triangles at opposite corners of [-1, 1]^3
  // so a ray through the center (0, 0, 0) MISSES exact triangles, but HITS the OBB / capsule!
  const hollowPositions = new Float32Array([
    -1, -1, -1, -0.8, -1, -1, -1, -0.8, -1,
    1, 1, 1, 0.8, 1, 1, 1, 0.8, 1,
  ]);
  const identity = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);

  // 3a. Decorative mesh with collider: false is skipped
  const leafMesh = {
    name: 'OakLeaves',
    visible: true,
    transform: identity,
    extras: {xr: {collider: false}},
    primitives: [
      {
        positions: new Float32Array([
          -1, -1, 0, 1, -1, 0, 0, 1, 0,
        ]),
      },
    ],
  };
  assert(
    raycastWalkthroughScene([leafMesh], [0, 0, 5], [0, 0, -1], 10, 'wall') === null,
    'collider:false mesh is skipped by walkthrough raycast',
  );

  // 3b. collider: 'box' hits the OBB center (even though hollow triangles have a hole at center)
  // and works under 45-degree Y rotation + non-uniform scale (2, 1, 0.5)
  const c45 = Math.SQRT1_2;
  const s45 = Math.SQRT1_2;
  // R_y(45deg) * S(2, 1, 0.5) translated to (0, 0, 0)
  const rotScaledMat = new Float32Array([
    c45 * 2, 0, -s45 * 2, 0,
    0, 1, 0, 0,
    s45 * 0.5, 0, c45 * 0.5, 0,
    0, 0, 0, 1,
  ]);
  const obbMesh = {
    name: 'DenseSofa',
    visible: true,
    transform: rotScaledMat,
    extras: {xr: {collider: 'box'}},
    primitives: [{positions: hollowPositions}],
  };
  const obbHit = raycastWalkthroughScene([obbMesh], [0, 0, 5], [0, 0, -1], 10, 'wall');
  assert(obbHit !== null && obbHit.meshName === 'DenseSofa', 'collider:"box" hits rotated non-uniform OBB');
  assert(
    obbHit !== null && obbHit.distance > 3.0 && obbHit.distance < 4.9,
    `collider:"box" returns accurate world hit distance (got ${obbHit?.distance?.toFixed(3)})`,
  );
  assert(
    obbHit !== null && Math.abs(Math.hypot(...obbHit.normal) - 1) < 1e-4 && obbHit.normal[2] > 0.1,
    'collider:"box" returns unit world-space outward normal facing ray',
  );

  // 3c. collider: 'capsule' hits center cylinder and misses outer box corners
  // Local box [-0.5..0.5, 0..2, -0.5..0.5] -> radius 0.5, cylinder y in [0.5, 1.5], caps at y=0.5 & y=1.5
  const tallBoxPositions = new Float32Array([
    -0.5, 0, -0.5, -0.4, 0, -0.5, -0.5, 0.1, -0.5,
    0.5, 2, 0.5, 0.4, 2, 0.5, 0.5, 1.9, 0.5,
  ]);
  const capMesh = {
    name: 'PillarCapsule',
    visible: true,
    transform: identity,
    extras: {xr: {collider: 'capsule'}},
    primitives: [{positions: tallBoxPositions}],
  };
  const capCenterHit = raycastWalkthroughScene([capMesh], [0, 1.0, 5], [0, 0, -1], 10, 'wall');
  assert(
    capCenterHit !== null && Math.abs(capCenterHit.distance - 4.5) < 1e-3,
    `collider:"capsule" hits cylinder at exact distance 4.5 (got ${capCenterHit?.distance})`,
  );
  const capCornerMiss = raycastWalkthroughScene([capMesh], [0.46, 1.96, 5], [0, 0, -1], 10, 'wall');
  assert(
    capCornerMiss === null,
    'collider:"capsule" misses upper-outer AABB corner outside hemisphere cap',
  );

  // 3d. collider: 'only' collides even when mesh.visible === false
  const onlyProxyMesh = {
    name: 'GlassRailingProxy',
    visible: false,
    transform: identity,
    extras: {xr: {collider: 'only'}},
    primitives: [
      {
        positions: new Float32Array([
          -1, -1, 0, 1, -1, 0, 1, 1, 0,
          -1, -1, 0, 1, 1, 0, -1, 1, 0,
        ]),
      },
    ],
  };
  const onlyHit = raycastWalkthroughScene([onlyProxyMesh], [0, 0, 5], [0, 0, -1], 10, 'wall');
  assert(
    onlyHit !== null && onlyHit.meshName === 'GlassRailingProxy' && Math.abs(onlyHit.distance - 5) < 1e-3,
    'collider:"only" invisible proxy is hit by walkthrough raycast despite visible=false',
  );

  // 3e. Auto-proxy safeguard (`collisionMaxMeshTris`): untagged mesh > threshold degrades to OBB,
  // while explicit `collider: true` forces exact triangle raycast (missing the hollow center).
  assert(DEFAULT_COLLISION_MAX_MESH_TRIS === 10_000, 'DEFAULT_COLLISION_MAX_MESH_TRIS is 10,000');
  const denseHollowPositions = new Float32Array(12 * 9); // 12 triangles at corners only
  for (let t = 0; t < 6; t++) {
    denseHollowPositions.set([-1, -1, -1, -0.8, -1, -1, -1, -0.8, -1], t * 9);
  }
  for (let t = 6; t < 12; t++) {
    denseHollowPositions.set([1, 1, 1, 0.8, 1, 1, 1, 0.8, 1], t * 9);
  }
  const untaggedDense = {
    name: 'DenseUntaggedProp',
    visible: true,
    transform: identity,
    primitives: [{positions: denseHollowPositions}],
  };
  const autoObbHit = raycastWalkthroughScene(
    [untaggedDense],
    [0, 0, 5],
    [0, 0, -1],
    10,
    'wall',
    {collisionMaxMeshTris: 8},
  );
  assert(
    autoObbHit !== null && autoObbHit.meshName === 'DenseUntaggedProp',
    'untagged mesh exceeding collisionMaxMeshTris degrades automatically to OBB proxy',
  );

  const explicitExactDense = {
    ...untaggedDense,
    name: 'ExplicitExactMesh',
    extras: {xr: {collider: true}},
  };
  const explicitMiss = raycastWalkthroughScene(
    [explicitExactDense],
    [0, 0, 5],
    [0, 0, -1],
    10,
    'wall',
    {collisionMaxMeshTris: 8},
  );
  assert(
    explicitMiss === null,
    'explicit collider:true overrides collisionMaxMeshTris to keep exact triangle collision',
  );
}

// 4. AOBaker ignores collider: 'only' invisible collision proxies
{
  const scene = new THREE.Scene();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  floor.name = 'OpenFloor';
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const invisibleCeilingProxy = new THREE.Mesh(
    new THREE.BoxGeometry(4, 0.1, 4),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  invisibleCeilingProxy.name = 'InvisibleCeilingProxy';
  invisibleCeilingProxy.position.set(0, 0.15, 0);
  invisibleCeilingProxy.userData.xr = {collider: 'only'};
  scene.add(invisibleCeilingProxy);

  const res = AOBaker.bake(scene, {samples: 16, radius: 0.8, maxEdgeLength: 0});
  assert(res.meshCount === 1, 'AOBaker excludes collider:"only" proxy mesh from bake');
  assert(
    res.averageAO > 0.99,
    `AOBaker does not cast dark AO from invisible collider:"only" proxy (avgAO=${res.averageAO.toFixed(3)})`,
  );
}

// 5. Configurable Trusted-GLB Triangle Cap (>300K triangles) in FlatBVH & computeVertexAO
{
  assert(MAX_BVH_TRIANGLES === 300_000, 'default MAX_BVH_TRIANGLES remains 300,000');
  assert(MAX_TRUSTED_BVH_TRIANGLES === 2_000_000, 'MAX_TRUSTED_BVH_TRIANGLES is 2,000,000');

  // Vertices: 0..2 far away filler tri; 3..6 overhead occluder quad at y=0.25 above origin.
  const pos = new Float32Array([
    100, 0, 0, 101, 0, 0, 100, 1, 0,
    -2, 0.25, -2, 2, 0.25, -2, 2, 0.25, 2, -2, 0.25, 2,
  ]);
  const fillerTris = MAX_BVH_TRIANGLES + 5_000;
  const idx = new Uint32Array((fillerTris + 2) * 3);
  for (let t = 0; t < fillerTris; t++) {
    idx[t * 3] = 0;
    idx[t * 3 + 1] = 1;
    idx[t * 3 + 2] = 2;
  }
  const off = fillerTris * 3;
  idx[off] = 3;
  idx[off + 1] = 4;
  idx[off + 2] = 5;
  idx[off + 3] = 3;
  idx[off + 4] = 5;
  idx[off + 5] = 6;

  // Default sandbox cap (300,000) ignores triangles placed at index 305,000.
  const bvhDefault = buildFlatBVH(pos, idx);
  assert(
    bvhDefault.triangleCount === MAX_BVH_TRIANGLES,
    `buildFlatBVH default caps at 300K (got ${bvhDefault.triangleCount})`,
  );
  assert(
    !bvhDefault.intersectAny(0, 0, 0, 0, 1, 0, 0.001, 2.0),
    'default 300K BVH ignores occluder past 300K boundary',
  );

  // Trusted GLB cap (500,000) indexes all 305,002 triangles and hits the occluder!
  const bvhTrusted = buildFlatBVH(pos, idx, {maxTriangles: 500_000});
  assert(
    bvhTrusted.triangleCount === fillerTris + 2,
    `buildFlatBVH({maxTriangles: 500_000}) indexes all ${fillerTris + 2} tris (got ${bvhTrusted.triangleCount})`,
  );
  assert(
    bvhTrusted.intersectAny(0, 0, 0, 0, 1, 0, 0.001, 2.0),
    'trusted 500K BVH hits occluder past 300K boundary',
  );

  // computeVertexAO respects default 300K cap vs trusted 500K override.
  const qPos = new Float32Array([0, 0, 0]);
  const qNorm = new Float32Array([0, 1, 0]);
  const aoDefault = computeVertexAO(pos, idx, qPos, qNorm, 16, 1.0, 0.005);
  assert(
    aoDefault.ao[0] > 0.99,
    `computeVertexAO default ignores >300K occluder (got ${aoDefault.ao[0].toFixed(3)})`,
  );
  const aoTrusted = computeVertexAO(pos, idx, qPos, qNorm, 16, 1.0, 0.005, 500_000);
  assert(
    aoTrusted.ao[0] < 0.35,
    `computeVertexAO trusted 500K darkens query vertex under >300K occluder (got ${aoTrusted.ao[0].toFixed(3)})`,
  );

  // Untrusted sandbox installer MUST ignore maxTriangles > 300K (security invariant).
  const sandboxExports = installAOBakerExtension();
  const aoSandboxEscalation = sandboxExports.computeVertexAO(
    pos,
    idx,
    qPos,
    qNorm,
    16,
    1.0,
    0.005,
    2_000_000,
  );
  assert(
    aoSandboxEscalation.ao[0] > 0.99,
    `sandboxed installAOBakerExtension() strictly enforces 300K cap even with maxTriangles=2_000_000 (got ${aoSandboxEscalation.ao[0].toFixed(3)})`,
  );
}

// 6. viewer.container attribute fallback for collision-max-mesh-tris & collider='proxy' alias
{
  const identity = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);
  const hollowPositions = new Float32Array([
    -1, -1, -1, -0.8, -1, -1, -1, -0.8, -1,
    1, 1, 1, 0.8, 1, 1, 1, 0.8, 1,
  ]);
  const denseUntagged = {
    name: 'AttrDenseBush',
    visible: true,
    transform: identity,
    primitives: [{positions: hollowPositions, indices: new Uint32Array(300)}], // 100 tris
  };
  const fakeViewer = {
    container: {
      getAttribute: (name: string) =>
        name === 'collision-max-mesh-tris' ? '50' : null,
    },
  };
  const hitViaAttr = raycastWalkthroughScene(
    [denseUntagged],
    [0, 0, 5],
    [0, 0, -1],
    10,
    'wall',
    fakeViewer,
  );
  assert(
    hitViaAttr !== null && Math.abs(hitViaAttr.distance - 4.0) < 1e-3,
    'viewer.container getAttribute("collision-max-mesh-tris") triggers OBB auto-proxy',
  );

  // Alias 'proxy' excluded from AOBaker and exported as invisible PhysicsCollisionAPI in USDZ
  const aliasScene = new THREE.Scene();
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(4, 4),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  floor.rotation.x = -Math.PI / 2;
  aliasScene.add(floor);
  const proxyAlias = new THREE.Mesh(
    new THREE.BoxGeometry(4, 0.2, 4),
    new THREE.MeshStandardMaterial({color: 0xffffff}),
  );
  proxyAlias.position.y = 0.25;
  proxyAlias.userData.xr = {collider: 'proxy'};
  aliasScene.add(proxyAlias);

  const bakeRes = AOBaker.bake(aliasScene, {
    samples: 16,
    radius: 0.8,
    maxEdgeLength: 0,
  });
  assert(
    bakeRes.meshCount === 1 && bakeRes.averageAO > 0.99,
    'AOBaker excludes collider:"proxy" alias',
  );
  const usdaAlias = new TextDecoder().decode(sceneToUSDZ(aliasScene));
  assert(
    usdaAlias.includes('uniform token visibility = "invisible"') &&
      usdaAlias.includes('"PhysicsCollisionAPI"'),
    'USDZ emits visibility="invisible" + PhysicsCollisionAPI for collider:"proxy" alias',
  );
}

console.log(`collision_proxy_and_bvh_cap_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
