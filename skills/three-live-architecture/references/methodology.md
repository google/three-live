# Repeatable CD-to-3D Architectural Modeling & Verification Playbook

> **Project-agnostic, zero-engine-change workflow** for turning Architectural Construction Documents (PDF drawing sets or CAD sheets) into dimension-accurate, walkthrough-valid `three-live` 3D models — and **mechanically catching drawing discrepancies before styling or deployment**.

For the lightweight default Studio/API workflow, see [SKILL.md](../SKILL.md). For optional desktop/container CLI commands (Poppler, ImageMagick, headless Chrome, dual Web + DCC export), see [offline-cad-pipeline.md](offline-cad-pipeline.md). For optional Gate 5b baked custom PBR overrides, see [custom-pbr.md](custom-pbr.md).

---

## Why This Exists (The 12 Failure Modes Perspective QA Misses)

Photorealistic perspective renders verify materials, lighting, and reflections, **not** architectural fidelity. On a multi-sheet building drawing set, perspective QA reliably lets twelve defect classes slip through:

| # | Defect Class | Why It Happens | Gate That Catches It |
|---|---|---|---|
| 1 | **Walls with no door opening** (sealed rooms / blocked doorways) | Omitted `openings[]` entry, or a second wall/slab spans across a doorway. | **Gate 3** (door-schedule parity, room-connectivity BFS, open-door raycast) + **Gate 4** (plan overlay) |
| 2 | **Walls in the wrong place** | Eyeballing rasterized PDFs instead of extracting vector linework & closing dimension chains. | **Gate 1** (vector PDF extraction + closed chains) + **Gate 3** (cut-segment check) + **Gate 4** (plan overlay) |
| 3 | **Pocket / swing doors opening the wrong way** | Wall-relative `slideSide: 'left'\|'right'` flips whenever a wall is authored `end → start`; no cavity check. | **Gate 2** (`THREE.Architecture.resolveDoorOrientation` + `THREE.Architecture.checkPocketCavity`) + **Gate 3** (real `extras.door` / `KHR_interactivity` cavity & direction audit) + **Gate 4** (annotated arrow overlay) |
| 4 | **Stairs contradicting detail drawings** | Summarizing stairs from high-level plan notes instead of reading stair enlargements & sections. | **Gate 1** (explicit stair section profile) + **Gate 3** (riser/tread/ΔFFE/headroom check) + **Gate 4** (1:1 stair section overlay) |
| 5 | **Light coves built as dropped lips instead of recessed pockets** | Building a flat wall-to-wall ceiling slab, then hanging a box downward (`yClg - h .. yClg`). | **Gate 2** (`THREE.Architecture.createCeilingGroup` with `plenumTopY`) + **Gate 3** (polarity & upward-cavity check) + **Gate 4** (elevation-colored RCP + 1:10 cove section overlay) |
| 6 | **Hallucinated fixtures (e.g., invented recessed-light grids)** | Adding "typical" ceiling can grids or extra sconces not drawn on the RCP. | **Gate 1** (symbol-by-symbol RCP inventory) + **Gate 2** (`CDHelpers.placeVerifiedFixtures`) + **Gate 3** (1:1 fixture match; **zero unlisted ceiling fixtures**) + **Gate 4** (RCP overlay) |
| 7 | **Unchecked detail drawings (stairs, baths, kitchens, closets)** | Never rendering 1:1 orthographic interior elevations registered over detail sheets. | **Gate 4** (mandatory ortho triptych `SHEET \| MODEL \| OVERLAY` for **every** interior elevation & detail sheet) |
| 8 | **Wall-to-floor / wall-to-ceiling / wall-to-wall join gaps** | Floating wall base above recessed slab, ceiling gap below roof deck, slab edge stopping short of wall face, or unclosed L/T wall corner. | **Gate 2** (`CDHelpers.seatWallVertically` + shared datums) + **Gate 3** (vertical & horizontal boundary gap probe) + **Gate 4** (section/elevation cuts + daylight-leak check) |
| 9 | **Drifted / invented furniture arrangements** | Hiding `Furnishings` during plan overlays and staging rooms from memory instead of matching the dashed furniture layout on design/floor plans. | **Gate 1** (`furniture[]` footprint extraction) + **Gate 3** (`FURNITURE_PLAN` occupancy, unlisted-cluster & door-swing clearance audit) + **Gate 4** (`plan_<level>_furniture.svg` blue-over-gray plan overlay) |
| 10 | **Wrong solar orientation (`northYawDeg = 0`) or missing coordinates** | Leaving `northYawDeg = 0` instead of solving the North arrow / surveyor bearing for the model's world axes, or omitting latitude/longitude. | **Gate 0** (North-arrow → `siteSolar.northYawDeg` derivation) + **Gate 3** (`SITE_SOLAR` check against `studio.json`, viewer HTML, or GLB `extras.xr.solar`) |
| 11 | **Wrong site grading, contours, retaining walls & exterior stair landings** | Eyeballing slopes instead of extracting survey contours & retaining-wall polylines — yielding detached walls, railings crossing stair exits, or terrain poking through slabs. | **Gate 1** (`siteGrading` vector extraction) + **Gate 3** (`SITE_GRADING` spot grades, terraces, wall retention/drop/rail, exterior stair exit obstruction) + **Gate 4** (`site_plan.svg` contour overlay & full-lot `siteSection` overlay) |
| 12 | **Incorrect landscaping, deck cutouts, fences, gates & tree survey** | Approximating decks without tree cutouts, running fences into `"NO FENCE"` zones, omitting preserved survey trees, or keeping removed trees. | **Gate 1** (`siteLandscape` extraction) + **Gate 3** (`SITE_LANDSCAPE` hardscape, excluded zones, fence seating/height, gates, tree survey & deck collision, exterior lights) + **Gate 4** (`site_plan.svg` overlaid on Site / Finish / Landscape plans) |

---

## Core Rule: Graybox Verification Before Styling

```text
Gate 0: Sheet Inventory & Calibration
   ↓
Gate 1: Vector Extraction → cd_manifest.json (zero eyeball, closed chains, RCP inventory)
   ↓
Gate 2: Graybox Authoring (world-space door orientation, plenum-first coves, seated datums)
   ↓
Gate 3: scripts/core/audit_glb.mjs (Checks 1–9 = 0 FAIL on graybox;  ◄── loop until 100% green
        all 13 checks = 0 FAIL on final furnished/site GLB)
   ↓
Gate 4: 1:1 Ortho Overlays vs EVERY CD Sheet (Plans, RCPs,           ◄── loop until 100% green
        Elevations, Sections, Stairs, Coves, Kitchens, Baths, Closets)
   ↓
Gate 5a: Finish-Category Mapping (from drawings + neutral defaults), Furnishings,
         Landscaping, Lighting, Mirrors, Curated Bookmarks, Studio QA & Walkthrough
   ↓
Gate 5b: (Optional) Custom PBR Material Upgrades Baked into GLB → references/custom-pbr.md
```

**Hard stop:** Do **not** author PBR materials, furnishings, landscaping, or mood lighting until **Gates 3 and 4 pass with zero open geometric discrepancies** on the graybox (and re-run Gates 3–4 after adding millwork, lighting fixtures, and final polish).

---

## Toolkit Contents

| File | Purpose | Dependencies |
|---|---|---|
| `references/methodology.md` | This 6-gate / 13-check playbook + copyable sign-off checklist. | None |
| `references/manifest.schema.json` | Annotated, project-agnostic JSON contract template (`cd_manifest.json`). | None |
| `references/offline-cad-pipeline.md` | Profile B CLI recipes and dual Web + DCC GLB export. | None |
| `references/custom-pbr.md` | Optional Gate 5b baked `THREE.DataTexture` / swatch PBR rules. | None |
| `scripts/core/cd_helpers.js` | Slim Node + Boa helpers (`assertClosedChain`, `seatWallVertically`, `placeVerifiedFixtures`, plus `checkPocketCavity` delegating to native `THREE.Architecture.checkPocketCavity` when loaded). | Pure JS |
| `scripts/core/audit_glb.mjs` | Automated 13-check GLB architectural auditor (1–9 structural/MEP on graybox + 10–13 furniture & site/solar on final GLB) + pure-SVG plan / RCP / furniture / section / site cutter. Supports `--auto` and `--manifest`, `EXT_meshopt_compression`, `KHR_mesh_quantization`, and `EXT_mesh_gpu_instancing`. | Node 18+ (+ `meshopt_decoder.mjs` for meshopt GLBs) |
| `scripts/desktop/extract_pdf_vectors.py` | Rasterizes CD PDF sheets at target DPI, parses exact vector SVG linework + text bounding boxes, extracts dimension strings & schedules, and fits 2-point PDF→world affine transforms. | Python 3 stdlib + Poppler |
| `scripts/desktop/render_ortho_elevations.py` | Headless Chrome/Chromium `THREE.OrthographicCamera` + 6-plane clipping-box renderer for standalone `three-live` HTML (plans, RCP heatmaps, exterior & interior elevations, sections, cove details). | Python 3 + Chrome/Chromium (`CHROME_BIN`) |
| `scripts/desktop/overlay_on_sheet.py` | 2-point affine compositor aligning any SVG cut or ortho PNG onto a rasterized CD PDF sheet (`CD SHEET \| 3D MODEL \| OVERLAY` triptych + edge-overlap metrics). | Python 3 + ImageMagick (`magick`/`convert`) |

> **Workspace rule:** Keep the skill scripts and the project's `docs/cd_manifest.json` (plus `studio.json`) in version control. Always write generated PNGs, SVGs, vector dumps, and audit reports to a local cache directory (e.g., `~/.cache/<project>/cd_audit/`), never into the source repository.

---

## Gate-by-Gate Execution Procedure

### Gate 0 — Complete Drawing-Set Inventory (Zero Skipped Sheets)
List **every** sheet in the PDF set and classify it into `sheets[]` in `cd_manifest.json`:
- **Site & grading:** survey, site plan, landscape plan, lighting/fence plan.
- **Floor plans:** foundation, every floor level (`F1`, `F2`, ...), roof plan, plus **enlarged plans** (stairs, kitchens, baths).
- **Reflected Ceiling Plans (RCP):** every floor level + **fixture / lighting schedule** (every symbol counted).
- **Exterior elevations:** all 4 cardinal sides (note Rev clouds / latest revision date).
- **Building sections:** all longitudinal & transverse sections (exact floor-to-floor, ceiling height, joist plenum depth, roof assembly).
- **Detail sheets (never skip):** stair plans/sections/riser/tread/handrail details; ceiling light cove / window head / curtain pocket details; roof fascia / parapet / gutter / skylight details; fence / gate / railing / threshold details.
- **Interior elevations (every wall):** every kitchen wall + island, every bath/powder wall (vanities, mirrors, shower glass, tile, niches, plumbing), every closet organizer elevation, and stairwell/hallway millwork.
- **Schedules & finish legends:** door, window, plumbing/appliance, lighting/RCP, and **finish/material schedules** (note where absent so Gate 5a applies neutral defaults).

Declare the **single coordinate datum & site solar orientation** up front:
- Right-handed meters (e.g., `+X = East`, `-X = West`, `-Z = North`, `+Z = South`, `Y = 0 = F1 FFE`).
- **Derive `northYawDeg` from the North arrow & surveyor bearing:** `three-live` maps True North (`az = 0°`) to `(sin(northYawDeg), -cos(northYawDeg))` where `-Z = 0°`, `+X = 90°`, `+Z = 180°`, `-X = 270°`. Compute `northYawDeg = ((worldAxisAngleDeg - surveyBearingAzimuthDeg) % 360 + 360) % 360` and visually verify against the drawn North arrow.
- Record `siteSolar: { latitudeDeg, longitudeDeg, northYawDeg, frontBearing, worldFrontAxis, studioConfigPath, sheetRef }` in `cd_manifest.json` (or `viewerHtmlPath` for a standalone HTML wrapper).
- Confirm **latest revision precedence** and record `source` on any explicit owner override. Check earlier design sets for furniture layouts if construction reference plans omit them.

### Gate 1 — Vector Extraction → `cd_manifest.json`
1. **Rasterize every sheet** to PNG (200 DPI for full plans/elevations, 300 DPI for details & interior elevations) using `scripts/desktop/extract_pdf_vectors.py` (see [offline-cad-pipeline.md](offline-cad-pipeline.md)).
2. **Extract exact vector linework + text** on every dimensioned plan, RCP, section, stair detail, and interior elevation. For scanned/raster-only sheets, record `"vectorSource": false` and derive dimensions from printed strings, closing all chains and verifying with Gate 4 overlays.
3. **Register each sheet with 2 longest-diagonal control points** (`p0`, `p1`: sheet pixel `[px, py] ↔ world [u, v]`) so registration error stays `< 1 px`.
4. **Author `cd_manifest.json`** matching [manifest.schema.json](manifest.schema.json):
   - **`dimensionChains[]`**: At least 2 full-width E–W chains and 2 full-depth N–S chains per floor, plus the full vertical datum stack. Every chain must close within `±6.4 mm` (`±0.25"`).
   - **`walls[]`**: Start/end `[x, z]` in world meters, exact thickness, `yBot`, `yTop`, `openings[]`, and `sheetRef`.
   - **`doors[]`**: Every door schedule tag with `operation` (`'pocket' | 'swing' | 'bypass' | 'sliding' | 'fixed'`), world-space `slideToward` / `swingToward`, `hostWall`, `width`, `height`, `headY`, and `sheetRef`.
   - **`rooms[]`**: Every enclosed space (including baths, closets, mechanical, laundry, garage, pantry) with interior `seedXZ`, `level`, `mustBeReachable`, and optional `mustNotConnectTo` across fire/party walls.
   - **`ceilingCoves[]`**: Every cove with `polarity: "recessed" | "dropped"`, `hostCeilingY`, `pocketTopY`, `rectXZ`, and `detailRef`.
   - **`fixtures[]`**: Set `"noUnlistedCeilingFixtures": true`. Record **only** fixtures drawn on the RCP (`tag`, `type`, `pos`, `sheetRef`, `count`). Never invent filler recessed-can grids; use geometry-free `PointLight` tagged `userData.xr.auditFill = true` for invisible night fill.
   - **`stairs[]`**: Every detail-sheet dimension (`flights[]`, `risers`, `riserH`, `treadD`, `width`, `underside`, `landings[]`, `handrailWorldSide`, `minHeadroom`, `detailRef`).
   - **`interiorElevations[]` & `sections[]`**: One entry per interior elevation callout plus longitudinal/transverse building sections, stair cuts, and 1:10 cove details.
   - **`furniture[]`**, **`siteGrading`**, and **`siteLandscape`**: Extract whenever the drawing set includes furniture plans, surveys, grading sections, or landscape plans.

### Gate 2 — Bug-Preventing Graybox Authoring Rules

Use native `THREE.Architecture` helpers paired with `scripts/core/cd_helpers.js` (pure JS, Node + Boa compatible) so defective geometry fails at compile time:

1. **Close dimension chains in code** via `CDHelpers.assertClosedChain(...)`.
2. **Never pass raw wall-relative `slideSide` or `swingDirection`** — compute them from world-space intent via `THREE.Architecture.resolveDoorOrientation(wall.start, wall.end, { hingeToward, swingToward, slideToward })`, and validate pocket-door host wall length, thickness, and overlap against adjacent openings with `THREE.Architecture.checkPocketCavity(...)`.
3. **Cut recessed coves upward** via `THREE.Architecture.createCeilingGroup` / `createRecessedCove` with `plenumTopY` and `shelfLift >= 0` (never hang a dropped box below `yClg`).
4. **Validate stairs** via `THREE.Architecture.codeStairSpec(...)` and cross-check against `manifest.stairs[]`.
5. **Watertight wall/floor/ceiling joins:** Seat interior partitions with `CDHelpers.seatWallVertically(name, floorTopY, ceilingBotY, 0.003)` (2–5 mm embed, zero air gaps). Extend floor slabs to at least exterior wall centerlines, wrap stairwell cutouts with continuous vertical fascia, and let `buildWallNetwork` miter shared endpoints (extending any separate wall to the host wall centerline).
6. **Gate every fixture with a `sheetRef`** via `CDHelpers.placeVerifiedFixtures(RCP_FIXTURES, placeFn)`.
7. **Keep glazing shadow-free:** `createWindowGroup` and `createDoorGroup` split transparent glazing onto a dedicated `*_glass` child (`castShadow = false, receiveShadow = false`) automatically across Web, iOS, and Android. For custom/raw glass meshes, set `castShadow = false` directly and keep glass separate from opaque frame groups.
8. **Audit both unbatched and batched GLBs:** Use `--batch-static=off` for per-mesh debugging and re-run on the final `--batch-static=merge --compress meshopt` GLB before sign-off.
9. **Separate indoor and outdoor wall faces:** On exterior-envelope walls (including custom box/porthole surrounds), set distinct per-wall string slot keys `frontMaterial` and `backMaterial` (plus `returnSplit: 0.5` to split opening jambs/sills/barrels at the glazing plane) on `options.walls[i]` in `buildWallNetwork(options, materials)` with an explicit `trim` or `default` entry in `materials`, pass `[frontMat, backMat, edgeMat]` to `new THREE.Mesh(wallGeom, ...)` for standalone `WallGeometry` (which has no `returnSplit`), or split outer/inner wythe meshes so exterior and interior faces stay on separate materials and lightmap atlases.

### Gate 3 — Automated GLB Contract Audit (`scripts/core/audit_glb.mjs`)

Run `--auto` for zero-manifest discovery or `--manifest docs/cd_manifest.json --studio-config studio.json` for strict CI (exits non-zero on `FAIL`).

**The 13 Automated Checks:**
1. **`DIM_CHAIN`** — Closed dimension-chain sums (`tol = 6.4 mm / 0.25"`).
2. **`WALL_PLACE`** — Sliced wall segments at `FFE + 1.2 m` vs declared `walls[]` (normal offset + coverage + unexpected extra walls, `tol = 13 mm`). Also emits a `WARN` (`id: "<wallId>:material"`) when an `exterior: true` wall shares the same material (or omitted default material) on both indoor and outdoor faces.
3. **`DOOR_OPENING`** — Schedule parity + open-state horizontal raycast through every doorway (`0` blocking non-door wall triangles).
4. **`ROOM_CONNECT`** — 2D `5 cm` occupancy-grid BFS from entry doors & stairs (`0` unreachable declared rooms, `0` unexpected sealed interior voids `> 0.4 m²`, party-wall separation).
5. **`DOOR_MOTION`** — Inspects `node.extras.door` (and `KHR_interactivity`) in world space: pocket swept box inside solid host wall (`coverage ≥ 75–80%`), no overlap with adjacent openings/wall ends, slide vector matches `slideToward` (`dot ≥ 0.95`), swing quadrant matches `swingToward`.
6. **`COVE_POLARITY`** — Vertical sampling at every cove: `recessed` fails if solid geometry hangs below `hostCeilingY - 2 mm` or a flat ceiling blocks upward clearance; `dropped` checks `soffitBottomY ± 6 mm`.
7. **`RCP_FIXTURES`** — Extracts fixture meshes (expanding `EXT_mesh_gpu_instancing`) + `xr.lighting` emitters + punctual lights; matches 1:1 to `manifest.fixtures[]` and fails on unlisted ceiling fixtures when `noUnlistedCeilingFixtures: true`.
8. **`STAIR_DETAIL`** — Samples stair triangles along each flight centerline: tread count, uniform riser height (`sum == ΔFFE ± 6–8 mm`), landing elevations, and vertical headroom (`≥ 2.032 m / 6'-8"`).
9. **`JOIN_GAPS`** — Probes wall-to-floor (`> 2–3 mm`), wall-to-ceiling (`> 2–3 mm`), floor-to-wall perimeter, and wall-to-wall hairline corner gaps (`3–100 mm`).
10. **`FURNITURE_PLAN`** *(after Gate 5a furnishings)* — 6 cm XZ occupancy grid for `Furnishings`-layer geometry (`FFE + 5 cm .. +1.35 m`): verifies declared footprints, flags large unlisted clusters (`≥ 0.50 m²`), and checks swing-door clearance.
11. **`SITE_SOLAR`** — Reads `studio.json` (`viewer.solar` / `solar`), a standalone `<three-live>` viewer HTML, or GLB `extras.xr.solar` and verifies `northYawDeg` (`±2°`), `latitude` (`±0.5°`), `longitude` (`±0.5°`), and `tzOffsetHours` (accepting Studio's local-timezone default when omitted in `studio.json` or GLB metadata).
12. **`SITE_GRADING`** *(after landscaping/grading)* — Spot elevations, terrace flatness, retaining-wall presence/soil retention/guardrails, exterior stair steps & exit clearance, and interior slab excavation (`0` terrain pokethroughs).
13. **`SITE_LANDSCAPE`** *(after landscaping)* — Hardscape footprints, excluded zones (deck tree cutouts, `"NO FENCE"`), fence seating/height, gates, tree survey (`preserve`/`remove`/no trunk-through-deck), and exterior `siteLights[]`.

**Generated visual diagnostics (in `--out`):** `audit_report.json`, `audit_report.md`, `plan_<level>.svg`, `plan_<level>_furniture.svg`, `rcp_<level>.svg`, `site_plan.svg`, and `section_<name>.svg`.

**Exit criterion:** `FAIL = 0` across all 13 checks (checks 1–9 on graybox; checks 1–13 on final furnished & landscaped production GLB).

### Gate 4 — Mandatory 1:1 Orthographic Overlay Diffs (Profile B)

Automated checks verify manifest conformance; visual overlays against source PDF sheets verify the manifest matches the drawing. Run `render_ortho_elevations.py` and `overlay_on_sheet.py` (commands in [offline-cad-pipeline.md](offline-cad-pipeline.md)) and inspect **every** emitted triptych:
- Every floor plan, RCP (elevation heatmap + fixtures), all 4 exterior elevations, building sections & stair details, 1:10 cove/key details, **every** interior elevation (kitchens, baths, closets, hallways), furniture plan overlays (`--mode furniture`), and site/grading/landscape overlays (`--mode site` + full-lot `includeSite` sections).
- Fix any offset `> 13 mm` (walls) or `> 25 mm` (fixtures/millwork), flipped arrow, wrong cove polarity, unlisted fixture, gap, or grading/landscape discrepancy and re-overlay.

### Gate 5a — Finish Mapping, Furnishings, Landscaping, Lighting, Bookmarks & QA

Only after Gates 3 & 4 are green:
1. **Map finishes against drawings:** Compare the finish schedule, legend, and callouts against exterior, interior, and site categories. Use semantic names and stock zero-knob `THREE.ProceduralTexture` presets (neutral generic defaults where unspecified; put custom regexes in `manifest.layerRoles`).
2. **Add site context, furnishings & solar config:** Tag wide terrain skirts, streets, and distant off-parcel trees with `userData.boundsIgnore = true` and `userData.xr.boundsIgnore = true`. Set `studio.json` `viewer.solar` (`latitude`, `longitude`, `northYawDeg`; omit `date`/`timeOfDay`/`tzOffsetHours` so Studio defaults to today, noon, and local timezone).
3. **Curated bookmarks (`scene.userData.threeLive.bookmarks`):** 6–10 concise views (2–3 `mode: 'orbit'` exterior/plan + hero `mode: 'walk'` rooms); `pitchDeg: 0` level verticals unless shooting stairs/vaults/aerials; interior `eye` `1.2–1.35 m` AFF, exterior `1.5–1.7 m`; `≥ 0.4 m` off backing walls; **overwrite in place by `name`** when iterating.
4. **Re-run Gate 3 on the final production GLB** (`0 FAIL` across all 13 checks) and re-inspect updated overlays.
5. **Interactive QA:** Verify Daylight/Golden/Dusk/Night moods, true-north shadows & interior sunbeams, door-by-door interactive opening, walkable navigation (`userData.walkable = true`), `planarMirror` reflections, `0` console errors, and `three-live-cli validate` (`0` errors / `0` `TL210` / `0` `TL211`).

### Gate 5b — Optional Project-Specific Custom PBR

See [references/custom-pbr.md](custom-pbr.md).

---

## Copyable Per-Project Sign-Off Checklist

```markdown
## CD-to-3D Verification Sign-Off — <Project Name>
- [ ] **Gate 0**: All ___ sheets inventoried; revision: ___________; `siteSolar.northYawDeg = ___°` verified
- [ ] **Gate 1**: `cd_manifest.json` created; all dimension chains close (≤ 6.4 mm); `noUnlistedCeilingFixtures: true`
- [ ] **Gate 2**: Doors use `resolveDoorOrientation` + `checkPocketCavity`; recessed coves use `createCeilingGroup` (`plenumTopY`); glass has `castShadow = false`
- [ ] **Gate 3 (`scripts/core/audit_glb.mjs` — all 13 checks)**:
  - [ ] `DIM_CHAIN` | `WALL_PLACE` | `DOOR_OPENING` | `ROOM_CONNECT`: 0 FAIL
  - [ ] `DOOR_MOTION` | `COVE_POLARITY` | `RCP_FIXTURES` | `STAIR_DETAIL` | `JOIN_GAPS`: 0 FAIL
  - [ ] `FURNITURE_PLAN` | `SITE_SOLAR` | `SITE_GRADING` | `SITE_LANDSCAPE`: 0 FAIL
- [ ] **Gate 4 (1:1 Ortho Overlays — Profile B)**: Floor plans, RCPs, 4 exterior elevations, sections/stairs, 1:10 cove details, all interior elevations, furniture plans, and site/grading/landscape overlays inspected & signed off
- [ ] **Gate 5a**: Finishes matched to drawings; production GLB re-audited (0 FAIL); 6–10 curated bookmarks framed in place; solar/sunbeam/Walk/door QA clean; `0` console errors
- [ ] **Gate 5b (optional)**: Custom PBR baked into GLB (`--texture-format jpeg --texture-quality 85`) and verified
```
