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
#
# Builds the small Rust library (`kernels`) for this computer, so that the Android unit tests,
# which run on desktop Java, can call it. Gradle looks for it in target/host-kernels.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="${CARGO_TARGET_DIR:-${ROOT_DIR}/target}"
OUT_DIR="${ROOT_DIR}/target/host-kernels"

# A separate target directory, because the full compiler builds a library with the same file name.
cargo build --release --lib \
    --manifest-path "${ROOT_DIR}/compiler/Cargo.toml" \
    --no-default-features --features kernels,jni \
    --target-dir "${TARGET_DIR}/host-kernels-build"

case "$(uname -s)" in
    Darwin) EXT=dylib ;;
    *) EXT=so ;;
esac
mkdir -p "${OUT_DIR}"
cp "${TARGET_DIR}/host-kernels-build/release/libthree_live_compiler.${EXT}" \
    "${OUT_DIR}/libthree_live_kernels.${EXT}"
echo "Built ${OUT_DIR}/libthree_live_kernels.${EXT}"
