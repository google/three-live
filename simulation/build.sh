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

# Builds the simulation package for one or more platforms.
#
#   simulation/build.sh web       dist/, packed by `npm pack ./simulation`
#   simulation/build.sh android   the libraries packed by simulation/android
#   simulation/build.sh prebuilt-android   the same libraries, from the latest release
#   simulation/build.sh ios       ios/ThreeLiveSimulation.xcframework (macOS with Xcode only)
#   simulation/build.sh host      dist/host/, for tests and agent tools on this computer

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
target_dir="${CARGO_TARGET_DIR:-target}"
profile="${SIMULATION_PROFILE:-release}"

# Builds only the kind of library a platform needs.
build() { # <cdylib|staticlib> <rust target or "">
  cargo rustc --locked --profile "${profile}" -p three-live-sim-core --lib --crate-type "$1" \
    ${2:+--target "$2"}
}

web() {
  rustup target add wasm32-unknown-unknown >/dev/null
  build cdylib wasm32-unknown-unknown
  mkdir -p simulation/dist
  cp "${target_dir}/wasm32-unknown-unknown/${profile}/three_live_sim.wasm" simulation/dist/
  local name=simulation/dist/three-live-simulation
  node_modules/.bin/esbuild simulation/web/src/simulation.ts --bundle --minify --target=es2020 \
    --format=iife --global-name=ThreeLiveSimulation --outfile="${name}.min.js"
  node_modules/.bin/esbuild simulation/web/src/simulation.ts --bundle --target=es2020 \
    --format=esm --outfile="${name}.mjs"
  node_modules/.bin/tsc simulation/web/src/simulation.ts --declaration --emitDeclarationOnly \
    --strict --target es2020 --module es2020 --lib es2020,dom --outDir simulation/dist
  mv simulation/dist/simulation.d.ts "${name}.d.mts"
  cp LICENSE THIRD_PARTY_NOTICES.md simulation/dist/
  echo "WebAssembly: $(gzip -9 -c simulation/dist/three_live_sim.wasm | wc -c) bytes compressed"
}

android() {
  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-${HOME}/Android/Sdk}}"
  local ndk="${ANDROID_NDK_HOME:-$(ls -d "${sdk}"/ndk/* 2>/dev/null | sort -V | tail -n 1)}"
  [[ -d "${ndk}" ]] || { echo "error: set ANDROID_NDK_HOME to an Android NDK." >&2; exit 1; }
  local bin
  bin="$(ls -d "${ndk}"/toolchains/llvm/prebuilt/*/bin | head -n 1)"
  local out="simulation/android/src/main/jniLibs"
  rm -rf "${out}"
  local abi target clang variable
  while read -r abi target clang; do
    rustup target add "${target}" >/dev/null
    variable="CARGO_TARGET_$(tr 'a-z-' 'A-Z_' <<<"${target}")_LINKER"
    # 16 KB pages are required on newer devices.
    env "${variable}=${bin}/${clang}" RUSTFLAGS="-Clink-arg=-Wl,-z,max-page-size=16384 -Clink-arg=-Wl,-soname,libthree_live_sim.so" \
      cargo rustc --locked --profile "${profile}" -p three-live-sim-core --lib --crate-type cdylib --target "${target}"
    mkdir -p "${out}/${abi}"
    "${bin}/llvm-strip" -o "${out}/${abi}/libthree_live_sim.so" \
      "${target_dir}/${target}/${profile}/libthree_live_sim.so"
    echo "${abi}: $(gzip -9 -c "${out}/${abi}/libthree_live_sim.so" | wc -c) bytes compressed"
  done <<'ABIS'
arm64-v8a aarch64-linux-android aarch64-linux-android26-clang
armeabi-v7a armv7-linux-androideabi armv7a-linux-androideabi26-clang
x86_64 x86_64-linux-android x86_64-linux-android26-clang
ABIS
}

# For JitPack, which has no Rust. The version is set for all libraries in build_android_aar.sh.
prebuilt-android() {
  local version out="simulation/android/src/main/jniLibs" work
  version="$(sed -n 's/^PREBUILT_JNI_VERSION="\(.*\)"$/\1/p' scripts/build_android_aar.sh)"
  work="$(mktemp -d)"
  curl -fsSL --retry 5 -o "${work}/simulation.aar" \
    "https://github.com/google/three-live/releases/download/${version}/three-live-simulation-release.aar"
  unzip -q "${work}/simulation.aar" 'jni/*' -d "${work}"
  rm -rf "${out}"
  mkdir -p "$(dirname "${out}")"
  mv "${work}/jni" "${out}"
  rm -rf "${work}"
}

ios() {
  [[ "$(uname -s)" == Darwin ]] || { echo "error: the iOS framework needs macOS and Xcode." >&2; exit 1; }
  local work
  work="$(mktemp -d)"
  # Linked into one object that exports only the C interface, so that an app can also link other
  # Rust libraries, which carry their own copy of Rust's standard library.
  slice() { # <name> <sdk> <platform> <minimum> <rust target>...
    local name="$1" sdk="$2" platform="$3" minimum="$4"
    shift 4
    local parts=() target arch sdk_version
    sdk_version="$(xcrun --sdk "${sdk}" --show-sdk-version)"
    for target in "$@"; do
      rustup target add "${target}" >/dev/null
      build staticlib "${target}"
      arch="$([[ "${target}" == aarch64-* ]] && echo arm64 || echo x86_64)"
      xcrun --sdk "${sdk}" ld -r -arch "${arch}" \
        -platform_version "${platform}" "${minimum}" "${sdk_version}" \
        -exported_symbol '_three_live_sim_*' \
        -force_load "${target_dir}/${target}/${profile}/libthree_live_sim.a" \
        -o "${work}/${name}-${arch}.o"
      xcrun --sdk "${sdk}" libtool -static -o "${work}/${name}-${arch}.a" "${work}/${name}-${arch}.o"
      parts+=("${work}/${name}-${arch}.a")
    done
    mkdir -p "${work}/${name}"
    xcrun lipo -create "${parts[@]}" -output "${work}/${name}/libthree_live_sim.a"
  }
  slice ios iphoneos ios 15.0 aarch64-apple-ios
  slice simulator iphonesimulator ios-simulator 15.0 aarch64-apple-ios-sim x86_64-apple-ios
  slice macos macosx macos 12.0 aarch64-apple-darwin x86_64-apple-darwin
  rm -rf simulation/ios/ThreeLiveSimulation.xcframework
  xcodebuild -create-xcframework \
    -library "${work}/ios/libthree_live_sim.a" \
    -library "${work}/simulator/libthree_live_sim.a" \
    -library "${work}/macos/libthree_live_sim.a" \
    -output simulation/ios/ThreeLiveSimulation.xcframework
  echo "iOS: $(gzip -9 -c "${work}/ios/libthree_live_sim.a" | wc -c) bytes compressed, before linking"
  rm -rf "${work}"
}

host() {
  build cdylib ""
  mkdir -p simulation/dist/host
  local name=libthree_live_sim.so
  [[ "$(uname -s)" != Darwin ]] || name=libthree_live_sim.dylib
  cp "${target_dir}/${profile}/${name}" simulation/dist/host/
}

[[ $# -gt 0 ]] || { sed -n 's/^# \{0,1\}//p' "simulation/build.sh" | sed -n '/^Builds/,$p' >&2; exit 2; }
for platform in "$@"; do
  case "${platform}" in
    web|android|prebuilt-android|ios|host) "${platform}" ;;
    *) echo "error: unknown platform '${platform}'; use web, android, prebuilt-android, ios, or host." >&2; exit 2 ;;
  esac
done
