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

//! Opt-in static mesh batching (`--batch-static`) for binary glTF 2.0 (GLB) scenes.
//!
//! Merges compatible static `TRIANGLES` primitives in the active scene into deterministic
//! world-space draw-call batches prior to quantization / `EXT_meshopt_compression` /
//! `bufferView` pooling (P5a). Strictly excludes animated, interactive, skinned, morphed,
//! GPU-instanced, planar-mirror, transparent/transmissive/volumetric, hidden, internal (`__*`),
//! multi-scene, or unknown-trait subtrees, and preserves every existing `nodes[]` index so
//! animation/skin/interactivity pointers never shift.

use crate::glb_compress::{
    assemble_glb, collect_extension_accessors, collect_extra_buffer_views, decompress_meshopt_glb,
    has_meshopt_buffer_views, is_meshopt_fallback_buffer, parse_glb_chunks, push_aligned,
    read_accessor_f32, read_accessor_u32, remap_extra_buffer_views, remove_extension,
};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

/// Maximum vertices packed into a single batched static mesh primitive.
pub const MAX_VERTS_PER_BATCH: usize = 500_000;

/// Maximum triangle indices packed into a single batched static mesh primitive.
pub const MAX_INDICES_PER_BATCH: usize = 3_000_000;

/// Threshold at or above which batched triangle indices use `UNSIGNED_INT` (5125) instead of
/// `UNSIGNED_SHORT` (5123), avoiding the `0xFFFF` primitive-restart index on WebGPU/Metal.
const U16_VERTEX_LIMIT: usize = 65_535;

/// Minimum absolute scale-normalized determinant of a node's upper 3x3 world matrix.
const MIN_WORLD_DET: f64 = 1e-18;

/// Base maximum surface-to-surface world-space AABB gap (meters) between two
/// static primitives eligible to cluster into the same spatial batch.
const SPATIAL_CLUSTER_BASE_GAP_M: f64 = 2.0;

/// Scale-proportional gap factor applied to `min(diag_a, diag_b)` for large
/// architectural primitives (e.g. adjoining walls/slabs across a wide archway).
const SPATIAL_CLUSTER_DIAG_FACTOR: f64 = 0.5;

/// Hard ceiling on the scale-proportional gap bonus (meters) so two detached
/// structures (e.g. main house & ADU across a 5 m yard) stay separate batches.
const SPATIAL_CLUSTER_MAX_GAP_M: f64 = 3.5;

/// Floating-point tolerance on exact boundary distances (e.g. 2.0 m grid spacing).
const SPATIAL_CLUSTER_GAP_EPS: f64 = 1e-6;

/// Strict whitelist of world-space / vertex-local-independent `extras.tsl` builtin inputs.
const SAFE_TSL_BUILTINS: &[&str] =
    &["positionWorld", "normalWorld", "viewDirection", "uv", "vertexColor", "time"];

/// Opt-in static mesh batching mode for [`batch_static_glb`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum BatchStaticMode {
    /// Do not merge any meshes (default pass-through).
    #[default]
    Off,
    /// Merge compatible static `TRIANGLES` primitives in the active scene into shared batches.
    ///
    /// Parts of an object tagged with `extras.semanticId` merge only with each other, and the
    /// batch keeps that `semanticId`, so picking it still identifies the object.
    Merge,
    /// Merge compatible static primitives while excluding nodes that carry (or descend from a node
    /// with, or reference a mesh with) an explicit semantic `name` (anything other than empty or
    /// auto-generated `Node_<n>`/`Mesh_<n>`/`Object_<n>`), `extras.id`, `extras.xr.id`, or
    /// `extras.semanticId`.
    PreserveIds,
}

/// Summary metrics reported by [`batch_static_glb`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BatchStaticStats {
    /// Number of unique mesh-bearing nodes reachable from the active scene.
    pub input_mesh_nodes: usize,
    /// Number of `(node, primitive)` instances merged into emitted output batches.
    pub merged_primitives: usize,
    /// Number of newly created batched mesh nodes appended to the active scene.
    pub output_batches: usize,
    /// Number of unique active-scene mesh-bearing nodes excluded by safety/mode rules.
    pub excluded_nodes: usize,
}

/// Canonical safe walkthrough metadata preserved on batched nodes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct WalkthroughMeta {
    top_flags: BTreeMap<String, Value>,
    nested_walkthrough: Option<BTreeMap<String, Value>>,
}

fn nav_bool_of(k: &str, v: &Value) -> Option<bool> {
    match k {
        "walkable" => v.as_bool(),
        "navigable" => match v.as_str() {
            Some("walkable") => Some(true),
            Some("blocked") => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn counterpart_nav_key(k: &str) -> Option<&'static str> {
    match k {
        "walkable" => Some("navigable"),
        "navigable" => Some("walkable"),
        _ => None,
    }
}

impl WalkthroughMeta {
    fn conflicts_cross_key(&self, k: &str, v: &Value) -> bool {
        let (Some(other_k), Some(want)) = (counterpart_nav_key(k), nav_bool_of(k, v)) else {
            return false;
        };
        if let Some(prev) = self.top_flags.get(other_k) {
            if nav_bool_of(other_k, prev) == Some(!want) {
                return true;
            }
        }
        if let Some(ref nested) = self.nested_walkthrough {
            if let Some(prev) = nested.get(other_k) {
                if nav_bool_of(other_k, prev) == Some(!want) {
                    return true;
                }
            }
        }
        false
    }

    fn insert_top(&mut self, k: &str, v: Value) -> bool {
        if let Some(prev) = self.top_flags.get(k) {
            if prev != &v {
                return false;
            }
        }
        if let Some(ref nested) = self.nested_walkthrough {
            if let Some(prev) = nested.get(k) {
                if prev != &v {
                    return false;
                }
            }
        }
        if self.conflicts_cross_key(k, &v) {
            return false;
        }
        self.top_flags.insert(k.to_string(), v);
        true
    }

    fn insert_nested(&mut self, k: &str, v: Value) -> bool {
        if let Some(prev) = self.top_flags.get(k) {
            if prev != &v {
                return false;
            }
        }
        if let Some(ref nested) = self.nested_walkthrough {
            if let Some(prev) = nested.get(k) {
                if prev != &v {
                    return false;
                }
            }
        }
        if self.conflicts_cross_key(k, &v) {
            return false;
        }
        let dst = self.nested_walkthrough.get_or_insert_with(BTreeMap::new);
        dst.insert(k.to_string(), v);
        true
    }

    fn canonical_key(&self) -> String {
        if self.top_flags.is_empty() && self.nested_walkthrough.is_none() {
            return String::new();
        }
        let mut root = Map::new();
        for (k, v) in &self.top_flags {
            root.insert(k.clone(), v.clone());
        }
        if let Some(ref wt) = self.nested_walkthrough {
            let mut sub = Map::new();
            for (k, v) in wt {
                sub.insert(k.clone(), v.clone());
            }
            root.insert("walkthrough".to_string(), Value::Object(sub));
        }
        serde_json::to_string(&Value::Object(root)).unwrap_or_default()
    }

    /// Applies child overrides onto `self` (child values win per key, clearing stale
    /// counterpart `walkable` <-> `navigable` entries inherited from an ancestor).
    fn override_with(&mut self, child: &WalkthroughMeta) {
        let child_keys =
            child.top_flags.keys().chain(child.nested_walkthrough.iter().flat_map(|m| m.keys()));
        for k in child_keys {
            if let Some(other_k) = counterpart_nav_key(k) {
                self.top_flags.remove(other_k);
                if let Some(ref mut nested) = self.nested_walkthrough {
                    nested.remove(other_k);
                }
            }
        }
        if self.nested_walkthrough.as_ref().is_some_and(BTreeMap::is_empty) {
            self.nested_walkthrough = None;
        }
        for (k, v) in &child.top_flags {
            self.top_flags.insert(k.clone(), v.clone());
            if let Some(ref mut nested) = self.nested_walkthrough {
                if nested.contains_key(k) {
                    nested.insert(k.clone(), v.clone());
                }
            }
        }
        if let Some(ref wt) = child.nested_walkthrough {
            let dst = self.nested_walkthrough.get_or_insert_with(BTreeMap::new);
            for (k, v) in wt {
                dst.insert(k.clone(), v.clone());
                if self.top_flags.contains_key(k) {
                    self.top_flags.insert(k.clone(), v.clone());
                }
            }
        }
    }
}

/// Parsed safe subset of `extras` / `extras.xr` / safe scene-core extensions on a node or mesh.
#[derive(Clone, Debug, Default)]
struct SafeMeta {
    layer: Option<String>,
    cast_shadow: Option<bool>,
    receive_shadow: Option<bool>,
    bounds_ignore: Option<bool>,
    no_occlusion: Option<bool>,
    section_cap: Option<bool>,
    walkthrough: WalkthroughMeta,
    has_explicit_id: bool,
    semantic_id: Option<String>,
    semantic_type: Option<String>,
    has_frames: bool,
}

/// Nearest ancestor-or-self node tagged with `extras.semanticId`.
///
/// Keyed by node index as well as ID so two instances sharing an ID never merge together.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct SemanticOwner {
    node_idx: usize,
    id: String,
    semantic_type: Option<String>,
}

/// Deterministic grouping key for batching compatible static `TRIANGLES` primitives.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct BatchKey {
    layer: Option<String>,
    material: Option<usize>,
    mode: u32,
    /// Sorted `(semantic, gltf_type)` list (covers `TANGENT` presence unambiguously).
    attr_signature: Vec<(String, String)>,
    cast_shadow: Option<bool>,
    receive_shadow: Option<bool>,
    bounds_ignore: bool,
    no_occlusion: bool,
    section_cap: Option<bool>,
    safe_walkthrough_key: String,
    /// Primitives merge only with others owned by the same tagged object (or with no owner).
    semantic_owner: Option<SemanticOwner>,
}

/// Lightweight candidate `(node, primitive)` validated during scene traversal.
struct CandidatePrim {
    node_idx: usize,
    prim_idx: usize,
    world_mat: [f64; 16],
    world_det_neg: bool,
    vert_count: usize,
    index_count: usize,
    attr_accessors: Vec<(String, usize, usize)>, // (semantic, accessor_idx, comps)
    index_accessor: Option<usize>,
}

/// Decoded and world-transformed primitive ready to append into a merged batch.
struct DecodedPrim {
    node_idx: usize,
    prim_idx: usize,
    vert_count: usize,
    attrs: Vec<Vec<f32>>, // aligned with `attr_signature`
    indices: Vec<u32>,
    pos_min: [f32; 3],
    pos_max: [f32; 3],
}

/// World-space AABB used for deterministic spatial proximity clustering within a `BatchKey`.
#[derive(Clone, Copy, Debug)]
struct WorldAabb {
    min: [f64; 3],
    max: [f64; 3],
    diag: f64,
}

impl WorldAabb {
    fn from_min_max(min: [f64; 3], max: [f64; 3]) -> Option<Self> {
        if !min.iter().chain(max.iter()).all(|v| v.is_finite()) {
            return None;
        }
        let dx = (max[0] - min[0]).max(0.0);
        let dy = (max[1] - min[1]).max(0.0);
        let dz = (max[2] - min[2]).max(0.0);
        let diag = (dx * dx + dy * dy + dz * dz).sqrt();
        if !diag.is_finite() {
            return None;
        }
        Some(Self { min, max, diag })
    }

    #[inline]
    fn gap_to(&self, other: &Self) -> f64 {
        let dx = (self.min[0] - other.max[0]).max(other.min[0] - self.max[0]).max(0.0);
        let dy = (self.min[1] - other.max[1]).max(other.min[1] - self.max[1]).max(0.0);
        let dz = (self.min[2] - other.max[2]).max(other.min[2] - self.max[2]).max(0.0);
        (dx * dx + dy * dy + dz * dz).sqrt()
    }
}

#[inline]
fn spatial_merge_gap_limit(diag_a: f64, diag_b: f64) -> f64 {
    let scale_bonus =
        (SPATIAL_CLUSTER_DIAG_FACTOR * diag_a.min(diag_b)).min(SPATIAL_CLUSTER_MAX_GAP_M);
    SPATIAL_CLUSTER_BASE_GAP_M.max(scale_bonus)
}

/// Computes a candidate primitive's world-space AABB from its glTF `POSITION` accessor's
/// de-normalized `min`/`max` (transformed via Arvo's method), falling back to decoding the
/// vertex buffer when `min`/`max` metadata is omitted.
fn compute_candidate_world_aabb(
    cand: &CandidatePrim,
    accs: &[Value],
    bvs: &[Value],
    bin: &[u8],
) -> Option<WorldAabb> {
    let pos_ai =
        cand.attr_accessors.iter().find(|(sem, _, _)| sem == "POSITION").map(|(_, ai, _)| *ai)?;
    let acc = accs.get(pos_ai)?;
    let comp_type = acc.get("componentType")?.as_u64()?;
    let normalized = acc.get("normalized").and_then(Value::as_bool).unwrap_or(false);

    if let (Some(mn_arr), Some(mx_arr)) =
        (acc.get("min").and_then(Value::as_array), acc.get("max").and_then(Value::as_array))
    {
        if mn_arr.len() >= 3 && mx_arr.len() >= 3 {
            let mut lmin = [0.0f64; 3];
            let mut lmax = [0.0f64; 3];
            let mut ok = true;
            for axis in 0..3 {
                match (mn_arr[axis].as_f64(), mx_arr[axis].as_f64()) {
                    (Some(a), Some(b)) if a.is_finite() && b.is_finite() => {
                        let da = crate::glb::denormalize_accessor_value(a, comp_type, normalized);
                        let db = crate::glb::denormalize_accessor_value(b, comp_type, normalized);
                        lmin[axis] = da.min(db);
                        lmax[axis] = da.max(db);
                    }
                    _ => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                let m = &cand.world_mat;
                let mut wmin = [m[12], m[13], m[14]];
                let mut wmax = wmin;
                for col in 0..3 {
                    let lo = lmin[col];
                    let hi = lmax[col];
                    for row in 0..3 {
                        let coeff = m[col * 4 + row];
                        let a = coeff * lo;
                        let b = coeff * hi;
                        wmin[row] += a.min(b);
                        wmax[row] += a.max(b);
                    }
                }
                if let Some(aabb) = WorldAabb::from_min_max(wmin, wmax) {
                    return Some(aabb);
                }
            }
        }
    }

    let raw = read_accessor_f32(acc, bvs, bin, 3)?;
    if raw.len() != cand.vert_count.checked_mul(3)? {
        return None;
    }
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    for ch in raw.chunks_exact(3) {
        if !(ch[0].is_finite() && ch[1].is_finite() && ch[2].is_finite()) {
            return None;
        }
        let m = &cand.world_mat;
        let (px, py, pz) = (ch[0] as f64, ch[1] as f64, ch[2] as f64);
        let wx = m[0] * px + m[4] * py + m[8] * pz + m[12];
        let wy = m[1] * px + m[5] * py + m[9] * pz + m[13];
        let wz = m[2] * px + m[6] * py + m[10] * pz + m[14];
        if !(wx.is_finite() && wy.is_finite() && wz.is_finite()) {
            return None;
        }
        wmin[0] = wmin[0].min(wx);
        wmin[1] = wmin[1].min(wy);
        wmin[2] = wmin[2].min(wz);
        wmax[0] = wmax[0].max(wx);
        wmax[1] = wmax[1].max(wy);
        wmax[2] = wmax[2].max(wz);
    }
    WorldAabb::from_min_max(wmin, wmax)
}

/// Deterministic, order-independent spatial connected-component clustering over primitive world
/// AABBs using sweep-and-prune + Union-Find. Returns clusters of original candidate indices
/// sorted deterministically by each cluster's earliest candidate index (and preserving original
/// candidate order inside each cluster).
fn cluster_candidates_spatially(items: &[(usize, WorldAabb)]) -> Vec<Vec<usize>> {
    let n = items.len();
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![vec![items[0].0]];
    }

    // Choose the sweep axis with the widest scene spread for near-O(N log N) sweep-and-prune.
    let mut g_min = [f64::INFINITY; 3];
    let mut g_max = [f64::NEG_INFINITY; 3];
    for (_, b) in items {
        for a in 0..3 {
            g_min[a] = g_min[a].min(b.min[a]);
            g_max[a] = g_max[a].max(b.max[a]);
        }
    }
    let mut sweep_axis = 0usize;
    let mut best_span = g_max[0] - g_min[0];
    for a in 1..3 {
        let span = g_max[a] - g_min[a];
        if span > best_span {
            best_span = span;
            sweep_axis = a;
        }
    }

    let mut ord: Vec<usize> = (0..n).collect();
    ord.sort_by(|&i, &j| {
        items[i].1.min[sweep_axis]
            .total_cmp(&items[j].1.min[sweep_axis])
            .then_with(|| items[i].1.max[sweep_axis].total_cmp(&items[j].1.max[sweep_axis]))
            .then_with(|| items[i].0.cmp(&items[j].0))
    });

    let mut parent: Vec<usize> = (0..n).collect();
    let find = |parent: &mut [usize], mut x: usize| -> usize {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    };

    for pos_a in 0..n {
        let ia = ord[pos_a];
        let ba = &items[ia].1;
        // Since min(diag_a, diag_b) <= diag_a, spatial_merge_gap_limit(diag_a, diag_a) is an
        // exact upper bound on any valid merge gap involving `ia`.
        let max_gap_a = spatial_merge_gap_limit(ba.diag, ba.diag);
        let reach = ba.max[sweep_axis] + max_gap_a + SPATIAL_CLUSTER_GAP_EPS;
        for &ib in &ord[(pos_a + 1)..] {
            let bb = &items[ib].1;
            if bb.min[sweep_axis] > reach {
                break;
            }
            let ra = find(&mut parent, ia);
            let rb = find(&mut parent, ib);
            if ra == rb {
                continue;
            }
            let limit = spatial_merge_gap_limit(ba.diag, bb.diag) + SPATIAL_CLUSTER_GAP_EPS;
            if ba.gap_to(bb) <= limit {
                if ra < rb {
                    parent[rb] = ra;
                } else {
                    parent[ra] = rb;
                }
            }
        }
    }

    let mut buckets: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
    for i in 0..n {
        let root = find(&mut parent, i);
        buckets.entry(root).or_default().push(items[i].0);
    }
    let mut clusters: Vec<Vec<usize>> = buckets
        .into_values()
        .map(|mut members| {
            members.sort_unstable();
            members
        })
        .collect();
    clusters.sort_by_key(|c| c[0]);
    clusters
}

/// Pending new bufferView/accessor/mesh/node records for an emitted batch.
struct EmittedBatch {
    key: BatchKey,
    walkthrough: WalkthroughMeta,
    node_name: String,
    vert_count: usize,
    pos_min: [f32; 3],
    pos_max: [f32; 3],
    /// `(semantic, gltf_type, raw_le_f32_bytes)`
    attr_buffers: Vec<(String, String, Vec<u8>)>,
    index_count: usize,
    index_comp_type: u64,
    index_bytes: Vec<u8>,
}

/// Collected global target exclusions & pointer metadata across the full glTF JSON.
#[derive(Default)]
struct GlobalTargets {
    excluded_subtrees: HashSet<usize>,
    excluded_meshes: HashSet<usize>,
    excluded_names: HashSet<String>,
    declared_layers: HashSet<String>,
    has_dynamic_template: bool,
    has_accessor_or_bv_pointer: bool,
    has_mesh_pointer: bool,
}

#[inline]
fn json_usize(v: &Value) -> Option<usize> {
    v.as_u64().and_then(|n| usize::try_from(n).ok())
}

#[inline]
fn clean_f32(v: f32) -> f32 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

#[inline]
fn mat4_identity_f64() -> [f64; 16] {
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]
}

fn mat4_mul_f64(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0f64; 16];
    for c in 0..4 {
        let bc = c * 4;
        for r in 0..4 {
            out[bc + r] =
                a[r] * b[bc] + a[4 + r] * b[bc + 1] + a[8 + r] * b[bc + 2] + a[12 + r] * b[bc + 3];
        }
    }
    out
}

fn is_valid_affine_mat4(m: &[f64; 16]) -> bool {
    m.iter().all(|v| v.is_finite())
        && m[3].abs() <= 1e-6
        && m[7].abs() <= 1e-6
        && m[11].abs() <= 1e-6
        && (m[15] - 1.0).abs() <= 1e-6
}

fn node_local_mat4_f64(node: &Value) -> Option<[f64; 16]> {
    if let Some(mat_arr) = node.get("matrix") {
        let arr = mat_arr.as_array()?;
        if arr.len() != 16 {
            return None;
        }
        let mut m = [0.0f64; 16];
        for (i, v) in arr.iter().enumerate() {
            let f = v.as_f64()?;
            if !f.is_finite() {
                return None;
            }
            m[i] = f;
        }
        return is_valid_affine_mat4(&m).then_some(m);
    }

    let read_vec = |key: &str, def: &[f64]| -> Option<Vec<f64>> {
        match node.get(key) {
            None => Some(def.to_vec()),
            Some(v) => {
                let a = v.as_array()?;
                if a.len() != def.len() {
                    return None;
                }
                let mut out = Vec::with_capacity(def.len());
                for item in a {
                    let f = item.as_f64()?;
                    if !f.is_finite() {
                        return None;
                    }
                    out.push(f);
                }
                Some(out)
            }
        }
    };
    let t = read_vec("translation", &[0.0, 0.0, 0.0])?;
    let r_raw = read_vec("rotation", &[0.0, 0.0, 0.0, 1.0])?;
    let s = read_vec("scale", &[1.0, 1.0, 1.0])?;

    let qlen =
        (r_raw[0] * r_raw[0] + r_raw[1] * r_raw[1] + r_raw[2] * r_raw[2] + r_raw[3] * r_raw[3])
            .sqrt();
    if !qlen.is_finite() || qlen <= 1e-12 {
        return None;
    }
    let (x, y, z, w) = (r_raw[0] / qlen, r_raw[1] / qlen, r_raw[2] / qlen, r_raw[3] / qlen);
    let (x2, y2, z2) = (x + x, y + y, z + z);
    let (xx, xy, xz) = (x * x2, x * y2, x * z2);
    let (yy, yz, zz) = (y * y2, y * z2, z * z2);
    let (wx, wy, wz) = (w * x2, w * y2, w * z2);

    let (sx, sy, sz) = (s[0], s[1], s[2]);
    let m = [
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
    ];
    is_valid_affine_mat4(&m).then_some(m)
}

#[inline]
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn max_abs_cols(cols: &[[f64; 3]; 3]) -> f64 {
    let mut mx = 0.0f64;
    for col in cols {
        for &v in col {
            if !v.is_finite() {
                return f64::NAN;
            }
            mx = mx.max(v.abs());
        }
    }
    mx
}

fn scale_cols(cols: &[[f64; 3]; 3], factor: f64) -> [[f64; 3]; 3] {
    [
        [cols[0][0] * factor, cols[0][1] * factor, cols[0][2] * factor],
        [cols[1][0] * factor, cols[1][1] * factor, cols[1][2] * factor],
        [cols[2][0] * factor, cols[2][1] * factor, cols[2][2] * factor],
    ]
}

/// Computes `(det_is_negative, scaled_upper3_cols, scaled_normal_cols)` after normalizing the
/// upper 3x3 matrix by `1.0 / max_abs` so extreme uniform/anisotropic scales (e.g.
/// `[1e-6, 1e-6, 1.0]`) never underflow or overflow cofactor products. Returns `None` when
/// singular or non-finite.
fn upper3_frames(m: &[f64; 16]) -> Option<(bool, [[f64; 3]; 3], [[f64; 3]; 3])> {
    let raw = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
    let max_abs = max_abs_cols(&raw);
    if !max_abs.is_finite() || max_abs == 0.0 {
        return None;
    }
    let u = scale_cols(&raw, 1.0 / max_abs);
    let cof = [cross3(u[1], u[2]), cross3(u[2], u[0]), cross3(u[0], u[1])];
    let det_norm = dot3(u[0], cof[0]);
    if !det_norm.is_finite() || det_norm.abs() < MIN_WORLD_DET {
        return None;
    }
    let cof_max = max_abs_cols(&cof);
    if !cof_max.is_finite() || cof_max == 0.0 {
        return None;
    }
    let det_neg = det_norm < 0.0;
    let sign = if det_neg { -1.0 } else { 1.0 };
    let normal_cols = scale_cols(&cof, sign / cof_max);
    if !max_abs_cols(&normal_cols).is_finite() {
        return None;
    }
    Some((det_neg, u, normal_cols))
}

fn transform_point_f64(m: &[f64; 16], p: [f32; 3]) -> Option<[f32; 3]> {
    let (px, py, pz) = (p[0] as f64, p[1] as f64, p[2] as f64);
    let x = (m[0] * px + m[4] * py + m[8] * pz + m[12]) as f32;
    let y = (m[1] * px + m[5] * py + m[9] * pz + m[13]) as f32;
    let z = (m[2] * px + m[6] * py + m[10] * pz + m[14]) as f32;
    if x.is_finite() && y.is_finite() && z.is_finite() {
        Some([clean_f32(x), clean_f32(y), clean_f32(z)])
    } else {
        None
    }
}

fn transform_dir_cols(cols: &[[f64; 3]; 3], v: [f32; 3], fallback: [f32; 3]) -> [f32; 3] {
    let (vx, vy, vz) = (v[0] as f64, v[1] as f64, v[2] as f64);
    let ox = cols[0][0] * vx + cols[1][0] * vy + cols[2][0] * vz;
    let oy = cols[0][1] * vx + cols[1][1] * vy + cols[2][1] * vz;
    let oz = cols[0][2] * vx + cols[1][2] * vy + cols[2][2] * vz;
    if !(ox.is_finite() && oy.is_finite() && oz.is_finite()) {
        return fallback;
    }
    let peak = ox.abs().max(oy.abs()).max(oz.abs());
    if !peak.is_finite() || peak <= 1e-30 {
        return fallback;
    }
    let (rx, ry, rz) = (ox / peak, oy / peak, oz / peak);
    let len = (rx * rx + ry * ry + rz * rz).sqrt();
    if len.is_finite() && len > 1e-30 {
        let (nx, ny, nz) = ((rx / len) as f32, (ry / len) as f32, (rz / len) as f32);
        if nx.is_finite() && ny.is_finite() && nz.is_finite() {
            return [clean_f32(nx), clean_f32(ny), clean_f32(nz)];
        }
    }
    fallback
}

/// Returns true if `name` is empty or an exporter-generated placeholder (`Node_<n>`, `Mesh_<n>`,
/// `Object_<n>`). Any other non-empty name is preserved under [`BatchStaticMode::PreserveIds`].
fn is_auto_generated_name(name: &str) -> bool {
    let t = name.trim();
    if t.is_empty() {
        return true;
    }
    if let Some((prefix, suffix)) = t.split_once('_') {
        let is_generic = prefix.eq_ignore_ascii_case("node")
            || prefix.eq_ignore_ascii_case("mesh")
            || prefix.eq_ignore_ascii_case("object");
        if is_generic && !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()) {
            return true;
        }
    }
    false
}

fn is_non_empty_id(v: &Value) -> bool {
    match v {
        Value::String(s) => !s.trim().is_empty(),
        Value::Number(_) => true,
        _ => false,
    }
}

fn is_opt_out_flag_key(k: &str) -> bool {
    matches!(
        k,
        "preserveNode"
            | "noBatch"
            | "interactive"
            | "exploded"
            | "explode"
            | "explodable"
            | "selectable"
            | "select"
            | "planarMirror"
            | "mirror"
            | "isPlanarMirror"
            | "animated"
            | "hidden"
            | "grab"
            | "grabbable"
            | "billboard"
            | "handles"
            | "gaze"
            | "holdToAsk"
            | "dimensions"
            | "snapTo"
            | "lod"
            | "sync"
    )
}

fn canonical_navigable(v: &Value) -> Option<Value> {
    match v {
        Value::Bool(true) => Some(Value::String("walkable".to_string())),
        Value::Bool(false) => Some(Value::String("blocked".to_string())),
        Value::String(s) => {
            let lower = s.trim().to_ascii_lowercase();
            if lower == "walkable" || lower == "blocked" {
                Some(Value::String(lower))
            } else {
                None
            }
        }
        Value::Object(map) if map.len() == 1 => map.get("mode").and_then(canonical_navigable),
        _ => None,
    }
}

fn parse_walkthrough_object(val: &Value, dst: &mut WalkthroughMeta) -> bool {
    let Some(obj) = val.as_object() else {
        return false;
    };
    for (k, v) in obj {
        if v.is_null() {
            continue;
        }
        let parsed = match k.as_str() {
            "walkable" | "noCollide" => v.as_bool().map(Value::Bool),
            // Merging `collidable: true` nodes collapses separate per-node AABBs (e.g. doorways);
            // only explicit `collidable: false` is safe to batch.
            "collidable" => (v.as_bool() == Some(false)).then_some(Value::Bool(false)),
            "navigable" => canonical_navigable(v),
            _ => None,
        };
        let Some(canon) = parsed else {
            return false;
        };
        if !dst.insert_nested(k, canon) {
            return false;
        }
    }
    true
}

fn merge_opt_eq<T: PartialEq>(dst: &mut Option<T>, val: T) -> bool {
    match dst {
        None => {
            *dst = Some(val);
            true
        }
        Some(prev) => *prev == val,
    }
}

fn parse_safe_meta_object(val: &Value, is_xr_scope: bool, out: &mut SafeMeta) -> bool {
    if val.is_null() {
        return true;
    }
    let Some(obj) = val.as_object() else {
        return false;
    };
    for (k, v) in obj {
        if v.is_null() {
            continue;
        }
        match k.as_str() {
            "schemaVersion" if is_xr_scope => {
                if !v.is_number() && !v.is_string() {
                    return false;
                }
            }
            "xr" if !is_xr_scope => {
                if !parse_safe_meta_object(v, true, out) {
                    return false;
                }
            }
            "shadow" => {
                let Some(sh) = v.as_object() else {
                    return false;
                };
                for (sk, sv) in sh {
                    if sv.is_null() {
                        continue;
                    }
                    let Some(b) = sv.as_bool() else {
                        return false;
                    };
                    match sk.as_str() {
                        "cast" => {
                            if !merge_opt_eq(&mut out.cast_shadow, b) {
                                return false;
                            }
                        }
                        "receive" => {
                            if !merge_opt_eq(&mut out.receive_shadow, b) {
                                return false;
                            }
                        }
                        _ => return false,
                    }
                }
            }
            "layer" => {
                let Some(s) = v.as_str() else {
                    return false;
                };
                let trimmed = s.trim();
                if !trimmed.is_empty() && !merge_opt_eq(&mut out.layer, trimmed.to_string()) {
                    return false;
                }
            }
            "castShadow" => {
                let Some(b) = v.as_bool() else {
                    return false;
                };
                if !merge_opt_eq(&mut out.cast_shadow, b) {
                    return false;
                }
            }
            "receiveShadow" => {
                let Some(b) = v.as_bool() else {
                    return false;
                };
                if !merge_opt_eq(&mut out.receive_shadow, b) {
                    return false;
                }
            }
            "boundsIgnore" => {
                let Some(b) = v.as_bool() else {
                    return false;
                };
                if !merge_opt_eq(&mut out.bounds_ignore, b) {
                    return false;
                }
            }
            "noOcclusion" => {
                let Some(b) = v.as_bool() else {
                    return false;
                };
                if !merge_opt_eq(&mut out.no_occlusion, b) {
                    return false;
                }
            }
            "sectionCap" => {
                let Some(b) = v.as_bool() else {
                    return false;
                };
                if !merge_opt_eq(&mut out.section_cap, b) {
                    return false;
                }
            }
            "walkable" | "noCollide" => {
                let Some(b) = v.as_bool() else {
                    return false;
                };
                if !out.walkthrough.insert_top(k, Value::Bool(b)) {
                    return false;
                }
            }
            "collidable" => {
                if v.as_bool() != Some(false) {
                    return false;
                }
                if !out.walkthrough.insert_top("collidable", Value::Bool(false)) {
                    return false;
                }
            }
            "navigable" => {
                let Some(nav) = canonical_navigable(v) else {
                    return false;
                };
                if !out.walkthrough.insert_top("navigable", nav) {
                    return false;
                }
            }
            "walkthrough" => {
                if !parse_walkthrough_object(v, &mut out.walkthrough) {
                    return false;
                }
            }
            "visible" => {
                if v.as_bool() != Some(true) {
                    return false;
                }
            }
            "id" => {
                if !v.is_string() && !v.is_number() {
                    return false;
                }
                if is_non_empty_id(v) {
                    out.has_explicit_id = true;
                }
            }
            "semanticId" | "semanticType" if !is_xr_scope => {
                let Some(s) = v.as_str() else {
                    return false;
                };
                if s.trim().is_empty() {
                    continue;
                }
                if k == "semanticId" {
                    out.semantic_id = Some(s.to_string());
                    out.has_explicit_id = true;
                } else {
                    out.semantic_type = Some(s.to_string());
                }
            }
            // Attachment frames are local to the tagged node, which is kept as-is.
            "frames" if !is_xr_scope => {
                if !v.is_object() {
                    return false;
                }
                out.has_frames = true;
            }
            other if is_opt_out_flag_key(other) => {
                if v.as_bool() != Some(false) {
                    return false;
                }
            }
            _ => return false,
        }
    }
    // `semanticType` / `frames` describe a tagged object; without an ID they stay unsafe to merge.
    if !is_xr_scope && out.semantic_id.is_none() && (out.semantic_type.is_some() || out.has_frames)
    {
        return false;
    }
    true
}

/// Parses a `node.extras` or `mesh.extras` object against the strict safe batching whitelist.
fn parse_safe_extras(val: Option<&Value>) -> Option<SafeMeta> {
    let mut out = SafeMeta::default();
    if let Some(v) = val {
        if !parse_safe_meta_object(v, false, &mut out) {
            return None;
        }
    }
    Some(out)
}

/// Validates node extensions and merges safe `MOZ_hubs_components` / `ANDROID_xr_scenecore` fields
/// directly into `safe_meta` (rejecting the subtree on any unsafe key or conflicting value).
/// Returns `(subtree_safe, node_has_attachment)`.
fn check_node_extensions(node: &Value, safe_meta: &mut SafeMeta) -> (bool, bool) {
    let mut has_attachment = node.get("camera").is_some();
    // Non-standard top-level `visible: false` (read by mobile runtimes) excludes subtree.
    if let Some(vis) = node.get("visible") {
        if vis.as_bool() != Some(true) {
            return (false, has_attachment);
        }
    }
    let Some(exts) = node.get("extensions").and_then(Value::as_object) else {
        return (true, has_attachment);
    };
    for (k, v) in exts {
        match k.as_str() {
            "MOZ_hubs_components" | "ANDROID_xr_scenecore" => {
                if !parse_safe_meta_object(v, true, safe_meta) {
                    return (false, has_attachment);
                }
            }
            "KHR_node_visibility" => {
                let Some(obj) = v.as_object() else {
                    return (false, has_attachment);
                };
                if let Some(vis) = obj.get("visible") {
                    if vis.as_bool() != Some(true) {
                        return (false, has_attachment);
                    }
                }
            }
            "KHR_lights_punctual" => {
                has_attachment = true;
            }
            _ => return (false, has_attachment),
        }
    }
    (true, has_attachment)
}

fn is_truthy_flag(v: Option<&Value>) -> bool {
    !matches!(v, None | Some(Value::Null) | Some(Value::Bool(false)))
}

fn tsl_uses_unsafe_symbol(v: &Value) -> bool {
    match v {
        Value::String(s) => matches!(
            s.as_str(),
            "positionLocal"
                | "positionGeometry"
                | "normalLocal"
                | "objectPosition"
                | "modelMatrix"
                | "instanceIndex"
        ),
        Value::Array(a) => a.iter().any(tsl_uses_unsafe_symbol),
        Value::Object(m) => m.values().any(tsl_uses_unsafe_symbol),
        _ => false,
    }
}

fn is_tsl_graph_batchable(tsl: &Value) -> bool {
    let Some(obj) = tsl.as_object() else {
        return false;
    };
    if let Some(outputs) = obj.get("outputs").and_then(Value::as_object) {
        if outputs.get("position").is_some_and(|p| !p.is_null())
            || outputs.get("opacity").is_some_and(|o| !o.is_null())
        {
            return false;
        }
    }
    let Some(tsl_nodes) = obj.get("nodes").and_then(Value::as_array) else {
        return false;
    };
    for node in tsl_nodes {
        if node.get("op").and_then(Value::as_str) == Some("builtin") {
            let Some(name) = node.get("name").and_then(Value::as_str) else {
                return false;
            };
            if !SAFE_TSL_BUILTINS.contains(&name) {
                return false;
            }
        }
    }
    !tsl_uses_unsafe_symbol(tsl)
}

fn is_material_batchable(mat: &Value) -> bool {
    // Never merge BLEND (transparent) meshes across distinct world positions — breaks depth sort.
    if mat.get("alphaMode").and_then(Value::as_str) == Some("BLEND") {
        return false;
    }
    if let Some(exts) = mat.get("extensions").and_then(Value::as_object) {
        let ext_active = |ext_name: &str, factor_key: &str, tex_key: &str| {
            exts.get(ext_name).is_some_and(|e| {
                e.get(factor_key).and_then(Value::as_f64).unwrap_or(0.0) > 0.0
                    || e.get(tex_key).is_some()
            })
        };
        if ext_active("KHR_materials_transmission", "transmissionFactor", "transmissionTexture")
            || ext_active("KHR_materials_volume", "thicknessFactor", "thicknessTexture")
            || ext_active(
                "KHR_materials_diffuse_transmission",
                "diffuseTransmissionFactor",
                "diffuseTransmissionTexture",
            )
        {
            return false;
        }
    }
    if let Some(extras) = mat.get("extras").and_then(Value::as_object) {
        let has_block_flag = |m: &Map<String, Value>| {
            is_truthy_flag(m.get("planarMirror"))
                || is_truthy_flag(m.get("mirror"))
                || is_truthy_flag(m.get("isPlanarMirror"))
                || is_truthy_flag(m.get("noBatch"))
        };
        if has_block_flag(extras)
            || extras.get("xr").and_then(Value::as_object).is_some_and(has_block_flag)
        {
            return false;
        }
        if let Some(tsl) = extras.get("tsl") {
            if !tsl.is_null() && !is_tsl_graph_batchable(tsl) {
                return false;
            }
        }
    }
    true
}

fn parse_exact_nonneg_index_scalar(v: &Value, allow_digit_str: bool) -> Option<usize> {
    match v {
        Value::Number(num) => {
            if let Some(u) = num.as_u64() {
                return usize::try_from(u).ok();
            }
            let f = num.as_f64()?;
            if f.is_finite() && f >= 0.0 && f.fract() == 0.0 && f < 9_007_199_254_740_992.0 {
                usize::try_from(f as u64).ok()
            } else {
                None
            }
        }
        Value::String(s) if allow_digit_str => {
            let t = s.trim();
            if !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()) {
                t.parse::<usize>().ok()
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Unwraps a static non-negative index from `n`, `n.0`, `"n"`, `[n]`, `{"value": n}`, or
/// `{"value": [n]}` (matching `KHR_interactivity` configuration and constant value encodings).
fn parse_u64_or_value_obj(v: &Value) -> Option<usize> {
    if let Some(idx) = parse_exact_nonneg_index_scalar(v, true) {
        return Some(idx);
    }
    if let Some(arr) = v.as_array() {
        if arr.len() == 1 {
            return parse_exact_nonneg_index_scalar(&arr[0], true);
        }
        return None;
    }
    if let Some(inner) = v.as_object().and_then(|m| m.get("value")) {
        if let Some(idx) = parse_exact_nonneg_index_scalar(inner, true) {
            return Some(idx);
        }
        if let Some(arr) = inner.as_array() {
            if arr.len() == 1 {
                return parse_exact_nonneg_index_scalar(&arr[0], true);
            }
        }
    }
    None
}

/// Unwraps one or more non-empty trimmed strings from `"s"`, `["s", ...]`, `{"value": "s"}`,
/// or `{"value": ["s", ...]}`.
fn parse_string_or_value_obj(v: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let push_str = |val: &Value, dst: &mut Vec<String>| {
        if let Some(s) = val.as_str() {
            let t = s.trim();
            if !t.is_empty() {
                dst.push(t.to_string());
            }
        }
    };
    let unwrap_inner = |val: &Value, dst: &mut Vec<String>| {
        push_str(val, dst);
        if let Some(arr) = val.as_array() {
            for item in arr {
                push_str(item, dst);
            }
        }
    };
    unwrap_inner(v, &mut out);
    if let Some(inner) = v.as_object().and_then(|m| m.get("value")) {
        unwrap_inner(inner, &mut out);
    }
    out
}

#[inline]
fn is_dynamic_socket_edge(v: &Value) -> bool {
    v.as_object().is_some_and(|m| m.contains_key("socket") || m.contains_key("node"))
}

fn scan_pointer_string(s: &str, out: &mut GlobalTargets) {
    if let Some(rest) = s.strip_prefix("/nodes/") {
        if let Some(seg) = rest.split('/').next() {
            if let Ok(idx) = seg.parse::<usize>() {
                out.excluded_subtrees.insert(idx);
            } else if seg.contains('{') || seg.contains('}') {
                out.has_dynamic_template = true;
            }
        }
    } else if let Some(rest) = s.strip_prefix("/meshes/") {
        if let Some(seg) = rest.split('/').next() {
            if let Ok(idx) = seg.parse::<usize>() {
                out.excluded_meshes.insert(idx);
                out.has_mesh_pointer = true;
            } else if seg.contains('{') || seg.contains('}') {
                out.has_dynamic_template = true;
            }
        }
    } else if s == "/scenes" || s.starts_with("/scenes/") {
        out.has_dynamic_template = true;
    } else if s.starts_with("/accessors/") || s.starts_with("/bufferViews/") {
        out.has_accessor_or_bv_pointer = true;
    }
}

fn scan_pointers_recursive(val: &Value, out: &mut GlobalTargets) {
    match val {
        Value::String(s) => scan_pointer_string(s, out),
        Value::Array(arr) => {
            for v in arr {
                scan_pointers_recursive(v, out);
            }
        }
        Value::Object(map) => {
            for v in map.values() {
                scan_pointers_recursive(v, out);
            }
        }
        _ => {}
    }
}

fn is_pointer_trigger_op(op: &str) -> bool {
    matches!(
        op,
        "pointer/onSelect"
            | "event/onSelect"
            | "scene/onSelect"
            | "pointer/onHoverIn"
            | "event/onHoverIn"
            | "scene/onHoverIn"
            | "pointer/onHoverOut"
            | "event/onHoverOut"
            | "scene/onHoverOut"
    ) || op.ends_with("/onSelect")
        || op.ends_with("/onHoverIn")
        || op.ends_with("/onHoverOut")
}

fn check_khr_graph_triggers(graph_obj: &Map<String, Value>, out: &mut GlobalTargets) {
    let decls: Vec<&str> = graph_obj
        .get("declarations")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().map(|d| d.get("op").and_then(Value::as_str).unwrap_or("")).collect())
        .unwrap_or_default();
    let Some(gnodes) = graph_obj.get("nodes").and_then(Value::as_array) else {
        return;
    };
    for gn in gnodes {
        let Some(gmap) = gn.as_object() else {
            continue;
        };
        let op = gmap
            .get("op")
            .and_then(Value::as_str)
            .or_else(|| {
                gmap.get("declaration").and_then(json_usize).and_then(|di| decls.get(di).copied())
            })
            .unwrap_or("");
        if !is_pointer_trigger_op(op) {
            continue;
        }
        let cfg = gmap.get("configuration").and_then(Value::as_object);
        let vals = gmap.get("values").and_then(Value::as_object);
        let lookup = |k: &str| cfg.and_then(|m| m.get(k)).or_else(|| vals.and_then(|m| m.get(k)));
        let has_static_node = ["nodeIndex", "targetNode", "node"]
            .into_iter()
            .filter_map(lookup)
            .any(|v| !is_dynamic_socket_edge(v) && parse_u64_or_value_obj(v).is_some());
        let has_static_name = ["meshName", "nodeName"]
            .into_iter()
            .filter_map(lookup)
            .any(|v| !is_dynamic_socket_edge(v) && !parse_string_or_value_obj(v).is_empty());
        // Wildcard trigger (no static node/mesh target, negative index, or dynamic socket edge).
        if !has_static_node && !has_static_name {
            out.has_dynamic_template = true;
        }
    }
}

fn record_khr_target_key(k: &str, v: &Value, is_value_socket: bool, out: &mut GlobalTargets) {
    if is_value_socket && is_dynamic_socket_edge(v) {
        out.has_dynamic_template = true;
        return;
    }
    match k {
        "nodeIndex" | "targetNode" | "node" => {
            if let Some(idx) = parse_u64_or_value_obj(v) {
                out.excluded_subtrees.insert(idx);
            } else {
                for name in parse_string_or_value_obj(v) {
                    out.excluded_names.insert(name);
                }
            }
        }
        "meshIndex" | "targetMesh" | "mesh" => {
            if let Some(idx) = parse_u64_or_value_obj(v) {
                out.excluded_meshes.insert(idx);
            } else {
                for name in parse_string_or_value_obj(v) {
                    out.excluded_names.insert(name);
                }
            }
        }
        "meshName" | "nodeName" => {
            for name in parse_string_or_value_obj(v) {
                out.excluded_names.insert(name);
            }
        }
        _ => {}
    }
}

/// Walks a `KHR_interactivity` JSON subtree, capturing pointers, static node/mesh indices & names,
/// dynamic socket-wired target inputs, and wildcard pointer triggers while ignoring internal
/// graph wiring edges (`flows.<k>.node` and non-target `values.<k>.{node, socket}`).
fn scan_khr_interactivity(val: &Value, in_flows: bool, in_config: bool, out: &mut GlobalTargets) {
    match val {
        Value::String(s) => scan_pointer_string(s, out),
        Value::Array(arr) => {
            for v in arr {
                scan_khr_interactivity(v, in_flows, in_config, out);
            }
        }
        Value::Object(map) => {
            let is_socket_edge = map.contains_key("socket");
            for (k, v) in map {
                match k.as_str() {
                    "values" => {
                        if let Some(vmap) = v.as_object() {
                            for (sock, sval) in vmap {
                                if matches!(
                                    sock.as_str(),
                                    "nodeIndex"
                                        | "targetNode"
                                        | "node"
                                        | "meshIndex"
                                        | "targetMesh"
                                        | "mesh"
                                        | "meshName"
                                        | "nodeName"
                                ) {
                                    record_khr_target_key(sock, sval, true, out);
                                } else {
                                    scan_khr_interactivity(sval, false, false, out);
                                }
                            }
                        } else {
                            scan_khr_interactivity(v, false, false, out);
                        }
                    }
                    "nodeIndex" | "targetNode" | "meshIndex" | "targetMesh" | "meshName"
                    | "nodeName" => {
                        record_khr_target_key(k, v, false, out);
                        scan_khr_interactivity(v, false, in_config, out);
                    }
                    "node" if in_config || (!in_flows && !is_socket_edge) => {
                        record_khr_target_key("node", v, false, out);
                        scan_khr_interactivity(v, false, in_config, out);
                    }
                    "mesh" if in_config => {
                        record_khr_target_key("mesh", v, false, out);
                        scan_khr_interactivity(v, false, in_config, out);
                    }
                    "nodes" if in_config => {
                        if let Some(arr) = v.as_array() {
                            for item in arr {
                                if let Some(idx) = parse_u64_or_value_obj(item) {
                                    out.excluded_subtrees.insert(idx);
                                }
                            }
                        }
                    }
                    "meshes" if in_config => {
                        if let Some(arr) = v.as_array() {
                            for item in arr {
                                if let Some(idx) = parse_u64_or_value_obj(item) {
                                    out.excluded_meshes.insert(idx);
                                }
                            }
                        }
                    }
                    "flows" => scan_khr_interactivity(v, true, false, out),
                    "configuration" => scan_khr_interactivity(v, false, true, out),
                    _ => scan_khr_interactivity(v, in_flows, in_config, out),
                }
            }
        }
        _ => {}
    }
}

/// Collects node/mesh index & name references from arbitrary metadata (`extras`, non-safe XR traits).
fn collect_metadata_node_refs(val: &Value, out: &mut GlobalTargets) {
    match val {
        Value::String(s) => scan_pointer_string(s, out),
        Value::Array(arr) => {
            for v in arr {
                collect_metadata_node_refs(v, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                match k.as_str() {
                    "layers" => {
                        // Declared layer catalogs are handled separately and must not exclude layers.
                    }
                    "node" | "nodeIndex" | "targetNode" | "anchorNode" | "attachTo" | "parent"
                    | "parentNode" | "connectedBody" | "cameraTarget" | "followTarget" => {
                        if let Some(idx) = parse_u64_or_value_obj(v) {
                            out.excluded_subtrees.insert(idx);
                        } else {
                            let names = parse_string_or_value_obj(v);
                            if !names.is_empty() {
                                out.excluded_names.extend(names);
                            } else {
                                collect_metadata_node_refs(v, out);
                            }
                        }
                    }
                    "nodes" | "nodeIndices" | "targetNodes" => {
                        if let Some(arr) = v.as_array() {
                            for item in arr {
                                if let Some(idx) = parse_u64_or_value_obj(item) {
                                    out.excluded_subtrees.insert(idx);
                                } else {
                                    let names = parse_string_or_value_obj(item);
                                    if !names.is_empty() {
                                        out.excluded_names.extend(names);
                                    } else {
                                        collect_metadata_node_refs(item, out);
                                    }
                                }
                            }
                        }
                    }
                    "target" | "nodeName" | "meshName" | "root" | "mid" | "effector" | "pole" => {
                        let names = parse_string_or_value_obj(v);
                        if !names.is_empty() {
                            out.excluded_names.extend(names);
                        } else {
                            collect_metadata_node_refs(v, out);
                        }
                    }
                    "mesh" | "meshIndex" | "targetMesh" => {
                        if let Some(idx) = parse_exact_nonneg_index_or_value(v, false) {
                            out.excluded_meshes.insert(idx);
                        } else {
                            let names = parse_string_or_value_obj(v);
                            if !names.is_empty() {
                                out.excluded_names.extend(names);
                            } else {
                                collect_metadata_node_refs(v, out);
                            }
                        }
                    }
                    "meshes" => {
                        if let Some(arr) = v.as_array() {
                            for item in arr {
                                if let Some(idx) = parse_exact_nonneg_index_or_value(item, false) {
                                    out.excluded_meshes.insert(idx);
                                } else {
                                    let names = parse_string_or_value_obj(item);
                                    if !names.is_empty() {
                                        out.excluded_names.extend(names);
                                    } else {
                                        collect_metadata_node_refs(item, out);
                                    }
                                }
                            }
                        }
                    }
                    _ => collect_metadata_node_refs(v, out),
                }
            }
        }
        _ => {}
    }
}

fn parse_exact_nonneg_index_or_value(v: &Value, allow_digit_str: bool) -> Option<usize> {
    if let Some(idx) = parse_exact_nonneg_index_scalar(v, allow_digit_str) {
        return Some(idx);
    }
    if let Some(arr) = v.as_array() {
        if arr.len() == 1 {
            return parse_exact_nonneg_index_scalar(&arr[0], allow_digit_str);
        }
        return None;
    }
    if let Some(inner) = v.as_object().and_then(|m| m.get("value")) {
        if let Some(idx) = parse_exact_nonneg_index_scalar(inner, allow_digit_str) {
            return Some(idx);
        }
        if let Some(arr) = inner.as_array() {
            if arr.len() == 1 {
                return parse_exact_nonneg_index_scalar(&arr[0], allow_digit_str);
            }
        }
    }
    None
}

fn collect_declared_layers(val: &Value, out: &mut HashSet<String>) {
    let Some(arr) = val.as_array() else {
        return;
    };
    for item in arr {
        let name = item
            .as_str()
            .or_else(|| item.get("name").and_then(Value::as_str))
            .or_else(|| item.get("id").and_then(Value::as_str));
        if let Some(s) = name {
            let t = s.trim();
            if !t.is_empty() {
                out.insert(t.to_string());
            }
        }
    }
}

fn collect_global_extras(extras: &Value, out: &mut GlobalTargets) {
    let Some(obj) = extras.as_object() else {
        return;
    };
    if let Some(layers) = obj.get("layers") {
        collect_declared_layers(layers, &mut out.declared_layers);
    }
    if let Some(xr_layers) = obj.get("xr").and_then(|x| x.get("layers")) {
        collect_declared_layers(xr_layers, &mut out.declared_layers);
    }
    collect_metadata_node_refs(extras, out);
}

fn collect_global_targets(gltf: &Value, nodes: &[Value]) -> GlobalTargets {
    let mut out = GlobalTargets::default();

    // 1. Full-document JSON pointer scan (covers asset, scenes, nodes, meshes, materials,
    //    cameras, skins, animations, extensions, and top-level/nested extras).
    scan_pointers_recursive(gltf, &mut out);

    // 2. Animation channel node targets.
    if let Some(anims) = gltf.get("animations").and_then(Value::as_array) {
        for anim in anims {
            if let Some(channels) = anim.get("channels").and_then(Value::as_array) {
                for ch in channels {
                    if let Some(n) =
                        ch.get("target").and_then(|t| t.get("node")).and_then(json_usize)
                    {
                        out.excluded_subtrees.insert(n);
                    }
                }
            }
        }
    }

    // 3. KHR_interactivity targets, dynamic socket edges, and wildcard triggers.
    if let Some(khr) = gltf.get("extensions").and_then(|e| e.get("KHR_interactivity")) {
        scan_khr_interactivity(khr, false, false, &mut out);
        if let Some(kmap) = khr.as_object() {
            if let Some(graphs) = kmap.get("graphs").and_then(Value::as_array) {
                for g in graphs {
                    if let Some(gm) = g.as_object() {
                        check_khr_graph_triggers(gm, &mut out);
                    }
                }
            }
            if kmap.contains_key("nodes") {
                check_khr_graph_triggers(kmap, &mut out);
            }
        }
    }

    // 4. Skins (joints, skeleton).
    if let Some(skins) = gltf.get("skins").and_then(Value::as_array) {
        for skin in skins {
            if let Some(s) = skin.get("skeleton").and_then(json_usize) {
                out.excluded_subtrees.insert(s);
            }
            if let Some(joints) = skin.get("joints").and_then(Value::as_array) {
                for j in joints {
                    if let Some(ji) = json_usize(j) {
                        out.excluded_subtrees.insert(ji);
                    }
                }
            }
        }
    }

    // 5. Asset, scene, and top-level glTF extras.
    if let Some(ge) = gltf.get("extras") {
        collect_global_extras(ge, &mut out);
    }
    if let Some(ae) = gltf.get("asset").and_then(|a| a.get("extras")) {
        collect_global_extras(ae, &mut out);
    }
    if let Some(scenes) = gltf.get("scenes").and_then(Value::as_array) {
        for sc in scenes {
            if let Some(se) = sc.get("extras") {
                collect_global_extras(se, &mut out);
            }
        }
    }

    // 6. Cross-node references inside nodes' own extensions & non-safe extras.
    for node in nodes {
        if let Some(exts) = node.get("extensions").and_then(Value::as_object) {
            if let Some(ids) =
                exts.get("MSFT_lod").and_then(|l| l.get("ids")).and_then(Value::as_array)
            {
                for id in ids {
                    if let Some(ni) = json_usize(id) {
                        out.excluded_subtrees.insert(ni);
                    }
                }
            }
            for k in ["ANDROID_xr_scenecore", "MOZ_hubs_components"] {
                if let Some(ev) = exts.get(k) {
                    let mut tmp = SafeMeta::default();
                    if !parse_safe_meta_object(ev, true, &mut tmp) {
                        collect_metadata_node_refs(ev, &mut out);
                    }
                }
            }
        }
        if let Some(extras) = node.get("extras") {
            if parse_safe_extras(Some(extras)).is_none() {
                collect_metadata_node_refs(extras, &mut out);
            }
            if let Some(levels) = extras
                .get("xr")
                .and_then(|x| x.get("lod"))
                .and_then(|l| l.get("levels"))
                .and_then(Value::as_array)
            {
                if let Some(children) = node.get("children").and_then(Value::as_array) {
                    for lvl in levels {
                        if let Some(ci) = lvl.get("childIndex").and_then(json_usize) {
                            if let Some(ni) = children.get(ci).and_then(json_usize) {
                                out.excluded_subtrees.insert(ni);
                            }
                        }
                    }
                }
            }
        }
    }

    out
}

fn supported_attr_comps(semantic: &str, ty: &str) -> Option<usize> {
    match (semantic, ty) {
        ("POSITION", "VEC3") | ("NORMAL", "VEC3") | ("COLOR_0", "VEC3") => Some(3),
        ("TANGENT", "VEC4") | ("COLOR_0", "VEC4") => Some(4),
        ("TEXCOORD_0", "VEC2")
        | ("TEXCOORD_1", "VEC2")
        | ("TEXCOORD_2", "VEC2")
        | ("TEXCOORD_3", "VEC2") => Some(2),
        _ => None,
    }
}

fn accessor_bv_is_plain_buffer0(acc: &Value, bvs: &[Value], bin_len: usize) -> bool {
    if acc.get("sparse").is_some()
        || acc.get("extensions").and_then(Value::as_object).is_some_and(|m| !m.is_empty())
    {
        return false;
    }
    let Some(bvi) = acc.get("bufferView").and_then(json_usize) else {
        return false;
    };
    let Some(bv) = bvs.get(bvi) else {
        return false;
    };
    if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
        return false;
    }
    if bv.get("extensions").and_then(Value::as_object).is_some_and(|m| !m.is_empty()) {
        return false;
    }
    let Ok(off) = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)) else {
        return false;
    };
    let Some(len) = bv.get("byteLength").and_then(json_usize) else {
        return false;
    };
    off.checked_add(len).is_some_and(|e| e <= bin_len)
}

fn decode_and_transform_prim(
    cand: &CandidatePrim,
    accs: &[Value],
    bvs: &[Value],
    bin: &[u8],
) -> Option<DecodedPrim> {
    let (flip_winding, upper3_cols, normal_cols) = upper3_frames(&cand.world_mat)?;
    debug_assert_eq!(flip_winding, cand.world_det_neg);

    let mut indices = if let Some(ii) = cand.index_accessor {
        let acc = accs.get(ii)?;
        let raw = read_accessor_u32(acc, bvs, bin)?;
        if raw.len() < 3 || !raw.len().is_multiple_of(3) {
            return None;
        }
        if raw.iter().any(|&idx| (idx as usize) >= cand.vert_count) {
            return None;
        }
        raw
    } else {
        if cand.vert_count < 3 || !cand.vert_count.is_multiple_of(3) {
            return None;
        }
        let end = u32::try_from(cand.vert_count).ok()?;
        (0..end).collect()
    };

    if flip_winding {
        for tri in indices.chunks_exact_mut(3) {
            tri.swap(1, 2);
        }
    }

    let mut pos_min = [f32::INFINITY; 3];
    let mut pos_max = [f32::NEG_INFINITY; 3];
    let mut attrs = Vec::with_capacity(cand.attr_accessors.len());

    for (sem, ai, comps) in &cand.attr_accessors {
        let acc = accs.get(*ai)?;
        let comp_type = acc.get("componentType")?.as_u64()?;
        let normalized = acc.get("normalized").and_then(Value::as_bool).unwrap_or(false);
        // Reject unnormalized integer NORMAL / TANGENT attributes (invalid glTF 2.0).
        if (sem == "NORMAL" || sem == "TANGENT") && comp_type != 5126 && !normalized {
            return None;
        }
        let mut data = read_accessor_f32(acc, bvs, bin, *comps)?;
        if data.len() != cand.vert_count.checked_mul(*comps)? {
            return None;
        }
        if data.iter().any(|v| !v.is_finite()) {
            return None;
        }
        match sem.as_str() {
            "POSITION" => {
                for ch in data.chunks_exact_mut(3) {
                    let tp = transform_point_f64(&cand.world_mat, [ch[0], ch[1], ch[2]])?;
                    ch.copy_from_slice(&tp);
                    for axis in 0..3 {
                        pos_min[axis] = pos_min[axis].min(tp[axis]);
                        pos_max[axis] = pos_max[axis].max(tp[axis]);
                    }
                }
            }
            "NORMAL" => {
                for ch in data.chunks_exact_mut(3) {
                    let tn =
                        transform_dir_cols(&normal_cols, [ch[0], ch[1], ch[2]], [0.0, 0.0, 1.0]);
                    ch.copy_from_slice(&tn);
                }
            }
            "TANGENT" => {
                for ch in data.chunks_exact_mut(4) {
                    let tt =
                        transform_dir_cols(&upper3_cols, [ch[0], ch[1], ch[2]], [1.0, 0.0, 0.0]);
                    ch[0] = tt[0];
                    ch[1] = tt[1];
                    ch[2] = tt[2];
                    // Canonicalize handedness to +/-1.0 and negate under mirrored transforms.
                    let w = if ch[3] < 0.0 { -1.0f32 } else { 1.0f32 };
                    ch[3] = if flip_winding { -w } else { w };
                }
            }
            _ => {
                for v in &mut data {
                    *v = clean_f32(*v);
                }
            }
        }
        attrs.push(data);
    }

    if !pos_min.iter().chain(pos_max.iter()).all(|v| v.is_finite()) {
        return None;
    }

    Some(DecodedPrim {
        node_idx: cand.node_idx,
        prim_idx: cand.prim_idx,
        vert_count: cand.vert_count,
        attrs,
        indices,
        pos_min,
        pos_max,
    })
}

fn estimate_chunk_output_bytes(
    total_verts: usize,
    total_indices: usize,
    bytes_per_vert: usize,
) -> Option<usize> {
    let v_bytes = total_verts.checked_mul(bytes_per_vert)?;
    let idx_elem = if total_verts >= U16_VERTEX_LIMIT { 4usize } else { 2usize };
    let i_bytes = total_indices.checked_mul(idx_elem)?;
    v_bytes.checked_add(i_bytes)
}

fn sanitize_layer_slug(layer: Option<&str>) -> String {
    let Some(raw) = layer else {
        return "default".to_string();
    };
    let mut slug = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            slug.push(ch);
        } else {
            slug.push('_');
        }
        if slug.len() >= 32 {
            break;
        }
    }
    let trimmed = slug.trim_matches('_');
    if trimmed.is_empty() {
        "layer".to_string()
    } else {
        trimmed.to_string()
    }
}

fn build_batch_node_extras(key: &BatchKey, wt: &WalkthroughMeta) -> Option<Value> {
    let mut extras = Map::new();
    let mut xr = Map::new();

    if let Some(ref owner) = key.semantic_owner {
        extras.insert("semanticId".to_string(), Value::String(owner.id.clone()));
        if let Some(ref ty) = owner.semantic_type {
            extras.insert("semanticType".to_string(), Value::String(ty.clone()));
        }
    }
    if let Some(ref layer) = key.layer {
        extras.insert("layer".to_string(), Value::String(layer.clone()));
        xr.insert("layer".to_string(), Value::String(layer.clone()));
    }
    if key.cast_shadow.is_some() || key.receive_shadow.is_some() {
        let mut sh = Map::new();
        if let Some(c) = key.cast_shadow {
            sh.insert("cast".to_string(), Value::Bool(c));
        }
        if let Some(r) = key.receive_shadow {
            sh.insert("receive".to_string(), Value::Bool(r));
        }
        extras.insert("shadow".to_string(), Value::Object(sh));
    }
    if key.bounds_ignore {
        extras.insert("boundsIgnore".to_string(), Value::Bool(true));
        xr.insert("boundsIgnore".to_string(), Value::Bool(true));
    }
    if key.no_occlusion {
        extras.insert("noOcclusion".to_string(), Value::Bool(true));
        xr.insert("noOcclusion".to_string(), Value::Bool(true));
    }
    if let Some(sc) = key.section_cap {
        extras.insert("sectionCap".to_string(), Value::Bool(sc));
    }
    for (k, v) in &wt.top_flags {
        xr.insert(k.clone(), v.clone());
        if k == "walkable" {
            // `walkthrough.ts` reads top-level `meta.walkable ?? xr.navigable`.
            extras.insert("walkable".to_string(), v.clone());
        }
    }
    if let Some(ref nested) = wt.nested_walkthrough {
        let mut sub = Map::new();
        for (k, v) in nested {
            sub.insert(k.clone(), v.clone());
            if k == "walkable" && !extras.contains_key("walkable") {
                extras.insert("walkable".to_string(), v.clone());
            }
        }
        xr.insert("walkthrough".to_string(), Value::Object(sub));
    }
    if !xr.is_empty() {
        extras.insert("xr".to_string(), Value::Object(xr));
    }
    if extras.is_empty() {
        None
    } else {
        Some(Value::Object(extras))
    }
}

fn collect_mesh_refs_in_ext_and_extras(
    val: &Value,
    in_ext: bool,
    in_extras: bool,
    mesh_count: usize,
    out: &mut BTreeSet<usize>,
) {
    match val {
        Value::Array(arr) => {
            for v in arr {
                collect_mesh_refs_in_ext_and_extras(v, in_ext, in_extras, mesh_count, out);
            }
        }
        Value::Object(map) => {
            let active = in_ext || in_extras;
            for (k, v) in map {
                if active && matches!(k.as_str(), "mesh" | "meshIndex" | "targetMesh") {
                    if let Some(idx) = parse_exact_nonneg_index_or_value(v, in_ext) {
                        if idx < mesh_count {
                            out.insert(idx);
                        }
                    } else {
                        collect_mesh_refs_in_ext_and_extras(v, in_ext, in_extras, mesh_count, out);
                    }
                } else if active && k == "meshes" {
                    if let Some(arr) = v.as_array() {
                        for item in arr {
                            if let Some(idx) = parse_exact_nonneg_index_or_value(item, in_ext) {
                                if idx < mesh_count {
                                    out.insert(idx);
                                }
                            } else {
                                collect_mesh_refs_in_ext_and_extras(
                                    item, in_ext, in_extras, mesh_count, out,
                                );
                            }
                        }
                    }
                } else {
                    collect_mesh_refs_in_ext_and_extras(
                        v,
                        in_ext || k == "extensions",
                        in_extras || k == "extras",
                        mesh_count,
                        out,
                    );
                }
            }
        }
        _ => {}
    }
}

fn remap_mesh_scalar(v: &mut Value, allow_digit_str: bool, remap: &HashMap<usize, usize>) -> bool {
    if let Some(old) = parse_exact_nonneg_index_scalar(v, allow_digit_str) {
        if let Some(&new_idx) = remap.get(&old) {
            *v = if v.is_string() { Value::String(new_idx.to_string()) } else { json!(new_idx) };
        }
        return true;
    }
    false
}

fn remap_mesh_index_value(
    v: &mut Value,
    allow_digit_str: bool,
    remap: &HashMap<usize, usize>,
) -> bool {
    if remap_mesh_scalar(v, allow_digit_str, remap) {
        return true;
    }
    if let Some(arr) = v.as_array_mut() {
        if arr.len() == 1 {
            return remap_mesh_scalar(&mut arr[0], allow_digit_str, remap);
        }
        return false;
    }
    if let Some(inner) = v.as_object_mut().and_then(|m| m.get_mut("value")) {
        if remap_mesh_scalar(inner, allow_digit_str, remap) {
            return true;
        }
        if let Some(arr) = inner.as_array_mut() {
            if arr.len() == 1 {
                return remap_mesh_scalar(&mut arr[0], allow_digit_str, remap);
            }
        }
    }
    false
}

fn remap_mesh_refs_recursive(
    val: &mut Value,
    in_ext: bool,
    in_extras: bool,
    remap: &HashMap<usize, usize>,
    remap_pointers: bool,
) {
    match val {
        Value::String(s) if remap_pointers => {
            if let Some(rest) = s.strip_prefix("/meshes/") {
                let (seg, tail) = match rest.find('/') {
                    Some(pos) => (&rest[..pos], &rest[pos..]),
                    None => (rest, ""),
                };
                if let Ok(old_idx) = seg.parse::<usize>() {
                    if let Some(&new_idx) = remap.get(&old_idx) {
                        *s = format!("/meshes/{}{}", new_idx, tail);
                    }
                }
            }
        }
        Value::Array(arr) => {
            for v in arr.iter_mut() {
                remap_mesh_refs_recursive(v, in_ext, in_extras, remap, remap_pointers);
            }
        }
        Value::Object(map) => {
            let active = in_ext || in_extras;
            for (k, v) in map.iter_mut() {
                if active && matches!(k.as_str(), "mesh" | "meshIndex" | "targetMesh") {
                    if !remap_mesh_index_value(v, in_ext, remap) {
                        remap_mesh_refs_recursive(v, in_ext, in_extras, remap, remap_pointers);
                    }
                } else if active && k == "meshes" {
                    if let Some(arr) = v.as_array_mut() {
                        for item in arr.iter_mut() {
                            if !remap_mesh_index_value(item, in_ext, remap) {
                                remap_mesh_refs_recursive(
                                    item,
                                    in_ext,
                                    in_extras,
                                    remap,
                                    remap_pointers,
                                );
                            }
                        }
                    }
                } else {
                    remap_mesh_refs_recursive(
                        v,
                        in_ext || k == "extensions",
                        in_extras || k == "extras",
                        remap,
                        remap_pointers,
                    );
                }
            }
        }
        _ => {}
    }
}

fn remap_extension_accessors(val: &mut Value, in_ext: bool, remap: &HashMap<usize, usize>) {
    match val {
        Value::Array(arr) => {
            for v in arr.iter_mut() {
                remap_extension_accessors(v, in_ext, remap);
            }
        }
        Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                if in_ext && k == "accessor" {
                    if let Some(old) = json_usize(v) {
                        if let Some(&new_idx) = remap.get(&old) {
                            *v = json!(new_idx);
                        }
                    }
                } else if in_ext && k == "accessors" {
                    if let Some(arr) = v.as_array_mut() {
                        for item in arr.iter_mut() {
                            if let Some(old) = json_usize(item) {
                                if let Some(&new_idx) = remap.get(&old) {
                                    *item = json!(new_idx);
                                }
                            }
                        }
                    }
                } else {
                    remap_extension_accessors(v, in_ext || k == "extensions", remap);
                }
            }
        }
        _ => {}
    }
}

fn value_contains_any_key(val: &Value, keys: &[&str]) -> bool {
    match val {
        Value::Array(a) => a.iter().any(|v| value_contains_any_key(v, keys)),
        Value::Object(m) => {
            m.iter().any(|(k, v)| keys.contains(&k.as_str()) || value_contains_any_key(v, keys))
        }
        _ => false,
    }
}

fn any_mesh_uses_quantization(meshes: &[Value], accs: &[Value]) -> bool {
    let check_attr = |sem: &str, ai: usize| -> bool {
        let Some(acc) = accs.get(ai) else {
            return false;
        };
        let Some(ct) = acc.get("componentType").and_then(Value::as_u64) else {
            return false;
        };
        let normalized = acc.get("normalized").and_then(Value::as_bool) == Some(true);
        if sem == "POSITION" || sem == "NORMAL" || sem == "TANGENT" {
            matches!(ct, 5120..=5123)
        } else if sem.starts_with("TEXCOORD_") || sem.starts_with("COLOR_") {
            matches!(ct, 5120 | 5122) || (matches!(ct, 5121 | 5123) && !normalized)
        } else {
            false
        }
    };
    for mesh in meshes {
        let Some(prims) = mesh.get("primitives").and_then(Value::as_array) else {
            continue;
        };
        for prim in prims {
            if let Some(attrs) = prim.get("attributes").and_then(Value::as_object) {
                for (sem, v) in attrs {
                    if let Some(ai) = json_usize(v) {
                        if check_attr(sem, ai) {
                            return true;
                        }
                    }
                }
            }
            if let Some(targets) = prim.get("targets").and_then(Value::as_array) {
                for tgt in targets {
                    if let Some(tmap) = tgt.as_object() {
                        for (sem, v) in tmap {
                            if let Some(ai) = json_usize(v) {
                                if check_attr(sem, ai) {
                                    return true;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    false
}

/// Merges compatible static `TRIANGLES` mesh primitives in the active scene of a binary glTF 2.0
/// (GLB) container into deterministic world-space draw-call batches.
///
/// Supports standard single-buffer binary GLBs (including `KHR_mesh_quantization`) as well as
/// `EXT_meshopt_compression` / `KHR_meshopt_compression` GLBs (decompressed transparently when at
/// least one batch is emitted; otherwise the original input bytes are returned untouched).
///
/// Safe pass-through: returns the original input bytes unchanged when `mode == BatchStaticMode::Off`,
/// when external buffer URIs or extra non-fallback buffers are present, when dynamic pointer
/// templates / socket-wired interactivity targets / wildcard pointer triggers are present, or when
/// no batch group contains at least 2 compatible primitives.
pub fn batch_static_glb(
    glb: &[u8],
    mode: BatchStaticMode,
) -> Result<(Vec<u8>, BatchStaticStats), String> {
    if mode == BatchStaticMode::Off {
        return Ok((glb.to_vec(), BatchStaticStats::default()));
    }
    let (mut gltf, bin) = {
        let (g, b) = parse_glb_chunks(glb)?;
        let Some(buffers) = g.get("buffers").and_then(Value::as_array) else {
            return Ok((glb.to_vec(), BatchStaticStats::default()));
        };
        if buffers.is_empty()
            || buffers[0].get("uri").is_some()
            || is_meshopt_fallback_buffer(&buffers[0])
        {
            return Ok((glb.to_vec(), BatchStaticStats::default()));
        }
        if has_meshopt_buffer_views(&g) {
            if !buffers.iter().skip(1).all(is_meshopt_fallback_buffer) {
                return Ok((glb.to_vec(), BatchStaticStats::default()));
            }
            let decoded = decompress_meshopt_glb(glb)?;
            parse_glb_chunks(&decoded)?
        } else if buffers.len() != 1 {
            return Ok((glb.to_vec(), BatchStaticStats::default()));
        } else {
            (g, b)
        }
    };

    let buf0_is_fallback = gltf
        .get("buffers")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .is_some_and(is_meshopt_fallback_buffer);

    let nodes = gltf.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    let meshes = gltf.get("meshes").and_then(Value::as_array).cloned().unwrap_or_default();
    let materials = gltf.get("materials").and_then(Value::as_array).cloned().unwrap_or_default();
    let accs = gltf.get("accessors").and_then(Value::as_array).cloned().unwrap_or_default();
    let bvs = gltf.get("bufferViews").and_then(Value::as_array).cloned().unwrap_or_default();
    let scenes = gltf.get("scenes").and_then(Value::as_array).cloned().unwrap_or_default();

    if nodes.is_empty() || meshes.is_empty() || scenes.is_empty() {
        return Ok((glb.to_vec(), BatchStaticStats::default()));
    }
    let active_scene_idx = gltf.get("scene").and_then(json_usize).unwrap_or(0);
    let Some(active_scene) = scenes.get(active_scene_idx) else {
        return Ok((glb.to_vec(), BatchStaticStats::default()));
    };

    // Count distinct scenes reaching each node + active-scene visit multiplicity (iterative,
    // cycle-safe) and record parent/child counts for O(N) pruning.
    let mut scene_reach_count = vec![0usize; nodes.len()];
    let mut active_visit_count = vec![0usize; nodes.len()];
    let mut parent_of: Vec<Option<usize>> = vec![None; nodes.len()];
    let mut live_children = vec![0usize; nodes.len()];
    let mut active_mesh_nodes: HashSet<usize> = HashSet::new();

    for (si, sc) in scenes.iter().enumerate() {
        let mut seen_in_scene = vec![false; nodes.len()];
        let mut stack: Vec<(usize, Option<usize>)> = sc
            .get("nodes")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .rev()
                    .filter_map(json_usize)
                    .filter(|&ni| ni < nodes.len())
                    .map(|ni| (ni, None))
                    .collect()
            })
            .unwrap_or_default();
        while let Some((ni, parent)) = stack.pop() {
            if si == active_scene_idx {
                active_visit_count[ni] = active_visit_count[ni].saturating_add(1);
                if active_visit_count[ni] == 1 {
                    parent_of[ni] = parent;
                }
                if nodes[ni].get("mesh").and_then(json_usize).is_some_and(|mi| mi < meshes.len()) {
                    active_mesh_nodes.insert(ni);
                }
            }
            if seen_in_scene[ni] {
                continue;
            }
            seen_in_scene[ni] = true;
            scene_reach_count[ni] += 1;
            if let Some(children) = nodes[ni].get("children").and_then(Value::as_array) {
                if si == active_scene_idx {
                    live_children[ni] = children.len();
                }
                for c in children.iter().rev() {
                    if let Some(ci) = json_usize(c) {
                        if ci < nodes.len() {
                            stack.push((ci, Some(ni)));
                        }
                    }
                }
            }
        }
    }

    let mut stats =
        BatchStaticStats { input_mesh_nodes: active_mesh_nodes.len(), ..Default::default() };
    if active_mesh_nodes.is_empty() {
        return Ok((glb.to_vec(), stats));
    }

    let mut targets = collect_global_targets(&gltf, &nodes);
    if targets.has_dynamic_template || targets.has_accessor_or_bv_pointer {
        stats.excluded_nodes = stats.input_mesh_nodes;
        return Ok((glb.to_vec(), stats));
    }

    // Exclude any node reachable from >1 scene or visited >1 time in the active scene (cycle/DAG).
    for ni in 0..nodes.len() {
        if scene_reach_count[ni] > 1 || active_visit_count[ni] > 1 {
            targets.excluded_subtrees.insert(ni);
        }
    }

    let mat_ok: Vec<bool> = materials.iter().map(is_material_batchable).collect();

    // Iterative pre-order DFS over the active scene (safe for arbitrarily deep node chains).
    #[derive(Clone)]
    struct Inherited {
        world: [f64; 16],
        world_valid: bool,
        excluded: bool,
        layer: Option<String>,
        cast_shadow: Option<bool>,
        receive_shadow: Option<bool>,
        bounds_ignore: bool,
        no_occlusion: bool,
        section_cap: Option<bool>,
        walkthrough: WalkthroughMeta,
        ancestor_explicit_id: bool,
        semantic_owner: Option<SemanticOwner>,
    }

    let mut groups: BTreeMap<BatchKey, (WalkthroughMeta, Vec<CandidatePrim>)> = BTreeMap::new();
    let mut excluded_mesh_nodes: HashSet<usize> = HashSet::new();
    let mut subtree_excluded = vec![false; nodes.len()];
    let mut node_has_explicit_id = vec![false; nodes.len()];
    let mut visited = vec![false; nodes.len()];

    let root_inh = Inherited {
        world: mat4_identity_f64(),
        world_valid: true,
        excluded: false,
        layer: None,
        cast_shadow: None,
        receive_shadow: None,
        bounds_ignore: false,
        no_occlusion: false,
        section_cap: None,
        walkthrough: WalkthroughMeta::default(),
        ancestor_explicit_id: false,
        semantic_owner: None,
    };
    let mut dfs_stack: Vec<(usize, bool, Inherited)> = active_scene
        .get("nodes")
        .and_then(Value::as_array)
        .map(|roots| {
            roots
                .iter()
                .rev()
                .filter_map(json_usize)
                .filter(|&ri| ri < nodes.len())
                .map(|ri| (ri, true, root_inh.clone()))
                .collect()
        })
        .unwrap_or_default();

    while let Some((ni, is_root, inh)) = dfs_stack.pop() {
        if visited[ni] {
            continue;
        }
        visited[ni] = true;
        let node = &nodes[ni];
        let name = node.get("name").and_then(Value::as_str).unwrap_or("");
        let name_trimmed = name.trim();
        let has_children =
            node.get("children").and_then(Value::as_array).is_some_and(|c| !c.is_empty());

        let (world, world_valid, world_det_neg) = if inh.world_valid {
            if let Some(local) = node_local_mat4_f64(node) {
                let w = mat4_mul_f64(&inh.world, &local);
                if is_valid_affine_mat4(&w) {
                    if let Some((det_neg, _, _)) = upper3_frames(&w) {
                        (w, true, det_neg)
                    } else {
                        (w, false, false)
                    }
                } else {
                    (w, false, false)
                }
            } else {
                (inh.world, false, false)
            }
        } else {
            (inh.world, false, false)
        };

        let mut safe_meta_opt = parse_safe_extras(node.get("extras"));
        let (ext_subtree_safe, has_attachment) = match safe_meta_opt.as_mut() {
            Some(meta) => check_node_extensions(node, meta),
            None => {
                let mut scratch = SafeMeta::default();
                check_node_extensions(node, &mut scratch)
            }
        };
        let has_skin = node.get("skin").is_some();
        let has_weights =
            node.get("weights").and_then(Value::as_array).is_some_and(|w| !w.is_empty());
        let is_internal_node = name_trimmed.starts_with("__");

        let node_excludes_subtree = inh.excluded
            || targets.excluded_subtrees.contains(&ni)
            || (!name_trimmed.is_empty() && targets.excluded_names.contains(name_trimmed))
            || is_internal_node
            || has_skin
            || has_weights
            || !ext_subtree_safe
            || safe_meta_opt.is_none();

        if node_excludes_subtree {
            subtree_excluded[ni] = true;
        }

        let safe_meta = safe_meta_opt.unwrap_or_default();
        let declared_layer_here = (!name_trimmed.is_empty()
            && targets.declared_layers.contains(name_trimmed))
        .then(|| name_trimmed.to_string());
        // Match Web/iOS/Android LayersController: top-level named ancestor groups define a layer
        // when no explicit `extras.layer` / `extras.xr.layer` is set.
        let top_group_layer =
            (is_root && has_children && !is_internal_node && !is_auto_generated_name(name))
                .then(|| name_trimmed.to_string());
        let effective_layer = safe_meta
            .layer
            .clone()
            .or(declared_layer_here)
            .or(top_group_layer)
            .or_else(|| inh.layer.clone());
        let effective_cast = safe_meta.cast_shadow.or(inh.cast_shadow);
        let effective_recv = safe_meta.receive_shadow.or(inh.receive_shadow);
        let effective_bounds_ignore = safe_meta.bounds_ignore.unwrap_or(inh.bounds_ignore)
            || (inh.bounds_ignore && safe_meta.bounds_ignore != Some(false));
        let mut effective_no_occlusion = safe_meta.no_occlusion.unwrap_or(inh.no_occlusion);
        let effective_section_cap = safe_meta.section_cap.or(inh.section_cap);
        let mut effective_wt = inh.walkthrough.clone();
        effective_wt.override_with(&safe_meta.walkthrough);
        let effective_explicit_id =
            inh.ancestor_explicit_id || safe_meta.has_explicit_id || !is_auto_generated_name(name);
        node_has_explicit_id[ni] = effective_explicit_id;
        let semantic_owner = match safe_meta.semantic_id {
            Some(ref id) => Some(SemanticOwner {
                node_idx: ni,
                id: id.clone(),
                semantic_type: safe_meta.semantic_type.clone(),
            }),
            None => inh.semantic_owner.clone(),
        };

        if let Some(mi) = node.get("mesh").and_then(json_usize) {
            if let Some(mesh) = meshes.get(mi) {
                let mesh_name = mesh.get("name").and_then(Value::as_str).unwrap_or("");
                let mesh_name_trimmed = mesh_name.trim();
                let mesh_name_excluded = mesh_name_trimmed.starts_with("__")
                    || (!mesh_name_trimmed.is_empty()
                        && targets.excluded_names.contains(mesh_name_trimmed));
                let mesh_ext_unsafe = mesh
                    .get("extensions")
                    .and_then(Value::as_object)
                    .is_some_and(|m| !m.is_empty());
                let mesh_has_weights =
                    mesh.get("weights").and_then(Value::as_array).is_some_and(|w| !w.is_empty());
                let mesh_meta_opt = parse_safe_extras(mesh.get("extras"));
                if let Some(ref mm) = mesh_meta_opt {
                    effective_no_occlusion =
                        safe_meta.no_occlusion.or(mm.no_occlusion).unwrap_or(inh.no_occlusion);
                }
                let preserve_id_blocked = mode == BatchStaticMode::PreserveIds
                    && (effective_explicit_id
                        || !is_auto_generated_name(mesh_name)
                        || mesh_meta_opt.as_ref().is_some_and(|m| m.has_explicit_id));

                if node_excludes_subtree
                    || !world_valid
                    || has_attachment
                    || preserve_id_blocked
                    || targets.excluded_meshes.contains(&mi)
                    || mesh_name_excluded
                    || mesh_ext_unsafe
                    || mesh_has_weights
                    // A shared mesh can't own an ID; only nodes identify objects.
                    || mesh_meta_opt.as_ref().is_none_or(|m| m.semantic_id.is_some())
                {
                    excluded_mesh_nodes.insert(ni);
                } else {
                    let mesh_meta = mesh_meta_opt.unwrap();
                    let final_layer = safe_meta
                        .layer
                        .clone()
                        .or(mesh_meta.layer)
                        .or_else(|| effective_layer.clone());
                    let final_cast =
                        safe_meta.cast_shadow.or(mesh_meta.cast_shadow).or(inh.cast_shadow);
                    let final_recv = safe_meta
                        .receive_shadow
                        .or(mesh_meta.receive_shadow)
                        .or(inh.receive_shadow);
                    let final_bounds_ignore = safe_meta
                        .bounds_ignore
                        .or(mesh_meta.bounds_ignore)
                        .unwrap_or(inh.bounds_ignore);
                    let final_no_occlusion = effective_no_occlusion;
                    let final_section_cap =
                        safe_meta.section_cap.or(mesh_meta.section_cap).or(inh.section_cap);
                    let mut final_wt = inh.walkthrough.clone();
                    final_wt.override_with(&mesh_meta.walkthrough);
                    final_wt.override_with(&safe_meta.walkthrough);
                    let wt_key = final_wt.canonical_key();

                    let prims = mesh
                        .get("primitives")
                        .and_then(Value::as_array)
                        .map(Vec::as_slice)
                        .unwrap_or(&[]);
                    let mut eligible_count = 0usize;

                    for (pi, prim) in prims.iter().enumerate() {
                        if prim.get("mode").and_then(Value::as_u64).unwrap_or(4) != 4 {
                            continue;
                        }
                        if prim
                            .get("targets")
                            .and_then(Value::as_array)
                            .is_some_and(|t| !t.is_empty())
                            || prim
                                .get("extensions")
                                .and_then(Value::as_object)
                                .is_some_and(|m| !m.is_empty())
                            || prim
                                .get("extras")
                                .and_then(Value::as_object)
                                .is_some_and(|m| !m.is_empty())
                        {
                            continue;
                        }
                        let mat_idx = match prim.get("material") {
                            None | Some(Value::Null) => None,
                            Some(v) => {
                                let Some(idx) = json_usize(v) else {
                                    continue;
                                };
                                if !mat_ok.get(idx).copied().unwrap_or(false) {
                                    continue;
                                }
                                Some(idx)
                            }
                        };
                        let Some(attrs_obj) = prim.get("attributes").and_then(Value::as_object)
                        else {
                            continue;
                        };
                        if !attrs_obj.contains_key("POSITION") {
                            continue;
                        }

                        let mut sorted_attrs: BTreeMap<String, (String, usize, usize)> =
                            BTreeMap::new();
                        let mut expected_count: Option<usize> = None;
                        let mut attrs_valid = true;
                        for (sem, v) in attrs_obj {
                            let Some(ai) = json_usize(v) else {
                                attrs_valid = false;
                                break;
                            };
                            let Some(acc) = accs.get(ai) else {
                                attrs_valid = false;
                                break;
                            };
                            let Some(ty) = acc.get("type").and_then(Value::as_str) else {
                                attrs_valid = false;
                                break;
                            };
                            let Some(comps) = supported_attr_comps(sem, ty) else {
                                attrs_valid = false;
                                break;
                            };
                            let Some(ct) = acc.get("componentType").and_then(Value::as_u64) else {
                                attrs_valid = false;
                                break;
                            };
                            let norm = acc.get("normalized").and_then(Value::as_bool) == Some(true);
                            if ct == 5125
                                || ((sem == "NORMAL" || sem == "TANGENT") && ct != 5126 && !norm)
                            {
                                attrs_valid = false;
                                break;
                            }
                            let Some(cnt) = acc.get("count").and_then(json_usize) else {
                                attrs_valid = false;
                                break;
                            };
                            if cnt == 0 || cnt > MAX_VERTS_PER_BATCH {
                                attrs_valid = false;
                                break;
                            }
                            if let Some(prev) = expected_count {
                                if prev != cnt {
                                    attrs_valid = false;
                                    break;
                                }
                            } else {
                                expected_count = Some(cnt);
                            }
                            if !accessor_bv_is_plain_buffer0(acc, &bvs, bin.len()) {
                                attrs_valid = false;
                                break;
                            }
                            sorted_attrs.insert(sem.clone(), (ty.to_string(), ai, comps));
                        }
                        if !attrs_valid {
                            continue;
                        }
                        let Some(vert_count) = expected_count else {
                            continue;
                        };

                        let (index_accessor, index_count) = match prim.get("indices") {
                            None | Some(Value::Null) => {
                                if vert_count < 3
                                    || !vert_count.is_multiple_of(3)
                                    || vert_count > MAX_INDICES_PER_BATCH
                                {
                                    continue;
                                }
                                (None, vert_count)
                            }
                            Some(v) => {
                                let Some(ii) = json_usize(v) else {
                                    continue;
                                };
                                let Some(acc) = accs.get(ii) else {
                                    continue;
                                };
                                if acc.get("normalized").and_then(Value::as_bool) == Some(true) {
                                    continue;
                                }
                                let Some(icnt) = acc.get("count").and_then(json_usize) else {
                                    continue;
                                };
                                if icnt < 3
                                    || !icnt.is_multiple_of(3)
                                    || icnt > MAX_INDICES_PER_BATCH
                                    || !accessor_bv_is_plain_buffer0(acc, &bvs, bin.len())
                                {
                                    continue;
                                }
                                if acc
                                    .get("bufferView")
                                    .and_then(json_usize)
                                    .and_then(|bvi| bvs.get(bvi))
                                    .is_some_and(|bv| bv.get("byteStride").is_some())
                                {
                                    continue;
                                }
                                (Some(ii), icnt)
                            }
                        };

                        let mut attr_signature = Vec::with_capacity(sorted_attrs.len());
                        let mut attr_accessors = Vec::with_capacity(sorted_attrs.len());
                        for (sem, (ty, ai, comps)) in sorted_attrs {
                            attr_signature.push((sem.clone(), ty));
                            attr_accessors.push((sem, ai, comps));
                        }

                        let key = BatchKey {
                            layer: final_layer.clone(),
                            material: mat_idx,
                            mode: 4,
                            attr_signature,
                            cast_shadow: final_cast,
                            receive_shadow: final_recv,
                            bounds_ignore: final_bounds_ignore,
                            no_occlusion: final_no_occlusion,
                            section_cap: final_section_cap,
                            safe_walkthrough_key: wt_key.clone(),
                            semantic_owner: semantic_owner.clone(),
                        };
                        let entry =
                            groups.entry(key).or_insert_with(|| (final_wt.clone(), Vec::new()));
                        entry.1.push(CandidatePrim {
                            node_idx: ni,
                            prim_idx: pi,
                            world_mat: world,
                            world_det_neg,
                            vert_count,
                            index_count,
                            attr_accessors,
                            index_accessor,
                        });
                        eligible_count += 1;
                    }

                    if eligible_count == 0 {
                        excluded_mesh_nodes.insert(ni);
                    }
                }
            }
        }

        if let Some(children) = node.get("children").and_then(Value::as_array) {
            let child_inh = Inherited {
                world,
                world_valid,
                excluded: node_excludes_subtree,
                layer: effective_layer,
                cast_shadow: effective_cast,
                receive_shadow: effective_recv,
                bounds_ignore: effective_bounds_ignore,
                no_occlusion: effective_no_occlusion,
                section_cap: effective_section_cap,
                walkthrough: effective_wt,
                ancestor_explicit_id: effective_explicit_id,
                semantic_owner,
            };
            for c in children.iter().rev() {
                if let Some(ci) = json_usize(c) {
                    if ci < nodes.len() && !visited[ci] {
                        dfs_stack.push((ci, false, child_inh.clone()));
                    }
                }
            }
        }
    }

    // Decode & merge chunk-by-chunk under MAX_VERTS_PER_BATCH, MAX_INDICES_PER_BATCH, and the
    // active heap byte budget.
    let byte_budget = crate::constants::active_limits().max_heap_bytes;
    let mut total_output_bytes = 0usize;
    let mut emitted_batches: Vec<EmittedBatch> = Vec::new();
    let mut merged_node_prims: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
    let mut node_has_valid_candidate: HashSet<usize> = HashSet::new();
    let mut node_had_decode_failure: HashSet<usize> = HashSet::new();
    let mut name_seq: BTreeMap<(String, Option<usize>), usize> = BTreeMap::new();

    for (key, (wt, cands)) in groups {
        if cands.len() < 2 {
            for c in &cands {
                node_has_valid_candidate.insert(c.node_idx);
            }
            continue;
        }
        let Some(bytes_per_vert) = key.attr_signature.iter().try_fold(0usize, |acc, (sem, ty)| {
            let comps = supported_attr_comps(sem, ty)?;
            acc.checked_add(comps.checked_mul(4)?)
        }) else {
            continue;
        };

        let mut chunk: Vec<DecodedPrim> = Vec::new();
        let mut chunk_verts = 0usize;
        let mut chunk_indices = 0usize;

        let flush_chunk = |chunk: &mut Vec<DecodedPrim>,
                           chunk_verts: &mut usize,
                           chunk_indices: &mut usize,
                           total_output_bytes: &mut usize,
                           emitted_batches: &mut Vec<EmittedBatch>,
                           merged_node_prims: &mut BTreeMap<usize, BTreeSet<usize>>,
                           name_seq: &mut BTreeMap<(String, Option<usize>), usize>,
                           stats: &mut BatchStaticStats| {
            let tv = *chunk_verts;
            let ti = *chunk_indices;
            *chunk_verts = 0;
            *chunk_indices = 0;
            if chunk.len() < 2 {
                chunk.clear();
                return;
            }
            let Some(out_bytes) = estimate_chunk_output_bytes(tv, ti, bytes_per_vert) else {
                chunk.clear();
                return;
            };
            let Some(next_total) = total_output_bytes.checked_add(out_bytes) else {
                chunk.clear();
                return;
            };
            if next_total > byte_budget {
                chunk.clear();
                return;
            }
            let mut pos_min = [f32::INFINITY; 3];
            let mut pos_max = [f32::NEG_INFINITY; 3];
            let mut attr_buffers: Vec<(String, String, Vec<u8>)> =
                Vec::with_capacity(key.attr_signature.len());
            for (sem, ty) in &key.attr_signature {
                let Some(comps) = supported_attr_comps(sem, ty) else {
                    chunk.clear();
                    return;
                };
                let Some(cap) = tv.checked_mul(comps).and_then(|n| n.checked_mul(4)) else {
                    chunk.clear();
                    return;
                };
                attr_buffers.push((sem.clone(), ty.clone(), Vec::with_capacity(cap)));
            }
            let use_u32 = tv >= U16_VERTEX_LIMIT;
            let idx_elem = if use_u32 { 4usize } else { 2usize };
            let Some(idx_cap) = ti.checked_mul(idx_elem) else {
                chunk.clear();
                return;
            };
            let (index_comp_type, mut index_bytes) =
                (if use_u32 { 5125u64 } else { 5123u64 }, Vec::with_capacity(idx_cap));

            let mut base_vert = 0u32;
            for dp in chunk.drain(..) {
                for axis in 0..3 {
                    pos_min[axis] = pos_min[axis].min(dp.pos_min[axis]);
                    pos_max[axis] = pos_max[axis].max(dp.pos_max[axis]);
                }
                for (ai, floats) in dp.attrs.iter().enumerate() {
                    let dst = &mut attr_buffers[ai].2;
                    for &f in floats {
                        dst.extend_from_slice(&f.to_le_bytes());
                    }
                }
                if use_u32 {
                    for &idx in &dp.indices {
                        index_bytes.extend_from_slice(&(base_vert + idx).to_le_bytes());
                    }
                } else {
                    for &idx in &dp.indices {
                        index_bytes.extend_from_slice(&((base_vert + idx) as u16).to_le_bytes());
                    }
                }
                base_vert += dp.vert_count as u32;
                merged_node_prims.entry(dp.node_idx).or_default().insert(dp.prim_idx);
                stats.merged_primitives += 1;
            }
            *total_output_bytes = next_total;

            let slug = sanitize_layer_slug(key.layer.as_deref());
            let seq = name_seq.entry((slug.clone(), key.material)).or_insert(0);
            let mat_label =
                key.material.map(|m| m.to_string()).unwrap_or_else(|| "none".to_string());
            let node_name = format!("Batch_{}_mat{}_{}", slug, mat_label, *seq);
            *seq += 1;

            emitted_batches.push(EmittedBatch {
                key: key.clone(),
                walkthrough: wt.clone(),
                node_name,
                vert_count: tv,
                pos_min,
                pos_max,
                attr_buffers,
                index_count: ti,
                index_comp_type,
                index_bytes,
            });
            stats.output_batches += 1;
        };

        let mut bounded: Vec<(usize, WorldAabb)> = Vec::with_capacity(cands.len());
        for (ci, cand) in cands.iter().enumerate() {
            if let Some(aabb) = compute_candidate_world_aabb(cand, &accs, &bvs, &bin) {
                bounded.push((ci, aabb));
            } else {
                node_had_decode_failure.insert(cand.node_idx);
            }
        }
        let clusters = cluster_candidates_spatially(&bounded);

        for cluster in clusters {
            if cluster.len() < 2 {
                for &ci in &cluster {
                    node_has_valid_candidate.insert(cands[ci].node_idx);
                }
                continue;
            }

            for &ci in &cluster {
                let cand = &cands[ci];
                let fits_current = chunk_verts
                    .checked_add(cand.vert_count)
                    .zip(chunk_indices.checked_add(cand.index_count))
                    .and_then(|(nv, ni)| {
                        if nv > MAX_VERTS_PER_BATCH || ni > MAX_INDICES_PER_BATCH {
                            return None;
                        }
                        let est_out = estimate_chunk_output_bytes(nv, ni, bytes_per_vert)?;
                        // Bound peak output bytes across all batches against active heap limit.
                        total_output_bytes.checked_add(est_out).filter(|&tot| tot <= byte_budget)
                    })
                    .is_some();

                if !fits_current && !chunk.is_empty() {
                    flush_chunk(
                        &mut chunk,
                        &mut chunk_verts,
                        &mut chunk_indices,
                        &mut total_output_bytes,
                        &mut emitted_batches,
                        &mut merged_node_prims,
                        &mut name_seq,
                        &mut stats,
                    );
                }

                // Skip decoding if even this single candidate cannot fit in remaining budget.
                let fits_fresh = estimate_chunk_output_bytes(
                    chunk_verts.saturating_add(cand.vert_count),
                    chunk_indices.saturating_add(cand.index_count),
                    bytes_per_vert,
                )
                .and_then(|est| total_output_bytes.checked_add(est))
                .is_some_and(|tot| tot <= byte_budget);
                if !fits_fresh {
                    break;
                }

                if let Some(dp) = decode_and_transform_prim(cand, &accs, &bvs, &bin) {
                    node_has_valid_candidate.insert(dp.node_idx);
                    chunk_verts += dp.vert_count;
                    chunk_indices += dp.indices.len();
                    chunk.push(dp);
                } else {
                    node_had_decode_failure.insert(cand.node_idx);
                }
            }
            flush_chunk(
                &mut chunk,
                &mut chunk_verts,
                &mut chunk_indices,
                &mut total_output_bytes,
                &mut emitted_batches,
                &mut merged_node_prims,
                &mut name_seq,
                &mut stats,
            );
        }
    }

    for ni in node_had_decode_failure {
        if !node_has_valid_candidate.contains(&ni) {
            excluded_mesh_nodes.insert(ni);
        }
    }
    stats.excluded_nodes = excluded_mesh_nodes.len();

    if emitted_batches.is_empty() {
        return Ok((glb.to_vec(), stats));
    }

    // Mutate nodes WITHOUT shifting any existing node index.
    let mut working_nodes = nodes;
    let mut working_meshes = meshes;
    let mut working_scenes = scenes;
    let mut mesh_stripped: BTreeSet<usize> = BTreeSet::new();
    let mut partial_mesh_cache: BTreeMap<(usize, Vec<usize>), usize> = BTreeMap::new();

    for (ni, merged_set) in &merged_node_prims {
        let Some(old_mi) = working_nodes[*ni].get("mesh").and_then(json_usize) else {
            continue;
        };
        let Some(old_mesh) = working_meshes.get(old_mi) else {
            continue;
        };
        let prim_count =
            old_mesh.get("primitives").and_then(Value::as_array).map(Vec::len).unwrap_or(0);
        if merged_set.len() >= prim_count {
            if let Some(obj) = working_nodes[*ni].as_object_mut() {
                obj.remove("mesh");
            }
            mesh_stripped.insert(*ni);
        } else {
            let kept_indices: Vec<usize> =
                (0..prim_count).filter(|pi| !merged_set.contains(pi)).collect();
            let new_mi =
                *partial_mesh_cache.entry((old_mi, kept_indices.clone())).or_insert_with(|| {
                    let mut cloned = working_meshes[old_mi].clone();
                    if let Some(prims) = cloned.get("primitives").and_then(Value::as_array).cloned()
                    {
                        let kept_prims: Vec<Value> =
                            kept_indices.iter().map(|&pi| prims[pi].clone()).collect();
                        cloned["primitives"] = Value::Array(kept_prims);
                    }
                    let idx = working_meshes.len();
                    working_meshes.push(cloned);
                    idx
                });
            working_nodes[*ni]["mesh"] = json!(new_mi);
        }
    }

    // O(N) bottom-up pruning of emptied merged leaves & groups using parent_of + worklist,
    // stubbing pruned entries in `nodes[]` to `{}` so existing node indices stay 100% stable.
    let mut pruned = vec![false; working_nodes.len()];
    let mut worklist: VecDeque<usize> = mesh_stripped.into_iter().collect();
    while let Some(ni) = worklist.pop_front() {
        if pruned[ni]
            || live_children[ni] != 0
            || scene_reach_count[ni] != 1
            || active_visit_count[ni] != 1
            || subtree_excluded[ni]
            || targets.excluded_subtrees.contains(&ni)
        {
            continue;
        }
        if mode == BatchStaticMode::PreserveIds && node_has_explicit_id[ni] {
            continue;
        }
        let n = &working_nodes[ni];
        let name = n.get("name").and_then(Value::as_str).unwrap_or("").trim();
        if (!name.is_empty() && targets.excluded_names.contains(name)) || name.starts_with("__") {
            continue;
        }
        if n.get("mesh").is_some()
            || n.get("camera").is_some()
            || n.get("skin").is_some()
            || n.get("weights").is_some()
        {
            continue;
        }
        let Some(mut meta) = parse_safe_extras(n.get("extras")) else {
            continue;
        };
        let (ext_safe, has_attach) = check_node_extensions(n, &mut meta);
        if !ext_safe || has_attach || (mode == BatchStaticMode::PreserveIds && meta.has_explicit_id)
        {
            continue;
        }
        // Keep tagged nodes even when emptied: they hold the object's transform and frames.
        if meta.semantic_id.is_some() {
            continue;
        }
        pruned[ni] = true;
        working_nodes[ni] = Value::Object(Map::new());
        if let Some(p) = parent_of[ni] {
            live_children[p] = live_children[p].saturating_sub(1);
            if live_children[p] == 0 {
                worklist.push_back(p);
            }
        }
    }
    for (pni, pnode) in working_nodes.iter_mut().enumerate() {
        if active_visit_count[pni] == 0 || pruned[pni] {
            continue;
        }
        let mut empty_after = false;
        if let Some(kids) = pnode.get_mut("children").and_then(Value::as_array_mut) {
            kids.retain(|v| json_usize(v).is_none_or(|ci| ci >= pruned.len() || !pruned[ci]));
            empty_after = kids.is_empty();
        }
        if empty_after {
            if let Some(obj) = pnode.as_object_mut() {
                obj.remove("children");
            }
        }
    }
    if let Some(roots) =
        working_scenes[active_scene_idx].get_mut("nodes").and_then(Value::as_array_mut)
    {
        roots.retain(|v| json_usize(v).is_none_or(|ci| ci >= pruned.len() || !pruned[ci]));
    }

    gltf["nodes"] = Value::Array(working_nodes);
    gltf["scenes"] = Value::Array(working_scenes);

    // Garbage-collect unreferenced old meshes (bounds-checked, deterministic order).
    let mut kept_meshes: BTreeSet<usize> = BTreeSet::new();
    if let Some(wnodes) = gltf.get("nodes").and_then(Value::as_array) {
        for n in wnodes {
            if let Some(mi) = n.get("mesh").and_then(json_usize) {
                if mi < working_meshes.len() {
                    kept_meshes.insert(mi);
                }
            }
        }
    }
    for &mi in &targets.excluded_meshes {
        if mi < working_meshes.len() {
            kept_meshes.insert(mi);
        }
    }
    collect_mesh_refs_in_ext_and_extras(
        &gltf,
        false,
        false,
        working_meshes.len(),
        &mut kept_meshes,
    );

    let mut new_meshes: Vec<Value> = Vec::with_capacity(kept_meshes.len() + emitted_batches.len());
    let mut old_to_new_mesh: HashMap<usize, usize> = HashMap::new();
    for old_mi in kept_meshes {
        if let Some(mesh) = working_meshes.get(old_mi) {
            let new_mi = new_meshes.len();
            new_meshes.push(mesh.clone());
            old_to_new_mesh.insert(old_mi, new_mi);
        }
    }
    gltf["meshes"] = Value::Array(new_meshes);
    if let Some(wnodes) = gltf.get_mut("nodes").and_then(Value::as_array_mut) {
        for n in wnodes.iter_mut() {
            if let Some(old_mi) = n.get("mesh").and_then(json_usize) {
                if let Some(&new_mi) = old_to_new_mesh.get(&old_mi) {
                    n["mesh"] = json!(new_mi);
                }
            }
        }
    }
    // Remap mesh refs inside all `extensions` & `extras` and literal `/meshes/<idx>` pointers
    // across the entire glTF document (never touches `nodes[*].mesh`, which is outside ext/extras).
    remap_mesh_refs_recursive(&mut gltf, false, false, &old_to_new_mesh, targets.has_mesh_pointer);

    // Garbage-collect unreferenced old accessors.
    let mut kept_accs: BTreeSet<usize> = BTreeSet::new();
    if let Some(ms) = gltf.get("meshes").and_then(Value::as_array) {
        for m in ms {
            if let Some(prims) = m.get("primitives").and_then(Value::as_array) {
                for p in prims {
                    if let Some(attrs) = p.get("attributes").and_then(Value::as_object) {
                        for v in attrs.values() {
                            if let Some(ai) = json_usize(v) {
                                kept_accs.insert(ai);
                            }
                        }
                    }
                    if let Some(ii) = p.get("indices").and_then(json_usize) {
                        kept_accs.insert(ii);
                    }
                    if let Some(tgts) = p.get("targets").and_then(Value::as_array) {
                        for t in tgts {
                            if let Some(tm) = t.as_object() {
                                for v in tm.values() {
                                    if let Some(ai) = json_usize(v) {
                                        kept_accs.insert(ai);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(anims) = gltf.get("animations").and_then(Value::as_array) {
        for anim in anims {
            if let Some(samplers) = anim.get("samplers").and_then(Value::as_array) {
                for s in samplers {
                    for k in ["input", "output"] {
                        if let Some(ai) = s.get(k).and_then(json_usize) {
                            kept_accs.insert(ai);
                        }
                    }
                }
            }
        }
    }
    if let Some(skins) = gltf.get("skins").and_then(Value::as_array) {
        for skin in skins {
            if let Some(ai) = skin.get("inverseBindMatrices").and_then(json_usize) {
                kept_accs.insert(ai);
            }
        }
    }
    if let Some(wnodes) = gltf.get("nodes").and_then(Value::as_array) {
        for n in wnodes {
            if let Some(attrs) = n
                .get("extensions")
                .and_then(|e| e.get("EXT_mesh_gpu_instancing"))
                .and_then(|e| e.get("attributes"))
                .and_then(Value::as_object)
            {
                for v in attrs.values() {
                    if let Some(ai) = json_usize(v) {
                        kept_accs.insert(ai);
                    }
                }
            }
        }
    }
    let mut ext_accs: HashSet<usize> = HashSet::new();
    collect_extension_accessors(&gltf, false, &mut ext_accs);
    for ai in ext_accs {
        kept_accs.insert(ai);
    }

    let mut new_accs: Vec<Value> = Vec::new();
    let mut old_to_new_acc: HashMap<usize, usize> = HashMap::new();
    for old_ai in kept_accs {
        if let Some(acc) = accs.get(old_ai) {
            let new_ai = new_accs.len();
            new_accs.push(acc.clone());
            old_to_new_acc.insert(old_ai, new_ai);
        }
    }

    // Remap kept accessor indices across meshes, animations, skins, instancing, and extensions.
    if let Some(ms) = gltf.get_mut("meshes").and_then(Value::as_array_mut) {
        for m in ms.iter_mut() {
            if let Some(prims) = m.get_mut("primitives").and_then(Value::as_array_mut) {
                for p in prims.iter_mut() {
                    if let Some(attrs) = p.get_mut("attributes").and_then(Value::as_object_mut) {
                        for v in attrs.values_mut() {
                            if let Some(old) = json_usize(v) {
                                if let Some(&ni) = old_to_new_acc.get(&old) {
                                    *v = json!(ni);
                                }
                            }
                        }
                    }
                    if let Some(old) = p.get("indices").and_then(json_usize) {
                        if let Some(&ni) = old_to_new_acc.get(&old) {
                            p["indices"] = json!(ni);
                        }
                    }
                    if let Some(tgts) = p.get_mut("targets").and_then(Value::as_array_mut) {
                        for t in tgts.iter_mut() {
                            if let Some(tm) = t.as_object_mut() {
                                for v in tm.values_mut() {
                                    if let Some(old) = json_usize(v) {
                                        if let Some(&ni) = old_to_new_acc.get(&old) {
                                            *v = json!(ni);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(anims) = gltf.get_mut("animations").and_then(Value::as_array_mut) {
        for anim in anims.iter_mut() {
            if let Some(samplers) = anim.get_mut("samplers").and_then(Value::as_array_mut) {
                for s in samplers.iter_mut() {
                    for k in ["input", "output"] {
                        if let Some(old) = s.get(k).and_then(json_usize) {
                            if let Some(&ni) = old_to_new_acc.get(&old) {
                                s[k] = json!(ni);
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(skins) = gltf.get_mut("skins").and_then(Value::as_array_mut) {
        for skin in skins.iter_mut() {
            if let Some(old) = skin.get("inverseBindMatrices").and_then(json_usize) {
                if let Some(&ni) = old_to_new_acc.get(&old) {
                    skin["inverseBindMatrices"] = json!(ni);
                }
            }
        }
    }
    if let Some(wnodes) = gltf.get_mut("nodes").and_then(Value::as_array_mut) {
        for n in wnodes.iter_mut() {
            if let Some(attrs) = n
                .get_mut("extensions")
                .and_then(|e| e.get_mut("EXT_mesh_gpu_instancing"))
                .and_then(|e| e.get_mut("attributes"))
                .and_then(Value::as_object_mut)
            {
                for v in attrs.values_mut() {
                    if let Some(old) = json_usize(v) {
                        if let Some(&ni) = old_to_new_acc.get(&old) {
                            *v = json!(ni);
                        }
                    }
                }
            }
        }
    }
    remap_extension_accessors(&mut gltf, false, &old_to_new_acc);
    for acc in &mut new_accs {
        remap_extension_accessors(acc, false, &old_to_new_acc);
    }

    // Garbage-collect unreferenced old bufferViews (transitive across extensions) and repack BIN.
    let mut kept_old_bvs: HashSet<usize> = HashSet::new();
    for acc in &new_accs {
        if let Some(bvi) = acc.get("bufferView").and_then(json_usize) {
            kept_old_bvs.insert(bvi);
        }
        if let Some(ext) = acc.get("extensions") {
            collect_extra_buffer_views(ext, &mut kept_old_bvs);
        }
        if let Some(sp) = acc.get("sparse") {
            if let Some(ext) = sp.get("extensions") {
                collect_extra_buffer_views(ext, &mut kept_old_bvs);
            }
            for sub in ["indices", "values"] {
                if let Some(sub_obj) = sp.get(sub) {
                    if let Some(bvi) = sub_obj.get("bufferView").and_then(json_usize) {
                        kept_old_bvs.insert(bvi);
                    }
                    if let Some(ext) = sub_obj.get("extensions") {
                        collect_extra_buffer_views(ext, &mut kept_old_bvs);
                    }
                }
            }
        }
    }
    if let Some(root_map) = gltf.as_object() {
        for (k, v) in root_map {
            if k != "accessors" && k != "bufferViews" {
                collect_extra_buffer_views(v, &mut kept_old_bvs);
            }
        }
    }
    loop {
        let before = kept_old_bvs.len();
        let snap: Vec<usize> = kept_old_bvs.iter().copied().collect();
        for bvi in snap {
            if let Some(ext) = bvs.get(bvi).and_then(|b| b.get("extensions")) {
                collect_extra_buffer_views(ext, &mut kept_old_bvs);
            }
        }
        if kept_old_bvs.len() == before {
            break;
        }
    }

    let pass_through = || {
        Ok((
            glb.to_vec(),
            BatchStaticStats {
                input_mesh_nodes: stats.input_mesh_nodes,
                excluded_nodes: stats.input_mesh_nodes,
                ..Default::default()
            },
        ))
    };

    let mut new_bin = Vec::new();
    let mut new_bvs: Vec<Value> = Vec::new();
    let mut old_to_new_bv: HashMap<usize, usize> = HashMap::new();

    for (old_bvi, bv) in bvs.iter().enumerate() {
        if !kept_old_bvs.contains(&old_bvi) {
            continue;
        }
        let mut nbv = bv.clone();
        let exts = bv.get("extensions").and_then(Value::as_object);
        let meshopt_key = exts.and_then(|m| {
            if m.contains_key("EXT_meshopt_compression") {
                Some("EXT_meshopt_compression")
            } else if m.contains_key("KHR_meshopt_compression") {
                Some("KHR_meshopt_compression")
            } else {
                None
            }
        });
        if let (Some(mk), Some(em)) = (meshopt_key, exts) {
            // Defensive handling if a single-buffer meshopt BV ever reaches repack: preserve BOTH
            // the non-fallback raw buffer 0 slice (if any) and the meshopt compressed slice.
            if em.len() != 1 || em[mk].get("buffer").and_then(Value::as_u64) != Some(0) {
                return pass_through();
            }
            if bv.get("buffer").and_then(Value::as_u64) == Some(0) && !buf0_is_fallback {
                let raw_off =
                    usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0))
                        .map_err(|_| format!("bufferView[{}] byteOffset overflow", old_bvi))?;
                let raw_len =
                    usize::try_from(bv.get("byteLength").and_then(Value::as_u64).unwrap_or(0))
                        .map_err(|_| format!("bufferView[{}] byteLength overflow", old_bvi))?;
                let Some(raw_end) = raw_off.checked_add(raw_len).filter(|&e| e <= bin.len()) else {
                    return pass_through();
                };
                let new_raw_off = push_aligned(&mut new_bin, &bin[raw_off..raw_end]);
                nbv["byteOffset"] = json!(new_raw_off);
            }
            let m = &em[mk];
            let off = usize::try_from(m.get("byteOffset").and_then(Value::as_u64).unwrap_or(0))
                .map_err(|_| format!("bufferView[{}] meshopt byteOffset overflow", old_bvi))?;
            let len = m
                .get("byteLength")
                .and_then(json_usize)
                .ok_or_else(|| format!("bufferView[{}] missing meshopt byteLength", old_bvi))?;
            let end = off
                .checked_add(len)
                .filter(|&e| e <= bin.len())
                .ok_or_else(|| format!("bufferView[{}] meshopt slice out of bounds", old_bvi))?;
            let new_off = push_aligned(&mut new_bin, &bin[off..end]);
            nbv["extensions"][mk]["byteOffset"] = json!(new_off);
        } else {
            if exts.is_some_and(|em| {
                em.values().any(|v| value_contains_any_key(v, &["byteOffset", "buffer"]))
            }) {
                return pass_through();
            }
            if bv.get("buffer").and_then(Value::as_u64).unwrap_or(0) != 0 {
                return pass_through();
            }
            let off = usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0))
                .map_err(|_| format!("bufferView[{}] byteOffset overflow", old_bvi))?;
            let len = usize::try_from(bv.get("byteLength").and_then(Value::as_u64).unwrap_or(0))
                .map_err(|_| format!("bufferView[{}] byteLength overflow", old_bvi))?;
            let end = off
                .checked_add(len)
                .filter(|&e| e <= bin.len())
                .ok_or_else(|| format!("bufferView[{}] out of bounds", old_bvi))?;
            let new_off = push_aligned(&mut new_bin, &bin[off..end]);
            if let Some(obj) = nbv.as_object_mut() {
                obj.insert("buffer".to_string(), json!(0));
                obj.insert("byteOffset".to_string(), json!(new_off));
                obj.insert("byteLength".to_string(), json!(len));
            }
        }
        let new_idx = new_bvs.len();
        new_bvs.push(nbv);
        old_to_new_bv.insert(old_bvi, new_idx);
    }

    // Remap kept bufferView indices everywhere (including sparse.{indices,values}.extensions).
    for acc in &mut new_accs {
        if let Some(old_bvi) = acc.get("bufferView").and_then(json_usize) {
            if let Some(&ni) = old_to_new_bv.get(&old_bvi) {
                acc["bufferView"] = json!(ni);
            }
        }
        if let Some(ext) = acc.get_mut("extensions") {
            remap_extra_buffer_views(ext, &old_to_new_bv);
        }
        if let Some(sp) = acc.get_mut("sparse").and_then(Value::as_object_mut) {
            if let Some(ext) = sp.get_mut("extensions") {
                remap_extra_buffer_views(ext, &old_to_new_bv);
            }
            for sub in ["indices", "values"] {
                if let Some(sub_obj) = sp.get_mut(sub).and_then(Value::as_object_mut) {
                    if let Some(old_bvi) = sub_obj.get("bufferView").and_then(json_usize) {
                        if let Some(&ni) = old_to_new_bv.get(&old_bvi) {
                            sub_obj.insert("bufferView".to_string(), json!(ni));
                        }
                    }
                    if let Some(ext) = sub_obj.get_mut("extensions") {
                        remap_extra_buffer_views(ext, &old_to_new_bv);
                    }
                }
            }
        }
    }
    for nbv in &mut new_bvs {
        if let Some(ext) = nbv.get_mut("extensions") {
            remap_extra_buffer_views(ext, &old_to_new_bv);
        }
    }
    if let Some(root_map) = gltf.as_object_mut() {
        for (k, v) in root_map.iter_mut() {
            if k != "accessors" && k != "bufferViews" {
                remap_extra_buffer_views(v, &old_to_new_bv);
            }
        }
    }

    // Append new batched bufferViews, accessors, meshes, and root nodes in active scene.
    let mut new_batch_node_indices = Vec::with_capacity(emitted_batches.len());
    for batch in emitted_batches {
        let mut attrs_map = Map::new();
        for (sem, ty, raw) in batch.attr_buffers {
            let off = push_aligned(&mut new_bin, &raw);
            let bv_idx = new_bvs.len();
            new_bvs.push(json!({
                "buffer": 0,
                "byteOffset": off,
                "byteLength": raw.len(),
                "target": 34962,
            }));
            let mut acc_obj = Map::new();
            acc_obj.insert("bufferView".to_string(), json!(bv_idx));
            acc_obj.insert("componentType".to_string(), json!(5126)); // FLOAT
            acc_obj.insert("count".to_string(), json!(batch.vert_count));
            acc_obj.insert("type".to_string(), json!(ty));
            if sem == "POSITION" {
                acc_obj.insert(
                    "min".to_string(),
                    json!([batch.pos_min[0], batch.pos_min[1], batch.pos_min[2]]),
                );
                acc_obj.insert(
                    "max".to_string(),
                    json!([batch.pos_max[0], batch.pos_max[1], batch.pos_max[2]]),
                );
            }
            let acc_idx = new_accs.len();
            new_accs.push(Value::Object(acc_obj));
            attrs_map.insert(sem, json!(acc_idx));
        }

        let idx_off = push_aligned(&mut new_bin, &batch.index_bytes);
        let idx_bv_idx = new_bvs.len();
        new_bvs.push(json!({
            "buffer": 0,
            "byteOffset": idx_off,
            "byteLength": batch.index_bytes.len(),
            "target": 34963,
        }));
        let idx_acc_idx = new_accs.len();
        new_accs.push(json!({
            "bufferView": idx_bv_idx,
            "componentType": batch.index_comp_type,
            "count": batch.index_count,
            "type": "SCALAR",
        }));

        let mut prim_obj = Map::new();
        prim_obj.insert("attributes".to_string(), Value::Object(attrs_map));
        prim_obj.insert("indices".to_string(), json!(idx_acc_idx));
        if let Some(mi) = batch.key.material {
            prim_obj.insert("material".to_string(), json!(mi));
        }

        let mesh_idx = gltf["meshes"].as_array().map(Vec::len).unwrap_or(0);
        if let Some(ms) = gltf["meshes"].as_array_mut() {
            ms.push(json!({
                "name": batch.node_name,
                "primitives": [Value::Object(prim_obj)],
            }));
        }

        let mut node_obj = Map::new();
        node_obj.insert("name".to_string(), Value::String(batch.node_name));
        node_obj.insert("mesh".to_string(), json!(mesh_idx));
        if let Some(extras) = build_batch_node_extras(&batch.key, &batch.walkthrough) {
            node_obj.insert("extras".to_string(), extras);
        }
        let node_idx = gltf["nodes"].as_array().map(Vec::len).unwrap_or(0);
        if let Some(ns) = gltf["nodes"].as_array_mut() {
            ns.push(Value::Object(node_obj));
        }
        new_batch_node_indices.push(node_idx);
    }

    if let Some(sc_obj) = gltf
        .get_mut("scenes")
        .and_then(Value::as_array_mut)
        .and_then(|s| s.get_mut(active_scene_idx))
    {
        if let Some(smap) = sc_obj.as_object_mut() {
            let roots = smap.entry("nodes".to_string()).or_insert_with(|| Value::Array(Vec::new()));
            if let Some(arr) = roots.as_array_mut() {
                for ni in new_batch_node_indices {
                    arr.push(json!(ni));
                }
            }
        }
    }

    while !new_bin.len().is_multiple_of(4) {
        new_bin.push(0);
    }
    let still_quantized = gltf
        .get("meshes")
        .and_then(Value::as_array)
        .is_some_and(|ms| any_mesh_uses_quantization(ms, &new_accs));
    if !still_quantized {
        remove_extension(&mut gltf, "extensionsUsed", "KHR_mesh_quantization");
        remove_extension(&mut gltf, "extensionsRequired", "KHR_mesh_quantization");
    }

    if let Some(obj) = gltf.as_object_mut() {
        obj.insert("bufferViews".to_string(), Value::Array(new_bvs));
        obj.insert("accessors".to_string(), Value::Array(new_accs));
        if let Some(buf0) = obj
            .get_mut("buffers")
            .and_then(Value::as_array_mut)
            .and_then(|a| a.first_mut())
            .and_then(Value::as_object_mut)
        {
            buf0.insert("byteLength".to_string(), json!(new_bin.len()));
        } else {
            obj.insert("buffers".to_string(), json!([{ "byteLength": new_bin.len() }]));
        }
    }
    if !has_meshopt_buffer_views(&gltf) {
        remove_extension(&mut gltf, "extensionsUsed", "EXT_meshopt_compression");
        remove_extension(&mut gltf, "extensionsUsed", "KHR_meshopt_compression");
        remove_extension(&mut gltf, "extensionsRequired", "EXT_meshopt_compression");
        remove_extension(&mut gltf, "extensionsRequired", "KHR_meshopt_compression");
    }

    let out = assemble_glb(&gltf, &new_bin)?;
    Ok((out, stats))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::glb::read_glb;
    use crate::glb_compress::{compress_glb, GlbCompression};

    /// Minimal glTF 2.0 single-buffer GLB builder for deterministic unit tests.
    struct TestGlbBuilder {
        bin: Vec<u8>,
        bvs: Vec<Value>,
        accs: Vec<Value>,
        materials: Vec<Value>,
        meshes: Vec<Value>,
        nodes: Vec<Value>,
        scenes: Vec<Value>,
        animations: Vec<Value>,
        skins: Vec<Value>,
        extensions: Map<String, Value>,
        extensions_used: Vec<String>,
        extensions_required: Vec<String>,
        asset_extras: Option<Value>,
        root_extras: Option<Value>,
    }

    impl TestGlbBuilder {
        fn new() -> Self {
            Self {
                bin: Vec::new(),
                bvs: Vec::new(),
                accs: Vec::new(),
                materials: Vec::new(),
                meshes: Vec::new(),
                nodes: Vec::new(),
                scenes: Vec::new(),
                animations: Vec::new(),
                skins: Vec::new(),
                extensions: Map::new(),
                extensions_used: Vec::new(),
                extensions_required: Vec::new(),
                asset_extras: None,
                root_extras: None,
            }
        }

        fn push_f32_acc(&mut self, data: &[f32], ty: &str, with_min_max: bool) -> usize {
            let mut raw = Vec::with_capacity(data.len() * 4);
            for &v in data {
                raw.extend_from_slice(&v.to_le_bytes());
            }
            let off = push_aligned(&mut self.bin, &raw);
            let bvi = self.bvs.len();
            self.bvs.push(json!({
                "buffer": 0,
                "byteOffset": off,
                "byteLength": raw.len(),
                "target": 34962,
            }));
            let comps = match ty {
                "SCALAR" => 1,
                "VEC2" => 2,
                "VEC3" => 3,
                "VEC4" => 4,
                "MAT4" => 16,
                _ => unreachable!(),
            };
            let count = data.len() / comps;
            let mut acc = json!({
                "bufferView": bvi,
                "componentType": 5126,
                "count": count,
                "type": ty,
            });
            if with_min_max && comps == 3 && count > 0 {
                let mut mn = [f32::INFINITY; 3];
                let mut mx = [f32::NEG_INFINITY; 3];
                for c in data.chunks_exact(3) {
                    for a in 0..3 {
                        mn[a] = mn[a].min(c[a]);
                        mx[a] = mx[a].max(c[a]);
                    }
                }
                acc["min"] = json!(mn);
                acc["max"] = json!(mx);
            }
            let ai = self.accs.len();
            self.accs.push(acc);
            ai
        }

        fn push_u16_idx(&mut self, idx: &[u16]) -> usize {
            let mut raw = Vec::with_capacity(idx.len() * 2);
            for &v in idx {
                raw.extend_from_slice(&v.to_le_bytes());
            }
            let off = push_aligned(&mut self.bin, &raw);
            let bvi = self.bvs.len();
            self.bvs.push(json!({
                "buffer": 0,
                "byteOffset": off,
                "byteLength": raw.len(),
                "target": 34963,
            }));
            let ai = self.accs.len();
            self.accs.push(json!({
                "bufferView": bvi,
                "componentType": 5123,
                "count": idx.len(),
                "type": "SCALAR",
            }));
            ai
        }

        fn add_material(&mut self, alpha_mode: &str) -> usize {
            let i = self.materials.len();
            self.materials.push(json!({
                "name": format!("mat_{}", i),
                "alphaMode": alpha_mode,
                "pbrMetallicRoughness": { "baseColorFactor": [0.8, 0.5, 0.3, 1.0] }
            }));
            i
        }

        fn add_tri_mesh(
            &mut self,
            mat: Option<usize>,
            indexed: bool,
            with_tangent: bool,
            with_color3: bool,
        ) -> usize {
            let pos = [1.0f32, 0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 1.0];
            let norm = [1.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
            let uv = [0.0f32, 0.0, 1.0, 0.0, 0.0, 1.0];
            let pa = self.push_f32_acc(&pos, "VEC3", true);
            let na = self.push_f32_acc(&norm, "VEC3", false);
            let ua = self.push_f32_acc(&uv, "VEC2", false);
            let mut attrs = json!({ "POSITION": pa, "NORMAL": na, "TEXCOORD_0": ua });
            if with_tangent {
                let tan = [0.0f32, 1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0];
                attrs["TANGENT"] = json!(self.push_f32_acc(&tan, "VEC4", false));
            }
            if with_color3 {
                let col = [1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
                attrs["COLOR_0"] = json!(self.push_f32_acc(&col, "VEC3", false));
            }
            let mut prim = json!({ "attributes": attrs });
            if indexed {
                prim["indices"] = json!(self.push_u16_idx(&[0, 1, 2]));
            }
            if let Some(m) = mat {
                prim["material"] = json!(m);
            }
            let mi = self.meshes.len();
            self.meshes.push(json!({ "primitives": [prim] }));
            mi
        }

        fn add_node(&mut self, node: Value) -> usize {
            let i = self.nodes.len();
            self.nodes.push(node);
            i
        }

        fn build(mut self, root_nodes: Vec<usize>) -> Vec<u8> {
            while !self.bin.len().is_multiple_of(4) {
                self.bin.push(0);
            }
            let scenes = if self.scenes.is_empty() {
                vec![json!({ "nodes": root_nodes })]
            } else {
                self.scenes
            };
            let mut asset = json!({ "version": "2.0" });
            if let Some(ae) = self.asset_extras {
                asset["extras"] = ae;
            }
            let mut gltf = json!({
                "asset": asset,
                "scene": 0,
                "scenes": scenes,
                "nodes": self.nodes,
                "meshes": self.meshes,
                "materials": self.materials,
                "accessors": self.accs,
                "bufferViews": self.bvs,
                "buffers": [{ "byteLength": self.bin.len() }],
            });
            if let Some(re) = self.root_extras {
                gltf["extras"] = re;
            }
            if !self.animations.is_empty() {
                gltf["animations"] = Value::Array(self.animations);
            }
            if !self.skins.is_empty() {
                gltf["skins"] = Value::Array(self.skins);
            }
            if !self.extensions.is_empty() {
                gltf["extensions"] = Value::Object(self.extensions);
            }
            if !self.extensions_used.is_empty() {
                gltf["extensionsUsed"] = json!(self.extensions_used);
            }
            if !self.extensions_required.is_empty() {
                gltf["extensionsRequired"] = json!(self.extensions_required);
            }
            assemble_glb(&gltf, &self.bin).expect("assemble test GLB")
        }
    }

    fn count_active_mesh_nodes(gltf: &Value) -> usize {
        gltf["nodes"].as_array().unwrap().iter().filter(|n| n.get("mesh").is_some()).count()
    }

    #[test]
    fn test_batch_20_static_meshes_and_key_splits() {
        let mut b = TestGlbBuilder::new();
        let m0 = b.add_material("OPAQUE");
        let mut roots = Vec::new();
        for i in 0..20 {
            let mesh = b.add_tri_mesh(Some(m0), true, false, false);
            roots.push(b.add_node(json!({
                "name": format!("Box_{}", i),
                "mesh": mesh,
                "translation": [i as f64 * 2.0, 0.0, 0.0],
            })));
        }
        let glb = b.build(roots);
        let (out1, stats) = batch_static_glb(&glb, BatchStaticMode::Merge).unwrap();
        let (out2, _) = batch_static_glb(&glb, BatchStaticMode::Merge).unwrap();
        assert_eq!(out1, out2, "batching output must be byte-identical / deterministic");
        assert_eq!(stats.input_mesh_nodes, 20);
        assert_eq!(stats.merged_primitives, 20);
        assert_eq!(stats.output_batches, 1);
        assert_eq!(stats.excluded_nodes, 0);

        let (gj, gbin) = parse_glb_chunks(&out1).unwrap();
        assert_eq!(count_active_mesh_nodes(&gj), 1);
        assert_eq!(gj["meshes"].as_array().unwrap().len(), 1);
        assert_eq!(gj["scenes"][0]["nodes"].as_array().unwrap().len(), 1);
        let (_, in_bin) = parse_glb_chunks(&glb).unwrap();
        assert_eq!(gj["bufferViews"].as_array().unwrap().len(), 4);
        assert!(gbin.len() <= in_bin.len());

        let pos_ai =
            gj["meshes"][0]["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize;
        let pos_acc = &gj["accessors"][pos_ai];
        assert_eq!(pos_acc["count"].as_u64(), Some(60));
        assert!((pos_acc["min"][0].as_f64().unwrap() - 1.0).abs() < 1e-5);
        assert!((pos_acc["max"][0].as_f64().unwrap() - 39.0).abs() < 1e-5);

        let mut b2 = TestGlbBuilder::new();
        let mat_a = b2.add_material("OPAQUE");
        let mat_b = b2.add_material("MASK");
        let mat_blend = b2.add_material("BLEND");
        let mesh_a = b2.add_tri_mesh(Some(mat_a), true, false, false);
        let mesh_a_col = b2.add_tri_mesh(Some(mat_a), true, false, true);
        let mesh_b = b2.add_tri_mesh(Some(mat_b), true, false, false);
        let mesh_blend = b2.add_tri_mesh(Some(mat_blend), true, false, false);
        let mut r2 = Vec::new();
        for i in 0..2 {
            r2.push(b2.add_node(json!({
                "mesh": mesh_a,
                "translation": [i as f64, 0.0, 0.0],
                "extras": { "xr": { "layer": "Walls", "schemaVersion": 1 } },
                "extensions": { "MOZ_hubs_components": {}, "ANDROID_xr_scenecore": { "schemaVersion": 1 } }
            })));
        }
        for i in 0..2 {
            r2.push(b2.add_node(json!({ "mesh": mesh_a, "translation": [i as f64, 3.0, 0.0], "extras": { "layer": "Roof" } })));
        }
        for i in 0..2 {
            r2.push(b2.add_node(json!({ "mesh": mesh_b, "translation": [i as f64, 0.0, 2.0] })));
        }
        for i in 0..2 {
            r2.push(b2.add_node(json!({ "mesh": mesh_a, "extras": { "shadow": { "cast": true, "receive": true } }, "translation": [i as f64, 0.0, 4.0] })));
        }
        for i in 0..2 {
            r2.push(b2.add_node(json!({ "mesh": mesh_a, "extras": { "shadow": { "cast": false, "receive": true } }, "translation": [i as f64, 0.0, 5.0] })));
        }
        for i in 0..2 {
            r2.push(b2.add_node(json!({ "mesh": mesh_a, "extras": { "boundsIgnore": true, "xr": { "boundsIgnore": true } }, "translation": [i as f64, 0.0, 6.0] })));
        }
        for i in 0..2 {
            r2.push(
                b2.add_node(json!({ "mesh": mesh_a_col, "translation": [i as f64, 0.0, 8.0] })),
            );
        }
        for i in 0..2 {
            r2.push(b2.add_node(json!({ "name": format!("Glass_{}", i), "mesh": mesh_blend, "translation": [i as f64 * 10.0, 0.0, 10.0] })));
        }
        r2.push(b2.add_node(
            json!({ "name": "Singleton", "mesh": mesh_a, "translation": [0.0, 0.0, 12.0] }),
        ));

        let (out_k, st_k) = batch_static_glb(&b2.build(r2), BatchStaticMode::Merge).unwrap();
        assert_eq!(st_k.output_batches, 7);
        assert_eq!(st_k.merged_primitives, 14);
        assert_eq!(st_k.excluded_nodes, 2);
        let (kj, _) = parse_glb_chunks(&out_k).unwrap();
        assert_eq!(count_active_mesh_nodes(&kj), 10);
        let batch_nodes: Vec<&Value> = kj["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|n| {
                n.get("name").and_then(Value::as_str).is_some_and(|s| s.starts_with("Batch_"))
            })
            .collect();
        assert!(batch_nodes
            .iter()
            .any(|n| n["extras"]["xr"]["layer"] == "Walls" && n["extras"]["layer"] == "Walls"));
        assert!(batch_nodes.iter().any(|n| n["extras"]["xr"]["layer"] == "Roof"));
        assert!(batch_nodes
            .iter()
            .any(|n| n["extras"]["shadow"]["cast"] == true
                && n["extras"]["shadow"]["receive"] == true));
        assert!(batch_nodes
            .iter()
            .any(|n| n["extras"]["shadow"]["cast"] == false
                && n["extras"]["shadow"]["receive"] == true));
        assert!(batch_nodes
            .iter()
            .any(|n| n["extras"]["boundsIgnore"] == true
                && n["extras"]["xr"]["boundsIgnore"] == true));
        assert!(kj["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["name"] == "Glass_0" && n.get("mesh").is_some()));
        assert!(kj["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["name"] == "Singleton" && n.get("mesh").is_some()));
    }

    #[test]
    fn test_semantic_id_batches_within_each_tagged_object() {
        let mut b = TestGlbBuilder::new();
        let m0 = b.add_material("OPAQUE");
        let mesh = b.add_tri_mesh(Some(m0), true, false, false);
        let mut roots = Vec::new();
        // Two instances share one ID; the third is distinct. Each has three parts.
        for (i, id) in ["pump", "pump", "valve"].iter().enumerate() {
            let parts: Vec<usize> = (0..3)
                .map(|p| b.add_node(json!({ "mesh": mesh, "translation": [0.0, p as f64, 0.0] })))
                .collect();
            roots.push(b.add_node(json!({
                "children": parts,
                "translation": [i as f64, 0.0, 0.0],
                "extras": {
                    "semanticId": id,
                    "semanticType": "industrial.pump",
                    "frames": { "inlet": { "position": [0, 0, 0], "normal": [1, 0, 0] } }
                },
            })));
        }
        // Untagged neighbors merge with each other, never into a tagged object.
        for i in 0..2 {
            roots.push(b.add_node(json!({ "mesh": mesh, "translation": [i as f64, 5.0, 0.0] })));
        }
        // A tagged child inside a tagged parent keeps its own identity.
        let inner = b.add_node(json!({ "mesh": mesh, "extras": { "semanticId": "gauge" } }));
        let outer: Vec<usize> = (0..2).map(|_| b.add_node(json!({ "mesh": mesh }))).collect();
        roots.push(b.add_node(json!({
            "children": [inner, outer[0], outer[1]],
            "extras": { "semanticId": "skid" }
        })));
        let glb = b.build(roots);

        let (out, stats) = batch_static_glb(&glb, BatchStaticMode::Merge).unwrap();
        assert_eq!(stats.excluded_nodes, 0);
        assert_eq!(stats.merged_primitives, 13);
        let (gj, _) = parse_glb_chunks(&out).unwrap();
        let nodes = gj["nodes"].as_array().unwrap();
        let mut batch_ids: Vec<Option<&str>> = nodes
            .iter()
            .filter(|n| n["name"].as_str().is_some_and(|s| s.starts_with("Batch_")))
            .map(|n| n["extras"]["semanticId"].as_str())
            .collect();
        batch_ids.sort_unstable();
        assert_eq!(
            batch_ids,
            [None, Some("pump"), Some("pump"), Some("skid"), Some("valve")],
            "one batch per tagged object, plus one for untagged meshes"
        );
        assert!(nodes[inner].get("mesh").is_some(), "lone tagged part is left in place");
        assert!(nodes
            .iter()
            .any(|n| n["extras"]["semanticId"] == "valve" && n["extras"]["frames"].is_object()));

        let (kept, kept_stats) = batch_static_glb(&glb, BatchStaticMode::PreserveIds).unwrap();
        assert_eq!(kept_stats.merged_primitives, 2, "preserve-ids leaves tagged objects alone");
        assert!(parse_glb_chunks(&kept).unwrap().0["nodes"][inner].get("mesh").is_some());
    }

    #[test]
    fn test_semantic_metadata_without_id_or_with_unknown_keys_is_not_batched() {
        for extras in [
            json!({ "semanticType": "industrial.pump" }),
            json!({ "frames": {} }),
            json!({ "semanticId": 7 }),
            json!({ "semanticId": "pump", "unknownTrait": true }),
        ] {
            let mut b = TestGlbBuilder::new();
            let m0 = b.add_material("OPAQUE");
            let mesh = b.add_tri_mesh(Some(m0), true, false, false);
            let parts = vec![
                b.add_node(json!({ "mesh": mesh })),
                b.add_node(json!({ "mesh": mesh, "translation": [1.0, 0.0, 0.0] })),
            ];
            let root = b.add_node(json!({ "children": parts, "extras": extras }));
            let (_, stats) =
                batch_static_glb(&b.build(vec![root]), BatchStaticMode::Merge).unwrap();
            assert_eq!((stats.output_batches, stats.excluded_nodes), (0, 2), "extras: {extras}");
        }
    }

    #[test]
    fn test_negative_determinant_mirror_and_non_uniform_and_extreme_scale() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let mesh = b.add_tri_mesh(Some(mat), true, true, false);
        let n0 = b.add_node(json!({ "mesh": mesh }));
        let n1 = b.add_node(json!({ "mesh": mesh, "scale": [-1.0, 1.0, 1.0] }));
        let (out, stats) =
            batch_static_glb(&b.build(vec![n0, n1]), BatchStaticMode::Merge).unwrap();
        assert_eq!(stats.output_batches, 1);
        let (gj, gbin) = parse_glb_chunks(&out).unwrap();
        let prim = &gj["meshes"][0]["primitives"][0];
        let accs = gj["accessors"].as_array().unwrap();
        let bvs = gj["bufferViews"].as_array().unwrap();
        let pos = read_accessor_f32(
            &accs[prim["attributes"]["POSITION"].as_u64().unwrap() as usize],
            bvs,
            &gbin,
            3,
        )
        .unwrap();
        let norm = read_accessor_f32(
            &accs[prim["attributes"]["NORMAL"].as_u64().unwrap() as usize],
            bvs,
            &gbin,
            3,
        )
        .unwrap();
        let tan = read_accessor_f32(
            &accs[prim["attributes"]["TANGENT"].as_u64().unwrap() as usize],
            bvs,
            &gbin,
            4,
        )
        .unwrap();
        let idx = read_accessor_u32(&accs[prim["indices"].as_u64().unwrap() as usize], bvs, &gbin)
            .unwrap();
        assert_eq!(idx, vec![0, 1, 2, 3, 5, 4]);
        for vi in 3..6 {
            assert!((pos[vi * 3] - (-1.0)).abs() < 1e-6);
            assert!((norm[vi * 3] - (-1.0)).abs() < 1e-6);
            assert!((tan[vi * 4 + 3] - (-1.0)).abs() < 1e-6);
        }
        for tri in idx.chunks_exact(3) {
            let p = |i: u32| {
                let k = i as usize * 3;
                [pos[k] as f64, pos[k + 1] as f64, pos[k + 2] as f64]
            };
            let (p0, p1, p2) = (p(tri[0]), p(tri[1]), p(tri[2]));
            let geo = cross3(
                [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]],
                [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]],
            );
            let nk = tri[0] as usize * 3;
            let vn = [norm[nk] as f64, norm[nk + 1] as f64, norm[nk + 2] as f64];
            assert!(dot3(geo, vn) > 0.99);
        }

        // Non-uniform scale (4, 1, 1) on 45-deg normal.
        let mut bn = TestGlbBuilder::new();
        let mat_n = bn.add_material("OPAQUE");
        let s = std::f32::consts::FRAC_1_SQRT_2;
        let pa = bn.push_f32_acc(&[0.0, 1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0], "VEC3", true);
        let na = bn.push_f32_acc(&[s, s, 0.0, s, s, 0.0, s, s, 0.0], "VEC3", false);
        let mi = bn.meshes.len();
        bn.meshes.push(json!({ "primitives": [{ "attributes": { "POSITION": pa, "NORMAL": na }, "material": mat_n }] }));
        let a = bn.add_node(json!({ "mesh": mi, "scale": [4.0, 1.0, 1.0] }));
        let c = bn.add_node(json!({ "mesh": mi, "translation": [5.0, 0.0, 0.0] }));
        let (out_n, _) = batch_static_glb(&bn.build(vec![a, c]), BatchStaticMode::Merge).unwrap();
        let (nj, nbin) = parse_glb_chunks(&out_n).unwrap();
        let n_acc = &nj["accessors"]
            [nj["meshes"][0]["primitives"][0]["attributes"]["NORMAL"].as_u64().unwrap() as usize];
        let n_vals =
            read_accessor_f32(n_acc, nj["bufferViews"].as_array().unwrap(), &nbin, 3).unwrap();
        let inv17 = 1.0f32 / 17.0f32.sqrt();
        assert!((n_vals[0] - inv17).abs() < 1e-5);
        assert!((n_vals[1] - 4.0 * inv17).abs() < 1e-5);

        // P1-10: extreme anisotropic scale [1e-6, 1e-6, 1.0] must keep (0, 0, -1) (no flip to +Z!).
        let mut be = TestGlbBuilder::new();
        let mat_e = be.add_material("OPAQUE");
        let pe = be.push_f32_acc(&[0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0], "VEC3", true);
        let ne = be.push_f32_acc(&[0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -1.0], "VEC3", false);
        let me = be.meshes.len();
        be.meshes.push(json!({ "primitives": [{ "attributes": { "POSITION": pe, "NORMAL": ne }, "material": mat_e }] }));
        let e0 = be.add_node(json!({ "mesh": me, "scale": [1e-6, 1e-6, 1.0] }));
        let e1 = be.add_node(
            json!({ "mesh": me, "scale": [1e-6, 1e-6, 1e-6], "translation": [1.0, 0.0, 0.0] }),
        );
        let (out_e, st_e) =
            batch_static_glb(&be.build(vec![e0, e1]), BatchStaticMode::Merge).unwrap();
        assert_eq!(st_e.output_batches, 1);
        let (ej, ebin) = parse_glb_chunks(&out_e).unwrap();
        let en = read_accessor_f32(
            &ej["accessors"][ej["meshes"][0]["primitives"][0]["attributes"]["NORMAL"]
                .as_u64()
                .unwrap() as usize],
            ej["bufferViews"].as_array().unwrap(),
            &ebin,
            3,
        )
        .unwrap();
        assert!((en[2] - (-1.0)).abs() < 1e-5, "expected (0,0,-1), got {:?}", &en[0..3]);
        assert!((en[11] - (-1.0)).abs() < 1e-5, "expected (0,0,-1) for uniform 1e-6 scale");
    }

    #[test]
    fn test_strict_exclusions_dynamic_ancestors_group_layer_and_index_stability() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let mesh = b.add_tri_mesh(Some(mat), true, false, false);
        let delta = b.push_f32_acc(&[0.0, 0.1, 0.0, 0.0, 0.1, 0.0, 0.0, 0.1, 0.0], "VEC3", false);
        let morph_mesh = b.meshes.len();
        b.meshes.push(json!({
            "primitives": [{
                "attributes": b.meshes[mesh]["primitives"][0]["attributes"].clone(),
                "indices": b.meshes[mesh]["primitives"][0]["indices"].clone(),
                "material": mat,
                "targets": [{ "POSITION": delta }],
            }]
        }));
        let t_acc = b.push_f32_acc(&[0.0, 1.0], "SCALAR", false);
        let v_acc = b.push_f32_acc(&[0.0, 0.0, 0.0, 0.0, 1.0, 0.0], "VEC3", false);
        let inst_t = b.push_f32_acc(&[0.0, 0.0, 0.0, 2.0, 0.0, 0.0], "VEC3", false);
        let ibm = b.push_f32_acc(
            &[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            "MAT4",
            false,
        );

        let s0 =
            b.add_node(json!({ "name": "Static0", "mesh": mesh, "translation": [0.0, 0.0, 0.0] }));
        let s1 =
            b.add_node(json!({ "name": "Static1", "mesh": mesh, "translation": [1.0, 0.0, 0.0] }));
        let anim_child = b.add_node(json!({ "name": "AnimChild", "mesh": mesh }));
        let anim_parent =
            b.add_node(json!({ "name": "AnimParent", "mesh": mesh, "children": [anim_child] }));
        let ptr_node = b.add_node(json!({ "name": "AnimPtr", "mesh": mesh }));
        let khr_child = b.add_node(json!({ "name": "KhrChild", "mesh": mesh }));
        let khr_parent = b.add_node(json!({ "name": "KhrParent", "children": [khr_child] }));
        let inst_node = b.add_node(json!({
            "name": "Instanced", "mesh": mesh,
            "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": inst_t } } }
        }));
        let mirror = b.add_node(
            json!({ "name": "Mirror", "mesh": mesh, "extras": { "xr": { "planarMirror": true } } }),
        );
        let xr_inter = b.add_node(
            json!({ "name": "XrInter", "mesh": mesh, "extras": { "xr": { "interactive": true } } }),
        );
        let xr_expl = b.add_node(
            json!({ "name": "XrExpl", "mesh": mesh, "extras": { "xr": { "exploded": true } } }),
        );
        let xr_sel = b.add_node(
            json!({ "name": "XrSel", "mesh": mesh, "extras": { "xr": { "selectable": true } } }),
        );
        let xr_pres = b.add_node(
            json!({ "name": "XrPres", "mesh": mesh, "extras": { "xr": { "preserveNode": true } } }),
        );
        let joint = b.add_node(json!({ "name": "Joint0" }));
        b.skins.push(json!({ "joints": [joint], "inverseBindMatrices": ibm }));
        let skinned = b.add_node(json!({ "name": "Skinned", "mesh": mesh, "skin": 0 }));
        let morphed = b.add_node(json!({ "name": "Morphed", "mesh": morph_mesh }));
        let hidden = b.add_node(json!({ "name": "Hidden", "mesh": mesh, "extensions": { "KHR_node_visibility": { "visible": false } } }));
        let singular =
            b.add_node(json!({ "name": "Singular", "mesh": mesh, "scale": [1.0, 0.0, 1.0] }));
        // P1-9: top-level named ancestor group propagates its name as explicit batch layer!
        let s2 =
            b.add_node(json!({ "name": "Static2", "mesh": mesh, "translation": [2.0, 0.0, 0.0] }));
        let s3 =
            b.add_node(json!({ "name": "Static3", "mesh": mesh, "translation": [3.0, 0.0, 0.0] }));
        let s_group = b.add_node(
            json!({ "name": "StaticGroup", "translation": [0.0, 5.0, 0.0], "children": [s2, s3] }),
        );
        // P1-9 + P2: internal `__` node and top-level `visible: false` excluded!
        let internal = b.add_node(json!({ "name": "__helper_gizmo", "mesh": mesh }));
        let top_vis_false =
            b.add_node(json!({ "name": "TopHidden", "mesh": mesh, "visible": false }));

        b.animations.push(json!({
            "samplers": [{ "input": t_acc, "output": v_acc }],
            "channels": [
                { "sampler": 0, "target": { "node": anim_parent, "path": "translation" } },
                { "sampler": 0, "target": { "path": "pointer", "extensions": { "KHR_animation_pointer": { "pointer": format!("/nodes/{}/translation", ptr_node) } } } }
            ]
        }));
        b.extensions.insert(
            "KHR_interactivity".to_string(),
            json!({
                "graph": 0,
                "graphs": [{
                    "declarations": [{ "op": "pointer/onSelect" }, { "op": "pointer/set" }],
                    "nodes": [
                        { "declaration": 0, "configuration": { "nodeIndex": khr_parent }, "flows": { "out": { "node": 1 } } },
                        { "declaration": 1, "configuration": { "pointer": format!("/nodes/{}/rotation", khr_parent) }, "values": { "x": { "node": 0, "socket": "v" } } }
                    ]
                }]
            }),
        );

        let glb = b.build(vec![
            s0,
            s1,
            anim_parent,
            ptr_node,
            khr_parent,
            inst_node,
            mirror,
            xr_inter,
            xr_expl,
            xr_sel,
            xr_pres,
            joint,
            skinned,
            morphed,
            hidden,
            singular,
            s_group,
            internal,
            top_vis_false,
        ]);
        let (out, stats) = batch_static_glb(&glb, BatchStaticMode::Merge).unwrap();
        assert_eq!(stats.merged_primitives, 4, "Static0+Static1 and Static2+Static3 should merge");
        assert_eq!(stats.output_batches, 2, "default batch + StaticGroup layer batch");
        assert_eq!(stats.excluded_nodes, 16);

        let (gj, _) = parse_glb_chunks(&out).unwrap();
        let gnodes = gj["nodes"].as_array().unwrap();
        for (idx, expected) in [
            (anim_parent, "AnimParent"),
            (anim_child, "AnimChild"),
            (ptr_node, "AnimPtr"),
            (khr_parent, "KhrParent"),
            (khr_child, "KhrChild"),
            (inst_node, "Instanced"),
            (mirror, "Mirror"),
            (skinned, "Skinned"),
            (morphed, "Morphed"),
            (hidden, "Hidden"),
            (singular, "Singular"),
            (internal, "__helper_gizmo"),
            (top_vis_false, "TopHidden"),
        ] {
            assert_eq!(gnodes[idx]["name"], expected);
        }
        assert_eq!(gnodes[s0], json!({}));
        assert_eq!(gnodes[s1], json!({}));
        assert_eq!(gnodes[s2], json!({}));
        assert_eq!(gnodes[s3], json!({}));
        assert_eq!(gnodes[s_group], json!({}));
        assert!(gnodes
            .iter()
            .any(|n| n["name"] == "Batch_StaticGroup_mat0_0"
                && n["extras"]["layer"] == "StaticGroup"));
    }

    #[test]
    fn test_preserve_ids_mode_incl_ancestor_group_and_mesh_name() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let mesh = b.add_tri_mesh(Some(mat), true, false, false);
        let named_mesh = b.add_tri_mesh(Some(mat), true, false, false);
        b.meshes[named_mesh]["name"] = json!("CarvedColumn");

        let named_a = b.add_node(json!({ "name": "NorthWall", "mesh": mesh }));
        let named_b = b.add_node(json!({ "name": "SouthWall", "mesh": mesh }));
        let xr_id = b
            .add_node(json!({ "name": "", "mesh": mesh, "extras": { "xr": { "id": "part-42" } } }));
        // P1-4: unnamed children under a named ancestor group stay preserved under PreserveIds!
        let grp_c0 = b.add_node(json!({ "name": "", "mesh": mesh }));
        let grp_c1 = b.add_node(json!({ "name": "Node_9", "mesh": mesh }));
        let named_grp = b.add_node(json!({ "name": "DoorAssembly", "children": [grp_c0, grp_c1] }));
        // P1-4: unnamed node referencing a semantically named mesh stays preserved!
        let named_mesh_n = b.add_node(json!({ "name": "", "mesh": named_mesh }));
        // Truly anonymous nodes merge!
        let anon_a =
            b.add_node(json!({ "name": "", "mesh": mesh, "translation": [1.0, 0.0, 0.0] }));
        let anon_b =
            b.add_node(json!({ "name": "Node_4", "mesh": mesh, "translation": [2.0, 0.0, 0.0] }));
        let glb = b.build(vec![named_a, named_b, xr_id, named_grp, named_mesh_n, anon_a, anon_b]);

        let (out_pres, st_pres) = batch_static_glb(&glb, BatchStaticMode::PreserveIds).unwrap();
        assert_eq!(st_pres.merged_primitives, 2);
        assert_eq!(st_pres.output_batches, 1);
        assert_eq!(st_pres.excluded_nodes, 6);
        let (pj, _) = parse_glb_chunks(&out_pres).unwrap();
        for &idx in &[named_a, named_b, xr_id, grp_c0, grp_c1, named_mesh_n] {
            assert!(pj["nodes"][idx].get("mesh").is_some(), "node {idx} must be preserved");
        }
        assert_eq!(pj["nodes"][named_grp]["name"], "DoorAssembly");

        // Under Merge mode: 6 root static meshes -> default batch, 2 DoorAssembly children -> layer batch!
        let (_, st_merge) = batch_static_glb(&glb, BatchStaticMode::Merge).unwrap();
        assert_eq!(st_merge.merged_primitives, 8);
        assert_eq!(st_merge.output_batches, 2);
    }

    #[test]
    fn test_mixed_indexed_non_indexed_and_u16_to_u32_upgrade() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let m_idx = b.add_tri_mesh(Some(mat), true, false, false);
        let m_raw = b.add_tri_mesh(Some(mat), false, false, false);
        let n0 = b.add_node(json!({ "mesh": m_idx }));
        let n1 = b.add_node(json!({ "mesh": m_raw, "translation": [2.0, 0.0, 0.0] }));
        let (out, stats) =
            batch_static_glb(&b.build(vec![n0, n1]), BatchStaticMode::Merge).unwrap();
        assert_eq!(stats.output_batches, 1);
        let (gj, _) = parse_glb_chunks(&out).unwrap();
        let idx_ai = gj["meshes"][0]["primitives"][0]["indices"].as_u64().unwrap() as usize;
        assert_eq!(gj["accessors"][idx_ai]["componentType"].as_u64(), Some(5123));

        // u16 -> u32 upgrade at total_verts == 65535.
        let mut bu = TestGlbBuilder::new();
        let mat_u = bu.add_material("OPAQUE");
        let pa = bu.push_f32_acc(&vec![0.0f32; 33_000 * 3], "VEC3", true);
        let pb = bu.push_f32_acc(&vec![1.0f32; 32_535 * 3], "VEC3", true);
        let ia = bu.push_u16_idx(&[0, 1, 2]);
        let ib = bu.push_u16_idx(&[0, 1, 32_534]);
        let ma = bu.meshes.len();
        bu.meshes.push(json!({ "primitives": [{ "attributes": { "POSITION": pa }, "indices": ia, "material": mat_u }] }));
        let mb = bu.meshes.len();
        bu.meshes.push(json!({ "primitives": [{ "attributes": { "POSITION": pb }, "indices": ib, "material": mat_u }] }));
        let na = bu.add_node(json!({ "mesh": ma }));
        let nb = bu.add_node(json!({ "mesh": mb }));
        let (out_u, _) = batch_static_glb(&bu.build(vec![na, nb]), BatchStaticMode::Merge).unwrap();
        let (uj, ubin) = parse_glb_chunks(&out_u).unwrap();
        let u_idx_ai = uj["meshes"][0]["primitives"][0]["indices"].as_u64().unwrap() as usize;
        assert_eq!(uj["accessors"][u_idx_ai]["componentType"].as_u64(), Some(5125));
        let u_idx = read_accessor_u32(
            &uj["accessors"][u_idx_ai],
            uj["bufferViews"].as_array().unwrap(),
            &ubin,
        )
        .unwrap();
        assert_eq!(u_idx, vec![0, 1, 2, 33_000, 33_001, 65_534]);
    }

    #[test]
    fn test_quantized_and_meshopt_inputs_and_composition() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let mut roots = Vec::new();
        for i in 0..8 {
            let m = b.add_tri_mesh(Some(mat), true, false, false);
            roots.push(b.add_node(json!({ "mesh": m, "translation": [i as f64 * 2.0, 0.0, 0.0] })));
        }
        let raw = b.build(roots);
        let quant = compress_glb(&raw, GlbCompression::Quantize).unwrap();
        let (batched_q, st_q) = batch_static_glb(&quant, BatchStaticMode::Merge).unwrap();
        assert_eq!(st_q.output_batches, 1);
        assert_eq!(st_q.merged_primitives, 8);
        let (bj, _) = parse_glb_chunks(&batched_q).unwrap();
        assert!(bj.get("extensionsRequired").is_none());

        // P1-10: pre-compressed EXT_meshopt_compression (2-buffer fallback) input batches cleanly!
        let mopt_in = compress_glb(&raw, GlbCompression::Meshopt).unwrap();
        let (batched_m, st_m) = batch_static_glb(&mopt_in, BatchStaticMode::Merge).unwrap();
        assert_eq!(st_m.output_batches, 1);
        assert_eq!(st_m.merged_primitives, 8);
        let sg_m = read_glb(&batched_m).expect("read_glb on meshopt-input batched GLB");
        assert_eq!(sg_m.meshes.len(), 1);
        assert_eq!(sg_m.meshes[0].indices.len(), 24);

        // When no batch is emitted on a meshopt input (singleton), return original bytes untouched.
        let mut bs = TestGlbBuilder::new();
        let ms_mat = bs.add_material("OPAQUE");
        let ms_mesh = bs.add_tri_mesh(Some(ms_mat), true, false, false);
        let ms_n = bs.add_node(json!({ "mesh": ms_mesh }));
        let mopt_single = compress_glb(&bs.build(vec![ms_n]), GlbCompression::Meshopt).unwrap();
        let (single_out, st_s) = batch_static_glb(&mopt_single, BatchStaticMode::Merge).unwrap();
        assert_eq!(st_s.output_batches, 0);
        assert_eq!(single_out, mopt_single);

        // Composing batch_static_glb -> compress_glb(Meshopt) succeeds.
        let mopt_out = compress_glb(&batched_q, GlbCompression::Meshopt).unwrap();
        let sg = read_glb(&mopt_out).expect("read_glb on batched+meshopt GLB");
        assert_eq!(sg.meshes.len(), 1);
        assert_eq!(sg.meshes[0].indices.len(), 24);
    }

    #[test]
    fn test_multi_scene_and_partial_primitive_merge() {
        let mut b = TestGlbBuilder::new();
        let mat_op = b.add_material("OPAQUE");
        let mat_bl = b.add_material("BLEND");
        let m_op = b.add_tri_mesh(Some(mat_op), true, false, false);
        let m_bl = b.add_tri_mesh(Some(mat_bl), true, false, false);
        let m_mix = b.meshes.len();
        b.meshes.push(json!({
            "primitives": [
                b.meshes[m_op]["primitives"][0].clone(),
                b.meshes[m_bl]["primitives"][0].clone(),
            ]
        }));
        let n0 =
            b.add_node(json!({ "name": "Mix0", "mesh": m_mix, "translation": [0.0, 0.0, 0.0] }));
        let n1 =
            b.add_node(json!({ "name": "Mix1", "mesh": m_mix, "translation": [2.0, 0.0, 0.0] }));
        let shared = b.add_node(json!({ "name": "SharedAcrossScenes", "mesh": m_op }));
        let scene1_only = b.add_node(json!({ "name": "Scene1Only", "mesh": m_op }));
        b.scenes =
            vec![json!({ "nodes": [n0, n1, shared] }), json!({ "nodes": [shared, scene1_only] })];
        let (out, stats) = batch_static_glb(&b.build(vec![]), BatchStaticMode::Merge).unwrap();
        assert_eq!(stats.output_batches, 1);
        assert_eq!(stats.merged_primitives, 2);
        assert_eq!(stats.excluded_nodes, 1);
        let (gj, _) = parse_glb_chunks(&out).unwrap();
        let m0_after = gj["nodes"][n0]["mesh"].as_u64().unwrap() as usize;
        assert_eq!(m0_after, gj["nodes"][n1]["mesh"].as_u64().unwrap() as usize);
        assert_eq!(gj["meshes"][m0_after]["primitives"].as_array().unwrap().len(), 1);
        assert_eq!(
            gj["meshes"][m0_after]["primitives"][0]["material"].as_u64(),
            Some(mat_bl as u64)
        );
        assert!(gj["nodes"][shared].get("mesh").is_some());
        assert!(gj["nodes"][scene1_only].get("mesh").is_some());
    }

    #[test]
    fn test_p0_regressions_oob_ext_mesh_deep_chain_and_khr_interactivity() {
        // P0-1: OOB mesh index in custom extension must NOT panic!
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let m0 = b.add_tri_mesh(Some(mat), true, false, false);
        let n0 = b.add_node(json!({ "mesh": m0 }));
        let n1 = b.add_node(json!({ "mesh": m0, "translation": [2.0, 0.0, 0.0] }));
        b.extensions
            .insert("VENDOR_custom".to_string(), json!({ "mesh": 99999, "meshes": [42, 1000] }));
        let (_, st) = batch_static_glb(&b.build(vec![n0, n1]), BatchStaticMode::Merge).unwrap();
        assert_eq!(st.output_batches, 1);

        // P0-2: Deep 2000-node parent chain must NOT stack-overflow (iterative DFS + O(N) pruning)!
        let mut bd = TestGlbBuilder::new();
        let md_mat = bd.add_material("OPAQUE");
        let md_mesh = bd.add_tri_mesh(Some(md_mat), true, false, false);
        let leaf0 = bd.add_node(json!({ "mesh": md_mesh }));
        let leaf1 = bd.add_node(json!({ "mesh": md_mesh, "translation": [1.0, 0.0, 0.0] }));
        let mut cur = bd.add_node(json!({ "children": [leaf0, leaf1] }));
        for _ in 0..2000 {
            cur = bd.add_node(json!({ "translation": [0.0, 0.01, 0.0], "children": [cur] }));
        }
        let (out_d, st_d) = batch_static_glb(&bd.build(vec![cur]), BatchStaticMode::Merge).unwrap();
        assert_eq!(st_d.output_batches, 1);
        assert_eq!(st_d.merged_primitives, 2);
        let (dj, _) = parse_glb_chunks(&out_d).unwrap();
        let pos_ai =
            dj["meshes"][0]["primitives"][0]["attributes"]["POSITION"].as_u64().unwrap() as usize;
        assert!((dj["accessors"][pos_ai]["min"][1].as_f64().unwrap() - 20.0).abs() < 1e-3);

        // P0-4a: KHR_interactivity `meshName` (with {"value": ["SecretDoor"]}) + `{"value": [n]}`!
        let mut bk = TestGlbBuilder::new();
        let mk_mat = bk.add_material("OPAQUE");
        let m_plain = bk.add_tri_mesh(Some(mk_mat), true, false, false);
        let m_door = bk.add_tri_mesh(Some(mk_mat), true, false, false);
        bk.meshes[m_door]["name"] = json!("SecretDoor");
        let k0 = bk.add_node(json!({ "mesh": m_plain }));
        let k1 = bk.add_node(json!({ "mesh": m_plain, "translation": [1.0, 0.0, 0.0] }));
        let k_door = bk.add_node(json!({ "name": "UnnamedDoorHolder", "mesh": m_door }));
        let k_arr_idx = bk.add_node(json!({ "name": "ArrayIdxTarget", "mesh": m_plain }));
        bk.extensions.insert(
            "KHR_interactivity".to_string(),
            json!({
                "graph": 0,
                "graphs": [{
                    "declarations": [{ "op": "pointer/onSelect" }, { "op": "pointer/onHoverIn" }],
                    "nodes": [
                        { "declaration": 0, "configuration": { "meshName": { "value": ["SecretDoor"] } } },
                        { "declaration": 1, "configuration": { "nodeIndex": { "value": [k_arr_idx] } } }
                    ]
                }]
            }),
        );
        let (out_k, st_k) =
            batch_static_glb(&bk.build(vec![k0, k1, k_door, k_arr_idx]), BatchStaticMode::Merge)
                .unwrap();
        assert_eq!(st_k.merged_primitives, 2);
        assert_eq!(st_k.excluded_nodes, 2);
        let (kj, _) = parse_glb_chunks(&out_k).unwrap();
        assert!(kj["nodes"][k_door].get("mesh").is_some());
        assert!(kj["nodes"][k_arr_idx].get("mesh").is_some());

        // P0-4b: Dynamic socket-wired `values.nodeIndex` -> conservative full pass-through!
        let mut bs = TestGlbBuilder::new();
        let ms_mat = bs.add_material("OPAQUE");
        let ms_m = bs.add_tri_mesh(Some(ms_mat), true, false, false);
        let sn0 = bs.add_node(json!({ "mesh": ms_m }));
        let sn1 = bs.add_node(json!({ "mesh": ms_m }));
        bs.extensions.insert(
            "KHR_interactivity".to_string(),
            json!({
                "graph": 0,
                "graphs": [{
                    "declarations": [{ "op": "pointer/onSelect" }],
                    "nodes": [{ "declaration": 0, "values": { "nodeIndex": { "node": 0, "socket": "value" } } }]
                }]
            }),
        );
        let raw_s = bs.build(vec![sn0, sn1]);
        let (out_s, st_s) = batch_static_glb(&raw_s, BatchStaticMode::Merge).unwrap();
        assert_eq!(st_s.output_batches, 0);
        assert_eq!(out_s, raw_s);

        // P0-4c: Wildcard `pointer/onSelect` (no target / negative nodeIndex) -> full pass-through!
        let mut bw = TestGlbBuilder::new();
        let mw_mat = bw.add_material("OPAQUE");
        let mw_m = bw.add_tri_mesh(Some(mw_mat), true, false, false);
        let wn0 = bw.add_node(json!({ "mesh": mw_m }));
        let wn1 = bw.add_node(json!({ "mesh": mw_m }));
        bw.extensions.insert(
            "KHR_interactivity".to_string(),
            json!({
                "graph": 0,
                "graphs": [{
                    "declarations": [{ "op": "pointer/onSelect" }],
                    "nodes": [{ "declaration": 0, "configuration": {} }]
                }]
            }),
        );
        let raw_w = bw.build(vec![wn0, wn1]);
        let (out_w, st_w) = batch_static_glb(&raw_w, BatchStaticMode::Merge).unwrap();
        assert_eq!(st_w.output_batches, 0);
        assert_eq!(out_w, raw_w);
    }

    #[test]
    fn test_p1_regressions_inheritance_walkthrough_shadow_tsl_volume_quant_and_scene_ptr() {
        // P1-1, P1-2, P1-3: inherited shadow/walkthrough, ANDROID_xr_scenecore merge,
        // collidable:true rejected, extras.walkable emitted, unset shadow.receive omitted!
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let m0 = b.add_tri_mesh(Some(mat), true, false, false);

        // Parent group with cast-only shadow + walkable:true -> children inherit both!
        let c0 = b.add_node(json!({ "mesh": m0 }));
        let c1 = b.add_node(json!({ "mesh": m0, "translation": [2.0, 0.0, 0.0] }));
        let parent = b.add_node(json!({
            "extras": { "castShadow": true, "xr": { "walkable": true } },
            "children": [c0, c1],
        }));
        // Node with collidable:true -> EXCLUDED!
        let col_true = b.add_node(
            json!({ "name": "Doorway", "mesh": m0, "extras": { "xr": { "collidable": true } } }),
        );
        // Nodes with collidable:false -> allowed & merged!
        let cf0 = b.add_node(json!({ "mesh": m0, "extras": { "xr": { "collidable": false } } }));
        let cf1 = b.add_node(json!({ "mesh": m0, "extras": { "xr": { "collidable": false } } }));
        // Nodes carrying boundsIgnore ONLY in ANDROID_xr_scenecore -> merged & NOT discarded!
        let sc0 = b.add_node(json!({ "mesh": m0, "extensions": { "ANDROID_xr_scenecore": { "boundsIgnore": true } } }));
        let sc1 = b.add_node(json!({ "mesh": m0, "extensions": { "ANDROID_xr_scenecore": { "boundsIgnore": true } } }));
        // Node with conflicting navigable between extras.xr and ANDROID_xr_scenecore -> EXCLUDED!
        let conflict = b.add_node(json!({
            "name": "ConflictNav",
            "mesh": m0,
            "extras": { "xr": { "navigable": "walkable" } },
            "extensions": { "ANDROID_xr_scenecore": { "navigable": { "mode": "blocked" } } },
        }));
        // P1-6: TSL with normalLocal, TSL with outputs.opacity, and KHR_materials_volume excluded;
        // safe world-space TSL allowed!
        let mat_tsl_bad_builtin = b.materials.len();
        b.materials.push(json!({
            "extras": { "tsl": { "nodes": [{ "op": "builtin", "name": "normalLocal" }], "outputs": { "color": 0 } } }
        }));
        let mat_tsl_opacity = b.materials.len();
        b.materials.push(json!({
            "extras": { "tsl": { "nodes": [{ "op": "builtin", "name": "positionWorld" }], "outputs": { "opacity": 0 } } }
        }));
        let mat_vol = b.materials.len();
        b.materials
            .push(json!({ "extensions": { "KHR_materials_volume": { "thicknessFactor": 0.5 } } }));
        let mat_tsl_ok = b.materials.len();
        b.materials.push(json!({
            "extras": { "tsl": { "nodes": [{ "op": "builtin", "name": "positionWorld" }], "outputs": { "color": 0 } } }
        }));
        let m_tb = b.add_tri_mesh(Some(mat_tsl_bad_builtin), true, false, false);
        let m_to = b.add_tri_mesh(Some(mat_tsl_opacity), true, false, false);
        let m_vol = b.add_tri_mesh(Some(mat_vol), true, false, false);
        let m_tok = b.add_tri_mesh(Some(mat_tsl_ok), true, false, false);
        let tb0 = b.add_node(json!({ "name": "TslBad0", "mesh": m_tb }));
        let tb1 = b.add_node(json!({ "name": "TslBad1", "mesh": m_tb }));
        let to0 = b.add_node(json!({ "name": "TslOp0", "mesh": m_to }));
        let to1 = b.add_node(json!({ "name": "TslOp1", "mesh": m_to }));
        let v0 = b.add_node(json!({ "name": "Vol0", "mesh": m_vol }));
        let v1 = b.add_node(json!({ "name": "Vol1", "mesh": m_vol }));
        let tok0 = b.add_node(json!({ "mesh": m_tok }));
        let tok1 = b.add_node(json!({ "mesh": m_tok, "translation": [1.0, 0.0, 0.0] }));

        // P1-7: remaining excluded mesh with UNNORMALIZED u16 TEXCOORD_0 retains KHR_mesh_quantization!
        let uv_raw: [u8; 12] = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
        let uv_off = push_aligned(&mut b.bin, &uv_raw);
        let uv_bv = b.bvs.len();
        b.bvs.push(json!({ "buffer": 0, "byteOffset": uv_off, "byteLength": 12, "target": 34962 }));
        let uv_acc = b.accs.len();
        b.accs.push(
            json!({ "bufferView": uv_bv, "componentType": 5123, "count": 3, "type": "VEC2" }),
        );
        let m_unnorm_uv = b.meshes.len();
        b.meshes.push(json!({
            "primitives": [{
                "attributes": { "POSITION": b.meshes[m0]["primitives"][0]["attributes"]["POSITION"].clone(), "TEXCOORD_0": uv_acc },
                "material": mat,
            }]
        }));
        let q_node = b.add_node(json!({ "name": "UnnormUvSingleton", "mesh": m_unnorm_uv, "extras": { "preserveNode": true } }));
        b.extensions_used.push("KHR_mesh_quantization".to_string());
        b.extensions_required.push("KHR_mesh_quantization".to_string());

        // P1-9: connectedBody reference in arbitrary non-safe node.extras excludes target even when
        // two other plain peers merge into a default batch!
        let body_tgt = b.add_node(json!({ "name": "AnchorBeam", "mesh": m0 }));
        let body_src = b.add_node(json!({ "name": "Hinge", "extras": { "customRig": { "connectedBody": "AnchorBeam" } } }));
        let plain0 = b.add_node(json!({ "mesh": m0, "translation": [10.0, 0.0, 0.0] }));
        let plain1 = b.add_node(json!({ "mesh": m0, "translation": [12.0, 0.0, 0.0] }));
        // P1-6: KHR_materials_diffuse_transmission & TSL missing `nodes` excluded.
        let mat_dt = b.materials.len();
        b.materials.push(json!({ "extensions": { "KHR_materials_diffuse_transmission": { "diffuseTransmissionFactor": 0.4 } } }));
        let m_dt = b.add_tri_mesh(Some(mat_dt), true, false, false);
        let dt0 = b.add_node(json!({ "name": "DiffTrans0", "mesh": m_dt }));
        let dt1 = b.add_node(json!({ "name": "DiffTrans1", "mesh": m_dt }));
        // P1-9: `__` prefix on mesh.name also excluded!
        let m_internal = b.add_tri_mesh(Some(mat), true, false, false);
        b.meshes[m_internal]["name"] = json!("__internal_proxy");
        let int_mesh_node = b.add_node(json!({ "mesh": m_internal }));
        // P1-6: TSL missing `nodes` array excluded.
        let mat_tsl_nonodes = b.materials.len();
        b.materials.push(json!({ "extras": { "tsl": { "outputs": { "color": 0 } } } }));
        let m_tnn = b.add_tri_mesh(Some(mat_tsl_nonodes), true, false, false);
        let tnn0 = b.add_node(json!({ "name": "TslNoNodes0", "mesh": m_tnn }));
        let tnn1 = b.add_node(json!({ "name": "TslNoNodes1", "mesh": m_tnn }));

        let glb = b.build(vec![
            parent,
            col_true,
            cf0,
            cf1,
            sc0,
            sc1,
            conflict,
            tb0,
            tb1,
            to0,
            to1,
            v0,
            v1,
            tok0,
            tok1,
            q_node,
            body_tgt,
            body_src,
            plain0,
            plain1,
            dt0,
            dt1,
            int_mesh_node,
            tnn0,
            tnn1,
        ]);
        let (out, stats) = batch_static_glb(&glb, BatchStaticMode::Merge).unwrap();
        // 5 batches: parent(c0+c1), collidable:false(cf0+cf1), scenecore boundsIgnore(sc0+sc1),
        // safe TSL(tok0+tok1), plain(plain0+plain1).
        assert_eq!(stats.output_batches, 5);
        assert_eq!(stats.merged_primitives, 10);
        let (gj, _) = parse_glb_chunks(&out).unwrap();
        let gnodes = gj["nodes"].as_array().unwrap();
        // Inherited cast-only shadow must NOT fabricate `"receive": false`, and top-level `extras.walkable` is emitted!
        let walk_batch =
            gnodes.iter().find(|n| n["extras"]["walkable"] == true).expect("walkable batch");
        assert_eq!(walk_batch["extras"]["xr"]["walkable"], true);
        assert_eq!(walk_batch["extras"]["shadow"]["cast"], true);
        assert!(
            walk_batch["extras"]["shadow"].get("receive").is_none(),
            "unset receive must be omitted"
        );
        // ANDROID_xr_scenecore boundsIgnore propagated onto batch!
        assert!(gnodes.iter().any(|n| n["extras"]["boundsIgnore"] == true));
        // Excluded nodes intact:
        for &idx in &[
            col_true,
            conflict,
            tb0,
            tb1,
            to0,
            to1,
            v0,
            v1,
            q_node,
            body_tgt,
            dt0,
            dt1,
            int_mesh_node,
            tnn0,
            tnn1,
        ] {
            assert!(gnodes[idx].get("mesh").is_some(), "node {idx} must be excluded");
        }
        // P1-7: KHR_mesh_quantization retained for unnormalized u16 TEXCOORD_0!
        assert!(gj["extensionsRequired"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "KHR_mesh_quantization"));

        // P1-5: `/scenes/0/nodes` pointer in root extras -> conservative pass-through!
        let mut bp = TestGlbBuilder::new();
        let mp = bp.add_material("OPAQUE");
        let mm = bp.add_tri_mesh(Some(mp), true, false, false);
        let p0 = bp.add_node(json!({ "mesh": mm }));
        let p1 = bp.add_node(json!({ "mesh": mm }));
        bp.root_extras = Some(json!({ "dynamicRef": "/scenes/0/nodes" }));
        let raw_p = bp.build(vec![p0, p1]);
        let (out_p, st_p) = batch_static_glb(&raw_p, BatchStaticMode::Merge).unwrap();
        assert_eq!(st_p.output_batches, 0);
        assert_eq!(out_p, raw_p);
    }

    #[test]
    fn test_edge_cases_matrix_walkthrough_hotspots_mesh_ptr_draco_cycle_multibuf_off() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let m0 = b.add_tri_mesh(Some(mat), true, false, false);
        let m_ptr = b.add_tri_mesh(Some(mat), true, false, false);
        let m_draco = b.meshes.len();
        b.meshes.push(json!({
            "primitives": [{
                "attributes": b.meshes[m0]["primitives"][0]["attributes"].clone(),
                "material": mat,
                "extensions": { "KHR_draco_mesh_compression": { "bufferView": 0, "attributes": { "POSITION": 0 } } }
            }]
        }));
        let n_mat = b.add_node(json!({
            "mesh": m0,
            "matrix": [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 2.0, 0.0, 1.0]
        }));
        let n_plain = b.add_node(json!({ "mesh": m0 }));
        let w0 = b.add_node(
            json!({ "mesh": m0, "extras": { "xr": { "walkthrough": { "walkable": true } } } }),
        );
        let w1 = b.add_node(
            json!({ "mesh": m0, "extras": { "xr": { "walkthrough": { "walkable": true } } } }),
        );
        let nc0 = b.add_node(
            json!({ "mesh": m0, "extras": { "xr": { "walkthrough": { "noCollide": true } } } }),
        );
        let nc1 = b.add_node(
            json!({ "mesh": m0, "extras": { "xr": { "walkthrough": { "noCollide": true } } } }),
        );
        let hotspot = b.add_node(json!({ "name": "HeroStatue", "mesh": m0 }));
        let ptr_mesh_node = b.add_node(json!({ "name": "PtrMeshNode", "mesh": m_ptr }));
        let draco_node = b.add_node(json!({ "name": "DracoNode", "mesh": m_draco }));
        // Camera carrier: node preserved with camera+mesh; its 2 static children batch into layer CamCarrier.
        let cam_c0 = b.add_node(json!({ "mesh": m0, "translation": [0.0, 0.0, 5.0] }));
        let cam_c1 = b.add_node(json!({ "mesh": m0, "translation": [1.0, 0.0, 5.0] }));
        let cam_node = b.add_node(
            json!({ "name": "CamCarrier", "camera": 0, "mesh": m0, "children": [cam_c0, cam_c1] }),
        );
        // Cycle nodes excluded without hanging.
        let cyc_a = b.add_node(json!({ "name": "CycA", "mesh": m0 }));
        let cyc_b = b.add_node(json!({ "name": "CycB", "mesh": m0, "children": [cyc_a] }));
        b.nodes[cyc_a]["children"] = json!([cyc_b]);

        let t_acc = b.push_f32_acc(&[0.0, 1.0], "SCALAR", false);
        let v_acc = b.push_f32_acc(&[0.0, 1.0], "SCALAR", false);
        b.animations.push(json!({
            "samplers": [{ "input": t_acc, "output": v_acc }],
            "channels": [{
                "sampler": 0,
                "target": {
                    "path": "pointer",
                    "extensions": { "KHR_animation_pointer": { "pointer": format!("/meshes/{}/weights", m_ptr) } }
                }
            }]
        }));
        b.asset_extras = Some(json!({
            "xr": { "hotspots": [{ "label": "Look here", "target": "HeroStatue" }] }
        }));
        // P1-5: also verify `{"value": [m_ptr]}` targetMesh inside an extension gets remapped!
        b.extensions
            .insert("VENDOR_ref".to_string(), json!({ "targetMesh": { "value": [m_ptr] } }));

        let glb = b.build(vec![
            n_mat,
            n_plain,
            w0,
            w1,
            nc0,
            nc1,
            hotspot,
            ptr_mesh_node,
            draco_node,
            cam_node,
            cyc_a,
        ]);
        let (off_out, off_stats) = batch_static_glb(&glb, BatchStaticMode::Off).unwrap();
        assert_eq!(off_out, glb);
        assert_eq!(off_stats.output_batches, 0);

        let (out, stats) = batch_static_glb(&glb, BatchStaticMode::Merge).unwrap();
        assert_eq!(stats.output_batches, 4); // plain(2), walkable(2), noCollide(2), CamCarrier(2)
        assert_eq!(stats.merged_primitives, 8);
        let (gj, _) = parse_glb_chunks(&out).unwrap();
        for &idx in &[hotspot, ptr_mesh_node, draco_node, cam_node, cyc_a, cyc_b] {
            assert!(gj["nodes"][idx].get("mesh").is_some());
        }
        assert!(gj["nodes"][cam_node].get("camera").is_some());
        assert!(gj["nodes"][cam_node].get("children").is_none());
        let new_ptr_mi = gj["nodes"][ptr_mesh_node]["mesh"].as_u64().unwrap();
        assert_eq!(
            gj["animations"][0]["channels"][0]["target"]["extensions"]["KHR_animation_pointer"]
                ["pointer"]
                .as_str(),
            Some(format!("/meshes/{}/weights", new_ptr_mi).as_str())
        );
        assert_eq!(
            gj["extensions"]["VENDOR_ref"]["targetMesh"]["value"][0].as_u64(),
            Some(new_ptr_mi)
        );

        // Multi-buffer GLB passes through untouched.
        let (mut mj, mbin) = parse_glb_chunks(&glb).unwrap();
        mj["buffers"].as_array_mut().unwrap().push(json!({ "byteLength": 4 }));
        let multi_glb = assemble_glb(&mj, &mbin).unwrap();
        let (multi_out, multi_stats) =
            batch_static_glb(&multi_glb, BatchStaticMode::Merge).unwrap();
        assert_eq!(multi_out, multi_glb);
        assert_eq!(multi_stats.output_batches, 0);
    }

    #[test]
    fn test_p2_accessor_guards_tangent_canon_slug_collision_and_buffer_meta() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let m0 = b.add_tri_mesh(Some(mat), true, false, false);
        // Distinct layers that sanitize to the same slug ("Floor_1") must get unique batch names!
        let a0 = b.add_node(json!({ "mesh": m0, "extras": { "layer": "Floor 1" } }));
        let a1 = b.add_node(json!({ "mesh": m0, "extras": { "layer": "Floor 1" } }));
        let c0 = b.add_node(json!({ "mesh": m0, "extras": { "layer": "Floor/1" } }));
        let c1 = b.add_node(json!({ "mesh": m0, "extras": { "layer": "Floor/1" } }));
        // Primitive with primitive-restart index 0xFFFF in u16 must be rejected!
        let pa = b.push_f32_acc(&[0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], "VEC3", true);
        let bad_idx = b.push_u16_idx(&[0, 1, u16::MAX]);
        let m_restart = b.meshes.len();
        b.meshes.push(json!({ "primitives": [{ "attributes": { "POSITION": pa }, "indices": bad_idx, "material": mat }] }));
        let r0 = b.add_node(json!({ "name": "Restart0", "mesh": m_restart }));
        let r1 = b.add_node(json!({ "name": "Restart1", "mesh": m_restart }));
        // Unnormalized integer NORMAL must be rejected!
        let bad_n_off = push_aligned(&mut b.bin, &[127, 0, 0, 0, 127, 0, 0, 0, 127, 0, 0, 0]);
        let bad_n_bv = b.bvs.len();
        b.bvs.push(json!({ "buffer": 0, "byteOffset": bad_n_off, "byteLength": 12, "byteStride": 4, "target": 34962 }));
        let bad_n_acc = b.accs.len();
        b.accs.push(
            json!({ "bufferView": bad_n_bv, "componentType": 5120, "count": 3, "type": "VEC3" }),
        );
        let m_unnorm_n = b.meshes.len();
        b.meshes.push(json!({ "primitives": [{ "attributes": { "POSITION": pa, "NORMAL": bad_n_acc }, "material": mat }] }));
        let un0 = b.add_node(json!({ "name": "UnnormN0", "mesh": m_unnorm_n }));
        let un1 = b.add_node(json!({ "name": "UnnormN1", "mesh": m_unnorm_n }));
        // Non-unit TANGENT.w (+2.5) canonicalizes to +1.0 (and -1.0 when mirrored).
        let tan_acc = b.push_f32_acc(
            &[0.0, 1.0, 0.0, 2.5, 0.0, 1.0, 0.0, 2.5, 0.0, 1.0, 0.0, 2.5],
            "VEC4",
            false,
        );
        let m_tan = b.meshes.len();
        b.meshes.push(json!({ "primitives": [{ "attributes": { "POSITION": pa, "TANGENT": tan_acc }, "material": mat }] }));
        let t0 = b.add_node(json!({ "mesh": m_tan }));
        let t1 = b.add_node(json!({ "mesh": m_tan, "scale": [-1.0, 1.0, 1.0] }));

        // Attach name on buffers[0] to confirm in-place byteLength update preserves metadata.
        let mut raw = b.build(vec![a0, a1, c0, c1, r0, r1, un0, un1, t0, t1]);
        let (mut rj, rbin) = parse_glb_chunks(&raw).unwrap();
        rj["buffers"][0]["name"] = json!("MainBin");
        raw = assemble_glb(&rj, &rbin).unwrap();

        let (out, stats) = batch_static_glb(&raw, BatchStaticMode::Merge).unwrap();
        assert_eq!(stats.output_batches, 3);
        let (gj, gbin) = parse_glb_chunks(&out).unwrap();
        assert_eq!(gj["buffers"][0]["name"], "MainBin");
        let bnames: BTreeSet<&str> = gj["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|n| n.get("name").and_then(Value::as_str))
            .filter(|s| s.starts_with("Batch_Floor_1_"))
            .collect();
        assert_eq!(
            bnames.len(),
            2,
            "colliding slugs must receive distinct sequence suffixes: {bnames:?}"
        );
        for &idx in &[r0, r1, un0, un1] {
            assert!(gj["nodes"][idx].get("mesh").is_some());
        }
        let tan_node = gj["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"] == "Batch_default_mat0_0")
            .unwrap();
        let tan_mi = tan_node["mesh"].as_u64().unwrap() as usize;
        let tan_ai = gj["meshes"][tan_mi]["primitives"][0]["attributes"]["TANGENT"]
            .as_u64()
            .unwrap() as usize;
        let tans = read_accessor_f32(
            &gj["accessors"][tan_ai],
            gj["bufferViews"].as_array().unwrap(),
            &gbin,
            4,
        )
        .unwrap();
        assert_eq!(tans[3], 1.0);
        assert_eq!(tans[15], -1.0);
    }

    #[test]
    fn test_no_occlusion_batch_isolation_inheritance_and_override() {
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let m0 = b.add_tri_mesh(Some(mat), true, false, false);

        // Two plain occluding meshes (default noOcclusion = false).
        let occ0 = b.add_node(json!({ "mesh": m0, "translation": [0.0, 0.0, 0.0] }));
        let occ1 = b.add_node(json!({ "mesh": m0, "translation": [0.5, 0.0, 0.0] }));

        // Direct `extras.noOcclusion: true` + `extras.xr.noOcclusion: true` merge together,
        // separate from occluding meshes, and emit `noOcclusion: true`.
        let no0 = b.add_node(json!({
            "mesh": m0,
            "translation": [0.2, 0.0, 0.0],
            "extras": { "noOcclusion": true }
        }));
        let no1 = b.add_node(json!({
            "mesh": m0,
            "translation": [0.3, 0.0, 0.0],
            "extras": { "xr": { "noOcclusion": true } }
        }));

        // Parent group with `extras.noOcclusion: true` propagates to descendants;
        // explicit child `extras.noOcclusion: false` overrides ancestor `true`.
        let tree_leaf_a = b.add_node(json!({ "mesh": m0, "translation": [0.1, 0.0, 0.0] }));
        let tree_sub_leaf = b.add_node(json!({ "mesh": m0, "translation": [0.2, 0.0, 0.0] }));
        let tree_sub = b.add_node(json!({ "children": [tree_sub_leaf] }));
        let solid_child_a = b.add_node(json!({
            "mesh": m0,
            "translation": [0.4, 0.0, 0.0],
            "extras": { "noOcclusion": false }
        }));
        let solid_child_b = b.add_node(json!({
            "mesh": m0,
            "translation": [0.6, 0.0, 0.0],
            "extras": { "xr": { "noOcclusion": false } }
        }));
        let tree_grp = b.add_node(json!({
            "name": "Trees",
            "extras": { "noOcclusion": true },
            "children": [tree_leaf_a, tree_sub, solid_child_a, solid_child_b]
        }));

        // Conflicting / malformed `noOcclusion` must fail closed (excluded from batching).
        let conflict = b.add_node(json!({
            "name": "ConflictOcc",
            "mesh": m0,
            "extras": { "noOcclusion": true, "xr": { "noOcclusion": false } }
        }));
        let bad_type = b.add_node(json!({
            "name": "BadTypeOcc",
            "mesh": m0,
            "extras": { "noOcclusion": "yes" }
        }));

        let raw = b.build(vec![occ0, occ1, no0, no1, tree_grp, conflict, bad_type]);
        let (out, stats) = batch_static_glb(&raw, BatchStaticMode::Merge).unwrap();

        // Expected 4 batches:
        // 1. default layer occluding (occ0 + occ1)
        // 2. default layer noOcclusion:true (no0 + no1)
        // 3. Trees layer inherited noOcclusion:true (tree_leaf_a + tree_sub_leaf)
        // 4. Trees layer child override noOcclusion:false (solid_child_a + solid_child_b)
        assert_eq!(stats.output_batches, 4, "stats={stats:?}");
        assert_eq!(stats.merged_primitives, 8, "stats={stats:?}");
        assert_eq!(stats.excluded_nodes, 2, "conflict & bad_type stay unbatched: {stats:?}");

        let (gj, _) = parse_glb_chunks(&out).unwrap();
        let gnodes = gj["nodes"].as_array().unwrap();
        assert!(gnodes[conflict].get("mesh").is_some(), "conflicting node must stay unbatched");
        assert!(gnodes[bad_type].get("mesh").is_some(), "non-boolean node must stay unbatched");

        let batches: Vec<&Value> = gnodes
            .iter()
            .filter(|n| {
                n.get("name").and_then(Value::as_str).is_some_and(|s| s.starts_with("Batch_"))
            })
            .collect();
        assert_eq!(batches.len(), 4);

        let no_occ_batches: Vec<&&Value> = batches
            .iter()
            .filter(|n| {
                n["extras"]["noOcclusion"].as_bool() == Some(true)
                    && n["extras"]["xr"]["noOcclusion"].as_bool() == Some(true)
            })
            .collect();
        let occ_batches: Vec<&&Value> = batches
            .iter()
            .filter(|n| {
                n["extras"]["noOcclusion"].is_null() && n["extras"]["xr"]["noOcclusion"].is_null()
            })
            .collect();
        assert_eq!(no_occ_batches.len(), 2, "default + Trees noOcclusion batches");
        assert_eq!(occ_batches.len(), 2, "default + Trees explicit-false batches");

        // Trees noOcclusion batch preserves both layer="Trees" and noOcclusion=true.
        assert!(no_occ_batches.iter().any(|n| n["extras"]["layer"] == "Trees"));
        assert!(occ_batches.iter().any(|n| n["extras"]["layer"] == "Trees"));

        // Verify quantization + validation pass cleanly with zero TL201 warnings on `noOcclusion`.
        let compressed =
            crate::glb_compress::compress_glb(&out, crate::glb_compress::GlbCompression::Quantize)
                .unwrap();
        let (_sg, diags) = crate::glb_validate::validate_glb_bytes(&compressed);
        assert!(
            !diags.iter().any(|d| d.code == "TL201"),
            "unexpected TL201 warning on noOcclusion batch: {diags:?}"
        );

        // P2-4: `mesh.extras.noOcclusion = true` on a parent node propagates to child nodes.
        let mut b2 = TestGlbBuilder::new();
        let mat2 = b2.add_material("OPAQUE");
        let m_plain = b2.add_tri_mesh(Some(mat2), true, false, false);
        let m_no_occ = b2.add_tri_mesh(Some(mat2), true, false, false);
        b2.meshes[m_no_occ]["extras"] = json!({ "noOcclusion": true });
        let child_mesh = b2.add_node(json!({ "mesh": m_plain, "translation": [0.2, 0.0, 0.0] }));
        let parent_mesh = b2.add_node(json!({
            "mesh": m_no_occ,
            "translation": [0.0, 0.0, 0.0],
            "children": [child_mesh]
        }));
        let raw2 = b2.build(vec![parent_mesh]);
        let (out2, stats2) = batch_static_glb(&raw2, BatchStaticMode::Merge).unwrap();
        assert_eq!(
            stats2.output_batches, 1,
            "parent + child inherit mesh.extras.noOcclusion=true: {stats2:?}"
        );
        assert_eq!(stats2.merged_primitives, 2);
        let (gj2, _) = parse_glb_chunks(&out2).unwrap();
        let b2_node = gj2["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| {
                n.get("name").and_then(Value::as_str).is_some_and(|s| s.starts_with("Batch_"))
            })
            .unwrap();
        assert_eq!(b2_node["extras"]["noOcclusion"].as_bool(), Some(true));
    }

    #[test]
    fn texcoord_3_meshes_batch_statically() {
        assert_eq!(supported_attr_comps("TEXCOORD_3", "VEC2"), Some(2));
        let mut b = TestGlbBuilder::new();
        let mat = b.add_material("OPAQUE");
        let uv3_acc = b.push_f32_acc(&[0.1, 0.2, 0.3, 0.4, 0.5, 0.6], "VEC2", false);
        let m0 = b.add_tri_mesh(Some(mat), true, false, false);
        let m1 = b.add_tri_mesh(Some(mat), true, false, false);
        b.meshes[m0]["primitives"][0]["attributes"]["TEXCOORD_3"] = json!(uv3_acc);
        b.meshes[m1]["primitives"][0]["attributes"]["TEXCOORD_3"] = json!(uv3_acc);
        let n0 = b.add_node(json!({ "mesh": m0, "translation": [0.0, 0.0, 0.0] }));
        let n1 = b.add_node(json!({ "mesh": m1, "translation": [2.0, 0.0, 0.0] }));
        let raw = b.build(vec![n0, n1]);
        let (out, stats) = batch_static_glb(&raw, BatchStaticMode::Merge).unwrap();
        assert_eq!(
            stats.output_batches, 1,
            "TEXCOORD_3 meshes should merge into 1 batch: {stats:?}"
        );
        assert_eq!(stats.merged_primitives, 2);
        let (gj, _) = parse_glb_chunks(&out).unwrap();
        let batch_prim = &gj["meshes"][0]["primitives"][0];
        assert!(batch_prim["attributes"].get("TEXCOORD_3").is_some());
    }
}
