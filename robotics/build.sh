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

# Builds the optional robotics native library (`three-live-robotics-core`) for one or more platforms:
#
#   robotics/build.sh android   JNI .so libraries in robotics/android/src/main/jniLibs/
#   robotics/build.sh ios       robotics/ios/ThreeLiveRobotics.xcframework (macOS with Xcode only)
#   robotics/build.sh host      robotics/dist/host/ (JNI cdylib for JVM unit tests on this host)

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
target_dir="${CARGO_TARGET_DIR:-target}"
profile="${ROBOTICS_PROFILE:-release}"
profile_dir="${profile}"
[[ "${profile_dir}" == "dev" ]] && profile_dir="debug"

work_dirs=()
cleanup() {
  local d
  for d in "${work_dirs[@]:-}"; do
    if [[ -n "${d}" ]]; then
      rm -rf -- "${d}"
    fi
  done
}
trap cleanup EXIT

build_crate() { # <cdylib|staticlib> <features_csv_or_empty> <rust_target_or_empty>
  local crate_type="$1" features="$2" target="$3"
  local args=(rustc --locked --profile "${profile}" -p three-live-robotics-core --lib --crate-type "${crate_type}")
  [[ -n "${features}" ]] && args+=(--features "${features}")
  [[ -n "${target}" ]] && args+=(--target "${target}")
  cargo "${args[@]}"
}

android() {
  local sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-${HOME}/Android/Sdk}}"
  local ndk="${ANDROID_NDK_HOME:-}"
  if [[ -z "${ndk}" && -d "${sdk}/ndk" ]]; then
    ndk="$(find "${sdk}/ndk" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -V | tail -n 1 || true)"
  fi
  [[ -n "${ndk}" && -d "${ndk}" ]] || { echo "error: set ANDROID_NDK_HOME to an Android NDK." >&2; exit 1; }
  local bin=""
  if [[ -d "${ndk}/toolchains/llvm/prebuilt" ]]; then
    bin="$(find "${ndk}/toolchains/llvm/prebuilt" -mindepth 2 -maxdepth 2 -type d -name bin 2>/dev/null | head -n 1 || true)"
  fi
  [[ -n "${bin}" && -d "${bin}" ]] || { echo "error: Android NDK LLVM toolchain not found under ${ndk}." >&2; exit 1; }
  local out="robotics/android/src/main/jniLibs"
  rm -rf -- "${out}"
  local abi target clang variable
  while read -r abi target clang; do
    rustup target add "${target}" >/dev/null
    variable="CARGO_TARGET_$(tr 'a-z-' 'A-Z_' <<<"${target}")_LINKER"
    # 16 KB page alignment required for Android 15+ devices.
    env "${variable}=${bin}/${clang}" \
      RUSTFLAGS="-Clink-arg=-Wl,-z,max-page-size=16384 -Clink-arg=-Wl,-soname,libthree_live_robotics.so" \
      cargo rustc --locked --profile "${profile}" -p three-live-robotics-core --features jni \
        --lib --crate-type cdylib --target "${target}"
    mkdir -p -- "${out}/${abi}"
    "${bin}/llvm-strip" -o "${out}/${abi}/libthree_live_robotics.so" \
      "${target_dir}/${target}/${profile_dir}/libthree_live_robotics.so"
    echo "${abi}: $(gzip -9 -c "${out}/${abi}/libthree_live_robotics.so" | wc -c) bytes compressed"
  done <<'ABIS'
arm64-v8a aarch64-linux-android aarch64-linux-android26-clang
armeabi-v7a armv7-linux-androideabi armv7a-linux-androideabi26-clang
x86_64 x86_64-linux-android x86_64-linux-android26-clang
ABIS
}

ios() {
  [[ "$(uname -s)" == Darwin ]] || { echo "error: the iOS framework needs macOS and Xcode." >&2; exit 1; }
  local work
  work="$(mktemp -d)"
  work_dirs+=("${work}")
  # Relink into one object exporting ONLY `_three_live_robotics_*` C symbols so host apps can link
  # other Rust XCFrameworks (`ThreeLiveCompiler`, `ThreeLiveKernels`, `ThreeLiveSimulation`)
  # without duplicate Rust stdlib symbols.
  slice() { # <name> <sdk> <platform> <minimum> <rust target>...
    local name="$1" sdk="$2" platform="$3" minimum="$4"
    shift 4
    local parts=() target arch sdk_version sdk_path
    sdk_version="$(xcrun --sdk "${sdk}" --show-sdk-version)"
    sdk_path="$(xcrun --sdk "${sdk}" --show-sdk-path)"
    for target in "$@"; do
      rustup target add "${target}" >/dev/null
      IPHONEOS_DEPLOYMENT_TARGET=15.0 \
      MACOSX_DEPLOYMENT_TARGET=12.0 \
      XROS_DEPLOYMENT_TARGET=1.0 \
      SDKROOT="${sdk_path}" \
      build_crate staticlib "" "${target}"
      arch="$([[ "${target}" == aarch64-* ]] && echo arm64 || echo x86_64)"
      xcrun --sdk "${sdk}" ld -r -arch "${arch}" \
        -platform_version "${platform}" "${minimum}" "${sdk_version}" \
        -exported_symbol '_three_live_robotics_*' \
        -force_load "${target_dir}/${target}/${profile_dir}/libthree_live_robotics.a" \
        -o "${work}/${name}-${arch}.o"
      xcrun --sdk "${sdk}" libtool -static -o "${work}/${name}-${arch}.a" "${work}/${name}-${arch}.o"
      parts+=("${work}/${name}-${arch}.a")
    done
    mkdir -p -- "${work}/${name}"
    xcrun lipo -create "${parts[@]}" -output "${work}/${name}/libthree_live_robotics.a"
  }
  slice ios iphoneos ios 15.0 aarch64-apple-ios
  slice simulator iphonesimulator ios-simulator 15.0 aarch64-apple-ios-sim x86_64-apple-ios
  slice macos macosx macos 12.0 aarch64-apple-darwin x86_64-apple-darwin

  local xcf_args=(
    -library "${work}/ios/libthree_live_robotics.a"
    -library "${work}/simulator/libthree_live_robotics.a"
    -library "${work}/macos/libthree_live_robotics.a"
  )

  # Optional visionOS slices when both the visionOS Xcode SDK and Rust tier-3 targets are installed.
  if xcrun --sdk xros --show-sdk-path >/dev/null 2>&1 \
    && rustup target list --installed | grep -qx 'aarch64-apple-visionos' \
    && rustup target list --installed | grep -qx 'aarch64-apple-visionos-sim'; then
    slice xros xros xros 1.0 aarch64-apple-visionos
    slice xrsimulator xrsimulator xros-simulator 1.0 aarch64-apple-visionos-sim
    xcf_args+=(
      -library "${work}/xros/libthree_live_robotics.a"
      -library "${work}/xrsimulator/libthree_live_robotics.a"
    )
  fi

  rm -rf -- robotics/ios/ThreeLiveRobotics.xcframework
  xcodebuild -create-xcframework "${xcf_args[@]}" \
    -output robotics/ios/ThreeLiveRobotics.xcframework
  echo "iOS: $(gzip -9 -c "${work}/ios/libthree_live_robotics.a" | wc -c) bytes compressed, before linking"
}

host() {
  build_crate cdylib jni ""
  mkdir -p -- robotics/dist/host
  local name=libthree_live_robotics.so
  [[ "$(uname -s)" != Darwin ]] || name=libthree_live_robotics.dylib
  cp "${target_dir}/${profile_dir}/${name}" robotics/dist/host/
  echo "host: robotics/dist/host/${name} ($(wc -c < "robotics/dist/host/${name}") bytes)"
}

[[ $# -gt 0 ]] || { sed -n 's/^# \{0,1\}//p' "robotics/build.sh" | sed -n '/^Builds/,$p' >&2; exit 2; }
for platform in "$@"; do
  case "${platform}" in
    android|ios|host) "${platform}" ;;
    *) echo "error: unknown platform '${platform}'; use android, ios, or host." >&2; exit 2 ;;
  esac
done
