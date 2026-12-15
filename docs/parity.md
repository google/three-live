<!--
Copyright 2026 Google LLC
SPDX-License-Identifier: Apache-2.0
-->

# Cross-Platform Parity Matrix

<!-- PARITY:START -->
<!-- Auto-generated from docs/parity.json by scripts/sync_parity_doc.mjs. Do not edit by hand. -->

Source of truth: [`docs/parity.json`](parity.json) (320 tracked features across attributes, bundles, public element methods, traits, domain kits, and runtime capabilities). Enforced in CI by `three-live/tests/parity_manifest_test.ts`.

| Platform | Supported | Debt Gaps (Phase P) | Permanent Exceptions |
| :--- | ---: | ---: | ---: |
| Web | 320 | 0 | 0 |
| iOS / visionOS | 237 | 0 | 83 |
| Android | 237 | 0 | 83 |

### Active Parity Debt (`kind: "debt"`)

None — all tracked features have full cross-platform parity.

### Permanent Platform Exceptions (`kind: "permanent"`)

| Key (`feature.platform`) | Reason |
| :--- | :--- |
| `attr:a11y.android` | Screen-reader strings for the DOM aria-label and live region; native apps use VoiceOver / TalkBack accessibility labels. |
| `attr:a11y.ios` | Screen-reader strings for the DOM aria-label and live region; native apps use VoiceOver / TalkBack accessibility labels. |
| `attr:allow-client-scripts.android` | Legacy HTML alias for capabilities="scripts"; native uses ThreeLiveCapabilities. |
| `attr:allow-client-scripts.ios` | Legacy HTML alias for capabilities="scripts"; native uses ThreeLiveCapabilities. |
| `attr:alt.android` | HTML ARIA label attribute for web screen readers; native Compose/View hierarchies use contentDescription. |
| `attr:alt.ios` | HTML ARIA label attribute for web screen readers; native SwiftUI/UIKit views use accessibilityLabel. |
| `attr:ar-modes.android` | Web AR handoff mode list (webxr/scene-viewer/quick-look); native uses platform AR directly. |
| `attr:ar-modes.ios` | Web AR handoff mode list (webxr/scene-viewer/quick-look); native uses platform AR directly. |
| `attr:ar-placement.android` | Web AR handoff attribute; native AR sessions control placement directly. |
| `attr:ar-placement.ios` | Web AR handoff attribute; native AR sessions control placement directly. |
| `attr:ar-scale.android` | Web AR handoff attribute; native AR sessions control scale directly. |
| `attr:ar-scale.ios` | Web AR handoff attribute; native AR sessions control scale directly. |
| `attr:bounds.android` | Web HTML attribute for <model-viewer> framing bounds parity. |
| `attr:bounds.ios` | Web HTML attribute for <model-viewer> framing bounds parity. |
| `attr:disable-tap.android` | Web browser tap-pick toggle for <model-viewer> drop-in parity. |
| `attr:disable-tap.ios` | Web browser tap-pick toggle for <model-viewer> drop-in parity. |
| `attr:disable-zoom.android` | Web browser pointer/wheel gesture toggle for <model-viewer> drop-in parity. |
| `attr:disable-zoom.ios` | Web browser pointer/wheel gesture toggle for <model-viewer> drop-in parity. |
| `attr:generate-schema.android` | Writes Schema.org 3DModel JSON-LD into the HTML document <head> for search engines; no native equivalent. |
| `attr:generate-schema.ios` | Writes Schema.org 3DModel JSON-LD into the HTML document <head> for search engines; no native equivalent. |
| `attr:interaction-prompt-style.android` | Web HTML attribute for <model-viewer> interaction prompt style parity. |
| `attr:interaction-prompt-style.ios` | Web HTML attribute for <model-viewer> interaction prompt style parity. |
| `attr:interaction-prompt-threshold.android` | Delay for the DOM interaction-prompt overlay; native apps draw their own onboarding hints. |
| `attr:interaction-prompt-threshold.ios` | Delay for the DOM interaction-prompt overlay; native apps draw their own onboarding hints. |
| `attr:interaction-prompt.android` | Web HTML attribute for <model-viewer> interaction prompt parity. |
| `attr:interaction-prompt.ios` | Web HTML attribute for <model-viewer> interaction prompt parity. |
| `attr:interpolation-decay.android` | Web orbit damping decay constant for <model-viewer> drop-in parity. |
| `attr:interpolation-decay.ios` | Web orbit damping decay constant for <model-viewer> drop-in parity. |
| `attr:ios-src.android` | HTML attribute for Safari AR Quick Look handoff URL; native iOS loads models directly. |
| `attr:ios-src.ios` | HTML attribute for Safari AR Quick Look handoff URL; native iOS loads models directly. |
| `attr:loading.android` | Web DOM IntersectionObserver lazy-loading attribute for <model-viewer> drop-in parity. |
| `attr:loading.ios` | Web DOM IntersectionObserver lazy-loading attribute for <model-viewer> drop-in parity. |
| `attr:orbit-sensitivity.android` | Web pointer orbit sensitivity multiplier for <model-viewer> drop-in parity. |
| `attr:orbit-sensitivity.ios` | Web pointer orbit sensitivity multiplier for <model-viewer> drop-in parity. |
| `attr:pathtrace-bounces.android` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace-bounces.ios` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace-idle-ms.android` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace-idle-ms.ios` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace-samples.android` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace-samples.ios` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace-scale.android` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace-scale.ios` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace.android` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:pathtrace.ios` | Opt-in Web-only path tracing attribute for three-gpu-pathtracer. |
| `attr:poster.android` | HTML element placeholder image while browser downloads model; native UI handles placeholders. |
| `attr:poster.ios` | HTML element placeholder image while browser downloads model; native UI handles placeholders. |
| `attr:renderer.android` | Web-only WebGL2 vs WebGPU backend selector; native uses RealityKit (iOS) and Filament (Android). |
| `attr:renderer.ios` | Web-only WebGL2 vs WebGPU backend selector; native uses RealityKit (iOS) and Filament (Android). |
| `attr:reveal.android` | HTML element lazy-reveal policy for browser poster/WebGL deferral; native views control lifecycle directly. |
| `attr:reveal.ios` | HTML element lazy-reveal policy for browser poster/WebGL deferral; native views control lifecycle directly. |
| `attr:sandbox.android` | Browser iframe/worker sandbox mode attribute; native runs inside embedded Boa VM. |
| `attr:sandbox.ios` | Browser iframe/worker sandbox mode attribute; native runs inside embedded Boa VM. |
| `attr:script-src.android` | HTML attribute for browser script URL fetching; native apps pass script strings directly to the compiler. |
| `attr:script-src.ios` | HTML attribute for browser script URL fetching; native apps pass script strings directly to the compiler. |
| `attr:section-cap-color.android` | Native Filament gltfio and RealityKit materials do not expose per-fragment back-face poché cap coloring (recorded in docs/xr-spatial-parity.md). |
| `attr:section-cap-color.ios` | Native Filament gltfio and RealityKit materials do not expose per-fragment back-face poché cap coloring (recorded in docs/xr-spatial-parity.md). |
| `attr:shadow-map-size.android` | Web WebGL2/WebGPU directional shadow-map resolution knob; native Filament/RealityKit size their own cascaded shadow maps. |
| `attr:shadow-map-size.ios` | Web WebGL2/WebGPU directional shadow-map resolution knob; native Filament/RealityKit size their own cascaded shadow maps. |
| `attr:touch-action.android` | CSS touch-action gesture policy for browser page scroll coordination; native gesture recognizers handle scroll disambiguation. |
| `attr:touch-action.ios` | CSS touch-action gesture policy for browser page scroll coordination; native gesture recognizers handle scroll disambiguation. |
| `attr:with-credentials.android` | Browser fetch credentials mode (cookies / HTTP auth) for cross-origin model requests; native apps own their URL sessions. |
| `attr:with-credentials.ios` | Browser fetch credentials mode (cookies / HTTP auth) for cross-origin model requests; native apps own their URL sessions. |
| `bundle:three-live-pathtracer-webgl.min.js.android` | Opt-in WebGL backend (three-gpu-pathtracer 0.0.28 WebGLPathTracer) for the Web-only path tracer; native Android uses Filament. |
| `bundle:three-live-pathtracer-webgl.min.js.ios` | Opt-in WebGL backend (three-gpu-pathtracer 0.0.28 WebGLPathTracer) for the Web-only path tracer; native iOS/visionOS uses RealityKit. |
| `bundle:three-live-pathtracer-webgpu.min.js.android` | Opt-in WebGPU backend (three/webgpu + three-gpu-pathtracer/webgpu) for the Web-only path tracer; native Android uses Filament. |
| `bundle:three-live-pathtracer-webgpu.min.js.ios` | Opt-in WebGPU backend (three/webgpu + three-gpu-pathtracer/webgpu) for the Web-only path tracer; native iOS/visionOS uses RealityKit. |
| `bundle:three-live-pathtracer.min.js.android` | Opt-in Web-only wrapper over upstream three-gpu-pathtracer; native Android uses Filament. |
| `bundle:three-live-pathtracer.min.js.ios` | Opt-in Web-only wrapper over upstream three-gpu-pathtracer; native iOS/visionOS uses RealityKit. |
| `bundle:three-live-r3f.min.js.android` | React Three Fiber adapter for web React apps; native platforms use ThreeLiveView (Android) / ThreeLiveRealityKit (iOS) instead of React. |
| `bundle:three-live-r3f.min.js.ios` | React Three Fiber adapter for web React apps; native platforms use ThreeLiveView (Android) / ThreeLiveRealityKit (iOS) instead of React. |
| `bundle:three-live-sandbox-ai.min.js.android` | Web-only AI editing session for three-live/sandbox hosts; native platforms run the same edit protocol through the compiler's AI edit path (ThreeEngine.aiCall). |
| `bundle:three-live-sandbox-ai.min.js.ios` | Web-only AI editing session for three-live/sandbox hosts; native platforms run the same edit protocol through the compiler's AI edit path (ThreeEngine.aiCall). |
| `bundle:three-live-sandbox-edits.min.js.android` | Web-only opt-in node editing for three-live/sandbox hosts; native platforms edit scenes with the native SceneEditor (subtree GLB splicing). |
| `bundle:three-live-sandbox-edits.min.js.ios` | Web-only opt-in node editing for three-live/sandbox hosts; native platforms edit scenes with the native SceneEditor (subtree GLB splicing). |
| `bundle:three-live-sandbox-engine.min.js.android` | Web Worker build of the headless authoring engine; native platforms embed the same engine in the Boa compiler (three-live-compiler-bundle). |
| `bundle:three-live-sandbox-engine.min.js.ios` | Web Worker build of the headless authoring engine; native platforms embed the same engine in the Boa compiler (three-live-compiler-bundle). |
| `bundle:three-live-sandbox.min.js.android` | Web-only main-thread host bundle for third-party Three.js / React Three Fiber apps; native platforms compile untrusted scenes with the same authoring engine inside the in-process Boa sandbox (ThreeCompiler). |
| `bundle:three-live-sandbox.min.js.ios` | Web-only main-thread host bundle for third-party Three.js / React Three Fiber apps; native platforms compile untrusted scenes with the same authoring engine inside the in-process Boa sandbox (ThreeCompiler). |
| `bundle:three-live-sim.min.js.android` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-sim.min.js.ios` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-spatial.min.js.android` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-spatial.min.js.ios` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-splat-webgpu.min.js.android` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-splat-webgpu.min.js.ios` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-webgpu.min.js.android` | WebGPU browser render accelerator; native platforms use RealityKit (iOS) and Filament (Android). |
| `bundle:three-live-webgpu.min.js.ios` | WebGPU browser render accelerator; native platforms use RealityKit (iOS) and Filament (Android). |
| `bundle:three-live-xr-sensors.min.js.android` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-xr-sensors.min.js.ios` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-xr.min.js.android` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `bundle:three-live-xr.min.js.ios` | Web JS/TS distribution bundle packaging; native platforms link equivalent runtime modules directly. |
| `method:createCanvasTexture.android` | DOM-only HTMLCanvasElement 2D canvas texture API; native apps draw into Android Canvas / Bitmap textures directly. |
| `method:createCanvasTexture.ios` | DOM-only HTMLCanvasElement 2D canvas texture API; native apps draw into CGContext / Metal textures directly. |
| `method:createLottieTexture.android` | DOM-only dynamic import of Three.js LottieLoader backed by HTMLCanvasElement; native apps use native Lottie renderers. |
| `method:createLottieTexture.ios` | DOM-only dynamic import of Three.js LottieLoader backed by HTMLCanvasElement; native apps use native Lottie renderers. |
| `method:createVideoTexture.android` | DOM-only HTMLVideoElement texture API; native apps bind SurfaceTexture / MediaPlayer streams to Filament materials directly. |
| `method:createVideoTexture.ios` | DOM-only HTMLVideoElement texture API; native apps use RealityKit VideoMaterial / AVPlayer textures directly. |
| `method:dismissPoster.android` | DOM poster overlay reveal helper; native apps manage placeholder views directly. |
| `method:dismissPoster.ios` | DOM poster overlay reveal helper; native apps manage placeholder views directly. |
| `method:exportScene.android` | Web DOM <model-viewer> Blob export API; native runtimes compile/export via Rust FFI. |
| `method:exportScene.ios` | Web DOM <model-viewer> Blob export API; native runtimes compile/export via Rust FFI. |
| `method:getBoundingBoxCenter.android` | Web DOM helper returning model bounding-box center in meters for <model-viewer> parity. |
| `method:getBoundingBoxCenter.ios` | Web DOM helper returning model bounding-box center in meters for <model-viewer> parity. |
| `method:getDimensions.android` | Web DOM helper returning model bounding-box dimensions in meters for <model-viewer> parity. |
| `method:getDimensions.ios` | Web DOM helper returning model bounding-box dimensions in meters for <model-viewer> parity. |
| `method:hasBakedShadow.android` | Reports baked shadow meshes for the web contact-shadow pipeline; native renderers draw glTF shadow planes as authored and have no contact shadow to toggle. |
| `method:hasBakedShadow.ios` | Reports baked shadow meshes for the web contact-shadow pipeline; native renderers draw glTF shadow planes as authored and have no contact shadow to toggle. |
| `method:Image.createThumbnail.android` | DOM-only canvas-to-Blob Object URL thumbnail generator; native apps render Android Bitmap snapshots directly. |
| `method:Image.createThumbnail.ios` | DOM-only canvas-to-Blob Object URL thumbnail generator; native apps render UIImage / CGImage snapshots directly. |
| `method:interact.android` | Drives synthetic DOM touch PointerEvents and slotted finger overlays; native apps call XROrbitCameraState / OrbitCameraState drag, pinch and pan directly. |
| `method:interact.ios` | Drives synthetic DOM touch PointerEvents and slotted finger overlays; native apps call XROrbitCameraState / OrbitCameraState drag, pinch and pan directly. |
| `method:loadScriptFromSrc.android` | Browser fetch helper for script-src URLs; native apps compile script strings via ThreeCompiler. |
| `method:loadScriptFromSrc.ios` | Browser fetch helper for script-src URLs; native apps compile script strings via ThreeCompiler. |
| `method:prepareUSDZ.android` | Browser Blob Object URL helper for Safari AR Quick Look handoff; Android AR uses ARCore / Scene Viewer glTF directly. |
| `method:prepareUSDZ.ios` | Browser Blob Object URL helper for Safari AR Quick Look handoff; native iOS uses QuickLookHelper / compileToUSDZ directly. |
| `method:registerEffectComposer.android` | Browser Three.js EffectComposer post-processing hook (@google/model-viewer-effects); native Android apps configure Filament post-processing directly. |
| `method:registerEffectComposer.ios` | Browser Three.js EffectComposer post-processing hook (@google/model-viewer-effects); native iOS apps configure RealityKit / Metal post-processing directly. |
| `method:registerRenderer.android` | Browser custom WebGL/Canvas external renderer hook; native Android embeds custom Filament/Vulkan renderers directly. |
| `method:registerRenderer.ios` | Browser custom WebGL/Canvas external renderer hook; native iOS embeds custom Metal/RealityKit renderers directly. |
| `method:renderPhoto.android` | Web-only offscreen path-traced photo capture helper; native Android captures snapshots via Filament. |
| `method:renderPhoto.ios` | Web-only offscreen path-traced photo capture helper; native iOS captures snapshots via RealityKit/ARView. |
| `method:resetInteractionPrompt.android` | Re-arms the DOM interaction-prompt overlay; native apps draw their own onboarding hints. |
| `method:resetInteractionPrompt.ios` | Re-arms the DOM interaction-prompt overlay; native apps draw their own onboarding hints. |
| `method:showPoster.android` | DOM poster overlay helper; native apps manage placeholder views directly. |
| `method:showPoster.ios` | DOM poster overlay helper; native apps manage placeholder views directly. |
| `method:showToast.android` | DOM toast overlay helper; native apps use platform UI notifications. |
| `method:showToast.ios` | DOM toast overlay helper; native apps use platform UI notifications. |
| `method:toBlob.android` | HTMLCanvasElement Blob snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:toBlob.ios` | HTMLCanvasElement Blob snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:toDataURL.android` | HTMLCanvasElement snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:toDataURL.ios` | HTMLCanvasElement snapshot API; native apps use RendererFrameSource (Android) and ARViewFrameSource (iOS). |
| `method:unregisterEffectComposer.android` | Browser Three.js EffectComposer teardown hook; native Android apps manage Filament post-processing directly. |
| `method:unregisterEffectComposer.ios` | Browser Three.js EffectComposer teardown hook; native iOS apps manage RealityKit / Metal post-processing directly. |
| `method:unregisterRenderer.android` | Browser custom WebGL/Canvas external renderer teardown hook; native Android manages Filament/Vulkan renderers directly. |
| `method:unregisterRenderer.ios` | Browser custom WebGL/Canvas external renderer teardown hook; native iOS manages Metal/RealityKit renderers directly. |
| `method:updateARButtonVisibility.android` | DOM AR button visibility helper; native apps control native AR UI. |
| `method:updateARButtonVisibility.ios` | DOM AR button visibility helper; native apps control native AR UI. |
| `method:updateFraming.android` | Re-frames the web camera after DOM-driven model changes; native renderers frame on every load through setBounds(). |
| `method:updateFraming.ios` | Re-frames the web camera after DOM-driven model changes; native renderers frame on every load through setBounds(). |
| `method:updateHotspot.android` | DOM projected HTML hotspot element helper; native apps place SwiftUI/Compose overlays. |
| `method:updateHotspot.ios` | DOM projected HTML hotspot element helper; native apps place SwiftUI/Compose overlays. |
| `method:updateHotspots.android` | DOM projected HTML hotspot refresh helper; native apps place SwiftUI/Compose overlays. |
| `method:updateHotspots.ios` | DOM projected HTML hotspot refresh helper; native apps place SwiftUI/Compose overlays. |
| `runtime:cli-flags.android` | Desktop/headless CLI flags have no mobile counterpart. |
| `runtime:cli-flags.ios` | Desktop/headless CLI flags have no mobile counterpart. |
| `runtime:css-ar-button-display.android` | CSS custom property styling the DOM AR button. |
| `runtime:css-ar-button-display.ios` | CSS custom property styling the DOM AR button. |
| `runtime:css-calc-env.android` | CSS math and page-scroll (env(window-scroll-y)) evaluation of DOM attributes; native hosts compute camera values in code. |
| `runtime:css-calc-env.ios` | CSS math and page-scroll (env(window-scroll-y)) evaluation of DOM attributes; native hosts compute camera values in code. |
| `runtime:css-hotspot-opacity.android` | CSS custom properties (--min-hotspot-opacity / --max-hotspot-opacity) and :focus-within styling for Shadow DOM hotspot overlays; native SwiftUI/Compose overlays style opacity directly. |
| `runtime:css-hotspot-opacity.ios` | CSS custom properties (--min-hotspot-opacity / --max-hotspot-opacity) and :focus-within styling for Shadow DOM hotspot overlays; native SwiftUI/Compose overlays style opacity directly. |
| `runtime:css-interaction-prompt-display.android` | CSS custom property styling the DOM interaction prompt. |
| `runtime:css-interaction-prompt-display.ios` | CSS custom property styling the DOM interaction prompt. |
| `runtime:interact-stopped-event.android` | DOM CustomEvent of the web interact() helper. |
| `runtime:interact-stopped-event.ios` | DOM CustomEvent of the web interact() helper. |
| `runtime:model-viewer-render-events.android` | DOM CustomEvents and LitElement lifecycle hooks of the web element; native apps observe load and render state through their own delegates. |
| `runtime:model-viewer-render-events.ios` | DOM CustomEvents and LitElement lifecycle hooks of the web element; native apps observe load and render state through their own delegates. |
| `runtime:model-viewer-static-config.android` | Configures browser CDN decoder fetches, URL mapping, and adaptive canvas resolution; native gltfio / RealityKit decoders are compiled in. |
| `runtime:model-viewer-static-config.ios` | Configures browser CDN decoder fetches, URL mapping, and adaptive canvas resolution; native gltfio / RealityKit decoders are compiled in. |
| `runtime:quick-look-button-tapped.android` | iOS Safari AR Quick Look HTML anchor message event (_apple_ar_quicklook_button_tapped); not applicable on Android. |
| `runtime:quick-look-button-tapped.ios` | iOS Safari AR Quick Look HTML anchor message event (_apple_ar_quicklook_button_tapped); native iOS apps handle ARQL / QLPreviewController delegates directly. |
| `runtime:slot-pan-target.android` | Shadow DOM slot replacing the web pan reticle. |
| `runtime:slot-pan-target.ios` | Shadow DOM slot replacing the web pan reticle. |
| `runtime:walkthrough-pointer-lock.android` | Pointer Lock is a desktop web browser API; Android uses touch drag look and attached-keyboard controls. |
| `runtime:walkthrough-pointer-lock.ios` | Pointer Lock is a desktop web browser API; iOS uses touch drag look and attached-keyboard controls. |
| `runtime:web-bvh.android` | Internal web raycast performance optimization with no user-facing functional difference. |
| `runtime:web-bvh.ios` | Internal web raycast performance optimization with no user-facing functional difference. |

<!-- PARITY:END -->
