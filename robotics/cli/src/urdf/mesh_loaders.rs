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

//! Zero-dependency mesh loaders for URDF geometry: primitives (box, Z-axis cylinder, sphere),
//! STL (binary & ASCII), OBJ (+ MTL), COLLADA (`.dae`), and GLB 2.0.

use crate::urdf::math::{
    hypot3, mat4_from_axis_angle, mat4_from_row_major, mat4_from_trs, mat4_identity, mat4_mul,
    mat4_normal_matrix, mat4_scale, mat4_transform_point, mat4_translation, mat4_upper3_det,
    srgb_to_linear, Mat4, Vec3, Vec4,
};
use crate::urdf::package_resolver::{percent_decode, read_bounded_file, read_bounded_string};
use crate::urdf::xml::{child_by_tag, children_by_tag, local_tag, parse_xml, XmlElement};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::path::{Path, PathBuf};
use std::sync::Arc;

const MAX_MESH_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_MTL_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_COLLADA_INPUT_OFFSET: usize = 64;
const MAX_SCENE_INSTANCES: usize = 4096;
const MAX_TOTAL_TRIANGLES: usize = 5_000_000;
const MAX_TOTAL_VERTICES: usize = 10_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TextureMime {
    Png,
    Jpeg,
}

impl TextureMime {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
        }
    }
}

#[derive(Debug, Clone)]
pub struct LoadedTexture {
    pub mime_type: TextureMime,
    pub bytes: Arc<[u8]>,
    pub name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LoadedMaterial {
    pub name: Option<String>,
    /// Linear RGBA `baseColorFactor` in `[0, 1]`.
    pub base_color_factor: Vec4,
    pub metallic_factor: f64,
    pub roughness_factor: f64,
    pub emissive_factor: Option<Vec3>,
    pub base_color_texture: Option<LoadedTexture>,
    pub double_sided: bool,
}

impl LoadedMaterial {
    pub fn default_mesh_material() -> Self {
        Self {
            name: None,
            base_color_factor: [0.7, 0.72, 0.75, 1.0],
            metallic_factor: 0.1,
            roughness_factor: 0.55,
            emissive_factor: None,
            base_color_texture: None,
            double_sided: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct LoadedPrimitive {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub uvs: Option<Vec<f32>>,
    pub indices: Vec<u32>,
    pub material: Option<LoadedMaterial>,
}

#[derive(Debug, Clone)]
pub struct LoadedMesh {
    pub primitives: Vec<LoadedPrimitive>,
    pub warnings: Vec<String>,
}

pub type SubAssetResolver<'a> = &'a dyn Fn(&str, &Path) -> Result<PathBuf, String>;

#[inline]
fn clamp01(v: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        fallback
    }
}

// ---------------------------------------------------------------------------
// Geometry utilities
// ---------------------------------------------------------------------------

fn compute_flat_normals(positions: &[f32], indices: &[u32]) -> Vec<f32> {
    let mut normals = vec![0.0f32; positions.len()];
    for tri in indices.as_chunks::<3>().0 {
        let i0 = tri[0] as usize * 3;
        let i1 = tri[1] as usize * 3;
        let i2 = tri[2] as usize * 3;
        if i0 + 2 >= positions.len() || i1 + 2 >= positions.len() || i2 + 2 >= positions.len() {
            continue;
        }
        let ax = positions[i1] as f64 - positions[i0] as f64;
        let ay = positions[i1 + 1] as f64 - positions[i0 + 1] as f64;
        let az = positions[i1 + 2] as f64 - positions[i0 + 2] as f64;
        let bx = positions[i2] as f64 - positions[i0] as f64;
        let by = positions[i2 + 1] as f64 - positions[i0 + 1] as f64;
        let bz = positions[i2 + 2] as f64 - positions[i0 + 2] as f64;
        let nx = (ay * bz - az * by) as f32;
        let ny = (az * bx - ax * bz) as f32;
        let nz = (ax * by - ay * bx) as f32;
        normals[i0] += nx;
        normals[i0 + 1] += ny;
        normals[i0 + 2] += nz;
        normals[i1] += nx;
        normals[i1 + 1] += ny;
        normals[i1 + 2] += nz;
        normals[i2] += nx;
        normals[i2 + 1] += ny;
        normals[i2 + 2] += nz;
    }
    for n in normals.as_chunks_mut::<3>().0 {
        let l = hypot3(n[0] as f64, n[1] as f64, n[2] as f64);
        if l > 1e-12 && l.is_finite() {
            n[0] = (n[0] as f64 / l) as f32;
            n[1] = (n[1] as f64 / l) as f32;
            n[2] = (n[2] as f64 / l) as f32;
        } else {
            n[0] = 0.0;
            n[1] = 0.0;
            n[2] = 1.0;
        }
    }
    normals
}

/// Transforms a primitive's positions and normals by `m`, flipping winding if `det < 0`.
pub fn transform_primitive(prim: &LoadedPrimitive, m: Mat4) -> Result<LoadedPrimitive, String> {
    if !m.iter().all(|v| v.is_finite()) {
        return Err("non-finite transform matrix in mesh".to_string());
    }
    let mut pos = vec![0.0f32; prim.positions.len()];
    let mut norm = vec![0.0f32; prim.normals.len()];
    let nm = mat4_normal_matrix(m);
    let neg_det = mat4_upper3_det(m) < 0.0;

    for i in (0..prim.positions.len()).step_by(3) {
        let p = mat4_transform_point(
            m,
            prim.positions[i] as f64,
            prim.positions[i + 1] as f64,
            prim.positions[i + 2] as f64,
        );
        let px = p[0] as f32;
        let py = p[1] as f32;
        let pz = p[2] as f32;
        if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
            return Err("non-finite vertex position after mesh transform".to_string());
        }
        pos[i] = px;
        pos[i + 1] = py;
        pos[i + 2] = pz;

        let nx = prim.normals[i] as f64;
        let ny = prim.normals[i + 1] as f64;
        let nz = prim.normals[i + 2] as f64;
        let tx = nm[0] * nx + nm[3] * ny + nm[6] * nz;
        let ty = nm[1] * nx + nm[4] * ny + nm[7] * nz;
        let tz = nm[2] * nx + nm[5] * ny + nm[8] * nz;
        let l = hypot3(tx, ty, tz);
        if l > 1e-12 && l.is_finite() {
            norm[i] = (tx / l) as f32;
            norm[i + 1] = (ty / l) as f32;
            norm[i + 2] = (tz / l) as f32;
        } else {
            norm[i] = 0.0;
            norm[i + 1] = 0.0;
            norm[i + 2] = 1.0;
        }
    }

    let mut indices = prim.indices.clone();
    if neg_det {
        for tri in indices.as_chunks_mut::<3>().0 {
            tri.swap(1, 2);
        }
    }

    Ok(LoadedPrimitive {
        positions: pos,
        normals: norm,
        uvs: prim.uvs.clone(),
        indices,
        material: prim.material.clone(),
    })
}

pub fn read_texture_file(abs_path: &Path, warnings: &mut Vec<String>) -> Option<LoadedTexture> {
    let bytes = match read_bounded_file(abs_path, MAX_MESH_FILE_BYTES, "texture") {
        Ok(b) => b,
        Err(e) => {
            warnings.push(format!("{e} (using solid color fallback)"));
            return None;
        }
    };
    if bytes.is_empty() {
        warnings.push(format!(
            "texture \"{}\" is empty (using solid color fallback)",
            abs_path.display()
        ));
        return None;
    }
    let name = abs_path.file_name().and_then(|s| s.to_str()).map(str::to_string);
    if bytes.len() >= 8
        && bytes[0] == 0x89
        && bytes[1] == 0x50
        && bytes[2] == 0x4e
        && bytes[3] == 0x47
    {
        return Some(LoadedTexture { mime_type: TextureMime::Png, bytes: Arc::from(bytes), name });
    }
    if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
        return Some(LoadedTexture { mime_type: TextureMime::Jpeg, bytes: Arc::from(bytes), name });
    }
    warnings.push(format!(
        "unsupported image format for \"{}\" (only PNG and JPEG are embedded in GLB)",
        abs_path.display()
    ));
    None
}

fn read_texture_cached(
    abs_path: &Path,
    warnings: &mut Vec<String>,
    cache: &mut HashMap<PathBuf, Option<LoadedTexture>>,
) -> Option<LoadedTexture> {
    if let Some(hit) = cache.get(abs_path) {
        return hit.clone();
    }
    let loaded = read_texture_file(abs_path, warnings);
    cache.insert(abs_path.to_path_buf(), loaded.clone());
    loaded
}

fn resolve_sub_path(
    rel_path: &str,
    base_dir: &Path,
    resolve_sub: Option<SubAssetResolver<'_>>,
    warnings: &mut Vec<String>,
    kind: &str,
) -> Option<PathBuf> {
    match resolve_sub {
        None => Some(base_dir.join(rel_path)),
        Some(f) => match f(rel_path, base_dir) {
            Ok(p) => Some(p),
            Err(e) => {
                warnings.push(format!("skipped {kind} \"{rel_path}\": {e}"));
                None
            }
        },
    }
}

// ---------------------------------------------------------------------------
// URDF primitives (in URDF link-local Z-up space!)
// ---------------------------------------------------------------------------

pub fn build_box_primitive(size: Vec3) -> LoadedPrimitive {
    let hx = (size[0] * 0.5) as f32;
    let hy = (size[1] * 0.5) as f32;
    let hz = (size[2] * 0.5) as f32;
    let faces: [([f32; 3], [[f32; 3]; 4]); 6] = [
        ([0.0, 0.0, 1.0], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]),
        ([0.0, 0.0, -1.0], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]),
        ([1.0, 0.0, 0.0], [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]]),
        ([-1.0, 0.0, 0.0], [[-hx, hy, -hz], [-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz]]),
        ([0.0, 1.0, 0.0], [[hx, hy, -hz], [-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz]]),
        ([0.0, -1.0, 0.0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]),
    ];
    let mut positions = Vec::with_capacity(24 * 3);
    let mut normals = Vec::with_capacity(24 * 3);
    let mut uvs = Vec::with_capacity(24 * 2);
    let mut indices = Vec::with_capacity(36);
    let face_uvs: [[f32; 2]; 4] = [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]];
    for (n, verts) in faces {
        let base = (positions.len() / 3) as u32;
        for k in 0..4 {
            positions.extend_from_slice(&verts[k]);
            normals.extend_from_slice(&n);
            uvs.extend_from_slice(&face_uvs[k]);
        }
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    LoadedPrimitive { positions, normals, uvs: Some(uvs), indices, material: None }
}

/// Builds a URDF cylinder aligned along the **Z axis** (`z in [-length/2, +length/2]`).
pub fn build_cylinder_primitive(radius: f64, length: f64, segs: usize) -> LoadedPrimitive {
    let hz = (length * 0.5) as f32;
    let r = radius as f32;
    let mut pos = Vec::new();
    let mut norm = Vec::new();
    let mut uv = Vec::new();
    let mut idx = Vec::new();

    for i in 0..=segs {
        let u = i as f64 / segs as f64;
        let a = u * TAU;
        let (s, c) = a.sin_cos();
        let (cf, sf) = (c as f32, s as f32);
        pos.extend_from_slice(&[r * cf, r * sf, -hz]);
        norm.extend_from_slice(&[cf, sf, 0.0]);
        uv.extend_from_slice(&[u as f32, 0.0]);
        pos.extend_from_slice(&[r * cf, r * sf, hz]);
        norm.extend_from_slice(&[cf, sf, 0.0]);
        uv.extend_from_slice(&[u as f32, 1.0]);
    }
    for i in 0..segs {
        let b0 = (i * 2) as u32;
        let t0 = b0 + 1;
        let b1 = b0 + 2;
        let t1 = b0 + 3;
        idx.extend_from_slice(&[b0, b1, t1, b0, t1, t0]);
    }

    // Top cap (+Z)
    let top_center = (pos.len() / 3) as u32;
    pos.extend_from_slice(&[0.0, 0.0, hz]);
    norm.extend_from_slice(&[0.0, 0.0, 1.0]);
    uv.extend_from_slice(&[0.5, 0.5]);
    let top_ring = (pos.len() / 3) as u32;
    for i in 0..=segs {
        let a = (i as f64 / segs as f64) * TAU;
        let (s, c) = a.sin_cos();
        let (cf, sf) = (c as f32, s as f32);
        pos.extend_from_slice(&[r * cf, r * sf, hz]);
        norm.extend_from_slice(&[0.0, 0.0, 1.0]);
        uv.extend_from_slice(&[0.5 + 0.5 * cf, 0.5 + 0.5 * sf]);
    }
    for i in 0..segs {
        idx.extend_from_slice(&[top_center, top_ring + i as u32, top_ring + i as u32 + 1]);
    }

    // Bottom cap (-Z)
    let bot_center = (pos.len() / 3) as u32;
    pos.extend_from_slice(&[0.0, 0.0, -hz]);
    norm.extend_from_slice(&[0.0, 0.0, -1.0]);
    uv.extend_from_slice(&[0.5, 0.5]);
    let bot_ring = (pos.len() / 3) as u32;
    for i in 0..=segs {
        let a = (i as f64 / segs as f64) * TAU;
        let (s, c) = a.sin_cos();
        let (cf, sf) = (c as f32, s as f32);
        pos.extend_from_slice(&[r * cf, r * sf, -hz]);
        norm.extend_from_slice(&[0.0, 0.0, -1.0]);
        uv.extend_from_slice(&[0.5 + 0.5 * cf, 0.5 - 0.5 * sf]);
    }
    for i in 0..segs {
        idx.extend_from_slice(&[bot_center, bot_ring + i as u32 + 1, bot_ring + i as u32]);
    }

    LoadedPrimitive { positions: pos, normals: norm, uvs: Some(uv), indices: idx, material: None }
}

pub fn build_sphere_primitive(
    radius: f64,
    width_segs: usize,
    height_segs: usize,
) -> LoadedPrimitive {
    let r = radius as f32;
    let mut pos = Vec::new();
    let mut norm = Vec::new();
    let mut uv = Vec::new();
    let mut idx = Vec::new();
    for y in 0..=height_segs {
        let v = y as f64 / height_segs as f64;
        let theta = v * PI;
        let (st, ct) = theta.sin_cos();
        for x in 0..=width_segs {
            let u = x as f64 / width_segs as f64;
            let phi = u * TAU;
            let (sp, cp) = phi.sin_cos();
            let nx = (st * cp) as f32;
            let ny = (st * sp) as f32;
            let nz = ct as f32;
            pos.extend_from_slice(&[r * nx, r * ny, r * nz]);
            norm.extend_from_slice(&[nx, ny, nz]);
            uv.extend_from_slice(&[u as f32, (1.0 - v) as f32]);
        }
    }
    let stride = (width_segs + 1) as u32;
    for y in 0..height_segs {
        for x in 0..width_segs {
            let a = (y as u32) * stride + x as u32;
            let b = a + 1;
            let c = a + stride;
            let d = c + 1;
            if y > 0 {
                idx.extend_from_slice(&[a, c, b]);
            }
            if y < height_segs - 1 {
                idx.extend_from_slice(&[b, c, d]);
            }
        }
    }
    LoadedPrimitive { positions: pos, normals: norm, uvs: Some(uv), indices: idx, material: None }
}

// ---------------------------------------------------------------------------
// STL loader (binary first, then ASCII)
// ---------------------------------------------------------------------------

#[inline]
fn read_f32_le(bytes: &[u8], off: usize) -> f32 {
    f32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

pub fn parse_stl(bytes: &[u8]) -> Result<LoadedMesh, String> {
    // Check binary STL first: even binary STLs often begin with "solid " in their 80-byte header!
    if bytes.len() >= 84 {
        let tri_count = read_u32_le(bytes, 80) as usize;
        if tri_count > 0 {
            if let Some(expected) = tri_count.checked_mul(50).and_then(|n| n.checked_add(84)) {
                if expected == bytes.len() {
                    if tri_count > MAX_TOTAL_TRIANGLES {
                        return Err(format!(
                            "binary STL triangle count ({tri_count}) exceeds limit ({MAX_TOTAL_TRIANGLES})"
                        ));
                    }
                    let mut positions = vec![0.0f32; tri_count * 9];
                    let mut normals = vec![0.0f32; tri_count * 9];
                    let mut indices = vec![0u32; tri_count * 3];
                    let mut off = 84usize;
                    for t in 0..tri_count {
                        let x0 = read_f32_le(bytes, off + 12);
                        let y0 = read_f32_le(bytes, off + 16);
                        let z0 = read_f32_le(bytes, off + 20);
                        let x1 = read_f32_le(bytes, off + 24);
                        let y1 = read_f32_le(bytes, off + 28);
                        let z1 = read_f32_le(bytes, off + 32);
                        let x2 = read_f32_le(bytes, off + 36);
                        let y2 = read_f32_le(bytes, off + 40);
                        let z2 = read_f32_le(bytes, off + 44);
                        if !x0.is_finite()
                            || !y0.is_finite()
                            || !z0.is_finite()
                            || !x1.is_finite()
                            || !y1.is_finite()
                            || !z1.is_finite()
                            || !x2.is_finite()
                            || !y2.is_finite()
                            || !z2.is_finite()
                        {
                            return Err(format!(
                                "binary STL contains non-finite vertex coordinate at triangle {t}"
                            ));
                        }
                        let base = t * 9;
                        positions[base] = x0;
                        positions[base + 1] = y0;
                        positions[base + 2] = z0;
                        positions[base + 3] = x1;
                        positions[base + 4] = y1;
                        positions[base + 5] = z1;
                        positions[base + 6] = x2;
                        positions[base + 7] = y2;
                        positions[base + 8] = z2;

                        let ax = x1 as f64 - x0 as f64;
                        let ay = y1 as f64 - y0 as f64;
                        let az = z1 as f64 - z0 as f64;
                        let bx = x2 as f64 - x0 as f64;
                        let by = y2 as f64 - y0 as f64;
                        let bz = z2 as f64 - z0 as f64;
                        let mut nx = ay * bz - az * by;
                        let mut ny = az * bx - ax * bz;
                        let mut nz = ax * by - ay * bx;
                        let mut nl = (nx * nx + ny * ny + nz * nz).sqrt();
                        if !nl.is_finite() || nl < 1e-12 {
                            nx = read_f32_le(bytes, off) as f64;
                            ny = read_f32_le(bytes, off + 4) as f64;
                            nz = read_f32_le(bytes, off + 8) as f64;
                            nl = (nx * nx + ny * ny + nz * nz).sqrt();
                        }
                        let (nxf, nyf, nzf) = if nl.is_finite() && nl > 1e-12 {
                            ((nx / nl) as f32, (ny / nl) as f32, (nz / nl) as f32)
                        } else {
                            (0.0, 0.0, 1.0)
                        };
                        normals[base] = nxf;
                        normals[base + 1] = nyf;
                        normals[base + 2] = nzf;
                        normals[base + 3] = nxf;
                        normals[base + 4] = nyf;
                        normals[base + 5] = nzf;
                        normals[base + 6] = nxf;
                        normals[base + 7] = nyf;
                        normals[base + 8] = nzf;

                        let vi = (t * 3) as u32;
                        indices[t * 3] = vi;
                        indices[t * 3 + 1] = vi + 1;
                        indices[t * 3 + 2] = vi + 2;
                        off += 50;
                    }
                    return Ok(LoadedMesh {
                        primitives: vec![LoadedPrimitive {
                            positions,
                            normals,
                            uvs: None,
                            indices,
                            material: None,
                        }],
                        warnings: Vec::new(),
                    });
                }
            }
        }
    }

    // ASCII STL fallback
    let text = String::from_utf8_lossy(bytes);
    let mut pos: Vec<f32> = Vec::new();
    let mut norm: Vec<f32> = Vec::new();
    let mut idx: Vec<u32> = Vec::new();
    let mut cur_verts: Vec<[f64; 3]> = Vec::new();

    let flush_facet = |cur_verts: &mut Vec<[f64; 3]>,
                       pos: &mut Vec<f32>,
                       norm: &mut Vec<f32>,
                       idx: &mut Vec<u32>|
     -> Result<(), String> {
        if cur_verts.len() >= 3 {
            for k in 1..cur_verts.len() - 1 {
                if idx.len() / 3 >= MAX_TOTAL_TRIANGLES {
                    return Err(format!(
                        "ASCII STL triangle count exceeds limit ({MAX_TOTAL_TRIANGLES})"
                    ));
                }
                let (v0, v1, v2) = (cur_verts[0], cur_verts[k], cur_verts[k + 1]);
                let base = (pos.len() / 3) as u32;
                pos.extend_from_slice(&[
                    v0[0] as f32,
                    v0[1] as f32,
                    v0[2] as f32,
                    v1[0] as f32,
                    v1[1] as f32,
                    v1[2] as f32,
                    v2[0] as f32,
                    v2[1] as f32,
                    v2[2] as f32,
                ]);
                let ax = v1[0] - v0[0];
                let ay = v1[1] - v0[1];
                let az = v1[2] - v0[2];
                let bx = v2[0] - v0[0];
                let by = v2[1] - v0[1];
                let bz = v2[2] - v0[2];
                let nx = ay * bz - az * by;
                let ny = az * bx - ax * bz;
                let nz = ax * by - ay * bx;
                let nl = hypot3(nx, ny, nz);
                let (nxf, nyf, nzf) = if nl.is_finite() && nl > 1e-12 {
                    ((nx / nl) as f32, (ny / nl) as f32, (nz / nl) as f32)
                } else {
                    (0.0, 0.0, 1.0)
                };
                norm.extend_from_slice(&[nxf, nyf, nzf, nxf, nyf, nzf, nxf, nyf, nzf]);
                idx.extend_from_slice(&[base, base + 1, base + 2]);
            }
        }
        cur_verts.clear();
        Ok(())
    };

    for raw in text.lines() {
        let line = raw.trim();
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("vertex") {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 {
                let x: f64 = parts[1].parse().unwrap_or(f64::NAN);
                let y: f64 = parts[2].parse().unwrap_or(f64::NAN);
                let z: f64 = parts[3].parse().unwrap_or(f64::NAN);
                if !(x as f32).is_finite() || !(y as f32).is_finite() || !(z as f32).is_finite() {
                    return Err(format!(
                        "ASCII STL contains non-finite vertex coordinate: \"{line}\""
                    ));
                }
                cur_verts.push([x, y, z]);
            }
        } else if lower.starts_with("endfacet") || lower.starts_with("endloop") {
            flush_facet(&mut cur_verts, &mut pos, &mut norm, &mut idx)?;
        }
    }
    flush_facet(&mut cur_verts, &mut pos, &mut norm, &mut idx)?;

    if idx.is_empty() {
        return Err("STL file contains no triangles".to_string());
    }
    Ok(LoadedMesh {
        primitives: vec![LoadedPrimitive {
            positions: pos,
            normals: norm,
            uvs: None,
            indices: idx,
            material: None,
        }],
        warnings: Vec::new(),
    })
}

// ---------------------------------------------------------------------------
// OBJ + MTL loader
// ---------------------------------------------------------------------------

/// Extracts the texture filename from an MTL `map_Kd` argument list, skipping standard `-opt` flags.
fn parse_mtl_texture_filename(parts: &[&str]) -> String {
    let mut i = 1usize;
    while i < parts.len() && parts[i].starts_with('-') {
        let opt = parts[i].to_ascii_lowercase();
        let (max_args, numeric_only) = match opt.as_str() {
            "-blendu" | "-blendv" | "-cc" | "-clamp" | "-imfchan" | "-texres" => (1, false),
            "-boost" | "-bm" => (1, true),
            "-mm" => (2, true),
            "-o" | "-s" | "-t" => (3, true),
            _ => (1, false),
        };
        i += 1;
        let mut consumed = 0usize;
        while i < parts.len() && consumed < max_args {
            if numeric_only && parts[i].parse::<f64>().map(|v| v.is_finite()).unwrap_or(false) {
                i += 1;
                consumed += 1;
            } else if numeric_only {
                break;
            } else {
                i += 1;
                consumed += 1;
            }
        }
    }
    parts[i..].join(" ").trim().to_string()
}

fn parse_mtl_file(
    abs_path: &Path,
    warnings: &mut Vec<String>,
    resolve_sub: Option<SubAssetResolver<'_>>,
    tex_cache: &mut HashMap<PathBuf, Option<LoadedTexture>>,
) -> HashMap<String, LoadedMaterial> {
    let mut mats: HashMap<String, LoadedMaterial> = HashMap::new();
    let text = match read_bounded_string(abs_path, MAX_MTL_FILE_BYTES, "MTL file") {
        Ok(t) => t,
        Err(e) => {
            warnings.push(e);
            return mats;
        }
    };
    let base_dir = abs_path.parent().unwrap_or_else(|| Path::new("."));
    let mut cur_name: Option<String> = None;
    let mut cur_has_kd = false;

    for raw in text.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let cmd = parts[0];
        if cmd == "newmtl" && parts.len() >= 2 {
            let name = parts[1..].join(" ");
            let mut m = LoadedMaterial::default_mesh_material();
            m.name = Some(name.clone());
            m.base_color_factor = [0.8, 0.8, 0.8, 1.0];
            mats.insert(name.clone(), m);
            cur_name = Some(name);
            cur_has_kd = false;
        } else if let Some(ref cname) = cur_name {
            let Some(cur) = mats.get_mut(cname) else { continue };
            if cmd == "Kd" && parts.len() >= 4 {
                if let (Ok(r), Ok(g), Ok(b)) =
                    (parts[1].parse::<f64>(), parts[2].parse::<f64>(), parts[3].parse::<f64>())
                {
                    if r.is_finite() && g.is_finite() && b.is_finite() {
                        cur.base_color_factor = [
                            srgb_to_linear(r),
                            srgb_to_linear(g),
                            srgb_to_linear(b),
                            cur.base_color_factor[3],
                        ];
                        cur_has_kd = true;
                    }
                }
            } else if cmd == "d" && parts.len() >= 2 {
                if let Ok(a) = parts[1].parse::<f64>() {
                    if a.is_finite() {
                        cur.base_color_factor[3] = clamp01(a, 1.0);
                    }
                }
            } else if cmd == "Tr" && parts.len() >= 2 {
                if let Ok(tr) = parts[1].parse::<f64>() {
                    if tr.is_finite() {
                        cur.base_color_factor[3] = clamp01(1.0 - tr, 1.0);
                    }
                }
            } else if cmd == "Ns" && parts.len() >= 2 {
                if let Ok(ns) = parts[1].parse::<f64>() {
                    if ns.is_finite() {
                        let clamped = ns.clamp(0.0, 1000.0);
                        cur.roughness_factor = (1.0 - (clamped / 1000.0).sqrt()).clamp(0.15, 0.95);
                    }
                }
            } else if cmd == "map_Kd" && parts.len() >= 2 {
                let tex_file = parse_mtl_texture_filename(&parts);
                if !tex_file.is_empty() {
                    if let Some(resolved) =
                        resolve_sub_path(&tex_file, base_dir, resolve_sub, warnings, "MTL texture")
                    {
                        if let Some(tex) = read_texture_cached(&resolved, warnings, tex_cache) {
                            cur.base_color_texture = Some(tex);
                            if !cur_has_kd {
                                cur.base_color_factor = [1.0, 1.0, 1.0, cur.base_color_factor[3]];
                            }
                        }
                    }
                }
            }
        }
    }
    mats
}

struct ObjBucket {
    mat_name: Option<String>,
    pos: Vec<f32>,
    norm: Vec<f32>,
    norm_valid: Vec<bool>,
    uv: Vec<f32>,
    has_any_norm: bool,
    has_all_norm: bool,
    has_uv: bool,
    indices: Vec<u32>,
    vert_map: HashMap<(isize, isize, isize), u32>,
}

pub fn parse_obj(
    text: &str,
    base_dir: Option<&Path>,
    resolve_sub: Option<SubAssetResolver<'_>>,
) -> Result<LoadedMesh, String> {
    let mut warnings: Vec<String> = Vec::new();
    let mut vp: Vec<f32> = Vec::new();
    let mut vn: Vec<f32> = Vec::new();
    let mut vt: Vec<f32> = Vec::new();
    let mut materials: HashMap<String, LoadedMaterial> = HashMap::new();
    let mut seen_mtls: HashSet<PathBuf> = HashSet::new();
    let mut tex_cache: HashMap<PathBuf, Option<LoadedTexture>> = HashMap::new();

    let mut buckets: Vec<ObjBucket> = Vec::new();
    let mut bucket_idx_by_name: HashMap<String, usize> = HashMap::new();
    let mut cur_mat = String::new();
    let mut total_verts = 0usize;
    let mut total_tris = 0usize;

    let resolve_idx = |raw: isize, total: usize| -> isize {
        if raw < 0 {
            total as isize + raw
        } else {
            raw - 1
        }
    };

    for raw_line in text.lines() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split_whitespace().collect();
        let cmd = parts[0];
        if cmd == "v" && parts.len() >= 4 {
            let x: f64 = parts[1].parse().unwrap_or(f64::NAN);
            let y: f64 = parts[2].parse().unwrap_or(f64::NAN);
            let z: f64 = parts[3].parse().unwrap_or(f64::NAN);
            let (xf, yf, zf) = (x as f32, y as f32, z as f32);
            if !xf.is_finite() || !yf.is_finite() || !zf.is_finite() {
                return Err(format!("OBJ contains non-finite vertex position: \"{line}\""));
            }
            vp.extend_from_slice(&[xf, yf, zf]);
        } else if cmd == "vn" && parts.len() >= 4 {
            let x: f64 = parts[1].parse().unwrap_or(f64::NAN);
            let y: f64 = parts[2].parse().unwrap_or(f64::NAN);
            let z: f64 = parts[3].parse().unwrap_or(f64::NAN);
            if !x.is_finite() || !y.is_finite() || !z.is_finite() {
                vn.extend_from_slice(&[0.0, 0.0, 1.0]);
            } else {
                let l = hypot3(x, y, z);
                if l.is_finite() && l > 1e-12 {
                    vn.extend_from_slice(&[(x / l) as f32, (y / l) as f32, (z / l) as f32]);
                } else {
                    vn.extend_from_slice(&[0.0, 0.0, 1.0]);
                }
            }
        } else if cmd == "vt" && parts.len() >= 3 {
            let u: f32 = parts[1].parse::<f64>().unwrap_or(0.0) as f32;
            let v: f32 = (1.0 - parts[2].parse::<f64>().unwrap_or(0.0)) as f32;
            vt.push(if u.is_finite() { u } else { 0.0 });
            vt.push(if v.is_finite() { v } else { 0.0 });
        } else if cmd == "mtllib" && parts.len() >= 2 {
            if let Some(bd) = base_dir {
                let mtl_ref = parts[1..].join(" ");
                if let Some(mtl_path) =
                    resolve_sub_path(&mtl_ref, bd, resolve_sub, &mut warnings, "MTL file")
                {
                    if seen_mtls.insert(mtl_path.clone()) {
                        for (k, m) in
                            parse_mtl_file(&mtl_path, &mut warnings, resolve_sub, &mut tex_cache)
                        {
                            materials.insert(k, m);
                        }
                    }
                }
            }
        } else if cmd == "usemtl" {
            cur_mat = parts[1..].join(" ");
        } else if cmd == "f" && parts.len() >= 4 {
            let p_count = vp.len() / 3;
            let t_count = vt.len() / 2;
            let n_count = vn.len() / 3;
            let mut face_keys: Vec<(isize, isize, isize)> = Vec::with_capacity(parts.len() - 1);

            for tok in &parts[1..] {
                let mut segs = tok.split('/');
                let Some(p_raw) = segs.next().and_then(|s| s.parse::<isize>().ok()) else {
                    continue;
                };
                let pi = resolve_idx(p_raw, p_count);
                if pi < 0 || pi as usize >= p_count {
                    continue;
                }
                let ti = segs
                    .next()
                    .filter(|s| !s.is_empty())
                    .and_then(|s| s.parse::<isize>().ok())
                    .map(|raw| resolve_idx(raw, t_count))
                    .unwrap_or(-1);
                let ni = segs
                    .next()
                    .filter(|s| !s.is_empty())
                    .and_then(|s| s.parse::<isize>().ok())
                    .map(|raw| resolve_idx(raw, n_count))
                    .unwrap_or(-1);
                face_keys.push((pi, ti, ni));
            }
            if face_keys.len() < 3 {
                continue;
            }

            let bi = *bucket_idx_by_name.entry(cur_mat.clone()).or_insert_with(|| {
                let idx = buckets.len();
                buckets.push(ObjBucket {
                    mat_name: if cur_mat.is_empty() { None } else { Some(cur_mat.clone()) },
                    pos: Vec::new(),
                    norm: Vec::new(),
                    norm_valid: Vec::new(),
                    uv: Vec::new(),
                    has_any_norm: false,
                    has_all_norm: true,
                    has_uv: false,
                    indices: Vec::new(),
                    vert_map: HashMap::new(),
                });
                idx
            });
            let b = &mut buckets[bi];
            let mut face_idx: Vec<u32> = Vec::with_capacity(face_keys.len());

            for key in face_keys {
                let (pi, ti, ni) = key;
                let out_i = if let Some(&existing) = b.vert_map.get(&key) {
                    existing
                } else {
                    if total_verts >= MAX_TOTAL_VERTICES {
                        return Err(format!(
                            "OBJ vertex count exceeds limit ({MAX_TOTAL_VERTICES})"
                        ));
                    }
                    total_verts += 1;
                    let next_u32 = (b.pos.len() / 3) as u32;
                    b.vert_map.insert(key, next_u32);
                    let pu = pi as usize * 3;
                    b.pos.extend_from_slice(&[vp[pu], vp[pu + 1], vp[pu + 2]]);
                    if ni >= 0 && (ni as usize) < n_count {
                        let nu = ni as usize * 3;
                        b.has_any_norm = true;
                        b.norm_valid.push(true);
                        b.norm.extend_from_slice(&[vn[nu], vn[nu + 1], vn[nu + 2]]);
                    } else {
                        b.has_all_norm = false;
                        b.norm_valid.push(false);
                        b.norm.extend_from_slice(&[0.0, 0.0, 1.0]);
                    }
                    if ti >= 0 && (ti as usize) < t_count {
                        let tu = ti as usize * 2;
                        b.has_uv = true;
                        b.uv.extend_from_slice(&[vt[tu], vt[tu + 1]]);
                    } else {
                        b.uv.extend_from_slice(&[0.0, 0.0]);
                    }
                    next_u32
                };
                face_idx.push(out_i);
            }

            for k in 1..face_idx.len().saturating_sub(1) {
                total_tris += 1;
                if total_tris > MAX_TOTAL_TRIANGLES {
                    return Err(format!(
                        "OBJ triangle count exceeds limit ({MAX_TOTAL_TRIANGLES})"
                    ));
                }
                b.indices.extend_from_slice(&[face_idx[0], face_idx[k], face_idx[k + 1]]);
            }
        }
    }

    let mut primitives = Vec::new();
    for b in buckets {
        if b.indices.is_empty() {
            continue;
        }
        let normals = if !b.has_any_norm {
            compute_flat_normals(&b.pos, &b.indices)
        } else if b.has_all_norm {
            b.norm
        } else {
            let computed = compute_flat_normals(&b.pos, &b.indices);
            let mut merged = b.norm;
            for (v, &valid) in b.norm_valid.iter().enumerate() {
                if !valid {
                    merged[v * 3] = computed[v * 3];
                    merged[v * 3 + 1] = computed[v * 3 + 1];
                    merged[v * 3 + 2] = computed[v * 3 + 2];
                }
            }
            merged
        };
        let uvs = if b.has_uv { Some(b.uv) } else { None };
        let material = b.mat_name.as_deref().and_then(|n| materials.get(n)).cloned();
        primitives.push(LoadedPrimitive {
            positions: b.pos,
            normals,
            uvs,
            indices: b.indices,
            material,
        });
    }
    if primitives.is_empty() {
        return Err("OBJ file contains no faces".to_string());
    }
    Ok(LoadedMesh { primitives, warnings })
}

// ---------------------------------------------------------------------------
// COLLADA (.dae) loader
// ---------------------------------------------------------------------------

fn parse_float_list(raw: &str) -> Vec<f64> {
    raw.split_whitespace().map(|s| s.parse::<f64>().unwrap_or(f64::NAN)).collect()
}

fn parse_int_list(raw: &str) -> Vec<Option<isize>> {
    raw.split_whitespace().map(|s| s.parse::<isize>().ok()).collect()
}

fn strip_hash(url: Option<&str>) -> &str {
    match url {
        None => "",
        Some(u) => {
            let s = u.trim();
            s.strip_prefix('#').unwrap_or(s)
        }
    }
}

fn read_init_from_text(el: Option<&XmlElement>) -> String {
    let Some(e) = el else { return String::new() };
    if let Some(ref_el) = child_by_tag(e, "ref") {
        ref_el.text.trim().to_string()
    } else {
        e.text.trim().to_string()
    }
}

struct DaeSource {
    data: Vec<f64>,
    stride: usize,
    offset: usize,
}

struct DaeVertices {
    pos_source: String,
    norm_source: Option<String>,
    uv_source: Option<String>,
}

struct DaeGeometryPrim {
    material_symbol: Option<String>,
    positions: Vec<f32>,
    normals: Vec<f32>,
    uvs: Option<Vec<f32>>,
    indices: Vec<u32>,
}

pub fn parse_collada(
    xml_source: &str,
    base_dir: Option<&Path>,
    resolve_sub: Option<SubAssetResolver<'_>>,
) -> Result<LoadedMesh, String> {
    let root = parse_xml(xml_source)?;
    if local_tag(&root.tag) != "COLLADA" {
        return Err(format!("expected <COLLADA> root element, got <{}>", root.tag));
    }
    let mut warnings: Vec<String> = Vec::new();

    // 1. Asset unit scale and up_axis (target space is URDF link-local Z_UP).
    let mut unit_meter = 1.0f64;
    let mut up_axis = "Y_UP".to_string(); // COLLADA 1.4 default when omitted.
    if let Some(asset_el) = child_by_tag(&root, "asset") {
        if let Some(unit_el) = child_by_tag(asset_el, "unit") {
            if let Some(m) = unit_el.attr("meter").and_then(|s| s.trim().parse::<f64>().ok()) {
                if m.is_finite() && m > 0.0 {
                    unit_meter = m;
                }
            }
        }
        if let Some(up_el) = child_by_tag(asset_el, "up_axis") {
            let t = up_el.text.trim();
            if !t.is_empty() {
                up_axis = t.to_ascii_uppercase();
            }
        }
    }

    let mut root_asset_mat = mat4_identity();
    if unit_meter != 1.0 {
        root_asset_mat = mat4_mul(mat4_scale(unit_meter, unit_meter, unit_meter), root_asset_mat);
    }
    if up_axis == "Y_UP" {
        root_asset_mat = mat4_mul(mat4_from_axis_angle(1.0, 0.0, 0.0, FRAC_PI_2), root_asset_mat);
    } else if up_axis == "X_UP" {
        root_asset_mat = mat4_mul(mat4_from_axis_angle(0.0, 1.0, 0.0, -FRAC_PI_2), root_asset_mat);
    }

    // 2. Images (all <library_images> blocks; handles COLLADA 1.4 & 1.5 <init_from><ref>).
    let mut image_paths: HashMap<String, String> = HashMap::new();
    for lib_images in children_by_tag(&root, "library_images") {
        for img_el in children_by_tag(lib_images, "image") {
            let id = img_el.attr("id").unwrap_or("");
            let init_from = read_init_from_text(child_by_tag(img_el, "init_from"));
            if !id.is_empty() && !init_from.is_empty() {
                let cleaned = init_from.strip_prefix("file://").unwrap_or(&init_from);
                image_paths.insert(id.to_string(), percent_decode(cleaned));
            }
        }
    }

    // 3. Effects (all <library_effects> blocks).
    let mut effects: HashMap<String, LoadedMaterial> = HashMap::new();
    let mut tex_cache: HashMap<PathBuf, Option<LoadedTexture>> = HashMap::new();
    for lib_effects in children_by_tag(&root, "library_effects") {
        for eff_el in children_by_tag(lib_effects, "effect") {
            let Some(id) = eff_el.attr("id").filter(|s| !s.is_empty()) else { continue };
            let Some(profile) = child_by_tag(eff_el, "profile_COMMON") else { continue };

            let mut surface_image: HashMap<String, String> = HashMap::new();
            let mut sampler_surface: HashMap<String, String> = HashMap::new();
            for np in children_by_tag(profile, "newparam") {
                let Some(sid) = np.attr("sid").filter(|s| !s.is_empty()) else { continue };
                if let Some(surf) = child_by_tag(np, "surface") {
                    let init = read_init_from_text(child_by_tag(surf, "init_from"));
                    if !init.is_empty() {
                        surface_image.insert(sid.to_string(), init);
                    }
                }
                if let Some(samp) = child_by_tag(np, "sampler2D") {
                    if let Some(src) = child_by_tag(samp, "source") {
                        let s = src.text.trim();
                        if !s.is_empty() {
                            sampler_surface.insert(sid.to_string(), s.to_string());
                        }
                    }
                }
            }

            let shader = child_by_tag(profile, "technique").and_then(|tech| {
                child_by_tag(tech, "lambert")
                    .or_else(|| child_by_tag(tech, "phong"))
                    .or_else(|| child_by_tag(tech, "blinn"))
                    .or_else(|| child_by_tag(tech, "constant"))
            });

            let mut mat = LoadedMaterial {
                name: Some(id.to_string()),
                base_color_factor: [0.8, 0.8, 0.8, 1.0],
                metallic_factor: 0.1,
                roughness_factor: 0.55,
                emissive_factor: None,
                base_color_texture: None,
                double_sided: false,
            };
            if let Some(shader) = shader {
                if let Some(diff_el) = child_by_tag(shader, "diffuse") {
                    if let Some(col_el) = child_by_tag(diff_el, "color") {
                        let c = parse_float_list(&col_el.text);
                        if c.len() >= 3 && c[0].is_finite() && c[1].is_finite() && c[2].is_finite()
                        {
                            mat.base_color_factor = [
                                srgb_to_linear(c[0]),
                                srgb_to_linear(c[1]),
                                srgb_to_linear(c[2]),
                                if c.len() >= 4 { clamp01(c[3], 1.0) } else { 1.0 },
                            ];
                        }
                    } else if let (Some(tex_el), Some(bd)) =
                        (child_by_tag(diff_el, "texture"), base_dir)
                    {
                        let tex_ref = tex_el.attr("texture").unwrap_or("");
                        let surf_sid =
                            sampler_surface.get(tex_ref).map(String::as_str).unwrap_or(tex_ref);
                        let img_id =
                            surface_image.get(surf_sid).map(String::as_str).unwrap_or(surf_sid);
                        if let Some(rel_img) = image_paths.get(img_id) {
                            if let Some(resolved_img) = resolve_sub_path(
                                rel_img,
                                bd,
                                resolve_sub,
                                &mut warnings,
                                "DAE texture",
                            ) {
                                if let Some(loaded) = read_texture_cached(
                                    &resolved_img,
                                    &mut warnings,
                                    &mut tex_cache,
                                ) {
                                    mat.base_color_texture = Some(loaded);
                                    mat.base_color_factor = [1.0, 1.0, 1.0, 1.0];
                                }
                            }
                        }
                    }
                }

                // COLLADA <transparent> / <transparency> (A_ONE and RGB_ZERO opaque modes).
                let trans_el = child_by_tag(shader, "transparent");
                let transparency = child_by_tag(shader, "transparency")
                    .and_then(|tv| child_by_tag(tv, "float"))
                    .and_then(|f| f.text.trim().parse::<f64>().ok())
                    .filter(|v| v.is_finite());
                if trans_el.is_some() || transparency.is_some() {
                    let opaque_mode = trans_el
                        .and_then(|t| t.attr("opaque"))
                        .unwrap_or("A_ONE")
                        .to_ascii_uppercase();
                    let tc = trans_el
                        .and_then(|t| child_by_tag(t, "color"))
                        .map(|c| parse_float_list(&c.text));
                    let tf = transparency.map(|v| clamp01(v, 1.0)).unwrap_or(1.0);
                    let mut alpha = mat.base_color_factor[3];
                    if opaque_mode == "A_ONE" {
                        let a = tc
                            .as_ref()
                            .filter(|c| c.len() >= 4 && c[3].is_finite())
                            .map(|c| clamp01(c[3], 1.0))
                            .unwrap_or(1.0);
                        alpha = a * tf;
                    } else if opaque_mode == "RGB_ZERO" {
                        let lum = tc
                            .as_ref()
                            .filter(|c| {
                                c.len() >= 3
                                    && c[0].is_finite()
                                    && c[1].is_finite()
                                    && c[2].is_finite()
                            })
                            .map(|c| {
                                0.2126 * clamp01(c[0], 0.0)
                                    + 0.7152 * clamp01(c[1], 0.0)
                                    + 0.0722 * clamp01(c[2], 0.0)
                            })
                            .unwrap_or(0.0);
                        alpha = clamp01(1.0 - lum * tf, 1.0);
                    }
                    mat.base_color_factor[3] = clamp01(alpha, 1.0);
                }

                if let Some(emit_col) =
                    child_by_tag(shader, "emission").and_then(|e| child_by_tag(e, "color"))
                {
                    let e = parse_float_list(&emit_col.text);
                    if e.len() >= 3
                        && e[0].is_finite()
                        && e[1].is_finite()
                        && e[2].is_finite()
                        && (e[0] > 0.0 || e[1] > 0.0 || e[2] > 0.0)
                    {
                        mat.emissive_factor = Some([
                            srgb_to_linear(e[0]),
                            srgb_to_linear(e[1]),
                            srgb_to_linear(e[2]),
                        ]);
                    }
                }

                if let Some(shin_f) =
                    child_by_tag(shader, "shininess").and_then(|s| child_by_tag(s, "float"))
                {
                    if let Ok(s) = shin_f.text.trim().parse::<f64>() {
                        if s.is_finite() && s >= 0.0 {
                            mat.roughness_factor = if s <= 1.0 {
                                (1.0 - s * 0.5).clamp(0.15, 0.95)
                            } else {
                                (1.0 - (s.min(512.0) / 512.0).sqrt()).clamp(0.15, 0.95)
                            };
                        }
                    }
                }
            }
            effects.insert(id.to_string(), mat);
        }
    }

    // 4. Materials (all <library_materials> blocks).
    let mut materials: HashMap<String, LoadedMaterial> = HashMap::new();
    for lib_mats in children_by_tag(&root, "library_materials") {
        for m_el in children_by_tag(lib_mats, "material") {
            let Some(id) = m_el.attr("id").filter(|s| !s.is_empty()) else { continue };
            let eff_id =
                strip_hash(child_by_tag(m_el, "instance_effect").and_then(|i| i.attr("url")));
            if let Some(eff) = effects.get(eff_id) {
                let mut mat = eff.clone();
                mat.name =
                    Some(m_el.attr("name").filter(|s| !s.is_empty()).unwrap_or(id).to_string());
                materials.insert(id.to_string(), mat);
            }
        }
    }

    // 5. Geometries (all <library_geometries> blocks, preserving order deterministically).
    let mut geom_order: Vec<String> = Vec::new();
    let mut geometries: HashMap<String, Vec<DaeGeometryPrim>> = HashMap::new();
    for lib_geoms in children_by_tag(&root, "library_geometries") {
        for g_el in children_by_tag(lib_geoms, "geometry") {
            let Some(id) = g_el.attr("id").filter(|s| !s.is_empty()) else { continue };
            let Some(mesh_el) = child_by_tag(g_el, "mesh") else { continue };

            let mut sources: HashMap<String, DaeSource> = HashMap::new();
            for src_el in children_by_tag(mesh_el, "source") {
                let Some(sid) = src_el.attr("id").filter(|s| !s.is_empty()) else { continue };
                let Some(fa) = child_by_tag(src_el, "float_array") else { continue };
                let acc = child_by_tag(src_el, "technique_common")
                    .and_then(|t| child_by_tag(t, "accessor"));
                let stride = acc
                    .and_then(|a| a.attr("stride"))
                    .and_then(|s| s.parse::<usize>().ok())
                    .filter(|&v| v >= 1)
                    .unwrap_or(3);
                let offset = acc
                    .and_then(|a| a.attr("offset"))
                    .and_then(|s| s.parse::<usize>().ok())
                    .unwrap_or(0);
                sources.insert(
                    sid.to_string(),
                    DaeSource { data: parse_float_list(&fa.text), stride, offset },
                );
            }

            let mut vertices_map: HashMap<String, DaeVertices> = HashMap::new();
            for v_el in children_by_tag(mesh_el, "vertices") {
                let Some(vid) = v_el.attr("id").filter(|s| !s.is_empty()) else { continue };
                let mut pos_source = String::new();
                let mut norm_source = None;
                let mut uv_source = None;
                for inp in children_by_tag(v_el, "input") {
                    let sem = inp.attr("semantic").unwrap_or("");
                    let src = strip_hash(inp.attr("source"));
                    match sem {
                        "POSITION" => pos_source = src.to_string(),
                        "NORMAL" => norm_source = Some(src.to_string()),
                        "TEXCOORD" => uv_source = Some(src.to_string()),
                        _ => {}
                    }
                }
                if !pos_source.is_empty() {
                    vertices_map.insert(
                        vid.to_string(),
                        DaeVertices { pos_source, norm_source, uv_source },
                    );
                }
            }

            let mut prim_list: Vec<DaeGeometryPrim> = Vec::new();
            for child in &mesh_el.children {
                let tag = local_tag(&child.tag);
                if tag != "triangles" && tag != "polylist" && tag != "polygons" {
                    continue;
                }

                let mut max_offset = 0usize;
                let mut vert_offset: Option<usize> = None;
                let mut vert_id = String::new();
                let mut norm_offset: Option<usize> = None;
                let mut norm_src_id = String::new();
                let mut uv_offset: Option<usize> = None;
                let mut uv_src_id = String::new();

                for inp in children_by_tag(child, "input") {
                    let raw_off = inp.attr("offset").unwrap_or("0").trim();
                    let off = raw_off
                        .parse::<usize>()
                        .ok()
                        .filter(|&o| o <= MAX_COLLADA_INPUT_OFFSET)
                        .ok_or_else(|| {
                            format!("COLLADA geometry \"{id}\" has negative/invalid <input offset>")
                        })?;
                    if off > max_offset {
                        max_offset = off;
                    }
                    let sem = inp.attr("semantic").unwrap_or("");
                    let src = strip_hash(inp.attr("source"));
                    match sem {
                        "VERTEX" => {
                            vert_offset = Some(off);
                            vert_id = src.to_string();
                        }
                        "NORMAL" if norm_offset.is_none() => {
                            norm_offset = Some(off);
                            norm_src_id = src.to_string();
                        }
                        "TEXCOORD" if uv_offset.is_none() => {
                            uv_offset = Some(off);
                            uv_src_id = src.to_string();
                        }
                        _ => {}
                    }
                }

                let Some(v_off) = vert_offset else { continue };
                let Some(v_info) = vertices_map.get(&vert_id) else { continue };
                let Some(pos_src) = sources.get(&v_info.pos_source).filter(|s| s.stride >= 3)
                else {
                    continue;
                };

                let norm_src = norm_offset
                    .and_then(|_| sources.get(&norm_src_id))
                    .or_else(|| v_info.norm_source.as_deref().and_then(|s| sources.get(s)))
                    .filter(|s| s.stride >= 3);
                let uv_src = uv_offset
                    .and_then(|_| sources.get(&uv_src_id))
                    .or_else(|| v_info.uv_source.as_deref().and_then(|s| sources.get(s)))
                    .filter(|s| s.stride >= 2);
                let input_stride = max_offset
                    .checked_add(1)
                    .ok_or_else(|| format!("COLLADA geometry \"{id}\" <input offset> overflow"))?;

                let mut out_pos: Vec<f32> = Vec::new();
                let mut out_norm: Vec<f32> = Vec::new();
                let mut out_norm_valid: Vec<bool> = Vec::new();
                let mut out_uv: Vec<f32> = Vec::new();
                let mut out_idx: Vec<u32> = Vec::new();
                let mut dedup: HashMap<(isize, isize, isize), u32> = HashMap::new();

                let mut emit_vertex = |p_arr: &[Option<isize>],
                                       base: usize|
                 -> Result<Option<u32>, String> {
                    let Some(vi) =
                        base.checked_add(v_off).and_then(|i| p_arr.get(i)).copied().flatten()
                    else {
                        return Ok(None);
                    };
                    if vi < 0 {
                        return Ok(None);
                    }
                    let Some(po) = (vi as usize)
                        .checked_mul(pos_src.stride)
                        .and_then(|v| v.checked_add(pos_src.offset))
                    else {
                        return Ok(None);
                    };
                    if po.checked_add(2).is_none_or(|e| e >= pos_src.data.len()) {
                        return Ok(None);
                    }
                    let (px, py, pz) = (
                        pos_src.data[po] as f32,
                        pos_src.data[po + 1] as f32,
                        pos_src.data[po + 2] as f32,
                    );
                    if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
                        return Err(format!(
                            "COLLADA geometry \"{id}\" contains non-finite vertex position"
                        ));
                    }
                    let ni = if let Some(no) = norm_offset {
                        base.checked_add(no)
                            .and_then(|i| p_arr.get(i))
                            .copied()
                            .flatten()
                            .unwrap_or(-1)
                    } else if v_info.norm_source.is_some() {
                        vi
                    } else {
                        -1
                    };
                    let ti = if let Some(uo) = uv_offset {
                        base.checked_add(uo)
                            .and_then(|i| p_arr.get(i))
                            .copied()
                            .flatten()
                            .unwrap_or(-1)
                    } else if v_info.uv_source.is_some() {
                        vi
                    } else {
                        -1
                    };
                    let key = (vi, ni, ti);
                    if let Some(&idx) = dedup.get(&key) {
                        return Ok(Some(idx));
                    }
                    let idx = out_pos.len() / 3;
                    if idx >= MAX_TOTAL_VERTICES {
                        return Err(format!(
                            "COLLADA geometry \"{id}\" exceeds vertex limit ({MAX_TOTAL_VERTICES})"
                        ));
                    }
                    let idx_u32 = idx as u32;
                    dedup.insert(key, idx_u32);
                    out_pos.extend_from_slice(&[px, py, pz]);
                    if let Some(ns) = norm_src {
                        let valid_n = if ni >= 0 {
                            (ni as usize)
                                .checked_mul(ns.stride)
                                .and_then(|v| v.checked_add(ns.offset))
                                .filter(|&o| o.checked_add(2).is_some_and(|e| e < ns.data.len()))
                        } else {
                            None
                        };
                        if let Some(no) = valid_n {
                            let (nx, ny, nz) = (ns.data[no], ns.data[no + 1], ns.data[no + 2]);
                            let l = hypot3(nx, ny, nz);
                            if l.is_finite() && l > 1e-12 {
                                out_norm.extend_from_slice(&[
                                    (nx / l) as f32,
                                    (ny / l) as f32,
                                    (nz / l) as f32,
                                ]);
                                out_norm_valid.push(true);
                            } else {
                                out_norm.extend_from_slice(&[0.0, 0.0, 1.0]);
                                out_norm_valid.push(false);
                            }
                        } else {
                            out_norm.extend_from_slice(&[0.0, 0.0, 1.0]);
                            out_norm_valid.push(false);
                        }
                    }
                    if let Some(us) = uv_src {
                        let valid_u = if ti >= 0 {
                            (ti as usize)
                                .checked_mul(us.stride)
                                .and_then(|v| v.checked_add(us.offset))
                                .filter(|&o| o.checked_add(1).is_some_and(|e| e < us.data.len()))
                        } else {
                            None
                        };
                        if let Some(to) = valid_u {
                            let u = us.data[to] as f32;
                            let v = (1.0 - us.data[to + 1]) as f32;
                            out_uv.push(if u.is_finite() { u } else { 0.0 });
                            out_uv.push(if v.is_finite() { v } else { 0.0 });
                        } else {
                            out_uv.extend_from_slice(&[0.0, 0.0]);
                        }
                    }
                    Ok(Some(idx_u32))
                };

                if tag == "triangles" {
                    let Some(p_el) = child_by_tag(child, "p") else { continue };
                    let p_arr = parse_int_list(&p_el.text);
                    let vert_count = p_arr.len() / input_stride;
                    let mut i = 0usize;
                    while i + 2 < vert_count {
                        let i0 = emit_vertex(&p_arr, i * input_stride)?;
                        let i1 = emit_vertex(&p_arr, (i + 1) * input_stride)?;
                        let i2 = emit_vertex(&p_arr, (i + 2) * input_stride)?;
                        if let (Some(a), Some(b), Some(c)) = (i0, i1, i2) {
                            out_idx.extend_from_slice(&[a, b, c]);
                        }
                        i += 3;
                    }
                } else if tag == "polylist" {
                    let (Some(p_el), Some(vc_el)) =
                        (child_by_tag(child, "p"), child_by_tag(child, "vcount"))
                    else {
                        continue;
                    };
                    let p_arr = parse_int_list(&p_el.text);
                    let vcounts = parse_int_list(&vc_el.text);
                    let mut cursor = 0usize;
                    for vc_opt in vcounts {
                        let vc = match vc_opt {
                            Some(v) if v >= 0 => v as usize,
                            other => {
                                return Err(format!(
                                    "COLLADA geometry \"{id}\" has negative/invalid <vcount> entry ({other:?})"
                                ));
                            }
                        };
                        let Some(next_cursor) = cursor.checked_add(vc) else {
                            return Err(format!("COLLADA geometry \"{id}\" <vcount> sum overflow"));
                        };
                        if vc >= 3
                            && next_cursor
                                .checked_mul(input_stride)
                                .is_some_and(|needed| needed <= p_arr.len())
                        {
                            let first = emit_vertex(&p_arr, cursor * input_stride)?;
                            let mut prev = emit_vertex(&p_arr, (cursor + 1) * input_stride)?;
                            for k in 2..vc {
                                let cur = emit_vertex(&p_arr, (cursor + k) * input_stride)?;
                                if let (Some(a), Some(b), Some(c)) = (first, prev, cur) {
                                    out_idx.extend_from_slice(&[a, b, c]);
                                }
                                prev = cur;
                            }
                        }
                        cursor = next_cursor;
                    }
                } else if tag == "polygons" {
                    for p_el in children_by_tag(child, "p") {
                        let p_arr = parse_int_list(&p_el.text);
                        let vc = p_arr.len() / input_stride;
                        if vc < 3 {
                            continue;
                        }
                        let first = emit_vertex(&p_arr, 0)?;
                        let mut prev = emit_vertex(&p_arr, input_stride)?;
                        for k in 2..vc {
                            let cur = emit_vertex(&p_arr, k * input_stride)?;
                            if let (Some(a), Some(b), Some(c)) = (first, prev, cur) {
                                out_idx.extend_from_slice(&[a, b, c]);
                            }
                            prev = cur;
                        }
                    }
                }

                if out_idx.is_empty() {
                    continue;
                }
                let normals = if norm_src.is_none() {
                    compute_flat_normals(&out_pos, &out_idx)
                } else if out_norm_valid.iter().all(|&v| v) {
                    out_norm
                } else {
                    let computed = compute_flat_normals(&out_pos, &out_idx);
                    let mut merged = out_norm;
                    for (v, &valid) in out_norm_valid.iter().enumerate() {
                        if !valid {
                            merged[v * 3] = computed[v * 3];
                            merged[v * 3 + 1] = computed[v * 3 + 1];
                            merged[v * 3 + 2] = computed[v * 3 + 2];
                        }
                    }
                    merged
                };
                let uvs = if uv_src.is_some() && out_uv.len() == (out_pos.len() / 3) * 2 {
                    Some(out_uv)
                } else {
                    None
                };
                prim_list.push(DaeGeometryPrim {
                    material_symbol: child
                        .attr("material")
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    positions: out_pos,
                    normals,
                    uvs,
                    indices: out_idx,
                });
            }

            if !prim_list.is_empty() {
                if !geometries.contains_key(id) {
                    geom_order.push(id.to_string());
                }
                geometries.insert(id.to_string(), prim_list);
            }
        }
    }

    // 6. Reusable nodes (all <library_nodes> blocks, indexing nested <node id> too).
    let mut lib_node_by_id: HashMap<&str, &XmlElement> = HashMap::new();
    fn index_nodes_recursively<'a>(el: &'a XmlElement, map: &mut HashMap<&'a str, &'a XmlElement>) {
        for n in children_by_tag(el, "node") {
            if let Some(id) = n.attr("id").filter(|s| !s.is_empty()) {
                map.insert(id, n);
            }
            index_nodes_recursively(n, map);
        }
    }
    for lib_nodes in children_by_tag(&root, "library_nodes") {
        index_nodes_recursively(lib_nodes, &mut lib_node_by_id);
    }

    fn node_local_matrix(node_el: &XmlElement) -> Mat4 {
        let mut m = mat4_identity();
        for ch in &node_el.children {
            match local_tag(&ch.tag) {
                "matrix" => {
                    let vals = parse_float_list(&ch.text);
                    if vals.len() == 16 && vals.iter().all(|v| v.is_finite()) {
                        let arr: [f64; 16] = vals.try_into().expect("len 16");
                        m = mat4_mul(m, mat4_from_row_major(&arr));
                    }
                }
                "translate" => {
                    let v = parse_float_list(&ch.text);
                    if v.len() >= 3 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                        m = mat4_mul(m, mat4_translation(v[0], v[1], v[2]));
                    }
                }
                "rotate" => {
                    let v = parse_float_list(&ch.text);
                    if v.len() >= 4 && v[..4].iter().all(|x| x.is_finite()) {
                        m = mat4_mul(m, mat4_from_axis_angle(v[0], v[1], v[2], v[3].to_radians()));
                    }
                }
                "scale" => {
                    let v = parse_float_list(&ch.text);
                    if v.len() >= 3 && v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
                        m = mat4_mul(m, mat4_scale(v[0], v[1], v[2]));
                    }
                }
                _ => {}
            }
        }
        m
    }

    struct DaeCtx<'a> {
        geometries: &'a HashMap<String, Vec<DaeGeometryPrim>>,
        materials: &'a HashMap<String, LoadedMaterial>,
        lib_node_by_id: &'a HashMap<&'a str, &'a XmlElement>,
        primitives: Vec<LoadedPrimitive>,
        visited_instances: usize,
        emitted_triangles: usize,
    }

    fn visit_node(
        node_el: &XmlElement,
        parent_world: Mat4,
        depth: usize,
        ancestors: &mut HashSet<usize>,
        ctx: &mut DaeCtx<'_>,
    ) -> Result<(), String> {
        let ptr = node_el as *const XmlElement as usize;
        if !ancestors.insert(ptr) {
            return Err("COLLADA scene contains cyclic <instance_node> reference".to_string());
        }
        ctx.visited_instances += 1;
        if ctx.visited_instances > MAX_SCENE_INSTANCES {
            ancestors.remove(&ptr);
            return Err(format!(
                "COLLADA scene exceeds maximum node instance limit ({MAX_SCENE_INSTANCES})"
            ));
        }
        if depth > 128 {
            ancestors.remove(&ptr);
            return Err("COLLADA scene exceeds maximum nesting depth (128)".to_string());
        }

        let res = (|| -> Result<(), String> {
            let world = mat4_mul(parent_world, node_local_matrix(node_el));

            for ig in children_by_tag(node_el, "instance_geometry") {
                let gid = strip_hash(ig.attr("url"));
                let Some(geoms) = ctx.geometries.get(gid) else { continue };

                let mut sym_map: HashMap<&str, &str> = HashMap::new();
                if let Some(tc) = child_by_tag(ig, "bind_material")
                    .and_then(|bm| child_by_tag(bm, "technique_common"))
                {
                    for im in children_by_tag(tc, "instance_material") {
                        let sym = im.attr("symbol").map(str::trim).unwrap_or("");
                        let tgt = strip_hash(im.attr("target"));
                        if !sym.is_empty() && !tgt.is_empty() {
                            sym_map.insert(sym, tgt);
                        }
                    }
                }

                for gp in geoms {
                    ctx.emitted_triangles += gp.indices.len() / 3;
                    if ctx.emitted_triangles > MAX_TOTAL_TRIANGLES {
                        return Err(format!(
                            "COLLADA mesh exceeds maximum triangle limit ({MAX_TOTAL_TRIANGLES})"
                        ));
                    }
                    let target_mat_id = gp
                        .material_symbol
                        .as_deref()
                        .map(|sym| sym_map.get(sym).copied().unwrap_or(sym));
                    let mat = target_mat_id.and_then(|id| ctx.materials.get(id)).cloned();
                    let raw = LoadedPrimitive {
                        positions: gp.positions.clone(),
                        normals: gp.normals.clone(),
                        uvs: gp.uvs.clone(),
                        indices: gp.indices.clone(),
                        material: mat,
                    };
                    ctx.primitives.push(transform_primitive(&raw, world)?);
                }
            }

            for in_node in children_by_tag(node_el, "instance_node") {
                let target_id = strip_hash(in_node.attr("url"));
                if let Some(&target) = ctx.lib_node_by_id.get(target_id) {
                    visit_node(target, world, depth + 1, ancestors, ctx)?;
                }
            }
            for child_node in children_by_tag(node_el, "node") {
                visit_node(child_node, world, depth + 1, ancestors, ctx)?;
            }
            Ok(())
        })();

        ancestors.remove(&ptr);
        res
    }

    let inst_scene_url = child_by_tag(&root, "scene")
        .and_then(|s| child_by_tag(s, "instance_visual_scene"))
        .map(|ivs| strip_hash(ivs.attr("url")))
        .unwrap_or("");
    let mut visual_scenes: Vec<&XmlElement> = Vec::new();
    for lib_scenes in children_by_tag(&root, "library_visual_scenes") {
        visual_scenes.extend(children_by_tag(lib_scenes, "visual_scene"));
    }
    let active_scene = if !inst_scene_url.is_empty() {
        visual_scenes.iter().copied().find(|s| s.attr("id") == Some(inst_scene_url))
    } else {
        None
    }
    .or_else(|| visual_scenes.first().copied());

    let mut ctx = DaeCtx {
        geometries: &geometries,
        materials: &materials,
        lib_node_by_id: &lib_node_by_id,
        primitives: Vec::new(),
        visited_instances: 0,
        emitted_triangles: 0,
    };

    if let Some(scene) = active_scene {
        let mut ancestors = HashSet::new();
        for top_node in children_by_tag(scene, "node") {
            visit_node(top_node, root_asset_mat, 0, &mut ancestors, &mut ctx)?;
        }
    } else {
        for gid in &geom_order {
            if let Some(geoms) = geometries.get(gid) {
                for gp in geoms {
                    ctx.emitted_triangles += gp.indices.len() / 3;
                    if ctx.emitted_triangles > MAX_TOTAL_TRIANGLES {
                        return Err(format!(
                            "COLLADA mesh exceeds maximum triangle limit ({MAX_TOTAL_TRIANGLES})"
                        ));
                    }
                    let mat =
                        gp.material_symbol.as_deref().and_then(|id| materials.get(id)).cloned();
                    let raw = LoadedPrimitive {
                        positions: gp.positions.clone(),
                        normals: gp.normals.clone(),
                        uvs: gp.uvs.clone(),
                        indices: gp.indices.clone(),
                        material: mat,
                    };
                    ctx.primitives.push(transform_primitive(&raw, root_asset_mat)?);
                }
            }
        }
    }

    if ctx.primitives.is_empty() {
        return Err("COLLADA (.dae) file contains no triangle geometry".to_string());
    }
    Ok(LoadedMesh { primitives: ctx.primitives, warnings })
}

// ---------------------------------------------------------------------------
// GLB 2.0 mesh loader (for URDFs referencing pre-exported .glb meshes)
// ---------------------------------------------------------------------------

/// Loads triangles, materials, embedded textures, and scene hierarchy transforms from a binary
/// GLB 2.0 mesh. Applies glTF 2.0 Y-up -> URDF Z-up (`Rx(+90 deg)`) so standard glTF assets align
/// with ROS REP-103 link space, matching COLLADA `Y_UP` handling.
pub fn parse_glb_meshes(bytes: &[u8]) -> Result<LoadedMesh, String> {
    if bytes.len() < 20 {
        return Err("GLB file is too short".to_string());
    }
    if &bytes[0..4] != b"glTF" || read_u32_le(bytes, 4) != 2 {
        return Err("invalid GLB 2.0 header".to_string());
    }
    let declared_len = read_u32_le(bytes, 8) as usize;
    if declared_len < 20 || declared_len > bytes.len() {
        return Err("invalid GLB declared length".to_string());
    }
    let json_len = read_u32_le(bytes, 12) as usize;
    if read_u32_le(bytes, 16) != 0x4e4f_534a || 20usize.saturating_add(json_len) > declared_len {
        return Err("invalid GLB JSON chunk".to_string());
    }
    let gltf: Value = serde_json::from_slice(&bytes[20..20 + json_len])
        .map_err(|e| format!("invalid GLB JSON: {e}"))?;

    if let Some(reqs) = gltf.get("extensionsRequired").and_then(Value::as_array) {
        let unsupported: Vec<&str> = reqs
            .iter()
            .filter_map(Value::as_str)
            .filter(|&ext| ext != "KHR_node_visibility")
            .collect();
        if !unsupported.is_empty() {
            return Err(format!(
                "GLB mesh requires unsupported extension(s): {} (decompress first, e.g. with gltf-transform)",
                unsupported.join(", ")
            ));
        }
    }

    let mut bin: &[u8] = &[];
    let bin_off = 20 + json_len;
    if bin_off + 8 <= declared_len && read_u32_le(bytes, bin_off + 4) == 0x004e_4942 {
        let bin_len = read_u32_le(bytes, bin_off) as usize;
        if bin_off.saturating_add(8).saturating_add(bin_len) > declared_len {
            return Err("GLB BIN chunk exceeds container length".to_string());
        }
        bin = &bytes[bin_off + 8..bin_off + 8 + bin_len];
    }

    let accessors = gltf.get("accessors").and_then(Value::as_array);
    let buffer_views = gltf.get("bufferViews").and_then(Value::as_array);

    struct CheckedAccessor<'a> {
        acc: &'a Value,
        bv: &'a Value,
        bv_off: usize,
        bv_len: usize,
        acc_off: usize,
        count: usize,
    }

    let opt_json_usize =
        |obj: &Value, key: &str, default: usize, ctx: &str| -> Result<usize, String> {
            match obj.get(key) {
                None => Ok(default),
                Some(v) => v
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .ok_or_else(|| format!("{ctx} has invalid {key}")),
            }
        };

    let get_checked_accessor =
        |acc_idx: usize, expected_type: &str| -> Result<CheckedAccessor<'_>, String> {
            let acc = accessors
                .and_then(|a| a.get(acc_idx))
                .ok_or_else(|| format!("GLB accessor index {acc_idx} out of bounds"))?;
            if acc.get("sparse").is_some_and(|v| !v.is_null()) {
                return Err(format!("GLB sparse accessor {acc_idx} is not supported"));
            }
            let acc_type = acc.get("type").and_then(Value::as_str).unwrap_or("");
            if acc_type != expected_type {
                return Err(format!(
                    "GLB accessor {acc_idx}: expected type {expected_type}, got {acc_type}"
                ));
            }
            let count = acc
                .get("count")
                .and_then(Value::as_u64)
                .and_then(|n| usize::try_from(n).ok())
                .filter(|&c| c > 0 && c <= MAX_TOTAL_VERTICES)
                .ok_or_else(|| format!("GLB accessor {acc_idx} has invalid count"))?;
            let bv_idx = acc
                .get("bufferView")
                .and_then(Value::as_u64)
                .and_then(|n| usize::try_from(n).ok())
                .ok_or_else(|| format!("GLB accessor {acc_idx} missing valid bufferView"))?;
            let bv = buffer_views
                .and_then(|b| b.get(bv_idx))
                .ok_or_else(|| format!("GLB accessor {acc_idx} missing valid bufferView"))?;
            if opt_json_usize(bv, "buffer", 0, &format!("GLB bufferView {bv_idx}"))? != 0 {
                return Err(format!("GLB bufferView {bv_idx} must reference embedded buffer 0"));
            }
            let bv_off = opt_json_usize(bv, "byteOffset", 0, &format!("GLB bufferView {bv_idx}"))?;
            let bv_len = opt_json_usize(bv, "byteLength", 0, &format!("GLB bufferView {bv_idx}"))?;
            let acc_off = opt_json_usize(acc, "byteOffset", 0, &format!("GLB accessor {acc_idx}"))?;
            if bv_len == 0 || bv_off.checked_add(bv_len).is_none_or(|e| e > bin.len()) {
                return Err(format!("GLB bufferView {bv_idx} is out of BIN bounds"));
            }
            Ok(CheckedAccessor { acc, bv, bv_off, bv_len, acc_off, count })
        };

    let read_accessor_floats = |acc_idx: usize, expected_type: &str| -> Result<Vec<f32>, String> {
        let ca = get_checked_accessor(acc_idx, expected_type)?;
        let comps = if expected_type == "VEC3" { 3 } else { 2 };
        let ct = ca.acc.get("componentType").and_then(Value::as_u64).unwrap_or(0);
        let normalized = ca.acc.get("normalized").and_then(Value::as_bool).unwrap_or(false);
        let comp_bytes = match (ct, normalized) {
            (5126, _) => 4usize,
            (5123, true) => 2usize,
            (5121, true) => 1usize,
            _ => {
                return Err(format!(
                    "GLB accessor {acc_idx}: unsupported componentType {ct} (normalized={normalized})"
                ));
            }
        };
        let elem_bytes = comps * comp_bytes;
        let stride =
            opt_json_usize(ca.bv, "byteStride", elem_bytes, &format!("GLB accessor {acc_idx}"))?;
        if stride < elem_bytes {
            return Err(format!("GLB accessor {acc_idx}: invalid byteStride {stride}"));
        }
        let rel_end = (ca.count - 1)
            .checked_mul(stride)
            .and_then(|v| v.checked_add(ca.acc_off))
            .and_then(|v| v.checked_add(elem_bytes))
            .ok_or_else(|| format!("GLB accessor {acc_idx} exceeds bufferView/BIN bounds"))?;
        if rel_end > ca.bv_len || ca.bv_off.checked_add(rel_end).is_none_or(|e| e > bin.len()) {
            return Err(format!("GLB accessor {acc_idx} exceeds bufferView/BIN bounds"));
        }
        let mut out = Vec::with_capacity(ca.count * comps);
        let start = ca.bv_off + ca.acc_off;
        for i in 0..ca.count {
            let o = start + i * stride;
            for c in 0..comps {
                let val = match ct {
                    5126 => read_f32_le(bin, o + c * 4),
                    5123 => read_u16_le(bin, o + c * 2) as f32 / 65535.0,
                    5121 => bin[o + c] as f32 / 255.0,
                    _ => unreachable!(),
                };
                if !val.is_finite() {
                    return Err(format!("GLB accessor {acc_idx} contains non-finite float"));
                }
                out.push(val);
            }
        }
        Ok(out)
    };

    let read_accessor_indices = |acc_idx: usize, vert_count: usize| -> Result<Vec<u32>, String> {
        let ca = get_checked_accessor(acc_idx, "SCALAR")?;
        let ct = ca.acc.get("componentType").and_then(Value::as_u64).unwrap_or(0);
        let elem_size = match ct {
            5121 => 1usize,
            5123 => 2usize,
            5125 => 4usize,
            _ => {
                return Err(format!(
                    "GLB index accessor {acc_idx}: unsupported componentType {ct}"
                ));
            }
        };
        let stride = opt_json_usize(
            ca.bv,
            "byteStride",
            elem_size,
            &format!("GLB index accessor {acc_idx}"),
        )?;
        if stride < elem_size {
            return Err(format!("GLB index accessor {acc_idx}: invalid byteStride {stride}"));
        }
        let rel_end = (ca.count - 1)
            .checked_mul(stride)
            .and_then(|v| v.checked_add(ca.acc_off))
            .and_then(|v| v.checked_add(elem_size))
            .ok_or_else(|| format!("GLB index accessor {acc_idx} exceeds bufferView/BIN bounds"))?;
        if rel_end > ca.bv_len || ca.bv_off.checked_add(rel_end).is_none_or(|e| e > bin.len()) {
            return Err(format!("GLB index accessor {acc_idx} exceeds bufferView/BIN bounds"));
        }
        let mut out = Vec::with_capacity(ca.count);
        let start = ca.bv_off + ca.acc_off;
        for i in 0..ca.count {
            let o = start + i * stride;
            let v = match ct {
                5121 => bin[o] as u32,
                5123 => read_u16_le(bin, o) as u32,
                5125 => read_u32_le(bin, o),
                _ => unreachable!(),
            };
            if v as usize >= vert_count {
                return Err(format!("GLB index {v} out of bounds for vertex count {vert_count}"));
            }
            out.push(v);
        }
        Ok(out)
    };

    let mut embedded_tex_cache: HashMap<usize, Option<LoadedTexture>> = HashMap::new();
    let mut read_embedded_texture = |tex_idx: usize| -> Option<LoadedTexture> {
        let tex = gltf.get("textures")?.as_array()?.get(tex_idx)?;
        let src_idx = usize::try_from(tex.get("source")?.as_u64()?).ok()?;
        if let Some(hit) = embedded_tex_cache.get(&src_idx) {
            return hit.clone();
        }
        let loaded = (|| -> Option<LoadedTexture> {
            let img = gltf.get("images")?.as_array()?.get(src_idx)?;
            let bv_idx = usize::try_from(img.get("bufferView")?.as_u64()?).ok()?;
            let bv = buffer_views?.get(bv_idx)?;
            if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
                return None;
            }
            let start =
                usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
            let len =
                usize::try_from(bv.get("byteLength").and_then(Value::as_u64).unwrap_or(0)).ok()?;
            if len == 0 || start.checked_add(len).is_none_or(|e| e > bin.len()) {
                return None;
            }
            let slice: Arc<[u8]> = Arc::from(&bin[start..start + len]);
            let mime = match img.get("mimeType").and_then(Value::as_str) {
                Some("image/png") => Some(TextureMime::Png),
                Some("image/jpeg") => Some(TextureMime::Jpeg),
                _ if slice.len() >= 4 && slice[0] == 0x89 && slice[1] == 0x50 => {
                    Some(TextureMime::Png)
                }
                _ if slice.len() >= 3 && slice[0] == 0xff && slice[1] == 0xd8 => {
                    Some(TextureMime::Jpeg)
                }
                _ => None,
            }?;
            Some(LoadedTexture {
                mime_type: mime,
                bytes: slice,
                name: img.get("name").and_then(Value::as_str).map(str::to_string),
            })
        })();
        embedded_tex_cache.insert(src_idx, loaded.clone());
        loaded
    };

    let gltf_mats = gltf.get("materials").and_then(Value::as_array);
    let mut mesh_prims: Vec<Vec<LoadedPrimitive>> = Vec::new();
    let mut decoded_verts = 0usize;
    let mut decoded_tris = 0usize;
    if let Some(meshes) = gltf.get("meshes").and_then(Value::as_array) {
        for mesh in meshes {
            let mut list = Vec::new();
            if let Some(prims) = mesh.get("primitives").and_then(Value::as_array) {
                for p in prims {
                    if p.get("mode").and_then(Value::as_u64).unwrap_or(4) != 4 {
                        continue;
                    }
                    let Some(attrs) = p.get("attributes").and_then(Value::as_object) else {
                        continue;
                    };
                    let Some(pos_idx) = attrs
                        .get("POSITION")
                        .and_then(Value::as_u64)
                        .and_then(|n| usize::try_from(n).ok())
                    else {
                        continue;
                    };
                    let positions = read_accessor_floats(pos_idx, "VEC3")?;
                    let vert_count = positions.len() / 3;
                    decoded_verts = decoded_verts.saturating_add(vert_count);
                    if decoded_verts > MAX_TOTAL_VERTICES {
                        return Err(format!(
                            "GLB mesh exceeds maximum vertex limit ({MAX_TOTAL_VERTICES})"
                        ));
                    }
                    let indices = if let Some(idx_acc) = p
                        .get("indices")
                        .and_then(Value::as_u64)
                        .and_then(|n| usize::try_from(n).ok())
                    {
                        read_accessor_indices(idx_acc, vert_count)?
                    } else {
                        (0..vert_count as u32).collect()
                    };
                    if indices.len() < 3 || !indices.len().is_multiple_of(3) {
                        return Err(format!(
                            "GLB TRIANGLES primitive has invalid index count {}",
                            indices.len()
                        ));
                    }
                    decoded_tris = decoded_tris.saturating_add(indices.len() / 3);
                    if decoded_tris > MAX_TOTAL_TRIANGLES {
                        return Err(format!(
                            "GLB mesh exceeds maximum triangle limit ({MAX_TOTAL_TRIANGLES})"
                        ));
                    }
                    let normals = if let Some(n_acc) = attrs
                        .get("NORMAL")
                        .and_then(Value::as_u64)
                        .and_then(|n| usize::try_from(n).ok())
                    {
                        let n = read_accessor_floats(n_acc, "VEC3")?;
                        if n.len() != positions.len() {
                            return Err("GLB NORMAL accessor count does not match POSITION count"
                                .to_string());
                        }
                        n
                    } else {
                        compute_flat_normals(&positions, &indices)
                    };
                    let uvs = if let Some(uv_acc) = attrs
                        .get("TEXCOORD_0")
                        .and_then(Value::as_u64)
                        .and_then(|n| usize::try_from(n).ok())
                    {
                        let u = read_accessor_floats(uv_acc, "VEC2")?;
                        if u.len() != vert_count * 2 {
                            return Err(
                                "GLB TEXCOORD_0 accessor count does not match POSITION count"
                                    .to_string(),
                            );
                        }
                        Some(u)
                    } else {
                        None
                    };
                    let material = p
                        .get("material")
                        .and_then(Value::as_u64)
                        .and_then(|mi| usize::try_from(mi).ok())
                        .and_then(|mi| gltf_mats.and_then(|ms| ms.get(mi)))
                        .map(|gm| {
                            let pbr = gm.get("pbrMetallicRoughness");
                            let base_color_texture = pbr
                                .and_then(|v| v.get("baseColorTexture"))
                                .and_then(|v| v.get("index"))
                                .and_then(Value::as_u64)
                                .and_then(|ti| usize::try_from(ti).ok())
                                .and_then(&mut read_embedded_texture);
                            let bcf = pbr
                                .and_then(|v| v.get("baseColorFactor"))
                                .and_then(Value::as_array)
                                .filter(|a| a.len() >= 4)
                                .map(|a| {
                                    [
                                        clamp01(a[0].as_f64().unwrap_or(1.0), 1.0),
                                        clamp01(a[1].as_f64().unwrap_or(1.0), 1.0),
                                        clamp01(a[2].as_f64().unwrap_or(1.0), 1.0),
                                        clamp01(a[3].as_f64().unwrap_or(1.0), 1.0),
                                    ]
                                })
                                .unwrap_or([1.0, 1.0, 1.0, 1.0]);
                            let emissive_factor = gm
                                .get("emissiveFactor")
                                .and_then(Value::as_array)
                                .filter(|a| a.len() >= 3)
                                .map(|a| {
                                    [
                                        clamp01(a[0].as_f64().unwrap_or(0.0), 0.0),
                                        clamp01(a[1].as_f64().unwrap_or(0.0), 0.0),
                                        clamp01(a[2].as_f64().unwrap_or(0.0), 0.0),
                                    ]
                                });
                            LoadedMaterial {
                                name: gm.get("name").and_then(Value::as_str).map(str::to_string),
                                base_color_factor: bcf,
                                metallic_factor: clamp01(
                                    pbr.and_then(|v| v.get("metallicFactor"))
                                        .and_then(Value::as_f64)
                                        .unwrap_or(0.1),
                                    0.1,
                                ),
                                roughness_factor: clamp01(
                                    pbr.and_then(|v| v.get("roughnessFactor"))
                                        .and_then(Value::as_f64)
                                        .unwrap_or(0.55),
                                    0.55,
                                ),
                                emissive_factor,
                                base_color_texture,
                                double_sided: gm
                                    .get("doubleSided")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(false),
                            }
                        });
                    list.push(LoadedPrimitive { positions, normals, uvs, indices, material });
                }
            }
            mesh_prims.push(list);
        }
    }

    // Convert glTF 2.0 Y-up mesh coordinates to URDF Z-up link space (`Rx(+90 deg)`).
    let root_glb_to_urdf = mat4_from_axis_angle(1.0, 0.0, 0.0, FRAC_PI_2);
    let mut primitives = Vec::new();
    let gltf_nodes = gltf.get("nodes").and_then(Value::as_array);
    let scene_idx = gltf.get("scene").and_then(Value::as_u64).unwrap_or(0) as usize;
    let root_nodes: Vec<usize> = gltf
        .get("scenes")
        .and_then(Value::as_array)
        .and_then(|s| s.get(scene_idx))
        .and_then(|sc| sc.get("nodes"))
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(Value::as_u64).map(|v| v as usize).collect())
        .unwrap_or_default();

    let mut visited_instances = 0usize;
    let mut emitted_triangles = 0usize;

    if let Some(nodes) = gltf_nodes.filter(|n| !n.is_empty() && !root_nodes.is_empty()) {
        struct GlbVisitCtx<'a> {
            nodes: &'a [Value],
            mesh_prims: &'a [Vec<LoadedPrimitive>],
            primitives: &'a mut Vec<LoadedPrimitive>,
            visited_instances: &'a mut usize,
            emitted_triangles: &'a mut usize,
        }

        fn visit(
            ni: usize,
            parent_world: Mat4,
            depth: usize,
            ancestors: &mut HashSet<usize>,
            ctx: &mut GlbVisitCtx<'_>,
        ) -> Result<(), String> {
            if ni >= ctx.nodes.len() {
                return Ok(());
            }
            if !ancestors.insert(ni) {
                return Err(format!("GLB mesh contains cyclic node hierarchy involving node {ni}"));
            }
            *ctx.visited_instances += 1;
            if *ctx.visited_instances > MAX_SCENE_INSTANCES {
                ancestors.remove(&ni);
                return Err(format!(
                    "GLB mesh exceeds maximum node instance limit ({MAX_SCENE_INSTANCES})"
                ));
            }
            if depth > 128 {
                ancestors.remove(&ni);
                return Err("GLB mesh exceeds maximum node depth (128)".to_string());
            }

            let res = (|| -> Result<(), String> {
                let node = &ctx.nodes[ni];
                let local: Mat4 = if let Some(mat_arr) =
                    node.get("matrix").and_then(Value::as_array).filter(|a| a.len() == 16)
                {
                    let mut m = [0.0f64; 16];
                    for (i, v) in mat_arr.iter().enumerate() {
                        m[i] = v.as_f64().unwrap_or(f64::NAN);
                    }
                    m
                } else {
                    let t = node.get("translation").and_then(Value::as_array).and_then(|a| {
                        if a.len() == 3 {
                            Some([
                                a[0].as_f64().unwrap_or(f64::NAN),
                                a[1].as_f64().unwrap_or(f64::NAN),
                                a[2].as_f64().unwrap_or(f64::NAN),
                            ])
                        } else {
                            None
                        }
                    });
                    let r = node.get("rotation").and_then(Value::as_array).and_then(|a| {
                        if a.len() == 4 {
                            Some([
                                a[0].as_f64().unwrap_or(f64::NAN),
                                a[1].as_f64().unwrap_or(f64::NAN),
                                a[2].as_f64().unwrap_or(f64::NAN),
                                a[3].as_f64().unwrap_or(f64::NAN),
                            ])
                        } else {
                            None
                        }
                    });
                    let s = node.get("scale").and_then(Value::as_array).and_then(|a| {
                        if a.len() == 3 {
                            Some([
                                a[0].as_f64().unwrap_or(f64::NAN),
                                a[1].as_f64().unwrap_or(f64::NAN),
                                a[2].as_f64().unwrap_or(f64::NAN),
                            ])
                        } else {
                            None
                        }
                    });
                    mat4_from_trs(t, r, s)
                };
                if !local.iter().all(|v| v.is_finite()) {
                    return Err(format!("GLB node {ni} has non-finite transform"));
                }
                let world = mat4_mul(parent_world, local);
                if let Some(mi) = node.get("mesh").and_then(Value::as_u64) {
                    if let Some(list) = ctx.mesh_prims.get(mi as usize) {
                        for p in list {
                            *ctx.emitted_triangles += p.indices.len() / 3;
                            if *ctx.emitted_triangles > MAX_TOTAL_TRIANGLES {
                                return Err(format!(
                                    "GLB mesh exceeds maximum triangle limit ({MAX_TOTAL_TRIANGLES})"
                                ));
                            }
                            ctx.primitives.push(transform_primitive(p, world)?);
                        }
                    }
                }
                if let Some(children) = node.get("children").and_then(Value::as_array) {
                    for c in children {
                        if let Some(ci) = c.as_u64() {
                            visit(ci as usize, world, depth + 1, ancestors, ctx)?;
                        }
                    }
                }
                Ok(())
            })();

            ancestors.remove(&ni);
            res
        }

        let mut ancestors = HashSet::new();
        let mut ctx = GlbVisitCtx {
            nodes,
            mesh_prims: &mesh_prims,
            primitives: &mut primitives,
            visited_instances: &mut visited_instances,
            emitted_triangles: &mut emitted_triangles,
        };
        for rn in root_nodes {
            visit(rn, root_glb_to_urdf, 0, &mut ancestors, &mut ctx)?;
        }
    } else {
        for list in &mesh_prims {
            for p in list {
                emitted_triangles += p.indices.len() / 3;
                if emitted_triangles > MAX_TOTAL_TRIANGLES {
                    return Err(format!(
                        "GLB mesh exceeds maximum triangle limit ({MAX_TOTAL_TRIANGLES})"
                    ));
                }
                primitives.push(transform_primitive(p, root_glb_to_urdf)?);
            }
        }
    }

    if primitives.is_empty() {
        return Err("GLB mesh file contains no TRIANGLES primitives".to_string());
    }
    Ok(LoadedMesh { primitives, warnings: Vec::new() })
}

/// Dispatches mesh loading by file extension (`.stl`, `.dae`, `.obj`, `.glb`).
pub fn load_mesh_file(
    abs_path: &Path,
    resolve_sub: Option<SubAssetResolver<'_>>,
) -> Result<LoadedMesh, String> {
    let ext = abs_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{}", s.to_ascii_lowercase()))
        .unwrap_or_default();
    let base_dir = abs_path.parent();
    match ext.as_str() {
        ".stl" => {
            let bytes = read_bounded_file(abs_path, MAX_MESH_FILE_BYTES, "mesh file")?;
            parse_stl(&bytes)
        }
        ".dae" => {
            let text = read_bounded_string(abs_path, MAX_MESH_FILE_BYTES, "mesh file")?;
            parse_collada(&text, base_dir, resolve_sub)
        }
        ".obj" => {
            let text = read_bounded_string(abs_path, MAX_MESH_FILE_BYTES, "mesh file")?;
            parse_obj(&text, base_dir, resolve_sub)
        }
        ".glb" => {
            let bytes = read_bounded_file(abs_path, MAX_MESH_FILE_BYTES, "mesh file")?;
            parse_glb_meshes(&bytes)
        }
        _ => Err(format!(
            "unsupported mesh format \"{ext}\" for \"{}\" (supported: .stl, .dae, .obj, .glb)",
            abs_path.display()
        )),
    }
}
