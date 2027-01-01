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

<div align="center">

# Three-Live

**Sandboxed Three.js for AI, Mobile, and CAD:** Execute untrusted or AI-generated **Three.js** safely on the web (including vanilla Three.js & React Three Fiber), verify and edit scenes via **MCP**, build with **parametric domain kits**, and compile on-device to native **Android (Google Filament & Jetpack XR)**, **iOS & visionOS (Apple RealityKit & USDZ)**, and **WebXR**.

[![CI](https://github.com/google/three-live/actions/workflows/ci.yml/badge.svg)](https://github.com/google/three-live/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/google/three-live?include_prereleases&label=Release)](https://github.com/google/three-live/releases)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

**[🎯 When to use Three-Live](#when-to-use-three-live-vs-other-tools)** •
**[🧭 Why Three-Live?](docs/why-three-live.md)** •
**[⚡ Quickstarts](#quickstarts)** •
**[📦 Install](#install-packages-and-bundles)** •
**[▶ Live 3D Studio](https://google.github.io/three-live/studio/)** •
**[🧩 Domain Kits Catalog](https://google.github.io/three-live/kits/)** •
**[🥽 AR & XR Demo](https://google.github.io/three-live/studio/?demo=ballpit)** •
**[📚 Docs](#documentation-guide)**

</div>

**iOS & visionOS · RealityKit** | **Android XR · Google Filament**
:-----------------------------: | :------------------------------:
![iOS RealityKit Demo][ios-gif] | ![Android XR Demo][android-gif]

[ios-gif]: examples/assets/slide-product-ios.gif
[android-gif]: examples/assets/slide-xr-android.gif

LLMs are already good at writing Three.js syntax, but turning LLM-generated
Three.js into accurate, production-safe 3D across web and mobile still hits
four walls: **LLMs are spatially blind** (floating/clipping parts and crude
"primitive soup"), **running untrusted Three.js in production is an XSS/DoS
risk**, **exporting verified `.usdz` without macOS or a headless browser is
painful**, and **native iOS/Android/XR apps don't want a WebView**.

**Three-Live** solves those four problems on top of real Three.js (`r171`):
a **strict sandbox** (Worker/iframe on web, Rust `Boa` VM on native and CLI),
**parametric domain kits** usable in vanilla Three.js or inside the sandbox,
**single-binary CLI & MCP tools** for headless visual/spatial verification and
`.glb`/`.usdz` export (no GPU required), and **on-device native compilation**
to Google Filament, Jetpack XR SceneCore, and Apple RealityKit.

---

## When to use Three-Live vs. other tools

If you already know Three.js or `<model-viewer>`, here is the honest guide to
when Three-Live fits—and when a simpler tool is the better choice:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| What you are building | Best tool | Why |
| :--- | :--- | :--- |
| **Displaying static, pre-authored `.glb` / `.usdz` models on the web** | [`<model-viewer>`](https://github.com/google/model-viewer) or vanilla Three.js `GLTFLoader` | Static assets don't need a runtime script sandbox. |
| **Using an AI coding agent or CI pipeline to generate static `.glb` / `.usdz` assets** | **`three-live-cli` (CLI / MCP)** + **Domain Kits**, then serve the static `.glb`/`.usdz` | Gives your LLM watertight CAD/interior/mechanical parts, headless CPU multi-angle renders + spatial linting (no Chrome or GPU), and verified `.glb` + `.usdz` output. No client-side Three-Live runtime needed. |
| **Shipping live AI-generated or user-generated Three.js in a web / R3F app, or interactive parametric configurators** | **`three-live/sandbox`** & **`three-live/r3f`** (or `<three-live>`) | Runs untrusted scripts in a locked-down Worker/iframe with memory/vertex/timeout caps and hydrates straight into your own `THREE.Scene` or `<Canvas>`—no container/GPU server farm, instant slider recomputes, and host UI/raycast integration an opaque `<iframe>` can't give you. |
| **Shipping live, parametric, or AI-edited 3D/XR inside a native Android, iOS, or visionOS app** | **Three-Live native SDKs** (Filament / Jetpack XR / RealityKit) | Compiles 3 KB Three.js scripts on-device over JNI / C FFI into native entities and `.usdz` with no WebView, no server-side USDZ farm, and 100× smaller payloads than shipping multi-MB binaries on every edit. |
| **Building a large-scale AAA / open-world game** | Unity, Unreal, or Godot | Full game engines are better suited for gigabyte asset streaming, custom compute pipelines, and console targets. |
<!-- mdformat on -->

See **[`docs/why-three-live.md`](docs/why-three-live.md)** for the full
architectural comparison (including client-side sandbox vs. server-side GLB
compilation and why MCP verification + domain kits still matter alongside
strong LLMs).

---

## Quickstarts

### 1. Give AI coding agents visual & spatial verification (`three-live-cli` & MCP)

LLMs often emit valid Three.js that renders with floating parts, clipping
geometry, wrong scale, or no `.usdz` export. `three-live-cli` gives any coding
agent a single-binary, **no-Chrome, no-GPU** verification loop: headless
4-up orthographic/camera renders, reference-image silhouette diffs, geometric
overlap/bounds linting, one-step `.glb`/`.usdz` conversion, and an MCP stdio
server (`three-live-cli mcp`).

```bash
# Headless 4-up contact sheet (no browser or GPU needed) & spatial linter
$ npx three-live-cli render scene.js --view=quad --grid --annotations -o contact_sheet.png
$ npx three-live-cli validate scene.js --json

# Compare against a photo/blueprint, or synthesize a verified scene from an image
$ npx three-live-cli render scene.js --reference=blueprint.png --view=front -o compare.png
$ npx three-live-cli from-image photo.jpg -o scene.js --visual-turns 2 --render compare.png

# Export verified GLB / Apple USDZ, or generate a QR link to preview in mobile AR
$ npx three-live-cli convert scene.js -o model.usdz
$ npx three-live-cli link scene.js --qr

# Register as an MCP server (Claude Code, Gemini CLI, Antigravity, etc.)
$ claude mcp add three-live -- npx -y -p three-live three-live-cli mcp

# Trusted local web/architectural authoring: warm Node.js/V8 worker + relaxed quotas + approved GLB catalog
$ npx three-live-cli --engine node --limits-profile web --asset-dir ./assets validate --json scene.js
$ claude mcp add three-live -- npx -y -p three-live three-live-cli --engine node --limits-profile web --asset-dir ./assets mcp
```

*   **Built-in MCP tools:** `three_live_validate`, `three_live_render` (with
    optional `reference` silhouette diff & IoU), `three_live_convert`,
    `three_live_list_assets` (discovers approved GLBs in operator `--asset-dir` /
    `THREE_LIVE_ASSET_DIR` with dimensions, materials, and `KHR_materials_variants`),
    `three_live_from_image`, `three_live_bake_textures`, `three_live_sim`,
    `three_live_link`, plus the headless interactive stepper
    (`three_live_gym_reset` / `three_live_gym_step` / `three_live_gym_close`,
    or `three-live-cli gym`) so agents can test interactive scenes and levels
    step by step.
*   **External GLB composition (`userData.asset` & `three-live/assets`):** Mix
    procedural rooms/millwork with deduplicated vendor/hero `.glb` models
    (`fit`, `anchor`, `KHR_materials_variants` `variant`, PBR
    `materialOverrides`, optional `catalog.json`) via operator-only `--asset-dir`
    in CLI/MCP (`validate`, `render`, `convert`, `mcp`) or JS-only `three-live/assets`
    on `<three-live>`, `ThreeLiveSandbox`, and `three-live/r3f` (`createUrlAssetResolver`,
    `createCachedAssetResolver`, `parseAssetCatalog`). See
    [docs/llm-guide.md](docs/llm-guide.md#composing-external-glb-assets-userdataasset--assetresolver).
*   **Limits & JS engine:** Defaults stay locked to hardened in-process **Boa**
    + `strict` mobile quotas (and FFI/JNI are permanently pinned there). For
    trusted local authoring, operators can pass `--limits-profile web|studio`,
    granular `--max-*` caps (`THREE_LIVE_*`), and optional `--engine node`
    (`THREE_LIVE_ENGINE=node`, warm persistent `node:vm` worker with
    `--permission`, ~10× faster warm compiles). Scenes exceeding `strict`
    defaults emit a non-fatal `TL108` portability warning. See
    [docs/llm-guide.md](docs/llm-guide.md#compiler-limits--optional-nodejsv8-engine---limits-profile---engine-node).

### 2. Build with watertight Parametric Domain Kits (vanilla Three.js or sandbox)

Skip fragile primitive math for gears, cabinets, walls, stairs, piping,
molecules, landscaping, and furniture. All 7 domain kits (`mechanical`,
`architecture`, `industrial`, `science`, `interior`, `landscape`, `furniture`)
work directly in standard
Three.js apps **and** inside the sandbox—browse all styles live in the
**[Domain Kits Catalog](https://google.github.io/three-live/kits/)**. For
articulated robots (URDF, MuJoCo MJCF) and robot recordings (ROS 2 & Gemini
Robotics SDK `safari_sdk` MCAP), use the optional **`three-live/robotics`**
package and `three-live-robotics` CLI (see [`docs/robotics.md`](docs/robotics.md)
and the live [SO-101 posing](https://google.github.io/three-live/robotics/so101.html)
& [recording replay](https://google.github.io/three-live/robotics/so101-replay.html)
demos). For other external domains (electronics, BIM, molecular structures,
photo-real vegetation), export glTF 2.0 from that tool and place it via
`userData.asset` + `AssetResolver` / `three-live-cli convert --asset-dir`
(see [`docs/third-party-plugins.md`](docs/third-party-plugins.md)):

```ts
import * as THREE from 'three';
import {installMechanicalKit} from 'three-live/kits/mechanical';

const {Mechanical} = installMechanicalKit(THREE);
const pinion = new Mechanical.SpurGearGeometry({module: 0.015, teeth: 16, thickness: 0.04, bore: 0.03});
const wheel  = new Mechanical.SpurGearGeometry({module: 0.015, teeth: 32, thickness: 0.04, bore: 0.04});
const mesh   = Mechanical.gearMeshDistance(pinion, wheel);

const steel = new THREE.MeshStandardMaterial({color: 0x94a3b8, metalness: 0.85, roughness: 0.25});
const g1 = new THREE.Mesh(pinion, steel);
const g2 = new THREE.Mesh(wheel, steel);
g2.position.x = mesh.centerDistance;
g2.rotation.y = mesh.phaseOffsetRad;
scene.add(g1, g2);
```

### 3. Sandbox untrusted or AI-generated Three.js in your Three.js or R3F app

Already have a Three.js or React Three Fiber `<Canvas>`? Drop in
[`three-live/sandbox`](docs/sandbox.md) or `three-live/r3f`—no `<three-live>`
element or duplicate `three` copy required. Untrusted code executes inside a
locked-down Worker (or opaque-origin iframe) and hydrates validated meshes,
materials, lights, animations, and `KHR_interactivity` straight into *your*
scene graph:

```ts
// Plain Three.js
import * as THREE from 'three';
import {ThreeLiveSandbox} from 'three-live/sandbox';
import engineSrc from 'three-live/sandbox-engine.min.js?url';

const sandbox = new ThreeLiveSandbox({engineSrc, mode: 'worker'});
const generated = await sandbox.compileToThree(untrustedLlmCode, THREE);
scene.add(generated.scene);
// Optional fail-closed limits for trusted/larger web scenes (defaults to 'strict'):
// new ThreeLiveSandbox({engineSrc, limits: 'web'}) // or 'studio' / {profile: 'web', maxTextures: 96, timeoutMs: 15_000}
// Later: scene.remove(generated.scene); generated.dispose();
```

```tsx
// React Three Fiber
import * as React from 'react';
import * as THREE from 'three';
import {Canvas, useFrame} from '@react-three/fiber';
import {createR3FAdapter} from 'three-live/r3f';

const {SandboxedScene} = createR3FAdapter({React, THREE, r3f: {useFrame}});

export function Preview({code}: {code: string}) {
  return (
    <Canvas>
      <SandboxedScene code={code} engineSrc={engineSrc} />
    </Canvas>
  );
}
```

### 4. Run Three.js natively on Android, iOS, and visionOS (no WebView)

#### Android (Google Filament & Jetpack XR SceneCore)

Compile standard Three.js code over zero-copy JNI and drive native **Google
Filament** rendering, **60 Hz physics**, and **Jetpack XR SceneCore** spatial
entities:

```kotlin
import androidx.xr.scenecore.Entity
import androidx.xr.scenecore.MovableComponent
import com.google.threelive.FilamentHelper
import com.google.threelive.SceneCoreComponentApplier
import com.google.threelive.XRLiveNodeTraits
import com.google.threelive.XRLiveRuntimeSession
import com.google.threelive.XRLiveSceneCoreHelper
import com.google.threelive.XRPose

val threeJsCode = """
  const core = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.55, 3),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.85, roughness: 0.15 })
  );
  core.userData.xr = { grab: '2-hand', orbit: { speed: -0.4 } };
  scene.add(core);
""".trimIndent()

// Compile Three.js to a zero-copy GLB ByteBuffer and load directly into Google Filament
val holder = FilamentHelper.loadModelZeroCopy(threeJsCode) { buffer ->
    assetLoader.createAssetFromBinary(buffer)
}

// Step live KHR_interactivity graphs, 60 Hz rigid-body physics, and spatial traits per frame
val runtime = XRLiveRuntimeSession.fromGlb(holder.buffer.byteBuffer)
runtime.step(dtSeconds = 1.0 / 60.0, headPose = XRPose())

// Or map the parsed traits to Android XR SceneCore components; override the hooks you need
XRLiveSceneCoreHelper.applyTraitsFromGlb(
    holder.buffer.byteBuffer,
    entity,
    object : SceneCoreComponentApplier<Entity> {
        override fun onAttachMovable(entity: Entity, node: XRLiveNodeTraits) {
            entity.addComponent(MovableComponent.createSystemMovable(xrSession))
        }
    },
)
```

#### iOS, macOS, and visionOS (Apple RealityKit & `.usdz`)

Compile the exact same Three.js code into **Apple RealityKit** (`ARView` /
`RealityView`) or `.usdz`:

```swift
import ThreeLiveCompiler
import RealityKit

@MainActor
func loadSpatialScene(from threeJsCode: String, into arView: ARView) async throws -> XRLiveRealityKitSession? {
    let glb = try ThreeCompiler.compileToGLB(script: threeJsCode)
    let entity = try await RealityKitHelper.loadEntity(fromGLB: glb)
    XRLiveRealityKit.installTraits(on: entity, in: arView)

    // Bind live KHR_interactivity, 60 Hz physics, and spatial traits to RealityKit SceneEvents.Update
    let session = XRLiveRealityKitSession(glbData: glb, root: entity)
    session?.installInputTargets()
    session?.start()
    return session
}
```

### 5. Drop-in `<three-live>` Web Component & runtime AI editing

For turnkey HTML embedding (powered by official Three.js `r187` with 1-tap
mobile `.usdz` / AR handoff, optional WebXR plugins, and runtime LLM editing),
use `<three-live>`:

```html
<three-live capabilities="scripts ai network:https@https://your-backend.example"
    ai-endpoint="https://your-backend.example/chat" ai-model="gemini-2.5-flash">
  <script type="text/three">
    const mesh = new THREE.Mesh(
      new THREE.TorusKnotGeometry(0.4, 0.14, 64, 16),
      new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.8, roughness: 0.15 })
    );
    mesh.userData.xr = { grab: '1-hand', billboard: 'capsule' };
    scene.add(mesh);
  </script>
</three-live>
<script type="module">
  const el = document.querySelector('three-live');
  // Every edit compiles in the sandbox first, auto-repairs once on failure, and only then hot-swaps.
  const result = await el.editScene('make it brushed copper and add a pedestal');
  if (!result.applied) console.warn(result.error); // live scene unchanged; el.undoEdit() reverts
</script>
```

`ai-endpoint` speaks the standard Chat Completions protocol (`ai-provider="ai-chat"`):
your backend proxy, Ollama / LM Studio (`http://localhost:...`), vLLM,
OpenRouter, or Gemini's compatibility endpoint (or plug in any custom model via
`el.aiProvider`). Keep API keys on your server; never put them in pages.

<details>
<summary><strong>More built-in AI editing capabilities: Tap &amp; Speak, Talk-to-Select, Image-to-Scene, and AI Textures</strong></summary>

**Tap & Speak:** let users tap a mesh and say what to change. The voice model
talks, and your code model writes the edit through an `edit_scene` tool, so edit
quality never depends on the voice model.

```html
<three-live capabilities="scripts ai microphone network"
    ai-endpoint="https://your-backend.example/chat"
    ai-select-on-tap ai-voice-button
    ai-voice-url="wss://your-backend.example/realtime">
  <script type="text/three">/* your scene */</script>
</three-live>
```

*   `ai-select-on-tap`: tapping a mesh updates `selected-meshes` (tap again to
    clear), so "make this red" knows what "this" is.
*   `ai-voice-button`: a mic button. With `ai-voice-url` it toggles a realtime
    voice conversation (`ai-voice-provider="ai-realtime"`, the default, for any
    server speaking the Realtime WebSocket protocol, or `"gemini-live"`).
    Without it, it runs push-to-talk with the browser's speech recognizer
    (`el.startVoiceEdit()`).
*   From code: `await el.connectVoice({provider: 'gemini-live', url})` or
    `await el.startVoiceEdit()`. Progress arrives as `three-live-voice` events
    (`listening`, `editing`, transcripts, results).

**Talk-to-Select:** users can select by voice instead of tapping, so they can
check that the right objects are highlighted before an edit.

*   Say "select the two red chairs on the left", "also select the lamp",
    "deselect the small one", or "clear the selection". References are
    resolved locally with no model call: names (with synonyms and plurals),
    material colors, left / right / front / back from the current camera, top /
    bottom, size, ordinals ("the second mug"), counts ("both"), "all … except
    …", and lists ("the lamp and the sofa").
*   "Select the lamp and make it blue" selects first, then edits right away
    when the reference was unambiguous. When it isn't, it asks ("Which one:
    Chair Left or Chair Right?") and changes nothing.
*   References the local matcher can't resolve ("the cup next to the sofa",
    other languages) go to your code model, which picks from a compact scene
    index or asks a question.
*   Shift / Ctrl / Cmd-tap or a long press adds to the selection.
    `el.selectedMeshes` holds it; `three-live-select` events report it.
*   Push-to-talk shows confirmation chips: each selected mesh with ×, buttons
    for the candidates of a question, and Apply for an edit that is waiting on
    a model-resolved selection. Set `ai-select-chips="off"` to hide them.
    Realtime voice sessions read the selection back instead, using the
    `select_meshes` tool.
*   From code: `await el.selectByVoice('the red chairs', {mode: 'add'})`.

**Image to Scene (`compileFromImage`):** turn a photo, sketch, or blueprint into
a live procedural Three.js scene across Web
(`await el.compileFromImage(image, {prompt, priors, visualTurns: 2})`), Android
(`editor.compileFromImage(bitmap, prompt, priors)`), iOS
(`await editor.compileFromImage(imageData: ...)`), CLI
(`three-live-cli from-image --visual-turns 2`), and MCP (`three_live_from_image`
with `visualTurns`). Images are automatically downscaled and JPEG-normalized,
compiled in the sandbox, verified against spatial quality gates (minimum 2
meshes, finite bounds, non-empty frustum coverage, and zero critical overlap
errors) with one-turn auto-repair, optionally refined closed-loop against
rendered `REFERENCE | RENDER | OVERLAY 50/50` (+ 4-up orthographic/iso) sheets
(`visualTurns`: `0..5`), and hot-swapped into the scene (`el.undoEdit()`
reverts). Optional metric spatial priors (`userHeight`, `floorNormal`, and 3D
detected object bounding boxes from ARCore / ARKit / `world-understanding`, or a
whole RoomPlan scan on iOS via `AISpatialPriors.fromCapturedRoom(room)`, or any
room scan via `AISpatialPriors.fromRoomScan` on Android) anchor real-world scale
and placement.

**AI textures (`userData.xr.material.prompt`):** add a texture prompt next to a
material preset. The preset is the offline fallback, so the scene always renders
the same way without a network:

```html
<three-live capabilities="scripts remote_content ai network" texture-pack="scene.textures.json"
    ai-image-endpoint="https://your-backend.example/v1/images/generations">
  <script type="text/three">
    const wall = new THREE.Mesh(new THREE.BoxGeometry(4, 2.5, 0.2),
        new THREE.MeshStandardMaterial());
    wall.name = 'TempleWall';
    wall.userData.xr = {material: {preset: 'brick',
        prompt: 'weathered Kyoto temple stone with moss', size: 512}};
    scene.add(wall);
  </script>
</three-live>
```

*   The compiler never calls an image model. Textures come from a **texture
    pack** (`texture-pack="…json"`, `el.texturePack = json`, or an inline
    `<script type="application/three-live-texture-pack">`), keyed by the prompt,
    size (256, 512, or 1024), and seed. Normal and roughness maps (up to 512)
    are derived on-device.
*   With an OpenAI-compatible Images endpoint configured (`ai-image-endpoint` /
    `ai-image-model`, or `el.aiImageProvider`), missing textures are generated,
    cached in IndexedDB, and hot-swapped in. Set `ai-textures="manual"` to
    generate only when you call `await el.generateTextures()`.
*   Runtime generation gives each visitor different textures. For consistent
    results, save `await el.exportTexturePack()` and ship it with the scene.
    Exported `.glb` / `.usdz` files already contain the final textures; GLB
    nodes showing an AI texture carry its pack key in
    `extras.xr.material.textureKey`.
*   Android (`ThreeLiveAITextures`), iOS (`AITextures`), the CLI
    (`three-live-cli textures bake`), and MCP (`three_live_bake_textures`) use
    the same packs and give the same pixels. On Android and iOS, auto generation
    works like the Web once a provider is set (`sceneLoaded`, or
    `editor.textures`).

</details>

---

## Install packages and bundles

### Package installation

*   **1. Android (JitPack, GitHub Packages Maven, prebuilt release AAR, or
    source):**

    *   **JitPack (`https://jitpack.io`, no authentication required):** Add
        `maven("https://jitpack.io")` to `settings.gradle.kts`, then add:

        ```kotlin
        dependencies {
          implementation("com.github.google.three-live:compiler:v2.3.0")
          // Host-JS-engine apps (zero bundled Boa): use :runtime + :kernels instead of :compiler
          // Optional adapters: :filament, :arcore, :firebase-ai, :detect-mlkit, :hands-androidxr, :hands-mediapipe
        }
        ```
    *   **GitHub Packages Maven
        (`https://maven.pkg.github.com/google/three-live`):** Configure the
        repository in `settings.gradle.kts` and add
        `implementation("com.google.threelive:compiler:2.3.0")` (plus optional
        `:filament`, `:arcore`, `:firebase-ai`, `:detect-mlkit`, `:hands-androidxr`,
        `:hands-mediapipe`).
    *   **Prebuilt AAR:** Download `three-live-compiler-release.aar` (includes
        `arm64-v8a`, `armeabi-v7a`, and `x86_64` JNI `.so` libraries) and
        optional adapter AARs (`three-live-filament-release.aar`, etc.) from
        **[GitHub Releases](https://github.com/google/three-live/releases)**
        into `app/libs/` and add
        `implementation(files("libs/three-live-compiler-release.aar"))`.
    *   **Maven Local (`com.google.threelive:compiler:2.3.0`):** Run
        `./gradlew :mobile:android:publishReleasePublicationToMavenLocal` and
        add `implementation("com.google.threelive:compiler:2.3.0")`.
    *   **From source:** Run `make android` (or
        `bash scripts/build_android_aar.sh`).
*   **2. iOS, macOS, and visionOS (Swift Package Manager):**

    ```swift
    .package(url: "https://github.com/google/three-live.git", from: "2.3.0")
    ```

    Swift Package Manager automatically resolves the prebuilt, checksum-pinned
    `ThreeLiveCompiler.xcframework.zip` archive from GitHub Releases—no local
    Rust or Node.js toolchain is required.
*   **3. Rust CLI (`three-live-cli`) and library crate (`Crates.io`, prebuilt
    binaries, or source):**

    *   **Crates.io (library & CLI):**

        ```bash
        cargo add three-live-compiler
        # Or install the standalone CLI binary from Crates.io:
        cargo install three-live-compiler --bin three-live-cli
        ```
    *   **Prebuilt binaries:** Download standalone binaries for macOS (`arm64`
        and `x86_64`), Linux (`x86_64` and `aarch64`), and Windows
        (`x86_64.exe`) from
        **[GitHub Releases](https://github.com/google/three-live/releases)**.
    *   **From source:** Run `make rust` (`npm run build && cargo build
        --manifest-path compiler/Cargo.toml --release --bin three-live-cli`).
*   **4. Web (npm, CDN, prebuilt release, or source):**

    *   **npm:**

        ```bash
        npm install three-live
        ```
    *   **Hosted ES module (`jsDelivr` or GitHub Pages CDN):** Load
        `https://cdn.jsdelivr.net/npm/three-live/dist/three-live.min.js` or
        `https://google.github.io/three-live/dist/three-live.min.js`.
    *   **Prebuilt bundle archive:** Download `three-live-web-dist.zip` from
        **[GitHub Releases](https://github.com/google/three-live/releases)**.
    *   **From source:** Run `git clone https://github.com/google/three-live.git
        && cd three-live && npm install && npm run build`.

---

## Why Three-Live

### Native mobile and headset AR/XR from Three.js

In practice, browser WebXR (`navigator.xr`) only covers part of the device
landscape:

*   **Android System `WebView`, iOS Safari, and iOS `WKWebView` don't support
    WebXR.** A WebXR-only app can't run inside an embedded `WebView` or
    `WKWebView` in a native Android or iOS app, and can't enter AR in Safari on
    iPhone or iPad.
*   **Static OS handoffs (`Scene Viewer` and `AR Quick Look`) strip
    interactivity.** Exporting a static `.glb` or `.usdz` file to the OS
    previewer works for viewing a model, but drops Three.js `animate()` loops,
    60 Hz physics, custom state, and interactive plugins.
*   **Browser WebXR doesn't use native spatial compositors.** On Android,
    browser WebXR renders WebGL2 in the browser process rather than using Google
    Filament or Jetpack XR SceneCore's `HomeSpace` shared space. On visionOS,
    browser WebXR runs in an isolated fullscreen VR session without camera
    passthrough or SwiftUI Shared Space integration.

Three-Live solves this by compiling the same Three.js code on-device and running
it natively on each platform's own engine:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Target environment | What happens with browser WebXR or static AR handoff | What you can do with Three-Live |
| :--- | :--- | :--- |
| **Android phones and tablets (native Compose or View app)** | `android.webkit.WebView` has no WebXR; `Scene Viewer` only shows static `.glb` files | Compile Three.js over JNI and render natively in **Google Filament and ARCore** (`XRLiveRuntimeSession`) inside your app UI. |
| **Android XR and Apple Vision Pro headsets** | Browser WebXR is isolated in a fullscreen WebGL session | Attach native **Jetpack XR SceneCore** (`GltfEntity`, `MovableComponent`, `Anchor`) or **RealityKit** entities that live in the system shared space alongside native panels. |
| **iPhone and iPad (native SwiftUI app)** | `WKWebView` has no WebXR; `AR Quick Look` only shows static `.usdz` files | Run live Three.js scenes, `animate()` loops, `KHR_interactivity`, and spatial plugins natively in **ARKit and RealityKit** (`ARView` and `RealityView`). |
| **Mobile and headset web browsers** | Standard WebXR works on Android Chrome and headsets; iOS Safari has no WebXR | Run 6DoF WebXR where supported, with automatic Stereo SBS, gyroscope, and in-memory `.usdz` and `.glb` AR handoff on iOS Safari. |
<!-- mdformat on -->

### Compare core 3D and spatial XR runtime tiers

The following table compares the two runtime tiers across Android, iOS, and Web
(both attach to `<three-live>` on the web):

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Capability | Core 3D, CAD & Animation (`three-live`) | Spatial Computing & Simulation (`three-live/xr-engine` + plugins) |
| :---------------------- | :---------------------- | :----------------------- |
| **Primary use case** | 3D product viewers, parametric CAD/CSG, skeletal animation, and 1-tap AR handoff | Interactive 6DoF XR, native mobile AR/XR, spatial UI cards, depth physics, hand tracking, and 60 Hz simulations |
| **Three.js JIT compiler** | Yes (sandboxed Rust `Boa` VM—or host JS engine + native kernels—on Android/iOS/CLI; Web Worker on Web) | Yes (inherits `three-author` JIT compiler plus `userData.xr` spatial traits) |
| **Android & iOS runtime** | Google Filament (`FilamentHelper`), Apple RealityKit (`RealityKitHelper`), and `.glb`/`.usdz` export | Native Android (`Filament` + Jetpack XR `SceneCore` + `XRLiveRuntimeSession`) and native iOS/visionOS (`RealityKit` + `XRLiveRealityKitSession`) |
| **Spatial interaction** | Orbit controls, mesh picking, 3D surface hotspots, `KHR_interactivity` | Declarative `userData.xr` traits (`grab`, `scale`, `billboard`, `anchor`, `handles`, `snapTo`, `gaze`, `explode`, `navigable`, `sync`, `audioEmitter`), 15 spatial plugins, 6 `three-live/sim` simulation plugins, 25-joint hands, and `KHR_interactivity` |
| **Web packages** | `three-live`, `three-live/sandbox`, `three-live/r3f`, `three-live/kits/*`, opt-in add-ons, and `three-live/full` ([entry points](#modular-packages-and-entry-points-web)) | `three-live/xr-engine`, `three-live/xr-sensors`, `three-live/spatial`, `three-live/sim`, and `three-live/splat-webgpu` ([entry points](#modular-packages-and-entry-points-web)) |
<!-- mdformat on -->

### Working with `<model-viewer>` and `XR Blocks`

Three-Live is designed to complement sibling Google Three.js / WebXR libraries
rather than lock you into a single viewer:

*   **[`<model-viewer>`](https://github.com/google/model-viewer):** If you
    already use `<model-viewer>` for static `.glb` display on the web, you can
    keep using it—and feed it verified `.glb`/`.usdz` assets from
    `three-live-cli` (CLI/MCP + Domain Kits) or live sandboxed output via
    `ThreeLiveSandbox` (`transfer: 'glb'` → `Blob` URL, see
    [`docs/sandbox.md`](docs/sandbox.md)). When you want to upgrade existing
    `<model-viewer>` HTML markup to live Three.js scripts, CAD tools
    (`section-plane`, `explode`, `spatial-measure`), lighting (`time-of-day`,
    `bloom`, `outline`), AI editing, or native Android/iOS parity,
    `<three-live>` supports the core `<model-viewer>` attributes (`src`,
    `poster`, `camera-controls`, `camera-orbit`, `camera-target`,
    `min-camera-orbit`, `max-camera-orbit`, `field-of-view`, `auto-rotate`,
    `auto-rotate-delay`, `rotation-per-second`, `ar`, `ar-modes`, `ar-scale`,
    `ar-placement`, `exposure`, `shadow-intensity`, `shadow-softness`,
    `shadow-maps`, `tone-mapping`, `environment-image`, `skybox-image`,
    `autoplay`, `animation-name`, `variant-name`, and `slot="hotspot-*"`) and
    provides `ThreeLiveElement.defineModelViewer()` (or `defineModelViewer()`)
    as a drop-in migration path when `@google/model-viewer` is not loaded.
*   **[`XR Blocks`](https://github.com/google/xrblocks):** XR Blocks is a
    Three.js-based SDK for rapid WebXR and multimodal AI prototyping (unified
    hand/gaze/controller input, world-understanding depth/segmentation,
    flexbox spatial UI, and Gemini Live demos). Because XR Blocks runs on
    Three.js, you can drop **`three-live/kits/*`** (watertight parametric
    domain parts) and **`three-live/sandbox`**
    (`sandbox.compileToThree(llmCode, THREE)`) straight into an `xb.Script`
    scene to safely render live LLM-generated geometry. When a prototype needs
    to ship as a **native Android (Filament / Jetpack XR) or iOS / visionOS
    (RealityKit / `.usdz`) app without a WebView**—or needs strict production
    sandboxing and headless MCP verification—Three-Live provides that native
    compilation and safety layer.

### Modular plugins across Android, iOS, and Web

Every capability works on both prebuilt `.glb`, `.usdz`, and `.spz` assets and
live Three.js scenes (see
[Modular packages and entry points](#modular-packages-and-entry-points-web) for
every npm subpath and script bundle):

*   **Core web runtimes & standalone sandbox:** Use `<three-live>` (`three-live`)
    as an HTML custom element (optionally paired with `three-live/xr-engine`),
    load the static viewer (`three-live/viewer`), or embed the
    renderer-independent sandbox (`three-live/sandbox`, `three-live/r3f`) inside
    your own Three.js or React Three Fiber app.
*   **Core 3D, CAD, procedural, animation, and domain kit plugins (`three-live`, 7 domain kits):** Optional feature modules
    (`three-live/studio`, `three-live/cad`, `three-live/procedural`,
    `three-live/animation`, `three-live/ai`, and `three-live/tsl`, or combined
    in `three-live/full`) add `KHR_interactivity` behavior graphs, automatic
    multi-tier Level-of-Detail (`lod` / `THREE.LOD` / `MSFT_lod`), 3D hotspots,
    solid section caps, 2D `Shape`/`ExtrudeGeometry`, 3D `SweepGeometry`,
    `HelixGeometry`, multi-profile `LoftGeometry`, declarative
    `PatternInstancer` arrays, 3D `CSG` Booleans, 3D vector `TextGeometry`,
    two-bone / FABRIK inverse kinematics (`ik`), loop-free `THREE.TSL`
    procedural node materials (`tslPlugin` / `extras.tsl`), and LLM scene
    editing (while `ThreeJsView` handles PBR Next, IBL, shadow maps, variants,
    skinning, morphs, and glTF decoders natively). Seven optional a la carte
    **domain kits** (`three-live/kits/{mechanical,architecture,industrial,science,interior,landscape,furniture}`,
    or all combined via `three-live/kits`, also usable directly in vanilla
    Three.js) add watertight parametric parts across
    `THREE.Mechanical`, `THREE.Architecture`, `THREE.Industrial`,
    `THREE.Science`, `THREE.Interior`, `THREE.Landscape`, and `THREE.Furniture` (see
    [`docs/kits-gallery.md`](docs/kits-gallery.md)).
*   **Spatial XR engine & sensors (`three-live/xr-engine`,
    `three-live/xr-sensors`):** Adds 6DoF WebXR, spatial traits, `<div
    slot="spatial">` cards, hardware XR depth occlusion (`XRDepthManager`),
    analytical heightfield physics (`XRHeightfieldPhysics`), 25-joint hand
    gesture classification (`XRHandGestureClassifier`), the desktop 6DoF
    keyboard/mouse simulator (`XRDesktopSimulator`), HRTF spatial audio earcons,
    and WebMCP agent tools.
*   **Spatial computing plugins (`three-live/spatial`, 15 plugins):** Each
    advanced spatial capability in `three-live-spatial.min.js` is a modular
    plugin with a matching native implementation in the Android and iOS SDKs.
*   **Simulation and scenario plugins (`three-live/sim`, 6 plugins):** Six
    plugins for games, training drills, and safety walkthroughs add a
    controllable character, autonomous steering agents, deterministic 60 Hz
    rigid-body physics and mechanical joints (`rigid-body` / `joint`: `hinge`,
    `slider`, `spring`, `ball`), integrity and trigger zones, checklist
    objectives with scoring and timers, and procedural audio cues across
    Android, iOS, and Web.
*   **Opt-in WebGPU Gaussian Splatting accelerator
    (`three-live/splat-webgpu`):**
    Offloads `.splat` / `.spz` depth sorting (deterministic 2-pass 8-bit tiled
    radix sort) and Degree 1–3 fp16 Spherical Harmonics to WGSL `@compute`
    shaders, rendering oriented anisotropic eigenvector quads via `drawIndirect`
    (`splat-renderer="auto | webgpu | hybrid | webgl2"`) and automatically
    switching to a double-buffered `mapAsync` WebGL2 coprocessor during WebXR
    stereo sessions or mixed glTF + splat Z-occluded scenes.

#### Core 3D, CAD, TSL, and animation plugins (`three-live`)

The following table lists the modular 3D, CAD, TSL, AI, WebGPU, and animation
plugins:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Plugin | Attribute or Three.js API | What it adds |
| :--- | :--- | :--- |
| **`interactivity`** | `userData.interactivity`, `KHR_interactivity` | Compiles and executes glTF `KHR_interactivity` behavior graphs (`onSelect`, `onHoverIn`, `onStart`, `toggleTransform`, `interpolate`, `cycleMaterialColor`, and `sendEvent`) with step and tween budgets. |
| **`materials`** | `MeshPhysicalMaterial`, `variant-name` | Native `ThreeJsView` support for PBR Next material properties (`clearcoat`, `transmission`, `ior`, `thickness`, `attenuationColor`, `sheen`, `iridescence`, and `anisotropy`). |
| **`variants`** | `variant-name`, `userData.variants` | `KHR_materials_variants` multi-colorway configurators (native in `ThreeJsView`) and USDZ `VariantSet` export. |
| **`decoders`** | `EXT_meshopt_compression`, Draco, KTX2 | Pluggable glTF decoders (`setMeshoptDecoder`, `setDRACOLoader`, `setKTX2Loader`) on `ThreeJsView`. |
| **`envmap`** | `environment-image`, `skybox-image`, `exposure` | Studio environment lighting, equirectangular HDRI skyboxes, and adaptive exposure (`exposure="auto"`). |
| **`shadows`** | `shadow-intensity`, `shadow-softness` | Soft ground-plane contact shadows and dynamic shadow-map updates matching scene bounds. |
| **`shadow-maps`** | `shadow-maps`, `light.castShadow`, `mesh.castShadow`, `mesh.receiveShadow` | Real-time multi-light depth shadow maps across Three.js WebGL2/WebGPU, Android Filament, iOS/visionOS RealityKit, and `.usdz` (`UsdLuxShadowAPI`). |
| **`lighting`** | `ambient-occlusion="bake"`, `THREE.AOBaker` | A la carte studio lighting plugin (`three-live/lighting`): cross-platform adaptive-subdivision static vertex AO baking into standard glTF `COLOR_0` (`THREE.AOBaker.bake(scene)` / `ambient-occlusion="bake"`) accelerated by a flat-array SAH BVH in TS and native Rust (`__three_live_native_ao_bake__`) on Android, iOS, and CLI. |
| **`hotspots`** | `slot="hotspot-*"`, `data-position`, `data-normal` | 3D surface-anchored annotations with normal-facing visibility culling and SVG leader lines. |
| **`webxr`** | `ar`, `ar-modes`, `ar-scale`, `ar-placement` | Zero-server runtime `.glb` and `.usdz` packaging for 1-tap mobile AR handoff across Android Scene Viewer, iOS Quick Look, and WebXR. |
| **`postprocessing`** | `bloom`, `outline`, `tone-mapping`, `xr.bloom`, `xr.outline` | Dual-Kawase mipmap bloom, selection/hover silhouette outlines, and `neutral`, `aces`, `agx`, `reinhard`, and `none` tone mapping. |
| **`lod`** | `THREE.LOD`, `xr.lod`, `MSFT_lod` | Distance-based multi-tier Level-of-Detail switching with hysteresis, far-distance culling, automatic vertex-clustering mesh decimation (`decimateGeometry`), and `MSFT_lod` / `KHR_node_visibility` export. |
| **`cad`** | `THREE.Shape`, `THREE.ExtrudeGeometry`, `THREE.SweepGeometry`, `THREE.HelixGeometry`, `THREE.LoftGeometry`, `THREE.PatternInstancer`, `THREE.CSG`, `THREE.TextGeometry` | 2D `Path`/`Shape` with ear-clipping hole triangulation, `ExtrudeGeometry` with beveling and `extrudePath`, twist-free Bishop-frame `SweepGeometry`, cylindrical/conical `HelixGeometry` (`HelixCurve3`), multi-profile `LoftGeometry` (axial & spline spine with hollow-vessel `wallThickness`), `PatternInstancer` linear/grid/circular/along-curve `InstancedMesh` arrays (`toGeometry` bakes them for `CSG`), 3D BSP `CSG` Booleans (`union`, `subtract`, `intersect`), and stroke-font `TextGeometry`. |
| **`kit-mechanical`** | `THREE.Mechanical.*`, `SpurGearGeometry`, `BevelGearGeometry`, `BoltGeometry`, `PillowBlockGeometry`, `metricFastener`, `motion` | A la carte domain kit (`three-live-kit-mechanical.min.js` / `three-live-kits.min.js`): 15 watertight 2-manifold parametric mechanical CAD parts (`SpurGearGeometry`, `BevelGearGeometry`, `InternalRingGearGeometry`, `RackGeometry`, `PulleyGeometry` (`v-belt`/`flat`/`timing`), ISO metric `BoltGeometry`, `NutGeometry`, `WasherGeometry`, `ShaftGeometry`, `ShaftCouplerGeometry`, `BearingGeometry`, `PillowBlockGeometry`, `HelicalSpringGeometry`, `FlangePlateGeometry`, `ProfileExtrusionGeometry`, `metricFastener('M8x25')`, `gearMeshDistance(g1, g2)`), plus author-time kinematic helpers `motion.{gearTrain, crankSlider, rackPinion, hinge, slider, compose}`. |
| **`kit-architecture`** | `THREE.Architecture.*`, `WallGeometry`, `SlabGeometry`, `StaircaseGeometry`, `DoorGeometry`, `WindowGeometry`, `codeStairSpec` | A la carte domain kit (`three-live-kit-architecture.min.js` / `three-live-kits.min.js`): 10 watertight 2-manifold building & AEC elements (`WallGeometry` with rectangular/semicircular/segmental/Gothic `openings`, `WallNetworkGeometry` with auto L/T/X miters, `SlabGeometry` with stairwell/skylight openings, `StaircaseGeometry` in `straight`, `l-shape`, `u-shape`, `multi-flight`, `winder-l`, `winder-u`, and `spiral` modes with optional top landings, railings & author-time `frames`, `RoofGeometry` in 6 roof styles, 10-style `DoorGeometry` across 5 operations, 10-style `WindowGeometry`, `RailingGeometry`, `ColumnGeometry`, `ArchwayGeometry`, `codeStairSpec`). |
| **`kit-industrial`** | `THREE.Industrial.*`, `PipeRunGeometry`, `ValveGeometry`, `createValveGroup`, `flowArrowsAlongRun`, `CentrifugalPumpGeometry`, `PalletRackGeometry`, `nominalPipeSpec` | A la carte domain kit (`three-live-kit-industrial.min.js` / `three-live-kits.min.js`): 10 watertight 2-manifold process plant, factory & warehouse assets (`PipeRunGeometry` with 3D Bishop-frame routing & weld-neck flanges, `PipeFittingGeometry`, `ValveGeometry`, interactive `createValveGroup`, `flowArrowsAlongRun`, `CentrifugalPumpGeometry`, `PalletRackGeometry`, `ConveyorGeometry`, `IndustrialLadderGeometry` with OSHA safety cage, `CatwalkPlatformGeometry`, `SafetyBarrierGeometry`, `StorageTankGeometry`, `nominalPipeSpec('DN100')`). |
| **`kit-science`** | `THREE.Science.*`, `MoleculeGeometry`, `createMoleculeGroup`, `RibbonGeometry`, `CrystalLatticeGeometry`, `IsoSurfaceGeometry`, `StreamlineGeometry`, `DashedLineGeometry`, `AngleArcGeometry`, `sampleColormap`, `elementSpec`, `ribbonColorMap` | A la carte domain kit (`three-live-kit-science.min.js` / `three-live-kits.min.js`): 14 watertight 2-manifold chemistry, structural biology, physics, optics & math primitives (`MoleculeGeometry` with presets, covalent auto-bonding, `bondsInferred` flag & CPK vertex colors, instanced `createMoleculeGroup` with stable per-atom `instanceIds` & multi-representation sub-groups, `RibbonGeometry` continuous polypeptide/biopolymer cartoon lofts across `'coil'`, `'helix'`, and arrow-tipped `'sheet'` spans + `ribbonColorMap`, `CrystalLatticeGeometry` for `sc`/`bcc`/`fcc`/`hcp`/`diamond`/`graphene`/`nacl`/`perovskite` + custom Bravais `vectors`/`basis`/`vacancies`/`millerPlanes`, `AtomicOrbitalGeometry`, `OpticalElementGeometry`, `SurfacePlotGeometry`, `ParametricSurfaceGeometry`, `VectorFieldGeometry` with callback or bounded 3D vector grids, `IsoSurfaceGeometry` Marching Tetrahedra for callbacks or bounded 3D scalar grids with `MAX_SCI_ISOSURFACE_RES` capping & non-finite `TL211` validation, `StreamlineGeometry` RK4 field curves, `Axes3DGeometry`, `DoubleHelixGeometry`, `DashedLineGeometry`, `AngleArcGeometry`, scientific colormaps `sampleColormap`/`colormapTexture`/`applyVertexColormap`, 44-element `elementSpec`). |
| **`kit-interior`** | `THREE.Interior.*`, `CabinetGeometry`, `CabinetRunGeometry`, `CountertopGeometry`, `VanityGeometry`, `ShowerEnclosureGeometry`, `TubGeometry`, `ToiletGeometry`, `SinkGeometry`, `FaucetGeometry`, `BathAccessoryGeometry`, `ApplianceGeometry`, `LightFixtureGeometry`, `FireplaceGeometry`, `ClosetSystemGeometry`, `FinishZoneGeometry`, `materials()`, `FINISH_PRESETS`, `standardClearances` | A la carte domain kit (`three-live-kit-interior.min.js` / `three-live-kits.min.js`): 15 watertight 2-manifold modern & traditional interior, kitchen, bath & millwork constructors (12 cabinet types × 11 door profiles × 10 hardware types, L/U runs & waterfall countertops, 11 kitchen/bath sink styles, 14 faucet styles, wall-hung/tankless/one-piece toilets, floating/console vanities with backlit mirrors, Crittall & curbless showers, 9 bathtub styles, bath accessories, 10 kitchen/laundry appliances, 8 architectural light fixtures, linear/3-sided fireplaces, walk-in closets, and 3D acoustic slat walls), 6 interactive `KHR_interactivity` rig factories, named-slot `materials()` helper with 45 built-in PBR finish presets, and NKBA/ADA/EU `standardClearances`. |
| **`kit-landscape`** | `THREE.Landscape.*`, `TreeGeometry`, `createTree`, `PlantGeometry`, `createPlantPatch`, `TerrainGeometry`, `RetainingWallGeometry`, `PathGeometry`, `FenceGeometry`, `materials()` | A la carte domain kit (`three-live-kit-landscape.min.js` / `three-live-kits.min.js`): 6 deterministic, Boa-safe site & vegetation constructors + 2 instanced helpers + named-slot `materials()`: seeded gnarled spline trees across 6 habits (`spreading`, `oval`, `columnar`, `conifer`, `multi-stem`, `palm`) with root flare, `crown: {clearHeight?, prune?, clearZones?, leafSize?}`, instanced foliage sprigs/fronds, and `userData.asset = {id: 'tree/<habit>'}` swap hooks; instanced `shrub`/`grass`/`fern`/`groundcover` patches over a radius or polygon; walkable graded `TerrainGeometry` (`heights`, `gradePoints`, `elevationFn`); curved `RetainingWallGeometry` with coping; walkable sloped `PathGeometry` with curbs; and `board`/`shiplap` (`orientation: 'horizontal' | 'vertical'`)/`picket` `FenceGeometry` (`stepped`/`raked`, `postSide`, `doubleSided` good-neighbor mode on `'shiplap'`/`'board'` — `'board'` aligns boards across both faces; use `'shiplap'` for 100% opaque privacy, `postEmbedDepth`, `skirtHeight`). |
| **`kit-furniture`** | `THREE.Furniture.*`, `SofaGeometry`, `LoungeChairGeometry`, `BedGeometry`, `NightstandGeometry`, `TableGeometry`, `ChairGeometry`, `DeskGeometry`, `StoolGeometry`, `CredenzaGeometry`, `RugGeometry`, `LampGeometry`, `PlanterGeometry`, `createDiningSet`, `createPlanter`, `createLampGroup`, `createCredenzaGroup`, `createNightstandGroup`, `materials()` | A la carte domain kit (`three-live-kit-furniture.min.js` / `three-live-kits.min.js`): 12 grounded (`y = 0`) residential & commercial furniture constructors with orthogonal style/arm/leg/base/cushion options, shared `kit-interior` material slots & textile/leather `FINISH_PRESETS`, `userData.frames`, `userData.clearance` boxes, and `userData.asset` vendor-GLB swap hooks, plus 5 composed/instanced/interactive helpers (`createDiningSet` instanced chairs, `createPlanter` delegating foliage to `THREE.Landscape` or an asset slot, switchable `createLampGroup`, and `KHR_interactivity` `createCredenzaGroup` / `createNightstandGroup`). |
| **`procedural`** | `THREE.Box3`, `THREE.Sphere`, `THREE.CanvasTexture`, `THREE.ProceduralTexture`, `THREE.SimplexNoise`, `THREE.ImprovedNoise`, `THREE.Sprite`, `THREE.SplineCurve`, `THREE.GridHelper` | Extended 3D bounding-volume helpers (`Box3`, `Sphere`, `setFromObject`, `expandByObject`, `InstancedMesh` bounds), `CanvasTexture` with a zero-DOM headless 2D `<canvas>` rasterizer (`document.createElement('canvas').getContext('2d')`), deterministic `ImprovedNoise` and `SimplexNoise` heightmap/field generators, camera-facing `Sprite` / `SpriteMaterial` billboards, 2D curves (`LineCurve`, `QuadraticBezierCurve`, `CubicBezierCurve`, `SplineCurve`, `EllipseCurve`, `ArcCurve`, `CurvePath`), and exportable scene helpers (`GridHelper`, `AxesHelper`, `ArrowHelper`, `BoxHelper`, `Box3Helper`). |
| **`skinning`** | `animation-name`, `autoplay` | 64-joint GPU vertex skinning and skeletal hierarchy evaluation. |
| **`morph`** | `morphTargetInfluences` | GPU morph-target vertex displacement and weight blending. |
| **`keyframes`** | `animationCrossfadeDuration` | Linear, step, and cubic-spline (`CUBICSPLINE`) TRS keyframe interpolation with smooth clip cross-fading. |
| **`ik`** | `THREE.IKSolver`, `xr.ik` | Analytic two-bone (arm/leg with pole vector) and multi-joint FABRIK inverse kinematics chains. |
| **`tsl`** | `THREE.TSL`, `THREE.MeshStandardNodeMaterial`, `el.setMaterialUniform()`, `extras.tsl` | Loop-free procedural node materials (`<= 128` SSA nodes, `<= 16` 60 Hz uniforms, 45 math/noise/Fresnel/triplanar/Voronoi/bump ops, `TL501`–`TL504` validator) compiled natively to WebGL2 GLSL ES 300, WebGPU WGSL `GPURenderBundle`s, Apple RealityKit USDZ `UsdShade` / MaterialX `NodeGraph`s, Android Filament (`filamat-android` + CPU fallback), and the Rust headless PBR rasterizer. |
| **`ai`** | `el.editScene()`, `el.compileFromImage()`, `el.connectVoice()`, `xr.material.prompt` | Bring-your-own-LLM sandboxed scene editing, image-to-scene reconstruction with spatial priors, Tap & Speak / Talk-to-Select, and content-addressed AI PBR texture packs. |
<!-- mdformat on -->

#### Spatial perception, splat, audio, and multimodal AI plugins (`three-live/spatial`)

The following table lists the eight perception, rendering, audio, and AI plugins
across Android Filament, iOS RealityKit, and WebXR:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Plugin | Attribute or `userData.xr` trait | What it adds across Android Filament, iOS RealityKit, and WebXR |
| :--- | :--- | :--- |
| **`head-follow`** | `xr.follow`, `xr.orbit` | Lazy HUD head or hand follow with an angular deadzone and critically damped spring, plus 3D satellite orbits. |
| **`manipulation-handles`** | `xr.handles` | Four top-corner uniform scale handles and a bottom pedestal yaw-rotation bar that emit `xr-handles-change` events. |
| **`world-understanding`** | `world-understanding="planes reticle"` | Real-world plane and mesh tracking, surface-normal gaze reticle, `XRTapeMeasure`, and 2D-to-3D bounding-box unprojection (`detectObjects`). |
| **`gemini-live`** | `connectGeminiLive()`, `xr.holdToAsk` | Real-time bidirectional WebSocket vision and 16/24 kHz PCM voice streaming, barge-in cancellation, live transcription, and press-and-hold mesh queries. |
| **`spatial-paint`** | `spatial-paint="#38bdf8"` | Pinch-to-paint 3D Catmull-Rom spline strokes extruded as twist-free parallel-transport tubes with `undo()` and `clear()`. |
| **`depth-particles`** | `xr.particles` | GPU-friendly `rain`, `snow`, `sparks`, and `confetti` emitters (up to 2,000 particles per emitter) that collide with floors and real-world depth maps. |
| **`splat-loader`** | `xr.splatUrl`, `allow-remote-splats` | Streams `.splat` and `.spz` (v2 and v3) 3D Gaussian Splats (up to 1,000,000 splats) with per-frame 16-bit counting sort. |
| **`spatial-audio`** | `xr.audioEmitter`, `xr.audio`, `KHR_audio_emitter` | 3D positional and directional spatial audio emitters with 8 zero-asset ambient loop presets (`hum`, `reactor`, `wind`, `beacon`, `geiger`, `chimeLoop`, `machinery`, `water`), `inverse`/`linear`/`exponential` distance falloff, directional cones, and `KHR_audio_emitter` / USDZ `SpatialAudio` export. |
<!-- mdformat on -->

#### CAD review, spatial layout, locomotion, and co-presence plugins (`three-live/spatial`)

The following table lists the seven CAD, layout, locomotion, and multi-user
plugins across Android Filament, iOS RealityKit, and WebXR:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Plugin | Attribute or `userData.xr` trait | What it adds across Android Filament, iOS RealityKit, and WebXR |
| :--- | :--- | :--- |
| **`spatial-measure`** | `spatial-measure="bounds\|tape\|all"`, `xr.dimensions` | Live `W × H × D` bounding-box dimension callout bars with 3D vector-glyph labels (`m`, `cm`, `mm`, `in`, and `ft-in`) and point-to-point AR tape measure. |
| **`magnetic-snap`** | `magnetic-snap`, `xr.snapTo`, `xr.snapSocket` | Magnetic socket snapping with `1.25×` breakaway hysteresis and pulsing preview rings, plus Cartesian grid, yaw angle, and surface snapping. |
| **`gaze-dwell`** | `gaze-dwell`, `xr.gaze` | Hands-free eye and head gaze raycasting with EMA smoothing, `1.5°` micro-saccade grace cone, and radial dwell progress ring (`select` or `ask`). |
| **`exploded-view`** | `explode="0..1"`, `section-plane`, `xr.explode` | Multi-part CAD assembly explosion with staggered layers, dashed leader lines, two-hand spread gesture, and GPU cross-section slicer. |
| **`persistent-anchors`** | `persistent-anchors`, `persist-url-hash`, `xr.anchor.persist` | Three-tier pose persistence across reloads and sessions via shareable `#xr-state=<base64url>` URLs, `localStorage`, and native anchors. |
| **`spatial-locomotion`** | `locomotion="teleport snap-turn"`, `xr.navigable` | Ballistic parabolic teleport arc with walkable and blocked surface validation, thumbstick snap-turn or smooth glide, and a `120ms` FOV comfort vignette. |
| **`shared-room`** | `shared-room="<id>\|wss://..."`, `xr.sync` | Multi-user co-presence (`20 Hz` quantized avatars and laser rays, optimistic grab locks with deterministic tie-breaking, and synced explode and paint). |
<!-- mdformat on -->

#### Interactive simulation, agent, and scenario plugins (`three-live/sim`)

The following table lists the six simulation plugins across Android Filament,
iOS RealityKit, and Web:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Plugin | Attribute or `userData.xr` trait | What it adds across Android Filament, iOS RealityKit, and Web |
| :--- | :--- | :--- |
| **`character-controller`** | `character-controller`, `xr.character` | Capsule kinematics with floor and slope stepping, jump with coyote time, keyboard, gamepad, and touch-joystick input, and `third-person`, `first-person`, `top-down`, or `fixed-camera` rig follow. |
| **`steering-agents`** | `steering-agents`, `xr.agent` | Autonomous kinematic agents (`patrol`, `chase`, `flee`, `follow`, and `wander`) with vision-cone target acquisition, obstacle avoidance, and `agentstatechange` and `agentreach` events. |
| **`rigid-body`** | `xr.physics`, `xr.rigidBody`, `xr.joint` | Deterministic 60 Hz Sequential Impulse rigid-body solver (`dynamic`, `static`, `kinematic`; `box`, `sphere`, `cylinder`, `auto`; `mass`, `restitution`, `friction`, damping, sleeping, and `xrcollision` / `xrsleep` events), mechanical joint constraints (`hinge`, `slider`, `spring`, `ball` with limits, motors, and damped springs), and USDZ `PhysicsRigidBodyAPI` / `PhysicsMassAPI` / `Physics*Joint` export. |
| **`hit-zones`** | `hit-zones`, `xr.integrity`, `xr.zone`, `xr.spawner` | Part and target `integrity` with world-space bars, hit flashes, `projectile`, `hitscan`, and `contact` interactions, burst fragments, colored trigger `zone` volumes, and timed template `spawner` pooling. |
| **`objectives`** | `objectives`, `scenario-timer`, `target-score`, `attempts`, `xr.objective` | Ordered or unordered checklist objectives (`reach`, `clear`, `collect`, `activate`, and `hold`), score, attempt counter, countdown timer, HUD overlay (`sim-hud`), and `scenario-reset-key` resets. |
| **`synth-audio`** | `synth-audio`, `synth-volume`, `xr.audioCues` | Zero-asset procedural audio synthesis (`beep`, `chime`, `buzz`, `thud`, `sweep`, `click`, `alarm`, and `whoosh`) bound to simulation events via Android `AudioTrack`, iOS `AVAudioEngine`, and Web Audio. |
<!-- mdformat on -->

### Modular packages and entry points (Web)

Import individual modules from npm (`three-live`) or load the
corresponding standalone `<script>` bundle from `dist/` or a CDN:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Family | npm Import | Standalone Script | Included capabilities |
| :--------------- | :-------------------------------- | :-------------------------------- | :-------------------------- |
| **`three-live`** | **`three-live/viewer`** | `three-live-viewer.min.js` | Drop-in `<model-viewer>`-compatible `.glb` / `.usdz` viewer backed by upstream Three.js (`ThreeJsView`), core 3D hotspots, `.hdr` (RGBE) environments/skyboxes, baked contact shadows, TRS animations, orbit controls, and native mobile AR handoff (iOS Quick Look via runtime static `glbToUSDZ` + Android Scene Viewer, without WebXR or `three-author`; add `three-live/animation` for animated / skinned USDZ and `KHR_animation_pointer`, `three-live/lighting` for `MOZ_lightmap`, nearest-N local shadows, and the `max-active-local-lights` pool, `three-live/interactivity` for hover, `three-live/procedural` for deferred procedural textures, `three-live/section` for `section-plane` / `cutaway`, `three-live/extra-model` for `<extra-model>`; model/env LRU caches, the adaptive-quality ladder, and raw-image PNG materialization are registered by `three-live`, `three-live/full`, `three-live/webgpu`, and `three-view`). |
|  | **`three-live/webgpu`** | `three-live-webgpu.min.js` | Opt-in `<three-live renderer="webgpu">` viewer backed by upstream Three.js `WebGPURenderer` + `three/tsl` (with automatic `WebGLBackend` fallback), built-in `KHR_interactivity` VM, native TSL `NodeMaterial` contact shadows, off-axis planar reflection mirrors (Kooima + depth-2 + MSAA/HalfFloat), silhouette outlines, transparent-safe Dual-Kawase bloom, native `extras.tsl` `MeshStandardNodeMaterial` hydration, core hotspots, `.hdr` environments, and `glbToUSDZ` AR handoff. Works standalone or as an add-on alongside `three-live.min.js`. |
|  | **`three-live`** | `three-live.min.js` | Standard `<three-live>` (`ThreeJsView`) + **`three-author`** (real Three.js `r187` compiler, `InstancedMesh` GPU instancing, `KHR_interactivity` compiler, 5 tone-mapping modes, shadow maps) + AR packager. |
|  | **`three-live/sandbox`** | `three-live-sandbox.min.js` | Renderer-independent sandbox for any Three.js app (no `three`, `ThreeJsView`, or `<three-live>` bundled): `ThreeLiveSandbox` compiles untrusted / AI-generated scripts in a Worker or opaque-origin iframe, returns validated `GLBData` (`transfer: 'structured'` zero-copy or `'glb'`), hydrates into your own `THREE` (`compileToThree`, `hydrateGLBDataToThree`), and runs `KHR_interactivity` (`ThreeInteractivityRuntime`). See [docs/sandbox.md](docs/sandbox.md). |
|  | **`three-live/sandbox/edits`** | `three-live-sandbox-edits.min.js` | Opt-in node editing for `three-live/sandbox`: `editSandboxedNode(sandbox, scene, {op?, target, parent?, transform?, replacementScript, constraints})` compiles replacements in the sandbox with geometric and material constraint grading, and supports `append` / `remove` ops (auto-compacted). |
|  | **`three-live/sandbox/ai`** | `three-live-sandbox-ai.min.js` | Bring-your-own-LLM editing for `three-live/sandbox` hosts: `createAIEditableSession({sandbox, THREE, provider, onScene})` -> `load(source)`, `editScene(instruction)`, `undoEdit()`, `selection`. |
|  | **`three-live/r3f`** | `three-live-r3f.min.js` | React Three Fiber adapter: `createR3FAdapter({React, THREE, r3f})` -> `useSandboxedScene(code)` + `<SandboxedScene code={...} />`, mounting sandboxed scenes inside any `<Canvas>` next to Drei and your own components. |
|  | **`three-live/sandbox-engine.min.js`** | `three-live-sandbox-engine.min.js` | Headless authoring engine (real Three.js `r187` + sandbox wrappers + GLB/USDZ exporters) loaded inside the sandbox Worker via `engineSrc`. |
|  | **`three-live/studio`** | `three-live-studio.min.js` | Portable Studio plugin bundle: `KHR_interactivity` VM, `lod` (`THREE.LOD` / `MSFT_lod`), and solid section caps (`ThreeJsView` / `<three-live>` provide PBR Next, IBL/`.hdr`, contact shadows, shadow maps, 3D hotspots, variants, and glTF decoders natively). |
|  | **`three-live/cad`** | `three-live-cad.min.js` | Add-on plugin: 2D `Path`/`Shape` with ear-clipping hole triangulation, `ExtrudeGeometry` with beveling and `extrudePath`, 3D Bishop-frame & mitered/beveled `SweepGeometry` (`join: 'miter' \| 'bevel'`, `uvGenerator: 'world'`), `HelixGeometry` (`HelixCurve3`), multi-profile `LoftGeometry`, `PatternInstancer` (`linear`, `grid`, `circular`, `alongCurve`, `toGeometry`), 3D `CSG` BSP Booleans (`union`, `subtract`, `intersect`), and 3D stroke-font `TextGeometry`. |
|  | **`three-live/kits/mechanical`** | `three-live-kit-mechanical.min.js` | A la carte domain kit (`THREE.Mechanical`, also works directly in vanilla Three.js): watertight 2-manifold parametric mechanical machine parts (`SpurGearGeometry`, `BevelGearGeometry`, `InternalRingGearGeometry`, `RackGeometry`, `PulleyGeometry`, `BoltGeometry`, `NutGeometry`, `WasherGeometry`, `ShaftGeometry`, `ShaftCouplerGeometry`, `BearingGeometry`, `PillowBlockGeometry`, `HelicalSpringGeometry`, `FlangePlateGeometry`, `ProfileExtrusionGeometry`) plus `metricFastener` and `gearMeshDistance`. |
|  | **`three-live/kits/architecture`** | `three-live-kit-architecture.min.js` | A la carte domain kit (`THREE.Architecture`): watertight 2-manifold building & AEC parts (`WallGeometry`, `WallNetworkGeometry` / `buildWallNetwork` with auto L/T/X miters, `SlabGeometry`, `StaircaseGeometry`, `RoofGeometry`, `DoorGeometry` incl. closet `bypass` & `trimless` returns, `WindowGeometry` incl. `round` & `corner-90`, `RailingGeometry` incl. `cable` rails on polyline `path`s, `ColumnGeometry`, `ArchwayGeometry`) plus interactive `KHR_interactivity` rig helpers (`createDoorGroup`, `createWindowGroup`, `createElevatorGroup`), recessed ceiling housings (`createRecessedCove`, `createRecessedLinearChannel`) and IBC `codeStairSpec`. |
|  | **`three-live/kits/industrial`** | `three-live-kit-industrial.min.js` | A la carte domain kit (`THREE.Industrial`): watertight 2-manifold process, factory & warehouse parts (`PipeRunGeometry`, `PipeFittingGeometry`, `ValveGeometry`, interactive `createValveGroup`, `flowArrowsAlongRun`, `CentrifugalPumpGeometry`, `PalletRackGeometry`, `ConveyorGeometry`, `IndustrialLadderGeometry`, `CatwalkPlatformGeometry`, `SafetyBarrierGeometry`, `StorageTankGeometry`) plus ASME `nominalPipeSpec`. |
|  | **`three-live/kits/science`** | `three-live-kit-science.min.js` | A la carte domain kit (`THREE.Science`): watertight 2-manifold chemistry, structural biology, physics, optics & math primitives (`MoleculeGeometry`, instanced `createMoleculeGroup`, `RibbonGeometry`, `CrystalLatticeGeometry`, `AtomicOrbitalGeometry`, `OpticalElementGeometry`, `SurfacePlotGeometry`, `ParametricSurfaceGeometry`, `VectorFieldGeometry`, `IsoSurfaceGeometry`, `StreamlineGeometry`, `Axes3DGeometry`, `DoubleHelixGeometry`, `DashedLineGeometry`, `AngleArcGeometry`) with bounded 3D scalar/vector grid inputs, `sampleColormap`, `colormapTexture`, `applyVertexColormap`, `ribbonColorMap`, and 44-element IUPAC `elementSpec`. |
|  | **`three-live/kits/interior`** | `three-live-kit-interior.min.js` | A la carte domain kit (`THREE.Interior`): 15 watertight 2-manifold interior, kitchen, bath, appliance, lighting & millwork constructors, 6 interactive rigs (`createCabinetGroup`, `createCabinetRunGroup`, `createVanityGroup`, `createShowerGroup`, `createToiletGroup`, `createLightFixtureGroup`), named-slot `materials()` with 45 PBR `FINISH_PRESETS`, plus NKBA/ADA/EU `standardClearances`. |
|  | **`three-live/kits/landscape`** | `three-live-kit-landscape.min.js` | A la carte domain kit (`THREE.Landscape`): 6 deterministic site & vegetation constructors (`TreeGeometry`, `PlantGeometry`, `TerrainGeometry`, `RetainingWallGeometry`, `PathGeometry`, `FenceGeometry`) + 2 instanced helpers (`createTree`, `createPlantPatch`) with `detail`/`maxTriangles` budgets, walkable terrain/paths, and `userData.asset` swap hooks. |
|  | **`three-live/kits/furniture`** | `three-live-kit-furniture.min.js` | A la carte domain kit (`THREE.Furniture`): 12 grounded (`y = 0`) residential & commercial furniture constructors (`SofaGeometry`, `LoungeChairGeometry`, `BedGeometry`, `NightstandGeometry`, `TableGeometry`, `ChairGeometry`, `DeskGeometry`, `StoolGeometry`, `CredenzaGeometry`, `RugGeometry`, `LampGeometry`, `PlanterGeometry`) + 5 composed/instanced/interactive helpers (`createDiningSet`, `createPlanter`, `createLampGroup`, `createCredenzaGroup`, `createNightstandGroup`) with shared `kit-interior` material presets, `userData.clearance`, and `userData.asset` swap hooks. |
|  | **`three-live/kits`** | `three-live-kits.min.js` | All-in-one domain kits roll-up registering all 7 domain kits (`mechanical`, `architecture`, `industrial`, `science`, `interior`, `landscape`, `furniture` + `THREE.Frames`; a la carte, not included in `three-live/full`). |
|  | **`three-live/procedural`** | `three-live-procedural.min.js` | Add-on plugin: `Box3` & `Sphere` bounding-volume helpers, `CanvasTexture` + headless 2D `<canvas>` rasterizer, `ImprovedNoise`, `SimplexNoise`, `MathUtils.seededRandom`, 24 deterministic `ProceduralTexture` PBR material presets (incl. `wood`, `marble`, `brick`, `subwayTile`, `stackedTile`, `herringbone`, `hexTile`, `terrazzo`, `bark`, `asphalt`, `soil`, `turf`, with packed `orm.R` cavity AO → `aoMap` on 17 relief/outdoor presets), `Sprite` billboards, 2D curves (`SplineCurve`, `EllipseCurve`, `CurvePath`), and exportable scene helpers (`GridHelper`, `AxesHelper`, `ArrowHelper`, `BoxHelper`, `Box3Helper`), plus deferred procedural preset hydration (`--procedural-textures=defer`) for `three-live/viewer` and `three-live`. |
|  | **`three-live/ai`** | `three-live-ai.min.js` | Opt-in bring-your-own-LLM scene editing & image-to-scene synthesis: `el.editScene(instruction)` and `el.compileFromImage(image, {prompt, priors})` with sandbox validation, spatial lint checks, one-turn auto-repair, hot-swap, and `el.undoEdit()`; Tap & Speak and Talk-to-Select voice editing; and AI PBR textures (`userData.xr.material.prompt`). Also included in `three-live/full`. |
|  | **`three-live/animation`** | `three-live-animation.min.js` | Portable animation add-on plugin (`< 17 KB gz`, zero bundled Three.js): two-bone and FABRIK inverse kinematics (`ik` / `THREE.IKSolver`), `KHR_animation_pointer` material / visibility / light track playback, and the animated / skinned USDZ writer (UsdSkel, BlendShapes, `timeSamples`) for `three-live/viewer` (keyframe playback, cross-fading, skinning, and morph targets are handled natively by `ThreeJsView`; pointer playback and animated USDZ are also bundled in `three-live`, `three-live/full`, and `three-live/webgpu`). |
|  | **`three-live/assets`** | `three-live-assets.min.js` | A la carte host add-on (`< 18 KB gz`): fail-closed, deduplicated glTF 2.0 multi-node splicer for `node.userData.asset = { id, fit, anchor, variant, materialOverrides }` (Draco/Meshopt/KTX2/WebP/AVIF safe, `KHR_materials_variants` baking, PBR overrides), plus `createUrlAssetResolver`, `createCachedAssetResolver`, `parseAssetCatalog`, and `setAssetResolver` for `<three-live>`, `ThreeLiveSandbox`, and `three-live/r3f`. |
|  | **`three-live/edits`** | `three-live-edits.min.js` | A la carte host add-on: targeted glTF sub-node replacement, index-preserving `append` (under a `parent`, with a `transform`) and detach-only `remove` ops, world-space geometric & PBR material constraint grading (`preserveBounds`, `preserveFootprint`, `preserveHeight`, `maxBounds`, `matchMaterialOf`), detached asset compaction with `KHR_interactivity` / `EXT_meshopt_compression` remapping (`compact()` / `compactSceneDocument()`, automatic for append/remove-heavy sessions), and preview/accept/reject/undo staging. |
|  | **`three-live/walkthrough`** | `three-live-walkthrough.min.js` | A la carte host add-on: flat-screen first-person walkthrough (`navigation="walkthrough\|fly\|orbit"`, `arrow-keys="turn\|look\|strafe"`, `turn-speed`, `key-bindings`, `eye-height`, `crouch-height`, `auto-crouch`, `camera-start`, `walk-speed`, `walk-fov` (default `70deg`, max `100deg`), `max-glide-distance`, `wheel-move`, `jump-speed`, `gravity`, `collision`, `collision-max-mesh-tris`, `interact-distance`, `auto-open-doors`, `bookmarks-ui`, `drag-look="grab\|fps"`, `hover-ring`), click-to-glide with wall clearance, live-transform collision (including `EXT_mesh_gpu_instancing` instances) + moving-platform riding, integrated `KHR_interactivity` interaction, and automatic `<three-live>` WebXR handoff. |
|  | **`three-live/lighting`** | `three-live-lighting.min.js` | A la carte studio lighting add-on (`< 50 KB gz`, zero bundled Three.js): cross-platform adaptive-subdivision vertex AO baking (`THREE.AOBaker.bake(scene)`) into standard glTF `COLOR_0` and USDZ `primvars:displayColor`, plus opt-in WebGPU-native procedural equirectangular daylight sky (`time-of-day`, `sky`, `sky-clouds`, `ibl-neutrality`, `solar-latitude`, `solar-longitude`, `solar-date`, `solar-tz`, `north-yaw`, `sun-azimuth`, `daylight-lamps`), distance `fog`, declarative `mood` presets, `exposure="auto"` eye adaptation, per-room reflection probes (`extras.xr.reflectionProbes`), `MOZ_lightmap` baked lightmaps (`extras.xr.lightMapMoods`, dual additive `extras.xr.lightMapElectric`), nearest-N local shadow lights (`max-local-shadow-lights`), and the zero-recompile `max-active-local-lights` pool (`LocalLightPool`) for `three-live/viewer` (daylight/mood/adaptive-exposure/lightmaps are also bundled in `three-live`, `three-live/full`, and `three-live/webgpu`). |
|  | **`three-live/mirrors`** | `three-live-mirrors.min.js` | Opt-in real-time off-axis planar reflection mirrors (`userData.xr.planarMirror`) for the lean `three-live/viewer` bundle (`< 17 KB gz`, zero bundled Three.js). Included automatically in `three-live`, `three-live/full`, and `three-live/webgpu`; without it, `three-live/viewer` falls back seamlessly to PMREM environment reflections. |
|  | **`three-live/postprocessing`** | `three-live-postprocessing.min.js` | Opt-in Dual-Kawase 3-mip `bloom` and inverted-hull silhouette `outline` / `outline-selected` post-processing for the lean `three-live/viewer` bundle (`< 7 KB gz`, zero bundled Three.js). Included automatically in `three-live`, `three-live/full`, and `three-live/webgpu`; activates seamlessly even when loaded after initial model load. |
|  | **`three-live/interactivity`** | `three-live-interactivity.min.js` | Standalone, zero-Three.js Khronos `KHR_interactivity` Behavior Graph VM plugin + `ThreeInteractivityRuntime` (`< 15 KB gz`; `event/onStart`, `pointer/onSelect`, `pointer/onHoverIn` / `onHoverOut` hover raycasting for `onMeshHover` plugins, `animation/start`, node TRS sync, tweens, custom events, `xr.orbit`) for `three-live/viewer` and `three-live`. Included automatically in `three-live/webgpu`, `three-live/studio`, and `three-live/full`; activates lazily even when loaded after initial model load. |
|  | **`three-live/extra-model`** | `three-live-extra-model.min.js` | Opt-in `<extra-model>` multi-model composition custom element, CSS transform parsers, and multi-model GLB merger (`< 6 KB gz`, zero bundled Three.js) for the lean `three-live/viewer` bundle. Included automatically in `three-live`, `three-live/full`, `three-live/webgpu`, and `three-live/view`. |
|  | **`three-live/layers`** | `three-live-layers.min.js` | A la carte host add-on: domain-agnostic named layer discovery (`extras.layer` / `userData.layer` / top-level glTF groups), visibility toggling (`setLayerVisible`, `hidden-layers`), soloing (`soloLayer`, `solo-layer`), and optional collapsible `layers-ui` panel (`layers-ui="top-right collapsed"`, `::part(layers-ui)`). |
|  | **`three-live/section`** | `three-live-section.min.js` | A la carte host add-on: ergonomic section-plane controller & optional `section-ui` axis/slider overlay (`section-axis`, `section-offset`, `setSectionPlane`, `clearSectionPlane`) driving core `section-plane` & `section-cap="solid"`. |
|  | **`three-live/prefabs`** | `three-live-prefabs.min.js` | Experimental, separate from `<three-live>`: `PrefabView` draws many copies of a few GLB models at positions you pass each frame. `PrefabRenderer` does the same on Android and iOS. See [`docs/prefabs.md`](docs/prefabs.md). |
|  | **`three-live/tsl`** | `three-live-tsl.min.js` | Opt-in Loop-Free `THREE.TSL` & `MeshStandardNodeMaterial` portable IR validator (`extras.tsl`), `WebGLRenderer` GLSL shader evaluation, native `three/tsl` `MeshStandardNodeMaterial` hydration on `three-live/webgpu`, and `.usdz` `MaterialX` / `UsdShade` lowering. |
|  | **`three-live/full`** | `three-live-full.min.js` | All-in-one 3D engine bundle (`three-live` + `studio` + `cad` + `procedural` + `animation` + `ai` + `tsl`; domain kits, `edits`, `walkthrough`, `lighting`, `layers`, and `section` are loaded a la carte). |
|  | **`three-live/compiler-bundle`** | `three-live-compiler-bundle.min.js` | Self-contained headless host-JS compiler bundle (`ThreeEngine.{compileToGLB, compileToUSDZ, glbToUSDZ, aiCall, installSandboxHardening}` + `THREE.AOBaker` + optional `__three_live_host__` v1 native kernel acceleration) for apps embedding their own JS engine (`dist/engine-requirements.json`). |
| **XR & Sim** | **`three-live/xr-engine`** | `three-live-xr.min.js` | Opt-in spatial XR engine plugin attaching 6DoF WebXR, spatial traits (`grab`, `scale`, `billboard`, `anchor`), `<div slot="spatial">`, `<xr-anchor>`, and mobile/headset AR bridges directly to `<three-live>` (or `<model-viewer>`). Pair with `three-live`, `three-live/viewer`, or `three-live/full`. |
|  | **`three-live/xr-sensors`** | `three-live-xr-sensors.min.js` | Add-on plugin (`< 12 KB gz`): Hardware XR sensors (`XRDepthManager`, `XRHeightfieldPhysics`, 25-joint `XRHandGestureClassifier`), `XRDesktopSimulator`, Spatial Audio, Skybox, and WebMCP tools. |
|  | **`three-live/spatial`** | `three-live-spatial.min.js` | Add-on plugin bundle registering all 15 spatial plugins (`head-follow`, `manipulation-handles`, `world-understanding`, `gemini-live`, `spatial-paint`, `depth-particles`, `splat-loader`, `spatial-measure`, `magnetic-snap`, `gaze-dwell`, `exploded-view`, `persistent-anchors`, `spatial-locomotion`, `shared-room`, `spatial-audio`). |
|  | **`three-live/sim`** | `three-live-sim.min.js` | Add-on simulation plugin bundle registering all six simulation plugins (`character-controller`, `steering-agents`, `rigid-body` + mechanical `joint` constraints, `hit-zones`, `objectives`, `synth-audio`). |
|  | **`three-live/splat-webgpu`** | `three-live-splat-webgpu.min.js` | Opt-in WebGPU Gaussian Splatting compute and render accelerator (`splat-renderer="auto\|webgpu\|hybrid\|webgl2"`): WGSL 2-pass tiled radix sort, fp16 SH degrees 1–3, `drawIndirect` anisotropic quads, zero-readback shared-device/depth compositing when paired with `three-live/webgpu`, and WebGL2 overlay / `mapAsync` hybrid fallback. |
<!-- mdformat on -->

### Safe execution & capability-based security for live, AI-generated Three.js

Because LLMs already know Three.js, an agent or backend can generate a complete
interactive 3D or XR scene in 15 to 30 lines of JavaScript without external
binary assets. Three-Live executes Three.js scripts inside a sandboxed Rust
`Boa` VM (or an optional host JS engine paired with Three-Live's native kernels)
on Android and iOS, and inside a dedicated Web Worker or opaque-origin
`<iframe sandbox="allow-scripts">` (`connect-src 'none'`) on the web—with
network and storage globals removed, `Object.prototype` frozen, CPU instruction
fuel limits, and scene geometry memory quotas.

In addition, **all sensitive host capabilities default to off**: embedders opt
in explicitly via `capabilities="..."` on `<three-live>` and
`ThreeLiveCapabilities` on Android / iOS (`scripts`, `network`,
`remote_content`, `camera`, `microphone`, `sensors`, `storage`, `ai`, and
`external_handoff`, plus presets `viewer` and `all` and origin allowlists like
`network:https,wss@https://cdn.example.com`). Author-controlled `userData.xr`
traits cannot escalate host privileges, and `three-live-cli validate` statically
checks HTML files for undeclared capabilities (`TL401` / `TL403`).

---

## Project status

Three-Live is in **Beta**. Its core 3D, mobile AR/XR, and spatial computing
runtime, versioned `userData.xr` trait schema (`schemaVersion: 1`), sandboxed
JIT compiler, and three-target parity across Android XR, Apple RealityKit, and
Web are feature-complete and ready for integration and evaluation.

*   **Prebuilt distributions:** The Android release AAR
    (`three-live-compiler-release.aar`), the Apple XCFramework
    (`ThreeLiveCompiler.xcframework.zip`), native `three-live-cli` binaries for
    macOS, Linux, and Windows, and standalone web JavaScript bundles
    (`three-live-web-dist.zip`) are published on
    **[GitHub Releases](https://github.com/google/three-live/releases)**.
*   **Package registries:** Published on **JitPack / GitHub Packages Maven**,
    **Swift Package Manager**,
    **[Crates.io (`three-live-compiler`)](https://crates.io/crates/three-live-compiler)**,
    **[npm (`three-live`)](https://www.npmjs.com/package/three-live)**, **GitHub
    Releases**, and the **jsDelivr / GitHub Pages CDNs** (see
    [Install packages and bundles](#install-packages-and-bundles)).
*   **Release notes:** See [`CHANGELOG.md`](CHANGELOG.md) for release history
    and architectural notes.

---

## Documentation guide

The following guides cover the native mobile SDKs, spatial plugins, web
components, and LLM authoring workflows:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Guide | Audience | Contents |
| :--------------------------------------------- | :------- | :------- |
| **[`docs/why-three-live.md`](docs/why-three-live.md)** | All developers & evaluators | Architectural rationale, technical capabilities specific to Three-Live, comparison across 3D/XR approaches, and trade-offs. |
| **[`docs/xr.md`](docs/xr.md)** | Android, iOS, and XR developers | Complete spatial and native SDK guide: Android (`Filament` + Jetpack XR `SceneCore`), iOS/visionOS (`RealityKit`), canonical `userData.xr` traits, all 15 spatial plugins, the six `three-live/sim` simulation plugins, depth and physics, 25-joint hands, and WebMCP. |
| **[`docs/robotics.md`](docs/robotics.md)** | Robotics & embodied AI developers | Optional articulated robot display, AR, and deterministic `.tlrec` v1 recording replay across Web (`three-live/robotics`), Android (`:robotics:android`), iOS/visionOS (`ThreeLiveRobotics`), and standalone Rust CLI (`three-live-robotics` for URDF, ROS 2 MCAP, and `safari_sdk` MCAP). |
| **[`docs/prefabs.md`](docs/prefabs.md)** | App and game developers | Experimental prefab renderers for web, Android, and iOS: many copies of a few models, positioned by your code every frame. |
| **[`docs/three-live.md`](docs/three-live.md)** | Mobile and web developers | Complete 3D reference: Three.js authoring, `KHR_interactivity`, PBR Next and HDRI, CAD/CSG/Text, animations, 3D hotspots, and sandboxing. |
| **[`docs/sandbox.md`](docs/sandbox.md)** | Three.js & R3F developers | Running untrusted or AI-generated Three.js inside your own Three.js or React Three Fiber `<Canvas>` via `three-live/sandbox` and `three-live/r3f`. |
| **[`docs/kits-gallery.md`](docs/kits-gallery.md)** | All developers & designers | Visual thumbnail catalog of parametric constructors across `THREE.Mechanical`, `THREE.Architecture`, `THREE.Industrial`, `THREE.Science`, `THREE.Interior`, `THREE.Landscape`, and `THREE.Furniture` (plus [interactive 3D inspector](https://google.github.io/three-live/kits/)). |
| **[`docs/cookbook.md`](docs/cookbook.md)** | All developers | Copy-pasteable Three.js recipes for e-commerce configurators, precision manipulation handles, Gemini Live spatial assistants, 3D spatial paint, CAD exploded views and measurements, magnetic snapping and persistent anchors, multi-user co-presence, and interactive training and simulation drills (`three-live/sim`). |
| **[`docs/llm-guide.md`](docs/llm-guide.md)** | LLMs and agents | Copy-paste system prompt snippet, canonical `userData.xr` and `userData.interactivity` schemas, strict `THREE.*` allowlist, scene quotas, and few-shot templates. |
| **[`docs/third-party-plugins.md`](docs/third-party-plugins.md)** | Plugin & ecosystem authors | Third-party plugin and ecosystem integration contract: external glTF export + `AssetResolver`, in-sandbox `registerPlugin` extensions on Three.js `r171`, `boa_engine`/Worker serialization rules, Rust kernel purity, and cross-platform parity. |
| **[`AGENTS.md`](AGENTS.md)** | Coding agents | Repository rules, three-target cross-platform parity contract, package entry points, build and test commands, and security invariants. |
| **[`skills/`](skills/)** | Agent skills | Progressive-disclosure `SKILL.md` skills for authoring scenes ([`three-live-authoring`](skills/three-live-authoring/SKILL.md)), building verified architectural models from 2D drawings ([`three-live-architecture`](skills/three-live-architecture/SKILL.md)), robotics URDF/MJCF & MCAP replay ([`three-live-robotics`](skills/three-live-robotics/SKILL.md)), and developing plugins ([`three-live-plugin-dev`](skills/three-live-plugin-dev/SKILL.md)). |
| **[`llms.txt`](llms.txt) and [`llms-full.txt`](llms-full.txt)** | LLM context feeds | Single-file concise index (`llms.txt`) and complete concatenated reference (`llms-full.txt`) for LLM context windows. |
| **[`CHANGELOG.md`](CHANGELOG.md)** | All users | Release notes and architectural summary for Three-Live releases. |
<!-- mdformat on -->

---

## Build and run demos

Run `make` (or `make help`) from the repository root to build packages, run tests, or open the minimal standalone SDK quickstarts (for the full interactive multiplatform editor, see [`apps/studio/`](apps/studio/README.md)):

```bash
$ make doctor        # Check installed toolchains (Android NDK, Xcode, Rust, Node)
$ make android-demo  # Build JNI .so slices and debug Compose quickstart APK
$ make ios-demo      # Build XCFramework, generate .xcodeproj, and open in Xcode (macOS)
$ make test          # Run full Android, iOS, Rust compiler, and Web parity test suites
$ make web           # Compile all <three-live> JS bundles and embedded engine
$ make web-demo      # Serve standalone HTML quickstart at /three/
```

---

## Security

Untrusted client Three.js script execution is disabled by default on the web
(`capabilities="scripts"` required) and always runs inside an isolated Rust
`Boa` VM (or a host JS engine with native kernels) on Android and iOS, or a
sandboxed Worker / opaque-origin `<iframe>` (`connect-src 'none'`) on the
web—with network and storage globals stripped, `Object.prototype` frozen, CPU
instruction fuel limits, and geometry memory quotas.

To report a vulnerability, please follow the instructions in
[`SECURITY.md`](SECURITY.md).

## Contributing

Contributions are welcome! Please read [`CONTRIBUTING.md`](CONTRIBUTING.md) and
[`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) before submitting a pull request.

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
