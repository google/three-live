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

# `<three-live>` Reference Guide

`<three-live>` is a sandboxed Three.js web component, procedural scene
compiler, and `<model-viewer>` drop-in replacement with universal Augmented
Reality handoff (iOS Quick Look `.usdz`, Android Scene Viewer, and WebXR).

For interactive 6DoF WebXR spatial computing, declarative spatial traits
(`grab`, `scale`, `billboard`, `anchor`), spatial HTML cards (`<div
slot="spatial">`), depth/physics, and 25-joint hand tracking, see
**[`docs/xr.md`](xr.md)**. See **[`README.md`](../README.md)** for JS
bundles and entry points.

--------------------------------------------------------------------------------

## Quickstart

```html
<script src="/dist/three-live.min.js"></script>

<three-live
  src="/models/chair.glb"
  poster="/images/chair_poster.webp"
  camera-controls
  camera-orbit="30deg 70deg 3m"
  selected-meshes="cushion"
  ar
  ar-modes="quick-look scene-viewer webxr"
  auto-rotate
  style="width: 100%; height: 500px; display: block;">
</three-live>

<script>
  const viewer = document.querySelector('three-live');

  // Listen for mesh part selection
  viewer.addEventListener('meshclick', (e) => {
    console.log('Selected part:', e.detail.meshName);
  });

  // Reset camera view
  viewer.resetCamera();
</script>
```

--------------------------------------------------------------------------------

## Observed Attributes

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Attribute | Type | Bundle | Description |
| :--- | :--- | :--- | :--- |
| `src` | `string` | `three-live-viewer`+ | URL or path to binary `.glb` model. |
| `ios-src` | `string` | `three-live-viewer`+ | Optional URL or path to Apple `.usdz` model for iOS Quick Look (auto-transcoded from GLB if omitted; the lean `three-live-viewer` transcodes static USDZ like `<model-viewer>`, and loading `three-live/animation` adds UsdSkel skinning, BlendShapes, and keyframe `timeSamples`). |
| `poster` | `string` | `three-live-viewer`+ | URL to a placeholder image shown before 3D rendering initializes. |
| `scale` | `string` | `three-live-viewer`+ | Per-axis model scale `"x y z"` (e.g. `"1 2 1"`), applied before `orientation` like `<model-viewer>`; updates bounds, `getDimensions()`, `exportScene()` and AR (re-frame with `updateFraming()`). |
| `orientation` | `string` | `three-live-viewer`+ | Model rotation `"roll pitch yaw"` (radians unless `deg`, e.g. `"0deg 0deg 90deg"`), a YXZ Euler applied after `scale`. |
| `camera-orbit` | `string` (str/JSON) | `three-live-viewer`+ | Initial camera orbit `"theta phi radius"`, matching `<model-viewer>`: `theta` is the azimuth around +Y, `phi` is the **polar angle from +Y** (`0deg` = top-down, `90deg` = level with the target), e.g. `"45deg 70deg 3m"`. JSON form takes degrees too: `{"theta": 45, "phi": 70, "distance": 3}`. Default `"0deg 75deg 105%"` (`<model-viewer>`'s default); a `%` radius is relative to the ideal framing distance `boundingSphereRadius / sin(fov / 2)`; `auto` means the default (`0deg`, `75deg`, and the default distance: `105%`, or `3m` in absolute distance mode). |
| `camera-target` | `string` | `three-live-viewer`+ | Orbit center coordinate `"x y z"` (e.g. `"0m 1.5m 0m"`). `"auto"` or removing the attribute returns the pivot to the model bounding center (the default). Like `<model-viewer>`, `auto-rotate` spins the model about this target, and the framing sphere (default distance) is measured about the target at load. |
| `kits` | `string` | `three-live`+ | A-la-carte domain kits loaded inside the script sandbox before the scene runs: `mechanical`, `architecture`, `industrial`, `science`, `interior`, `landscape`, `furniture`, or `all`, plus the optional add-ons `cad` (`three-live-cad.min.js`: `CSG`, `ExtrudeGeometry`, `TextGeometry`, …) and `lighting` (`three-live-lighting.min.js`: `AOBaker`) (comma- or space-separated). Bundles are resolved next to `sandboxEngineSrc` (override with `ThreeLiveElement.sandboxKitSrcs`). |
| `min-camera-orbit` | `string` | `three-live-viewer`+ | Lower bounds for camera orbit `"theta phi radius"` (e.g. `"-45deg 0deg 1m"` or `"auto 0deg auto"`). |
| `max-camera-orbit` | `string` | `three-live-viewer`+ | Upper bounds for camera orbit (e.g. `"auto 90deg auto"` prevents orbiting beneath the ground plane). |
| `field-of-view` | `string` | `three-live-viewer`+ | Vertical field of view angle (default `"30deg"`), clamped to `min-field-of-view` / `max-field-of-view` like `<model-viewer>`. `camera-orbit`, `camera-target`, `field-of-view` and their limits accept `calc()` and `env(window-scroll-y)` (0 at the top of the page, 1 at the bottom; re-evaluated on scroll), e.g. `camera-orbit="calc(env(window-scroll-y) * 180deg) 75deg 3m"`. |
| `min-field-of-view` / `max-field-of-view` | `string` | `three-live-viewer`+ | Field-of-view limits (default `"12deg"` / `"auto"` = the framed `30deg`); set `max-field-of-view` for wider views. Read back with `getMinimumFieldOfView()` / `getMaximumFieldOfView()`. |
| `zoom-sensitivity` / `pan-sensitivity` | `number` | `three-live-viewer`+ | Wheel/pinch zoom and pan speed multipliers (default `1`; `inputSensitivity` scales all input from JS). Pan with a right / ctrl / meta / shift drag or two fingers (`disable-pan` turns it off); `<model-viewer>` tags also pan with shift + arrow keys and re-target a tapped surface (`disable-tap`). Restyle the reticle with `slot="pan-target"`. |
| `interaction-prompt-threshold` | `number` | `three-live-viewer`+ | Idle milliseconds before the interaction prompt appears with `camera-controls` (default `3000`; `resetInteractionPrompt()` re-arms it; style with `--interaction-prompt-display` or `slot="interaction-prompt"`). |
| `a11y` | `string` (JSON) | `three-live-viewer`+ | Screen-reader strings keyed `front`, `back`, `left`, `right`, `upper-*`, `lower-*`, `interaction-prompt`. |
| `with-credentials` | `boolean` | `three-live-viewer`+ | Sends cookies / HTTP auth with model requests, including the `.gltf`'s buffer and image URIs (like `<model-viewer>`): only enable it for trusted models, since their sub-resource URLs receive your credentials. |
| `generate-schema` | `boolean` | `three-live-viewer`+ | Adds Schema.org `3DModel` JSON-LD for `src` (and `ios-src`) to `<head>`. |
| `animation-crossfade-duration` | `number` | `three-live-viewer`+ | Crossfade in milliseconds when `animation-name` changes (default `300`). |
| `camera-fit-fill` | `number \| string` | `three-live-viewer`+ | Target viewport-fill fraction (`0.1`–`0.98`, percentage like `"72%"`, or `"auto"`) for perspective 8-corner AABB auto-framing whenever `camera-orbit` omits an explicit radius (respects FOV, aspect ratio, orbit angles, `camera-target`, and `boundsIgnore`). |
| `selected-meshes` | `string` | `three-live-viewer`+ | Single sub-mesh name or JSON array of mesh names (e.g. `'["a","b"]'`) to highlight. |
| `camera-controls` | `boolean` | `three-live-viewer`+ | Enables interactive orbit/pan/zoom camera controls (disabled by default unless `camera-controls` is present, matching `<model-viewer>`). |
| `ar` | `boolean` | `three-live-viewer`+ | Enables the augmented reality launcher button. |
| `ar-modes` | `string` | `three-live-viewer`+ | Space-delimited AR modes: `quick-look`, `scene-viewer`, `webxr`. |
| `ar-scale` | `string` | `three-live-viewer`+ | Controls whether the model can be scaled in AR: `"auto"` (default) or `"fixed"`. |
| `ar-placement` | `string` | `three-live-viewer`+ | Controls AR surface placement mode: `"floor"` (default) or `"wall"`. |
| `ar-usdz-max-texture-size` | `string` | `three-live-viewer`+ | Caps embedded texture dimensions (px) in generated USDZ exports (`prepareUSDZ()` / Quick Look): `"auto"` (default, uncapped) or a numeric string (clamped to `>= 16`). |
| `xr-environment` | `boolean` | `three-live-xr` | Enables WebXR `light-estimation` during AR sessions (`ar-tracking` event fires on pose tracking changes). |
| `script-src` | `string` | `three-live`+ | URL or path to a server-generated procedural Three.js scene script. |
| `sandbox` | `string` | `three-live`+ | Mandatory sandbox mode (`"worker"` or `"iframe"`). Default: `"worker"`. |
| `allow-client-scripts` | `boolean` | `three-live`+ | Explicit opt-in allowing client-modified script strings via `executeScript()` or inline `<script>`. |
| `exposure` | `number` | `three-live-viewer`+ | Linear exposure applied to all lighting before tone mapping, like model-viewer (default: `1.0`). |
| `environment-image` | `string` | `three-live-viewer`+ | Built-in `"neutral"` (default) or `"legacy"` studio IBL, equirectangular `.hdr` (RGBE), UltraHDR gainmap `.jpg`, or LDR environment image. |
| `skybox-image` | `string` | `three-live-viewer`+ | Visible background equirectangular skybox image URL (`.hdr`, UltraHDR gainmap `.jpg`, or LDR) rendered behind the 3D scene (also used as IBL when `environment-image` is unset). |
| `skybox-height` | `string` | `three-live-viewer`+ | Projects `skybox-image` onto the ground (`"1.5m"`: how high the camera that took the photo was; `0` / unset = off), like `<model-viewer>`. |
| `shadow-intensity` | `number` | `three-live`+ | Ground contact shadow opacity from `0.0` (off) to `1.0` (default: `0.7`). |
| `shadow-softness` | `number` | `three-live`+ | Radial Gaussian blur falloff of contact shadow from `0.0` (hard) to `1.0` (soft). |
| `shadow-maps` | `"auto" \| "pcf" \| "pcss" \| "off"` | `three-live-studio` | Multi-light depth shadow maps (`"auto"` default activates when any light sets `castShadow = true`; `"pcf"` auto-promotes key lights and opaque meshes with fixed-radius Vogel-disk PCF; `"pcss"` enables Percentage-Closer Soft Shadows with contact-hardening penumbrae driven by `light.shadow.lightSize`; `"off"` disables depth shadow passes). |
| `ambient-occlusion` | `"off" \| "gtao" \| "auto" \| "bake"` | `three-live`, `three-live-full`, `three-live-webgpu` | Real-time screen-space ambient occlusion. `"gtao"` (or a bare attribute) runs Ground-Truth AO (Three.js `GTAOPass` on WebGL, `three/tsl` `ao()` on WebGPU and its WebGL2 fallback), multiplied into the frame after the scene pass. `"auto"` enables it on desktop (fine pointer) and skips touch/mobile. `"bake"` and `"off"` (default) run no runtime AO; `"bake"` drives baked vertex AO for USDZ/native export. Not included in the lean `three-live-viewer` bundle. |
| `ambient-occlusion-intensity` | `number` | `three-live`, `three-live-full`, `three-live-webgpu` | AO strength (`0.0`–`2.0`, default `1.0`). |
| `ambient-occlusion-radius` | `number \| "auto"` | `three-live`, `three-live-full`, `three-live-webgpu` | World-space sampling radius in meters (`0.05`–`10`, e.g. `"0.3m"`), or `"auto"` (default: `clamp(0.08 * sceneRadius, 0.05, 0.5)`). Occluders must also lie within this depth range, which avoids halos behind foreground silhouettes. |
| `ambient-occlusion-quality` | `"low" \| "medium" \| "high"` | `three-live`, `three-live-full`, `three-live-webgpu` | `"low"`: half-resolution, 8 samples; `"medium"` (default): full resolution, 12 samples; `"high"`: full resolution, 16 samples. Skipped in WebXR stereo. |
| `screen-space-contact-shadows` | `"off" \| "on" \| "auto"` | `three-live`, `three-live-full`, `three-live-webgpu` | Short-range depth-buffer raymarched directional contact shadows toward the brightest visible shadow-casting `DirectionalLight` (8 steps, 12 when AO quality is `"high"`), reusing the GTAO depth prepass when both are active. `"on"` (or bare attribute) forces it on; `"auto"` enables on desktop unless the quality preset sets AO to `"off"`; `"off"` (default) skips it. On Android Filament maps to native `LightManager.ShadowOptions.screenSpaceContactShadows`. |
| `screen-space-contact-shadow-distance` | `number` | `three-live`, `three-live-full`, `three-live-webgpu` | Maximum world-space raymarch distance in meters (`0.05`–`2.0`, default `0.3`, accepts `"0.3m"`). Maps to Filament `ShadowOptions.maxShadowDistance`. |
| `screen-space-contact-shadow-intensity` | `number` | `three-live`, `three-live-full`, `three-live-webgpu` | Contact-shadow darkening strength (`0.0`–`1.0`, default `0.55`). Setting `0` disables the pass. |
| `tone-mapping` | `string` | `three-live-viewer`+ | Tone mapping mode: `"neutral"` (default, Khronos PBR Neutral), `"aces"` (ACES Filmic), `"agx"` (AgX Filmic), `"reinhard"`, or `"none"`. |
| `variant-name` | `string` | `three-live-studio` | Active `KHR_materials_variants` product material variant name (e.g. `"Midnight Black"`). Also readable/writable via `viewer.variantName` and `viewer.availableVariants`. |
| `bloom` | `boolean \| string` | `three-live-studio` | Enables HDR emissive bloom (`bloom`, `bloom="1.4"`, or `bloom="strength:1.2 threshold:0.75 radius:0.5"`). |
| `outline` | `boolean \| string` | `three-live-studio` | Enables silhouette outlines on `selected-meshes`, nodes with `userData.xr.outline`, or all foreground meshes (`outline`, `outline="#38bdf8"`, or `outline="#38bdf8 0.025"`). |
| `autoplay` | `boolean` | `three-live-viewer`+ | Automatically starts keyframe animation playback on model load. |
| `animation-name` | `string` | `three-live-viewer`+ | Name of specific glTF animation clip to play (defaults to first clip). |
| `auto-rotate` | `boolean` | `three-live-viewer`+ | Turntable auto-rotation like `<model-viewer>`: after `auto-rotate-delay` (default `3000` ms) without interaction, the model spins about the camera target (the camera stays put). |
| `rotation-per-second` | `string` | `three-live-viewer`+ | Turntable speed (e.g. `"30deg"`, `"0.5rad"`, `"10%"` of a turn). Default `"auto"` = `<model-viewer>`'s `π/32` rad/s (≈5.6deg/s). |
| `renderer` | `"auto" \| "threejs" \| "webgpu" \| "webgl2"` | `three-live-viewer`+ | Renderer backend selection (backed by upstream Three.js `ThreeJsView` by default). |
| `quality` | `"auto" \| "low" \| "medium" \| "high" \| "ultra"` | `three-live-viewer`+ | Declarative rendering quality preset coordinating adaptive quality, `max-dpr`, `shadow-map-size` cap, AO quality (`low` disables unless `ambient-occlusion-quality` is explicit), `bloom` (`low` suppresses scene/mood bloom unless `bloom` is explicit), planar mirror resolution scale / MSAA samples / max bounces, `texture-anisotropy`, `max-active-local-lights`, `max-local-shadow-lights`, and WebGL2 `transmissionResolutionScale`. Explicit attributes always override individual preset knobs, and removing an explicit attribute returns control to the active preset. Emits `quality-change` with `reason: "preset-change"`. |
| `max-active-local-lights` | `number \| "auto" \| "unlimited"` | `three-live-viewer`+ | Caps simultaneous active non-shadow local punctual lights (`0`–`128`, or `"unlimited"`, default inherited from `quality`: `16` on `auto`/`medium`, `8` on `low`, `24` on `high`, unlimited on `ultra`). When eligible lights exceed the cap, `LocalLightPool` hides authored lights once at configure time and updates a fixed-identity set of proxy lights in-place with `<= 1e-3` intensity culling, frustum sphere / tight spotlight-cone culling, perceptual `sqrt(intensity)` + lit-volume proximity scoring, forward camera-cone weighting, and `1.25×` sticky hysteresis (zero shader recompiles). The pool ships with `three-live/lighting` (bundled in `three-live`, `three-live-full`, `three-live-webgpu`, and `three-view.js`); the lean `three-live-viewer` stores the cap and renders every authored light as authored until it loads, after which live viewers pool automatically. |
| `max-local-shadow-lights` | `number \| "auto"` | `three-live-viewer`+ | Caps simultaneous shadow-casting local punctual lights (`0`–`16`, default `4` or active `quality` preset). Nearest-to-camera selection with hysteresis ships with `three-live/lighting` (bundled in `three-live`, `three-live-full`, `three-live-webgpu`); the lean `three-live-viewer` keeps the first N authored shadow lights until it loads. |
| `section-cap` | `"none" \| "solid"` | `three-live-studio` | `"solid"` fills the cut faces of closed meshes with flat poché caps (`section-cap-color`, default `#6b7280`) while `section-plane` is active; drawn in the WebGL2 pass. |
<!-- mdformat on -->

<!-- BEGIN:AUTO-GEN-ATTRS -->
<!-- Auto-generated from three-live/src/three-live-element.ts, plugin sources, package.json, and docs/parity.json by scripts/sync_discoverability_docs.js. Do not edit by hand. -->

### Complete `<three-live>` Attribute & Opt-In Plugin Index

Extracted directly from `ThreeLiveElement.observedAttributes` (**94 core attributes**), plugin attribute observers (**53 plugin attributes**), and [`docs/parity.json`](parity.json).

#### Opt-In Plugins & Sidecar Bundles

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Import Subpath | Bundle (`dist/`) | Observed Attributes | Purpose |
| :--- | :--- | :--- | :--- |
| `three-live/studio` | `three-live-studio.min.js` | — | Studio visual add-ons bundle (hotspots, PBR Next, HDRI, shadows, bloom, outlines, variants, LOD). |
| `three-live/cad` | `three-live-cad.min.js` | — | Parametric CAD primitives (`SweepGeometry`, `HelixGeometry`, `LoftGeometry`, `PatternInstancer`, `CSG`). |
| `three-live/kits` | `three-live-kits.min.js` | — | All 7 parametric domain kits combined (`Architecture`, `Interior`, `Furniture`, `Landscape`, `Mechanical`, `Industrial`, `Science`). |
| `three-live/procedural` | `three-live-procedural.min.js` | — | `THREE.ProceduralTexture` PBR presets and viewer-side deferred procedural hydration (`--procedural-textures=defer`). |
| `three-live/animation` | `three-live-animation.min.js` | — | `KHR_animation_pointer` playback, GPU skinning/morphs, and animated/skinned USDZ export (opt-in for `three-live-viewer`). |
| `three-live/ai` | `three-live-ai.min.js` | `texture-pack` | AI authoring helpers and `texture-pack` loader (`three-live/ai`). |
| `three-live/assets` | `three-live-assets.min.js` | — | Host-side GLB asset resolver (`userData.asset = { id, fit, anchor, variant, materialOverrides }`). |
| `three-live/edits` | `three-live-edits.min.js` | — | Host-side non-destructive scene edit stack (`three-live/edits`): `replace` / index-preserving `append` (`parent` + `transform`) / detach-only `remove` ops with preview/accept/reject/undo. |
| `three-live/walkthrough` | `three-live-walkthrough.min.js` | `navigation`, `eye-height`, `crouch-height`, `auto-crouch`, `camera-start`, `walk-speed`, `walk-fov`, `arrow-keys`, `turn-speed`, `key-bindings`, `max-glide-distance`, `jump-speed`, `gravity`, `collision`, `collision-max-mesh-tris`, `interact-distance`, `auto-open-doors` | First-person walkthrough, free-flight, click-to-glide, collision, and remappable keyboard turning. |
| `three-live/lighting` | `three-live-lighting.min.js` | — | Procedural daylight, moods, sky/solar ephemeris, fog, adaptive exposure, `MOZ_lightmap`, and `LocalLightPool` (bundled in `three-live`, `three-live-full`, `three-live-webgpu`; opt-in for `three-live-viewer`). |
| `three-live/meshopt` | `three-live-meshopt.min.js` | — | Offline `EXT_meshopt_compression` decoder (`--compress=meshopt`). |
| `three-live/mirrors` | `three-live-mirrors.min.js` | — | Off-axis real-time planar reflections (`userData.xr.planarMirror`; opt-in for `three-live-viewer`). |
| `three-live/postprocessing` | `three-live-postprocessing.min.js` | — | Dual-Kawase HDR bloom and inverted-hull silhouette outlines (opt-in for `three-live-viewer`). |
| `three-live/interactivity` | `three-live-interactivity.min.js` | — | Khronos `KHR_interactivity` behavior-graph VM and pointer hover host (opt-in for `three-live-viewer` / `three-live`). |
| `three-live/extra-model` | `three-live-extra-model.min.js` | — | `<extra-model>` multi-model composition and GLB merger (opt-in for `three-live-viewer`; bundled in `three-live`, `three-live/full`, `three-live/webgpu`, and `three-live/view`). |
| `three-live/bookmarks` | `three-live-bookmarks.min.js` | `bookmarks-ui` | Mode-aware camera bookmarks (`threeLive.bookmarks`), `[`/`]` keyboard stepping, and collapsible `Views` popover (`bookmarks-ui`). |
| `three-live/layers` | `three-live-layers.min.js` | `layers-ui`, `hidden-layers`, `solo-layer` | Named layer discovery, per-layer visibility/solo, part isolation, and collapsible `layers-ui` panel. |
| `three-live/robotics` | `three-live-robotics.min.js` | `robotics-ui`, `robotics-frames`, `robotics-recording`, `robotics-replay-ui` | Optional URDF/MJCF articulated robot FK, joint sliders (`robotics-ui`), named-frame triads (`robotics-frames`), and stateless `.tlrec` v1 / embedded-GLB recording replay (`robotics-recording`, `robotics-replay-ui`; 0 B in core bundles; [guide](robotics.md)). |
| `three-live/section` | `three-live-section.min.js` | `section-axis`, `section-offset`, `section-ui`, `section-plane` | Axis-aligned section-plane controller and optional interactive `section-ui` slider. |
| `three-live/explode` | `three-live-explode.min.js` | `explode`, `explode-mode`, `explode-scale` | Standalone exploded-assembly controller (`explode`, `explode-mode`, `explode-scale`). |
| `three-live/measure` | `three-live-measure.min.js` | `spatial-measure`, `measure-unit`, `measure-scale` | Standalone 3D measurement caliper (`spatial-measure`, `measure-unit`, `measure-scale`). |
| `three-live/prefabs` | `three-live-prefabs.min.js` | — | Experimental `PrefabView`: draws many copies of a few GLB models at given positions. Separate from `<three-live>` ([guide](prefabs.md)). |
| `three-live/tsl` | `three-live-tsl.min.js` | — | Loop-free `THREE.TSL` / `MeshStandardNodeMaterial` procedural shaders (`extras.tsl`). |
| `three-live/xr-engine` | `three-live-xr.min.js` | `xr-mode`, `xr-depth`, `xr-hands`, `xr-simulator`, `xr-profile`, `xr-environment`, `sound-feedback`, `shared-room-voice`, `webmcp`, `webmcp-allow-depth`, `webmcp-omit-pose` | Opt-in WebXR 6DoF engine plugin (`xr-mode`, `xr-depth`, `xr-hands`, `xr-simulator`, `xr-profile`, `xr-environment`, WebMCP). |
<!-- mdformat on -->

#### Full Observed Attribute Parity Matrix

Cross-platform columns (`✓` / `—`) reflect [`docs/parity.json`](parity.json) attribute parity; untracked web-only plugin DOM attributes show `—` for iOS/Android (native runtime equivalents are tracked under `runtime`/`bundle` entries in `docs/parity.json`).

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Attribute | Owner / Bundle | Web | iOS | Android |
| :--- | :--- | :---: | :---: | :---: |
| `src` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `ios-src` | `ThreeLiveElement` (core) | ✓ | — | — |
| `script-src` | `ThreeLiveElement` (core) | ✓ | — | — |
| `sandbox` | `ThreeLiveElement` (core) | ✓ | — | — |
| `capabilities` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `allow-client-scripts` | `ThreeLiveElement` (core) | ✓ | — | — |
| `poster` | `ThreeLiveElement` (core) | ✓ | — | — |
| `reveal` | `ThreeLiveElement` (core) | ✓ | — | — |
| `loading` | `ThreeLiveElement` (core) | ✓ | — | — |
| `touch-action` | `ThreeLiveElement` (core) | ✓ | — | — |
| `alt` | `ThreeLiveElement` (core) | ✓ | — | — |
| `interaction-prompt` | `ThreeLiveElement` (core) | ✓ | — | — |
| `interaction-prompt-style` | `ThreeLiveElement` (core) | ✓ | — | — |
| `bounds` | `ThreeLiveElement` (core) | ✓ | — | — |
| `camera-controls` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `disable-zoom` | `ThreeLiveElement` (core) | ✓ | — | — |
| `disable-pan` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `disable-tap` | `ThreeLiveElement` (core) | ✓ | — | — |
| `orbit-sensitivity` | `ThreeLiveElement` (core) | ✓ | — | — |
| `interpolation-decay` | `ThreeLiveElement` (core) | ✓ | — | — |
| `camera-orbit` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `camera-target` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `camera-projection` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `min-camera-orbit` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `max-camera-orbit` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `field-of-view` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `camera-lens-shift` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `camera-fit-fill` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `selected-meshes` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `ar` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `ar-modes` | `ThreeLiveElement` (core) | ✓ | — | — |
| `ar-scale` | `ThreeLiveElement` (core) | ✓ | — | — |
| `ar-placement` | `ThreeLiveElement` (core) | ✓ | — | — |
| `ar-usdz-max-texture-size` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `exposure` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `exposure-min` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `exposure-max` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `exposure-speed` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `max-dpr` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `texture-anisotropy` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `shadow-intensity` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `shadow-softness` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `tone-mapping` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `time-of-day` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `mood` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `sun-azimuth` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `daylight-lamps` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `daylight-controls` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `sky` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `sky-clouds` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `ibl-neutrality` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `solar-latitude` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `solar-longitude` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `solar-date` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `solar-tz` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `north-yaw` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `fog` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `bloom` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `bloom-threshold` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `bloom-radius` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `outline` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `outline-selected` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `outline-color` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `environment-image` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `skybox-image` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `autoplay` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `animation-name` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `variant-name` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `auto-rotate` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `auto-rotate-delay` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `rotation-per-second` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `renderer` | `ThreeLiveElement` (core) | ✓ | — | — |
| `shadow-maps` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `shadow-map-size` | `ThreeLiveElement` (core) | ✓ | — | — |
| `max-local-shadow-lights` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `max-active-local-lights` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `quality` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `section-plane` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `section-gizmo` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `section-cap` | `ThreeLiveElement` (core) | ✓ | — | — |
| `section-cap-color` | `ThreeLiveElement` (core) | ✓ | — | — |
| `cutaway` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `min-field-of-view` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `max-field-of-view` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `pan-sensitivity` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `zoom-sensitivity` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `with-credentials` | `ThreeLiveElement` (core) | ✓ | — | — |
| `interaction-prompt-threshold` | `ThreeLiveElement` (core) | ✓ | — | — |
| `a11y` | `ThreeLiveElement` (core) | ✓ | — | — |
| `animation-crossfade-duration` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `generate-schema` | `ThreeLiveElement` (core) | ✓ | — | — |
| `orientation` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `scale` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `skybox-height` | `ThreeLiveElement` (core) | ✓ | ✓ | ✓ |
| `ambient-occlusion` | `three-live (also three-live-full, three-live-webgpu)` (`three-live.min.js`) | ✓ | ✓ | ✓ |
| `ambient-occlusion-intensity` | `three-live (also three-live-full, three-live-webgpu)` (`three-live.min.js`) | ✓ | ✓ | ✓ |
| `ambient-occlusion-radius` | `three-live (also three-live-full, three-live-webgpu)` (`three-live.min.js`) | ✓ | ✓ | ✓ |
| `ambient-occlusion-quality` | `three-live (also three-live-full, three-live-webgpu)` (`three-live.min.js`) | ✓ | ✓ | ✓ |
| `screen-space-contact-shadows` | `three-live (also three-live-full, three-live-webgpu)` (`three-live.min.js`) | ✓ | ✓ | ✓ |
| `screen-space-contact-shadow-distance` | `three-live (also three-live-full, three-live-webgpu)` (`three-live.min.js`) | ✓ | — | — |
| `screen-space-contact-shadow-intensity` | `three-live (also three-live-full, three-live-webgpu)` (`three-live.min.js`) | ✓ | — | — |
| `navigation` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `eye-height` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `crouch-height` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `auto-crouch` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `camera-start` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `walk-speed` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `walk-fov` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `arrow-keys` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `turn-speed` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `key-bindings` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `max-glide-distance` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `jump-speed` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `gravity` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `collision` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `collision-max-mesh-tris` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | ✓ | ✓ |
| `interact-distance` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `auto-open-doors` | `three-live/walkthrough` (`three-live-walkthrough.min.js`) | ✓ | — | — |
| `bookmarks-ui` | `three-live/bookmarks` (`three-live-bookmarks.min.js`) | ✓ | — | — |
| `layers-ui` | `three-live/layers` (`three-live-layers.min.js`) | ✓ | — | — |
| `hidden-layers` | `three-live/layers` (`three-live-layers.min.js`) | ✓ | — | — |
| `solo-layer` | `three-live/layers` (`three-live-layers.min.js`) | ✓ | — | — |
| `robotics-ui` | `three-live/robotics` (`three-live-robotics.min.js`) | ✓ | — | — |
| `robotics-frames` | `three-live/robotics` (`three-live-robotics.min.js`) | ✓ | — | — |
| `robotics-recording` | `three-live/robotics` (`three-live-robotics.min.js`) | ✓ | — | — |
| `robotics-replay-ui` | `three-live/robotics` (`three-live-robotics.min.js`) | ✓ | — | — |
| `section-axis` | `three-live/section` (`three-live-section.min.js`) | ✓ | — | — |
| `section-offset` | `three-live/section` (`three-live-section.min.js`) | ✓ | — | — |
| `section-ui` | `three-live/section` (`three-live-section.min.js`) | ✓ | — | — |
| `explode` | `three-live/explode` (`three-live-explode.min.js`) | ✓ | ✓ | ✓ |
| `explode-mode` | `three-live/explode` (`three-live-explode.min.js`) | ✓ | ✓ | ✓ |
| `explode-scale` | `three-live/explode` (`three-live-explode.min.js`) | ✓ | ✓ | ✓ |
| `spatial-measure` | `three-live/measure` (`three-live-measure.min.js`) | ✓ | ✓ | ✓ |
| `measure-unit` | `three-live/measure` (`three-live-measure.min.js`) | ✓ | ✓ | ✓ |
| `measure-scale` | `three-live/measure` (`three-live-measure.min.js`) | ✓ | ✓ | ✓ |
| `texture-pack` | `three-live/ai` (`three-live-ai.min.js`) | ✓ | — | — |
| `xr-mode` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `xr-depth` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `xr-hands` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `xr-simulator` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `xr-profile` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `xr-environment` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | ✓ | ✓ |
| `sound-feedback` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `shared-room-voice` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `webmcp` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `webmcp-allow-depth` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
| `webmcp-omit-pose` | `three-live/xr-engine` (`three-live-xr.min.js`) | ✓ | — | — |
<!-- mdformat on -->

<!-- END:AUTO-GEN-ATTRS -->

--------------------------------------------------------------------------------

## `<model-viewer>` Drop-in Imperative API

`<three-live>` provides full drop-in compatibility for `<model-viewer>`
JavaScript configurators, hotspot managers, and AR launchers:

-   **Deterministic Frames (headless tests):** `await viewer.whenReady()`
    resolves after the current model or scene script has loaded, its textures
    have decoded, and a frame has rendered;
    `viewer.stepFrame(dtSeconds = 1 / 60)` advances animations, plugins, and
    simulation by `dt` and renders synchronously (it pauses the
    `requestAnimationFrame` loop).
-   **Camera & Screenshot:** `viewer.getCameraOrbit()`,
    `viewer.getCameraTarget()`, `viewer.getFieldOfView()`,
    `viewer.fitCameraToBounds(fill?)`, `viewer.jumpCameraToGoal()`,
    `viewer.toDataURL()`, `await viewer.toBlob()`
-   **Scripted interaction:** `viewer.interact(durationMs, finger0, finger1?)`
    plays synthetic touch input (each finger is `{x, y}` paths of
    `{initialValue, keyframes: [{frames, value, ease?}]}` in fractions of the
    element size; style the fingers with `slot="finger0"` / `"finger1"`) and
    fires `interact-stopped`.
-   **AR Status, USDZ Preparation & Activation:** `viewer.canActivateAR` (boolean
    getter — returns `true` whenever an `ARProvider` is registered, including on
    desktop where `activateAR()` can fall back to USDZ download, rather than
    gating solely on device AR hardware),
    `await viewer.prepareUSDZ()` (returns a USDZ `blob:` URL respecting
    `orientation`/`scale`, `ar-placement`, and `ar-usdz-max-texture-size`; caller
    revokes via `URL.revokeObjectURL()`), `quick-look-button-tapped` event on
    Safari AR Quick Look banner taps, `xr-environment` & `ar-tracking`
    (`{ status: 'tracking' | 'not-tracking' }`) via `three-live-xr`, and
    `await viewer.activateAR()` (merging `src` hash + `#allowsContentScaling=0`
    for `ar-scale="fixed"` on Quick Look).
-   **Multi-Model Composition (`<extra-model>`):** Nest one or more
    `<extra-model src="..." offset="0m 0m 0m" orientation="0deg 0deg 0deg" scale="1 1 1" animation-name="..." background>`
    children inside `<three-live>` or `<model-viewer>` to compose multiple glTF
    models with independent transforms, `AnimationMixer`s (synced `duration` /
    `currentTime` / `play()` / `pause()`), combined framing/shadow bounds
    (excluding `background` models, flushed lazily on render or `getDimensions()`),
    `viewer.extraModels`, `extra-model-changed` events, and `data-model-index` on
    slotted hotspots.
-   **Effects Composer & External Renderer Hooks:**
    `viewer.registerEffectComposer(composer)` / `unregisterEffectComposer()`
    (compatible with `@google/model-viewer-effects`) and
    `viewer.registerRenderer(renderer)` / `unregisterRenderer()` for custom
    rendering pipelines.
-   **Surface Raycasting & Picking:** `viewer.positionAndNormalFromPoint(pixelX, pixelY)`
    returns `{ position: { x, y, z, toString() }, normal: { x, y, z, toString() },
    uv: { u, v, toString() } | null } | null`; `viewer.surfaceFromPoint(pixelX, pixelY)`
    returns a barycentric surface pin string (`"mesh prim v0 v1 v2 w0 w1 w2"`) for
    `data-surface` on hotspots; `viewer.materialFromPoint(pixelX, pixelY)` returns
    the matching `Material` wrapper from `viewer.model.materials` (or `null`).
-   **Animation Blending:** `viewer.appendAnimation(name, options?)`,
    `viewer.detachAnimation(name, options?)`, and `viewer.appendedAnimations`
    blend additional clips (with `weight`, `fade`, `warp`, `timeScale`, `time`,
    `repetitions`, `pingpong`, `stop`, `clampWhenFinished`) alongside the primary
    animation and fire `append-animation`, `detach-animation`, `loop`, and `finished`
    events (automatically cleared on `src` change or `dispose()`).
-   **Live Scene Graph, Textures, Samplers & `KHR_materials_variants`
    (`viewer.model`, `viewer.availableVariants`, `viewer.variantName`,
    `viewer.originalGltfJson`):** All 7 `<model-viewer>` scene-graph classes
    (`Model`, `Material`, `PBRMetallicRoughness`, `TextureInfo`, `Texture`,
    `Sampler`, `Image`) are exposed as statics on `ThreeLiveElement` /
    `ModelViewerElement` for `instanceof` checks. Create runtime textures with
    `await viewer.createTexture(uri, type?)` (PNG/JPEG/WebP/KTX2),
    `viewer.createVideoTexture(uri)`, `viewer.createCanvasTexture()`, and
    `await viewer.createLottieTexture(uri, quality?)` (loads `LottieLoader`
    from `ModelViewerElement.lottieLoaderLocation`, respecting `remote_content`
    & `mapURLs()`), assign them to `pbrMetallicRoughness.baseColorTexture` /
    `metallicRoughnessTexture` or `normalTexture` / `occlusionTexture` /
    `emissiveTexture`, edit `Sampler` filters/wraps/`rotation`/`scale`/`offset`
    (round-tripped via `KHR_texture_transform` in `exportScene()`), generate
    thumbnails via `image.createThumbnail(w, h)`, and author variants via
    `model.createVariant()`, `model.setMaterialToVariant()`,
    `model.updateVariantName()`, `model.deleteVariant()`, and
    `model.createMaterialInstanceForVariant()` (round-tripped via
    `KHR_materials_variants` in `exportScene()`). `Material` also exposes
    `emissiveFactor` / `setEmissiveFactor()` and all 9 Khronos PBR Next material
    extensions (`KHR_materials_emissive_strength`, `KHR_materials_clearcoat`,
    `KHR_materials_ior`, `KHR_materials_sheen`, `KHR_materials_transmission`,
    `KHR_materials_volume`, `KHR_materials_specular`,
    `KHR_materials_iridescence`, `KHR_materials_anisotropy`, including all 12
    extension `TextureInfo` slots), auto-upgrading `MeshStandardMaterial` to
    `MeshPhysicalMaterial` on physical edits and round-tripping through
    `exportScene()`.

    ```js
    // Switch a glTF KHR_materials_variants colorway (or USDZ VariantSet)
    console.log(viewer.availableVariants); // ['Midnight Black', 'Titanium Silver']
    viewer.variantName = 'Titanium Silver';

    // Or edit PBR material factors directly
    const mat = viewer.model.getMaterialByName('Leather') || viewer.model.materials[0];
    mat.pbrMetallicRoughness.setBaseColorFactor([0.8, 0.2, 0.1, 1.0]);
    mat.pbrMetallicRoughness.setRoughnessFactor(0.35);
    ```

--------------------------------------------------------------------------------

## DOM Events

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Event | Detail Payload | Description |
| :--- | :--- | :--- |
| `load` | `{ model: GLBData }` | Fired when the 3D model or procedural scene finishes loading. |
| `error` | `{ error: Error }` | Fired if model loading or script execution fails. |
| `camera-change` | `{ theta, phi, distance, source }` | Fired whenever the camera orbit changes; `source` is `'user-interaction'`, `'automatic'` (`interact()`), or `'none'`. |
| `interact-stopped` | `{ source }` | `interact()` finished (`'automatic'`) or was cancelled by user input (`'user-interaction'`), a camera attribute change (`'none'`), or disconnect. |
| `ar-status` | `{ status: 'session-started' \| 'not-presenting' \| 'failed', error? }` | Fired when AR session status transitions (`<model-viewer>` standard). |
| `meshclick` | `{ meshIndex, meshName, nodeIndex?, hitPoint, normal, distance, screenX, screenY, extras? }` (`hitPoint` and `normal` are `[x, y, z]` tuples, not `{x, y, z}` objects) | Fired when a user clicks or taps a sub-mesh. |
<!-- mdformat on -->

--------------------------------------------------------------------------------

## Custom AR Button Overlay (`slot="ar-button"` / `activateAR()`)

Provide a child element with `slot="ar-button"` to replace the default AR button
overlay with your own custom styled button. `<three-live>` automatically hides
its built-in button, manages visibility when `ar` is enabled, and triggers
`activateAR()` on click:

```html
<three-live src="/models/chair.glb" camera-controls ar style="width: 100%; height: 500px;">
  <button slot="ar-button" class="custom-ar-btn">
    ✨ View in Your Space
  </button>
</three-live>
```

--------------------------------------------------------------------------------

## Visual Extensions & Plugins

### 3D Hotspots & Annotations

Slotted hotspots work out of the box in core `<three-live>` (including
`three-live.min.js` and `three-live-viewer.min.js` — no separate `three-live/studio`
import required) to attach interactive HTML buttons or callouts pinned to 3D
surface coordinates. Hotspots automatically orbit with the camera and support
surface normal occlusion culling:

```html
<script src="/dist/three-live.min.js"></script>

<three-live src="/models/astronaut.glb" camera-controls camera-target="0 1.2 0" style="width: 100%; height: 500px; display: block;">
  <button slot="hotspot-visor" data-position="0 1.5 0.3" data-normal="0 0 1" class="hotspot">
    Gold-coated Visor
  </button>
  <div slot="hotspot-pack" data-position="0 1.3 -0.4" data-normal="0 0 -1" class="hotspot">
    Life Support Unit
  </div>
</three-live>
```

Update a hotspot dynamically at runtime using `viewer.updateHotspot({ name,
position, normal, surface })`, pin hotspots to animated/skinned/morphed surfaces
via `data-surface` (from `viewer.surfaceFromPoint(x, y)`), inspect live coordinates
with `viewer.queryHotspot(name)`, and customize occluded/visible opacity with
`--min-hotspot-opacity` (default `0.25`) and `--max-hotspot-opacity` (default `1`;
focused hotspots stay at `--max-hotspot-opacity` via `:focus-within`).

### PBR Rendering, Tone Mapping, Post-Processing & Lighting Extensions

-   **Core WebGL2 PBR (`three-live-viewer`+):**
    -   **Screen-Space Derivative Normal Maps:** Perturbs normals via GLSL
        `dFdx`/`dFdy` without requiring glTF vertex tangents.
    -   **5 Filmic & Commerce Tone Mapping Modes (`tone-mapping`):** Supports
        `"neutral"` (default Khronos PBR Neutral for accurate e-commerce
        colors), `"aces"` (Narkowicz ACES Filmic), `"agx"` (Sobotka AgX Filmic
        with smooth highlight chroma desaturation), `"reinhard"`, and `"none"`.
    -   **GPU Instancing (`EXT_mesh_gpu_instancing` / `THREE.InstancedMesh`):**
        Renders up to `MAX_INSTANCE_COUNT = 10,000` instances per mesh with
        per-instance `MAT4` transforms and optional per-instance `COLOR_0` tints
        (one `drawElementsInstanced` call per primitive, with per-instance
        vertex attributes), exporting to glTF `EXT_mesh_gpu_instancing` and USDZ
        `PointInstancer`.
-   **HDR Emissive Bloom & Silhouette Outlines (`three-live/studio` /
    `postprocessingPlugin`):**
    -   **Bloom (`bloom` attribute or `mesh.userData.xr.bloom`):** Dual-Kawase
        MIP-chain HDR bloom and soft emissive halo generation
        (`{ strength: 1.2, threshold: 0.8, radius: 0.5 }`).
    -   **Selection & Highlight Outlines (`outline` attribute or
        `mesh.userData.xr.outline`):** Inverted-hull and screen-space Sobel
        silhouette outlines (`{ color: '#38bdf8', thickness: 0.03 }`),
        automatically highlighting `selected-meshes` or outlined nodes.
-   **Distance-Based Level of Detail (`three-live/studio` / `lodPlugin`):**
    -   **`THREE.LOD` & `mesh.userData.xr.lod`:** Author multi-tier LOD groups
        via `const lod = new THREE.LOD(); lod.addLevel(highMesh, 0);
        lod.addLevel(lowMesh, 8);` or attach automatic vertex-clustering
        decimation via `mesh.userData.xr = { lod: { distances: [0, 5, 12],
        ratios: [1.0, 0.4, 0.15], cullDistance: 30, hysteresis: 0.05 } }`.
        Exports to glTF `MSFT_lod` + `KHR_node_visibility` and evaluates
        per-frame across Web, Android, and iOS.
-   **PBR Next Materials, HDRI & Contact Shadows (`three-live/studio`):**
    -   **glTF PBR Next Extensions:** Shader support for Clearcoat
        (`KHR_materials_clearcoat`), Transmission
        (`KHR_materials_transmission`), Dispersion (`KHR_materials_dispersion`),
        Volume Attenuation (`KHR_materials_volume`), Iridescence
        (`KHR_materials_iridescence`), and Sheen (`KHR_materials_sheen`).
    -   **HDRI Radiance Maps & Spherical Harmonics:** Set
        `environment-image="/env/studio.hdr"` to parse Radiance `.hdr` RGBE
        textures, prefilter GGX specular mipmaps, and project 9-coefficient
        Spherical Harmonics diffuse irradiance.
    -   **Analytical Ground Contact Shadows:** Set `shadow-intensity="0.7"` and
        `shadow-softness="0.5"` for soft ground ambient occlusion without shadow
        map pass overhead.
    -   **Multi-Light Depth Shadow Maps (`shadowMapsPlugin` / `shadow-maps`):**
        Configure `light.castShadow = true`,
        `light.shadow.mapSize.set(1024, 1024)`, `light.shadow.bias`,
        `light.shadow.normalBias`, `light.shadow.radius`,
        `light.shadow.lightSize` (world-space emitter diameter in meters,
        default `0.15`, clamped `0.01..5`), `mesh.castShadow = true`, and
        `mesh.receiveShadow = true` inside `<script type="text/three">`, or set
        `shadow-maps="pcf"` / `shadow-maps="pcss"` on `<three-live>` to cast
        real-time mesh-on-mesh shadows from up to 4 directional, spot, and point
        lights across WebGL2 (`DEPTH_COMPONENT24` 2D array + 8-tap PCF or
        16-tap contact-hardening PCSS via non-compare `WebGLSampler`), WebGPU
        (`depth24plus` 2D array + 16-tap PCF or 16-tap PCSS via `textureLoad`),
        Android Filament (`View.ShadowType.PCF` / `PCSS` + `shadowBulbRadius`),
        iOS/visionOS RealityKit (`XRShadowMapsMode` + `XRShadowSpec.lightSize`),
        and `.usdz` (`UsdLuxShadowAPI` + `inputs:angle` / `inputs:radius`).
        Static camera orbits reuse the cached depth array with zero shadow pass
        draw calls.
    -   **Ambient Occlusion:** Set `ambient-occlusion="gtao"` (or `"auto"`) to
        enable real-time Ground-Truth Ambient Occlusion in `three-live`,
        `three-live-full`, and `three-live-webgpu`: Three.js `GTAOPass`
        (normal/depth G-buffer → GTAO → Poisson denoise) on WebGL, and
        `three/tsl` `depthPass()` → `ao()` → depth-guided `denoise()` on
        WebGPU and its WebGL2 fallback. Every AO pass refreshes on each
        `render()` call, so same-tick re-renders (supersampled captures,
        teleport-and-snapshot) never reuse the previous camera's AO. The occlusion is
        multiplied into the frame right after the scene pass (before contact
        shadows, outlines, and bloom); points, lines, and transparent or
        transmissive materials are excluded so glass doesn't occlude what's
        behind it, and WebXR stereo skips the pass. Tune with
        `ambient-occlusion-intensity`, `-radius`, and `-quality`. On
        iOS/visionOS RealityKit and AR Quick Look, pass
        `ambientOcclusion: .auto` to `RealityKitHelper.loadEntity(fromGLB:ambientOcclusion:)`,
        `RealityKitHelper.loadEntity(from:ambientOcclusion:)`,
        `ThreeCompiler.glbToUSDZ(_:ambientOcclusion:)`, or
        `ThreeCompiler.compileUSDZ(_:ambientOcclusion:)` to automatically bake
        static vertex AO into `primvars:displayColor` at load/transcode time
        with zero scene-script boilerplate (skipping animated/dynamic meshes and
        scenes already baked). For baked AO everywhere, load
        `three-live-lighting.min.js` and invoke `THREE.AOBaker.bake(scene, options)`
        explicitly inside `<script type="text/three">` (or set `ambient-occlusion="bake"`):
        adaptive watertight edge-midpoint subdivision + 8-bin SAH BVH
        cosine-weighted hemisphere raycasting writes standard glTF `COLOR_0`,
        accelerated natively in Rust (`__three_live_native_ao_bake__`, exposed
        in both Boa and `ThreeLiveKernels` C-ABI v1 kernel #25) on Android,
        iOS/visionOS, and CLI.

    -   **Planar Mirrors (`three-live/mirrors`):** Real-time off-axis planar
        reflection mirrors (`userData.xr.planarMirror`) are bundled
        automatically in `three-live`, `three-live-full`, and
        `three-live-webgpu`. In the lean `three-live-viewer` bundle, authored
        `planarMirror` meshes fall back cleanly to standard PMREM environment
        reflections; load the opt-in `three-live-mirrors.min.js` add-on
        (`import 'three-live/mirrors'`, ~7.8 KB gz, zero bundled Three.js)
        alongside `three-live-viewer` to enable real-time off-axis planar
        reflections.

    -   **Procedural Daylight, Moods & Adaptive Exposure (`three-live/lighting`):**
        `time-of-day`, `sun-azimuth`, `daylight-lamps`, declarative `mood`
        presets (`scene.userData.xr.moods`), and `exposure="auto"` eye
        adaptation are bundled automatically in `three-live`, `three-live-full`,
        and `three-live-webgpu` (via the lightweight `lighting-runtime` host,
        without `AOBaker`). In the lean `three-live-viewer` bundle, static
        numeric `exposure` and `<model-viewer>` IBL/skybox lighting work out of
        the box while daylight/mood/auto-exposure calls store pending state and
        activate automatically if `three-live-lighting.min.js`
        (`import 'three-live/lighting'`, zero bundled Three.js) loads later —
        even after initial model load. The same host also provides
        `MOZ_lightmap` baked lightmaps (`TEXCOORD_1` + `extras.xr.lightMapMoods`
        mood swapping) and nearest-N local shadow-light selection
        (`max-local-shadow-lights`): the bare viewer renders lightmapped assets
        without lightmaps (and keeps the first N authored local shadow lights)
        until `three-live/lighting` loads, after which already-loaded models
        re-hydrate automatically. `LocalLightPool` (`max-active-local-lights`)
        ships the same way: without the plugin every authored light renders as
        authored.

    -   **Hover & Deferred Procedural Textures (`three-live/interactivity`,
        `three-live/procedural`):** pointer hover raycasting for `onMeshHover`
        plugins (`KHR_interactivity` `pointer/onHoverIn` / `onHoverOut`) is
        installed by `three-live/interactivity` (bundled in `three-live-full`
        and `three-live-webgpu`; `three-live` installs only the hover host, so
        `KHR_interactivity` graphs still need `three-live/interactivity`). A
        custom `onMeshHover` plugin on the lean viewer calls
        `installMeshHover()` from `three-live/interactivity`. Deferred
        procedural preset hydration (`--procedural-textures=defer`) runs when
        the `three-live/procedural` plugin registers (also in
        `three-live-full`); until then `deferredProceduralPromise` resolves to
        `0` and the average PBR fallback factors render. Calling
        `installProceduralExtension()` alone (without registering the plugin)
        installs the material presets but not viewer deferred hydration.

    -   **Post-Processing (`three-live/postprocessing`):** Dual-Kawase 3-mip
        `bloom` (`bloom`, `bloom-threshold`, `bloom-radius`, `userData.xr.bloom`)
        and inverted-hull silhouette `outline` / `outline-selected` passes are
        bundled automatically in `three-live`, `three-live-full`, and
        `three-live-webgpu`. In the lean `three-live-viewer` bundle, load the
        opt-in `three-live-postprocessing.min.js` add-on
        (`import 'three-live/postprocessing'`, ~5.6 KB gz, zero bundled
        Three.js) to enable built-in bloom & silhouette outlines (activating
        lazily even after initial model load; `@google/model-viewer-effects`
        `registerEffectComposer()` works natively in `three-live-viewer`
        without this add-on).

    -   **Declarative Interactivity (`three-live/interactivity`):** Standalone,
        zero-Three.js Khronos `KHR_interactivity` Behavior Graph VM plugin
        (`khr-interactivity`, including `event/onStart`, `pointer/onSelect`,
        `animation/start`, clamped animation TRS sync, tweens, custom events,
        and `xr.orbit`) plus the renderer-independent
        `ThreeInteractivityRuntime` adapter. Bundled automatically in
        `three-live-webgpu`, `three-live-studio`, and `three-live-full`; load
        the opt-in `three-live-interactivity.min.js` add-on
        (`import 'three-live/interactivity'`, zero bundled Three.js) alongside
        `three-live-viewer` or `three-live` (before or after initial model
        load) without double-bundling Three.js.

### Animations: Rigid-Body TRS, Skeletal/Morph & Inverse Kinematics (IK)

-   **Rigid-Body Keyframe Animations (`three-live-viewer`+):** Node translation,
    rotation, and scale (`TRS`) keyframe tracks are built into all bundles
    (`el.availableAnimations`, `el.play()`, `el.pause()`).
-   **GPU Skeletal Skinning, Morph Targets & Cross-Fading
    (`three-live/animation`):** Import `three-live/animation` (or use
    `three-live-full.min.js`) to enable 64-joint GPU vertex skinning
    (`JOINTS_0`/`WEIGHTS_0`), morph target blending (`weights`), and smooth clip
    cross-fading (`el.crossFadeTo('Walk', 0.3)`).
-   **`KHR_animation_pointer` Playback & Animated USDZ
    (`three-live/animation`):** `three-live`, `three-live-full`, and
    `three-live-webgpu` evaluate `KHR_animation_pointer` material, node
    visibility, and punctual-light tracks and export animated / skinned USDZ
    (UsdSkel skeletons + `SkelAnimation`, BlendShapes, node and material
    `timeSamples`) for AR Quick Look. Like `<model-viewer>`, the bare
    `three-live-viewer` ignores pointer channels and exports static USDZ;
    load `three-live-animation.min.js` (`import 'three-live/animation'`, zero
    bundled Three.js) to enable both — already-loaded viewers re-hydrate
    pointer clips automatically and dispatch a bubbling `animations-change`
    event (plus `play` when a pointer-only clip auto-starts) since
    `availableAnimations` grew after `load`. The CLI's standalone HTML export
    (`--renderer=webgl`) inlines `three-live-animation.min.js` /
    `three-live-lighting.min.js` automatically when a GLB uses these features.
    Keep plugin bundles on the same release as the viewer. Headless / compiler USDZ (`three-author`,
    `three-live/convert`, the compiler bundle) always includes the
    animated writer.
-   **Analytical 2-Bone & FABRIK Inverse Kinematics (`ikPlugin` /
    `userData.xr.ik` / `THREE.IKSolver`):** Attach `mesh.userData.xr.ik = {
    root: 'Shoulder', mid: 'Forearm', effector: 'Wrist', target: 'TargetNode',
    pole: 'ElbowPole', solver: 'two-bone' | 'fabrik', iterations: 10 }` to solve
    robotic arms, mechanical linkages, and character limbs at runtime across
    Web, Android, and iOS, or call `THREE.IKSolver.solveTwoBone(...)` /
    `THREE.IKSolver.solveFABRIK(...)` directly inside
    `<script type="text/three">`.

### Declarative `KHR_interactivity` Behavior Graphs (`userData.interactivity`)

Inside `<script type="text/three">`, any `THREE.Mesh` or `THREE.Group` can
attach declarative `userData.interactivity` triggers (`onSelect`, `onHoverIn`,
`onHoverOut`, `onStart`, `onReceive`) that compile into standard Khronos
`KHR_interactivity` bytecode embedded inside exported `.glb` files and executed
by the `three-live/studio` VM on Web, Android, and iOS:

```html
<three-live allow-client-scripts camera-controls style="width: 100%; height: 480px; display: block;">
  <script type="text/three">
    const button = new THREE.Mesh(
      new THREE.BoxGeometry(0.8, 0.3, 0.8),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.4, roughness: 0.3 })
    );
    button.name = ' interactive-box';
    button.userData.interactivity = {
      onSelect: [
        {
          action: 'toggleTransform',
          property: 'translation',
          from: [0, 0, 0],
          to: [0, 0.4, 0],
          duration: 0.35
        },
        {
          action: 'cycleMaterialColor',
          colors: [
            [0.22, 0.74, 0.97, 1.0],
            [0.13, 0.77, 0.37, 1.0],
            [0.96, 0.25, 0.37, 1.0]
          ],
          duration: 0.25
        }
      ]
    };
    scene.add(button);
  </script>
</three-live>
```

Supported action objects in `onSelect` / `onHoverIn` / `onHoverOut` / `onStart` / `onReceive[eventName]`:

-   `toggleTransform`: `{ action: 'toggleTransform', property: 'translation' |
    'rotation' | 'scale', from?: number[], to: number[], duration?: number,
    target?: '<node name>' }` (`target` toggles another node, e.g. a follower
    panel)
- `interpolate`: `{ action: 'interpolate', target?: string, property: 'translation' | 'rotation' | 'scale' | 'baseColorFactor' | 'metallicFactor' | 'roughnessFactor' | 'emissiveFactor', to: number | number[], duration?: number }`
- `setProperty`: `{ action: 'setProperty', target?: string, property: string, value: unknown }`
- `toggleVisibility`: `{ action: 'toggleVisibility', target?: string }`
- `cycleMaterialColor`: `{ action: 'cycleMaterialColor', colors: Array<[number, number, number, number?]>, duration?: number }`
- `playAnimation` / `stopAnimation`: `{ action: 'playAnimation', animation?: number }` / `{ action: 'stopAnimation' }`
- `sendEvent`: `{ action: 'sendEvent', event: string, values?: Record<string, unknown> }` (dispatches `interactivityEvent` on the host element).

### Opt-in Loop-Free Node Materials (`three-live/tsl`)

Import `three-live/tsl` (or include `dist/three-live-tsl.min.js`, built into
`three-live-full.min.js`) to author procedural PBR
shaders with `THREE.MeshStandardNodeMaterial` (`MeshPhysicalNodeMaterial`) and
`THREE.TSL` inside `<script type="text/three">`:

```html
<script src="/dist/three-live.min.js"></script>
<script src="/dist/three-live-tsl.min.js"></script>

<three-live id="holo" allow-client-scripts camera-controls ar>
  <script type="text/three">
    const TSL = THREE.TSL;
    const uSpeed = TSL.uniform(4.5, 'uSpeed');
    const rim = TSL.fresnel(2.2);
    const scan = TSL.sin(TSL.positionWorld.y.mul(20.0).sub(TSL.time.mul(uSpeed))).mul(0.5).add(0.5);

    const mat = new THREE.MeshStandardNodeMaterial({ name: 'HoloMat', roughness: 0.12 });
    mat.colorNode = TSL.color(0x38bdf8);
    mat.emissiveNode = TSL.color(0x38bdf8).mul(rim.mul(1.5).add(scan.mul(0.5)));
    mat.opacityNode = rim.mul(0.75).add(0.12);
    scene.add(new THREE.Mesh(new THREE.SphereGeometry(0.8, 48, 32), mat));
  </script>
</three-live>

<script type="module">
  // Update named TSL uniforms at 60-120 Hz without recompiling GPU shaders:
  document.getElementById('holo').setMaterialUniform('HoloMat', 'uSpeed', 8.0);
</script>
```

-   **Supported Sockets:** `colorNode` (`vec3`), `opacityNode` (`float`,
    auto-enables `transparent = true` unless `alphaTest > 0`), `emissiveNode`
    (`vec3`, feeds HDR `bloom`), `roughnessNode` (`float`), `metalnessNode`
    (`float`), `normalScaleNode` (`float`), `bumpNode` (`vec3` via
    `TSL.bumpFromHeight(h, strength)`), and `positionNode` (`vec3` local-space
    vertex displacement with displaced shadow-map depth passes).
-   **Bounded Loop-Free `extras.tsl` v1 IR (`TL501`–`TL504`):**
    Topologically sorted, hash-consed SSA DAG (`<= 128` nodes, `<= 16` uniforms,
    zero cycles, no `TSL.Loop` / `TSL.While`, safe
    `div`/`sqrt`/`pow`/`log`/`normalize` NaN/Inf guards, and indexed
    `uTslParams[0..15]` uniform packing so user strings never enter shader
    source code).
-   **5-Target Native Compilation:** Compiles from one `materials[m].extras.tsl`
    payload to WebGL2 GLSL ES 300, WebGPU WGSL `GPURenderBundle`s, Apple
    RealityKit `.usdz` `UsdShade` / MaterialX (`ND_*`) `NodeGraph`s, Android
    Filament (`compileOnly` `filamat-android` `MaterialBuilder` disk cache with
    automatic CPU PBR fallback), and the Rust CLI/MCP headless PBR rasterizer.

### First-Person Walkthrough Navigation (`three-live/walkthrough`)

Load the opt-in `three-live/walkthrough` plugin (`dist/three-live-walkthrough.min.js`)
to add flat-screen first-person walking, free-flight, click-to-glide, live
collision (including `EXT_mesh_gpu_instancing` instances and moving platforms),
and `KHR_interactivity` door/drawer/elevator interaction:

-   **Modes & Camera:** `navigation="walkthrough" | "fly" | "orbit"`,
    `camera-start="x y z [yawDeg [pitchDeg]]"`, `eye-height`, `crouch-height`,
    `auto-crouch`, `walk-speed`, `walk-fov` (default `70deg`, max `100deg`, or
    `"inherit"`), `max-glide-distance`, `wheel-move`, `jump-speed`, `gravity`,
    `collision="auto|none"`, `collision-max-mesh-tris` (default `10000` for untagged props, `250000` for merged `Batch_*` meshes; `0` = unlimited), `interact-distance`, `auto-open-doors`,
    `drag-look="grab|fps"`, and `hover-ring`.
-   **Keyboard Turning (`arrow-keys` & `turn-speed`):**
    -   `arrow-keys="turn"` (default): `ArrowUp`/`ArrowDown` move
        forward/backward, `ArrowLeft`/`ArrowRight` smoothly turn yaw (`+yawDeg`
        left/CCW, `-yawDeg` right/CW) at `turn-speed` (default `85` deg/s,
        clamped `[15, 360]`), `Alt+ArrowLeft`/`ArrowRight` strafe,
        `Alt+ArrowUp`/`ArrowDown` and `PageUp`/`PageDown` smoothly adjust pitch
        at `0.75 * turn-speed` (clamped `[-85°, +85°]`), and `Home` levels pitch
        to `0°`.
    -   `arrow-keys="look"`: Twin-stick layout (`WASD` moves/strafes,
        `ArrowLeft`/`ArrowRight` turn yaw, `ArrowUp`/`ArrowDown` and
        `PageUp`/`PageDown` adjust pitch, `Home` levels pitch).
    -   `arrow-keys="strafe"`: Legacy layout where `Arrow*` keys duplicate
        `WASD` movement/strafing (`PageUp`/`PageDown`/`Home` still pitch/level).
    -   Keyboard turning/looking cancels active bookmark transitions while
        letting click-to-glide continue smoothly mid-glide.
-   **Configurable `keyBindings` (`key-bindings` attribute & JS API):**
    -   Remap any subset of the 18 actions using physical `KeyboardEvent.code`
        values (`forward`, `backward`, `strafeLeft`, `strafeRight`, `turnLeft`,
        `turnRight`, `lookUp`, `lookDown`, `levelPitch`, `sprint`, `jump`,
        `crouch`, `crouchHold`, `flyToggle`, `flyUp`, `flyDown`, `interact`,
        `pointerLock`).
    -   `el.setArrowKeys(mode)` / `el.getArrowKeys()`, `el.setTurnSpeed(dps)` /
        `el.getTurnSpeed()`, `el.setKeyBindings(partial | null)` /
        `el.getKeyBindings()`, and `el.levelPitch()` update live without leaving
        Walk/Fly mode or resetting foot position. Passing `[]` disables an
        action (and stops `preventDefault()` on unbound keys); passing `null`
        clears all custom overrides back to the active `arrow-keys` preset
        defaults.
-   **Named Camera Bookmarks (`three-live/bookmarks` plugin, `scene.userData.threeLive.bookmarks`):**
    -   Define named viewpoints in `scene.userData.threeLive.bookmarks` (exported
        to `scenes[0].extras.threeLive.bookmarks`, surfaced as a collapsible
        `Views ▾` popover with `bookmarks-ui`, stepped with `[` / `]`, and via
        `el.getBookmarks()` / `el.setBookmarks()` /
        `el.goToBookmark(nameOrIndex, {duration})` / `el.nextBookmark()` /
        `el.prevBookmark()`).
    -   Each bookmark specifies `mode` (`'orbit'` default, `'walk'`, or `'fly'`)
        and `eye: [x, y, z]` (camera eye position in world meters — never
        foot-height `position`). Orient with `target: [tx, ty, tz]` (also the
        orbit pivot in `'orbit'` mode) or `yawDeg` / `pitchDeg` (`0°` faces `-Z`,
        positive yaw turns left/CCW, pitch clamped `[-85°, +85°]`). Optional
        `eyeHeight`, `fovDeg`, and `lensShift` are also supported.
    -   `'orbit'` bookmarks move the orbit camera directly without loading or
        activating `three-live/walkthrough`; `'walk'` and `'fly'` bookmarks
        delegate to `WalkthroughController.goToPose(...)`.

    ```javascript
    scene.userData.threeLive = {
      bookmarks: [
        { name: 'Exterior', mode: 'orbit', eye: [8.5, 4.2, 13.7], target: [0, 1.8, 0] },
        { name: 'Island', mode: 'walk', eye: [2, 1.35, 3], target: [0, 0.9, 0] },
      ],
    };
    ```

### Pluggable glTF Decoders (`Meshopt`, `Draco`, `KTX2`)

`ThreeJsView` forwards compressed glTF decoding directly to Three.js's
`GLTFLoader` (`setMeshoptDecoder`, `setDRACOLoader`, `setKTX2Loader`). Register
decoders on demand when loading compressed external `.glb` assets:

```javascript
import { ThreeLiveElement } from 'three-live';

ThreeLiveElement.registerDecoder('draco', myDracoDecoder);
```

--------------------------------------------------------------------------------

## Procedural Scene Scripting (`three-author`)

`<three-live>` supports two procedural scene compilation workflows:

1.  **Server-Generated Scene Scripts (Default — `script-src` /
    `loadScriptFromSrc(url)`):** The client passes a script URL directly to the
    sandbox (`<three-live script-src="https://.../scene.js">`). The sandbox
    Worker loads and compiles the script directly via `importScripts` without
    requiring `'unsafe-eval'` or `new Function()`.
2.  **Client-Modified Scene Scripts (Opt-In — `allow-client-scripts` /
    `ThreeLiveElement.allowClientScripts = true`):** For interactive code
    editors or client-modified scripts (`el.executeScript(code)` or inline
    `<script type="text/three">`), explicitly opt in via the
    `allow-client-scripts` attribute or `ThreeLiveElement.allowClientScripts =
    true`:

```html
<three-live
  allow-client-scripts
  camera-controls
  style="width: 100%; height: 500px; display: block;">
  <script type="text/three">
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x4285f4 });
    const mesh = new THREE.Mesh(geo, mat);
    scene.add(mesh);
  </script>
</three-live>
```

### Security & Sandboxing Architecture

Three-Live operates under a **fail-closed** security model for untrusted or
AI-generated script execution:

-   **Isolated Web Worker (default, `sandbox="worker"`):** Scripts run in a
    dedicated Worker with no DOM access. Before any author code runs, the worker
    revokes its own ambient authority — `fetch`, `XMLHttpRequest`, `WebSocket`,
    `EventSource`, `importScripts`, `navigator` (and therefore `sendBeacon`),
    `indexedDB`, `caches`, `Worker`, `SharedWorker`, `BroadcastChannel`,
    `SharedArrayBuffer` and `Atomics` are all made permanently `undefined`. The
    channel back to the host is captured in a closure and `self.postMessage` is
    replaced with a throwing stub, so a script cannot forge a result message.
-   **Execution watchdog:** A script that exceeds
    `SECURITY_3D_SANDBOX_TIMEOUT_MS` (3 s) has its worker terminated and raises
    an `error` event. The clock starts once the engine has loaded, so a slow
    connection does not count against the script. At most `SECURITY_3D_MAX_CONCURRENT_TASKS` (32) sandbox
    workers may be alive at once.
-   **Quota enforcement & opt-in host limits:** `Scene.toCanvas3D()`, `toGLB()`
    and `toUSDZ()` all run `SceneQuotaValidator`, and the host re-validates
    every `postMessage` response against the active limits (scripts larger than
    `1 MiB` are rejected before launch). Defaults are `strict` (`1,000` meshes,
    `100,000` vertices, `300,000` indices, `16` textures up to `2048×2048`,
    `16 MiB` heap, `3,000 ms` watchdog). Trusted host JavaScript can select a
    matching preset (`'strict'`, `'web'`, `'studio'`) or finite positive-integer
    overrides via `ThreeLiveElement.sandboxLimits` (or per-instance `limits` on
    `ThreeLiveSandbox` / `setSandboxLimits()`). This API is **fail-closed and
    JS-only** — it is deliberately never exposed as an HTML attribute, rejects
    unknown profiles (including `'none'`/`'unlimited'`) and non-positive or
    non-finite values with `SecurityError`, and applies a one-shot
    `__three_live_set_limits__` hook inside the worker before deleting and
    locking it to `undefined` across `self` and its prototype chain. For local
    CLI/MCP loops, use matching `--limits-profile strict|web|studio`, `--max-*`
    (`THREE_LIVE_*`), and optional `--engine node` (`THREE_LIVE_ENGINE=node`);
    see [docs/llm-guide.md](llm-guide.md).
-   **Fail-Closed Guarantee & Mandatory Sandboxing:** Sandboxing is strictly
    required for all live procedural compilation and cannot be bypassed.
    `sandbox="none"` and `sandbox="unsafe-host-realm"` are prohibited and
    rejected with a `SecurityError`. If Web Workers or the sandbox iframe are
    unavailable or blocked by Content Security Policy (CSP), Three-Live **fails
    closed**: it halts execution, emits an `error` event, and throws rather than
    evaluating code in the host realm.
-   **Opaque-Origin Iframe + Worker Isolation (`sandbox="iframe"`):** For hosts
    enforcing strict CSP (`require-trusted-types-for 'script'`, no
    `'unsafe-eval'` on the host document), set `sandbox="iframe"` or configure
    `ThreeLiveElement.sandboxIframeSrc` to point at `three-live-sandbox.html`.
    Three-Live mounts a hidden `<iframe sandbox="allow-scripts">` (omitting
    `allow-same-origin` so the iframe and its Worker run in a unique `null`
    opaque origin) with its own `connect-src 'none'` CSP, completely isolating
    script evaluation from the host page's origin, cookies, storage, and CSP.

#### Pointing the sandbox at the engine

The worker loads the Three-Live runtime by URL. When the library is included via
a classic `<script src="three-live.min.js">` tag this is auto-detected. If you
bundle Three-Live with webpack, Vite or Rollup, set it explicitly:

```js
import {ThreeLiveElement} from 'three-live';
// Vite (or any bundler supporting `?url` / `new URL(..., import.meta.url)`):
import engineUrl from 'three-live/sandbox-engine.min.js?url';
import iframeUrl from 'three-live/three-live-sandbox.html?url';

ThreeLiveElement.sandboxEngineSrc = engineUrl;

// Optional: enable opaque-origin <iframe sandbox="allow-scripts"> isolation
// across all <three-live> elements on strict-CSP pages:
ThreeLiveElement.sandboxIframeSrc = iframeUrl;

// Optional: relax (or tighten) sandbox resource quotas page-wide (fail-closed,
// trusted JS only — never configurable via HTML attributes or scene scripts):
ThreeLiveElement.sandboxLimits = 'web'; // or {profile: 'web', maxTextures: 96, timeoutMs: 15000}
// Reset back to strict defaults:
ThreeLiveElement.sandboxLimits = null;
```

#### Host GLB asset resolver (`three-live/assets`)

To let sandboxed scenes place approved external `.glb` hero or vendor models via `node.userData.asset = { id, fit, anchor, variant, materialOverrides }` while keeping the sandbox strictly zero-network, import the opt-in **`three-live/assets`** bundle (`dist/three-live-assets.min.js`, exposing global `ThreeLiveAssets` when loaded as a classic `<script>`, `< 18 KB gz`, a-la-carte and not bundled into `three-live` or `three-live-full`) and register a **JS-only** resolver (never an HTML attribute — invalid types throw `SecurityError`):

```js
import {
  setAssetResolver,
  createUrlAssetResolver,
  createCachedAssetResolver,
  parseAssetCatalog,
} from 'three-live/assets';

const catalog = parseAssetCatalog(await (await fetch('/assets/catalog.json')).json());
const resolver = createCachedAssetResolver(
  createUrlAssetResolver('/assets/', { catalog, maxBytes: 16 * 1024 * 1024 }),
);

// Page-wide default (applies to every <three-live> and ThreeLiveSandbox):
setAssetResolver(resolver, { maxAssetRefs: 64, maxTotalBytes: 128 * 1024 * 1024 });

// Or configure per-element (set to `null` to disable the page-wide resolver on one element):
el.assetResolver = resolver;
el.assetResolverLimits = { maxAssetBytes: 8 * 1024 * 1024, maxTriangles: 250_000 };

// Listen for bubbling, composed 'assets-resolved' after the resolved model loads:
el.addEventListener('assets-resolved', (e) => {
  console.log(e.detail.resolved, e.detail.diagnostics);
  // Also accessible synchronously via el.lastAssetResolution
});
```

`<three-live>` enforces `sandboxLimits` on the untrusted script output **before** splicing, then expands effective viewer limits only by the bounded delta contributed by resolved host-approved GLBs (repeated IDs are deduplicated; Draco, Meshopt with fallback buffers, WebP, KTX2/BasisU, and AVIF assets splice losslessly).

Domain kits requested with `kits="architecture"` (or `kits="all"`) are loaded
inside the sandbox from `three-live-kit-<name>.min.js` (or `three-live-kits.min.js`)
next to the engine bundle. Override individual kit URLs when they live
elsewhere:

```js
// Copy `node_modules/three-live/dist/three-live-kit-*.min.js` into your static
// assets directory (or point at a CDN URL); raw `dist/` paths are not in
// `package.json` `exports`.
ThreeLiveElement.sandboxKitSrcs = {
  architecture: '/assets/three-live-kit-architecture.min.js',
};
```

Kits already loaded on the host page (via `<script src="three-live-kit-*.min.js">`)
are forwarded into the sandbox automatically and are not fetched twice.

The URL must point at an **IIFE** build (`*.min.js`), be same-origin or
CORS-enabled, and be permitted by your CSP `script-src`. If it cannot be
resolved, sandboxed execution fails closed rather than falling back to the host
realm. This mirrors how Monaco, PDF.js and Tesseract.js require their worker
assets to be located.

### Supported Procedural Scripting Subset

-   **Math & Core:** `Vector2`, `Vector3`, `Vector4`, `Euler`, `Quaternion`,
    `Matrix3`, `Matrix4`, `Color`, `MathUtils`, `Clock`, `IKSolver`
    (`solveTwoBone`, `solveFABRIK`).
-   **Primitives, CAD & Text Geometries:** `BoxGeometry`, `PlaneGeometry`,
    `SphereGeometry`, `CylinderGeometry`, `ConeGeometry`, `TorusGeometry`,
    `TorusKnotGeometry`, `LatheGeometry`, `TubeGeometry`, `Shape`, `Path`,
    `ShapeGeometry`, `ExtrudeGeometry` (with holes and multi-segment bevels),
    `TextGeometry` (built-in 3D extruded vector font), `CSG` (`THREE.CSG.union`,
    `THREE.CSG.subtract`, `THREE.CSG.intersect`), `BufferGeometry`,
    `BufferAttribute`.
-   **Materials & Variants:** `MeshStandardMaterial`, `MeshBasicMaterial`,
    `MeshLambertMaterial`, `MeshPhongMaterial`, `MeshPhysicalMaterial`, and
    `MeshStandardNodeMaterial` / `THREE.TSL` (when `three-live-tsl` or
    `three-live-full` is loaded; mapped to glTF PBR metallic-roughness + PBR
    Next + `extras.tsl`, plus `mesh.userData.variants` for
    `KHR_materials_variants`). Texture `repeat`, `offset`, `rotation`, and
    `center` export as `KHR_texture_transform`, and `wrapS` / `wrapT` as glTF
    samplers (default `RepeatWrapping`). Built-in renderers apply one transform
    per material, so tile every map together, e.g.
    `THREE.ProceduralTexture.brick({ repeat: [4, 2] })`.
-   **Scene Graph & GPU Instancing:** `Scene`, `Group`, `Mesh`, `InstancedMesh`
    (`setMatrixAt`, `getMatrixAt`, `setColorAt`, `getColorAt`, `count`),
    `Object3D` (`position`, `rotation`, `scale`, `matrix`, `add`, `remove`,
    `traverse`).
-   **Lights & Cameras:** `AmbientLight`, `DirectionalLight`, `PointLight`,
    `Camera`, `PerspectiveCamera`.
-   **Permissive LLM Fallbacks & Warnings:** Unsupported Three.js shaders
    (`ShaderMaterial`, `RawShaderMaterial`), polyhedra/extended geometries
    (`IcosahedronGeometry`, `OctahedronGeometry`, `CapsuleGeometry`,
    `RingGeometry`, `CircleGeometry`), lights (`SpotLight`, `HemisphereLight`,
    `RectAreaLight`), and headless browser globals (`requestAnimationFrame`,
    `window`, `document`) gracefully degrade to standard PBR/primitive
    equivalents without crashing the 3D/XR scene. All fallback events emit a
    deduplicated warning and can be inspected via `THREE.getAuthorWarnings()`.
-   **Default Scene Quotas (`strict`):** Max **1,000 meshes** (4,000 nodes),
    **100,000 vertices**, **300,000 indices**, **16 textures** (max 2048×2048),
    **16 MiB** heap/payload, **1 MiB** script, and a **3-second** wall-clock
    execution watchdog. Trusted hosts can adjust these with
    `ThreeLiveElement.sandboxLimits` (`'strict' | 'web' | 'studio'` or partial
    overrides) on Web, or `--limits-profile` / `--max-*` in `three-live-cli`.

--------------------------------------------------------------------------------

<!-- BEGIN:AUTO-GEN-KITS -->
<!-- Auto-generated from three-live/src/kits/*.ts by scripts/sync_discoverability_docs.js. Do not edit by hand. -->

## Domain Kits Primitive, Helper & Option Enum Reference

All **7 parametric domain kits** (**86 `*Geometry` constructors** and **28 `create*` helpers**) are opt-in via `<three-live kits="architecture,interior,...">` (or `kits="all"`) and a-la-carte imports (`three-live/kits/<name>` or `three-live/kits`).

### `THREE.Architecture` (`kits="architecture"` / `three-live/kits/architecture` / `three-live-kit-architecture.min.js`)

Walls, slabs, staircases, roofs, doors, windows, railings, columns, archways, elevators, and recessed ceiling coves, tray ceilings & channels.

- `createCeilingGroup(options?: CeilingGroupOptions, materials?)` supports rectangular and polygonal (including L-shaped) rooms with upward-recessed `coves` and first-class stepped/beveled 1- or 2-tier `tray` ceilings (`tray: true` or `CeilingTraySpec` with `profile: 'stepped' | 'beveled'`, `tiers: 1 | 2`, `inset`, `recessDepth`, and concealed perimeter `userData.xr.lighting` LED uplighting).
- `createRecessedCove(options?: RecessedCoveOptions)` returns a geometry named `RecessedCoveGeometry` (`profile: 'slot' | 'shelf' | 'recessed-led'`) recessed upward above the ceiling plane (`y >= 0`) with `geometry.userData.cutout` matching `SlabGeometry` openings.
- `createRecessedLinearChannel(options?: RecessedLinearChannelOptions)` returns a geometry named `RecessedLinearChannelGeometry` (plaster-in channel + mud flanges + diffuser lens) with `geometry.userData.cutout` for `SlabGeometry`.
- Use `THREE.Architecture.materials(geometry, spec)` to map named slots (e.g. `frame`, `glass`, `hardware`, `extFrame`, `intFrame`, `track`, `reveal`) cleanly onto multi-group kit geometries.

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Export | Kind | Options Type | Key Option Enums / Fields |
| :--- | :--- | :--- | :--- |
| `WallGeometry` | Geometry | `WallOptions` | `baseboardSide`: 'both' \| 'front' \| 'back'; `corniceSide`: 'both' \| 'front' \| 'back'; `cutaway`: 'front' \| 'back'; `origin`: 'floor' \| 'center' |
| `WallNetworkGeometry` | Geometry | `WallNetworkOptions` | `baseboardSide`: 'both' \| 'front' \| 'back'; `corniceSide`: 'both' \| 'front' \| 'back' |
| `SlabGeometry` | Geometry | `SlabOptions` | `origin`: 'top' \| 'bottom' \| 'center' |
| `StaircaseGeometry` | Geometry | `StaircaseOptions` | `mode`: 'straight' \| 'l-shape' \| 'u-shape' \| 'spiral' \| 'multi-flight' \| 'winder-l' \| 'winder-u'; `turn`: 'left' \| 'right'; `underside`: `StairUndersideStyle`; `railingStyle`: `RailingStyle`; `origin`: 'floor' \| 'center' |
| `RoofGeometry` | Geometry | `RoofOptions` | `style`: `RoofStyle`; `origin`: 'eave' \| 'center' |
| `DoorGeometry` | Geometry | `DoorOptions` | `style`: `DoorStyle`; `operation`: `DoorOperation`; `hinge`: 'left' \| 'right'; `swingDirection`: 'in' \| 'out'; `trackPattern`: `DoorTrackPattern`; `slideSide`: 'left' \| 'right' \| 'bi-parting'; `handle`: `DoorHandleStyle`; `origin`: 'floor' \| 'center'; `part`: 'all' \| 'frame' \| 'leaves'; `pocketRecess`: 'proud' \| 'flush'; `grainDirection`: 'horizontal' \| 'vertical' |
| `WindowGeometry` | Geometry | `WindowOptions` | `style`: `WindowStyle`; `hinge`: 'left' \| 'right'; `interiorFrame`: 'full' \| 'flush-return'; `origin`: 'center' \| 'sill' |
| `RailingGeometry` | Geometry | `RailingOptions` | `style`: `RailingStyle`; `balusterProfile`: `RailingBalusterProfile`; `capStyle`: `RailingPonyCapStyle`; `mountStyle`: `RailingGlassMountStyle`; `origin`: 'floor' \| 'center' |
| `WallHandrailGeometry` | Geometry | `WallHandrailOptions` | `profile`: 'round' \| 'square' |
| `ColumnGeometry` | Geometry | `ColumnOptions` | `style`: 'tuscan' \| 'doric' \| 'fluted' \| 'square-pilaster' \| 'h-column'; `origin`: 'floor' \| 'center' |
| `ArchwayGeometry` | Geometry | `ArchwayOptions` | `profile`: 'semicircular' \| 'segmental' \| 'pointed'; `origin`: 'floor' \| 'center' |
| `createDoorGroup` | Helper | `DoorGroupOptions` | `style`: `DoorStyle`; `operation`: `DoorOperation`; `hinge`: 'left' \| 'right'; `swingDirection`: 'in' \| 'out'; `trackPattern`: `DoorTrackPattern`; `slideSide`: 'left' \| 'right' \| 'bi-parting'; `handle`: `DoorHandleStyle`; `origin`: 'floor' \| 'center'; `part`: 'all' \| 'frame' \| 'leaves'; `pocketRecess`: 'proud' \| 'flush'; `grainDirection`: 'horizontal' \| 'vertical' |
| `createWindowGroup` | Helper | `WindowGroupOptions` | `style`: `WindowStyle`; `hinge`: 'left' \| 'right'; `interiorFrame`: 'full' \| 'flush-return'; `origin`: 'center' \| 'sill' |
| `createElevatorGroup` | Helper | `ElevatorGroupOptions` | `doorType`: 'bi-parting' \| 'single-slide' \| 'none' |
| `createCeilingGroup` | Helper | `CeilingGroupOptions` | `origin`: 'top' \| 'bottom' \| 'center' |
| `createWallHandrailGroup` | Helper | `WallHandrailGroupOptions` | `profile`: 'round' \| 'square' |
| `createRecessedCove` | Helper | `RecessedCoveOptions` | `profile`: 'slot' \| 'shelf' \| 'recessed-led' |
| `createRecessedLinearChannel` | Helper | `RecessedLinearChannelOptions` | keys: `length`, `width`, `depth`, `flange`, `lensInset` |
<!-- mdformat on -->

- **Utilities:** `codeStairSpec`, `resolveDoorOrientation`, `checkPocketCavity`, `materials`, `buildWallNetwork`

<details><summary><strong>Exported Option Union Types (14)</strong></summary>

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Type | Allowed Values |
| :--- | :--- |
| `StairUndersideStyle` | `'solid'` \| `'sloped'` \| `'stepped'` |
| `RailingStyle` | `'baluster'` \| `'spindle'` \| `'horizontal-bar'` \| `'panel'` \| `'glass'` \| `'cable'` \| `'pony-wall'` |
| `RailingBalusterProfile` | `'square'` \| `'round'` \| `'turned'` |
| `RailingPonyCapStyle` | `'flush'` \| `'overhang'` \| `'none'` |
| `RailingGlassMountStyle` | `'channel'` \| `'spigot'` \| `'standoff'` |
| `StairSideRailingStyle` | `'none'` \| `'wall-handrail'` \| `'baluster'` \| `'spindle'` \| `'horizontal-bar'` \| `'panel'` \| `'glass'` \| `'cable'` \| `'pony-wall'` |
| `RoofStyle` | `'gable'` \| `'hip'` \| `'shed'` \| `'mansard'` \| `'gambrel'` \| `'flat-parapet'` |
| `DoorStyle` | `'flush'` \| `'panel-1'` \| `'panel-2'` \| `'panel-4'` \| `'panel-6'` \| `'vision-lite'` \| `'half-lite'` \| `'full-lite'` \| `'french'` \| `'louvered'` \| `'arched'` |
| `DoorTrackPattern` | `'OX'` \| `'XO'` \| `'OXO'` \| `'OXXO'` |
| `DoorOperation` | `'swing'` \| `'slider'` \| `'barn'` \| `'pocket'` \| `'bifold'` \| `'bypass'` \| `'sectional'` |
| `DoorHandleStyle` | `'lever'` \| `'knob'` \| `'push-bar'` \| `'pull'` \| `'edge-pull'` \| `'recessed-pull'` \| `'none'` |
| `WindowStyle` | `'fixed'` \| `'picture'` \| `'single-hung'` \| `'double-hung'` \| `'slider'` \| `'casement'` \| `'awning'` \| `'hopper'` \| `'mullion-grid'` \| `'arched'` \| `'round'` \| `'corner-90'` |
| `CeilingCoveStyle` | `'slot'` \| `'shelf'` \| `'recessed-led'` |
| `CeilingTrayProfile` | `'stepped'` \| `'beveled'` |
<!-- mdformat on -->

</details>

### `THREE.Interior` (`kits="interior"` / `three-live/kits/interior` / `three-live-kit-interior.min.js`)

Cabinets, cabinet runs, countertops, mirrors, vanities, showers, tubs, toilets, sinks, faucets, bath accessories, finish zones, appliances, interior & exterior light fixtures, fireplaces, and closet systems.

- `ClosetSystemGeometry` stacks each column's `columns[].sections[]` **top-to-bottom** (index `0` sits directly under the top cap; the last entry sits at the bottom above the toe-kick).
- `MirrorGeometry` and `createMirrorGroup` build standalone wall mirrors & medicine cabinets (`planarMirror: true` emits a separate front-facing reflective quad with `userData.xr.planarMirror`, and `backlit`/`frontLit` LED strips auto-tag `userData.xr.lighting`).
- `ShowerEnclosureGeometry` and `createShowerGroup` include integrated shower plumbing via `fixtures?: boolean | ShowerFixtureOptions` (`showerhead` accepts a single `ShowerheadType` or array such as `['ceiling-rain-square', 'wall-round']`, `handheld`, `valveStyle`, `bodyJets`) plus curbless `'wet-room'` partial `glassWidth` panels; there is no standalone `ShowerFixtureGeometry` class.
- `LightFixtureGeometry` and `createLightFixtureGroup` cover recessed cans, linear pendants, pendants (`globe | dome | cylinder | cone | ring | saucer | drum | lantern`), vanity bars, sconces, under-cabinet strips, track lights, flush mounts, and exterior `'path-bollard'` / `'uplight'` fixtures (`createLightFixtureGroup` auto-tags `userData.xr.lighting` and optional `pointLight`).
- `BathAccessoryGeometry` and `createBathAccessoryGroup` cover towel bars, heated towel rails, towel rings, toilet-paper holders, robe hooks, grab bars, and `'floating-shelf'` (with optional `ledStrip: 'down' | 'up' | 'up-down'`).

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Export | Kind | Options Type | Key Option Enums / Fields |
| :--- | :--- | :--- | :--- |
| `CabinetGeometry` | Geometry | `CabinetOptions` | `type`: `CabinetType`; `construction`: `CabinetConstruction`; `overlay`: `CabinetOverlay`; `baseStyle`: `CabinetBaseStyle`; `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle`; `doorHardware`: `CabinetHardwareStyle`; `drawerHardware`: `CabinetHardwareStyle`; `knobShape`: 'round' \| 'square' \| 't-knob'; `barProfile`: 'round' \| 'square'; `hardwarePosition`: 'auto' \| 'top' \| 'middle' \| 'bottom'; `blindSide`: 'left' \| 'right'; `endPanels`: 'none' \| 'left' \| 'right' \| 'both'; `backPanelStyle`: 'plain' \| 'shaker' \| 'fluted' \| 'beadboard' |
| `CabinetRunGeometry` | Geometry | `CabinetRunOptions` | `type`: `CabinetType`; `construction`: `CabinetConstruction`; `overlay`: `CabinetOverlay`; `baseStyle`: `CabinetBaseStyle`; `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle`; `doorHardware`: `CabinetHardwareStyle`; `drawerHardware`: `CabinetHardwareStyle`; `knobShape`: 'round' \| 'square' \| 't-knob'; `barProfile`: 'round' \| 'square'; `hardwarePosition`: 'auto' \| 'top' \| 'middle' \| 'bottom'; `endPanels`: 'none' \| 'left' \| 'right' \| 'both'; `align`: 'center' \| 'left' |
| `CountertopGeometry` | Geometry | `CountertopGeometryOptions` | `sideSplash`: 'none' \| 'left' \| 'right' \| 'both'; `edgeProfile`: `CountertopEdgeProfile`; `waterfall`: 'none' \| 'left' \| 'right' \| 'both' |
| `MirrorGeometry` | Geometry | `MirrorOptions` | `shape`: `VanityMirrorShape`; `frame`: 'none' \| 'thin-metal' \| 'wood' \| 'beveled' |
| `VanityGeometry` | Geometry | `VanityOptions` | `mounting`: 'floor' \| 'floating' \| 'legs' \| 'console'; `basinStyle`: 'undermount' \| 'vessel' \| 'drop-in' \| 'integrated-trough'; `basinShape`: 'rect' \| 'oval' \| 'round' \| 'trough'; `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle`; `doorHardware`: `CabinetHardwareStyle`; `drawerHardware`: `CabinetHardwareStyle`; `knobShape`: 'round' \| 'square' \| 't-knob'; `barProfile`: 'round' \| 'square'; `construction`: `CabinetConstruction`; `overlay`: `CabinetOverlay`; `endPanels`: 'none' \| 'left' \| 'right' \| 'both' |
| `ShowerEnclosureGeometry` | Geometry | `ShowerEnclosureOptions` | `layout`: 'alcove' \| 'corner' \| 'walkin' \| 'neo-angle' \| 'tub-shower' \| 'wet-room'; `doorType`: 'hinged' \| 'pivot' \| 'sliding' \| 'bypass-double' \| 'bifold' \| 'none'; `frameStyle`: 'frameless' \| 'semi-frameless' \| 'framed' \| 'grid-mullion'; `drainStyle`: 'linear-center' \| 'linear-wall' \| 'point-center'; `fixtureWall`: 'left' \| 'right' \| 'back'; `fixtures`: `ShowerFixtureOptions` (`valveStyle`: 'single-lever' \| 'thermostatic-dual' \| 'digital-pad') |
| `TubGeometry` | Geometry | `TubOptions` | `style`: `TubStyle`; `drainEnd`: 'left' \| 'right' \| 'center'; `apronStyle`: 'flat' \| 'fluted'; `filler`: 'floor-mount' \| 'deck-mount' \| 'wall-mount' |
| `ToiletGeometry` | Geometry | `ToiletOptions` | `mount`: `ToiletMount`; `tank`: `ToiletTank`; `style`: `ToiletStyle`; `bowlShape`: `ToiletBowlShape`; `flush`: `ToiletFlush` |
| `BathAccessoryGeometry` | Geometry | `BathAccessoryOptions` | `type`: `BathAccessoryType`; `profile`: 'round' \| 'square'; `shelfSlot`: 'glass' \| 'wood' \| 'metal'; `ledStrip`: 'none' \| 'down' \| 'up' \| 'up-down' |
| `SinkGeometry` | Geometry | `SinkOptions` | `category`: `SinkCategory`; `style`: `SinkStyle`; `shape`: `SinkShape`; `dividerHeight`: 'full' \| 'low'; `apronStyle`: 'flat' \| 'curved' \| 'fluted'; `drainboard`: 'left' \| 'right'; `drainPosition`: 'center' \| 'rear' \| 'rear-left' \| 'rear-right' |
| `FaucetGeometry` | Geometry | `FaucetOptions` | `category`: `FaucetCategory`; `style`: `FaucetStyle`; `spoutProfile`: `FaucetSpoutProfile`; `sprayHead`: 'none' \| 'pull-down'; `handleStyle`: `FaucetHandleStyle`; `handlePosition`: 'right' \| 'left' \| 'top' \| 'front'; `escutcheon`: 'none' \| 'single-plate' \| 'rosettes' |
| `FinishZoneGeometry` | Geometry | `FinishZoneOptions` | `plane`: 'wall' \| 'floor'; `pattern`: `FinishZonePattern` |
| `ApplianceGeometry` | Geometry | `ApplianceOptions` | `type`: `ApplianceType`; `fuel`: 'induction' \| 'gas' \| 'radiant'; `controls`: 'top-hidden' \| 'front'; `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle` |
| `LightFixtureGeometry` | Geometry | `LightFixtureOptions` | `type`: `LightFixtureType`; `shade`: 'globe' \| 'dome' \| 'cylinder' \| 'cone' \| 'ring' \| 'saucer' \| 'drum' \| 'lantern'; `shape`: 'round' \| 'square'; `orientation`: 'horizontal' \| 'vertical' |
| `FireplaceGeometry` | Geometry | `FireplaceOptions` | `style`: `FireplaceStyle` |
| `ClosetSystemGeometry` | Geometry | `ClosetSystemOptions` | `columns[].sections[]` (top-to-bottom): `ClosetSectionSpec` ('hanging-single' \| 'hanging-double' \| 'shelves' \| 'drawers' \| 'shoe-rack'); `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle`; `carcassInterior`: `InteriorMaterialSlot`; `carcassExterior`: `InteriorMaterialSlot` |
| `createMaterial` | Helper | — | — |
| `createCabinetGroup` | Helper | `CabinetGroupOptions` | `type`: `CabinetType`; `construction`: `CabinetConstruction`; `overlay`: `CabinetOverlay`; `baseStyle`: `CabinetBaseStyle`; `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle`; `doorHardware`: `CabinetHardwareStyle`; `drawerHardware`: `CabinetHardwareStyle`; `knobShape`: 'round' \| 'square' \| 't-knob'; `barProfile`: 'round' \| 'square'; `hardwarePosition`: 'auto' \| 'top' \| 'middle' \| 'bottom'; `blindSide`: 'left' \| 'right'; `endPanels`: 'none' \| 'left' \| 'right' \| 'both'; `backPanelStyle`: 'plain' \| 'shaker' \| 'fluted' \| 'beadboard'; `hinge`: 'left' \| 'right' |
| `createCabinetRunGroup` | Helper | `CabinetRunOptions` | `type`: `CabinetType`; `construction`: `CabinetConstruction`; `overlay`: `CabinetOverlay`; `baseStyle`: `CabinetBaseStyle`; `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle`; `doorHardware`: `CabinetHardwareStyle`; `drawerHardware`: `CabinetHardwareStyle`; `knobShape`: 'round' \| 'square' \| 't-knob'; `barProfile`: 'round' \| 'square'; `hardwarePosition`: 'auto' \| 'top' \| 'middle' \| 'bottom'; `endPanels`: 'none' \| 'left' \| 'right' \| 'both'; `align`: 'center' \| 'left' |
| `createToiletGroup` | Helper | `ToiletGroupOptions` | `mount`: `ToiletMount`; `tank`: `ToiletTank`; `style`: `ToiletStyle`; `bowlShape`: `ToiletBowlShape`; `flush`: `ToiletFlush` |
| `createVanityGroup` | Helper | `VanityGroupOptions` | `mounting`: 'floor' \| 'floating' \| 'legs' \| 'console'; `basinStyle`: 'undermount' \| 'vessel' \| 'drop-in' \| 'integrated-trough'; `basinShape`: 'rect' \| 'oval' \| 'round' \| 'trough'; `doorStyle`: `CabinetDoorStyle`; `hardware`: `CabinetHardwareStyle`; `doorHardware`: `CabinetHardwareStyle`; `drawerHardware`: `CabinetHardwareStyle`; `knobShape`: 'round' \| 'square' \| 't-knob'; `barProfile`: 'round' \| 'square'; `construction`: `CabinetConstruction`; `overlay`: `CabinetOverlay`; `endPanels`: 'none' \| 'left' \| 'right' \| 'both' |
| `createMirrorGroup` | Helper | `MirrorGroupOptions` | `shape`: `VanityMirrorShape`; `frame`: 'none' \| 'thin-metal' \| 'wood' \| 'beveled' |
| `createBathAccessoryGroup` | Helper | `BathAccessoryGroupOptions` | `type`: `BathAccessoryType`; `profile`: 'round' \| 'square'; `shelfSlot`: 'glass' \| 'wood' \| 'metal'; `ledStrip`: 'none' \| 'down' \| 'up' \| 'up-down' |
| `createShowerGroup` | Helper | `ShowerGroupOptions` | `layout`: 'alcove' \| 'corner' \| 'walkin' \| 'neo-angle' \| 'tub-shower' \| 'wet-room'; `doorType`: 'hinged' \| 'pivot' \| 'sliding' \| 'bypass-double' \| 'bifold' \| 'none'; `frameStyle`: 'frameless' \| 'semi-frameless' \| 'framed' \| 'grid-mullion'; `drainStyle`: 'linear-center' \| 'linear-wall' \| 'point-center'; `fixtureWall`: 'left' \| 'right' \| 'back'; `fixtures`: `ShowerFixtureOptions` (`valveStyle`: 'single-lever' \| 'thermostatic-dual' \| 'digital-pad') |
| `createLightFixtureGroup` | Helper | `LightFixtureGroupOptions` | `type`: `LightFixtureType`; `shade`: 'globe' \| 'dome' \| 'cylinder' \| 'cone' \| 'ring' \| 'saucer' \| 'drum' \| 'lantern'; `shape`: 'round' \| 'square'; `orientation`: 'horizontal' \| 'vertical' |
<!-- mdformat on -->

- **Utilities:** `materials`, `standardClearances`

<details><summary><strong>Exported Option Union Types (30)</strong></summary>

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Type | Allowed Values |
| :--- | :--- |
| `InteriorMaterialSlot` | `'cabinet_box'` \| `'cabinet_interior'` \| `'toe_kick'` \| `'cabinet_front'` \| `'countertop'` \| `'backsplash'` \| `'hardware'` \| `'reveal'` \| `'glass'` \| `'mirror_frame'` \| `'mirror_glass'` \| `'ceramic'` \| `'basin'` \| `'toilet_seat'` \| `'tile'` \| `'shower_pan'` \| `'shower_niche'` \| `'metal'` \| `'wood'` \| `'appliance_body'` \| `'appliance_trim'` \| `'emissive'` |
| `InteriorFinishPreset` | `'polished-chrome'` \| `'brushed-nickel'` \| `'matte-black'` \| `'brushed-brass'` \| `'satin-brass'` \| `'champagne-bronze'` \| `'oil-rubbed-bronze'` \| `'brushed-stainless'` \| `'gunmetal'` \| `'porcelain-white'` \| `'porcelain-matte-white'` \| `'porcelain-matte-black'` \| `'stainless-steel'` \| `'fireclay-white'` \| `'cast-iron-enameled'` \| `'composite-matte-black'` \| `'composite-stone'` \| `'hammered-copper'` \| `'acrylic-white'` \| `'solid-surface-matte'` \| `'white-oak'` \| `'walnut'` \| `'maple-interior'` \| `'matte-white'` \| `'satin-white'` \| `'warm-gray'` \| `'shadow-reveal'` \| `'charcoal'` \| `'sage-green'` \| `'navy'` \| `'honed-marble'` \| `'polished-marble'` \| `'white-quartz'` \| `'soapstone'` \| `'concrete'` \| `'butcher-block'` \| `'terrazzo'` \| `'clear-glass'` \| `'frosted-glass'` \| `'reeded-glass'` \| `'smoked-glass'` \| `'mirror'` \| `'white-ceramic-tile'` \| `'matte-porcelain-tile'` \| `'hex-mosaic-tile'` \| `'herringbone-tile'` \| `'plaster-white'` \| `'warm-led'` |
| `InteriorClearanceStandard` | `'nkba'` \| `'ada'` \| `'metric-eu'` |
| `CabinetType` | `'base'` \| `'upper'` \| `'tall'` \| `'island'` \| `'bridge'` \| `'sink-base'` \| `'appliance-tall'` \| `'corner-blind'` \| `'corner-diagonal'` \| `'corner-l'` \| `'floating'` \| `'open-shelf'` |
| `CabinetDoorStyle` | `'slab'` \| `'shaker'` \| `'slim-shaker'` \| `'recessed'` \| `'raised-panel'` \| `'beveled'` \| `'beadboard'` \| `'fluted'` \| `'louvered'` \| `'glass'` \| `'j-pull'` \| `'gola'` |
| `CabinetHardwareStyle` | `'none'` \| `'push-to-open'` \| `'integrated-j'` \| `'gola-channel'` \| `'knob'` \| `'bar'` \| `'edge'` \| `'cup'` \| `'recessed'` \| `'ring'` |
| `CabinetConstruction` | `'frameless'` \| `'face-frame'` |
| `CabinetOverlay` | `'full'` \| `'partial'` \| `'inset'` \| `'beaded-inset'` |
| `CabinetBaseStyle` | `'toe-kick'` \| `'none'` \| `'plinth'` \| `'legs'` \| `'tapered-legs'` |
| `CountertopEdgeProfile` | `'square'` \| `'eased'` \| `'beveled'` \| `'bullnose'` \| `'half-bullnose'` \| `'ogee'` \| `'mitered-apron'` |
| `VanityMirrorShape` | `'rect'` \| `'rounded-rect'` \| `'pill'` \| `'round'` \| `'arch'` |
| `ShowerheadType` | `'wall-round'` \| `'wall-square'` \| `'ceiling-rain-round'` \| `'ceiling-rain-square'` \| `'none'` |
| `TubStyle` | `'freestanding'` \| `'freestanding-oval'` \| `'freestanding-rect'` \| `'freestanding-slipper'` \| `'alcove'` \| `'drop-in'` \| `'undermount'` \| `'corner'` \| `'clawfoot'` \| `'japanese-soaking'` |
| `ToiletMount` | `'floor'` \| `'wall-hung'` |
| `ToiletTank` | `'two-piece'` \| `'one-piece'` \| `'tankless'` \| `'concealed'` \| `'flushometer'` |
| `ToiletStyle` | `'skirted'` \| `'standard'` \| `'square-modern'` |
| `ToiletBowlShape` | `'elongated'` \| `'round'` \| `'d-shape'` |
| `ToiletFlush` | `'lever-left'` \| `'lever-right'` \| `'top-dual-button'` \| `'wall-plate-rect'` \| `'wall-plate-round'` \| `'sensor'` \| `'none'` |
| `BathAccessoryType` | `'towel-bar'` \| `'heated-towel-rail'` \| `'towel-ring'` \| `'tp-holder'` \| `'robe-hook'` \| `'grab-bar'` \| `'floating-shelf'` |
| `SinkCategory` | `'kitchen'` \| `'bathroom'` \| `'utility'` |
| `SinkStyle` | `'undermount'` \| `'drop-in'` \| `'apron-front'` \| `'vessel'` \| `'pedestal'` \| `'wall-hung'` |
| `SinkShape` | `'rect'` \| `'oval'` \| `'round'` \| `'d-shape'` \| `'trough'` |
| `FaucetCategory` | `'kitchen'` \| `'bathroom'` \| `'tub'` |
| `FaucetStyle` | `'gooseneck'` \| `'low-arc'` \| `'wall-mount'` \| `'floor-tub-filler'` \| `'vessel-tall'` \| `'commercial-spring'` |
| `FaucetSpoutProfile` | `'round'` \| `'square'` \| `'flat-waterfall'` |
| `FaucetHandleStyle` | `'lever'` \| `'pin-lever'` \| `'cross'` \| `'knob'` |
| `FinishZonePattern` | `'flat'` \| `'slat-wall'` \| `'board-and-batten'` \| `'wainscoting'` \| `'picture-frame'` \| `'beadboard'` |
| `ApplianceType` | `'refrigerator'` \| `'wine-cooler'` \| `'range'` \| `'cooktop'` \| `'wall-oven'` \| `'microwave'` \| `'range-hood'` \| `'dishwasher'` \| `'washer'` \| `'dryer'` |
| `LightFixtureType` | `'recessed'` \| `'linear-pendant'` \| `'pendant'` \| `'vanity-bar'` \| `'sconce'` \| `'under-cabinet-strip'` \| `'track'` \| `'flush-mount'` \| `'path-bollard'` \| `'uplight'` |
| `FireplaceStyle` | `'linear-recessed'` \| `'corner-2sided'` \| `'peninsula-3sided'` \| `'traditional-mantel'` |
<!-- mdformat on -->

</details>

### `THREE.Furniture` (`kits="furniture"` / `three-live/kits/furniture` / `three-live-kit-furniture.min.js`)

Sofas, lounge chairs, beds, nightstands, tables, dining sets, chairs, desks, stools, credenzas, rugs, lamps, and planters.

- Pass `THREE.Furniture.materials(geometry, spec)` (or `createMaterial(preset, overrides)`) to resolve semantic slots (`wood`, `upholstery`, `metal`, `glass`, `stone`, `emissive`, `shade`, etc.) from built-in `FINISH_PRESETS`.

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Export | Kind | Options Type | Key Option Enums / Fields |
| :--- | :--- | :--- | :--- |
| `SofaGeometry` | Geometry | `SofaOptions` | `detail`: `FurnitureDetail`; `shape`: `SofaShape`; `arms`: `SofaArmStyle`; `back`: `SofaBackStyle`; `legs`: `SofaLegStyle` |
| `LoungeChairGeometry` | Geometry | `LoungeChairOptions` | `detail`: `FurnitureDetail`; `type`: `LoungeChairType`; `arms`: `LoungeChairArmStyle`; `legs`: `LoungeChairLegStyle` |
| `BedGeometry` | Geometry | `BedOptions` | `detail`: `FurnitureDetail`; `size`: `BedSize`; `frame`: `BedFrameStyle`; `headboard`: `BedHeadboardStyle`; `legs`: `BedLegStyle` |
| `NightstandGeometry` | Geometry | `NightstandOptions` | `detail`: `FurnitureDetail`; `storage`: `NightstandStorageStyle`; `base`: `CaseBaseStyle`; `frontStyle`: `CaseFrontStyle`; `hardware`: `CaseHardwareStyle`; `topEdge`: `TopEdgeStyle` |
| `TableGeometry` | Geometry | `TableOptions` | `detail`: `FurnitureDetail`; `topShape`: `TableTopShape`; `topEdge`: `TopEdgeStyle`; `base`: `TableBaseStyle` |
| `ChairGeometry` | Geometry | `ChairOptions` | `detail`: `FurnitureDetail`; `base`: `ChairBaseStyle`; `back`: `ChairBackStyle`; `arms`: `ChairArmStyle`; `seat`: `ChairSeatStyle` |
| `DeskGeometry` | Geometry | `DeskOptions` | `detail`: `FurnitureDetail`; `base`: `DeskBaseStyle`; `topEdge`: `TopEdgeStyle`; `returnSide`: 'none' \| 'left' \| 'right' |
| `StoolGeometry` | Geometry | `StoolOptions` | `detail`: `FurnitureDetail`; `base`: `StoolBaseStyle`; `seatShape`: `StoolSeatShape`; `back`: `StoolBackStyle`; `footrest`: `StoolFootrestStyle` |
| `CredenzaGeometry` | Geometry | `CredenzaOptions` | `detail`: `FurnitureDetail`; `layout`: `CredenzaLayout`; `base`: `CaseBaseStyle`; `frontStyle`: `CaseFrontStyle`; `hardware`: `CaseHardwareStyle`; `topEdge`: `TopEdgeStyle` |
| `RugGeometry` | Geometry | `RugOptions` | `detail`: `FurnitureDetail`; `shape`: `RugShape` |
| `LampGeometry` | Geometry | `LampOptions` | `detail`: `FurnitureDetail`; `mount`: `LampMount`; `shade`: `LampShadeStyle`; `base`: `LampBaseStyle` |
| `PlanterGeometry` | Geometry | `PlanterOptions` | `detail`: `FurnitureDetail`; `shape`: `PlanterShape`; `stand`: `PlanterStandStyle` |
| `createMaterial` | Helper | — | — |
| `createDiningSet` | Helper | `DiningSetOptions` | `detail`: `FurnitureDetail` |
| `createPlanter` | Helper | `PlanterGroupOptions` | `detail`: `FurnitureDetail`; `shape`: `PlanterShape`; `stand`: `PlanterStandStyle` |
| `createLampGroup` | Helper | `LampGroupOptions` | `detail`: `FurnitureDetail`; `mount`: `LampMount`; `shade`: `LampShadeStyle`; `base`: `LampBaseStyle` |
| `createCredenzaGroup` | Helper | `CredenzaGroupOptions` | `detail`: `FurnitureDetail`; `layout`: `CredenzaLayout`; `base`: `CaseBaseStyle`; `frontStyle`: `CaseFrontStyle`; `hardware`: `CaseHardwareStyle`; `topEdge`: `TopEdgeStyle` |
| `createNightstandGroup` | Helper | `NightstandGroupOptions` | `detail`: `FurnitureDetail`; `storage`: `NightstandStorageStyle`; `base`: `CaseBaseStyle`; `frontStyle`: `CaseFrontStyle`; `hardware`: `CaseHardwareStyle`; `topEdge`: `TopEdgeStyle` |
<!-- mdformat on -->

- **Utilities:** `materials`

<details><summary><strong>Exported Option Union Types (37)</strong></summary>

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Type | Allowed Values |
| :--- | :--- |
| `FurnitureDetail` | `'low'` \| `'medium'` \| `'high'` |
| `FurnitureMaterialSlot` | `'wood'` \| `'top'` \| `'metal'` \| `'hardware'` \| `'ceramic'` \| `'glass'` \| `'stone'` \| `'emissive'` \| `'upholstery'` \| `'accent_fabric'` \| `'bedding'` \| `'rug'` \| `'rug_border'` \| `'shade'` \| `'soil'` |
| `FurnitureFinishPreset` | `'white-oak'` \| `'walnut'` \| `'maple-interior'` \| `'teak'` \| `'matte-white'` \| `'satin-white'` \| `'matte-black'` \| `'warm-gray'` \| `'charcoal'` \| `'sage-green'` \| `'navy'` \| `'brushed-brass'` \| `'satin-brass'` \| `'brushed-nickel'` \| `'polished-chrome'` \| `'oil-rubbed-bronze'` \| `'gunmetal'` \| `'honed-marble'` \| `'white-quartz'` \| `'terrazzo'` \| `'concrete'` \| `'porcelain-white'` \| `'porcelain-matte-white'` \| `'terracotta'` \| `'clear-glass'` \| `'frosted-glass'` \| `'reeded-glass'` \| `'smoked-glass'` \| `'warm-white-led'` \| `'linen-oat'` \| `'linen-white'` \| `'boucle-cream'` \| `'wool-taupe'` \| `'wool-charcoal'` \| `'velvet-sage'` \| `'velvet-navy'` \| `'velvet-terracotta'` \| `'canvas-sand'` \| `'saddle-leather'` \| `'cognac-leather'` \| `'espresso-leather'` \| `'black-leather'` \| `'woven-rattan'` \| `'washi-paper'` \| `'potting-soil'` |
| `SofaShape` | `'straight'` \| `'l-left'` \| `'l-right'` \| `'daybed'` |
| `SofaArmStyle` | `'track'` \| `'rolled'` \| `'sloped'` \| `'none'` |
| `SofaBackStyle` | `'cushioned'` \| `'tight'` \| `'tufted'` \| `'low'` |
| `SofaLegStyle` | `'tapered'` \| `'straight'` \| `'sled'` \| `'plinth'` |
| `LoungeChairType` | `'armchair'` \| `'accent'` \| `'chaise'` |
| `LoungeChairArmStyle` | `'track'` \| `'wood-open'` \| `'sloped'` \| `'none'` |
| `LoungeChairLegStyle` | `'tapered'` \| `'straight'` \| `'sled'` \| `'swivel'` |
| `BedSize` | `'twin'` \| `'full'` \| `'queen'` \| `'king'` \| `'cal-king'` |
| `BedFrameStyle` | `'platform'` \| `'panel'` \| `'upholstered'` \| `'canopy'` |
| `BedHeadboardStyle` | `'panel'` \| `'upholstered'` \| `'slatted'` \| `'tufted'` \| `'wingback'` \| `'none'` |
| `BedLegStyle` | `'recessed'` \| `'tapered'` \| `'straight'` \| `'plinth'` |
| `CaseBaseStyle` | `'legs'` \| `'tapered-legs'` \| `'sled'` \| `'plinth'` \| `'floating'` |
| `CaseFrontStyle` | `'slab'` \| `'shaker'` \| `'fluted'` \| `'slatted'` \| `'glass'` \| `'recessed-pull'` |
| `CaseHardwareStyle` | `'none'` \| `'knob'` \| `'bar'` \| `'edge'` \| `'recessed'` |
| `TopEdgeStyle` | `'square'` \| `'beveled'` \| `'bullnose'` \| `'chamfered'` |
| `NightstandStorageStyle` | `'drawer'` \| `'two-drawer'` \| `'drawer-shelf'` \| `'open-shelf'` \| `'door'` |
| `TableTopShape` | `'rectangle'` \| `'round'` \| `'oval'` \| `'racetrack'` |
| `TableBaseStyle` | `'four-leg'` \| `'tapered-leg'` \| `'pedestal'` \| `'double-pedestal'` \| `'trestle'` \| `'sled'` \| `'drum'` |
| `ChairBaseStyle` | `'four-leg'` \| `'tapered-leg'` \| `'cantilever'` \| `'sled'` \| `'swivel'` \| `'caster-5star'` |
| `ChairBackStyle` | `'crest'` \| `'spindle'` \| `'slat'` \| `'solid'` \| `'wishbone'` \| `'mesh'` |
| `ChairArmStyle` | `'none'` \| `'open'` \| `'closed'` \| `'t-arm'` |
| `ChairSeatStyle` | `'upholstered'` \| `'wood'` \| `'molded'` |
| `DeskBaseStyle` | `'four-leg'` \| `'panel'` \| `'trestle'` \| `'sled'` \| `'pedestal-left'` \| `'pedestal-right'` \| `'pedestal-both'` \| `'standing'` |
| `StoolBaseStyle` | `'pedestal'` \| `'four-leg'` \| `'tapered-leg'` \| `'sled'` |
| `StoolSeatShape` | `'round'` \| `'saddle'` \| `'square'` |
| `StoolBackStyle` | `'none'` \| `'low'` \| `'mid'` |
| `StoolFootrestStyle` | `'ring'` \| `'rail'` \| `'none'` |
| `CredenzaLayout` | `'doors'` \| `'drawers'` \| `'doors-center-drawers'` \| `'doors-open-shelf'` |
| `RugShape` | `'rectangle'` \| `'round'` \| `'oval'` \| `'runner'` |
| `LampMount` | `'table'` \| `'floor'` \| `'arc'` \| `'desk'` |
| `LampShadeStyle` | `'drum'` \| `'empire'` \| `'dome'` \| `'globe'` \| `'lantern'` \| `'cone'` \| `'cylinder'` |
| `LampBaseStyle` | `'ceramic-vase'` \| `'column'` \| `'tripod'` \| `'weighted-disc'` \| `'block'` |
| `PlanterShape` | `'cylinder'` \| `'tapered'` \| `'bowl'` \| `'cube'` \| `'trough'` \| `'fluted'` |
| `PlanterStandStyle` | `'none'` \| `'wood-cross'` \| `'metal-ring'` \| `'legs'` |
<!-- mdformat on -->

</details>

### `THREE.Landscape` (`kits="landscape"` / `three-live/kits/landscape` / `three-live-kit-landscape.min.js`)

Trees, shrubs/grasses/ferns/groundcover patches, heightfield terrain & composable radial horizon skirts, raised decks, retaining walls, pathways, fences, and interactive yard gates.

- Use `createTree(options, materials)` and `createPlantPatch(options, materials)` for ready-to-add multi-material / instanced vegetation groups, or `TreeGeometry` / `PlantGeometry` for raw geometries.
- Use `createTerrainGroup({ radialSkirt: true })` for a lot terrain paired with a non-shadow-casting, `boundsIgnore: true` radial horizon skirt, and `createGateGroup` for `KHR_interactivity`-hinged yard gates matching `FenceGeometry`.

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Export | Kind | Options Type | Key Option Enums / Fields |
| :--- | :--- | :--- | :--- |
| `TreeGeometry` | Geometry | `TreeOptions` | `habit`: `TreeHabit`; `detail`: `LandscapeDetail` |
| `PlantGeometry` | Geometry | `PlantOptions` | `kind`: `PlantKind`; `detail`: `LandscapeDetail` |
| `TerrainGeometry` | Geometry | `TerrainOptions` | `detail`: `LandscapeDetail` |
| `RetainingWallGeometry` | Geometry | `RetainingWallOptions` | `detail`: `LandscapeDetail` |
| `PathGeometry` | Geometry | `PathOptions` | `detail`: `LandscapeDetail` |
| `FenceGeometry` | Geometry | `FenceOptions` | `style`: `FenceStyle`; `orientation`: `FenceOrientation`; `postSide`: `FencePostSide`; `gradeMode`: `FenceGradeMode`; `detail`: `LandscapeDetail` |
| `DeckGeometry` | Geometry | `DeckOptions` | `boardOrientation`: 'x' \| 'z'; `detail`: `LandscapeDetail` |
| `GateGeometry` | Geometry | `GateOptions` | `style`: `FenceStyle`; `orientation`: `FenceOrientation`; `hinge`: 'left' \| 'right'; `swingDirection`: 'in' \| 'out'; `latch`: `GateLatchStyle`; `detail`: `LandscapeDetail` |
| `createTree` | Helper | `TreeOptions` | `habit`: `TreeHabit`; `detail`: `LandscapeDetail` |
| `createPlantPatch` | Helper | `PlantPatchOptions` | `kind`: `PlantKind`; `detail`: `LandscapeDetail` |
| `createTerrainGroup` | Helper | `TerrainGroupOptions` | `detail`: `LandscapeDetail` |
| `createGateGroup` | Helper | `GateGroupOptions` | `style`: `FenceStyle`; `orientation`: `FenceOrientation`; `hinge`: 'left' \| 'right'; `swingDirection`: 'in' \| 'out'; `latch`: `GateLatchStyle`; `detail`: `LandscapeDetail` |
<!-- mdformat on -->

- **Utilities:** `materials`

<details><summary><strong>Exported Option Union Types (8)</strong></summary>

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Type | Allowed Values |
| :--- | :--- |
| `LandscapeDetail` | `'low'` \| `'medium'` \| `'high'` |
| `TreeHabit` | `'spreading'` \| `'oval'` \| `'columnar'` \| `'conifer'` \| `'multi-stem'` \| `'palm'` |
| `PlantKind` | `'shrub'` \| `'grass'` \| `'fern'` \| `'groundcover'` |
| `FenceStyle` | `'board'` \| `'shiplap'` \| `'picket'` |
| `FenceOrientation` | `'horizontal'` \| `'vertical'` |
| `FencePostSide` | `'center'` \| `'back'` \| `'front'` |
| `FenceGradeMode` | `'stepped'` \| `'raked'` |
| `GateLatchStyle` | `'lever'` \| `'thumb'` \| `'none'` |
<!-- mdformat on -->

</details>

### `THREE.Mechanical` (`kits="mechanical"` / `three-live/kits/mechanical` / `three-live-kit-mechanical.min.js`)

Involute spur/bevel/ring gears, racks, pulleys, ISO metric bolts/nuts/washers, stepped shafts, couplers, bearings, pillow blocks, helical springs, flanges, and structural extrusions.

- Use `metricFastener(size)` for ISO thread specs, `gearMeshDistance(gearA, gearB)` (pass gear geometries or `{ module, teeth, internal? }` objects) for exact center distances, ratio, and phase offset, and `motion` helpers for `KHR_interactivity` gear trains, crank-sliders, racks, hinges, and linear slides.

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Export | Kind | Options Type | Key Option Enums / Fields |
| :--- | :--- | :--- | :--- |
| `SpurGearGeometry` | Geometry | `SpurGearOptions` | keys: `module`, `teeth`, `pressureAngleDeg`, `thickness`, `bore`, `boreRadius`, `keywayWidth`, … |
| `BevelGearGeometry` | Geometry | `BevelGearOptions` | keys: `module`, `teeth`, `mateTeeth`, `coneAngleDeg`, `pressureAngleDeg`, `faceWidth`, `thickness`, … |
| `InternalRingGearGeometry` | Geometry | `InternalRingGearOptions` | keys: `module`, `teeth`, `outerRadius`, `pressureAngleDeg`, `thickness`, `boltCount`, `boltHoles`, … |
| `RackGeometry` | Geometry | `RackOptions` | keys: `module`, `teeth`, `pressureAngleDeg`, `thickness`, `width`, `backHeight` |
| `PulleyGeometry` | Geometry | `PulleyOptions` | `profile`: `PulleyProfileKind` |
| `BoltGeometry` | Geometry | `BoltOptions` | `headType`: 'hex' \| 'socket' \| 'countersunk' \| 'button'; `origin`: 'bearing' \| 'center' |
| `NutGeometry` | Geometry | `NutOptions` | `nutType`: 'hex' \| 'flange' \| 'nyloc' |
| `WasherGeometry` | Geometry | `WasherOptions` | keys: `preset`, `scale`, `innerDiameter`, `outerDiameter`, `thickness`, `chamfer`, `radialSegments` |
| `ShaftGeometry` | Geometry | `ShaftOptions` | keys: `segments`, `steps`, `diameter`, `radius`, `length`, `chamfer`, `bore`, … |
| `ShaftCouplerGeometry` | Geometry | `ShaftCouplerOptions` | `style`: `ShaftCouplerStyle` |
| `BearingGeometry` | Geometry | `BearingOptions` | keys: `innerDiameter`, `innerRadius`, `outerDiameter`, `outerRadius`, `width`, `balls`, `shielded`, … |
| `PillowBlockGeometry` | Geometry | `PillowBlockOptions` | keys: `bore`, `shaftDiameter`, `boreRadius`, `centerHeight`, `baseLength`, `baseWidth`, `baseThickness`, … |
| `HelicalSpringGeometry` | Geometry | `HelicalSpringOptions` | keys: `meanRadius`, `wireRadius`, `coils`, `length`, `flatEnds`, `tubularSegments`, `radialSegments` |
| `FlangePlateGeometry` | Geometry | `FlangePlateOptions` | keys: `outerRadius`, `thickness`, `bore`, `boreRadius`, `boltCount`, `boltHoles`, `boltCircleRadius`, … |
| `ProfileExtrusionGeometry` | Geometry | `ProfileExtrusionOptions` | `profile`: `StructuralProfileKind` |
<!-- mdformat on -->

- **Utilities:** `metricFastener`, `gearMeshDistance`, `motion`

<details><summary><strong>Exported Option Union Types (3)</strong></summary>

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Type | Allowed Values |
| :--- | :--- |
| `PulleyProfileKind` | `'v-belt'` \| `'flat'` \| `'timing'` |
| `ShaftCouplerStyle` | `'jaw-spider'` \| `'rigid-clamp'` |
| `StructuralProfileKind` | `'t-slot'` \| `'i-beam'` \| `'c-channel'` \| `'l-angle'` \| `'rect-tube'` \| `'round-tube'` \| `'hex-bar'` |
<!-- mdformat on -->

</details>

### `THREE.Industrial` (`kits="industrial"` / `three-live/kits/industrial` / `three-live-kit-industrial.min.js`)

Pipe runs and fittings, valves, centrifugal pumps, pallet racks, conveyors, catwalk platforms, ladders, safety barriers, and storage tanks.

- Use `nominalPipeSpec(nps)` for ASME pipe OD/wall lookups, `createValveGroup` for interactive valves, and `flowArrowsAlongRun` for animated/visualized flow indicators.

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Export | Kind | Options Type | Key Option Enums / Fields |
| :--- | :--- | :--- | :--- |
| `PipeRunGeometry` | Geometry | `PipeRunOptions` | keys: `size`, `waypoints`, `outerDiameter`, `radius`, `bendRadius`, `flangedEnds`, `flangeDiameter`, … |
| `PipeFittingGeometry` | Geometry | `PipeFittingOptions` | `kind`: 'elbow-90' \| 'elbow-45' \| 'tee' \| 'cross' \| 'reducer' \| 'eccentric-reducer' \| 'cap' |
| `ValveGeometry` | Geometry | `ValveOptions` | `kind`: 'gate-handwheel' \| 'ball-lever' \| 'butterfly' \| 'pneumatic-control' \| 'check' |
| `CentrifugalPumpGeometry` | Geometry | `CentrifugalPumpOptions` | `origin`: 'floor' \| 'center' |
| `PalletRackGeometry` | Geometry | `PalletRackOptions` | `origin`: 'floor' \| 'center' |
| `ConveyorGeometry` | Geometry | `ConveyorOptions` | `kind`: 'roller' \| 'belt'; `origin`: 'floor' \| 'center' |
| `CatwalkPlatformGeometry` | Geometry | `CatwalkPlatformOptions` | `guardrail`: 'both' \| 'front' \| 'none'; `origin`: 'floor' \| 'center' |
| `IndustrialLadderGeometry` | Geometry | `IndustrialLadderOptions` | `origin`: 'floor' \| 'center' |
| `SafetyBarrierGeometry` | Geometry | `SafetyBarrierOptions` | `kind`: 'bollard' \| 'guardrail-single' \| 'guardrail-double' \| 'handrail'; `origin`: 'floor' \| 'center' |
| `StorageTankGeometry` | Geometry | `StorageTankOptions` | `kind`: 'vertical-dished' \| 'horizontal-saddle' \| 'cone-hopper' \| 'flat-api650'; `origin`: 'floor' \| 'center' |
| `createValveGroup` | Helper | `ValveGroupOptions` | `kind`: 'gate-handwheel' \| 'ball-lever' \| 'butterfly' \| 'pneumatic-control' \| 'check'; `initialState`: 'open' \| 'closed' |
<!-- mdformat on -->

- **Utilities:** `nominalPipeSpec`, `flowArrowsAlongRun`

### `THREE.Science` (`kits="science"` / `three-live/kits/science` / `three-live-kit-science.min.js`)

Molecules, crystal lattices, atomic orbitals, optical elements, surface/parametric plots, vector fields, 3D axes, double helices, protein ribbons, isosurfaces, streamlines, dashed lines, and angle arcs.

- Use `sampleColormap`, `colormapTexture`, `applyVertexColormap`, `ribbonColorMap`, and `elementSpec` for scientific color scales (`viridis`, `plasma`, `turbo`, `coolwarm`, `plddt`, `spectrum`) and CPK element styling.

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Export | Kind | Options Type | Key Option Enums / Fields |
| :--- | :--- | :--- | :--- |
| `MoleculeGeometry` | Geometry | `MoleculeOptions` | `preset`: 'water' \| 'methane' \| 'ammonia' \| 'co2' \| 'ethene' \| 'benzene' \| 'ethanol' \| 'cyclohexane' \| 'caffeine'; `style`: 'ball-and-stick' \| 'space-filling' \| 'licorice' |
| `CrystalLatticeGeometry` | Geometry | `CrystalLatticeOptions` | `lattice`: 'sc' \| 'bcc' \| 'fcc' \| 'hcp' \| 'diamond' \| 'nacl' \| 'graphene' \| 'perovskite'; `origin`: 'center' \| 'corner' |
| `AtomicOrbitalGeometry` | Geometry | `AtomicOrbitalOptions` | `orbital`: `AtomicOrbitalKind` |
| `OpticalElementGeometry` | Geometry | `OpticalElementOptions` | `kind`: `OpticalElementKind` |
| `SurfacePlotGeometry` | Geometry | `SurfacePlotOptions` | `preset`: 'sinc' \| 'saddle' \| 'gaussian' \| 'ripple' \| 'monkey-saddle'; `colormap`: `ScienceColormapName` |
| `ParametricSurfaceGeometry` | Geometry | `ParametricSurfaceOptions` | `kind`: 'torus-knot' \| 'dupin-cyclide' \| 'spherical-harmonic' \| 'twisted-torus' |
| `VectorFieldGeometry` | Geometry | `VectorFieldOptions` | `preset`: 'dipole' \| 'vortex' \| 'saddle' \| 'radial' \| 'helical'; `colormap`: `ScienceColormapName` |
| `Axes3DGeometry` | Geometry | `Axes3DOptions` | keys: `length`, `shaftRadius`, `headRadius`, `headLength`, `symmetric`, `ticks` |
| `DoubleHelixGeometry` | Geometry | `DoubleHelixOptions` | `origin`: 'center' \| 'floor' |
| `RibbonGeometry` | Geometry | `RibbonOptions` | `kinds`: `RibbonSecondaryKind`; `colorScheme`: 'spectrum' \| 'secondary' \| 'plddt'; `colormap`: `ScienceColormapName` |
| `IsoSurfaceGeometry` | Geometry | `IsoSurfaceOptions` | `preset`: `IsoSurfacePreset`; `colormap`: `ScienceColormapName` |
| `StreamlineGeometry` | Geometry | `StreamlineOptions` | `preset`: `StreamlinePreset`; `colormap`: `ScienceColormapName` |
| `DashedLineGeometry` | Geometry | `DashedLineOptions` | `capStyle`: 'flat' \| 'capsule' |
| `AngleArcGeometry` | Geometry | `AngleArcOptions` | keys: `vertex`, `center`, `armA`, `armB`, `from`, `to`, `vectorsAsPositions`, … |
| `createMoleculeGroup` | Helper | `CreateMoleculeGroupOptions` | `preset`: 'water' \| 'methane' \| 'ammonia' \| 'co2' \| 'ethene' \| 'benzene' \| 'ethanol' \| 'cyclohexane' \| 'caffeine'; `style`: 'ball-and-stick' \| 'space-filling' \| 'licorice'; `colormap`: `ScienceColormapName` |
<!-- mdformat on -->

- **Utilities:** `elementSpec`, `sampleColormap`, `colormapTexture`, `applyVertexColormap`, `ribbonColorMap`

<details><summary><strong>Exported Option Union Types (6)</strong></summary>

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Type | Allowed Values |
| :--- | :--- |
| `ScienceColormapName` | `'viridis'` \| `'plasma'` \| `'turbo'` \| `'coolwarm'` \| `'plddt'` \| `'spectrum'` |
| `AtomicOrbitalKind` | `'1s'` \| `'2px'` \| `'2py'` \| `'2pz'` \| `'3dz2'` \| `'3dx2-y2'` \| `'3dxz'` |
| `OpticalElementKind` | `'biconvex'` \| `'planoconvex'` \| `'biconcave'` \| `'planoconcave'` \| `'meniscus'` \| `'prism-equilateral'` \| `'prism-right-angle'` |
| `RibbonSecondaryKind` | `'coil'` \| `'helix'` \| `'sheet'` |
| `IsoSurfacePreset` | `'gyroid'` \| `'schwarz-p'` \| `'schwarz-d'` \| `'pi-orbital'` \| `'sp3-hybrid'` \| `'dipole-potential'` |
| `StreamlinePreset` | `'dipole'` \| `'helmholtz'` \| `'vortex'` \| `'lorenz'` \| `'rossler'` |
<!-- mdformat on -->

</details>

<!-- END:AUTO-GEN-KITS -->
