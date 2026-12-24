#!/usr/bin/env python3
# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Project-agnostic 1:1 CD PDF sheet <-> 3D orthographic model overlay compositor.

Registers any exact-bounds SVG cut (from `audit_glb.mjs`) or shaded orthographic PNG
(from `render_ortho_elevations.py`) directly onto any rasterized CD PDF sheet using
2 diagonal control points, and emits:
  1) `<out>_overlay.png`  — full-resolution aligned overlay (CAD sheet in crisp gray/black,
                            3D model tinted bright red [or colored arrows/heatmap preserved])
  2) `<out>_triptych.png` — labeled `CD SHEET | 3D MODEL | OVERLAY` side-by-side sheet!

Uses only Python 3 stdlib + ImageMagick (`magick` or `convert`).

Modes:
  --mode red-lines      Convert dark model strokes to crisp bright red over gray CAD sheet (best for walls/sections!)
  --mode preserve-color Keep model SVG's semantic colors (green/red pocket arrows, magenta sealed voids,
                        green/red RCP cove heatmap, red unlisted fixtures!) multiplied over softened CAD sheet.
  --mode furniture      Preserve vivid blue 3D furniture silhouettes + green/red manifest footprint outlines
                        and soft gray structural walls over the softened CAD furniture plan sheet.
  --mode site           Preserve full semantic site colors (olive contours, magenta retaining walls,
                        amber decks, slate hardscape, teal fences, green trees, red audit fails) over
                        softened CAD site/landscape/grading sheets (supports --rotate 90/-90/180).
  --mode edges          Extract edges from a shaded ortho PNG (kitchen/bath/closet interior elevation!)
                        and overlay them in bright red over the black CAD interior elevation.

Examples:
  # Single sheet:
  python3 overlay_on_sheet.py \\
    --sheet ~/.cache/proj/sheets/A1.1.png \\
    --model ~/.cache/proj/cd_audit/plan_F1.svg \\
    --p0 "400,300,-6.0,-4.0" --p1 "2800,1900,6.0,4.0" \\
    --mode preserve-color --out ~/.cache/proj/cd_audit/overlays/A1.1

  # Batch all registered sheets in cd_manifest.json:
  python3 overlay_on_sheet.py \\
    --manifest docs/cd_manifest.json \\
    --models-dir ~/.cache/proj/cd_audit \\
    --out ~/.cache/proj/cd_audit/overlays
"""

import argparse
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile


def im_bin():
    for c in ("magick", "convert"):
        if shutil.which(c):
            return c
    raise RuntimeError("ImageMagick (`magick` or `convert`) not found in PATH.")


def img_size(im, p):
    cmd = [im, "identify", "-format", "%w %h", str(p)] if im == "magick" else ["identify", "-format", "%w %h", str(p)]
    r = subprocess.run(cmd, capture_output=True, text=True, check=True)
    w, h = r.stdout.strip().split()[:2]
    return int(w), int(h)


def read_svg_bounds(svg_path):
    head = pathlib.Path(svg_path).read_text(encoding="utf-8", errors="ignore")[:800]
    m = re.search(r'data-bounds="([^"]+)"', head)
    if not m:
        return None
    vals = [float(x) for x in m.group(1).split(",")]
    return vals if len(vals) == 4 else None


def read_ortho_meta(model_path):
    """Auto-read orientation/bounds for a rendered ortho PNG from sibling ortho_index.json."""
    mp = pathlib.Path(model_path)
    if mp.suffix.lower() == ".svg":
        return None
    idx_p = mp.parent / "ortho_index.json"
    if not idx_p.is_file():
        return None
    try:
        data = json.loads(idx_p.read_text(encoding="utf-8"))
    except Exception:
        return None
    for shot in data.get("shots", []):
        if shot.get("id") == mp.stem or (shot.get("file") and pathlib.Path(shot["file"]).name == mp.name):
            return shot
    return None


def signed_u_for_look_dir(u0, u1, look_dir, flip_u=False):
    """Return (u_left, u_right) matching render_ortho_elevations.py's right-handed camera basis."""
    u_min, u_max = min(u0, u1), max(u0, u1)
    ld = (look_dir or "").strip().upper()
    natural_right_sign = -1 if ld in ("+Z", "-X", "+Y") else 1
    mirror_h = bool(flip_u) != (ld == "+Y")
    eff_right_sign = -natural_right_sign if mirror_h else natural_right_sign
    return (u_min, u_max) if eff_right_sign > 0 else (u_max, u_min)


def resolve_model_bounds(model_path, explicit_bounds=None, look_dir=None, flip_u=None, v_up_override=None):
    """Resolve signed [u_left, u_right, v_min, v_max] and v_up for SVGs and ortho PNGs.

    Honors:
      1. Explicit signed bounds (u0 > u1) passed directly via --model-bounds / modelBounds.
      2. Explicit uLeft/uRight/vUp recorded by render_ortho_elevations.py in ortho_index.json.
      3. Legacy ortho_index.json or CLI/manifest lookDir (+Z / -X render upright with u1 on left).
      4. SVG data-bounds (which already encodes left->right as u0->u1).
    """
    mp = pathlib.Path(model_path)
    is_svg = mp.suffix.lower() == ".svg"
    meta = None if is_svg else read_ortho_meta(mp)
    eff_look = look_dir or (meta.get("lookDir") if meta else None)
    eff_flip = flip_u if flip_u is not None else (bool(meta.get("flipU", False)) if meta else False)

    mb = list(explicit_bounds) if explicit_bounds is not None else None
    if mb is None:
        if is_svg:
            mb = read_svg_bounds(mp)
        elif meta:
            if meta.get("uLeft") is not None and meta.get("uRight") is not None:
                vr = meta.get("vRange") or (meta.get("bounds", [0, 0, 0, 0])[2:4])
                mb = [float(meta["uLeft"]), float(meta["uRight"]), float(vr[0]), float(vr[1])]
            elif meta.get("bounds") and len(meta["bounds"]) == 4:
                mb = [float(x) for x in meta["bounds"]]
    if not mb or len(mb) != 4:
        return None, v_up_override

    u0, u1, v0, v1 = [float(x) for x in mb]
    # If caller passed ascending [uMin, uMax] for a non-SVG ortho PNG, apply camera horizontal sign!
    if not is_svg and u0 < u1:
        if meta and meta.get("uLeft") is not None and meta.get("uRight") is not None and look_dir is None and flip_u is None:
            if float(meta["uLeft"]) > float(meta["uRight"]):
                u0, u1 = u1, u0
        elif eff_look:
            u0, u1 = signed_u_for_look_dir(u0, u1, eff_look, eff_flip)

    v_up = v_up_override
    if v_up is None:
        if meta and meta.get("vUp") is not None:
            v_up = bool(meta["vUp"])
        elif eff_look:
            v_up = eff_look.strip().upper() not in ("-Y", "+Y")
        else:
            v_up = False
    return [u0, u1, v0, v1], v_up


def parse_pt4(s):
    v = [float(x) for x in s.split(",")]
    if len(v) != 4:
        raise ValueError(f"Expected 'sheetPxX,sheetPxY,worldU,worldV', got {s!r}")
    return {"px": [v[0], v[1]], "world": [v[2], v[3]]}


def compose_one(im, sheet_p, model_p, model_bounds, p0, p1, out_prefix, mode="preserve-color", v_up=False, pad_px=40, max_panel_w=960, label="", rotate_deg=0):
    out_prefix = pathlib.Path(out_prefix)
    out_prefix.parent.mkdir(parents=True, exist_ok=True)
    u0, u1, v0, v1 = model_bounds
    sw, sh = img_size(im, sheet_p)

    # Support 90 / -90 / 180 deg rotated site plans (e.g., A1.0 rotated 90 deg CW: +X_world -> +Y_sheet, +Z_world -> -X_sheet!)
    rot = int(rotate_deg) % 360
    def rot_uv(u, v):
        if rot == 90:   # 90 deg CW: image X = -v, image Y = +u
            return (-v, u)
        if rot == 270:  # 90 deg CCW: image X = +v, image Y = -u
            return (v, -u)
        if rot == 180:
            return (-u, -v)
        return (u, v)

    # Map sheet pixels <-> rotated model coords (ru, rv) using 2 diagonal control points:
    px0, py0 = p0["px"]; ru0, rv0 = rot_uv(*p0["world"])
    px1, py1 = p1["px"]; ru1, rv1 = rot_uv(*p1["world"])
    sx = (px1 - px0) / (ru1 - ru0)
    sy = (py1 - py0) / (rv1 - rv0)
    ox = px0 - sx * ru0
    oy = py0 - sy * rv0

    # Compute exact bounding box of the (possibly rotated) model image in sheet pixel coordinates!
    # Input image edges are left->right = (u_left -> u_right) and top->bottom = (v_top -> v_bottom).
    # Note: u0/u1 may be descending (e.g. +Z/-X upright elevations where u_left=uMax, u_right=uMin).
    u_left, u_right = u0, u1
    v_min, v_max = min(v0, v1), max(v0, v1)
    v_top, v_bottom = (v_max, v_min) if v_up else (v_min, v_max)
    # In the post-rotation image, left->right is (ru_lo -> ru_hi) and top->bottom is (rv_lo -> rv_hi):
    if rot == 90:
        ru_lo, ru_hi = -v_bottom, -v_top
        rv_lo, rv_hi = u_left, u_right
    elif rot == 270:
        ru_lo, ru_hi = v_top, v_bottom
        rv_lo, rv_hi = -u_right, -u_left
    elif rot == 180:
        ru_lo, ru_hi = -u_right, -u_left
        rv_lo, rv_hi = -v_bottom, -v_top
    else:
        ru_lo, ru_hi = u_left, u_right
        rv_lo, rv_hi = v_top, v_bottom
    cx_a = sx * ru_lo + ox
    cx_b = sx * ru_hi + ox
    cy_a = sy * rv_lo + oy
    cy_b = sy * rv_hi + oy

    # Target placement rectangle of the entire model image on the cropped sheet
    m_x0, m_x1 = min(cx_a, cx_b), max(cx_a, cx_b)
    m_y0, m_y1 = min(cy_a, cy_b), max(cy_a, cy_b)
    flip_h = cx_b < cx_a
    flip_v = cy_b < cy_a

    # Crop region around model on the sheet (clamped nicely, keeping consistent canvas)
    crop_x = max(0, int(round(m_x0 - pad_px)))
    crop_y = max(0, int(round(m_y0 - pad_px)))
    crop_x1 = min(sw, int(round(m_x1 + pad_px)))
    crop_y1 = min(sh, int(round(m_y1 + pad_px)))
    cw = max(16, crop_x1 - crop_x)
    ch = max(16, crop_y1 - crop_y)
    mw = max(16, int(round(m_x1 - m_x0)))
    mh = max(16, int(round(m_y1 - m_y0)))
    off_x = int(round(m_x0 - crop_x))
    off_y = int(round(m_y0 - crop_y))

    with tempfile.TemporaryDirectory(prefix="cd_ovl_") as td:
        td = pathlib.Path(td)
        sheet_crop = td / "sheet_crop.png"
        model_aligned = td / "model_aligned.png"
        model_tint = td / "model_tint.png"

        # 1. Crop & slightly soften CD sheet to crisp grayscale stored as 24-bit sRGB
        #    (IMPORTANT: PNG24 / TrueColor prevents IM7 from collapsing downstream color composites to Gray!)
        subprocess.run([
            im, str(sheet_p), "-crop", f"{cw}x{ch}+{crop_x}+{crop_y}", "+repage",
            "-colorspace", "Gray", "-level", "0%,95%", "-colorspace", "sRGB", "-type", "TrueColor",
            f"PNG24:{sheet_crop}",
        ], check=True)

        # 2. Rasterize/resize model image to exact target mw x mh placed on cw x ch sRGB white canvas
        model_scaled = td / "model_scaled.png"
        sc_cmd = [im]
        if str(model_p).lower().endswith(".svg"):
            sc_cmd += ["-background", "white", "-density", "150"]
        sc_cmd += [str(model_p), "-alpha", "remove", "-alpha", "off", "-colorspace", "sRGB", "-type", "TrueColor"]
        if rot:
            sc_cmd += ["-rotate", str(rot)]
        if flip_h:
            sc_cmd += ["-flop"]
        if flip_v:
            sc_cmd += ["-flip"]
        sc_cmd += ["-resize", f"{mw}x{mh}!", f"PNG24:{model_scaled}"]
        subprocess.run(sc_cmd, check=True)
        subprocess.run([
            im, "-size", f"{cw}x{ch}", "xc:white", "-colorspace", "sRGB", "-type", "TrueColor",
            str(model_scaled), "-geometry", f"{off_x:+d}{off_y:+d}", "-compose", "Over", "-composite",
            "-colorspace", "sRGB", "-type", "TrueColor",
            f"PNG24:{model_aligned}",
        ], check=True)

        # 3. Tint model according to mode
        if mode == "red-lines":
            # Dark lines -> vivid red (#e60000), white stays white -> clean Multiply over black CAD!
            subprocess.run([
                im, str(model_aligned), "-colorspace", "Gray",
                "-level", "15%,88%", "-colorspace", "sRGB", "-type", "TrueColor",
                "-channel", "R", "-evaluate", "set", "100%", "+channel",
                f"PNG24:{model_tint}",
            ], check=True)
        elif mode == "edges":
            # Extract architectural edges from shaded ortho render (kitchen/bath/closet elev!) -> vivid red on white
            subprocess.run([
                im, str(model_aligned), "-colorspace", "Gray",
                "-morphology", "EdgeOut", "Octagon:1",
                "-negate", "-level", "25%,90%", "-colorspace", "sRGB", "-type", "TrueColor",
                "-channel", "R", "-evaluate", "set", "100%", "+channel",
                f"PNG24:{model_tint}",
            ], check=True)
        elif mode in ("furniture", "site"):
            # Keep semantic colors (blue furniture / olive contours / magenta ret walls / amber deck / teal fences) untouched!
            subprocess.run([
                im, str(model_aligned), "-colorspace", "sRGB", "-type", "TrueColor",
                f"PNG24:{model_tint}",
            ], check=True)
        else:
            # preserve-color: keep black walls shifted to crimson while keeping green/red arrows & heatmap!
            subprocess.run([
                im, str(model_aligned), "-colorspace", "sRGB", "-type", "TrueColor",
                "-fuzz", "18%", "-fill", "#d91a1a", "-opaque", "#111111",
                "-fuzz", "14%", "-fill", "#d91a1a", "-opaque", "#222222",
                f"PNG24:{model_tint}",
            ], check=True)

        # 4. Write full-resolution overlay (softened CAD sheet * tinted 3D model) in full 24-bit sRGB!
        ovl_path = pathlib.Path(f"{out_prefix}_overlay.png")
        subprocess.run([
            im, str(sheet_crop), "-colorspace", "sRGB", "-type", "TrueColor",
            "-evaluate", "Multiply", "0.75", "-evaluate", "Add", "25%",
            str(model_tint), "-compose", "Multiply", "-composite",
            "-colorspace", "sRGB", "-type", "TrueColor",
            f"PNG24:{ovl_path}",
        ], check=True)

        # 5. Write labeled 3-panel triptych: CD SHEET | 3D MODEL | OVERLAY
        pw = min(max_panel_w, cw)
        ph = max(16, int(round(ch * pw / cw)))
        panels = []
        title_pfx = f"{label} — " if label else ""
        if mode == "furniture":
            ovl_cap = f"{title_pfx}OVERLAY (BLUE=3D FURNITURE, GRAY=CD)"
        elif mode == "site":
            ovl_cap = f"{title_pfx}OVERLAY (COLOR=3D SITE/GRADE, GRAY=CD)"
        else:
            ovl_cap = f"{title_pfx}OVERLAY (RED=MODEL, GRAY=CD)"
        for p_src, cap, nm in [
            (sheet_crop, f"{title_pfx}CD SHEET", "p1.png"),
            (model_aligned, f"{title_pfx}3D MODEL", "p2.png"),
            (ovl_path, ovl_cap, "p3.png"),
        ]:
            po = td / nm
            subprocess.run([
                im, str(p_src), "-colorspace", "sRGB", "-type", "TrueColor",
                "-resize", f"{pw}x{ph}!",
                "-gravity", "North", "-background", "#222222", "-splice", "0x26",
                "-fill", "white", "-pointsize", "14", "-annotate", "+0+5", cap,
                "-bordercolor", "#444444", "-border", "1",
                f"PNG24:{po}",
            ], check=True)
            panels.append(str(po))
        trip_path = pathlib.Path(f"{out_prefix}_triptych.png")
        subprocess.run([im, *panels, "+append", "-colorspace", "sRGB", "-type", "TrueColor", f"PNG24:{trip_path}"], check=True)

        # 6. Quick dark-pixel overlap diagnostic (fraction of model dark strokes landing within 3px of CAD ink)
        m_sheet = td / "m_sheet.png"
        m_model = td / "m_model.png"
        subprocess.run([im, str(sheet_crop), "-alpha", "off", "-colorspace", "Gray", "-threshold", "80%", "-negate", "-morphology", "Dilate", "Disk:3", str(m_sheet)], check=True)
        subprocess.run([im, str(model_aligned), "-alpha", "off", "-colorspace", "Gray", "-threshold", "65%", "-negate", str(m_model)], check=True)
        r_m = subprocess.run([im, str(m_sheet), str(m_model), "-evaluate-sequence", "Min", "-format", "%[fx:mean]", "info:"], capture_output=True, text=True)
        r_d = subprocess.run([im, str(m_model), "-format", "%[fx:mean]", "info:"], capture_output=True, text=True)
        hit_frac = None
        try:
            dm = float(r_d.stdout.strip())
            hm = float(r_m.stdout.strip())
            if dm > 1e-6:
                hit_frac = round(hm / dm, 3)
        except Exception:
            pass

    print(f"Wrote {ovl_path.name} + {trip_path.name} ({cw}x{ch}px, inkMatch@3px={hit_frac})")
    return {"overlay": str(ovl_path), "triptych": str(trip_path), "size": [cw, ch], "inkMatchAt3px": hit_frac}


def main():
    ap = argparse.ArgumentParser(description="Overlay 3D orthographic SVGs/PNGs onto rasterized CD PDF sheets.")
    ap.add_argument("--manifest", help="Batch-compose all registered sheets in cd_manifest.json")
    ap.add_argument("--models-dir", help="Directory containing plan_*.svg / rcp_*.svg / ortho/*.png")
    ap.add_argument("--sheet", help="Single-sheet PNG path")
    ap.add_argument("--model", help="Single-sheet SVG or PNG path")
    ap.add_argument("--model-bounds", help="uLeft,uRight,v0,v1 (auto-read from SVG data-bounds or sibling ortho_index.json if omitted)")
    ap.add_argument("--look-dir", help="Optional ortho camera lookDir (+X|-X|+Z|-Z|-Y|+Y) when overlaying an ortho PNG without ortho_index.json")
    ap.add_argument("--flip-u", action="store_true", default=None, help="Indicate the ortho PNG was rendered with flipU=true")
    ap.add_argument("--p0", help="Control pt 0: 'sheetPxX,sheetPxY,worldU,worldV'")
    ap.add_argument("--p1", help="Control pt 1: 'sheetPxX,sheetPxY,worldU,worldV'")
    ap.add_argument("--mode", choices=["preserve-color", "red-lines", "edges", "furniture", "site"], default="preserve-color")
    ap.add_argument("--v-up", action="store_true", default=None, help="Model image top corresponds to v1 (auto-detected from ortho_index.json / lookDir; true for elevations/sections, false for plans/RCPs)")
    ap.add_argument("--rotate", type=int, default=0, help="Rotate model image clockwise by 0/90/180/270 deg (e.g. 90 for rotated site plans)")
    ap.add_argument("--pad", type=int, default=40)
    ap.add_argument("--out", required=True, help="Output dir (manifest mode) or output prefix (single mode)")
    args = ap.parse_args()

    im = im_bin()
    if args.manifest:
        m = json.loads(pathlib.Path(args.manifest).read_text())
        mdir = pathlib.Path(args.models_dir or ".")
        out_dir = pathlib.Path(args.out)
        out_dir.mkdir(parents=True, exist_ok=True)
        manifest_dir = pathlib.Path(args.manifest).resolve().parent
        summary = []
        for sh in m.get("sheets", []):
            reg = sh.get("registration")
            if not reg or not sh.get("image") or not sh.get("modelFile"):
                continue
            raw_sp = pathlib.Path(sh["image"])
            if raw_sp.is_absolute():
                sp = raw_sp
            else:
                sp = next(
                    (c for c in (manifest_dir / raw_sp, manifest_dir.parent / raw_sp, raw_sp) if c.exists()),
                    manifest_dir / raw_sp,
                )
            mp = mdir / sh["modelFile"]
            if not sp.exists() or not mp.exists():
                print(f"SKIP {sh['id']}: missing {sp if not sp.exists() else mp}")
                continue
            kind = sh.get("kind", "plan")
            v_up_default = sh["vUp"] if "vUp" in sh else (kind in ("elevation", "interiorElevation", "section", "siteSection", "detail"))
            mb, v_up = resolve_model_bounds(
                mp,
                explicit_bounds=sh.get("modelBounds"),
                look_dir=sh.get("lookDir"),
                flip_u=sh.get("flipU") if "flipU" in sh else None,
                v_up_override=v_up_default,
            )
            if not mb:
                print(f"SKIP {sh['id']}: no modelBounds, SVG data-bounds, or ortho_index.json entry")
                continue
            mode = sh.get("overlayMode") or (
                "furniture" if kind == "furniturePlan"
                else ("site" if kind in ("sitePlan", "landscapePlan", "siteSection")
                      else ("edges" if (kind == "interiorElevation" and mp.suffix.lower() == ".png") else args.mode))
            )
            res = compose_one(im, sp, mp, mb, reg["p0"], reg["p1"], out_dir / sh["id"], mode=mode, v_up=v_up, pad_px=args.pad, label=sh["id"], rotate_deg=sh.get("rotateDeg", 0))
            res["sheetId"] = sh["id"]
            summary.append(res)
        (out_dir / "overlays_summary.json").write_text(json.dumps(summary, indent=2))
        print(f"Composed {len(summary)} sheet overlays -> {out_dir}")
    else:
        if not (args.sheet and args.model and args.p0 and args.p1):
            print("ERROR: --sheet, --model, --p0, --p1 are required in single-sheet mode.", file=sys.stderr)
            sys.exit(2)
        explicit_mb = [float(x) for x in args.model_bounds.split(",")] if args.model_bounds else None
        mb, v_up = resolve_model_bounds(
            args.model,
            explicit_bounds=explicit_mb,
            look_dir=args.look_dir,
            flip_u=args.flip_u,
            v_up_override=args.v_up,
        )
        if not mb:
            print("ERROR: pass --model-bounds 'uLeft,uRight,v0,v1' for non-SVG models without ortho_index.json.", file=sys.stderr)
            sys.exit(2)
        compose_one(im, args.sheet, args.model, mb, parse_pt4(args.p0), parse_pt4(args.p1), args.out, mode=args.mode, v_up=bool(v_up), pad_px=args.pad, label=pathlib.Path(args.out).name, rotate_deg=args.rotate)


if __name__ == "__main__":
    main()
