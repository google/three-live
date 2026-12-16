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

//! General-purpose world-space node-to-node spatial measurement queries (`three-live-cli measure`
//! and MCP `three_live_measure`).
//!
//! Computes exact world-space AABBs, grounding against `y = 0` and the nearest supporting surface
//! below (with XZ triangle clipping for stepped / L-shaped floors), signed per-axis AABB gaps,
//! head/bottom/center-Y datum alignment, and exact 3D triangle-to-triangle minimum surface
//! clearance accelerated by an iterative, bounded AABB BVH.

use crate::scene::{Mesh3D, SceneGraph, SceneNode};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

/// Default contact / datum-alignment tolerance in meters (2 mm).
pub const DEFAULT_MEASURE_TOLERANCE_M: f64 = 0.002;
/// Maximum allowed contact / datum-alignment tolerance in meters.
pub const MAX_MEASURE_TOLERANCE_M: f64 = 1_000.0;
/// Hard per-side triangle cap to guard against DoS on extreme meshes.
pub const MAX_TRIS_PER_SIDE: usize = 100_000;
/// Hard triangle-pair test cap for BVH surface-clearance search.
pub const MAX_TRI_PAIR_TESTS: usize = 500_000;
/// Maximum number of pairs accepted in a single batch MCP measurement call.
pub const MAX_BATCH_PAIRS: usize = 64;
/// Maximum number of nearest neighbors returned by single-node queries.
pub const MAX_NEAREST_NEIGHBORS: usize = 64;

const BVH_LEAF_SIZE: usize = 8;
const BVH_MAX_DEPTH: usize = 48;
const MAX_SUPPORT_REFINE_TRIS: usize = 20_000;
const MIN_SUPPORT_OVERLAP_M: f64 = 1e-4;
const MAX_INSTANCES_PER_NODE: usize = 4096;

/// Returns `true` if `bytes` begin with the binary glTF 2.0 magic (`glTF`) or `filename` ends
/// with `.glb` (case-insensitive).
pub fn is_glb_input(bytes: &[u8], filename: &str) -> bool {
    (bytes.len() >= 4 && &bytes[0..4] == b"glTF")
        || filename.trim().to_ascii_lowercase().ends_with(".glb")
}

/// Fast byte check to avoid cloning the entire GLB when `meshopt_compression` is absent.
fn glb_json_mentions_meshopt(bytes: &[u8]) -> bool {
    if bytes.len() < 20 || &bytes[0..4] != b"glTF" {
        return false;
    }
    let jlen = u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]) as usize;
    let Some(jend) = 20usize.checked_add(jlen).filter(|&e| e <= bytes.len()) else {
        return false;
    };
    let needle = b"meshopt_compression";
    bytes[20..jend].windows(needle.len()).any(|w| w == needle)
}

/// Loads a [`SceneGraph`] from raw `.js`, `.html`, or `.glb` bytes with explicit format selection
/// (`is_glb = true` treats `bytes` as binary glTF 2.0 even if `filename` has no `.glb` suffix;
/// `is_glb = false` treats `bytes` as UTF-8 JS/HTML even if `filename` ends with `.glb`).
pub fn load_scene_from_bytes_with_format(
    bytes: &[u8],
    filename: &str,
    is_glb: bool,
) -> Result<SceneGraph, String> {
    if is_glb {
        let max_bytes = crate::constants::active_limits().max_usdz_archive_bytes();
        if bytes.len() > max_bytes {
            return Err(format!(
                "GLB size {} bytes exceeds active limit ({} bytes).",
                bytes.len(),
                max_bytes
            ));
        }
        if glb_json_mentions_meshopt(bytes) {
            let decoded = crate::glb_compress::decompress_meshopt_glb(bytes)?;
            crate::glb::read_glb(&decoded)
        } else {
            crate::glb::read_glb(bytes)
        }
    } else {
        let source = std::str::from_utf8(bytes)
            .map_err(|_| "Input script is not valid UTF-8.".to_string())?;
        let (scene_opt, diags) = crate::validate_scene_source(source, filename);
        scene_opt.ok_or_else(|| {
            if diags.is_empty() {
                "Failed to compile scene source.".to_string()
            } else {
                diags
                    .iter()
                    .map(|d| format!("[{}] {}: {}", d.code, d.severity.to_uppercase(), d.message))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
        })
    }
}

/// Loads a [`SceneGraph`] from raw `.js`, `.html`, or `.glb` bytes (including
/// `KHR_mesh_quantization` and `EXT_meshopt_compression` via `decompress_meshopt_glb`), honoring
/// active compiler limits and JS engine selection.
pub fn load_scene_from_bytes(bytes: &[u8], filename: &str) -> Result<SceneGraph, String> {
    load_scene_from_bytes_with_format(bytes, filename, is_glb_input(bytes, filename))
}

/// Options controlling spatial measurement queries.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasureOptions {
    /// Aggregate transformed geometry of the target node and all descendants (default: `true`).
    pub include_subtree: bool,
    /// Include nodes with `visible == false` or hidden ancestors (default: `false`).
    pub include_hidden: bool,
    /// Contact / grounding / alignment tolerance in meters (default: `0.002`).
    pub tolerance: f64,
    /// Skip exact triangle-to-triangle BVH surface clearance and return AABB metrics only.
    pub aabb_only: bool,
    /// Per-side triangle cap before truncating exact surface clearance.
    pub max_tris_per_side: usize,
    /// Maximum triangle-pair checks before returning a truncated upper bound.
    pub max_tri_pair_tests: usize,
}

impl Default for MeasureOptions {
    fn default() -> Self {
        Self {
            include_subtree: true,
            include_hidden: false,
            tolerance: DEFAULT_MEASURE_TOLERANCE_M,
            aabb_only: false,
            max_tris_per_side: MAX_TRIS_PER_SIDE,
            max_tri_pair_tests: MAX_TRI_PAIR_TESTS,
        }
    }
}

impl MeasureOptions {
    fn sanitized(mut self) -> Self {
        if !self.tolerance.is_finite() || self.tolerance < 0.0 {
            self.tolerance = DEFAULT_MEASURE_TOLERANCE_M;
        } else {
            self.tolerance = clean_zero(self.tolerance.clamp(0.0, MAX_MEASURE_TOLERANCE_M));
        }
        self.max_tris_per_side = self.max_tris_per_side.min(MAX_TRIS_PER_SIDE);
        self.max_tri_pair_tests = self.max_tri_pair_tests.min(MAX_TRI_PAIR_TESTS);
        self
    }
}

/// World-space AABB summary in meters (`f64`).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AabbSummary {
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub center: [f64; 3],
    pub size: [f64; 3],
}

/// Nearest geometry-bearing supporting surface underneath a node's XZ footprint.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SupportBelowReport {
    pub node_index: usize,
    pub name: String,
    pub support_top_y: f64,
    /// `node.min_y - support_top_y` (`> 0` floating above support, `<= 0` resting/slightly embedded).
    pub gap: f64,
    pub overlap_area_xz: f64,
    pub contact: bool,
    pub triangle_refined: bool,
}

/// Grounding summary relative to `y = 0` and the nearest supporting surface below.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GroundingReport {
    pub min_y: f64,
    /// Positive = floating above `y = 0`, negative = sunk below `y = 0`.
    pub offset_from_y0: f64,
    pub grounded_on_y0: bool,
    pub nearest_support_below: Option<SupportBelowReport>,
    /// Effective grounding gap (prefers `nearest_support_below.gap` when closer than `y = 0`).
    pub nearest_gap_to_support: f64,
}

/// Summary of a resolved node (optionally including its subtree).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeMeasureSummary {
    pub node_index: usize,
    pub name: String,
    pub mesh_node_count: usize,
    pub triangle_count: usize,
    pub has_geometry: bool,
    pub aabb: Option<AabbSummary>,
    pub grounding: Option<GroundingReport>,
}

/// Signed per-axis and Euclidean AABB gap between two nodes.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AabbGapReport {
    /// Signed X gap (`> 0` separation, `0` touching, `< 0` overlap depth).
    pub dx: f64,
    /// Signed Y gap (`> 0` separation, `0` touching, `< 0` overlap depth).
    pub dy: f64,
    /// Signed Z gap (`> 0` separation, `0` touching, `< 0` overlap depth).
    pub dz: f64,
    /// Euclidean separation between the two AABBs (`0` when touching or overlapping).
    pub euclidean: f64,
    /// True when `dx < 0 && dy < 0 && dz < 0`.
    pub overlapping: bool,
    /// True when `!overlapping && euclidean <= tolerance`.
    pub touching: bool,
    /// Per-axis overlap extent `[max(0, -dx), max(0, -dy), max(0, -dz)]`.
    pub overlap_size: [f64; 3],
    /// Intersection volume in cubic meters (`0` unless overlapping on all 3 axes).
    pub overlap_volume: f64,
    /// `to.center - from.center` in world meters.
    pub center_delta: [f64; 3],
    /// Euclidean distance between AABB centers.
    pub center_distance: f64,
}

/// Exact (or budget-truncated) 3D triangle-to-triangle minimum surface clearance.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SurfaceClearanceReport {
    pub distance: f64,
    pub aabb_lower_bound: f64,
    pub point_on_from: [f64; 3],
    pub point_on_to: [f64; 3],
    /// `point_on_to - point_on_from`.
    pub delta: [f64; 3],
    pub touching: bool,
    pub intersecting: bool,
    pub exact: bool,
    pub truncated: bool,
    pub triangles_from: usize,
    pub triangles_to: usize,
    pub pair_tests: usize,
}

/// Vertical elevation datum alignment between `from` and `to`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DatumAlignmentReport {
    /// `to.min_y - from.min_y`.
    pub bottom_delta: f64,
    /// `to.max_y - from.max_y` (e.g. door head vs window head).
    pub top_delta: f64,
    /// `to.center_y - from.center_y`.
    pub center_y_delta: f64,
    /// `to.size_y - from.size_y`.
    pub height_delta: f64,
    pub bottom_aligned: bool,
    pub head_datum_aligned: bool,
    pub center_y_aligned: bool,
    pub tolerance: f64,
}

/// Full pairwise measurement result.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PairMeasurement {
    pub from: NodeMeasureSummary,
    pub to: NodeMeasureSummary,
    pub aabb_gap: Option<AabbGapReport>,
    pub surface_clearance: Option<SurfaceClearanceReport>,
    pub alignment: Option<DatumAlignmentReport>,
}

/// One ranked entry in [`SingleNodeMeasurement::nearest`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NearestNeighborEntry {
    pub node: NodeMeasureSummary,
    pub aabb_gap: AabbGapReport,
    pub surface_clearance: Option<SurfaceClearanceReport>,
    pub alignment: DatumAlignmentReport,
}

/// Single-node measurement result with optional nearest neighbors.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SingleNodeMeasurement {
    pub node: NodeMeasureSummary,
    pub nearest: Vec<NearestNeighborEntry>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub nearest_truncated: bool,
}

/// Listing of all geometry-bearing nodes in a scene with AABB + grounding.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NodeListMeasurement {
    pub total_nodes: usize,
    pub geometry_nodes: usize,
    pub nodes: Vec<NodeMeasureSummary>,
}

// ---------------------------------------------------------------------------
// Internal f64 math, scene hierarchy & triangle extraction
// ---------------------------------------------------------------------------

type Vec3 = [f64; 3];
type Mat4 = [f64; 16];

const MAT4_IDENTITY: Mat4 =
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];

#[inline]
fn clean_zero(v: f64) -> f64 {
    if !v.is_finite() || v == -0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn clean_vec3(v: Vec3) -> Vec3 {
    [clean_zero(v[0]), clean_zero(v[1]), clean_zero(v[2])]
}

#[inline]
fn is_finite_v3(v: Vec3) -> bool {
    v[0].is_finite() && v[1].is_finite() && v[2].is_finite()
}

#[inline]
fn v_add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

#[inline]
fn v_sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[inline]
fn v_scale(a: Vec3, s: f64) -> Vec3 {
    [a[0] * s, a[1] * s, a[2] * s]
}

#[inline]
fn v_dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn v_cross(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

#[inline]
fn v_dist_sq(a: Vec3, b: Vec3) -> f64 {
    let d = v_sub(a, b);
    v_dot(d, d)
}

fn mat4_from_trs_f64(t: [f32; 3], q: [f32; 4], s: [f32; 3]) -> Mat4 {
    let tx = t[0] as f64;
    let ty = t[1] as f64;
    let tz = t[2] as f64;
    let sx = s[0] as f64;
    let sy = s[1] as f64;
    let sz = s[2] as f64;
    let (mut qx, mut qy, mut qz, mut qw) = (q[0] as f64, q[1] as f64, q[2] as f64, q[3] as f64);
    let qlen = (qx * qx + qy * qy + qz * qz + qw * qw).sqrt();
    if qlen.is_finite() && qlen > 1e-12 {
        qx /= qlen;
        qy /= qlen;
        qz /= qlen;
        qw /= qlen;
    } else {
        qx = 0.0;
        qy = 0.0;
        qz = 0.0;
        qw = 1.0;
    }
    let x2 = qx + qx;
    let y2 = qy + qy;
    let z2 = qz + qz;
    let xx = qx * x2;
    let xy = qx * y2;
    let xz = qx * z2;
    let yy = qy * y2;
    let yz = qy * z2;
    let zz = qz * z2;
    let wx = qw * x2;
    let wy = qw * y2;
    let wz = qw * z2;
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
        tx,
        ty,
        tz,
        1.0,
    ]
}

fn mat4_mul_f64(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0f64; 16];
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

#[inline]
fn mat4_transform_f64(m: &Mat4, p: [f32; 3]) -> Option<Vec3> {
    let px = p[0] as f64;
    let py = p[1] as f64;
    let pz = p[2] as f64;
    if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
        return None;
    }
    let out = [
        m[0] * px + m[4] * py + m[8] * pz + m[12],
        m[1] * px + m[5] * py + m[9] * pz + m[13],
        m[2] * px + m[6] * py + m[10] * pz + m[14],
    ];
    if is_finite_v3(out) {
        Some(out)
    } else {
        None
    }
}

#[derive(Debug, Clone, Copy)]
struct Aabb64 {
    min: Vec3,
    max: Vec3,
}

impl Aabb64 {
    fn empty() -> Self {
        Self { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3] }
    }

    fn from_tri(v: &[Vec3; 3]) -> Self {
        let mut a = Self::empty();
        a.include_point(v[0]);
        a.include_point(v[1]);
        a.include_point(v[2]);
        a
    }

    fn is_valid(&self) -> bool {
        self.min[0] <= self.max[0]
            && self.min[1] <= self.max[1]
            && self.min[2] <= self.max[2]
            && is_finite_v3(self.min)
            && is_finite_v3(self.max)
    }

    #[inline]
    fn include_point(&mut self, p: Vec3) {
        if !is_finite_v3(p) {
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

    #[inline]
    fn union(&mut self, other: &Self) {
        if !other.is_valid() {
            return;
        }
        self.include_point(other.min);
        self.include_point(other.max);
    }

    fn extent(&self, axis: usize) -> f64 {
        (self.max[axis] - self.min[axis]).max(0.0)
    }

    fn longest_axis(&self) -> usize {
        let ex = self.extent(0);
        let ey = self.extent(1);
        let ez = self.extent(2);
        if ex >= ey && ex >= ez {
            0
        } else if ey >= ez {
            1
        } else {
            2
        }
    }

    fn surface_measure(&self) -> f64 {
        let ex = self.extent(0);
        let ey = self.extent(1);
        let ez = self.extent(2);
        ex * ex + ey * ey + ez * ez
    }

    fn to_summary(self) -> AabbSummary {
        let min = clean_vec3(self.min);
        let max = clean_vec3(self.max);
        let center =
            clean_vec3([0.5 * (min[0] + max[0]), 0.5 * (min[1] + max[1]), 0.5 * (min[2] + max[2])]);
        let size = clean_vec3([
            (max[0] - min[0]).max(0.0),
            (max[1] - min[1]).max(0.0),
            (max[2] - min[2]).max(0.0),
        ]);
        AabbSummary { min, max, center, size }
    }
}

#[inline]
fn aabb_aabb_dist_sq(a: &Aabb64, b: &Aabb64) -> f64 {
    let dx = (a.min[0] - b.max[0]).max(b.min[0] - a.max[0]).max(0.0);
    let dy = (a.min[1] - b.max[1]).max(b.min[1] - a.max[1]).max(0.0);
    let dz = (a.min[2] - b.max[2]).max(b.min[2] - a.max[2]).max(0.0);
    dx * dx + dy * dy + dz * dz
}

fn json_has_bounds_ignore(val: Option<&serde_json::Value>) -> bool {
    val.and_then(|v| v.as_object())
        .and_then(|o| o.get("boundsIgnore").or_else(|| o.get("bounds_ignore")))
        .and_then(|v| v.as_bool())
        == Some(true)
}

fn node_own_bounds_ignore(node: &SceneNode, mesh: Option<&Mesh3D>) -> bool {
    json_has_bounds_ignore(node.xr_normalized.as_ref())
        || json_has_bounds_ignore(node.xr_traits.as_ref())
        || json_has_bounds_ignore(node.xr_scenecore.as_ref())
        || mesh.is_some_and(|m| {
            json_has_bounds_ignore(m.xr_normalized.as_ref())
                || json_has_bounds_ignore(m.xr_traits.as_ref())
                || json_has_bounds_ignore(m.xr_scenecore.as_ref())
        })
}

fn mesh_own_bounds_ignore(mesh: &Mesh3D) -> bool {
    json_has_bounds_ignore(mesh.xr_normalized.as_ref())
        || json_has_bounds_ignore(mesh.xr_traits.as_ref())
        || json_has_bounds_ignore(mesh.xr_scenecore.as_ref())
}

fn raw_node_name<'a>(scene: &'a SceneGraph, idx: usize) -> &'a str {
    if !scene.nodes.is_empty() {
        let Some(n) = scene.nodes.get(idx) else {
            return "";
        };
        if !n.name.is_empty() {
            return n.name.as_str();
        }
        if let Some(m) = n.mesh.and_then(|mi| scene.meshes.get(mi)) {
            if !m.name.is_empty() {
                return m.name.as_str();
            }
        }
        ""
    } else {
        scene.meshes.get(idx).map(|m| m.name.as_str()).unwrap_or("")
    }
}

fn display_node_name(scene: &SceneGraph, idx: usize) -> String {
    let raw = raw_node_name(scene, idx);
    if raw.is_empty() {
        format!("Node_{}", idx)
    } else {
        raw.to_string()
    }
}

fn scene_node_count(scene: &SceneGraph) -> usize {
    if !scene.nodes.is_empty() {
        scene.nodes.len()
    } else {
        scene.meshes.len()
    }
}

/// Precomputed hierarchy + per-node world transforms and single-node AABBs (cycle-safe).
struct SceneIndex<'a> {
    scene: &'a SceneGraph,
    count: usize,
    parents: Vec<Option<usize>>,
    children: Vec<Vec<usize>>,
    world_mats: Vec<Mat4>,
    effective_visible: Vec<bool>,
    own_bounds_ignore: Vec<bool>,
    effective_bounds_ignore: Vec<bool>,
    single_aabbs: Vec<Option<Aabb64>>,
    single_tri_counts: Vec<usize>,
}

impl<'a> SceneIndex<'a> {
    fn build(scene: &'a SceneGraph) -> Self {
        let flat = scene.nodes.is_empty();
        let count = if flat { scene.meshes.len() } else { scene.nodes.len() };
        let mut parents = vec![None; count];
        let mut children = vec![Vec::new(); count];
        let mut local_mats = Vec::with_capacity(count);
        let mut own_visible = Vec::with_capacity(count);
        let mut own_bounds_ignore = Vec::with_capacity(count);

        if flat {
            for m in &scene.meshes {
                local_mats.push(mat4_from_trs_f64(m.translation, [0.0, 0.0, 0.0, 1.0], m.scale));
                own_visible.push(true);
                own_bounds_ignore.push(mesh_own_bounds_ignore(m));
            }
        } else {
            for (i, n) in scene.nodes.iter().enumerate() {
                if let Some(p) = n.parent {
                    if p < count && p != i {
                        parents[i] = Some(p);
                        children[p].push(i);
                    }
                }
                local_mats.push(mat4_from_trs_f64(n.translation, n.rotation, n.scale));
                own_visible.push(n.visible);
                let mesh = n.mesh.and_then(|mi| scene.meshes.get(mi));
                own_bounds_ignore.push(node_own_bounds_ignore(n, mesh));
            }
        }

        // Resolve world transforms, visibility, and boundsIgnore iteratively with cycle guard.
        let mut world_mats = vec![MAT4_IDENTITY; count];
        let mut effective_visible = vec![true; count];
        let mut effective_bounds_ignore = vec![false; count];
        let mut resolved = vec![false; count];
        let mut on_chain = vec![false; count];
        let mut chain = Vec::new();
        for start in 0..count {
            if resolved[start] {
                continue;
            }
            chain.clear();
            let mut cur = start;
            while !resolved[cur] && !on_chain[cur] {
                on_chain[cur] = true;
                chain.push(cur);
                match parents[cur] {
                    Some(p) => cur = p,
                    None => break,
                }
            }
            for &idx in chain.iter().rev() {
                on_chain[idx] = false;
                let (pw, pv, pb) = match parents[idx] {
                    Some(p) if resolved[p] => {
                        (world_mats[p], effective_visible[p], effective_bounds_ignore[p])
                    }
                    _ => (MAT4_IDENTITY, true, false),
                };
                world_mats[idx] = mat4_mul_f64(&pw, &local_mats[idx]);
                effective_visible[idx] = pv && own_visible[idx];
                effective_bounds_ignore[idx] = pb || own_bounds_ignore[idx];
                resolved[idx] = true;
            }
        }

        let mut single_aabbs = Vec::with_capacity(count);
        let mut single_tri_counts = Vec::with_capacity(count);
        for i in 0..count {
            let (aabb, tris) = compute_single_node_aabb_and_tricount(scene, i, &world_mats);
            single_aabbs.push(aabb);
            single_tri_counts.push(tris);
        }

        Self {
            scene,
            count,
            parents,
            children,
            world_mats,
            effective_visible,
            own_bounds_ignore,
            effective_bounds_ignore,
            single_aabbs,
            single_tri_counts,
        }
    }

    /// Iterative DFS collecting nodes belonging to `root` (cycle-safe).
    ///
    /// Directly targeted `root` is NOT dropped due to `bounds_ignore`, whereas `bounds_ignore`
    /// descendants under a non-ignored subtree are skipped.
    fn collect_target_nodes(&self, root: usize, opts: MeasureOptions) -> Vec<usize> {
        if root >= self.count {
            return Vec::new();
        }
        if !opts.include_hidden && !self.effective_visible[root] {
            return Vec::new();
        }
        if !opts.include_subtree {
            return vec![root];
        }
        let root_was_ignored = self.effective_bounds_ignore[root];
        let mut out = Vec::new();
        let mut visited = vec![false; self.count];
        let mut stack = vec![root];
        while let Some(idx) = stack.pop() {
            if visited[idx] {
                continue;
            }
            visited[idx] = true;
            if !opts.include_hidden && !self.effective_visible[idx] {
                continue;
            }
            if idx != root && !root_was_ignored && self.own_bounds_ignore[idx] {
                continue;
            }
            out.push(idx);
            for &c in self.children[idx].iter().rev() {
                if !visited[c] {
                    stack.push(c);
                }
            }
        }
        out
    }

    /// Marks `root`, all of its descendants, and all of its ancestors as excluded (cycle-safe).
    fn hierarchy_exclusion_mask(&self, root: usize) -> Vec<bool> {
        let mut mask = vec![false; self.count];
        if root >= self.count {
            return mask;
        }
        let mut stack = vec![root];
        while let Some(idx) = stack.pop() {
            if mask[idx] {
                continue;
            }
            mask[idx] = true;
            for &c in &self.children[idx] {
                if !mask[c] {
                    stack.push(c);
                }
            }
        }
        let mut cur = self.parents[root];
        while let Some(p) = cur {
            if mask[p] {
                break;
            }
            mask[p] = true;
            cur = self.parents[p];
        }
        mask
    }

    fn summarize_node(&self, root: usize, opts: MeasureOptions) -> NodeMeasureSummary {
        self.summarize_node_with_grounding(root, opts, true)
    }

    fn summarize_node_with_grounding(
        &self,
        root: usize,
        opts: MeasureOptions,
        with_grounding: bool,
    ) -> NodeMeasureSummary {
        let members = self.collect_target_nodes(root, opts);
        let mut aabb = Aabb64::empty();
        let mut mesh_node_count = 0usize;
        let mut triangle_count = 0usize;
        for &ni in &members {
            if let Some(ref na) = self.single_aabbs[ni] {
                aabb.union(na);
                mesh_node_count += 1;
                triangle_count = triangle_count.saturating_add(self.single_tri_counts[ni]);
            }
        }
        let has_geometry = aabb.is_valid();
        let (aabb_summary, grounding) = if has_geometry {
            let g =
                if with_grounding { Some(self.compute_grounding(root, &aabb, opts)) } else { None };
            (Some(aabb.to_summary()), g)
        } else {
            (None, None)
        };
        NodeMeasureSummary {
            node_index: root,
            name: display_node_name(self.scene, root),
            mesh_node_count,
            triangle_count,
            has_geometry,
            aabb: aabb_summary,
            grounding,
        }
    }

    fn collect_world_triangles(
        &self,
        root: usize,
        opts: MeasureOptions,
    ) -> (Vec<BvhTri>, usize, bool) {
        let members = self.collect_target_nodes(root, opts);
        let mut total_tris = 0usize;
        for &ni in &members {
            total_tris = total_tris.saturating_add(self.single_tri_counts[ni]);
        }
        let cap = opts.max_tris_per_side;
        let mut tris = Vec::with_capacity(total_tris.min(cap));
        let mut truncated = false;
        for &ni in &members {
            if tris.len() >= cap {
                if self.single_tri_counts[ni] > 0 {
                    // Verify at least one remaining valid triangle exists before marking truncated.
                    let mut probe = Vec::new();
                    if append_single_node_triangles(self.scene, ni, &self.world_mats, 0, &mut probe)
                    {
                        truncated = true;
                        break;
                    }
                }
                continue;
            }
            let hit_cap =
                append_single_node_triangles(self.scene, ni, &self.world_mats, cap, &mut tris);
            if hit_cap {
                truncated = true;
                break;
            }
        }
        (tris, total_tris, truncated)
    }

    fn compute_grounding(
        &self,
        root: usize,
        target_aabb: &Aabb64,
        opts: MeasureOptions,
    ) -> GroundingReport {
        let min_y = clean_zero(target_aabb.min[1]);
        let grounded_on_y0 = min_y.abs() <= opts.tolerance;
        let excluded = self.hierarchy_exclusion_mask(root);
        let max_support_y = target_aabb.min[1] + opts.tolerance;

        let mut best: Option<SupportBelowReport> = None;

        for j in 0..self.count {
            if excluded[j] {
                continue;
            }
            if !opts.include_hidden && !self.effective_visible[j] {
                continue;
            }
            if self.effective_bounds_ignore[j] {
                continue;
            }
            let Some(ref cand_aabb) = self.single_aabbs[j] else {
                continue;
            };
            if cand_aabb.min[1] > max_support_y {
                continue;
            }
            let ov_min_x = target_aabb.min[0].max(cand_aabb.min[0]);
            let ov_max_x = target_aabb.max[0].min(cand_aabb.max[0]);
            let ov_min_z = target_aabb.min[2].max(cand_aabb.min[2]);
            let ov_max_z = target_aabb.max[2].min(cand_aabb.max[2]);
            let ox = ov_max_x - ov_min_x;
            let oz = ov_max_z - ov_min_z;
            if ox <= MIN_SUPPORT_OVERLAP_M || oz <= MIN_SUPPORT_OVERLAP_M {
                continue;
            }
            let aabb_overlap_area = ox * oz;

            let tri_count = self.single_tri_counts[j];
            let (support_top_y, overlap_area_xz, triangle_refined) =
                if cand_aabb.max[1] <= max_support_y {
                    if tri_count > 0 && tri_count <= MAX_SUPPORT_REFINE_TRIS {
                        if let Some((ty, area)) = refine_support_top_y_in_xz(
                            self.scene,
                            j,
                            &self.world_mats,
                            [ov_min_x, ov_max_x, ov_min_z, ov_max_z],
                            min_y,
                            max_support_y,
                        ) {
                            (ty, area.max(1e-10).min(aabb_overlap_area), true)
                        } else {
                            // No upward-facing triangles cover the XZ overlap region (e.g. empty
                            // corner of an L-shape or a downward-facing underside/ceiling).
                            continue;
                        }
                    } else {
                        (cand_aabb.max[1], aabb_overlap_area, false)
                    }
                } else if tri_count > 0 && tri_count <= MAX_SUPPORT_REFINE_TRIS {
                    // Candidate's AABB rises above target bottom (e.g., stepped floor, sloped
                    // ramp, stairs, or combined floor+wall shell): clip upward-facing triangles
                    // against both the XZ footprint and y <= max_support_y.
                    if let Some((ty, area)) = refine_support_top_y_in_xz(
                        self.scene,
                        j,
                        &self.world_mats,
                        [ov_min_x, ov_max_x, ov_min_z, ov_max_z],
                        min_y,
                        max_support_y,
                    ) {
                        if area <= 1e-8 {
                            continue;
                        }
                        (ty, area.min(aabb_overlap_area), true)
                    } else {
                        continue;
                    }
                } else {
                    continue;
                };

            let gap = clean_zero(min_y - support_top_y);
            let candidate = SupportBelowReport {
                node_index: j,
                name: display_node_name(self.scene, j),
                support_top_y: clean_zero(support_top_y),
                gap,
                overlap_area_xz: clean_zero(overlap_area_xz),
                contact: support_top_y >= min_y - opts.tolerance && support_top_y <= max_support_y,
                triangle_refined,
            };

            let replace = match &best {
                None => true,
                Some(prev) => {
                    let dy = candidate.support_top_y - prev.support_top_y;
                    if dy.abs() > 1e-6 {
                        dy > 0.0
                    } else {
                        let da = candidate.overlap_area_xz - prev.overlap_area_xz;
                        if da.abs() > 1e-8 {
                            da > 0.0
                        } else {
                            candidate.node_index < prev.node_index
                        }
                    }
                }
            };
            if replace {
                best = Some(candidate);
            }
        }

        let nearest_gap_to_support = match &best {
            Some(s) if s.gap.abs() <= min_y.abs() => s.gap,
            _ => min_y,
        };

        GroundingReport {
            min_y,
            offset_from_y0: min_y,
            grounded_on_y0,
            nearest_support_below: best,
            nearest_gap_to_support: clean_zero(nearest_gap_to_support),
        }
    }
}

#[inline]
fn mat4_det3x3_f64(m: &Mat4) -> f64 {
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2])
        + m[8] * (m[1] * m[6] - m[5] * m[2])
}

/// Returns `(mesh, skinned_world_positions, instance_world_matrices, instances_truncated)`.
fn node_mesh_and_matrices<'a>(
    scene: &'a SceneGraph,
    node_idx: usize,
    world_mats: &[Mat4],
) -> Option<(&'a Mesh3D, Vec<Option<Vec3>>, Vec<Mat4>, bool)> {
    let base_world = *world_mats.get(node_idx)?;
    if scene.nodes.is_empty() {
        let mesh = scene.meshes.get(node_idx)?;
        if mesh.positions.is_empty() {
            return None;
        }
        return Some((mesh, Vec::new(), vec![base_world], false));
    }
    let node = scene.nodes.get(node_idx)?;
    let mesh = scene.meshes.get(node.mesh?)?;
    if mesh.positions.is_empty() {
        return None;
    }

    // Skinned mesh linear blend skinning (mirrors spatial_lint::compute_node_world_aabbs).
    if !scene.skins.is_empty()
        && mesh.joint_indices.len() == mesh.positions.len()
        && mesh.joint_weights.len() == mesh.positions.len()
    {
        if let Some(sk) = node.skin.and_then(|si| scene.skins.get(si)) {
            let joint_mats: Vec<Option<Mat4>> = sk
                .joints
                .iter()
                .enumerate()
                .map(|(ji, &j_node)| {
                    let jw = world_mats.get(j_node)?;
                    let ibm = sk
                        .inverse_bind_matrices
                        .get(ji)
                        .map(|m| m.map(|v| v as f64))
                        .unwrap_or(MAT4_IDENTITY);
                    Some(mat4_mul_f64(jw, &ibm))
                })
                .collect();
            if joint_mats.iter().any(|m| m.is_some()) {
                let mut skinned = Vec::with_capacity(mesh.positions.len());
                for (vi, &p) in mesh.positions.iter().enumerate() {
                    let ji = mesh.joint_indices[vi];
                    let jw = mesh.joint_weights[vi];
                    let mut m = [0.0f64; 16];
                    let mut wsum = 0.0f64;
                    for k in 0..4 {
                        let w = jw[k] as f64;
                        if w.is_finite() && w > 1e-6 {
                            if let Some(Some(jm)) = joint_mats.get(ji[k] as usize) {
                                for c in 0..16 {
                                    m[c] += jm[c] * w;
                                }
                                wsum += w;
                            }
                        }
                    }
                    let wp = if wsum <= 1e-6 {
                        mat4_transform_f64(&base_world, p)
                    } else {
                        if (wsum - 1.0).abs() > 1e-6 {
                            let inv = 1.0 / wsum;
                            for c in &mut m {
                                *c *= inv;
                            }
                        }
                        mat4_transform_f64(&m, p)
                    };
                    skinned.push(wp);
                }
                return Some((mesh, skinned, Vec::new(), false));
            }
        }
    }

    let raw_inst_count = node.instance_matrices.len() / 16;
    let instances_truncated = raw_inst_count > MAX_INSTANCES_PER_NODE;
    let inst_count = raw_inst_count.min(MAX_INSTANCES_PER_NODE);
    if inst_count > 0 {
        let mut mats = Vec::with_capacity(inst_count);
        for inst in 0..inst_count {
            let slice = &node.instance_matrices[inst * 16..(inst + 1) * 16];
            let mut im = [0.0f64; 16];
            for k in 0..16 {
                im[k] = slice[k] as f64;
            }
            mats.push(mat4_mul_f64(&base_world, &im));
        }
        Some((mesh, Vec::new(), mats, instances_truncated))
    } else {
        Some((mesh, Vec::new(), vec![base_world], false))
    }
}

fn compute_single_node_aabb_and_tricount(
    scene: &SceneGraph,
    node_idx: usize,
    world_mats: &[Mat4],
) -> (Option<Aabb64>, usize) {
    let Some((mesh, skinned, mats, _)) = node_mesh_and_matrices(scene, node_idx, world_mats) else {
        return (None, 0);
    };
    let base_tris =
        if mesh.indices.is_empty() { mesh.positions.len() / 3 } else { mesh.indices.len() / 3 };
    let mut aabb = Aabb64::empty();
    let tri_count = if !skinned.is_empty() {
        for wp in skinned.iter().flatten() {
            aabb.include_point(*wp);
        }
        base_tris
    } else {
        for m in &mats {
            for &p in &mesh.positions {
                if let Some(wp) = mat4_transform_f64(m, p) {
                    aabb.include_point(wp);
                }
            }
        }
        base_tris.saturating_mul(mats.len())
    };
    (if aabb.is_valid() { Some(aabb) } else { None }, tri_count)
}

fn append_single_node_triangles(
    scene: &SceneGraph,
    node_idx: usize,
    world_mats: &[Mat4],
    cap: usize,
    out: &mut Vec<BvhTri>,
) -> bool {
    append_single_node_triangles_with_signs(scene, node_idx, world_mats, cap, out, None)
}

fn append_single_node_triangles_with_signs(
    scene: &SceneGraph,
    node_idx: usize,
    world_mats: &[Mat4],
    cap: usize,
    out: &mut Vec<BvhTri>,
    mut out_signs: Option<&mut Vec<f64>>,
) -> bool {
    let Some((mesh, skinned, mats, instances_truncated)) =
        node_mesh_and_matrices(scene, node_idx, world_mats)
    else {
        return false;
    };
    let base_tris =
        if mesh.indices.is_empty() { mesh.positions.len() / 3 } else { mesh.indices.len() / 3 };
    let tri_indices = |t: usize| -> Option<(usize, usize, usize)> {
        if mesh.indices.is_empty() {
            Some((t * 3, t * 3 + 1, t * 3 + 2))
        } else {
            Some((
                *mesh.indices.get(t * 3)? as usize,
                *mesh.indices.get(t * 3 + 1)? as usize,
                *mesh.indices.get(t * 3 + 2)? as usize,
            ))
        }
    };

    if !skinned.is_empty() {
        let sign = world_mats
            .get(node_idx)
            .map(|m| if mat4_det3x3_f64(m) < 0.0 { -1.0 } else { 1.0 })
            .unwrap_or(1.0);
        for t in 0..base_tris {
            let Some((i0, i1, i2)) = tri_indices(t) else {
                continue;
            };
            let (Some(Some(a)), Some(Some(b)), Some(Some(c))) =
                (skinned.get(i0), skinned.get(i1), skinned.get(i2))
            else {
                continue;
            };
            if out.len() >= cap {
                return true;
            }
            out.push(BvhTri::new([*a, *b, *c]));
            if let Some(ref mut signs) = out_signs {
                signs.push(sign);
            }
        }
    } else {
        for m in &mats {
            let sign = if mat4_det3x3_f64(m) < 0.0 { -1.0 } else { 1.0 };
            for t in 0..base_tris {
                let Some((i0, i1, i2)) = tri_indices(t) else {
                    continue;
                };
                let (Some(&p0), Some(&p1), Some(&p2)) =
                    (mesh.positions.get(i0), mesh.positions.get(i1), mesh.positions.get(i2))
                else {
                    continue;
                };
                let (Some(a), Some(b), Some(c)) = (
                    mat4_transform_f64(m, p0),
                    mat4_transform_f64(m, p1),
                    mat4_transform_f64(m, p2),
                ) else {
                    continue;
                };
                if out.len() >= cap {
                    return true;
                }
                out.push(BvhTri::new([a, b, c]));
                if let Some(ref mut signs) = out_signs {
                    signs.push(sign);
                }
            }
        }
    }
    instances_truncated && base_tris > 0
}

/// Clips a 3D triangle against an axis-aligned XZ rectangle `[min_x, max_x, min_z, max_z]` and an
/// optional upper plane `y <= max_y` using Sutherland-Hodgman, returning `(max_y, xz_area)` of the
/// clipped polygon.
fn clip_tri_to_xz_rect(
    v: [Vec3; 3],
    rect: [f64; 4],
    max_y_clip: Option<f64>,
) -> Option<(f64, f64)> {
    let [min_x, max_x, min_z, max_z] = rect;
    let mut poly: Vec<Vec3> = vec![v[0], v[1], v[2]];
    let mut next: Vec<Vec3> = Vec::with_capacity(9);

    // Clip half-planes: x >= min_x, x <= max_x, z >= min_z, z <= max_z, and optional y <= max_y.
    let mut planes = [
        (0usize, 1.0, min_x),
        (0, -1.0, -max_x),
        (2, 1.0, min_z),
        (2, -1.0, -max_z),
        (1, -1.0, 0.0),
    ];
    let plane_count = if let Some(my) = max_y_clip {
        planes[4] = (1, -1.0, -my);
        5
    } else {
        4
    };
    for &(axis, sign, bound) in &planes[..plane_count] {
        if poly.is_empty() {
            return None;
        }
        next.clear();
        let mut prev = *poly.last().unwrap();
        let mut prev_d = sign * prev[axis] - bound;
        for &cur in &poly {
            let cur_d = sign * cur[axis] - bound;
            if cur_d >= -1e-12 {
                if prev_d < -1e-12 {
                    let denom = prev_d - cur_d;
                    if denom.abs() > 1e-15 {
                        let t = (prev_d / denom).clamp(0.0, 1.0);
                        next.push([
                            prev[0] + t * (cur[0] - prev[0]),
                            prev[1] + t * (cur[1] - prev[1]),
                            prev[2] + t * (cur[2] - prev[2]),
                        ]);
                    }
                }
                next.push(cur);
            } else if prev_d >= -1e-12 {
                let denom = prev_d - cur_d;
                if denom.abs() > 1e-15 {
                    let t = (prev_d / denom).clamp(0.0, 1.0);
                    next.push([
                        prev[0] + t * (cur[0] - prev[0]),
                        prev[1] + t * (cur[1] - prev[1]),
                        prev[2] + t * (cur[2] - prev[2]),
                    ]);
                }
            }
            prev = cur;
            prev_d = cur_d;
        }
        std::mem::swap(&mut poly, &mut next);
    }

    if poly.len() < 3 {
        return None;
    }
    let mut area2 = 0.0f64;
    let mut max_y = f64::NEG_INFINITY;
    let p0 = poly[0];
    for i in 0..poly.len() {
        let p = poly[i];
        if p[1] > max_y {
            max_y = p[1];
        }
        if i + 1 < poly.len() {
            let a = [poly[i][0] - p0[0], poly[i][2] - p0[2]];
            let b = [poly[i + 1][0] - p0[0], poly[i + 1][2] - p0[2]];
            area2 += a[0] * b[1] - a[1] * b[0];
        }
    }
    if let Some(my) = max_y_clip {
        max_y = max_y.min(my);
    }
    let area = 0.5 * area2.abs();
    if max_y.is_finite() && area > 1e-10 {
        Some((max_y, area))
    } else {
        None
    }
}

/// Refines the highest upward-facing supporting surface Y of `node_idx` within `xz_rect` and
/// clipped to `y <= max_support_y` (respecting negative-determinant mirrored transforms).
fn refine_support_top_y_in_xz(
    scene: &SceneGraph,
    node_idx: usize,
    world_mats: &[Mat4],
    xz_rect: [f64; 4],
    target_min_y: f64,
    max_support_y: f64,
) -> Option<(f64, f64)> {
    let mut tris = Vec::new();
    let mut signs = Vec::new();
    append_single_node_triangles_with_signs(
        scene,
        node_idx,
        world_mats,
        MAX_SUPPORT_REFINE_TRIS,
        &mut tris,
        Some(&mut signs),
    );
    let [min_x, max_x, min_z, max_z] = xz_rect;
    let mut best_y = f64::NEG_INFINITY;
    let mut total_area = 0.0f64;
    let mut tol_clip_y = f64::NEG_INFINITY;
    let mut tol_clip_area = 0.0f64;
    for (tri, &sign) in tris.iter().zip(signs.iter()) {
        if tri.aabb.max[0] < min_x - 1e-6
            || tri.aabb.min[0] > max_x + 1e-6
            || tri.aabb.max[2] < min_z - 1e-6
            || tri.aabb.min[2] > max_z + 1e-6
            || tri.aabb.min[1] > max_support_y
        {
            continue;
        }
        let n = v_cross(v_sub(tri.v[1], tri.v[0]), v_sub(tri.v[2], tri.v[0]));
        let len = v_dot(n, n).sqrt();
        if len <= 1e-12 || (sign * n[1] / len) < 0.5 {
            continue;
        }
        let (clipped, is_tol_clip) = if tri.aabb.max[1] <= max_support_y {
            (clip_tri_to_xz_rect(tri.v, xz_rect, None), false)
        } else {
            // Check whether the portion inside the XZ footprint actually crosses max_support_y;
            // if so (e.g. a sloped ramp slicing through target_min_y), clip to target_min_y for
            // an exact zero-gap contact datum, reserving the tolerance-band clip as a fallback
            // when no triangle crosses below target_min_y (so an adjacent upper-ramp triangle
            // starting at target_min_y doesn't artificially shift contact to target_min_y + tol).
            match clip_tri_to_xz_rect(tri.v, xz_rect, None) {
                Some((cy, area)) if cy <= max_support_y => (Some((cy, area)), false),
                Some(_) => match clip_tri_to_xz_rect(tri.v, xz_rect, Some(target_min_y)) {
                    Some(hit) => (Some(hit), false),
                    None => (clip_tri_to_xz_rect(tri.v, xz_rect, Some(max_support_y)), true),
                },
                None => (None, false),
            }
        };
        let Some((cy, area)) = clipped else {
            continue;
        };
        if cy <= max_support_y {
            if is_tol_clip {
                if cy > tol_clip_y {
                    tol_clip_y = cy;
                }
                tol_clip_area += area;
            } else {
                if cy > best_y {
                    best_y = cy;
                }
                total_area += area;
            }
        }
    }
    if best_y.is_finite() && (!tol_clip_y.is_finite() || best_y >= target_min_y - 1e-9) {
        Some((best_y, total_area))
    } else if tol_clip_y.is_finite() {
        Some((tol_clip_y, tol_clip_area))
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Exact 3D triangle-to-triangle distance & intersection (f64)
// ---------------------------------------------------------------------------

/// Closest point on triangle `(a, b, c)` to point `p` (Ericson, RTCD §5.1.5).
fn closest_point_on_triangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3) -> Vec3 {
    let ab = v_sub(b, a);
    let ac = v_sub(c, a);
    let ap = v_sub(p, a);
    let d1 = v_dot(ab, ap);
    let d2 = v_dot(ac, ap);
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }

    let bp = v_sub(p, b);
    let d3 = v_dot(ab, bp);
    let d4 = v_dot(ac, bp);
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }

    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        let denom = d1 - d3;
        let v = if denom.abs() > 1e-30 { d1 / denom } else { 0.0 };
        return v_add(a, v_scale(ab, v));
    }

    let cp = v_sub(p, c);
    let d5 = v_dot(ab, cp);
    let d6 = v_dot(ac, cp);
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }

    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        let denom = d2 - d6;
        let w = if denom.abs() > 1e-30 { d2 / denom } else { 0.0 };
        return v_add(a, v_scale(ac, w));
    }

    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0 {
        let denom = (d4 - d3) + (d5 - d6);
        let w = if denom.abs() > 1e-30 { (d4 - d3) / denom } else { 0.0 };
        return v_add(b, v_scale(v_sub(c, b), w));
    }

    let sum = va + vb + vc;
    let deg_thresh = (1e-24 * v_dot(ab, ab) * v_dot(ac, ac)).max(1e-30);
    if va < 0.0 || vb < 0.0 || vc < 0.0 || sum <= deg_thresh {
        // Degenerate or near-collinear triangle: fall back to closest of the 3 edges.
        let (c0, _) = closest_points_segment_segment(a, b, p, p);
        let (c1, _) = closest_points_segment_segment(b, c, p, p);
        let (c2, _) = closest_points_segment_segment(c, a, p, p);
        let d_ab = v_dist_sq(c0, p);
        let d_bc = v_dist_sq(c1, p);
        let d_ca = v_dist_sq(c2, p);
        return if d_ab <= d_bc && d_ab <= d_ca {
            c0
        } else if d_bc <= d_ca {
            c1
        } else {
            c2
        };
    }
    let denom = 1.0 / sum;
    let v = vb * denom;
    let w = vc * denom;
    v_add(a, v_add(v_scale(ab, v), v_scale(ac, w)))
}

/// Closest points `(c1, c2)` between segments `[p1, q1]` and `[p2, q2]` (Ericson, RTCD §5.1.9).
fn closest_points_segment_segment(p1: Vec3, q1: Vec3, p2: Vec3, q2: Vec3) -> (Vec3, Vec3) {
    const EPS: f64 = 1e-24;
    let d1 = v_sub(q1, p1);
    let d2 = v_sub(q2, p2);
    let r = v_sub(p1, p2);
    let a = v_dot(d1, d1);
    let e = v_dot(d2, d2);
    let f = v_dot(d2, r);

    let (s, t) = if a <= EPS && e <= EPS {
        (0.0, 0.0)
    } else if a <= EPS {
        (0.0, (f / e).clamp(0.0, 1.0))
    } else {
        let c = v_dot(d1, r);
        if e <= EPS {
            ((-c / a).clamp(0.0, 1.0), 0.0)
        } else {
            let b = v_dot(d1, d2);
            let denom = a * e - b * b;
            let mut s = if denom > EPS * a * e + 1e-30 {
                ((b * f - c * e) / denom).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let mut t = (b * s + f) / e;
            if t < 0.0 {
                t = 0.0;
                s = (-c / a).clamp(0.0, 1.0);
            } else if t > 1.0 {
                t = 1.0;
                s = ((b - c) / a).clamp(0.0, 1.0);
            }
            (s, t)
        }
    };

    (v_add(p1, v_scale(d1, s)), v_add(p2, v_scale(d2, t)))
}

/// Möller–Trumbore segment `[p0, p1]` vs triangle `(a, b, c)` intersection check.
fn segment_intersects_triangle(p0: Vec3, p1: Vec3, a: Vec3, b: Vec3, c: Vec3) -> Option<Vec3> {
    const EPS: f64 = 1e-12;
    let dir = v_sub(p1, p0);
    let e1 = v_sub(b, a);
    let e2 = v_sub(c, a);
    let h = v_cross(dir, e2);
    let det = v_dot(e1, h);
    let scale = v_dot(dir, dir).sqrt() * v_dot(e1, e1).sqrt() * v_dot(e2, e2).sqrt();
    if !scale.is_finite() || scale <= 1e-30 || det.abs() <= 1e-12 * scale {
        return None;
    }
    let inv_det = 1.0 / det;
    let s = v_sub(p0, a);
    let u = inv_det * v_dot(s, h);
    if !(-EPS..=1.0 + EPS).contains(&u) {
        return None;
    }
    let q = v_cross(s, e1);
    let v = inv_det * v_dot(dir, q);
    if v < -EPS || u + v > 1.0 + EPS {
        return None;
    }
    let t = inv_det * v_dot(e2, q);
    if (-EPS..=1.0 + EPS).contains(&t) {
        let tc = t.clamp(0.0, 1.0);
        Some(v_add(p0, v_scale(dir, tc)))
    } else {
        None
    }
}

#[inline]
fn cross2(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn point_in_tri_2d(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    let area2 = cross2(a, b, c).abs();
    if area2 <= 1e-24 {
        return false;
    }
    let min_x = a[0].min(b[0]).min(c[0]);
    let max_x = a[0].max(b[0]).max(c[0]);
    let min_y = a[1].min(b[1]).min(c[1]);
    let max_y = a[1].max(b[1]).max(c[1]);
    let max_edge = (max_x - min_x).max(max_y - min_y).max(1.0);
    let pad = 1e-12 * max_edge;
    if p[0] < min_x - pad || p[0] > max_x + pad || p[1] < min_y - pad || p[1] > max_y + pad {
        return false;
    }
    let eps = 1e-12 * area2;
    let d1 = cross2(a, b, p);
    let d2 = cross2(b, c, p);
    let d3 = cross2(c, a, p);
    let has_neg = d1 < -eps || d2 < -eps || d3 < -eps;
    let has_pos = d1 > eps || d2 > eps || d3 > eps;
    !(has_neg && has_pos)
}

fn segments_intersect_2d_param(
    a0: [f64; 2],
    a1: [f64; 2],
    b0: [f64; 2],
    b1: [f64; 2],
) -> Option<f64> {
    const EPS: f64 = 1e-12;
    let r = [a1[0] - a0[0], a1[1] - a0[1]];
    let s = [b1[0] - b0[0], b1[1] - b0[1]];
    let rxs = r[0] * s[1] - r[1] * s[0];
    let qmp = [b0[0] - a0[0], b0[1] - a0[1]];
    let scale = (r[0] * r[0] + r[1] * r[1]).sqrt() * (s[0] * s[0] + s[1] * s[1]).sqrt();
    if scale <= 1e-24 {
        return None;
    }
    if rxs.abs() > EPS * scale {
        let t = (qmp[0] * s[1] - qmp[1] * s[0]) / rxs;
        let u = (qmp[0] * r[1] - qmp[1] * r[0]) / rxs;
        if (-EPS..=1.0 + EPS).contains(&t) && (-EPS..=1.0 + EPS).contains(&u) {
            return Some(t.clamp(0.0, 1.0));
        }
        return None;
    }
    // Collinear overlap check
    let qpxr = qmp[0] * r[1] - qmp[1] * r[0];
    let rr = r[0] * r[0] + r[1] * r[1];
    if qpxr.abs() <= EPS * rr.max(scale) && rr > 1e-24 {
        let t0 = (qmp[0] * r[0] + qmp[1] * r[1]) / rr;
        let t1 = t0 + (s[0] * r[0] + s[1] * r[1]) / rr;
        let lo = t0.min(t1).max(0.0);
        let hi = t0.max(t1).min(1.0);
        if lo <= hi + EPS {
            return Some(0.5 * (lo + hi).clamp(0.0, 2.0));
        }
    }
    None
}

/// Checks whether two 3D triangles intersect (edge-pierce or coplanar overlap), returning a
/// shared world-space witness point when they do.
fn triangles_intersect(t1: &[Vec3; 3], t2: &[Vec3; 3]) -> Option<Vec3> {
    if aabb_aabb_dist_sq(&Aabb64::from_tri(t1), &Aabb64::from_tri(t2)) > 1e-18 {
        return None;
    }
    const EDGES: [(usize, usize); 3] = [(0, 1), (1, 2), (2, 0)];
    for &(i, j) in &EDGES {
        if let Some(p) = segment_intersects_triangle(t1[i], t1[j], t2[0], t2[1], t2[2]) {
            return Some(p);
        }
    }
    for &(i, j) in &EDGES {
        if let Some(p) = segment_intersects_triangle(t2[i], t2[j], t1[0], t1[1], t1[2]) {
            return Some(p);
        }
    }

    // Coplanar overlap check
    let n1 = v_cross(v_sub(t1[1], t1[0]), v_sub(t1[2], t1[0]));
    let n2 = v_cross(v_sub(t2[1], t2[0]), v_sub(t2[2], t2[0]));
    let l1 = v_dot(n1, n1).sqrt();
    let l2 = v_dot(n2, n2).sqrt();
    if l1 > 1e-18 && l2 > 1e-18 {
        let u1 = v_scale(n1, 1.0 / l1);
        let u2 = v_scale(n2, 1.0 / l2);
        let sin_angle = v_dot(v_cross(u1, u2), v_cross(u1, u2)).sqrt();
        if sin_angle <= 1e-7 {
            let max_plane_dist =
                t2.iter().map(|&p| v_dot(v_sub(p, t1[0]), u1).abs()).fold(0.0f64, f64::max);
            if max_plane_dist <= 1e-9 {
                let (ax, ay) = if u1[0].abs() >= u1[1].abs() && u1[0].abs() >= u1[2].abs() {
                    (1, 2)
                } else if u1[1].abs() >= u1[2].abs() {
                    (0, 2)
                } else {
                    (0, 1)
                };
                let proj = |p: Vec3| [p[ax], p[ay]];
                let a = [proj(t1[0]), proj(t1[1]), proj(t1[2])];
                let b = [proj(t2[0]), proj(t2[1]), proj(t2[2])];
                for k in 0..3 {
                    if point_in_tri_2d(a[k], b[0], b[1], b[2]) {
                        return Some(t1[k]);
                    }
                }
                for k in 0..3 {
                    if point_in_tri_2d(b[k], a[0], a[1], a[2]) {
                        return Some(t2[k]);
                    }
                }
                for &(i0, i1) in &EDGES {
                    for &(j0, j1) in &EDGES {
                        if let Some(t) = segments_intersect_2d_param(a[i0], a[i1], b[j0], b[j1]) {
                            return Some(v_add(t1[i0], v_scale(v_sub(t1[i1], t1[i0]), t)));
                        }
                    }
                }
            }
        }
    }
    None
}

/// Exact minimum squared distance, closest world points `(p1, p2)`, and intersection flag between
/// two 3D triangles.
fn tri_tri_closest_points(t1: &[Vec3; 3], t2: &[Vec3; 3]) -> (f64, Vec3, Vec3, bool) {
    if let Some(witness) = triangles_intersect(t1, t2) {
        return (0.0, witness, witness, true);
    }

    let mut best_sq = f64::INFINITY;
    let mut best_p1 = t1[0];
    let mut best_p2 = t2[0];

    let mut consider = |p1: Vec3, p2: Vec3| {
        let d2 = v_dist_sq(p1, p2);
        if d2 < best_sq {
            best_sq = d2;
            best_p1 = p1;
            best_p2 = p2;
        }
    };

    // 6 vertex-to-opposite-triangle pairs
    for &p in t1 {
        let q = closest_point_on_triangle(p, t2[0], t2[1], t2[2]);
        consider(p, q);
    }
    for &q in t2 {
        let p = closest_point_on_triangle(q, t1[0], t1[1], t1[2]);
        consider(p, q);
    }

    // 9 edge-to-edge pairs
    const EDGES: [(usize, usize); 3] = [(0, 1), (1, 2), (2, 0)];
    for &(i0, i1) in &EDGES {
        for &(j0, j1) in &EDGES {
            let (p, q) = closest_points_segment_segment(t1[i0], t1[i1], t2[j0], t2[j1]);
            consider(p, q);
        }
    }

    let intersecting = best_sq <= 1e-22;
    (if intersecting { 0.0 } else { best_sq }, best_p1, best_p2, intersecting)
}

// ---------------------------------------------------------------------------
// Iterative AABB BVH & best-first min-distance query
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct BvhTri {
    v: [Vec3; 3],
    aabb: Aabb64,
    centroid: Vec3,
}

impl BvhTri {
    fn new(v: [Vec3; 3]) -> Self {
        let aabb = Aabb64::from_tri(&v);
        let centroid = [
            (v[0][0] + v[1][0] + v[2][0]) / 3.0,
            (v[0][1] + v[1][1] + v[2][1]) / 3.0,
            (v[0][2] + v[1][2] + v[2][2]) / 3.0,
        ];
        Self { v, aabb, centroid }
    }
}

#[derive(Debug, Clone, Copy)]
struct BvhNode {
    aabb: Aabb64,
    left: u32,
    right: u32,
    start: u32,
    count: u32,
}

impl BvhNode {
    #[inline]
    fn is_leaf(&self) -> bool {
        self.count > 0
    }
}

struct Bvh {
    tris: Vec<BvhTri>,
    nodes: Vec<BvhNode>,
}

impl Bvh {
    fn build(mut tris: Vec<BvhTri>) -> Self {
        if tris.is_empty() {
            return Self { tris, nodes: Vec::new() };
        }
        let n = tris.len();
        let mut nodes = Vec::with_capacity((2 * n / BVH_LEAF_SIZE).max(4));
        nodes.push(BvhNode { aabb: Aabb64::empty(), left: 0, right: 0, start: 0, count: n as u32 });

        let mut stack: Vec<(usize, usize, usize, usize)> = vec![(0, 0, n, 0)];
        while let Some((node_idx, start, end, depth)) = stack.pop() {
            let mut bounds = Aabb64::empty();
            let mut centroids = Aabb64::empty();
            for tri in &tris[start..end] {
                bounds.union(&tri.aabb);
                centroids.include_point(tri.centroid);
            }
            let count = end - start;
            if count <= BVH_LEAF_SIZE || depth >= BVH_MAX_DEPTH {
                nodes[node_idx] = BvhNode {
                    aabb: bounds,
                    left: 0,
                    right: 0,
                    start: start as u32,
                    count: count as u32,
                };
                continue;
            }
            let axis = centroids.longest_axis();
            if centroids.extent(axis) <= 1e-15 {
                nodes[node_idx] = BvhNode {
                    aabb: bounds,
                    left: 0,
                    right: 0,
                    start: start as u32,
                    count: count as u32,
                };
                continue;
            }
            let rel_mid = count / 2;
            tris[start..end].select_nth_unstable_by(rel_mid, |a, b| {
                a.centroid[axis].total_cmp(&b.centroid[axis])
            });
            let mid = start + rel_mid;

            let left_idx = nodes.len();
            nodes.push(BvhNode {
                aabb: Aabb64::empty(),
                left: 0,
                right: 0,
                start: start as u32,
                count: (mid - start) as u32,
            });
            let right_idx = nodes.len();
            nodes.push(BvhNode {
                aabb: Aabb64::empty(),
                left: 0,
                right: 0,
                start: mid as u32,
                count: (end - mid) as u32,
            });
            nodes[node_idx] = BvhNode {
                aabb: bounds,
                left: left_idx as u32,
                right: right_idx as u32,
                start: 0,
                count: 0,
            };
            stack.push((right_idx, mid, end, depth + 1));
            stack.push((left_idx, start, mid, depth + 1));
        }

        Self { tris, nodes }
    }
}

#[derive(Debug, Clone, Copy)]
struct HeapPair {
    lb_sq: f64,
    a: u32,
    b: u32,
}

impl PartialEq for HeapPair {
    fn eq(&self, other: &Self) -> bool {
        self.lb_sq.to_bits() == other.lb_sq.to_bits() && self.a == other.a && self.b == other.b
    }
}

impl Eq for HeapPair {}

impl PartialOrd for HeapPair {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for HeapPair {
    fn cmp(&self, other: &Self) -> Ordering {
        // Min-heap by lower bound, deterministic tie-breaking by node indices.
        other
            .lb_sq
            .total_cmp(&self.lb_sq)
            .then_with(|| other.a.cmp(&self.a))
            .then_with(|| other.b.cmp(&self.b))
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_surface_clearance_bvhs(
    bvh_a: &Bvh,
    total_from: usize,
    from_truncated: bool,
    bvh_b: &Bvh,
    total_to: usize,
    to_truncated: bool,
    aabb_lower_bound: f64,
    opts: MeasureOptions,
) -> Option<SurfaceClearanceReport> {
    if bvh_a.nodes.is_empty() || bvh_b.nodes.is_empty() {
        return None;
    }

    let max_tests = opts.max_tri_pair_tests;
    let max_heap = max_tests.saturating_mul(4).clamp(4096, 2_000_000);
    let mut best_sq = f64::INFINITY;
    let mut best_p1 = bvh_a.tris[0].v[0];
    let mut best_p2 = bvh_b.tris[0].v[0];
    let mut best_intersecting = false;
    let mut pair_tests = 0usize;
    let mut budget_exhausted = false;

    if max_tests == 0 {
        let d2 = v_dist_sq(best_p1, best_p2);
        let intersecting = d2 <= 1e-22;
        let dist = if intersecting { 0.0 } else { clean_zero(d2.sqrt()) };
        return Some(SurfaceClearanceReport {
            distance: dist,
            aabb_lower_bound: clean_zero(aabb_lower_bound),
            point_on_from: clean_vec3(best_p1),
            point_on_to: clean_vec3(best_p2),
            delta: clean_vec3(v_sub(best_p2, best_p1)),
            touching: dist <= opts.tolerance,
            intersecting,
            exact: intersecting,
            truncated: true,
            triangles_from: total_from,
            triangles_to: total_to,
            pair_tests: 0,
        });
    }

    let mut heap = BinaryHeap::new();
    let root_lb = aabb_aabb_dist_sq(&bvh_a.nodes[0].aabb, &bvh_b.nodes[0].aabb);
    heap.push(HeapPair { lb_sq: root_lb, a: 0, b: 0 });

    while let Some(item) = heap.pop() {
        if item.lb_sq >= best_sq || best_intersecting {
            break;
        }
        let na = bvh_a.nodes[item.a as usize];
        let nb = bvh_b.nodes[item.b as usize];
        if na.is_leaf() && nb.is_leaf() {
            let sa = na.start as usize;
            let ea = sa + na.count as usize;
            let sb = nb.start as usize;
            let eb = sb + nb.count as usize;
            'leaf: for ta in &bvh_a.tris[sa..ea] {
                for tb in &bvh_b.tris[sb..eb] {
                    if pair_tests >= max_tests {
                        budget_exhausted = true;
                        break 'leaf;
                    }
                    pair_tests += 1;
                    if aabb_aabb_dist_sq(&ta.aabb, &tb.aabb) >= best_sq {
                        continue;
                    }
                    let (d2, p1, p2, hit) = tri_tri_closest_points(&ta.v, &tb.v);
                    if d2 < best_sq || (hit && !best_intersecting) {
                        best_sq = d2;
                        best_p1 = p1;
                        best_p2 = p2;
                        best_intersecting = hit;
                        if hit {
                            break 'leaf;
                        }
                    }
                }
            }
            if budget_exhausted || best_intersecting {
                break;
            }
        } else {
            if heap.len() + 2 > max_heap {
                budget_exhausted = true;
                break;
            }
            let split_a = !na.is_leaf()
                && (nb.is_leaf() || na.aabb.surface_measure() >= nb.aabb.surface_measure());
            if split_a {
                for child in [na.left, na.right] {
                    let lb = aabb_aabb_dist_sq(&bvh_a.nodes[child as usize].aabb, &nb.aabb);
                    if lb < best_sq {
                        heap.push(HeapPair { lb_sq: lb, a: child, b: item.b });
                    }
                }
            } else {
                for child in [nb.left, nb.right] {
                    let lb = aabb_aabb_dist_sq(&na.aabb, &bvh_b.nodes[child as usize].aabb);
                    if lb < best_sq {
                        heap.push(HeapPair { lb_sq: lb, a: item.a, b: child });
                    }
                }
            }
        }
    }

    if !best_sq.is_finite() {
        best_sq = v_dist_sq(best_p1, best_p2);
    }
    let truncated = from_truncated || to_truncated || budget_exhausted;
    let distance = if best_intersecting { 0.0 } else { clean_zero(best_sq.sqrt()) };
    Some(SurfaceClearanceReport {
        distance,
        aabb_lower_bound: clean_zero(aabb_lower_bound),
        point_on_from: clean_vec3(best_p1),
        point_on_to: clean_vec3(best_p2),
        delta: clean_vec3(v_sub(best_p2, best_p1)),
        touching: distance <= opts.tolerance,
        intersecting: best_intersecting,
        exact: !truncated || best_intersecting,
        truncated,
        triangles_from: total_from,
        triangles_to: total_to,
        pair_tests,
    })
}

#[allow(clippy::too_many_arguments)]
fn compute_surface_clearance(
    tris_from: Vec<BvhTri>,
    total_from: usize,
    from_truncated: bool,
    tris_to: Vec<BvhTri>,
    total_to: usize,
    to_truncated: bool,
    aabb_lower_bound: f64,
    opts: MeasureOptions,
) -> Option<SurfaceClearanceReport> {
    if tris_from.is_empty() || tris_to.is_empty() {
        return None;
    }
    let bvh_a = Bvh::build(tris_from);
    let bvh_b = Bvh::build(tris_to);
    compute_surface_clearance_bvhs(
        &bvh_a,
        total_from,
        from_truncated,
        &bvh_b,
        total_to,
        to_truncated,
        aabb_lower_bound,
        opts,
    )
}

// ---------------------------------------------------------------------------
// Pairwise AABB & datum alignment helpers
// ---------------------------------------------------------------------------

fn compute_aabb_gap(a: &AabbSummary, b: &AabbSummary, tolerance: f64) -> AabbGapReport {
    let dx = clean_zero((a.min[0] - b.max[0]).max(b.min[0] - a.max[0]));
    let dy = clean_zero((a.min[1] - b.max[1]).max(b.min[1] - a.max[1]));
    let dz = clean_zero((a.min[2] - b.max[2]).max(b.min[2] - a.max[2]));
    let sx = dx.max(0.0);
    let sy = dy.max(0.0);
    let sz = dz.max(0.0);
    let euclidean = clean_zero((sx * sx + sy * sy + sz * sz).sqrt());
    let overlapping = dx < 0.0 && dy < 0.0 && dz < 0.0;
    let touching = !overlapping && euclidean <= tolerance;
    let overlap_size = clean_vec3([(-dx).max(0.0), (-dy).max(0.0), (-dz).max(0.0)]);
    let overlap_volume = clean_zero(overlap_size[0] * overlap_size[1] * overlap_size[2]);
    let center_delta = clean_vec3(v_sub(b.center, a.center));
    let center_distance = clean_zero(v_dot(center_delta, center_delta).sqrt());
    AabbGapReport {
        dx,
        dy,
        dz,
        euclidean,
        overlapping,
        touching,
        overlap_size,
        overlap_volume,
        center_delta,
        center_distance,
    }
}

fn compute_alignment(a: &AabbSummary, b: &AabbSummary, tolerance: f64) -> DatumAlignmentReport {
    let tolerance = clean_zero(tolerance);
    let bottom_delta = clean_zero(b.min[1] - a.min[1]);
    let top_delta = clean_zero(b.max[1] - a.max[1]);
    let center_y_delta = clean_zero(b.center[1] - a.center[1]);
    let height_delta = clean_zero(b.size[1] - a.size[1]);
    DatumAlignmentReport {
        bottom_delta,
        top_delta,
        center_y_delta,
        height_delta,
        bottom_aligned: bottom_delta.abs() <= tolerance,
        head_datum_aligned: top_delta.abs() <= tolerance,
        center_y_aligned: center_y_delta.abs() <= tolerance,
        tolerance,
    }
}

// ---------------------------------------------------------------------------
// Node lookup (exact -> case-insensitive -> #index -> unique substring)
// ---------------------------------------------------------------------------

const MAX_LEVENSHTEIN_CHARS: usize = 128;
const MAX_SCORED_SUGGESTION_NAMES: usize = 4096;

/// Bounded Levenshtein edit distance (capped at 128 chars per input), returning `max_dist` as
/// soon as the distance is proven to be `>= max_dist`.
pub(crate) fn levenshtein_bounded(a: &str, b: &str, max_dist: usize) -> usize {
    if max_dist == 0 {
        return 0;
    }
    let ac: Vec<char> = a.chars().take(MAX_LEVENSHTEIN_CHARS).collect();
    let bc: Vec<char> = b.chars().take(MAX_LEVENSHTEIN_CHARS).collect();
    if ac.len().abs_diff(bc.len()) >= max_dist {
        return max_dist;
    }
    if ac.is_empty() {
        return bc.len().min(max_dist);
    }
    if bc.is_empty() {
        return ac.len().min(max_dist);
    }
    let mut dp: Vec<usize> = (0..=bc.len()).collect();
    for (i, &ca) in ac.iter().enumerate() {
        let mut prev = dp[0];
        dp[0] = i + 1;
        let mut row_min = dp[0];
        for (j, &cb) in bc.iter().enumerate() {
            let tmp = dp[j + 1];
            let val = if ca == cb { prev } else { 1 + prev.min(dp[j + 1]).min(dp[j]) };
            dp[j + 1] = val;
            if val < row_min {
                row_min = val;
            }
            prev = tmp;
        }
        if row_min >= max_dist {
            return max_dist;
        }
    }
    dp[bc.len()].min(max_dist)
}

fn format_candidates(scene: &SceneGraph, indices: &[usize], limit: usize) -> String {
    let mut parts: Vec<String> = indices
        .iter()
        .take(limit)
        .map(|&i| format!("#{} {:?}", i, display_node_name(scene, i)))
        .collect();
    if indices.len() > limit {
        parts.push(format!("... (+{} more)", indices.len() - limit));
    }
    parts.join(", ")
}

/// Resolves a node selector string to a node index in `scene`.
///
/// Lookup priority:
/// 1. Explicit `#<index>` (e.g. `#0`, `#12`).
/// 2. Exact case-sensitive node name match.
/// 3. Exact case-insensitive node name match.
/// 4. Unique case-insensitive substring match.
pub fn resolve_node_target(scene: &SceneGraph, target: &str) -> Result<usize, String> {
    let q = target.trim();
    let count = scene_node_count(scene);
    if count == 0 {
        return Err(format!("Node {:?} not found: scene has 0 nodes.", target));
    }
    if q.is_empty() {
        return Err("Node target must not be empty. Pass a node name or #<index>.".to_string());
    }
    if let Some(rest) = q.strip_prefix('#') {
        if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            let idx = rest
                .parse::<usize>()
                .map_err(|_| format!("Node index {:?} is out of range.", q))?;
            if idx < count {
                return Ok(idx);
            }
            return Err(format!(
                "Node index #{} out of range (scene has {} node{}, valid: #0..#{}).",
                idx,
                count,
                if count == 1 { "" } else { "s" },
                count - 1
            ));
        }
    }

    let exact: Vec<usize> = (0..count).filter(|&i| raw_node_name(scene, i) == q).collect();
    if exact.len() == 1 {
        return Ok(exact[0]);
    }
    if exact.len() > 1 {
        return Err(format!(
            "Ambiguous node target {:?} ({} exact matches: {}). Disambiguate using #<index>.",
            q,
            exact.len(),
            format_candidates(scene, &exact, 10)
        ));
    }

    let q_lower = q.to_ascii_lowercase();
    let ci_exact: Vec<usize> =
        (0..count).filter(|&i| raw_node_name(scene, i).to_ascii_lowercase() == q_lower).collect();
    if ci_exact.len() == 1 {
        return Ok(ci_exact[0]);
    }
    if ci_exact.len() > 1 {
        return Err(format!(
            "Ambiguous node target {:?} ({} case-insensitive matches: {}). Disambiguate using #<index>.",
            q,
            ci_exact.len(),
            format_candidates(scene, &ci_exact, 10)
        ));
    }

    let substr: Vec<usize> = (0..count)
        .filter(|&i| {
            let n = raw_node_name(scene, i);
            !n.is_empty() && n.to_ascii_lowercase().contains(&q_lower)
        })
        .collect();
    if substr.len() == 1 {
        return Ok(substr[0]);
    }
    if substr.len() > 1 {
        return Err(format!(
            "Ambiguous node target {:?} ({} substring matches: {}). Provide a more specific name or #<index>.",
            q,
            substr.len(),
            format_candidates(scene, &substr, 10)
        ));
    }

    // Closest up to 10 available named nodes (bounded length + unique-name cap + distance pruning).
    let q_char_len = q_lower.chars().take(MAX_LEVENSHTEIN_CHARS).count();
    let mut seen_names: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut top: Vec<(usize, usize)> = Vec::with_capacity(11);
    for i in 0..count {
        let n = raw_node_name(scene, i);
        if n.is_empty() {
            continue;
        }
        let n_lower: String =
            n.chars().take(MAX_LEVENSHTEIN_CHARS).collect::<String>().to_ascii_lowercase();
        if !seen_names.insert(n_lower.clone()) {
            continue;
        }
        let max_dist = if top.len() >= 10 { top[9].0 } else { usize::MAX };
        let n_char_len = n_lower.chars().count();
        if n_char_len.abs_diff(q_char_len) < max_dist {
            let d = levenshtein_bounded(&q_lower, &n_lower, max_dist);
            if top.len() < 10 || d < top[9].0 {
                top.push((d, i));
                top.sort_unstable();
                top.truncate(10);
            }
        }
        if seen_names.len() >= MAX_SCORED_SUGGESTION_NAMES {
            break;
        }
    }
    if top.is_empty() {
        Err(format!(
            "Node {:?} not found. Scene has {} unnamed node(s); select by #<index> (#0..#{}).",
            q,
            count,
            count - 1
        ))
    } else {
        let suggestions: Vec<usize> = top.into_iter().map(|(_, i)| i).collect();
        Err(format!(
            "Node {:?} not found. Closest available nodes: {}.",
            q,
            format_candidates(scene, &suggestions, 10)
        ))
    }
}

// ---------------------------------------------------------------------------
// Public measurement API
// ---------------------------------------------------------------------------

fn measure_pair_indexed(
    index: &SceneIndex<'_>,
    from_idx: usize,
    to_idx: usize,
    opts: MeasureOptions,
) -> PairMeasurement {
    let from = index.summarize_node(from_idx, opts);
    let to = index.summarize_node(to_idx, opts);
    let (aabb_gap, alignment, surface_clearance) = match (&from.aabb, &to.aabb) {
        (Some(fa), Some(ta)) => {
            let gap = compute_aabb_gap(fa, ta, opts.tolerance);
            let align = compute_alignment(fa, ta, opts.tolerance);
            let clearance = if opts.aabb_only || from.triangle_count == 0 || to.triangle_count == 0
            {
                None
            } else {
                let (tf, tot_f, trunc_f) = index.collect_world_triangles(from_idx, opts);
                let (tt, tot_t, trunc_t) = index.collect_world_triangles(to_idx, opts);
                compute_surface_clearance(
                    tf,
                    tot_f,
                    trunc_f,
                    tt,
                    tot_t,
                    trunc_t,
                    gap.euclidean,
                    opts,
                )
            };
            (Some(gap), Some(align), clearance)
        }
        _ => (None, None, None),
    };
    PairMeasurement { from, to, aabb_gap, surface_clearance, alignment }
}

/// Measures world-space AABB gap, exact BVH triangle-to-triangle surface clearance, elevation
/// datum alignment, and grounding for a pair of nodes (`from`, `to`).
pub fn measure_node_pair(
    scene: &SceneGraph,
    from: &str,
    to: &str,
    opts: MeasureOptions,
) -> Result<PairMeasurement, String> {
    let opts = opts.sanitized();
    let from_idx = resolve_node_target(scene, from)?;
    let to_idx = resolve_node_target(scene, to)?;
    let index = SceneIndex::build(scene);
    Ok(measure_pair_indexed(&index, from_idx, to_idx, opts))
}

/// Measures a batch of `(from, to)` pairs while indexing the scene hierarchy only once.
pub fn measure_node_pairs_batch(
    scene: &SceneGraph,
    pairs: &[(String, String)],
    opts: MeasureOptions,
) -> Result<Vec<PairMeasurement>, String> {
    if pairs.len() > MAX_BATCH_PAIRS {
        return Err(format!(
            "Too many measurement pairs ({}, maximum {}).",
            pairs.len(),
            MAX_BATCH_PAIRS
        ));
    }
    let opts = opts.sanitized();
    let resolved: Vec<(usize, usize)> = pairs
        .iter()
        .map(|(f, t)| Ok((resolve_node_target(scene, f)?, resolve_node_target(scene, t)?)))
        .collect::<Result<_, String>>()?;
    let index = SceneIndex::build(scene);
    Ok(resolved.into_iter().map(|(f, t)| measure_pair_indexed(&index, f, t, opts)).collect())
}

/// Summarizes a single node (AABB + grounding) and optionally returns the top `nearest_k` nearest
/// non-overlapping-hierarchy geometry-bearing named nodes.
pub fn measure_node(
    scene: &SceneGraph,
    target: &str,
    nearest_k: usize,
    opts: MeasureOptions,
) -> Result<SingleNodeMeasurement, String> {
    let opts = opts.sanitized();
    let target_idx = resolve_node_target(scene, target)?;
    let index = SceneIndex::build(scene);
    let node = index.summarize_node(target_idx, opts);
    let k = nearest_k.min(MAX_NEAREST_NEIGHBORS);

    let Some(ref target_aabb) = node.aabb else {
        return Ok(SingleNodeMeasurement { node, nearest: Vec::new(), nearest_truncated: false });
    };
    if k == 0 {
        return Ok(SingleNodeMeasurement { node, nearest: Vec::new(), nearest_truncated: false });
    }

    let excluded = index.hierarchy_exclusion_mask(target_idx);
    // Summarize geometry cheaply without grounding first; compute grounding only for the final top-K.
    let mut all_geom: Vec<(bool, NodeMeasureSummary)> = Vec::new();
    let mut has_any_named_geom = false;
    for j in 0..index.count {
        if excluded[j] || index.effective_bounds_ignore[j] {
            continue;
        }
        if !opts.include_hidden && !index.effective_visible[j] {
            continue;
        }
        let summary = index.summarize_node_with_grounding(j, opts, false);
        if !summary.has_geometry {
            continue;
        }
        let is_named = !raw_node_name(scene, j).is_empty();
        if is_named {
            has_any_named_geom = true;
        }
        all_geom.push((is_named, summary));
    }

    let mut candidates: Vec<(NodeMeasureSummary, AabbGapReport, DatumAlignmentReport)> = all_geom
        .into_iter()
        .filter(|(is_named, _)| !has_any_named_geom || *is_named)
        .filter_map(|(_, summary)| {
            let ca = summary.aabb?;
            let gap = compute_aabb_gap(target_aabb, &ca, opts.tolerance);
            let align = compute_alignment(target_aabb, &ca, opts.tolerance);
            Some((summary, gap, align))
        })
        .collect();

    candidates.sort_by(|a, b| {
        a.1.euclidean
            .total_cmp(&b.1.euclidean)
            .then_with(|| {
                let sa = a.1.dx.max(a.1.dy).max(a.1.dz);
                let sb = b.1.dx.max(b.1.dy).max(b.1.dz);
                sa.total_cmp(&sb)
            })
            .then_with(|| a.0.node_index.cmp(&b.0.node_index))
    });

    let mut nearest = Vec::new();
    let mut nearest_truncated = false;
    if opts.aabb_only || node.triangle_count == 0 {
        for (summary, gap, align) in candidates.into_iter().take(k) {
            nearest.push(NearestNeighborEntry {
                node: summary,
                aabb_gap: gap,
                surface_clearance: None,
                alignment: align,
            });
        }
    } else {
        // Because `aabb_gap.euclidean <= surface_clearance.distance`, scanning in ascending AABB
        // order and stopping once `gap.euclidean > kth_best_surface_dist` yields the exact top-K
        // with deterministic tie-breaking on equal distances. Build the target BVH once.
        let (target_tris, target_total, target_trunc) =
            index.collect_world_triangles(target_idx, opts);
        let bvh_target = Bvh::build(target_tris);
        let eval_cap = k.saturating_mul(8).max(32);
        let mut evaluated: Vec<NearestNeighborEntry> = Vec::new();
        let mut iter = candidates.into_iter();
        let mut eval_count = 0usize;
        for (summary, gap, align) in iter.by_ref() {
            if evaluated.len() >= k {
                let kth_dist = evaluated[k - 1]
                    .surface_clearance
                    .map(|c| c.distance)
                    .unwrap_or(evaluated[k - 1].aabb_gap.euclidean);
                if gap.euclidean > kth_dist {
                    break;
                }
            }
            if eval_count >= eval_cap {
                nearest_truncated = true;
                break;
            }
            eval_count += 1;
            let clearance = if summary.triangle_count > 0 && !bvh_target.nodes.is_empty() {
                let (ct, c_tot, c_trunc) = index.collect_world_triangles(summary.node_index, opts);
                if ct.is_empty() {
                    None
                } else {
                    let bvh_cand = Bvh::build(ct);
                    compute_surface_clearance_bvhs(
                        &bvh_target,
                        target_total,
                        target_trunc,
                        &bvh_cand,
                        c_tot,
                        c_trunc,
                        gap.euclidean,
                        opts,
                    )
                }
            } else {
                None
            };
            evaluated.push(NearestNeighborEntry {
                node: summary,
                aabb_gap: gap,
                surface_clearance: clearance,
                alignment: align,
            });
            evaluated.sort_by(|a, b| {
                let da = a.surface_clearance.map(|c| c.distance).unwrap_or(a.aabb_gap.euclidean);
                let db = b.surface_clearance.map(|c| c.distance).unwrap_or(b.aabb_gap.euclidean);
                da.total_cmp(&db)
                    .then_with(|| a.aabb_gap.euclidean.total_cmp(&b.aabb_gap.euclidean))
                    .then_with(|| a.node.node_index.cmp(&b.node.node_index))
            });
        }
        evaluated.truncate(k);
        nearest = evaluated;
    }

    // Populate grounding only for the final returned top-K neighbors.
    for entry in &mut nearest {
        if let Some(ref a) = entry.node.aabb {
            let a64 = Aabb64 { min: a.min, max: a.max };
            entry.node.grounding = Some(index.compute_grounding(entry.node.node_index, &a64, opts));
        }
    }

    Ok(SingleNodeMeasurement { node, nearest, nearest_truncated })
}

/// Lists all geometry-bearing named nodes (or all geometry-bearing nodes if none are named),
/// sorted deterministically by name then index, with world AABB and grounding summaries.
pub fn measure_all_nodes(scene: &SceneGraph, opts: MeasureOptions) -> NodeListMeasurement {
    let opts = opts.sanitized();
    let index = SceneIndex::build(scene);
    let mut all_geom: Vec<(bool, NodeMeasureSummary)> = Vec::new();
    let mut has_any_named_geom = false;
    for i in 0..index.count {
        if index.effective_bounds_ignore[i] {
            continue;
        }
        if !opts.include_hidden && !index.effective_visible[i] {
            continue;
        }
        let summary = index.summarize_node_with_grounding(i, opts, false);
        if !summary.has_geometry {
            continue;
        }
        let is_named = !raw_node_name(scene, i).is_empty();
        if is_named {
            has_any_named_geom = true;
        }
        all_geom.push((is_named, summary));
    }
    let mut nodes: Vec<NodeMeasureSummary> = all_geom
        .into_iter()
        .filter(|(is_named, _)| !has_any_named_geom || *is_named)
        .map(|(_, mut summary)| {
            if let Some(ref a) = summary.aabb {
                let a64 = Aabb64 { min: a.min, max: a.max };
                summary.grounding = Some(index.compute_grounding(summary.node_index, &a64, opts));
            }
            summary
        })
        .collect();
    nodes.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.node_index.cmp(&b.node_index))
    });
    let geometry_nodes = nodes.len();
    NodeListMeasurement { total_nodes: index.count, geometry_nodes, nodes }
}

// ---------------------------------------------------------------------------
// Human-readable text formatters (CLI)
// ---------------------------------------------------------------------------

fn fmt_v3(v: [f64; 3]) -> String {
    format!("[{:.4}, {:.4}, {:.4}]", v[0], v[1], v[2])
}

fn fmt_grounding_line(g: &GroundingReport) -> String {
    let y0 = if g.grounded_on_y0 {
        format!("grounded on y=0 ({:+.4} m)", g.offset_from_y0)
    } else if g.offset_from_y0 > 0.0 {
        format!("{:+.4} m above y=0", g.offset_from_y0)
    } else {
        format!("{:.4} m below y=0", -g.offset_from_y0)
    };
    match &g.nearest_support_below {
        Some(s) => format!(
            "{}; support #{} {:?} top={:.4} m (gap={:+.4} m, {})",
            y0,
            s.node_index,
            s.name,
            s.support_top_y,
            s.gap,
            if s.contact { "contact" } else { "floating" }
        ),
        None => y0,
    }
}

fn fmt_node_block(label: &str, n: &NodeMeasureSummary) -> String {
    let mut s = format!(
        "{}: #{} {:?} (meshes={}, tris={})\n",
        label, n.node_index, n.name, n.mesh_node_count, n.triangle_count
    );
    if let Some(ref a) = n.aabb {
        s.push_str(&format!(
            "  AABB: min={} max={} size={} center={} m\n",
            fmt_v3(a.min),
            fmt_v3(a.max),
            fmt_v3(a.size),
            fmt_v3(a.center)
        ));
    } else {
        s.push_str("  AABB: <no geometry>\n");
    }
    if let Some(ref g) = n.grounding {
        s.push_str(&format!("  Grounding: {}\n", fmt_grounding_line(g)));
    }
    s
}

/// Formats a [`PairMeasurement`] for terminal display.
pub fn format_pair_measurement_text(m: &PairMeasurement) -> String {
    let mut out = String::new();
    out.push_str(&fmt_node_block("From", &m.from));
    out.push_str(&fmt_node_block("To", &m.to));
    if let Some(ref g) = m.aabb_gap {
        let status = if g.overlapping {
            format!(
                "overlapping (overlap={} m, vol={:.6} m³)",
                fmt_v3(g.overlap_size),
                g.overlap_volume
            )
        } else if g.touching {
            "touching".to_string()
        } else {
            "separated".to_string()
        };
        out.push_str(&format!(
            "AABB Gap: euclidean={:.4} m ({}) dx={:+.4} dy={:+.4} dz={:+.4} m | centerDist={:.4} m delta={}\n",
            g.euclidean, status, g.dx, g.dy, g.dz, g.center_distance, fmt_v3(g.center_delta)
        ));
    }
    if let Some(ref c) = m.surface_clearance {
        let status = if c.intersecting {
            "intersecting"
        } else if c.touching {
            "touching"
        } else {
            "clear"
        };
        let trunc = if c.truncated {
            format!(" [TRUNCATED, lower_bound={:.4} m]", c.aabb_lower_bound)
        } else {
            String::new()
        };
        out.push_str(&format!(
            "Surface Clearance: {:.4} m ({}){} | pFrom={} pTo={} | tests={}\n",
            c.distance,
            status,
            trunc,
            fmt_v3(c.point_on_from),
            fmt_v3(c.point_on_to),
            c.pair_tests
        ));
    }
    if let Some(ref a) = m.alignment {
        out.push_str(&format!(
            "Datum Alignment (tol={:.4} m): bottom={:+.4} m ({}) | top/head={:+.4} m ({}) | centerY={:+.4} m ({}) | height={:+.4} m\n",
            a.tolerance,
            a.bottom_delta,
            if a.bottom_aligned { "aligned" } else { "offset" },
            a.top_delta,
            if a.head_datum_aligned { "aligned" } else { "offset" },
            a.center_y_delta,
            if a.center_y_aligned { "aligned" } else { "offset" },
            a.height_delta
        ));
    }
    out
}

/// Formats a [`SingleNodeMeasurement`] for terminal display.
pub fn format_single_node_text(m: &SingleNodeMeasurement) -> String {
    let mut out = fmt_node_block("Node", &m.node);
    if !m.nearest.is_empty() {
        out.push_str(&format!("Nearest ({}):\n", m.nearest.len()));
        for (rank, entry) in m.nearest.iter().enumerate() {
            let surf = match entry.surface_clearance {
                Some(ref c) => format!(
                    "surface={:.4} m{}",
                    c.distance,
                    if c.intersecting {
                        " [intersecting]"
                    } else if c.truncated {
                        " [truncated]"
                    } else {
                        ""
                    }
                ),
                None => "surface=<skipped>".to_string(),
            };
            out.push_str(&format!(
                "  {}. #{} {:?}: {} | aabb={:.4} m (dx={:+.4} dy={:+.4} dz={:+.4}) | headDelta={:+.4} m\n",
                rank + 1,
                entry.node.node_index,
                entry.node.name,
                surf,
                entry.aabb_gap.euclidean,
                entry.aabb_gap.dx,
                entry.aabb_gap.dy,
                entry.aabb_gap.dz,
                entry.alignment.top_delta
            ));
        }
    }
    out
}

/// Formats a [`NodeListMeasurement`] for terminal display.
pub fn format_node_list_text(list: &NodeListMeasurement) -> String {
    let mut out = format!(
        "Geometry nodes: {} (of {} total scene nodes)\n",
        list.geometry_nodes, list.total_nodes
    );
    for n in &list.nodes {
        let aabb_str = n
            .aabb
            .map(|a| format!("min={} max={} size={}", fmt_v3(a.min), fmt_v3(a.max), fmt_v3(a.size)))
            .unwrap_or_else(|| "<none>".to_string());
        let ground_str = n
            .grounding
            .as_ref()
            .map(|g| format!(" | {}", fmt_grounding_line(g)))
            .unwrap_or_default();
        out.push_str(&format!(
            "  #{} {:?} (tris={}): {}{}\n",
            n.node_index, n.name, n.triangle_count, aabb_str, ground_str
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_skew_edges_and_vertex_face_exact() {
        // Two skew edges: (0,0,0)-(1,0,0) and (0.5, 1.25, -1)-(0.5, 1.25, 1) -> dist 1.25
        let (p, q) = closest_points_segment_segment(
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.5, 1.25, -1.0],
            [0.5, 1.25, 1.0],
        );
        assert!((v_dist_sq(p, q).sqrt() - 1.25).abs() < 1e-12);
        assert!((p[0] - 0.5).abs() < 1e-12 && (q[2]).abs() < 1e-12);

        // X-crossing triangles with no vertex inside the other
        let t1 = [[-1.0, 0.0, -1.0], [1.0, 0.0, -1.0], [0.0, 0.0, 2.0]];
        let t2 = [[0.0, -1.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let (d2, _, _, hit) = tri_tri_closest_points(&t1, &t2);
        assert!(hit && d2 == 0.0);
    }

    #[test]
    fn test_coplanar_triangles_overlap_and_separated() {
        let t1 = [[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 0.0, 2.0]];
        let t2 = [[0.5, 0.0, 0.5], [2.5, 0.0, 0.5], [0.5, 0.0, 2.5]];
        let (d2, _, _, hit) = tri_tri_closest_points(&t1, &t2);
        assert!(hit && d2 == 0.0);

        let t3 = [[3.0, 0.0, 0.0], [4.0, 0.0, 0.0], [3.0, 0.0, 1.0]];
        let (d2_sep, p1, p2, hit_sep) = tri_tri_closest_points(&t1, &t3);
        assert!(!hit_sep);
        assert!((d2_sep.sqrt() - 1.0).abs() < 1e-12);
        assert!((p1[0] - 2.0).abs() < 1e-12 && (p2[0] - 3.0).abs() < 1e-12);
    }

    #[test]
    fn test_clip_tri_to_xz_rect_stepped() {
        // Horizontal triangle covering [0..4] x [0..4] at y = 0.5 clipped to [1..2] x [1..2]
        let tri = [[0.0, 0.5, 0.0], [4.0, 0.5, 0.0], [0.0, 0.5, 4.0]];
        let (y, area) = clip_tri_to_xz_rect(tri, [1.0, 2.0, 1.0, 2.0], None).unwrap();
        assert!((y - 0.5).abs() < 1e-12);
        assert!((area - 1.0).abs() < 1e-12);

        // Disjoint rect returns None
        assert!(clip_tri_to_xz_rect(tri, [3.0, 4.0, 3.0, 4.0], None).is_none());
    }
}
