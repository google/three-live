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

//! Assembles a valid binary GLB 2.0 with `extras.threeLive.robotics` v1 metadata
//! from a parsed URDF and loaded mesh primitives, and validates the output in-process
//! against `three_live_robotics_core::RobotModel`.

use crate::urdf::math::{
    hypot3, mat4_scale, quat_from_urdf_rpy, quat_mul, quat_normalize, quat_rotate, srgb_to_linear,
    Vec3, Vec4, Q_ROS_TO_GLTF_FRONT_X, Q_ROS_TO_GLTF_FRONT_Z,
};
use crate::urdf::mesh_loaders::{
    build_box_primitive, build_cylinder_primitive, build_sphere_primitive, load_mesh_file,
    read_texture_file, transform_primitive, LoadedMaterial, LoadedMesh, LoadedPrimitive,
    LoadedTexture, TextureMime,
};
use crate::urdf::package_resolver::PackageResolver;
use crate::urdf::parser::{
    ParsedUrdf, UrdfGeometry, UrdfJoint, UrdfJointKind, UrdfMaterial, UrdfVisualOrCollision,
    MAX_KINEMATIC_DEPTH,
};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use three_live_robotics::RobotModel;

const MAX_OUTPUT_BIN_BYTES: usize = 1024 * 1024 * 1024;

#[inline]
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FrontAxis {
    #[default]
    Z,
    X,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct GlbBuildOptions {
    /// Which glTF axis ROS `+X` (forward) maps onto: `Z` (front toward camera, default) or `X` (side profile).
    pub front_axis: FrontAxis,
    /// Also emit `<collision>` meshes on a hidden `collision` layer (`KHR_node_visibility: false`).
    pub include_collision: bool,
    /// Also lower `threeLive.robotics.joint` into `extras.xr.joint` + `ANDROID_xr_scenecore`.
    pub physics: bool,
}

#[derive(Debug, Clone)]
pub struct ConversionStats {
    pub robot_name: String,
    pub link_count: usize,
    pub movable_joint_count: usize,
    pub mimic_joint_count: usize,
    pub frame_count: usize,
    pub mesh_count: usize,
    pub triangle_count: usize,
    pub glb_bytes: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ConversionResult {
    pub glb: Vec<u8>,
    pub stats: ConversionStats,
}

fn default_visual_material() -> LoadedMaterial {
    LoadedMaterial {
        name: Some("default_robot_material".to_string()),
        base_color_factor: [0.7, 0.72, 0.75, 1.0],
        metallic_factor: 0.1,
        roughness_factor: 0.55,
        emissive_factor: None,
        base_color_texture: None,
        double_sided: false,
    }
}

fn default_collision_material() -> LoadedMaterial {
    LoadedMaterial {
        name: Some("collision_material".to_string()),
        base_color_factor: [0.15, 0.55, 0.9, 0.35],
        metallic_factor: 0.0,
        roughness_factor: 0.8,
        emissive_factor: None,
        base_color_texture: None,
        double_sided: false,
    }
}

#[inline]
fn is_identity_vec3(v: Vec3) -> bool {
    v[0].abs() < 1e-12 && v[1].abs() < 1e-12 && v[2].abs() < 1e-12
}

#[inline]
fn is_identity_quat(q: Vec4) -> bool {
    q[0].abs() < 1e-12
        && q[1].abs() < 1e-12
        && q[2].abs() < 1e-12
        && (q[3].abs() - 1.0).abs() < 1e-12
}

#[inline]
fn clamp_mat_num(v: f64, fb: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        fb
    }
}

#[derive(PartialEq, Eq, Hash)]
struct MaterialKey {
    bcf: [i64; 4],
    metallic: i64,
    roughness: i64,
    emissive: Option<[i64; 3]>,
    double_sided: bool,
    tex_idx: Option<usize>,
}

/// Builds a valid binary GLB 2.0 from a parsed URDF and `PackageResolver`,
/// self-validating the emitted bytes against `three_live_robotics_core::RobotModel`.
pub fn build_robot_glb(
    urdf: &ParsedUrdf,
    resolver: &PackageResolver,
    opts: GlbBuildOptions,
) -> Result<ConversionResult, String> {
    let mut warnings = urdf.warnings.clone();
    let resolve_sub = |rel: &str, base: &Path| -> Result<PathBuf, String> {
        resolver.resolve(rel, Some(base)).map(|r| r.abs_path)
    };

    // 1. Pre-resolve & load every referenced mesh file, collecting ALL missing-file errors at once.
    let mut mesh_errors: Vec<String> = Vec::new();
    let mut loaded_file_cache: HashMap<PathBuf, LoadedMesh> = HashMap::new();
    let mut load_geometry = |geom: &UrdfGeometry, label: &str| -> Option<Vec<LoadedPrimitive>> {
        match geom {
            UrdfGeometry::Box { size } => Some(vec![build_box_primitive(*size)]),
            UrdfGeometry::Cylinder { radius, length } => {
                Some(vec![build_cylinder_primitive(*radius, *length, 28)])
            }
            UrdfGeometry::Sphere { radius } => Some(vec![build_sphere_primitive(*radius, 24, 16)]),
            UrdfGeometry::Mesh { filename, scale } => {
                let resolved_path = match resolver.resolve(filename, None) {
                    Ok(r) => r.abs_path,
                    Err(e) => {
                        mesh_errors.push(format!("{label}: {e}"));
                        return None;
                    }
                };
                if !loaded_file_cache.contains_key(&resolved_path) {
                    match load_mesh_file(&resolved_path, Some(&resolve_sub)) {
                        Ok(loaded) => {
                            let base_name = resolved_path
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or(filename);
                            for w in &loaded.warnings {
                                warnings.push(format!("{base_name}: {w}"));
                            }
                            loaded_file_cache.insert(resolved_path.clone(), loaded);
                        }
                        Err(e) => {
                            mesh_errors.push(format!("{label} (\"{filename}\"): {e}"));
                            return None;
                        }
                    }
                }
                let loaded = &loaded_file_cache[&resolved_path];
                let [sx, sy, sz] = *scale;
                if (sx - 1.0).abs() < 1e-12 && (sy - 1.0).abs() < 1e-12 && (sz - 1.0).abs() < 1e-12
                {
                    return Some(loaded.primitives.clone());
                }
                let sm = mat4_scale(sx, sy, sz);
                let mut scaled = Vec::with_capacity(loaded.primitives.len());
                for p in &loaded.primitives {
                    match transform_primitive(p, sm) {
                        Ok(tp) => scaled.push(tp),
                        Err(e) => {
                            mesh_errors.push(format!("{label} (\"{filename}\"): {e}"));
                            return None;
                        }
                    }
                }
                Some(scaled)
            }
        }
    };

    // Pre-pass in deterministic link declaration order.
    // Keyed by (link_name, is_collision, index).
    let mut prepared_geoms: HashMap<(String, bool, usize), Vec<LoadedPrimitive>> = HashMap::new();
    for link_name in &urdf.link_order {
        let link = &urdf.links[link_name];
        for (i, v) in link.visuals.iter().enumerate() {
            if let Some(prims) =
                load_geometry(&v.geometry, &format!("link \"{link_name}\" visual[{i}]"))
            {
                prepared_geoms.insert((link_name.clone(), false, i), prims);
            }
        }
        if opts.include_collision {
            for (i, c) in link.collisions.iter().enumerate() {
                if let Some(prims) =
                    load_geometry(&c.geometry, &format!("link \"{link_name}\" collision[{i}]"))
                {
                    prepared_geoms.insert((link_name.clone(), true, i), prims);
                }
            }
        }
    }

    if !mesh_errors.is_empty() {
        let plural = if mesh_errors.len() == 1 { "" } else { "s" };
        return Err(format!(
            "Failed to load {} mesh asset{plural}:\n- {}",
            mesh_errors.len(),
            mesh_errors.join("\n- ")
        ));
    }

    #[derive(Clone, Copy)]
    struct TextureDedupEntry {
        tex_idx: usize,
        bin_offset: usize,
        bin_len: usize,
    }

    // 2. glTF 2.0 binary accumulation buffers.
    struct GlbBuilder<'a> {
        resolver: &'a PackageResolver,
        warnings: &'a mut Vec<String>,
        bin: Vec<u8>,
        buffer_views: Vec<Value>,
        accessors: Vec<Value>,
        images: Vec<Value>,
        textures: Vec<Value>,
        materials: Vec<Value>,
        meshes: Vec<Value>,
        nodes: Vec<Value>,
        extensions_used: BTreeSet<String>,
        material_cache: HashMap<MaterialKey, usize>,
        /// Maps `(mime, len, fnv1a_64)` -> bucket entries so dedup compares exact bytes directly
        /// against `self.bin` without retaining duplicate copies in memory.
        texture_buckets: HashMap<(TextureMime, usize, u64), Vec<TextureDedupEntry>>,
        urdf_texture_cache: HashMap<String, Option<LoadedTexture>>,
        gltf_mesh_cache: HashMap<String, (usize, usize)>,
        total_triangles: usize,
    }

    impl<'a> GlbBuilder<'a> {
        fn push_bytes(
            &mut self,
            data: &[u8],
            target: Option<u32>,
        ) -> Result<(usize, usize), String> {
            let pad = (4 - (self.bin.len() % 4)) % 4;
            let new_len = self
                .bin
                .len()
                .checked_add(pad)
                .and_then(|v| v.checked_add(data.len()))
                .ok_or_else(|| "output GLB binary buffer size overflow".to_string())?;
            if new_len > MAX_OUTPUT_BIN_BYTES {
                return Err(format!(
                    "output GLB binary buffer ({new_len} bytes) exceeds limit ({MAX_OUTPUT_BIN_BYTES} bytes)"
                ));
            }
            if pad > 0 {
                self.bin.resize(self.bin.len() + pad, 0);
            }
            let byte_offset = self.bin.len();
            self.bin.extend_from_slice(data);
            let mut bv = Map::new();
            bv.insert("buffer".into(), json!(0));
            bv.insert("byteOffset".into(), json!(byte_offset));
            bv.insert("byteLength".into(), json!(data.len()));
            if let Some(t) = target {
                bv.insert("target".into(), json!(t));
            }
            let idx = self.buffer_views.len();
            self.buffer_views.push(Value::Object(bv));
            Ok((idx, byte_offset))
        }

        fn push_float_accessor(
            &mut self,
            arr: &[f32],
            ty: &str,
            with_bounds: bool,
        ) -> Result<usize, String> {
            let comps = if ty == "VEC3" { 3 } else { 2 };
            if arr.is_empty() || !arr.len().is_multiple_of(comps) {
                return Err(format!("cannot emit empty or misaligned {ty} accessor"));
            }
            let count = arr.len() / comps;
            let mut bytes = Vec::with_capacity(arr.len() * 4);
            for &v in arr {
                if !v.is_finite() {
                    return Err(format!("cannot emit non-finite float in {ty} accessor"));
                }
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            let (bv_idx, _) = self.push_bytes(&bytes, Some(34962 /* ARRAY_BUFFER */))?;
            let mut acc = Map::new();
            acc.insert("bufferView".into(), json!(bv_idx));
            acc.insert("componentType".into(), json!(5126 /* FLOAT */));
            acc.insert("count".into(), json!(count));
            acc.insert("type".into(), json!(ty));
            if with_bounds {
                let mut min = [f32::INFINITY; 3];
                let mut max = [f32::NEG_INFINITY; 3];
                for chunk in arr.as_chunks::<3>().0 {
                    for c in 0..3 {
                        if chunk[c] < min[c] {
                            min[c] = chunk[c];
                        }
                        if chunk[c] > max[c] {
                            max[c] = chunk[c];
                        }
                    }
                }
                acc.insert("min".into(), json!([min[0], min[1], min[2]]));
                acc.insert("max".into(), json!([max[0], max[1], max[2]]));
            }
            let idx = self.accessors.len();
            self.accessors.push(Value::Object(acc));
            Ok(idx)
        }

        fn push_index_accessor(
            &mut self,
            indices: &[u32],
            vert_count: usize,
        ) -> Result<usize, String> {
            if indices.is_empty() {
                return Err("cannot emit empty index accessor".to_string());
            }
            let mut max_idx = 0u32;
            for &v in indices {
                if v as usize >= vert_count {
                    return Err(format!("mesh index {v} exceeds vertex count {vert_count}"));
                }
                if v > max_idx {
                    max_idx = v;
                }
            }
            // Avoid 0xFFFF primitive-restart index on WebGPU/Metal.
            let (bytes, component_type) = if max_idx < 65_535 {
                let mut b = Vec::with_capacity(indices.len() * 2);
                for &v in indices {
                    b.extend_from_slice(&(v as u16).to_le_bytes());
                }
                (b, 5123u32 /* UNSIGNED_SHORT */)
            } else {
                let mut b = Vec::with_capacity(indices.len() * 4);
                for &v in indices {
                    b.extend_from_slice(&v.to_le_bytes());
                }
                (b, 5125u32 /* UNSIGNED_INT */)
            };
            let (bv_idx, _) = self.push_bytes(&bytes, Some(34963 /* ELEMENT_ARRAY_BUFFER */))?;
            let idx = self.accessors.len();
            self.accessors.push(json!({
                "bufferView": bv_idx,
                "componentType": component_type,
                "count": indices.len(),
                "type": "SCALAR",
            }));
            Ok(idx)
        }

        fn get_or_create_material(&mut self, mat: &LoadedMaterial) -> Result<usize, String> {
            let bcf = [
                clamp_mat_num(mat.base_color_factor[0], 0.8),
                clamp_mat_num(mat.base_color_factor[1], 0.8),
                clamp_mat_num(mat.base_color_factor[2], 0.8),
                clamp_mat_num(mat.base_color_factor[3], 1.0),
            ];
            let metallic = clamp_mat_num(mat.metallic_factor, 0.1);
            let roughness = clamp_mat_num(mat.roughness_factor, 0.55);
            let emissive = mat.emissive_factor.map(|e| {
                [clamp_mat_num(e[0], 0.0), clamp_mat_num(e[1], 0.0), clamp_mat_num(e[2], 0.0)]
            });

            let tex_idx = if let Some(t) =
                mat.base_color_texture.as_ref().filter(|t| !t.bytes.is_empty())
            {
                let bucket_key = (t.mime_type, t.bytes.len(), fnv1a_64(&t.bytes));
                let existing = self.texture_buckets.get(&bucket_key).and_then(|entries| {
                    entries.iter().find_map(|e| {
                        (&self.bin[e.bin_offset..e.bin_offset + e.bin_len] == t.bytes.as_ref())
                            .then_some(e.tex_idx)
                    })
                });
                if let Some(ti) = existing {
                    Some(ti)
                } else {
                    let (bv_idx, bin_off) = self.push_bytes(&t.bytes, None)?;
                    let img_idx = self.images.len();
                    self.images.push(json!({
                        "bufferView": bv_idx,
                        "mimeType": t.mime_type.as_str(),
                    }));
                    let ti = self.textures.len();
                    self.textures.push(json!({ "source": img_idx }));
                    self.texture_buckets.entry(bucket_key).or_default().push(TextureDedupEntry {
                        tex_idx: ti,
                        bin_offset: bin_off,
                        bin_len: t.bytes.len(),
                    });
                    Some(ti)
                }
            } else {
                None
            };

            let key = MaterialKey {
                bcf: [
                    (bcf[0] * 1e4).round() as i64,
                    (bcf[1] * 1e4).round() as i64,
                    (bcf[2] * 1e4).round() as i64,
                    (bcf[3] * 1e4).round() as i64,
                ],
                metallic: (metallic * 1e3).round() as i64,
                roughness: (roughness * 1e3).round() as i64,
                emissive: emissive.map(|e| {
                    [
                        (e[0] * 1e4).round() as i64,
                        (e[1] * 1e4).round() as i64,
                        (e[2] * 1e4).round() as i64,
                    ]
                }),
                double_sided: mat.double_sided,
                tex_idx,
            };
            if let Some(&existing) = self.material_cache.get(&key) {
                return Ok(existing);
            }

            let mut pbr = Map::new();
            pbr.insert("baseColorFactor".into(), json!(bcf));
            pbr.insert("metallicFactor".into(), json!(metallic));
            pbr.insert("roughnessFactor".into(), json!(roughness));
            if let Some(ti) = tex_idx {
                pbr.insert("baseColorTexture".into(), json!({ "index": ti }));
            }

            let mut gltf_mat = Map::new();
            if let Some(ref name) = mat.name {
                gltf_mat.insert("name".into(), json!(name));
            }
            gltf_mat.insert("pbrMetallicRoughness".into(), Value::Object(pbr));
            if let Some(e) = emissive {
                gltf_mat.insert("emissiveFactor".into(), json!(e));
            }
            if bcf[3] < 0.999 {
                gltf_mat.insert("alphaMode".into(), json!("BLEND"));
            }
            if mat.double_sided {
                gltf_mat.insert("doubleSided".into(), json!(true));
            }
            let idx = self.materials.len();
            self.materials.push(Value::Object(gltf_mat));
            self.material_cache.insert(key, idx);
            Ok(idx)
        }

        fn resolve_urdf_override_mat(
            &mut self,
            um: Option<&UrdfMaterial>,
            fallback: &LoadedMaterial,
        ) -> Option<LoadedMaterial> {
            let um = um?;
            if um.rgba.is_none() && um.texture_filename.is_none() {
                return None;
            }
            let base_color_texture = if let Some(ref tex_fn) = um.texture_filename {
                if let Some(cached) = self.urdf_texture_cache.get(tex_fn) {
                    cached.clone()
                } else {
                    let loaded = match self.resolver.resolve(tex_fn, None) {
                        Ok(resolved) => read_texture_file(&resolved.abs_path, self.warnings),
                        Err(e) => {
                            self.warnings.push(format!("material texture \"{tex_fn}\": {e}"));
                            None
                        }
                    };
                    self.urdf_texture_cache.insert(tex_fn.clone(), loaded.clone());
                    loaded
                }
            } else {
                None
            };
            if um.rgba.is_none() && base_color_texture.is_none() {
                return None;
            }
            let base_color_factor = match um.rgba {
                Some(rgba) => [
                    srgb_to_linear(rgba[0]),
                    srgb_to_linear(rgba[1]),
                    srgb_to_linear(rgba[2]),
                    rgba[3].clamp(0.0, 1.0),
                ],
                None => [1.0, 1.0, 1.0, 1.0],
            };
            Some(LoadedMaterial {
                name: um.name.clone(),
                base_color_factor,
                metallic_factor: fallback.metallic_factor,
                roughness_factor: fallback.roughness_factor,
                emissive_factor: None,
                base_color_texture,
                double_sided: false,
            })
        }

        fn emit_gltf_mesh(
            &mut self,
            item: &UrdfVisualOrCollision,
            prims: &[LoadedPrimitive],
            is_collision: bool,
            label: &str,
        ) -> Result<usize, String> {
            let default_vis = default_visual_material();
            let default_col = default_collision_material();
            let override_mat = if is_collision {
                Some(default_col.clone())
            } else {
                self.resolve_urdf_override_mat(item.material.as_ref(), &default_vis)
            };

            let cache_key = if let UrdfGeometry::Mesh { ref filename, scale } = item.geometry {
                let mat_sig = match &override_mat {
                    Some(m) => format!(
                        "{:?}|{:?}",
                        m.base_color_factor.map(f64::to_bits),
                        item.material.as_ref().and_then(|um| um.texture_filename.as_deref())
                    ),
                    None => "mesh-own".to_string(),
                };
                let key = format!(
                    "{filename}|{},{},{}|{}|{mat_sig}",
                    scale[0].to_bits(),
                    scale[1].to_bits(),
                    scale[2].to_bits(),
                    if is_collision { "col" } else { "vis" }
                );
                if let Some(&(mesh_idx, tris)) = self.gltf_mesh_cache.get(&key) {
                    self.total_triangles += tris;
                    return Ok(mesh_idx);
                }
                Some(key)
            } else {
                None
            };

            let mut gltf_prims = Vec::with_capacity(prims.len());
            let mut mesh_tris = 0usize;
            for p in prims {
                let pos_acc = self.push_float_accessor(&p.positions, "VEC3", true)?;
                let norm_acc = self.push_float_accessor(&p.normals, "VEC3", false)?;
                let mut attrs = Map::new();
                attrs.insert("POSITION".into(), json!(pos_acc));
                attrs.insert("NORMAL".into(), json!(norm_acc));
                if let Some(ref uvs) = p.uvs {
                    let uv_acc = self.push_float_accessor(uvs, "VEC2", false)?;
                    attrs.insert("TEXCOORD_0".into(), json!(uv_acc));
                }
                let idx_acc = self.push_index_accessor(&p.indices, p.positions.len() / 3)?;
                mesh_tris += p.indices.len() / 3;
                let mat_to_use = if is_collision {
                    &default_col
                } else {
                    p.material.as_ref().or(override_mat.as_ref()).unwrap_or(&default_vis)
                };
                let mat_idx = self.get_or_create_material(mat_to_use)?;
                gltf_prims.push(json!({
                    "attributes": Value::Object(attrs),
                    "indices": idx_acc,
                    "material": mat_idx,
                }));
            }

            let mesh_index = self.meshes.len();
            self.meshes.push(json!({ "name": label, "primitives": gltf_prims }));
            self.total_triangles += mesh_tris;
            if let Some(key) = cache_key {
                self.gltf_mesh_cache.insert(key, (mesh_index, mesh_tris));
            }
            Ok(mesh_index)
        }
    }

    let mut b = GlbBuilder {
        resolver,
        warnings: &mut warnings,
        bin: Vec::new(),
        buffer_views: Vec::new(),
        accessors: Vec::new(),
        images: Vec::new(),
        textures: Vec::new(),
        materials: Vec::new(),
        meshes: Vec::new(),
        nodes: Vec::new(),
        extensions_used: BTreeSet::new(),
        material_cache: HashMap::new(),
        texture_buckets: HashMap::new(),
        urdf_texture_cache: HashMap::new(),
        gltf_mesh_cache: HashMap::new(),
        total_triangles: 0,
    };

    // 3. Emit glTF node hierarchy: RobotRoot -> rootLink -> ...
    let root_quat = match opts.front_axis {
        FrontAxis::X => Q_ROS_TO_GLTF_FRONT_X,
        FrontAxis::Z => Q_ROS_TO_GLTF_FRONT_Z,
    };
    let robot_root_index = b.nodes.len();
    b.nodes.push(json!({
        "name": urdf.robot_name,
        "rotation": root_quat,
        "children": [],
        "extras": {
            "semanticId": urdf.robot_name,
            "semanticType": "robotics.robot",
            "threeLive": {
                "robotics": {
                    "version": 1,
                    "sourceFormat": "urdf",
                    "sourceFrame": "ros-rep103",
                }
            }
        }
    }));

    let mut link_count = 0usize;
    let mut movable_joint_count = 0usize;
    let mut mimic_joint_count = 0usize;
    let mut frame_count = 0usize;

    fn build_joint_payload(j: &UrdfJoint) -> Value {
        let mut out = Map::new();
        out.insert("id".into(), json!(j.name));
        out.insert("kind".into(), json!(j.kind.as_str()));
        if j.kind != UrdfJointKind::Fixed {
            out.insert("axis".into(), json!(j.axis));
        }
        if matches!(j.kind, UrdfJointKind::Revolute | UrdfJointKind::Prismatic) {
            if let Some(lo) = j.lower {
                out.insert("lower".into(), json!(lo));
            }
            if let Some(hi) = j.upper {
                out.insert("upper".into(), json!(hi));
            }
        }
        if let Some(ref m) = j.mimic {
            out.insert(
                "mimic".into(),
                json!({
                    "joint": m.joint,
                    "multiplier": m.multiplier,
                    "offset": m.offset,
                }),
            );
        }
        Value::Object(out)
    }

    fn build_xr_joint_payload(
        j: &UrdfJoint,
        world_bind_quat: Vec4,
        warnings: &mut Vec<String>,
    ) -> Option<Value> {
        if j.kind == UrdfJointKind::Fixed {
            return None;
        }
        let ty = if j.kind == UrdfJointKind::Prismatic { "slider" } else { "hinge" };
        let world_axis_raw = quat_rotate(world_bind_quat, j.axis);
        let alen = hypot3(world_axis_raw[0], world_axis_raw[1], world_axis_raw[2]);
        let axis = if alen.is_finite() && alen > 1e-12 {
            [world_axis_raw[0] / alen, world_axis_raw[1] / alen, world_axis_raw[2] / alen]
        } else {
            [0.0, 1.0, 0.0]
        };

        let limits = match (j.kind, j.lower, j.upper) {
            (UrdfJointKind::Revolute, Some(lo), Some(hi)) => {
                let lo_deg = lo.to_degrees();
                let hi_deg = hi.to_degrees();
                let c_lo = lo_deg.clamp(-360.0, 360.0);
                let c_hi = hi_deg.clamp(-360.0, 360.0);
                if (c_lo - lo_deg).abs() > 1e-6 || (c_hi - hi_deg).abs() > 1e-6 {
                    warnings.push(format!(
                        "joint \"{}\": clamped xr.joint hinge limits [{lo_deg:.1}, {hi_deg:.1}] deg to [-360, 360]",
                        j.name
                    ));
                }
                json!([c_lo, c_hi])
            }
            (UrdfJointKind::Prismatic, Some(lo), Some(hi)) => {
                let c_lo = lo.clamp(-100.0, 100.0);
                let c_hi = hi.clamp(-100.0, 100.0);
                if (c_lo - lo).abs() > 1e-6 || (c_hi - hi).abs() > 1e-6 {
                    warnings.push(format!(
                        "joint \"{}\": clamped xr.joint slider limits [{lo}, {hi}] m to [-100, 100]",
                        j.name
                    ));
                }
                json!([c_lo, c_hi])
            }
            _ => Value::Null,
        };

        Some(json!({
            "type": ty,
            "target": j.parent,
            "anchor": [0, 0, 0],
            "axis": axis,
            "limits": limits,
            "stiffness": 0,
            "damping": 0.5,
            "restLength": 0,
            "motorSpeed": 0,
            "motorMaxForce": 0,
        }))
    }

    fn is_pure_frame_link(
        urdf: &ParsedUrdf,
        link_name: &str,
        incoming: Option<&UrdfJoint>,
    ) -> bool {
        let Some(j) = incoming else { return false };
        if j.kind != UrdfJointKind::Fixed {
            return false;
        }
        let Some(link) = urdf.links.get(link_name) else { return false };
        let has_children = urdf.children_by_link.get(link_name).is_some_and(|c| !c.is_empty());
        !has_children && link.visuals.is_empty() && link.collisions.is_empty()
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_link(
        urdf: &ParsedUrdf,
        link_name: &str,
        incoming_joint: Option<&UrdfJoint>,
        parent_world_quat: Vec4,
        depth: usize,
        opts: GlbBuildOptions,
        prepared_geoms: &HashMap<(String, bool, usize), Vec<LoadedPrimitive>>,
        b: &mut GlbBuilder<'_>,
        link_count: &mut usize,
        movable_joint_count: &mut usize,
        mimic_joint_count: &mut usize,
        frame_count: &mut usize,
    ) -> Result<usize, String> {
        if depth > MAX_KINEMATIC_DEPTH {
            return Err(format!(
                "URDF kinematic tree exceeds maximum depth ({MAX_KINEMATIC_DEPTH}) at link \"{link_name}\""
            ));
        }
        let link = &urdf.links[link_name];
        let child_joint_idxs =
            urdf.children_by_link.get(link_name).map(Vec::as_slice).unwrap_or(&[]);
        let is_pure_frame = is_pure_frame_link(urdf, link_name, incoming_joint);

        let mut node = Map::new();
        node.insert("name".into(), json!(link_name));
        let mut local_bind_quat: Vec4 = [0.0, 0.0, 0.0, 1.0];
        if let Some(j) = incoming_joint {
            if !is_identity_vec3(j.origin.xyz) {
                node.insert("translation".into(), json!(j.origin.xyz));
            }
            local_bind_quat = quat_from_urdf_rpy(j.origin.rpy[0], j.origin.rpy[1], j.origin.rpy[2]);
            if !is_identity_quat(local_bind_quat) {
                node.insert("rotation".into(), json!(local_bind_quat));
            }
        }
        let world_bind_quat = quat_normalize(quat_mul(parent_world_quat, local_bind_quat));

        let mut robotics_ext = Map::new();
        robotics_ext.insert("version".into(), json!(1));
        if is_pure_frame {
            robotics_ext.insert("frame".into(), json!(true));
            *frame_count += 1;
        } else {
            *link_count += 1;
        }
        if let Some(j) = incoming_joint {
            robotics_ext.insert("joint".into(), build_joint_payload(j));
            if j.kind != UrdfJointKind::Fixed {
                *movable_joint_count += 1;
                if j.mimic.is_some() {
                    *mimic_joint_count += 1;
                }
            }
        }

        // Mirror pure fixed leaf frame children into parent link's `extras.frames`.
        let mut mirrored_frames = Map::new();
        if !is_pure_frame {
            for &ji in child_joint_idxs {
                let cj = &urdf.joints[ji];
                if is_pure_frame_link(urdf, &cj.child, Some(cj)) {
                    let fq =
                        quat_from_urdf_rpy(cj.origin.rpy[0], cj.origin.rpy[1], cj.origin.rpy[2]);
                    mirrored_frames.insert(
                        cj.child.clone(),
                        json!({
                            "position": cj.origin.xyz,
                            "normal": quat_rotate(fq, [0.0, 0.0, 1.0]),
                            "up": quat_rotate(fq, [0.0, 1.0, 0.0]),
                        }),
                    );
                }
            }
        }

        let mut extras = Map::new();
        extras.insert("semanticId".into(), json!(link_name));
        extras.insert(
            "semanticType".into(),
            json!(if is_pure_frame { "robotics.frame" } else { "robotics.link" }),
        );
        if !mirrored_frames.is_empty() {
            extras.insert("frames".into(), Value::Object(mirrored_frames));
        }
        extras.insert("threeLive".into(), json!({ "robotics": Value::Object(robotics_ext) }));

        if opts.physics {
            if let Some(j) = incoming_joint {
                if let Some(xr_joint) = build_xr_joint_payload(j, world_bind_quat, b.warnings) {
                    extras.insert("xr".into(), json!({ "joint": xr_joint.clone() }));
                    node.insert(
                        "extensions".into(),
                        json!({
                            "ANDROID_xr_scenecore": {
                                "schemaVersion": 1,
                                "joint": xr_joint,
                            }
                        }),
                    );
                    b.extensions_used.insert("ANDROID_xr_scenecore".to_string());
                }
            }
        }
        node.insert("extras".into(), Value::Object(extras));

        let node_index = b.nodes.len();
        b.nodes.push(Value::Object(node));

        let mut children: Vec<usize> = Vec::new();

        // Emit visual mesh children (layer: "visual").
        for (i, vis) in link.visuals.iter().enumerate() {
            let Some(prims) = prepared_geoms.get(&(link_name.to_string(), false, i)) else {
                continue;
            };
            if prims.is_empty() {
                continue;
            }
            let mesh_index =
                b.emit_gltf_mesh(vis, prims, false, &format!("{link_name}__visual_{i}"))?;
            let mut v_node = Map::new();
            let v_name = vis
                .name
                .as_deref()
                .map_or_else(|| format!("{link_name}__visual_{i}"), str::to_string);
            v_node.insert("name".into(), json!(v_name));
            v_node.insert("mesh".into(), json!(mesh_index));
            v_node.insert("extras".into(), json!({ "layer": "visual" }));
            if !is_identity_vec3(vis.origin.xyz) {
                v_node.insert("translation".into(), json!(vis.origin.xyz));
            }
            let q = quat_from_urdf_rpy(vis.origin.rpy[0], vis.origin.rpy[1], vis.origin.rpy[2]);
            if !is_identity_quat(q) {
                v_node.insert("rotation".into(), json!(q));
            }
            children.push(b.nodes.len());
            b.nodes.push(Value::Object(v_node));
        }

        // Optional hidden collision mesh children (layer: "collision").
        if opts.include_collision {
            for (i, col) in link.collisions.iter().enumerate() {
                let Some(prims) = prepared_geoms.get(&(link_name.to_string(), true, i)) else {
                    continue;
                };
                if prims.is_empty() {
                    continue;
                }
                let mesh_index =
                    b.emit_gltf_mesh(col, prims, true, &format!("{link_name}__collision_{i}"))?;
                let mut c_node = Map::new();
                let c_name = col
                    .name
                    .as_deref()
                    .map_or_else(|| format!("{link_name}__collision_{i}"), str::to_string);
                c_node.insert("name".into(), json!(c_name));
                c_node.insert("mesh".into(), json!(mesh_index));
                c_node.insert("extras".into(), json!({ "layer": "collision" }));
                c_node.insert(
                    "extensions".into(),
                    json!({ "KHR_node_visibility": { "visible": false } }),
                );
                b.extensions_used.insert("KHR_node_visibility".to_string());
                if !is_identity_vec3(col.origin.xyz) {
                    c_node.insert("translation".into(), json!(col.origin.xyz));
                }
                let q = quat_from_urdf_rpy(col.origin.rpy[0], col.origin.rpy[1], col.origin.rpy[2]);
                if !is_identity_quat(q) {
                    c_node.insert("rotation".into(), json!(q));
                }
                children.push(b.nodes.len());
                b.nodes.push(Value::Object(c_node));
            }
        }

        // Emit child links/frames recursively.
        for &ji in child_joint_idxs {
            let cj = &urdf.joints[ji];
            let child_idx = emit_link(
                urdf,
                &cj.child,
                Some(cj),
                world_bind_quat,
                depth + 1,
                opts,
                prepared_geoms,
                b,
                link_count,
                movable_joint_count,
                mimic_joint_count,
                frame_count,
            )?;
            children.push(child_idx);
        }

        if !children.is_empty() {
            if let Some(obj) = b.nodes[node_index].as_object_mut() {
                obj.insert("children".into(), json!(children));
            }
        }
        Ok(node_index)
    }

    let root_link_node = emit_link(
        urdf,
        &urdf.root_link,
        None,
        root_quat,
        0,
        opts,
        &prepared_geoms,
        &mut b,
        &mut link_count,
        &mut movable_joint_count,
        &mut mimic_joint_count,
        &mut frame_count,
    )?;
    if let Some(obj) = b.nodes[robot_root_index].as_object_mut() {
        obj.insert("children".into(), json!([root_link_node]));
    }

    // 4. Pack final GLB 2.0 container (4-byte aligned JSON + BIN chunks).
    let bin_pad = (4 - (b.bin.len() % 4)) % 4;
    if bin_pad > 0 {
        b.bin.resize(b.bin.len() + bin_pad, 0);
    }
    let bin_byte_len = b.bin.len();

    let mesh_count = b.meshes.len();
    let total_triangles = b.total_triangles;

    let mut gltf = Map::new();
    gltf.insert(
        "asset".into(),
        json!({ "version": "2.0", "generator": "three-live-robotics 0.1.0" }),
    );
    gltf.insert("scene".into(), json!(0));
    gltf.insert("scenes".into(), json!([{ "name": urdf.robot_name, "nodes": [robot_root_index] }]));
    gltf.insert("nodes".into(), Value::Array(b.nodes));
    if !b.meshes.is_empty() {
        gltf.insert("meshes".into(), Value::Array(b.meshes));
    }
    if !b.materials.is_empty() {
        gltf.insert("materials".into(), Value::Array(b.materials));
    }
    if !b.textures.is_empty() {
        gltf.insert("textures".into(), Value::Array(b.textures));
    }
    if !b.images.is_empty() {
        gltf.insert("images".into(), Value::Array(b.images));
    }
    if !b.accessors.is_empty() {
        gltf.insert("accessors".into(), Value::Array(b.accessors));
    }
    if !b.buffer_views.is_empty() {
        gltf.insert("bufferViews".into(), Value::Array(b.buffer_views));
    }
    if bin_byte_len > 0 {
        gltf.insert("buffers".into(), json!([{ "byteLength": bin_byte_len }]));
    }
    if !b.extensions_used.is_empty() {
        let exts: Vec<String> = b.extensions_used.into_iter().collect();
        gltf.insert("extensionsUsed".into(), json!(exts));
    }

    let raw_json =
        serde_json::to_vec(&Value::Object(gltf)).map_err(|e| format!("JSON encode error: {e}"))?;
    let json_pad = (4 - (raw_json.len() % 4)) % 4;
    let json_chunk_len = raw_json.len() + json_pad;
    let has_bin = bin_byte_len > 0;
    let total_len: u64 =
        12 + 8 + json_chunk_len as u64 + if has_bin { 8 + bin_byte_len as u64 } else { 0 };
    if total_len > 0xffff_fffc {
        return Err(format!(
            "output GLB size ({total_len} bytes) exceeds 4 GiB binary GLB 2.0 container limit"
        ));
    }

    let mut glb = Vec::with_capacity(total_len as usize);
    // Header
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2u32.to_le_bytes());
    glb.extend_from_slice(&(total_len as u32).to_le_bytes());
    // JSON chunk
    glb.extend_from_slice(&(json_chunk_len as u32).to_le_bytes());
    glb.extend_from_slice(&0x4e4f_534au32.to_le_bytes()); // "JSON"
    glb.extend_from_slice(&raw_json);
    glb.resize(glb.len() + json_pad, 0x20);
    // BIN chunk
    if has_bin {
        glb.extend_from_slice(&(bin_byte_len as u32).to_le_bytes());
        glb.extend_from_slice(&0x004e_4942u32.to_le_bytes()); // "BIN\0"
        glb.extend_from_slice(&b.bin);
    }

    // 5. Self-validate the emitted GLB in-process against `three_live_robotics::RobotModel`.
    let validated = RobotModel::from_bytes(&glb)
        .map_err(|e| format!("internal self-validation failed on emitted GLB: {e}"))?;
    let vmeta = validated.metadata();
    if vmeta.joints.len() != movable_joint_count {
        return Err(format!(
            "internal self-validation mismatch: emitted {movable_joint_count} movable joints, core parsed {}",
            vmeta.joints.len()
        ));
    }
    if vmeta.frames.len() != frame_count {
        return Err(format!(
            "internal self-validation mismatch: emitted {frame_count} frames, core parsed {}",
            vmeta.frames.len()
        ));
    }

    let glb_bytes = glb.len();
    Ok(ConversionResult {
        glb,
        stats: ConversionStats {
            robot_name: urdf.robot_name.clone(),
            link_count,
            movable_joint_count,
            mimic_joint_count,
            frame_count,
            mesh_count,
            triangle_count: total_triangles,
            glb_bytes,
            warnings,
        },
    })
}
