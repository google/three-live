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

# Robotics CLI, MCAP Ingestion & Headless Verification Recipes

## 1. Invoking `three-live-robotics`

- **Zero-install via npx (downloads prebuilt static release binary into `~/.cache/three-live/`):**
  ```bash
  npx -y -p three-live three-live-robotics --help
  ```
- **From a repository checkout (Rust/Cargo):**
  ```bash
  cargo run --locked --release -p three-live-robotics-cli -- --help
  ```
- **Override binary path:** set `THREE_LIVE_ROBOTICS_BIN=/path/to/three-live-robotics`.

---

## 2. URDF & MJCF Conversion

### URDF (`three-live-robotics urdf convert`)

```bash
three-live-robotics urdf convert path/to/robot.urdf -o robot.glb \
  --package-map my_robot_description=./my_robot_description \
  --package-root ./ros_ws/src \
  --front-axis z \
  --include-collision
```

Supported mesh formats: binary & ASCII `.stl`, `.obj` + `.mtl` + textures, COLLADA `.dae` (honors `<asset><up_axis>` and `<unit meter="..."/>`), and `.glb`.

| Flag | Default | Purpose |
| :--- | :--- | :--- |
| `-o, --output <file.glb>` | Required | Output self-contained binary glTF 2.0 |
| `--package-map <pkg>=<dir>` | — | Repeatable `package://` mapping |
| `--package-root <dir>` | — | Repeatable search root (`<dir>/<pkg>` and `package.xml` `<name>`) |
| `--front-axis z\|x` | `z` | `z`: ROS `+X` → glTF `+Z`; `x`: side-profile (`-90°` around X) |
| `--include-collision` | Off | Embed `<collision>` meshes on hidden layer `"collision"` |
| `--physics` | Off | Also emit `extras.xr.joint` + `ANDROID_xr_scenecore` traits |
| `--no-env` | Off | Ignore `ROS_PACKAGE_PATH` / `AMENT_PREFIX_PATH` |
| `--allow-outside-root` | Off | Permit mesh paths outside mapped roots |

### MuJoCo MJCF (`robotics/mjcf/mjcf_to_glb.py`)

```bash
python3 -m pip install 'mujoco>=3.2,<5'
python3 robotics/mjcf/mjcf_to_glb.py path/to/robot.xml -o robot.glb \
  --front-axis z --include-collision
```

Uses the official Apache-2.0 `mujoco` parser so `<include>`, `<default>`, `<replicate>`, `angle="degree"`, `fromto`, and `autolimits` resolve identically to MuJoCo.

---

## 3. MCAP Recording Conversion (`three-live-robotics mcap convert`)

Streams uncompressed, LZ4, and Zstd MCAP files without loading camera/image payloads into RAM.

### ROS 2 CDR (`sensor_msgs/msg/JointState` + `/tf` & `/tf_static`)

```bash
# Inspect channels and schemas first:
three-live-robotics inspect ros2_bag.mcap

# Convert joint states + mobile robot 6-DoF base trajectory:
three-live-robotics mcap convert ros2_bag.mcap \
  --robot robot.glb \
  --joint-topic /joint_states \
  --fixed-frame odom \
  --base-frame base_link \
  --zero-origin \
  --gap-threshold auto \
  --max-hz 60 \
  -o episode.tlrec

# Or bundle robot + recording into one portable `.glb`:
three-live-robotics mcap convert ros2_bag.mcap \
  --robot robot.glb \
  --embed-into robot_with_replay.glb
```

### Gemini Robotics SDK (`safari_sdk` Protobuf & sharded episode directories)

Handles single `.mcap` files and sharded episode directories (`<prefix>_shard<N>.mcap`, `<prefix>_shard_<N>.mcap`, `<prefix>-shard<N>.mcap`, `<prefix>-shard-<N>.mcap`), decoding `/session` (`Session`), `/timestep` / `/action` (`tensorflow.Example` with zero-alloc skip over camera `bytes_list`), `Joints`, `JointsTrajectory`, `RobotBase`, and `Transform`/`Transforms`.

```bash
# 1. Discover episodes, shards, topics, and tensorflow.Example feature keys/lengths:
three-live-robotics inspect ./safari_episodes/

# 2. Convert a specific episode with explicit positional mapping (supports optional `:scale[:offset]`):
three-live-robotics mcap convert ./safari_episodes/ \
  --episode episode_001 \
  --robot so101.glb \
  --proprio-key joints_pos \
  --joint-map 0=shoulder_pan \
  --joint-map 1=shoulder_lift \
  --joint-map 2=elbow_flex \
  --joint-map 3=wrist_flex \
  --joint-map 4=wrist_roll \
  --joint-map 5=gripper:0.017453292519943295:0.0 \
  --task-id pick_cube \
  --task-instruction "Pick cube from left station and place on right station" \
  -o episode_001.tlrec
```

`--joint-map-file <map.json>` accepts either:
- Object keyed by **joint ID**: `{ "shoulder_pan": 0, "elbow_flex": { "index": 2, "scale": -1.0, "offset": 0.1 } }`
- Array of entries with explicit `"index"`: `[{ "joint": "shoulder_pan", "index": 0, "scale": 1.0, "offset": 0.0 }]`

When `--robot` has an exact 1:1 movable-joint dimension match and no `--joint-map` is supplied, positional observations auto-bind in model joint order.

### Full `mcap convert` Flag Summary

| Flag | Default | Purpose |
| :--- | :--- | :--- |
| `-o, --output <file.tlrec>` | Required unless `--embed-into` | Output standalone `.tlrec` v1 file |
| `--embed-into <out.glb>` | — | Copy `--robot` and embed `.tlrec` in an 8-byte-aligned GLB `BIN` `bufferView` |
| `--robot <robot.glb>` | Optional (required for `--embed-into`) | Validate bindings, infer `--base-frame`, auto-bind positional vectors |
| `--joint-topic <topic>` | Auto-detect | Repeatable topic filter (`JointState`, `/timestep`, `/action`, etc.) |
| `--fixed-frame <frame>` | — | Fixed world frame (`odom`, `map`, `world`) for `/tf` base poses |
| `--base-frame <frame>` | Root link of `--robot` | Robot base frame for `/tf` or `RobotBase` |
| `--zero-origin` | Off | Subtract initial base translation so replay starts near scene origin |
| `--gap-threshold <auto\|sec>` | `auto` (`max(0.25s, 4*median_dt)`) | Gap cutoff above which adjacent samples become an explicit gap |
| `--timestamp-source <auto\|header\|log>` | `auto` | Prefer message header / `publish_time` vs MCAP `log_time` |
| `--max-hz <hz>` | Unthrottled | Decimate strictly within valid non-gap segments (never bridges gaps) |
| `--f64` | `f32` | Store joint tracks as `f64` instead of compact `f32` |
| `--episode <id>` | Auto if single | Episode prefix/UUID when input is a sharded `safari_sdk` directory |
| `--proprio-key <key>` | `/session` or auto | Explicit `tensorflow.Example` feature key |
| `--joint-map <spec>` / `--joint-map-file <path>` | Auto-bind | Map positional indices (`<idx>=<joint>[:<scale>[:<offset>]]`) |
| `--task-id` / `--task-instruction` | From `/session` | Episode metadata stored in `.tlrec` header |

---

## 4. Headless CLI & MCP Visual Verification

### Shell CLI (`three-live-cli render`)

```bash
# Manual joint pose (radians for revolute/continuous, meters for prismatic):
three-live-cli render examples/robotics/assets/so101.glb --view iso \
  --joints shoulder_pan=0.7,shoulder_lift=-0.6,elbow_flex=0.9,gripper=1.1 -o reach.png

# Single recording timestamp (gap frames print gap span to stderr and stamp `T=... (GAP)` on both single views and default `--view quad`):
three-live-cli render examples/robotics/assets/so101.glb \
  --recording examples/robotics/assets/so101_pick_demo.tlrec \
  --time 2.95 -o gap_quad.png

# Multi-frame animated GIF spanning full recording duration (omit `--recording` on an `--embed-into` GLB):
three-live-cli render examples/robotics/assets/so101.glb \
  --recording examples/robotics/assets/so101_pick_demo.tlrec \
  --frames 24 --view iso -o replay.gif
```

> Note: `--joints` cannot be combined with `--recording` or `--time`. `--time` selects a single frozen timestamp and cannot be combined with multi-frame `--frames > 1` / `.gif` animation unless `--turntable` is set.

### MCP Tool (`three_live_render` via `npx -y -p three-live three-live-cli mcp`)

```json
{
  "name": "three_live_render",
  "arguments": {
    "inputPath": "examples/robotics/assets/so101.glb",
    "joints": { "shoulder_pan": 0.7, "elbow_flex": 0.9, "gripper": 1.1 },
    "view": "iso",
    "width": 512,
    "height": 512
  }
}
```

```json
{
  "name": "three_live_render",
  "arguments": {
    "inputPath": "examples/robotics/assets/so101.glb",
    "recording": "examples/robotics/assets/so101_pick_demo.tlrec",
    "time": 2.95,
    "view": "quad"
  }
}
```

Returns the rendered PNG/GIF directly as an MCP `image` content block plus JSON metadata under `robotics`:
- Manual `joints`: `robotics: { mode: "joints", overriddenNodes }`
- Single-frame recording: `robotics: { mode: "recording", durationSec, timeSec, overallStatus, activeGapSec }`
- Multi-frame recording: `robotics: { mode: "recording", durationSec, frames, gapFrames }`
