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

# Three-Live iOS & tvOS SDK Quickstart (SwiftUI + RealityKit)

A minimal, zero-Aether SwiftUI sample showing how to embed `ThreeLiveCompiler`
and RealityKit directly in an Apple platform app (iOS, iPadOS, and
[Apple TV](#apple-tv)):

- Loads the shared preset `.js` scenes from [`examples/scenes/`](../../../examples/scenes/) via the `project.yml` folder reference.
- Compiles Three.js scripts on device to Apple USDZ and GLB (`ThreeCompiler.compileUSDZ` / `compileGLB`) with zero-copy `Data(bytesNoCopy:)`.
- Renders with RealityKit (`ARView` in `.nonAR` mode), `XROrbitCameraState` gestures, and `XRLiveRealityKitSession` studio lighting and tap interactivity.
- Launches full-screen Apple AR Quick Look in one tap via `QuickLookHelper.presentAR` (physical iOS/iPadOS devices with ARKit).

> Looking for the full interactive viewer and AI scene editor (files, layers,
> walkthrough, solar controls, Direct LLM API, and coding-agent bridge)? See
> [**Three-Live Studio**](../../../apps/studio/README.md).

## Run

macOS with Xcode 15 or newer is required.

1. Build the native compiler XCFramework from the repository root:

   ```bash
   npm install && npm run build
   bash scripts/build_ios_xcframework.sh
   ```

2. Generate the Xcode project from [`project.yml`](project.yml) (not committed):

   ```bash
   brew install xcodegen
   cd mobile/examples/ios_swiftui
   xcodegen generate
   ```

3. Open and run:

   ```bash
   open ThreeLiveDemo.xcodeproj
   ```

   Select an iOS Simulator or physical device and press **Run** (`Cmd+R`). For
   Apple TV, select the `ThreeLiveDemoTV` scheme instead.

> **Note on AR mode.** "View in AR" requires `NSCameraUsageDescription`
> (declared in `project.yml`) and a physical device with ARKit.

## Apple TV

The `ThreeLiveDemoTV` target ([`TVContentView.swift`](TVContentView.swift)) stays
here because `@aether/three-live` does not currently target tvOS. It runs the
same shared presets on tvOS 26+ (requires Xcode 26+ with the tvOS platform).

Pick a scene, then choose **Explore**:

Siri Remote          | Action
-------------------- | ---------------------------------------------------------
Swipe, clickpad ring | Orbit the camera (each click steps 15°)
Select               | `onSelect` under the reticle, via `handleTap(at:in:)`
Play/Pause           | Reset the camera
Menu                 | Back to the scene list

```bash
xcodebuild test -project ThreeLiveDemo.xcodeproj -scheme ThreeLiveDemoTV \
  -destination 'platform=tvOS Simulator,name=Apple TV 4K (3rd generation)'
```

## Platform Support

This quickstart targets iOS, iPadOS, and tvOS. The `ThreeLiveCompiler` package
also supports visionOS and macOS — see [`mobile/ios/README.md`](../../ios/README.md).
