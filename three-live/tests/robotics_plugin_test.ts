/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Cross-platform FK golden tests and controller tests for `three-live/robotics`.
 *
 * Verifies the pure-TS `f64` kinematics engine against every synthetic AND MuJoCo `mj_forward()`
 * case in `robotics/testdata/fk_goldens.json`, plus `RoboticsController`, `roboticsPlugin`,
 * link selection, mimic clamping, named frame triads, and glTF-node transform batching.
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {getSharedRegistry} from '../src/plugin';
import {
  extractGltfFromBytes,
  hasRoboticsMetadata,
  parseRoboticsUiOptions,
  RoboticsController,
  roboticsPlugin,
  RobotModel,
  type RoboticsHostElement,
} from '../src/robotics';

const REPO_ROOT = fs.existsSync(path.resolve(__dirname, '../../robotics/testdata/fk_goldens.json'))
  ? path.resolve(__dirname, '../..')
  : path.resolve(__dirname, '../../..');
const TESTDATA_DIR = path.join(REPO_ROOT, 'robotics/testdata');

function quatAngleErr(a: readonly number[], b: readonly number[]): number {
  const [ax, ay, az, aw] = [-a[0], -a[1], -a[2], a[3]];
  const [bx, by, bz, bw] = b;
  const rx = aw * bx + ax * bw + ay * bz - az * by;
  const ry = aw * by - ax * bz + ay * bw + az * bx;
  const rz = aw * bz + ax * by - ay * bx + az * bw;
  const rw = aw * bw - ax * bx - ay * by - az * bz;
  return 2 * Math.atan2(Math.hypot(rx, ry, rz), Math.abs(rw));
}

function vec3Err(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function packGlb(jsonStr: string): Uint8Array {
  const raw = Buffer.from(jsonStr, 'utf8');
  const pad = (4 - (raw.length % 4)) % 4;
  const total = 12 + 8 + raw.length + pad;
  const out = Buffer.alloc(total);
  out.write('glTF', 0, 'ascii');
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(raw.length + pad, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  raw.copy(out, 20);
  out.fill(0x20, 20 + raw.length);
  return new Uint8Array(out);
}

// 1. Verify ALL shared cross-platform FK goldens (synthetic + MuJoCo Menagerie SO-101/Panda/Go2/gimbal)!
{
  const goldens = JSON.parse(fs.readFileSync(path.join(TESTDATA_DIR, 'fk_goldens.json'), 'utf8'));
  const defaultPosTol: number = goldens.positionToleranceMeters;
  const defaultRotTol: number = goldens.rotationToleranceRadians;
  let totalPoses = 0;

  for (const c of goldens.cases) {
    const modelStr = fs.readFileSync(path.join(TESTDATA_DIR, c.model), 'utf8');
    const gltf = JSON.parse(modelStr);
    assert.equal(hasRoboticsMetadata(gltf), true, `${c.model} should have robotics metadata`);

    // Verify both JSON and binary GLB paths parse identically.
    const model = RobotModel.fromGltf(gltf);
    const glbModel = RobotModel.fromBytes(packGlb(modelStr));
    assert.deepEqual(glbModel.metadata, model.metadata, `${c.model}: GLB vs JSON metadata mismatch`);

    const posTol: number = c.positionToleranceMeters ?? defaultPosTol;
    const rotTol: number = c.rotationToleranceRadians ?? defaultRotTol;
    const isMujoco = c.source === 'mujoco_mj_forward';

    // Default joint values must be a fixed point of solve().
    const defaults = model.defaultJointValues();
    const defSolved = model.solve(defaults);
    for (let j = 0; j < defaults.length; j++) {
      assert.ok(Math.abs(defaults[j] - defSolved.resolvedJoints[j]) <= 1e-12);
    }

    const linkIdxByKey = new Map<string, number>();
    model.metadata.links.forEach((l, i) => linkIdxByKey.set(`${l.robotId}/${l.semanticId}`, i));
    const frameIdxByKey = new Map<string, number>();
    model.metadata.frames.forEach((f, i) => frameIdxByKey.set(`${f.robotId}/${f.id}`, i));

    for (const pose of c.poses) {
      totalPoses++;
      const res = model.solve(pose.input);
      assert.equal(res.resolvedJoints.length, pose.resolvedJoints.length);
      for (let j = 0; j < pose.resolvedJoints.length; j++) {
        assert.ok(
          Math.abs(res.resolvedJoints[j] - pose.resolvedJoints[j]) <= 1e-12,
          `${c.model}/${pose.name} joint[${j}] mismatch`,
        );
      }

      if (!isMujoco) {
        assert.equal(res.movableLocalTrs.length, pose.movableLocalTrs.length);
        for (let i = 0; i < pose.movableLocalTrs.length; i++) {
          const em = pose.movableLocalTrs[i];
          const got = res.movableLocalTrs[i];
          assert.equal(got.nodeIndex, em.nodeIndex);
          assert.ok(vec3Err(got.translation, em.translation) <= posTol);
          assert.ok(quatAngleErr(got.rotation, em.rotation) <= rotTol);
        }
      }

      const expLinks = Object.entries(pose.linksWorld as Record<string, {translation: number[]; rotation: number[]}>);
      if (!isMujoco) {
        assert.equal(expLinks.length, model.metadata.links.length);
      } else {
        const realCount = model.metadata.links.filter((l) => !l.semanticId.includes('__dof_')).length;
        assert.equal(expLinks.length, realCount);
      }
      for (const [key, ev] of expLinks) {
        const li = linkIdxByKey.get(key);
        assert.notEqual(li, undefined, `${c.model}/${pose.name}: missing link ${key}`);
        const got = res.linkWorldTrs[li!];
        assert.ok(
          vec3Err(got.translation, ev.translation) <= posTol,
          `${c.model}/${pose.name} link ${key} pos err ${vec3Err(got.translation, ev.translation)}`,
        );
        assert.ok(
          quatAngleErr(got.rotation, ev.rotation) <= rotTol,
          `${c.model}/${pose.name} link ${key} rot err ${quatAngleErr(got.rotation, ev.rotation)}`,
        );
      }

      const expFrames = Object.entries(pose.framesWorld as Record<string, {translation: number[]; rotation: number[]}>);
      assert.equal(expFrames.length, model.metadata.frames.length);
      for (const [key, ev] of expFrames) {
        const fi = frameIdxByKey.get(key);
        assert.notEqual(fi, undefined, `${c.model}/${pose.name}: missing frame ${key}`);
        const got = res.frameWorldTrs[fi!];
        assert.ok(vec3Err(got.translation, ev.translation) <= posTol);
        assert.ok(quatAngleErr(got.rotation, ev.rotation) <= rotTol);
      }
    }
  }
  assert.ok(totalPoses >= 30, `expected >= 30 golden poses, ran ${totalPoses}`);
  console.log(`  [web-fk] Verified ${goldens.cases.length} models (${totalPoses} poses, incl. MuJoCo Menagerie)`);
}

// 2. Test RoboticsController, roboticsPlugin, worldMatrices/mesh transform propagation,
//    syntheticMeshHost installation, onMeshSelect/meshclick link selection, and audit regressions.
{
  const twoLinkGltf = JSON.parse(
    fs.readFileSync(path.join(TESTDATA_DIR, 'synthetic/two_link_arm.gltf.json'), 'utf8'),
  );
  // Add an offset visual child under empty parent link `forearm` (node 3) at local (+0.5, 0, 0).
  const visualChildIdx = twoLinkGltf.nodes.length;
  twoLinkGltf.nodes.push({
    name: 'forearm__visual_0',
    translation: [0.5, 0, 0],
    extras: {layer: 'visual'},
  });
  twoLinkGltf.nodes[3].children = [...(twoLinkGltf.nodes[3].children ?? []), visualChildIdx];

  let requestRenderCalls = 0;
  let syncRenderCalls = 0;
  const attrs = new Map<string, string>([['robotics-frames', 'true']]);
  const listeners = new Map<string, Array<(e: Event) => void>>();
  const events: Array<{type: string; detail: unknown}> = [];
  const worldMatrices = twoLinkGltf.nodes.map(() => new Float32Array(16));
  const visualMeshEntry = {
    name: 'forearm__visual_0',
    nodeIndex: visualChildIdx,
    transform: new Float32Array(16),
  };
  const fakeViewer: Record<string, unknown> = {
    gltf: twoLinkGltf,
    worldMatrices,
    meshes: [visualMeshEntry],
    bounds: {radius: 1.0},
    requestRender() {
      requestRenderCalls++;
    },
    render() {
      syncRenderCalls++;
    },
  };
  const fakeHost = {
    viewer: fakeViewer,
    hasAttribute: (k: string) => attrs.has(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    removeAttribute: (k: string) => attrs.delete(k),
    addEventListener: (t: string, fn: (e: Event) => void) => {
      const arr = listeners.get(t) ?? [];
      arr.push(fn);
      listeners.set(t, arr);
    },
    removeEventListener: (t: string, fn: (e: Event) => void) => {
      const arr = listeners.get(t);
      if (arr) listeners.set(t, arr.filter((x) => x !== fn));
    },
    dispatchEvent: (e: Event) => {
      events.push({type: e.type, detail: (e as CustomEvent).detail});
      for (const fn of listeners.get(e.type) ?? []) fn(e);
      return true;
    },
  } as unknown as RoboticsHostElement;
  fakeViewer.container = fakeHost;

  roboticsPlugin.onRegister?.();
  assert.ok(
    getSharedRegistry().syntheticMeshHost,
    'roboticsPlugin.onRegister must install syntheticMeshHost so frame triads render in <three-live>',
  );

  roboticsPlugin.onElementConnected?.(fakeHost);
  assert.equal(fakeHost.__tlRoboticsInstalled, true);
  assert.ok(fakeHost.roboticsController instanceof RoboticsController);
  // Regression: late connect must emit `robotics-ready` ONCE (no double refresh).
  assert.equal(events.filter((e) => e.type === 'robotics-ready').length, 1);

  const joints0 = fakeHost.getRobotJoints!();
  assert.equal(joints0.length, 2);
  assert.equal(joints0[0].id, 'shoulder');
  assert.equal(joints0[1].id, 'elbow');
  // At zero pose: offset visual child (+0.5 local X on forearm at 1m) sits at (0, 0, 1.5) glTF.
  assert.ok(vec3Err([visualMeshEntry.transform[12], visualMeshEntry.transform[13], visualMeshEntry.transform[14]], [0, 0, 1.5]) <= 1e-5);
  assert.equal(syncRenderCalls, 0, 'applyPose must coalesce via requestRender(), not synchronous render()');

  // Frame triads (3 batched meshes: X, Y, Z) added because robotics-frames="true".
  const pluginMeshes = (fakeViewer.meshes as Array<{isPluginMesh?: boolean}>).filter((m) => m.isPluginMesh);
  assert.equal(pluginMeshes.length, 3);

  // Drive shoulder +90 deg; verify SINGLE requestRender call and visual child moves to (+1.5, 0, 0) glTF!
  const beforeCalls = requestRenderCalls;
  assert.equal(fakeHost.setRobotJoint!('shoulder', Math.PI / 2), true);
  assert.equal(requestRenderCalls - beforeCalls, 1, 'setJoint must request exactly 1 render frame');
  assert.equal(syncRenderCalls, 0);
  assert.equal(fakeHost.setRobotJoint!('nonexistent', 0.5), false);
  assert.ok(
    vec3Err(
      [visualMeshEntry.transform[12], visualMeshEntry.transform[13], visualMeshEntry.transform[14]],
      [1.5, 0, 0],
    ) <= 1e-5,
  );
  assert.ok(
    vec3Err(
      [worldMatrices[visualChildIdx][12], worldMatrices[visualChildIdx][13], worldMatrices[visualChildIdx][14]],
      [1.5, 0, 0],
    ) <= 1e-5,
  );

  const framePose = fakeHost.getRobotFramePose!('tool0');
  assert.ok(framePose);
  // In robot space (ROS Z-up), rotating shoulder +90 deg around Z puts 2m arm along +Y!
  assert.ok(vec3Err(framePose.robotSpace.translation, [0, 2, 0]) <= 1e-12);

  // Link selection via `onMeshSelect` AND `meshclick` walks from child visual node up to `forearm`!
  const sel = fakeHost.getRobotLinkForNode!('forearm__visual_0');
  assert.ok(sel);
  assert.equal(sel.link.semanticId, 'forearm');
  assert.equal(sel.joint?.id, 'elbow');
  assert.ok(sel.frames.some((f) => f.id === 'tool0'));
  roboticsPlugin.onMeshSelect?.(fakeViewer as never, {nodeIndex: visualChildIdx} as never);
  fakeHost.dispatchEvent(new CustomEvent('meshclick', {detail: {nodeIndex: visualChildIdx}}));

  // Toggling frames reflects to `robotics-frames` attribute cleanly.
  fakeHost.roboticsController!.setFramesVisible(false);
  assert.equal(attrs.has('robotics-frames'), false);
  assert.equal((fakeViewer.meshes as Array<{isPluginMesh?: boolean}>).filter((m) => m.isPluginMesh).length, 0);
  fakeHost.roboticsController!.setFramesVisible(true);
  assert.equal(attrs.has('robotics-frames'), true);

  // Reset restores default zero pose.
  fakeHost.resetRobotPose!();
  const afterReset = fakeHost.getRobotFramePose!('tool0')!;
  assert.ok(vec3Err(afterReset.robotSpace.translation, [2, 0, 0]) <= 1e-12);

  // Disconnect cleans up overlays, flag, and prevents controller resurrection leak.
  roboticsPlugin.onElementDisconnected?.(fakeHost);
  assert.equal(fakeHost.__tlRoboticsInstalled, false);
  assert.equal(fakeHost.roboticsController, undefined, 'post-disconnect access must not resurrect controller');
  const remPluginMeshes = (fakeViewer.meshes as Array<{isPluginMesh?: boolean}>).filter((m) => m.isPluginMesh);
  assert.equal(remPluginMeshes.length, 0);
  assert.ok(requestRenderCalls > 0);
  assert.ok(events.some((e) => e.type === 'robotics-pose-change'));

  // UI option parser & GLB extraction
  assert.deepEqual(parseRoboticsUiOptions('bottom-left collapsed'), {
    position: 'bottom-left',
    collapsed: true,
  });
  assert.deepEqual(extractGltfFromBytes(packGlb('{"nodes":[]}')), {nodes: []});
}

// 3. Schema parity regressions vs Rust `robotics/core/src/schema.rs`.
{
  // Inactive scene metadata must NOT report hasRoboticsMetadata == true.
  const inactiveSceneGltf = {
    scene: 0,
    scenes: [{nodes: [0]}, {nodes: [1]}],
    nodes: [
      {name: 'plain_prop'},
      {name: 'hidden_robot', extras: {semanticType: 'robotics.robot', threeLive: {robotics: {version: 1}}}},
    ],
  };
  assert.equal(hasRoboticsMetadata(inactiveSceneGltf), false);

  // Continuous joints with limits must be rejected (matching schema.rs:990).
  assert.throws(() =>
    RobotModel.fromGltf({
      nodes: [
        {
          name: 'bad_cont',
          extras: {
            semanticType: 'robotics.link',
            threeLive: {robotics: {version: 1, joint: {id: 'c', kind: 'continuous', axis: [0, 0, 1], lower: -1, upper: 1}}},
          },
        },
      ],
    }),
  );

  // Duplicate implicit robot IDs must be rejected (not renamed `_1`).
  assert.throws(() =>
    RobotModel.fromGltf({
      nodes: [
        {name: 'dup', extras: {semanticType: 'robotics.link', threeLive: {robotics: {version: 1}}}},
        {name: 'dup', extras: {semanticType: 'robotics.link', threeLive: {robotics: {version: 1}}}},
      ],
    }),
  );

  // Implicit movable robot root: worldPoseToRobotSpace must use solved pose, not static bind pose!
  const movableRootModel = RobotModel.fromGltf({
    nodes: [
      {
        name: 'arm',
        children: [1],
        extras: {
          semanticType: 'robotics.link',
          threeLive: {
            robotics: {
              version: 1,
              joint: {id: 'j0', kind: 'revolute', axis: [0, 0, 1], lower: -Math.PI, upper: Math.PI},
            },
          },
        },
      },
      {
        name: 'tip',
        translation: [1, 0, 0],
        extras: {semanticType: 'robotics.frame', threeLive: {robotics: {version: 1}}},
      },
    ],
  });
  const solved = movableRootModel.solve([Math.PI / 2]);
  const robotSpaceTip = movableRootModel.worldPoseToRobotSpace('arm', solved.frameWorldTrs[0], solved);
  // In the moving root's own frame, tip is rigidly at (1, 0, 0)!
  assert.ok(vec3Err(robotSpaceTip.translation, [1, 0, 0]) <= 1e-12);
}

console.log('✅ All three-live/robotics FK golden & plugin tests passed!');
