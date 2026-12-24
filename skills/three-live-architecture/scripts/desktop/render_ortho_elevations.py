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

"""Project-agnostic headless Chrome 1:1 Orthographic & Section-Box renderer for three-live HTML.

Zero changes to three-live required: uses the viewer's public `vw.three`, `vw.renderer`,
and `vw.scene` to render pixel-exact `THREE.OrthographicCamera` views with 6-plane box
clipping (`renderer.clippingPlanes` / `localClippingEnabled`) for:
  - Interior elevations (every kitchen, bathroom, powder room, closet organizer, hallway!)
  - Exterior elevations (N / S / E / W)
  - Longitudinal & transverse stair sections and building sections
  - Zoomed 1:10 recessed light-cove / window-head / roof-eave detail sections
  - Floor plan cuts (band-clipped horizontally) & upward RCP elevation cuts

Usage:
  python3 render_ortho_elevations.py \\
    --html ~/.cache/proj/preview/index.html \\
    --manifest docs/cd_manifest.json \\
    --out ~/.cache/proj/cd_audit/ortho \\
    [--only A4.1_Kitchen_South,SEC_MainStair_Long] [--timeout 300]

  Or with a standalone JSON list of view specs (`--views views.json`). Each view spec:
    {
      "id": "A4.1_Kitchen_South",
      "lookDir": "+Z",            // "+X"|"-X"|"+Z"|"-Z"|"-Y"(plan)|"+Y"(rcp)
      "cameraPlane": 1.5,         // near clip plane along lookDir axis (meters)
      "clipFar": 5.65,            // far clip plane along lookDir axis (meters)
      "uRange": [-3.0, 2.0],      // horizontal world span (exact metric bounds!)
      "vRange": [-0.05, 3.15],    // vertical world span (Y for elev/sec, Z for plan/rcp)
      "flipU": false,             // optional horizontal flip to match architectural convention
      "rcpNominalY": null,        // if set (for lookDir="+Y"), overrides materials w/ elevation heatmap!
      "hideLayers": ["Furnishings"],
      "hideNodeSubstrings": ["Island", "_leaf"],
      "showOnlyLayers": null,
      "widthPx": 1200,
      "heightPx": 800,
      "bg": "#ffffff"
    }
"""

import argparse
import base64
import http.server
import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time


def views_from_manifest(m):
    views = []
    for ie in m.get("interiorElevations", []):
        v = dict(ie)
        v.setdefault("kind", "interiorElevation")
        views.append(v)
    for ee in m.get("exteriorElevations", []):
        v = dict(ee)
        v.setdefault("kind", "exteriorElevation")
        views.append(v)
    for sc in m.get("sections", []):
        axis = sc["axis"].upper()
        coord = float(sc["coord"])
        half = float(sc.get("slabHalfThickness", 0.6))
        look = sc.get("lookDir") or ("+X" if axis == "X" else "+Z")
        sign = 1.0 if look.startswith("+") else -1.0
        views.append({
            "id": sc["id"],
            "title": sc.get("title", sc["id"]),
            "kind": "section",
            "lookDir": look,
            "cameraPlane": coord - sign * 0.01,
            "clipFar": coord + sign * (2.0 * half),
            "uRange": sc["uRange"],
            "vRange": sc["vRange"],
            "flipU": bool(sc.get("flipU", False)),
            "hideLayers": sc.get("hideLayers", ["Neighborhood"] if sc.get("includeSite") else ["Site & Ground", "Neighborhood"]),
            "hideNodeSubstrings": sc.get("hideNodeSubstrings", []),
            "widthPx": sc.get("widthPx", 1200),
            "heightPx": sc.get("heightPx", 800),
            "bg": "#ffffff",
            "sheetRef": sc.get("sheetRef"),
        })
    return views


def make_harness_html(src_html: str, views: list, post_url: str) -> str:
    # Strip CSP in temp copy so headless harness can POST PNGs to ephemeral 127.0.0.1 server
    patched = re.sub(r'<meta\s+http-equiv="Content-Security-Policy"[^>]*>', '', src_html, flags=re.IGNORECASE)
    # Force classic WebGL2 renderer in temp verification copy (89ms SwiftShader frames vs 50s WebGPURenderer forceWebGL!)
    # NEVER modifies the deployed WebGPU HTML!
    patched = re.sub(r'renderer="webgpu"', 'renderer="webgl2"', patched, count=1)
    disable_gpu = (
        '<script>'
        'try{Object.defineProperty(navigator,"gpu",{get:()=>undefined,configurable:true});}catch(e){}'
        '</script>'
    )
    if "<head>" in patched:
        patched = patched.replace("<head>", "<head>\n" + disable_gpu, 1)
    else:
        patched = disable_gpu + patched
    views_json = json.dumps(views)
    script = f"""
<script>
(async () => {{
  const POST = {json.dumps(post_url)};
  const VIEWS = {views_json};
  const post = (p, body) => fetch(POST + p, {{ method: "POST", headers: {{"Content-Type":"application/json"}}, body: JSON.stringify(body) }}).catch(()=>{{}});
  const log = (m) => post("/log", {{ msg: String(m) }});
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const errors = [];
  window.addEventListener("error", (e) => errors.push("ERR: " + e.message));
  window.addEventListener("unhandledrejection", (e) => errors.push("REJ: " + e.reason));
  const raf = () => new Promise(r => requestAnimationFrame(r));

  try {{
    const t0 = performance.now();
    await log("Ortho driver booted");
    let el = null;
    while (!el && performance.now() - t0 < 30000) {{
      el = document.querySelector("three-live");
      if (!el) await sleep(50);
    }}
    if (!el) throw new Error("No <three-live> element found");
    // Wait for viewer & scene load (el.viewer is the public three-live viewer instance)
    let vw = null;
    while (performance.now() - t0 < 90000) {{
      vw = el.viewer || el._view || el.view || (typeof el.getView === "function" ? el.getView() : null);
      if (vw && vw.scene && vw.renderer && vw.three && vw.meshes?.length > 0) break;
      await sleep(150);
    }}
    if (!vw || !vw.three) throw new Error("Viewer or public vw.three unavailable");
    if (vw.backendReadyPromise) await vw.backendReadyPromise;
    while (vw.renderer && ("_initialized" in vw.renderer) && vw.renderer._initialized !== true && performance.now() - t0 < 30000) {{
      await sleep(100);
    }}
    await log("Viewer ready in " + Math.round(performance.now()-t0) + "ms; meshes=" + vw.meshes.length + " backend=" + vw.renderer?.backendName);
    // Pause background viewer redraws while hydrating + rendering ortho batch
    const origRR = typeof vw.requestRender === "function" ? vw.requestRender.bind(vw) : null;
    if (origRR) vw.requestRender = () => {{}};
    if (typeof vw.kickDeferredProcedural === "function" && !vw.procHydrateDone) vw.kickDeferredProcedural();
    if (vw.deferredProceduralPromise) {{
      await Promise.race([vw.deferredProceduralPromise, sleep(30000)]);
    }}
    const th0 = performance.now();
    while (vw.procHydrateDone === false && performance.now() - th0 < 15000) await sleep(50);
    await log("Procedural hydrated in " + Math.round(performance.now()-t0) + "ms");

    const THREE = vw.three;
    const scene = vw.scene;

    // Hide any overlay HUD during orthographic CAD renders
    document.querySelectorAll(".v2-hud, [data-v2-ui]").forEach(n => {{ n.style.display = "none"; }});

    // Warm up the viewer's OWN compiled shaders, light-budget culling, and daylight IBL with 1 normal render!
    const tWarm0 = performance.now();
    if (origRR) vw.requestRender = origRR;
    if (vw.planarMirrors?.invalidate) vw.planarMirrors.invalidate();
    vw.render();
    await raf();
    if (origRR) vw.requestRender = () => {{}};
    await log("Warmup vw.render() done in " + Math.round(performance.now() - tWarm0) + "ms; canvas=" + vw.canvas.width + "x" + vw.canvas.height);

    // Collect all known layer names from public el.getLayers() API
    const allLayerNames = (typeof el.getLayers === "function" ? el.getLayers() : []).map(l => typeof l === "string" ? l : l.name);
    const origVis = new Map();
    const origBg = scene.background;
    const origProj = vw.cameraProjection;
    // IMPORTANT: Never set scene.fog = null (strips USE_FOG and recompiles all shaders!). Push fog far via uniform.
    const origFogDensity = scene.fog && "density" in scene.fog ? scene.fog.density : null;
    const origFogNear = scene.fog && "near" in scene.fog ? scene.fog.near : null;
    const origFogFar = scene.fog && "far" in scene.fog ? scene.fog.far : null;
    if (scene.fog) {{
      if ("density" in scene.fog) scene.fog.density = 0;
      if ("near" in scene.fog) scene.fog.near = 1e5;
      if ("far" in scene.fog) scene.fog.far = 2e5;
    }}

    // Hook into three-live's native orthographic camera inside vw.render() so we get:
    //   - ZERO shader recompiles, ZERO canvas resizes (~150ms per elevation!)
    //   - Native light-budget culling, tone mapping, and live planar mirrors!
    //   - Exact 6-plane orthographic box frustum clipping (left/right/top/bottom/near/far)!
    vw.cameraProjection = "orthographic";
    let activeOrtho = null;
    const origUCT = typeof vw.updateCameraTransform === "function" ? vw.updateCameraTransform.bind(vw) : null;
    if (origUCT) {{
      vw.updateCameraTransform = function() {{
        origUCT();
        if (activeOrtho && this.orthoCamera) {{
          const oc = this.orthoCamera;
          oc.left = activeOrtho.left; oc.right = activeOrtho.right;
          oc.top = activeOrtho.top; oc.bottom = activeOrtho.bottom;
          oc.near = activeOrtho.near; oc.far = activeOrtho.far;
          oc.position.copy(activeOrtho.pos);
          oc.up.copy(activeOrtho.up);
          oc.lookAt(activeOrtho.target);
          oc.updateProjectionMatrix();
          oc.updateMatrixWorld(true);
          if (this.viewMatrix?.set) this.viewMatrix.set(oc.matrixWorldInverse.elements);
          if (this.projMatrix?.set) this.projMatrix.set(oc.projectionMatrix.elements);
        }}
      }};
    }}

    const copy = document.createElement("canvas");
    const ctx = copy.getContext("2d");
    const realRender = vw.render.bind(vw);

    // Locate layer root groups (supports both raw userData.layer and batched Batch_<Layer>_* names)
    function getLayerOf(obj) {{
      let c = obj;
      while (c) {{
        const l = c.userData?.layer || c.userData?.xr?.layer;
        if (l) return l;
        c = c.parent;
      }}
      const nm = obj.name || "";
      for (const ln of allLayerNames) {{
        const slug = ln.replace(/[^a-zA-Z0-9]+/g, "_");
        if (nm.startsWith("Batch_" + slug + "_") || nm.startsWith("Batch_" + ln + "_")) return ln;
      }}
      return "";
    }}

    // Build exact world-metric ortho frustum fitted cleanly inside fixed vw.canvas (zero resize!)
    function makeOrthoSetup(v, canvasAsp) {{
      const [u0, u1] = v.uRange;
      const [v0, v1] = v.vRange;
      const uMin = Math.min(u0, u1), uMax = Math.max(u0, u1);
      const vMin = Math.min(v0, v1), vMax = Math.max(v0, v1);
      const uc = 0.5 * (uMin + uMax), vc = 0.5 * (vMin + vMax);
      const hu = 0.5 * (uMax - uMin), hv = 0.5 * (vMax - vMin);
      const nearP = Number(v.cameraPlane);
      const farP = Number(v.clipFar);
      const depth = Math.max(0.05, Math.abs(farP - nearP));
      const ld = (v.lookDir || "+Z").toUpperCase();
      let pos, target, up;
      if (ld === "+Z") {{
        pos = new THREE.Vector3(uc, vc, nearP);
        target = new THREE.Vector3(uc, vc, nearP + 1);
        up = new THREE.Vector3(0, 1, 0);
      }} else if (ld === "-Z") {{
        pos = new THREE.Vector3(uc, vc, nearP);
        target = new THREE.Vector3(uc, vc, nearP - 1);
        up = new THREE.Vector3(0, 1, 0);
      }} else if (ld === "+X") {{
        pos = new THREE.Vector3(nearP, vc, uc);
        target = new THREE.Vector3(nearP + 1, vc, uc);
        up = new THREE.Vector3(0, 1, 0);
      }} else if (ld === "-X") {{
        pos = new THREE.Vector3(nearP, vc, uc);
        target = new THREE.Vector3(nearP - 1, vc, uc);
        up = new THREE.Vector3(0, 1, 0);
      }} else if (ld === "-Y") {{
        pos = new THREE.Vector3(uc, nearP, vc);
        target = new THREE.Vector3(uc, nearP - 1, vc);
        up = new THREE.Vector3(0, 0, -1);
      }} else if (ld === "+Y") {{
        pos = new THREE.Vector3(uc, nearP, vc);
        target = new THREE.Vector3(uc, nearP + 1, vc);
        up = new THREE.Vector3(0, 0, -1);
      }} else {{
        throw new Error("Unsupported lookDir: " + ld);
      }}
      // Fit [2*hu x 2*hv] inside canvas aspect without distorting aspect ratio, then crop exact box!
      const hvFit = Math.max(hv, hu / canvasAsp);
      const huFit = hvFit * canvasAsp;
      // Right-handed camera right vector (look x up) points along -u for +Z, -X, and +Y.
      // RCP (+Y) mirrors horizontally to match reflected floor-plan convention; flipU toggles horizontal sign.
      const naturalRightSign = (ld === "+Z" || ld === "-X" || ld === "+Y") ? -1 : 1;
      const mirrorH = Boolean(v.flipU) !== (ld === "+Y");
      const effRightSign = mirrorH ? -naturalRightSign : naturalRightSign;
      const uLeft = effRightSign > 0 ? uMin : uMax;
      const uRight = effRightSign > 0 ? uMax : uMin;
      const vUp = (ld !== "-Y" && ld !== "+Y");
      const vTop = vUp ? vMax : vMin;
      const vBottom = vUp ? vMin : vMax;
      return {{
        left: mirrorH ? huFit : -huFit,
        right: mirrorH ? -huFit : huFit,
        top: hvFit,
        bottom: -hvFit,
        near: 0.005,
        far: depth,
        pos, target, up,
        uMin, uMax, vMin, vMax,
        uLeft, uRight, vTop, vBottom, vUp,
        cropFracU: Math.min(1, hu / huFit),
        cropFracV: Math.min(1, hv / hvFit),
      }};
    }}

    await log("Ortho harness ready; rendering " + VIEWS.length + " views; layers=" + JSON.stringify(allLayerNames));
    const bgColor = new THREE.Color("#f4f6f8");
    const cw = vw.canvas.width, ch = vw.canvas.height;
    const canvasAsp = cw / Math.max(1, ch);
    for (let vi = 0; vi < VIEWS.length; vi++) {{
      const v = VIEWS[vi];
      bgColor.set(v.bg || "#f4f6f8");
      scene.background = bgColor;

      // Suppress redundant synchronous renders while toggling layers via declarative hidden-layers attr
      vw.render = () => {{}};
      origVis.clear();
      const hideLayers = new Set(v.hideLayers || []);
      const showOnly = v.showOnlyLayers ? new Set(v.showOnlyLayers) : null;
      const hideSubs = (v.hideNodeSubstrings || []).map(s => s.toLowerCase());
      const hiddenList = allLayerNames.filter(ln => hideLayers.has(ln) || (showOnly && !showOnly.has(ln)));
      if (hiddenList.length) el.setAttribute("hidden-layers", hiddenList.join(","));
      else el.removeAttribute("hidden-layers");
      scene.traverse((o) => {{
        if (!o.isMesh) return;
        const lay = getLayerOf(o);
        let matchSub = false;
        if (hideSubs.length) {{
          let cur = o;
          while (cur && !matchSub) {{
            const cn = (cur.name || "").toLowerCase();
            if (cn && hideSubs.some(sub => cn.includes(sub))) matchSub = true;
            cur = cur.parent;
          }}
        }}
        const hide = (showOnly && lay && !showOnly.has(lay)) || hideLayers.has(lay) || matchSub;
        if (hide && o.visible) {{ origVis.set(o, true); o.visible = false; }}
      }});
      vw.render = realRender;

      activeOrtho = makeOrthoSetup(v, canvasAsp);
      if (vw.planarMirrors?.invalidate) vw.planarMirrors.invalidate();
      const tR0 = performance.now();
      if (typeof vw.setDirty === "function") vw.setDirty();
      realRender();
      // Crop the exact [u0..u1] x [v0..v1] world rectangle from the rendered canvas!
      const sw = Math.max(16, Math.round(cw * activeOrtho.cropFracU));
      const sh = Math.max(16, Math.round(ch * activeOrtho.cropFracV));
      const sx = Math.round((cw - sw) * 0.5);
      const sy = Math.round((ch - sh) * 0.5);
      copy.width = sw; copy.height = sh;
      ctx.drawImage(vw.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      const png = copy.toDataURL("image/png");
      const ms = Math.round(performance.now() - tR0);

      // Restore visibility
      for (const [o, vis] of origVis) o.visible = vis;

      await post("/shot", {{
        id: v.id, png, widthPx: sw, heightPx: sh, ms,
        bounds: [activeOrtho.uLeft, activeOrtho.uRight, activeOrtho.vMin, activeOrtho.vMax],
        uLeft: activeOrtho.uLeft,
        uRight: activeOrtho.uRight,
        vTop: activeOrtho.vTop,
        vBottom: activeOrtho.vBottom,
        vUp: activeOrtho.vUp,
        flipU: Boolean(v.flipU),
        uRange: [activeOrtho.uMin, activeOrtho.uMax],
        vRange: [activeOrtho.vMin, activeOrtho.vMax],
        lookDir: v.lookDir, sheetRef: v.sheetRef || null,
      }});
      await sleep(10);
    }}

    activeOrtho = null;
    if (origUCT) vw.updateCameraTransform = origUCT;
    vw.cameraProjection = origProj;
    scene.background = origBg;
    if (scene.fog) {{
      if (origFogDensity !== null) scene.fog.density = origFogDensity;
      if (origFogNear !== null) scene.fog.near = origFogNear;
      if (origFogFar !== null) scene.fog.far = origFogFar;
    }}
    if (origRR) vw.requestRender = origRR;
    el.removeAttribute("hidden-layers");
    await post("/done", {{ ok: true, count: VIEWS.length, errors }});
  }} catch (e) {{
    await post("/done", {{ ok: false, error: String(e?.stack || e), errors }});
  }}
}})();
</script>
"""
    return patched.replace("</body>", script + "\n</body>") if "</body>" in patched else (patched + script)


def main():
    ap = argparse.ArgumentParser(description="Render 1:1 orthographic & section-box elevations from three-live HTML.")
    ap.add_argument("--html", required=True, help="Standalone three-live index.html")
    ap.add_argument("--manifest", help="Path to cd_manifest.json")
    ap.add_argument("--views", help="Alternative standalone views JSON list")
    ap.add_argument("--out", required=True, help="Output directory (outside repo)")
    ap.add_argument("--only", help="Comma-separated view IDs to render")
    ap.add_argument("--timeout", type=int, default=300)
    args = ap.parse_args()

    views = []
    if args.manifest:
        views.extend(views_from_manifest(json.loads(pathlib.Path(args.manifest).read_text())))
    if args.views:
        views.extend(json.loads(pathlib.Path(args.views).read_text()))
    if args.only:
        want = set(x.strip() for x in args.only.split(",") if x.strip())
        views = [v for v in views if v["id"] in want]
    if not views:
        print("No orthographic views configured (check --manifest interiorElevations/sections or --views).")
        sys.exit(0)

    out_dir = pathlib.Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    done_ev = threading.Event()
    result = {"done": False, "shots": [], "errors": []}

    with tempfile.TemporaryDirectory(prefix="cd_ortho_") as td:
        tmp_html = pathlib.Path(td) / "ortho_harness.html"

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _cors(self):
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
            def do_OPTIONS(self):
                self.send_response(204); self._cors(); self.end_headers()
            def do_POST(self):
                n = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
                if self.path == "/log":
                    print(f"  [js] {body.get('msg')}", flush=True)
                elif self.path == "/shot":
                    png_b = base64.b64decode(body["png"].split(",", 1)[1])
                    p = out_dir / f"{body['id']}.png"
                    p.write_bytes(png_b)
                    meta = {k: v for k, v in body.items() if k != "png"}
                    meta["file"] = str(p)
                    result["shots"].append(meta)
                    print(f"  ORTHO {body['id']:28s} {body['widthPx']}x{body['heightPx']} {len(png_b)//1024:4d}KB  {body['ms']}ms  dir={body['lookDir']} bounds={body['bounds']}", flush=True)
                elif self.path == "/done":
                    result["done"] = bool(body.get("ok"))
                    result["error"] = body.get("error")
                    result["errors"] = body.get("errors", [])
                    done_ev.set()
                self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers()
                self.wfile.write(b'{"ok":true}')

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        port = srv.server_address[1]
        url = f"http://127.0.0.1:{port}"
        tmp_html.write_text(make_harness_html(pathlib.Path(args.html).read_text(encoding="utf-8", errors="ignore"), views, url), encoding="utf-8")
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        def _find_chrome() -> str:
            env_bin = os.environ.get("CHROME_BIN", "").strip()
            if env_bin and os.path.exists(env_bin):
                return env_bin
            for name in ("google-chrome", "chromium", "chromium-browser"):
                found = shutil.which(name)
                if found:
                    return found
            for cand in (
                "/usr/bin/google-chrome",
                "/usr/bin/chromium",
                "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                "/Applications/Chromium.app/Contents/MacOS/Chromium",
            ):
                if os.path.exists(cand):
                    return cand
            return "google-chrome"

        chrome_bin = _find_chrome()
        chrome_cmd = [
            chrome_bin, "--headless=new", "--no-sandbox", "--disable-extensions",
            "--hide-scrollbars", "--disable-dev-shm-usage",
            "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
            "--ignore-gpu-blocklist", "--disable-gpu-sandbox", "--disable-features=Vulkan",
            "--force-device-scale-factor=1", "--window-size=1024,960",
            "--enable-logging=stderr", "--v=0",
            f"--user-data-dir={td}/prof", f"file://{tmp_html}",
        ]
        stderr_p = out_dir / "chrome_ortho_stderr.log"
        proc = subprocess.Popen(chrome_cmd, stdout=subprocess.DEVNULL, stderr=open(stderr_p, "w"), start_new_session=True)
        def _kill_chrome(*_a):
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                pass
            if _a:
                sys.exit(130)
        signal.signal(signal.SIGTERM, _kill_chrome)
        signal.signal(signal.SIGINT, _kill_chrome)
        try:
            finished = done_ev.wait(timeout=args.timeout)
            if not finished:
                print(f"TIMEOUT after {args.timeout}s ({len(result['shots'])}/{len(views)} rendered)", file=sys.stderr)
        finally:
            _kill_chrome()
            try:
                proc.wait(timeout=5)
            except Exception:
                pass
            srv.shutdown()

    idx_p = out_dir / "ortho_index.json"
    rendered_count = len(result["shots"])
    if args.only and idx_p.is_file():
        try:
            prev = json.loads(idx_p.read_text(encoding="utf-8"))
            by_id = {s["id"]: s for s in prev.get("shots", []) if "id" in s}
            for s in result["shots"]:
                by_id[s["id"]] = s
            result["shots"] = list(by_id.values())
        except Exception:
            pass
    idx_p.write_text(json.dumps(result, indent=2))
    print(f"Done={result['done']} shots={rendered_count}/{len(views)} errors={len(result['errors'])}")
    if not result["done"]:
        if result.get("error"):
            print("ERROR:", result["error"], file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
