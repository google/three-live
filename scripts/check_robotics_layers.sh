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
  -- mobile/ compiler/ bin/ Package.swift 'three-live/' ':!three-live/src/robotics.ts' ':!three-live/src/plugins/robotics*.ts' ':!three-live/tests/robotics_plugin_test.ts'; then
  echo "error: base three-live packages must not depend directly on robotics." >&2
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
