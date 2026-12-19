#!/usr/bin/env bash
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

# Build Three-Live Studio (AetherUX static web bundle + portable IR).
#
# Resolution order for AetherUX:
#   1. --aetherux <dir> or $AETHERUX_DIR
#   2. $HOME/aetherux (if present)
#   3. Optional shallow clone of the pinned revision in aetherux.lock.json when
#      --fetch-aetherux is passed (never mutates the core three-live build).

set -euo pipefail

STUDIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$STUDIO_DIR/../.." && pwd)"
LOCK_FILE="$STUDIO_DIR/aetherux.lock.json"

AETHERUX_DIR="${AETHERUX_DIR:-}"
THREE_LIVE_DIST="${THREE_LIVE_DIST:-}"
OUT_DIR="$STUDIO_DIR/dist"
MODE="production"
BASE_PATH=""
URL_STYLE="html"
NO_AUDIT=0
FETCH_AETHERUX=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --aetherux) AETHERUX_DIR="$2"; shift 2 ;;
    --aetherux=*) AETHERUX_DIR="${1#*=}"; shift ;;
    --three-live-dist) THREE_LIVE_DIST="$2"; shift 2 ;;
    --three-live-dist=*) THREE_LIVE_DIST="${1#*=}"; shift ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --out=*) OUT_DIR="${1#*=}"; shift ;;
    --mode) MODE="$2"; shift 2 ;;
    --mode=*) MODE="${1#*=}"; shift ;;
    --base-path) BASE_PATH="$2"; shift 2 ;;
    --base-path=*) BASE_PATH="${1#*=}"; shift ;;
    --url-style) URL_STYLE="$2"; shift 2 ;;
    --url-style=*) URL_STYLE="${1#*=}"; shift ;;
    --no-audit) NO_AUDIT=1; shift ;;
    --fetch-aetherux) FETCH_AETHERUX=1; shift ;;
    -h|--help)
      sed -n '16,25p' "$0"
      echo "Flags: --aetherux <dir> --three-live-dist <dir> --out <dir> --mode <dev|production> --base-path <p> --url-style <clean|html> --no-audit --fetch-aetherux"
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

PINNED_REPO="$(python3 -c "import json; print(json.load(open('$LOCK_FILE'))['aetherux']['repo'])")"
PINNED_REV="$(python3 -c "import json; print(json.load(open('$LOCK_FILE'))['aetherux']['rev'])")"

if [ -z "$AETHERUX_DIR" ] && [ -d "$HOME/aetherux" ]; then
  AETHERUX_DIR="$HOME/aetherux"
fi

if [ -z "$AETHERUX_DIR" ] || [ ! -d "$AETHERUX_DIR" ]; then
  if [ "$FETCH_AETHERUX" = "1" ]; then
    AETHERUX_DIR="${AETHERUX_CACHE_DIR:-$HOME/.cache/three-live/aetherux-$PINNED_REV}"
    if [ ! -d "$AETHERUX_DIR/.git" ]; then
      echo "Cloning pinned AetherUX ($PINNED_REV) into $AETHERUX_DIR..."
      mkdir -p "$(dirname "$AETHERUX_DIR")"
      git init "$AETHERUX_DIR"
      git -C "$AETHERUX_DIR" remote add origin "$PINNED_REPO"
      git -C "$AETHERUX_DIR" fetch --depth 1 origin "$PINNED_REV"
      git -C "$AETHERUX_DIR" checkout FETCH_HEAD
    fi
  else
    echo "Error: AetherUX checkout not found. Set AETHERUX_DIR=/path/to/aetherux, pass --aetherux, or pass --fetch-aetherux (pinned rev $PINNED_REV)." >&2
    exit 1
  fi
fi
AETHERUX_DIR="$(cd "$AETHERUX_DIR" && pwd)"

if [ -z "$THREE_LIVE_DIST" ]; then
  if [ -d "$REPO_ROOT/dist" ]; then
    THREE_LIVE_DIST="$REPO_ROOT/dist"
  elif [ -d "$REPO_ROOT/three-live/dist" ]; then
    THREE_LIVE_DIST="$REPO_ROOT/three-live/dist"
  else
    echo "Error: three-live web dist not found. Run 'npm run build' in $REPO_ROOT or pass --three-live-dist." >&2
    exit 1
  fi
fi
THREE_LIVE_DIST="$(cd "$THREE_LIVE_DIST" && pwd)"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/three-live-studio-build-XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

# Generate AETHER_NATIVE_VIEW_VENDOR JSON mapping @aether/three-live web vendor
# bundles straight from $THREE_LIVE_DIST.
VENDOR_JSON="$TMP_DIR/native_view_vendor.json"
python3 - "$AETHERUX_DIR/native_views/three-live/aether_native_view.json" "$THREE_LIVE_DIST" "$VENDOR_JSON" <<'EOF'
import json, os, sys
manifest_path, dist_dir, out_path = sys.argv[1:4]
manifest = json.load(open(manifest_path, encoding="utf-8"))
vendor_spec = (manifest.get("web") or {}).get("vendor") or {}
mapping = {}
missing = []
for staged_name, candidates in vendor_spec.items():
    found = None
    for cand in candidates:
        base = os.path.basename(cand)
        p = os.path.join(dist_dir, base)
        if os.path.isfile(p):
            found = p
            break
    if not found:
        p = os.path.join(dist_dir, staged_name)
        if os.path.isfile(p):
            found = p
    if found:
        mapping[staged_name] = found
    else:
        missing.append(staged_name)
if missing:
    print(f"Error: missing three-live vendor bundles in {dist_dir}: {', '.join(missing)}", file=sys.stderr)
    sys.exit(1)
with open(out_path, "w", encoding="utf-8") as f:
    json.dump({"@aether/three-live": mapping}, f, indent=2)
EOF

STAGER_SHIM="$TMP_DIR/stage_native_views.sh"
cat > "$STAGER_SHIM" <<EOF
#!/usr/bin/env bash
exec python3 "$AETHERUX_DIR/tools/native_view_packages.py" "\$@"
EOF
chmod +x "$STAGER_SHIM"

find_bundler() {
  for cand in \
    "$AETHERUX_DIR/bin/aether_bundler" \
    "$AETHERUX_DIR/bazel-bin/tools/aether_bundler" \
    "$AETHERUX_DIR/tools/aether_bundler"; do
    if [ -x "$cand" ] && [ ! -d "$cand" ]; then
      echo "$cand"
      return 0
    fi
  done
  local newest=""
  newest="$(ls -t "$AETHERUX_DIR"/bazel-out/*/bin/tools/aether_bundler 2>/dev/null | head -n 1 || true)"
  if [ -n "$newest" ] && [ -x "$newest" ]; then
    echo "$newest"
    return 0
  fi
  return 1
}

BUNDLER_BIN="$(find_bundler || true)"
if [ -z "$BUNDLER_BIN" ]; then
  echo "Building aether_bundler in $AETHERUX_DIR..."
  (cd "$AETHERUX_DIR" && bazel build -c opt //tools:aether_bundler)
  BUNDLER_BIN="$(find_bundler)"
fi

ESBUILD_PATH="${ESBUILD_BIN:-$(command -v esbuild || true)}"
if [ -z "$ESBUILD_PATH" ]; then
  for cand in \
    "$AETHERUX_DIR/node_modules/.bin/esbuild" \
    "$REPO_ROOT/node_modules/.bin/esbuild"; do
    if [ -x "$cand" ]; then
      ESBUILD_PATH="$cand"
      break
    fi
  done
fi
if [ -z "$ESBUILD_PATH" ]; then
  echo "Error: esbuild not found. Install esbuild or set ESBUILD_BIN." >&2
  exit 1
fi

export AETHER_NATIVE_VIEW_VENDOR="$VENDOR_JSON"
export AETHER_MODE="$MODE"
if [ "$MODE" = "production" ]; then
  export AETHER_PROD="1"
fi
export AETHER_ROOT="$STUDIO_DIR"
export AETHER_HOME="$AETHERUX_DIR"
export ESBUILD_BIN="$ESBUILD_PATH"
export AETHER_RUNTIME_SRC="$AETHERUX_DIR/client/web/runtime/src"

mkdir -p "$OUT_DIR"

ARGS=(
  --src "$STUDIO_DIR/src"
  --dist "$OUT_DIR"
  --base-path "$BASE_PATH"
  --url-style "$URL_STYLE"
  --esbuild "$ESBUILD_PATH"
  --runtime-src "$AETHERUX_DIR/client/web/runtime/src"
  --native-view-stager "$STAGER_SHIM"
)
if [ "$NO_AUDIT" = "1" ]; then
  ARGS+=(--no-audit)
fi

echo "Building Three-Live Studio -> $OUT_DIR (mode=$MODE, aetherux=$AETHERUX_DIR)"
(cd "$STUDIO_DIR" && "$BUNDLER_BIN" "${ARGS[@]}")

# Ensure optional self-registering v2.0.0 runtime add-ons (meshopt decoder,
# solar/daylight lighting, planar mirrors) are staged and loaded before
# three_live_view.js so compressed and deferred-texture GLBs decode offline.
NV_DIR="$OUT_DIR/native_views/ThreeLive"
if [ -d "$NV_DIR" ]; then
  EXTRA_SCRIPTS=""
  PREFIX="${BASE_PATH%/}/native_views/ThreeLive"
  # Note: three-live-procedural is already bundled inside three-live-full.js;
  # only load the external self-registering add-ons it excludes.
  for bundle in three-live-meshopt.min.js three-live-lighting.min.js three-live-mirrors.min.js; do
    if [ ! -f "$NV_DIR/$bundle" ] && [ -f "$THREE_LIVE_DIST/$bundle" ]; then
      cp "$THREE_LIVE_DIST/$bundle" "$NV_DIR/$bundle"
    fi
    if [ -f "$NV_DIR/$bundle" ]; then
      EXTRA_SCRIPTS="${EXTRA_SCRIPTS}<script src=\"${PREFIX}/${bundle}\" defer></script>"
    fi
  done
  if [ -n "$EXTRA_SCRIPTS" ] && [ -f "$OUT_DIR/index.html" ]; then
    python3 - "$OUT_DIR/index.html" "$PREFIX/web/three_live_view.js" "$EXTRA_SCRIPTS" <<'EOF'
import sys
html_path, marker_src, extra = sys.argv[1:4]
html = open(html_path, encoding="utf-8").read()
tag = f'<script src="{marker_src}" defer></script>'
if tag in html and extra not in html:
    html = html.replace(tag, extra + tag, 1)
# Allow WebAssembly instantiation for three-live-meshopt.min.js without
# permitting JS 'unsafe-eval'.
csp_marker = "script-src 'self' "
if "three-live-meshopt.min.js" in extra and csp_marker in html and "'wasm-unsafe-eval'" not in html:
    html = html.replace(csp_marker, "script-src 'self' 'wasm-unsafe-eval' ", 1)
open(html_path, "w", encoding="utf-8").write(html)
EOF
  fi
fi

echo "Done: $OUT_DIR"
