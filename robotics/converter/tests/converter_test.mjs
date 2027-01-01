#!/usr/bin/env node
// Copyright 2026 Google LLC
// SPDX-License-Identifier: Apache-2.0

/**
 * Comprehensive test suite for `three-live-urdf` (`robotics/converter/`).
 *
 * Runs unit tests (primitives, STL, OBJ+MTL, COLLADA, GLB splicing, package:// security,
 * error handling, CLI) plus cross-validation against the real Rust `three-live-robotics-core`
 * via `validate_glb`. Set `REF_ROBOTS_DIR=/path/to/ref_robots` to also run full conformance
 * tests on SO-101, Franka Panda, and Unitree Go2.
 */

import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';

import {convertUrdfFileToGlb, convertUrdfXmlToGlb, inspectRobotGlb} from '../dist/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const cliPath = path.resolve(__dirname, '../dist/cli.mjs');

// Minimal valid 1x1 red PNG (67 bytes).
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);

function parseGlbJson(glb) {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(glb[0], 0x67);
  assert.equal(glb[1], 0x6c);
  assert.equal(glb[2], 0x54);
  assert.equal(glb[3], 0x46);
  assert.equal(dv.getUint32(4, true), 2);
  assert.equal(dv.getUint32(8, true), glb.byteLength);
  assert.equal(glb.byteLength % 4, 0, 'GLB total length must be 4-byte aligned');
  const jsonLen = dv.getUint32(12, true);
  assert.equal(jsonLen % 4, 0, 'GLB JSON chunk length must be 4-byte aligned');
  assert.equal(dv.getUint32(16, true), 0x4e4f534a);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));

  // Structural BIN & accessor checks (glTF 2.0 compliance).
  const binOff = 20 + jsonLen;
  let binLen = 0;
  if (binOff < glb.byteLength) {
    binLen = dv.getUint32(binOff, true);
    assert.equal(binLen % 4, 0, 'GLB BIN chunk length must be 4-byte aligned');
    assert.equal(dv.getUint32(binOff + 4, true), 0x004e4942);
    assert.equal(binOff + 8 + binLen, glb.byteLength);
  }
  for (const [i, bv] of (gltf.bufferViews ?? []).entries()) {
    assert.ok(bv.byteLength > 0, `bufferView[${i}] byteLength must be > 0`);
    assert.equal((bv.byteOffset ?? 0) % 4, 0, `bufferView[${i}] byteOffset must be 4-byte aligned`);
    assert.ok((bv.byteOffset ?? 0) + bv.byteLength <= binLen, `bufferView[${i}] exceeds BIN chunk`);
  }
  for (const [i, acc] of (gltf.accessors ?? []).entries()) {
    assert.ok(acc.count > 0, `accessor[${i}] count must be > 0`);
    if (acc.min) assert.ok(acc.min.every((v) => typeof v === 'number' && Number.isFinite(v)), `accessor[${i}].min finite`);
    if (acc.max) assert.ok(acc.max.every((v) => typeof v === 'number' && Number.isFinite(v)), `accessor[${i}].max finite`);
  }
  for (const [i, mat] of (gltf.materials ?? []).entries()) {
    const bcf = mat.pbrMetallicRoughness?.baseColorFactor;
    if (bcf) assert.ok(bcf.every((v) => typeof v === 'number' && Number.isFinite(v)), `material[${i}].baseColorFactor finite`);
  }
  return gltf;
}

function findValidateGlbBin() {
  const exe = process.platform === 'win32' ? 'validate_glb.exe' : 'validate_glb';
  const candidates = [
    path.join(repoRoot, 'target/debug/examples', exe),
    path.join(repoRoot, 'target/release/examples', exe),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const VALIDATE_BIN = findValidateGlbBin();

function validateWithRustCore(glbBytes, tmpDir, name, joints) {
  if (!VALIDATE_BIN) {
    throw new Error(
      'validate_glb example binary not found; run `cargo build --locked -p three-live-robotics-core --example validate_glb` first',
    );
  }
  const p = path.join(tmpDir, `${name}.glb`);
  fs.writeFileSync(p, glbBytes);
  const args = [p];
  if (joints) args.push('--joints', joints.join(','));
  const out = execFileSync(VALIDATE_BIN, args, {encoding: 'utf8'});
  return JSON.parse(out);
}

function makeBinaryStl(headerStr, triangles) {
  const buf = Buffer.alloc(84 + triangles.length * 50);
  buf.write(headerStr.slice(0, 80), 0, 'ascii');
  buf.writeUInt32LE(triangles.length, 80);
  let off = 84;
  for (const [v0, v1, v2] of triangles) {
    // Normal zeroed on purpose so loader must recompute geometric normal.
    buf.writeFloatLE(0, off);
    buf.writeFloatLE(0, off + 4);
    buf.writeFloatLE(0, off + 8);
    buf.writeFloatLE(v0[0], off + 12);
    buf.writeFloatLE(v0[1], off + 16);
    buf.writeFloatLE(v0[2], off + 20);
    buf.writeFloatLE(v1[0], off + 24);
    buf.writeFloatLE(v1[1], off + 28);
    buf.writeFloatLE(v1[2], off + 32);
    buf.writeFloatLE(v2[0], off + 36);
    buf.writeFloatLE(v2[1], off + 40);
    buf.writeFloatLE(v2[2], off + 44);
    off += 50;
  }
  return buf;
}

const tests = [];
function test(name, fn) {
  tests.push({name, fn});
}

// ---------------------------------------------------------------------------
// 1. Primitives, Z-axis cylinder orientation, URDF material texture, frames
// ---------------------------------------------------------------------------
test('primitives, Z-axis cylinder, URDF texture, mimic, and frame mirroring', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-prim-'));
  try {
    fs.writeFileSync(path.join(tmp, 'albedo.png'), TINY_PNG);
    const urdf = `<?xml version="1.0"?>
<robot name="prim_bot">
  <material name="tex_mat">
    <texture filename="albedo.png"/>
  </material>
  <link name="base_link">
    <visual>
      <geometry><box size="0.4 0.2 0.1"/></geometry>
      <material name="blue"><color rgba="0.1 0.2 0.8 1.0"/></material>
    </visual>
    <collision>
      <geometry><box size="0.42 0.22 0.12"/></geometry>
    </collision>
  </link>
  <link name="arm_link">
    <visual>
      <origin xyz="0 0 0.25" rpy="0 0 0"/>
      <geometry><cylinder radius="0.05" length="0.5"/></geometry>
      <material name="tex_mat"/>
    </visual>
  </link>
  <link name="tip_sphere">
    <visual>
      <geometry><sphere radius="0.04"/></geometry>
    </visual>
  </link>
  <link name="bumper_only">
    <collision><geometry><box size="0.1 0.1 0.1"/></geometry></collision>
  </link>
  <link name="tool0"/>
  <joint name="shoulder" type="revolute">
    <parent link="base_link"/>
    <child link="arm_link"/>
    <origin xyz="0 0 0.1" rpy="0 0 0"/>
    <axis xyz="0 0 1"/>
    <limit lower="-1.57" upper="1.57"/>
  </joint>
  <joint name="finger_mimic" type="prismatic">
    <parent link="arm_link"/>
    <child link="tip_sphere"/>
    <origin xyz="0 0 0.5" rpy="0 0 0"/>
    <axis xyz="1 0 0"/>
    <limit lower="-0.1" upper="0.1"/>
    <mimic joint="shoulder" multiplier="0.05" offset="0.01"/>
  </joint>
  <joint name="bumper_joint" type="fixed">
    <parent link="base_link"/>
    <child link="bumper_only"/>
    <origin xyz="0.2 0 0" rpy="0 0 0"/>
  </joint>
  <joint name="tool0_joint" type="fixed">
    <parent link="arm_link"/>
    <child link="tool0"/>
    <origin xyz="0 0 0.55" rpy="0 1.5707963267948966 0"/>
  </joint>
  <transmission name="t1">
    <joint name="shoulder"/>
  </transmission>
</robot>`;

    const res = convertUrdfXmlToGlb(urdf, {urdfDir: tmp, includeCollision: true, physics: true});
    assert.equal(res.stats.robotName, 'prim_bot');
    assert.equal(res.stats.movableJointCount, 2);
    assert.equal(res.stats.mimicJointCount, 1);
    assert.equal(res.stats.frameCount, 1); // tool0 only; bumper_only has collision so it stays a link!
    assert.equal(res.stats.linkCount, 4);

    const gltf = parseGlbJson(res.glb);
    // Default front-axis=z rotation on root node.
    assert.deepEqual(gltf.nodes[0].rotation, [-0.5, -0.5, -0.5, 0.5]);
    assert.ok(gltf.extensionsUsed.includes('KHR_node_visibility'));
    assert.ok(gltf.extensionsUsed.includes('ANDROID_xr_scenecore'));
    assert.equal(gltf.images.length, 1);
    assert.equal(gltf.images[0].mimeType, 'image/png');

    // Verify cylinder accessor bounds are along Z ([-0.25, +0.25]), NOT Y!
    const cylMesh = gltf.meshes.find((m) => m.name === 'arm_link__visual_0');
    assert.ok(cylMesh);
    const posAcc = gltf.accessors[cylMesh.primitives[0].attributes.POSITION];
    assert.ok(Math.abs(posAcc.max[2] - 0.25) < 1e-4, `expected cylinder +Z=+0.25, got ${posAcc.max}`);
    assert.ok(Math.abs(posAcc.max[0] - 0.05) < 1e-4, `expected cylinder +X=+0.05, got ${posAcc.max}`);

    // Verify collision layer visibility + physics xr.joint.
    const colNode = gltf.nodes.find((n) => n.extras?.layer === 'collision');
    assert.ok(colNode);
    assert.equal(colNode.extensions.KHR_node_visibility.visible, false);

    const armNode = gltf.nodes.find((n) => n.name === 'arm_link');
    assert.equal(armNode.extras.xr.joint.type, 'hinge');
    // ROS +Z axis rotated into glTF Y-up world space -> [0, 1, 0]!
    assert.ok(Math.abs(armNode.extras.xr.joint.axis[0]) < 1e-9);
    assert.ok(Math.abs(armNode.extras.xr.joint.axis[1] - 1) < 1e-9);
    assert.ok(Math.abs(armNode.extras.xr.joint.axis[2]) < 1e-9);
    assert.ok(Math.abs(armNode.extras.xr.joint.limits[1] - (1.57 * 180) / Math.PI) < 1e-3);
    assert.equal(armNode.extensions.MOZ_hubs_components, undefined, 'must not emit non-canonical MOZ_hubs_components');
    assert.equal(armNode.extensions.ANDROID_xr_scenecore.schemaVersion, 1);
    // Verify tool0 is mirrored into arm_link.extras.frames!
    assert.ok(armNode.extras.frames?.tool0);
    assert.deepEqual(armNode.extras.frames.tool0.position, [0, 0, 0.55]);
    // Ry(+90 deg) rotates +Z -> +X, +Y -> +Y
    assert.ok(Math.abs(armNode.extras.frames.tool0.normal[0] - 1) < 1e-9);
    assert.ok(Math.abs(armNode.extras.frames.tool0.up[1] - 1) < 1e-9);

    // Verify Rust core accepts the GLB and solves mimic + tool0 pose accurately!
    const report = validateWithRustCore(res.glb, tmp, 'prim_bot', [1.0, 0.0]);
    assert.equal(report.jointCount, 2);
    assert.equal(report.frameCount, 1);
    assert.ok(Math.abs(report.effectiveJointValues[1] - 0.06) < 1e-12); // 1.0*0.05 + 0.01
    // tool0 is at (0, 0, 0.1 + 0.55 = 0.65) in ROS Z-up -> (0, 0.65, 0) in glTF Y-up!
    const toolPose = report.frameWorldPoses[0];
    assert.ok(Math.abs(toolPose[0]) < 1e-9);
    assert.ok(Math.abs(toolPose[1] - 0.65) < 1e-9);
    assert.ok(Math.abs(toolPose[2]) < 1e-9);

    // Verify --front-axis=x option.
    const resX = convertUrdfXmlToGlb(urdf, {urdfDir: tmp, frontAxis: 'x'});
    const gltfX = parseGlbJson(resX.glb);
    assert.ok(Math.abs(gltfX.nodes[0].rotation[0] + Math.SQRT1_2) < 1e-12);
    assert.ok(Math.abs(gltfX.nodes[0].rotation[3] - Math.SQRT1_2) < 1e-12);
    validateWithRustCore(resX.glb, tmp, 'prim_bot_x');
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// 2. Binary STL ("solid " trap), ASCII STL, OBJ+MTL+PNG, COLLADA (.dae), GLB
// ---------------------------------------------------------------------------
test('mesh loaders: binary STL (solid header), ASCII STL, OBJ+MTL, COLLADA, GLB', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-meshes-'));
  try {
    // 2a. Binary STL whose 80-byte header starts with "solid " (classic trap!)
    const binStl = makeBinaryStl('solid tricky binary stl', [
      [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
    ]);
    fs.writeFileSync(path.join(tmp, 'bin.stl'), binStl);

    // 2b. ASCII STL
    fs.writeFileSync(
      path.join(tmp, 'ascii.stl'),
      `solid tri
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 1 0 0
      vertex 0 1 0
    endloop
  endfacet
endsolid tri\n`,
    );

    // 2c. OBJ + MTL + PNG + traversal check (hostile mtllib blocked silently with warning)
    fs.writeFileSync(path.join(tmp, 'tex.png'), TINY_PNG);
    fs.writeFileSync(
      path.join(tmp, 'mat.mtl'),
      `newmtl red_tex\nKd 1.0 0.5 0.25\nd 0.8\nmap_Kd tex.png\n`,
    );
    fs.writeFileSync(
      path.join(tmp, 'mesh.obj'),
      `mtllib mat.mtl
mtllib ../../etc/passwd
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
vt 0 0
vt 1 0
vt 1 1
vt 0 1
usemtl red_tex
f 1/1 2/2 3/3 4/4
`,
    );

    // 2d. COLLADA (.dae) with unit=0.001, Y_UP, row-major matrix, negative-det mirror, polylist, CJK material
    fs.writeFileSync(
      path.join(tmp, 'part.dae'),
      `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset>
    <unit name="millimeter" meter="0.001"/>
    <up_axis>Y_UP</up_axis>
  </asset>
  <library_images>
    <image id="img0"><init_from>tex.png</init_from></image>
  </library_images>
  <library_effects>
    <effect id="eff0">
      <profile_COMMON>
        <newparam sid="surf0"><surface type="2D"><init_from>img0</init_from></surface></newparam>
        <newparam sid="samp0"><sampler2D><source>surf0</source></sampler2D></newparam>
        <technique sid="common">
          <phong>
            <diffuse><texture texture="samp0" texcoord="UVMap"/></diffuse>
            <shininess><float>50</float></shininess>
          </phong>
        </technique>
      </profile_COMMON>
    </effect>
  </library_effects>
  <library_materials>
    <material id="深色橡胶_001-material" name="深色橡胶_001"><instance_effect url="#eff0"/></material>
  </library_materials>
  <library_geometries>
    <geometry id="g0">
      <mesh>
        <source id="pos">
          <float_array id="pos-arr" count="12">0 0 0 1000 0 0 1000 1000 0 0 1000 0</float_array>
          <technique_common><accessor source="#pos-arr" count="4" stride="3"/></technique_common>
        </source>
        <source id="uv">
          <float_array id="uv-arr" count="8">0 0 1 0 1 1 0 1</float_array>
          <technique_common><accessor source="#uv-arr" count="4" stride="2"/></technique_common>
        </source>
        <vertices id="verts"><input semantic="POSITION" source="#pos"/></vertices>
        <polylist count="1" material="mat_sym">
          <input semantic="VERTEX" source="#verts" offset="0"/>
          <input semantic="TEXCOORD" source="#uv" offset="1"/>
          <vcount>4</vcount>
          <p>0 0 1 1 2 2 3 3</p>
        </polylist>
      </mesh>
    </geometry>
  </library_geometries>
  <library_visual_scenes>
    <visual_scene id="Scene">
      <node id="Mirrored">
        <matrix sid="transform">-1 0 0 1000  0 1 0 0  0 0 1 0  0 0 0 1</matrix>
        <instance_geometry url="#g0">
          <bind_material><technique_common>
            <instance_material symbol="mat_sym" target="#深色橡胶_001-material"/>
          </technique_common></bind_material>
        </instance_geometry>
      </node>
    </visual_scene>
  </library_visual_scenes>
  <scene><instance_visual_scene url="#Scene"/></scene>
</COLLADA>`,
    );

    // 2e. Create a valid source GLB with a translated node to test GLB splicing!
    const seedUrdf = `<robot name="seed">
      <link name="base"><visual><origin xyz="2 0 0"/><geometry><box size="0.2 0.2 0.2"/></geometry></visual></link>
    </robot>`;
    const seedGlb = convertUrdfXmlToGlb(seedUrdf, {urdfDir: tmp}).glb;
    fs.writeFileSync(path.join(tmp, 'sub.glb'), seedGlb);

    const urdf = `<robot name="mesh_showcase">
      <link name="root">
        <visual><geometry><mesh filename="bin.stl"/></geometry></visual>
        <visual><geometry><mesh filename="ascii.stl"/></geometry></visual>
        <visual><geometry><mesh filename="mesh.obj"/></geometry></visual>
        <visual><geometry><mesh filename="part.dae"/></geometry></visual>
        <visual><geometry><mesh filename="sub.glb" scale="0.5 0.5 0.5"/></geometry></visual>
      </link>
    </robot>`;

    const res = convertUrdfXmlToGlb(urdf, {urdfDir: tmp});
    assert.equal(res.stats.meshCount, 5);
    assert.ok(res.stats.warnings.some((w) => w.includes('path traversal blocked')));
    const gltf = parseGlbJson(res.glb);
    // Single deduplicated PNG image shared by OBJ+MTL and COLLADA!
    assert.equal(gltf.images.length, 1);

    // Check DAE unit(0.001) + Y_UP (+90 deg around X) + row-major translation(1000 mm -> 1 m) + mirror(-1 X):
    // Vertex (0, 1000, 0) -> mirrored+trans = (1000, 1000, 0) -> *0.001 = (1, 1, 0) -> Rx(+90) = (1, 0, 1).
    const daeMesh = gltf.meshes.find((m) => m.name === 'root__visual_3');
    const daePos = gltf.accessors[daeMesh.primitives[0].attributes.POSITION];
    assert.ok(Math.abs(daePos.max[0] - 1.0) < 1e-4, `DAE max X expected 1.0, got ${daePos.max}`);
    assert.ok(Math.abs(daePos.max[2] - 1.0) < 1e-4, `DAE max Z expected 1.0 (Y_UP->Z_UP), got ${daePos.max}`);
    // Check CJK material name survived cleanly.
    assert.ok(gltf.materials.some((m) => m.name === '深色橡胶_001'));

    validateWithRustCore(res.glb, tmp, 'mesh_showcase');
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// 3. package:// resolution (package.xml, --package-map, ROS_PACKAGE_PATH, security)
// ---------------------------------------------------------------------------
test('package:// resolution, package.xml auto-discovery, file://, and traversal protection', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-pkg-'));
  try {
    const pkgDir = path.join(tmp, 'ws/my_desc');
    fs.mkdirSync(path.join(pkgDir, 'meshes'), {recursive: true});
    fs.writeFileSync(path.join(pkgDir, 'package.xml'), '<package><name>custom_robot_desc</name></package>');
    fs.writeFileSync(
      path.join(pkgDir, 'meshes/link.stl'),
      makeBinaryStl('ok', [[[0, 0, 0], [0.1, 0, 0], [0, 0.1, 0]]]),
    );
    const outsideFile = path.join(tmp, 'secret.stl');
    fs.writeFileSync(
      outsideFile,
      makeBinaryStl('secret', [[[0, 0, 0], [0.1, 0, 0], [0, 0.1, 0]]]),
    );
    // Symlink escape inside meshes/ pointing outside package root.
    fs.symlinkSync(outsideFile, path.join(pkgDir, 'meshes/escape_symlink.stl'));

    const urdf = `<robot name="pkg_bot">
      <link name="base"><visual><geometry><mesh filename="package://custom_robot_desc/meshes/link.stl"/></geometry></visual></link>
    </robot>`;

    // Auto-discovery via packageRoots
    const res1 = convertUrdfXmlToGlb(urdf, {urdfDir: tmp, packageRoots: [path.join(tmp, 'ws')], useEnv: false});
    validateWithRustCore(res1.glb, tmp, 'pkg_bot');

    // Explicit --package-map
    const res2 = convertUrdfXmlToGlb(urdf, {
      urdfDir: tmp,
      packageMap: {custom_robot_desc: pkgDir},
      useEnv: false,
    });
    assert.equal(res2.stats.meshCount, 1);

    // Path traversal via ../ inside package:// must be blocked
    const evilTraversal = `<robot name="evil">
      <link name="base"><visual><geometry><mesh filename="package://custom_robot_desc/../../secret.stl"/></geometry></visual></link>
    </robot>`;
    assert.throws(
      () => convertUrdfXmlToGlb(evilTraversal, {urdfDir: tmp, packageMap: {custom_robot_desc: pkgDir}, useEnv: false}),
      /path traversal blocked/i,
    );

    // Symlink escape inside package:// must be blocked
    const evilSymlink = `<robot name="evil_sym">
      <link name="base"><visual><geometry><mesh filename="package://custom_robot_desc/meshes/escape_symlink.stl"/></geometry></visual></link>
    </robot>`;
    assert.throws(
      () => convertUrdfXmlToGlb(evilSymlink, {urdfDir: tmp, packageMap: {custom_robot_desc: pkgDir}, useEnv: false}),
      /path traversal blocked/i,
    );

    // Remote http:// mesh must be rejected
    const evilHttp = `<robot name="evil_http">
      <link name="base"><visual><geometry><mesh filename="https://example.com/a.stl"/></geometry></visual></link>
    </robot>`;
    assert.throws(
      () => convertUrdfXmlToGlb(evilHttp, {urdfDir: tmp, useEnv: false}),
      /remote mesh URL/i,
    );

    // Ancestor /etc escape from /tmp/<job>/ URDF MUST be blocked!
    const evilRootPkg = `<robot name="evil_root">
      <link name="base"><visual><geometry><mesh filename="package://etc/hosts"/></geometry></visual></link>
    </robot>`;
    assert.throws(
      () => convertUrdfXmlToGlb(evilRootPkg, {urdfDir: tmp, useEnv: false}),
      /cannot resolve ROS package/i,
    );

    // Symlinked package dir escaping --package-root MUST be blocked!
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-out-'));
    try {
      fs.writeFileSync(
        path.join(outsideDir, 'x.stl'),
        makeBinaryStl('out', [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]),
      );
      fs.symlinkSync(outsideDir, path.join(tmp, 'ws/evil_pkg'));
      const evilPkgLink = `<robot name="evil_pkg_sym">
        <link name="base"><visual><geometry><mesh filename="package://evil_pkg/x.stl"/></geometry></visual></link>
      </robot>`;
      assert.throws(
        () => convertUrdfXmlToGlb(evilPkgLink, {urdfDir: tmp, packageRoots: [path.join(tmp, 'ws')], useEnv: false}),
        /cannot resolve ROS package/i,
      );
    } finally {
      fs.rmSync(outsideDir, {recursive: true, force: true});
    }

    // Valid filename starting with ".." (e.g. "..part.stl") must NOT trigger traversal false positive!
    fs.writeFileSync(
      path.join(tmp, '..part.stl'),
      makeBinaryStl('dots', [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]]),
    );
    const dotRes = convertUrdfXmlToGlb(
      `<robot name="dot"><link name="a"><visual><geometry><mesh filename="..part.stl"/></geometry></visual></link></robot>`,
      {urdfDir: tmp, useEnv: false},
    );
    assert.equal(dotRes.stats.meshCount, 1);

    // Sibling texture under urdfDir (meshes/a.obj -> ../textures/t.png) without package.xml works!
    fs.mkdirSync(path.join(tmp, 'meshes'), {recursive: true});
    fs.mkdirSync(path.join(tmp, 'textures'), {recursive: true});
    fs.writeFileSync(path.join(tmp, 'textures/t.png'), TINY_PNG);
    fs.writeFileSync(path.join(tmp, 'meshes/a.mtl'), 'newmtl m\nmap_Kd -s 1 1 1 ../textures/t.png\n');
    fs.writeFileSync(path.join(tmp, 'meshes/a.obj'), 'mtllib a.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl m\nf 1/1 2/2 3/3\n');
    const sibRes = convertUrdfXmlToGlb(
      `<robot name="sib"><link name="a"><visual><geometry><mesh filename="meshes/a.obj"/></geometry></visual></link></robot>`,
      {urdfDir: tmp, useEnv: false},
    );
    const sibGltf = parseGlbJson(sibRes.glb);
    assert.equal(sibGltf.images.length, 1);
    assert.deepEqual(sibGltf.materials[0].pbrMetallicRoughness.baseColorFactor, [1, 1, 1, 1]);
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// 3b. Adversarial hardening regressions (DoS cycles, NaN, GLB u16 UV, comments, forward mats, CLI)
// ---------------------------------------------------------------------------
test('adversarial hardening: cycles/OOM, NaN/OOB, GLB u16 UV, comments, forward materials, NodeNext types', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-adv-'));
  try {
    // 1. XML comment containing ${...} with xmlns:xacro must NOT trigger false positive
    const commentUrdf = `<?xml version="1.0"?>
<robot name="comment_ok" xmlns:xacro="http://www.ros.org/wiki/xacro">
  <!-- generated from \${robot_name}.xacro -->
  <link name="a">
    <visual><geometry><box size="0.1 0.1 0.1"/></geometry><material name="later_red"/></visual>
  </link>
  <link name="b">
    <visual><geometry><box size="0.1 0.1 0.1"/></geometry><material name="later_red"><color rgba="1 0 0 1"/></material></visual>
  </link>
  <joint name="j" type="fixed"><parent link="a"/><child link="b"/></joint>
</robot>`;
    const cRes = convertUrdfXmlToGlb(commentUrdf, {urdfDir: tmp, useEnv: false});
    const cGltf = parseGlbJson(cRes.glb);
    // Forward inline material reference resolved to red [1, 0, 0, 1] (single shared material)!
    assert.equal(cGltf.materials.length, 1);
    assert.ok(Math.abs(cGltf.materials[0].pbrMetallicRoughness.baseColorFactor[0] - 1) < 1e-6);

    // 2. Binary STL with NaN float rejected (never writes JSON null in min/max)
    const nanStl = makeBinaryStl('nan', [[[NaN, 0, 0], [1, 0, 0], [0, 1, 0]]]);
    fs.writeFileSync(path.join(tmp, 'nan.stl'), nanStl);
    assert.throws(
      () => convertUrdfXmlToGlb(`<robot name="n"><link name="a"><visual><geometry><mesh filename="nan.stl"/></geometry></visual></link></robot>`, {urdfDir: tmp, useEnv: false}),
      /non-finite/i,
    );

    // 3. COLLADA <instance_node> cycle rejected immediately
    fs.writeFileSync(
      path.join(tmp, 'cycle.dae'),
      `<COLLADA version="1.4.1">
        <library_nodes><node id="N"><instance_node url="#N"/></node></library_nodes>
        <library_visual_scenes><visual_scene id="S"><node id="R"><instance_node url="#N"/></node></visual_scene></library_visual_scenes>
        <scene><instance_visual_scene url="#S"/></scene>
      </COLLADA>`,
    );
    assert.throws(
      () => convertUrdfXmlToGlb(`<robot name="c"><link name="a"><visual><geometry><mesh filename="cycle.dae"/></geometry></visual></link></robot>`, {urdfDir: tmp, useEnv: false}),
      /cyclic/i,
    );

    // 4. COLLADA negative <vcount> rejected
    fs.writeFileSync(
      path.join(tmp, 'negvc.dae'),
      `<COLLADA version="1.4.1">
        <library_geometries><geometry id="g"><mesh>
          <source id="p"><float_array id="pa" count="9">0 0 0 1 0 0 0 1 0</float_array><technique_common><accessor source="#pa" count="3" stride="3"/></technique_common></source>
          <vertices id="v"><input semantic="POSITION" source="#p"/></vertices>
          <polylist count="2"><input semantic="VERTEX" source="#v" offset="0"/><vcount>3 -3</vcount><p>0 1 2</p></polylist>
        </mesh></geometry></library_geometries>
      </COLLADA>`,
    );
    assert.throws(
      () => convertUrdfXmlToGlb(`<robot name="nv"><link name="a"><visual><geometry><mesh filename="negvc.dae"/></geometry></visual></link></robot>`, {urdfDir: tmp, useEnv: false}),
      /negative\/invalid <vcount>/i,
    );

    // 5. GLB with normalized UNSIGNED_SHORT TEXCOORD_0 succeeds; OOM count rejected before alloc!
    const buildTinyGlb = (gltfObj, binBuf) => {
      const jsonBytes = Buffer.from(JSON.stringify(gltfObj), 'utf8');
      const jPad = (4 - (jsonBytes.length % 4)) % 4;
      const bPad = (4 - (binBuf.length % 4)) % 4;
      const total = 12 + 8 + jsonBytes.length + jPad + 8 + binBuf.length + bPad;
      const out = Buffer.alloc(total);
      out.write('glTF', 0, 'ascii');
      out.writeUInt32LE(2, 4);
      out.writeUInt32LE(total, 8);
      out.writeUInt32LE(jsonBytes.length + jPad, 12);
      out.writeUInt32LE(0x4e4f534a, 16);
      jsonBytes.copy(out, 20);
      out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jPad);
      const bo = 20 + jsonBytes.length + jPad;
      out.writeUInt32LE(binBuf.length + bPad, bo);
      out.writeUInt32LE(0x004e4942, bo + 4);
      binBuf.copy(out, bo + 8);
      return out;
    };
    const posBuf = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    const uvU16Buf = Buffer.from(new Uint16Array([0, 0, 65535, 0, 0, 65535]).buffer);
    const u16Bin = Buffer.concat([posBuf, uvU16Buf]);
    const u16Glb = buildTinyGlb(
      {
        asset: {version: '2.0'},
        buffers: [{byteLength: u16Bin.length}],
        bufferViews: [
          {buffer: 0, byteOffset: 0, byteLength: posBuf.length},
          {buffer: 0, byteOffset: posBuf.length, byteLength: uvU16Buf.length},
        ],
        accessors: [
          {bufferView: 0, componentType: 5126, count: 3, type: 'VEC3'},
          {bufferView: 1, componentType: 5123, normalized: true, count: 3, type: 'VEC2'},
        ],
        meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}}]}],
      },
      u16Bin,
    );
    fs.writeFileSync(path.join(tmp, 'u16uv.glb'), u16Glb);
    const u16Res = convertUrdfXmlToGlb(
      `<robot name="u16"><link name="a"><visual><geometry><mesh filename="u16uv.glb"/></geometry></visual></link></robot>`,
      {urdfDir: tmp, useEnv: false},
    );
    parseGlbJson(u16Res.glb);

    const oomGlb = buildTinyGlb(
      {
        asset: {version: '2.0'},
        buffers: [{byteLength: 4}],
        bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 4}],
        accessors: [{bufferView: 0, componentType: 5126, count: 500_000_000, type: 'VEC3'}],
        meshes: [{primitives: [{attributes: {POSITION: 0}}]}],
      },
      Buffer.alloc(4),
    );
    fs.writeFileSync(path.join(tmp, 'oom.glb'), oomGlb);
    assert.throws(
      () => convertUrdfXmlToGlb(`<robot name="o"><link name="a"><visual><geometry><mesh filename="oom.glb"/></geometry></visual></link></robot>`, {urdfDir: tmp, useEnv: false}),
      /invalid count|exceeds/i,
    );

    // 6. CLI rejects flag-prefixed value (`-o --physics`) and supports `--output=...`
    const urdfPath = path.join(tmp, 'cli2.urdf');
    const outPath = path.join(tmp, 'cli2.glb');
    fs.writeFileSync(urdfPath, `<robot name="c2"><link name="base"><visual><geometry><box size="0.1 0.1 0.1"/></geometry></visual></link></robot>`);
    assert.throws(
      () => execFileSync(process.execPath, [cliPath, 'convert', urdfPath, '-o', '--physics'], {stdio: 'pipe'}),
    );
    execFileSync(process.execPath, [cliPath, 'convert', urdfPath, `--output=${outPath}`, '--front-axis=x'], {stdio: 'pipe'});
    assert.ok(fs.existsSync(outPath));
    // inspect rejects extra args
    assert.throws(
      () => execFileSync(process.execPath, [cliPath, 'inspect', outPath, 'extra'], {stdio: 'pipe'}),
    );

    // 7. Verify emitted `.d.ts` compiles cleanly under TypeScript `NodeNext`!
    const consumerTs = path.join(tmp, 'consumer.ts');
    const distIdx = path.resolve(__dirname, '../dist/index.js').replace(/\\/g, '/');
    fs.writeFileSync(
      consumerTs,
      `import {convertUrdfFileToGlb, inspectRobotGlb, type ConversionResult} from '${distIdx}';\n` +
        `export const fn: (p: string) => ConversionResult = convertUrdfFileToGlb;\n` +
        `export const ins = inspectRobotGlb;\n`,
    );
    const consumerTsconfig = path.join(tmp, 'tsconfig.json');
    fs.writeFileSync(
      consumerTsconfig,
      JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
        },
        files: [consumerTs],
      }),
    );
    const tscJs = path.join(repoRoot, 'node_modules/typescript/bin/tsc');
    execFileSync(process.execPath, [tscJs, '-p', consumerTsconfig], {stdio: 'pipe'});
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// 4. Negative & diagnostic tests (Xacro, multi-missing-meshes, cycles, limits, mimics)
// ---------------------------------------------------------------------------
test('rejects Xacro, collects all missing meshes, and catches invalid kinematics', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-neg-'));
  try {
    // Unexpanded xacro tag
    assert.throws(
      () =>
        convertUrdfXmlToGlb(
          `<robot name="x" xmlns:xacro="http://www.ros.org/wiki/xacro"><xacro:property name="w" value="1"/><link name="a"/></robot>`,
          {urdfDir: tmp},
        ),
      /unexpanded Xacro/i,
    );
    // Unexpanded ${...} expression
    assert.throws(
      () =>
        convertUrdfXmlToGlb(
          `<robot name="x"><link name="a"><visual><origin xyz="0 0 \${1+1}"/><geometry><box size="1 1 1"/></geometry></visual></link></robot>`,
          {urdfDir: tmp},
        ),
      /unexpanded Xacro/i,
    );
    // Reports ALL missing meshes at once (not stopping at first)
    assert.throws(
      () =>
        convertUrdfXmlToGlb(
          `<robot name="m">
            <link name="a">
              <visual><geometry><mesh filename="missing_one.stl"/></geometry></visual>
              <visual><geometry><mesh filename="missing_two.dae"/></geometry></visual>
            </link>
          </robot>`,
          {urdfDir: tmp},
        ),
      (err) => {
        const msg = String(err.message);
        assert.match(msg, /missing_one\.stl/);
        assert.match(msg, /missing_two\.dae/);
        return true;
      },
    );
    // Kinematic cycle
    assert.throws(
      () =>
        convertUrdfXmlToGlb(
          `<robot name="cyc">
            <link name="a"/><link name="b"/>
            <joint name="j1" type="fixed"><parent link="a"/><child link="b"/></joint>
            <joint name="j2" type="fixed"><parent link="b"/><child link="a"/></joint>
          </robot>`,
          {urdfDir: tmp},
        ),
      /cycle/i,
    );
    // Disconnected roots
    assert.throws(
      () =>
        convertUrdfXmlToGlb(`<robot name="disc"><link name="a"/><link name="b"/></robot>`, {
          urdfDir: tmp,
        }),
      /multiple disconnected root links/i,
    );
    // Unsupported joint type (floating)
    assert.throws(
      () =>
        convertUrdfXmlToGlb(
          `<robot name="flt"><link name="a"/><link name="b"/>
            <joint name="j1" type="floating"><parent link="a"/><child link="b"/></joint>
          </robot>`,
          {urdfDir: tmp},
        ),
      /unsupported joint type "floating"/i,
    );
    // Inverted limits
    assert.throws(
      () =>
        convertUrdfXmlToGlb(
          `<robot name="lim"><link name="a"/><link name="b"/>
            <joint name="j1" type="revolute"><parent link="a"/><child link="b"/><limit lower="2" upper="1"/></joint>
          </robot>`,
          {urdfDir: tmp},
        ),
      /lower limit .* exceeds upper limit/i,
    );
    // Mimic cycle
    assert.throws(
      () =>
        convertUrdfXmlToGlb(
          `<robot name="mc"><link name="a"/><link name="b"/><link name="c"/>
            <joint name="j1" type="continuous"><parent link="a"/><child link="b"/><mimic joint="j2"/></joint>
            <joint name="j2" type="continuous"><parent link="b"/><child link="c"/><mimic joint="j1"/></joint>
          </robot>`,
          {urdfDir: tmp},
        ),
      /mimic cycle/i,
    );
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// 5. CLI convert + inspect round-trip
// ---------------------------------------------------------------------------
test('CLI convert and inspect round-trip', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-cli-'));
  try {
    const urdfPath = path.join(tmp, 'mini.urdf');
    const glbPath = path.join(tmp, 'mini.glb');
    fs.writeFileSync(
      urdfPath,
      `<robot name="cli_bot">
        <link name="base"><visual><geometry><box size="0.2 0.2 0.2"/></geometry></visual></link>
        <link name="tip"><visual><geometry><sphere radius="0.05"/></geometry></visual></link>
        <joint name="j1" type="continuous"><parent link="base"/><child link="tip"/><origin xyz="0 0 0.2"/><axis xyz="0 0 1"/></joint>
      </robot>`,
    );
    const out = execFileSync(process.execPath, [cliPath, 'convert', urdfPath, '-o', glbPath], {
      encoding: 'utf8',
    });
    assert.match(out, /Converted "cli_bot"/);
    const inspectJson = JSON.parse(
      execFileSync(process.execPath, [cliPath, 'inspect', glbPath], {encoding: 'utf8'}),
    );
    assert.equal(inspectJson.robots[0].id, 'cli_bot');
    assert.equal(inspectJson.joints.length, 1);
    assert.equal(inspectJson.joints[0].id, 'j1');

    const glb = new Uint8Array(fs.readFileSync(glbPath));
    const apiInspected = inspectRobotGlb(glb);
    assert.deepEqual(apiInspected, inspectJson);
    validateWithRustCore(glb, tmp, 'cli_bot');
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
});

// ---------------------------------------------------------------------------
// 6. Optional 3-robot conformance test (when REF_ROBOTS_DIR is provided)
// ---------------------------------------------------------------------------
if (process.env.REF_ROBOTS_DIR) {
  test('3-robot reference conformance: SO-101, Franka Panda, Unitree Go2', () => {
    const refDir = path.resolve(process.env.REF_ROBOTS_DIR);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'urdf-ref3-'));
    try {
      const specs = [
        {
          name: 'so101',
          urdf: path.join(refDir, 'so101/Simulation/SO101/so101_new_calib.urdf'),
          roots: [path.join(refDir, 'so101/Simulation/SO101')],
          expectedMovable: 6,
          expectedMimic: 0,
          expectedMinFrames: 1,
        },
        {
          name: 'panda',
          urdf: path.join(refDir, 'panda/panda_description/urdf/panda.urdf'),
          roots: [path.join(refDir, 'panda')],
          expectedMovable: 9,
          expectedMimic: 1,
          expectedMinFrames: 0,
        },
        {
          name: 'go2',
          urdf: path.join(refDir, 'go2/robots/go2_description/urdf/go2_description.urdf'),
          roots: [path.join(refDir, 'go2/robots')],
          expectedMovable: 12,
          expectedMimic: 0,
          expectedMinFrames: 3,
        },
      ];

      for (const s of specs) {
        const res = convertUrdfFileToGlb(s.urdf, {
          packageRoots: s.roots,
          useEnv: false,
          includeCollision: true,
        });
        assert.equal(res.stats.movableJointCount, s.expectedMovable, `${s.name} movable joints`);
        assert.equal(res.stats.mimicJointCount, s.expectedMimic, `${s.name} mimic joints`);
        assert.ok(res.stats.frameCount >= s.expectedMinFrames, `${s.name} frames`);
        assert.ok(res.stats.triangleCount > 1000, `${s.name} triangle count`);

        const report = validateWithRustCore(res.glb, tmp, s.name);
        assert.equal(report.jointCount, s.expectedMovable, `${s.name} Rust core jointCount`);
        assert.equal(report.frameCount, res.stats.frameCount, `${s.name} Rust core frameCount`);
        console.log(
          `    [conformance] ${s.name}: ${(res.stats.glbBytes / 1024).toFixed(1)} KB, ` +
            `${res.stats.linkCount} links, ${res.stats.movableJointCount} movable joints ` +
            `(${res.stats.mimicJointCount} mimic), ${res.stats.frameCount} frames, ` +
            `${res.stats.triangleCount} tris`,
        );
      }
    } finally {
      fs.rmSync(tmp, {recursive: true, force: true});
    }
  });
}

// Run all tests
let passed = 0;
for (const t of tests) {
  try {
    t.fn();
    console.log(`PASS: ${t.name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${t.name}`);
    console.error(err);
    process.exitCode = 1;
  }
}
if (!process.exitCode) {
  console.log(`\nAll ${passed} three-live-urdf tests passed.`);
}
