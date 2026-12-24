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

"""Project-agnostic architectural CD PDF rasterizer & vector geometry extractor.

Uses only Python 3 stdlib + Poppler CLIs (`pdftoppm`, `pdftocairo`, `pdftotext`)
so it works on any CAD-exported PDF (Revit, Archicad, AutoCAD, Vectorworks)
with zero third-party Python dependencies.

Subcommands:
  info       Print page count & page sizes (via pdfinfo if present or pdftotext)
  rasterize  Render selected PDF pages to PNG at a chosen DPI
  vectors    Extract exact vector line segments (from pdftocairo -svg, handling
             nested SVG transform matrices & M/L/H/V/Z paths) + text bbox labels
             (from pdftotext -bbox-layout) to JSON, with optional 2-point
             world-coordinate affine calibration!
  dims       List extracted imperial/metric dimension strings and door/window/
             lighting fixture tags with PDF (and optional world) coordinates.

Examples:
  python3 extract_pdf_vectors.py rasterize --pdf CDs.pdf --pages 1-20 --dpi 200 --out /tmp/sheets
  python3 extract_pdf_vectors.py vectors --pdf CDs.pdf --page 5 --out /tmp/A1.1_vec.json \\
      --p0 "120.0,90.0,-6.0,-4.0" --p1 "840.0,570.0,6.0,4.0"
  python3 extract_pdf_vectors.py dims --vectors /tmp/A1.1_vec.json --tags
"""

import argparse
import json
import math
import pathlib
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET


# ---- 2D affine matrix [a, b, c, d, e, f]: x' = a*x + c*y + e, y' = b*x + d*y + f ----
def mat_id():
    return (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)


def mat_mul(m1, m2):
    a1, b1, c1, d1, e1, f1 = m1
    a2, b2, c2, d2, e2, f2 = m2
    return (
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * e2 + c1 * f2 + e1,
        b1 * e2 + d1 * f2 + f1,
    )


def mat_pt(m, x, y):
    return (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])


_TF_RE = re.compile(r"([a-zA-Z]+)\s*\(([^)]*)\)")


def parse_svg_transform(s):
    m = mat_id()
    if not s:
        return m
    for fn, raw in _TF_RE.findall(s):
        vals = [float(x) for x in re.split(r"[\s,]+", raw.strip()) if x]
        if fn == "matrix" and len(vals) == 6:
            m = mat_mul(m, tuple(vals))
        elif fn == "translate":
            tx = vals[0]
            ty = vals[1] if len(vals) > 1 else 0.0
            m = mat_mul(m, (1, 0, 0, 1, tx, ty))
        elif fn == "scale":
            sx = vals[0]
            sy = vals[1] if len(vals) > 1 else sx
            m = mat_mul(m, (sx, 0, 0, sy, 0, 0))
        elif fn == "rotate" and vals:
            rad = math.radians(vals[0])
            cs, sn = math.cos(rad), math.sin(rad)
            if len(vals) == 3:
                cx, cy = vals[1], vals[2]
                m = mat_mul(m, (1, 0, 0, 1, cx, cy))
                m = mat_mul(m, (cs, sn, -sn, cs, 0, 0))
                m = mat_mul(m, (1, 0, 0, 1, -cx, -cy))
            else:
                m = mat_mul(m, (cs, sn, -sn, cs, 0, 0))
    return m


_PATH_TOK_RE = re.compile(r"[MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def path_to_segments(d_str, ctm, min_len=0.5):
    """Extract straight line segments from an SVG path string (chords skipped on curves unless tiny)."""
    toks = _PATH_TOK_RE.findall(d_str or "")
    segs = []
    i = 0
    cmd = None
    cx = cy = sx = sy = 0.0

    def emit(x0, y0, x1, y1):
        p0 = mat_pt(ctm, x0, y0)
        p1 = mat_pt(ctm, x1, y1)
        dx, dy = p1[0] - p0[0], p1[1] - p0[1]
        ln = math.hypot(dx, dy)
        if ln >= min_len:
            segs.append((p0[0], p0[1], p1[0], p1[1], ln))

    def is_num(idx):
        return idx < len(toks) and not toks[idx].isalpha()

    while i < len(toks):
        if toks[i].isalpha():
            cmd = toks[i]
            i += 1
            if cmd in ("Z", "z"):
                emit(cx, cy, sx, sy)
                cx, cy = sx, sy
                continue
        if cmd in ("M", "m"):
            x, y = float(toks[i]), float(toks[i + 1]); i += 2
            if cmd == "m":
                x += cx; y += cy
            cx = sx = x; cy = sy = y
            cmd = "L" if cmd == "M" else "l"
        elif cmd in ("L", "l"):
            while is_num(i) and i + 1 < len(toks):
                x, y = float(toks[i]), float(toks[i + 1]); i += 2
                if cmd == "l":
                    x += cx; y += cy
                emit(cx, cy, x, y)
                cx, cy = x, y
        elif cmd in ("H", "h"):
            while is_num(i):
                x = float(toks[i]); i += 1
                if cmd == "h":
                    x += cx
                emit(cx, cy, x, cy)
                cx = x
        elif cmd in ("V", "v"):
            while is_num(i):
                y = float(toks[i]); i += 1
                if cmd == "v":
                    y += cy
                emit(cx, cy, cx, y)
                cy = y
        elif cmd in ("C", "c"):
            while is_num(i) and i + 5 < len(toks):
                x, y = float(toks[i + 4]), float(toks[i + 5]); i += 6
                if cmd == "c":
                    x += cx; y += cy
                cx, cy = x, y
        elif cmd in ("S", "s", "Q", "q"):
            while is_num(i) and i + 3 < len(toks):
                x, y = float(toks[i + 2]), float(toks[i + 3]); i += 4
                if cmd in ("s", "q"):
                    x += cx; y += cy
                cx, cy = x, y
        elif cmd in ("T", "t"):
            while is_num(i) and i + 1 < len(toks):
                x, y = float(toks[i]), float(toks[i + 1]); i += 2
                if cmd == "t":
                    x += cx; y += cy
                cx, cy = x, y
        elif cmd in ("A", "a"):
            while is_num(i) and i + 6 < len(toks):
                x, y = float(toks[i + 5]), float(toks[i + 6]); i += 7
                if cmd == "a":
                    x += cx; y += cy
                cx, cy = x, y
        else:
            i += 1
    return segs


def parse_style(elem):
    st = {}
    raw = elem.attrib.get("style", "")
    for part in raw.split(";"):
        if ":" in part:
            k, v = part.split(":", 1)
            st[k.strip()] = v.strip()
    for k in ("stroke", "stroke-width", "stroke-dasharray", "fill"):
        if k in elem.attrib:
            st[k] = elem.attrib[k]
    return st


def parse_page_ranges(spec):
    pages = []
    for chunk in spec.split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        if "-" in chunk:
            a, b = chunk.split("-", 1)
            pages.extend(range(int(a), int(b) + 1))
        else:
            pages.append(int(chunk))
    return sorted(set(pages))


def parse_calib_pt(s):
    vals = [float(x) for x in s.split(",")]
    if len(vals) != 4:
        raise ValueError(f"Expected 'pdfX,pdfY,worldU,worldV', got {s!r}")
    return (vals[0], vals[1], vals[2], vals[3])


def make_axis_affine(p0, p1):
    """Fit independent axis-aligned scale+offset from 2 diagonal calibration points."""
    x0, y0, u0, v0 = p0
    x1, y1, u1, v1 = p1
    if abs(x1 - x0) < 1e-6 or abs(y1 - y0) < 1e-6:
        raise ValueError("Calibration points must differ in both X and Y (choose opposite corners).")
    su = (u1 - u0) / (x1 - x0)
    sv = (v1 - v0) / (y1 - y0)
    return {
        "p0": {"pdf": [x0, y0], "world": [u0, v0]},
        "p1": {"pdf": [x1, y1], "world": [u1, v1]},
        "scaleU": su,
        "scaleV": sv,
        "offsetU": u0 - su * x0,
        "offsetV": v0 - sv * y0,
        "aspectRatioCheck": round(abs(su) / abs(sv), 5),
    }


def apply_affine(aff, x, y):
    return [round(aff["scaleU"] * x + aff["offsetU"], 4), round(aff["scaleV"] * y + aff["offsetV"], 4)]


def cmd_rasterize(args):
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    pages = parse_page_ranges(args.pages) if args.pages else None
    prefix = args.prefix or pathlib.Path(args.pdf).stem
    if pages:
        for p in pages:
            target = out / f"{prefix}_p{p:02d}"
            cmd = ["pdftoppm", "-png", "-r", str(args.dpi), "-f", str(p), "-l", str(p), "-singlefile", args.pdf, str(target)]
            subprocess.run(cmd, check=True)
            print(f"Wrote {target}.png")
    else:
        cmd = ["pdftoppm", "-png", "-r", str(args.dpi), args.pdf, str(out / prefix)]
        subprocess.run(cmd, check=True)
        print(f"Wrote all pages under {out}")


def cmd_vectors(args):
    aff = None
    if args.p0 and args.p1:
        aff = make_axis_affine(parse_calib_pt(args.p0), parse_calib_pt(args.p1))
        ar = aff["aspectRatioCheck"]
        if abs(ar - 1.0) > 0.02:
            print(f"WARNING: calibration |scaleU/scaleV| = {ar} (differs >2% from 1.0; double-check p0/p1!)", file=sys.stderr)

    with tempfile.TemporaryDirectory() as td:
        svg_path = pathlib.Path(td) / "page.svg"
        bbox_path = pathlib.Path(td) / "page.bbox.html"
        subprocess.run(
            ["pdftocairo", "-svg", "-f", str(args.page), "-l", str(args.page), args.pdf, str(svg_path)],
            check=True,
        )
        subprocess.run(
            ["pdftotext", "-bbox-layout", "-f", str(args.page), "-l", str(args.page), args.pdf, str(bbox_path)],
            check=True,
        )

        # Parse SVG paths & stroke metadata
        tree = ET.parse(svg_path)
        root = tree.getroot()
        vb = [float(x) for x in root.attrib.get("viewBox", "0 0 0 0").split()]
        page_w = vb[2] if len(vb) == 4 else float(re.sub(r"[a-zA-Z]+$", "", root.attrib.get("width", "0")) or 0)
        page_h = vb[3] if len(vb) == 4 else float(re.sub(r"[a-zA-Z]+$", "", root.attrib.get("height", "0")) or 0)

        segments = []
        skipped_defs = {"defs", "clipPath", "mask", "symbol"}

        def walk(elem, ctm):
            tag = elem.tag.split("}")[-1]
            if tag in skipped_defs:
                return
            t = elem.attrib.get("transform")
            if t:
                ctm = mat_mul(ctm, parse_svg_transform(t))
            if tag == "path":
                st = parse_style(elem)
                stroke = st.get("stroke", "none")
                fill = st.get("fill", "none")
                sw = float(re.sub(r"[a-zA-Z%]+$", "", st.get("stroke-width", "0")) or 0)
                # Scale stroke width roughly by matrix magnitude
                ms = math.hypot(ctm[0], ctm[1])
                sw_eff = round(sw * ms, 3)
                dashed = st.get("stroke-dasharray", "none") not in ("none", "", "0")
                if stroke != "none" or (fill != "none" and args.include_fills):
                    for x0, y0, x1, y1, ln in path_to_segments(elem.attrib.get("d", ""), ctm, min_len=args.min_len):
                        ang = math.degrees(math.atan2(y1 - y0, x1 - x0)) % 180.0
                        orient = "H" if (ang < 0.8 or ang > 179.2) else ("V" if abs(ang - 90.0) < 0.8 else "A")
                        rec = {
                            "x0": round(x0, 2), "y0": round(y0, 2),
                            "x1": round(x1, 2), "y1": round(y1, 2),
                            "len": round(ln, 2), "o": orient,
                            "sw": sw_eff, "dashed": dashed,
                        }
                        if aff:
                            rec["w0"] = apply_affine(aff, x0, y0)
                            rec["w1"] = apply_affine(aff, x1, y1)
                        segments.append(rec)
            for child in elem:
                walk(child, ctm)

        walk(root, mat_id())

        # Parse word/line text boxes from pdftotext -bbox-layout
        words = []
        bt = ET.parse(bbox_path)
        for elem in bt.getroot().iter():
            tag = elem.tag.split("}")[-1]
            if tag == "word":
                txt = (elem.text or "").strip()
                if not txt:
                    continue
                x0 = float(elem.attrib["xMin"]); y0 = float(elem.attrib["yMin"])
                x1 = float(elem.attrib["xMax"]); y1 = float(elem.attrib["yMax"])
                cx, cy = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
                wrec = {"text": txt, "bbox": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]}
                if aff:
                    wrec["world"] = apply_affine(aff, cx, cy)
                words.append(wrec)

    # Identify candidate heavy horizontal/vertical wall lines (top stroke weights & >= 12pt)
    heavy = [s for s in segments if s["o"] in ("H", "V") and not s["dashed"] and s["len"] >= args.wall_min_len and s["sw"] >= args.wall_min_sw]
    dashed_segs = [s for s in segments if s["dashed"] and s["len"] >= 6.0]
    payload = {
        "pdf": str(args.pdf),
        "page": args.page,
        "pageSizePt": [round(page_w, 2), round(page_h, 2)],
        "vectorSource": len(segments) > 40,
        "calibration": aff,
        "stats": {
            "totalSegments": len(segments),
            "horizontal": sum(1 for s in segments if s["o"] == "H"),
            "vertical": sum(1 for s in segments if s["o"] == "V"),
            "angled": sum(1 for s in segments if s["o"] == "A"),
            "dashed": len(dashed_segs),
            "heavyWallCandidates": len(heavy),
            "words": len(words),
        },
        "heavyWallCandidates": heavy[:args.max_segments],
        "segments": segments[:args.max_segments],
        "words": words,
    }
    out_p = pathlib.Path(args.out)
    out_p.parent.mkdir(parents=True, exist_ok=True)
    out_p.write_text(json.dumps(payload, indent=2))
    print(f"Extracted page {args.page} ({page_w:.0f}x{page_h:.0f}pt): {payload['stats']} -> {out_p}")


_DIM_RE = re.compile(r"^\d+['’]-?\d*(?:\s*\d+/\d+)?[\"”]?$|^\d+(?:\s*\d+/\d+)?[\"”]$|^\d+\.\d+\s*m$")
_TAG_RE = re.compile(r"^(?:D|W|SK|L|GD|MC|LM|PK|CU|WH|T|WC|BC|F|G|R|RAIL|GATE)-?\d+[A-Z]?$")


def cmd_dims(args):
    data = json.loads(pathlib.Path(args.vectors).read_text())
    dims = [w for w in data.get("words", []) if _DIM_RE.match(w["text"])]
    tags = [w for w in data.get("words", []) if _TAG_RE.match(w["text"])]
    print(f"=== Dimension strings ({len(dims)}) ===")
    for w in dims[:120]:
        loc = f"world={w['world']}" if "world" in w else f"pt={w['bbox'][:2]}"
        print(f"  {w['text']:14s}  {loc}")
    if args.tags:
        print(f"\n=== Schedule/fixture tags ({len(tags)}) ===")
        counts = {}
        for w in tags:
            counts[w["text"]] = counts.get(w["text"], 0) + 1
        for k in sorted(counts):
            locs = [w.get("world", w["bbox"][:2]) for w in tags if w["text"] == k]
            print(f"  {k:10s} x{counts[k]:<3d}  {locs[:8]}")


def cmd_info(args):
    r = subprocess.run(["pdfinfo", args.pdf], capture_output=True, text=True)
    if r.returncode == 0:
        print(r.stdout.strip())
    else:
        print("pdfinfo unavailable; run `rasterize` or `vectors` with explicit --page", file=sys.stderr)
        sys.exit(1)


def main():
    ap = argparse.ArgumentParser(description="Architectural CD PDF rasterizer & vector extractor.")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_i = sub.add_parser("info")
    p_i.add_argument("--pdf", required=True)
    p_i.set_defaults(func=cmd_info)

    p_r = sub.add_parser("rasterize")
    p_r.add_argument("--pdf", required=True)
    p_r.add_argument("--pages", help="Page list/ranges, e.g. '1-10,14,18'")
    p_r.add_argument("--dpi", type=int, default=200)
    p_r.add_argument("--prefix", help="Output filename prefix")
    p_r.add_argument("--out", required=True)
    p_r.set_defaults(func=cmd_rasterize)

    p_v = sub.add_parser("vectors")
    p_v.add_argument("--pdf", required=True)
    p_v.add_argument("--page", type=int, required=True)
    p_v.add_argument("--out", required=True)
    p_v.add_argument("--min-len", type=float, default=1.0, help="Min segment length in PDF pt")
    p_v.add_argument("--wall-min-len", type=float, default=12.0)
    p_v.add_argument("--wall-min-sw", type=float, default=0.45)
    p_v.add_argument("--max-segments", type=int, default=50000)
    p_v.add_argument("--include-fills", action="store_true")
    p_v.add_argument("--p0", help="Calibration pt 0: 'pdfX,pdfY,worldU,worldV'")
    p_v.add_argument("--p1", help="Calibration pt 1: 'pdfX,pdfY,worldU,worldV'")
    p_v.set_defaults(func=cmd_vectors)

    p_d = sub.add_parser("dims")
    p_d.add_argument("--vectors", required=True)
    p_d.add_argument("--tags", action="store_true")
    p_d.set_defaults(func=cmd_dims)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
