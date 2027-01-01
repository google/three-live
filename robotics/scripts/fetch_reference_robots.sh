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

# Fetches the 3 permissively-licensed public reference robots at pinned commits into a scratch
# directory outside the repository for converter conformance tests:
#   1. TheRobotStudio SO-101 (Apache-2.0) — STL + relative paths + fixed gripper frame
#   2. Franka Emika Panda (Apache-2.0, moveit_resources) — COLLADA DAE + package:// + prismatic mimic
#   3. Unitree Go2 (BSD-3-Clause, unitree_ros) — COLLADA DAE + package:// + branching 4-leg tree

set -euo pipefail

DEST="${1:-${TMPDIR:-/tmp}/three-live-ref-robots-${UID:-$(id -u)}}"
if [[ -L "${DEST}" ]]; then
  echo "error: destination path must not be a symlink: ${DEST}" >&2
  exit 1
fi
mkdir -p -- "${DEST}"

fetch_sparse() {
  local dir="$1" repo="$2" sha="$3" sparse_path="$4"
  if [[ -L "${dir}" ]]; then
    echo "error: target directory must not be a symlink: ${dir}" >&2
    exit 1
  fi
  if [[ -d "${dir}/.git" ]] && [[ "$(git -C "${dir}" rev-parse HEAD 2>/dev/null || true)" == "${sha}" ]]; then
    return 0
  fi
  rm -rf -- "${dir}"
  git init -q -- "${dir}"
  git -C "${dir}" remote add origin "${repo}"
  git -C "${dir}" config core.sparseCheckout true
  git -C "${dir}" sparse-checkout set -- "${sparse_path}"
  git -C "${dir}" fetch -q --depth 1 --filter=blob:none origin "${sha}"
  git -C "${dir}" checkout -q FETCH_HEAD
}

fetch_sparse "${DEST}/so101" "https://github.com/TheRobotStudio/SO-ARM100.git" \
  "141aea7bcac2744d92998e30268c413202a56f96" "Simulation/SO101"

fetch_sparse "${DEST}/panda" "https://github.com/moveit/moveit_resources.git" \
  "e1657c128ea61621777a041e3783c9c7c93db4ca" "panda_description"

fetch_sparse "${DEST}/go2" "https://github.com/unitreerobotics/unitree_ros.git" \
  "247d4bb35c692b82bd83e39a9ef710d6747c9c53" "robots/go2_description"

echo "Reference robots ready in ${DEST}:"
echo "  SO-101: ${DEST}/so101/Simulation/SO101/so101_new_calib.urdf"
echo "  Panda:  ${DEST}/panda/panda_description/urdf/panda.urdf"
echo "  Go2:    ${DEST}/go2/robots/go2_description/urdf/go2_description.urdf"
