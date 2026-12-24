# Gate 5b — Optional Project-Specific Custom PBR (Baked into GLB)

After Gate 5a is verified with stock `THREE.ProceduralTexture` presets, upgrade selected finishes **in scene source (`src/custom_pbr.js`) or build-time swatch assets (`textures/`)** so they bake directly into the GLB — never by injecting texture-generation JS into a custom viewer wrapper and never by upstreaming one-off architectural finishes into `three-live`.

**Why scene-side GLB baking beats viewer-side texture JS:**
- Works cleanly with Three-Live Studio and `three-live-cli convert -f html` — zero custom viewer hooks or extra bundlers.
- Full cross-platform and DCC parity — WebGPU, WebGL2, iOS/USDZ, Android, Blender, and Twinmotion render the exact finishes from one GLB.
- Faster client startup on lower-power laptops — zero main-thread Canvas2D synthesis on load.
- Fits comfortably within `--limits-profile studio` (up to `256` textures at `4096×4096`).

---

## 1. Custom Procedural `THREE.DataTexture` Sets (`src/custom_pbr.js`)

Use for architectural patterns specified in a finish schedule that are not covered by stock presets (modular pavers, large-format exterior tiles, composite deck planks, book-matched veneer, fine stucco):

- Emit `THREE.DataTexture(uint8Rgba, W, H, THREE.RGBAFormat)` for `map`, `normalMap`, and `roughnessMap`.
- **glTF packing rules (`three-convert.ts`):**
  - Pack `roughnessMap` as **`R = 255, G = roughnessByte, B = 255, A = 255`** (glTF `metallicRoughnessTexture` multiplies `metallicFactor * B`; setting `B = 255` preserves authored `metalness` while keeping dielectrics at `0`).
  - Set `tex.flipY = true` when writing top-down `y = 0..H-1` pixel buffers (matches `CanvasTexture` orientation).
  - Set `tex.colorSpace = 'srgb'` on albedo maps and `''` (linear) on normal and roughness maps.
  - Read base tints via `mat.color.getHex()` (24-bit sRGB across headless and browser Three.js), then set `mat.color.setHex(0xffffff)` once an albedo `map` is attached (except shared white alpha-cutout masks tinted via `baseColorFactor`).
- **Size and compile-time practices:**
  - **Share `(normalMap, roughnessMap)` per recipe key** across multi-tint materials (fabrics, soil/mulch, concrete, light/dark woods) — only albedo varies with tint, cutting embedded image count ~40%.
  - **2×2 box-downsample noisy organic normals/roughness to `128×128`** (stucco, asphalt, mulch, meadow, concrete) while keeping `256×256` albedo to reduce specular aliasing and PNG size ~4×. Keep `256×256` normals for crisp joint/bevel materials (pavers, deck planks, tiles).
  - Use **`userData.xr.material = { uvSpace: 'world-metric', tileSizeMeters: [u, v], uvOffsetMeters, uvRotationDeg }`** for world-metric box UVs (or run a build-time mesh UV pass before `--batch-static=merge` when per-slab edge anchoring is needed).
  - If the project runs a baked emissive cove-wash pass (`lighting.js`), run `custom_pbr.js` **after** `lighting.js`, copying wash UVs onto `uv1` (`TEXCOORD_1`) before overwriting `uv` (`TEXCOORD_0`).
  - **Engine note:** Pure-JS pixel loops across ~15+ `256×256` textures compile in ~`3 s` under `--engine node`, but can exceed Boa's 30 s default ceiling. Use `--engine node` for heavy procedural Gate 5b modules, or pre-bake swatches to static assets / `--texture-pack` if Boa parity under 30 s is required.

---

## 2. Real Swatch Photos / Manufacturer Samples (`textures/`)

When real material photos or tile/quartz/wood scans are provided:
- Populate a `--texture-pack scene.textures.json` (resolving `userData.xr.material = { prompt, size, seed }` with automatic normal/ORM derivation), or
- Convert local `textures/*.jpg|png` at build time into inline `data:image/jpeg;base64,...` / `data:image/png;base64,...` URIs bound onto `M.*` with `uvSpace: 'world-metric'` and physical `tileSizeMeters`.

---

## 3. Export Flags, Multi-UV & Alpha Cutouts

Build mixed stock + custom Web/mobile GLBs with:

```bash
three-live-cli convert --engine node --limits-profile studio \
  --compress meshopt --batch-static=merge --procedural-textures defer \
  --texture-format jpeg --texture-quality 85 \
  -o ~/.cache/<proj>/build/model.glb scene.js
```

- `--procedural-textures defer` keeps untouched stock presets at `0 B`.
- `--texture-format jpeg --texture-quality 85` encodes opaque albedos as universal core glTF 2.0 JPEG (~8–30 KB each) while preserving alpha, normal, and ORM maps as lossless PNG (prefer over `webp`, which requires `EXT_texture_webp` for ~5% smaller HTML).
- **Multi-UV (`emissiveMap.channel = 1`):** Supported natively — when binding a baked `emissiveMap` (e.g., indirect cove wash) onto `uv1`, set `emissiveMap.channel = 1` in scene source; `three-convert.ts` emits `emissiveTexture.texCoord: 1` cleanly.
- **Alpha cutouts (`alphaTest`):** Set `mat.alphaTest = 0.5` (without `transparent: true`) on foliage/perforated cards to emit standard glTF `alphaMode: 'MASK'` + `alphaCutoff` across Web, Rust, iOS/USDZ, and Android.
