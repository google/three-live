# Pacific ADU — Synthetic Architectural Drawing & 3D Example

A compact, 100% synthetic **8.6 m × 6.2 m** (8.8 m × 6.4 m outer-to-outer) single-story modernist shed-roof Accessory Dwelling Unit paired with dimensioned 2D sheets, a ground-truth `cd_manifest.json`, `studio.json`, and a reference `pacific_adu.js` scene.

Use this packet to test the [`three-live-architecture`](../../../skills/three-live-architecture/SKILL.md) skill, run `audit_glb.mjs` in strict `--manifest` mode, or try multi-image/PDF architectural generation in Three-Live Studio.

## Files

| File | Purpose |
|---|---|
| `sheets/` | Deterministic PNG drawing sheets (`A1_floor_plan.png` – `A5_schedules_rcp.png`), `manifest.json`, and combined `pacific_adu_drawings.pdf`. |
| `generate_sheets.mjs` | Pure-Node deterministic SVG generator (`--svg-only` or `--render`; prefers `rsvg-convert` or Chrome/Chromium to rasterize SVGs and uses ImageMagick for PNG optimization and PDF assembly). |
| `cd_manifest.json` | Exact ground-truth contract matching the drawing sheets (closed chains, walls, doors, rooms, RCP fixtures, furniture, solar). |
| `studio.json` | Three-Live Studio viewer, camera, and solar config (`date`/`timeOfDay`/`tzOffsetHours` intentionally omitted for Studio defaults). |
| `pacific_adu.js` | Reference `<three-live>` scene using `THREE.Architecture`, shadow-free split glazing, layers, walkable surfaces, and 6 curated bookmarks. |

## Compile & Audit

```bash
three-live-cli convert --limits-profile studio -o /tmp/pacific_adu.glb examples/architecture/pacific-adu/pacific_adu.js
three-live-cli validate /tmp/pacific_adu.glb
node skills/three-live-architecture/scripts/core/audit_glb.mjs \
  --glb /tmp/pacific_adu.glb \
  --manifest examples/architecture/pacific-adu/cd_manifest.json \
  --studio-config examples/architecture/pacific-adu/studio.json \
  --out /tmp/pacific_adu_audit
```

## Regenerate Drawing Sheets

```bash
node examples/architecture/pacific-adu/generate_sheets.mjs --render
```
