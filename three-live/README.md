# three-live

Lightweight `<three-live>` web component for 3D, AR, and sandboxed procedural
Three.js. Part of [Three-Live](https://github.com/google/three-live).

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

## Bundles

<!-- mdformat off(reason: preserve GFM single-line pipe tables for GitHub) -->
| File | Contents |
| :--- | :--- |
| `dist/three-live-viewer.min.js` | Viewer only: `.glb` / `.usdz` display, PBR, orbit controls, animation, AR handoff |
| `dist/three-live.min.js` | Standard: viewer + sandboxed `<script type="text/three">` + `InstancedMesh` + `KHR_interactivity` compiler |
| `dist/three-live-studio.min.js` | Add-on: PBR Next, HDRI/SH, multi-light `shadow-maps`, `bloom`/`outline`, `KHR_materials_variants`, `EXT_meshopt_compression`, `KHR_interactivity` VM, `lod` (`THREE.LOD` / `MSFT_lod`), hotspots |
| `dist/three-live-cad.min.js` | Add-on: 2D `Path`/`Shape`, `ExtrudeGeometry`, `SweepGeometry`, `HelixGeometry`, `LoftGeometry`, `PatternInstancer`, 3D `CSG` Booleans, stroke-font `TextGeometry` |
| `dist/three-live-kit-<domain>.min.js` | A la carte domain kits (`mechanical`, `architecture`, `industrial`, `science`, `electronics`) or all five in `dist/three-live-kits.min.js` (excluded from `three-live-full`) |
| `dist/three-live-procedural.min.js` | Add-on: `Box3`/`Sphere`, `CanvasTexture`, `Noise`, `ProceduralTexture`, `Sprite`, 2D curves, scene helpers |
| `dist/three-live-animation.min.js` | Add-on: 64-joint skinning, morph targets, keyframe cross-fading, 2-bone/FABRIK `IKSolver` |
| `dist/three-live-ai.min.js` | Add-on: bring-your-own-LLM scene editing (`editScene()`, `compileFromImage()`, `undoEdit()`), Tap & Speak / Talk-to-Select, and AI PBR texture packs |
| `dist/three-live-edits.min.js` | A la carte host add-on (`three-live/edits`): targeted glTF sub-node replacement, geometric/material constraint grading, and staging/undo |
| `dist/three-live-webgpu.min.js` | Add-on: WebGPU `GPURenderBundle` scene accelerator (`renderer="auto\|webgpu\|webgl2"`) |
| `dist/three-live-tsl.min.js` | Add-on: loop-free `THREE.TSL` & `MeshStandardNodeMaterial` shader compiler (`extras.tsl` → GLSL/WGSL/USDZ) |
| `dist/three-live-full.min.js` | Standard + all engine plugins (`studio`, `cad`, `procedural`, `animation`, `ai`, `webgpu`, `tsl`; domain kits loaded separately) |
| `dist/three-live-compiler-bundle.min.js` | Self-contained host-JS compiler bundle (`ThreeEngine.{compileToGLB, compileToUSDZ, glbToUSDZ}`) for apps embedding their own JS engine |
<!-- mdformat on -->

ES module and CommonJS builds are available through the package `exports`.

## Documentation

See the [project README](https://github.com/google/three-live#readme) and
[docs](https://github.com/google/three-live/tree/main/docs).

## License

Apache 2.0.
