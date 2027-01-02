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

# Build Three-Live Studio (AetherUX static web bundle, portable IR, or native
# Android / iOS harness).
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
NATIVE_OUT_DIR="$STUDIO_DIR/.build/native"
PLATFORM="web"
MODE="production"
BASE_PATH=""
URL_STYLE="html"
NO_AUDIT=0
FETCH_AETHERUX=0
LOCAL_ENGINE=0
CLEAN_NATIVE=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --platform) PLATFORM="$2"; shift 2 ;;
    --platform=*) PLATFORM="${1#*=}"; shift ;;
    --aetherux) AETHERUX_DIR="$2"; shift 2 ;;
    --aetherux=*) AETHERUX_DIR="${1#*=}"; shift ;;
    --three-live-dist) THREE_LIVE_DIST="$2"; shift 2 ;;
    --three-live-dist=*) THREE_LIVE_DIST="${1#*=}"; shift ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --out=*) OUT_DIR="${1#*=}"; shift ;;
    --native-out) NATIVE_OUT_DIR="$2"; shift 2 ;;
    --native-out=*) NATIVE_OUT_DIR="${1#*=}"; shift ;;
    --mode) MODE="$2"; shift 2 ;;
    --mode=*) MODE="${1#*=}"; shift ;;
    --base-path) BASE_PATH="$2"; shift 2 ;;
    --base-path=*) BASE_PATH="${1#*=}"; shift ;;
    --url-style) URL_STYLE="$2"; shift 2 ;;
    --url-style=*) URL_STYLE="${1#*=}"; shift ;;
    --no-audit) NO_AUDIT=1; shift ;;
    --fetch-aetherux) FETCH_AETHERUX=1; shift ;;
    --local-engine) LOCAL_ENGINE=1; shift ;;
    --clean) CLEAN_NATIVE=1; shift ;;
    -h|--help)
      sed -n '16,26p' "$0"
      echo "Flags: --platform <web|android|ios> --aetherux <dir> --three-live-dist <dir> --out <dir> --native-out <dir> --mode <dev|production> --base-path <p> --url-style <clean|html> --no-audit --fetch-aetherux --local-engine --clean"
      exit 0
      ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

case "$PLATFORM" in
  web|android|ios) ;;
  *) echo "Unsupported --platform '$PLATFORM'. Expected web, android, or ios." >&2; exit 2 ;;
esac

# Normalize output directories to absolute paths before cd-ing into $STUDIO_DIR
# so relative --out values (e.g. _site/studio) neither land under apps/studio/
# nor produce malformed relative imports inside aether_bundler.
resolve_abs_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$(pwd)" "$1" ;;
  esac
}
OUT_DIR="$(resolve_abs_path "$OUT_DIR")"
NATIVE_OUT_DIR="$(resolve_abs_path "$NATIVE_OUT_DIR")"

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
      STAGE_DIR="${AETHERUX_DIR}.tmp.$$"
      rm -rf "$STAGE_DIR"
      if ! (
        set -e
        git init "$STAGE_DIR"
        git -C "$STAGE_DIR" remote add origin "$PINNED_REPO"
        if git -C "$STAGE_DIR" fetch --depth 1 origin "$PINNED_REV"; then
          git -C "$STAGE_DIR" checkout FETCH_HEAD
        else
          git -C "$STAGE_DIR" fetch --filter=blob:none --no-tags origin main
          git -C "$STAGE_DIR" checkout "$PINNED_REV"
        fi
      ); then
        rm -rf "$STAGE_DIR"
        exit 1
      fi
      mv "$STAGE_DIR" "$AETHERUX_DIR"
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
  if [ -n "${AETHER_BUNDLER_BIN:-}" ] && [ -x "$AETHER_BUNDLER_BIN" ] && [ ! -d "$AETHER_BUNDLER_BIN" ]; then
    echo "$AETHER_BUNDLER_BIN"
    return 0
  fi
  local candidates=()
  for cand in \
    "$AETHERUX_DIR/bin/aether_bundler" \
    "$AETHERUX_DIR/tools/aether_bundler" \
    "$AETHERUX_DIR"/bazel-out/*/bin/tools/aether_bundler \
    "$AETHERUX_DIR/bazel-bin/tools/aether_bundler"; do
    if [ -x "$cand" ] && [ ! -d "$cand" ]; then
      candidates+=("$cand")
    fi
  done
  if [ "${#candidates[@]}" -gt 0 ]; then
    ls -t "${candidates[@]}" 2>/dev/null | head -n 1
    return 0
  fi
  return 1
}

BUNDLER_BIN="$(find_bundler || true)"
if [ -z "$BUNDLER_BIN" ]; then
  # //tools:aether_bundler transitively depends on //chart_live/crates/d3-live,
  # which expects the prebuilt d3-live JS bundles in chart_live/packages/d3-live/dist/.
  D3_LIVE_DIR="$AETHERUX_DIR/chart_live/packages/d3-live"
  if [ -f "$D3_LIVE_DIR/package.json" ] && [ ! -f "$D3_LIVE_DIR/dist/d3-live-engine.min.js" ]; then
    echo "Building AetherUX d3-live JS bundles in $D3_LIVE_DIR..."
    (cd "$D3_LIVE_DIR" && npm install --no-audit --no-fund && npm run build)
  fi
  echo "Building aether_bundler in $AETHERUX_DIR..."
  BAZEL_FLAGS=(-c opt)
  if [ "${CI:-}" = "true" ]; then
    BAZEL_FLAGS+=(--config=ci)
  fi
  (cd "$AETHERUX_DIR" && bazel build "${BAZEL_FLAGS[@]}" //tools:aether_bundler)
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
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
# Clear staged native_views and build cache so upgrades to @aether/three-live
# (props, CSP directives, vendor bundles) are always picked up cleanly.
rm -rf "$OUT_DIR/native_views" "$OUT_DIR/.aether_build_cache.json"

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

echo "Building Three-Live Studio -> $OUT_DIR (platform=$PLATFORM, mode=$MODE, aetherux=$AETHERUX_DIR)"
(cd "$STUDIO_DIR" && "$BUNDLER_BIN" "${ARGS[@]}")

# Stage shared demo scenes from examples/scenes/ (single source of truth) into
# $OUT_DIR/scenes/ so Studio's demo picker and #p= links work standalone on any
# base path (GitHub Pages /studio, standalone deploys, or local bridge).
if [ -d "$REPO_ROOT/examples/scenes" ]; then
  rm -rf "$OUT_DIR/scenes"
  mkdir -p "$OUT_DIR/scenes"
  cp -f "$REPO_ROOT/examples/scenes/manifest.json" "$OUT_DIR/scenes/"
  cp -f "$REPO_ROOT/examples/scenes/"*.js "$OUT_DIR/scenes/"
  cp -f "$REPO_ROOT/examples/scenes/"thumb-*.jpg "$OUT_DIR/scenes/" 2>/dev/null || true
  for rob_asset in so101.glb so101_pick_demo.tlrec; do
    if [ ! -f "$REPO_ROOT/examples/robotics/assets/$rob_asset" ]; then
      echo "Error: missing SO-101 gallery asset $REPO_ROOT/examples/robotics/assets/$rob_asset" >&2
      exit 1
    fi
    cp -f "$REPO_ROOT/examples/robotics/assets/$rob_asset" "$OUT_DIR/scenes/"
  done
fi

# Stage synthetic Pacific ADU sample drawing sheets and the slim architecture
# skill (Profile A) so Create -> From Images / PDF works standalone on any base path.
rm -rf "$OUT_DIR/samples/pacific-adu" "$OUT_DIR/skills"
if [ -d "$REPO_ROOT/examples/architecture/pacific-adu/sheets" ]; then
  mkdir -p "$OUT_DIR/samples/pacific-adu"
  cp -f "$REPO_ROOT/examples/architecture/pacific-adu/sheets/manifest.json" "$OUT_DIR/samples/pacific-adu/"
  cp -f "$REPO_ROOT/examples/architecture/pacific-adu/sheets/"*.png "$OUT_DIR/samples/pacific-adu/"
fi
if [ -f "$REPO_ROOT/skills/three-live-architecture/SKILL.md" ]; then
  mkdir -p "$OUT_DIR/skills"
  cp -f "$REPO_ROOT/skills/three-live-architecture/SKILL.md" "$OUT_DIR/skills/three-live-architecture.md"
fi

# Verify AetherUX SSR emitted 'wasm-unsafe-eval' (required by three-live-meshopt)
# without JS 'unsafe-eval'. @aether/three-live >= 2.0.1 stages and loads
# three-live-meshopt.min.js lazily; lighting, mirrors, and procedural plugins
# are already bundled inside three-live-full.js.
if [ -f "$OUT_DIR/index.html" ]; then
  if ! grep -q "'wasm-unsafe-eval'" "$OUT_DIR/index.html"; then
    echo "Warning: '$OUT_DIR/index.html' is missing 'wasm-unsafe-eval' in CSP. Rebuild aether_bundler from the pinned AetherUX revision ($PINNED_REV)." >&2
  fi
  if ! grep -qE '@media[[:space:]]*\(min-width:[[:space:]]*640px\)[[:space:]]+and[[:space:]]+\(min-height:[[:space:]]*560px\)[[:space:]]*\{' "$OUT_DIR/index.html"; then
    echo "Error: '$OUT_DIR/index.html' is missing joined '@media (min-width:640px) and (min-height:560px)' Photo Preview rule." >&2
    exit 1
  fi
  if grep -qE '@media[[:space:]]*\(max-height:[[:space:]]*559px\)' "$OUT_DIR/index.html"; then
    echo "Error: '$OUT_DIR/index.html' contains overlapping '@media (max-height:559px)' rule whose base-matching resets are dropped by Web atomic CSS." >&2
    exit 1
  fi
fi

if [ "$PLATFORM" = "android" ] || [ "$PLATFORM" = "ios" ]; then
  mkdir -p "$NATIVE_OUT_DIR"
  NATIVE_OUT_DIR="$(cd "$NATIVE_OUT_DIR" && pwd)"
  PREBUILD_ARGS=(
    --prebuild "$STUDIO_DIR"
    --mode "$MODE"
  )
  # For iOS, stage examples/scenes/ into Resources/scenes BEFORE scaffolder.py
  # writes ThreeLiveStudio.xcodeproj so Copy Bundle Resources indexes `scenes` as a
  # folder reference (matching Bundle.main.url(..., subdirectory: "scenes")).
  # Because scaffolder.py deletes dest_ios when --clean is passed, handle
  # --clean here for iOS and omit --clean from PREBUILD_ARGS.
  if [ "$PLATFORM" = "ios" ]; then
    if [ "$CLEAN_NATIVE" = "1" ]; then
      rm -rf "$NATIVE_OUT_DIR/apps/studio/ios"
    fi
    if [ -d "$REPO_ROOT/examples/scenes" ]; then
      rm -rf "$NATIVE_OUT_DIR/apps/studio/ios/Resources/scenes"
      mkdir -p "$NATIVE_OUT_DIR/apps/studio/ios/Resources/scenes"
      cp -f "$REPO_ROOT/examples/scenes/manifest.json" "$REPO_ROOT/examples/scenes/"*.js "$NATIVE_OUT_DIR/apps/studio/ios/Resources/scenes/"
      cp -f "$REPO_ROOT/examples/scenes/"thumb-*.jpg "$NATIVE_OUT_DIR/apps/studio/ios/Resources/scenes/" 2>/dev/null || true
      for rob_asset in so101.glb so101_pick_demo.tlrec; do
        if [ ! -f "$REPO_ROOT/examples/robotics/assets/$rob_asset" ]; then
          echo "Error: missing SO-101 gallery asset $REPO_ROOT/examples/robotics/assets/$rob_asset" >&2
          exit 1
        fi
        cp -f "$REPO_ROOT/examples/robotics/assets/$rob_asset" "$NATIVE_OUT_DIR/apps/studio/ios/Resources/scenes/"
      done
    fi
    rm -rf "$NATIVE_OUT_DIR/apps/studio/ios/Resources/samples/pacific-adu" "$NATIVE_OUT_DIR/apps/studio/ios/Resources/skills"
    if [ -d "$REPO_ROOT/examples/architecture/pacific-adu/sheets" ]; then
      mkdir -p "$NATIVE_OUT_DIR/apps/studio/ios/Resources/samples/pacific-adu"
      cp -f "$REPO_ROOT/examples/architecture/pacific-adu/sheets/manifest.json" "$REPO_ROOT/examples/architecture/pacific-adu/sheets/"*.png "$NATIVE_OUT_DIR/apps/studio/ios/Resources/samples/pacific-adu/"
    fi
    if [ -f "$REPO_ROOT/skills/three-live-architecture/SKILL.md" ]; then
      mkdir -p "$NATIVE_OUT_DIR/apps/studio/ios/Resources/skills"
      cp -f "$REPO_ROOT/skills/three-live-architecture/SKILL.md" "$NATIVE_OUT_DIR/apps/studio/ios/Resources/skills/three-live-architecture.md"
    fi
  elif [ "$CLEAN_NATIVE" = "1" ]; then
    PREBUILD_ARGS+=(--clean)
  fi
  if [ "$LOCAL_ENGINE" = "1" ]; then
    if [ "$PLATFORM" = "android" ] && [ -d "$REPO_ROOT/mobile" ]; then
      PREBUILD_ARGS+=(--native-view-env "THREE_LIVE_ANDROID_DIR=$REPO_ROOT/mobile")
    elif [ "$PLATFORM" = "ios" ] && [ -f "$REPO_ROOT/Package.swift" ]; then
      PREBUILD_ARGS+=(--native-view-env "THREE_LIVE_IOS_DIR=$REPO_ROOT")
    fi
  fi
  # Reuse prebuilt Aether native core libraries from AETHERUX_DIR/bazel-bin if present.
  if [ "$PLATFORM" = "android" ]; then
    CORE_SO="$AETHERUX_DIR/bazel-bin/client/core/android/libaether_client_core_shared.so"
    if [ -f "$CORE_SO" ]; then
      mkdir -p "$NATIVE_OUT_DIR/client/core/android"
      cp -f "$CORE_SO" "$NATIVE_OUT_DIR/client/core/android/libaether_client_core_shared.so"
    fi
  else
    CORE_A="$AETHERUX_DIR/bazel-bin/client/core/ios/libaether_client_core_shared.a"
    if [ -f "$CORE_A" ]; then
      mkdir -p "$NATIVE_OUT_DIR/client/core/ios"
      cp -f "$CORE_A" "$NATIVE_OUT_DIR/client/core/ios/libaether_client_core_shared.a"
    fi
  fi
  echo "Staging $PLATFORM harness -> $NATIVE_OUT_DIR/apps/studio/$PLATFORM"
  AETHER_HOME="$AETHERUX_DIR" \
  AETHER_OUT_ROOT="$NATIVE_OUT_DIR" \
  AETHER_TARGET_PLATFORM="$PLATFORM" \
  AETHER_TEMPLATES_DIR="$AETHERUX_DIR/apps/templates" \
  AETHER_ASSETS_DIR="$AETHERUX_DIR/core/assets" \
  python3 "$AETHERUX_DIR/tools/scaffolder.py" "${PREBUILD_ARGS[@]}"

  if [ "$PLATFORM" = "android" ]; then
    if [ -d "$REPO_ROOT/examples/scenes" ]; then
      rm -rf "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/scenes"
      mkdir -p "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/scenes"
      cp -f "$REPO_ROOT/examples/scenes/manifest.json" "$REPO_ROOT/examples/scenes/"*.js "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/scenes/"
      cp -f "$REPO_ROOT/examples/scenes/"thumb-*.jpg "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/scenes/" 2>/dev/null || true
      for rob_asset in so101.glb so101_pick_demo.tlrec; do
        if [ ! -f "$REPO_ROOT/examples/robotics/assets/$rob_asset" ]; then
          echo "Error: missing SO-101 gallery asset $REPO_ROOT/examples/robotics/assets/$rob_asset" >&2
          exit 1
        fi
        cp -f "$REPO_ROOT/examples/robotics/assets/$rob_asset" "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/scenes/"
      done
    fi
    rm -rf "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/samples/pacific-adu" "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/skills"
    if [ -d "$REPO_ROOT/examples/architecture/pacific-adu/sheets" ]; then
      mkdir -p "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/samples/pacific-adu"
      cp -f "$REPO_ROOT/examples/architecture/pacific-adu/sheets/manifest.json" "$REPO_ROOT/examples/architecture/pacific-adu/sheets/"*.png "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/samples/pacific-adu/"
    fi
    if [ -f "$REPO_ROOT/skills/three-live-architecture/SKILL.md" ]; then
      mkdir -p "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/skills"
      cp -f "$REPO_ROOT/skills/three-live-architecture/SKILL.md" "$NATIVE_OUT_DIR/apps/studio/android/app/src/main/assets/skills/three-live-architecture.md"
    fi
    echo "Done: $NATIVE_OUT_DIR/apps/studio/android"
    echo "Next: assemble with 'cd $AETHERUX_DIR && AETHER_ANDROID_APP_DIR=$NATIVE_OUT_DIR/apps/studio/android/app ./gradlew :app:assembleDebug' (after building //client/core/android:aether_client_core_shared with --config=android_arm64), then run 'adb reverse tcp:4310 tcp:4310' for local bridge access."
  else
    IOS_PLIST="$NATIVE_OUT_DIR/apps/studio/ios/Info.plist"
    if [ -f "$IOS_PLIST" ]; then
      python3 - "$IOS_PLIST" <<'PYEOF'
import plistlib, sys
p = sys.argv[1]
with open(p, 'rb') as f:
    data = plistlib.load(f)
data['NSCameraUsageDescription'] = (
    'Three-Live Studio uses the camera for AR placement and capturing reference photos.'
)
data['NSPhotoLibraryUsageDescription'] = (
    'Three-Live Studio imports reference images from your Photos library.'
)
data['NSPhotoLibraryAddUsageDescription'] = (
    'Three-Live Studio saves rendered 3D and photoreal PNG photos to your Photos library.'
)
for unused_key in (
    'NSFaceIDUsageDescription',
    'NSLocationWhenInUseUsageDescription',
    'NSMicrophoneUsageDescription',
    'NSSpeechRecognitionUsageDescription',
):
    data.pop(unused_key, None)
with open(p, 'wb') as f:
    plistlib.dump(data, f)
PYEOF
    fi
    mkdir -p "$NATIVE_OUT_DIR/apps/studio/ios/Frameworks-iphoneos"
    echo "Done: $NATIVE_OUT_DIR/apps/studio/ios"
    echo "Next (on macOS): build via 'xcodebuild -project ThreeLiveStudio.xcodeproj -scheme ThreeLiveStudio -configuration Debug -sdk iphonesimulator CODE_SIGNING_ALLOWED=NO build'."
  fi
else
  echo "Done: $OUT_DIR"
fi
