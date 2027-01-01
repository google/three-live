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
# Builds the small Rust library (`kernels`) for every Android processor type, checks that Java can
# find its functions, and prints the size each adds to a download.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="${CARGO_TARGET_DIR:-${ROOT_DIR}/target}/android-kernels-build"
NDK="${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:-${HOME}/Android/Sdk}"/ndk/* 2>/dev/null | sort -V | tail -n 1)}"
BIN="$(ls -d "${NDK}"/toolchains/llvm/prebuilt/*/bin 2>/dev/null | head -n 1)"
if [[ -z "${BIN}" ]]; then
    echo "Error: no Android NDK found. Set ANDROID_NDK_HOME." >&2
    exit 1
fi

for entry in arm64-v8a:aarch64-linux-android:aarch64-linux-android \
    armeabi-v7a:armv7-linux-androideabi:armv7a-linux-androideabi \
    x86_64:x86_64-linux-android:x86_64-linux-android; do
    IFS=: read -r abi target clang <<<"${entry}"
    linker="CARGO_TARGET_$(tr 'a-z-' 'A-Z_' <<<"${target}")_LINKER"
    env "${linker}=${BIN}/${clang}26-clang" cargo build --quiet --release --lib \
        --manifest-path "${ROOT_DIR}/compiler/Cargo.toml" \
        --no-default-features --features kernels,jni \
        --target "${target}" --target-dir "${TARGET_DIR}"
    lib="${TARGET_DIR}/${target}/release/libthree_live_compiler.so"
    symbols="$("${BIN}/llvm-nm" -D --defined-only "${lib}")"
    for name in JNI_OnLoad Java_com_google_threelive_ThreeLiveNativeLayer_nativeLayerVersion \
        Java_com_google_threelive_ThreeLiveKernels_nativeAbiVersion; do
        if ! grep -q " ${name}\$" <<<"${symbols}"; then
            echo "Error: ${abi} does not export ${name}." >&2
            exit 1
        fi
    done
    "${BIN}/llvm-strip" -o "${lib}.stripped" "${lib}"
    printf '%-12s %8d bytes, %8d compressed\n' "${abi}" \
        "$(wc -c <"${lib}.stripped")" "$(gzip -9c "${lib}.stripped" | wc -c)"
done
