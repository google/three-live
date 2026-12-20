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

# Three-Live Android SDK Quickstart (Jetpack Compose + Filament)

A minimal, zero-Aether Android sample showing how to embed `ThreeCompiler` and
`ThreeLiveFilamentRenderer` directly in a Jetpack Compose app:

- Loads the shared preset `.js` scenes from [`examples/scenes/`](../../../examples/scenes/) via Gradle `assets.srcDir`.
- Compiles Three.js scripts on device to binary glTF 2.0 (`.glb`) in native memory via `ThreeCompiler.compile`.
- Renders with Google Filament (`ThreeLiveFilamentRenderer`) and handles orbit/tap interactivity via `ThreeLiveRuntimeBinding`.
- Launches Google ARCore Scene Viewer in one tap via `SceneViewerHelper` (`FileProvider`).

> Looking for the full interactive viewer and AI scene editor (files, layers,
> walkthrough, solar controls, Direct LLM API, and coding-agent bridge)? See
> [**Three-Live Studio**](../../../apps/studio/README.md).

## Run

1. Build the native compiler AAR from the repository root:

   ```bash
   bash scripts/build_android_aar.sh
   ```

2. Assemble or install the debug APK:

   ```bash
   bash scripts/build_android_aar.sh --demo
   ```

   Or open the repository root in Android Studio and run the
   `:mobile:examples:android_compose` configuration on a device or emulator with
   GLES 3.0+.
