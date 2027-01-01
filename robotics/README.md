<!--
Copyright 2026 Google LLC

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
-->

# Three-Live Robotics Package (Optional)

Optional robotics foundations for `three-live` (Display, Articulation, AR, and Deterministic Recording Replay). Base `three-live` never depends on this package, and this package does not depend on `simulation/` or Rapier.

## Layout

- `robotics/core/` (`three-live-robotics-core`): shared Rust library for Android (JNI), iOS/macOS (C ABI), CLI, and WASM. Parses and validates `extras.threeLive.robotics` v1 metadata in GLB/glTF, evaluates `f64` forward kinematics (`solve`, `solve_with_bases`), and decodes/samples `.tlrec` v1 standalone & GLB-embedded recordings with stateless `O(log N)` seek-vs-play equivalence and explicit gap status.
- `robotics/android/` (`:robotics:android`): optional Android Gradle module wrapping `libthree_live_robotics.so` (`ThreeLiveRoboticsNative`, `ThreeLiveRoboticsController`, `ThreeLiveRoboticsReplayController`, and optional Jetpack Compose `RobotJointControls` + `RobotReplayControls`).
- `robotics/ios/` (`ThreeLiveRobotics`): optional SwiftPM package for iOS, visionOS, and macOS wrapping `ThreeLiveRobotics.xcframework` (`ThreeLiveRoboticsModel`, `ThreeLiveRoboticsController`, `ThreeLiveRoboticsReplayController`, and optional SwiftUI `RobotJointControlsView` + `RobotReplayControlsView`).
- `three-live/robotics` (`three-live/src/robotics.ts`): optional Web `<three-live>` plugin (`<= 22 KB gz`, 0 B in core bundles) with matching pure-TS `f64` FK, `.tlrec` v1 + embedded-GLB replay sampler, collapsible joint-slider overlay (`robotics-ui`), gap-hatched playback transport (`robotics-replay-ui`), and named-frame axis triads (`robotics-frames`).
- `robotics/cli/` (`three-live-robotics`): optional standalone native Rust CLI (zero Node.js dependency) that:
  - converts URDF (+ STL, OBJ/MTL, COLLADA `.dae`, GLB) into self-contained `threeLive.robotics` v1 GLB 2.0 files (`urdf convert`),
  - streams ROS 2 CDR (`JointState`, `/tf`, `/tf_static`) and Gemini Robotics SDK `safari_sdk` Protobuf (single-file and sharded episode directories) MCAP logs into `.tlrec` v1 sidecars or `--embed-into` GLBs (`mcap convert`), and
  - inspects robot GLBs, `.tlrec` recordings, `.mcap` files, and sharded episode directories (`inspect`).
- `robotics/mjcf/`: optional MuJoCo MJCF-to-GLB converter (`mjcf_to_glb.py`, using the official `mujoco` Python package) and MuJoCo `mj_forward()` golden generator (`generate_fk_goldens.py`).
- `robotics/scripts/`: helper scripts such as `fetch_reference_robots.sh` (pinned SO-101, Franka Panda, and Unitree Go2 conformance fixtures).
- `robotics/testdata/`: synthetic and MuJoCo Menagerie kinematic fixtures (`synthetic/`, `mujoco/`), `.tlrec` v1 recording fixtures (`recordings/`), and shared cross-platform golden expectations (`fk_goldens.json`, `replay_goldens.json`).
- `robotics/examples/`: standalone Jetpack Compose (`android/So101RoboticsScreen.kt`, `android/So101ReplayScreen.kt`) and SwiftUI + RealityKit (`ios/So101RoboticsView.swift`, `ios/So101ReplayView.swift`) sample integrations.
- `robotics/build.sh`: builds native libraries for `host`, `android`, and `ios`.

See [`docs/robotics.md`](../docs/robotics.md) for the end-to-end developer quickstart, MCAP conversion guide, AR support matrix, CLI `--joints`/`--recording` rendering, and schema reference, and [`examples/robotics/so101.html`](../examples/robotics/so101.html) / [`examples/robotics/so101-replay.html`](../examples/robotics/so101-replay.html) for the interactive web/AR demos.

## Metadata contract (`extras.threeLive.robotics` v1 & `.tlrec` v1)

Robot semantics live in standard GLB 2.0 node hierarchy and `node.extras`:

- **Robot root** (`semanticType: "robotics.robot"`): carries the ROS Z-up → glTF Y-up rigid rotation written by converters/authors (standard convention `[-0.5, -0.5, -0.5, 0.5]`, mapping ROS `+X` forward to glTF `+Z`, `+Y` left to `+X`, `+Z` up to `+Y`; omitting `rotation` uses glTF identity `[0, 0, 0, 1]`). Internal links, joint origins, axes, and frames remain in native ROS Z-up coordinates.
- **Link** (`semanticType: "robotics.link"`): child of its parent link in `nodes[].children`; its node TRS is the zero-pose joint origin. `extras.threeLive.robotics.joint` declares `{ id, kind, axis, lower, upper, default, mimic }` (`fixed`, `revolute`, `continuous`, `prismatic`).
- **Named frame** (`semanticType: "robotics.frame"` or `extras.frames` on a link): fixed coordinate frames such as `tool0` or `flange`.
- **Embedded recording** (`scenes[active].extras.threeLive.robotics.recording`): `{ "version": 1, "bufferView": <idx>, "byteLength": <n> }` pointing into an 8-byte-aligned `.tlrec` v1 (`"TLRC"`) blob inside GLB `buffers[0]`.

## Testing

```bash
cargo test --locked -p three-live-robotics-core
cargo test --locked -p three-live-robotics-core --features jni
cargo test --locked -p three-live-robotics-cli
cargo test --locked -p three-live-compiler --bin three-live-cli cli_joints
scripts/check_robotics_layers.sh
```
