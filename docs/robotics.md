# Three-Live Robotics

Convert a **URDF** or **MuJoCo MJCF** robot description into a single self-contained **glTF 2.0 (`.glb`)**, convert **ROS 2** or **Gemini Robotics SDK (`safari_sdk`) MCAP** logs into compact **`.tlrec` v1** recordings (standalone or embedded inside the `.glb`), and display, articulate, replay, inspect, and place your robot in AR across **Web, Android, iOS/visionOS, and CLI** — with **0 bytes added** to base `three-live` web bundles and mobile runtimes.

Live interactive demos:

- **Three-Live Studio (SO-101 + Replay):** [Open SO-101 in Three-Live Studio](https://google.github.io/three-live/studio/#p=robot_arm) (contextual **`⚙ Robot`** tab with live joint sliders, FK pose inspector, 3D frames, and floating gap-aware **`ReplayDock`**)
- **Standalone joint posing & AR:** [`examples/robotics/so101.html`](../examples/robotics/so101.html) (TheRobotStudio SO-101 6-DOF arm, Apache-2.0)
- **Standalone recording replay & gap handling:** [`examples/robotics/so101-replay.html`](../examples/robotics/so101-replay.html) (50 Hz pick-and-place `.tlrec` with a 1.50 s interior telemetry gap)

---

## 1. Quickstart (URDF + MCAP → interactive replay in 3 commands)

No ROS or Node.js installation is required — `three-live-robotics` is a standalone native Rust CLI (prebuilt static binaries are published on GitHub Releases alongside `three-live-cli`).

### Step 1 — Convert a URDF to a self-contained GLB

```bash
# Zero-install via npx (downloads the prebuilt static binary on first run):
npx -y -p three-live three-live-robotics urdf convert path/to/robot.urdf -o robot.glb \
  --package-map my_robot_description=./my_robot_description

# Or build from a checkout of this repository:
cargo run --release -p three-live-robotics-cli -- urdf convert path/to/robot.urdf -o robot.glb \
  --package-map my_robot_description=./my_robot_description
```

### Step 2 — Convert an MCAP recording to `.tlrec` (or embed it into the GLB)

```bash
# Standalone `.tlrec` v1 sidecar (ROS 2 JointState + /tf, or Gemini Robotics SDK safari_sdk):
three-live-robotics mcap convert episode.mcap --robot robot.glb -o episode.tlrec

# Or embed the recording directly inside a single portable `.glb` file:
three-live-robotics mcap convert episode.mcap --robot robot.glb --embed-into robot_with_replay.glb

# Inspect any robot GLB, `.tlrec`, `.mcap` file, or sharded episode directory:
three-live-robotics inspect robot.glb
three-live-robotics inspect episode.tlrec
three-live-cli validate robot.glb
```

### Step 3 — Drop it into `<three-live>`

For lightweight desktop + static Quick Look/Scene Viewer (`~284 KB gz` + `<= 24 KB gz` robotics add-on):

```html
<script type="module">
  import 'three-live/viewer';
  import 'three-live/robotics';
</script>

<!-- Sidecar `.tlrec` recording with gap-aware transport scrubber: -->
<three-live
  src="robot.glb"
  capabilities="viewer"
  robotics-recording="episode.tlrec"
  robotics-replay-ui
  robotics-ui="top-right collapsed"
  robotics-frames
  camera-controls
></three-live>

<!-- Or a single `--embed-into` GLB (recording is auto-detected, no `robotics-recording` needed): -->
<three-live src="robot_with_replay.glb" capabilities="viewer" robotics-replay-ui camera-controls></three-live>
```

For **live WebXR AR** (Android Chrome, Meta Quest), import the full `three-live` bundle (`three-live.min.js`), which includes `WebXRSessionManager`:

```html
<script src="dist/three-live-robotics.min.js"></script>
<script src="dist/three-live.min.js"></script>
<three-live
  src="robot.glb"
  capabilities="viewer"
  robotics-recording="episode.tlrec"
  robotics-replay-ui
  robotics-ui="top-right collapsed"
  robotics-frames
  ar
  camera-controls
></three-live>
```

> **Determinism guarantee:** Recording evaluation is stateless (`f(recording, model, t_ns)`). Jumping (`seek`) to any timestamp yields the exact same joint angles, robot base pose, link/frame transforms, and gap status as playing to it on Web, Android, iOS/visionOS, and CLI. Gaps in telemetry are explicitly shown as gaps (holding the previous valid pose without interpolating across missing data).

---

## 2. Converting MCAP recordings (`three-live-robotics mcap convert`)

`three-live-robotics mcap convert` streams uncompressed, LZ4, and Zstd MCAP files without loading camera/image payloads into RAM.

### ROS 2 recordings (CDR)

Automatically decodes:

- `sensor_msgs/msg/JointState` (auto-discovered or filtered with repeatable `--joint-topic /joint_states`)
- `tf2_msgs/msg/TFMessage` on `/tf` and `/tf_static` for mobile robot 6-DoF base motion (when `--fixed-frame` is set, e.g. `--fixed-frame odom --base-frame base_link --zero-origin`)

```bash
three-live-robotics mcap convert ros2_bag.mcap \
  --robot robot.glb \
  --fixed-frame odom \
  --zero-origin \
  --max-hz 60 \
  -o episode.tlrec
```

### Gemini Robotics SDK (`safari_sdk` Protobuf & sharded episode directories)

Automatically decodes `safari_sdk` MCAP recordings — both single `.mcap` files and multi-shard episode directories (`<prefix>_shard0.mcap`, `<prefix>-shard0.mcap`, etc.):

- `/session` (`Session`): extracts `task_id` and `proprioceptive_observation_keys`
- `/timestep` (`tensorflow.Example`): extracts joint vectors (skipping camera image byte lists with zero heap allocation)
- Named joint/base schemas (`Joints`, `JointsTrajectory`, `RobotBase`, `Transform`/`Transforms`)
- Positional vector binding: auto-binds against `--robot` when dimensions match, or accepts explicit `--joint-map` / `--joint-map-file`

```bash
# Inspect all episodes, topics, schemas, and feature keys in a sharded directory:
three-live-robotics inspect ./safari_episodes/

# Convert a specific sharded episode with explicit positional joint mapping:
three-live-robotics mcap convert ./safari_episodes/ \
  --episode episode_001 \
  --robot so101.glb \
  --proprio-key joints_pos \
  --joint-map 0=shoulder_pan \
  --joint-map 1=shoulder_lift \
  --joint-map 2=elbow_flex \
  --joint-map 3=wrist_flex \
  --joint-map 4=wrist_roll \
  --joint-map 5=gripper \
  --task-instruction "Pick and place cube" \
  -o episode_001.tlrec
```

`--joint-map` also accepts optional scale and offset (`<index>=<joint>[:<scale>[:<offset>]]`), and `--joint-map-file <map.json>` accepts a JSON mapping file.

### MCAP CLI flags reference

| Flag | Default | Purpose |
| :-- | :-- | :-- |
| `-o, --output <file.tlrec>` | Required unless `--embed-into` | Output standalone `.tlrec` v1 sidecar |
| `--embed-into <out.glb>` | — | Copy `--robot` and embed `.tlrec` in an 8-byte-aligned GLB `BIN` `bufferView` |
| `--robot <robot.glb>` | Optional (required for `--embed-into`) | Validate joint bindings, infer `--base-frame`, auto-bind positional vectors |
| `--joint-topic <topic>` | Auto-detect | Repeatable topic filter (`JointState` or `/timestep` / `/action`) |
| `--fixed-frame <frame>` | — | Fixed world frame (`odom`, `map`, `world`) for `/tf` base trajectory |
| `--base-frame <frame>` | Root link of `--robot` | Moving robot base frame for `/tf` or `RobotBase` extraction |
| `--zero-origin` | Off | Subtract initial `/tf` base translation so replay starts near scene origin |
| `--gap-threshold <auto\|sec>` | `auto` (`max(0.25s, 4*median_dt)`) | Gap cutoff above which adjacent samples become an explicit data gap |
| `--timestamp-source <auto\|header\|log>` | `auto` | Choose message header/publish timestamp vs MCAP `log_time` |
| `--max-hz <hz>` | Unthrottled | Decimate strictly within valid non-gap segments (never bridges gaps) |
| `--f64` | `f32` | Store joint tracks as `f64` instead of compact `f32` |
| `--episode <id>` | Auto if single | Select episode prefix/UUID inside a sharded `safari_sdk` directory |
| `--proprio-key <key>` | From `/session` or auto | Explicit `tensorflow.Example` feature key for joint positions |
| `--joint-map <spec>` / `--joint-map-file <path>` | Auto-bind | Map positional observation indices to joint IDs with optional `:scale[:offset]` |
| `--task-id` / `--task-instruction` | From `/session` if present | Store episode metadata inside `.tlrec` header |

---

## 3. Converting from MuJoCo MJCF

Use the optional Python converter (`robotics/mjcf/mjcf_to_glb.py`) backed by the official Apache-2.0 `mujoco` package so `<include>`, `<default>`, `<replicate>`, `angle="degree"`, `fromto`, and `autolimits` resolve identically to MuJoCo:

```bash
python3 -m pip install 'mujoco>=3.2,<5'
python3 robotics/mjcf/mjcf_to_glb.py path/to/robot.xml -o robot.glb
```

Useful flags supported by both converters:

| Flag | URDF (`three-live-robotics urdf convert`) | MJCF (`mjcf_to_glb.py`) | Purpose |
| :-- | :-- | :-- | :-- |
| `-o <file.glb>` | Required | Required | Output self-contained binary glTF 2.0 |
| `--package-map pkg=/dir` | Repeatable | — | Map `package://pkg/...` mesh URIs |
| `--package-root /dir` | Repeatable | — | Search `<dir>/<pkg>` and `package.xml` `<name>` |
| `--front-axis z\|x` | Default `z` | Default `z` | `z`: ROS `+X` → glTF `+Z` (default); `x`: side-profile (`-90°` X) |
| `--include-collision` | Optional | Optional | Embed collision meshes on hidden layer `"collision"` |
| `--physics` | Optional | Optional | Also emit `extras.xr.joint` + `ANDROID_xr_scenecore` traits |

---

## 4. Web API (`three-live/robotics`)

Adding `three-live/robotics` (`<= 24 KB gz`) adds **0 bytes** to `three-live-viewer.min.js` and `three-live.min.js`.

### Element attributes

- `robotics-ui` — Collapsible joint slider panel (`top-left`, `top-right`, `bottom-left`, `bottom-right`, optional `collapsed`, e.g. `robotics-ui="top-right collapsed"`).
- `robotics-frames` — Renders batched RGB XYZ axis triads at every named frame (`tool0`, `gripperframe`, MuJoCo `<site>`s).
- `robotics-recording="<url>"` — Loads a `.tlrec` v1 sidecar recording automatically once the robot model loads. Same-origin relative paths (without `..` traversal or `%` percent-encoding), `blob:`, and `data:` URLs work by default; absolute `http(s):` URLs (including cross-origin URLs) require `capabilities="remote_content"` on `<three-live>`. Omit this attribute when using an `--embed-into` GLB (embedded recordings bind automatically).
- `robotics-replay-ui` — Renders the bottom playback transport bar (Play/Pause, gap-hatched segmented timeline scrubber, `mm:ss.cc / mm:ss.cc` readout, speed cycle `0.25×`–`4×`, Loop toggle, and live gap badge showing `Data gap (<dur>s)`, `Partial gap (<dur>s)`, or `No data (<dur>s)`).

### Element methods & events

```js
const el = document.querySelector('three-live');

// Joint posing & inspection:
el.addEventListener('robotics-ready', (e) => {
  console.log('Loaded joints:', e.detail.joints);
});
el.addEventListener('robotics-pose-change', (e) => {
  console.log('Updated pose:', e.detail.joints);
});
el.addEventListener('meshclick', (e) => {
  const sel = el.getRobotLinkForNode(e.detail.nodeIndex);
  console.log('Clicked link:', sel?.link.semanticId, 'joint:', sel?.joint?.id);
});

el.setRobotJoint('shoulder_pan', 0.5);
el.setRobotJoints({ shoulder_pan: 0.5, elbow_flex: -0.8 });
el.resetRobotPose();

const tip = el.getRobotFramePose('gripperframe');
console.log(tip?.worldSpace.translation, tip?.robotSpace.translation);

// Recording replay:
el.addEventListener('robotics-replay-ready', (e) => {
  console.log('Recording bound:', e.detail.metadata, e.detail.state);
});
el.addEventListener('robotics-replay-state', (e) => {
  console.log(
    'Time (ns):', e.detail.currentTimeNs,
    'status:', e.detail.overallStatus,
    'activeGap:', e.detail.activeGap,
  );
});

try {
  await el.loadRobotRecording('assets/so101_pick_demo.tlrec'); // or Uint8Array / ArrayBuffer / RobotRecording
} catch (err) {
  console.error('Failed to load recording:', err);
}
el.setRobotPlaybackLoop(true);
el.setRobotPlaybackSpeed(1);
el.playRobotRecording();
el.pauseRobotRecording();
const sampleState = el.seekRobotRecording(2_950_000_000); // nanoseconds; identical pose to playing to 2.95 s
```

### Three-Live Studio (`⚙ Robot` tab & `ReplayDock`)

[Three-Live Studio](https://google.github.io/three-live/studio/) automatically inspects loaded GLBs across Web, Android, and iOS/visionOS and reveals a contextual **`⚙ Robot`** drawer tab whenever `extras.threeLive.robotics` v1 metadata is present (adding **0 UI clutter** and **0 bytes downloaded** for non-robotics models):

- **Built-in SO-101 gallery demo:** Click **SO-101 Robot Arm** on Studio Home, or open [`https://google.github.io/three-live/studio/#p=robot_arm`](https://google.github.io/three-live/studio/#p=robot_arm) (`?demo=so101`).
- **Deep-link any robot + `.tlrec` recording:**
  `https://google.github.io/three-live/studio/?model=<https-robot.glb>&recording=<https-episode.tlrec>` (omit `&recording=` for `--embed-into` GLBs — embedded recordings bind automatically).
- **Controls included:** normalized joint sliders (multi-robot `qualifiedId` aware, mimic joints labeled), Reset Pose, live end-effector FK readout (`ROS base` + `glTF Y-up`), click-to-inspect link/joint badges, 3D RGB `Frames` axis triads, local `.tlrec` file upload, and the floating **`ReplayDock`** transport scrubber with hatched amber telemetry gap segments.

---

## 5. Android (`:robotics:android`)

All forward kinematics, `.tlrec` decoding, gap evaluation, and playback sampling execute in the shared Rust crate (`robotics/core`) via JNI (`libthree_live_robotics.so`, ~270–310 KB gz per ABI) with **0 KB** added to `:mobile:android-runtime`.

```bash
# Build 16 KB page-aligned JNI .so libraries (arm64-v8a, armeabi-v7a, x86_64):
bash robotics/build.sh android

# Build host JNI library and run JVM FK + replay golden tests
# (requires `gradle` on PATH or `bash scripts/bootstrap_gradle_wrapper.sh` first):
bash robotics/build.sh host
gradle :robotics:android:testReleaseUnitTest :robotics:android:assembleRelease
```

In your app's `build.gradle.kts`:

```kotlin
dependencies {
  implementation(project(":robotics:android"))
}
```

Samples:

- Joint posing + `RobotJointControls`: [`robotics/examples/android/So101RoboticsScreen.kt`](../robotics/examples/android/So101RoboticsScreen.kt)
- Recording replay + `ThreeLiveRoboticsReplayController` + `RobotReplayControls` (with choreographer-driven playback, 0% idle render when paused, gap-highlighted scrubber, and embedded-GLB auto-detection): [`robotics/examples/android/So101ReplayScreen.kt`](../robotics/examples/android/So101ReplayScreen.kt)

---

## 6. iOS & visionOS (`ThreeLiveRobotics` SwiftPM)

The optional `ThreeLiveRobotics` SwiftPM product (exposed conditionally from the root `Package.swift` once built locally or published on a release tag) wraps the exact same Rust `robotics/core` C ABI (`ThreeLiveRobotics.xcframework`) with **0 KB** added to `ThreeLiveRuntime`.

```bash
# Build ThreeLiveRobotics.xcframework (iOS, iOS Simulator, macOS, optional visionOS):
bash robotics/build.sh ios

# Run SwiftPM tests (including shared MuJoCo FK goldens, replay seek-vs-play goldens & RealityKit tests):
swift test --filter ThreeLiveRoboticsTests
```

Samples:

- Joint posing + `RobotJointControlsView`: [`robotics/examples/ios/So101RoboticsView.swift`](../robotics/examples/ios/So101RoboticsView.swift)
- Recording replay + `ThreeLiveRoboticsReplayController` + `RobotReplayControlsView` (`TimelineView(.animation(paused:))` sleeps at 0% idle GPU when paused, gap-highlighted scrubber, embedded-GLB auto-detection): [`robotics/examples/ios/So101ReplayView.swift`](../robotics/examples/ios/So101ReplayView.swift)

---

## 7. Headless CLI validation, posing & recording renders

`three-live-cli` validates robotics GLBs and supports headless PNG/GIF rendering for both manual poses (`--joints`) and recordings (`--recording`, `--time`, `--frames`, or auto-detected embedded GLB recordings) with zero extra runtime dependencies in `libthree_live_compiler`:

```bash
# Validate GLB geometry, materials, and studio/mobile limits:
three-live-cli validate examples/robotics/assets/so101.glb

# Render default pose or an explicit manual joint pose:
three-live-cli render examples/robotics/assets/so101.glb --view iso -o so101_home.png
three-live-cli render examples/robotics/assets/so101.glb --view iso \
  --joints shoulder_pan=0.7,shoulder_lift=-0.6,elbow_flex=0.9,gripper=1.1 \
  -o so101_reach.png

# Render a single timestamp from a `.tlrec` sidecar (gap frames are labeled `T=... (GAP)`):
three-live-cli render examples/robotics/assets/so101.glb \
  --recording examples/robotics/assets/so101_pick_demo.tlrec \
  --time 1.60 --view iso -o so101_pick.png

three-live-cli render examples/robotics/assets/so101.glb \
  --recording examples/robotics/assets/so101_pick_demo.tlrec \
  --time 2.95 --view iso -o so101_gap.png

# Render an animated GIF spanning the full recording duration (or omit `--recording` on an `--embed-into` GLB):
three-live-cli render examples/robotics/assets/so101.glb \
  --recording examples/robotics/assets/so101_pick_demo.tlrec \
  --frames 24 --view iso -o so101_replay.gif
```

---

## 8. AR support matrix

| Platform / Mode | Joint posing & recording replay in AR | Notes |
| :-- | :-- | :-- |
| **WebXR AR** (Android Chrome, Meta Quest, Vision Pro WebXR) | **Live** | Requires `three-live` (`three-live.min.js`) + `three-live/robotics`. `robotics-ui`, `robotics-replay-ui`, `setRobotJoint()`, and `playRobotRecording()` update the AR scene live every frame. (`three-live/viewer` omits WebXR to stay lean.) |
| **Android Native** (`:robotics:android` + ARCore / SceneCore) | **Live** | `ThreeLiveRoboticsController` and `ThreeLiveRoboticsReplayController` push batched root + movable link local transforms to Filament `TransformManager`. |
| **iOS & visionOS Native** (`ThreeLiveRobotics` + RealityKit AR) | **Live** | `XRLiveRealityKitSession` drives native RealityKit entities (including stripped empty-link hierarchies and mobile `/tf` root poses). |
| **Safari iOS AR Quick Look** | **Static bind-pose snapshot** | Quick Look launches a static `.usdz` preview of the model's bind pose; use the native `ThreeLiveRobotics` SwiftPM package for live iOS/visionOS AR articulation and replay. |

---

## 9. `extras.threeLive.robotics` v1 & `.tlrec` v1 schema

- **Coordinate convention:** Robot internals remain in native right-handed **ROS REP-103 / MuJoCo Z-up** (`+X` forward, `+Y` left, `+Z` up). One root node (`semanticType: "robotics.robot"`) carries the exact rigid rotation quaternion `[-0.5, -0.5, -0.5, 0.5]` into glTF Y-up (`+Z` front, `+X` robot-left, `+Y` up). Standard glTF viewers show the robot upright with zero plugins.
- **Joint schema (`nodes[i].extras.threeLive.robotics.joint`):**
  - `id`: unique non-empty string within the robot.
  - `kind`: `"fixed" | "revolute" | "continuous" | "prismatic"`.
  - `axis`: unit `[x, y, z]` in the joint's local frame (omitted for `"fixed"`).
  - `lower`, `upper`: finite bounds (radians for `revolute`, meters for `prismatic`, `lower <= upper`; omitted for `continuous`/`fixed`).
  - `default`: optional initial pose (defaults to `0`, clamped to `[lower, upper]` when bounded).
  - `mimic`: optional `{ "joint": "<driver_id>", "multiplier": 1, "offset": 0 }` (acyclic).
- **Links & named frames:**
  - Links carry `semanticType: "robotics.link"` and `semanticId: "<link_name>"`; visual children sit on `extras.layer = "visual"`, optional collision children on `extras.layer = "collision"` with `KHR_node_visibility: { visible: false }`.
  - Named frames (`tool0`, `gripperframe`, MuJoCo `<site>`s) are child nodes with `semanticType: "robotics.frame"` and `threeLive.robotics.frame = true` (also mirrored into their parent link's `extras.frames`).
- **`.tlrec` v1 binary recording format:**
  - 16-byte header: `"TLRC"` magic + `version: u16 (1)` + `flags: u16 (0)` + `header_len: u32` (8-byte padded UTF-8 JSON) + `payload_len: u32` (8-byte aligned little-endian binary payload).
  - JSON header describes shared `timeTables` (`u64` nanosecond offsets + explicit `gaps: [[startNs, endNs], ...]`), `jointTracks` (`f32`/`f64`, `"linear"` or `"step"`), optional `basePoseTracks` (`[tx, ty, tz, qx, qy, qz, qw]` `f64` in ROS REP-103 Z-up), `timelineGaps`, and episode `metadata`.
  - **Embedded GLB pointer:** `scenes[active].extras.threeLive.robotics.recording = { "version": 1, "bufferView": <idx>, "byteLength": <n> }` pointing at an 8-byte-aligned `.tlrec` blob appended to GLB `BIN` chunk `buffers[0]`.

---

## 10. Troubleshooting

- **Unexpanded Xacro (`<xacro:...>` or `${...}`):** `three-live-robotics` rejects unexpanded Xacro files with a clear diagnostic. Expand first via `xacro robot.urdf.xacro > robot.urdf`, then convert.
- **Missing `package://` meshes:** Pass `--package-map <pkg>=<dir>` or `--package-root <workspace_src>` (or set `ROS_PACKAGE_PATH` / `AMENT_PREFIX_PATH`). The converter reports all missing mesh files in a single pass.
- **Rotated COLLADA (`.dae`) meshes:** `three-live-robotics` automatically honors COLLADA `<asset><up_axis>` (`Y_UP` rotates `+90°` around X into URDF Z-up; `Z_UP` stays as-is) and `<asset><unit meter="..."/>`.
- **Legacy ROS 2 SQLite3 `.db3` rosbags:** `three-live-robotics` converts MCAP (the ROS 2 Jazzy+ default). Convert `.db3` bags first with `ros2 bag convert` to MCAP.
- **Positional `safari_sdk` joint vectors:** Run `three-live-robotics inspect <dir_or_mcap>` to list the exact `tensorflow.Example` feature keys and vector lengths, then pass `--proprio-key` and `--joint-map` / `--joint-map-file` if your robot GLB does not match the vector dimension 1:1.
- **Remote / absolute `robotics-recording` URL blocked on Web:** Add `capabilities="remote_content"` to `<three-live>` when loading `.tlrec` files from an absolute `http(s):` or cross-origin URL, or serve the `.tlrec` as a simple same-origin relative path (without `..` or `%` encoding) / embed it with `--embed-into`.
- **Unsupported `planar` or `floating` joints:** `fixed`, `revolute`, `continuous`, and `prismatic` joints are supported. Mobile robot roots are driven via 6-DoF `/tf` or `RobotBase` base pose tracks rather than floating joints.
- **Large STL meshes exceeding mobile limits (`TL108`):** Raw CAD STLs often have hundreds of thousands of unindexed triangles. Weld/decimate high-poly STLs before conversion (target `< 100k` vertices / `< 1.5 MB` GLB for smooth mobile WebGL & AR).
