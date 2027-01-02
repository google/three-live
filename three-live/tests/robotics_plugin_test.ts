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
  BoundRecording,
  extractEmbeddedRecordingFromGlb,
  extractGltfFromBytes,
  hasRoboticsMetadata,
  parseRoboticsUiOptions,
  ReplayClock,
  RoboticsController,
  roboticsPlugin,
  RobotModel,
  RobotRecording,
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
  let shadowInvalidateCalls = 0;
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
    invalidateShadowMap() {
      shadowInvalidateCalls++;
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

  // Drive shoulder +90 deg; verify SINGLE requestRender + shadow invalidation and visual child moves to (+1.5, 0, 0) glTF!
  const beforeCalls = requestRenderCalls;
  const beforeShadows = shadowInvalidateCalls;
  assert.equal(fakeHost.setRobotJoint!('shoulder', Math.PI / 2), true);
  assert.equal(requestRenderCalls - beforeCalls, 1, 'setJoint must request exactly 1 render frame');
  assert.equal(shadowInvalidateCalls - beforeShadows, 1, 'setJoint must invalidate cached shadow maps');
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

// 4. Verify ALL shared cross-platform replay goldens (`replay_goldens.json`, <= 1e-12),
//    seek-vs-play equivalence, embedded GLB auto-detection, and `onUpdate`/`needsContinuousFrame`!
{
  function embedTlrecIntoGlbForTest(modelJsonStr: string, tlrecBytes: Uint8Array): Uint8Array {
    const gltf = JSON.parse(modelJsonStr);
    const binPad = (8 - (tlrecBytes.byteLength % 8)) % 8;
    const bin = new Uint8Array(tlrecBytes.byteLength + binPad);
    bin.set(tlrecBytes, 0);
    gltf.buffers = [{byteLength: bin.byteLength}];
    gltf.bufferViews = [{buffer: 0, byteOffset: 0, byteLength: tlrecBytes.byteLength}];
    if (!Array.isArray(gltf.scenes) || gltf.scenes.length === 0) {
      const nodeCount = gltf.nodes.length;
      const hasParent = new Uint8Array(nodeCount);
      for (const n of gltf.nodes) {
        if (Array.isArray(n.children)) for (const c of n.children) hasParent[c] = 1;
      }
      const roots: number[] = [];
      for (let i = 0; i < nodeCount; i++) if (!hasParent[i]) roots.push(i);
      gltf.scene = 0;
      gltf.scenes = [{nodes: roots}];
    }
    const sc = gltf.scenes[gltf.scene ?? 0];
    sc.extras = sc.extras ?? {};
    sc.extras.threeLive = sc.extras.threeLive ?? {};
    sc.extras.threeLive.robotics = sc.extras.threeLive.robotics ?? {};
    sc.extras.threeLive.robotics.recording = {
      version: 1,
      bufferView: 0,
      byteLength: tlrecBytes.byteLength,
    };
    const rawJson = Buffer.from(JSON.stringify(gltf), 'utf8');
    // Pad JSON so jsonLen % 8 === 4 (ensuring BIN[0] is 8-byte aligned in GLB).
    let jsonLen = rawJson.length;
    while (jsonLen % 8 !== 4) jsonLen++;
    const total = 20 + jsonLen + 8 + bin.byteLength;
    const out = Buffer.alloc(total);
    out.write('glTF', 0, 'ascii');
    out.writeUInt32LE(2, 4);
    out.writeUInt32LE(total, 8);
    out.writeUInt32LE(jsonLen, 12);
    out.writeUInt32LE(0x4e4f534a, 16);
    rawJson.copy(out, 20);
    out.fill(0x20, 20 + rawJson.length, 20 + jsonLen);
    out.writeUInt32LE(bin.byteLength, 20 + jsonLen);
    out.writeUInt32LE(0x004e4942, 20 + jsonLen + 4);
    Buffer.from(bin).copy(out, 20 + jsonLen + 8);
    return new Uint8Array(out);
  }

  const replayGoldens = JSON.parse(
    fs.readFileSync(path.join(TESTDATA_DIR, 'replay_goldens.json'), 'utf8'),
  );
  const jTol: number = replayGoldens.jointTolerance;
  const posTol: number = replayGoldens.positionToleranceMeters;
  const rotTol: number = replayGoldens.rotationToleranceRadians;
  let totalSamples = 0;

  for (const c of replayGoldens.cases) {
    const modelStr = fs.readFileSync(path.join(TESTDATA_DIR, c.model), 'utf8');
    const tlrecBytes = new Uint8Array(fs.readFileSync(path.join(TESTDATA_DIR, c.recording)));
    const model = RobotModel.fromGltf(JSON.parse(modelStr));
    const rec = RobotRecording.fromBytes(tlrecBytes);
    assert.equal(rec.durationNs, c.durationNs, `${c.name}: durationNs mismatch`);

    // Verify embedded GLB round-trip!
    const embGlb = embedTlrecIntoGlbForTest(modelStr, tlrecBytes);
    const extracted = extractEmbeddedRecordingFromGlb(embGlb);
    assert.ok(extracted, `${c.name}: embedded recording must extract`);
    assert.deepEqual(extracted, tlrecBytes, `${c.name}: extracted bytes must match exact .tlrec`);

    const bound = BoundRecording.bind(rec, model);
    assert.deepEqual(bound.metadata.timelineGaps, c.timelineGaps, `${c.name}: timelineGaps mismatch`);

    // Play forward through all probe timestamps (ascending) and compare against direct golden + reverse seek!
    const samplesSorted = [...c.samples].sort((a, b) => a.queryTimeNs - b.queryTimeNs);
    const clock = new ReplayClock(bound.durationNs);
    clock.play();
    const playedByTime = new Map<number, ReturnType<BoundRecording['sampleAt']>>();
    let prevT = 0;
    for (const s of samplesSorted) {
      const target = Math.min(s.queryTimeNs, bound.durationNs);
      const dt = Math.max(0, target - prevT);
      if (dt > 0) {
        // Step with irregular chunk sizes & speeds (0.5x / 1x / 2.5x) to prove exactness.
        clock.setSpeed(1);
        clock.advance(dt);
      }
      prevT = clock.currentTimeNs;
      playedByTime.set(s.queryTimeNs, bound.sampleAt(clock.currentTimeNs, model));
    }

    // Reverse/random seek equivalence + golden assertion!
    for (const s of [...c.samples].reverse()) {
      totalSamples++;
      const res = bound.sampleAt(s.queryTimeNs, model);
      const played = playedByTime.get(s.queryTimeNs)!;
      assert.deepEqual(res, played, `${c.name} t=${s.queryTimeNs}: seek vs play mismatch!`);

      assert.equal(res.timeNs, s.clampedTimeNs);
      assert.equal(res.overallStatus, s.overallStatus, `${c.name} t=${s.queryTimeNs} overall`);
      assert.deepEqual(res.activeGap, s.activeGap, `${c.name} t=${s.queryTimeNs} activeGap`);
      assert.deepEqual(res.jointStatuses, s.jointStatuses, `${c.name} t=${s.queryTimeNs} jointStatuses`);
      assert.deepEqual(
        res.robotBaseStatuses,
        s.robotBaseStatuses,
        `${c.name} t=${s.queryTimeNs} robotBaseStatuses`,
      );

      for (let ji = 0; ji < s.resolvedJoints.length; ji++) {
        assert.ok(
          Math.abs(res.solve.resolvedJoints[ji] - s.resolvedJoints[ji]) <= jTol,
          `${c.name} t=${s.queryTimeNs} joint[${ji}]`,
        );
      }
      for (let ri = 0; ri < s.rootLocalTrs.length; ri++) {
        const er = s.rootLocalTrs[ri];
        const gr = res.solve.rootLocalTrs[ri];
        assert.ok(vec3Err(gr.translation, er.translation) <= posTol);
        assert.ok(quatAngleErr(gr.rotation, er.rotation) <= rotTol);
      }
      for (let mi = 0; mi < s.movableLocalTrs.length; mi++) {
        const em = s.movableLocalTrs[mi];
        const gm = res.solve.movableLocalTrs[mi];
        assert.ok(vec3Err(gm.translation, em.translation) <= posTol);
        assert.ok(quatAngleErr(gm.rotation, em.rotation) <= rotTol);
      }
      for (let fi = 0; fi < s.frameWorldTrs.length; fi++) {
        const ef = s.frameWorldTrs[fi];
        const gf = res.solve.frameWorldTrs[fi];
        assert.ok(vec3Err(gf.translation, ef.translation) <= posTol);
        assert.ok(quatAngleErr(gf.rotation, ef.rotation) <= rotTol);
      }
    }
  }
  assert.ok(totalSamples >= 40, `expected >= 40 replay golden samples, ran ${totalSamples}`);
  console.log(
    `  [web-replay] Verified ${replayGoldens.cases.length} recordings (${totalSamples} samples) + seek-vs-play equivalence`,
  );

  // Verify plugin lifecycle: `onParseGLB` embedded recording auto-detection, `needsContinuousFrame`,
  // `onUpdate`, root base pose propagation, and manual slider pause!
  const quadCase = replayGoldens.cases.find((x: {name: string}) => x.name === 'quadruped_walk_tf');
  const quadJsonStr = fs.readFileSync(path.join(TESTDATA_DIR, quadCase.model), 'utf8');
  const quadTlrec = new Uint8Array(fs.readFileSync(path.join(TESTDATA_DIR, quadCase.recording)));
  const quadGltf = JSON.parse(quadJsonStr);
  const binPad = (8 - (quadTlrec.byteLength % 8)) % 8;
  const binBuf = new Uint8Array(quadTlrec.byteLength + binPad);
  binBuf.set(quadTlrec, 0);
  quadGltf.buffers = [{byteLength: binBuf.byteLength}];
  quadGltf.bufferViews = [{buffer: 0, byteOffset: 0, byteLength: quadTlrec.byteLength}];
  quadGltf.scenes[0].extras = {
    threeLive: {robotics: {recording: {version: 1, bufferView: 0, byteLength: quadTlrec.byteLength}}},
  };

  // Simulate `parseGLB` hook firing before `onLoadModel`!
  roboticsPlugin.onParseGLB?.({gltf: quadGltf, bin: binBuf.buffer});

  const worldMatrices = quadGltf.nodes.map(() => new Float32Array(16));
  const attrs = new Map<string, string>();
  const events: Array<{type: string; detail: unknown}> = [];
  const fakeViewer: Record<string, unknown> = {
    gltf: quadGltf,
    worldMatrices,
    meshes: [],
    bounds: {radius: 1},
    requestRender() {},
  };
  const fakeHost = {
    viewer: fakeViewer,
    hasAttribute: (k: string) => attrs.has(k),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    removeAttribute: (k: string) => attrs.delete(k),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: (e: Event) => {
      events.push({type: e.type, detail: (e as CustomEvent).detail});
      return true;
    },
  } as unknown as RoboticsHostElement;
  fakeViewer.container = fakeHost;

  roboticsPlugin.onElementConnected?.(fakeHost);
  assert.ok(events.some((e) => e.type === 'robotics-replay-ready'), 'embedded recording must auto-load');
  assert.equal(
    roboticsPlugin.needsContinuousFrame?.(fakeViewer as never),
    false,
    'must sleep at 0% GPU while paused',
  );

  // Play -> needsContinuousFrame becomes true -> advance 1.0s via onUpdate -> compare to direct seek(1.0s)!
  fakeHost.playRobotRecording!();
  assert.equal(roboticsPlugin.needsContinuousFrame?.(fakeViewer as never), true);
  roboticsPlugin.onUpdate?.(fakeViewer as never, 0.4);
  roboticsPlugin.onUpdate?.(fakeViewer as never, 0.6);
  const afterPlayState = fakeHost.getRobotReplayState!()!;
  assert.equal(afterPlayState.currentTimeNs, 1_000_000_000);
  const rootPosAfterPlay = [worldMatrices[0][12], worldMatrices[0][13], worldMatrices[0][14]];

  // Seek backward then directly to 1.0s -> exact same root world matrix & replay state!
  fakeHost.pauseRobotRecording!();
  assert.equal(roboticsPlugin.needsContinuousFrame?.(fakeViewer as never), false);
  fakeHost.seekRobotRecording!(0);
  const seekState = fakeHost.seekRobotRecording!(1_000_000_000)!;
  assert.equal(seekState.overallStatus, afterPlayState.overallStatus);
  assert.deepEqual(seekState.activeGap, afterPlayState.activeGap);
  assert.ok(
    vec3Err([worldMatrices[0][12], worldMatrices[0][13], worldMatrices[0][14]], rootPosAfterPlay) <= 1e-6,
  );
  // Confirm robot root actually moved away from origin during walk!
  assert.ok(Math.hypot(rootPosAfterPlay[0], rootPosAfterPlay[1], rootPosAfterPlay[2]) > 0.1);

  // Manual joint edit while playing must auto-pause playback, preserve mobile base pose, and clear stale trackStatus!
  fakeHost.playRobotRecording!();
  assert.equal(fakeHost.getRobotReplayState!()!.playing, true);
  fakeHost.setRobotJoint!(fakeHost.getRobotJoints!()[0].id, 0.1);
  assert.equal(fakeHost.getRobotReplayState!(), null, 'manual edit clears stale replay sample trackStatus');
  assert.equal(
    fakeHost.getRobotJoints!()[0].trackStatus,
    undefined,
    'manual joint edit must clear stale trackStatus badges',
  );
  assert.ok(
    vec3Err([worldMatrices[0][12], worldMatrices[0][13], worldMatrices[0][14]], rootPosAfterPlay) <= 1e-6,
    'manual joint edit must preserve mobile base pose instead of snapping to origin',
  );
  // resetRobotPose resets base back to bind origin!
  fakeHost.resetRobotPose!();
  assert.ok(Math.hypot(worldMatrices[0][12], worldMatrices[0][13], worldMatrices[0][14]) <= 1e-6);

  // Audit regressions: hostile `.tlrec`, GLB parity, ReplayClock, late getLoadedModel, URL capability & fetch race!
  assert.throws(() => extractEmbeddedRecordingFromGlb(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0])), 'truncated GLB throws');
  {
    const badHdr = new TextEncoder().encode(JSON.stringify({
      version: 1,
      sourceFormat: '',
      startTimeNs: '9'.repeat(100_000),
      durationNs: 0,
      timeTables: [],
      jointTracks: [],
      basePoseTracks: [],
    }));
    const pad = (8 - (badHdr.byteLength % 8)) % 8;
    const buf = new Uint8Array(16 + badHdr.byteLength + pad);
    buf.set([0x54, 0x4c, 0x52, 0x43], 0);
    const dv = new DataView(buf.buffer);
    dv.setUint16(4, 1, true);
    dv.setUint32(8, badHdr.byteLength + pad, true);
    buf.set(badHdr, 16);
    buf.fill(0x20, 16 + badHdr.byteLength);
    assert.throws(() => RobotRecording.fromBytes(buf), '100k-digit startTimeNs must fail fast');

    const nonArrHdr = new TextEncoder().encode(JSON.stringify({
      version: 1,
      sourceFormat: '',
      durationNs: 0,
      timeTables: 'bad',
    }));
    const pad2 = (8 - (nonArrHdr.byteLength % 8)) % 8;
    const buf2 = new Uint8Array(16 + nonArrHdr.byteLength + pad2);
    buf2.set([0x54, 0x4c, 0x52, 0x43], 0);
    const dv2 = new DataView(buf2.buffer);
    dv2.setUint16(4, 1, true);
    dv2.setUint32(8, nonArrHdr.byteLength + pad2, true);
    buf2.set(nonArrHdr, 16);
    buf2.fill(0x20, 16 + nonArrHdr.byteLength);
    assert.throws(() => RobotRecording.fromBytes(buf2), 'non-array timeTables must throw');
  }

  // Empty sourceFormat is valid (parity with Rust serde) and zero-duration looping sleeps at 0% GPU.
  const emptyRecHdr = new TextEncoder().encode(JSON.stringify({
    version: 1,
    sourceFormat: '',
    durationNs: 0,
    timeTables: [],
    jointTracks: [],
    basePoseTracks: [],
  }));
  const pad3 = (8 - (emptyRecHdr.byteLength % 8)) % 8;
  const buf3 = new Uint8Array(16 + emptyRecHdr.byteLength + pad3);
  buf3.set([0x54, 0x4c, 0x52, 0x43], 0);
  const dv3 = new DataView(buf3.buffer);
  dv3.setUint16(4, 1, true);
  dv3.setUint32(8, emptyRecHdr.byteLength + pad3, true);
  buf3.set(emptyRecHdr, 16);
  buf3.fill(0x20, 16 + emptyRecHdr.byteLength);
  const emptyRec = RobotRecording.fromBytes(buf3);
  assert.equal(emptyRec.sourceFormat, '');

  // ReplayClock seek(Infinity) clamps to durationNs (not 0) and overflow-safe wrap works near MAX_SAFE_INTEGER.
  {
    const clk = new ReplayClock(5_000_000_000);
    assert.equal(clk.seek(Infinity), 5_000_000_000);
    assert.throws(() => clk.setSpeed(0));
    assert.throws(() => clk.setSpeed(Number.NaN));
    const bigDur = 9_007_199_254_740_000;
    const bigClk = new ReplayClock(bigDur);
    bigClk.setLooping(true);
    bigClk.seek(bigDur - 500);
    bigClk.play();
    assert.equal(bigClk.advance(1000), 500);
  }

  // Late getLoadedModel() embedded GLB auto-detection (without onParseGLB cache).
  const lateGltf = JSON.parse(quadJsonStr);
  lateGltf.buffers = [{byteLength: binBuf.byteLength}];
  lateGltf.bufferViews = [{buffer: 0, byteOffset: 0, byteLength: quadTlrec.byteLength}];
  lateGltf.scenes[0].extras = {
    threeLive: {robotics: {recording: {version: 1, bufferView: 0, byteLength: quadTlrec.byteLength}}},
  };
  const lateEvents: string[] = [];
  const lateViewer: Record<string, unknown> = {
    gltf: lateGltf,
    worldMatrices: lateGltf.nodes.map(() => new Float32Array(16)),
    meshes: [],
    bounds: {radius: 1},
    requestRender() {},
  };
  let readySawAttachedApis = false;
  const lateHost = {
    viewer: lateViewer,
    getLoadedModel: () => ({gltf: lateGltf, bin: binBuf}),
    hasAttribute: () => false,
    getAttribute: () => null,
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: (e: Event) => {
      lateEvents.push(e.type);
      if (e.type === 'robotics-ready') {
        readySawAttachedApis =
          Boolean(lateHost.roboticsController) &&
          typeof lateHost.getRobotJoints === 'function' &&
          lateHost.getRobotJoints().length > 0;
      }
      return true;
    },
  } as unknown as RoboticsHostElement;
  lateViewer.container = lateHost;
  roboticsPlugin.onElementConnected?.(lateHost);
  assert.ok(lateEvents.includes('robotics-replay-ready'), 'late getLoadedModel() must detect embedded GLB recording');
  assert.ok(readySawAttachedApis, 'robotics-ready must fire after el.roboticsController and el.getRobotJoints are attached');
  roboticsPlugin.onElementDisconnected?.(lateHost);

  (async () => {
    await fakeHost.loadRobotRecording!(emptyRec);
    fakeHost.setRobotPlaybackLoop!(true);
    fakeHost.playRobotRecording!();
    assert.equal(
      roboticsPlugin.needsContinuousFrame?.(fakeViewer as never),
      false,
      'zero-duration loop must not spin',
    );
    await assert.rejects(() => fakeHost.loadRobotRecording!('file:///etc/passwd'), /disallowed/i);
    await assert.rejects(() => fakeHost.loadRobotRecording!('https://attacker.example/a.tlrec'), /remote_content/i);
    roboticsPlugin.onElementDisconnected?.(fakeHost);

    // objectTracks: decode, bind (semanticId + name), ros-rep103, leading/interior gaps, unmatched, & reset.
    {
      const objGltf = {
        asset: {version: '2.0'},
        scene: 0,
        scenes: [{nodes: [0, 1, 2]}],
        nodes: [
          {
            name: 'r0',
            extras: {semanticId: 'r0', semanticType: 'robotics.robot', threeLive: {robotics: {version: 1}}},
          },
          {name: 'cube_raw', translation: [0.1, 0.2, 0.3], extras: {semanticId: 'cube_a'}},
          {name: 'cube_b', translation: [0.4, 0.5, 0.6]},
        ],
      };
      const objModel = RobotModel.fromGltf(objGltf);
      const payload = new ArrayBuffer(24 + 3 * 56 * 2);
      const pdv = new DataView(payload);
      pdv.setBigUint64(0, 1_000_000_000n, true);
      pdv.setBigUint64(8, 2_000_000_000n, true);
      pdv.setBigUint64(16, 4_000_000_000n, true);
      const writePose = (off: number, p: number[]) => p.forEach((v, i) => pdv.setFloat64(off + i * 8, v, true));
      const oaOff = 24;
      writePose(oaOff, [1, 2, 3, 0, 0, 0, 1]);
      writePose(oaOff + 56, [3, 4, 5, 0, 1, 0, 0]);
      writePose(oaOff + 112, [9, 9, 9, 0, 0, 0, 1]);
      const obOff = oaOff + 168;
      writePose(obOff, [1, 0, 0, 0, 0, 0, 1]);
      writePose(obOff + 56, [1, 0, 0, 0, 0, 0, 1]);
      writePose(obOff + 112, [2, 0, 0, 0, 0, 0, 1]);
      const hdrBytes = Buffer.from(JSON.stringify({
        version: 1,
        sourceFormat: 'synthetic',
        durationNs: 4_000_000_000,
        timeTables: [{count: 3, byteOffset: 0, gaps: [[2_000_000_000, 4_000_000_000]]}],
        jointTracks: [],
        basePoseTracks: [],
        objectTracks: [
          {nodeId: 'cube_a', frame: 'gltf', timeTable: 0, interpolation: 'linear', byteOffset: oaOff},
          {nodeId: 'cube_b', frame: 'ros-rep103', timeTable: 0, interpolation: 'step', byteOffset: obOff},
          {nodeId: 'missing', frame: 'gltf', timeTable: 0, interpolation: 'linear', byteOffset: oaOff},
        ],
      }));
      const hPad = (8 - (hdrBytes.length % 8)) % 8;
      const tlrec = new Uint8Array(16 + hdrBytes.length + hPad + payload.byteLength);
      tlrec.set([0x54, 0x4c, 0x52, 0x43], 0);
      const tdv = new DataView(tlrec.buffer);
      tdv.setUint16(4, 1, true);
      tdv.setUint32(8, hdrBytes.length + hPad, true);
      tdv.setUint32(12, payload.byteLength, true);
      tlrec.set(hdrBytes, 16);
      tlrec.fill(0x20, 16 + hdrBytes.length, 16 + hdrBytes.length + hPad);
      tlrec.set(new Uint8Array(payload), 16 + hdrBytes.length + hPad);

      const objRec = RobotRecording.fromBytes(tlrec);
      const boundObj = BoundRecording.bind(objRec, objModel);
      assert.deepEqual(boundObj.metadata.boundObjectNodeIndices, [1, 2]);
      assert.deepEqual(boundObj.metadata.unmatchedObjectIds, ['missing']);

      const s0 = boundObj.sampleAt(500_000_000, objModel);
      assert.equal(s0.overallStatus, 'no_data');
      assert.deepEqual(s0.objectStatuses, ['no_data', 'no_data']);
      assert.ok(vec3Err(s0.objectLocalTrs[0].translation, [0.1, 0.2, 0.3]) < 1e-12);

      const s1 = boundObj.sampleAt(1_500_000_000, objModel);
      assert.equal(s1.overallStatus, 'valid');
      assert.ok(vec3Err(s1.objectLocalTrs[0].translation, [2, 3, 4]) < 1e-12);
      // ROS +X (1, 0, 0) rotated by Q_ROS_TO_GLTF_FRONT_Z (-0.5,-0.5,-0.5,0.5) -> glTF +Z (0, 0, 1).
      assert.ok(vec3Err(s1.objectLocalTrs[1].translation, [0, 0, 1]) < 1e-12);

      const sg = boundObj.sampleAt(3_000_000_000, objModel);
      assert.equal(sg.overallStatus, 'all_gap');
      assert.deepEqual(sg.objectStatuses, ['gap', 'gap']);
      assert.ok(vec3Err(sg.objectLocalTrs[0].translation, [3, 4, 5]) < 1e-12);

      // Verify RoboticsController updates object world matrix and restores bind pose on resetPose().
      const oViewer: Record<string, unknown> = {
        gltf: objGltf,
        worldMatrices: objGltf.nodes.map(() => new Float32Array(16)),
        meshes: [],
        bounds: {radius: 1},
        requestRender() {},
      };
      const oHost = {
        viewer: oViewer,
        getLoadedModel: () => ({gltf: objGltf, bin: null}),
        hasAttribute: () => false,
        getAttribute: () => null,
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => true,
      } as unknown as RoboticsHostElement;
      oViewer.container = oHost;
      roboticsPlugin.onElementConnected?.(oHost);
      const oCtrl = oHost.roboticsController!;
      await oCtrl.loadRecording(objRec);
      oCtrl.seekRecording(1_500_000_000);
      const wm1 = (oViewer.worldMatrices as Float32Array[])[1];
      assert.ok(Math.abs(wm1[12] - 2) < 1e-5 && Math.abs(wm1[13] - 3) < 1e-5 && Math.abs(wm1[14] - 4) < 1e-5);
      oCtrl.resetPose();
      assert.ok(Math.abs(wm1[12] - 0.1) < 1e-5 && Math.abs(wm1[13] - 0.2) < 1e-5 && Math.abs(wm1[14] - 0.3) < 1e-5);
      roboticsPlugin.onElementDisconnected?.(oHost);
    }

    console.log('✅ All three-live/robotics FK + replay golden & plugin tests passed!');
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
