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

# Enforces package separation for the optional robotics package:
#   1. Base `three-live` (compiler kernels/boa/cli, web core, mobile runtime) never depends on `robotics`.
#   2. `robotics/core` never depends on Boa, Rapier, `simulation`, or `compiler`.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

failed=0

# Extract only crate names (column 1, stripping workspace directory paths so clone/worktree
# folder names never trigger false positives).
crate_names() {
  cargo tree --locked "$@" --prefix none | awk '{print $1}' | sort -u
}

kernels_crates="$(crate_names -p three-live-compiler --no-default-features --features kernels,jni --target all -e normal,build)"
if grep -Eiw '^(three-live-robotics-core|three-live-robotics-cli|rapier3d|parry3d|boa_engine)$' <<<"${kernels_crates}"; then
  echo "error: three-live-compiler kernels must not depend on robotics, Rapier, or Boa." >&2
  failed=1
fi

compiler_crates="$(crate_names -p three-live-compiler --all-features --target all -e normal,build)"
if grep -Eiw '^(three-live-robotics-core|three-live-robotics-cli|rapier3d|parry3d|three-live-sim-core)$' <<<"${compiler_crates}"; then
  echo "error: three-live-compiler must not depend on robotics, Rapier, or simulation." >&2
  failed=1
fi

robotics_crates="$(crate_names -p three-live-robotics-core --all-features --target all -e normal,build)"
if grep -Eiw '^(boa_engine|rapier3d|parry3d|three-live-sim-core|three-live-compiler|three-live-robotics-cli|clap|lz4_flex|ruzstd)$' <<<"${robotics_crates}"; then
  echo "error: three-live-robotics-core must not depend on Boa, Rapier, simulation, compiler, CLI, or MCAP decompression crates." >&2
  failed=1
fi

robotics_cli_crates="$(crate_names -p three-live-robotics-cli --all-features --target all -e normal,build)"
if grep -Eiw '^(boa_engine|rapier3d|parry3d|three-live-sim-core|three-live-compiler)$' <<<"${robotics_cli_crates}"; then
  echo "error: three-live-robotics-cli must not depend on Boa, Rapier, simulation, or compiler." >&2
  failed=1
fi

if git grep --untracked -nIE \
  -e 'three_live_robotics|three-live-robotics-core|three-live-robotics-cli|robotics/cli|robotics/converter|ThreeLiveRobotics|com\.google\.threelive\.robotics' \
  -- mobile/ compiler/ bin/ 'three-live/' ':!three-live/src/robotics.ts' ':!three-live/src/plugins/robotics*.ts' ':!three-live/tests/robotics_plugin_test.ts'; then
  echo "error: base three-live packages must not depend directly on robotics." >&2
  failed=1
fi

# Verify root Package.swift only exposes ThreeLiveRobotics as an optional conditional product
# and never links it into ThreeLiveRuntime / ThreeLiveKernels / ThreeLiveCompiler*.
if ! python3 - <<'PY'
import re, sys
src = open("Package.swift", encoding="utf-8").read()
marker = re.compile(r'^let roboticsFrameworkPath = "robotics/ios/ThreeLiveRobotics\.xcframework"$', re.M)
matches = list(marker.finditer(src))
if len(matches) != 1:
    print(f"error: expected exactly 1 roboticsFrameworkPath marker in Package.swift, found {len(matches)}", file=sys.stderr)
    sys.exit(1)

base_part = src[:matches[0].start()]
pkg_re = re.compile(r'^let package = Package\(', re.M)
pkg_matches = list(pkg_re.finditer(src, matches[0].start()))
if len(pkg_matches) != 1:
    print(f"error: expected exactly 1 `let package = Package(` after robotics block, found {len(pkg_matches)}", file=sys.stderr)
    sys.exit(1)
tail_part = src[matches[0].start():pkg_matches[0].start()]
footer_part = src[pkg_matches[0].start():]

# Base section may only contain the single placeholder checksum constant line and nothing else referencing robotics.
base_no_comments = re.sub(r'//.*', '', base_part)
checksum_re = re.compile(r'^let releaseRoboticsChecksum = "[0-9a-fA-F]{64}"$', re.M)
checksum_matches = list(checksum_re.finditer(base_no_comments))
if len(checksum_matches) != 1:
    print(f"error: expected exactly 1 releaseRoboticsChecksum declaration in Package.swift, found {len(checksum_matches)}", file=sys.stderr)
    sys.exit(1)
base_cleaned = checksum_re.sub("", base_no_comments)
if re.search(r'robotics', base_cleaned, re.I):
    print("error: base Package.swift targets must not reference robotics.", file=sys.stderr)
    sys.exit(1)

# Tail robotics section must stay behind the conditional local/checksum guard and never mutate base targets/products.
tail_no_comments = re.sub(r'//.*', '', tail_part)
if 'if hasLocalRobotics || releaseRoboticsChecksum.contains(where: { $0 != "0" }) {' not in tail_no_comments:
    print("error: ThreeLiveRobotics in Package.swift must stay gated on hasLocalRobotics || releaseRoboticsChecksum.", file=sys.stderr)
    sys.exit(1)
if re.search(r'\b(targets|products)\s*\[', tail_no_comments):
    print("error: Package.swift robotics section must not mutate existing targets/products.", file=sys.stderr)
    sys.exit(1)
if re.search(r'\bThreeLive(Compiler|Kernels)\b', tail_no_comments):
    print("error: Package.swift robotics section must not reference ThreeLiveCompiler or ThreeLiveKernels.", file=sys.stderr)
    sys.exit(1)
if re.search(r'robotics', re.sub(r'//.*', '', footer_part), re.I):
    print("error: Package.swift Package(...) footer must not reference robotics directly.", file=sys.stderr)
    sys.exit(1)
PY
then
  failed=1
fi

if ! diff -u robotics/core/include/three_live_robotics.h robotics/ios/Sources/ThreeLiveRoboticsC/include/three_live_robotics.h; then
  echo "error: vendored SwiftPM header robotics/ios/Sources/ThreeLiveRoboticsC/include/three_live_robotics.h drifted from robotics/core/include/three_live_robotics.h." >&2
  failed=1
fi

if [[ "${failed}" -eq 0 ]]; then
  echo "Layer check passed: base three-live and robotics/core are cleanly separated."
fi
exit "${failed}"
