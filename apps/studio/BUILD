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

# Isolated Bazel target for Three-Live Studio when mounted inside an AetherUX
# workspace (see build.sh for standalone builds against AETHERUX_DIR).

load("//:defs.bzl", "aether_app_dist")

package(default_visibility = ["//visibility:public"])

_DIST_SRCS = glob(["src/**/*"])

_DIST_DATA = [
    "aether_app_config.json",
    "client_versions.json",
    "//core:styles",
    "//protocol:dictionary_files",
]

aether_app_dist(
    name = "dist",
    srcs = _DIST_SRCS,
    config = "aether_app_config.json",
    data = _DIST_DATA,
    entry_src = "src/index.tsx",
    native_view_vendor = ["//native_views:three_live_web_vendor"],
    out_dir_name = "dist",
)

aether_app_dist(
    name = "pages_dist",
    srcs = _DIST_SRCS,
    base_path = "",
    config = "aether_app_config.json",
    data = _DIST_DATA,
    entry_src = "src/index.tsx",
    mode = "production",
    native_view_vendor = ["//native_views:three_live_web_vendor"],
    out_dir_name = "pages_dist",
    url_style = "html",
)
