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

# Changelog

All notable changes to **Three-Live** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

--------------------------------------------------------------------------------

## [Unreleased]

### Added

- **Models rest on surfaces on Android XR (`mobile/android-scenecore`):** with `ThreeLiveSceneCoreGrab`, a grabbed model that also has an `anchor` trait stays on a matching floor, wall, ceiling, or table when it is released near one.
- **Nodes rest on surfaces on visionOS 26 (`mobile/ios`):** set `XRSystemManipulation.surfaces` to an `XRPlaneDetectionSource`, and a grabbed node that also has an `anchor` trait rests on a matching floor, wall, ceiling, or table when it is released near one.
- **Two-hand resizing on Android XR (`mobile/android-scenecore`):** with `ThreeLiveSceneCoreGrab`, a model with `grab: '2-hand'` or a `scale` trait, and no `anchor`, can be resized with two hands within the trait's range.

### Fixed

- **Objects with several materials move as one:** a mesh with more than one material was one entry per material in `viewer.meshes`, so grabbing it moved only the part that was hit, and snapping, handles, and physics used only that part. It is now one entry, named after its node, with all its `primitives`; `object3d` is the group that holds the parts, and `meshParts` lists them. Clicks report the node's name instead of a part name such as `sofa_1`.
- **Floor height in `<three-live>` AR:** grabbed objects with `snapTo: {surface: 'floor'}` snapped 25 cm below the real floor. Floor snapping, physics, table anchors, and teleport now use the height that the AR session pinned to the floor. `<xr-live>` is unchanged.
- **Trait names in the MCP authoring guide:** the guide told AI agents to write `billboard`, `follow`, `orbit`, `snapTo`, `anchor`, and `agent` options that Three-Live ignores. It now lists the ones it reads.
- **First use of `three-live-cli` from npm:** running several at once could fail with `ETXTBSY`, and a download that was cut off left a broken program behind. Downloads now appear only when complete.
- **`THREE_LIVE_CLI_BIN` set to the npm launcher:** the launcher started itself endlessly. It now stops with an error.

## [2.3.1] - 2027-01-01

### Added

- **Simulation package on npm, JitPack, and Swift Package Manager (experimental):** The optional Rapier package is now published as `three-live-simulation` on npm, `com.github.google.three-live:simulation` on JitPack, and the `ThreeLiveSimulation` Swift product. Its interfaces may change in any release. Apps that don't use it aren't any bigger, although Swift Package Manager downloads its framework along with the others. See [`simulation/README.md`](simulation/README.md).
- **Cross-platform spatial panel host (Web, iOS/visionOS, Android XR):** Added `XRSpatialPanel` (iOS/visionOS), `ThreeLiveSceneCorePanel` (Android XR SceneCore), and WebXR spatial panel support, including stereoscopic DOM painting, pointer/slider/scroll bridging, multi-hand interaction, and anchored/movable transforms with cross-platform parity.
- **Robotics Release 2 — recordings, replay & native Rust CLI:**
  - Added the `.tlrec` v1 recording format and deterministic replay core (C ABI / JNI v2) with cross-platform playback across Web (`robotics-recording` attribute and gap-aware transport scrubber), Android, and iOS, plus the interactive SO-101 replay demo (`examples/robotics/so101-replay.html`).
  - Replaced the Node `three-live-urdf` converter with the standalone native Rust `three-live-robotics` CLI (prebuilt static binaries published on GitHub Releases alongside `three-live-cli`) supporting `urdf convert`, `mcap convert` (ROS 2 CDR and Gemini Robotics SDK `safari_sdk` Protobuf / sharded MCAP directories, uncompressed/LZ4/Zstd, standalone `.tlrec` or `--embed-into` GLB), and `inspect`.
  - Added `three-live-cli render --recording` for headless recorded renders. See [`docs/robotics.md`](docs/robotics.md).

### Changed

- **Studio XR and Project tabs:** Moved the phone QR code to the Project tab and upgraded the XR tab.

### Fixed

- **Mobile WebGPU defaults & Studio performance:** Fixed mobile walkthrough double-rendering, picking, bookmark scrolling, and WebGPU fallback; added mobile WebGPU baseline defaults, adaptive tier resume, shadow-churn deferral, and a recovery curtain; gated local shadow swaps on camera motion instead of animations.
- **visionOS world anchor cleanup:** Added `ARKitSession` cancellation and cleanup guards to `XRWorldAnchorSource`.
- **Showcase scenes:** Fixed protein lighting contrast and palette saturation, brought the guest house scene within the strict texture budget, and eliminated door frame z-fighting.

## [2.3.0] - 2027-01-01

### Added

- **Android XR grabs (`mobile/android-scenecore`):** `ThreeLiveSceneCoreGrab` makes nodes with a `grab` trait movable in Jetpack SceneCore, and tells the app when a grab starts, moves, ends or is canceled. Now folded into the main Gradle build and published via JitPack, GitHub Packages, Maven Central, and release AARs (requires Kotlin 2.1).
- **visionOS grabs (`XRSystemManipulation`):** nodes with a `grab` trait can use visionOS 26's `ManipulationComponent`. The session follows the moved entity, and the app is told when a grab starts, moves, ends or is canceled.
- **visionOS head pose (`XRHeadTrackingSource`):** supplies the head pose for lazy follow, `faceUser`, and orbit target `"head"` while the app has an open `ImmersiveSpace`.
- **visionOS planes (`XRPlaneDetectionSource`):** supplies the floors, tables, and walls that visionOS detects as `TrackedPlane` values, for hit tests, detections, and AI scene context.
- **visionOS world anchors (`XRWorldAnchorSource`):** keeps a model at the same place in the room when the app is opened again.
- **Attachment frames in GLB for tagged objects:** Objects with a `userData.semanticId` now export their geometry's named attachment frames (for example a conveyor's `infeed` and `outfeed`) to `node.extras.frames`. Untagged objects are unchanged: their geometry frames stay author-time only.
- **Prefab renderers (experimental):** `PrefabView` on web (`three-live/prefabs`) and `PrefabRenderer` on Android and iOS draw many copies of a few models at positions you pass each frame. They are separate from `<three-live>`, and their API may change. See [`docs/prefabs.md`](docs/prefabs.md).
- **Robotics (`three-live/robotics`):**
  - Opt-in web plugin (`three-live/robotics`, `three-live-robotics.min.js`) to display, inspect, and articulate URDF and MuJoCo MJCF robots in `<three-live>` (including live WebXR AR), with `robotics-ui`, `robotics-frames`, `setRobotJoint()` / `setRobotJoints()`, `getRobotFramePose()`, and zero bytes added to base bundles.
  - Optional `three-live-urdf` (URDF → self-contained GLB, no ROS required) and `robotics/converter/python/mjcf_to_glb.py` (MuJoCo MJCF → GLB) converters, plus `three-live-cli render --joints` for headless posed renders and an interactive SO-101 6-DOF arm demo (`examples/robotics/so101.html`).
  - Shared Rust kinematics core (`robotics/core`) with native `:robotics:android` (`ThreeLiveRoboticsController`) and `ThreeLiveRobotics` SwiftPM wrappers (built from source in this repository; not published separately yet). See [`docs/robotics.md`](docs/robotics.md).
- **Opt-in shared Rust simulation core on mobile:** Android and iOS can run scene simulations on the shared Rust core via `XRSimWorld.useRustCore` (off by default; scenes with steering agents, spawners, or similar features stay on Kotlin/Swift automatically).
- **Optional Rapier simulation package (experimental):** New standalone `simulation/` package (`three-live-sim-core` on Rapier) with a fixed 60 Hz clock, deterministic replay across platforms, and reachability inspection (`inspect`), packaged for web (WASM), Android, and iOS via `simulation/build.sh`. Separate from Three-Live and not published yet. See [`simulation/README.md`](simulation/README.md).
- **Real AR in native Studio apps (Android, iOS):** "View in AR" starts ARCore or ARKit directly inside the Android and iOS Studio apps with a placement hint and Exit AR button.
- **Edit demos and standalone scenes in Studio:** The local bridge can edit demo and standalone scenes in an isolated scratch copy.
- **Studio Home navigation & examples polish:** Clicking the Studio logo returns to Studio Home with an unsaved-edit confirmation and a Resume chip (replaying Tier-1 patches and preserving mobile camera/FOV). The examples landing page adds a 3-way cycling light/dark/system theme button and three new unfeatured showcase scenes (`guest_house.js`, `robot_arm.js`, `protein.js`).

### Changed

- **Android 8 is now the minimum (API 26).** Android 7 can't use the faster native calls that Three-Live is moving to.
- **Android build toolchain & Kotlin 1.9 compatibility:** Upgraded to Gradle 8.14.3, AGP 8.13.0, and Kotlin 2.1.20. The nine existing Android libraries continue targeting Kotlin 1.9 so Kotlin 1.9 apps can keep using them (`android-scenecore` requires Kotlin 2.1).
- **Agent gym and `three-live-cli sim` match phones:** rigid bodies, joints, characters, and trigger zones now run on the code that the mobile apps are moving to. Characters speed up and slow down smoothly, zones use their own `size` and `radius` instead of the mesh, and zones also report exits and bodies other than the character. Scenes with agents, health, spawners, or objectives work as before.
- **`--batch-static` merges parts of tagged objects:** Objects with an `extras.semanticId` used to be skipped entirely. Their static parts now merge within each object, and the merged mesh keeps the `semanticId` and `semanticType`, so picking it still identifies the object. Parts never merge across two tagged objects. `--batch-static=preserve-ids` still leaves tagged objects alone.
- **Meshopt decoding in Rust on mobile:** Android and iOS now decode `EXT_meshopt_compression` buffers in Rust by default (`MeshoptDecoder`).
- **Progressive quality ramp & GPU efficiency (Web, Studio):** Studio uses a frame-time-gated progressive quality ramp with a fast Stage 0 reveal (preserving the Stage 0 local-light cap and ramping only shader-stable passes). Web and Studio disable MSAA on low/fallback tiers, pause auto-exposure in low/safe mode, and keep adaptive DPR active in safe mode.

### Fixed

- **Behaviors run in `RealityView` (iOS, visionOS):** `XRLiveRealityKitSession.start()` now steps every frame when it's called before the model joins a scene, as in a `RealityView` `make` closure. Before, it never stepped.
- **visionOS hand tracking can be restarted:** calling `start()` on `XRHandTrackingSource` after `stop()` no longer stops the app.
- **Semantic IDs survive GLB reload:** Loading a GLB back into Three.js (`compileToThree` / the scene hydrator) no longer replaces an authored `userData.semanticId` with the node name. The name is still used when a node has no `semanticId`.
- **Moving nested nodes (iOS, visionOS):** a node placed exactly at its parent's origin now moves in the right direction when the parent is rotated, and no longer moves twice when the parent moves.
- **Published TypeScript declarations (`dist/types/`):** Emitted declaration files for published `.d.ts` entries, deduplicated `three-live-viewer.bundler.d.mts`, and removed stale or broken declarations (now verified with `skipLibCheck: false` by an external npm tarball consumer check in CI and release).
- **Web component upgrade timing & section planes (Web):** Deferred static `<three-live>` ESM upgrade until `registerRenderer()` runs, and fixed an infinite `MutationObserver` loop in `SectionController`.
- **WebGPU recovery & viewport sizing (Web, Studio):** Recovers from `GPUDevice` loss, handles WebGPU init/render errors on a locked canvas, steps down quality after context loss, resyncs stale viewport sizes, and clears the zero-state backdrop.
- **Directional shadow accuracy (Web, Android, iOS):** Tightened directional shadow light-space AABB frustums and added hardware slope-scaled depth bias (plus 2-cascade stabilized CSM on large Android Filament scenes) to eliminate grazing-angle shadow acne while preserving under-eave contact shadows.
- **Domain kit `boundingBox` & docs:** `architecture`, `industrial`, `mechanical`, and `science` kits now emit `THREE.Box3` `boundingBox` properties on their geometries. Updated Android Kotlin examples, documented the native visionOS and Android XR headset bridges, and corrected `gearMeshDistance`, `README.md` gear rotation axis, `meshclick` tuple, `nodesByName` / slider prelude, `canActivateAR`, and `ThreeLiveAssets` docs.
- **iOS meshopt 16-bit colors:** Invalid 16-bit meshopt color buffers now decode the same way as web and Android.
- **Studio UI & iOS touch gestures:** Unmounted the loading curtain once loaded so iOS 3D viewports receive touch gestures; inset the 3D viewport clear of the drawer and sheet; restored Leave dialog clicks and skipped the unsaved prompt on clean URL scripts; kept same-site Three-Live links in the same tab; scaled toast durations by length and refined the loading spinner and fade.
- **XR input handling (Web):** Kept one primary input source per hand per frame, let visible occluders (not just colliders) block near-touch taps, stopped a second hand or pointer from stealing an active paint stroke, and expired touch look-back history in wall-clock time while stepping is paused.

## [2.2.2] - 2026-12-31

### Fixed

- **Android libraries on JitPack:** `com.github.google.three-live:*:v2.2.1` was built without its native code and doesn't work. Use `v2.2.2`. JitPack builds now fail when the native code is missing.
- **Shadows under eaves and overhangs (Web):** low sun no longer leaks light under them.

## [2.2.1] - 2026-12-31

### Fixed

- **Android libraries on JitPack:** 2.2.0 failed to build there, so `com.github.google.three-live:*:v2.2.0` doesn't exist. Use `v2.2.1`. The compiled shaders are now part of the repository, so building the Android libraries no longer downloads Filament's shader compiler. Nothing else changed in the engine.

## [2.2.0] - 2026-12-30

### Added

- **Live AR in iOS apps:** `XRArPlacementController` places a scene in the room with ARKit: Apple's surface guide, tap to place, drag to move, pinch to scale, twist to turn, and lighting from the camera. Taps and physics keep working in AR. The SwiftUI example app uses it for its View in AR button.
- **Live AR in Android apps (`:arcore`):** `ThreeLiveArSession` shows a Filament-rendered scene in the room with ARCore: live camera, tap to place, drag to move, pinch to scale, twist to turn, and lighting that follows the room. Taps and physics keep working in AR. Needs Android 8.1 and the `CAMERA` permission. The Compose example app uses it for its View in AR button.
- **Ballpit demo in Studio, with scene physics on web:** Outside an XR session, `physics: 'dynamic'` objects on web now land on the scene's own floor and props, and tapping tosses them: tap an object to toss it, or anything else to toss them all. This matches the existing Android and iOS behavior. Ballpit replaces Pagoda on Studio's start screen; Pagoda still opens with `?demo=pagoda`.
- **New Studio XR tab:** One main button for your device: View in AR on a phone, Open on your phone (a QR code) on a desktop, and Enter AR or VR on a headset. On desktop, Show in a room places the scene in a living room at real size. The session mode, simulator, and shared room controls are gone from Studio; the `<three-live>` attributes remain.
- **Orbit keyboard controls:** `W`/`S` move closer and farther, `A`/`D` and `Q`/`E` pan, and `Shift` plus the arrow keys pan. Browser shortcuts such as `Cmd+Shift+R` no longer move the camera.

### Changed

- **Materials are single-sided by default:** scenes that relied on seeing the back of a surface need `side: THREE.DoubleSide`, as in Three.js.
- **Tapping a physics object tosses only that object.** Before, its neighbours jumped too. A finger tap that just misses a small object counts for the nearest one, including one that was moving when the finger landed. Tapping anything else still tosses them all.

### Fixed

- **Slow first load no longer fails as a script timeout (Web):** The 3-second script limit now starts after the engine has loaded, so a first visit on a phone or slow connection doesn't stop with `SECURITY_3D_SANDBOX_TIMEOUT_MS`. The engine gets 60 seconds to load.
- **AR in Chrome on iPhone (Web):** Chrome, Edge, Firefox, and the Google app on iOS now open Apple's AR Quick Look. They don't report support for it, so AR failed with "requires an iOS or Android device".
- **Taps in AR on Android (Web):** Tapping an object in AR now selects it. Chrome sends screen taps with placeholder gamepad buttons, and they were ignored. Placing the model and finishing a drag, pinch, or twist no longer count as taps.
- **Studio panels update on phones:** The XR tab was blank on phones, and the exposure Auto and View code buttons didn't change. The desktop and phone panels shared element ids, so only the desktop copy updated.
- **Vertical drags orbit in Studio (Web):** On touch screens they were treated as page scrolling.
- **Studio's AR button is reachable on phones (Web):** It sits above the controls instead of behind them, and says what to do when the browser reports that AR isn't available.
- **Room preview (Studio):** "Show in a room" no longer leaves the thin edges of door and window openings standing as dark posts.
- **Leaving AR (Web):** the 3D view comes back when an AR or VR session ends on a `renderer="webgpu"` viewer; before, it stayed blank until the page was reloaded.
- **WebXR sessions show the scene (Web):** AR and VR sessions now draw into the headset or phone framebuffer; before, every frame went to the page canvas instead. A `renderer="webgpu"` viewer switches to WebGL when a session starts and returns to WebGPU when it ends, so normal viewing stays on WebGPU.
- **Phone AR touch (Web):** Tapping an object in AR selects it, and only a real drag moves the placed model, following the finger.
- **Scene physics in AR (Web):** Dynamic objects land on the scene's own floor and props in AR, matching Android and iOS. `xr-depth="occlusion-physics"` still uses the real room.
- **Taps pass through `pointerEvents: 'none'` objects** on web, iOS, and Android, and hit what is behind them.
- **AR on Android stays put when tracking drops:** covering the camera for a moment no longer makes the placed model jump.
- **Grabs in AR (Web):** a grabbed object stays with the hand after the scene is placed, and is let go when hand input is lost.

### Removed

-   The standalone Spatial XR page (`/xr/`). Its address now opens Studio:
    links that carry a scene still open that scene, and all others open the
    Ballpit demo. Studio's XR tab covers AR and headsets.

## [2.1.0] - 2026-12-28

### Breaking Changes

- **`goToBookmark` defaults to instant cut & drops `instant` parameter (Web, Android, iOS):** Aligned `goToBookmark` across Web, Android, and iOS on a single `duration` knob whose default is `0` (instant cut rather than a straight-line glide, avoiding wall/floor clipping and delayed reflection-probe/exposure settling). Positive finite durations glide clamped to `[0.05, 4.0]` seconds; omitted, non-finite, or `<= 0` durations cut immediately. Removed the redundant `instant` option on Web and `instant` parameter on Android/iOS `WalkthroughController.goToBookmark` (#490).

### Added

- **Screen-space directional contact shadows (WebGL2 & WebGPU):** Added opt-in `screen-space-contact-shadows` / `screenSpaceContactShadows` ray-marched contact shadow pass over GTAO depth across WebGL2 and WebGPU, tightened auto-AO radius caps, and wired Studio AO parity (#453, #454).
- **Per-room reflection probes, dual additive lightmaps & solar lightmap mood inference (Web, Rust, Android, iOS):** Added cross-platform `extras.xr.reflectionProbes` parallax-corrected per-room IBL probes (#483), dual additive `extras.xr.lightMapElectric` lightmaps separating sky-ambient and electric lighting (#484), and shared solar-elevation `lightMapMoods` inference when scrubbing numeric `time-of-day` (#495).
- **Vertical lens shift, cutaway toggle, hidden meshes & bookmark optics (Web, Android, iOS, Studio):** Added architectural vertical lens shift, cutaway toggling, Layers hide/unhide & solo restoration, hidden-mesh state, and bookmark optics across Web, Android, iOS, and Studio (#448, #458).
- **Opt-in `three-live/extra-model` & `three-live/full-webgpu` bundles:** Shipped standalone opt-in `three-live/extra-model` plugin with isolated parity specs (#474) and the `three-live/full-webgpu` single bundle with deferred pixel-ratio sync and live renderer-switch rehydration (#425, #426).
- **Three-Live Studio (Web, Android, iOS & Local Bridge):**
  - **Photo Live Viewfinder, AI Photoreal Render & local Blender Cycles stills:** Added Live Viewfinder photo mode with 4:3 / 3:4 framing, 1-click AI Auto-frame, deterministic Frame popover with lens presets & Auto tilt-to-shift Level 90°, AI Photoreal Render with split-compare & post-render tweaks, and on-demand Blender Cycles still rendering via the local bridge (#441, #447, #456, #457, #459, #460, #461, #463, #485, #486, #487).
  - **Create/Replace workflow & zero-state text-to-3D Prompt tab:** Added the unified Create tile & 3-mode Create/Replace dialog including the **Prompt ✦** tab for text-to-3D from zero state, multi-image/PDF Direct API builds, Scene Script modal, visual zero-state demo gallery, and hidden zero-state dock (#451, #467, #470, #477, #478).
  - **Standalone `.studio.json` sidecars, deep links & History/Undo:** Auto-load `<stem>.studio.json` (and optional `?config=`) for standalone URLs across Web/Android/iOS, wired `exposure="auto"` and sidecar bounds, added URL deep links, and replaced the versions strip with History dropdown + parent-aware Undo (#433, #440, #462, #475, #481).
  - **Bridge, agent tooling & mobile Studio parity:** Wired Tier 1 no-recompile fast-patch routing, Antigravity runner, PNA CORS, live file watch, MCP camera/capture relay, and native iOS/Android Studio host functions (#415, #416, #432, #435, #437, #445, #457).
- **Architecture skill & verification views:** Added the layered `three-live-architecture` skill, Pacific ADU sample sheets, `checkPocketCavity`, shadow-free glazing split, `back`/`left`/`sectionBox` CLI views, and indoor/outdoor wall material audit (#468, #469, #482).

### Performance

- **Lighting, exposure & GPU efficiency:** Eliminated WebGPU daylight pipeline rebuilds and Dusk shader recompiles / redundant local shadow bakes (#414, #492), deferred reflection probes and exposure metering during camera motion (#488), deduped WebGPU lightmap clones & reused persistent env nodes with fixed probe light-pooling (#489), added perceptual & lit-volume-aware `LocalLightPool` scoring across all 4 platforms (#431), and kept quarter-res AO at adaptive Tiers 2–3 with smooth intensity ramps (#428).
- **Viewer Slim Tier 3:** Moved LRU cache, adaptive quality, extra-model, section-plane, and raw-image behind registry hosts to keep `three-live-viewer` lean (#466).

### Fixed

- **Daylight, solar moods & procedural materials (Web, Rust, Android, iOS):** Preserved explicit `timeOfDayEvent` / `time_of_day_event` alongside numeric `timeOfDay` in all four mood parsers (#479), skipped `glassEnvAttenuation` for opaque metals with explicit `envMapIntensity` (#480), preserved ground-hemisphere hue in `neutralizeSkyRgb` (#491), and calibrated default relief across 18 procedural presets (#417).
- **WebGPU, mobile & export fidelity:** Fixed WebGPU HDR bloom targets, section caps, selection/outline parity, and async canvas readback (#434, #439, #455, #472); fixed iOS/Android `OrbitCameraState` reset on scene switch, Tape Measure picking/overlays, and Explode leader bounds (#438, #442, #446); fixed repeated camera attribute writes (#473), USDZ `ThreeEngine.generateUSDZ` guards & `exportToGltf` ArrayBuffer normalization (#464, #465), missing kit catalog thumbnails (#424), and Android `shareLink` executor (#471).
- **Release pipeline & docs:** Switched npm and crates.io publishing to OIDC Trusted Publishing and waited for npm propagation before Official MCP Registry publish (#494, #496); consolidated examples into zero-Aether quickstarts & Studio and cleaned up stale `<xr-live>` references (#418, #422, #423, #429).

--------------------------------------------------------------------------------

## [2.0.1] - 2026-12-20

### Changed

- **Unified `selected-meshes` API & `selectedNodeIndices` (breaking cleanup prior to v2.0 announcement):** Collapsed the singular `selected-mesh` / `selectedMesh` / `setSelectedMesh` / `getSelectedMesh` API into a single plural `selected-meshes` / `selectedMeshes` (`string[]`) / `setSelectedMeshes` / `getSelectedMeshes` surface across Web, Android, and iOS. The `selected-meshes` attribute accepts either a single literal mesh name (preserving spaces and commas) or a JSON array of strings when trimmed text starts with `[` (capped at 50 deduplicated entries, round-tripping literal `[...]` names via JSON). Replaced `selectedNodeIndex` with `selectedNodeIndices: Set<Int>` in Android `XRSpatialFeatures` and iOS `XRSpatialRealityKitFeatures`, added `parseSelectedMeshes` and `resolveSelectedNodeIndices` on `XRLiveRuntimeSession` (Android/iOS), updated `spatial-measure` `showOnSelect` and AI selection plugins, and pointed `docs/parity.json` (`attr:selected-meshes`) to real Android/iOS unit tests (#410).

### Added

- **Three-Live Studio (Web MVP, `apps/studio/`):** Added an isolated, generic AetherUX web app and zero-dependency local Node.js bridge/CLI (`GET /health`, `GET /project`, `POST /project/files`, `POST /edit` + `GET /edit/:id/stream` SSE replay/stream, `POST /versions/:id/restore`) with metadata-driven HUD controls (`Layers`, `Walk` + `FOV`, `Sun ▾`, `Checks`, `Exports`), optional `studio.json` / CLI camera framing, loading curtain with deferred post-processing until `load`, `autoplay={false}` default, single/multi-select UX with `Escape`/empty-canvas clear, and scoped CI (`.github/workflows/studio.yml`) (#409).

### Fixed

- **Daylight night-side lighting & shadows (Web, Rust, iOS, Android):** Removed the synthetic 180-degree opposite-azimuth moonlight directional light and night sky-dome disc below `-4°`, projected `lightDirection` onto the horizon when below, and gated directional light visibility and shadow casting on `sunIntensity > 1e-4` so dusk/night scenes stay free of phantom shadows (also raised Android Gradle CI heap from `2g` to `4g`) (#408).
- **Calibrated daylight IBL on opaque metals (Web, Rust, iOS, Android):** Restricted the `dielecEnv` bare-metal IBL boost to studio lighting (`daylightAmbient == null`) and stopped passing `WEB_DAYLIGHT_PMREM_ENV_SCALE` during Web daylight PMREM bakes, keeping opaque metals calibrated with dielectrics and avoiding per-material shader recompiles (#407).

--------------------------------------------------------------------------------

## [2.0.0] - 2026-12-18

### Performance

-   **Single-compile accepted AI edits on iOS & Android:** `ThreeEngine::execute_and_compile_glb` evaluates accepted scripts once and returns both the validation `SceneGraph` and a byte-identical GLB. `ai_call` `validate` / `image_validate` accept `{compile: true, bakeAnimations}` and return base64 `glb` + `glbBytes` (omitted above 8 MiB via `glbOmitted`) guarded by `texturePackToken` (plus a new `texture_pack_token` op); iOS `AIEditor` and Android `ThreeLiveAIEditor` expose optional `applyCompiledScene` to reuse the compiled GLB only when code, options, and texture pack are unchanged.

-   **Procedural preset pixel cache for fresh sandbox workers (default on):** each `ThreeLiveSandbox` session and `<three-live>` element keeps a 64 MiB LRU (capped at 256 MiB; 32 MiB MRU-first injected per compile) of synthesized `THREE.ProceduralTexture` presets. Every compile still gets a brand-new worker; the host never accepts raw pixels from an untrusted worker. After `DONE`, workers report only build-versioned recipe keys (misses for filling, hits for real LRU recency), and a fresh trusted `PRESET_FILL` worker (no user script, no domain kits, canonical key check) synthesizes missing entries off the critical path (max 1 fill in flight per cache, bounded by 128 keys / 64 MiB / timeout, generation-guarded). Later fresh workers receive structured-cloned disposable copies in closure-private state (never on `__THREE_LIVE_REGISTRY__`; locked bootstrap hooks; private `Uint8ClampedArray` per canvas), and native preset hooks are gated off in browser builds. Outputs are byte-identical with or without the cache, AI edit dry runs share the element cache, and iframe sandboxes relay injection and key-only reports (running trusted fills on the host when `Worker` is available). Opt out with `proceduralCache: false` / `procedural-cache="off"` (recommended when sharing a sandbox across mutually distrusting tenants, due to the hit/miss timing side channel); clear with `clearProceduralCache()` (also on `dispose()`, or after a microtask on element disconnect so DOM reparenting preserves the cache). New `createProceduralPresetCache({maxBytes, maxInjectBytes})` (with `flush()`) and `presetCache` runner option.
-   **Zero-rasterize deferred procedural presets:** with `proceduralTextures: 'defer'` (`ThreeLiveSandbox` / `ScriptRunner` option, `<three-live procedural-textures="defer">` incl. the AI edit dry run, Boa and Node compilers via `--procedural-textures defer`) or per preset `THREE.ProceduralTexture.<preset>({deferred: true})`, `makePreset()` no longer runs full-res `presetPixels()`: textures carry the recipe and synthesize pixels lazily on first real access, and fallback averages shade only the existing stride lattice (bit-identical, tolerance 0). Deferred and embedded GLBs are byte-identical to before (golden hashes). Node CLI 31-preset defer: 2.5 s → 0.41 s; Boa: 2.27 s → 1.89 s. `SceneQuotaValidator` no longer PNG-encodes `CanvasTexture`s just to count them. Warm compiler realms start a new procedural run epoch per compile (Texture objects are never shared across scripts) and keep preset pixels in a private 64 MiB LRU; one-shot runs drop them after copy-out.

### Breaking Changes & Migration

- **`xr-live` package and `<xr-live>` element removed — folded into opt-in `three-live` plugins:**
  Spatial WebXR, sensors, spatial traits, simulation, and WebGPU Gaussian splatting now attach directly to `<three-live>` (or `<model-viewer>`). `<xr-anchor>` is unchanged (registered by `three-live/xr-engine`).

  | v1.x (`xr-live`) | v2.0 (`three-live`) |
  | --- | --- |
  | `<xr-live>` | `<three-live>` |
  | `XRLiveElement` | `ThreeLiveElement` + `getXRHostController(el)` |
  | `xr-live` (`xr-live.min.js`) | `three-live` + `three-live/xr-engine` (`three-live.min.js` + `three-live-xr.min.js`) |
  | `xr-live-viewer.min.js` | `three-live-viewer.min.js` + `three-live-xr.min.js` |
  | `xr-live-full.min.js` | `three-live-full.min.js` + `three-live-xr.min.js` (+ needed `xr-sensors` / `spatial` / `sim` / `splat-webgpu` plugins) |
  | `xr-live/sensors` (`xr-live-sensors.min.js`) | `three-live/xr-sensors` (`three-live-xr-sensors.min.js`) |
  | `xr-live/spatial` (`xr-live-spatial.min.js`) | `three-live/spatial` (`three-live-spatial.min.js`) |
  | `xr-live/sim` (`xr-live-sim.min.js`) | `three-live/sim` (`three-live-sim.min.js`) |
  | `xr-live/webgpu` (`xr-live-webgpu.min.js`) | `three-live/splat-webgpu` (`three-live-splat-webgpu.min.js`) alongside `three-live/webgpu` |

- **Real Three.js r187 runtime (`ThreeJsView`) & Shadow DOM:** Retired the custom `ThreeView` renderer, headless Three.js shim, and legacy WebGL2/WebGPU shader plugins in favor of real Three.js r187 (`three-live/view` now exports `ThreeJsView`). `<three-live>` internals now render inside Shadow DOM — migrate light-DOM CSS selectors to `::part()` and `<slot>`.
- **`<model-viewer>` standard camera & animation defaults (Web, iOS, Android):**
  - `camera-orbit` `phi` is now the polar angle from `+Y` (`90deg` = level) on iOS/Android as well as Web; migrate mobile orbit strings with `polar = 90 − elevation` (and swap min/max phi limits).
  - Defaults match `<model-viewer>`: `camera-orbit="0deg 75deg 105%"`, `field-of-view` `30deg` clamped to `[12deg, 30deg]` (set `max-field-of-view` for wider views), `rotation-per-second="auto"` (`π/32` rad/s) pivoting about `camera-target`, and `animation-crossfade-duration="300"` ms (set `0` for instant switches).
- **Removed `three-live/kits/electronics` (`THREE.Electronics`):** Export glTF 2.0 from external EDA tools (e.g., tscircuit, KiCad) and splice via `userData.asset` + `AssetResolver` or CLI `--asset-dir` (see [`docs/third-party-plugins.md`](docs/third-party-plugins.md)).
- **Pluggable Layer 4 compiler kits:** `three-live/compiler-bundle` no longer statically bundles domain kits (register via `registerCompilerExtension` or `three-live/kits`; the Rust compiler lazy-loads kits per namespace).
- **`kit-architecture` pocket door default:** `DoorGeometry` with `operation: 'pocket'` now defaults to `handle: 'edge-pull'` (pass `handle: 'pull'` for the v1.5 default).
- **Lean `three-live-viewer` plugin pairing:** Mirrors, postprocessing, daylight/moods/lightmaps/light-pool, `KHR_animation_pointer`/animated USDZ, interactivity hover/TRS sync, and deferred procedural hydration live in opt-in plugins (`three-live/{mirrors,postprocessing,lighting,animation,interactivity,procedural}`; already included in `three-live`, `three-live-webgpu`, and `three-live-full`). Keep plugin bundles on the same release as `three-live-viewer`.
- **Binary GLB texture storage:** Compiled GLBs store textures in binary `bufferView`s (glTF 2.0 §3.10.5) instead of JSON `data:` URIs.
- **Native `SceneEditor` (iOS & Android) now matches Web `three-live/edits`:** `replace` attaches the full replacement subtree (textures included) under the target (which keeps its name and transform and drops its mesh) instead of grafting only the first mesh; constraints are graded on world-space subtree bounds with relative `preserve*` tolerances; the base/replacement extension allowlists now reject `KHR_draco_mesh_compression`, `KHR_texture_basisu`, `EXT_texture_webp`, `MOZ_lightmap`, and meshless/meshopt/sparse replacements (as on Web); error messages match Web (Swift no longer throws `targetNotFound` / `ambiguousTarget` / `invalidGlb`; Android throws `SceneEditException`); replacement roots must be valid node indices; and `previewNodeEdit` no longer publishes a model when a constraint fails. `target` stays a non-optional `String` and Kotlin constructors keep `@JvmOverloads`.
- **Native `SceneEditOp.compact` / `COMPACT` (receipt-only):** exhaustive Swift `switch` / Kotlin `when` expressions over `SceneEditOp` need a `default` / `else`; new trailing `targets` / `reclaimedBytes` properties change Kotlin data-class `copy(...)` JVM signatures (recompile Kotlin callers; `@JvmOverloads` constructors stay compatible). Append/remove previews may renumber indices via auto-compaction (pass `autoCompact: false` / `.disabled` to keep them stable).
- **Hydration honors explicit empty scenes:** `three-hydrate` and the XR simulation only use parentless-node fallbacks when a document has no scene node list, so detached or removed nodes never render or spawn physics bodies.

### Added

- **WebGPU & `<model-viewer>` v4.4 drop-in parity:**
  - Opt-in `three-live/webgpu` bundle (`WebGPURenderer` with native `three/tsl` materials, GTAO, contact shadows, planar mirrors, and `three-live/interactivity`) and `three-live/viewer/bundler` ESM entry.
  - Full `<model-viewer>` v4.4 parity: `neutral`/`legacy` studio IBL, UltraHDR gainmap environments, `<extra-model>`, `Model`/`Material`/`TextureInfo`/`Sampler`/`Image` scene-graph APIs with all 9 Khronos PBR Next extensions and variant authoring, `@google/model-viewer-effects` compatibility, `calc()`/`env(window-scroll-y)`, `orientation`/`scale`/`skybox-height`, surface-pinned hotspots, multi-clip animation blending, Quick Look USDZ `prepareUSDZ()`, and automated golden/Mocha parity CI.
- **Renderer-independent sandbox & R3F (`three-live/sandbox`, `three-live/sandbox/{edits,ai}`, `three-live/r3f`):** Compile untrusted or AI-generated scripts in a Worker/iframe sandbox and hydrate directly into any host Three.js scene or React Three Fiber `<Canvas>` with structured transfer and raw RGBA8 texture handoff.
- **Scene edit `append` / `remove` ops (Web `three-live/edits` + `three-live/sandbox/edits`, iOS & Android `SceneEditor`):** `SceneEditOptions` is a discriminated union on `op: 'replace' | 'append' | 'remove'` (default `'replace'`). `append` splices a compiled delta under `parent` with an optional `transform` (TRS or affine `matrix`; shearing compositions rejected) without reindexing existing nodes/meshes/materials/accessors, so `--batch-static=preserve-ids` GLBs keep interactivity/animation/light/LOD references and baked AO (~20× faster than recompiling a full house). `remove` detaches named subtrees and fails closed on skinned, instanced, LOD, animated, `KHR_animation_pointer`, or `KHR_interactivity`-referenced nodes. Name collisions and ignored options warn; outputs are capped at `64 MiB` BIN / `4 MiB` JSON. Shared goldens (`testdata/golden/scene_edits/`, regenerate with `UPDATE_GOLDEN=1 npm test`) hold Web, Swift, and Kotlin to identical results; `three-live-edits.min.js` / `three-live-sandbox-edits.min.js` budgets are `< 13 KB gz`.
- **Scene compaction, native multi-target edits & appended-name warnings (Web `three-live/edits` + `three-live/sandbox/edits`, iOS & Android `SceneEditor`):** `compactSceneDocument(glb)` and `SceneEditor.compact()` (`el.compactScene()`) drop scene-unreachable nodes and the resources/BIN bytes only they used through the shared `replace` compaction pass (every index, pointer, LOD, light, variant, instancing, and meshopt reference remapped; unprovable references fail closed with a `Compaction skipped: …` warning; inputs are never mutated). `append` / `remove` previews auto-compact once ≥ 4 MiB or ≥ 25% of the BIN is reclaimable (`autoCompact: false | {minWastedBytes, minWastedRatio}`, `SceneEditAutoCompact` natively; a cheap upper-bound check skips the full pass otherwise); undo stays byte-exact. iOS/Android `SceneEditOptions` gain `targets` (multi-target replace/remove, Web parity), and append warns about duplicate names inside the appended subtree. Edits bundle budgets `< 14 KB gz`.
- **New & expanded domain kits (Web, Rust, iOS, Android):**
  - **`THREE.Interior` (`three-live/kits/interior`):** cabinetry runs, countertops, sinks/faucets, baths, dual-head/wet-room showers, appliances, lighting fixtures with auto `xr.lighting`, standalone planar mirrors, and LED floating shelves.
  - **`THREE.Landscape` (`three-live/kits/landscape`):** seeded `TreeGeometry`/`createTree` (6 habits, diameter-aware trunks, damped trunk wiggle, shared procedural bark with deterministic per-limb UV phase offsets, botanical palettes, bark AO), instanced `PlantGeometry`, `TerrainGeometry` + `radialSkirt`, retaining walls, paths, `DeckGeometry`, `GateGeometry`, and `doubleSided` shiplap `FenceGeometry`.
  - **`THREE.Furniture` (`three-live/kits/furniture`):** 12 grounded furniture constructors, composed dining/planter/lamp/credenza/nightstand rigs, and textile/leather presets.
  - **`THREE.Architecture` (`three-live/kits/architecture`):** `WallNetworkGeometry` (junction hubs, wrap corners, flush/round openings, elevation profiles), multi-flight/winder/sloped-underside stairs, `WallHandrailGeometry`, cable/pony-wall/glass/spindle railings, full-lite/bypass/trimless/flush-pocket/multi-panel sliders + `resolveDoorOrientation`, polygonal `SlabOptions`, and `createCeilingGroup` upward coves & stepped/beveled 1- & 2-tier **tray ceilings**.
  - **Composition & discoverability:** `THREE.Frames` snap sockets, `three-live/assets` `AssetResolver` + CLI `--asset-dir`, cross-platform `SemanticSceneDocument`, and auto-generated kit/attribute docs (`docs/three-live.md`, `llms*.txt`).
- **Compiler & authoring engine (real headless Three.js):** `rAF`/`AnimationMixer` export, morph targets + `KHR_animation_pointer` + USDZ BlendShapes, `SkinnedMesh` + `UsdSkel`, `OrbitControls`/`UnrealBloomPass`/loop-free GLSL→TSL lowering, callback tracer & restricted JS AST → `KHR_interactivity`, vertex animation baking, optional `--engine node` V8 backend, `CompilerLimits` / `el.sandboxLimits`, `TL110`–`TL310` diagnostics (incl. `TL308` coplanar z-fighting), world-space CLI/MCP `measure`, and first-class `.glb` pass-through in `convert` & `validate`.
- **Compression, batching, lightmaps & export:** `KHR_mesh_quantization` + `EXT_meshopt_compression` + offline `three-live/meshopt`, automatic RGB8/Gray8 PNG stripping & `--texture-format=png|jpeg|webp|ktx2`, `bufferView` coalescing & spatially-clustered `--batch-static`, `MOZ_lightmap` (`TEXCOORD_1` + `lightMapMoods`) & nearest-N local shadow lights, deferred procedural texture hydration (`--procedural-textures=defer`), supersampled `toBlob`/`toDataURL`, and standalone offline HTML export (`-o out.html --standalone`).
- **Physical daylight, solar study, fog & procedural materials:** Continuous elevation-driven solar lighting + NOAA/Spencer solar-event solver + live time/date scrubber (`solar-longitude`, `solar-tz`), declarative `xr.moods` & CLI `--mood`, procedural sky dome + neutral IBL + `fog="exp2"`, `world-metric` UVs (`uvOffsetMeters`, `uvRotationDeg`, `tileSizeMeters`), default `8×` anisotropy, and 24 procedural presets (adding `clapboard`, `shiplap`, `stucco`, `shingle`, `asphalt`, `soil`, `turf`, `bark`, packed cavity AO in `orm.R`, calmer defaults + optional knobs, C-ABI kernel #34).
- **Opt-in runtime plugins & 4-platform mobile parity:** `walkthrough` (gravity, crouch/auto-crouch, fly, click-to-glide, keyboard turning & configurable `keyBindings`, walkable filtering, single-row bookmarks with `target`/`eyePosition` ergonomics, `TL201`/`TL202` validation, and `Orbit → Walk` handoff), `layers`, `section` (solid poché caps), `explode`, `measure`, `mirrors` (Kooima off-axis, `maxBounces: 2`, WebGPU TSL, LRU RT eviction), `interactivity`, `postprocessing`, `lighting` (GTAO + `AOBaker`), `userData.xr.cutaway`, and `boundsIgnore`, paired with matching native iOS & Android controllers (Filament 1.75.1 native GTAO, `WalkthroughController`, `LayersController`, `SectionController`, `SceneEditor` GLB splicing, `AssetResolver`, bookmarks, Gaussian splats, `PlanarMirrorController`, `DaylightController`).
- **Multi-UV texture channels, `alphaTest` cutout & Voronoi bark parity:** `texture.channel` exports to glTF `texCoord` / `TEXCOORD_1`–`3` (with USDZ `PrimvarReader1`, Rust rasterizer `uv1`, and iOS/Android `TextureState.texCoord`), and `material.alphaTest` exports to glTF `alphaMode: 'MASK'` + clamped `alphaCutoff` across GLB, USDZ (`opacityThreshold`), Rust rasterizer/sim VM, and iOS RealityKit (`BLEND` retains precedence). Replaced lockstep bark furrows with a bit-identical JS/Rust stringy vertical-furrowed cap-lifted Voronoi `bark` preset and raised the bark cavity AO floor in `orm.R` from `0.28` to `0.50`.

### Changed

- **Runtime & compiler performance:** Added flat-array 8-bin SAH BVH acceleration for walkthrough collision and 5-ray mirror occlusion (Web/Rust/iOS/Android), demand-driven 0% idle GPU + offscreen pause, adaptive quality presets & ladder, `LocalLightPool`, WebGL context/model/PMREM LRU caches, `compileAsync` shader pre-warming, Tier 1–3 native Boa/USDZ/AO C-ABI kernels, lazy per-namespace kit loading, and build-time terser/private-mangling keeping `three-live-viewer` under the `<model-viewer>` bundle ceiling.
- **Texture & light export:** `KHR_texture_transform` export, `DataTexture` up to 2048 px via shared PNG encoding, and unconditional `KHR_lights_punctual` export with studio-light coordination.

### Fixed

- **Quantized & instanced runtime fidelity:** De-normalized `KHR_mesh_quantization` CPU primitives/bounds across walkthrough and plugins; raycasted `EXT_mesh_gpu_instancing` instances in walkthrough & CLI renders; spatially clustered `--batch-static` so distant props never form room-spanning colliders.
- **Lighting, shadows & interactivity:** Preserved glass and `extras.shadow.cast: false` across cutaway and variants; bounded PCF shadow `normalBias`; fixed `LocalLightPool` WebGPU per-render updates and forward/spot-cone scoring; eliminated daylight unshadowed sky-fill double-counting between procedural sky PMREM and analytical `HemisphereLight` on Web and the Rust software rasterizer (preserving bare-metal reflections and custom environment images); auto-muted authored fallback suns when physical daylight is active; aligned turntable authored lights and shadow frustums with the model; preserved `toggleAnimation` TRS across `toggleTransform` clicks; initialized `toggleTransform` from initial node pose; fixed `auto-open-doors` vs manual door clicks and click-to-open node picking.
- **Native validation parity & determinism:** Extracted the pre-serialization scene graph without running user interactivity callbacks before `animate(t)` baking (merging traced `TL116` / `KHR_interactivity` after serialization), removed residual target matrix mutations on `SpotLight`/`DirectionalLight`, and tightened `TL308` determinism.

--------------------------------------------------------------------------------

## [1.5.1] - 2026-11-20

### Fixed

- **Android JitPack publishing & Apple XCFrameworks:** Added `:mobile:android-runtime` and `:mobile:android-kernels` Maven Local publication steps to `jitpack.yml` so all 8 Android modules publish cleanly, and pinned `v1.5.1` `ThreeLiveCompiler` / `ThreeLiveKernels` XCFramework checksums.

--------------------------------------------------------------------------------

## [1.5.0] - 2026-11-20 (Beta)

### Changed

- **Secure-by-default capability-based security (`capabilities` / `ThreeLiveCapabilities` / `TL403`):** Sensitive capabilities (`network`, `remote_content`, `camera`, `microphone`, `sensors`, `storage`, `ai`, `external_handoff`) now default to disabled across Web (`CAPABILITIES_NONE`), Android, and iOS/visionOS/tvOS (in-memory `scripts` stay enabled on mobile). Author `userData.xr.*` traits fail closed without escalating permissions, emitting `three-capability-denied` / `CapabilityDeniedEvent`, and `three-live-cli validate` flags omitted capabilities with `TL403`.
- **TSL payload in `gltf.materials[i].extras.tsl`:** Replaced the `1.4.0` `extensions.GOOGLE_material_tsl` wrapper with standard glTF material `extras` across all platforms.
- **Self-contained XCFrameworks & static musl CLI:** Apple XCFrameworks export only explicit C ABI symbols (preventing Rust symbol collisions), and prebuilt Linux `three-live-cli` binaries link statically against musl.

### Added

- **Single-JS-Engine Host Integration (`ThreeCompilerBackend`, Boa-Free `kernels`, & `three-live-compiler-bundle.min.js`):** Split Android (`:runtime`, `:kernels`, `:compiler`) and SwiftPM (`ThreeLiveRuntime`, `ThreeLiveKernels`, `ThreeLiveCompilerNative`, `ThreeLiveCompiler`) so hosts with an existing JS VM can run `three-live/compiler-bundle` + 24 Boa-free C-ABI native kernels (`three_live_kernels.h`, `engine-requirements.json`) without linking a second JS engine.
- **Five A-la-Carte Parametric Domain Kits (`three-live-kit-*` & `three-live-kits.min.js`, 57 2-manifold constructors):** Opt-in `THREE.Mechanical`, `THREE.Architecture`, `THREE.Industrial`, `THREE.Science`, and `THREE.Electronics` kits with the Domain Kits Visual Catalog (`examples/kits/`, `docs/kits-gallery.md`).
- **3D CAD & Cutaways:** Added Bishop-frame `SweepGeometry`, `HelixGeometry`, 3D `extrudePath`, multi-profile `LoftGeometry`, and `PatternInstancer` in `three-live-cad`, plus core `<three-live section-plane>` cutaways.
- **Per-Vertex Colors & Multi-Material Meshes:** End-to-end `COLOR_0` / USDZ `primvars:displayColor` and `Material[]` + `BufferGeometry.groups` multi-primitive export across Web, USDZ, and Rust.
- **Optional Sub-Node Editing (`three-live/edits`):** Opt-in `SceneEditor` and `prepareSceneEdit` for targeted glTF subtree replacement with geometric/material constraint receipts and bounded undo.
- **tvOS 26 RealityKit & Closed-Loop Visual AI:** Added `tvos-arm64` XCFramework support and `ThreeLiveDemoTV` using `XRLiveRealityKitSession`, multi-turn visual refinement (`--visual-turns` / `visualTurns`), live playground AI editing, and the 3D/XR accessibility linter (`TL601`–`TL606`).

### Fixed

- Fixed WebGL2 dynamic mesh/spatial-slot PBR defaults and teleport arc colors, opaque-origin `file://` iframe fallback, flush multi-story shadow-caster normal bias, iOS `XRLiveRealityKitSession` outline shells, interior turntable framing, `FrontSide` culling, and 2-manifold edge cases in `THREE.Architecture`.

--------------------------------------------------------------------------------

## [1.4.0] - 2026-11-09 (Beta)

### Added

- **Loop-Free Node Materials (`three-live-tsl` / `THREE.TSL`):** Opt-in cross-platform procedural PBR shader graphs (`<= 128` SSA DAG nodes, `<= 16` uniforms, `TL501`–`TL504` diagnostics) compiling to WebGL2 GLSL, WebGPU WGSL, USDZ MaterialX, Android Filament, and the headless Rust rasterizer with zero-recompile `setMaterialUniform()`.
- **Multi-Light Depth Shadow Maps (`shadowMapsPlugin`):** Up to 4 directional/spot/point shadow casters with Vogel-disk PCF across WebGL2, WebGPU, Filament, RealityKit, and USDZ (`shadow-maps="auto|pcf|off"`).
- **Opt-in WebGPU Accelerators:** `three-live-webgpu` `GPURenderBundle` scene accelerator and `xr-live-webgpu` WGSL radix-sort Gaussian splatting accelerator with automatic WebGL2 fallback.
- **AI Scene Editing, Voice, Talk-to-Select, Image→Scene & AI PBR Textures:** Added `three-live-ai` (`editScene`, `undoEdit`, push-to-talk & realtime voice via `ai-realtime`/`gemini-live`, multi-select & local/model voice selection), `compileFromImage` with iOS RoomPlan & Android room-scan `AISpatialPriors`, reference-driven `render --reference` comparison sheets, and content-addressed AI PBR texture packs (`userData.xr.material.prompt`, 256–1024 px, `TL206`, CLI `textures bake` & MCP `three_live_bake_textures`) backed by a shared Rust core across Web, CLI/MCP, Android, and iOS.
- **Deterministic PBR Material Presets (`THREE.ProceduralTexture`):** 11 seamlessly tiling presets (`wood`, `marble`, `brick`, `concrete`, `brushedMetal`, `rust`, `leather`, `fabric`, `carbonFiber`, `checkerboard`, `grid`) with byte-identical JS and Rust kernels.
- **Closed-Loop Agent Gym (`three-live-cli gym` & MCP `three_live_gym_*`):** Deterministic step-by-step 60 Hz simulation harness (`reset` / `step` / `play`) with observations, rewards, events, and optional rendered frames.

### Changed

- **Warm JS engine reuse:** `sim`, `gym`, and `render --frames` reuse the thread's warm JS engine, cutting animated gym step latency from ~220 ms to ~18 ms.

### Fixed

- Fixed inline `<script type="text/three">` loading across `defer`/`type="module"`/`<head>` bundle orderings, cleared non-configurable top-level declarations between warm-engine compiles, and surfaced texture-quota overflows as `TL105` in `validate`/`render`.

--------------------------------------------------------------------------------

## [1.3.2] - 2026-11-08 (Beta)

### Added

-   **Shareable Playground Links & QR Codes (`#p=`, `#s=z:`):** The `/three/`
    and `/xr/` web playgrounds open scenes directly from the URL fragment:
    `#p=<preset>` for built-in and gallery scenes, and `#s=z:<payload>` for any
    scene script (raw DEFLATE, unpadded base64url; decoded client-side via
    `DecompressionStream('deflate-raw')` so scene code never touches a server).
    Added **🔗 Share**, a centered **📱 Run on phone** QR code modal, a persistent
    **Compiled in X ms** header badge, a 3-tab **Camera / Mesh / Spatial & AR**
    inspector, and **🏯 AI Pagoda** (`#p=pagoda`) and **🚜 AI Forklift Drill**
    (`#p=forklift`) gallery presets.
-   **Native Outputs Panel:** Live mesh count, `.glb` and `.usdz` byte sizes,
    and copyable Android (Kotlin), iOS (Swift), and Web HTML snippets for the
    active scene in `/three/`.
-   **`three-live-cli link` & `three_live_link` MCP Tool:** Validates a scene
    and returns a shareable playground URL (`#s=z:<deflate-base64url>`) plus a
    dependency-free ISO/IEC 18004 Model 2 QR code (UTF-8 half-block terminal
    rendering via `--qr` and vector SVG via MCP).
-   **USDZ Embedded Texture Packaging (`UsdUVTexture`):** Packages embedded
    `.glb` and procedural `THREE.DataTexture` images (PNG, JPEG, WebP) as
    64-byte-aligned entries inside `.usdz` archives and emits connected
    `UsdUVTexture` + `UsdPrimvarReader_float2` shader graphs on both Web and
    Rust compilers.
-   **60 Hz Temporal Simulation Harness (`three-live-cli sim` &
    `three_live_sim`):** Headless deterministic simulation runner stepping
    `KHR_interactivity`, `xr-live-sim` rigid-body physics, character
    controllers, and objectives with optional contact-sheet filmstrips.
-   **`Object3D` World-Transform Helpers & `defineModelViewer()`:** Added
    `getWorldPosition`, `getWorldQuaternion`, `getWorldScale`,
    `getWorldDirection`, `localToWorld`, `worldToLocal`,
    `Quaternion.identity()`, `defineModelViewer()` custom-element alias, and
    native partial-arc (`thetaStart`/`thetaLength`/`phiStart`/`phiLength`/`arc`)
    support across `CylinderGeometry`, `SphereGeometry`, `RingGeometry`,
    `CircleGeometry`, and `TorusGeometry`.

### Fixed

-   **XR Collect Game Drone Patrols:** Updated `Drone_Patrol` and `Drone_Chaser`
    routes so enemy drones circulate continuously around inner walls instead of
    stopping at the far corners.
-   **macOS Quick Look (`.usdz`) Button Label:** Clarified the desktop Safari AR
    button label and tooltip when downloading `.usdz` for Finder Quick Look.

--------------------------------------------------------------------------------

## [1.3.1] - 2026-11-07 (Beta)

### Added

-   **Built-In Model Context Protocol (MCP) Stdio Server
    (`three-live-cli mcp`)**: Added a zero-dependency JSON-RPC 2.0 MCP server in
    `compiler/src/mcp.rs` supporting both newline-delimited JSON and
    `Content-Length` framing for Claude Code, Cursor, Gemini CLI, Windsurf, and
    MCP Inspector
    (`claude mcp add three-live -- npx -y -p three-live three-live-cli mcp`):
    -   `three_live_validate` — Runs the Three.js compiler, schema checker, and
        3D spatial/frustum/grounding/collision linter (`TL100`–`TL402`).
    -   `three_live_render` — Renders headless 4-up orthographic/camera contact
        sheets (`quad`), single views, or temporal/turntable animations and
        returns native MCP `image/png` / `image/gif` base64 content blocks
        directly into vision-capable agent context windows.
    -   `three_live_convert` — Compiles Three.js / HTML / `.glb` to `.glb` or
        64-byte-aligned Apple `.usdz`.
    -   `three_live_sim` — Steps deterministic 60 Hz `KHR_interactivity` graphs,
        `xr-live-sim` rigid-body physics, character controllers, and objectives
        with optional keyframe filmstrips.
    -   Exposes `three-live://docs/authoring-guide` (`resources/read`) and
        `author_three_live_scene` (`prompts/get`), plus `server.json` (Official
        MCP Registry), `smithery.yaml`, and `.mcp.json`.
-   **Procedural `THREE.DataTexture` Support (`Web`, `Rust`, `GLB`, `USDZ`)**:
    Added `THREE.DataTexture` compilation (`RGBAFormat`, `RGBFormat`,
    `LuminanceFormat`, `RepeatWrapping` / `ClampToEdgeWrapping`), inline PNG
    data-URI serialization in `.glb`, `avgColor` material tinting in `.usdz`,
    and software rasterizer sampling in `three-live-cli render`.
-   **Distance-Based Level-of-Detail (`lod` / `THREE.LOD` / `MSFT_lod`)**: Added
    multi-tier distance switching with hysteresis, far-distance culling,
    automatic vertex-clustering mesh decimation (`decimateGeometry`), and
    `MSFT_lod` / `KHR_node_visibility` export across Web, Android
    (`LodController.kt`), iOS (`LodController.swift`), and the Rust compiler.
-   **3D Spatial Audio Emitters (`spatial-audio` / `KHR_audio_emitter`) & 60 Hz
    Rigid-Body Physics (`rigid-body`)**: Added 8 zero-asset ambient spatial loop
    presets, `KHR_audio_emitter` / USDZ `SpatialAudio` export, and deterministic
    60 Hz Sequential Impulse rigid-body dynamics across Android, iOS, and Web.
-   **Mobile-First Documentation & Animated Hero Showcase**: Redesigned
    `README.md` to lead with native Android (Google Filament & Jetpack XR
    SceneCore), iOS/visionOS (Apple RealityKit), and `three-live-cli` / MCP,
    with an animated 4-stage hero showcase GIF
    (`docs/assets/hero-showcase.gif`).

--------------------------------------------------------------------------------

## [1.3.0] - 2026-11-05 (Beta)

### Added

-   **Graduated from Developer Preview (Alpha) to Beta**: Stabilized the core
    TypeScript, Rust, Swift/RealityKit, and Kotlin/Android XR APIs across
    `three-live`, `xr-live`, and `three-live-compiler`.
-   **Zero-Install `npx three-live-cli` Launcher (`bin/three-live-cli.js`)**:
    Added `bin.three-live-cli` to `package.json` so AI coding agents and web
    developers can run `npx three-live-cli validate | render | sim` without a
    local Rust toolchain. Automatically locates local release/debug builds or
    downloads and caches the platform binary from GitHub Releases into
    `~/.cache/three-live/v<version>/`.
-   **Cross-Platform Visual Regression Golden Baselines**: Added perceptual RMSE
    and SSIM (`compareRmse`, `compareSsim` in `compiler/src/rasterizer.rs`) and
    deterministic golden assertions across `Orbital Spheres`, `Quantum Core`,
    `Architecture`, `CAD Flange` (`THREE.CSG`), and `Game Simulator` so Web,
    Android, and iOS presets stay pixel-aligned in CI.
-   **Canonical `userData` Trait Schema & JSON Schema Export (`xr-trait-schema`)**:
    Added a single typed validator (`validateTraits`) and JSON Schema 2020-12
    generator (`generateTraitJsonSchema`, `three-live-cli schema`) shared across
    Web (`xr-live`), Rust (`compiler/src/linter.rs`), Android (`XRSceneLoader`),
    and iOS (`RealityKitSceneLoader`), with typo suggestions (`collectable` ->
    `collectible`, ` anchor` -> `anchor`, ` exploded` -> `explode`) and dynamic
    node-name reference checks (`patrolTargets`, `followTarget`, `fleeTarget`).
-   **WebGL Context Loss Recovery & GPU Resource Disposal**:
    -   Added automatic `webglcontextlost` / `webglcontextrestored` handling on
        `WebGLRenderer` and `<three-live>` (pausing animation loops on loss,
        invalidating stale GPU state maps, and recompiling shaders/programs,
        textures, VAOs/VBOs, shadows, and post-processing targets on restore
        while dispatching `contextlost` / `contextrestored` `CustomEvent`s).
    -   Added `renderer.disposeScene(root)` and `renderer.getMemoryStats()` for
        deterministic GPU memory reclamation and leak auditing across repeated
        `<three-live>` and `ThreeLiveStudio` mount/unmount cycles.
-   **Native Rust Acceleration for Primitives & `THREE.CSG`**: Accelerated
    `PlaneGeometry`, `TorusGeometry`, and `THREE.CSG` (`subtract`, `union`,
    `intersect`) in the Rust/Boa compiler (`compiler/src/primitives.rs` and
    `compiler/src/csg.rs`), achieving up to 17.5x faster compilation on
    boolean-heavy CAD scenes (`39.2 ms` -> `2.24 ms`).

--------------------------------------------------------------------------------

## [1.2.4] - 2026-11-05

### Added

-   **AI-First Testing & Verification Toolkit (`three-live-cli`)**:
    -   `three-live-cli validate --json`: Headless JS scene execution with
        structured `TL1xx–TL4xx` diagnostics (`TL101` syntax error, `TL102`
        unknown `THREE.*` class with typo suggestions, `TL103` runtime error,
        `TL104` no visible geometry, `TL105` 250 ms execution ceiling, `TL201`
        unknown `xr-live-sim` trait, `TL202` missing `Player` character,
        `TL301–TL307` spatial/camera/overlap/floor linter warnings).
    -   `three-live-cli render`: Pure-Rust headless software rasterizer
        producing 4-up contact sheets (`--view=quad --grid --annotations` with
        Camera, Front +Z, Top +Y with frustum cone, and Iso 45° panels),
        time-stepped horizontal filmstrips (`--frames=N --duration=T`),
        interactive trigger verification (`--trigger-select=<node>`), and
        animated GIFs (`--output=out.gif`).
    -   `three-live-cli sim`: Headless `xr-live-sim` physics, AI steering, and
        CAD exploded-view step runner (`--actions`, `--snapshots`, `--json`)
        with full event trace logging (`onCollect`, `onDamage`, `onScoreChange`,
        `onWin`, `onLose`).

### Fixed

-   **Consistent counter-clockwise rotation (`Orbital Spheres`)**: Updated
    `Orbital Spheres` orbit speed to `-0.4` across Web, iOS, and Android presets
    so all demo scenes rotate counter-clockwise around `+Y`.
-   **Headless `THREE.CSG` & TypedArray performance in Boa**: Optimized
    `ShapeGeometry`, `ExtrudeGeometry`, `TextGeometry`, and chained
    `THREE.CSG.subtract` operations with direct typed-array population, YZ beam
    culling, and polygon caching.

--------------------------------------------------------------------------------

## [1.2.3] - 2026-11-04

### Fixed

-   **`EXT_meshopt_compression` is now spec-compliant** on Web, Android, and
    iOS: vertex codec v0/v1, index buffer and index sequence codecs, and the
    `OCTAHEDRAL` / `QUATERNION` / `EXPONENTIAL` / `COLOR` filters are byte-exact
    with meshoptimizer, so `gltfpack` files load. Adds
    `KHR_meshopt_compression`, `KHR_mesh_quantization` attribute dequantization,
    `UNSIGNED_BYTE` indices, and `KHR_texture_transform` baking for
    `TEXCOORD_0`. `encodeMeshoptBuffer` now emits spec streams.
-   **IK joints rotate:** web IK runs on the glTF node graph (mesh-less `Group`
    joints resolve and child meshes follow), and Web / Android / iOS rotate each
    joint by the weighted shortest arc instead of only moving joint positions.
-   **Gaussian splats render at their true size** (3σ half-extent with an
    `exp(-0.5 m²)` falloff) on all platforms.
-   **`EXT_mesh_gpu_instancing` draws with one `drawElementsInstanced`** per
    primitive instead of one draw call per instance.
-   **`KHR_materials_variants`** switching re-resolves custom shaders (unlit,
    clearcoat, sheen, ...) and transmission for the selected material.
-   **WebGL context loss** is handled: rendering pauses and the viewer restores
    programs, plugin GPU state, the last model, and the environment.
-   **`exposure`** is now a linear pre-tone-mapping multiplier (model-viewer
    semantics) instead of scaling image-based lighting only.

### Added

-   **iOS post-processing:** `XRLivePostProcessor` /
    `XRLiveRealityKitSession.enablePostProcessing(on:)` render `tone-mapping`
    and `bloom` on `ARView` via `renderCallbacks.postProcess` + Core Image, and
    `outline` traits render as inverted-hull rims on iOS 18 / visionOS 2.

--------------------------------------------------------------------------------

## [1.2.2] - 2026-11-04

### Added

-   **Domain-Scoped Modular Sub-Bundles (`three-live` & `xr-live`):**
    -   `three-live/viewer` (`27.3 KB` gz), `three-live` (`58.6 KB` gz),
        `three-live/studio` (`21.5 KB` gz), `three-live/cad` (`8.8 KB` gz),
        `three-live/animation` (`7.8 KB` gz), and `three-live/full` (`90.5 KB`
        gz).
    -   `xr-live/viewer` (`49.0 KB` gz), `xr-live` (`70.1 KB` gz),
        `xr-live/sensors` (`9.5 KB` gz), `xr-live/spatial` (`55.3 KB` gz),
        `xr-live/sim` (`21.6 KB` gz), and `xr-live/full` (`176.7 KB` gz).
-   **Mesh Compression, Material Variants & Hardware GPU Instancing:**
    -   `EXT_meshopt_compression` (`meshopt.ts`): Zero-Wasm LZ77 + zig-zag
        delta/exponential-Golomb decoder with `VERTEX` (`n*4` / `n*2`),
        `TRIANGLES`, and `ATTRIBUTES` filters across Web, Android, and iOS.
    -   `KHR_materials_variants` (`variant_name`, `variants`, `selectVariant`,
        `variantchange` event) across Web, Android, and iOS.
    -   `EXT_mesh_gpu_instancing` & `THREE.InstancedMesh` (`setMatrixAt`,
        `setColorAt`, single-draw-call `drawElementsInstanced` in WebGL2, and
        USDZ `PointInstancer` transcoding).
-   **2D Shapes, Beveled Extrusions, CSG Booleans & 3D Vector Text
    (`three-live/cad`):**
    -   `THREE.Path` & `THREE.Shape` (`moveTo`, `lineTo`, `quadraticCurveTo`,
        `bezierCurveTo`, `absarc`, `holes`) with Earcut polygon triangulation
        and `THREE.ExtrudeGeometry` (multi-segment bevels).
    -   `THREE.CSG` (`union`, `subtract`, `intersect`) manifold 3D BSP solid
        modeling and `THREE.TextGeometry` (built-in Hershey simplex vector font
        table).
-   **3D Gaussian Splatting (`covariance` & Degree-1 Spherical Harmonics):**
    -   Full 3D anisotropic scale + quaternion rotation -> 3D covariance
        $\Sigma$ -> EWA screen-space 2D conic projection with view-dependent
        degree-1 SH color evaluation across Web, Android, and iOS.
-   **Filmic Tone Mapping, 3-Level Dual-Kawase HDR Bloom & Silhouette Outlines
    (`three-live/studio`):**
    -   `tone-mapping` (`neutral`, `aces`, `agx`, `reinhard`, `none`), `bloom`
        (`bloom-threshold`, `bloom-radius`, `userData.xr.bloom` with transparent
        background alpha preservation), and `outline` (`outline-color`,
        `outline-selected`, `userData.xr.outline` via depth-tested stencil
        silhouette extrusion) across Web, Android, and iOS.
-   **Inverse Kinematics & WebRTC Voice Signaling (`three-live/animation` &
    `xr-live/spatial`):**
    -   `ikPlugin` & `THREE.IKSolver` (`solveTwoBone`, `solveFABRIK`,
        `userData.xr.ik` chains) across Web, Android (`IKSolver`), and iOS
        (`IKSolver`).
    -   Opt-in `shared-room-voice` WebRTC signaling relay (`rtc`
        offer/answer/ICE messages, `broadcastRtcSignal()`, `peerrtcsignal`
        event) plus `computeSpatialVoiceGain` distance/pan helpers. Apps own
        `RTCPeerConnection` and audio playback. Message parsing/validation on
        Android and iOS (`SharedRoom`).

### Fixed

-   Fixed `mat3NormalFromMat4` in `three-live/src/math.ts` to write $3 \times 3$
    cofactors in column-major order so rotated meshes keep stable world-space
    normals during turntable rotation.
-   Paused `orbit` trait motion when `autoRotate` (`Start Spin` / `Pause Spin`)
    is disabled.

--------------------------------------------------------------------------------

## [1.2.1] - 2026-11-03

### Added

-   **Interactive Simulation & Scenario Suite (`xr-live-sim` / `xr-live/sim`)
    Across Web, Android, and iOS / visionOS:**
    -   `characterControllerPlugin` (`character-controller` /
        `CharacterController`): Capsule kinematics, floor/slope stepping,
        coyote-time jumps, WASD/Gamepad/on-screen touch joystick input, and
        shared `characterCameraRig` (`third-person`, `first-person`, `top-down`,
        `fixed-camera`) across Web, Android (`OrbitCameraState.follow`), and iOS
        (`XROrbitCameraState.follow`).
    -   `steeringAgentsPlugin` (`steering-agents` / `SteeringAgents`):
        Autonomous kinematic steering (`patrol`, `chase`, `flee`, `follow`,
        `wander`), vision-cone target detection, obstacle avoidance, and
        deterministic `mulberry32` wandering.
    -   `hitZonesPlugin` (`hit-zones` / `HitZones`): Target/part `integrity`,
        `projectile` / `hitscan` / `contact` interaction, spatial trigger `zone`
        volumes, and timed template `spawner` pooling, with cross-platform
        visual feedback (`computeSimVisuals`, Android `XRSimRenderBridge` +
        Filament instancing, and iOS `XRSimRealityKitBridge`) for hit flashes,
        world-space integrity bars, projectiles, burst fragments, and zone
        outlines.
    -   `objectivesPlugin` (`objectives` / `Objectives`): Ordered/unordered
        checklist objectives (`reach`, `clear`, `collect`, `activate`, `hold`),
        score/attempt/countdown evaluation, `scenario-reset-key` resets, and HUD
        telemetry (`sim-hud`).
    -   `synthAudioPlugin` (`synth-audio` / `SynthAudio`): Zero-asset procedural
        audio synthesis (`beep`, `chime`, `buzz`, `thud`, `sweep`, `click`,
        `alarm`, `whoosh`) via Web Audio API, Android `AudioTrack`, and iOS
        `AVAudioEngine`.

--------------------------------------------------------------------------------

## [1.2.0] - 2026-11-03

### Added

-   **Expanded `XRSpatial` to 14 Spatial Plugins Across Web, Android, and iOS:**
    -   `spatialMeasurePlugin` (`spatial-measure`): Interactive point-to-point
        tape measure and live bounding-box dimension callouts (`m`, `cm`, `in`,
        `ft`) across Web, Android (`SpatialMeasure`), and iOS
        (`SpatialMeasure`).
    -   `magneticSnapPlugin` (`magnetic-snap`): Surface alignment, grid snapping
        (`snap-grid`), angular increments (`snap-angle`), and named socket/plug
        snapping (`data-xr-snap-socket`, `data-xr-snap-plug`) across Web,
        Android (`MagneticSnap`), and iOS (`MagneticSnap`).
    -   `gazeDwellPlugin` (`gaze-dwell`): Hands-free eye-gaze and head-reticle
        dwell selection with animated progress ring and refractory cooldown
        across Web, Android (`GazeDwell`), and iOS (`GazeDwell`).
    -   `explodedViewPlugin` (`explode`): Interactive CAD assembly explosion
        (`radial`, `axial-x`, `axial-y`, `axial-z`, `hierarchy`) with leader
        lines and live `section-plane` clipping across Web, Android
        (`ExplodedView`), and iOS (`ExplodedView`).
    -   `persistentAnchorsPlugin` (`persistent-anchors`): Cross-session room
        anchor persistence via WebXR `XRAnchor`, `localStorage`, and shareable
        `#xr-anchors=` URL hashes across Web, Android (`PersistentAnchors`), and
        iOS (`PersistentAnchors`).
    -   `spatialLocomotionPlugin` (`locomotion`): Parabolic teleportation arc,
        thumbstick snap-turn (`snap-turn-deg`), and comfort vignette
        (`comfort-vignette`) across Web, Android (`SpatialLocomotion`), and iOS
        (`SpatialLocomotion`).
    -   `sharedRoomPlugin` (`shared-room`): Multi-user spatial presence, peer
        avatar frustums, and lamport-clock transform sync across
        `BroadcastChannel` and WebSocket rooms (`SharedRoom`).

--------------------------------------------------------------------------------

## [1.1.1] - 2026-11-02

### Changed

-   **Renamed `XRBlocks*` to `XRSpatial*` across Web, Android, and iOS:**
    -   Web: `window.XRSpatial` (`xr-live/spatial`), `xrSpatialPlugins`, and
        `xr-spatial` attribute (retaining `window.XRBlocks` / `xr-blocks`
        aliases for backward compatibility).
    -   Android: `XRSpatialFeatures` and `XRSpatialMath`.
    -   iOS / visionOS: `XRSpatialRealityKitFeatures`, `XRSpatialGeometry`, and
        `XRSpatialMath`.

### Fixed

-   **Android WebXR AR & Depth Sensing:** Fixed 16-bit luminance-alpha depth
    texture unpacking, planar depth occlusion comparison in eye space,
    depth-heightfield collision surface normals, and post-AR inline render-loop
    resume.
-   **iOS `<xr-live>` Quick Look AR Bridge:** Fixed `<xr-live>` mobile AR
    handoff to export live procedural scenes to `.usdz` and launch Apple AR
    Quick Look on iOS Safari.
-   **Stereo SBS & 3D Simulator:** Mapped Stereo Side-by-Side pointer picking
    per eye, mirrored the gaze reticle into both eyes, and fixed 3D Simulator
    aspect ratio and orbit/WASD controls.
-   **Native Runtime Resilience:** Hardened `XRLiveRuntimeSession` (Kotlin &
    Swift), `TubeStrokeBuilder`, and `ParticleEmitter` against non-finite inputs
    and rapid scene teardown.

---

## [1.1.0] - 2026-10-15

Full multi-platform parity across **Web (`three-live` / `xr-live`)**, **Android (`com.google.threelive`)**, and **iOS / visionOS (`ThreeLiveCompiler`)**.

### Added

- **Cross-Platform `KHR_interactivity` VM & Hierarchy Parity:**
  - Native Rust compiler (`three-live-compiler`) now preserves the full `THREE.Object3D` DFS hierarchy, local TRS, parent-child links, and canonical XR traits (`nodes[i].extras.xr`, `ANDROID_xr_scenecore`, `MOZ_hubs_components`) identically to the web exporter.
  - Pure-Kotlin (`XRLiveRuntimeSession`) and pure-Swift (`XRLiveRuntimeSession` + `XRLiveRealityKitSession`) `KHR_interactivity` behavior-graph VMs with step/evaluation/tween/delay budgets and RFC 6901 JSON Pointer sandboxing.
  - Cross-platform golden parity suite (`testdata/golden/`) verified across Web, Android JVM, and iOS XCTest within `1e-4`.

- **Spatial Computing Plugins & Native Features on Web, Android & iOS/visionOS:**
  - **Lazy Head Follow & Orbit:** Critically damped spring follow with angular deadzone and radial/vertical slack, plus orbit around named nodes, literal coordinates, or the user's head, with turntable `autoRotate` (`rootTransform`) compensation.
  - **Manipulation Handles:** Four top-corner uniform-scale handles and pedestal yaw bar (`ManipulationHandles`, `XRSpatialFeatures`, `XRSpatialRealityKitFeatures`).
  - **Spatial Paint & Depth Particles:** Parallel-transported Catmull-Rom tube strokes (`TubeStrokeBuilder`) and seeded `mulberry32` particle emitters (`ParticleEmitter` with `rain`, `snow`, `dust`, `sparks` presets and floor/depth collision).
  - **Gaussian Splats (`.splat` & Niantic `.spz` v2/v3):** Gzip decompression with size caps, 16-bit bucket depth sort, CPU billboard quad baseline, and GPU covariance-projected ellipse paths (compiled Filament `splat.filamat` + index-only re-sorts on Android up to 1 M splats; runtime Metal `CustomMaterial` + `LowLevelMesh` on iOS/visionOS up to 1 M splats).
  - **World Understanding & Object Detection:** 2D-to-3D bounding-box unprojection (`WorldUnderstanding`), Gemini Live `report_objects` tool calling (`detectObjects`), and optional on-device detectors (`:mobile:android-detect-mlkit` and iOS `XRVisionDetector` + `XRObjectDetectionLoop`).
  - **Hand Gesture Classification (`onGesture`):** 25-joint classifier (`pinch`, `point`, `fist`, `thumbs-up`, `open-palm`) with `HandJointSource` / `XRHandJointSource` registries and optional adapters for Jetpack XR (`:mobile:android-hands-androidxr`), MediaPipe Hand Landmarker (`:mobile:android-hands-mediapipe` / `XRMediaPipeHandJointSource`), and visionOS ARKit `HandTrackingProvider`.
  - **Native Gemini Live & Hold-to-Ask:** Zero-dependency WebSocket Live API client (`XRGeminiLiveController`, `HoldToAskController`), viewport frame streaming (`RendererFrameSource`, `ARViewFrameSource`), and optional Firebase AI Logic adapters (`:mobile:android-firebase-ai`, `mobile/ios/FirebaseAdapter`).

---

## [1.0.0] - 2026-10-06 (Developer Preview)

Initial public **Developer Preview** release of **Three-Live**: an AI-first, multi-platform 3D and spatial computing library with an on-device JIT compiler that turns live, AI-generated Three.js scripts into native **Android Filament & Jetpack XR SceneCore**, **iOS/visionOS RealityKit & Quick Look**, and **WebGL2 / WebXR**.

### Added

- **`<three-live>` Web Component (`three-live`):**
  - Drop-in `<model-viewer>`-compatible custom element supporting `.glb` / `.usdz` assets and inline procedural `<script type="text/three">` compilation.
  - Strictly enforced gzipped bundle budgets: `three-live-viewer.min.js` (`< 24 KB gz`), `three-live.min.js` (`< 48 KB gz`), and `three-live-full.min.js` (`< 58 KB gz`).
  - Modular add-on plugins for PBR Next material extensions (`clearcoat`, `transmission`, `sheen`, `iridescence`, `anisotropy`), procedural studio HDRI & spherical harmonics irradiance, baked contact shadows, 3D surface hotspots, and 64-joint GPU skeletal skinning & morph targets.
  - Built-in runtime binary `.glb` and uncompressed `.usdz` packagers for zero-server 1-tap mobile AR handoff to Apple Quick Look and Android Scene Viewer.

- **`<xr-live>` Spatial Computing Suite (`xr-live`):**
    - Extends `<three-live>` with declarative 6DoF WebXR spatial traits (`grab`, `scale`, `billboard`, `anchor`) via `<xr-anchor>` and procedural `userData.xrTraits`.
    - Live raycastable 3D HTML UI cards via `<div slot="spatial">`.
    -   Hardware XR sensors add-on (`xr-live-sensors.min.js`): `XRDepthManager`
        real-world depth occlusion, `XRHeightfieldPhysics` rigid-body
        ballistics, 25-joint `XRHandGestureClassifier` (`pinch`, `poke`,
        `palm-up`), `XRDesktopSimulator` for headset-free keyboard/mouse
        testing, spatial Web Audio, and WebMCP agent tools.

- **Two-Tier Web Sandbox & Security Architecture:**
  - **Tier 1 (Default):** Isolated Web Worker execution (`buildSandboxWorkerSource`) with network/storage primitives stripped, `Object.prototype` frozen, and strict per-frame execution time and geometry quotas (`SceneQuotaValidator`).
  - **Tier 2 (`sandbox="iframe"`):** Opaque-origin `<iframe sandbox="allow-scripts">` (`three-live-sandbox.html`) with a strict `connect-src 'none'` Content Security Policy and W3C Trusted Types support.

- **Native Rust/QuickJS JIT Compiler (`compiler/` & `three-live-cli`):**
  - Embedded deterministic QuickJS engine (`rquickjs`) executing procedural Three.js scripts in-process on mobile and desktop without a browser or Node.js runtime.
  - Hardened resource limits (memory ceiling, interrupt handler timeout, stack limit, and vertex/triangle/material quotas) and panic-safe C FFI / Android JNI boundaries (`catch_unwind`).
  - Standalone `three-live-cli` binary (`three-live-cli convert scene.js -o output.glb`) with prebuilt release binaries for Linux (`x86_64`, `aarch64`), macOS (`arm64`, `x86_64`), and Windows (`x86_64`).

- **Native Android & Apple Mobile SDKs (`mobile/`):**
  - **Android (`com.google.threelive`):** Zero-copy `DirectByteBuffer` JNI bridge for **Google Filament** (`FilamentHelper`), **Android Scene Viewer** AR launcher, **Jetpack XR `SceneCore`** trait hydration (`XRLiveSceneCoreHelper`), and a Jetpack Compose demo app (`mobile/examples/android_compose`).
  - **iOS, macOS, visionOS & tvOS (`ThreeLiveCompiler`):** Swift Package Manager library and prebuilt `ThreeLiveCompiler.xcframework` with async `RealityKit` `Entity` loading (`RealityKitHelper`), `ARQuickLook` presentation (`QuickLookHelper`), spatial trait gesture installation (`XRLiveRealityKit`), and a SwiftUI demo app (`mobile/examples/ios_swiftui`).
