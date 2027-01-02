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

# Robotics Web, Android & iOS/visionOS API Reference

All three platforms evaluate `f64` forward kinematics and stateless `.tlrec` v1 replay identically (verified against shared `robotics/testdata/fk_goldens.json` and `robotics/testdata/replay_goldens.json`).

---

## 1. Web (`three-live/robotics`, `dist/three-live-robotics.min.js`)

- **Size:** `<= 22 KB gz`, **0 B** added to `three-live-viewer.min.js` and `three-live.min.js`.
- **Script order:** Always load `three-live-robotics.min.js` *before* `three-live.min.js` / `three-live-viewer.min.js` so `<three-live>` receives the plugin before upgrading and parsing `src`.

### Attributes on `<three-live>`

| Attribute | Values | Behavior |
| :--- | :--- | :--- |
| `robotics-ui` | `""` or `top-left\|top-right\|bottom-left\|bottom-right` + optional `collapsed` | Collapsible joint slider panel |
| `robotics-frames` | boolean | Batched RGB XYZ axis triads on every named frame (`tool0`, `gripperframe`, etc.) |
| `robotics-recording` | URL (`.tlrec` v1) | Auto-loads sidecar recording once robot GLB loads. Simple same-origin relative paths (no `..` or `%`), `blob:`, and `data:` work by default; absolute `http(s):` or cross-origin URLs require `capabilities="remote_content"`. Omit for `--embed-into` GLBs (auto-detected). |
| `robotics-replay-ui` | boolean | Bottom transport bar: Play/Pause, gap-hatched segmented scrubber, `mm:ss.cc / mm:ss.cc`, speed cycle (`0.25×`–`4×`), Loop toggle, live gap badge (`Data gap (<dur>s)` / `Partial gap (<dur>s)` / `No data (<dur>s)`). |

### Element Methods & Events

```js
const el = document.querySelector('three-live');

// Posing & inspection
el.addEventListener('robotics-ready', (e) => console.log(e.detail.joints, e.detail.frames));
el.addEventListener('robotics-pose-change', (e) => console.log(e.detail.joints));
el.addEventListener('meshclick', (e) => {
  const sel = el.getRobotLinkForNode(e.detail.nodeIndex);
  console.log(sel?.link.semanticId, sel?.joint?.id, sel?.frames);
});

el.getRobotJoints();
el.setRobotJoint('shoulder_pan', 0.5);
el.setRobotJoints({ shoulder_pan: 0.5, elbow_flex: -0.8 });
el.resetRobotPose();
el.getRobotFrames();
el.getRobotFramePose('gripperframe'); // -> { worldSpace, robotSpace }

// Recording replay
el.addEventListener('robotics-replay-ready', (e) => {
  console.log(e.detail.metadata, e.detail.state);
});
el.addEventListener('robotics-replay-state', (e) => {
  console.log(e.detail.currentTimeNs, e.detail.overallStatus, e.detail.activeGap);
});

try {
  await el.loadRobotRecording('assets/so101_pick_demo.tlrec'); // string | Uint8Array | ArrayBuffer | RobotRecording
} catch (err) {
  console.error('Failed to load recording:', err);
}
el.setRobotPlaybackLoop(true);
el.setRobotPlaybackSpeed(1);
el.playRobotRecording();
el.pauseRobotRecording();
const st = el.seekRobotRecording(2_950_000_000); // nanoseconds; identical pose to playing to 2.95 s
const cur = el.getRobotReplayState();
```

---

## 2. Android (`:robotics:android`)

Backed by shared Rust `robotics/core` via JNI (`libthree_live_robotics.so`, 16 KB page-aligned; 0 KB added to `:mobile:android-runtime`).

```kotlin
// build.gradle.kts
dependencies {
  implementation(project(":robotics:android"))
}
```

Key classes:
- `ThreeLiveRoboticsController`: manual joint posing, frame poses (`getFramePose`, `getFramePoseInRobotSpace`), batched local transforms into `XRLiveRuntimeSession`.
- `ThreeLiveRoboticsReplayController`: `.tlrec` sidecar (`fromTlrec(...)` / `attach(...)`) or embedded GLB (`fromEmbeddedGlbOrNull(...)`), `play()`, `pause()`, `seekTo(timeNs)`, `advance(dtNanos)`, `setSpeed(speed)`, `setLooping(loop)`, `state: RobotReplayState`, `addStateListener` / `removeStateListener`, `getFramePoseInRobotSpace(frameId)`, `close()`.
- Optional Jetpack Compose UI: `RobotJointControls` and `RobotReplayControls` (choreographer-driven while playing, 0% idle render while paused, gap-highlighted scrubber).

Working samples:
- `robotics/examples/android/So101RoboticsScreen.kt`
- `robotics/examples/android/So101ReplayScreen.kt`

Build & test:
```bash
bash robotics/build.sh android   # 16 KB aligned arm64-v8a, armeabi-v7a, x86_64 .so
bash robotics/build.sh host
gradle :robotics:android:testReleaseUnitTest :robotics:android:assembleRelease
```

---

## 3. iOS & visionOS (`ThreeLiveRobotics` SwiftPM)

Optional SwiftPM product `ThreeLiveRobotics` exposed conditionally from the root `Package.swift` wrapping `ThreeLiveRobotics.xcframework` (C ABI over `robotics/core`; 0 KB added to `ThreeLiveRuntime`).

Key types:
- `ThreeLiveRoboticsModel`: Rust-backed robot parser & FK solver.
- `ThreeLiveRoboticsController`: manual joint posing & RealityKit entity synchronization.
- `ThreeLiveRoboticsReplayController` (`@MainActor ObservableObject`): `.tlrec` sidecar or `fromEmbeddedGlb(session:glbData:)`, `play()`, `pause()`, `seek(toNs:)`, `advance(dtNanos:)`, `setSpeed(_:)`, `setLooping(_:)`, `@Published var state: RobotReplayState`, `getFramePose(_:)`, `getFramePoseInRobotSpace(_:)`.
- Optional SwiftUI UI: `RobotJointControlsView` and `RobotReplayControlsView` (`TimelineView(.animation(paused:))` sleeps at 0% idle GPU while paused, gap-highlighted scrubber).

Working samples:
- `robotics/examples/ios/So101RoboticsView.swift`
- `robotics/examples/ios/So101ReplayView.swift`

Build & test:
```bash
bash robotics/build.sh ios
swift test --filter ThreeLiveRoboticsTests
```

---

## 4. AR Support Matrix

| Platform / Mode | Live posing & replay in AR | Notes |
| :--- | :--- | :--- |
| **WebXR AR** (Android Chrome, Meta Quest, Vision Pro WebXR) | **Live** | Requires `three-live.min.js` + `three-live-robotics.min.js` (`three-live-viewer.min.js` omits WebXR). |
| **Android Native** (`:robotics:android` + ARCore / SceneCore) | **Live** | Batched root + link local TRS pushed to Filament `TransformManager`. |
| **iOS & visionOS Native** (`ThreeLiveRobotics` + RealityKit AR) | **Live** | Drives RealityKit entities including stripped empty-link hierarchies & mobile `/tf` roots. |
| **Safari iOS AR Quick Look** | **Static bind-pose** | Launches static `.usdz` bind-pose preview; use `ThreeLiveRobotics` SwiftPM for live iOS/visionOS AR. |
