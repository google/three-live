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
    drop in the `<three-live>` / `<xr-live>` web components (powered by official
    Three.js `r171` via `ThreeJsView`, with opt-in plugins for CAD CSG, domain
    kits, physical daylight, `three-gpu-pathtracer`, animation, TSL shaders, AI
    editing, and WebXR).

---

## When to use Three-Live vs. other tools {#when-to-use}

Developers evaluating Three-Live usually ask two sharp questions first:

1.  **"Why sandbox and compile Three.js client-side instead of compiling on a
    server and sending a static `.glb`?"**
    For **static assets** or one-shot generation where a user is already waiting
    for an LLM, compiling ahead of time and serving static `.glb` / `.usdz`
    files is simpler—and `three-live-cli` supports that server/CI workflow
    directly (no headless Chrome or GPU needed). Client-side sandboxing and
    on-device compilation pay off when:
    *   **Users or an LLM generate and edit 3D live inside a production web / R3F
        app** ("Claude Artifacts / Canvas for 3D" or UGC widgets): running
        untrusted code in the main thread is an XSS/DoS risk; running it on a
        server means operating an untrusted-code sandbox fleet and shipping
        multi-MB GLBs on every edit; an opaque `<iframe>` breaks host
        `THREE.Scene` / React state / raycasting integration.
        `three-live/sandbox` hydrates validated scenes straight into your host
        `THREE` with zero server compute.
    *   **Users drag interactive parametric controls** (dimensions, gear teeth,
        cabinet runs, finish presets): client-side recompilation takes tens of
        milliseconds, works offline, and avoids per-drag server round-trips.
    *   **You target native iOS, visionOS, or Android apps:** Mobile apps can't
        drop a browser `<iframe>` into RealityKit or Filament, and server-side
        `.usdz` pipelines are heavy. Shipping a ~3 KB script update to the
        device and compiling natively in-process beats transferring 5–15 MB
        `.glb`/`.usdz` blobs on every turn.
2.  **"LLMs already write good Three.js—why do MCP tools and Domain Kits
    matter?"**
    Frontier models know Three.js *syntax*, not spatial geometry. Left alone,
    they routinely produce valid code with floating parts, clipping doors,
    wrong scale, crude primitive approximations for real-world parts, and no
    `.usdz` export. `three-live-cli mcp` closes that gap without requiring a
    browser or GPU—giving agents headless multi-angle renders, reference-image
    silhouette diffs, geometric overlap/bounds checks, verified `.glb`/`.usdz`
    export, and watertight parametric domain kits (`THREE.Mechanical`,
    `THREE.Architecture`, `THREE.Industrial`, `THREE.Science`,
    `THREE.Electronics`, `THREE.Interior`) so 500 lines of hallucinated trig
    become 20 lines of accurate geometry.

### Quick decision guide {#decision-guide}

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Your scenario | Recommended approach |
| :--- | :--- |
| **Static, artist-authored `.glb` / `.usdz` on the web** | Use [`<model-viewer>`](https://github.com/google/model-viewer) or vanilla Three.js `GLTFLoader`. |
| **Coding agent or server pipeline producing static `.glb` / `.usdz`** | Use **`three-live-cli` (CLI / MCP)** + **Domain Kits** at build/server time (no Chrome/GPU), then serve static `.glb` / `.usdz` files from a CDN. |
| **Live AI-generated / UGC Three.js or interactive configurators in a web / R3F app** | Use **`three-live/sandbox`** / **`three-live/r3f`** (or `<three-live>`) for isolated Worker/iframe execution hydrated into your host `THREE.Scene`. |
| **Rapid WebXR + multimodal AI browser prototyping** | Pair [`XR Blocks`](https://github.com/google/xrblocks) with **`three-live/kits/*`** and **`three-live/sandbox`** inside your `xb.Script` scene; graduate to Three-Live's native SDKs when shipping outside the browser without a WebView. |
| **Live, parametric, or AI-edited 3D / XR in a native Android, iOS, or visionOS app** | Use **Three-Live's native SDKs** (`ThreeCompiler` → Filament / Jetpack XR / RealityKit / `.usdz`) with no WebView and no server-side USDZ farm. |
| **Large-scale game (GB streamed worlds, custom compute loops, consoles)** | Use a full game engine (Unity, Unreal, or Godot). |
<!-- mdformat on -->

---

## Architectural comparison {#comparison}

The following table compares five approaches to delivering 3D and XR content
across Android, iOS, visionOS, and web platforms:

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| Dimension | Raw browser Three.js | Server-compiled static `.glb` / `.usdz` | Static asset viewers (`<model-viewer>` / Quick Look) | Compiled game engines (Unity / Unreal) | Three-Live |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Primary input** | Imperative JS coupled to browser DOM & WebGL | Server-baked `.glb` / `.usdz` blobs | Pre-authored static `.glb` and `.usdz` files | Engine project files, C#/C++, binary assets | Sandboxed Three.js scripts (plus `.glb`, `.usdz`, `.spz`) |
| **LLM & coding-agent loop** | Familiar syntax, but spatially blind (no linter, headless render, or sandbox) | Works for one-shot generation; requires running headless Chrome/GPU or USD servers | LLMs can't emit binary `.glb` buffers directly | Requires editor socket plugins and heavy builds | Standard Three.js + single-binary MCP server (CPU quad-render, silhouette diff, spatial linter, no GPU) |
| **Untrusted script safety** | Main thread with full DOM & network access | Safe on client (you operate server sandboxes instead) | Safe (static asset data only) | Not built for untrusted runtime scripts | Isolated Rust `Boa` or Web Worker/iframe sandbox with resource caps, capability gating, and compile-before-swap |
| **Live parametric edits & payload size** | Fast in-browser, unsafe for untrusted scripts | Server round-trip + multi-MB `.glb`/`.usdz` transfer per edit | Static only | Requires recompilation or custom runtime scripting | Instant on-device recompile; ~3 KB script diffs instead of multi-MB binary transfers |
| **Native Android, iOS, and visionOS** | Browser or WebView only | Requires maintaining both `.glb` and `.usdz` server pipelines; static playback | Web viewer + static OS AR handoff | Full native binaries via platform-specific IDE builds | No WebView: on-device Rust compiler targeting Filament, Jetpack XR, RealityKit, and `.usdz` |
| **Parametric parts & domain kits** | Basic primitives only | Whatever your server generator builds | Pre-authored meshes only | Asset-store meshes or editor plugins | 6 watertight 2-manifold domain kits usable in vanilla Three.js, CLI, or sandbox |
| **Spatial XR, physics, and interactivity** | Manual WebXR wiring; no native mobile XR parity | Static meshes unless wired separately per platform | Mobile AR placement only | Full native XR & physics per engine | Declarative `userData.xr`, `KHR_interactivity`, and 60 Hz physics shared across WebXR, Jetpack XR, and RealityKit |
<!-- mdformat on -->

---

## Trade-offs and when to use another tool {#trade-offs}

Another tool may be a better fit in the following situations:

*   **You only display static, pre-baked 3D models on the web.** If you don't
    need live script execution, runtime AI editing, parametric domain kits, or
    native Android/iOS SDK parity, a static `.glb` viewer such as
    `<model-viewer>` or vanilla Three.js `GLTFLoader` is simpler. (You can still
    use `three-live-cli` in CI or on a server to verify and bake those `.glb` /
    `.usdz` assets without Chrome or a GPU.)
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
