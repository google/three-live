<!--
Copyright 2026 Google LLC
SPDX-License-Identifier: Apache-2.0
-->

# Cross-Platform Parity Matrix

<!-- PARITY:START -->
<!-- Auto-generated from docs/parity.json by scripts/sync_parity_doc.mjs. Do not edit by hand. -->

Source of truth: [`docs/parity.json`](parity.json) (165 tracked features across attributes, bundles, public element methods, traits, domain kits, and runtime capabilities). Enforced in CI by `three-live/tests/parity_manifest_test.ts`.

| Platform | Supported | Debt Gaps (Phase P) | Permanent Exceptions |
| :--- | ---: | ---: | ---: |
| Web | 165 | 0 | 0 |
| iOS / visionOS | 129 | 14 | 22 |
| Android | 129 | 14 | 22 |

### Active Parity Debt (`kind: "debt"`)

| Key (`feature.platform`) | Closing Step | Reason |
| :--- | :---: | :--- |
| `kit:interior.android` | P1 | THREE.Interior compiles via shared compiler; needs dedicated Android compile-and-load parity test in P1. |
| `kit:interior.ios` | P1 | THREE.Interior compiles via shared compiler; needs dedicated iOS compile-and-load parity test in P1. |
| `runtime:compiled-interactive-rigs.android` | P1 | KHR_interactivity VM has every op; needs dedicated Android tests selecting door, drawer, window sash and elevator button in P1. |
| `runtime:compiled-interactive-rigs.ios` | P1 | KHR_interactivity VM has every op; needs dedicated iOS tests selecting door, drawer, window sash and elevator button in P1. |
| `runtime:compiled-wall-networks-and-sweeps.android` | P1 | Compiles via shared compiler; needs dedicated Android compile-and-load parity test in P1. |
| `runtime:compiled-wall-networks-and-sweeps.ios` | P1 | Compiles via shared compiler; needs dedicated iOS compile-and-load parity test in P1. |
| `bundle:three-live-layers.min.js.android` | P2 | three-live/layers (list, hide, solo, optional UI) is web-only today; port to iOS and Android in P2. |
| `bundle:three-live-layers.min.js.ios` | P2 | three-live/layers (list, hide, solo, optional UI) is web-only today; port to iOS and Android in P2. |
| `bundle:three-live-section.min.js.android` | P2 | three-live/section offset forms (metres/fraction) and slider UI are web-only today; port to iOS and Android in P2. |
| `bundle:three-live-section.min.js.ios` | P2 | three-live/section offset forms (metres/fraction) and slider UI are web-only today; port to iOS and Android in P2. |
| `bundle:three-live-walkthrough.min.js.android` | P3 | Full walkthrough navigation plugin (stairs, gravity, jump, crouch, fly, tap-to-glide, drag look, damped movement, walk-fov, KHR_interactivity, auto-open doors, moving platforms, attached keyboard, XR handoff) is web-only today; port to iOS and Android in P3. |
| `bundle:three-live-walkthrough.min.js.ios` | P3 | Full walkthrough navigation plugin (stairs, gravity, jump, crouch, fly, tap-to-glide, drag look, damped movement, walk-fov, KHR_interactivity, auto-open doors, moving platforms, attached keyboard, XR handoff) is web-only today; port to iOS and Android in P3. |
| `runtime:camera-bookmarks.android` | P4 | Exported to GLB scene.extras.bookmarks; no native Android reader, goToBookmark, or bookmark bar yet. |
| `runtime:camera-bookmarks.ios` | P4 | Exported to GLB scene.extras.bookmarks; no native iOS reader, goToBookmark, or bookmark bar yet. |
| `attr:ambient-occlusion.android` | P5 | Confirm and test ambient-occlusion="gtao" runtime behavior on RealityKit and Filament. |
| `attr:ambient-occlusion.ios` | P5 | Confirm and test ambient-occlusion="gtao" runtime behavior on RealityKit and Filament. |
| `attr:max-dpr.android` | P5 | Needs a native render-scale equivalent on iOS and Android (or verified permanent exception). |
| `attr:max-dpr.ios` | P5 | Needs a native render-scale equivalent on iOS and Android (or verified permanent exception). |
| `attr:shadow-maps.android` | P5 | Confirm and test PCSS soft shadows on RealityKit and Filament. |
| `attr:shadow-maps.ios` | P5 | Confirm and test PCSS soft shadows on RealityKit and Filament. |
| `bundle:three-live-edits.min.js.android` | P6 | three-live/edits subtree replacement (preview, accept, reject, undo, constraints) is web-only today; port to iOS and Android in P6. |
| `bundle:three-live-edits.min.js.ios` | P6 | three-live/edits subtree replacement (preview, accept, reject, undo, constraints) is web-only today; port to iOS and Android in P6. |
| `runtime:gaussian-splats.android` | P7 | SplatParser parses .splat/.spz on Android, but Filament splat rendering is not yet implemented. |
| `runtime:gaussian-splats.ios` | P7 | SplatParser parses .splat/.spz on iOS, but RealityKit splat rendering is not yet implemented. |
| `trait:splatQuality.android` | P7 | SplatParser parses .splat/.spz natively, but native Gaussian splat rendering is not yet implemented on Filament. |
| `trait:splatQuality.ios` | P7 | SplatParser parses .splat/.spz natively, but native Gaussian splat rendering is not yet implemented on RealityKit. |
| `trait:splatUrl.android` | P7 | SplatParser parses .splat/.spz natively, but native Gaussian splat rendering is not yet implemented on Filament. |
| `trait:splatUrl.ios` | P7 | SplatParser parses .splat/.spz natively, but native Gaussian splat rendering is not yet implemented on RealityKit. |

### Permanent Platform Exceptions (`kind: "permanent"`)

| Key (`feature.platform`) | Reason |
| :--- | :--- |
| `attr:allow-client-scripts.android` | Legacy HTML alias for capabilities="scripts"; native uses ThreeLiveCapabilities. |
| `attr:allow-client-scripts.ios` | Legacy HTML alias for capabilities="scripts"; native uses ThreeLiveCapabilities. |
| `attr:ar-modes.android` | Web AR handoff mode list (webxr/scene-viewer/quick-look); native uses platform AR directly. |
| `attr:ar-modes.ios` | Web AR handoff mode list (webxr/scene-viewer/quick-look); native uses platform AR directly. |
| `attr:ar-placement.android` | Web AR handoff attribute; native AR sessions control placement directly. |
| `attr:ar-placement.ios` | Web AR handoff attribute; native AR sessions control placement directly. |
| `attr:ar-scale.android` | Web AR handoff attribute; native AR sessions control scale directly. |
| `attr:ar-scale.ios` | Web AR handoff attribute; native AR sessions control scale directly. |
| `attr:ios-src.android` | HTML attribute for Safari AR Quick Look handoff URL; native iOS loads models directly. |
| `attr:ios-src.ios` | HTML attribute for Safari AR Quick Look handoff URL; native iOS loads models directly. |
| `attr:poster.android` | HTML element placeholder image while browser downloads model; native UI handles placeholders. |
| `attr:poster.ios` | HTML element placeholder image while browser downloads model; native UI handles placeholders. |
| `attr:renderer.android` | Web-only WebGL2 vs WebGPU backend selector; native uses RealityKit (iOS) and Filament (Android). |
| `attr:renderer.ios` | Web-only WebGL2 vs WebGPU backend selector; native uses RealityKit (iOS) and Filament (Android). |
| `attr:sandbox.android` | Browser iframe/worker sandbox mode attribute; native runs inside embedded Boa VM. |
| `attr:sandbox.ios` | Browser iframe/worker sandbox mode attribute; native runs inside embedded Boa VM. |
| `attr:script-src.android` | HTML attribute for browser script URL fetching; native apps pass script strings directly to the compiler. |
| `attr:script-src.ios` | HTML attribute for browser script URL fetching; native apps pass script strings directly to the compiler. |
| `attr:section-cap-color.android` | Native Filament gltfio and RealityKit materials do not expose per-fragment back-face poché cap coloring (recorded in docs/xr-spatial-parity.md). |
| `attr:section-cap-color.ios` | Native Filament gltfio and RealityKit materials do not expose per-fragment back-face poché cap coloring (recorded in docs/xr-spatial-parity.md). |
| `bundle:three-live-webgpu.min.js.android` | WebGPU browser render accelerator; native platforms use RealityKit (iOS) and Filament (Android). |
| `bundle:three-live-webgpu.min.js.ios` | WebGPU browser render accelerator; native platforms use RealityKit (iOS) and Filament (Android). |
| `bundle:xr-live-webgpu.min.js.android` | WebGPU browser Gaussian splat accelerator; native platforms use RealityKit (iOS) and Filament (Android). |
| `bundle:xr-live-webgpu.min.js.ios` | WebGPU browser Gaussian splat accelerator; native platforms use RealityKit (iOS) and Filament (Android). |
| `method:loadScriptFromSrc.android` | Browser fetch helper for script-src URLs; native apps compile script strings via ThreeCompiler. |
| `method:loadScriptFromSrc.ios` | Browser fetch helper for script-src URLs; native apps compile script strings via ThreeCompiler. |
| `method:showToast.android` | DOM toast overlay helper; native apps use platform UI notifications. |
| `method:showToast.ios` | DOM toast overlay helper; native apps use platform UI notifications. |
| `method:toBlob.android` | HTMLCanvasElement Blob snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:toBlob.ios` | HTMLCanvasElement Blob snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:toDataURL.android` | HTMLCanvasElement snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:toDataURL.ios` | HTMLCanvasElement snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:updateARButtonVisibility.android` | DOM AR button visibility helper; native apps control native AR UI. |
| `method:updateARButtonVisibility.ios` | DOM AR button visibility helper; native apps control native AR UI. |
| `method:updateHotspot.android` | DOM projected HTML hotspot element helper; native apps place SwiftUI/Compose overlays. |
| `method:updateHotspot.ios` | DOM projected HTML hotspot element helper; native apps place SwiftUI/Compose overlays. |
| `method:updateHotspots.android` | DOM projected HTML hotspot refresh helper; native apps place SwiftUI/Compose overlays. |
| `method:updateHotspots.ios` | DOM projected HTML hotspot refresh helper; native apps place SwiftUI/Compose overlays. |
| `runtime:cli-flags.android` | Desktop/headless CLI flags have no mobile counterpart. |
| `runtime:cli-flags.ios` | Desktop/headless CLI flags have no mobile counterpart. |
| `runtime:walkthrough-pointer-lock.android` | Pointer Lock is a desktop web browser API; Android uses touch drag look and attached-keyboard controls. |
| `runtime:walkthrough-pointer-lock.ios` | Pointer Lock is a desktop web browser API; iOS uses touch drag look and attached-keyboard controls. |
| `runtime:web-bvh.android` | Internal web raycast performance optimization with no user-facing functional difference. |
| `runtime:web-bvh.ios` | Internal web raycast performance optimization with no user-facing functional difference. |

<!-- PARITY:END -->
