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

"""Real-world MCAP interoperability tests using official Apache-2.0 `mcap`, `zstandard`, and `lz4`.

Generates genuine ROS 2 CDR MCAP recordings (uncompressed, LZ4, and ZSTD chunks) containing
`sensor_msgs/msg/JointState`, `tf2_msgs/msg/TFMessage` (`/tf` + `/tf_static`), and large dummy
`/camera/image_raw` chunks, then runs the compiled `three-live-robotics` Rust CLI and verifies
output `.tlrec`, `--embed-into` GLB, chunk skipping, and `inspect` JSON.
"""

from __future__ import annotations

import json
import math
import os
import struct
import subprocess
import sys
import tempfile
import unittest

from mcap.writer import CompressionType, Writer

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


class CdrBuilder:
    """ROS 2 CDR_LE serializer with payload-relative alignment."""

    def __init__(self) -> None:
        self.buf = bytearray()

    def _align(self, n: int) -> None:
        rem = len(self.buf) % n
        if rem:
            self.buf.extend(b"\x00" * (n - rem))

    def u32(self, v: int) -> None:
        self._align(4)
        self.buf.extend(struct.pack("<I", v))

    def i32(self, v: int) -> None:
        self._align(4)
        self.buf.extend(struct.pack("<i", v))

    def f64(self, v: float) -> None:
        self._align(8)
        self.buf.extend(struct.pack("<d", v))

    def string(self, s: str) -> None:
        b = s.encode("utf-8")
        self.u32(len(b) + 1)
        self.buf.extend(b)
        self.buf.append(0)

    def header(self, sec: int, nanosec: int, frame_id: str) -> None:
        self.i32(sec)
        self.u32(nanosec)
        self.string(frame_id)

    def finish(self) -> bytes:
        return b"\x00\x01\x00\x00" + bytes(self.buf)


def encode_joint_state(sec: int, nanosec: int, names: list[str], positions: list[float]) -> bytes:
    w = CdrBuilder()
    w.header(sec, nanosec, "base")
    w.u32(len(names))
    for n in names:
        w.string(n)
    w.u32(len(positions))
    for p in positions:
        w.f64(p)
    w.u32(0)  # velocity
    w.u32(0)  # effort
    return w.finish()


def encode_tf_message(
    transforms: list[tuple[int, int, str, str, tuple[float, float, float], tuple[float, float, float, float]]]
) -> bytes:
    w = CdrBuilder()
    w.u32(len(transforms))
    for sec, ns, parent, child, t, q in transforms:
        w.header(sec, ns, parent)
        w.string(child)
        for v in t:
            w.f64(v)
        for v in q:
            w.f64(v)
    return w.finish()


class McapRos2InteropTest(unittest.TestCase):
    def _write_ros2_mcap(self, path: str, compression: CompressionType) -> None:
        joints = ["shoulder_pan", "shoulder_lift", "elbow_flex", "wrist_flex", "wrist_roll", "gripper"]
        t0_sec = 1_735_718_400

        # Use small chunk_size so camera frames land in separate chunks from JointState / TF!
        with open(path, "wb") as f:
            writer = Writer(f, chunk_size=64 * 1024, compression=compression)
            writer.start(profile="ros2", library="mcap-interop-test")

            s_cam = writer.register_schema(name="sensor_msgs/msg/Image", encoding="ros2msg", data=b"")
            s_js = writer.register_schema(name="sensor_msgs/msg/JointState", encoding="ros2msg", data=b"")
            s_tf = writer.register_schema(name="tf2_msgs/msg/TFMessage", encoding="ros2msg", data=b"")

            c_cam = writer.register_channel(topic="/camera/image_raw", message_encoding="cdr", schema_id=s_cam)
            c_js = writer.register_channel(topic="/joint_states", message_encoding="cdr", schema_id=s_js)
            c_tf_static = writer.register_channel(topic="/tf_static", message_encoding="cdr", schema_id=s_tf)
            c_tf = writer.register_channel(topic="/tf", message_encoding="cdr", schema_id=s_tf)

            # Camera-only chunk(s) at the start (should be skipped by ChunkIndex!)
            for i in range(4):
                ts = t0_sec * 1_000_000_000 + i * 10_000_000
                writer.add_message(c_cam, log_time=ts, data=bytes([i]) * (80 * 1024), publish_time=ts)

            # Static TF: map -> odom (+5m X, identity rot)
            ts0 = t0_sec * 1_000_000_000
            writer.add_message(
                c_tf_static,
                log_time=ts0,
                data=encode_tf_message([(t0_sec, 0, "/map", "/odom", (5.0, 0.0, 0.0), (0.0, 0.0, 0.0, 1.0))]),
                publish_time=ts0,
            )

            # JointState + /tf with an explicit 1.2s interior gap (0.5s -> 1.7s)!
            for ms in [0, 100, 200, 300, 400, 500, 1700, 1800, 1900, 2000]:
                sec = t0_sec + ms // 1000
                ns = (ms % 1000) * 1_000_000
                ts = t0_sec * 1_000_000_000 + ms * 1_000_000
                angle = 0.5 * math.sin(ms / 1000.0)
                writer.add_message(
                    c_js,
                    log_time=ts,
                    data=encode_joint_state(sec, ns, joints, [angle, -0.2, 0.4, 0.1, 0.0, 0.6]),
                    publish_time=ts,
                )
                writer.add_message(
                    c_tf,
                    log_time=ts,
                    data=encode_tf_message([(sec, ns, "odom", "base", (ms * 0.001, 0.0, 0.0), (0.0, 0.0, 0.0, 1.0))]),
                    publish_time=ts,
                )

            writer.finish()

    def test_real_mcap_none_lz4_zstd_interop(self) -> None:
        cli = find_cli_bin()
        with tempfile.TemporaryDirectory() as tmp:
            for name, comp in [
                ("none", CompressionType.NONE),
                ("lz4", CompressionType.LZ4),
                ("zstd", CompressionType.ZSTD),
            ]:
                mcap_path = os.path.join(tmp, f"ros2_{name}.mcap")
                tlrec_path = os.path.join(tmp, f"ros2_{name}.tlrec")
                emb_path = os.path.join(tmp, f"so101_{name}.glb")
                self._write_ros2_mcap(mcap_path, comp)

                # 1. Inspect raw MCAP
                insp = json.loads(subprocess.check_output([cli, "inspect", mcap_path], text=True))
                self.assertEqual(insp["format"], "mcap")
                self.assertTrue(insp["hasSummary"])
                self.assertEqual(len(insp["topics"]), 4)

                # 2. Convert MCAP -> .tlrec + --embed-into GLB with /tf + --zero-origin
                out = subprocess.check_output(
                    [
                        cli,
                        "mcap",
                        "convert",
                        mcap_path,
                        "--robot",
                        SO101_GLB,
                        "--fixed-frame",
                        "map",
                        "--zero-origin",
                        "-o",
                        tlrec_path,
                        "--embed-into",
                        emb_path,
                    ],
                    text=True,
                )
                self.assertIn("Matched robot joints: 6", out, f"[{name}] stdout={out}")
                # Camera-only chunks must have been skipped!
                self.assertNotIn("Chunks skipped: 0", out, f"[{name}] expected skipped camera chunks: {out}")

                # 3. Inspect .tlrec and embedded GLB
                tlrec_info = json.loads(subprocess.check_output([cli, "inspect", tlrec_path], text=True))
                self.assertEqual(tlrec_info["format"], "tlrec")
                self.assertEqual(len(tlrec_info["jointTracks"]), 6)
                self.assertEqual(len(tlrec_info["basePoseTracks"]), 1)
                self.assertEqual(tlrec_info["metadata"]["fixedFrame"], "map")
                self.assertEqual(tlrec_info["metadata"]["originOffsetRos"], [5.0, 0.0, 0.0])
                self.assertEqual(
                    tlrec_info["timelineGaps"],
                    [{"startNs": 500_000_000, "endNs": 1_700_000_000, "kind": "all"}],
                )

                emb_info = json.loads(subprocess.check_output([cli, "inspect", emb_path], text=True))
                self.assertEqual(emb_info["embeddedRecording"]["format"], "tlrec")
                self.assertEqual(emb_info["embeddedRecording"]["matchedJointCount"], 6)

    def test_cdr_8byte_alignment_padding_on_odd_joint_names(self) -> None:
        """Exercises `positions` 8-byte alignment padding when names end on pos % 8 == 4."""
        cli = find_cli_bin()
        with tempfile.TemporaryDirectory() as tmp:
            mcap_path = os.path.join(tmp, "odd_align.mcap")
            tlrec_path = os.path.join(tmp, "odd_align.tlrec")
            with open(mcap_path, "wb") as f:
                writer = Writer(f, compression=CompressionType.ZSTD)
                writer.start(profile="ros2", library="mcap-interop-align")
                s_js = writer.register_schema(name="sensor_msgs/msg/JointState", encoding="ros2msg", data=b"")
                c_js = writer.register_channel(topic="/joint_states", message_encoding="cdr", schema_id=s_js)
                # names = ["j1"] lands positions.len() at offset 36 (36 % 8 == 4 -> 4 bytes pad before f64!).
                writer.add_message(
                    c_js,
                    log_time=1_000_000_000,
                    data=encode_joint_state(1, 0, ["j1"], [1.25]),
                    publish_time=1_000_000_000,
                )
                writer.add_message(
                    c_js,
                    log_time=1_100_000_000,
                    data=encode_joint_state(1, 100_000_000, ["j1"], [-2.5]),
                    publish_time=1_100_000_000,
                )
                writer.finish()
            subprocess.check_call([cli, "mcap", "convert", mcap_path, "-o", tlrec_path])
            info = json.loads(subprocess.check_output([cli, "inspect", tlrec_path], text=True))
            self.assertEqual(info["jointTracks"][0]["id"], "j1")
            self.assertEqual(info["jointTracks"][0]["sampleCount"], 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
