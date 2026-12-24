# Profile B — Optional Offline CAD/PDF & Overlay Pipeline

Use this profile on a desktop or Linux/macOS container when working from multi-sheet architectural PDF/CAD sets that require 1:1 visual overlay verification or dual Web + DCC export. The default Studio/API loop in [SKILL.md](../SKILL.md) does **not** require these tools.

---

## 1. Prerequisites

| Tool | Used By | Purpose |
|---|---|---|
| Node.js 18+ | `scripts/core/audit_glb.mjs` | 13-check GLB auditor + pure-SVG cuts |
| Python 3 stdlib | `scripts/desktop/*.py` | PDF parsing, Chrome harness, overlay driver |
| Poppler (`pdftoppm`, `pdftocairo`, `pdftotext`) | `scripts/desktop/extract_pdf_vectors.py` | Rasterize sheets & extract exact CAD vector SVG + text |
| ImageMagick (`magick` or `convert`) | `scripts/desktop/overlay_on_sheet.py` | 2-point affine triptych compositing |
| Chrome / Chromium (`CHROME_BIN`) | `scripts/desktop/render_ortho_elevations.py` | Shaded 1:1 orthographic & 6-plane section-box views |

---

## 2. Gate 1 / 3 / 4 Commands

Write all generated PNGs, SVGs, vector dumps, audit reports, and compiled outputs to a local cache directory (`~/.cache/<proj>/`), never inside the source repository.

```bash
# 1. Rasterize PDF sheets & extract exact CAD vector linework (Gate 1)
python3 skills/three-live-architecture/scripts/desktop/extract_pdf_vectors.py rasterize \
  --pdf /path/to/CDs.pdf --pages 1-30 --dpi 200 --out ~/.cache/<proj>/sheets
python3 skills/three-live-architecture/scripts/desktop/extract_pdf_vectors.py vectors \
  --pdf /path/to/CDs.pdf --page 5 --out ~/.cache/<proj>/vectors/A1.1.json

# 2. Run all 13 automated GLB checks + emit plan/RCP/furniture/site_plan/section SVGs (Gate 3/5)
node skills/three-live-architecture/scripts/core/audit_glb.mjs \
  --glb ~/.cache/<proj>/build/model.glb \
  --manifest docs/cd_manifest.json \
  --studio-config studio.json \
  --out ~/.cache/<proj>/cd_audit/

# 3. Render 1:1 clipped orthographic elevations (exterior, interiors, sections)
#    Tip: for fast zero-GPU elevation/section checks (including `back`/`left` and 6-plane
#    `--section-box minX,minY,minZ,maxX,maxY,maxZ`), you can also run `three-live-cli render`
#    or the `three_live_render` MCP tool (`view: "back"|"left"`, `sectionBox: { min, max }`).
python3 skills/three-live-architecture/scripts/desktop/render_ortho_elevations.py \
  --html ~/.cache/<proj>/preview/index.html \
  --manifest docs/cd_manifest.json \
  --out ~/.cache/<proj>/cd_audit/ortho/

# 4. Composite 1:1 CD SHEET | 3D MODEL | OVERLAY triptychs (Gate 4/5)
#    Modes: preserve-color (plans/RCPs), furniture, site (incl. --rotate 90),
#    red-lines (sections), edges (shaded interior elevations).
python3 skills/three-live-architecture/scripts/desktop/overlay_on_sheet.py \
  --manifest docs/cd_manifest.json \
  --models-dir ~/.cache/<proj>/cd_audit/ \
  --out ~/.cache/<proj>/cd_audit/overlays/
```

---

## 3. Dual Export: Web / Studio Walkthrough + DCC GLB

Compile two GLB targets from the same parametric scene source (open the Web GLB + `studio.json` directly in Three-Live Studio, or emit a standalone offline HTML via `three-live-cli convert -f html`). If `three-live-cli` is not on your `PATH`, invoke `npx three-live-cli`.

1. **Web / Mobile Distribution GLB (+ optional standalone HTML):**
   ```bash
   three-live-cli convert --engine node --limits-profile studio \
     --compress meshopt --batch-static=merge --procedural-textures defer \
     --texture-format jpeg --texture-quality 85 \
     -o ~/.cache/<proj>/build/model.glb ~/.cache/<proj>/build/scene.js

   three-live-cli convert -f html --embed-source glb --renderer webgpu \
     --compress meshopt --procedural-textures defer \
     --title "<Project Name>" \
     -o ~/.cache/<proj>/preview/index.html ~/.cache/<proj>/build/model.glb
   ```
   - Verify `three-live-cli validate` reports `0` errors / `0` `TL210` / `0` `TL211`.
   - For pure stock-preset builds, also confirm structural parity with `--engine boa`.

2. **Blender / Twinmotion / D5 / Unreal DCC GLB** (embedded PBR textures, unmerged nodes; use `-f usdz` for USD pipelines):
   ```bash
   three-live-cli convert --engine node --limits-profile studio \
     --compress none --batch-static=off --procedural-textures embed \
     -o ~/.cache/<proj>/build/model_dcc.glb ~/.cache/<proj>/build/scene.js
   ```
