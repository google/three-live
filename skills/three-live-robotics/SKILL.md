---
name: three-live-robotics
description: >-
  Converts URDF and MuJoCo MJCF robot models into self-contained glTF 2.0
  (.glb) files, converts ROS 2 and Gemini Robotics SDK (safari_sdk) MCAP
  recordings into compact .tlrec v1 sidecars or embedded GLBs, and embeds
  interactive robot articulation, AR placement, and deterministic recording
  replay across Web (<three-live> + three-live/robotics), Android
  (:robotics:android), iOS/visionOS (ThreeLiveRobotics), and headless CLI/MCP
  renders (three-live-cli render --joints/--recording, three_live_render).
  Use when working with URDF, xacro, MJCF, MCAP, ROS 2 JointState or /tf logs,
  safari_sdk sharded episodes, .tlrec recordings, extras.threeLive.robotics,
  three-live-robotics CLI, robotics-ui, robotics-frames, robotics-recording, or
  robotics-replay-ui. Don't use for generic procedural 3D scenes (use
  three-live-authoring) or architectural buildings (use three-live-architecture).
---

# Robotics Display, Articulation, AR & Recording Replay (`three-live`)

Turn a **URDF** or **MuJoCo MJCF** robot and an optional **ROS 2** or **Gemini Robotics SDK (`safari_sdk`) MCAP** recording into portable `.glb` + `.tlrec` assets that articulate and replay identically across **Web, Android, iOS/visionOS, and headless CLI/MCP** — with **0 bytes added** to base `three-live` web bundles and mobile runtimes.

- **Show your robot (Release 1):** URDF/MJCF → `.glb` (`extras.threeLive.robotics` v1) → interactive sliders, named frames, link inspection, and live AR.
- **Replay a recording (Release 2):** ROS 2 / `safari_sdk` MCAP → `.tlrec` v1 (standalone sidecar or `--embed-into` single-file GLB) → stateless `O(log N)` playback where `seek(t)` always produces the exact same pose & gap state as playing to `t`, and data gaps are shown explicitly as gaps.
- Pair with `three-live-authoring` if you are also combining robots with procedural `<three-live>` environments or XR traits.

---

## 1. Quickstart Workflows

### Workflow A — Show your robot (URDF or MJCF → Web & AR)

```bash
# 1. Convert URDF -> self-contained GLB (zero ROS or Node.js required; works via npx or cargo):
npx -y -p three-live three-live-robotics urdf convert path/to/robot.urdf -o robot.glb \
  --package-map my_robot_description=./my_robot_description

# Or convert MuJoCo MJCF (requires `pip install 'mujoco>=3.2,<5'`):
python3 robotics/mjcf/mjcf_to_glb.py path/to/robot.xml -o robot.glb

# 2. Inspect joints/links/frames & validate portability:
npx -y -p three-live three-live-robotics inspect robot.glb
npx -y -p three-live three-live-cli validate robot.glb

# 3. Headlessly verify a posed render (or call MCP `three_live_render` with `joints`):
npx -y -p three-live three-live-cli render robot.glb --view iso \
  --joints shoulder_pan=0.7,elbow_flex=0.9 -o robot_reach.png
```

### Workflow B — Replay a recording (ROS 2 or `safari_sdk` MCAP → `.tlrec` or embedded GLB)

```bash
# 1. Inspect topics, schemas, episodes, and (for safari_sdk) feature keys BEFORE converting:
npx -y -p three-live three-live-robotics inspect episode.mcap   # or ./safari_episode_dir/

# 2a. Convert ROS 2 MCAP (JointState + optional /tf mobile base) -> sidecar .tlrec:
npx -y -p three-live three-live-robotics mcap convert ros2_bag.mcap \
  --robot robot.glb --fixed-frame odom --zero-origin -o episode.tlrec

# 2b. Or embed the recording directly inside a single portable .glb:
npx -y -p three-live three-live-robotics mcap convert ros2_bag.mcap \
  --robot robot.glb --embed-into robot_with_replay.glb

# 2c. Or convert a sharded Gemini Robotics SDK (`safari_sdk`) episode directory:
npx -y -p three-live three-live-robotics mcap convert ./safari_episodes/ \
  --episode episode_001 --robot robot.glb --proprio-key joints_pos \
  --joint-map 0=shoulder_pan --joint-map 1=shoulder_lift -o episode_001.tlrec

# 3. Inspect & visually verify frames (including gap frames) headlessly:
npx -y -p three-live three-live-robotics inspect episode.tlrec
npx -y -p three-live three-live-cli render robot.glb --recording episode.tlrec --time 2.95 -o gap.png
npx -y -p three-live three-live-cli render robot.glb --recording episode.tlrec --frames 24 --view iso -o replay.gif
```

### Workflow C — Embed in HTML (`<three-live>`)

```html
<!-- IMPORTANT: Load three-live-robotics BEFORE three-live so the plugin registers before upgrade. -->
<script src="dist/three-live-robotics.min.js"></script>
<script src="dist/three-live.min.js"></script>

<!-- Sidecar `.tlrec` (omit `robotics-recording` when using an `--embed-into` GLB): -->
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

### Workflow D — Inspect & replay interactively in Three-Live Studio

Open any robotics `.glb` and optional `.tlrec` recording directly in **Three-Live Studio** (Web, Android, or iOS) — Studio detects `extras.threeLive.robotics`, lazy-loads `three-live-robotics.min.js` on demand, and reveals the contextual **`⚙ Robot`** drawer tab and floating **`ReplayDock`** scrubber:

- Live built-in SO-101 gallery demo: `https://google.github.io/three-live/studio/#p=robot_arm` (or `?demo=so101`)
- Deep-link any HTTPS / same-origin / loopback robot + recording:
  `https://google.github.io/three-live/studio/?model=https://.../robot.glb&recording=https://.../episode.tlrec`

---

## 2. Critical Guardrails (Avoid Common Mistakes)

1. **Always register `three-live/robotics` *before* `<three-live>` upgrades:**
   - With `<script>` tags, load `three-live-robotics.min.js` **before** `three-live.min.js` or `three-live-viewer.min.js`. With ES modules, `import 'three-live/robotics'` alongside `import 'three-live/viewer'` (or `'three-live'`).
2. **Choose the right base bundle for AR:**
   - Desktop / orbit / static Quick Look / Scene Viewer: `three-live/viewer` (`three-live-viewer.min.js`) + `three-live/robotics` (`<= 24 KB gz`).
   - **Live WebXR AR** (Android Chrome, Quest, Vision Pro WebXR): use `three-live` (`three-live.min.js`) + `three-live/robotics`.
   - **Safari iOS AR Quick Look** is a static bind-pose `.usdz` preview; for live iOS/visionOS AR articulation and replay, use the native `ThreeLiveRobotics` SwiftPM package.
3. **Always grant `capabilities="viewer"` for `<three-live src="robot.glb">`:**
   - All `<three-live>` capabilities default to **off** on Web — without `capabilities="viewer"` (which grants `remote_content`, `network`, `camera`, and `external_handoff` while keeping `scripts` off), `<three-live>` blocks loading `src="robot.glb"` with `Capability 'remote_content' denied`.
   - For `robotics-recording`: simple same-origin relative paths (no `..` or `%`), `blob:`, and `data:` URLs are allowed by the plugin; absolute `http(s):` or cross-origin recording URLs also require `remote_content` (included in `capabilities="viewer"`).
4. **Never guess `safari_sdk` feature keys or joint indices:**
   - Always run `three-live-robotics inspect <mcap_or_dir>` first. It lists every discovered episode, shard, topic, schema, and `tensorflow.Example` feature key/length so you pass accurate `--episode`, `--proprio-key`, and `--joint-map` / `--joint-map-file`.
5. **Expand Xacro & convert legacy `.db3` rosbags upfront:**
   - `three-live-robotics` rejects unexpanded Xacro (`<xacro:...>`, `${...}`) — run `xacro robot.urdf.xacro > robot.urdf` first.
   - Legacy ROS 2 SQLite3 `.db3` bags must be converted to `.mcap` with `ros2 bag convert` first.
6. **Respect DOM events & manual-override state:**
   - Dispatched events are `robotics-ready`, `robotics-pose-change`, `robotics-replay-ready`, and `robotics-replay-state` (inspect `e.detail.overallStatus` and `e.detail.activeGap` on `robotics-replay-state`; wrap `await el.loadRobotRecording(...)` in `try/catch` for load errors).
   - Manual `setRobotJoint()` / slider edits clear the active replay sample until the next `seekRobotRecording()` / `playRobotRecording()`.
7. **Use MCP `three_live_render` for visual verification when connected to `three-live-cli mcp`:**
   - Pass `inputPath: "robot.glb"` with either `joints` (object `{ "shoulder_pan": 0.7 }` or string `"shoulder_pan=0.7"`) OR `recording: "episode.tlrec"` (optional if embedded) + `time: 2.95` (single-frame) or `frames: 12` (filmstrip/GIF). Both single views and default `view: "quad"` display `T=... (GAP)` badges on gap frames, and JSON metadata returns `robotics.overallStatus` and `robotics.activeGapSec` (plus `robotics.mode`, `robotics.durationSec`, `robotics.timeSec`, `robotics.frames`, `robotics.gapFrames`, or `robotics.overriddenNodes`).
8. **Contributor isolation & cross-platform parity invariant:**
   - Base `three-live` (`three-live-viewer.min.js`, `three-live.min.js`, `:mobile:android-runtime`, `ThreeLiveRuntime`, `libthree_live_compiler`) must add **0 bytes** for robotics, and `robotics/core` must never depend on Boa, Rapier, `simulation`, `clap`, `lz4_flex`, or `ruzstd`. Always verify with `scripts/check_robotics_layers.sh`.

---

## 3. Progressive Disclosure (Optional References)

- **CLI flags, ROS 2 / `safari_sdk` MCAP recipes, `--embed-into`, & MCP `three_live_render`:** [references/cli-and-mcap-recipes.md](references/cli-and-mcap-recipes.md)
- **Web, Android (`:robotics:android`), and iOS/visionOS (`ThreeLiveRobotics`) APIs & samples:** [references/mobile-and-web-api.md](references/mobile-and-web-api.md)
- **Coordinate conventions, `extras.threeLive.robotics` v1, `.tlrec` v1 binary spec, & gap semantics:** [references/schemas.md](references/schemas.md)
- **Full repo documentation & live demos:** [`docs/robotics.md`](../../docs/robotics.md), [`examples/robotics/so101.html`](../../examples/robotics/so101.html), [`examples/robotics/so101-replay.html`](../../examples/robotics/so101-replay.html)
