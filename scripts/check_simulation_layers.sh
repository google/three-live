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

# Keeps the three layers apart: three-live works without Rapier, and the simulation package knows
# nothing about games. Run from anywhere; needs cargo.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
failed=0

# Asks Cargo rather than reading Cargo.lock, which covers the whole workspace.
tree="$(cargo tree --locked -p three-live-compiler --all-features --target all -e normal,build)"
if grep -Ei 'rapier|parry|three-live-sim-core' <<<"${tree}"; then
  echo "error: three-live's compiler must not depend on Rapier or the simulation package." >&2
  failed=1
fi

if git grep -nIE -e 'rapier3d|@dimforge' -- three-live mobile compiler package.json Package.swift; then
  echo "error: the lines above are part of three-live, which must not load Rapier." >&2
  failed=1
fi

# Rules such as scores and damage belong to a game package built on this one.
if git grep -nIiwE -e '(score|health|damage|projectiles?|opponents?|npcs?|enem(y|ies)|weapons?|lives|aether\w*)' -- \
  simulation ':!simulation/README.md'; then
  echo "error: the simulation package must not contain game rules." >&2
  failed=1
fi

if [[ "${failed}" -eq 0 ]]; then
  echo "three-live has no Rapier, and the simulation package has no game rules."
fi
exit "${failed}"
