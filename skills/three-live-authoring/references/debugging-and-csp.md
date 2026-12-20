# Debugging, Sandboxing & CSP Guide (`<three-live>`)

## 1. Why Nothing Renders (Top 4 Causes)

1. **Missing `allow-client-scripts` attribute:**
   - **Symptom:** `<three-live>` with an inline `<script type="text/three">` stays blank and dispatches an `error` event with `CLIENT_SCRIPTS_DISABLED_ERROR`.
   - **Fix:** Add `allow-client-scripts` to the element (`<three-live allow-client-scripts ...>`) or set `ThreeLiveElement.allowClientScripts = true` before connecting.
2. **Bundler moved the Worker engine asset (`sandboxEngineSrc`):**
   - **Symptom:** When bundling with Vite, Webpack, or Rollup instead of loading `/dist/three-live.min.js` via `<script>`, the sandbox Worker cannot auto-detect the IIFE bundle URL and fails closed.
   - **Fix:** Explicitly point `ThreeLiveElement.sandboxEngineSrc` at the IIFE `.min.js` bundle:
     
     ```js
     import { ThreeLiveElement } from 'three-live';
     ThreeLiveElement.sandboxEngineSrc =
       new URL('three-live/dist/three-live.min.js', import.meta.url).href;
     ```
3. **Strict Host CSP (`require-trusted-types-for 'script'` or blocked `blob:` Workers):**
   - **Symptom:** The host page's Content Security Policy blocks Worker creation or script evaluation.
   - **Fix:** Set `sandbox="iframe"` on the element and configure `ThreeLiveElement.sandboxIframeSrc` to point at `three-live-sandbox.html`, which runs inside an opaque-origin `<iframe sandbox="allow-scripts">`.
4. **Calling `new THREE.GLTFLoader()` or `fetch()` inside `<script type="text/three">`:**
   - **Symptom:** External model does not appear because `fetch` and `XMLHttpRequest` are permanently revoked inside the sandbox Worker.
   - **Fix:** Use `<three-live src="/path/to/model.glb">` or `<xr-anchor src="/path/to/model.glb">`.

---

## 2. Inspecting Permissive Fallback Warnings (`THREE.getAuthorWarnings()`)

When an LLM-generated `<script type="text/three">` uses unsupported Three.js classes (`ShaderMaterial`, `SpotLight`, `IcosahedronGeometry`, `CapsuleGeometry`, or unknown `THREE.*` constructors), `three-author` downgrades them gracefully instead of crashing.

To inspect which fallbacks were triggered during a scene compilation:

```js
// Inside <script type="text/three"> or unit tests:
const warnings = THREE.getAuthorWarnings();
console.log('Author warnings:', warnings);
THREE.clearAuthorWarnings();
```

---

## 3. Enforced Sandbox Quotas & Trusted Local Overrides

Every procedural compilation (`toCanvas3D()`, `toGLB()`, `toUSDZ()`) runs `SceneQuotaValidator` with these strict defaults (mobile/untrusted target):

- **Max Script Size:** `1,048,576` bytes (`1 MiB`)
- **Max Heap / Binary Payload:** `16 MiB` (`16,777,216` bytes)
- **Max Meshes:** `1,000` (max `4,000` nodes)
- **Max Vertices:** `100,000`
- **Max Indices:** `300,000`
- **Max Textures:** `16` (max dimension `2048×2048`)
- **Execution Watchdog:** `3,000 ms` browser Web Worker timeout (`1,000 ms` release / `4,000 ms` debug execution ceiling, `2,000 ms` release transcode ceiling, and `250,000` loop iterations inside the Rust Boa compiler)
- **Max Concurrent Sandbox Workers:** `32`

**Trusted host overrides (fail-closed, finite caps only):**
- **CLI / MCP:** Pass global `--limits-profile strict|web|studio` and/or granular `--max-*` flags (`--max-exec-ms`, `--max-transcode-ms`, `--max-loop-iterations`, `--max-recursion`, `--max-stack-kb`, `--max-heap-mb`, `--max-vertices`, `--max-indices`, `--max-meshes`, `--max-textures`, `--max-texture-dim`, `--max-script-kb`) or `THREE_LIVE_*` env vars (`0`/invalid values exit with code `2`). `web` = 500k verts, 1.5M indices, 5k meshes, 64 textures (4096 px), 64 MiB heap, 4 MiB script, 10 s exec; `studio` = 2M verts, 6M indices, 20k meshes, 256 textures (4096 px), 256 MiB heap, 16 MiB script, 30 s exec. Scenes exceeding `strict` defaults under relaxed limits emit a non-fatal **`TL108`** portability warning.
- **Optional Node.js/V8 CLI/MCP engine:** Pass `--engine node` (`THREE_LIVE_ENGINE=node`, optional `--node-bin` / `THREE_LIVE_NODE_BIN`) to run a warm persistent local Node/V8 worker (`node:vm`, with Node `--permission` zero-grant mode when supported, plus V8 timeout + Rust `SIGKILL` watchdog) for ~10× faster warm iteration on trusted local scripts. Keep default `--engine boa` for untrusted code; mobile FFI/JNI are permanently pinned to `boa` + `strict`, and MCP tool args cannot escalate limits or engine.
- **Browser Web Worker / iframe:** Pass `limits: 'strict' | 'web' | 'studio' | { profile?, maxVertices?, maxTextures?, timeoutMs?, ... }` to `new ThreeLiveSandbox(...)`, `compile(...)`, `<SandboxedScene>`, `setSandboxLimits(...)`, or `ThreeLiveElement.sandboxLimits` (JS-only; never an HTML attribute; rejects `'none'`/`0`/`Infinity`/`NaN` with `SecurityError`, and deletes/locks `__three_live_set_limits__` inside the worker before user code runs).

--------------------------------------------------------------------------------

## 4. Network CSP & Plugin Security Quotas (`gemini-live`, `shared-room`, `persistent-anchors`)

-   **Host `connect-src` for Live Relays:** The procedural
    `<script type="text/three">` Worker always runs with network access revoked
    (`connect-src 'none'`). Host-level plugins (`connectGeminiLive()` and
    `shared-room="wss://..."`) connect from the main thread and enforce `wss://`
    (or loopback `ws://localhost` / `ws://127.0.0.1` / `ws://[::1]`). If your
    page serves a strict Content Security Policy and uses remote WebSocket
    relays, allow your relay origin in `connect-src` (e.g.
    `connect-src 'self' wss://your-relay.example.com`). Same-origin
    `shared-room="room-id"` uses `BroadcastChannel` and needs no `connect-src`
    allowance.
-   **Persistence & Co-Presence Caps:**
    -   `persistent-anchors`: `MAX_PERSISTED_NODES = 128`,
        `MAX_HASH_BYTES = 8192` (`#xr-state` tokens larger than `8 KB` or
        containing prototype-pollution keys are rejected).
    -   `shared-room`: `MAX_PEERS = 16`, `MAX_PAYLOAD_BYTES = 16384` (`16 KB`),
        `MAX_REMOTE_STROKES = 64`, `POSE_TICK_INTERVAL_MS = 50` (`20 Hz`),
        `SOFT_LOCK_TTL_MS = 2000`.

--------------------------------------------------------------------------------

## 5. Closed-Loop CLI Diagnostics (`TL100-TL606`), Headless Contact Sheets & Scenario Simulation

Use `three-live-cli` to verify `.js`, `.html`, and `.glb` scenes without a
browser:

```bash
# 1. Validate syntax, schema, HTML attributes, and 3D spatial layout
three-live-cli validate scene.js --json

# 2. Render a 2x2 quad contact sheet (Camera, Front, Right, Top) with 1m grid & AABB labels
three-live-cli render scene.js -o preview.png --view=quad --grid --annotations

# 3. Render a 4-frame temporal filmstrip or animated GIF with KHR_interactivity onSelect trigger
three-live-cli render scene.js -o anim.png --frames=4 --duration=2.0 --trigger-select=crystal

# 4. Run a 60Hz deterministic scenario simulation
three-live-cli sim scene.js --duration=5.0 \
  --actions='[{"at":0.2,"type":"select","target":"crystal"},{"at":0.5,"type":"moveCharacter","direction":[0,0,-1],"duration":1.5}]' \
  --json
```

### Diagnostic Code Table (`TL100-TL606`)

Code    | Severity  | Condition                                                               | Actionable Fix
:------ | :-------- | :---------------------------------------------------------------------- | :-------------
`TL100` | `error`   | Syntax error, runtime exception, or quota exceeded                      | Check `line`/`column` in JSON output and fix JS syntax or reduce vertex/mesh count.
`TL101` | `warning` | `ShaderMaterial` / `RawShaderMaterial` fallback                         | Replace with `THREE.MeshStandardMaterial` or `THREE.MeshPhysicalMaterial`.
`TL102` | `warning` | Polyhedron/Tube geometry fallback                                       | Use `SphereGeometry`, `CylinderGeometry`, `ExtrudeGeometry`, `LatheGeometry`, or `THREE.CSG`.
`TL103` | `warning` | `THREE.GLTFLoader` / `TextureLoader` / `fetch`                          | Load a whole model via `<three-live src="model.glb">`, or attach `node.userData.asset = { id, fit, anchor, variant, materialOverrides }` to a proxy mesh (resolved via `three-live/assets` or `--asset-dir`; discover IDs with `three_live_list_assets`).
`ASSET_MISSING` | `warning` | Approved GLB asset ID not found by host resolver / `--asset-dir` | Call `three_live_list_assets` (MCP) or check `catalog.json` and `--asset-dir` / `createUrlAssetResolver`; placeholder stays intact.
`ASSET_INVALID_ID` | `warning` | Unsafe asset ID (URL, `..`, dotfile, or escaping symlink) | Use relative alphanumeric catalog IDs (`[a-zA-Z0-9._/-]`, no `..`, leading `/`, or `.hidden` segments).
`ASSET_LIMIT_EXCEEDED` | `warning` | Asset exceeds byte, total-byte, triangle, mesh-clone, or ref quota | Defaults: `16 MiB`/asset, `128 MiB` total, `250k` tris/asset, `64` refs; optimize asset or raise host `assetResolverLimits`.
`ASSET_INVALID_GLB` | `warning` | Corrupt GLB, external URI, OOB index, cyclic hierarchy, or unmerged required root extension | Export self-contained glTF 2.0 `.glb` with embedded binary/data-URI images and acyclic single-parent nodes.
`ASSET_VARIANT_NOT_FOUND` | `warning` | Requested `userData.asset.variant` missing from asset's `KHR_materials_variants` | Check available `variants` via `three_live_list_assets`; asset still splices with its default material.
`ASSET_SPLICE_FAILED` | `warning` | Unexpected error splicing asset onto placeholder node | Inspect placeholder node structure and message; placeholder remains intact.
`TL104` | `info`    | `requestAnimationFrame` in static export                                | Use `userData.xr.orbit` or `userData.interactivity` so motion survives `.glb`/`.usdz` export.
`TL105` | `warning` | Unknown `THREE.*` constructor/method                                    | Remove unsupported Three.js helper call.
`TL201` | `warning` | Unknown `userData.xr` or `userData.interactivity` key                   | Apply the Levenshtein suggestion in `suggestion` (e.g. `grabbable` -> `grab`).
`TL202` | `warning` | Out-of-range numeric trait clamped                                      | Keep `gaze.dwellMs` in `[200, 10000]`, `bloom.strength` in `[0, 5]`, `outline.thickness` in `[0.002, 0.25]`.
`TL203` | `error`   | Unsafe media/live/room URL or anchor ID                                 | Use `https://` (or clean relative paths) for media, `wss://` for relays, and alphanumeric anchor IDs.
`TL204` | `error`   | Broken target node reference                                            | Ensure `orbit.target`, `ik.*`, `spawner.template`, and `interactivity.*.target` match an existing `mesh.name`.
`TL205` | `warning` | Unnamed interactive/spatial mesh                                        | Set a unique `mesh.name = "..."` before attaching `userData.xr` or `userData.interactivity`.
`TL301` | `error`   | Empty scene (`meshCount == 0`)                                          | Call `scene.add(mesh)` with at least one non-empty geometry.
`TL302` | `warning` | Camera inside mesh AABB                                                 | Move camera outside `summary.worldBounds` or shrink the enclosing mesh.
`TL303` | `warning` | Mesh outside camera frustum or extreme framing                          | Reposition the mesh or adjust camera `position` / `lookAt` so `screenCoveragePct` is between `5%` and `85%`.
`TL304` | `warning` | Extreme scene scale (`< 0.01 m` or `> 200 m`)                           | Author dimensions in meters (`1 unit = 1 meter`); scale millimeter meshes by `0.001`.
`TL305` | `warning` | Unlit metallic PBR material                                             | Add a `DirectionalLight` / `AmbientLight` or set `environment` on `<three-live>`.
`TL306` | `warning` | Co-located sibling meshes (`> 80%` overlap)                             | Offset sibling positions or use `THREE.CSG.subtract(a, b)` for boolean cutouts.
`TL307` | `info`    | Floating or buried scene / character                                    | Align `min.y` to `0.0` (`mesh.position.y = height / 2`) so AR/VR placement sits on the floor.
`TL308` | `warning` | Coplanar same-facing faces `< 5 mm` apart, `> 0.05 m²` overlap (z-fighting) | Trim one face so they meet edge-to-edge, delete the duplicate, or offset one surface by `>= 5 mm`.
`TL401` | `error`   | Inline `<script type="text/three">` without `allow-client-scripts`      | Add `capabilities="scripts"` (or `allow-client-scripts`) to `<three-live>`.
`TL402` | `warning` | Spatial XR attribute/slot used on `<three-live>`                        | Ensure the opt-in XR plugins (`three-live-xr.min.js`, plus `three-live-spatial.min.js` / `three-live-sim.min.js` as needed) are loaded.
`TL601` | `warning` | Foreground mesh luminance contrast `< 3.0:1` (WCAG 2.1 SC 1.4.11)       | Use a brighter material color (`>= 0x94a3b8` / `0x38bdf8`), reduce `metalness` (`<= 0.55`), or add fill/rim lighting.
`TL602` | `warning` | 3D text / label contrast `< 4.5:1` (WCAG 2.1 SC 1.4.3)                  | Use a high-luminance text color (`0xe2e8f0` or `0xffffff`) or add a contrasting backing plate.
`TL603` | `warning` | Interactive target covers `< 0.4%` of viewport (`< 2.5°` XR angle)      | Increase target scale, add a larger collider proxy, or move it closer to the camera.
`TL604` | `info`    | Interactive node missing accessible name or label                       | Assign a descriptive `mesh.name` or `userData.xr.label` for screen readers and `Talk-to-Select`.
`TL605` | `info`    | High continuous motion (`orbit.speed > 2.5` or `follow.stiffness > 25`) | Keep `orbit.speed <= 1.5` rad/s and `follow.stiffness <= 12` for XR vestibular comfort.
`TL606` | `info`    | Red-green interactive siblings of identical dimensions                  | Differentiate interactive controls by shape, scale, label, or luminance contrast (`>= 3:1`).
