---
name: three-live-architecture
description: >-
  Builds dimension-accurate, interactive 3D buildings (houses, ADUs, remodels,
  apartments, offices) from 2D architectural drawings, images, or PDFs using
  <three-live> kits and Studio, and optionally verifies floor plans, RCPs,
  elevations, stairs, light coves, furniture, and site grading against source
  sheets. Use when turning floor plans, site/landscape plans, permit sets, or
  construction drawings into <three-live> 3D models, auditing architectural
  GLBs for CAD fidelity, or configuring solar-accurate architectural scenes.
  Don't use for generic non-building <three-live> scenes (use
  three-live-authoring).
---

# Architectural 3D Models from Drawings (`three-live`)

Turn 2D architectural drawings (floor plans, elevations, sections, images, or PDF sets) into parametric, interactive `<three-live>` 3D buildings.

- **Default (Profile A — this file):** Zero desktop CLI dependencies. Works in Three-Live Studio (Direct API or Bridge), `three-live-cli`, and any coding agent.
- **Strict Offline CD Pipeline (Profile B — optional):** For multi-sheet permit/CD PDFs with 1:1 raster/vector overlay diffing, see [references/offline-cad-pipeline.md](references/offline-cad-pipeline.md), [references/methodology.md](references/methodology.md) (6 gates, 13 checks), and [references/manifest.schema.json](references/manifest.schema.json).
- **Custom Baked PBR (optional):** See [references/custom-pbr.md](references/custom-pbr.md).
- Pair with `three-live-authoring` for `<three-live>` element, capability, kit, and sandbox rules.

---

## 1. Core 4-Step Loop (Profile A)

1. **Extract datum & plan first:** Establish right-handed meters (`Y = 0` = Level 1 FFE; default `+X = East`, `-Z = North`), floor-to-ceiling / plenum heights, overall footprint, room dimensions, every door/window (size, sill, operation, world-space swing/slide direction), and the North arrow (`northYawDeg`). Keep shared constants at the top of the scene (or in `src/dimensions.js` for multi-file projects).
2. **Build parametric graybox with native kits:**
   - Walls & openings: `THREE.Architecture.buildWallNetwork(options, materials)` / `WallNetworkGeometry` (auto-mitered L/T corners; keep `userData.openings`). On exterior walls, set distinct per-wall string slot keys `frontMaterial` and `backMaterial` (plus `returnSplit: 0.5` or `returnMaterial`) on `options.walls[i]` paired with a `materials` map (`{ ext, int, trim }` or `{ ext, int, default: int }` so caps/trim do not fall back to exterior cladding).
   - Slabs, roofs, stairs: `SlabGeometry`, `RoofGeometry`, `StaircaseGeometry`, and `codeStairSpec` for code-compliant rise/run.
   - Doors & windows: `createDoorGroup` / `createWindowGroup` with `resolveDoorOrientation(wallStart, wallEnd, { hingeToward, swingToward, slideToward })` and `checkPocketCavity(...)` (mixed opaque/transparent glazing is split onto a shadow-free `*_glass` child automatically).
   - Recessed ceiling coves & trays: `createCeilingGroup` / `createRecessedCove` (recess upward into the plenum with `plenumTopY` / `shelfLift >= 0`).
   - Verify the graybox structure before styling: run `three-live-cli validate` and (when Node 18+ is available) `node skills/three-live-architecture/scripts/core/audit_glb.mjs --glb <out.glb> --auto --out /tmp/cd_audit` (or `--manifest cd_manifest.json` for all 13 checks).
3. **Map finishes, fixtures & curated views:** Assign semantic material names using zero-knob `THREE.ProceduralTexture` presets (matching finishes actually called out on the drawings; neutral defaults where unspecified). Add only fixtures visible on the drawings, clean layers (`Floor 1`, `Floor 2`, `Roof`, `Interiors`, `Furnishings`, `Lighting`, `Site & Ground`), `userData.walkable = true` on walkable floors/decks, and curated bookmarks.
4. **Configure Studio & iterate:** Put project solar/camera defaults in `studio.json` (or `scene.userData.xr.solar` + `scene.userData.threeLive.bookmarks` for standalone `.js`/`.glb`), validate with zero errors (`0` `TL210`/`TL211`), and re-audit after edits. For a complete working reference, see [examples/architecture/pacific-adu/](../../examples/architecture/pacific-adu/).

---

## 2. Non-Negotiable Authoring Guardrails

1. **Derive `northYawDeg` from the North arrow:** `three-live` maps True North (`az = 0°`) to `(sin(northYawDeg), -cos(northYawDeg))` (`-Z = 0°`, `+X = 90°`, `+Z = 180°`, `-X = 270°`). Compute `((worldFrontAngleDeg - surveyFrontAzimuthDeg) % 360 + 360) % 360` and verify against the sheet's drawn arrow instead of assuming `0°`.
2. **Close dimension chains:** Every full-width E–W, N–S, and vertical datum stack must sum to the overall dimension within `≤ 6.4 mm` (`0.25"`). Use `CDHelpers.assertClosedChain` when checking modular constants.
3. **Never hardcode raw wall-relative `slideSide` or `swingDirection`:** Reversing `wall.start → wall.end` silently flips doors. Always derive orientation in world space via `THREE.Architecture.resolveDoorOrientation(...)`, and verify pocket-door cavity length, thickness, and clearance against adjacent openings with `THREE.Architecture.checkPocketCavity(...)`.
4. **Cut recessed coves upward into the plenum:** Never hang a dropped box below `yClg` for a recessed cove. Use `THREE.Architecture.createCeilingGroup` with `coves` / `plenumTopY` so cutouts recess strictly upward (`yClg .. yClg + depth`).
5. **Zero hallucinated ceiling fixtures:** Place only fixtures shown on the RCP / drawings (never invent recessed-can grids). If night readability needs invisible fill, add a geometry-free `PointLight` tagged `userData.xr.auditFill = true`. Set `noUnlistedCeilingFixtures: true` in `cd_manifest.json` and gate lists with `CDHelpers.placeVerifiedFixtures`.
6. **Watertight joins:** Seat partitions cleanly into subfloors and ceiling undersides (`2–5 mm` embed via `CDHelpers.seatWallVertically`, zero hairline air gaps), extend floor slabs to at least exterior wall centerlines, and wrap stairwell slab cutouts with full-height fascia.
7. **Generic semantic names + `layerRoles`:** Name major meshes and materials by architectural role (`Ext_Cladding`, `Floor_Living`, `Cabinet_Primary`, `Window_W1`, `D1_Entry`, `Ext_Deck`) so `audit_glb.mjs`, click-to-edit selection, and DCC material swaps work reliably. Keep project-specific finish codes or fixture regexes inside `cd_manifest.json`'s `layerRoles`, never in shared tooling.
8. **Match finishes to drawings — never invent brands:** Check exterior, interior, and site categories against the drawing finish schedule and callouts. Use specified finishes where given and clean neutral architectural defaults where unspecified.
9. **No improvised off-parcel buildings; tag wide context `boundsIgnore`:** Do not invent neighboring house boxes from parcel outlines unless requested/dimensioned. Set `userData.boundsIgnore = true` and `userData.xr = { ...xr, boundsIgnore: true }` on wide terrain skirts, streets, and distant trees so camera bounds and the directional sun shadow frustum stay locked on the building.
10. **Transparent glazing must never cast opaque shadows:** `createWindowGroup` and `createDoorGroup` split transparent glazing onto a dedicated `*_glass` child (`castShadow = false, receiveShadow = false`) automatically so frames cast shadows while sunlight passes indoors across Web, iOS, and Android. For custom/raw `WindowGeometry`, `DoorGeometry`, or manual glass meshes, set `castShadow = false` (and keep glass on its own mesh rather than mixed with opaque frame groups).
11. **Separate indoor and outdoor wall materials:** Never paint a solid exterior-envelope wall (or custom circular/porthole opening surround) with a single shared material across both faces. In `buildWallNetwork(options, materials)`, set distinct per-wall string slot keys `frontMaterial` / `backMaterial` plus `returnSplit` (e.g. `0.5`) on `options.walls[i]` and include `trim` or `default` in the `materials` map; for standalone `WallGeometry` (no `returnSplit`), pass `[frontMat, backMat, edgeMat]` to `new THREE.Mesh(wallGeom, ...)`; or split custom envelope boxes into distinct outer and inner wythes so daylight IBL, `ambientOcclusion`, and baked lightmap atlases (`MOZ_lightmap`) never mix sunlit exterior surfaces with dim interiors.

---

## 3. Curated Bookmarks & Studio Configuration

- **Default Orbit framing:** Front-right 3/4 view (`frontTheta + 30°`, nearly level `phi = 82°–88°`, distance `~1.4×` building diagonal, targeting mid-facade height) so vertical edges stay straight.
- **Bookmarks (`scene.userData.threeLive.bookmarks`):** Aim for **6–10 concise views** (2–3 `mode: 'orbit'` exterior/plan + hero `mode: 'walk'` rooms). Keep level verticals (`pitchDeg: 0`), interior `eye` at **`1.2–1.35 m`** AFF, exterior at **`1.5–1.7 m`**, and stay `≥ 0.4 m` clear of backing walls/obstructions. When refining a view, **overwrite in place by `name`** instead of appending duplicates (`"Kitchen 2"`).
- **Self-contained defaults (`scene.userData.threeLive`):** Embed `title`, `subtitle`, `cameraOptions` (`cameraOrbit`, `cameraTarget`, `fieldOfView`, `minFieldOfView`, `maxFieldOfView`, `minCameraOrbit`, `maxCameraOrbit`), and allowlisted `viewer` defaults directly on `scene.userData.threeLive` (alongside `scene.userData.xr.solar` — omitting `date`, `timeOfDay`, and `tzOffsetHours` unless a specific study requires them) so the compiled `.glb` is completely self-contained without needing a `.studio.json` sidecar. Keep `studio.json` (or `<stem>.studio.json` / `?config=`) as an optional higher-precedence override layer (for bridge entry/exports or per-deployment tweaks):

```js
scene.userData.threeLive = {
  title: 'Pacific ADU',
  subtitle: 'San Francisco, CA',
  cameraOptions: {
    cameraOrbit: '30deg 82deg 14m',
    cameraTarget: '0m 1.7m 0m',
    fieldOfView: '38deg',
    minFieldOfView: '12deg',
    maxFieldOfView: '60deg',
  },
  viewer: {
    autoOpenDoors: false,
    iblNeutrality: 0.74,
    toneMapping: 'aces',
    exposure: 'auto',
    ambientOcclusion: 'gtao',
    solar: { latitude: 37.77, longitude: -122.42, northYawDeg: 0 },
  },
};
```

---

## 4. Core Pure-JS / Node Helpers (`scripts/core/`)

| File | Purpose | Dependencies |
|---|---|---|
| `scripts/core/audit_glb.mjs` | 13-check GLB architectural auditor + pure-SVG plan/RCP/furniture/site/section cutter (`--auto` or `--manifest`; reads `studio.json`, viewer HTML, or GLB `extras.xr.solar` for `SITE_SOLAR`). | Node 18+ (+ optional `meshopt_decoder.mjs`) |
| `scripts/core/cd_helpers.js` | Slim Node+Boa helpers (`assertClosedChain`, `seatWallVertically`, `placeVerifiedFixtures`, plus a fallback `checkPocketCavity` that delegates to `THREE.Architecture.checkPocketCavity`). | Pure JS (zero deps) |

Quick audit command (zero desktop browsers or PDF tools):

```bash
three-live-cli convert --limits-profile studio -o /tmp/proj/model.glb scene.js
three-live-cli validate /tmp/proj/model.glb
node skills/three-live-architecture/scripts/core/audit_glb.mjs \
  --glb /tmp/proj/model.glb --manifest cd_manifest.json \
  --studio-config studio.json --out /tmp/proj/audit
```

Keep generated PNGs, SVGs, audit reports, and build artifacts in a local scratch/cache directory (e.g., `/tmp/<proj>/` or `~/.cache/<proj>/`), never inside the source repository.

---

## 5. Progressive Disclosure (Optional References)

- **Strict 6-gate / 13-check CD playbook & sign-off checklist:** [references/methodology.md](references/methodology.md)
- **Offline CAD/PDF extraction, ortho rendering, overlay triptychs & dual Web/DCC export:** [references/offline-cad-pipeline.md](references/offline-cad-pipeline.md)
- **Annotated `cd_manifest.json` schema template:** [references/manifest.schema.json](references/manifest.schema.json)
- **Gate 5b custom baked `THREE.DataTexture` / swatch PBR:** [references/custom-pbr.md](references/custom-pbr.md)
