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

//! Automated 3D Spatial, Frustum, Grounding, Walkability, Lighting, and Accessibility Linter
//! (`TL301–TL310`, `TL601–TL606`).

use crate::scene::{CameraConfig, Diagnostic, SceneGraph};
use serde::{Deserialize, Serialize};

/// Axis-aligned bounding box in world space (meters).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct WorldAABB {
    pub min: [f32; 3],
    pub max: [f32; 3],
}

impl WorldAABB {
    pub fn empty() -> Self {
        Self { min: [f32::INFINITY; 3], max: [f32::NEG_INFINITY; 3] }
    }

    pub fn is_valid(&self) -> bool {
        self.min[0] <= self.max[0]
            && self.min[1] <= self.max[1]
            && self.min[2] <= self.max[2]
            && self.min.iter().all(|v| v.is_finite())
            && self.max.iter().all(|v| v.is_finite())
    }

    pub fn include_point(&mut self, p: [f32; 3]) {
        if !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
            return;
        }
        for k in 0..3 {
            if p[k] < self.min[k] {
                self.min[k] = p[k];
            }
            if p[k] > self.max[k] {
                self.max[k] = p[k];
            }
        }
    }

    pub fn union(&mut self, other: &Self) {
        if !other.is_valid() {
            return;
        }
        self.include_point(other.min);
        self.include_point(other.max);
    }

    pub fn center(&self) -> [f32; 3] {
        [
            0.5 * (self.min[0] + self.max[0]),
            0.5 * (self.min[1] + self.max[1]),
            0.5 * (self.min[2] + self.max[2]),
        ]
    }

    pub fn size(&self) -> [f32; 3] {
        [
            (self.max[0] - self.min[0]).max(0.0),
            (self.max[1] - self.min[1]).max(0.0),
            (self.max[2] - self.min[2]).max(0.0),
        ]
    }

    pub fn diagonal(&self) -> f32 {
        let s = self.size();
        (s[0] * s[0] + s[1] * s[1] + s[2] * s[2]).sqrt()
    }

    pub fn volume(&self) -> f32 {
        let s = self.size();
        s[0] * s[1] * s[2]
    }

    pub fn contains_strictly(&self, p: [f32; 3]) -> bool {
        self.is_valid()
            && p[0] > self.min[0]
            && p[0] < self.max[0]
            && p[1] > self.min[1]
            && p[1] < self.max[1]
            && p[2] > self.min[2]
            && p[2] < self.max[2]
    }

    pub fn corners(&self) -> [[f32; 3]; 8] {
        let [x0, y0, z0] = self.min;
        let [x1, y1, z1] = self.max;
        [
            [x0, y0, z0],
            [x1, y0, z0],
            [x0, y1, z0],
            [x1, y1, z0],
            [x0, y0, z1],
            [x1, y0, z1],
            [x0, y1, z1],
            [x1, y1, z1],
        ]
    }

    pub fn rounded(&self) -> Self {
        Self { min: self.min.map(round3), max: self.max.map(round3) }
    }
}

/// Summary world bounds with `min`, `max`, `center`, and `size`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SummaryWorldBounds {
    pub min: [f32; 3],
    pub max: [f32; 3],
    pub center: [f32; 3],
    pub size: [f32; 3],
}

/// Camera visibility summary in [`ValidationSummary`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CameraSummary {
    pub fov: f32,
    pub position: [f32; 3],
    pub target: [f32; 3],
    pub visible_mesh_count: usize,
    pub occluded_or_offscreen_meshes: Vec<String>,
}

/// High-level scene summary in [`ValidationReport`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ValidationSummary {
    pub mesh_count: usize,
    pub node_count: usize,
    pub vertex_count: usize,
    pub index_count: usize,
    pub material_count: usize,
    pub light_count: usize,
    pub has_interactivity: bool,
    pub world_bounds: Option<SummaryWorldBounds>,
    pub camera: CameraSummary,
}

/// Per-node spatial and trait report in [`ValidationReport`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeSpatialReport {
    pub index: usize,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mesh_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub world_bounds: Option<WorldAABB>,
    pub screen_coverage_pct: f32,
    pub in_frustum: bool,
    pub xr_traits: Vec<String>,
    pub interactivity_events: Vec<String>,
}

/// Full JSON output of `three-live-cli validate <input> --json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ValidationReport {
    pub valid: bool,
    pub input: String,
    pub execution_time_ms: f64,
    pub summary: Option<ValidationSummary>,
    pub nodes: Vec<NodeSpatialReport>,
    pub diagnostics: Vec<Diagnostic>,
}

#[inline]
fn round3(v: f32) -> f32 {
    if !v.is_finite() {
        return 0.0;
    }
    let r = (v * 1000.0).round() / 1000.0;
    if r == -0.0 {
        0.0
    } else {
        r
    }
}

#[inline]
fn round1(v: f32) -> f32 {
    if !v.is_finite() {
        return 0.0;
    }
    let r = (v * 10.0).round() / 10.0;
    if r == -0.0 {
        0.0
    } else {
        r
    }
}

/// Composes a column-major 4x4 matrix from translation, unit quaternion `[x, y, z, w]`, and scale.
pub fn mat4_from_trs(t: [f32; 3], q: [f32; 4], s: [f32; 3]) -> [f32; 16] {
    let [x, y, z, w] = q;
    let x2 = x + x;
    let y2 = y + y;
    let z2 = z + z;
    let xx = x * x2;
    let xy = x * y2;
    let xz = x * z2;
    let yy = y * y2;
    let yz = y * z2;
    let zz = z * z2;
    let wx = w * x2;
    let wy = w * y2;
    let wz = w * z2;

    let [sx, sy, sz] = s;
    [
        (1.0 - (yy + zz)) * sx,
        (xy + wz) * sx,
        (xz - wy) * sx,
        0.0,
        (xy - wz) * sy,
        (1.0 - (xx + zz)) * sy,
        (yz + wx) * sy,
        0.0,
        (xz + wy) * sz,
        (yz - wx) * sz,
        (1.0 - (xx + yy)) * sz,
        0.0,
        t[0],
        t[1],
        t[2],
        1.0,
    ]
}

/// Multiplies two column-major 4x4 matrices `a * b`.
pub fn mat4_mul(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    for col in 0..4 {
        for row in 0..4 {
            out[col * 4 + row] = a[row] * b[col * 4]
                + a[4 + row] * b[col * 4 + 1]
                + a[8 + row] * b[col * 4 + 2]
                + a[12 + row] * b[col * 4 + 3];
        }
    }
    out
}

/// Transforms a 3D point `[x, y, z, 1.0]` by a column-major 4x4 matrix.
#[inline]
pub fn mat4_transform_point(m: &[f32; 16], p: [f32; 3]) -> [f32; 3] {
    [
        m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
        m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
        m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ]
}

/// Transforms a 3D point `[x, y, z, 1.0]` into homogeneous clip coordinates `[cx, cy, cz, cw]`.
#[inline]
pub fn mat4_transform_vec4(m: &[f32; 16], p: [f32; 3]) -> [f32; 4] {
    [
        m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
        m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
        m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
        m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15],
    ]
}

/// Builds a right-handed view matrix looking from `eye` to `target`.
pub fn mat4_look_at(eye: [f32; 3], target: [f32; 3], up_hint: [f32; 3]) -> [f32; 16] {
    let mut fx = target[0] - eye[0];
    let mut fy = target[1] - eye[1];
    let mut fz = target[2] - eye[2];
    let flen = (fx * fx + fy * fy + fz * fz).sqrt();
    if flen > 1e-6 {
        fx /= flen;
        fy /= flen;
        fz /= flen;
    } else {
        fx = 0.0;
        fy = 0.0;
        fz = -1.0;
    }

    // Choose non-collinear up vector
    let mut ux = up_hint[0];
    let mut uy = up_hint[1];
    let mut uz = up_hint[2];
    let dot_up = fx * ux + fy * uy + fz * uz;
    if dot_up.abs() > 0.999 {
        ux = 0.0;
        uy = 0.0;
        uz = if fz > 0.0 { 1.0 } else { -1.0 };
    }

    // s = normalize(cross(f, up))
    let mut sx = fy * uz - fz * uy;
    let mut sy = fz * ux - fx * uz;
    let mut sz = fx * uy - fy * ux;
    let slen = (sx * sx + sy * sy + sz * sz).sqrt();
    if slen > 1e-6 {
        sx /= slen;
        sy /= slen;
        sz /= slen;
    } else {
        sx = 1.0;
        sy = 0.0;
        sz = 0.0;
    }

    // u = cross(s, f)
    let upx = sy * fz - sz * fy;
    let upy = sz * fx - sx * fz;
    let upz = sx * fy - sy * fx;

    [
        sx,
        upx,
        -fx,
        0.0,
        sy,
        upy,
        -fy,
        0.0,
        sz,
        upz,
        -fz,
        0.0,
        -(sx * eye[0] + sy * eye[1] + sz * eye[2]),
        -(upx * eye[0] + upy * eye[1] + upz * eye[2]),
        fx * eye[0] + fy * eye[1] + fz * eye[2],
        1.0,
    ]
}

/// Builds a right-handed OpenGL/glTF perspective projection matrix (`NDC z in [-1, 1]`).
pub fn mat4_perspective(fov_y_deg: f32, aspect: f32, near: f32, far: f32) -> [f32; 16] {
    let fov_rad = fov_y_deg.clamp(5.0, 175.0).to_radians();
    let f = 1.0 / (0.5 * fov_rad).tan();
    let a = if aspect.abs() > 1e-4 { aspect } else { 1.0 };
    let nf = 1.0 / (near - far);
    [
        f / a,
        0.0,
        0.0,
        0.0,
        0.0,
        f,
        0.0,
        0.0,
        0.0,
        0.0,
        (far + near) * nf,
        -1.0,
        0.0,
        0.0,
        2.0 * far * near * nf,
        0.0,
    ]
}

/// Computes world-space 4x4 matrices for every node in `scene.nodes` (or one per mesh for legacy
/// flat scenes). Order-independent (`parent > child` supported) and cycle-safe.
pub fn compute_node_world_matrices(scene: &SceneGraph) -> Vec<[f32; 16]> {
    if !scene.nodes.is_empty() {
        let count = scene.nodes.len();
        let locals: Vec<[f32; 16]> =
            scene.nodes.iter().map(|n| mat4_from_trs(n.translation, n.rotation, n.scale)).collect();
        let mut world = locals.clone();
        // 0 = unvisited, 1 = on current chain (cycle guard), 2 = resolved
        let mut state = vec![0u8; count];
        let mut chain = Vec::new();
        for start in 0..count {
            if state[start] == 2 {
                continue;
            }
            chain.clear();
            let mut cur = start;
            while state[cur] == 0 {
                state[cur] = 1;
                chain.push(cur);
                match scene.nodes[cur].parent {
                    Some(p) if p < count && p != cur => cur = p,
                    _ => break,
                }
            }
            for &idx in chain.iter().rev() {
                world[idx] = match scene.nodes[idx].parent {
                    Some(p) if p < count && p != idx && state[p] == 2 => {
                        mat4_mul(&world[p], &locals[idx])
                    }
                    _ => locals[idx],
                };
                state[idx] = 2;
            }
        }
        world
    } else {
        scene
            .meshes
            .iter()
            .map(|m| mat4_from_trs(m.translation, [0.0, 0.0, 0.0, 1.0], m.scale))
            .collect()
    }
}

/// Computes the exact world-space AABB for each node that has a mesh.
pub fn compute_node_world_aabbs(
    scene: &SceneGraph,
    world_matrices: &[[f32; 16]],
) -> Vec<Option<WorldAABB>> {
    if !scene.nodes.is_empty() {
        let mut aabbs = Vec::with_capacity(scene.nodes.len());
        for (i, node) in scene.nodes.iter().enumerate() {
            let Some(m_idx) = node.mesh else {
                aabbs.push(None);
                continue;
            };
            let Some(mesh) = scene.meshes.get(m_idx) else {
                aabbs.push(None);
                continue;
            };
            if mesh.positions.is_empty() {
                aabbs.push(None);
                continue;
            }
            let mut aabb = WorldAABB::empty();
            let base_world = &world_matrices[i];
            let joint_world_mats: Vec<Option<[f32; 16]>> = if !scene.skins.is_empty()
                && mesh.joint_indices.len() == mesh.positions.len()
                && mesh.joint_weights.len() == mesh.positions.len()
            {
                node.skin
                    .and_then(|si| scene.skins.get(si))
                    .map(|sk| {
                        sk.joints
                            .iter()
                            .enumerate()
                            .map(|(ji, &j_node)| {
                                let jw = world_matrices.get(j_node)?;
                                let ibm = sk.inverse_bind_matrices.get(ji).copied().unwrap_or([
                                    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0,
                                    0.0, 0.0, 0.0, 1.0,
                                ]);
                                Some(mat4_mul(jw, &ibm))
                            })
                            .collect()
                    })
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            let is_skinned = joint_world_mats.iter().any(|m| m.is_some());
            let inst_count = node.instance_matrices.len() / 16;
            if is_skinned {
                for (vi, &p) in mesh.positions.iter().enumerate() {
                    let ji = mesh.joint_indices[vi];
                    let jw = mesh.joint_weights[vi];
                    let mut m = [0.0f32; 16];
                    let mut wsum = 0.0f32;
                    for k in 0..4 {
                        let w = jw[k];
                        if w > 1e-6 {
                            if let Some(Some(jm)) = joint_world_mats.get(ji[k] as usize) {
                                for c in 0..16 {
                                    m[c] += jm[c] * w;
                                }
                                wsum += w;
                            }
                        }
                    }
                    let wp = if wsum <= 1e-6 {
                        mat4_transform_point(base_world, p)
                    } else {
                        if (wsum - 1.0).abs() > 1e-5 {
                            let inv = 1.0 / wsum;
                            for c in &mut m {
                                *c *= inv;
                            }
                        }
                        mat4_transform_point(&m, p)
                    };
                    aabb.include_point(wp);
                }
            } else if inst_count > 0 {
                for inst in 0..inst_count {
                    let slice = &node.instance_matrices[inst * 16..(inst + 1) * 16];
                    let mut im = [0.0f32; 16];
                    im.copy_from_slice(slice);
                    let m = mat4_mul(base_world, &im);
                    for &p in &mesh.positions {
                        aabb.include_point(mat4_transform_point(&m, p));
                    }
                }
            } else {
                for &p in &mesh.positions {
                    aabb.include_point(mat4_transform_point(base_world, p));
                }
            }
            aabbs.push(if aabb.is_valid() { Some(aabb) } else { None });
        }
        aabbs
    } else {
        scene
            .meshes
            .iter()
            .enumerate()
            .map(|(i, mesh)| {
                if mesh.positions.is_empty() {
                    return None;
                }
                let mut aabb = WorldAABB::empty();
                let m = &world_matrices[i];
                for &p in &mesh.positions {
                    aabb.include_point(mat4_transform_point(m, p));
                }
                if aabb.is_valid() {
                    Some(aabb)
                } else {
                    None
                }
            })
            .collect()
    }
}

const AABB_EDGES: [(usize, usize); 12] = [
    (0, 1),
    (2, 3),
    (4, 5),
    (6, 7),
    (0, 2),
    (1, 3),
    (4, 6),
    (5, 7),
    (0, 4),
    (1, 5),
    (2, 6),
    (3, 7),
];

/// Projects a [`WorldAABB`] through `vp = proj * view`, clipping AABB edges against the
/// near plane `w = near` so large meshes (such as floors extending behind the camera)
/// are accurately classified. Returns `(in_frustum, screen_coverage_pct, offscreen_directions)`.
pub fn project_aabb_frustum(
    aabb: &WorldAABB,
    vp: &[f32; 16],
    near: f32,
) -> (bool, f32, Vec<&'static str>) {
    let corners = aabb.corners();
    let clip_corners: [[f32; 4]; 8] = corners.map(|c| mat4_transform_vec4(vp, c));

    let mut ndc_min_x = f32::INFINITY;
    let mut ndc_max_x = f32::NEG_INFINITY;
    let mut ndc_min_y = f32::INFINITY;
    let mut ndc_max_y = f32::NEG_INFINITY;
    let mut ndc_min_z = f32::INFINITY;
    let mut ndc_max_z = f32::NEG_INFINITY;
    let mut any_in_front = false;

    let mut add_clip_pt = |c: [f32; 4]| {
        if c[3] >= near {
            any_in_front = true;
            let inv_w = 1.0 / c[3];
            let nx = c[0] * inv_w;
            let ny = c[1] * inv_w;
            let nz = c[2] * inv_w;
            ndc_min_x = ndc_min_x.min(nx);
            ndc_max_x = ndc_max_x.max(nx);
            ndc_min_y = ndc_min_y.min(ny);
            ndc_max_y = ndc_max_y.max(ny);
            ndc_min_z = ndc_min_z.min(nz);
            ndc_max_z = ndc_max_z.max(nz);
        }
    };

    for &cc in &clip_corners {
        add_clip_pt(cc);
    }

    // Clip the 12 AABB edges against w = near so edges crossing the camera plane contribute
    for &(i0, i1) in &AABB_EDGES {
        let a = clip_corners[i0];
        let b = clip_corners[i1];
        if (a[3] < near && b[3] >= near) || (b[3] < near && a[3] >= near) {
            let denom = b[3] - a[3];
            if denom.abs() > 1e-6 {
                let t = ((near - a[3]) / denom).clamp(0.0, 1.0);
                let interp = [
                    a[0] + t * (b[0] - a[0]),
                    a[1] + t * (b[1] - a[1]),
                    a[2] + t * (b[2] - a[2]),
                    near,
                ];
                add_clip_pt(interp);
            }
        }
    }

    if !any_in_front {
        return (false, 0.0, vec!["behind"]);
    }

    let mut dirs = Vec::new();
    if ndc_max_x < -1.0 {
        dirs.push("left");
    }
    if ndc_min_x > 1.0 {
        dirs.push("right");
    }
    if ndc_max_y < -1.0 {
        dirs.push("below");
    }
    if ndc_min_y > 1.0 {
        dirs.push("above");
    }
    if ndc_min_z > 1.0 {
        dirs.push("beyond-far");
    }

    if !dirs.is_empty() {
        return (false, 0.0, dirs);
    }

    let clamped_w = (ndc_max_x.min(1.0) - ndc_min_x.max(-1.0)).max(0.0);
    let clamped_h = (ndc_max_y.min(1.0) - ndc_min_y.max(-1.0)).max(0.0);
    let coverage_pct = ((clamped_w * clamped_h) / 4.0) * 100.0;

    (true, round1(coverage_pct), dirs)
}

fn is_environment_or_container_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    const ENV_KEYWORDS: &[&str] = &[
        "sky",
        "room",
        "env",
        "dome",
        "bounds",
        "zone",
        "trigger",
        "corridor",
        "hall",
        "interior",
        "warehouse",
        "arena",
        "stage",
        "background",
        "shell",
    ];
    ENV_KEYWORDS.iter().any(|kw| lower.contains(kw))
}

fn is_background_or_floor_name(name: &str) -> bool {
    if is_environment_or_container_name(name) {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    const FLOOR_KEYWORDS: &[&str] = &["floor", "ground", "pedestal", "workbench", "grid"];
    FLOOR_KEYWORDS.iter().any(|kw| lower.contains(kw))
}

fn is_3d_text_node(node_name: &str, xr_traits_val: Option<&serde_json::Value>) -> bool {
    if xr_traits_val.and_then(|v| v.as_object()).is_some_and(|obj| obj.contains_key("text")) {
        return true;
    }
    let lower = node_name.to_ascii_lowercase();
    lower.contains("text") || lower.contains("label")
}

fn is_interactive_node(
    xr_keys: &[String],
    inter_events: &[String],
    has_interactivity_obj: bool,
) -> bool {
    if !inter_events.is_empty() || has_interactivity_obj {
        return true;
    }
    xr_keys.iter().any(|k| matches!(k.as_str(), "grab" | "handles" | "gaze" | "holdToAsk"))
}

fn has_accessible_name(raw_name: &str, xr_traits_val: Option<&serde_json::Value>) -> bool {
    if let Some(obj) = xr_traits_val.and_then(|v| v.as_object()) {
        for key in ["label", "name", "ariaLabel"] {
            if obj.get(key).and_then(|v| v.as_str()).is_some_and(|s| !s.trim().is_empty()) {
                return true;
            }
        }
        if obj
            .get("holdToAsk")
            .and_then(|h| h.as_object())
            .and_then(|h| h.get("prompt"))
            .and_then(|p| p.as_str())
            .is_some_and(|s| !s.trim().is_empty())
        {
            return true;
        }
    }
    let trimmed = raw_name.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "mesh" | "node" | "object" | "object3d" | "group" | "primitive" | "unnamed"
    ) {
        return false;
    }
    if lower
        .strip_prefix("mesh_")
        .or_else(|| lower.strip_prefix("node_"))
        .or_else(|| lower.strip_prefix("object_"))
        .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()))
    {
        return false;
    }
    true
}

fn linear_to_srgb_channel(c: f32) -> f32 {
    let x = c.clamp(0.0, 1.0);
    if x <= 0.0031308 {
        x * 12.92
    } else {
        1.055 * x.powf(1.0 / 2.4) - 0.055
    }
}

/// Computes the estimated shaded surface luminance and WCAG 2.1 contrast ratio against the
/// default dark studio viewport background (`#0d1629` -> `#04070e`, `L_bg = 0.010`).
/// Returns `None` when the material color is driven by a procedural `TSL` shader graph.
fn compute_mesh_luminance_and_contrast(scene: &SceneGraph, mesh_idx: usize) -> Option<(f32, f32)> {
    let mesh = scene.meshes.get(mesh_idx)?;
    let mat =
        mesh.material_index.and_then(|idx| scene.materials.get(idx)).cloned().unwrap_or_default();
    if mat.tsl.is_some() {
        return None;
    }
    let mat_lum = 0.2126 * mat.base_color[0].clamp(0.0, 1.0)
        + 0.7152 * mat.base_color[1].clamp(0.0, 1.0)
        + 0.0722 * mat.base_color[2].clamp(0.0, 1.0);
    let base_lum = if !mesh.colors.is_empty() {
        let v_sum: f32 = mesh
            .colors
            .iter()
            .map(|c| {
                0.2126 * c[0].clamp(0.0, 1.0)
                    + 0.7152 * c[1].clamp(0.0, 1.0)
                    + 0.0722 * c[2].clamp(0.0, 1.0)
            })
            .sum();
        (v_sum / (mesh.colors.len() as f32)) * mat_lum
    } else {
        mat_lum
    };
    let emissive_lum = (0.2126 * mat.emissive_factor[0].max(0.0)
        + 0.7152 * mat.emissive_factor[1].max(0.0)
        + 0.0722 * mat.emissive_factor[2].max(0.0))
    .min(1.0);

    let light_scale = if scene.lights.is_empty() { 0.70 } else { 1.05 };
    let metal_atten = 1.0 - 0.55 * mat.metallic.clamp(0.0, 1.0);
    let spec_floor = 0.010 * (1.0 - 0.50 * mat.roughness.clamp(0.0, 1.0));
    let lit_lum = base_lum * light_scale * metal_atten + spec_floor;
    let fg_lum = ((lit_lum / (1.0 + 0.25 * lit_lum)) + emissive_lum).clamp(0.0, 1.0);
    let bg_lum = 0.010f32;
    let contrast_ratio = (fg_lum.max(bg_lum) + 0.05) / (fg_lum.min(bg_lum) + 0.05);
    Some((fg_lum, contrast_ratio))
}

/// Pure function that selects the active 0-based LOD child index for a given distance,
/// or `-1` when culled beyond `cull_distance`.
///
/// Supports both:
/// - `distances[0] == 0.0` (`[0.0, 3.0, 8.0]` for 3 children: `<3 -> 0`, `[3,8) -> 1`, `>=8 -> 2`)
/// - `distances[0] > 0.0` (`[3.0, 8.0]` switch thresholds for 3 children: `<3 -> 0`, `[3,8) -> 1`,
///   `>=8 -> 2`)
pub fn select_lod_level_index(
    distance: f32,
    distances: &[f32],
    cull_distance: Option<f32>,
) -> isize {
    if distances.is_empty() {
        return -1;
    }
    if let Some(cull) = cull_distance {
        if cull > 0.0 && distance > cull {
            return -1;
        }
    }
    let starts_at_zero = distances[0] <= 1e-4;
    if starts_at_zero {
        let mut active: isize = 0;
        for (i, &d) in distances.iter().enumerate() {
            if distance >= d {
                active = i as isize;
            } else {
                break;
            }
        }
        active
    } else {
        let mut active: isize = 0;
        for (i, &d) in distances.iter().enumerate() {
            if distance >= d {
                active = (i + 1) as isize;
            } else {
                break;
            }
        }
        active
    }
}

/// Returns `Some((distances, cull_distance))` when `node` carries an `xr.lod` trait.
pub fn extract_node_lod_config(node: &crate::scene::SceneNode) -> Option<(Vec<f32>, Option<f32>)> {
    let xr = node.xr_normalized.as_ref().or(node.xr_traits.as_ref())?.as_object()?;
    let lod = xr.get("lod")?.as_object()?;
    let mut distances = Vec::new();
    if let Some(arr) = lod.get("distances").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(d) = item.as_f64() {
                let df = d as f32;
                if df.is_finite() && df >= 0.0 {
                    distances.push(df);
                }
            }
        }
    } else if let Some(levels) = lod.get("levels").and_then(|v| v.as_array()) {
        for item in levels {
            if let Some(d) =
                item.as_object().and_then(|o| o.get("distance")).and_then(|v| v.as_f64())
            {
                let df = d as f32;
                if df.is_finite() && df >= 0.0 {
                    distances.push(df);
                }
            }
        }
    }
    let cull_distance = lod
        .get("cullDistance")
        .or_else(|| lod.get("cull_distance"))
        .and_then(|v| v.as_f64())
        .map(|d| d as f32)
        .filter(|d| d.is_finite() && *d > 0.0);
    Some((distances, cull_distance))
}

/// Computes effective visibility for every node in `scene` from camera position `eye_pos`,
/// evaluating `xr.lod` distance thresholds on LOD parent containers and propagating parent
/// visibility down the hierarchy.
pub fn compute_effective_node_visibility(
    scene: &SceneGraph,
    world_matrices: &[[f32; 16]],
    eye_pos: [f32; 3],
) -> Vec<bool> {
    if scene.nodes.is_empty() {
        return vec![true; scene.meshes.len()];
    }
    let n_len = scene.nodes.len();
    let mut vis: Vec<bool> = scene.nodes.iter().map(|n| n.visible).collect();
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); n_len];
    for (i, node) in scene.nodes.iter().enumerate() {
        if let Some(p) = node.parent {
            if p < i {
                children[p].push(i);
            }
        }
    }

    for i in 0..n_len {
        if let Some((distances, cull_distance)) = extract_node_lod_config(&scene.nodes[i]) {
            if !distances.is_empty() {
                let m = &world_matrices[i];
                let dx = m[12] - eye_pos[0];
                let dy = m[13] - eye_pos[1];
                let dz = m[14] - eye_pos[2];
                let dist = (dx * dx + dy * dy + dz * dz).sqrt();
                let active_idx = select_lod_level_index(dist, &distances, cull_distance);
                if children[i].is_empty() {
                    if scene.nodes[i].mesh.is_some() {
                        vis[i] = active_idx >= 0;
                    }
                } else if active_idx < 0 {
                    for &child_idx in &children[i] {
                        vis[child_idx] = false;
                    }
                } else {
                    let clamped = (active_idx as usize).min(children[i].len() - 1);
                    for (k, &child_idx) in children[i].iter().enumerate() {
                        vis[child_idx] = k == clamped;
                    }
                }
            }
        }
    }

    for i in 0..n_len {
        if let Some(p) = scene.nodes[i].parent {
            if p < i && !vis[p] {
                vis[i] = false;
            }
        }
    }
    vis
}

/// Runs the Phase 2 spatial, frustum, grounding, and lighting linter (`TL301–TL308`) on `scene`
/// and produces the full [`ValidationReport`].
pub fn build_validation_report(
    input: &str,
    execution_time_ms: f64,
    scene_opt: Option<&SceneGraph>,
    base_diagnostics: Vec<Diagnostic>,
) -> ValidationReport {
    let mut diagnostics = base_diagnostics;

    let Some(scene) = scene_opt else {
        return ValidationReport {
            valid: false,
            input: input.to_string(),
            execution_time_ms,
            summary: None,
            nodes: Vec::new(),
            diagnostics,
        };
    };

    let cam = scene.camera.clone().unwrap_or(CameraConfig {
        fov: 45.0,
        position: [0.0, 2.0, 5.0],
        target: [0.0, 0.0, 0.0],
    });

    // TL301: Empty Scene
    if scene.meshes.is_empty() {
        diagnostics.push(Diagnostic {
            code: "TL301".to_string(),
            severity: "error".to_string(),
            message: "Scene contains 0 meshes.".to_string(),
            node: None,
            line: None,
            column: None,
            hint: Some("No meshes were added to scene. Call scene.add(mesh).".to_string()),
        });
    }

    let world_matrices = compute_node_world_matrices(scene);
    let node_aabbs = compute_node_world_aabbs(scene, &world_matrices);
    let effective_vis = compute_effective_node_visibility(scene, &world_matrices, cam.position);

    let mut scene_aabb = WorldAABB::empty();
    for (idx, aabb_opt) in node_aabbs.iter().enumerate() {
        if effective_vis.get(idx).copied().unwrap_or(true) {
            if let Some(aabb) = aabb_opt {
                scene_aabb.union(aabb);
            }
        }
    }
    // Fallback if all nodes were culled at cam.position
    if !scene_aabb.is_valid() {
        for aabb in node_aabbs.iter().flatten() {
            scene_aabb.union(aabb);
        }
    }

    let view = mat4_look_at(cam.position, cam.target, [0.0, 1.0, 0.0]);
    let proj = mat4_perspective(cam.fov, 1.0, 0.1, 1000.0);
    let vp = mat4_mul(&proj, &view);

    let mut visible_mesh_count = 0usize;
    let mut offscreen_meshes = Vec::new();
    let mut node_reports = Vec::new();

    let node_len = if !scene.nodes.is_empty() { scene.nodes.len() } else { scene.meshes.len() };

    for i in 0..node_len {
        let (node_name, mesh_idx, xr_traits_val, inter_events, parent_idx) =
            if !scene.nodes.is_empty() {
                let n = &scene.nodes[i];
                let fallback_name = if !n.name.is_empty() {
                    n.name.clone()
                } else if let Some(m_idx) = n.mesh {
                    scene
                        .meshes
                        .get(m_idx)
                        .map(|m| m.name.clone())
                        .unwrap_or_else(|| format!("Node_{}", i))
                } else {
                    format!("Node_{}", i)
                };
                (
                    fallback_name,
                    n.mesh,
                    n.xr_normalized.as_ref().or(n.xr_traits.as_ref()),
                    n.interactivity_events.clone(),
                    n.parent,
                )
            } else {
                let m = &scene.meshes[i];
                (
                    m.name.clone(),
                    Some(i),
                    m.xr_normalized.as_ref().or(m.xr_traits.as_ref()),
                    Vec::new(),
                    None,
                )
            };

        let xr_keys: Vec<String> = xr_traits_val
            .and_then(|v| v.as_object())
            .map(|obj| {
                let mut keys: Vec<String> = obj
                    .keys()
                    .filter(|k| *k != "grabbable" && *k != "scalable" && *k != "traits")
                    .cloned()
                    .collect();
                keys.sort();
                keys
            })
            .unwrap_or_default();

        let has_zone_trait = xr_keys.iter().any(|k| k == "zone" || k == "navigable");
        let is_explicit_floor_grounded = xr_traits_val
            .and_then(|v| v.as_object())
            .map(|obj| {
                let has_char = obj.contains_key("character");
                let has_walkable =
                    obj.get("navigable").and_then(|v| v.as_str()) == Some("walkable");
                let anchor_floor = match obj.get("anchor") {
                    Some(serde_json::Value::String(s)) => {
                        s.eq_ignore_ascii_case("floor") || s.eq_ignore_ascii_case("horizontal")
                    }
                    Some(serde_json::Value::Object(a)) => a
                        .get("target")
                        .and_then(|t| t.as_str())
                        .map(|s| {
                            s.eq_ignore_ascii_case("floor") || s.eq_ignore_ascii_case("horizontal")
                        })
                        .unwrap_or(false),
                    _ => false,
                };
                has_char || has_walkable || anchor_floor
            })
            .unwrap_or(false);

        if let Some(aabb) = node_aabbs.get(i).and_then(|a| *a) {
            let is_vis = effective_vis.get(i).copied().unwrap_or(true);
            let (in_frustum, coverage_pct, off_dirs) = project_aabb_frustum(&aabb, &vp, 0.1);
            if mesh_idx.is_some() && is_vis {
                if in_frustum {
                    visible_mesh_count += 1;
                } else {
                    offscreen_meshes.push(node_name.clone());
                    let dir_str = off_dirs.join(", ");
                    let c = aabb.center();
                    diagnostics.push(Diagnostic {
                        code: "TL303".to_string(),
                        severity: "warning".to_string(),
                        message: format!(
                            "Mesh '{}' (center [{:.2}, {:.2}, {:.2}]) is completely outside the camera frustum ({}).",
                            node_name, c[0], c[1], c[2], dir_str
                        ),
                        node: Some(node_name.clone()),
                        line: None,
                        column: None,
                        hint: Some(format!(
                            "Adjust '{}'.position or camera.position / camera.lookAt() to bring the mesh into view (currently {}).",
                            node_name, dir_str
                        )),
                    });
                }

                // TL302: Camera strictly inside opaque non-environment mesh AABB
                let is_opaque = mesh_idx
                    .and_then(|m_idx| scene.meshes.get(m_idx))
                    .and_then(|m| m.material_index)
                    .and_then(|mat_idx| scene.materials.get(mat_idx))
                    .map(|mat| mat.base_color[3] >= 0.95 && mat.transmission < 0.1)
                    .unwrap_or(true);

                if is_opaque
                    && !has_zone_trait
                    && !is_environment_or_container_name(&node_name)
                    && aabb.contains_strictly(cam.position)
                {
                    diagnostics.push(Diagnostic {
                        code: "TL302".to_string(),
                        severity: "warning".to_string(),
                        message: format!(
                            "Camera at [{:.2}, {:.2}, {:.2}] is inside mesh '{}' (AABB [{:.2}..{:.2}, {:.2}..{:.2}, {:.2}..{:.2}]).",
                            cam.position[0],
                            cam.position[1],
                            cam.position[2],
                            node_name,
                            aabb.min[0],
                            aabb.max[0],
                            aabb.min[1],
                            aabb.max[1],
                            aabb.min[2],
                            aabb.max[2]
                        ),
                        node: Some(node_name.clone()),
                        line: None,
                        column: None,
                        hint: Some(
                            "Move the mesh to -Z or move camera.position back so the camera is outside the mesh."
                                .to_string(),
                        ),
                    });
                }

                // Per-node TL307 check for explicitly floor-grounded traits (character, walkable,
                // anchor: floor)
                if is_explicit_floor_grounded && aabb.min[1].abs() > 0.03 {
                    let min_y = aabb.min[1];
                    let state = if min_y > 0.0 {
                        format!("floating {:.3}m above", min_y)
                    } else {
                        format!("buried {:.3}m below", -min_y)
                    };
                    diagnostics.push(Diagnostic {
                        code: "TL307".to_string(),
                        severity: "info".to_string(),
                        message: format!(
                            "Floor-grounded node '{}' has base at y = {:.3}m ({} the y = 0.0m floor plane).",
                            node_name, min_y, state
                        ),
                        node: Some(node_name.clone()),
                        line: None,
                        column: None,
                        hint: Some(format!(
                            "Set '{}'.position.y so its bottom rests on y = 0.0m.",
                            node_name
                        )),
                    });
                }

                // 3D/XR Accessibility Checks (TL601–TL605)
                let has_inter_obj =
                    scene.nodes.get(i).and_then(|n| n.interactivity.as_ref()).is_some();
                let is_interactive = is_interactive_node(&xr_keys, &inter_events, has_inter_obj);

                if in_frustum {
                    if let Some(m_idx) = mesh_idx {
                        let is_text = is_3d_text_node(&node_name, xr_traits_val);
                        if let Some((_fg_lum, contrast_ratio)) =
                            compute_mesh_luminance_and_contrast(scene, m_idx)
                        {
                            if is_text && contrast_ratio < 4.5 {
                                diagnostics.push(Diagnostic {
                                    code: "TL602".to_string(),
                                    severity: "warning".to_string(),
                                    message: format!(
                                        "3D text node '{}' has luminance contrast {:.2}:1 (< 4.5:1 WCAG AA text minimum) against the viewport background.",
                                        node_name, contrast_ratio
                                    ),
                                    node: Some(node_name.clone()),
                                    line: None,
                                    column: None,
                                    hint: Some(format!(
                                        "Use a high-luminance text color (e.g. 0xe2e8f0 or 0xffffff) or add a contrasting backing plate behind '{}'.",
                                        node_name
                                    )),
                                });
                            } else if !is_text
                                && is_opaque
                                && !has_zone_trait
                                && (scene.meshes.len() == 1
                                    || !is_background_or_floor_name(&node_name))
                                && contrast_ratio < 3.0
                            {
                                diagnostics.push(Diagnostic {
                                    code: "TL601".to_string(),
                                    severity: "warning".to_string(),
                                    message: format!(
                                        "Mesh '{}' has low luminance contrast ({:.2}:1 < 3.0:1 WCAG AA non-text minimum) against the dark viewport background.",
                                        node_name, contrast_ratio
                                    ),
                                    node: Some(node_name.clone()),
                                    line: None,
                                    column: None,
                                    hint: Some(
                                        "Use a brighter material color (e.g. >= 0x94a3b8 or 0x38bdf8), reduce metalness (<= 0.55), or add emissive/rim lighting so the mesh is clearly distinguishable."
                                            .to_string(),
                                    ),
                                });
                            }
                        }
                    }

                    // TL603: Interactive Target Size (< 0.4% viewport coverage / < 2.5 deg visual
                    // angle)
                    if is_interactive && coverage_pct < 0.4 {
                        diagnostics.push(Diagnostic {
                            code: "TL603".to_string(),
                            severity: "warning".to_string(),
                            message: format!(
                                "Interactive node '{}' covers only {:.1}% of the viewport (< 0.4% minimum XR/pointer target size).",
                                node_name, coverage_pct
                            ),
                            node: Some(node_name.clone()),
                            line: None,
                            column: None,
                            hint: Some(format!(
                                "Increase the scale of '{}', add a larger collider/hit proxy, or move it closer to the camera so users can reliably select or grab it.",
                                node_name
                            )),
                        });
                    }
                }

                // TL604: Missing Accessible Name / Semantic Label on Interactive Node
                if is_interactive && !has_accessible_name(&node_name, xr_traits_val) {
                    diagnostics.push(Diagnostic {
                        code: "TL604".to_string(),
                        severity: "info".to_string(),
                        message: format!(
                            "Interactive node '{}' has no descriptive accessible name or label for screen readers and voice selection.",
                            node_name
                        ),
                        node: Some(node_name.clone()),
                        line: None,
                        column: None,
                        hint: Some(
                            "Assign a descriptive mesh.name (e.g. mesh.name = 'MainControlValve') or userData.xr.label so assistive technologies and Talk-to-Select can address it."
                                .to_string(),
                        ),
                    });
                }

                // TL605: Vestibular & Motion Safety (WCAG 2.1 SC 2.3.3)
                if let Some(xr_obj) = xr_traits_val.and_then(|v| v.as_object()) {
                    if let Some(orbit_speed) = xr_obj
                        .get("orbit")
                        .and_then(|o| o.as_object())
                        .and_then(|o| o.get("speed"))
                        .and_then(|s| s.as_f64())
                    {
                        if orbit_speed.is_finite() && orbit_speed.abs() > 2.5 {
                            diagnostics.push(Diagnostic {
                                code: "TL605".to_string(),
                                severity: "info".to_string(),
                                message: format!(
                                    "Node '{}' has high continuous orbit speed ({:.2} rad/s > 2.5 rad/s vestibular comfort threshold).",
                                    node_name,
                                    orbit_speed.abs()
                                ),
                                node: Some(node_name.clone()),
                                line: None,
                                column: None,
                                hint: Some(
                                    "Reduce userData.xr.orbit.speed to <= 1.5 rad/s to prevent vestibular discomfort in XR."
                                        .to_string(),
                                ),
                            });
                        }
                    }
                    if let Some(stiffness) = xr_obj
                        .get("follow")
                        .and_then(|f| f.as_object())
                        .and_then(|f| f.get("stiffness"))
                        .and_then(|s| s.as_f64())
                    {
                        if stiffness.is_finite() && stiffness > 25.0 {
                            diagnostics.push(Diagnostic {
                                code: "TL605".to_string(),
                                severity: "info".to_string(),
                                message: format!(
                                    "Node '{}' has high head-follow stiffness ({:.1} > 25.0 vestibular comfort threshold).",
                                    node_name, stiffness
                                ),
                                node: Some(node_name.clone()),
                                line: None,
                                column: None,
                                hint: Some(
                                    "Reduce userData.xr.follow.stiffness (e.g. 4..12) and enable lazy follow so head-locked UI moves smoothly."
                                        .to_string(),
                                ),
                            });
                        }
                    }
                }
            }

            node_reports.push(NodeSpatialReport {
                index: i,
                name: node_name,
                mesh_index: mesh_idx,
                world_bounds: Some(aabb.rounded()),
                screen_coverage_pct: if is_vis { coverage_pct } else { 0.0 },
                in_frustum: is_vis && in_frustum,
                xr_traits: xr_keys,
                interactivity_events: inter_events,
            });
        } else {
            let _ = parent_idx;
            node_reports.push(NodeSpatialReport {
                index: i,
                name: node_name,
                mesh_index: mesh_idx,
                world_bounds: None,
                screen_coverage_pct: 0.0,
                in_frustum: false,
                xr_traits: xr_keys,
                interactivity_events: inter_events,
            });
        }
    }

    // TL304: Sub-Pixel / Giant Scale Mismatch
    if scene_aabb.is_valid() {
        let diag = scene_aabb.diagonal();
        if diag > 0.0 && diag < 0.01 {
            diagnostics.push(Diagnostic {
                code: "TL304".to_string(),
                severity: "warning".to_string(),
                message: format!(
                    "Total scene AABB diagonal is {:.4}m (< 0.01m / 1cm microscopic scale).",
                    diag
                ),
                node: None,
                line: None,
                column: None,
                hint: Some(format!(
                    "WebXR and Three-Live use 1 unit = 1 meter. Scene diagonal is {:.4}m; scale up to meter units.",
                    diag
                )),
            });
        } else if diag > 200.0 {
            diagnostics.push(Diagnostic {
                code: "TL304".to_string(),
                severity: "warning".to_string(),
                message: format!(
                    "Total scene AABB diagonal is {:.1}m (> 200m, likely authored in millimeters instead of meters).",
                    diag
                ),
                node: None,
                line: None,
                column: None,
                hint: Some(format!(
                    "WebXR and Three-Live use 1 unit = 1 meter. Scene diagonal is {:.1}m; scale down by 0.001 if authored in millimeters.",
                    diag
                )),
            });
        }
    }

    // TL305: Unlit Metallic / Dark PBR Scene
    if scene.lights.is_empty() && !scene.meshes.is_empty() {
        let mut dark_or_metallic_mesh: Option<String> = None;
        for m in &scene.meshes {
            let mat_indices = m.material_indices();
            let check_mats: Vec<crate::scene::Material3D> = if mat_indices.is_empty() {
                vec![crate::scene::Material3D::default()]
            } else {
                mat_indices
                    .into_iter()
                    .map(|idx| scene.materials.get(idx).cloned().unwrap_or_default())
                    .collect()
            };
            if check_mats.iter().any(|mat| {
                let lum = 0.2126 * mat.base_color[0]
                    + 0.7152 * mat.base_color[1]
                    + 0.0722 * mat.base_color[2];
                mat.metallic > 0.5 || lum < 0.18
            }) {
                dark_or_metallic_mesh = Some(m.name.clone());
                break;
            }
        }
        if let Some(m_name) = dark_or_metallic_mesh {
            diagnostics.push(Diagnostic {
                code: "TL305".to_string(),
                severity: "warning".to_string(),
                message: format!(
                    "Scene contains metallic or dark PBR material (on mesh '{}') with 0 lights in scene.",
                    m_name
                ),
                node: Some(m_name),
                line: None,
                column: None,
                hint: Some(
                    "Add a THREE.DirectionalLight and THREE.AmbientLight so PBR materials are visible."
                        .to_string(),
                ),
            });
        }
    }

    // TL306: Unintended Sibling Mesh Interpenetration or Coplanar Z-Fighting
    for i in 0..node_len {
        if !effective_vis.get(i).copied().unwrap_or(true) {
            continue;
        }
        let Some(aabb_a) = node_aabbs.get(i).and_then(|a| *a) else {
            continue;
        };
        let Some(mesh_a_idx) = node_reports[i].mesh_index else {
            continue;
        };
        if node_reports[i].xr_traits.iter().any(|k| k == "zone") {
            continue;
        }
        let parent_a = scene.nodes.get(i).and_then(|n| n.parent);
        if parent_a.and_then(|p| scene.nodes.get(p)).and_then(extract_node_lod_config).is_some() {
            continue;
        }
        let mat_a = scene.meshes.get(mesh_a_idx).and_then(|m| m.material_index);
        let is_opaque_a = mat_a
            .and_then(|m_idx| scene.materials.get(m_idx))
            .map(|mat| mat.base_color[3] >= 0.95 && mat.transmission < 0.1)
            .unwrap_or(true);
        if !is_opaque_a {
            continue;
        }
        let vol_a = aabb_a.volume();
        let sa = aabb_a.size();
        let ca = aabb_a.center();

        for j in (i + 1)..node_len {
            if !effective_vis.get(j).copied().unwrap_or(true) {
                continue;
            }
            let Some(aabb_b) = node_aabbs.get(j).and_then(|a| *a) else {
                continue;
            };
            let Some(mesh_b_idx) = node_reports[j].mesh_index else {
                continue;
            };
            if node_reports[j].xr_traits.iter().any(|k| k == "zone") {
                continue;
            }
            let parent_b = scene.nodes.get(j).and_then(|n| n.parent);
            if parent_a != parent_b {
                continue;
            }
            let mat_b = scene.meshes.get(mesh_b_idx).and_then(|m| m.material_index);
            let is_opaque_b = mat_b
                .and_then(|m_idx| scene.materials.get(m_idx))
                .map(|mat| mat.base_color[3] >= 0.95 && mat.transmission < 0.1)
                .unwrap_or(true);
            if !is_opaque_b {
                continue;
            }

            let ix = (aabb_a.max[0].min(aabb_b.max[0]) - aabb_a.min[0].max(aabb_b.min[0])).max(0.0);
            let iy = (aabb_a.max[1].min(aabb_b.max[1]) - aabb_a.min[1].max(aabb_b.min[1])).max(0.0);
            let iz = (aabb_a.max[2].min(aabb_b.max[2]) - aabb_a.min[2].max(aabb_b.min[2])).max(0.0);
            let sb = aabb_b.size();

            // TL606: Color-Vision Deficiency (Deuteranopia/Protanopia) Sibling Indistinguishability
            let inter_a = is_interactive_node(
                &node_reports[i].xr_traits,
                &node_reports[i].interactivity_events,
                scene.nodes.get(i).and_then(|n| n.interactivity.as_ref()).is_some(),
            );
            let inter_b = is_interactive_node(
                &node_reports[j].xr_traits,
                &node_reports[j].interactivity_events,
                scene.nodes.get(j).and_then(|n| n.interactivity.as_ref()).is_some(),
            );
            if inter_a && inter_b && mat_a != mat_b {
                let same_dims = (0..3).all(|k| {
                    let mx = sa[k].max(sb[k]);
                    mx > 1e-4 && (sa[k].min(sb[k]) / mx) >= 0.85
                });
                if same_dims {
                    let ma =
                        mat_a.and_then(|idx| scene.materials.get(idx)).cloned().unwrap_or_default();
                    let mb =
                        mat_b.and_then(|idx| scene.materials.get(idx)).cloned().unwrap_or_default();
                    if ma.base_color_texture.is_none()
                        && mb.base_color_texture.is_none()
                        && ma.tsl.is_none()
                        && mb.tsl.is_none()
                    {
                        let srgb_a = [
                            linear_to_srgb_channel(ma.base_color[0]),
                            linear_to_srgb_channel(ma.base_color[1]),
                            linear_to_srgb_channel(ma.base_color[2]),
                        ];
                        let srgb_b = [
                            linear_to_srgb_channel(mb.base_color[0]),
                            linear_to_srgb_channel(mb.base_color[1]),
                            linear_to_srgb_channel(mb.base_color[2]),
                        ];
                        let rgb_dist = ((srgb_a[0] - srgb_b[0]).powi(2)
                            + (srgb_a[1] - srgb_b[1]).powi(2)
                            + (srgb_a[2] - srgb_b[2]).powi(2))
                        .sqrt();
                        // Red-green opponent channel vs blue-yellow channel & WCAG 1.4.1 (< 3:1)
                        // luminance check
                        let rg_a = srgb_a[0] - srgb_a[1];
                        let rg_b = srgb_b[0] - srgb_b[1];
                        let opposite_rg = rg_a * rg_b < 0.0 && (rg_a - rg_b).abs() >= 0.45;
                        let low_blue_diff = srgb_a[2] < 0.40
                            && srgb_b[2] < 0.40
                            && (srgb_a[2] - srgb_b[2]).abs() < 0.22;
                        let lum_a = 0.2126 * ma.base_color[0]
                            + 0.7152 * ma.base_color[1]
                            + 0.0722 * ma.base_color[2];
                        let lum_b = 0.2126 * mb.base_color[0]
                            + 0.7152 * mb.base_color[1]
                            + 0.0722 * mb.base_color[2];
                        let lum_cr = (lum_a.max(lum_b) + 0.05) / (lum_a.min(lum_b) + 0.05);
                        if rgb_dist >= 0.35 && opposite_rg && low_blue_diff && lum_cr < 2.0 {
                            diagnostics.push(Diagnostic {
                                code: "TL606".to_string(),
                                severity: "info".to_string(),
                                message: format!(
                                    "Interactive sibling meshes '{}' and '{}' have identical dimensions and rely on red-green hue alone (indistinguishable under deuteranopia/protanopia).",
                                    node_reports[i].name, node_reports[j].name
                                ),
                                node: Some(node_reports[i].name.clone()),
                                line: None,
                                column: None,
                                hint: Some(
                                    "Differentiate interactive controls by shape, scale, 3D text/icon label, or luminance contrast (>= 3:1) in addition to color."
                                        .to_string(),
                                ),
                            });
                        }
                    }
                }
            }

            if ix <= 0.0 || iy <= 0.0 || iz <= 0.0 {
                continue;
            }

            let inter_vol = ix * iy * iz;
            let vol_b = aabb_b.volume();
            let min_vol = vol_a.min(vol_b);
            let max_vol = vol_a.max(vol_b);
            let cb = aabb_b.center();
            let same_proportion = (0..3).all(|k| {
                let mx = sa[k].max(sb[k]);
                mx > 1e-5 && (sa[k].min(sb[k]) / mx) >= 0.70
            });
            let center_dist =
                ((ca[0] - cb[0]).powi(2) + (ca[1] - cb[1]).powi(2) + (ca[2] - cb[2]).powi(2))
                    .sqrt();
            let min_diag = aabb_a.diagonal().min(aabb_b.diagonal());
            if min_vol > 1e-6
                && max_vol > 1e-6
                && (min_vol / max_vol) >= 0.50
                && same_proportion
                && center_dist <= min_diag * 0.15
                && (inter_vol / min_vol) > 0.80
            {
                let pct = ((inter_vol / min_vol) * 100.0).min(100.0);
                diagnostics.push(Diagnostic {
                    code: "TL306".to_string(),
                    severity: "info".to_string(),
                    message: format!(
                        "Sibling meshes '{}' and '{}' have {:.0}% volumetric AABB overlap.",
                        node_reports[i].name, node_reports[j].name, pct
                    ),
                    node: Some(node_reports[i].name.clone()),
                    line: None,
                    column: None,
                    hint: Some(
                        "Separate overlapping sibling meshes or use THREE.CSG boolean operations if intentional."
                            .to_string(),
                    ),
                });
                continue;
            }

            if mat_a != mat_b && same_proportion && center_dist <= min_diag * 0.15 {
                let max_yz = (sa[1] * sa[2]).max(sb[1] * sb[2]).max(1e-6);
                let max_xz = (sa[0] * sa[2]).max(sb[0] * sb[2]).max(1e-6);
                let max_xy = (sa[0] * sa[1]).max(sb[0] * sb[1]).max(1e-6);

                let coplanar_x = (aabb_a.min[0] - aabb_b.min[0]).abs() < 1e-4
                    && (aabb_a.max[0] - aabb_b.max[0]).abs() < 1e-4
                    && sa[0].max(sb[0]) <= 0.02
                    && (iy * iz) / max_yz > 0.80;
                let coplanar_y = (aabb_a.min[1] - aabb_b.min[1]).abs() < 1e-4
                    && (aabb_a.max[1] - aabb_b.max[1]).abs() < 1e-4
                    && sa[1].max(sb[1]) <= 0.02
                    && (ix * iz) / max_xz > 0.80;
                let coplanar_z = (aabb_a.min[2] - aabb_b.min[2]).abs() < 1e-4
                    && (aabb_a.max[2] - aabb_b.max[2]).abs() < 1e-4
                    && sa[2].max(sb[2]) <= 0.02
                    && (ix * iy) / max_xy > 0.80;
                if (coplanar_x && iy > 0.01 && iz > 0.01)
                    || (coplanar_y && ix > 0.01 && iz > 0.01)
                    || (coplanar_z && ix > 0.01 && iy > 0.01)
                {
                    diagnostics.push(Diagnostic {
                        code: "TL306".to_string(),
                        severity: "info".to_string(),
                        message: format!(
                            "Sibling meshes '{}' and '{}' share coplanar faces within 0.1mm with different materials (potential z-fighting).",
                            node_reports[i].name, node_reports[j].name
                        ),
                        node: Some(node_reports[i].name.clone()),
                        line: None,
                        column: None,
                        hint: Some(
                            "Offset decals, trim, or sub-panels by >= 0.002m (2mm) to avoid z-fighting."
                                .to_string(),
                        ),
                    });
                }
            }
        }
    }

    // TL308: Coplanar same-facing face overlap across the whole hierarchy (z-fighting)
    lint_coplanar_face_overlap(scene, &world_matrices, &effective_vis, &mut diagnostics);

    // TL309: Floating grounded props above walkable/terrain surfaces
    lint_floating_grounded_props(
        scene,
        &world_matrices,
        &node_aabbs,
        &effective_vis,
        &mut diagnostics,
    );

    // TL310: Walkable-surface step-continuity / impassable step-height gaps
    lint_walkable_step_continuity(
        scene,
        &world_matrices,
        &node_aabbs,
        &effective_vis,
        &mut diagnostics,
    );

    // TL311: Geographic `extras.xr.solar` contradicting an authored directional sun light (> 45°)
    lint_solar_direction_mismatch(scene, &mut diagnostics);

    // TL307: Ground Plane Alignment (y = 0.0)
    if scene_aabb.is_valid() {
        let min_y = scene_aabb.min[1];
        if min_y.abs() > 0.02 {
            let state = if min_y > 0.0 {
                format!("floating {:.3}m above", min_y)
            } else {
                format!("buried {:.3}m below", -min_y)
            };
            diagnostics.push(Diagnostic {
                code: "TL307".to_string(),
                severity: "info".to_string(),
                message: format!(
                    "Scene lowest point is at y = {:.3}m ({} the y = 0.0m floor plane).",
                    min_y, state
                ),
                node: None,
                line: None,
                column: None,
                hint: Some(
                    "Align grounded props, characters, and walkable floors so their base rests at y = 0.0m."
                        .to_string(),
                ),
            });
        }
    }

    let world_bounds_summary = if scene_aabb.is_valid() {
        let r = scene_aabb.rounded();
        let c = scene_aabb.center().map(round3);
        let s = scene_aabb.size().map(round3);
        Some(SummaryWorldBounds { min: r.min, max: r.max, center: c, size: s })
    } else {
        None
    };

    let vertex_count: usize = scene.meshes.iter().map(|m| m.positions.len()).sum();
    let index_count: usize = scene.meshes.iter().map(|m| m.indices.len()).sum();
    let has_errors = diagnostics.iter().any(|d| d.severity == "error");

    ValidationReport {
        valid: !has_errors,
        input: input.to_string(),
        execution_time_ms,
        summary: Some(ValidationSummary {
            mesh_count: scene.meshes.len(),
            node_count: node_len,
            vertex_count,
            index_count,
            material_count: scene.materials.len(),
            light_count: scene.lights.len(),
            has_interactivity: scene.interactivity.is_some(),
            world_bounds: world_bounds_summary,
            camera: CameraSummary {
                fov: round1(cam.fov),
                position: cam.position.map(round3),
                target: cam.target.map(round3),
                visible_mesh_count,
                occluded_or_offscreen_meshes: offscreen_meshes,
            },
        }),
        nodes: node_reports,
        diagnostics,
    }
}

/// Plane tolerance for `TL308` (two faces closer than this flicker on most depth buffers).
const TL308_PLANE_EPS: f32 = 0.005;
/// Minimum overlapping area (m²) for `TL308`.
const TL308_MIN_AREA: f32 = 0.05;
const TL308_MAX_TRIS: usize = 2_000_000;
const TL308_MAX_INSTANCES_PER_NODE: usize = 512;
const TL308_MAX_DIAGNOSTICS: usize = 25;

struct PlanarFace {
    node: usize,
    instance: usize,
    material: Option<usize>,
    axis: usize,
    positive: bool,
    plane: f32,
    rect: [f32; 4],
    fill: f32,
    tris: Vec<[[f32; 2]; 3]>,
}

/// Exact 2D area of the intersection of two 2D triangles via Sutherland-Hodgman clipping.
fn tri_tri_overlap_area_2d(t1: [[f32; 2]; 3], t2: [[f32; 2]; 3]) -> f32 {
    let cross = |o: [f32; 2], a: [f32; 2], b: [f32; 2]| -> f32 {
        (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    };
    let orient_ccw = |mut t: [[f32; 2]; 3]| -> Option<[[f32; 2]; 3]> {
        let a2 = cross(t[0], t[1], t[2]);
        if a2.abs() < 1e-10 {
            return None;
        }
        if a2 < 0.0 {
            t.swap(1, 2);
        }
        Some(t)
    };
    let (Some(a), Some(b)) = (orient_ccw(t1), orient_ccw(t2)) else {
        return 0.0;
    };
    let mut poly = [[0.0f32; 2]; 8];
    let mut poly_len = 3usize;
    poly[0] = a[0];
    poly[1] = a[1];
    poly[2] = a[2];
    let mut out = [[0.0f32; 2]; 8];
    for edge in 0..3 {
        let e0 = b[edge];
        let e1 = b[(edge + 1) % 3];
        let mut out_len = 0usize;
        for i in 0..poly_len {
            let cur = poly[i];
            let prev = poly[(i + poly_len - 1) % poly_len];
            let d_cur = cross(e0, e1, cur);
            let d_prev = cross(e0, e1, prev);
            let cur_in = d_cur >= -1e-7;
            let prev_in = d_prev >= -1e-7;
            if cur_in != prev_in {
                let denom = d_prev - d_cur;
                if denom.abs() > 1e-12 && out_len < 8 {
                    let t = (d_prev / denom).clamp(0.0, 1.0);
                    out[out_len] =
                        [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t];
                    out_len += 1;
                }
            }
            if cur_in && out_len < 8 {
                out[out_len] = cur;
                out_len += 1;
            }
        }
        poly_len = out_len;
        if poly_len < 3 {
            return 0.0;
        }
        poly[..poly_len].copy_from_slice(&out[..poly_len]);
    }
    let mut area2 = 0.0f32;
    for i in 0..poly_len {
        let p = poly[i];
        let q = poly[(i + 1) % poly_len];
        area2 += p[0] * q[1] - q[0] * p[1];
    }
    area2.abs() * 0.5
}

fn tri_bbox_2d(t: [[f32; 2]; 3]) -> [f32; 4] {
    [
        t[0][0].min(t[1][0]).min(t[2][0]),
        t[0][1].min(t[1][1]).min(t[2][1]),
        t[0][0].max(t[1][0]).max(t[2][0]),
        t[0][1].max(t[1][1]).max(t[2][1]),
    ]
}

fn exact_planar_overlap(
    a: &PlanarFace,
    o: &PlanarFace,
    inter: [f32; 4],
    broadphase_est: f32,
) -> f32 {
    let overlaps_rect =
        |bb: [f32; 4], r: [f32; 4]| bb[2] > r[0] && bb[0] < r[2] && bb[3] > r[1] && bb[1] < r[3];
    let a_in: Vec<([[f32; 2]; 3], [f32; 4])> = a
        .tris
        .iter()
        .filter_map(|&t| {
            let bb = tri_bbox_2d(t);
            overlaps_rect(bb, inter).then_some((t, bb))
        })
        .collect();
    if a_in.is_empty() {
        return 0.0;
    }
    let o_in: Vec<([[f32; 2]; 3], [f32; 4])> = o
        .tris
        .iter()
        .filter_map(|&t| {
            let bb = tri_bbox_2d(t);
            overlaps_rect(bb, inter).then_some((t, bb))
        })
        .collect();
    if o_in.is_empty() {
        return 0.0;
    }
    if a_in.len().saturating_mul(o_in.len()) > 200_000 {
        return broadphase_est;
    }
    let mut total = 0.0f32;
    for &(ta, bba) in &a_in {
        for &(to, bbo) in &o_in {
            if overlaps_rect(bba, bbo) {
                total += tri_tri_overlap_area_2d(ta, to);
            }
        }
    }
    total
}

/// `TL308`: finds axis-aligned faces of *different* opaque meshes (any parents, including
/// `EXT_mesh_gpu_instancing` instances) that face the same way, lie within 5 mm of the same
/// plane, and overlap by more than 0.05 m² — the classic authoring cause of z-fighting
/// flicker (stacked slabs, duplicated soffits, walls extruded into neighbours).
fn lint_coplanar_face_overlap(
    scene: &SceneGraph,
    world_matrices: &[[f32; 16]],
    effective_vis: &[bool],
    diagnostics: &mut Vec<Diagnostic>,
) {
    use std::collections::{BTreeMap, HashMap};

    let is_opaque = |mat: Option<usize>| {
        mat.and_then(|m| scene.materials.get(m))
            .map(|m| m.base_color[3] >= 0.95 && m.transmission < 0.1 && !m.alpha_blend)
            .unwrap_or(true)
    };

    let mut faces: Vec<PlanarFace> = Vec::new();
    let mut budget = TL308_MAX_TRIS;
    for (ni, node) in scene.nodes.iter().enumerate() {
        if !effective_vis.get(ni).copied().unwrap_or(true) {
            continue;
        }
        let Some(mesh) = node.mesh.and_then(|m| scene.meshes.get(m)) else {
            continue;
        };
        if mesh.positions.is_empty() || !is_opaque(mesh.material_index) {
            continue;
        }
        let Some(world) = world_matrices.get(ni) else {
            continue;
        };
        let tri_count =
            if mesh.indices.is_empty() { mesh.positions.len() / 3 } else { mesh.indices.len() / 3 };
        let inst_mats: Vec<[f32; 16]> = if node.instance_matrices.len() >= 16 {
            node.instance_matrices
                .chunks_exact(16)
                .take(TL308_MAX_INSTANCES_PER_NODE)
                .map(|c| {
                    let mut m = [0.0f32; 16];
                    m.copy_from_slice(c);
                    mat4_mul(world, &m)
                })
                .collect()
        } else {
            vec![*world]
        };
        for (inst, m) in inst_mats.iter().enumerate() {
            if budget < tri_count {
                return;
            }
            budget -= tri_count;
            // (axis, positive, plane_mm) -> (rect, area_sum, plane_sum, n, tris)
            // BTreeMap keeps face order deterministic across runs so `reported` picks the
            // same representative face when a mesh pair overlaps on more than one plane.
            let mut groups: BTreeMap<
                (usize, bool, i64),
                ([f32; 4], f32, f32, u32, Vec<[[f32; 2]; 3]>),
            > = BTreeMap::new();
            for t in 0..tri_count {
                let idx = |k: usize| -> Option<[f32; 3]> {
                    let vi = if mesh.indices.is_empty() {
                        t * 3 + k
                    } else {
                        *mesh.indices.get(t * 3 + k)? as usize
                    };
                    mesh.positions.get(vi).map(|p| mat4_transform_point(m, *p))
                };
                let (Some(a), Some(b), Some(c)) = (idx(0), idx(1), idx(2)) else {
                    continue;
                };
                let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                let n = [
                    e1[1] * e2[2] - e1[2] * e2[1],
                    e1[2] * e2[0] - e1[0] * e2[2],
                    e1[0] * e2[1] - e1[1] * e2[0],
                ];
                let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
                if !(len > 1e-8) {
                    continue;
                }
                let area = len * 0.5;
                let Some(axis) = (0..3).find(|&k| n[k].abs() / len > 0.999) else {
                    continue;
                };
                let (u, v) = match axis {
                    0 => (1, 2),
                    1 => (0, 2),
                    _ => (0, 1),
                };
                let plane = (a[axis] + b[axis] + c[axis]) / 3.0;
                let key = (axis, n[axis] > 0.0, (plane * 1000.0).round() as i64);
                let entry = groups.entry(key).or_insert((
                    [f32::MAX, f32::MAX, f32::MIN, f32::MIN],
                    0.0,
                    0.0,
                    0,
                    Vec::new(),
                ));
                for p in [a, b, c] {
                    entry.0[0] = entry.0[0].min(p[u]);
                    entry.0[1] = entry.0[1].min(p[v]);
                    entry.0[2] = entry.0[2].max(p[u]);
                    entry.0[3] = entry.0[3].max(p[v]);
                }
                entry.1 += area;
                entry.2 += plane;
                entry.3 += 1;
                entry.4.push([[a[u], a[v]], [b[u], b[v]], [c[u], c[v]]]);
            }
            for ((axis, positive, _), (rect, area_sum, plane_sum, n, tris)) in groups {
                let rect_area = (rect[2] - rect[0]).max(0.0) * (rect[3] - rect[1]).max(0.0);
                if area_sum < TL308_MIN_AREA || rect_area <= 1e-9 {
                    continue;
                }
                faces.push(PlanarFace {
                    node: ni,
                    instance: inst,
                    material: mesh.material_index,
                    axis,
                    positive,
                    plane: plane_sum / n.max(1) as f32,
                    rect,
                    fill: (area_sum / rect_area).min(1.0),
                    tris,
                });
            }
        }
    }

    let mut buckets: HashMap<(usize, bool, i64), Vec<usize>> = HashMap::new();
    for (fi, f) in faces.iter().enumerate() {
        let b = (f.plane / TL308_PLANE_EPS).floor() as i64;
        buckets.entry((f.axis, f.positive, b)).or_default().push(fi);
    }
    let mut reported: std::collections::HashSet<(usize, usize)> = Default::default();
    let mut total = 0usize;
    for (ai, a) in faces.iter().enumerate() {
        let b0 = (a.plane / TL308_PLANE_EPS).floor() as i64;
        for b in (b0 - 1)..=(b0 + 1) {
            let Some(list) = buckets.get(&(a.axis, a.positive, b)) else {
                continue;
            };
            for &bi in list {
                if bi <= ai {
                    continue;
                }
                let o = &faces[bi];
                if o.node == a.node && o.instance == a.instance {
                    continue;
                }
                let gap = (a.plane - o.plane).abs();
                if gap >= TL308_PLANE_EPS {
                    continue;
                }
                let u0 = a.rect[0].max(o.rect[0]);
                let v0 = a.rect[1].max(o.rect[1]);
                let u1 = a.rect[2].min(o.rect[2]);
                let v1 = a.rect[3].min(o.rect[3]);
                let ou = (u1 - u0).max(0.0);
                let ov = (v1 - v0).max(0.0);
                let broadphase = ou * ov * a.fill.min(o.fill);
                if broadphase < TL308_MIN_AREA {
                    continue;
                }
                // Narrow-phase 2D triangle overlap eliminates false positives on hollow/annular
                // meshes (e.g., radial horizon terrain skirts, courtyard rings, picture frames).
                let overlap = exact_planar_overlap(a, o, [u0, v0, u1, v1], broadphase);
                if overlap < TL308_MIN_AREA {
                    continue;
                }
                let pair = (a.node.min(o.node), a.node.max(o.node));
                if !reported.insert(pair) {
                    continue;
                }
                total += 1;
                if total > TL308_MAX_DIAGNOSTICS {
                    continue;
                }
                let name = |i: usize| {
                    scene
                        .nodes
                        .get(i)
                        .map(|n| n.name.as_str())
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("node_{}", i))
                };
                let axis_name = ["X", "Y", "Z"][a.axis];
                let sign = if a.positive { "+" } else { "-" };
                let what = if pair.0 == pair.1 { "instances of" } else { "meshes" };
                let label = if pair.0 == pair.1 {
                    format!("'{}'", name(pair.0))
                } else {
                    format!("'{}' and '{}'", name(pair.0), name(pair.1))
                };
                diagnostics.push(Diagnostic {
                    code: "TL308".to_string(),
                    severity: if a.material != o.material { "warning" } else { "info" }.to_string(),
                    message: format!(
                        "Opaque {} {} have coplanar {}{} faces at {} = {:.3}m ({:.1}mm apart, {:.2} m\u{b2} overlap): z-fighting flicker.",
                        what, label, axis_name, sign, axis_name.to_lowercase(), a.plane, gap * 1000.0, overlap
                    ),
                    node: Some(name(a.node)),
                    line: None,
                    column: None,
                    hint: Some(
                        "Trim one face back so they meet edge-to-edge, remove the duplicate, or offset one surface by >= 5mm."
                            .to_string(),
                    ),
                });
            }
        }
    }
    if total > TL308_MAX_DIAGNOSTICS {
        diagnostics.push(Diagnostic {
            code: "TL308".to_string(),
            severity: "info".to_string(),
            message: format!(
                "{} more coplanar face overlaps not listed (showing first {}).",
                total - TL308_MAX_DIAGNOSTICS,
                TL308_MAX_DIAGNOSTICS
            ),
            node: None,
            line: None,
            column: None,
            hint: None,
        });
    }
}

const TL309_CONTACT_EPS: f32 = 0.035;
const TL309_MIN_GAP: f32 = 0.04;
const TL309_MAX_GAP: f32 = 2.0;
const TL309_MAX_TRIS: usize = 500_000;
const TL309_MAX_NODES: usize = 2048;
const TL309_MAX_DIAGNOSTICS: usize = 20;

const TL310_MAX_STEP_HEIGHT: f32 = 0.245;
const TL310_MAX_STEP_DIAG_GAP: f32 = 1.50;
const TL310_CONNECT_HORIZ: f32 = 0.40;
const TL310_SEAM_HORIZ: f32 = 0.35;
const TL310_MIN_PATCH_AREA: f32 = 0.04;
const TL310_MAX_TRIS: usize = 500_000;
const TL310_MAX_PATCHES: usize = 2048;
const TL310_MAX_DIAGNOSTICS: usize = 20;

#[inline]
fn mat4_det3x3(m: &[f32; 16]) -> f32 {
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2])
        + m[8] * (m[1] * m[6] - m[5] * m[2])
}

struct UpwardTri {
    a: [f32; 3],
    b: [f32; 3],
    c: [f32; 3],
    min_x: f32,
    max_x: f32,
    min_z: f32,
    max_z: f32,
    min_y: f32,
    node: usize,
}

fn node_display_name(scene: &SceneGraph, i: usize) -> String {
    if let Some(n) = scene.nodes.get(i) {
        if !n.name.is_empty() {
            return n.name.clone();
        }
        if let Some(mi) = n.mesh {
            if let Some(m) = scene.meshes.get(mi) {
                if !m.name.is_empty() {
                    return m.name.clone();
                }
            }
        }
    } else if let Some(m) = scene.meshes.get(i) {
        if !m.name.is_empty() {
            return m.name.clone();
        }
    }
    format!("Node_{}", i)
}

fn node_has_walkable_trait_or_ancestor(scene: &SceneGraph, mut idx: usize) -> bool {
    if scene.nodes.is_empty() {
        return scene
            .meshes
            .get(idx)
            .and_then(|m| m.xr_normalized.as_ref().or(m.xr_traits.as_ref()))
            .and_then(|v| v.as_object())
            .and_then(|o| o.get("navigable"))
            .and_then(|v| v.as_str())
            .map(|s| s.eq_ignore_ascii_case("walkable"))
            .unwrap_or(false);
    }
    let mut visited = [usize::MAX; 32];
    let mut hops = 0usize;
    while hops < visited.len() {
        if visited[..hops].contains(&idx) {
            break;
        }
        visited[hops] = idx;
        let Some(node) = scene.nodes.get(idx) else {
            break;
        };
        if node
            .xr_normalized
            .as_ref()
            .or(node.xr_traits.as_ref())
            .and_then(|v| v.as_object())
            .and_then(|o| o.get("navigable"))
            .and_then(|v| v.as_str())
            .map(|s| s.eq_ignore_ascii_case("walkable"))
            .unwrap_or(false)
        {
            return true;
        }
        match node.parent {
            Some(p) if p < scene.nodes.len() => {
                idx = p;
                hops += 1;
            }
            _ => break,
        }
    }
    false
}

/// Splits an identifier like `PatioChair_01`, `LivingRoomSofa`, or `front-porch-slab` into
/// lowercase alphanumeric word tokens along separators and camelCase/PascalCase boundaries.
fn split_identifier_words(name: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = name.chars().collect();
    for i in 0..chars.len() {
        let ch = chars[i];
        if !ch.is_ascii_alphanumeric() {
            if !cur.is_empty() {
                words.push(std::mem::take(&mut cur));
            }
            continue;
        }
        let prev = if i > 0 { Some(chars[i - 1]) } else { None };
        let next = chars.get(i + 1).copied();
        let split_before = if cur.is_empty() {
            false
        } else if let Some(p) = prev {
            (p.is_ascii_lowercase() && ch.is_ascii_uppercase())
                || (p.is_ascii_alphabetic() && ch.is_ascii_digit())
                || (p.is_ascii_digit() && ch.is_ascii_alphabetic())
                || (p.is_ascii_uppercase()
                    && ch.is_ascii_uppercase()
                    && next.map(|n| n.is_ascii_lowercase()).unwrap_or(false))
        } else {
            false
        };
        if split_before && !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
        cur.push(ch.to_ascii_lowercase());
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    words
}

fn words_contain_any(words: &[String], candidates: &[&str]) -> bool {
    words.iter().any(|w| candidates.iter().any(|c| w == c))
}

fn head_noun_word(words: &[String]) -> Option<&str> {
    const TRAILING_MODIFIERS: &[&str] = &[
        "north", "south", "east", "west", "left", "right", "front", "back", "rear", "side",
        "upper", "lower", "top", "bottom", "main", "mid", "middle", "center", "inner", "outer",
        "mesh", "node", "group", "part", "piece", "section", "segment", "surface", "zone", "base",
        "a", "b", "c", "d", "l", "r", "n", "s", "e", "w",
    ];
    for w in words.iter().rev() {
        if w.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        if TRAILING_MODIFIERS.contains(&w.as_str()) {
            continue;
        }
        return Some(w.as_str());
    }
    words.last().map(|s| s.as_str())
}

fn is_walkable_surface_name(name: &str) -> bool {
    const NON_WALKABLE_NOUNS: &[&str] = &[
        "chair",
        "chairs",
        "sofa",
        "couch",
        "table",
        "desk",
        "bench",
        "stool",
        "stools",
        "lamp",
        "light",
        "lights",
        "railing",
        "rail",
        "rails",
        "baluster",
        "balusters",
        "post",
        "posts",
        "fence",
        "gate",
        "wall",
        "walls",
        "door",
        "window",
        "swing",
        "umbrella",
        "planter",
        "pot",
        "grill",
        "cushion",
        "pillow",
        "rug",
        "mat",
        "mower",
        "bike",
        "car",
        "heater",
        "box",
        "crate",
        "prop",
        "cube",
        "sphere",
        "cylinder",
        "sign",
        "tree",
        "shrub",
        "bush",
        "plant",
        "hedge",
        "furniture",
        "cabinet",
        "shelf",
        "bed",
        "ottoman",
        "lounger",
        "umbrella",
        "canopy",
        "pergola",
        "roof",
        "ceiling",
        "stringer",
        "handrail",
        "newel",
        "riser",
        "skirt",
    ];
    const WALKABLE_NOUNS: &[&str] = &[
        "floor",
        "floors",
        "ground",
        "terrain",
        "slab",
        "slabs",
        "deck",
        "decking",
        "patio",
        "porch",
        "terrace",
        "lawn",
        "yard",
        "sidewalk",
        "walkway",
        "driveway",
        "road",
        "pavement",
        "paver",
        "pavers",
        "landing",
        "stair",
        "stairs",
        "staircase",
        "step",
        "steps",
        "tread",
        "treads",
        "ramp",
        "platform",
        "stage",
        "bridge",
        "threshold",
        "plaza",
        "courtyard",
        "path",
        "pathway",
        "balcony",
        "veranda",
        "stoop",
        "walk",
    ];
    let words = split_identifier_words(name);
    if words.is_empty() || words_contain_any(&words, NON_WALKABLE_NOUNS) {
        return false;
    }
    head_noun_word(&words).map(|h| WALKABLE_NOUNS.contains(&h)).unwrap_or(false)
}

fn is_stair_or_ramp_name(name: &str) -> bool {
    const NON_WALKABLE_NOUNS: &[&str] = &[
        "railing",
        "rail",
        "rails",
        "baluster",
        "balusters",
        "post",
        "posts",
        "handrail",
        "newel",
        "stringer",
        "wall",
        "lamp",
        "light",
        "chair",
        "table",
        "sign",
    ];
    let words = split_identifier_words(name);
    if words.is_empty() || words_contain_any(&words, NON_WALKABLE_NOUNS) {
        return false;
    }
    words_contain_any(
        &words,
        &["stair", "stairs", "staircase", "step", "steps", "tread", "treads", "landing", "ramp"],
    )
}

fn is_exempt_from_tl309(scene: &SceneGraph, ni: usize, name: &str) -> bool {
    let xr = if !scene.nodes.is_empty() {
        scene.nodes.get(ni).and_then(|n| n.xr_normalized.as_ref().or(n.xr_traits.as_ref()))
    } else {
        scene.meshes.get(ni).and_then(|m| m.xr_normalized.as_ref().or(m.xr_traits.as_ref()))
    };
    if let Some(obj) = xr.and_then(|v| v.as_object()) {
        if obj.contains_key("orbit")
            || obj.contains_key("follow")
            || obj.contains_key("billboard")
            || obj.contains_key("particles")
            || obj.contains_key("zone")
        {
            return true;
        }
        let anchor_str = match obj.get("anchor") {
            Some(serde_json::Value::String(s)) => Some(s.as_str()),
            Some(serde_json::Value::Object(a)) => a.get("target").and_then(|t| t.as_str()),
            _ => None,
        };
        if let Some(a) = anchor_str {
            if a.eq_ignore_ascii_case("wall")
                || a.eq_ignore_ascii_case("ceiling")
                || a.eq_ignore_ascii_case("vertical")
            {
                return true;
            }
        }
    }
    let words = split_identifier_words(name);
    if words.is_empty() {
        return false;
    }
    // Check head noun + explicit aerial/wall/ceiling/environment words on word boundaries only,
    // so compound furniture names like `LivingRoomSofa` or `DesignerChair` are never exempted.
    const ALWAYS_EXEMPT_WORDS: &[&str] = &[
        "sky",
        "skybox",
        "skydome",
        "backdrop",
        "environment",
        "cloud",
        "clouds",
        "sun",
        "moon",
        "star",
        "stars",
        "sconce",
        "pendant",
        "chandelier",
        "ceiling",
        "roof",
        "soffit",
        "fascia",
        "gutter",
        "canopy",
        "awning",
        "beam",
        "rafter",
        "joist",
        "truss",
        "lintel",
        "header",
        "window",
        "curtain",
        "curtains",
        "blind",
        "blinds",
        "painting",
        "artwork",
        "plaque",
        "foliage",
        "leaf",
        "leaves",
        "crown",
        "branch",
        "branches",
        "twig",
        "bulb",
        "vent",
        "duct",
        "pipe",
        "wire",
        "cable",
        "shutter",
        "cornice",
    ];
    const HEAD_EXEMPT_WORDS: &[&str] = &[
        "mirror",
        "sign",
        "signage",
        "light",
        "lights",
        "fixture",
        "hood",
        "room",
        "shell",
        "enclosure",
        "interior",
        "exterior",
        "scene",
        "stage",
    ];
    if words_contain_any(&words, ALWAYS_EXEMPT_WORDS) {
        return true;
    }
    head_noun_word(&words).map(|h| HEAD_EXEMPT_WORDS.contains(&h)).unwrap_or(false)
}

#[inline]
fn tri_height_at_xz(tri: &UpwardTri, x: f32, z: f32) -> Option<f32> {
    if x < tri.min_x - 1e-4 || x > tri.max_x + 1e-4 || z < tri.min_z - 1e-4 || z > tri.max_z + 1e-4
    {
        return None;
    }
    let ax = tri.a[0];
    let az = tri.a[2];
    let bx = tri.b[0];
    let bz = tri.b[2];
    let cx = tri.c[0];
    let cz = tri.c[2];
    let v0x = bx - ax;
    let v0z = bz - az;
    let v1x = cx - ax;
    let v1z = cz - az;
    let det = v0x * v1z - v1x * v0z;
    if det.abs() < 1e-8 {
        return None;
    }
    let inv_det = 1.0 / det;
    let px = x - ax;
    let pz = z - az;
    let u = (px * v1z - v1x * pz) * inv_det;
    let v = (v0x * pz - px * v0z) * inv_det;
    let w = 1.0 - u - v;
    if u >= -1e-4 && v >= -1e-4 && w >= -1e-4 {
        Some(w * tri.a[1] + u * tri.b[1] + v * tri.c[1])
    } else {
        None
    }
}

fn highest_support_below(
    tris: &[UpwardTri],
    aabb: &WorldAABB,
    exclude_nodes: &[usize],
) -> Option<(f32, usize)> {
    let cx = 0.5 * (aabb.min[0] + aabb.max[0]);
    let cz = 0.5 * (aabb.min[2] + aabb.max[2]);
    let dx = (aabb.max[0] - aabb.min[0]) * 0.47;
    let dz = (aabb.max[2] - aabb.min[2]) * 0.47;
    let samples = [
        (cx, cz),
        (cx - dx, cz - dz),
        (cx + dx, cz - dz),
        (cx - dx, cz + dz),
        (cx + dx, cz + dz),
        (cx - dx, cz),
        (cx + dx, cz),
        (cx, cz - dz),
        (cx, cz + dz),
    ];
    let max_allowed_y = aabb.min[1] + 0.025;
    let mut best: Option<(f32, usize)> = None;
    for tri in tris {
        if tri.min_y > max_allowed_y
            || tri.max_x < aabb.min[0] - 1e-4
            || tri.min_x > aabb.max[0] + 1e-4
            || tri.max_z < aabb.min[2] - 1e-4
            || tri.min_z > aabb.max[2] + 1e-4
        {
            continue;
        }
        if exclude_nodes.contains(&tri.node) {
            continue;
        }
        for &(sx, sz) in &samples {
            if let Some(y) = tri_height_at_xz(tri, sx, sz) {
                if y <= max_allowed_y && best.map(|(by, _)| y > by).unwrap_or(true) {
                    best = Some((y, tri.node));
                }
            }
        }
    }
    best
}

fn aabbs_touch(a: &WorldAABB, b: &WorldAABB, eps: f32) -> bool {
    a.min[0] - eps <= b.max[0]
        && a.max[0] + eps >= b.min[0]
        && a.min[1] - eps <= b.max[1]
        && a.max[1] + eps >= b.min[1]
        && a.min[2] - eps <= b.max[2]
        && a.max[2] + eps >= b.min[2]
}

fn node_has_zone_trait(scene: &SceneGraph, ni: usize) -> bool {
    let xr = if !scene.nodes.is_empty() {
        scene.nodes.get(ni).and_then(|n| n.xr_normalized.as_ref().or(n.xr_traits.as_ref()))
    } else {
        scene.meshes.get(ni).and_then(|m| m.xr_normalized.as_ref().or(m.xr_traits.as_ref()))
    };
    xr.and_then(|v| v.as_object()).map(|o| o.contains_key("zone")).unwrap_or(false)
}

/// `TL309`: Detects floating grounded props (single meshes or multi-part furniture/prop
/// connected components) hovering above a walkable/terrain/floor surface beneath their XZ
/// footprint without physical contact with any supporting surface or grounded assembly.
fn lint_floating_grounded_props(
    scene: &SceneGraph,
    world_matrices: &[[f32; 16]],
    node_aabbs: &[Option<WorldAABB>],
    effective_vis: &[bool],
    diagnostics: &mut Vec<Diagnostic>,
) {
    let node_len = if !scene.nodes.is_empty() { scene.nodes.len() } else { scene.meshes.len() };
    if node_len < 2 || node_len > TL309_MAX_NODES {
        return;
    }

    let is_opaque_mesh = |mi: usize| -> bool {
        scene
            .meshes
            .get(mi)
            .and_then(|m| m.material_index)
            .and_then(|mat_idx| scene.materials.get(mat_idx))
            .map(|mat| mat.base_color[3] >= 0.95 && mat.transmission < 0.1 && !mat.alpha_blend)
            .unwrap_or(true)
    };

    // 1. Collect upward-facing triangles from walkable/terrain/floor surfaces.
    let mut is_support_node = vec![false; node_len];
    let mut support_tris: Vec<UpwardTri> = Vec::new();
    let mut tri_budget = TL309_MAX_TRIS;

    let mut has_named_or_explicit_support = false;
    for i in 0..node_len {
        if !effective_vis.get(i).copied().unwrap_or(true) {
            continue;
        }
        let mesh_idx = if !scene.nodes.is_empty() { scene.nodes[i].mesh } else { Some(i) };
        let Some(mi) = mesh_idx else {
            continue;
        };
        if !is_opaque_mesh(mi) {
            continue;
        }
        let name = node_display_name(scene, i);
        if node_has_walkable_trait_or_ancestor(scene, i) || is_walkable_surface_name(&name) {
            has_named_or_explicit_support = true;
            break;
        }
    }

    for i in 0..node_len {
        if !effective_vis.get(i).copied().unwrap_or(true) {
            continue;
        }
        let Some(aabb) = node_aabbs.get(i).and_then(|a| *a) else {
            continue;
        };
        let mesh_idx = if !scene.nodes.is_empty() { scene.nodes[i].mesh } else { Some(i) };
        let Some(mi) = mesh_idx else {
            continue;
        };
        let Some(mesh) = scene.meshes.get(mi) else {
            continue;
        };
        if mesh.positions.is_empty() || !is_opaque_mesh(mi) {
            continue;
        }
        let name = node_display_name(scene, i);
        let sz = aabb.size();
        // Only fall back to a broad ground slab heuristic when no named/walkable surface exists
        // and the slab is a large flat plane anchored near y = 0.
        let fallback_ground_slab = !has_named_or_explicit_support
            && sz[1] <= 0.35
            && sz[0] * sz[2] >= 16.0
            && aabb.min[1] >= -0.5
            && aabb.max[1] <= 0.25;
        let is_support = node_has_walkable_trait_or_ancestor(scene, i)
            || is_walkable_surface_name(&name)
            || fallback_ground_slab;
        if !is_support {
            continue;
        }
        is_support_node[i] = true;

        let Some(world) = world_matrices.get(i) else {
            continue;
        };
        let winding_sign = if mat4_det3x3(world) < 0.0 { -1.0 } else { 1.0 };
        let tri_count =
            if mesh.indices.is_empty() { mesh.positions.len() / 3 } else { mesh.indices.len() / 3 };
        if tri_count > tri_budget {
            continue;
        }
        tri_budget -= tri_count;
        for t in 0..tri_count {
            let vert = |k: usize| -> Option<[f32; 3]> {
                let vi = if mesh.indices.is_empty() {
                    t * 3 + k
                } else {
                    *mesh.indices.get(t * 3 + k)? as usize
                };
                mesh.positions.get(vi).map(|p| mat4_transform_point(world, *p))
            };
            let (Some(a), Some(b), Some(c)) = (vert(0), vert(1), vert(2)) else {
                continue;
            };
            let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let nx = (e1[1] * e2[2] - e1[2] * e2[1]) * winding_sign;
            let ny = (e1[2] * e2[0] - e1[0] * e2[2]) * winding_sign;
            let nz = (e1[0] * e2[1] - e1[1] * e2[0]) * winding_sign;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            if len <= 1e-7 || ny / len <= 0.65 {
                continue;
            }
            support_tris.push(UpwardTri {
                a,
                b,
                c,
                min_x: a[0].min(b[0]).min(c[0]),
                max_x: a[0].max(b[0]).max(c[0]),
                min_z: a[2].min(b[2]).min(c[2]),
                max_z: a[2].max(b[2]).max(c[2]),
                min_y: a[1].min(b[1]).min(c[1]),
                node: i,
            });
        }
    }

    if support_tris.is_empty() {
        return;
    }

    // 2. Collect visible non-zone mesh nodes (including glass/transparent furniture surfaces so
    //    items resting on a glass table remain grounded) for 3D AABB contact-graph grounding.
    struct ActiveNode {
        ni: usize,
        aabb: WorldAABB,
        name: String,
        is_support: bool,
        is_opaque: bool,
        exempt: bool,
    }
    let mut active: Vec<ActiveNode> = Vec::new();
    for i in 0..node_len {
        if !effective_vis.get(i).copied().unwrap_or(true) || node_has_zone_trait(scene, i) {
            continue;
        }
        let Some(aabb) = node_aabbs.get(i).and_then(|a| *a) else {
            continue;
        };
        let mesh_idx = if !scene.nodes.is_empty() { scene.nodes[i].mesh } else { Some(i) };
        let Some(mi) = mesh_idx else {
            continue;
        };
        let is_opaque = is_opaque_mesh(mi);
        let name = node_display_name(scene, i);
        let exempt = is_exempt_from_tl309(scene, i, &name);
        active.push(ActiveNode {
            ni: i,
            aabb,
            name,
            is_support: is_support_node[i],
            is_opaque,
            exempt,
        });
    }

    let n = active.len();
    if n < 2 {
        return;
    }

    // Build adjacency via X-axis sweep-and-prune.
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| {
        active[a].aabb.min[0]
            .partial_cmp(&active[b].aabb.min[0])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    for ai in 0..n {
        let u = order[ai];
        let u_max_x = active[u].aabb.max[0] + TL309_CONTACT_EPS;
        for &v in &order[ai + 1..] {
            if active[v].aabb.min[0] > u_max_x {
                break;
            }
            if aabbs_touch(&active[u].aabb, &active[v].aabb, TL309_CONTACT_EPS) {
                adj[u].push(v);
                adj[v].push(u);
            }
        }
    }

    // 3. Seed grounded nodes and flood-fill through physical contact graph.
    let mut grounded = vec![false; n];
    let mut queue = std::collections::VecDeque::new();
    for (idx, node) in active.iter().enumerate() {
        let on_support = node.is_support
            || highest_support_below(&support_tris, &node.aabb, &[node.ni])
                .map(|(sy, _)| (node.aabb.min[1] - sy).abs() <= TL309_CONTACT_EPS)
                .unwrap_or(false);
        if on_support {
            grounded[idx] = true;
            queue.push_back(idx);
        }
    }
    while let Some(u) = queue.pop_front() {
        for &v in &adj[u] {
            if !grounded[v] {
                grounded[v] = true;
                queue.push_back(v);
            }
        }
    }

    // 4. Inspect each remaining ungrounded connected component.
    let mut visited = vec![false; n];
    let mut emitted = 0usize;
    for start in 0..n {
        if grounded[start] || visited[start] {
            continue;
        }
        let mut comp_indices = Vec::new();
        let mut stack = vec![start];
        visited[start] = true;
        while let Some(u) = stack.pop() {
            comp_indices.push(u);
            for &v in &adj[u] {
                if !grounded[v] && !visited[v] {
                    visited[v] = true;
                    stack.push(v);
                }
            }
        }

        let mut comp_aabb = WorldAABB::empty();
        let mut exclude_nis = Vec::with_capacity(comp_indices.len());
        let mut rep_idx: Option<usize> = None;
        for &idx in &comp_indices {
            comp_aabb.union(&active[idx].aabb);
            exclude_nis.push(active[idx].ni);
            if active[idx].is_opaque
                && rep_idx.map(|r| active[idx].aabb.min[1] < active[r].aabb.min[1]).unwrap_or(true)
            {
                rep_idx = Some(idx);
            }
        }
        let Some(rep_idx) = rep_idx else {
            continue;
        };
        // Only exempt the component if the bottom-most representative mesh (or all opaque parts)
        // is exempt, so a `TableLamp` sitting on a floating `DiningTable` does not mask the table.
        if active[rep_idx].exempt
            || comp_indices
                .iter()
                .filter(|&&idx| active[idx].is_opaque)
                .all(|&idx| active[idx].exempt)
        {
            continue;
        }
        if !comp_aabb.is_valid() || comp_aabb.diagonal() < 0.03 {
            continue;
        }

        if let Some((support_y, support_ni)) =
            highest_support_below(&support_tris, &comp_aabb, &exclude_nis)
        {
            let gap = comp_aabb.min[1] - support_y;
            if gap > TL309_MIN_GAP && gap < TL309_MAX_GAP {
                emitted += 1;
                if emitted > TL309_MAX_DIAGNOSTICS {
                    break;
                }
                let prop_name = &active[rep_idx].name;
                let surf_name = node_display_name(scene, support_ni);
                diagnostics.push(Diagnostic {
                    code: "TL309".to_string(),
                    severity: "warning".to_string(),
                    message: format!(
                        "Grounded prop '{}' floats {:.3}m above supporting surface '{}' (base y = {:.3}m, surface y = {:.3}m).",
                        prop_name, gap, surf_name, comp_aabb.min[1], support_y
                    ),
                    node: Some(prop_name.clone()),
                    line: None,
                    column: None,
                    hint: Some(format!(
                        "Lower '{}' by {:.3}m so its base rests cleanly on '{}'.",
                        prop_name, gap, surf_name
                    )),
                });
            }
        }
    }
}

struct WalkablePatch {
    node: usize,
    y: f32,
    min_x: f32,
    max_x: f32,
    min_z: f32,
    max_z: f32,
}

#[inline]
fn rect_horiz_dist(a: &WalkablePatch, b: &WalkablePatch) -> f32 {
    let gx = (a.min_x.max(b.min_x) - a.max_x.min(b.max_x)).max(0.0);
    let gz = (a.min_z.max(b.min_z) - a.max_z.min(b.max_z)).max(0.0);
    (gx * gx + gz * gz).sqrt()
}

#[inline]
fn rect_overlap_area(a: &WalkablePatch, b: &WalkablePatch) -> f32 {
    let ox = (a.max_x.min(b.max_x) - a.min_x.max(b.min_x)).max(0.0);
    let oz = (a.max_z.min(b.max_z) - a.min_z.max(b.min_z)).max(0.0);
    ox * oz
}

/// Inserts a point-set's XZ bounds and area into an elevation band map.
#[allow(clippy::too_many_arguments)]
fn add_band_bounds(
    bands: &mut std::collections::BTreeMap<i64, (f32, f32, f32, f32, f32, f32)>,
    y_val: f32,
    min_x: f32,
    max_x: f32,
    min_z: f32,
    max_z: f32,
    area: f32,
) {
    let y_band = (y_val / 0.02).round() as i64;
    let entry = bands.entry(y_band).or_insert((
        f32::INFINITY,
        f32::NEG_INFINITY,
        f32::INFINITY,
        f32::NEG_INFINITY,
        0.0,
        0.0,
    ));
    entry.0 = entry.0.min(min_x);
    entry.1 = entry.1.max(max_x);
    entry.2 = entry.2.min(min_z);
    entry.3 = entry.3.max(max_z);
    entry.4 += area;
    entry.5 += y_val * area;
}

/// Computes the XZ bounding box of the intersection of triangle `(a, b, c)` with the slab
/// `y in [y_lo, y_hi]` so sloped ramps produce contiguous climbable elevation slices.
fn tri_slice_xz_bounds(
    a: [f32; 3],
    b: [f32; 3],
    c: [f32; 3],
    y_lo: f32,
    y_hi: f32,
) -> Option<(f32, f32, f32, f32)> {
    let verts = [a, b, c];
    let mut min_x = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    let mut count = 0usize;
    let mut push_xz = |x: f32, z: f32| {
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_z = min_z.min(z);
        max_z = max_z.max(z);
        count += 1;
    };
    for p in verts {
        if p[1] >= y_lo - 1e-4 && p[1] <= y_hi + 1e-4 {
            push_xz(p[0], p[2]);
        }
    }
    let edges = [(a, b), (b, c), (c, a)];
    for &(p0, p1) in &edges {
        let dy = p1[1] - p0[1];
        if dy.abs() < 1e-6 {
            continue;
        }
        for &yc in &[y_lo, y_hi] {
            let t = (yc - p0[1]) / dy;
            if (-1e-4..=1.0 + 1e-4).contains(&t) {
                let tc = t.clamp(0.0, 1.0);
                push_xz(p0[0] + tc * (p1[0] - p0[0]), p0[2] + tc * (p1[2] - p0[2]));
            }
        }
    }
    if count >= 2 {
        Some((min_x, max_x, min_z, max_z))
    } else {
        None
    }
}

fn seam_is_guarded(a: &WalkablePatch, b: &WalkablePatch, barriers: &[WorldAABB]) -> bool {
    let hi_y = a.y.max(b.y);
    let ox_lo = a.min_x.max(b.min_x);
    let ox_hi = a.max_x.min(b.max_x);
    let oz_lo = a.min_z.max(b.min_z);
    let oz_hi = a.max_z.min(b.max_z);
    let overlap_x = (ox_hi - ox_lo).max(0.0);
    let overlap_z = (oz_hi - oz_lo).max(0.0);

    // Determine seam corridor box and primary edge axis to measure barrier coverage.
    let (seam_min_x, seam_max_x, seam_min_z, seam_max_z, axis_along, edge_lo, edge_hi) =
        if overlap_x >= overlap_z && overlap_x > 0.05 {
            // Seam runs along X; patches meet along Z.
            let z_edge = if a.max_z <= b.min_z + 0.05 {
                0.5 * (a.max_z + b.min_z)
            } else if b.max_z <= a.min_z + 0.05 {
                0.5 * (b.max_z + a.min_z)
            } else {
                0.5 * (oz_lo + oz_hi)
            };
            (ox_lo, ox_hi, z_edge - 0.18, z_edge + 0.18, 0usize, ox_lo, ox_hi)
        } else if overlap_z > 0.05 {
            // Seam runs along Z; patches meet along X.
            let x_edge = if a.max_x <= b.min_x + 0.05 {
                0.5 * (a.max_x + b.min_x)
            } else if b.max_x <= a.min_x + 0.05 {
                0.5 * (b.max_x + a.min_x)
            } else {
                0.5 * (ox_lo + ox_hi)
            };
            (x_edge - 0.18, x_edge + 0.18, oz_lo, oz_hi, 2usize, oz_lo, oz_hi)
        } else {
            // Corner-adjacent patches: any valid barrier touching the corner corridor suffices.
            let cx = 0.5 * (ox_lo + ox_hi);
            let cz = 0.5 * (oz_lo + oz_hi);
            return barriers.iter().any(|bar| {
                bar.max[1] >= hi_y + 0.50
                    && bar.min[1] <= hi_y + 1.35
                    && bar.max[0] >= cx - 0.25
                    && bar.min[0] <= cx + 0.25
                    && bar.max[2] >= cz - 0.25
                    && bar.min[2] <= cz + 0.25
            });
        };

    let edge_len = (edge_hi - edge_lo).max(1e-4);
    let mut intervals: Vec<(f32, f32)> = Vec::new();
    for bar in barriers {
        let valid_wall_or_rail =
            (bar.size()[1] >= 0.55 && bar.min[1] <= hi_y + 0.25 && bar.max[1] >= hi_y + 0.50)
                || (bar.size()[1] >= 0.03
                    && bar.min[1] >= hi_y + 0.45
                    && bar.min[1] <= hi_y + 1.35
                    && bar.max[1] >= hi_y + 0.55);
        if !valid_wall_or_rail {
            continue;
        }
        if bar.max[0] < seam_min_x
            || bar.min[0] > seam_max_x
            || bar.max[2] < seam_min_z
            || bar.min[2] > seam_max_z
        {
            continue;
        }
        let lo = bar.min[axis_along].max(edge_lo);
        let hi = bar.max[axis_along].min(edge_hi);
        if hi > lo {
            intervals.push((lo, hi));
        }
    }
    if intervals.is_empty() {
        return false;
    }
    intervals.sort_by(|x, y| x.0.partial_cmp(&y.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut covered = 0.0f32;
    let mut cur_lo = intervals[0].0;
    let mut cur_hi = intervals[0].1;
    for (lo, hi) in intervals.into_iter().skip(1) {
        if lo <= cur_hi {
            cur_hi = cur_hi.max(hi);
        } else {
            covered += cur_hi - cur_lo;
            cur_lo = lo;
            cur_hi = hi;
        }
    }
    covered += cur_hi - cur_lo;
    covered / edge_len >= 0.40
}

/// `TL310`: Detects impassable vertical step-height gaps (`> 0.245m` and `< 1.50m`) between
/// horizontally adjacent walkable surfaces that are not bridged by climbable stair treads or a
/// ramp (and not separated by an intentional guard wall/railing).
fn lint_walkable_step_continuity(
    scene: &SceneGraph,
    world_matrices: &[[f32; 16]],
    node_aabbs: &[Option<WorldAABB>],
    effective_vis: &[bool],
    diagnostics: &mut Vec<Diagnostic>,
) {
    use std::collections::BTreeMap;

    let node_len = if !scene.nodes.is_empty() { scene.nodes.len() } else { scene.meshes.len() };
    if node_len == 0 {
        return;
    }

    let mut has_explicit_walkable = false;
    for i in 0..node_len {
        if effective_vis.get(i).copied().unwrap_or(true)
            && node_has_walkable_trait_or_ancestor(scene, i)
        {
            has_explicit_walkable = true;
            break;
        }
    }

    let mut is_walkable_node = vec![false; node_len];
    let mut patches: Vec<WalkablePatch> = Vec::new();
    let mut tri_budget = TL310_MAX_TRIS;

    for i in 0..node_len {
        if patches.len() >= TL310_MAX_PATCHES {
            break;
        }
        if !effective_vis.get(i).copied().unwrap_or(true) {
            continue;
        }
        let mesh_idx = if !scene.nodes.is_empty() { scene.nodes[i].mesh } else { Some(i) };
        let Some(mi) = mesh_idx else {
            continue;
        };
        let Some(mesh) = scene.meshes.get(mi) else {
            continue;
        };
        if mesh.positions.is_empty() {
            continue;
        }
        let name = node_display_name(scene, i);
        let explicit = node_has_walkable_trait_or_ancestor(scene, i);
        let stair_or_ramp = is_stair_or_ramp_name(&name);
        let walkable = if has_explicit_walkable {
            explicit || stair_or_ramp
        } else {
            is_walkable_surface_name(&name)
        };
        if !walkable {
            continue;
        }
        is_walkable_node[i] = true;

        let Some(world) = world_matrices.get(i) else {
            continue;
        };
        let winding_sign = if mat4_det3x3(world) < 0.0 { -1.0 } else { 1.0 };
        let tri_count =
            if mesh.indices.is_empty() { mesh.positions.len() / 3 } else { mesh.indices.len() / 3 };
        if tri_count > tri_budget {
            continue;
        }
        tri_budget -= tri_count;

        // Bucket upward-facing triangles by 2 cm elevation bands (slicing sloped ramp triangles
        // into <= 0.14m elevation steps so continuous ADA ramps bridge cleanly).
        let mut bands: BTreeMap<i64, (f32, f32, f32, f32, f32, f32)> = BTreeMap::new();
        for t in 0..tri_count {
            let vert = |k: usize| -> Option<[f32; 3]> {
                let vi = if mesh.indices.is_empty() {
                    t * 3 + k
                } else {
                    *mesh.indices.get(t * 3 + k)? as usize
                };
                mesh.positions.get(vi).map(|p| mat4_transform_point(world, *p))
            };
            let (Some(a), Some(b), Some(c)) = (vert(0), vert(1), vert(2)) else {
                continue;
            };
            let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let nx = (e1[1] * e2[2] - e1[2] * e2[1]) * winding_sign;
            let ny = (e1[2] * e2[0] - e1[0] * e2[2]) * winding_sign;
            let nz = (e1[0] * e2[1] - e1[1] * e2[0]) * winding_sign;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            if len <= 1e-7 || ny / len <= 0.70 {
                continue;
            }
            let area = len * 0.5;
            let y_min = a[1].min(b[1]).min(c[1]);
            let y_max = a[1].max(b[1]).max(c[1]);
            let y_span = y_max - y_min;
            if y_span > 0.04 {
                let steps = ((y_span / 0.14).ceil() as usize).clamp(2, 32);
                let step_h = y_span / (steps as f32);
                let slice_area = (area / (steps as f32)).max(TL310_MIN_PATCH_AREA);
                for s in 0..steps {
                    let y_lo = y_min + (s as f32) * step_h;
                    let y_hi = y_min + ((s + 1) as f32) * step_h;
                    if let Some((sx0, sx1, sz0, sz1)) = tri_slice_xz_bounds(a, b, c, y_lo, y_hi) {
                        add_band_bounds(
                            &mut bands,
                            0.5 * (y_lo + y_hi),
                            sx0,
                            sx1,
                            sz0,
                            sz1,
                            slice_area,
                        );
                    }
                }
            } else {
                let avg_y = (a[1] + b[1] + c[1]) * (1.0 / 3.0);
                add_band_bounds(
                    &mut bands,
                    avg_y,
                    a[0].min(b[0]).min(c[0]),
                    a[0].max(b[0]).max(c[0]),
                    a[2].min(b[2]).min(c[2]),
                    a[2].max(b[2]).max(c[2]),
                    area,
                );
            }
        }
        for (_, (min_x, max_x, min_z, max_z, area_sum, y_area_sum)) in bands {
            if patches.len() >= TL310_MAX_PATCHES {
                break;
            }
            if area_sum < TL310_MIN_PATCH_AREA {
                continue;
            }
            patches.push(WalkablePatch {
                node: i,
                y: y_area_sum / area_sum,
                min_x,
                max_x,
                min_z,
                max_z,
            });
        }
    }

    let p_len = patches.len();
    if p_len < 2 {
        return;
    }

    // Collect non-walkable guard barriers (walls, railings, and horizontal top rails) to avoid
    // false positives on guarded balcony/deck edges.
    let mut barriers: Vec<WorldAABB> = Vec::new();
    for i in 0..node_len {
        if is_walkable_node[i] || !effective_vis.get(i).copied().unwrap_or(true) {
            continue;
        }
        let Some(aabb) = node_aabbs.get(i).and_then(|a| *a) else {
            continue;
        };
        let mesh_idx = if !scene.nodes.is_empty() { scene.nodes[i].mesh } else { Some(i) };
        if mesh_idx.is_none() {
            continue;
        }
        if aabb.size()[1] >= 0.03 && aabb.size()[0].max(aabb.size()[2]) >= 0.08 {
            barriers.push(aabb);
        }
    }

    // Union-Find over climbable step transitions (dy <= 0.245m, horiz <= 0.40m).
    let mut parent: Vec<usize> = (0..p_len).collect();
    fn find(p: &mut [usize], mut x: usize) -> usize {
        while p[x] != x {
            p[x] = p[p[x]];
            x = p[x];
        }
        x
    }
    for i in 0..p_len {
        for j in (i + 1)..p_len {
            if (patches[i].y - patches[j].y).abs() <= TL310_MAX_STEP_HEIGHT
                && rect_horiz_dist(&patches[i], &patches[j]) <= TL310_CONNECT_HORIZ
            {
                let ri = find(&mut parent, i);
                let rj = find(&mut parent, j);
                if ri != rj {
                    parent[ri] = rj;
                }
            }
        }
    }

    // Find the best (smallest dy) impassable seam per disconnected component pair.
    let mut best_seams: BTreeMap<(usize, usize), (usize, usize, f32, f32)> = BTreeMap::new();
    for i in 0..p_len {
        for j in (i + 1)..p_len {
            let ci = find(&mut parent, i);
            let cj = find(&mut parent, j);
            if ci == cj {
                continue;
            }
            let a = &patches[i];
            let b = &patches[j];
            let dy = (a.y - b.y).abs();
            if dy <= TL310_MAX_STEP_HEIGHT || dy >= TL310_MAX_STEP_DIAG_GAP {
                continue;
            }
            let horiz = rect_horiz_dist(a, b);
            if horiz > TL310_SEAM_HORIZ {
                continue;
            }
            // Skip overhanging surfaces whose XZ rectangles are mostly stacked over one another.
            let a_rect = ((a.max_x - a.min_x).max(0.0) * (a.max_z - a.min_z).max(0.0)).max(1e-6);
            let b_rect = ((b.max_x - b.min_x).max(0.0) * (b.max_z - b.min_z).max(0.0)).max(1e-6);
            if rect_overlap_area(a, b) >= 0.50 * a_rect.min(b_rect) {
                continue;
            }
            // Skip guarded drop-offs separated by a wall or railing along >= 40% of the seam.
            if seam_is_guarded(a, b, &barriers) {
                continue;
            }

            let key = (ci.min(cj), ci.max(cj));
            let replace = best_seams
                .get(&key)
                .map(|&(pi, pj, prev_dy, _)| {
                    dy < prev_dy - 1e-4 || ((dy - prev_dy).abs() <= 1e-4 && (i, j) < (pi, pj))
                })
                .unwrap_or(true);
            if replace {
                best_seams.insert(key, (i, j, dy, horiz));
            }
        }
    }

    let mut seams: Vec<(usize, usize, f32, f32)> = best_seams.into_values().collect();
    seams.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
    for (i, j, dy, horiz) in seams.into_iter().take(TL310_MAX_DIAGNOSTICS) {
        let name_a = node_display_name(scene, patches[i].node);
        let name_b = node_display_name(scene, patches[j].node);
        diagnostics.push(Diagnostic {
            code: "TL310".to_string(),
            severity: "warning".to_string(),
            message: format!(
                "Walkable surfaces '{}' (y = {:.3}m) and '{}' (y = {:.3}m) have an impassable {:.3}m vertical step gap (> 0.24m max walkable step) within {:.2}m horizontally.",
                name_a, patches[i].y, name_b, patches[j].y, dy, horiz
            ),
            node: Some(name_a.clone()),
            line: None,
            column: None,
            hint: Some(format!(
                "Add connecting stair treads (riser <= 0.20m) or a ramp between '{}' and '{}', or align their floor elevations.",
                name_a, name_b
            )),
        });
    }
}

/// Emits `TL311` (info) when `extras.xr.solar` disagrees with an authored directional sun light
/// direction by more than 45 degrees.
fn lint_solar_direction_mismatch(scene: &SceneGraph, diagnostics: &mut Vec<Diagnostic>) {
    let Some(ref solar) = scene.solar else {
        return;
    };
    let hour = solar.time_of_day.unwrap_or(12.0);
    let pos = crate::daylight::compute_solar_position(solar, hour);
    // Skip nighttime hours (sun well below horizon) so elevated moonlight rigs do not false-positive.
    if pos.elevation_deg < -4.0 {
        return;
    }
    let sd = pos.unit_dir;
    for light in &scene.lights {
        if light.light_type != "directional" || light.intensity <= 0.0 {
            continue;
        }
        let node_name = light
            .node_index
            .and_then(|ni| scene.nodes.get(ni))
            .map(|n| n.name.clone())
            .filter(|s| !s.is_empty());
        let is_non_sun = light
            .node_index
            .and_then(|ni| scene.nodes.get(ni))
            .and_then(|n| n.xr_traits.as_ref().or(n.xr_normalized.as_ref()))
            .and_then(crate::daylight::parse_lighting_from_xr)
            .is_some_and(|t| t.role != "sun");
        if is_non_sun {
            continue;
        }
        let raw_dir = light.direction.unwrap_or(light.position);
        let len = ((raw_dir[0] as f64).powi(2)
            + (raw_dir[1] as f64).powi(2)
            + (raw_dir[2] as f64).powi(2))
        .sqrt();
        if len < 1e-6 {
            continue;
        }
        let dot = ((raw_dir[0] as f64) * sd[0]
            + (raw_dir[1] as f64) * sd[1]
            + (raw_dir[2] as f64) * sd[2])
            / len;
        let angle_deg = dot.clamp(-1.0, 1.0).acos().to_degrees();
        if angle_deg > 45.0 {
            diagnostics.push(Diagnostic {
                code: "TL311".to_string(),
                severity: "info".to_string(),
                message: format!(
                    "Authored directional sun light diverges by {:.1}° from extras.xr.solar (elev {:.1}°, az {:.1}°).",
                    angle_deg, pos.elevation_deg, pos.azimuth_deg
                ),
                node: node_name,
                line: None,
                column: None,
                hint: Some(
                    "Align the DirectionalLight position with computeSolarPosition(...) or drive lighting via time-of-day/solar attributes."
                        .to_string(),
                ),
            });
        }
    }
}
