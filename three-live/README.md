# three-live

Sandboxed `<three-live>` web component, vanilla Three.js / React Three Fiber
sandbox, parametric domain kits, MCP/AI scene tools, and on-device `.glb` /
`.usdz` compilation. Part of [Three-Live](https://github.com/google/three-live).

> Status: **Beta**. Minor API details may evolve before General Availability (GA).

## Install

```sh
npm install three-live
```

Or load it from a CDN with a classic script tag:

```html
<script src="https://cdn.jsdelivr.net/npm/three-live/dist/three-live.min.js"></script>
```

## Usage

```html
<three-live capabilities="scripts camera external_handoff" camera-controls ar>
  <script type="text/three">
    scene.add(new THREE.Mesh(
      new THREE.TorusKnotGeometry(0.4, 0.14, 64, 16),
      new THREE.MeshStandardMaterial({color: 0x4285f4, metalness: 0.6, roughness: 0.2})
    ));
  </script>
</three-live>
```

All sensitive capabilities (`scripts`, `network`, `remote_content`, `camera`,
`microphone`, `sensors`, `storage`, `ai`, `external_handoff`) default to off.
Inline scripts run in a sandboxed worker and require `capabilities="scripts"`
(or legacy `allow-client-scripts`). To display remote models only, use the
viewer-only build with `capabilities="viewer"`:

```html
<script src="https://cdn.jsdelivr.net/npm/three-live/dist/three-live-viewer.min.js"></script>
<three-live capabilities="viewer" src="model.glb" camera-controls auto-rotate></three-live>
```

## Entry Points & Bundles

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| npm Import | Script Bundle | Contents |
| :--- | :--- | :--- |
| `three-live` | `dist/three-live.min.js` | Standard: `<three-live>` (`ThreeJsView`) + sandboxed `<script type="text/three">` + `InstancedMesh` + `KHR_interactivity` compiler + AR/USDZ packager |
| `three-live/viewer` | `dist/three-live-viewer.min.js` | Viewer only: `.glb` / `.usdz` display, PBR, orbit controls, animation, AR handoff |
| `three-live/sandbox` | `dist/three-live-sandbox.min.js` | Renderer-independent Worker/iframe sandbox for any Three.js app (`ThreeLiveSandbox`, `compileToThree`, `ThreeInteractivityRuntime`) |
| `three-live/sandbox/edits` | `dist/three-live-sandbox-edits.min.js` | Constraint-graded sub-node editing (`editSandboxedNode`) for `three-live/sandbox` |
| `three-live/sandbox/ai` | `dist/three-live-sandbox-ai.min.js` | Bring-your-own-LLM editing (`createAIEditableSession`) for `three-live/sandbox` |
| `three-live/r3f` | `dist/three-live-r3f.min.js` | React Three Fiber adapter (`useSandboxedScene`, `<SandboxedScene>`) |
| `three-live/sandbox-engine.min.js` | `dist/three-live-sandbox-engine.min.js` | Headless authoring engine loaded inside the sandbox Worker via `engineSrc` |
| `three-live/studio` | `dist/three-live-studio.min.js` | Add-on: `KHR_interactivity` VM, `lod` (`THREE.LOD` / `MSFT_lod`), 3D hotspots, solid section caps |
| `three-live/cad` | `dist/three-live-cad.min.js` | Add-on: 2D `Path`/`Shape`, `ExtrudeGeometry`, `SweepGeometry`, `HelixGeometry`, `LoftGeometry`, `PatternInstancer`, 3D `CSG` Booleans, stroke-font `TextGeometry` |
| `three-live/kits/<domain>` | `dist/three-live-kit-<domain>.min.js` | A la carte domain kits (`mechanical`, `architecture`, `industrial`, `science`, `interior`) usable in `<three-live>` or vanilla Three.js; or all five via `three-live/kits` (`dist/three-live-kits.min.js`) |
| `three-live/procedural` | `dist/three-live-procedural.min.js` | Add-on: `Box3`/`Sphere`, `CanvasTexture`, `Noise`, `ProceduralTexture`, `Sprite`, 2D curves, scene helpers |
| `three-live/animation` | `dist/three-live-animation.min.js` | Add-on: two-bone/FABRIK `IKSolver` (skinning, morph targets, and keyframe cross-fading are native in `ThreeJsView`) |
| `three-live/ai` | `dist/three-live-ai.min.js` | Add-on: bring-your-own-LLM scene editing (`editScene()`, `compileFromImage()`, `undoEdit()`), Tap & Speak / Talk-to-Select, and AI PBR texture packs |
| `three-live/edits` | `dist/three-live-edits.min.js` | A la carte host add-on: targeted glTF sub-node replacement, geometric/material constraint grading, and staging/undo |
| `three-live/walkthrough` | `dist/three-live-walkthrough.min.js` | A la carte host add-on: first-person walkthrough navigation, collision, and interactive doors/elevators |
| `three-live/bookmarks` | `dist/three-live-bookmarks.min.js` | A la carte host add-on: mode-aware camera bookmarks (`threeLive.bookmarks`), `[`/`]` stepping, and collapsible `Views` popover (`bookmarks-ui`) |
| `three-live/lighting` | `dist/three-live-lighting.min.js` | A la carte add-on: cross-platform vertex AO baking (`THREE.AOBaker`), procedural daylight/moods/fog, adaptive exposure, per-room reflection probes (`extras.xr.reflectionProbes`), and `MOZ_lightmap` |
| `three-live/layers` | `dist/three-live-layers.min.js` | A la carte host add-on: named layer discovery, visibility toggling, and soloing |
| `three-live/section` | `dist/three-live-section.min.js` | A la carte host add-on: section-plane controller and UI overlay |
| `three-live/prefabs` | `dist/three-live-prefabs.min.js` | Experimental, separate from `<three-live>`: `PrefabView` draws many copies of a few GLB models |
| `three-live/tsl` | `dist/three-live-tsl.min.js` | Add-on: loop-free `THREE.TSL` & `MeshStandardNodeMaterial` shader compiler (`extras.tsl` → GLSL/WGSL/USDZ) |
| `three-live/full` | `dist/three-live-full.min.js` | Standard + engine plugins (`studio`, `cad`, `procedural`, `animation`, `ai`, `tsl`; domain kits and a la carte host add-ons loaded separately) |
| `three-live/compiler-bundle` | `dist/three-live-compiler-bundle.min.js` | Self-contained host-JS compiler bundle (`ThreeEngine.{compileToGLB, compileToUSDZ, glbToUSDZ}`) for apps embedding their own JS engine |
<!-- mdformat on -->

ES module and CommonJS builds are available through the package `exports`.

## Documentation

See the [project README](https://github.com/google/three-live#readme) and
[docs](https://github.com/google/three-live/tree/main/docs).

## License

Apache 2.0.
