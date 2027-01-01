#!/usr/bin/env python3
# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Real-world Gemini Robotics SDK (`safari_sdk`) Protobuf MCAP interop tests.

Uses the official `mcap`, `mcap-protobuf-support`, and `protobuf` Python packages to
construct genuine protobuf-encoded MCAP recordings (both sharded episode directories
with hyphenated `-shard<N>.mcap` naming and standalone files) with authentic
`FileDescriptorSet` schemas matching `google-deepmind/gemini-robotics-sdk`:
  - `safari_sdk.protos.logging.Session` (+ `safari_sdk.protos.LabelMessage` + `google.protobuf.Value`)
  - `tensorflow.Example` (`Features` / `Feature` with 128 KB dummy RGB `bytes_list` camera frames)
  - `safari_sdk.protos.Joints` & `safari_sdk.protos.JointsTrajectory`
  - `safari_sdk.protos.logging.RobotBase` (`safari_sdk.protos.Pose`)
  - `safari_sdk.protos.Transform`

Verifies batched `EpisodicLogger` `publish_time` vs flush `log_time`, zero-alloc camera skipping,
`/action` step interpolation alongside `/session`, sharded `-shard<N>` stitching, `--embed-into`,
and `inspect`.
"""

from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import tempfile
import unittest

from google.protobuf import descriptor_pb2, descriptor_pool, message_factory, struct_pb2
from mcap.writer import CompressionType
from mcap_protobuf.writer import Writer as ProtobufWriter

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
SO101_GLB = os.path.join(REPO_ROOT, "examples/robotics/assets/so101.glb")


def find_cli_bin() -> str:
    env_bin = os.environ.get("THREE_LIVE_ROBOTICS_BIN")
    if env_bin:
        return env_bin
    exe = "three-live-robotics.exe" if sys.platform == "win32" else "three-live-robotics"
    found = [
        os.path.join(REPO_ROOT, "target", profile, exe)
        for profile in ("ci-release", "release", "debug")
        if os.path.exists(os.path.join(REPO_ROOT, "target", profile, exe))
    ]
    if found:
        return max(found, key=os.path.getmtime)
    raise RuntimeError(
        "three-live-robotics binary not found; build with `cargo build --locked -p three-live-robotics-cli`"
    )


def build_safari_message_classes():
    """Dynamically builds real protobuf Message classes matching `safari_sdk` & `tensorflow.Example`."""
    pool = descriptor_pool.Default()
    FDP = descriptor_pb2.FieldDescriptorProto

    # 1. tensorflow.Example
    tf_file = descriptor_pb2.FileDescriptorProto()
    tf_file.name = "three_live_test/tensorflow_example.proto"
    tf_file.package = "tensorflow"
    tf_file.syntax = "proto3"

    bl = tf_file.message_type.add(name="BytesList")
    bl.field.add(name="value", number=1, label=FDP.LABEL_REPEATED, type=FDP.TYPE_BYTES)

    fl = tf_file.message_type.add(name="FloatList")
    f = fl.field.add(name="value", number=1, label=FDP.LABEL_REPEATED, type=FDP.TYPE_FLOAT)
    f.options.packed = True

    il = tf_file.message_type.add(name="Int64List")
    f = il.field.add(name="value", number=1, label=FDP.LABEL_REPEATED, type=FDP.TYPE_INT64)
    f.options.packed = True

    feat = tf_file.message_type.add(name="Feature")
    feat.field.add(
        name="bytes_list", number=1, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_MESSAGE, type_name=".tensorflow.BytesList"
    )
    feat.field.add(
        name="float_list", number=2, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_MESSAGE, type_name=".tensorflow.FloatList"
    )
    feat.field.add(
        name="int64_list", number=3, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_MESSAGE, type_name=".tensorflow.Int64List"
    )

    feats = tf_file.message_type.add(name="Features")
    entry = feats.nested_type.add(name="FeatureEntry")
    entry.options.map_entry = True
    entry.field.add(name="key", number=1, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_STRING)
    entry.field.add(
        name="value", number=2, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_MESSAGE, type_name=".tensorflow.Feature"
    )
    feats.field.add(
        name="feature",
        number=1,
        label=FDP.LABEL_REPEATED,
        type=FDP.TYPE_MESSAGE,
        type_name=".tensorflow.Features.FeatureEntry",
    )

    ex = tf_file.message_type.add(name="Example")
    ex.field.add(
        name="features", number=1, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_MESSAGE, type_name=".tensorflow.Features"
    )
    pool.Add(tf_file)

    # 2. safari_sdk.protos (LabelMessage, Pose, Joints, JointsTrajectory, Transform)
    _ = struct_pb2.Value()
    core_file = descriptor_pb2.FileDescriptorProto()
    core_file.name = "three_live_test/safari_protos.proto"
    core_file.package = "safari_sdk.protos"
    core_file.syntax = "proto3"
    core_file.dependency.append("google/protobuf/struct.proto")

    lbl = core_file.message_type.add(name="LabelMessage")
    lbl.field.add(name="key", number=1, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_STRING)
    lbl.field.add(
        name="label_value",
        number=2,
        label=FDP.LABEL_OPTIONAL,
        type=FDP.TYPE_MESSAGE,
        type_name=".google.protobuf.Value",
    )

    pose = core_file.message_type.add(name="Pose")
    p1 = pose.field.add(name="position_meters_xyz", number=1, label=FDP.LABEL_REPEATED, type=FDP.TYPE_DOUBLE)
    p1.options.packed = True
    p2 = pose.field.add(name="orientation_xyzw", number=2, label=FDP.LABEL_REPEATED, type=FDP.TYPE_DOUBLE)
    p2.options.packed = True
    pose.field.add(name="source_frame_id", number=3, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_STRING)

    j = core_file.message_type.add(name="Joints")
    jp = j.field.add(name="positions", number=1, label=FDP.LABEL_REPEATED, type=FDP.TYPE_DOUBLE)
    jp.options.packed = True
    j.field.add(name="names", number=12, label=FDP.LABEL_REPEATED, type=FDP.TYPE_STRING)

    jt = core_file.message_type.add(name="JointsTrajectory")
    jt.field.add(
        name="points", number=1, label=FDP.LABEL_REPEATED, type=FDP.TYPE_MESSAGE, type_name=".safari_sdk.protos.Joints"
    )
    jtd = jt.field.add(name="time_from_previous_nsec", number=2, label=FDP.LABEL_REPEATED, type=FDP.TYPE_INT64)
    jtd.options.packed = True
    jt.field.add(name="start_time_nsec", number=4, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_INT64)
    jt.field.add(name="joint_names", number=5, label=FDP.LABEL_REPEATED, type=FDP.TYPE_STRING)

    tf = core_file.message_type.add(name="Transform")
    t1 = tf.field.add(name="translation_meters_xyz", number=1, label=FDP.LABEL_REPEATED, type=FDP.TYPE_DOUBLE)
    t1.options.packed = True
    t2 = tf.field.add(name="rotation_xyzw", number=2, label=FDP.LABEL_REPEATED, type=FDP.TYPE_DOUBLE)
    t2.options.packed = True
    tf.field.add(name="source_frame_id", number=3, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_STRING)
    tf.field.add(name="destination_frame_id", number=4, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_STRING)

    pool.Add(core_file)

    # 3. safari_sdk.protos.logging (Session, RobotBase)
    log_file = descriptor_pb2.FileDescriptorProto()
    log_file.name = "three_live_test/safari_logging.proto"
    log_file.package = "safari_sdk.protos.logging"
    log_file.syntax = "proto3"
    log_file.dependency.append("three_live_test/safari_protos.proto")

    sess = log_file.message_type.add(name="Session")
    sess.field.add(
        name="labels",
        number=4,
        label=FDP.LABEL_REPEATED,
        type=FDP.TYPE_MESSAGE,
        type_name=".safari_sdk.protos.LabelMessage",
    )
    sess.field.add(name="task_id", number=5, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_STRING)

    rb = log_file.message_type.add(name="RobotBase")
    rb.field.add(
        name="pose",
        number=1,
        label=FDP.LABEL_OPTIONAL,
        type=FDP.TYPE_MESSAGE,
        type_name=".safari_sdk.protos.Pose",
    )
    rb.field.add(name="frame_name", number=4, label=FDP.LABEL_OPTIONAL, type=FDP.TYPE_STRING)

    pool.Add(log_file)

    return {
        "Example": message_factory.GetMessageClass(pool.FindMessageTypeByName("tensorflow.Example")),
        "Session": message_factory.GetMessageClass(pool.FindMessageTypeByName("safari_sdk.protos.logging.Session")),
        "RobotBase": message_factory.GetMessageClass(pool.FindMessageTypeByName("safari_sdk.protos.logging.RobotBase")),
        "Joints": message_factory.GetMessageClass(pool.FindMessageTypeByName("safari_sdk.protos.Joints")),
        "JointsTrajectory": message_factory.GetMessageClass(
            pool.FindMessageTypeByName("safari_sdk.protos.JointsTrajectory")
        ),
        "Transform": message_factory.GetMessageClass(pool.FindMessageTypeByName("safari_sdk.protos.Transform")),
    }


CLASSES = build_safari_message_classes()


class McapSafariInteropTest(unittest.TestCase):
    def test_sharded_hyphen_safari_protobuf_zstd_publish_time_action_and_embed(self) -> None:
        cli = find_cli_bin()
        Example = CLASSES["Example"]
        Session = CLASSES["Session"]
        RobotBase = CLASSES["RobotBase"]

        t0_ns = 1_735_718_400_000_000_000
        # Simulate EpisodicLogger flushing all buffered messages together in a tight log_time burst
        # while publish_time carries the real robot step timestamps!
        flush_log_ns = t0_ns + 5_000_000_000
        dummy_rgb = bytes([0xD8, 0xFF]) * (64 * 1024)  # 128 KB fake JPEG per camera frame

        with tempfile.TemporaryDirectory() as tmp:
            ep_dir = os.path.join(tmp, "safari_episodes")
            os.makedirs(ep_dir)

            # Use hyphenated `-shard<N>.mcap` naming (matching upstream Python safari_sdk FileHandler)!
            with open(os.path.join(ep_dir, "episode-demo42-shard0.mcap"), "wb") as f:
                with ProtobufWriter(f, chunk_size=128 * 1024, compression=CompressionType.ZSTD) as pw:
                    sess = Session(task_id="aloha_fold_shirt")
                    lbl = sess.labels.add(key="proprioceptive_observation_keys")
                    lbl.label_value.list_value.values.add().string_value = "joints_pos"
                    pw.write_message("/session", sess, log_time=flush_log_ns, publish_time=t0_ns)

                    for i, ms in enumerate([0, 100, 200, 300, 400]):
                        step_ts = t0_ns + ms * 1_000_000
                        ex = Example()
                        ex.features.feature["observation/images/overhead"].bytes_list.value.append(dummy_rgb)
                        ex.features.feature["observation/task_instruction"].bytes_list.value.append(
                            b"fold the t-shirt neatly"
                        )
                        ex.features.feature["observation/joints_pos"].float_list.value.extend(
                            [0.4 * math.sin(ms / 1000.0), -0.2, 0.5, 0.1, 0.0, 0.6]
                        )
                        pw.write_message("/timestep", ex, log_time=flush_log_ns + i * 1_000, publish_time=step_ts)

                        act = Example()
                        act.features.feature["action"].float_list.value.extend([0.1 * i, 0.0, 0.0, 0.0, 0.0, 0.5])
                        pw.write_message("/action", act, log_time=flush_log_ns + i * 1_000, publish_time=step_ts)

                        rb = RobotBase(frame_name="base")
                        rb.pose.source_frame_id = "world"
                        rb.pose.position_meters_xyz.extend([10.0 + ms * 0.001, 0.0, 0.0])
                        rb.pose.orientation_xyzw.extend([0.0, 0.0, 0.0, 1.0])
                        pw.write_message("/robot_base", rb, log_time=flush_log_ns + i * 1_000, publish_time=step_ts)

            # Shard 1: explicit 1.2s gap (400ms -> 1600ms), then 1600..2000ms
            with open(os.path.join(ep_dir, "episode-demo42-shard1.mcap"), "wb") as f:
                with ProtobufWriter(f, chunk_size=128 * 1024, compression=CompressionType.ZSTD) as pw:
                    for i, ms in enumerate([1600, 1700, 1800, 1900, 2000]):
                        step_ts = t0_ns + ms * 1_000_000
                        ex = Example()
                        ex.features.feature["observation/images/overhead"].bytes_list.value.append(dummy_rgb)
                        ex.features.feature["observation/joints_pos"].float_list.value.extend(
                            [0.4 * math.sin(ms / 1000.0), -0.1, 0.3, 0.2, 0.0, 0.9]
                        )
                        pw.write_message("/timestep", ex, log_time=flush_log_ns + 50_000 + i * 1_000, publish_time=step_ts)

                        rb = RobotBase(frame_name="base")
                        rb.pose.source_frame_id = "world"
                        rb.pose.position_meters_xyz.extend([10.0 + ms * 0.001, 0.0, 0.0])
                        rb.pose.orientation_xyzw.extend([0.0, 0.0, 0.0, 1.0])
                        pw.write_message("/robot_base", rb, log_time=flush_log_ns + 50_000 + i * 1_000, publish_time=step_ts)

            # 1. Inspect sharded hyphenated directory -> 1 stitched episode with 2 shards!
            dir_insp = json.loads(subprocess.check_output([cli, "inspect", ep_dir], text=True))
            self.assertEqual(dir_insp["format"], "mcap-directory")
            self.assertEqual(len(dir_insp["episodes"]), 1)
            self.assertEqual(dir_insp["episodes"][0]["episodeId"], "episode-demo42")
            self.assertEqual(dir_insp["episodes"][0]["shardCount"], 2)

            # 2. Convert sharded directory -> .tlrec + --embed-into SO-101 GLB + --zero-origin
            tlrec_path = os.path.join(tmp, "safari.tlrec")
            emb_path = os.path.join(tmp, "so101_safari.glb")
            out = subprocess.check_output(
                [
                    cli,
                    "mcap",
                    "convert",
                    ep_dir,
                    "--robot",
                    SO101_GLB,
                    "--zero-origin",
                    "-o",
                    tlrec_path,
                    "--embed-into",
                    emb_path,
                ],
                text=True,
            )
            self.assertIn("[safari-mcap]", out)
            self.assertIn("Shards read: 2", out)
            self.assertIn("Skipped binary/camera features: 10", out)
            self.assertIn("Matched robot joints: 6", out)

            # 3. Inspect .tlrec & verify publish_time gave full 2.0s duration + 1.2s gap!
            rec_info = json.loads(subprocess.check_output([cli, "inspect", tlrec_path], text=True))
            self.assertEqual(rec_info["sourceFormat"], "safari-mcap")
            self.assertEqual(rec_info["durationNs"], 2_000_000_000)
            self.assertEqual(len(rec_info["jointTracks"]), 6)
            self.assertEqual(len(rec_info["basePoseTracks"]), 1)
            self.assertEqual(rec_info["metadata"]["taskId"], "aloha_fold_shirt")
            self.assertEqual(rec_info["metadata"]["taskInstruction"], "fold the t-shirt neatly")
            self.assertEqual(rec_info["metadata"]["fixedFrame"], "world")
            self.assertEqual(rec_info["metadata"]["originOffsetRos"], [10.0, 0.0, 0.0])
            self.assertEqual(
                rec_info["timelineGaps"],
                [{"startNs": 400_000_000, "endNs": 1_600_000_000, "kind": "all"}],
            )

            emb_info = json.loads(subprocess.check_output([cli, "inspect", emb_path], text=True))
            self.assertEqual(emb_info["embeddedRecording"]["sourceFormat"], "safari-mcap")
            self.assertEqual(emb_info["embeddedRecording"]["matchedJointCount"], 6)

            # 4. Also verify `--joint-topic /action` works even when `/session` sets proprio_keys!
            act_tlrec = os.path.join(tmp, "safari_action.tlrec")
            subprocess.check_call(
                [cli, "mcap", "convert", ep_dir, "--robot", SO101_GLB, "--joint-topic", "/action", "-o", act_tlrec]
            )
            act_info = json.loads(subprocess.check_output([cli, "inspect", act_tlrec], text=True))
            self.assertEqual(len(act_info["jointTracks"]), 6)

    def test_safari_joints_trajectory_and_transform_protobuf_interop(self) -> None:
        cli = find_cli_bin()
        Joints = CLASSES["Joints"]
        JointsTrajectory = CLASSES["JointsTrajectory"]
        Transform = CLASSES["Transform"]

        t0_ns = 2_000_000_000
        with tempfile.TemporaryDirectory() as tmp:
            mcap_path = os.path.join(tmp, "safari_traj.mcap")
            tlrec_path = os.path.join(tmp, "safari_traj.tlrec")
            with open(mcap_path, "wb") as f:
                with ProtobufWriter(f, compression=CompressionType.LZ4) as pw:
                    traj = JointsTrajectory(
                        joint_names=["j0", "j1"],
                        start_time_nsec=t0_ns,
                        time_from_previous_nsec=[0, 100_000_000],
                        points=[Joints(positions=[0.1, -0.2]), Joints(positions=[0.4, 0.5])],
                    )
                    pw.write_message("/traj", traj, log_time=t0_ns, publish_time=t0_ns)

                    for i, x in enumerate([1.0, 2.5]):
                        tf = Transform(
                            source_frame_id="base",
                            destination_frame_id="map",
                            translation_meters_xyz=[x, 0.0, 0.0],
                            rotation_xyzw=[0.0, 0.0, 0.0, 1.0],
                        )
                        ts = t0_ns + i * 100_000_000
                        pw.write_message("/transforms", tf, log_time=ts, publish_time=ts)

            subprocess.check_call(
                [cli, "mcap", "convert", mcap_path, "--fixed-frame", "map", "--base-frame", "base", "-o", tlrec_path]
            )
            info = json.loads(subprocess.check_output([cli, "inspect", tlrec_path], text=True))
            self.assertEqual(info["sourceFormat"], "safari-mcap")
            self.assertEqual(len(info["jointTracks"]), 2)
            self.assertEqual(len(info["basePoseTracks"]), 1)
            self.assertEqual(info["durationNs"], 100_000_000)


if __name__ == "__main__":
    unittest.main(verbosity=2)
