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

//! Pure-Rust planar mirror off-axis projection, aspect-matched render-target sizing,
//! LRU VRAM budget management, and true depth-2 reflected-eye sibling pass math.
//!
//! Mirrors `three-live/src/planar-mirror-core.ts`, `PlanarMirrorController.swift`,
//! and `PlanarMirrorController.kt`.

use std::collections::{BTreeMap, BTreeSet};

/// Maximum registered planar mirrors tracked per scene.
pub const MAX_PLANAR_MIRRORS_PER_SCENE: usize = 8;

/// Default aggregate VRAM ceiling across all offscreen planar mirror targets (64 MiB).
pub const MAX_PLANAR_MIRROR_VRAM_BYTES: usize = 64 * 1024 * 1024;

/// Default inactive-frame age after which an idle mirror RT is proactively evicted.
pub const DEFAULT_MAX_INACTIVE_MIRROR_FRAMES: u64 = 180;

/// Minimum render-target edge length (in pixels) for aspect scaling & VRAM downgrading.
pub const MIN_PLANAR_MIRROR_RT_DIM: u32 = 64;

/// World-space front-face corners of a planar mirror quad (`cross(pb - pa, pc - pa)` faces outward).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MirrorQuad {
    pub pa: [f64; 3],
    pub pb: [f64; 3],
    pub pc: [f64; 3],
}

impl MirrorQuad {
    /// World-space `(width, height)` edge lengths of the quad.
    pub fn world_size(&self) -> (f64, f64) {
        (vec3_len(vec3_sub(self.pb, self.pa)), vec3_len(vec3_sub(self.pc, self.pa)))
    }
}

/// Off-axis Kooima virtual camera matrices and frustum distances for a mirror quad.
#[derive(Clone, Debug, PartialEq)]
pub struct KooimaMirrorCamera {
    pub eye: [f64; 3],
    pub view_matrix: [f64; 16],
    pub projection_matrix: [f64; 16],
    pub texture_matrix: [f64; 16],
    pub near: f64,
    pub far: f64,
    pub distance_to_plane: f64,
}

/// Reflected virtual camera pose (position, target, up) in right-handed world space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReflectedCameraPose {
    pub position: [f64; 3],
    pub target: [f64; 3],
    pub up: [f64; 3],
}

/// Allocated render-target reservation tracked by [`PlanarMirrorVramBudget`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MirrorTargetAllocation {
    pub width: u32,
    pub height: u32,
    pub samples: u32,
    pub vram_bytes: usize,
    pub requested_width: u32,
    pub requested_height: u32,
    pub degraded: bool,
    pub last_used_frame: u64,
}

#[inline]
fn round4_clamped(v: f64, lo: u32, hi: u32) -> u32 {
    if !v.is_finite() {
        return hi;
    }
    let r = ((v / 4.0).round() * 4.0) as i64;
    r.clamp(lo as i64, hi as i64) as u32
}

/// Computes aspect-matched `(width, height)` render-target dimensions whose longest edge
/// equals the clamped `resolution` (preserving square `[res, res]` when world dimensions
/// are unavailable or degenerate), aligned to 4-pixel boundaries and floored at `min_dim`.
pub fn compute_render_target_size(
    resolution: u32,
    world_width: f64,
    world_height: f64,
    max_renderbuffer_size: Option<u32>,
    min_dim: u32,
) -> (u32, u32) {
    let cap = max_renderbuffer_size.filter(|&m| m >= 64).map_or(2048, |m| m.min(2048));
    let base = resolution.clamp(64, cap);
    let floor_dim = min_dim.clamp(16, base);
    if world_width.is_finite()
        && world_height.is_finite()
        && world_width > 1e-5
        && world_height > 1e-5
    {
        let aspect = world_width / world_height;
        if aspect >= 1.0 {
            (base, round4_clamped(base as f64 / aspect, floor_dim, base))
        } else {
            (round4_clamped(base as f64 * aspect, floor_dim, base), base)
        }
    } else {
        (base, base)
    }
}

/// Proportionally halves `(width, height)` on 4-pixel boundaries without dropping below `min_dim`.
pub fn halve_render_target_size(width: u32, height: u32, min_dim: u32) -> (u32, u32) {
    let floor_w = min_dim.min(width);
    let floor_h = min_dim.min(height);
    let nw = round4_clamped(width as f64 * 0.5, floor_w, width);
    let nh = round4_clamped(height as f64 * 0.5, floor_h, height);
    (nw, nh)
}

fn compute_best_fit(
    req_w: u32,
    req_h: u32,
    desired_samples: u32,
    has_mipmaps: bool,
    has_half_float: bool,
    avail_bytes: usize,
) -> Option<(u32, u32, u32, usize)> {
    let mut w = req_w;
    let mut h = req_h;
    let mut s = desired_samples;
    let mut est = estimate_render_target_bytes(w, h, s, has_mipmaps, has_half_float);
    while est > avail_bytes {
        if s > 0 {
            s = 0;
        } else {
            let (nw, nh) = halve_render_target_size(w, h, MIN_PLANAR_MIRROR_RT_DIM);
            if nw == w && nh == h {
                break;
            }
            w = nw;
            h = nh;
        }
        est = estimate_render_target_bytes(w, h, s, has_mipmaps, has_half_float);
    }
    (est <= avail_bytes).then_some((w, h, s, est))
}

/// Estimates aggregate GPU VRAM bytes for a mirror render target (resolved color + optional
/// mipmap pyramid + MSAA/single-sample color & depth-stencil attachment).
pub fn estimate_render_target_bytes(
    width: u32,
    height: u32,
    samples: u32,
    has_mipmaps: bool,
    has_half_float: bool,
) -> usize {
    let bpp = if has_half_float { 8.0 } else { 4.0 };
    let mip_mult = if has_mipmaps { 1.34 } else { 1.0 };
    let sample_count = samples.max(1) as f64;
    let pixels = (width as f64) * (height as f64);
    (pixels * (bpp * mip_mult + sample_count * (bpp + 4.0))).ceil().max(0.0) as usize
}

/// LRU VRAM budget tracker matching Web/iOS/Android planar mirror RT allocation policy:
/// inactive mirrors are evicted least-recently-used **before** downgrading MSAA or resolution
/// on active mirrors, eliminating starvation when touring multi-room scenes.
#[derive(Clone, Debug)]
pub struct PlanarMirrorVramBudget {
    max_vram_bytes: usize,
    max_inactive_frames: u64,
    allocated_bytes: usize,
    eviction_count: usize,
    frame_seq: u64,
    entries: BTreeMap<String, MirrorTargetAllocation>,
}

impl Default for PlanarMirrorVramBudget {
    fn default() -> Self {
        Self::new(MAX_PLANAR_MIRROR_VRAM_BYTES, DEFAULT_MAX_INACTIVE_MIRROR_FRAMES)
    }
}

impl PlanarMirrorVramBudget {
    pub fn new(max_vram_bytes: usize, max_inactive_frames: u64) -> Self {
        Self {
            max_vram_bytes: max_vram_bytes.max(1),
            max_inactive_frames,
            allocated_bytes: 0,
            eviction_count: 0,
            frame_seq: 0,
            entries: BTreeMap::new(),
        }
    }

    pub fn max_vram_bytes(&self) -> usize {
        self.max_vram_bytes
    }

    pub fn allocated_bytes(&self) -> usize {
        self.allocated_bytes
    }

    pub fn eviction_count(&self) -> usize {
        self.eviction_count
    }

    pub fn allocation(&self, id: &str) -> Option<&MirrorTargetAllocation> {
        self.entries.get(id)
    }

    /// Advances the frame counter and proactively evicts mirrors inactive for at least
    /// `max_inactive_frames` (when non-zero). Returns evicted mirror IDs.
    pub fn begin_frame(&mut self, active_ids: &BTreeSet<String>) -> Vec<String> {
        self.frame_seq = self.frame_seq.saturating_add(1);
        if self.max_inactive_frames == 0 {
            return Vec::new();
        }
        let stale: Vec<String> = self
            .entries
            .iter()
            .filter(|(id, alloc)| {
                !active_ids.contains(*id)
                    && self.frame_seq.saturating_sub(alloc.last_used_frame)
                        >= self.max_inactive_frames
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in &stale {
            self.remove_entry(id);
        }
        stale
    }

    /// Immediately releases all allocations not present in `active_ids`.
    pub fn release_inactive(&mut self, active_ids: &BTreeSet<String>) -> Vec<String> {
        let victims: Vec<String> =
            self.entries.keys().filter(|id| !active_ids.contains(*id)).cloned().collect();
        for id in &victims {
            self.remove_entry(id);
        }
        victims
    }

    /// Ensures an aspect-matched target allocation for `id`, evicting LRU inactive entries
    /// (anything not in `protected_ids` and not `id`) before downgrading `samples` or halving size.
    /// Returns `(allocation, evicted_ids)`.
    #[allow(clippy::too_many_arguments)]
    pub fn ensure_allocation(
        &mut self,
        id: &str,
        req_width: u32,
        req_height: u32,
        desired_samples: u32,
        has_mipmaps: bool,
        has_half_float: bool,
        protected_ids: &BTreeSet<String>,
    ) -> (Option<MirrorTargetAllocation>, Vec<String>) {
        let mut evicted = Vec::new();
        let req_w = req_width.clamp(MIN_PLANAR_MIRROR_RT_DIM, 2048);
        let req_h = req_height.clamp(MIN_PLANAR_MIRROR_RT_DIM, 2048);
        let mut desired_s = desired_samples.min(8);
        if req_w.max(req_h) > 1024 && desired_s > 4 {
            desired_s = 4;
        }
        let evictable: usize = self
            .entries
            .iter()
            .filter(|(k, _)| k.as_str() != id && !protected_ids.contains(*k))
            .fold(0usize, |acc, (_, v)| acc.saturating_add(v.vram_bytes));

        if let Some(existing) = self.entries.get(id).copied() {
            let aspect_changed = existing.requested_width.abs_diff(req_w) > 4
                || existing.requested_height.abs_diff(req_h) > 4;
            let pinned =
                self.allocated_bytes.saturating_sub(existing.vram_bytes.saturating_add(evictable));
            let avail = self.max_vram_bytes.saturating_sub(pinned);
            let can_upgrade = existing.degraded
                && compute_best_fit(req_w, req_h, desired_s, has_mipmaps, has_half_float, avail)
                    .is_some_and(|(bw, bh, bs, _)| {
                        bw > existing.width || bh > existing.height || bs > existing.samples
                    });
            if !aspect_changed && !can_upgrade {
                if let Some(e) = self.entries.get_mut(id) {
                    e.last_used_frame = self.frame_seq;
                    return (Some(*e), evicted);
                }
            }
            self.release_without_eviction_count(id);
        }

        // Compute best fit after reclaiming LRU inactive entries (never downgrading before eviction).
        let pinned = self.allocated_bytes.saturating_sub(evictable);
        let avail = self.max_vram_bytes.saturating_sub(pinned);
        let Some((w, h, s, est)) =
            compute_best_fit(req_w, req_h, desired_s, has_mipmaps, has_half_float, avail)
        else {
            return (None, evicted);
        };
        self.evict_lru_until(est, id, protected_ids, &mut evicted);
        if self.allocated_bytes.saturating_add(est) > self.max_vram_bytes {
            return (None, evicted);
        }

        let alloc = MirrorTargetAllocation {
            width: w,
            height: h,
            samples: s,
            vram_bytes: est,
            requested_width: req_w,
            requested_height: req_h,
            degraded: w < req_w || h < req_h || s < desired_s,
            last_used_frame: self.frame_seq,
        };
        self.allocated_bytes = self.allocated_bytes.saturating_add(est);
        self.entries.insert(id.to_string(), alloc);
        (Some(alloc), evicted)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.allocated_bytes = 0;
    }

    fn evict_lru_until(
        &mut self,
        needed_bytes: usize,
        self_id: &str,
        protected_ids: &BTreeSet<String>,
        evicted_out: &mut Vec<String>,
    ) {
        while self.allocated_bytes.saturating_add(needed_bytes) > self.max_vram_bytes {
            let victim = self
                .entries
                .iter()
                .filter(|(k, _)| k.as_str() != self_id && !protected_ids.contains(*k))
                .min_by(|(ka, a), (kb, b)| {
                    a.last_used_frame
                        .cmp(&b.last_used_frame)
                        .then_with(|| b.vram_bytes.cmp(&a.vram_bytes))
                        .then_with(|| ka.cmp(kb))
                })
                .map(|(k, _)| k.clone());
            let Some(vid) = victim else { break };
            self.remove_entry(&vid);
            evicted_out.push(vid);
        }
    }

    fn remove_entry(&mut self, id: &str) {
        if let Some(old) = self.entries.remove(id) {
            self.allocated_bytes = self.allocated_bytes.saturating_sub(old.vram_bytes);
            self.eviction_count += 1;
        }
    }

    fn release_without_eviction_count(&mut self, id: &str) {
        if let Some(old) = self.entries.remove(id) {
            self.allocated_bytes = self.allocated_bytes.saturating_sub(old.vram_bytes);
        }
    }
}

/// Computes a Kooima generalized off-axis perspective camera for `quad` viewed from `eye`.
pub fn compute_kooima_mirror_camera(
    eye: [f64; 3],
    quad: &MirrorQuad,
    clip_bias: f64,
    far: f64,
    depth_zero_to_one: bool,
) -> Option<KooimaMirrorCamera> {
    let u_edge = vec3_sub(quad.pb, quad.pa);
    let v_edge = vec3_sub(quad.pc, quad.pa);
    let n_raw = vec3_cross(u_edge, v_edge);
    let n_len = vec3_len(n_raw);
    if !n_len.is_finite() || n_len < 1e-8 {
        return None;
    }
    let n = vec3_scale(n_raw, 1.0 / n_len);
    let d = vec3_dot(vec3_sub(eye, quad.pa), n);
    if !d.is_finite() || d <= 1e-4 {
        return None;
    }
    let pe = vec3_sub(eye, vec3_scale(n, 2.0 * d));

    let vu_raw = vec3_sub(v_edge, vec3_scale(n, vec3_dot(v_edge, n)));
    let vu_len = vec3_len(vu_raw);
    if !vu_len.is_finite() || vu_len < 1e-8 {
        return None;
    }
    let vu = vec3_scale(vu_raw, 1.0 / vu_len);
    let vn = vec3_scale(n, -1.0);
    let vr_raw = vec3_cross(vu, vn);
    let vr_len = vec3_len(vr_raw);
    if !vr_len.is_finite() || vr_len < 1e-8 {
        return None;
    }
    let vr = vec3_scale(vr_raw, 1.0 / vr_len);

    let pd = vec3_sub(vec3_add(quad.pb, quad.pc), quad.pa);
    let corners =
        [vec3_sub(quad.pa, pe), vec3_sub(quad.pb, pe), vec3_sub(quad.pc, pe), vec3_sub(pd, pe)];

    let safe_bias = if clip_bias.is_finite() { clip_bias.max(0.0) } else { 0.0 };
    let near = (d + safe_bias).max(0.01);
    let eff_far = if far.is_finite() && far > near + 0.05 { far } else { near + 50.0 };
    let scale = near / d;

    let (mut min_r, mut max_r) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_u, mut max_u) = (f64::INFINITY, f64::NEG_INFINITY);
    for c in corners {
        let cr = vec3_dot(c, vr);
        let cu = vec3_dot(c, vu);
        min_r = min_r.min(cr);
        max_r = max_r.max(cr);
        min_u = min_u.min(cu);
        max_u = max_u.max(cu);
    }
    let (l, r, b, t) = (min_r * scale, max_r * scale, min_u * scale, max_u * scale);
    if !(r - l).is_finite() || r - l <= 1e-6 || !(t - b).is_finite() || t - b <= 1e-6 {
        return None;
    }

    let view_matrix = [
        vr[0],
        vu[0],
        vn[0],
        0.0,
        vr[1],
        vu[1],
        vn[1],
        0.0,
        vr[2],
        vu[2],
        vn[2],
        0.0,
        -vec3_dot(vr, pe),
        -vec3_dot(vu, pe),
        -vec3_dot(vn, pe),
        1.0,
    ];

    let inv_rl = 1.0 / (r - l);
    let inv_tb = 1.0 / (t - b);
    let inv_fn = 1.0 / (eff_far - near);
    let m10 = if depth_zero_to_one { -eff_far * inv_fn } else { -(eff_far + near) * inv_fn };
    let m14 = if depth_zero_to_one {
        -(eff_far * near) * inv_fn
    } else {
        -(2.0 * eff_far * near) * inv_fn
    };

    let projection_matrix = [
        2.0 * near * inv_rl,
        0.0,
        0.0,
        0.0,
        0.0,
        2.0 * near * inv_tb,
        0.0,
        0.0,
        (r + l) * inv_rl,
        (t + b) * inv_tb,
        m10,
        -1.0,
        0.0,
        0.0,
        m14,
        0.0,
    ];

    const BIAS: [f64; 16] =
        [0.5, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.0, 0.0, 0.0, 0.5, 0.0, 0.5, 0.5, 0.5, 1.0];
    let vp = mul_mat4(&projection_matrix, &view_matrix);
    let texture_matrix = mul_mat4(&BIAS, &vp);

    Some(KooimaMirrorCamera {
        eye: pe,
        view_matrix,
        projection_matrix,
        texture_matrix,
        near,
        far: eff_far,
        distance_to_plane: d,
    })
}

/// Conservative homogeneous clip-space check testing whether `sibling_quad` is front-facing
/// to `parent_kooima.eye` (`reflect(eye, parent)`), extends onto the front side of `parent_quad`,
/// and intersects `parent_kooima`'s off-axis frustum.
pub fn is_quad_visible_in_mirror_frustum(
    parent_quad: &MirrorQuad,
    parent_kooima: &KooimaMirrorCamera,
    sibling_quad: &MirrorQuad,
    depth_zero_to_one: bool,
) -> bool {
    let pn_raw = vec3_cross(
        vec3_sub(parent_quad.pb, parent_quad.pa),
        vec3_sub(parent_quad.pc, parent_quad.pa),
    );
    let pn_len = vec3_len(pn_raw);
    if !pn_len.is_finite() || pn_len < 1e-8 {
        return false;
    }
    let pn = vec3_scale(pn_raw, 1.0 / pn_len);

    let sn_raw = vec3_cross(
        vec3_sub(sibling_quad.pb, sibling_quad.pa),
        vec3_sub(sibling_quad.pc, sibling_quad.pa),
    );
    let sn_len = vec3_len(sn_raw);
    if !sn_len.is_finite() || sn_len < 1e-8 {
        return false;
    }
    let sn = vec3_scale(sn_raw, 1.0 / sn_len);

    // Reflected virtual eye E1 = reflect(eye, M1) must be strictly on front side of sibling M2.
    let d_eye = vec3_dot(vec3_sub(parent_kooima.eye, sibling_quad.pa), sn);
    if !d_eye.is_finite() || d_eye <= 1e-4 {
        return false;
    }

    let sd = vec3_sub(vec3_add(sibling_quad.pb, sibling_quad.pc), sibling_quad.pa);
    let corners = [sibling_quad.pa, sibling_quad.pb, sibling_quad.pc, sd];
    if !corners.iter().any(|&c| vec3_dot(vec3_sub(c, parent_quad.pa), pn) > 1e-4) {
        return false;
    }

    let vp = mul_mat4(&parent_kooima.projection_matrix, &parent_kooima.view_matrix);
    let mut out_left = 0;
    let mut out_right = 0;
    let mut out_bottom = 0;
    let mut out_top = 0;
    let mut out_near = 0;
    let mut out_far = 0;
    for c in corners {
        let x = vp[0] * c[0] + vp[4] * c[1] + vp[8] * c[2] + vp[12];
        let y = vp[1] * c[0] + vp[5] * c[1] + vp[9] * c[2] + vp[13];
        let z = vp[2] * c[0] + vp[6] * c[1] + vp[10] * c[2] + vp[14];
        let w = vp[3] * c[0] + vp[7] * c[1] + vp[11] * c[2] + vp[15];
        if !x.is_finite() || !y.is_finite() || !z.is_finite() || !w.is_finite() {
            return false;
        }
        if x + w < 0.0 {
            out_left += 1;
        }
        if w - x < 0.0 {
            out_right += 1;
        }
        if y + w < 0.0 {
            out_bottom += 1;
        }
        if w - y < 0.0 {
            out_top += 1;
        }
        if (if depth_zero_to_one { z } else { z + w }) < 0.0 {
            out_near += 1;
        }
        if w - z < 0.0 {
            out_far += 1;
        }
    }
    out_left < 4 && out_right < 4 && out_bottom < 4 && out_top < 4 && out_near < 4 && out_far < 4
}

/// Computes the exact depth-2 Kooima camera for `sibling_quad` viewed from `parent_kooima.eye`
/// (`eye = reflect(reflect(real_eye, parent), sibling)`), returning `None` if `sibling_quad`
/// is not visible through `parent_quad`.
pub fn compute_depth2_sibling_kooima_camera(
    parent_kooima: &KooimaMirrorCamera,
    parent_quad: &MirrorQuad,
    sibling_quad: &MirrorQuad,
    sibling_clip_bias: f64,
    far: f64,
    depth_zero_to_one: bool,
) -> Option<KooimaMirrorCamera> {
    if !is_quad_visible_in_mirror_frustum(
        parent_quad,
        parent_kooima,
        sibling_quad,
        depth_zero_to_one,
    ) {
        return None;
    }
    compute_kooima_mirror_camera(
        parent_kooima.eye,
        sibling_quad,
        sibling_clip_bias,
        far,
        depth_zero_to_one,
    )
}

/// Reflects an already-reflected parent camera pose across a sibling mirror plane
/// (legacy non-quad depth-2 fallback).
pub fn compute_depth2_reflected_pose(
    parent_pose: &ReflectedCameraPose,
    sibling_center: [f64; 3],
    sibling_normal: [f64; 3],
) -> ReflectedCameraPose {
    let n_len = vec3_len(sibling_normal);
    let n = if n_len.is_finite() && n_len > 1e-8 {
        vec3_scale(sibling_normal, 1.0 / n_len)
    } else {
        [0.0, 0.0, 1.0]
    };
    let reflect_pt =
        |p: [f64; 3]| vec3_sub(p, vec3_scale(n, 2.0 * vec3_dot(vec3_sub(p, sibling_center), n)));
    let reflect_dir = |v: [f64; 3]| vec3_sub(v, vec3_scale(n, 2.0 * vec3_dot(v, n)));
    ReflectedCameraPose {
        position: reflect_pt(parent_pose.position),
        target: reflect_pt(parent_pose.target),
        up: reflect_dir(parent_pose.up),
    }
}

#[inline]
fn vec3_add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
#[inline]
fn vec3_sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
#[inline]
fn vec3_scale(a: [f64; 3], s: f64) -> [f64; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}
#[inline]
fn vec3_dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
#[inline]
fn vec3_cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
#[inline]
fn vec3_len(a: [f64; 3]) -> f64 {
    vec3_dot(a, a).sqrt()
}
fn mul_mat4(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0; 16];
    for col in 0..4 {
        let (b0, b1, b2, b3) = (b[col * 4], b[col * 4 + 1], b[col * 4 + 2], b[col * 4 + 3]);
        for row in 0..4 {
            out[col * 4 + row] = a[row] * b0 + a[4 + row] * b1 + a[8 + row] * b2 + a[12 + row] * b3;
        }
    }
    out
}
