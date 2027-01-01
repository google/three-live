// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! URDF-to-GLB converter module.

pub mod glb_writer;
pub mod math;
pub mod mesh_loaders;
pub mod package_resolver;
pub mod parser;
pub mod xml;

pub use glb_writer::{
    build_robot_glb, ConversionResult, ConversionStats, FrontAxis, GlbBuildOptions,
};
pub use package_resolver::{
    normalize_lexical, read_bounded_file, read_bounded_string, PackageResolver,
    PackageResolverOptions,
};
pub use parser::{parse_urdf, ParsedUrdf};

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const MAX_URDF_FILE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ConvertUrdfOptions {
    pub front_axis: FrontAxis,
    pub include_collision: bool,
    pub physics: bool,
    pub package_map: BTreeMap<String, PathBuf>,
    pub package_roots: Vec<PathBuf>,
    pub use_env: bool,
    pub allow_outside_root: bool,
}

impl Default for ConvertUrdfOptions {
    fn default() -> Self {
        Self {
            front_axis: FrontAxis::Z,
            include_collision: false,
            physics: false,
            package_map: BTreeMap::new(),
            package_roots: Vec::new(),
            use_env: true,
            allow_outside_root: false,
        }
    }
}

/// Converts a URDF file on disk into a self-contained binary GLB 2.0 with `threeLive.robotics` v1 metadata.
pub fn convert_urdf_file_to_glb(
    urdf_path: &Path,
    options: ConvertUrdfOptions,
) -> Result<ConversionResult, String> {
    let abs_urdf = normalize_lexical(urdf_path);
    let xml = read_bounded_string(&abs_urdf, MAX_URDF_FILE_BYTES, "URDF file")?;
    let urdf_dir = abs_urdf.parent().unwrap_or_else(|| Path::new("."));
    convert_urdf_xml_to_glb(&xml, urdf_dir, options)
}

/// Converts a URDF XML string into a self-contained binary GLB 2.0.
pub fn convert_urdf_xml_to_glb(
    xml: &str,
    urdf_dir: &Path,
    options: ConvertUrdfOptions,
) -> Result<ConversionResult, String> {
    let urdf = parse_urdf(xml)?;
    let resolver = PackageResolver::new(PackageResolverOptions {
        urdf_dir: urdf_dir.to_path_buf(),
        package_map: options.package_map,
        package_roots: options.package_roots,
        use_env: options.use_env,
        allow_outside_root: options.allow_outside_root,
    });
    build_robot_glb(
        &urdf,
        &resolver,
        GlbBuildOptions {
            front_axis: options.front_axis,
            include_collision: options.include_collision,
            physics: options.physics,
        },
    )
}
