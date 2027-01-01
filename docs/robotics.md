# Three-Live Robotics

Convert a **URDF** or **MuJoCo MJCF** robot description into a single self-contained **glTF 2.0 (`.glb`)** and display, articulate, inspect, and place it in AR across **Web, Android, iOS/visionOS, and CLI** — with **0 bytes added** to base `three-live` web bundles and mobile runtimes.

Live interactive demo: [`examples/robotics/so101.html`](../examples/robotics/so101.html) (TheRobotStudio SO-101 6-DOF arm, Apache-2.0).

---

## 1. Quickstart (URDF → interactive web & AR in 2 commands)

### Step 1 — Convert a URDF to a self-contained GLB

No ROS or Node.js installation is required — `three-live-robotics` is a standalone native Rust CLI.

```bash
# Build from a checkout of this repository (or use a prebuilt release binary):
cargo run --release -p three-live-robotics-cli -- urdf convert path/to/robot.urdf -o robot.glb \
  --package-map my_robot_description=./my_robot_description

# Or with `three-live-robotics` on PATH:
three-live-robotics urdf convert path/to/robot.urdf -o robot.glb \
  --package-map my_robot_description=./my_robot_description
```

Inspect a converted robot GLB (or `.tlrec` recording) and validate it against `three-live`:

```bash
three-live-robotics inspect robot.glb
three-live-cli validate robot.glb
```

### Step 2 — Drop it into `<three-live>`

For lightweight desktop + static Quick Look/Scene Viewer (~284 KB gz + ~15 KB gz):

```html
<script type="module">
  import 'three-live/viewer';
  import 'three-live/robotics';
</script>

<three-live
  src="robot.glb"
  robotics-ui
  robotics-frames
  camera-controls
></three-live>
```

For **live WebXR AR** (Android Chrome, Meta Quest), import the full `three-live` bundle (`three-live.min.js`), which includes `WebXRSessionManager`:

```html
<script src="dist/three-live-robotics.min.js"></script>
<script src="dist/three-live.min.js"></script>
<three-live src="robot.glb" robotics-ui="top-right" robotics-frames ar camera-controls></three-live>
```

---

## 2. Converting from MuJoCo MJCF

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

## 3. Web API (`three-live/robotics`)

Adding `three-live/robotics` (~15 KB gz) adds **0 bytes** to `three-live-viewer.min.js` and `three-live.min.js`.

### Element attributes

- `robotics-ui` — Collapsible joint slider panel (`top-left`, `top-right`, `bottom-left`, `bottom-right`, optional `collapsed`, e.g. `robotics-ui="bottom-left collapsed"`).
- `robotics-frames` — Renders batched RGB XYZ axis triads at every named frame (`tool0`, `gripperframe`, MuJoCo `<site>`s).

### Element methods & events

```js
const el = document.querySelector('three-live');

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

// Drive joints programmatically (radians for revolute/continuous, meters for prismatic):
el.setRobotJoint('shoulder_pan', 0.5);
el.setRobotJoints({ shoulder_pan: 0.5, elbow_flex: -0.8 });
el.resetRobotPose();

// Query named frame pose in both glTF Y-up scene space and ROS Z-up robot base space:
const tip = el.getRobotFramePose('gripperframe');
console.log(tip?.worldSpace.translation, tip?.robotSpace.translation);
```

---

## 4. Android (`:robotics:android`)

All forward kinematics, clamping, mimic resolution, and frame math execute in the shared Rust crate (`robotics/core`) via JNI (`libthree_live_robotics.so`, ~270 KB gz per ABI) with **0 KB** added to `:mobile:android-runtime`.

```bash
# Build 16 KB page-aligned JNI .so libraries (arm64-v8a, armeabi-v7a, x86_64):
bash robotics/build.sh android

# Build host JNI library and run JVM FK golden tests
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

See [`robotics/examples/android/So101RoboticsScreen.kt`](../robotics/examples/android/So101RoboticsScreen.kt) for a complete Jetpack Compose + `XRLiveRuntimeSession` + `RobotJointControls` integration.

---

## 5. iOS & visionOS (`ThreeLiveRobotics` SwiftPM)

The optional Swift package at `robotics/ios/Package.swift` wraps the exact same Rust `robotics/core` C ABI (`ThreeLiveRobotics.xcframework`) with **0 KB** added to `ThreeLiveRuntime`.

```bash
# Build ThreeLiveRobotics.xcframework (iOS, iOS Simulator, macOS, optional visionOS):
bash robotics/build.sh ios

# Run SwiftPM tests (including shared MuJoCo/analytic FK goldens & RealityKit hierarchy tests):
swift test --package-path robotics/ios
```

See [`robotics/examples/ios/So101RoboticsView.swift`](../robotics/examples/ios/So101RoboticsView.swift) for a complete SwiftUI + `XRLiveRealityKitSession` + `RobotJointControlsView` integration.

---

## 6. Headless CLI validation & posed renders

`three-live-cli` validates robotics GLBs and supports posing joints before headless PNG/GIF rendering via `--joints`:

```bash
# Validate GLB geometry, materials, and studio/mobile limits:
three-live-cli validate examples/robotics/assets/so101.glb

# Render default pose:
three-live-cli render examples/robotics/assets/so101.glb --view iso -o so101_home.png

# Render an articulated pose (radians for revolute/continuous, meters for prismatic):
three-live-cli render examples/robotics/assets/so101.glb --view iso \
  --joints shoulder_pan=0.7,shoulder_lift=-0.6,elbow_flex=0.9,gripper=1.1 \
  -o so101_reach.png
```

---

## 7. AR support matrix

| Platform / Mode | Joint posing in AR | Notes |
| :-- | :-- | :-- |
| **WebXR AR** (Android Chrome, Meta Quest, Vision Pro WebXR) | **Live** | Requires `three-live` (`three-live.min.js`) + `three-live/robotics`. `robotics-ui` sliders & `setRobotJoint()` update the AR scene live every frame. (`three-live/viewer` omits WebXR to stay lean.) |
| **Android Native** (`:robotics:android` + ARCore / SceneCore) | **Live** | `ThreeLiveRoboticsController` pushes batched local transforms to Filament `TransformManager`. |
| **iOS & visionOS Native** (`ThreeLiveRobotics` + RealityKit AR) | **Live** | `XRLiveRealityKitSession` drives native RealityKit entities (including stripped empty-link hierarchies). |
| **Safari iOS AR Quick Look** | **Static bind-pose snapshot** | Quick Look launches a static `.usdz` preview of the model's bind pose; use the native `ThreeLiveRobotics` SwiftPM package for live iOS/visionOS AR articulation. |

---

## 8. `extras.threeLive.robotics` v1 schema & coordinates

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

---

## 9. Troubleshooting

- **Unexpanded Xacro (`<xacro:...>` or `${...}`):** `three-live-robotics` rejects unexpanded Xacro files with a clear diagnostic. Expand first via `xacro robot.urdf.xacro > robot.urdf`, then convert.
- **Missing `package://` meshes:** Pass `--package-map <pkg>=<dir>` or `--package-root <workspace_src>` (or set `ROS_PACKAGE_PATH` / `AMENT_PREFIX_PATH`). The converter reports all missing mesh files in a single pass.
- **Rotated COLLADA (`.dae`) meshes:** `three-live-robotics` automatically honors COLLADA `<asset><up_axis>` (`Y_UP` rotates `+90°` around X into URDF Z-up; `Z_UP` stays as-is) and `<asset><unit meter="..."/>`.
- **Unsupported `planar` or `floating` joints:** Release 1 supports `fixed`, `revolute`, `continuous`, and `prismatic` joints. Free/ball root joints in MJCF are treated as a fixed base with a warning.
- **Large STL meshes exceeding mobile limits (`TL108`):** Raw CAD STLs often have hundreds of thousands of unindexed triangles. Weld/decimate high-poly STLs before conversion (target `< 100k` vertices / `< 1.5 MB` GLB for smooth mobile WebGL & AR).
