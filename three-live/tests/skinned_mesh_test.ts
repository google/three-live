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

import THREE, {
  Bone,
  BoxGeometry,
  BufferAttribute,
  Matrix4,
  MeshStandardMaterial,
  Scene,
  Skeleton,
  SkinnedMesh,
} from '../src/three-author';
import {parseGLB} from '../src/glb-utils';
import {
  auditSceneForLowering,
  generateUSDA,
  sceneToGLB,
} from '../src/three-convert';
import {resetCompilerState} from '../src/compiler-state';

let passed = 0;
let failed = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
    console.log(`  PASS: ${msg}`);
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function readFloatAccessor(
  gltf: any,
  bin: ArrayBuffer,
  accIdx: number,
): Float32Array {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const compCount =
    acc.type === 'MAT4'
      ? 16
      : acc.type === 'VEC4'
        ? 4
        : acc.type === 'VEC3'
          ? 3
          : acc.type === 'VEC2'
            ? 2
            : 1;
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out = new Float32Array(acc.count * compCount);
  const dv = new DataView(bin, off, out.byteLength);
  for (let i = 0; i < out.length; i++) out[i] = dv.getFloat32(i * 4, true);
  return out;
}

function readIntAccessor(gltf: any, bin: ArrayBuffer, accIdx: number): number[] {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const compCount = acc.type === 'VEC4' ? 4 : 1;
  const off = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const out: number[] = [];
  const dv = new DataView(bin, off);
  for (let i = 0; i < acc.count * compCount; i++) {
    if (acc.componentType === 5121) out.push(dv.getUint8(i));
    else out.push(dv.getUint16(i * 2, true));
  }
  return out;
}

console.log('=== Testing Phase C3: SkinnedMesh & OpenUSD UsdSkel ===');

// 1. 2-bone articulated arm with animate(t), attached bindMatrix, GLB + USDZ UsdSkel
{
  resetCompilerState();
  const scene = new Scene();
  const geo = new BoxGeometry(0.4, 2.0, 0.4, 1, 6, 1);
  geo.translate(0, 1.0, 0);
  const pos = geo.attributes.position;
  const si = new Uint16Array(pos.count * 4);
  const sw = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const w1 = Math.max(0, Math.min(1, y / 2.0));
    si[i * 4] = 0;
    si[i * 4 + 1] = 1;
    sw[i * 4] = 1 - w1;
    sw[i * 4 + 1] = w1;
  }
  geo.setAttribute('skinIndex', new BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(sw, 4));

  const rootBone = new Bone();
  rootBone.name = 'Shoulder';
  const elbowBone = new Bone();
  elbowBone.name = 'Elbow';
  elbowBone.position.set(0, 1.0, 0);
  rootBone.add(elbowBone);

  const mat = new MeshStandardMaterial({color: 0x33aaee, roughness: 0.4});
  const mesh = new SkinnedMesh(geo, mat);
  mesh.name = 'ArmMesh';
  mesh.position.set(2, 0, 0); // non-identity attached bindMatrix
  mesh.add(rootBone);
  mesh.bind(new Skeleton([rootBone, elbowBone]));
  scene.add(mesh);

  const diags = auditSceneForLowering(scene);
  assert(
    !diags.some((d) => d.code === 'TL114'),
    'Valid SkinnedMesh does not emit TL114 rigid-geometry warning',
  );

  scene.userData.animationDuration = 1.0;
  scene.userData.animationFps = 10;
  const glb = sceneToGLB(scene, {
    animateFn: (t: number) => {
      elbowBone.rotation.z = t * Math.PI * 0.5;
    },
  });
  const {gltf, bin} = parseGLB(glb);
  assert(Array.isArray(gltf.skins) && gltf.skins.length === 1, 'GLB emits 1 skin');
  assert(gltf.skins[0].joints.length === 2, 'Skin references 2 joints');
  assert(
    typeof gltf.skins[0].inverseBindMatrices === 'number',
    'Skin emits inverseBindMatrices accessor',
  );
  const ibmBvIdx = gltf.accessors[gltf.skins[0].inverseBindMatrices].bufferView;
  assert(
    gltf.bufferViews[ibmBvIdx].target === undefined,
    'inverseBindMatrices bufferView omits target (glTF 2.0 §5.11 compliance)',
  );

  // Verify IBM = boneInverse * bindMatrix (attached bindMatrix translates mesh by +2 in X,
  // and rootBone is child of mesh at +2 in X, so rootBone world = +2X, boneInverse = -2X,
  // boneInverse * bindMatrix = (-2X)*(+2X) = Identity!)
  const ibms = readFloatAccessor(gltf, bin, gltf.skins[0].inverseBindMatrices);
  assert(ibms.length === 32, 'IBM accessor holds 2 MAT4 matrices');
  assert(
    Math.abs(ibms[12]!) < 1e-4 && Math.abs(ibms[13]!) < 1e-4,
    `Attached rootBone IBM cancels mesh bindMatrix translation (tx=${ibms[12]})`,
  );
  assert(
    Math.abs(ibms[16 + 13]! + 1.0) < 1e-4,
    `Attached elbowBone IBM has ty=-1.0 (ty=${ibms[16 + 13]})`,
  );

  const primAttrs = gltf.meshes[0].primitives[0].attributes;
  assert(typeof primAttrs.JOINTS_0 === 'number', 'Primitive emits JOINTS_0');
  assert(typeof primAttrs.WEIGHTS_0 === 'number', 'Primitive emits WEIGHTS_0');
  assert(
    gltf.accessors[primAttrs.JOINTS_0].componentType === 5121,
    'JOINTS_0 uses UNSIGNED_BYTE (5121) for <= 255 bones',
  );
  const armNode = gltf.nodes.find((n: any) => n.name === 'ArmMesh');
  assert(armNode && armNode.skin === 0, 'ArmMesh node binds skin 0');
  assert(
    Array.isArray(gltf.animations) && gltf.animations.length === 1,
    'Animated bone emits glTF animation clip',
  );

  // USDZ UsdSkel export + ancestor transform folding for rootBone under translated ArmMesh
  const usda = generateUSDA(glb);
  assert(usda.includes('def SkelRoot "Root"'), 'USDZ root prim is SkelRoot');
  assert(usda.includes('def Skeleton "ArmMesh_Skin"'), 'USDZ emits Skeleton prim');
  assert(
    usda.includes('uniform token[] joints = ["Shoulder", "Shoulder/Elbow"]'),
    'USDZ emits hierarchical slash-delimited joint paths',
  );
  assert(
    usda.includes('def SkelAnimation "ArmMesh_Skin_Anim"'),
    'USDZ emits SkelAnimation for animated bones',
  );
  assert(
    usda.includes('primvars:skel:jointIndices') &&
      usda.includes('primvars:skel:jointWeights'),
    'USDZ emits vertex jointIndices and jointWeights primvars',
  );
  assert(
    usda.includes('prepend apiSchemas = ["MaterialBindingAPI", "SkelBindingAPI"]'),
    'USDZ skinned Mesh applies SkelBindingAPI',
  );
  // Root bone was under ArmMesh at x=2, so its UsdSkel restTransform should include x=2
  assert(
    usda.includes('(2.0, 0, 0, 1.0)'),
    'USDZ folds non-joint ancestor translation into root joint restTransform',
  );
}

// 2. skinIndex1/skinWeight1 (ignored by Three.js rendering) are not exported;
//    NaN/out-of-range sanitization; unnormalized / zero weights emit TL114.
{
  resetCompilerState();
  const scene = new Scene();
  const geo = new BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  const si0 = new Uint16Array(n * 4);
  const sw0 = new Float32Array(n * 4);
  const si1 = new Uint16Array(n * 4);
  const sw1 = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    // Vertex has: valid bone 0 (weight 2), out-of-range bone 99 (weight 5), NaN weight, negative weight,
    // and bone 1 in set 1 (weight 2). Three.js ignores set 1, so only bone 0 survives (weight 1).
    si0[i * 4] = 0;
    sw0[i * 4] = 2.0;
    si0[i * 4 + 1] = 99;
    sw0[i * 4 + 1] = 5.0;
    si0[i * 4 + 2] = 0;
    sw0[i * 4 + 2] = Number.NaN;
    si0[i * 4 + 3] = 1;
    sw0[i * 4 + 3] = -3.0;
    si1[i * 4] = 1;
    sw1[i * 4] = 2.0;
  }
  // One vertex with zero total weight.
  sw0[0] = 0;
  geo.setAttribute('skinIndex', new BufferAttribute(si0, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(sw0, 4));
  geo.setAttribute('skinIndex1', new BufferAttribute(si1, 4));
  geo.setAttribute('skinWeight1', new BufferAttribute(sw1, 4));

  const b0 = new Bone();
  const b1 = new Bone();
  b0.add(b1);
  const mesh = new SkinnedMesh(geo, new MeshStandardMaterial());
  mesh.name = 'EightWeights';
  mesh.add(b0);
  mesh.bind(new Skeleton([b0, b1]));
  scene.add(mesh);

  const diags: any[] = [];
  const glb = sceneToGLB(scene, {diagnosticsOut: diags});
  const {gltf, bin} = parseGLB(glb);
  const attrs = gltf.meshes[0].primitives[0].attributes;
  assert(attrs.JOINTS_1 === undefined, 'skinIndex1 set (ignored by Three.js) is not exported as JOINTS_1');
  assert(attrs.WEIGHTS_1 === undefined, 'skinWeight1 set (ignored by Three.js) is not exported as WEIGHTS_1');

  const j0 = readIntAccessor(gltf, bin, attrs.JOINTS_0);
  const w0 = readFloatAccessor(gltf, bin, attrs.WEIGHTS_0);
  assert(j0[5] === 0 && w0[5] === 0, 'Out-of-range joint 99 clamped to joint 0 with weight 0');
  assert(w0[6] === 0 && w0[7] === 0, 'NaN and negative weights sanitized to 0');
  assert(
    Math.abs(w0[4]! - 1) < 1e-4,
    `Set-0 weights normalize on their own (not across set 1) (${w0[4]})`,
  );
  assert(
    diags.some((d) => d.code === 'TL114' && d.symbol === 'SkinnedMesh.skinIndex1'),
    'skinIndex1/skinWeight1 emit a TL114 note',
  );
  assert(
    diags.some(
      (d) =>
        d.code === 'TL114' &&
        d.symbol === 'SkinnedMesh.skinWeight' &&
        new RegExp(`: 1 zero-weight and ${n - 1} unnormalized`).test(d.message),
    ),
    'Zero-weight and unnormalized vertices emit a TL114 count',
  );
}

// 3. Detached bone & >128 bones emit TL114 diagnostic warning
{
  resetCompilerState();
  const scene = new Scene();
  const geo = new BoxGeometry(1, 1, 1);
  const n = geo.attributes.position.count;
  geo.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(n * 4), 4));
  const sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) sw[i * 4] = 1;
  geo.setAttribute('skinWeight', new BufferAttribute(sw, 4));

  // Detached bone (never added to scene)
  const orphanBone = new Bone();
  const meshDetached = new SkinnedMesh(geo, new MeshStandardMaterial());
  meshDetached.name = 'OrphanRig';
  meshDetached.bind(new Skeleton([orphanBone]));
  scene.add(meshDetached);

  const diagsDetached = auditSceneForLowering(scene);
  assert(
    diagsDetached.some((d) => d.code === 'TL114' && d.message.includes('not attached')),
    'Detached skeleton bone emits TL114 warning',
  );

  // >128 bones
  const sceneBig = new Scene();
  const bones: Bone[] = [];
  const rootB = new Bone();
  bones.push(rootB);
  for (let k = 1; k < 130; k++) {
    const b = new Bone();
    rootB.add(b);
    bones.push(b);
  }
  const meshBig = new SkinnedMesh(geo, new MeshStandardMaterial());
  meshBig.name = 'HugeRig';
  meshBig.add(rootB);
  meshBig.bind(new Skeleton(bones));
  sceneBig.add(meshBig);

  const diagsBig = auditSceneForLowering(sceneBig);
  assert(
    diagsBig.some((d) => d.code === 'TL114' && d.message.includes('128')),
    'Skeleton with >128 bones emits TL114 cap warning',
  );

  const glbBig = sceneToGLB(sceneBig);
  const {gltf: gltfBig} = parseGLB(glbBig);
  assert(
    gltfBig.skins[0].joints.length === 128,
    'Exported skin joints capped at MAX_BONES_PER_SKIN (128)',
  );
}

// 4. Child-before-parent glTF skin joints are topologically reordered for USDZ
{
  resetCompilerState();
  const scene = new Scene();
  const geo = new BoxGeometry(0.5, 1.0, 0.5);
  const n = geo.attributes.position.count;
  const si = new Uint16Array(n * 4);
  const sw = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    // Reference index 0 (which will be ChildBone before ParentBone in skeleton.bones!)
    si[i * 4] = 0;
    sw[i * 4] = 1.0;
  }
  geo.setAttribute('skinIndex', new BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(sw, 4));

  const parentBone = new Bone();
  parentBone.name = 'ParentBone';
  const childBone = new Bone();
  childBone.name = 'ChildBone';
  childBone.position.set(0, 1, 0);
  parentBone.add(childBone);

  const mesh = new SkinnedMesh(geo, new MeshStandardMaterial());
  mesh.add(parentBone);
  // Deliberately pass [childBone, parentBone] in reverse hierarchy order
  mesh.bind(new Skeleton([childBone, parentBone]), new Matrix4());
  scene.add(mesh);

  const glb = sceneToGLB(scene);
  const usda = generateUSDA(glb);
  assert(
    usda.includes('uniform token[] joints = ["ParentBone", "ParentBone/ChildBone"]'),
    'USDZ topologically sorts child-before-parent joints',
  );
  // Vertex originally referenced orig joint 0 (ChildBone), which moved to topo index 1!
  assert(
    usda.includes('int[] primvars:skel:jointIndices = [1, 1, 1, 1'),
    'USDZ remaps primvars:skel:jointIndices from original to topological joint order',
  );
}

// 5. Declarative AnimationClip, duplicate bone dedup, combined Skin + Morph Targets USDZ
{
  resetCompilerState();
  const scene = new Scene();
  const geo = new BoxGeometry(0.5, 1.0, 0.5);
  const pos = geo.attributes.position;
  const expanded = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count * 3; i++) expanded[i] = pos.array[i]! * 1.5;
  geo.morphAttributes.position = [new BufferAttribute(expanded, 3)];
  const si = new Uint16Array(pos.count * 4);
  const sw = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    si[i * 4] = 0;
    si[i * 4 + 1] = 2; // duplicate bone 0 at index 2 -> deduplicated to 0!
    sw[i * 4] = 0.5;
    sw[i * 4 + 1] = 0.5;
  }
  geo.setAttribute('skinIndex', new BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(sw, 4));

  const b0 = new Bone();
  b0.name = 'Hip';
  const b1 = new Bone();
  b1.name = 'Torso';
  b1.position.set(0, 1, 0);
  b0.add(b1);

  const mesh = new SkinnedMesh(geo, new MeshStandardMaterial());
  mesh.name = 'FlexMesh';
  mesh.morphTargetInfluences = [0.5];
  mesh.add(b0);
  mesh.bind(new Skeleton([b0, b1, b0])); // duplicate bone b0
  scene.add(mesh);

  const track = new THREE.QuaternionKeyframeTrack(
    'Torso.quaternion',
    [0, 1],
    [0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2],
  );
  const clip = new THREE.AnimationClip('Wave', 1, [track]);
  const mixer = new THREE.AnimationMixer(scene);
  mixer.clipAction(clip).play();

  const glb = sceneToGLB(scene);
  const {gltf} = parseGLB(glb);
  assert(
    gltf.skins[0].joints.length === 2,
    'Duplicate bone in Skeleton.bones is deduplicated (uniqueItems compliance)',
  );
  assert(
    Array.isArray(gltf.animations) && gltf.animations.length === 1,
    'Declarative AnimationClip on Bone exports to glTF animations',
  );

  const usda = generateUSDA(glb);
  assert(
    usda.includes('def SkelAnimation "FlexMesh_Skin_Anim"') &&
      usda.includes('uniform token[] blendShapes = ["Morph_0"]') &&
      !usda.includes('def SkelAnimation "MorphAnim"'),
    'Combined Skin + MorphTargets merges blendShapes into Skeleton SkelAnimation without conflicting MorphAnim',
  );
}

console.log(`\nPhase C3 SkinnedMesh tests: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
