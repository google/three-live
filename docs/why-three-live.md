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

# Why Three-Live

Three-Live is a cross-platform 3D and XR toolkit for Android, iOS, visionOS, and
the web that uses Three.js as a portable intermediate representation (IR).
Instead of treating Three.js as a browser-only rendering API, Three-Live
compiles scene scripts inside a sandbox on the device to Android Filament and
Jetpack XR SceneCore, Apple RealityKit, WebGL2, WebGPU, binary glTF 2.0
(`.glb`), and OpenUSD (`.usdz`).

This page explains the rationale for using procedural code as a 3D IR, lists the
toolkit's main capabilities, compares it with other 3D architectures, and
outlines when another tool is a better fit.

---

## Why use procedural code as a 3D intermediate representation {#why-procedural-ir}

Three-dimensional content pipelines usually rely on static binary assets
(`.glb`, `.fbx`, or `.usdz`) exported from desktop modeling tools, or imperative
application code tied to a single rendering engine. When you add LLMs, coding
agents, or runtime parametric customization, both approaches have practical
limits:

*   **Binary 3D formats are difficult for LLMs to generate directly.** LLMs
    can't reliably emit raw binary vertex buffers, quaternions, or byte-aligned
    ZIP archives token by token.
*   **Text-to-mesh diffusion outputs lack scene structure.** Generated triangle
    meshes typically arrive as a single merged surface without part hierarchy,
    named nodes, mechanical joints, exact parametric dimensions, or separate
    physically based rendering (PBR) materials.
*   **LLMs already generate Three.js syntax reliably.** Standard constructors
    such as `THREE.Mesh`, `THREE.Group`, `THREE.BoxGeometry`, and
    `THREE.MeshStandardMaterial` are widely represented in public training data.

By bundling the real headless Three.js scene graph, math, geometry, curve, and
animation core (tree-shaken to exclude browser WebGL renderers, DOM loaders, and
audio) and treating it as a compiler input language, Three-Live lets you run the
same human-authored or LLM-generated script—alongside unmodified
`three/examples/jsm/*` geometry and utility modules—inside a sandbox and lower
it into native scene graphs and standard 3D asset files across Android, iOS,
visionOS, web, and command-line environments. Unsupported browser-only APIs or
typos emit actionable structured diagnostics (`TL110`–`TL114`) instead of failing
silently.

---

## Key technical capabilities {#capabilities}

Three-Live provides the following capabilities across Android, iOS, visionOS,
web, and CLI targets:

*   **Native runtimes without a WebView:** On Android and Apple platforms,
    Three-Live compiles scripts in-process over zero-copy JNI and C FFI with
    Rust-backed geometry, CSG, and texture kernels, driving native Filament and
    RealityKit renderers directly. Mobile apps avoid embedding a browser engine
    and its startup, memory, and bridge overhead while still exporting `.glb`
    and `.usdz` on the device.
*   **Sandboxed compilation and capability gating:** Runs untrusted scene
    scripts inside an embedded Rust (`Boa`) JavaScript engine on native and CLI
    targets, and inside an isolated Web Worker or opaque-origin iframe on the
    web. Both environments enforce execution timeouts, memory and geometry caps,
    explicit host capability gating (scripts, network, camera, microphone, AI,
    and external handoff default to off on the web), and compile-before-swap
    updates so failed edits never break a live scene.
*   **Parametric domain kits and CAD modeling:** Pairs procedural Three.js with
    opt-in domain part kits (covering mechanical, architectural, industrial,
    scientific, electronics, and interior components—usable both inside the
    sandbox and directly in vanilla Three.js apps via `three-live/kits/*`) and
    CAD constructive solid geometry (CSG booleans, 2D extrusions, 3D sweeps and
    lofts, pattern arrays, and 3D text). Scripts stay concise and produce
    structured, realistic assemblies rather than assembling fragile shapes from
    bare primitives.
*   **Portable XR, physics, and interactivity:** Compiles declarative spatial
    traits (`userData.xr`), `KHR_interactivity` behavior graphs, and rigid-body
    physics once from Three.js and runs them across Android Jetpack XR
    SceneCore, Apple RealityKit on iOS and visionOS, and WebXR, alongside
    one-tap mobile AR handoff (Scene Viewer and Quick Look).
*   **Runtime voice, text, and image-to-scene editing:** Supports in-app scene
    updates (`editScene`) with sandbox validation, auto-repair, hot-swap, and
    undo (`undoEdit`), two-tier natural-language selection (`selectByVoice`,
    using a fast local matcher for names, colors, directions, and sizes with an
    LLM fallback for relational queries), and 2D-to-3D generation
    (`compileFromImage`) grounded on Android ARCore or Apple RoomPlan
    (`CapturedRoom`) surface transforms.
*   **Cross-platform procedural shaders (`THREE.TSL`):** Verifies loop-free
    `THREE.TSL` node graphs and compiles the same material definition to Android
    Filament, Apple `.usdz` MaterialX (`UsdShade`), WebGL2 GLSL, WebGPU WGSL,
    and a CPU software rasterizer.
*   **Consistent procedural and AI PBR textures:** Provides deterministic
    procedural PBR material textures and on-device normal and
    occlusion-roughness-metalness (ORM) map generators in both TypeScript and
    Rust, verified by shared pixel-hash tests so materials match across web and
    native.
*   **Single-binary CLI and MCP verification (`three-live-cli`):** Packages a
    spatial linter, a headless CPU rasterizer for multi-angle contact sheets and
    reference-image silhouette comparisons, and a rigid-body physics and
    interactivity gym into one native binary, giving coding agents a closed-loop
    MCP server to audit and repair generated Three.js without requiring a GPU or
    an external editor process.
*   **Real headless Three.js core with strict diagnostics:** Bundles the real
    headless Three.js `r171` math, scene graph, geometry, curve, animation, and
    material classes with pre-allocation security guards and Rust-accelerated
    primitive fast paths. Standard LLM boilerplate (`WebGLRenderer` +
    `requestAnimationFrame`) is captured cleanly, `three/examples/jsm/*` geometry
    and utility modules share a single `BufferGeometry` identity, and
    unsupported browser APIs or typos fail fast with structured diagnostics
    (`TL110`–`TL114`) rather than dropping silently.
*   **Works inside existing Three.js & React Three Fiber apps:** Use
    `three-live/sandbox` and `three-live/r3f` (`useSandboxedScene`,
    `<SandboxedScene>`) to execute untrusted or AI-generated scripts inside your
    own Three.js or R3F `<Canvas>` alongside Drei and custom post-processing, or
    drop in the `<three-live>` / `<xr-live>` web components with opt-in plugins
    for CAD CSG, domain kits, lighting, animation, TSL shaders, AI editing, and
    WebXR.

---

## Architectural comparison {#comparison}

The following table compares four approaches to delivering 3D and XR content
across Android, iOS, visionOS, and web platforms:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Dimension | Imperative browser scene graphs (for example, raw Three.js) | Static 3D asset viewers (for example, `<model-viewer>` or Quick Look) | Compiled game engine toolchains (C# or C++ IDE pipelines) | Three-Live |
| :--- | :--- | :--- | :--- | :--- |
| **Primary input** | Imperative JS coupled to the browser DOM and WebGL | Pre-baked static `.glb` and `.usdz` files | Engine project files, C# or C++ scripts, and binary assets | Declarative HTML and sandboxed Three.js scripts (plus `.glb`) |
| **LLM and agent workflow** | Familiar syntax, but no built-in spatial linter, headless diff, or sandbox | LLMs can't directly emit binary `.glb` buffers | Requires editor socket plugins and multi-step compilation | Standard Three.js syntax with an MCP server, spatial linter, silhouette diff, and automated repair |
| **Untrusted script safety** | Runs on the main thread with full DOM and network access | Safe (parses static asset data only) | Not designed to evaluate untrusted runtime scripts | Isolated Rust Boa or Web Worker sandbox with resource caps, explicit capability gating, and compile-before-swap |
| **Native Android, iOS, and visionOS** | Browser or WebView only (unless you build custom native bridges) | Web viewer with mobile AR handoff | Native binaries built offline through an editor toolchain | No WebView required: on-device Rust compiler and kernels targeting Filament, Jetpack XR, RealityKit, and `.usdz` |
| **Parametric parts & domain kits** | Basic primitives only; domain geometry built ad hoc | Pre-authored static meshes only | Asset-store meshes or custom editor plugins | Watertight 2-manifold domain kits (mechanical, architecture, industrial, science, electronics, interior) usable in vanilla Three.js or sandbox |
| **Spatial XR, physics, and interactivity** | Manual WebXR, physics, and interaction wiring; no native mobile XR parity | Mobile AR placement only; no runtime physics or spatial scripting | Full native XR and physics via platform-specific engine builds | Declarative `userData.xr` traits, `KHR_interactivity`, and rigid-body physics shared across WebXR, Jetpack XR, and RealityKit |
| **Procedural shaders** | Browser-only GLSL, WGSL, or TSL | Static textures and standard PBR scalar parameters | Engine-specific shader graphs compiled offline | Loop-free `THREE.TSL` graph lowered to Filament, `.usdz` MaterialX, WebGL2, WebGPU, and CPU |
| **Runtime AI editing** | Requires custom prompt, validation, and undo pipelines | Not supported for static assets | Requires a custom runtime scripting and validation layer | Built-in `editScene` (with undo), `compileFromImage` (with ARCore and RoomPlan priors), and `selectByVoice` |
<!-- mdformat on -->

---

## Trade-offs and when to use another tool {#trade-offs}

Another tool may be a better fit in the following situations:

*   **You only display static, artist-authored 3D models on the web.** If you
    don't need procedural generation, runtime AI editing, CAD CSG, spatial
    physics, or native Android and iOS SDK parity, a static `.glb` viewer (or
    Three-Live's `three-live-viewer.min.js`) is sufficient.
*   **You're building a large-scale game.** If your project requires gigabytes
    of streamed world assets, custom multi-pass compute shaders with arbitrary
    loops, navmesh pathfinding, or console build pipelines, we recommend a full
    game engine.
*   **Your Three.js scripts depend on browser DOM APIs, network fetches, or
    unbounded loops.** Three-Live's compiler sandbox blocks network and DOM
    access inside scene scripts and enforces execution timeouts, resource caps,
    and loop-free shader graphs so untrusted LLM outputs remain safe to evaluate
    on Android, iOS, and the web.
*   **Your scene scripts rely on heavy pure-JavaScript compute loops on
    native.** Native script compilation runs inside an embedded non-JIT
    JavaScript engine (`Boa`) unless you wire your own host JS VM to
    Three-Live's native kernels. Expressing geometry, CSG, textures, and physics
    through Three-Live's Rust-backed primitives and domain kits keeps builds
    fast, while massive pure-JS per-vertex or simulation loops run slower than
    in a JIT browser engine.
