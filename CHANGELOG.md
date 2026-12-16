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

### Removed

-   **Host-side ecosystem adapters (`adapters/`):** removed `urdf-to-glb.mjs`, `tscircuit-to-glb.mjs`, `pdb-to-scene.mjs`, and `lib/glb-pack.mjs`. They were in-repo reimplementations of URDF, Circuit JSON, and PDB parsing rather than wrappers over the upstream tools. Export glTF 2.0 from the external tool and place it with `userData.asset` + `AssetResolver` (or CLI `--asset-dir`); [`docs/third-party-plugins.md`](docs/third-party-plugins.md) now documents the workflow, the `node.extras` conventions, and example tools (without third-party code). The vendored `urdf-6dof-arm.glb` / `tscircuit-mcu-board.glb` fixtures remain as `AssetResolver` splicing tests on Web, Rust, iOS, and Android.

### Added

-   **Walkthrough keyboard turning (`arrow-keys="turn"` default), `turn-speed`, and configurable `keyBindings` (Web, iOS, Android):**
    -   Added `arrow-keys="turn" | "look" | "strafe"` (default `"turn"`), `turn-speed` (default `85` deg/s, clamped `[15, 360]`, pitch at `0.75×`), `Alt+Arrow*` strafe/pitch (tracking `AltLeft`/`AltRight` live so releasing `Alt` transitions smoothly from strafe to turn), `PageUp`/`PageDown` pitch, and `Home` (`levelPitch()`) across `three-live/walkthrough`, iOS `WalkthroughController.swift`, and Android `WalkthroughController.kt`. Keyboard turning cancels active bookmark transitions while letting click-to-glide continue mid-glide.
    -   Added partial action-map `keyBindings` (`18` actions keyed by physical `KeyboardEvent.code`, splitting `crouch` toggle vs `crouchHold`, `[]` to disable, `null` to reset, defensive copies from `getKeyBindings()`), exposed `setArrowKeys`/`getArrowKeys`, `setTurnSpeed`/`getTurnSpeed`, and `setKeyBindings`/`getKeyBindings()` on `WalkthroughController` and `<three-live>` hosts, and wired live `MutationObserver` attribute sync (`arrow-keys`, `turn-speed`, `key-bindings`) without dropping Walk/Fly mode or resetting pose.
    -   Hardened Web keyboard input hygiene (`e.defaultPrevented`, `e.metaKey`/`e.ctrlKey` shortcut preservation, `e.repeat` filtering on discrete actions, `INPUT`/`TEXTAREA`/`SELECT`/`isContentEditable` guard, conditional `preventDefault()` on bound scroll/navigation keys only, blur reset) and guarded `ThreeLiveElement.handleKeyDown` so focused `<three-live navigation="walkthrough" camera-controls>` yields arrow keys cleanly to `WalkthroughController`.

-   **Lean `three-live-viewer` visual & interactivity plugin split + `three-live/postprocessing` (`−10.2 KB gz` standalone / `−10.0 KB gz` bundler):**
    -   Split Dual-Kawase 3-mip `bloom` and inverted-hull silhouette `outline` / `outline-selected` (`ThreePostProcessingControllerCore`) behind `getSharedRegistry().createPostProcessingController` with `HOST_THREE` dependency injection into a new opt-in `three-live/postprocessing` plugin (`dist/three-live-postprocessing.min.js`, `5.6 KB gz`, zero bundled Three.js). Eagerly bundled in `three-live`, `three-live-full`, and `three-live-webgpu`; activates lazily in `three-live-viewer` even when loaded after initial model load, while `@google/model-viewer-effects` (`registerEffectComposer()`) remains built into `three-live-viewer`.
    -   Split procedural daylight (`time-of-day`, `sun-azimuth`, `daylight-lamps`, procedural sky dome + PMREM baking), declarative `mood` presets, and `exposure="auto"` adaptive eye adaptation into a zero-Three.js `lighting-runtime.ts` host (`getSharedRegistry().lightingRuntimeHost`), installed by `three-live/lighting` (`dist/three-live-lighting.min.js`, `19.2 KB gz`) alongside `AOBaker` and eagerly installed (without `AOBaker`) in `three-live`, `three-live-full`, and `three-live-webgpu`. Core `<model-viewer>` static exposure, IBL, skybox, shadow, and `applyDefaultEnvBalance()` behavior remain 100% intact in `three-live-viewer`, with seamless late-load activation.
    -   Moved `KHR_interactivity` `AnimationMixer` -> `gltf.nodes` TRS sync (`collectActiveClips` / `syncClips`) out of `ThreeJsView` behind `getSharedRegistry().interactivityTrsSync` installed by `plugins/interactivity.ts` (`three-live/studio`, `three-live-full`).
    -   Lowered `three-live-viewer.min.js` (`272.3 → 262.1 KB gz`, budget `< 264 KB gz`) and `three-live-viewer.bundler.mjs` (`111.5 → 101.5 KB gz`, budget `< 104 KB gz`) CI ceilings across all 3 build modes (`default`, `NO_MANGLE_PRIVATES`, `NO_TERSER`) and added viewer isolation sentinels.

-   **Lean `three-live-viewer` code split & `three-live/mirrors` opt-in plugin (`−13.2 KB gz` standalone / `−12.8 KB gz` bundler):**
    -   Split real-time planar mirrors (`PlanarMirrorController` — including Kooima off-axis projection, mipmaps/anisotropy, dirty cache, sibling PMREM fallback, and `maxBounces: 2`) behind `getSharedRegistry().createPlanarMirrorController` into a new opt-in `three-live/mirrors` plugin (`dist/three-live-mirrors.min.js`, ~7.9 KB gz, zero duplicate Three.js). Mirrors remain bundled automatically in `three-live`, `three-live-full`, and `three-live-webgpu`, while `three-live-viewer` falls back cleanly to PMREM reflections unless `three-live/mirrors` is loaded.
    -   Moved non-`<model-viewer>` runtime paths out of `ThreeJsView` and `ThreeLiveElement` behind `getSharedRegistry()` hooks (preserving seamless late-load upgrades when full/XR/plugin bundles load after `three-live-viewer`): synthetic XR meshes (`syntheticMeshHost`), WebXR render/SH light-probe paths (`xrViewHost`, also tree-shaking `THREE.LightProbe`), desktop SBS stereo (`stereoViewHost`), follow camera (`followHost`), WebGPU pass-context extraction (`getWebGPUScenePassContext`), script execution & sandbox limits (`scriptHost`), GLB asset-placeholder splicing (`assetHook`), and path-tracer context-loss retry (moved into `three-live/pathtracer`), plus dead-code removal and in-place consolidations (`computeSceneFraming`, `TOAST_CSS`, `materialsOf`, skybox/daylight helpers).
    -   Lowered `three-live-viewer.min.js` (`< 274 KB gz`, `271.5 KB gz` measured) and `three-live-viewer.bundler.mjs` (`< 113 KB gz`, `110.9 KB gz` measured) CI size budgets (including `THREE_LIVE_NO_TERSER=1` fallback budgets).

-   **`<model-viewer>` v4.4 fidelity polish & UltraHDR environments (Web, iOS, Android):**
    -   `arUsdzMaxTextureSize` now returns a `string` defaulting to `"auto"` (matching upstream `ARInterface`, while the setter still accepts `string | number | null | undefined` and bundler `.d.mts` emits matching accessor signatures); iOS & Android `XRLiveRuntimeSession` add matching `>= 16` clamping for all numeric inputs and `String` parsing helpers.
    -   Replaced `RoomEnvironment` with upstream `<model-viewer>`'s exact `neutral` (default) and lazily baked `legacy` studio IBL environments (`three-live/src/environment-scene.ts`, with deterministic GPU disposal), clean `1.0` IBL intensity / zero spurious studio key light for external glTFs (preserving balanced `0.56`/`0.32` IBL for `ThreeLiveConvert` and lit scenes across Web, iOS, and Android), `COMMERCE_EXPOSURE` parity for explicit `neutral`/`legacy` alongside skyboxes, and linear `HalfFloatType` promotion of LDR skybox textures so `scene.background` matches upstream tone mapping & exposure.
    -   Added zero-dependency linear-space UltraHDR gainmap JPEG decoding (Adobe XMP `hdrgm:` 1.0 scalar & per-channel RGB `<rdf:Seq>`, plus ISO/IEC 21496-1 binary metadata) in `three-live/src/rgbe-env.ts` (with `with-credentials` forwarding and cross-platform XMP/linear-recovery parity helpers in Swift & Kotlin `DaylightController`).
    -   Expanded `scripts/test-model-viewer-golden-e2e.mjs` to 57 scenes (covering `legacy` IBL, UltraHDR `.jpg`, Radiance `.hdr`, LDR `.jpg`, non-grounded skyboxes, `exposure`, `shadow-intensity`/`shadow-softness`, `aces`/`agx`, and live `transmission`+`volume` mutations) with 12 differential & mutation sanity gates, tightened `--max-avg-mae 2.5`, and expanded `scripts/test-model-viewer-mocha-e2e.mjs` to 113 specs.
-   **`@google/model-viewer-effects` live compatibility & nightly parity CI:**
    -   Exposed the `Symbol('renderer')` (`{threeRenderer}`) getter on `ThreeLiveElement`, attached `scene.queueRender()` on registered effect composers, passed `updateStyle = false` to `composer.setSize()`, and restored configured `renderer.toneMapping` when unregistering — verified end-to-end against `@google/model-viewer-effects@1.5.0` (`<effect-composer>`, `<color-grade-effect>`, `<pixelate-effect>`, `<bloom-effect>`, `<outline-effect>`, `<selective-bloom-effect>`, `<smaa-effect>`, `<glitch-effect>`) with 21/21 checks passing and 1.2–1.9/255 MAE (100% IoU) A/B vs official `@google/model-viewer@4.4.0`. (Note: `@google/model-viewer-effects@1.5.0` bundles `postprocessing@6.37.1`, which requires re-exporting `LuminanceFormat = 1024` under Three.js r182+ on both `three-live` and official `model-viewer`.)
    -   Checked in parameterized headless-Chrome parity suites (`scripts/test-model-viewer-mocha-e2e.mjs`, `scripts/test-model-viewer-golden-e2e.mjs`, `scripts/test-model-viewer-effects-e2e.mjs`) and a nightly + manual GitHub Actions workflow (`.github/workflows/model-viewer-parity.yml`).
-   **New `kit-furniture` (`THREE.Furniture` / `three-live/kits/furniture`):** grounded (`y = 0`) residential and commercial furniture domain kit (`< 28 KB gz`) registered via pluggable compiler kits (`three-live-kits.min.js`) and pluggable Layer 4 semantic domain-type packs (all 12 `furniture.*` types across TypeScript, Rust, Swift, and Kotlin) with zero Layer 3 core edits. Includes 12 orthogonal-option base constructors (`SofaGeometry`, `LoungeChairGeometry`, `BedGeometry`, `NightstandGeometry`, `TableGeometry`, `ChairGeometry`, `DeskGeometry`, `StoolGeometry`, `CredenzaGeometry`, `RugGeometry`, `LampGeometry`, container-only `PlanterGeometry`), 5 composed/instanced/interactive helpers (`createDiningSet`, `createPlanter` delegating foliage to `THREE.Landscape` or an `AssetResolver` slot, `createLampGroup`, `createCredenzaGroup`, `createNightstandGroup`), shared `kit-interior` material slots & textile/leather `FINISH_PRESETS`, `userData.frames`, automatic `userData.clearance` glTF export, `userData.asset` vendor-GLB swap hooks, gallery thumbnails, and the `F1` residential suite eval fixture.
-   **New `kit-landscape` (`THREE.Landscape` / `three-live/kits/landscape`):** deterministic, Boa-safe site grading, hardscape, and vegetation domain kit (`< 18 KB gz`) registered via pluggable compiler kits (`three-live-kits.min.js`) and pluggable Layer 4 semantic domain-type packs (`landscape.tree`, `landscape.plantPatch`, `landscape.terrain` across TypeScript, Rust, Swift, and Kotlin):
    -   `TreeGeometry` / `createTree`: seeded gnarled spline trunks with buttressed root flare across 6 botanical habits (`spreading`, `oval`, `columnar`, `conifer`, `multi-stem`, `palm`), `lean`, `forkHeight`, named-object `limbs`, `crown: {clearHeight?, prune?}`, GPU-instanced 3-tone leaf-sprig/needle-spray/palm-frond clusters, `detail`/`maxTriangles` controls, and `userData.asset = {id: 'tree/<habit>', fit: 'contain', anchor: 'bottom'}` swap hooks.
    -   `PlantGeometry` / `createPlantPatch`: `shrub`, `grass`, `fern`, and `groundcover` morphologies instanced over a circular `radius` or arbitrary `polygon` with optional `elevationFn(x, z)` and `userData.asset = {id: 'plant/<kind>', fit: 'contain', anchor: 'bottom'}`.
    -   `TerrainGeometry` (`heights`, `gradePoints`, `elevationFn`, smooth `+Y` normals, UVs, solid earth skirt, `userData.xr = {navigable: 'walkable'}`), `RetainingWallGeometry` (clamped-miter curved polyline wall with coping & footing), `PathGeometry` (walkable sloped walkway/driveway with arc-length UVs, crown & curbs), and `FenceGeometry` (`board`, `shiplap`, `picket`; `stepped` or `raked`).
    -   Added front-yard eval fixture `L1` (`evals/fixtures/l1_front_yard.js`, 6 trees + 4 plant patches + grading at `detail: 'medium'`, ~18k unique verts / 38 meshes), 17 gallery thumbnails, and `docs/parity.json` entries across Web, iOS, and Android. Geometry-level `userData.xr` and `userData.asset` defaults now propagate automatically into glTF node `extras` during `sceneToGLB()` when not overridden on the mesh.
-   **`<model-viewer>` v4.4.0 drop-in parity (statics, attributes, events):**
    -   Statics `dracoDecoderLocation` (alias of `dracoDecoderPath`), `ktx2TranscoderLocation`, `meshoptDecoderLocation`, `lottieLoaderLocation` (also via the documented `self.ModelViewerElement = {...}` pre-config), `minimumRenderScale`, `modelCacheSize`, `mapURLs()`, and the scene-graph classes `Model`, `Material`, `PBRMetallicRoughness` for `instanceof` checks. Decoder locations default to the same CDN URLs as `<model-viewer>` (gstatic Draco 1.5.6 and Basis `1.50.0-three-r183`, jsDelivr `LottieLoader`), so pages that never set them decode Draco and KTX2 out of the box (browser contexts only; Node tooling has no CDN defaults). `three-live-viewer` builds one shared `KTX2Loader` itself when `ktx2Loader` is not set (+6.5 KB gzip; Zstandard for raw, non-Basis vkFormat textures is left out and fails with an actionable error). Default CDN fetches still go through the `remote_content` / `network` capabilities: the viewer bundle grants them like `<model-viewer>`; a `<three-live>` without them skips optional compression extensions and fails with a capability error only when the extension is required or the host set the location. Builds that must never contact a third-party CDN set `THREE_LIVE_DEFAULT_DECODER_LOCATIONS=false`.
    -   Attributes `min-field-of-view` / `max-field-of-view` (+ `getMinimumFieldOfView()` / `getMaximumFieldOfView()`, also on iOS/Android), `zoom-sensitivity`, `pan-sensitivity`, `inputSensitivity`, `with-credentials`, `interaction-prompt-threshold` + `resetInteractionPrompt()` (a default interaction prompt on `<model-viewer>`; `<three-live>` shows it only with `interaction-prompt="auto"`), `a11y`, `animation-crossfade-duration` (default 300 ms, also on iOS/Android), and `generate-schema`.
    -   Methods `getIdealAspect()` (also on iOS/Android via `idealAspect` / `sceneIdealAspect` / `computeIdealAspect`), `updateFraming()`, `zoom(keyPresses)` (also on iOS/Android), `hasBakedShadow()`; `updateComplete`; events `before-render`, `render-scale`; `modelIsVisible` is now `false` while the element is out of the viewport.
    -   CSS `--ar-button-display`, `--interaction-prompt-display`, and the `pan-target` slot.
-   **`<model-viewer>` v4.4.0 parity: staging, calc() and interaction:**
    -   `orientation` ("roll pitch yaw", radians unless `deg`) and `scale` ("x y z") transform the model like `<model-viewer>` (scale, then a YXZ Euler). Bounds, `getDimensions()`, `exportScene()` and the Quick Look USDZ / WebXR AR handoff include the transform (Android Scene Viewer launches the hosted GLB URL directly); the camera re-frames only on `updateFraming()`. iOS / Android: `XRCameraOptions` / `ThreeLiveCameraOptions` `orientation` / `scale` and `modelRootMatrix` (used by `ThreeLiveFilamentRenderer` and the SwiftUI example).
    -   `skybox-height` projects `skybox-image` onto the ground with three.js `GroundedSkybox` (radius 10× the model's bounding radius, off without a skybox image). iOS / Android: `skyboxHeight` options plus `XRGroundedSkybox` / `GroundedSkybox` build the same mesh for hosts to draw.
    -   `calc()` (with nesting, `+ - * /`, `deg` / `rad` / `m` / `cm` / `mm`) and `env(window-scroll-y)` in `camera-orbit`, `camera-target`, `field-of-view` and their min / max variants; values using `env(window-scroll-y)` update on page scroll.
    -   Panning like `<model-viewer>`: right / ctrl / meta / shift mouse drags and two-finger touch drags move the camera target (`pan-sensitivity`, `disable-pan`, clamped to the bounding sphere) and show the `pan-target` reticle; after a pan the target snaps onto the surface under the screen center. On `<model-viewer>` tags, shift + arrow keys pan and a quick tap re-targets the tapped surface (a miss resets `camera-target` and zooms out; `disable-tap` turns it off). `<three-live>` keeps shift + arrows as fine orbit and taps as mesh picks. iOS / Android: `XROrbitCameraState.pan` / `OrbitCameraState.pan` with `panSensitivity` / `disablePan`, wired to two-finger drags in `ThreeLiveFilamentRenderer` and the SwiftUI example.
    -   `interact(duration, finger0, finger1?)` drives synthetic touch input (finger overlays via `slot="finger0"` / `"finger1"`) and fires `interact-stopped` with `{source}`: `automatic` when it finishes, or the source that cancelled it (user input, a camera attribute change, or disconnect). `camera-change` reports `source: 'automatic'` for this input.
-   **`<model-viewer>` v4.4.0 parity: annotations, picking & animation blending:**
    -   `queryHotspot(name)` returns `{ name, position, normal, canvasPosition, facingCamera }`; `surfaceFromPoint(pixelX, pixelY)` returns upstream barycentric surface pin strings (`"mesh prim v0 v1 v2 w0 w1 w2"`); `data-surface` and `updateHotspot({ name, position?, normal?, surface? })` pin hotspots to animated, skinned (`SkinnedMesh`), and morphed mesh vertices every frame; `--min-hotspot-opacity` (default `0.25`), `--max-hotspot-opacity` (default `1`), `:focus-within` visibility restoration, duplicate-slot precedence, and `data-visibility-attribute`. iOS / Android: `XRHotspotSurface` / `HotspotSurface` and `XRHotspotRegistry` / `HotspotRegistry`.
    -   `materialFromPoint(pixelX, pixelY)` raycasts at viewport coordinates and returns the identical `Material` wrapper from `el.model.materials` (`el.materialFromPoint(x, y) === el.model.materials[i]`); `positionAndNormalFromPoint(pixelX, pixelY)` now also returns model-space coords across turntable rotations plus `uv`. iOS / Android: `XRMaterialPicker` / `MaterialPicker` + `ThreeLiveFilamentRenderer.materialFromNode`.
    -   `appendAnimation(name, options?)`, `detachAnimation(name, options?)`, `appendedAnimations`, and `append-animation` / `detach-animation` / `loop` / `finished` events blend multiple clips (with `weight`, `fade`, `warp`, `relativeWarp`, `timeScale`, `time`, `repetitions`, `pingpong`, `stop`, `clampWhenFinished`) and clear automatically on `src` change or `dispose()`. iOS / Android: `XRAnimationBlendController` / `AnimationBlendController` + `ThreeLiveFilamentRenderer` blending.
-   **`<model-viewer>` v4.4.0 parity: scene-graph textures, samplers, images & variant authoring:**
    -   Real scene-graph classes (`Model`, `Material`, `PBRMetallicRoughness`, `TextureInfo`, `Texture`, `Sampler`, `Image`) in `three-live/src/scene-graph.ts`, all 7 exposed as statics on `ThreeLiveElement` / `ModelViewerElement` for `instanceof` checks, plus `originalGltfJson`.
    -   Element texture creation APIs: `createTexture(uri, type?)` (PNG/JPEG/WebP/KTX2 via configured/default `KTX2Loader`), synchronous `createVideoTexture(uri)` (with continuous video frame rendering & dispose cleanup), synchronous `createCanvasTexture()`, and dynamic `createLottieTexture(uri, quality?)` (loads `LottieLoader` from `lottieLoaderLocation`, never statically bundled). All enforce `remote_content` capability checks, `mapURLs()`, and `withCredentials`.
    -   `TextureInfo` on all 5 core material slots (`baseColorTexture`, `metallicRoughnessTexture`, `normalTexture`, `occlusionTexture`, `emissiveTexture`) with proper `SRGBColorSpace` / `NoColorSpace` assignment; full `Sampler` glTF filter/wrap enums & `rotation`/`scale`/`offset` setters; `Image` `type`/`uri`/`bufferView`/`element`/`animation`/`update()`/`createThumbnail(w, h)`; `Material` `name` setter, `isLoaded`/`isActive`/`ensureLoaded()`/`hasVariant()`.
    -   Variant authoring on `Model`: `createVariant()`, `setMaterialToVariant()`, `updateVariantName()`, `deleteVariant()`, `createMaterialInstanceForVariant()`, with full `KHR_texture_transform`, newly created/KTX2→PNG texture, and `KHR_materials_variants` round-trip in `exportScene()`.
    -   iOS / Android native parity: `XRSceneGraph.swift` (`XRSamplerState`, `XRImageState`, `XRTextureState`, `XRMaterialTextureSlots`) / `SceneGraphState.kt` (`SamplerState`, `ImageState`, `TextureState`, `MaterialTextureSlots`) and full variant authoring on `XRLiveRuntimeSession`.
-   **`<model-viewer>` v4.4.0 parity: `<extra-model>`, AR extras & effects/renderer hooks:**
    -   `<extra-model>` custom element (`ExtraModelElement`, exported from `three-live` and `three-live/viewer`) with all 6 attributes/properties (`src`, `offset` with `m`/`cm`/`mm`/`calc()`, `orientation` YXZ Euler, `scale`, `animation-name`, `background`), `extra-model-changed` events, `el.extraModels`, dynamic child observation & `src=null` cleanup, independent per-model `AnimationMixer`s with synced `duration`/`currentTime`/`play()`/`pause()`, combined bounding box & shadow frustum respecting `background` with deferred `boundsAndShadowDirty` flush on render or `getDimensions()`, `remote_content` / `mapURLs()` / `withCredentials` enforcement, multi-model `exportScene()` / `prepareUSDZ()` GLB merging, and `data-model-index` hotspot attachment (overriding legacy 8-number `data-surface`).
    -   AR extras: `prepareUSDZ()` (USDZ `Blob` URL generation with `orientation`/`scale`, `ar-placement` horizontal/wall anchoring, and `ar-usdz-max-texture-size` texture downscaling via `exportToGltf`), `activateAR()` Quick Look handoff merging `src` hash + `#allowsContentScaling=0` for `ar-scale="fixed"`, `ar-usdz-max-texture-size` / `arUsdzMaxTextureSize`, `quick-look-button-tapped` CustomEvent on Safari ARQL `_apple_ar_quicklook_button_tapped` messages, and plugin-owned `xr-environment` + `ar-tracking` (`{ status: 'tracking' | 'not-tracking' }`) in `three-live-xr`.
    -   Extensibility hooks: `registerEffectComposer()` / `unregisterEffectComposer()` (`EffectComposerInterface`) and `registerRenderer()` / `unregisterRenderer()` (`RendererInterface`) wired into `ThreeJsView.render()` and `resize()`.
    -   iOS / Android native parity: `XRExtraModelSpec` / `ExtraModelSpec`, `addExtraModel` / `removeExtraModel` / `updateExtraModel` / `extraModels` / `combinedBounds` / `combinedAnimationDuration` / `transformHotspot`, `XRHotspotSurface` / `HotspotSurface` `modelIndex` binding, `arUsdzMaxTextureSize`, `xrEnvironment`, and `XRARTrackingStatus` / `ARTrackingStatus` on `XRLiveRuntimeSession`.
-   **`<model-viewer>` v4.4.0 parity: `Material` emissive & all 9 Khronos PBR Next material extensions:**
    -   Table-driven `Material` API (+1.4 KB gz) adding `emissiveFactor` / `setEmissiveFactor()` and all 9 Khronos PBR Next material extensions (`KHR_materials_emissive_strength`, `KHR_materials_clearcoat`, `KHR_materials_ior`, `KHR_materials_sheen`, `KHR_materials_transmission`, `KHR_materials_volume`, `KHR_materials_specular`, `KHR_materials_iridescence`, `KHR_materials_anisotropy`) with all 12 extension `TextureInfo` slots (`SRGBColorSpace` for `sheenColorTexture` / `specularColorTexture`, linear `NoColorSpace` for scalar/normal/anisotropy maps).
    -   Calling any physical extension setter or texture slot on a `MeshStandardMaterial` lazily upgrades it to `MeshPhysicalMaterial` in-place on all correlated meshes; `exportScene()` serializes `emissiveFactor`, all 9 extensions (including `clearcoatNormalTexture.scale`, `KHR_texture_transform`, and `extensionsUsed`), and newly created textures for full GLB round-trips.
    -   iOS / Android native parity: `XRMaterialExtensionsState` & all 12 extension `XRTextureSlot` cases in `XRSceneGraph.swift` / `MaterialExtensionsState`, `RgbColor`, & all 12 extension `TextureSlot` cases in `SceneGraphState.kt`, wired with glTF parsing and live setters on `XRLiveRuntimeSession`.
-   **`kit-architecture` doors:** `operation: 'bypass'` closet doors (2-3 overlapping `leaves` on staggered top-track channels + floor guide; every panel is an `interact: 'door'` `KHR_interactivity` slide in `createDoorGroup`), `trimless` openings (no casing; a flush 12.5 mm jamb return spanning `frameDepth`; pocket doors keep the split-jamb center slot), `edge-pull` / `recessed-pull` handles with operation defaults (`swing` lever, `pocket` edge-pull, `bypass` recessed-pull, `slider` pull; an explicit `handle` wins), `returnGrille`, and two-finish frames (`splitFrame` geometry group `3`, or `{ extFrame, intFrame, glass }` materials on `createDoorGroup` / `createWindowGroup`). Door, window and railing geometry now expose a `base` frame.
-   **`kit-architecture` windows, railings & ceilings:** `WindowGeometry` `round` (oculus) and butt-glazed `corner-90` (`returnWidth`) styles; `RailingGeometry` `style: 'cable'` (first cable 70 mm above the walking surface, gaps <= 76 mm) and a validated polyline `path` (2-128 finite points, <= 100 m, ~40k-vertex detail budget) with per-point walking-surface heights for sloped stairs and curved walls (all styles); `createRecessedCove` (`slot` / `shelf` / `recessed-led`) and `createRecessedLinearChannel` housings whose `geometry.userData.cutout` is a ready `SlabGeometry` opening rect.
-   **Walkthrough indoor ergonomics:** wider default `walk-fov` (`52deg` → `70deg`, clamp raised to `100deg`) so the floor is visible ~2.4 m ahead; click-to-glide endpoints keep `PLAYER_RADIUS` + 12 cm wall clearance instead of parking against walls/cabinets; optional `max-glide-distance` (e.g. `4m`) for controlled hops; mouse wheel / trackpad steps 0.5 m forward/back in walk & fly mode (`wheel-move="false"` to disable).
-   **`TL308` coplanar z-fighting lint:** `three-live-cli validate` flags same-facing faces of different opaque meshes (any parents, including `EXT_mesh_gpu_instancing` instances) that are `< 5 mm` apart and overlap `> 0.05 m²`.
-   **`shadow-map-size`:** directional shadow-map resolution (`512`–`4096`); `auto` now uses 2048 for scenes larger than 8 m radius (crisper architectural eave shadows).
-   **Walkthrough:** `drag-look="grab|fps"` (click/touch drag now defaults to grab-the-world; Pointer Lock stays FPS) and a pre-click `hover-ring` floor affordance.
-   **`layers-ui` placement:** `layers-ui="top-right collapsed"` (any corner, collapsible header, `::part(layers-ui)`).

### Changed

-   **Viewer Slim Tier 2: light pool, hover, and deferred procedural glue leave the viewer core (`282.6 → 279.6 KB gz` standalone, `122.0 → 118.9 KB gz` bundler; budgets `< 280` / `< 120 KB gz`):**
    -   `LocalLightPool` (`max-active-local-lights`) is now reached through `getSharedRegistry().localLightPool` (`installLocalLightPool`, exported by and bundled in `three-live/lighting`, and installed in `three-live`, `three-live-full`, `three-live-webgpu`, and `three-view.js`). The pool no longer imports `three` at runtime; it gets the host's constructors injected. Without the host, every authored light renders as authored. The `max-active-local-lights` attribute and property, the `quality` preset forwarding, and `getMaxActiveLocalLights()` are unchanged. A late lighting plugin pools lights on live viewers. The #364 behavior is preserved: fixed-identity proxies, mirror `onBeforeRenderCamera`, `getPerfStats().activeLights`, `__tlAuthoredCastShadow` / cookie-spot exclusion, and `dispose()` restore.
    -   Hover raycasting for `onMeshHover` plugins (the ~30 Hz throttle with a trailing raycast) moved to `mesh-hover.ts` (`getSharedRegistry().meshHover`, `installMeshHover`). It is installed by `installInteractivity()` (`three-live/interactivity`, `three-live-webgpu`, `three-live-full`) and by `three-live` / `three-view.js`. Interactivity material-pointer mirroring (`_matDirty`), posed-clip TRS sync, and the `event/onTick` supersede checks now go through the `interactivityTrsSync` host.
    -   The new `procedural-view.ts` (`getSharedRegistry().proceduralViewHost`) now holds deferred procedural hydration (`--procedural-textures=defer`): per-slot abort signals for the model, backdrop, and extra models, the anisotropy refresh, and texture tracking. It is installed by `proceduralPlugin` registration (`three-live/procedural`, `three-live-full`), `three-view.js`, and the compiler-only `three-author` path. `installProceduralExtension()` alone does not enable viewer deferred hydration. Without it, `deferredProceduralPromise` resolves to `0`.
    -   `KHR_animation_pointer` player setup moved into its Tier 1 host. The lean nearest-N fallback keeps Tier 1 behavior: the first `cap` lit, visible lights cast; WebGL shadow maps are released; and the update is skipped while the camera is still.
    -   Added `scripts/viewer-size-report.mjs`, which prints per-module bytes for the viewer with an optional `--baseline` diff. It also runs as an informational step in CI and writes to the job summary. Added `viewer_slim_tier2_test.ts`, covering:
        -   an import-graph lint for the viewer, which must exclude all six opt-in host modules, with a `three-convert.ts` byte ceiling;
        -   the full-entry and plugin graphs;
        -   a dist host smoke test;
        -   absent and late host cases for the pool, hover, and procedural hydration.
    -   Bundle sizes (gz):
        | Bundle | Size | Budget |
        | --- | --- | --- |
        | `three-live-viewer.min.js` | `282.6 → 279.6` | `284 → 280` |
        | `three-live-viewer.bundler.mjs` | `122.0 → 118.9` | `123 → 120` |
        | `three-live-lighting.min.js` | `40.9 → 43.0` | `< 44` |
        | `three-live-interactivity.min.js` | `13.9 → 14.8` | `15 → 16` |
        | `three-live-procedural.min.js` | `35.7 → 36.0` | `< 40` |
        | `three-live-animation.min.js` | `15.7 → 16.1` | `< 17` |
        | `three-live.min.js` | `479.3 → 479.3` | `< 484` |
        | `three-live-webgpu.min.js` | `434.6 → 434.4` | `< 439` |
        | `three-live-full.min.js` | `624.7 → 625.0` | `< 629` |

        Only the viewer and interactivity budgets changed. Interactivity grows because hover, material mirroring, posed-clip sync, and `onTick` supersede checks moved into it from the viewer core.
    -   **Upgrade note:** keep `three-live-lighting`, `three-live-interactivity`, and `three-live-procedural` on the same release as `three-live-viewer`. With older plugin bundles, the local light pool, hover, deferred procedural hydration, and `KHR_animation_pointer` playback stay inactive. Calls to host methods added in this release are optional, so an older bundle does not throw. A custom `onMeshHover` plugin on the bare viewer must call `installMeshHover()`, and `registerPlugin()` warns once if it doesn't. `interactivityPlugin.onRegister` installs the hover host itself. The Rust CLI's `--renderer=webgl` HTML export also auto-inlines `three-live-lighting.min.js` when a GLB instantiates more than 8 point/spot lights (the lowest `quality` pool cap).

-   **Viewer Slim Tier 1 — lean `three-live-viewer` back under the `<model-viewer>` ceiling (`292.0 → 282.6 KB gz` standalone, `131.4 → 122.0 KB gz` bundler; budgets `< 284` / `< 123 KB gz`):**
    -   Split the shared USD writer into a static core (geometry, PBR `UsdPreviewSurface` materials + textures, hierarchy / transforms, anchoring, lights incl. `RectLight`, `MOZ_lightmap` metadata, node visibility / TRS and material `timeSamples` emission, AO-bake hook, ZIP packing) and an opt-in `usdz-anim-ext.ts` extension (`getSharedRegistry().usdzAnimExt`: UsdSkel skinning + `SkelAnimation`, BlendShapes / morph targets, and the node TRS / visibility / `KHR_animation_pointer` material `timeSamples` extraction). The bare viewer now exports static USDZ for AR Quick Look (like `<model-viewer>`); `three-live/animation`, `three-live`, `three-live-full`, `three-live-webgpu`, `three-author`, the compiler bundle, `three-xr`, and `three-live/convert` install the extension, and their output stays byte-identical (12-fixture goldens in `viewer_slim_tier1_test.ts`).
    -   Moved the `KHR_animation_pointer` player out of the `ThreeJsView` core behind `getSharedRegistry().animationPointer` (`installAnimationPointer`, bundled in `three-live/animation` and the full bundles). A late registration re-hydrates already-loaded viewers and dispatches `animations-change` (plus `play` when a pointer-only clip auto-starts).
    -   Moved `MOZ_lightmap` / `extras.xr.lightMapMoods` hydration and nearest-N local shadow-light selection behind `getSharedRegistry().lightmapShadows` (`installLightmapShadows`, exported by and bundled in `three-live/lighting` and the full bundles). `max-local-shadow-lights` stays observed; the bare viewer keeps the first N authored local shadow lights, and a late lighting plugin re-hydrates loaded models. F3 `lightMapRole` / `lightMapIntensityScale` solar modulation reads lightmap records from the same host (`lightmapShadows.get`).
    -   Rust CLI standalone HTML export (`--renderer=webgl`) now auto-inlines `three-live-animation.min.js` for GLBs with `KHR_animation_pointer`, skins, or morph targets, and `three-live-lighting.min.js` for `MOZ_lightmap` / `lightMapMoods`.
    -   Fixed `ThreeJsView` overwriting the `quality` preset's `maxLocalShadowLights` with the default at construction.
    -   Bundle sizes (gz, vs `main` @ `3d03e1a9`): `three-live-viewer.min.js` `292.0 → 282.6` (budget `295 → 284`), `three-live-viewer.bundler.mjs` `131.4 → 122.0` (`135 → 123`), `three-live-animation.min.js` `6.3 → 15.7` (`12 → 17`), `three-live-lighting.min.js` `39.1 → 40.9` (`< 44`, unchanged), `three-live.min.js` `478.9 → 479.3` (`< 484`, unchanged), `three-live-webgpu.min.js` `434.4 → 434.6` (`< 439`, unchanged), `three-live-full.min.js` `624.1 → 624.7` (`< 629`, unchanged). The registry seam costs ~0.4–0.6 KB gz in bundles that ship every plugin.
    -   **Upgrade note:** keep `three-live-animation` / `three-live-lighting` on the same release as `three-live-viewer`. An older plugin bundle paired with this viewer silently lacks pointer playback, animated USDZ, and lightmaps.

-   **GLB textures are stored in the binary chunk (Web, Rust CLI/MCP, iOS, Android):** `scene.toGLB()` / `sceneToGLB` and every Rust compile path (Boa and V8/Node engines, FFI, JNI) now store procedural, AI, and data-URI texture images as BIN `bufferView` + `mimeType` images (glTF 2.0 §3.10.5) instead of `data:image/png;base64,…` URIs in the JSON chunk. Images are about 25% smaller, identical images share one bufferView, and views are 4-byte aligned. All glTF 2.0 loaders read this layout (three.js `GLTFLoader`, Filament `gltfio`, Blender, Babylon.js). The Rust `read_glb` scene-graph reader (USDZ packaging, software renderer) and GLB→USDZ conversion read bufferView images, and `recompress_glb_png_uris` now recompresses stored PNG bufferViews as well as URIs and moves URIs into BIN. If a tool reads `images[i].uri` from compiled GLBs, update it to read `images[i].bufferView`. Budgets: `three-live-kit-landscape.min.js` `< 25 KB gz`, `three-live-kits.min.js` `< 214`, `three-live-full.min.js` `< 557`, `three-live-compiler-bundle.min.js` `< 345`, `three-live-xr.min.js` `< 42`.
-   **AST-verified private property mangling (`scripts/mangle-privates.js`, `−2.8 KB gz` viewer / `−2.8 KB gz` bundler):** `scripts/build.js` now derives a sound, self-maintaining TypeScript AST allowlist of strictly private class members (automatically excluding all public/protected/interface/enum/object-key/exported declarations, non-`this` and cross-file accesses, string/template references, scripts/examples accesses, and all TypeScript `lib.*.d.ts` / `three` / `@types/three` / third-party & transitive dependency symbols) and passes a deterministic, collision-proof `$`-prefixed `mangleCache` (`$a`..`$Z`, `$aa`..`$Z9`, `$aaa`..`$Z99`, mathematically disjoint from DOM/Three.js prototypes, WASM wrapper symbols, and codebase identifiers) to esbuild `mangleProps` on minified browser bundles (skipping unminified and Boa-embedded `compiler-bundle` / `kits` targets). Savings on `main` @ `e4aec73b`: `three-live-viewer.min.js` −24.6 KB raw / −2.8 KB gz (274.9 → 272.1 KB gz, budget `< 274 KB gz`), `three-live-viewer.bundler.mjs` −2.8 KB gz (114.3 → 111.5 KB gz, budget `< 113 KB gz`), `three-live.min.js` −2.9 KB gz (374.2 → 371.3, budget `< 373`), `three-live-webgpu.min.js` −2.9 KB gz (371.7 → 368.8, budget `< 371`), `three-live-full.min.js` −3.1 KB gz (489.0 → 485.9, budget `< 488`), `three-live-spatial.min.js` −0.7 KB gz (68.9 → 68.2, budget `< 70`). Set `THREE_LIVE_NO_MANGLE_PRIVATES=1` to disable for debugging; skipped gracefully with a warning when `typescript` or Three.js JS files are unavailable.
-   **Smaller bundles (terser post-pass + inline GLSL compaction):** `scripts/build.js` now re-minifies every `minify: true` output with [terser](https://terser.org/) after esbuild (safe options only: `compress.passes: 2`, `mangle`, no `unsafe*`; license banner kept; run on a `worker_threads` pool, adding about 20 s to `npm run build`), and strips comments and whitespace from three-live's own substitution-free inline GLSL shaders (`scripts/glsl-minify.js`; preprocessor lines stay verbatim). Savings: `three-live-viewer.min.js` −9.4 KB gz (287.5 → 278.1), `three-live-viewer.bundler.mjs` −4.5 (121.5 → 117.0), `three-live.min.js` −13.0, `three-live-webgpu.min.js` −11.8, `three-live-full.min.js` −21.5, `three-live-pathtracer-webgl.min.js` −25.3 and `three-live-pathtracer-webgpu.min.js` −9.7 KB gz. Budgets are lowered to lock this in: `three-live-viewer.min.js` `< 280 KB gz`, `three-live.min.js` `< 367`, `three-live-webgpu.min.js` `< 369`, `three-live-full.min.js` `< 480`, and `three-live-viewer.bundler.mjs` `< 119`. Bundles that also run in the Rust compiler's Boa engine (`three-live-compiler-bundle.*`, `three-live-kit*.*`) are left exactly as esbuild emits them. The pass is skipped with a warning when `terser` (or, for GLSL, `typescript`) cannot be resolved, and the size check then falls back to the previous esbuild-only budgets; set `THREE_LIVE_NO_TERSER=1` / `THREE_LIVE_NO_GLSL_MINIFY=1` to disable it for debugging, or `THREE_LIVE_POST_MINIFY_JOBS=<n>` to change the worker count.
-   **Breaking — `<model-viewer>` standard camera on Web, iOS, and Android:** the default framing is now `<model-viewer>`'s `camera-orbit="0deg 75deg 105%"` everywhere, and in `camera-orbit` an `auto` angle means the default (`0deg` / `75deg`) and an `auto` radius means the default distance (`105%`, or the fixed `3m` in absolute distance mode). Web: the default distance is `105%` (was `100%`) of the ideal distance `boundingSphereRadius / sin(fov / 2)` (still the reference for `%` radii and `zoom`, so `"…105%"` equals the default), and the framing sphere is measured about an authored `camera-target` (like `ModelScene.updateFraming()`). `rotation-per-second` defaults to `"auto"` = `π/32` rad/s (was `30deg`/s) and `auto-rotate` spins the model about the camera target (`camera-target`, else the bounds center; never the follow target) instead of the bounds center; walk/fly mode pauses auto-rotate, squares the turntable to `0`, and restores auto-rotate on exit. iOS (`XROrbitCameraState`) / Android (`OrbitCameraState`): field of view `30deg` (was `45deg`) with `<model-viewer>`'s default `min-field-of-view` / `max-field-of-view` of 12° / 30° (were 10° / 90°) and narrow-viewport vertical FOV widening via `idealAspect` + `effectiveFieldOfViewDeg(aspect)` (matching `<model-viewer>` `ModelScene.adjustedFoV` and Web `computeEffectiveFovDeg`, wired into `ThreeLiveFilamentRenderer`, SwiftUI/tvOS RealityKit views, and `viewportRay`, with `idealAspect` computed from glTF mesh bounds in `XRLiveRuntimeSession.sceneIdealAspect` / `GltfSceneIndex.computeIdealAspect`), default orbit θ 0 / polar 75° (was θ ≈ 34° / polar ≈ 70°), default distance `1.05 × framingRadius / sin(fov / 2)` (was `2.5 × radius`; `framingRadius = radius + |camera-target − center|` with a `camera-target`; `distanceMode = "absolute"` still frames at `3m`), `camera-orbit` `%` radii, `zoom = idealDistance / distance` (was `2.5r / distance`), `rotation-per-second` `π/32` rad/s, a default max distance of `max(8r, 2 × default)`, and a turntable pivot of `camera-target` (else the bounds center). Hosts that relied on the old defaults can pass them explicitly (e.g. `max-field-of-view="45deg" field-of-view="45deg"`, `rotation-per-second="30deg"`). Bundle budgets are raised for the added camera code: `three-live-full.min.js` to `< 464 KB gz`, `three-live.min.js` to `< 343 KB gz`, `three-live-webgpu.min.js` to `< 346 KB gz`, and `three-live-viewer.min.js` to `< 255 KB gz` (`three-live-viewer.bundler.mjs` `< 87 KB gz`). `updateFraming()` follows the same rules (model-frame bounds, framing sphere about `camera-target`, 105% default distance).
    -   *Known remaining differences from `<model-viewer>`:* the auto-rotate delay is timed from model load; the default max orbit radius differs, and iOS / Android zoom by distance only (no zoom-by-FOV); `%` radii and `zoom` use the current FOV (not the framed FOV widened by the ideal aspect); and iOS / Android reset the turntable yaw in `setBounds` (each model load).
-   **Demos use `<model-viewer>` default cameras:** `examples/three`, `three-live/examples`, `examples/xr`, and the SwiftUI (iOS / tvOS) and Compose samples drop the hand-tuned per-preset cameras (`setInitialCamera(34, 72, 2.55)`, `"23deg 70deg"` / `"34deg 70deg"` orbits, custom targets, `45deg` FOV, `20`–`24deg/s` spins, `2.5 × radius` overrides) and reset to the default orbit and `auto` target on preset switch. The Living Room keeps its interior viewpoint and orbit limits; its initial distance and min limit are scaled by `tan(22.5°) / tan(15°) ≈ 1.55` for the 30° FOV, and its max distance stays `2.6m` so the eye never leaves the room.
-   **Breaking — `field-of-view` is clamped like `<model-viewer>`:** `field-of-view` is now clamped to [`min-field-of-view`, `max-field-of-view`], default 12–30deg, matching `<model-viewer>`; set `max-field-of-view` to allow a wider view (for example `max-field-of-view="60deg" field-of-view="45deg"`). Zooming (wheel, pinch, keyboard `zoom()`) now moves the field of view between them together with the radius, like `<model-viewer>`. Native iOS/Android use the same `30deg` default and 12–30deg default limits (see below), but zoom by distance only. Walkthrough `walk-fov` is unaffected.
-   Changing `animation-name` while an animation plays now crossfades over `animation-crossfade-duration` (300 ms by default, like `<model-viewer>`); set it to `0` for the previous instant switch.
-   **`kit-architecture`:** `operation: 'pocket'` doors now default to the new `edge-pull` handle (was `pull`); pass `handle: 'pull'` for the previous look. `createDoorGroup` poses sliding leaves from each leaf's own `offset` (identical for existing operations; lets `bypass` open only panel 0).

### Fixed

-   **`kit-landscape` textured bark keeps vertex AO (Web, Rust, iOS, Android):** `THREE.Landscape.createTree(options, {bark})` with a custom bark material that does not set `vertexColors` (for example a textured `MeshStandardMaterial({map})` or `ProceduralTexture.wood()`) used to drop the trunk's neutral `COLOR_0` vertex AO in three.js and on export. It now uses one shared `vertexColors: true` clone per source material (same name, `userData.vertexAOFrom = <source uuid>`; the caller's material is not changed), so three.js, glTF runtimes (`COLOR_0 × baseColorTexture × baseColorFactor` on Web, the Rust CLI/MCP, and Android Filament), and USDZ darken trunk bases and crotches without a hand-made clone. Set `bark.userData.vertexAO = false` to opt out. USDZ (iOS / RealityKit): `UsdPreviewSurface` cannot multiply a diffuse texture by a primvar, so neutral vertex colors on textured meshes without an occlusion texture are exported as `float[] primvars:displayOcclusion` and wired into `inputs:occlusion` through a `UsdPrimvarReader_float`. This applies the AO as occlusion (ambient and IBL light), which is close to, but not exactly, the glTF multiply. Untextured vertex-color meshes keep the `displayColor` diffuse path.
-   **WebGPU screen-space AO freshness, grain, and glass parity (`three-live-webgpu`):** The `three/tsl` GTAO provider (`webgpu-gtao.ts`) now refreshes its depth prepass, `GTAONode`, and denoise on every `renderer.render()` call (`NodeUpdateType.RENDER` instead of upstream's once-per-frame default), so back-to-back same-tick renders (supersampled photo capture, teleport-and-snapshot) no longer composite the previous camera's or drawing-buffer size's AO silhouette and hosts no longer need `requestAnimationFrame` yields. Raw GTAO is smoothed by a depth-guided `denoise()` (matching the WebGL `GTAOPass` Poisson denoise), the prepass uses `depthPass()`, and points, lines, sprites, `userData.noAO`, and see-through glass are hidden from the prepass exactly as on WebGL (shared `isExcludedFromScreenSpaceAO()` in `ao-config.ts`). `three-live-webgpu.min.js` budget `< 400 KB gz` (`+3.2 KB gz` for `DenoiseNode`). iOS (baked vertex AO in USDZ) and Android (Filament GTAO rendered in the same `beginFrame`/`endFrame` that `captureFrame` reads back) have no persistent AO buffers to go stale; no native or Rust changes required.
-   **Off-center auto-rotate after reloading a model (Web):** switching presets or applying an AI edit while the turntable was yawed measured the new model's bounds through the previous yaw, shifting the spin pivot so the model orbited instead of spinning in place. Bounds are now measured in the model's own frame (the root matrix — AR placement or a spatial-locomotion rig shift — is restored afterwards), and a non-zero yaw is re-applied about the camera target whenever the target changes. While the model swings about an off-center target, the studio key-light shadow frustum, the near-plane sphere, and the auto-rotate inside-the-room check cover the whole sweep (centered on the pivot, padded by its offset from the bounds center).
-   **Breaking (native hosts) — `camera-orbit` parity on iOS/Android:** `XRCameraOptions` / `ThreeLiveCameraOptions` `cameraOrbit`, `minCameraOrbit`, and `maxCameraOrbit` now read `phi` as the polar angle from +Y (`90deg` = level), like `<three-live>` on the Web and `<model-viewer>`. They previously read it as an elevation, so `"30deg 75deg 3m"` rendered nearly top-down on mobile while the Web showed it near level. The `camera-change` detail (`XRCameraChange` / `ThreeLiveCameraChange`) `phi` (whole degrees) and `orbit` string now report the polar angle as well. Migrate host strings with `polar = 90 − elevation` (and swap min/max phi limits). The internal `XROrbitCameraState.phi` / `OrbitCameraState.phi` is unchanged (elevation, radians), and the SwiftUI / Compose examples and Android README are updated.
-   **Example camera angles after the model-viewer `phi` semantics change:** `ThreeJsView.setCamera` / `setInitialCamera` / `setOrbitLimits` take `phi` as the polar angle from +Y (like `<model-viewer>`), but the `examples/three`, `three-live/examples`, and `examples/xr` presets still passed elevations, so they opened nearly top-down. The presets now pass polar angles (`18°`→`72°`, `20°`→`70°`, orbit limits `5–65°`→`25–85°` and `±85°`→`5–175°`), and the Top / Front buttons use `0°` / `90°`. The AI image comparison sheet (`ai-image`) now converts the script camera's eye with `acos` (polar) instead of `asin`. The `lod` plugin (LOD distance eye) and `ai-select` (`selectCamera` for spoken left/right references) now rebuild the eye from `getCameraOrbit()` with polar `phi`; they previously mirrored it (top-down ↔ level).
-   **Kits gallery camera:** `examples/kits/index.html` and `scripts/generate_kits_gallery.js` pass the catalog `orbit.phi` elevation to `setInitialCamera` as a polar angle (`90 - phi`), so previews and thumbnails no longer render nearly top-down.
-   **Android: `ambient-occlusion="gtao"` now uses real GTAO.** Filament is upgraded from 1.56.0 to 1.75.1 (the newest release that doesn't require a Kotlin 2.x toolchain; 1.76+ depends on `kotlin-stdlib` 2.4). `"gtao"`/`"auto"` now select Filament's native `AmbientOcclusionType.GTAO`, matching Web's GTAO, with `ambient-occlusion-quality` mapped to GTAO slice/step counts. Same minSdk (21); arm64 native libraries shrink ~0.95 MB. Adapted to API changes: `ClearOptions.clearColor` is now `double[]`, and cubemap mip uploads use the 3D-region `setImage` (the `faceOffsets` overload was removed).
-   **`userData.xr.interact` is now a canonical XR trait:** kit door, window, drawer, and elevator rigs no longer trigger a spurious `TL201` "Unknown key 'interact'" warning in compiled (CLI / Rust / iOS / Android) builds. The validator now matches the walkthrough: `'door' | 'window' | 'drawer' | 'elevator'` (case-insensitive) pass, and other values warn with a did-you-mean hint and the generic-interactive fallback. The trait is normalized into USD `customData`, and native `XRLiveNodeTraits.interact` (iOS/Android) exposes it for hosts that build walkthrough colliders.
-   **`ambient-occlusion="gtao"` works again on Web.** It had been a no-op since the switch to `ThreeJsView` (#164), and #249 dropped the attributes from observation. Real-time GTAO is restored via upstream Three.js: `GTAOPass` on `WebGLRenderer` (`three-live`, `three-live-full`) and `three/tsl` `ao()` on `WebGPURenderer` (`three-live-webgpu`, both backends). A plugin owns `ambient-occlusion`, `-intensity`, `-radius`, and `-quality`; `auto` enables GTAO on desktop. The lean `three-live-viewer` bundle is unchanged.
-   **Doors with `auto-open-doors`:** clicking or pressing [E] on a door no longer opens it and immediately closes it again. Manual toggles take ownership of the door until you walk away, auto-open tracks each door's open state (door graphs toggle), and distances use the door's closed position so a swinging door doesn't read as "walked away".
-   **Click-to-open doors in `ThreeJsView`:** `raycastFromScreenPoint()` returns the real glTF `nodeIndex` (not the mesh index), so `KHR_interactivity` `pointer/onSelect` on parent pivot nodes resolves again; Orbit-mode taps once more reach `plugin.onMeshSelect` (Walk mode already dispatches its own, so no double toggle). Regressed when `three-view.ts` was retired.
-   **Walkthrough over a void:** hiding the floor layer or stepping off the site edge holds the walker at the last floor height instead of dropping to `bounds.min − 10 m`; leaving walk/fly mode restores the pre-walk orbit camera.
-   `resetCamera()` returns to the authored `camera-target` (like `<model-viewer>`) and requests a render.
-   Walkthrough collision now raycasts every `EXT_mesh_gpu_instancing` / `InstancedMesh` instance (walkers no longer fall through instanced floors/streets).
-   `three-live-cli render <file.glb>` expands `EXT_mesh_gpu_instancing`, matching `.js` renders.
-   `script-src` no longer fails with "requires three-live/full" when the IIFE bundle is loaded with `type="module"` / `defer` (waits for the runner like inline scripts). Docs now use classic `<script src>` for `.min.js` bundles.
-   Distance-adaptive camera near plane: better depth precision for large scenes viewed from outside, less wall clipping inside (walkthrough).
-   Docs: `camera-orbit` `phi` is the `<model-viewer>` polar angle from +Y (quickstart example corrected to `70deg`).

-   **Per-instance sandbox engine URLs:** `ThreeLiveSandbox({engineSrc, engineSource, iframeSrc})` (and the same `useSandboxedScene` / `<SandboxedScene>` options) now apply to that sandbox only instead of overwriting the page-wide `setSandboxEngineSrc` / `setSandboxIframeSrc` registry values. The runner accepts the same fields per run (`ScriptExecutionOptions`, `SandboxEngineOverrides`); domain kits and `three-live-sandbox.html` resolve next to the per-run engine, and `getSandboxKitSrc` / `getSandboxIframeSrc` take an optional engine URL.

-   **LLM editing for sandbox hosts (`three-live/sandbox/ai`, `three-live-sandbox-ai.min.js`, `< 8 KB gz`):** `createAIEditableSession({sandbox, THREE, provider, onScene})` runs the existing `editScene` / `undoEdit` (same prompt, SEARCH/REPLACE patching, data-URI masking, selection checks, and repair turn) against a `ThreeLiveSandbox` instead of a `<three-live>` element, hydrating accepted scenes into the host's `THREE` without compiling them twice. `AIEditableElement` gains an optional `compileScript` hook that `dryRunCompile` prefers over the page-wide script runner.

-   **Opt-in sandbox node editing (`three-live/sandbox/edits`, `three-live-sandbox-edits.min.js`, `< 11 KB gz`):** moved `ThreeLiveSandbox.editNode` into `editSandboxedNode(sandbox, scene, edit, THREE)` so the edit splicer is no longer in the core sandbox bundle (`three-live-sandbox.min.js` 32.2 -> 23.7 KB gz, `three-live-r3f.min.js` 31.3 -> 24.3 KB gz). Failed constraints now reject the edit (`scene: null`, `receipt.status: 'rejected'`) instead of reporting it as applied. `createR3FAdapter({..., edits: editSandboxedNode})` enables `useSandboxedScene(...).editNode`, which only swaps scenes when the edit is accepted. Added `ThreeLiveSandbox.hydrate(data, THREE)`.

-   **Raw RGBA8 textures in structured sandbox transfer:** in `transfer: 'structured'`, the sandbox worker turns Three-Live's own stored-DEFLATE PNG data URIs back into RGBA8 pixels (`decodeStoredPngRgba`) and transfers the buffers (`rawImages`). The host validates them (texture count and dimension caps, exact `width * height * 4` length, heap budget, only images the worker marked raw), and `hydrateGLBDataToThree` uploads them synchronously as `THREE.DataTexture`s. `GLBData.rawImages` is new. `materializeRawImages()` (also applied by `packGLBDataToArrayBuffer` and sandbox node edits) re-encodes them as PNG data URIs for strict glTF.

-   **Faster `<three-live>` scene loads and AI-edit hot reloads:** `ThreeJsView.loadGLBData` now hands in-memory `GLBData` straight to `GLTFLoader` (`parseGLBDataWithLoader`, a one-hook parser plugin that serves the binary body from memory) instead of packing a `.glb` and re-parsing its JSON, about 1.8x faster in `GLTFLoader` for a 100-mesh scene. `<three-live>` also requests `transferMode: 'structured'` from the sandbox, so the worker no longer packs a `.glb` that the element immediately unpacked. Raw RGBA8 images from structured payloads load as `THREE.DataTexture`s through the same `GLTFLoader` pipeline (color space and UV transforms included). GLB packing remains the fallback for data that can't be parsed in memory.

-   **Renderer-independent sandbox for any Three.js / React Three Fiber app (`three-live/sandbox`, `three-live/r3f`):**
    -   Added `ThreeLiveSandbox` (`three-live-sandbox.min.js`, `< 34 KB gz`): compiles untrusted or AI-generated scene scripts in the existing Worker / opaque-origin iframe sandbox and hydrates the validated result into the host's own `THREE` (`compileToThree`, `hydrateGLBDataToThree`), preserving node names (`userData.semanticId`), `userData.xr`, PBR / physical materials, `EXT_mesh_gpu_instancing`, lights, cameras, and animation clips, with one `dispose()` that frees every geometry, material, texture, and VM it created. Bundles no `three`, `ThreeJsView`, or `<three-live>` code.
    -   Added `ThreeInteractivityRuntime`, which drives standard `Object3D` / `Material` instances from the existing `KHR_interactivity` `InteractivityVM` (`select(raycastHit)`, `tick(dt)`, `sendEvent`, `onEvent`), and `ThreeLiveSandbox.editNode()`, which reuses `prepareSceneEdit` constraint grading for semantic node replacement.
    -   Added `createR3FAdapter({React, THREE, r3f})` (`three-live-r3f.min.js`, `< 33 KB gz`) returning `useSandboxedScene(code)` and `<SandboxedScene />` for any `<Canvas>`.
    -   Added `transferMode: 'structured'` to the sandbox runner: the Worker posts a sanitized glTF descriptor plus a transferred `bin` `ArrayBuffer` (`3D_SCENE_DATA_READY`) instead of a `.glb`, validated host-side by `sanitizeSandboxJson` (null-prototype copy, prototype-pollution keys and non-plain objects dropped, depth and size bounded) and the existing heap / node / mesh caps. `'glb'` remains the default for `<three-live>`.
    -   Added `three-live-sandbox-engine.min.js` (`< 140 KB gz`), a renderer-free Worker engine for `sandboxEngineSrc`.
-   **Refactor:** moved the host-side Worker / iframe launcher and message validation from `three-author.ts` into `sandbox-runner.ts` (re-exported from `three-author.ts`, no API change), and switched `plugins/edits.ts` to import `GLBData` from `glb-utils.ts` instead of `three-view.ts`.

-   **A la carte studio lighting plugin (`three-live/lighting`, `three-live-lighting.min.js`, `< 18 KB gz`):**
    -   Added shared flat-array 8-bin SAH BVH (`three-live/src/bvh.ts`) with iterative traversal, NaN/degenerate triangle filtering, and double-sided Möller–Trumbore intersection.
    -   Added cross-platform `THREE.AOBaker.bake(scene, options)` (`three-live/src/ao-baker.ts`) with watertight adaptive edge-midpoint subdivision (`maxEdgeLength`, `maxSubdivisionLevels`, global `100,000`-vertex cap, shared-geometry cloning, multi-material `groups` preservation) writing standard glTF `COLOR_0` + `material.vertexColors = true` for identical shading across WebGL2, WebGPU, Android Filament, and iOS/visionOS Quick Look USDZ.
    -   Added native Rust BVH AO baking kernel (`compiler/src/ao_bake.rs`, registered as `__three_live_native_ao_bake__` in Boa `compiler/src/engine.rs`) matching the JS Halton-2/3 + R2 Cranley-Patterson jitter + Duff 2017 ONB + quadratic falloff math while keeping `ThreeLiveKernels` C-ABI v1 unchanged.
    -   Added real-time WebGL2 & WebGPU Ground-Truth Ambient Occlusion (Jimenez GTAO) + 2-pass separable depth-aware bilateral blur (`three-live/src/plugins/lighting.ts`, `<three-live ambient-occlusion="off|gtao|bake|auto">` + `ambient-occlusion-intensity`, `ambient-occlusion-radius`, `ambient-occlusion-quality`), modulating indirect IBL/hemisphere light only, with WebGL2 texture unit 11 binding, FNV-1a static-orbit digest caching, section-plane + cutaway culling, WebXR stereo UV clamping + automatic low-quality downgrade, and zero-growth WebGPU `SceneUniforms` (`@group(0) @binding(6)`).
    -   Added `AO: Off / GTAO / Bake` selector to `examples/three/index.html` and build-time isolation checks confirming `three-live-lighting` (`__tlLightingInstalled`) is never bundled into core, studio, CAD, or `*-full` bundles.
-   **Contact-hardening PCSS soft shadows (`shadow-maps="pcss"`, `light.shadow.lightSize`) and mobile/compiler parity:**
    -   Added `shadow-maps="pcss"` across `<three-live>` / `<xr-live>` (`ShadowMapsMode`) and `light.shadow.lightSize` (default `0.15`, clamped `[0.01, 5.0]`) serialized to glTF `KHR_lights_punctual` `extras.shadow.lightSize` and USDZ `UsdLux` `inputs:angle` (`DistantLight`) / `inputs:radius` (`DiskLight` / `SphereLight`).
    -   WebGL2 (`shadowMapsPlugin`) and WebGPU (`gpuSceneAccelerator`) implement 3-stage Percentage-Closer Soft Shadows (blocker search, distance-proportional penumbra, 16-tap golden-angle Vogel-disk PCF) with zero extra shadow depth textures or uniform-buffer growth (`WebGLSampler` non-compare binding on WebGL2; `textureLoad` on WebGPU).
    -   Android (`ThreeLiveFilamentRenderer` / `GltfSceneIndex`) adds `setShadowMaps("auto" | "pcf" | "pcss" | "off")` (`View.ShadowType.PCSS` + `shadowBulbRadius = clamp(lightSize * 0.5, 0.005, 2.5)`), `setAmbientOcclusion("off" | "gtao" | "bake" | "auto", intensity, radius, quality)` for native Filament SSAO/GTAO, and `GltfShadowSpec.lightSize`.
    -   iOS / visionOS (`XRLiveRuntimeSession` / `XRLiveRealityKitSession`) adds `XRShadowMapsMode`, `XRAmbientOcclusionMode`, and `XRShadowSpec.lightSize`.
    -   Rust compiler (`LightShadowConfig` in `scene.rs` / `engine.rs`) round-trips `lightSize` / `light_size` across GLB and USDZ outputs; added `Shadows` selector to `examples/three/index.html`.
-   **Architectural authoring ergonomics, cutaway shadow opt-out, and
    perspective viewport-fill auto-framing:**
    -   `THREE.ProceduralTexture.shiplap` adds `buttJoints` (`0..16`, default
        `2`) and `boardAspect` (`0.125..16`, auto-inferred as `ry / rx` from
        anisotropic `repeat: [rx, ry]` unless overridden) with Nyquist groove
        clamping and byte-identical JS + Rust Boa kernel parity
        (`ThreeLiveKernels` C-ABI v1 unchanged).
    -   `THREE.BoxGeometry(w, h, d, { uvGenerator: 'world' })` (or 7th-arg
        options) emits 1:1 world-meter face UVs on both JS and native-hook paths
        (matching `ExtrudeGeometry({ uvGenerator: 'world' })`).
    -   `THREE.Architecture.WallGeometry` adds `baseboardSide` and `corniceSide`
        (`'both' | 'front' | 'back'`, default `'both'`), omitting trim on any
        cut-away face; `RoofGeometry({ style: 'flat-parapet', openSides })`
        omits interior abutting parapet walls across all 16 cardinal-side
        subsets while remaining watertight 2-manifold (`origin: 'center'` uses
        the deck height when all 4 sides are open).
    -   `THREE.Architecture.createDoorGroup()` adds separate frame vs. leaf
        materials (`options.frameMaterial` or `{ frame?, leaf? }` map),
        `linkedLeaves: true` (synchronized multi-leaf toggle state sharing one
        variable per leaf across sibling triggers and scoping sibling targets to
        the rig parent so cloned/same-named rigs stay isolated), and initial
        ajar/open poses via `openFraction` (with smart first-click direction).
    -   `userData.xr.cutaway` adds `castShadow?: boolean` (default `true`):
        setting `castShadow: false` suppresses shadow casting while the mesh is
        cut away across Web (WebGL2 `shadowMapsPlugin` + WebGPU
        `gpuSceneAccelerator`), Android (`XRLiveSceneCoreHelper` /
        `XRLiveRuntimeSession`), and iOS (`XRLiveTraits` /
        `XRLiveRuntimeSession`), serialized to glTF `ANDROID_xr_scenecore` and
        USDZ `customData`. `section-cap="solid"` now also skips meshes hidden by
        `cutaway`, preventing floating poché bars.
    -   Declarative `camera-fit-fill` (`0.1..0.98`, percentage such as `"72%"`,
        or `"auto"`) on `<three-live>` / `<xr-live>` and
        `ThreeView.computeFitDistance()` / `fitCameraToBounds()` fit the
        8-corner perspective AABB (honoring FOV, viewport aspect ratio, orbit
        angles, `camera-target`, and `boundsIgnore`) whenever `camera-orbit` has
        no explicit radius.
-   **`Texture.repeat` / `offset` / `rotation` / `center` export as
    `KHR_texture_transform`, and `wrapS` / `wrapT` as glTF samplers:**
    `sceneToGLB` / `compileToGLB` emit `KHR_texture_transform` (in
    `extensionsUsed` only) on every non-identity `textureInfo` (base color,
    metallic-roughness including packed `_packPbr` maps, normal, occlusion,
    emissive), folding `center` into `offset`. Output matches three.js
    `Matrix3.setUvTransform` exactly for uniform `repeat`, no rotation, or
    quarter turns; other non-uniform rotated textures export `scale = repeat`
    like three.js `GLTFExporter`. Samplers carry the wrap modes (three.js
    constants or GL enums), deduplicated per wrap pair, and textures deduplicate
    by `(image, sampler)` (at most 64 glTF textures). The WebGL2 / WebGPU
    `ThreeView`, USDZ export (`primvars:st`), and the Rust CLI/MCP preview
    renderer bake the material's first transform into UVs in the spec order
    `T * R * S` (also fixing rotated, non-uniformly scaled third-party GLBs), so
    give every map of one material the same transform.
    `THREE.ProceduralTexture.*({ repeat: 4 | [4, 2] })` returns maps tiled
    together, `Texture.clone()` / `rotation` / `center` are new, and the sandbox
    texture quota counts distinct images, so clones are free. `DataTexture` and
    `CanvasTexture` default to `RepeatWrapping` (like `Texture`) so existing
    tiled scenes look the same; set `ClampToEdgeWrapping` explicitly to clamp
    (honored by WebGL2, USDZ, and external viewers; WebGPU and the CLI preview
    still repeat).
-   **Solid section caps (`section-cap="solid"`) and deterministic frames:**
    `section-cap="solid"` (default `"none"`) on `<three-live>` / `<xr-live>`
    slices every visible, static, opaque closed mesh with the active
    `section-plane`, chains the cut into loops, and ear-clips them with holes
    into flat poché caps (`section-cap-color`, default `#6b7280`) facing the
    removed side. The renderer ships in the section-caps add-on
    (`three-live-studio`, `xr-live-spatial`, and the full bundles); the core
    viewer only calls a registry hook. Open or non-manifold cuts, instanced /
    skinned / morphed meshes, `boundsIgnore` context meshes, and
    `userData.sectionCap = false` are skipped; work is capped at 300k source
    triangles, 20k loop vertices, and a bridging / ear-clipping step budget.
    Caps are built in model space (cached across turntable and AR placement) for
    meshes whose bounds the plane crosses, and mirrored or inside-out meshes are
    handled. Caps draw in the WebGL2 pass (WebGPU scenes fall back to WebGL2
    while caps are on) and cast no shadows. `el.whenReady()` resolves once the
    current model or script has loaded, textures have decoded, and a frame has
    rendered; `el.stepFrame(dt = 1 / 60)` advances animations, plugins, and
    simulation and renders synchronously without `requestAnimationFrame`
    (pausing the automatic loop).
-   **Bundle budgets:** raised to fit these features (`three-live-viewer` 39,
    `three-live` 93, `three-live-studio` 41, `three-live-kit-architecture` 19,
    `three-live-webgpu` 25, `three-live-kits` 87, `three-live-full` 255,
    `three-live-compiler-bundle` 271, `xr-live-viewer` 67, `xr-live` 106,
    `xr-live-spatial` 68, `xr-live-full` 366 KB gz).
-   **Door rigs: `DoorGeometry({ part, leafIndex })`, leaf metadata, and
    `THREE.Architecture.createDoorGroup()`:** `part: 'frame'` emits the
    stationary frame, casing, barn track, or pocket header and jambs;
    `part: 'leaves'` (optionally one `leafIndex`) emits the moving leaves with
    their glazing and handles in door-local coordinates. The default
    `part: 'all'` output is unchanged except that a sliding panel's handle now
    stays on the side it had when closed. `geometry.userData.leaves` lists each
    leaf's `motion` (`rotate` / `slide` / `fixed`), `pivot`, `axis`,
    `openAngleDeg` / `travel`, and current pose; bifold follower panels name
    their lead panel in `parent`. `createDoorGroup(options, materials)` returns
    a `THREE.Group` with a `<name>_frame` mesh and one `<name>_leaf<i>` pivot
    group per leaf carrying an `onSelect` `toggleTransform` (swing to
    `openAngleDeg` or 85 deg, 76 deg bifold folds with nested follower pivots,
    full slide travel). `toggleTransform` accepts `target: '<node name>'` (owner
    descendants first, so cloned or same-named rigs stay wired; an unknown name
    skips the action), and the CLI `sim` now honors the documented `property` +
    `to` form. Open bifold follower panels now stay attached to the lead panel's
    edge.
-   **Native material groups on `Architecture.WallGeometry`, `SlabGeometry`, and
    `RoofGeometry`:** walls emit `groups` `0` (+Z front / exterior face, the
    side `cutaway: 'front'` removes), `1` (-Z back / interior face), and `2`
    (trim: ends, top, opening reveals, curb, baseboards, cornices); slabs emit
    `0` (top), `1` (soffit), and `2` (rim edges + opening shaft walls); every
    roof style emits `0` (weather surface: slopes, ridge, flat deck, parapet
    coping), `1` (soffit / underside), and `2` (fascia, rake edges, gable ends,
    parapet sides). Pass `[exterior, interior, trim]` as a `Material[]` to
    finish each face; a single material still renders the whole mesh. Vertices
    and triangles are unchanged (only the index order groups them), so meshes
    stay 2-manifold.
-   **Multi-material `BufferGeometry.groups` & one-way cutaway walls in
    `THREE.Architecture` (`three-live/kits/architecture`):** `WindowGeometry`,
    `DoorGeometry` (`vision-lite`, `half-lite`, `french`, and hardware), and
    `RailingGeometry({ style: 'panel' })` now emit contiguous multi-material
    `groups` (`0`: frame/stile/rail/panel, `1`: inset 2-manifold glazing panes,
    `2`: door handles & barn-track hardware; `glazing: false` omits glazing
    panes) while remaining 100% backwards-compatible with single-material
    `new THREE.Mesh(geo, mat)`. `WallGeometry` adds `cutaway: 'front' | 'back'`
    and `curbHeight` (default `0.22` m), emitting a closed 2-manifold floor-plan
    curb below `curbHeight` and a single-sided inward-facing elevation sheet
    above `curbHeight` so `THREE.FrontSide` hardware culling and single-sided
    raycasting hide camera-facing exterior walls during interior room orbits.
-   **Domain kits inside the browser sandbox (`kits` attribute):**
    `<three-live kits="architecture">` (or `kits="all"`, comma- or
    space-separated) imports the requested a-la-carte kit bundles
    (`three-live-kit-<name>.min.js` / `three-live-kits.min.js`, derived next to
    `sandboxEngineSrc`) inside the Worker and opaque-origin iframe sandboxes
    right after the engine loads, so `THREE.Architecture` and the other kit
    namespaces are available to sandboxed scene scripts without host-side
    shims. Kit URLs are allowlisted by the worker's Trusted Types policy, can
    be overridden with `ThreeLiveElement.sandboxKitSrcs` /
    `setSandboxKitSrc(name, url)`, and unknown kit names fail closed before a
    worker is spawned. Kits already loaded on the host page are still
    forwarded automatically and are not fetched twice.
-   **`camera-target="auto"` and `ThreeView.clearTarget()`:** Setting
    `camera-target="auto"` (or removing the attribute) now returns the orbit
    pivot to the model's bounding-box center instead of keeping the last
    custom target.
-   **Architectural `ProceduralTexture` presets:** `clapboard` (horizontally
    lapped bevel siding), `shiplap` (staggered straight-grain boards with butt
    joints), `stucco` (isotropic sand-float plaster), and `shingle`
    (staggered roof shingle tabs) join the 11 existing presets in both the JS
    kernels (`plugins/procedural.ts`) and the native Rust kernels
    (`compiler/src/material_preset.rs`), byte-identical across Web workers,
    the CLI / MCP server, Android, and iOS (pinned cross-language parity
    hashes). They are appended at kernel indices 11–14, so the
    `ThreeLiveKernels` ABI is unchanged.
-   **World-meter UVs on `ExtrudeGeometry` (`uvGenerator: 'world'`):** Caps
    use the shape's `x, y` in meters and side walls use perimeter length and
    depth, so textures line up with `THREE.Architecture.WallGeometry`
    (pediments, rakes, custom walls). The default `'bbox'` layout is
    unchanged.
-   **Dollhouse cutaway trait (`userData.xr.cutaway`) on Web, Android, and iOS
    / visionOS:** `cutaway: { normal: [nx, ny, nz] }` (or `[nx, ny, nz]`) hides
    a wall from the camera while the camera is on the side its local outward
    normal points to, so orbiting a building reveals the rooms behind the
    nearest walls without recompiling the scene. On the web, cut walls skip
    only the color and pick passes (they keep casting shadows, and taps pass
    through to the rooms); `XRLiveRuntimeSession` on Android and iOS hides the
    node each `step`. The new `cutaway="off"` attribute (or
    `session.cutawayEnabled = false` natively) shows every wall again. The
    trait serializes to glTF `extras.xr`, `ANDROID_xr_scenecore`, and USD
    `customData` (`cutawayNormal`).
-   **Opt-in `character.cameraEngage: 'on-input'`:** The `character-controller`
    follow camera can wait for the first movement or jump input instead of
    taking over the initial orbit framing (useful for spawn markers in
    architectural / CAD scenes). Host override `character-camera="on-input" |
    "immediate"` on `<xr-live>` and `XRSimWorld.characterCamera` on Android and
    iOS. The default (`immediate`) is unchanged.
-   **`section-gizmo` and `section-cap-color` attributes:** `section-gizmo="auto
    | always | none"` (default `"auto"`) hides the `__xr_section_gizmo__` frame
    on static declarative cuts (`section-plane="y:1.65"`) across Web, Android
    (`XRSpatialFeatures.sectionGizmoMode`), and iOS / visionOS
    (`XRSpatialRealityKitFeatures.sectionGizmoMode`) while keeping it visible on
    `section-plane="interactive"`. `section-cap-color="#rrggbb"` shades exposed
    back-faces of sliced watertight solids with a matte poché fill on WebGL2 and
    WebGPU.
-   **`userData.boundsIgnore` / `userData.xr.boundsIgnore`:** Excludes ground
    lawns, shadow-catchers, sky domes, and context meshes from auto-framing
    bounds, shadow-map frustum fitting, tabletop AR scale, and `exploded-view`
    assembly radius across Web, Android, and iOS / visionOS (with automatic
    fallback to full scene bounds when every mesh sets `boundsIgnore`).

### Changed

-   **`THREE.DataTexture` resolution:** `DataTexture` now shares
    `CanvasTexture`'s multi-block stored-DEFLATE PNG encoder (new
    `png-encode.ts`, published to sandboxed add-ons through the shared
    registry), so pixels round-trip 1:1 up to 2048 px per axis instead of
    being downsampled to 64×64, and benefit from the native PNG encoder on
    Android, iOS, and the CLI. `DataTexture.avgColor` is now averaged in
    linear space per pixel.
-   **Bundle budgets:** `three-live.min.js` 86 → 88 KB gz, `xr-live.min.js`
    98 → 100 KB gz, `three-live-compiler-bundle.min.js` 260 → 262 KB gz,
    `three-live-full.min.js` 242 → 244 KB gz, and `xr-live-full.min.js`
    352 → 354 KB gz to fit the sandbox kit loader, texture readiness,
    architectural presets, and cutaway / camera-engage runtime added in this
    release.

### Fixed

-   **Consistent sandbox lights across transfer modes:** structured sandbox payloads no longer carry the renderer-side `lights` list, and `hydrateGLBDataToThree` reads lights only from glTF `KHR_lights_punctual`. A scene now hydrates with the same lights whether it arrived as `.glb` bytes, structured `GLBData`, or straight from `sceneToCanvas3D` (lights are emitted once any light casts shadows, as before).

-   **Initial `camera-orbit` distance set before the model loads:** a
    `camera-orbit="… 23.47m"` (or zoom) applied while the viewer still had its
    placeholder `radius = 1` bounds was clamped to `8 × 1 = 8 m` and never
    re-resolved, so large models (e.g. houses) opened zoomed far in, and small
    models were clamped *up* to `0.5 m`. `ThreeView` now keeps the raw request
    and resolves it against the real bounds in `loadGLBData` (unless the user
    or API has since changed the distance). `min/max-camera-orbit` still apply.
-   **`auto-rotate` now matches orbiting the camera (scene lights follow the
    model):** the turntable rotates `modelRootMatrix`, but scene-authored
    lights (glTF `KHR_lights_punctual`, scene-script `THREE.*Light`) stayed
    fixed in world space, so auto-rotating swept facades through sun angles
    the scene never authored (and silently broke solar studies). Authored
    lights now inherit the model root transform — turntable and AR placement —
    on the WebGL2 path, the WebGPU path, and in shadow-map planning
    (`resolveWorldLights`, `src/model-lights.ts`). The viewer's default studio
    lights and WebXR light estimates are tagged `worldSpace: true` and stay
    fixed, as does the environment/IBL (model-viewer turntable semantics).
-   **Rotation-invariant shadow maps and contact shadows:** shadow frustums
    are now fit to model-root-space bounds while a turntable or placement
    transform is active, so the shadow texel size, normal bias, and PCF radius
    no longer change by up to ~30% as the model turns. The WebGL2
    `contact-shadow` plugin now classifies casters/supports in root space and
    rotates its quads with the model; previously thin walls became "casters"
    at oblique angles and stamped a dark drop-shadow quad at upper-floor slab
    height (a deep false shadow at the floor joint that only appeared while
    auto-rotating).
-   **WebGL2 glTF skeletal skinning, bind-pose bounds, and `node.matrix` animation
    transforms (#125):** `skinningPlugin` now decodes `skin.inverseBindMatrices`
    while `bin` is available, uploads `inverse(world(meshNode)) * world(joint) *
    inverseBindMatrix[j]` (cancelling the skinned mesh node's own world transform
    per glTF 2.0 §3.7.3.2 while preserving `modelRootMatrix`), skins vertex
    normals, honors strided/unaligned `JOINTS_0` accessors, and computes exact
    bind-pose world bounds via `onComputePrimitiveBounds` (fixing framing on
    `scale=0.01` Blender/Mixamo/Meshy `Armature` rigs). `ThreeView.loadGLBData`
    and `keyframeAnimationPlugin.evaluateAnimation` now decompose and preserve
    `node.matrix` transforms during clip playback.
-   **`<xr-live>` dynamic `xr-simulator` and `xr-depth` attribute updates:**
    `XRLiveElement` now overrides `attributeChangedCallback` so calling
    `el.setAttribute('xr-simulator', 'tabletop' | 'office' | 'living-room')`,
    `el.setAttribute('xr-simulator', 'none')`, or `el.removeAttribute('xr-simulator')`
    activates, reconfigures, or deactivates `el.simulator` (without duplicate
    `configureRoom` resets across `connectedCallback` and the `xrSimulator`
    property setter), and setting `xr-depth="none"` (or removing `xr-depth`)
    clears active session depth state immediately.
-   **WebGL2 & WebGPU trilinear/anisotropic mipmapping + `ProceduralTexture.brick`
    joint anti-aliasing:** `ThreeView` now honors `gltf.samplers` (`minFilter`,
    `magFilter`, `wrapS`, `wrapT`), switches `TEXTURE_MIN_FILTER` to
    `LINEAR_MIPMAP_LINEAR` after `gl.generateMipmap()` instead of leaving
    textures on `LINEAR` level-0 sampling, and enables up to `8×`
    `EXT_texture_filter_anisotropic` on mipmapped repeat textures; WebGPU
    (`scene-accelerator.ts`) now builds full GPU mip chains with `maxAnisotropy:
    8`; and `ProceduralTexture.brick` softens mortar joint transitions across
    `>= 2.5` texels with subtle per-brick warm/cool kiln tint variation (mirrored
    byte-identically in `compiler/src/material_preset.rs`), eliminating Nyquist
    moiré rings on brick and siding walls at oblique viewing angles.
-   **No untextured first frame:** `loadModel()` now waits (up to 1.5 s, via
    the new `ThreeView.whenTexturesReady()`) for embedded and URI glTF
    textures to decode and upload before hiding the poster and firing
    `load` / `three-load`, eliminating the flat base-color flash on textured
    models.
-   **Same-origin posters under the default capabilities:** Host-authored
    `poster` URLs that are clean same-origin relative paths (e.g.
    `/images/poster.webp`) render without `remote_content` and no longer emit
    a capability denial. Cross-origin, protocol-relative, traversal, encoded,
    and opaque-origin cases still require `remote_content`.
-   **`character-controller` follow camera pitch, distance, yaw, and cleanup:**
    Web `character-controller` now routes through `ThreeView.follow()` /
    `frameFollow()` (converting polar `phiDeg` via `90 - polarDeg` so
    `first-person` looks horizontally instead of `+86.4°` at the floor,
    bypassing the `bounds.radius * 0.5` min-distance clamp on large scenes,
    aligning initial `first-person` azimuth to `body.yaw` across Web/Android/iOS,
    and restoring `camera-target` and character visibility when switching to
    `character-controller="none"`).

--------------------------------------------------------------------------------

## [1.5.0] - 2026-11-20 (Beta)

### Changed

-   **Secure-by-default capability-based security (`capabilities` /
    `ThreeLiveCapabilities` / `TL403`):** Sensitive runtime capabilities
    (`network`, `remote_content`, `camera`, `microphone`, `sensors`, `storage`,
    `ai`, and `external_handoff`) now default to **disabled** across Web
    (`<three-live>` and `<xr-live>`), Android
    (`com.google.threelive.ThreeLiveCapabilities`), and iOS/visionOS/tvOS
    (`ThreeLiveCapabilities`).

    -   **Web (`CAPABILITIES_NONE` default):** Declare
        `capabilities="scripts ..."` (or presets `capabilities="viewer"` for
        remote `.glb`/`.usdz` + AR handoff, `capabilities="all"` for trusted
        playgrounds, `-<cap>` negation, and scheme/origin allowlists such as
        `network:https,wss@https://cdn.example.com`). Legacy
        `allow-client-scripts` remains supported as an alias for
        `capabilities="scripts"`.
    -   **Native Android & iOS (`DEFAULT` / `.default`):** Pure in-memory script
        compilation (`scripts = true`) remains enabled by default while all
        network, remote media, camera/frame capture, microphone, spatial sensor,
        persistent storage, AI, and external AR handoff operations require
        explicit opt-in (`ThreeLiveCapabilities(...)` per instance or
        `ThreeLiveCapabilities.default` / `.defaultPolicy`).
    -   **Fail-closed & non-escalating:** Author-controlled `userData.xr.*`
        traits (`splatUrl`, `audioEmitter.src`, `anchor.persist`, `sync`,
        `worldUnderstanding`, `particles`, `holdToAsk`) cannot self-grant
        capabilities; procedural geometry continues to render while denied side
        effects emit a sanitized `three-capability-denied` `CustomEvent` /
        `CapabilityDeniedEvent` (deduplicated in 60 Hz frame loops).
    -   **CLI & MCP static linting (`TL403`):** `three-live-cli validate` on
        `.html` inputs recognizes `capabilities="..."` for `TL401` and emits
        `TL403` warnings whenever HTML attributes or inline `userData.xr.*`
        traits use capabilities omitted from the host element.

-   **TSL node-graph glTF payload moved to `gltf.materials[i].extras.tsl`:**
    Replaces the `1.4.0` `extensions.GOOGLE_material_tsl` wrapper across Web,
    Rust, Android, and iOS so procedural `THREE.TSL` shader graphs serialize as
    standard glTF material `extras` without custom `extensionsUsed` entries.

-   **Self-contained Apple XCFrameworks & static musl Linux CLI binaries:**
    `ThreeLiveCompiler.xcframework` and `ThreeLiveKernels.xcframework` pre-link
    every slice with explicit exported C ABI symbol lists
    (`scripts/verify_xcframework.sh`), hiding Rust stdlib, `compiler-rt`, and
    crate symbols so host apps that already link another Rust library never hit
    duplicate symbols. Prebuilt Linux `three-live-cli` binaries now link
    statically against musl for zero-GLIBC compatibility on minimal Debian
    (`bookworm-slim` / `trixie-slim`), Alpine, and Docker MCP containers.

### Added

-   **Single-JS-Engine Host Integration (`ThreeCompilerBackend`, Boa-Free
    `kernels`, & `three-live-compiler-bundle.min.js`):** Mobile and desktop host
    applications that already embed a JavaScript VM (such as Boa, QuickJS, V8,
    or JavaScriptCore) can now run Three-Live without linking a second JS
    engine:

    -   **Pluggable `ThreeCompilerBackend` SPI & Artifact Split:** Android
        splits into `com.google.threelive:runtime` (pure Kotlin spatial/XR/AI
        runtime + `ThreeCompiler.setBackend(...)`, zero JNI/Boa),
        `com.google.threelive:kernels` (Boa-free `libthree_live_kernels.so`),
        and `com.google.threelive:compiler` (re-exporting `:runtime` +
        `NativeThreeCompilerBackend`); all optional Android adapters
        (`:filament`, `:firebase-ai`, `:detect-mlkit`, `:hands-androidxr`,
        `:hands-mediapipe`) now depend on `:runtime`. SwiftPM splits into
        `ThreeLiveRuntime`, `ThreeLiveKernels` (`ThreeLiveKernels.xcframework`,
        zero Boa symbols), `ThreeLiveCompilerNative`, and the umbrella
        `ThreeLiveCompiler` product (`ThreeLiveFirebaseAI` now depends on
        `ThreeLiveRuntime`).
    -   **Self-Contained Hosted Compiler Bundle & `engine-requirements.json`:**
        `dist/three-live-compiler-bundle.min.js` (`three-live/compiler-bundle`,
        `< 260 KB gz`) bundles `ThreeEngine.{compileToGLB, compileToUSDZ,
        glbToUSDZ, aiCall, resetScene, wrapIsolatedScript,
        installSandboxHardening}` with built-in pure-JS UTF-8 polyfills and
        automatic `globalThis.__three_live_host__` (`abiVersion: 1`) native
        kernel acceleration, paired with machine-readable JS engine capability
        metadata in `dist/engine-requirements.json`.
    -   **Boa-Free Native Kernels C ABI
        (`compiler/include/three_live_kernels.h`):** Cargo feature split
        (`kernels`, `boa`, `cli`, `wasm`, `jni`) exposing 24 self-describing
        geometry, CSG, procedural PBR texture, PNG/JPEG decode, and USDZ kernels
        via `three_live_kernels_table(&count)` + `three_live_kernel_free`, with
        GLB serialization unified on `three-convert.ts::sceneToGLB`.

-   **Five A-la-Carte Parametric Domain Kits (`three-live-kit-*` &
    `three-live-kits.min.js`, 57 2-manifold constructors):** Opt-in domain kits
    (intentionally excluded from `three-live-full.min.js`) available
    individually (`12 to 30 KB gz` each) or combined in `three-live-kits.min.js`
    (`< 82 KB gz`), built into the native compiler, and showcased in the
    153-variant Domain Kits Visual Catalog (`examples/kits/`,
    `docs/kits-gallery.md`):

    -   **`THREE.Mechanical` (`three-live-kit-mechanical.min.js`, 15 parts):**
        `SpurGearGeometry`, `BevelGearGeometry`, `InternalRingGearGeometry`,
        `RackGeometry`, `PulleyGeometry`, `BoltGeometry`, `NutGeometry`,
        `WasherGeometry`, `ShaftGeometry`, `ShaftCouplerGeometry`,
        `BearingGeometry`, `PillowBlockGeometry`, `HelicalSpringGeometry`,
        `FlangePlateGeometry`, `ProfileExtrusionGeometry`, `metricFastener`, and
        `gearMeshDistance`.
    -   **`THREE.Architecture` (`three-live-kit-architecture.min.js`, 9
        parts):** `WallGeometry`, `SlabGeometry`, `StaircaseGeometry`,
        `RoofGeometry`, `DoorGeometry`, `WindowGeometry`, `RailingGeometry`,
        `ColumnGeometry`, `ArchwayGeometry`, and IBC `codeStairSpec`.
    -   **`THREE.Industrial` (`three-live-kit-industrial.min.js`, 10 parts):**
        `PipeRunGeometry`, `PipeFittingGeometry`, `ValveGeometry`,
        `CentrifugalPumpGeometry`, `PalletRackGeometry`, `ConveyorGeometry`,
        `IndustrialLadderGeometry`, `CatwalkPlatformGeometry`,
        `SafetyBarrierGeometry`, `StorageTankGeometry`, and ASME
        `nominalPipeSpec`.
    -   **`THREE.Science` (`three-live-kit-science.min.js`, 14 parts):**
        `MoleculeGeometry`, `RibbonGeometry` + `ribbonColorMap`,
        `CrystalLatticeGeometry`, `AtomicOrbitalGeometry`,
        `OpticalElementGeometry`, `SurfacePlotGeometry`,
        `ParametricSurfaceGeometry`, `VectorFieldGeometry`,
        `IsoSurfaceGeometry`, `StreamlineGeometry`, `Axes3DGeometry`,
        `DoubleHelixGeometry`, `DashedLineGeometry`, `AngleArcGeometry`,
        `sampleColormap` / `colormapTexture` / `applyVertexColormap`, and
        44-element IUPAC `elementSpec`.
    -   **`THREE.Electronics` (`three-live-kit-electronics.min.js`, 9 parts):**
        `PcbBoardGeometry`, `EnclosureGeometry`, `HeatsinkGeometry`,
        `DinRailGeometry`, `IcPackageGeometry`, `PinHeaderGeometry`,
        `ConnectorGeometry`, `StandoffSpacerGeometry`,
        `DiscreteComponentGeometry`, and `jedecPackageSpec`.

-   **3D CAD Sweeps, Helices, Multi-Profile Lofts & `PatternInstancer`
    (`three-live-cad`):** Added Bishop-frame `SweepGeometry`, `HelixGeometry`
    (`HelixCurve3`), 3D `extrudePath` support on `ExtrudeGeometry`,
    multi-profile `LoftGeometry` (including hollow-vessel `wallThickness`,
    crease-aware normals, and closed-loop seam welding), and declarative
    `PatternInstancer` (`linear`, `grid`, `circular`, `alongCurve`,
    `toGeometry`, plus `InstancedMesh` operands in `CSG`).

-   **Core `<three-live section-plane>` CAD Cutaways:**
    `<three-live section-plane="y:0.0">` (`el.sectionPlane`, `"-z:0.5"`,
    `"none"`) clips WebGL2 color, WebGPU, and shadow-depth passes directly on
    `<three-live>` without requiring `<xr-live>`.

-   **End-to-End Per-Vertex Colors (`COLOR_0` & USDZ `primvars:displayColor`):**
    Preserves `geometry.setAttribute('color', ...)` across `.glb` (`COLOR_0`),
    WebGL2, WebGPU, the native software rasterizer, and `.usdz`
    (`primvars:displayColor`).

-   **Multi-Material Meshes & `BufferGeometry.groups` (`Material[]` across Web,
    USDZ & Native Rust):** Preserves `Material[]` arrays on `THREE.Mesh` and
    `THREE.InstancedMesh` (including `Material({ visible })` and `clone()`) and
    `BufferGeometry.groups` (`addGroup`, `clearGroups`, plus standard Three.js
    face/cap/side groups on `BoxGeometry`, `CylinderGeometry` / `ConeGeometry`,
    and `ExtrudeGeometry`), exporting shared-accessor multi-primitive `.glb` and
    `.usdz` meshes while preserving per-group material bindings and
    `vertexColors` decisions across `__three_live_extract_scene_raw__`,
    `read_glb`, `spatial_lint`, and the headless Rust software rasterizer.

-   **Optional Sub-Node Scene Editing & Constraint Add-On (`three-live/edits`,
    `three-live-edits.min.js`, `< 11 KB gz`):** Opt-in, a la carte host plugin
    (`0 B` core bundle overhead, excluded from `three-live-full`) providing
    `SceneEditor`, `sceneEditsPlugin` (`previewNodeEdit`, `acceptNodeEdit`,
    `rejectNodeEdit`, `undoNodeEdit`), `prepareSceneEdit`, and
    `computeSubtreeBounds` for targeted glTF subtree replacement with
    world-space geometric & PBR material constraint receipts (`preserveBounds`,
    `preserveFootprint`, `preserveHeight`, `maxBounds`, `matchMaterialOf`,
    `copyMaterialFrom`), detached asset compaction with fail-closed
    `KHR_interactivity` / `KHR_animation_pointer` / `MSFT_lod` /
    `EXT_meshopt_compression` remapping, fail-closed `remote_content` capability
    checks with abortable bounded `fetch`, and bounded undo.

-   **tvOS 26 RealityKit Support & Apple TV SwiftUI Demo:** Compiles
    `XRLiveRealityKitSession` and the RealityKit rendering layer on tvOS 26
    (`ThreeLiveCompiler.xcframework` `tvos-arm64` slice + CI `ThreeLiveDemoTV`
    build) and adds the `ThreeLiveDemoTV` Apple TV target to
    `mobile/examples/ios_swiftui` with Siri Remote orbit/select/reset/menu
    controls and `XCUIRemote` UI tests.

-   **Closed-Loop Visual AI Refinement (`--visual-turns N` / `visualTurns`) &
    Live Playground AI Editing:** Multi-turn multimodal render-critique-repair
    loop across `three-live-cli from-image --visual-turns N`, MCP
    `three_live_from_image`, and Web
    `el.compileFromImage(..., { visualTurns })`, plus BYOA live AI editing, 6
    curated studio presets with instant Sample AI Edit chips across Web, Android
    Compose, and iOS SwiftUI examples, and `docs/why-three-live.md`.

-   **Built-In 3D/XR Accessibility Linter (`TL601`–`TL606`):** Static WCAG
    2.1/2.2 & W3C XAUR accessibility diagnostics in `three-live-cli validate` /
    `compile` and MCP tools covering non-text luminance contrast (`>= 3.0:1`),
    vestibular motion / reduced-motion safety, interactive target sizing, and
    spatial accessibility metadata, alongside contrast-verified kit catalog
    palettes.

### Fixed

-   **WebGL2 `uniform3fv` Crash & `alphaBlend` Routing on `<xr-live>` Dynamic
    Meshes, Spatial Slots & AR Reticles:** Populated complete `PrimitiveGpu` PBR
    defaults (`emissiveFactor: [0, 0, 0]`, `emissiveTexture: null`, `clearcoat`,
    `doubleSided`, and `alphaMode: 'BLEND'` when `alphaBlend` is requested)
    across `createDynamicMesh`, `XRSpatialSlotManager`, and `__xr_reticle__`,
    hardened `ThreeView.render()` against partial plugin primitives, and fixed
    teleport arc `baseColor` updates in `spatial-locomotion`.

-   **Opaque-Origin Static HTML Hosting (`file://` & Sandboxed `<iframe>`):**
    Web scene compilation automatically falls back from `blob:` Workers to an
    isolated `<iframe sandbox="allow-scripts">` (`connect-src 'none'`) when
    served from opaque (`null`) origins.

-   **Shadow-Caster Normal Bias on Flush Stacked Geometry:** WebGL2 and WebGPU
    shadow depth passes now shrink casters inward along `-N` while applying full
    receiver normal bias (`SHADOW_RECEIVER_NORMAL_BIAS_SCALE = 1.0`), removing
    false overhang shadow bands at flush multi-story wall joints while keeping
    grazing and convex edges acne-free.

-   **iOS / visionOS `outline` Trait Rendering in `XRLiveRealityKitSession`:**
    Applies inverted-hull `userData.xr.outline` shells when binding session
    entities while excluding shells from hit-testing collisions, `recolor`, and
    hit-flash material swaps.

-   **Interior Turntable Camera, `FrontSide` Culling, Grazing Bump & WebGL2
    Alpha Blending:** Fixed room-interior turntable orbits, `FrontSide`
    back-face culling, grazing normal/bump attenuation, two-pass
    `alphaMode: 'BLEND'` sorting, Web Worker `installTslExtension`
    serialization, and 2-manifold edge cases across `THREE.Architecture`.

--------------------------------------------------------------------------------

## [1.4.0] - 2026-11-09 (Beta)

### Added

-   **Loop-Free Node Materials (`three-live-tsl` / `tslPlugin` /
    `GOOGLE_material_tsl`):** Opt-in cross-platform procedural PBR shader graph
    authoring via `THREE.MeshStandardNodeMaterial` (`MeshPhysicalNodeMaterial`)
    and `THREE.TSL` (`colorNode`, `opacityNode`, `emissiveNode`,
    `roughnessNode`, `metalnessNode`, `normalScaleNode`, `bumpNode`, and vertex
    `positionNode`), available standalone in `three-live-tsl.min.js`
    (`three-live/tsl`, `< 19 KB gz`, 0 B overhead on core viewer/author bundles)
    and built into `three-live-full.min.js` and `xr-live-full.min.js`.
    Deduplicates common subexpressions into a canonical, topologically sorted
    SSA DAG (`gltf.materials[m].extensions.GOOGLE_material_tsl`, `<= 128` nodes,
    `<= 16` uniforms, 45
    math/vector/Fresnel/simplexNoise2D/3D/Voronoi/triplanar/bump ops) verified
    in `O(N)` with identical FNV-1a structural hashes and `TL501`–`TL504`
    diagnostics across TypeScript, Rust, Kotlin, and Swift. Compiles natively to
    **WebGL2 GLSL ES 300**, **WebGPU WGSL `GPURenderBundle`s** (including
    displaced shadow-map depth passes), **Apple RealityKit `.usdz` `UsdShade` /
    MaterialX (`ND_*`) `NodeGraph`s**, **Android Filament** (`compileOnly`
    `filamat-android` `MaterialBuilder` disk cache with automatic CPU PBR
    fallback), and the **Rust CLI/MCP headless PBR rasterizer**, with 60–120 Hz
    zero-recompile uniform updates via
    `setMaterialUniform(materialName, uniformName, value)` across Web, Android
    (`XRLiveRuntimeSession` / `ThreeLiveFilamentRenderer`), and iOS
    (`XRLiveRuntimeSession` / `XRLiveRealityKitSession`).

-   **Room-scan priors on Android:**
    `AISpatialPriors.fromRoomScan(surfaces, objects, camera, cameraFovDeg)` with
    `AIRoomSurface` / `AIRoomObject` (column-major 4×4 transforms) brings the
    iOS room-scan mapping to Kotlin, so Android XR labeled planes, Meta MRUK
    rooms, or custom scanners can feed `compileFromImage` the same planes,
    objects, and floor height as RoomPlan on iOS.

-   **RoomPlan priors for image-to-scene (iOS):**
    `AISpatialPriors.fromCapturedRoom(room, camera:)` (iOS 16+) turns a RoomPlan
    `CapturedRoom` into metric priors for `compileFromImage`: walls, doors,
    windows, openings, and floors (iOS 17+) become labeled planes with extents
    and normals, furniture becomes objects with size and yaw, and `floorY` comes
    from the lowest floor (or, without floors, the lowest wall or object
    bottom). The mapping is also available without RoomPlan as
    `AISpatialPriors.fromRoomScan(surfaces:objects:)` (`AIRoomSurface`,
    `AIRoomObject`), with at most 32 planes (floors first) and 32 objects.

-   **Multi-Light Depth Shadow Maps (`shadowMapsPlugin`, folded into
    `three-live-studio.min.js`):** Real-time directional, spot, and point light
    depth shadow mapping (`light.castShadow`,
    `light.shadow.{mapSize, bias, normalBias, radius}`, `mesh.castShadow`,
    `mesh.receiveShadow`, and `<three-live shadow-maps="auto | pcf | off">`)
    across WebGL2, WebGPU, Android Filament, iOS/visionOS RealityKit, and
    `.usdz`. Allocates a single `DEPTH_COMPONENT24` `gl.TEXTURE_2D_ARRAY` (up to
    `MAX_SHADOW_LIGHTS = 4` slices, capped at 32 MB VRAM) with hardware
    `COMPARE_REF_TO_TEXTURE` (`LEQUAL`), rotated 8-tap Vogel-disk PCF in WebGL2
    and 16-tap Vogel-disk PCF with `depth24plus` array depth passes in WebGPU
    (`three-live-webgpu`), tight dynamic world-space orthographic/perspective
    frustum fitting, scale-invariant normal-offset bias, CAD `section-plane`
    clipping, and an FNV-1a dirty digest that executes zero shadow depth passes
    during static camera orbits. Exports `KHR_lights_punctual` `extras.shadow`,
    `node.extras.shadow`, and USDZ `UsdLuxShadowAPI`
    (`inputs:shadow:enable = 1`, `primvars:doNotCastShadows = 1`).

-   **1024 px AI textures, compressed texture PNGs, and native auto generation
    (B5e):** `userData.xr.material.size` accepts `1024` (snapping: ≤ 384 → 256,
    ≤ 768 → 512, else 1024); the derived normal and ORM maps stay at 512,
    computed from an exact 2×2 box downsample shared by JS and Rust. Texture
    PNGs are now DEFLATE-compressed with adaptive filtering: the Rust GLB writer
    recompresses the in-engine (stored) PNGs, and the Web sandbox worker does
    the same with `CompressionStream` before posting the GLB, moving texture
    images into the BIN chunk. Canvas and preset textures export at their 512 px
    canvas size instead of 256. On Android and iOS, `ThreeLiveAITextures` /
    `AITextures` gain `mode` (auto when a provider is set, like `ai-textures` on
    the Web), `sceneLoaded(script)` background generation with update callbacks,
    and `ThreeLiveAIEditor.textures` / `AIEditor.textures`, which re-apply the
    scene when textures arrive. GLB exports mark nodes whose material shows an
    AI texture with `extras.xr.material.textureKey` (the pack key), so tools can
    tell it from a preset fallback. Budgets: `three-live.min.js` `< 77 KB gz`,
    `three-live-full.min.js` `< 198 KB gz`, `xr-live.min.js` `< 89 KB gz`,
    `xr-live-full.min.js` `< 307 KB gz`.

-   **AI textures on Android and iOS (B5d):** `ThreeLiveAITextures` (Android)
    and `AITextures` (iOS) install a texture pack for every compile (`setPack`),
    list a scene's texture requests, and generate missing textures through
    `AIImagesProvider` (OpenAI-compatible Images endpoint) with an on-disk cache
    of provider images. Requests, responses, image preparation, and pack updates
    go through the shared Rust core (new `ai_call` ops `texture_pack_set` and
    `texture_requests`; a process-wide default pack applies to every compile
    outside an explicit scope).

-   **AI texture baking in the CLI and MCP (B5c):** `three-live-cli textures
    bake scene.js [-o scene.textures.json] [--only A,B] [--force] [--glb]
    [--usdz] [--render]` generates missing textures through an OpenAI-compatible
    Images endpoint (`--ai-image-endpoint` / `THREE_LIVE_AI_IMAGE_ENDPOINT`,
    `--ai-image-model`, `THREE_LIVE_AI_KEY`) and extends the pack. A global
    `--texture-pack` flag makes `validate`, `render`, `convert`, `sim`, and
    `gym` match the Web viewer. New MCP tool `three_live_bake_textures`
    (preset-vs-AI comparison image + report), and `texturePack` /
    `texturePackPath` arguments on `three_live_validate`, `three_live_render`,
    `three_live_convert`, and `three_live_sim`. New `ai_call` ops
    `texture_image_request` and `texture_image_parse`.

-   **AI PBR textures on the Web (B5b, `three-live-ai`):** texture packs load
    from `texture-pack="scene.textures.json"`, `el.texturePack`, or an inline
    `<script type="application/three-live-texture-pack">` and travel with every
    sandboxed compile. With an OpenAI-compatible Images endpoint
    (`ai-image-endpoint` / `ai-image-model`, `el.aiImageProvider`, or
    `createAIImageProvider()`), missing textures are generated (center-crop,
    resample, seam blend), cached in IndexedDB, and hot-swapped by recompiling
    the scene; `ai-textures="manual"` waits for `el.generateTextures()`.
    `el.exportTexturePack()` saves the pack for reproducible results. Events:
    `three-live-texture-start`, `three-live-texture`, and
    `three-live-texture-error`. Budgets: `three-live-ai.min.js` `< 29 KB gz`,
    `three-live-full.min.js` `< 186 KB gz`, `xr-live-full.min.js` `< 295 KB gz`.

-   **AI PBR textures, core (B5a):** `userData.xr.material` accepts an optional
    `prompt` (plus `size: 256 | 512` and `seed`; 1024 since B5e) next to its A8
    `preset`. Compiling stays a pure function of `(script, texture pack)`: a
    texture pack maps an FNV-1a 64 content key of the canonical
    `{prompt, size, seed}` to a seamless albedo PNG, and the normal and
    occlusion-roughness-metalness maps are re-derived on-device with
    byte-identical JS and Rust kernels (`compiler/src/ai_texture.rs`, shared
    fixture `three-live/tests/fixtures/texture_cases.json`). Pack misses render
    the preset (or the plain material color). New `ai_call` ops `texture_key`,
    `texture_derive`, `texture_pack_validate`, and `texture_pack_add`, and new
    diagnostic `TL206` (prompt without a preset, empty, or longer than 500
    characters). The compiler never calls an image provider; generation arrives
    in B5b–B5d.

-   **Runtime Image → Scene (`compileFromImage`, B4):** Synthesizes procedural
    Three.js scenes from photos, sketches, or blueprints across Web
    (`el.compileFromImage(image, { prompt, priors, maxDimension, quality,
    maxRepairs, dryRun, signal })`), Android
    (`ThreeLiveAIEditor.compileFromImage(bitmap / jpegOrPngBytes / imageDataUrl,
    ...)`), iOS/visionOS
    (`AIEditor.compileFromImage(cgImage: / imageData: / imageDataUrl:, ...)`),
    CLI (`three-live-cli from-image <input> [-o out.js] [--glb out.glb] [--usdz
    out.usdz] [--render out.png] [--prompt ...] [--priors priors.json]`), and
    MCP (`three_live_from_image`). Shared Rust core (`compiler/src/ai_image.rs`,
    `ai_call` ops `from_image_messages`, `from_image_validate`, and
    `from_image_repair_messages`) enforces spatial quality gates
    (`meshCount >= 2`, finite non-degenerate bounds, `frustumCoverage >= 0.05`,
    and zero critical overlap errors), performs one-turn auto-repair with exact
    compiler/spatial diagnostics, preserves a compiling fallback candidate when
    repair fails, supports optional metric spatial priors (`AISpatialPriors`:
    `userHeight`, `floorNormal`, and detected 3D object boxes), and records undo
    history so `undoEdit()` reverts to the previous scene. Multimodal
    `AIChatMessage` support (`content: string | AIChatContentPart[]`) added
    across Web, Android, iOS, and Rust.

-   **Opt-in WebGPU `GPURenderBundle` scene accelerator
    (`three-live-webgpu.min.js`, `< 17 KB gz`):** Compiles multi-thousand-part
    CAD assemblies, `EXT_mesh_gpu_instancing` scenes, and glTF PBR models into
    pre-recorded 4× MSAA `GPURenderBundle`s backed by a 128-byte-stride storage
    buffer and a single 464-byte per-frame `SceneUniforms` upload, with zero
    byte impact on `three-live-viewer`, `three-live`, `xr-live-viewer`, and
    `xr-live`. Supports `renderer="auto | webgpu | webgl2"` (default `"auto"`),
    equirectangular IBL, all 5 tone-mapping curves (`neutral`, `reinhard`,
    `none`, `aces`, `agx`), clearcoat, normal/MR/AO/emissive maps, planar
    contact shadows, CAD section-plane clipping, `stereoSBS`, 1×1-scissor
    `pickMeshGPU`, shared `GPUDevice` coordination with `xr-live-webgpu`, and
    automatic WebGL2 fallback for WebXR, `bloom`/`outline`, transmission,
    skinning/morphs, and custom shaders. Included in `three-live-full`
    (`< 180 KB gz`) and `xr-live-full` (`< 288 KB gz`).

-   **Opt-in WebGPU Gaussian Splatting accelerator (`xr-live-webgpu.min.js`,
    `< 12 KB gz`):** Offloads `.splat` and `.spz` depth sorting (deterministic
    2-pass 8-bit tiled WGSL `@compute` radix sort matching `sortSplatsByDepth`
    bit-for-bit) and Degree 1–3 fp16-packed Spherical Harmonics to WebGPU, with
    zero byte overhead on `three-live-viewer`, `three-live`, `xr-live-viewer`,
    and `xr-live`. Supports `splat-renderer="auto | webgpu | hybrid | webgl2"`
    (default `"auto"`): renders oriented anisotropic eigenvector quads directly
    from VRAM via `drawIndirect` onto a premultiplied
    `<canvas class="three-live-webgpu-layer">` overlay for pure-splat desktop
    scenes, and automatically switches to a double-buffered `GPUBuffer.mapAsync`
    WebGL2 coprocessor during active WebXR `XRWebGLLayer` stereo sessions or
    mixed glTF + splat Z-occluded scenes. Included in `xr-live-full` (budget
    `< 259 KB gz`).

-   **Bring-your-own-LLM scene editing (`three-live-ai.min.js`, `< 5 KB gz`):**
    `el.editScene(instruction, { selection, maxRepairs, dryRun, signal })` sends
    the current scene script and selected mesh to any LLM, compiles the reply in
    the element's sandbox before touching the live scene, retries once with the
    exact error, rejects edits that empty the scene or silently drop the
    selected mesh, then hot-swaps (`el.undoEdit()` reverts). Providers:
    `ai-chat` (any Chat Completions-compatible endpoint via `ai-endpoint` /
    `ai-model`, or `createAIChatProvider()`) or any custom
    `{ complete({ messages, signal }) }` object. Emits `three-live-edit-start`
    and `three-live-edit` events. Included in `three-live-full` and
    `xr-live-full` (budgets raised to `< 146 KB gz` and `< 246 KB gz`); core
    bundles are unchanged.

-   **Talk-to-Select (B2b-4), multi-select:** `el.selectedMeshes` holds the
    selection (`selected-mesh` stays its first entry); `setSelection(el, names,
    {mode: 'replace' | 'add' | 'remove' | 'toggle' | 'clear'})` changes it; the
    viewer highlights every selected mesh; `three-live-select` now carries
    `{mesh, meshes, added, removed, source, query?}`. With `ai-select-on-tap`,
    Shift / Ctrl / Cmd-tap or a long press adds to the selection. `editScene`
    (web and the shared Rust core) accepts several selected meshes and rejects
    edits that lose any of them. Removing `selected-mesh` now also clears the
    highlight. `xr-live-viewer.min.js` budget: `< 55 KB gz` (was `< 54`).

-   **Talk-to-Select (B2b-4), voice selection without a model call:** say
    "select the two red chairs on the left" and the tier-1 matcher resolves it
    against the loaded scene: names (with synonyms and plurals), material
    colors, camera-relative left / right / front / back, top / bottom,
    biggest / smallest / tallest, ordinals ("the second mug"), counts
    ("both", "three"), "all … except …", and lists ("the lamp and the sofa").
    It also recognizes relations ("the cup next to the sofa") and leaves them
    to a model. Push-to-talk (`startVoiceEdit`) understands "select / also
    select / deselect … / clear the selection" and "select X and make it red",
    which edits right away only when the reference was unambiguous; otherwise
    it asks "Which one: A or B?" and changes nothing. New
    `el.selectByVoice(query, {mode})`, `resolveSelection`, `matchSelection`,
    `parseVoiceCommand`. The Rust core implements the same matcher
    (`ai_call` ops `select` and `parse_command`); a shared fixture keeps the
    two identical.

-   **Talk-to-Select (B2b-4), model fallback, voice tool, and chips:** when
    the local matcher can't resolve a reference (relations such as "the lamp
    next to the sofa", unknown words, other languages), the configured code
    model picks from a compact scene index (`SELECT_PROMPT`; tier 2) and either
    selects or asks one short question. Realtime voice sessions get a
    `select_meshes` tool (`query`, `names`, or `mode`) and instructions to
    select first and read the selection back. Push-to-talk shows confirmation
    chips (selected meshes with ×, candidate buttons for "Which one?", and
    Apply for an edit waiting on a model-resolved selection) in an
    `aria-live` region; `ai-select-chips="off"` or `{chips: false}` disables
    them. The Rust core adds `select_messages` / `select_parse` and the
    `select_meshes` tool. Budgets for B2b-4 as a whole:
    `three-live-ai.min.js` `< 20 KB gz` (was `< 11`), `three-live-full.min.js`
    `< 160 KB gz` (was `< 151`), `xr-live-full.min.js` `< 268 KB gz` (was
    `< 259`).

-   **Talk-to-Select on Android and iOS (B2b-4):** `ThreeLiveAIEditor` /
    `AIEditor` hold several selected meshes (`selections`, `setSelection`,
    `toggleSelection(name, additive)`, `onSelectionsChanged` with its source)
    and add `selectByVoice(query, mode)`, `selectNames`, `parseCommand`, and
    `camera` for camera-relative references. `VoiceEditController` handles
    selection commands and "select X and make it red". `AIVoiceSession`
    handles the `select_meshes` tool and no longer echoes voice selections back
    as context. All wording (confirmations, questions, selection context) now
    comes from the core (`select_say`, `select_context`), so every platform says
    the same thing. The `selection` parameter of `editScene` is now a list.

-   **Tap & Speak on Android and iOS (B2b-2/3):** `ThreeLiveAIEditor` (Android)
    and `AIEditor` (iOS/visionOS) bring `editScene` / `undoEdit` to native apps
    with any `ai-chat` code model; tap-to-select via `toggleSelection`;
    push-to-talk `VoiceEditController` (platform speech recognition and TTS);
    and `AIVoiceSession` realtime voice over `ai-realtime` or `gemini-live` with
    `edit_scene` / `undo_edit` tools. The prompt, reply parsing, edit
    validation, and voice protocols live in a new shared Rust core
    (`ai_edit.rs`, `ai_voice.rs`) exposed as `three_live_ai_call` (C, freed with
    `three_live_free_string`) and `ThreeCompiler.nativeAiCall` (JNI), with tests
    that keep the prompt and tools identical to the web plugin.
    `MicrophoneStreamer` now takes any sample rate and callback (the
    `XRGeminiLiveController` constructor still works); on Android it records
    with `VOICE_COMMUNICATION` for echo cancellation while model audio plays.

-   **Tap & Speak voice scene editing (`three-live-ai`):** `ai-select-on-tap`
    makes tapping a mesh set `selected-mesh` (tap again to clear);
    `el.startVoiceEdit()` is push-to-talk with the browser's speech recognizer
    and a spoken result; `el.connectVoice({provider, url})` starts a realtime
    voice conversation over `ai-realtime` (any server speaking the Realtime
    WebSocket event protocol) or `gemini-live`, where the voice model calls an
    `edit_scene` / `undo_edit` tool that runs `editScene` with your code model.
    Includes microphone capture, gapless playback with barge-in, selection
    context, and a built-in `ai-voice-button` (or `slot="voice-button"`).
    Progress is reported as `three-live-voice` events and selection changes as
    `three-live-select`. Budgets: `three-live-ai` `< 10 KB gz`,
    `three-live-full` `< 151 KB gz`, `xr-live-full` `< 259 KB gz`; core bundles
    are unchanged.

-   **`three-live-cli gym` (closed-loop agent gym without MCP):**
    `gym reset scene.js --session ep.json` and
    `gym step --session ep.json --actions '[...]' --ticks 30` play a scene one
    command per step for shell-tool agents (the session file embeds the scene
    and every step and is replayed deterministically on each call);
    `gym play scene.js` is a JSON-lines stdin/stdout loop for scripts and RL
    harnesses. Both accept `--watch` and `--frame out.png`. Observation
    positions are now rounded to 0.1 mm (rotations to 1e-5) in both the CLI and
    the MCP tools.

-   **Closed-loop agent gym (`three_live_gym_reset`, `three_live_gym_step`,
    `three_live_gym_close` MCP tools):** Agents can play a scene step by step
    instead of scripting it up front ("gym" as in the OpenAI Gym / Gymnasium
    reset/step pattern; no ML involved). Each step applies actions, advances the
    deterministic 60 Hz simulation by `ticks`, and returns body states, `reward`
    (score delta), the `events`, `audioCues`, and `newObjectives` fired during
    the step, `done`, and an optional rendered frame. State carries over between
    steps (a new resumable `SimStepper` in the compiler), so a step on a static
    scene takes well under a millisecond; scenes with `animate(t)` /
    `requestAnimationFrame` hooks are re-sampled once per step.

-   **Deterministic PBR material presets (`THREE.ProceduralTexture`,
    `userData.xr.material`):** 11 seamlessly tiling presets (`wood`, `marble`,
    `brick`, `concrete`, `brushedMetal`, `rust`, `leather`, `fabric`,
    `carbonFiber`, `checkerboard`, `grid`) return
    `{ map, normalMap, roughnessMap, metalnessMap }` to spread into
    `MeshStandardMaterial`, with `color`, `color2`, `scale`, `seed`,
    `roughness`, `normalStrength`, and `size` options.
    `mesh.userData.xr = { material: 'wood' }` bakes a preset tinted by the
    mesh's material color. Identical options share textures and
    `normalStrength: 0` skips the normal map (each preset otherwise uses 3 of
    the 16 scene textures). Native Rust kernels (CLI, MCP, Android, iOS) and the
    JS kernels (Web workers) are byte-identical, pinned by cross-language hash
    tests; each preset generates in under 20 ms at 256 px.
    `three-live-procedural.min.js` budget raised to `< 28 KB gz`
    (`three-live-full` `< 142 KB gz`, `xr-live-full` `< 242 KB gz`); core
    bundles are unchanged.

-   **Reference-driven authoring (`three_live_render` `reference`,
    `three-live-cli render --reference`):** renders the scene at a reference
    image's aspect ratio into a `REFERENCE | RENDER | OVERLAY | SILHOUETTE DIFF`
    comparison sheet (auto-aligned overlay on plain/transparent backgrounds)
    with scale/translation-invariant `silhouetteIou`, `aspectError`,
    `silhouetteReliable`, and actionable `guidance`, so agents can match photos,
    mockups, sketches, and blueprints in a few turns. Accepts PNG (all color
    types, bit depths, `tRNS`, Adam7) and JPEG (baseline/progressive, EXIF
    orientation) from local paths or `data:` URIs; remote URLs are never
    fetched. Adds the `build_from_reference` MCP prompt.

### Changed

-   **Faster simulation, gym, and filmstrips (warm JS engine reuse):**
    `three_live_sim`, `three-live-cli sim`, temporal `render --frames`, and the
    agent gym now reuse the thread's warm JS engine (as GLB/USDZ conversion
    already did) instead of building a new one per call, which took ~210 ms. Gym
    steps on animated scenes drop from ~220 ms to ~18 ms and gym reset /
    one-shot `sim` calls from ~0.45 s to ~0.25 s; output is unchanged.

### Fixed

-   **Inline `<script type="text/three">` scenes now load however the bundle is
    included.** With a `defer`, `type="module"`, `async`, or end-of-`<body>`
    bundle, elements already in the page upgraded before the bundle registered
    its script runner and showed "Script execution requires three-live/full";
    with a classic `<script>` in `<head>`, the element upgraded before its
    inline script was parsed and rendered nothing. The inline scene now runs
    after the bundle finishes evaluating (or on `DOMContentLoaded`), unless a
    newer load (`src`, `executeScript`) started first. `three-live.min.js`
    budget: `< 73 KB gz` (was `< 72`).

-   **Warm-engine isolation:** top-level `var` and function declarations from
    one scene are no longer visible to the next scene compiled on the same
    reused engine (they are non-configurable globals that the sandbox reset
    could not delete; they are now blanked).

-   **`validate` / `render` now report texture-quota overflows:** scenes whose
    materials reference more than `SECURITY_3D_MAX_TEXTURES` (16) unique images
    get a `TL105` error up front instead of passing validation and then failing
    `.glb` / `.usdz` export.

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
