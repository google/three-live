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
**[`docs/xr-live.md`](xr-live.md)**. See **[`README.md`](../README.md)** for JS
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
  selected-mesh="cushion"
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
| `kits` | `string` | `three-live`+ | A-la-carte domain kits loaded inside the script sandbox before the scene runs: `mechanical`, `architecture`, `industrial`, `science`, `interior`, or `all` (comma- or space-separated). Bundles are resolved next to `sandboxEngineSrc` (override with `ThreeLiveElement.sandboxKitSrcs`). |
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
| `selected-mesh` | `string` | `three-live-viewer`+ | Name of the sub-mesh to highlight. |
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
| `ambient-occlusion-radius` | `number \| "auto"` | `three-live`, `three-live-full`, `three-live-webgpu` | World-space sampling radius in meters (`0.05`–`10`, e.g. `"0.3m"`), or `"auto"` (default: `clamp(0.08 * sceneRadius, 0.05, 1.5)`). Occluders must also lie within this depth range, which avoids halos behind foreground silhouettes. |
| `ambient-occlusion-quality` | `"low" \| "medium" \| "high"` | `three-live`, `three-live-full`, `three-live-webgpu` | `"low"`: half-resolution, 8 samples; `"medium"` (default): full resolution, 12 samples; `"high"`: full resolution, 16 samples. Skipped in WebXR stereo. |
| `tone-mapping` | `string` | `three-live-viewer`+ | Tone mapping mode: `"neutral"` (default, Khronos PBR Neutral), `"aces"` (ACES Filmic), `"agx"` (AgX Filmic), `"reinhard"`, or `"none"`. |
| `variant-name` | `string` | `three-live-studio` | Active `KHR_materials_variants` product material variant name (e.g. `"Midnight Black"`). Also readable/writable via `viewer.variantName` and `viewer.availableVariants`. |
| `bloom` | `boolean \| string` | `three-live-studio` | Enables HDR emissive bloom (`bloom`, `bloom="1.4"`, or `bloom="strength:1.2 threshold:0.75 radius:0.5"`). |
| `outline` | `boolean \| string` | `three-live-studio` | Enables silhouette outlines on `selected-mesh`, nodes with `userData.xr.outline`, or all foreground meshes (`outline`, `outline="#38bdf8"`, or `outline="#38bdf8 0.025"`). |
| `autoplay` | `boolean` | `three-live-viewer`+ | Automatically starts keyframe animation playback on model load. |
| `animation-name` | `string` | `three-live-viewer`+ | Name of specific glTF animation clip to play (defaults to first clip). |
| `auto-rotate` | `boolean` | `three-live-viewer`+ | Turntable auto-rotation like `<model-viewer>`: after `auto-rotate-delay` (default `3000` ms) without interaction, the model spins about the camera target (the camera stays put). |
| `rotation-per-second` | `string` | `three-live-viewer`+ | Turntable speed (e.g. `"30deg"`, `"0.5rad"`, `"10%"` of a turn). Default `"auto"` = `<model-viewer>`'s `π/32` rad/s (≈5.6deg/s). |
| `renderer` | `"auto" \| "threejs" \| "webgpu" \| "webgl2"` | `three-live-viewer`+ | Renderer backend selection (backed by upstream Three.js `ThreeJsView` by default). |
| `quality` | `"auto" \| "low" \| "medium" \| "high" \| "ultra"` | `three-live-viewer`+ | Declarative rendering quality preset coordinating adaptive quality, `max-dpr`, `shadow-map-size` cap, AO quality (`low` disables unless `ambient-occlusion-quality` is explicit), `bloom` (`low` suppresses scene/mood bloom unless `bloom` is explicit), planar mirror resolution scale / MSAA samples / max bounces, `texture-anisotropy`, `max-active-local-lights`, `max-local-shadow-lights`, and WebGL2 `transmissionResolutionScale`. Explicit attributes always override individual preset knobs, and removing an explicit attribute returns control to the active preset. Emits `quality-change` with `reason: "preset-change"`. |
| `max-active-local-lights` | `number \| "auto" \| "unlimited"` | `three-live-viewer`+ | Caps simultaneous active non-shadow local punctual lights (`0`–`128`, or `"unlimited"`, default inherited from `quality`: `16` on `auto`/`medium`, `8` on `low`, `24` on `high`, unlimited on `ultra`). When eligible lights exceed the cap, `LocalLightPool` hides authored lights once at configure time and updates a fixed-identity set of proxy lights in-place with `<= 1e-3` intensity culling, frustum sphere culling, and `1.25×` sticky hysteresis (zero shader recompiles). The pool ships with `three-live/lighting` (bundled in `three-live`, `three-live-full`, `three-live-webgpu`, and `three-view.js`); the lean `three-live-viewer` stores the cap and renders every authored light as authored until it loads, after which live viewers pool automatically. |
| `max-local-shadow-lights` | `number \| "auto"` | `three-live-viewer`+ | Caps simultaneous shadow-casting local punctual lights (`0`–`16`, default `4` or active `quality` preset). Nearest-to-camera selection with hysteresis ships with `three-live/lighting` (bundled in `three-live`, `three-live-full`, `three-live-webgpu`); the lean `three-live-viewer` keeps the first N authored shadow lights until it loads. |
| `section-cap` | `"none" \| "solid"` | `three-live-studio` | `"solid"` fills the cut faces of closed meshes with flat poché caps (`section-cap-color`, default `#6b7280`) while `section-plane` is active; drawn in the WebGL2 pass. |
<!-- mdformat on -->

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
-   **AR Status, USDZ Preparation & Activation:** `viewer.canActivateAR` (boolean getter),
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
| `meshclick` | `{ meshName, hitPoint, normal, distance }` | Fired when a user clicks or taps a sub-mesh. |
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

### 3D Hotspots & Annotations (`three-live/studio`)

Import `three-live/studio` (or use `three-live-full.min.js`) to attach
interactive HTML buttons or callouts pinned to 3D surface coordinates. Hotspots
automatically orbit with the camera and support surface normal occlusion
culling:

```html
<script src="/dist/three-live-full.min.js"></script>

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
        automatically highlighting `selected-mesh` or outlined nodes.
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
`three-live-full.min.js` and `xr-live-full.min.js`) to author procedural PBR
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
    `bookmarks-ui`, `drag-look="grab|fps"`, and `hover-ring`.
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
    an `error` event. At most `SECURITY_3D_MAX_CONCURRENT_TASKS` (32) sandbox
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

ThreeLiveElement.sandboxEngineSrc =
    new URL('three-live/dist/three-live.min.js', import.meta.url).href;

// Optional: enable opaque-origin <iframe sandbox="allow-scripts"> isolation
// across all <three-live> elements on strict-CSP pages:
ThreeLiveElement.sandboxIframeSrc =
    new URL('three-live/dist/three-live-sandbox.html', import.meta.url).href;

// Optional: relax (or tighten) sandbox resource quotas page-wide (fail-closed,
// trusted JS only — never configurable via HTML attributes or scene scripts):
ThreeLiveElement.sandboxLimits = 'web'; // or {profile: 'web', maxTextures: 96, timeoutMs: 15000}
// Reset back to strict defaults:
ThreeLiveElement.sandboxLimits = null;
```

#### Host GLB asset resolver (`three-live/assets`)

To let sandboxed scenes place approved external `.glb` hero or vendor models via `node.userData.asset = { id, fit, anchor, variant, materialOverrides }` while keeping the sandbox strictly zero-network, import the opt-in **`three-live/assets`** bundle (`dist/three-live-assets.min.js`, `< 18 KB gz`, a-la-carte and not bundled into `three-live` or `three-live-full`) and register a **JS-only** resolver (never an HTML attribute — invalid types throw `SecurityError`):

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
ThreeLiveElement.sandboxKitSrcs = {
  architecture: new URL('three-live/dist/three-live-kit-architecture.min.js',
                        import.meta.url).href,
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
