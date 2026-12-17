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

// -----------------------------------------------------------------------------------------------
// Accelerated 5-ray planar-mirror occlusion (flat 8-bin SAH BLAS + TLAS, last-blocker & dirty cache)
// -----------------------------------------------------------------------------------------------

/// Normalized `(u, v)` quad offsets for the 5-ray planar-mirror occlusion probe (center + 4 inset
/// corners), matching `MIRROR_OCCLUSION_QUAD_OFFSETS` in `planar-mirror-core.ts`.
pub const MIRROR_OCCLUSION_QUAD_OFFSETS: [(f64, f64); 5] =
    [(0.0, 0.0), (-0.375, -0.375), (0.375, -0.375), (-0.375, 0.375), (0.375, 0.375)];
/// Minimum ray start distance in meters for occlusion probes.
pub const MIRROR_OCCLUSION_RAY_NEAR: f64 = 0.01;
/// Distance margin pulled back from the mirror plane in meters (`far = dist - margin`).
pub const MIRROR_OCCLUSION_RAY_MARGIN: f64 = 0.02;
/// Minimum camera-to-sample distance in meters below which the mirror is treated as unoccluded.
pub const MIRROR_OCCLUSION_MIN_DIST: f64 = 0.03;

const OCC_BVH_LEAF_TRIS: usize = 8;
const OCC_BVH_MIN_TRIS: usize = 16;
const OCC_BVH_MAX_DEPTH: usize = 28;
const OCC_BVH_BINS: usize = 8;
const OCC_TLAS_MIN_MESHES: usize = 16;
const OCC_TLAS_LEAF_ITEMS: usize = 4;
const OCC_AABB_EPS: f64 = 1e-5;

/// Why a planar mirror fell back from live off-axis rendering to PMREM / `fallbackColor`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PlanarMirrorFallbackReason {
    Hidden,
    XrStereo,
    BackFacing,
    OutOfRange,
    Degenerate,
    VramBudget,
    Occluded,
}

/// Face-culling mode matching Three.js `FrontSide` / `BackSide` / `DoubleSide`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PlanarMirrorOccluderCullMode {
    #[default]
    Front = 0,
    Back = 1,
    Double = 2,
}

/// Per-material-slot opacity and face-culling override for multi-material occluder meshes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlanarMirrorOccluderSlot {
    pub opaque: bool,
    pub cull_mode: PlanarMirrorOccluderCullMode,
}

/// Cumulative diagnostic counters for [`PlanarMirrorOcclusionIndex`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PlanarMirrorOcclusionStats {
    pub queries: u64,
    pub cache_hits: u64,
    pub blocker_hits: u64,
    pub rays_cast: u64,
    pub mesh_tests: u64,
    pub tri_tests: u64,
    pub bvh_builds: u64,
    pub tlas_builds: u64,
}

#[derive(Clone, Debug)]
struct FlatSahBvh {
    /// `[min_x, min_y, min_z, max_x, max_y, max_z]` per node (conservatively padded).
    bounds: Vec<[f32; 6]>,
    /// `(left_or_first, count)` (`count > 0` = leaf; `0` = internal, children `left, left + 1`).
    meta: Vec<(u32, u32)>,
    order: Vec<u32>,
}

#[inline]
fn pad_aabb_min(v: f64) -> f32 {
    let p = (v.abs() * 2e-7).max(OCC_AABB_EPS);
    (v - p) as f32
}

#[inline]
fn pad_aabb_max(v: f64) -> f32 {
    let p = (v.abs() * 2e-7).max(OCC_AABB_EPS);
    (v + p) as f32
}

fn build_flat_sah_bvh(item_boxes: &[[f64; 6]], leaf_max: usize, max_depth: usize) -> FlatSahBvh {
    let count = item_boxes.len();
    let mut order: Vec<u32> = (0..count as u32).collect();
    if count == 0 {
        return FlatSahBvh { bounds: Vec::new(), meta: Vec::new(), order };
    }
    let max_nodes = (count * 2).max(1);
    let mut bounds = Vec::with_capacity(count.min(64) * 2);
    let mut meta = Vec::with_capacity(count.min(64) * 2);
    bounds.push([0.0f32; 6]);
    meta.push((0u32, 0u32));

    let mut stack: Vec<(usize, usize, usize, usize)> = Vec::with_capacity(max_depth * 2 + 4);
    stack.push((0, 0, count, 0));

    while let Some((ni, start, len, depth)) = stack.pop() {
        let end = start + len;
        let mut mn = [f64::INFINITY; 3];
        let mut mx = [f64::NEG_INFINITY; 3];
        let mut cmn = [f64::INFINITY; 3];
        let mut cmx = [f64::NEG_INFINITY; 3];
        for &id in &order[start..end] {
            let b = &item_boxes[id as usize];
            for a in 0..3 {
                if b[a] < mn[a] {
                    mn[a] = b[a];
                }
                if b[a + 3] > mx[a] {
                    mx[a] = b[a + 3];
                }
                let c = 0.5 * (b[a] + b[a + 3]);
                if c < cmn[a] {
                    cmn[a] = c;
                }
                if c > cmx[a] {
                    cmx[a] = c;
                }
            }
        }
        bounds[ni] = [
            pad_aabb_min(mn[0]),
            pad_aabb_min(mn[1]),
            pad_aabb_min(mn[2]),
            pad_aabb_max(mx[0]),
            pad_aabb_max(mx[1]),
            pad_aabb_max(mx[2]),
        ];

        if len <= leaf_max || depth >= max_depth || bounds.len() + 2 > max_nodes {
            meta[ni] = (start as u32, len as u32);
            continue;
        }

        let mut best_axis: Option<usize> = None;
        let mut best_split = 0usize;
        let mut best_cost = f64::INFINITY;
        let mut best_cmin = 0.0;
        let mut best_scale = 0.0;

        for axis in 0..3 {
            let ext = cmx[axis] - cmn[axis];
            if !(ext > 1e-7) {
                continue;
            }
            let scale = (OCC_BVH_BINS as f64) / ext;
            let mut bin_cnt = [0usize; OCC_BVH_BINS];
            let mut bin_mn = [[f64::INFINITY; 3]; OCC_BVH_BINS];
            let mut bin_mx = [[f64::NEG_INFINITY; 3]; OCC_BVH_BINS];
            for &id in &order[start..end] {
                let b = &item_boxes[id as usize];
                let c = 0.5 * (b[axis] + b[axis + 3]);
                let bi = (((c - cmn[axis]) * scale) as isize).clamp(0, (OCC_BVH_BINS - 1) as isize)
                    as usize;
                bin_cnt[bi] += 1;
                for a in 0..3 {
                    if b[a] < bin_mn[bi][a] {
                        bin_mn[bi][a] = b[a];
                    }
                    if b[a + 3] > bin_mx[bi][a] {
                        bin_mx[bi][a] = b[a + 3];
                    }
                }
            }
            let mut l_cnt_arr = [0usize; OCC_BVH_BINS - 1];
            let mut l_cost_arr = [0.0f64; OCC_BVH_BINS - 1];
            let mut l_cnt = 0usize;
            let mut l_mn = [f64::INFINITY; 3];
            let mut l_mx = [f64::NEG_INFINITY; 3];
            for s in 0..(OCC_BVH_BINS - 1) {
                if bin_cnt[s] > 0 {
                    l_cnt += bin_cnt[s];
                    for a in 0..3 {
                        l_mn[a] = l_mn[a].min(bin_mn[s][a]);
                        l_mx[a] = l_mx[a].max(bin_mx[s][a]);
                    }
                }
                l_cnt_arr[s] = l_cnt;
                if l_cnt > 0 {
                    let (dx, dy, dz) = (l_mx[0] - l_mn[0], l_mx[1] - l_mn[1], l_mx[2] - l_mn[2]);
                    l_cost_arr[s] = (dx * dy + dy * dz + dz * dx) * (l_cnt as f64);
                }
            }
            let mut r_cnt = 0usize;
            let mut r_mn = [f64::INFINITY; 3];
            let mut r_mx = [f64::NEG_INFINITY; 3];
            for s in (1..OCC_BVH_BINS).rev() {
                if bin_cnt[s] > 0 {
                    r_cnt += bin_cnt[s];
                    for a in 0..3 {
                        r_mn[a] = r_mn[a].min(bin_mn[s][a]);
                        r_mx[a] = r_mx[a].max(bin_mx[s][a]);
                    }
                }
                let lc = l_cnt_arr[s - 1];
                if lc > 0 && r_cnt > 0 {
                    let (dx, dy, dz) = (r_mx[0] - r_mn[0], r_mx[1] - r_mn[1], r_mx[2] - r_mn[2]);
                    let cost = l_cost_arr[s - 1] + (dx * dy + dy * dz + dz * dx) * (r_cnt as f64);
                    if cost < best_cost {
                        best_cost = cost;
                        best_axis = Some(axis);
                        best_split = s - 1;
                        best_cmin = cmn[axis];
                        best_scale = scale;
                    }
                }
            }
        }

        let mid = if let Some(axis) = best_axis {
            let mut i = start;
            let mut j = end;
            while i < j {
                let id = order[i];
                let b = &item_boxes[id as usize];
                let c = 0.5 * (b[axis] + b[axis + 3]);
                let bi = (((c - best_cmin) * best_scale) as isize)
                    .clamp(0, (OCC_BVH_BINS - 1) as isize) as usize;
                if bi <= best_split {
                    i += 1;
                } else {
                    j -= 1;
                    order.swap(i, j);
                }
            }
            i
        } else {
            start
        };

        if mid <= start || mid >= end {
            meta[ni] = (start as u32, len as u32);
            continue;
        }
        let left = bounds.len();
        bounds.push([0.0f32; 6]);
        bounds.push([0.0f32; 6]);
        meta.push((0, 0));
        meta.push((0, 0));
        meta[ni] = (left as u32, 0);
        stack.push((left + 1, mid, end - mid, depth + 1));
        stack.push((left, start, mid - start, depth + 1));
    }

    FlatSahBvh { bounds, meta, order }
}

#[inline]
fn safe_inv_dir(d: [f64; 3]) -> [f64; 3] {
    [
        if d[0].abs() >= 1e-30 { 1.0 / d[0] } else { 0.0 },
        if d[1].abs() >= 1e-30 { 1.0 / d[1] } else { 0.0 },
        if d[2].abs() >= 1e-30 { 1.0 / d[2] } else { 0.0 },
    ]
}

#[inline]
fn ray_aabb_hit_t(b: [f64; 6], ro: [f64; 3], inv: [f64; 3], t_min: f64, t_max: f64) -> f64 {
    let mut lo = t_min;
    let mut hi = t_max;
    for a in 0..3 {
        if inv[a] != 0.0 {
            let t1 = (b[a] - ro[a]) * inv[a];
            let t2 = (b[a + 3] - ro[a]) * inv[a];
            let (sl, sh) = if t1 < t2 { (t1, t2) } else { (t2, t1) };
            if sl > lo {
                lo = sl;
            }
            if sh < hi {
                hi = sh;
            }
            if lo > hi {
                return f64::INFINITY;
            }
        } else if ro[a] < b[a] || ro[a] > b[a + 3] {
            return f64::INFINITY;
        }
    }
    if lo <= hi {
        lo
    } else {
        f64::INFINITY
    }
}

fn invert_affine_mat4(m: &[f64; 16]) -> Option<[f64; 12]> {
    if m[3] != 0.0 || m[7] != 0.0 || m[11] != 0.0 || m[15] != 1.0 {
        return None;
    }
    let (a00, a10, a20) = (m[0], m[1], m[2]);
    let (a01, a11, a21) = (m[4], m[5], m[6]);
    let (a02, a12, a22) = (m[8], m[9], m[10]);
    let (tx, ty, tz) = (m[12], m[13], m[14]);
    let c00 = a11 * a22 - a12 * a21;
    let c01 = a12 * a20 - a10 * a22;
    let c02 = a10 * a21 - a11 * a20;
    let det = a00 * c00 + a01 * c01 + a02 * c02;
    if !det.is_finite() || det.abs() <= 1e-24 {
        return None;
    }
    let id = 1.0 / det;
    if !id.is_finite() {
        return None;
    }
    let (r00, r01, r02) = (c00 * id, (a02 * a21 - a01 * a22) * id, (a01 * a12 - a02 * a11) * id);
    let (r10, r11, r12) = (c01 * id, (a00 * a22 - a02 * a20) * id, (a02 * a10 - a00 * a12) * id);
    let (r20, r21, r22) = (c02 * id, (a01 * a20 - a00 * a21) * id, (a00 * a11 - a01 * a10) * id);
    Some([
        r00,
        r01,
        r02,
        -(r00 * tx + r01 * ty + r02 * tz),
        r10,
        r11,
        r12,
        -(r10 * tx + r11 * ty + r12 * tz),
        r20,
        r21,
        r22,
        -(r20 * tx + r21 * ty + r22 * tz),
    ])
}

fn transform_aabb_arvo(lbox: [f64; 6], m: &[f64; 16]) -> Option<[f64; 6]> {
    let cx = 0.5 * (lbox[0] + lbox[3]);
    let cy = 0.5 * (lbox[1] + lbox[4]);
    let cz = 0.5 * (lbox[2] + lbox[5]);
    let hx = 0.5 * (lbox[3] - lbox[0]);
    let hy = 0.5 * (lbox[4] - lbox[1]);
    let hz = 0.5 * (lbox[5] - lbox[2]);
    let wx = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
    let wy = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
    let wz = m[2] * cx + m[6] * cy + m[10] * cz + m[14];
    let ex = m[0].abs() * hx + m[4].abs() * hy + m[8].abs() * hz + OCC_AABB_EPS;
    let ey = m[1].abs() * hx + m[5].abs() * hy + m[9].abs() * hz + OCC_AABB_EPS;
    let ez = m[2].abs() * hx + m[6].abs() * hy + m[10].abs() * hz + OCC_AABB_EPS;
    let wb = [wx - ex, wy - ey, wz - ez, wx + ex, wy + ey, wz + ez];
    wb.iter().all(|v| v.is_finite()).then_some(wb)
}

/// Closest-hit result from [`PlanarMirrorOcclusionBvh::raycast_closest_filtered`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BvhRayHit {
    /// Parametric distance along the local ray (equals world distance for affine transforms with unit world ray).
    pub distance: f64,
    /// Unit geometric triangle normal in local space (not flipped to face the ray).
    pub local_normal: [f64; 3],
    /// Original 0-based triangle index from `from_triangles`.
    pub tri_index: u32,
}

/// Local-space flat-array 8-bin SAH triangle BVH (BLAS) shared by planar-mirror
/// occlusion probes (`any_hit`) and walkthrough triangle collision (`raycast_closest`).
#[derive(Clone, Debug)]
pub struct PlanarMirrorOcclusionBvh {
    /// Leaf-ordered `[v0x, v0y, v0z, e1x, e1y, e1z, e2x, e2y, e2z]`.
    tris: Vec<[f32; 9]>,
    orig_indices: Vec<u32>,
    mat_slots: Option<Vec<u16>>,
    bounds: Vec<[f32; 6]>,
    meta: Vec<(u32, u32)>,
    local_bounds: Option<[f64; 6]>,
}

impl PlanarMirrorOcclusionBvh {
    /// Builds a local-space triangle BVH from flat `[x, y, z, ...]` vertices, optional triangle
    /// indices, and optional per-triangle material slot indices.
    pub fn from_triangles(
        positions: &[f32],
        indices: Option<&[u32]>,
        material_slots: Option<&[u16]>,
    ) -> Self {
        let v_count = positions.len() / 3;
        let tri_cap = indices.map_or(v_count / 3, |ix| ix.len() / 3);
        let mut raw_tris = Vec::with_capacity(tri_cap);
        let mut raw_orig = Vec::with_capacity(tri_cap);
        let mut raw_slots = material_slots.map(|_| Vec::with_capacity(tri_cap));
        let mut boxes = Vec::with_capacity(if tri_cap >= OCC_BVH_MIN_TRIS { tri_cap } else { 0 });
        let mut lmn = [f64::INFINITY; 3];
        let mut lmx = [f64::NEG_INFINITY; 3];

        for t in 0..tri_cap {
            let (ia, ib, ic) = if let Some(ix) = indices {
                (ix[t * 3] as usize, ix[t * 3 + 1] as usize, ix[t * 3 + 2] as usize)
            } else {
                (t * 3, t * 3 + 1, t * 3 + 2)
            };
            if ia >= v_count || ib >= v_count || ic >= v_count {
                continue;
            }
            let (ax, ay, az) = (positions[ia * 3], positions[ia * 3 + 1], positions[ia * 3 + 2]);
            let (bx, by, bz) = (positions[ib * 3], positions[ib * 3 + 1], positions[ib * 3 + 2]);
            let (cx, cy, cz) = (positions[ic * 3], positions[ic * 3 + 1], positions[ic * 3 + 2]);
            if !(ax + ay + az + bx + by + bz + cx + cy + cz).is_finite() {
                continue;
            }
            raw_tris.push([ax, ay, az, bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az]);
            raw_orig.push(t as u32);
            if let (Some(dst), Some(src)) = (raw_slots.as_mut(), material_slots) {
                dst.push(src.get(t).copied().unwrap_or(0));
            }
            let x0 = ax.min(bx).min(cx) as f64;
            let y0 = ay.min(by).min(cy) as f64;
            let z0 = az.min(bz).min(cz) as f64;
            let x1 = ax.max(bx).max(cx) as f64;
            let y1 = ay.max(by).max(cy) as f64;
            let z1 = az.max(bz).max(cz) as f64;
            lmn[0] = lmn[0].min(x0);
            lmn[1] = lmn[1].min(y0);
            lmn[2] = lmn[2].min(z0);
            lmx[0] = lmx[0].max(x1);
            lmx[1] = lmx[1].max(y1);
            lmx[2] = lmx[2].max(z1);
            if tri_cap >= OCC_BVH_MIN_TRIS {
                boxes.push([x0, y0, z0, x1, y1, z1]);
            }
        }

        if raw_tris.is_empty() {
            return Self {
                tris: Vec::new(),
                orig_indices: Vec::new(),
                mat_slots: None,
                bounds: Vec::new(),
                meta: Vec::new(),
                local_bounds: None,
            };
        }
        let local_bounds = Some([lmn[0], lmn[1], lmn[2], lmx[0], lmx[1], lmx[2]]);
        if raw_tris.len() >= OCC_BVH_MIN_TRIS && boxes.len() == raw_tris.len() {
            let built = build_flat_sah_bvh(&boxes, OCC_BVH_LEAF_TRIS, OCC_BVH_MAX_DEPTH);
            let tris = built.order.iter().map(|&i| raw_tris[i as usize]).collect();
            let orig_indices = built.order.iter().map(|&i| raw_orig[i as usize]).collect();
            let mat_slots = raw_slots.map(|s| built.order.iter().map(|&i| s[i as usize]).collect());
            Self {
                tris,
                orig_indices,
                mat_slots,
                bounds: built.bounds,
                meta: built.meta,
                local_bounds,
            }
        } else {
            Self {
                tris: raw_tris,
                orig_indices: raw_orig,
                mat_slots: raw_slots,
                bounds: Vec::new(),
                meta: Vec::new(),
                local_bounds,
            }
        }
    }

    pub fn tri_count(&self) -> usize {
        self.tris.len()
    }

    pub fn node_count(&self) -> usize {
        self.bounds.len()
    }

    pub fn local_bounds(&self) -> Option<[f64; 6]> {
        self.local_bounds
    }

    #[allow(clippy::too_many_arguments)]
    fn any_hit_range(
        &self,
        start: usize,
        end: usize,
        ro: [f64; 3],
        rd: [f64; 3],
        t_min: f64,
        t_max: f64,
        default_cull: PlanarMirrorOccluderCullMode,
        slots: Option<&[PlanarMirrorOccluderSlot]>,
        tri_tests: &mut u64,
    ) -> bool {
        for ti in start..end {
            let cull = if let (Some(sl), Some(ms)) = (slots, self.mat_slots.as_ref()) {
                let Some(entry) = sl.get(ms[ti] as usize) else {
                    continue;
                };
                if !entry.opaque {
                    continue;
                }
                entry.cull_mode
            } else {
                default_cull
            };
            *tri_tests += 1;
            let tr = &self.tris[ti];
            let (e1x, e1y, e1z) = (tr[3] as f64, tr[4] as f64, tr[5] as f64);
            let (e2x, e2y, e2z) = (tr[6] as f64, tr[7] as f64, tr[8] as f64);
            let px = rd[1] * e2z - rd[2] * e2y;
            let py = rd[2] * e2x - rd[0] * e2z;
            let pz = rd[0] * e2y - rd[1] * e2x;
            let det = e1x * px + e1y * py + e1z * pz;
            let (sign, abs_det) = match cull {
                PlanarMirrorOccluderCullMode::Front => {
                    if !(det > 0.0) {
                        continue;
                    }
                    (1.0, det)
                }
                PlanarMirrorOccluderCullMode::Back => {
                    if !(det < 0.0) {
                        continue;
                    }
                    (-1.0, -det)
                }
                PlanarMirrorOccluderCullMode::Double => {
                    if det > 0.0 {
                        (1.0, det)
                    } else if det < 0.0 {
                        (-1.0, -det)
                    } else {
                        continue;
                    }
                }
            };
            let b_eps = 1e-7 * abs_det;
            let (dx, dy, dz) = (ro[0] - tr[0] as f64, ro[1] - tr[1] as f64, ro[2] - tr[2] as f64);
            let u = sign * (dx * px + dy * py + dz * pz);
            if !(u >= -b_eps && u <= abs_det + b_eps) {
                continue;
            }
            let qx = dy * e1z - dz * e1y;
            let qy = dz * e1x - dx * e1z;
            let qz = dx * e1y - dy * e1x;
            let v = sign * (rd[0] * qx + rd[1] * qy + rd[2] * qz);
            if !(v >= -b_eps && u + v <= abs_det + b_eps) {
                continue;
            }
            let t = sign * (e2x * qx + e2y * qy + e2z * qz);
            if t >= t_min * abs_det && t <= t_max * abs_det {
                return true;
            }
        }
        false
    }

    #[allow(clippy::too_many_arguments)]
    fn any_hit_local(
        &self,
        ro: [f64; 3],
        rd: [f64; 3],
        t_min: f64,
        t_max: f64,
        default_cull: PlanarMirrorOccluderCullMode,
        slots: Option<&[PlanarMirrorOccluderSlot]>,
        stack: &mut Vec<usize>,
        tri_tests: &mut u64,
    ) -> bool {
        if self.tris.is_empty() {
            return false;
        }
        if self.bounds.is_empty() {
            return self.any_hit_range(
                0,
                self.tris.len(),
                ro,
                rd,
                t_min,
                t_max,
                default_cull,
                slots,
                tri_tests,
            );
        }
        let inv = safe_inv_dir(rd);
        let root = self.bounds[0].map(f64::from);
        if !ray_aabb_hit_t(root, ro, inv, t_min, t_max).is_finite() {
            return false;
        }
        stack.clear();
        stack.push(0);
        while let Some(ni) = stack.pop() {
            let (first, cnt) = self.meta[ni];
            let first = first as usize;
            if cnt > 0 {
                if self.any_hit_range(
                    first,
                    first + cnt as usize,
                    ro,
                    rd,
                    t_min,
                    t_max,
                    default_cull,
                    slots,
                    tri_tests,
                ) {
                    return true;
                }
                continue;
            }
            let right = first + 1;
            let tl = ray_aabb_hit_t(self.bounds[first].map(f64::from), ro, inv, t_min, t_max);
            let tr = ray_aabb_hit_t(self.bounds[right].map(f64::from), ro, inv, t_min, t_max);
            if tl < tr {
                if tr.is_finite() {
                    stack.push(right);
                }
                stack.push(first);
            } else if tr.is_finite() {
                if tl.is_finite() {
                    stack.push(first);
                }
                stack.push(right);
            }
        }
        false
    }

    /// Finds the closest hit in `(t_min, t_max)` using near-child-first SAH traversal.
    pub fn raycast_closest(
        &self,
        ro: [f64; 3],
        rd: [f64; 3],
        t_min: f64,
        t_max: f64,
        cull: PlanarMirrorOccluderCullMode,
    ) -> Option<BvhRayHit> {
        self.raycast_closest_filtered(ro, rd, t_min, t_max, cull, |_| true, None)
    }

    /// Finds the closest hit in `(t_min, t_max)` accepted by `accept`.
    /// `best_t` shrinks only when `accept` returns `true` so filtered queries
    /// (e.g. walkthrough `'walkable'` floors behind closer vertical walls) never
    /// prune valid farther hits.
    #[allow(clippy::too_many_arguments)]
    pub fn raycast_closest_filtered<F>(
        &self,
        ro: [f64; 3],
        rd: [f64; 3],
        t_min: f64,
        t_max: f64,
        cull: PlanarMirrorOccluderCullMode,
        mut accept: F,
        mut tri_tests: Option<&mut u64>,
    ) -> Option<BvhRayHit>
    where
        F: FnMut(BvhRayHit) -> bool,
    {
        if self.tris.is_empty()
            || !(t_max > t_min)
            || !(ro[0] + ro[1] + ro[2] + rd[0] + rd[1] + rd[2]).is_finite()
        {
            return None;
        }
        let mut best_t = t_max;
        let mut best: Option<BvhRayHit> = None;
        let mut test_range =
            |start: usize, end: usize, best_t: &mut f64, best: &mut Option<BvhRayHit>| {
                for ti in start..end {
                    if let Some(cnt) = tri_tests.as_deref_mut() {
                        *cnt += 1;
                    }
                    let tr = &self.tris[ti];
                    let (e1x, e1y, e1z) = (tr[3] as f64, tr[4] as f64, tr[5] as f64);
                    let (e2x, e2y, e2z) = (tr[6] as f64, tr[7] as f64, tr[8] as f64);
                    let px = rd[1] * e2z - rd[2] * e2y;
                    let py = rd[2] * e2x - rd[0] * e2z;
                    let pz = rd[0] * e2y - rd[1] * e2x;
                    let det = e1x * px + e1y * py + e1z * pz;
                    let (sign, abs_det) = match cull {
                        PlanarMirrorOccluderCullMode::Front => {
                            if !(det > 0.0) {
                                continue;
                            }
                            (1.0, det)
                        }
                        PlanarMirrorOccluderCullMode::Back => {
                            if !(det < 0.0) {
                                continue;
                            }
                            (-1.0, -det)
                        }
                        PlanarMirrorOccluderCullMode::Double => {
                            if det > 0.0 {
                                (1.0, det)
                            } else if det < 0.0 {
                                (-1.0, -det)
                            } else {
                                continue;
                            }
                        }
                    };
                    let b_eps = 1e-7 * abs_det;
                    let (sx, sy, sz) =
                        (ro[0] - tr[0] as f64, ro[1] - tr[1] as f64, ro[2] - tr[2] as f64);
                    let u = sign * (sx * px + sy * py + sz * pz);
                    if !(u >= -b_eps && u <= abs_det + b_eps) {
                        continue;
                    }
                    let qx = sy * e1z - sz * e1y;
                    let qy = sz * e1x - sx * e1z;
                    let qz = sx * e1y - sy * e1x;
                    let v = sign * (rd[0] * qx + rd[1] * qy + rd[2] * qz);
                    if !(v >= -b_eps && u + v <= abs_det + b_eps) {
                        continue;
                    }
                    let dist = (sign * (e2x * qx + e2y * qy + e2z * qz)) / abs_det;
                    if !(dist > t_min && dist < *best_t) {
                        continue;
                    }
                    let lnx = e1y * e2z - e1z * e2y;
                    let lny = e1z * e2x - e1x * e2z;
                    let lnz = e1x * e2y - e1y * e2x;
                    let nl = (lnx * lnx + lny * lny + lnz * lnz).sqrt();
                    if !(nl > 0.0 && nl.is_finite()) {
                        continue;
                    }
                    let hit = BvhRayHit {
                        distance: dist,
                        local_normal: [lnx / nl, lny / nl, lnz / nl],
                        tri_index: self.orig_indices[ti],
                    };
                    if accept(hit) {
                        *best_t = dist;
                        *best = Some(hit);
                    }
                }
            };

        if self.bounds.is_empty() {
            test_range(0, self.tris.len(), &mut best_t, &mut best);
            return best;
        }
        let inv = safe_inv_dir(rd);
        let root_t = ray_aabb_hit_t(self.bounds[0].map(f64::from), ro, inv, t_min, best_t);
        if !(root_t.is_finite() && root_t <= best_t) {
            return None;
        }
        let mut stack: [(usize, f64); 64] = [(0, 0.0); 64];
        let mut sp = 1usize;
        stack[0] = (0, root_t);
        while sp > 0 {
            sp -= 1;
            let (ni, nt) = stack[sp];
            if !(nt.is_finite() && nt <= best_t) {
                continue;
            }
            let (first, cnt) = self.meta[ni];
            let first = first as usize;
            if cnt > 0 {
                test_range(first, first + cnt as usize, &mut best_t, &mut best);
                continue;
            }
            let right = first + 1;
            let tl = ray_aabb_hit_t(self.bounds[first].map(f64::from), ro, inv, t_min, best_t);
            let tr = ray_aabb_hit_t(self.bounds[right].map(f64::from), ro, inv, t_min, best_t);
            let hit_l = tl.is_finite() && tl <= best_t;
            let hit_r = tr.is_finite() && tr <= best_t;
            if hit_l && hit_r {
                if tl < tr {
                    if sp < 64 {
                        stack[sp] = (right, tr);
                        sp += 1;
                    }
                    if sp < 64 {
                        stack[sp] = (first, tl);
                        sp += 1;
                    }
                } else {
                    if sp < 64 {
                        stack[sp] = (first, tl);
                        sp += 1;
                    }
                    if sp < 64 {
                        stack[sp] = (right, tr);
                        sp += 1;
                    }
                }
            } else if hit_l && sp < 64 {
                stack[sp] = (first, tl);
                sp += 1;
            } else if hit_r && sp < 64 {
                stack[sp] = (right, tr);
                sp += 1;
            }
        }
        best
    }
}

/// World-placed opaque occluder mesh tracked by [`PlanarMirrorOcclusionIndex`].
#[derive(Clone, Debug)]
pub struct PlanarMirrorOccluderMesh {
    pub id: String,
    pub bvh: PlanarMirrorOcclusionBvh,
    pub visible: bool,
    pub no_occlusion: bool,
    pub opaque: bool,
    pub cull_mode: PlanarMirrorOccluderCullMode,
    pub material_slots: Option<Vec<PlanarMirrorOccluderSlot>>,
    inv_world: Option<[f64; 12]>,
    world_bounds: Option<[f64; 6]>,
}

impl PlanarMirrorOccluderMesh {
    pub fn new(
        id: impl Into<String>,
        bvh: PlanarMirrorOcclusionBvh,
        world_matrix: [f64; 16],
    ) -> Self {
        let mut m = Self {
            id: id.into(),
            bvh,
            visible: true,
            no_occlusion: false,
            opaque: true,
            cull_mode: PlanarMirrorOccluderCullMode::Front,
            material_slots: None,
            inv_world: None,
            world_bounds: None,
        };
        m.set_world_matrix(world_matrix);
        m
    }

    pub fn set_world_matrix(&mut self, world_matrix: [f64; 16]) {
        self.inv_world = invert_affine_mat4(&world_matrix);
        self.world_bounds =
            self.bvh.local_bounds().and_then(|lb| transform_aabb_arvo(lb, &world_matrix));
    }

    pub fn world_bounds(&self) -> Option<[f64; 6]> {
        self.world_bounds
    }

    #[inline]
    fn is_active(&self) -> bool {
        if !self.visible
            || self.no_occlusion
            || self.inv_world.is_none()
            || self.world_bounds.is_none()
        {
            return false;
        }
        match self.material_slots.as_ref() {
            Some(slots) => slots.iter().any(|s| s.opaque),
            None => self.opaque,
        }
    }
}

#[derive(Clone, Debug, Default)]
struct MirrorOccCacheEntry {
    valid: bool,
    result: bool,
    eye: [f64; 3],
    center: [f64; 3],
    quad: Option<MirrorQuad>,
    revision: u64,
    external_revision: u64,
    last_open_ray: usize,
    last_blocker: Option<usize>,
    ray_blockers: [Option<usize>; 5],
}

#[derive(Clone, Debug)]
struct OccluderTlas {
    bounds: Vec<[f32; 6]>,
    meta: Vec<(u32, u32)>,
    mesh_indices: Vec<usize>,
}

/// Accelerated 5-ray planar-mirror occlusion tester combining:
/// 1. Per-mirror eye/quad/revision dirty cache,
/// 2. Per-ray and mirror-wide cached last-blocking occluder fast path + last-open-ray ordering,
/// 3. Lazy flat-array 8-bin SAH TLAS over world AABBs + per-mesh local-space BLAS with any-hit exit.
#[derive(Clone, Debug, Default)]
pub struct PlanarMirrorOcclusionIndex {
    occluders: Vec<PlanarMirrorOccluderMesh>,
    id_to_index: BTreeMap<String, usize>,
    tlas: Option<OccluderTlas>,
    tlas_dirty: bool,
    revision: u64,
    caches: BTreeMap<String, MirrorOccCacheEntry>,
    blas_stack: Vec<usize>,
    tlas_stack: Vec<usize>,
    stats: PlanarMirrorOcclusionStats,
}

impl PlanarMirrorOcclusionIndex {
    pub fn new() -> Self {
        Self { revision: 1, tlas_dirty: true, ..Self::default() }
    }

    pub fn stats(&self) -> PlanarMirrorOcclusionStats {
        self.stats
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn set_occluders(&mut self, occluders: Vec<PlanarMirrorOccluderMesh>) {
        self.id_to_index.clear();
        for (i, o) in occluders.iter().enumerate() {
            self.id_to_index.insert(o.id.clone(), i);
        }
        self.stats.bvh_builds += occluders.len() as u64;
        self.occluders = occluders;
        self.tlas = None;
        self.tlas_dirty = true;
        self.revision = self.revision.wrapping_add(1);
        for c in self.caches.values_mut() {
            c.valid = false;
            c.last_blocker = None;
            c.ray_blockers = [None; 5];
        }
    }

    pub fn set_occluder_visible(&mut self, id: &str, visible: bool) -> bool {
        let Some(&i) = self.id_to_index.get(id) else {
            return false;
        };
        if self.occluders[i].visible != visible {
            self.occluders[i].visible = visible;
            self.tlas_dirty = true;
            self.revision = self.revision.wrapping_add(1);
        }
        true
    }

    pub fn set_occluder_opaque(&mut self, id: &str, opaque: bool) -> bool {
        let Some(&i) = self.id_to_index.get(id) else {
            return false;
        };
        if self.occluders[i].opaque != opaque {
            self.occluders[i].opaque = opaque;
            self.tlas_dirty = true;
            self.revision = self.revision.wrapping_add(1);
        }
        true
    }

    pub fn set_occluder_no_occlusion(&mut self, id: &str, no_occlusion: bool) -> bool {
        let Some(&i) = self.id_to_index.get(id) else {
            return false;
        };
        if self.occluders[i].no_occlusion != no_occlusion {
            self.occluders[i].no_occlusion = no_occlusion;
            self.tlas_dirty = true;
            self.revision = self.revision.wrapping_add(1);
        }
        true
    }

    pub fn set_occluder_transform(&mut self, id: &str, world_matrix: [f64; 16]) -> bool {
        let Some(&i) = self.id_to_index.get(id) else {
            return false;
        };
        self.occluders[i].set_world_matrix(world_matrix);
        self.tlas_dirty = true;
        self.revision = self.revision.wrapping_add(1);
        true
    }

    pub fn set_occluder_material_slot(
        &mut self,
        id: &str,
        slot_index: usize,
        slot: PlanarMirrorOccluderSlot,
    ) -> bool {
        let Some(&i) = self.id_to_index.get(id) else {
            return false;
        };
        let Some(slots) = self.occluders[i].material_slots.as_mut() else {
            return false;
        };
        if slot_index >= slots.len() {
            return false;
        }
        if slots[slot_index] != slot {
            slots[slot_index] = slot;
            self.tlas_dirty = true;
            self.revision = self.revision.wrapping_add(1);
        }
        true
    }

    pub fn invalidate(&mut self) {
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn clear(&mut self) {
        self.occluders.clear();
        self.id_to_index.clear();
        self.caches.clear();
        self.tlas = None;
        self.tlas_dirty = true;
        self.revision = self.revision.wrapping_add(1);
        self.stats = PlanarMirrorOcclusionStats::default();
    }

    fn ensure_tlas(&mut self) {
        if !self.tlas_dirty {
            return;
        }
        self.tlas_dirty = false;
        let mut active = Vec::new();
        let mut boxes = Vec::new();
        for (i, o) in self.occluders.iter().enumerate() {
            if o.is_active() {
                if let Some(wb) = o.world_bounds {
                    active.push(i);
                    boxes.push(wb);
                }
            }
        }
        if active.len() <= OCC_TLAS_MIN_MESHES {
            self.tlas = None;
            return;
        }
        let built = build_flat_sah_bvh(&boxes, OCC_TLAS_LEAF_ITEMS, OCC_BVH_MAX_DEPTH);
        let mesh_indices = built.order.iter().map(|&k| active[k as usize]).collect();
        self.tlas = Some(OccluderTlas { bounds: built.bounds, meta: built.meta, mesh_indices });
        self.stats.tlas_builds += 1;
    }

    #[allow(clippy::too_many_arguments)]
    fn test_mesh_ray(
        occluder: &PlanarMirrorOccluderMesh,
        eye: [f64; 3],
        rd: [f64; 3],
        inv_world_ray: [f64; 3],
        far: f64,
        blas_stack: &mut Vec<usize>,
        stats: &mut PlanarMirrorOcclusionStats,
    ) -> bool {
        if !occluder.is_active() {
            return false;
        }
        let (Some(wb), Some(inv)) = (occluder.world_bounds, occluder.inv_world) else {
            return false;
        };
        if !ray_aabb_hit_t(wb, eye, inv_world_ray, MIRROR_OCCLUSION_RAY_NEAR, far).is_finite() {
            return false;
        }
        stats.mesh_tests += 1;
        let ro_l = [
            inv[0] * eye[0] + inv[1] * eye[1] + inv[2] * eye[2] + inv[3],
            inv[4] * eye[0] + inv[5] * eye[1] + inv[6] * eye[2] + inv[7],
            inv[8] * eye[0] + inv[9] * eye[1] + inv[10] * eye[2] + inv[11],
        ];
        let rd_l = [
            inv[0] * rd[0] + inv[1] * rd[1] + inv[2] * rd[2],
            inv[4] * rd[0] + inv[5] * rd[1] + inv[6] * rd[2],
            inv[8] * rd[0] + inv[9] * rd[1] + inv[10] * rd[2],
        ];
        occluder.bvh.any_hit_local(
            ro_l,
            rd_l,
            MIRROR_OCCLUSION_RAY_NEAR,
            far,
            occluder.cull_mode,
            occluder.material_slots.as_deref(),
            blas_stack,
            &mut stats.tri_tests,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn find_ray_blocker(
        &mut self,
        mirror_id: &str,
        ray_blocker: Option<usize>,
        last_blocker: Option<usize>,
        eye: [f64; 3],
        rd: [f64; 3],
        far: f64,
    ) -> Option<usize> {
        let inv = safe_inv_dir(rd);
        let skip_a = ray_blocker
            .filter(|&i| self.occluders.get(i).is_some_and(|o| o.id != mirror_id && o.is_active()));
        if let Some(ia) = skip_a {
            if Self::test_mesh_ray(
                &self.occluders[ia],
                eye,
                rd,
                inv,
                far,
                &mut self.blas_stack,
                &mut self.stats,
            ) {
                self.stats.blocker_hits += 1;
                return Some(ia);
            }
        }
        let skip_b = last_blocker.filter(|&i| {
            Some(i) != skip_a
                && self.occluders.get(i).is_some_and(|o| o.id != mirror_id && o.is_active())
        });
        if let Some(ib) = skip_b {
            if Self::test_mesh_ray(
                &self.occluders[ib],
                eye,
                rd,
                inv,
                far,
                &mut self.blas_stack,
                &mut self.stats,
            ) {
                self.stats.blocker_hits += 1;
                return Some(ib);
            }
        }

        self.ensure_tlas();
        if let Some(tlas) = self.tlas.as_ref() {
            if !tlas.bounds.is_empty()
                && ray_aabb_hit_t(
                    tlas.bounds[0].map(f64::from),
                    eye,
                    inv,
                    MIRROR_OCCLUSION_RAY_NEAR,
                    far,
                )
                .is_finite()
            {
                self.tlas_stack.clear();
                self.tlas_stack.push(0);
                while let Some(ni) = self.tlas_stack.pop() {
                    let (first, cnt) = tlas.meta[ni];
                    let first = first as usize;
                    if cnt > 0 {
                        for &mi in &tlas.mesh_indices[first..first + cnt as usize] {
                            if Some(mi) == skip_a || Some(mi) == skip_b {
                                continue;
                            }
                            let occ = &self.occluders[mi];
                            if occ.id == mirror_id {
                                continue;
                            }
                            if Self::test_mesh_ray(
                                occ,
                                eye,
                                rd,
                                inv,
                                far,
                                &mut self.blas_stack,
                                &mut self.stats,
                            ) {
                                return Some(mi);
                            }
                        }
                        continue;
                    }
                    let right = first + 1;
                    let tl = ray_aabb_hit_t(
                        tlas.bounds[first].map(f64::from),
                        eye,
                        inv,
                        MIRROR_OCCLUSION_RAY_NEAR,
                        far,
                    );
                    let tr = ray_aabb_hit_t(
                        tlas.bounds[right].map(f64::from),
                        eye,
                        inv,
                        MIRROR_OCCLUSION_RAY_NEAR,
                        far,
                    );
                    if tl < tr {
                        if tr.is_finite() {
                            self.tlas_stack.push(right);
                        }
                        self.tlas_stack.push(first);
                    } else if tr.is_finite() {
                        if tl.is_finite() {
                            self.tlas_stack.push(first);
                        }
                        self.tlas_stack.push(right);
                    }
                }
            }
        } else {
            for (mi, occ) in self.occluders.iter().enumerate() {
                if Some(mi) == skip_a || Some(mi) == skip_b || occ.id == mirror_id {
                    continue;
                }
                if Self::test_mesh_ray(
                    occ,
                    eye,
                    rd,
                    inv,
                    far,
                    &mut self.blas_stack,
                    &mut self.stats,
                ) {
                    return Some(mi);
                }
            }
        }
        None
    }

    /// Evaluates whether all 5 (or 1 for non-quad) rays from `eye` to the mirror are blocked by
    /// opaque occluders, using the dirty cache, last-blocker cache, and SAH TLAS/BLAS.
    pub fn is_mirror_occluded(
        &mut self,
        mirror_id: &str,
        eye: [f64; 3],
        center: [f64; 3],
        quad: Option<&MirrorQuad>,
        dirty_threshold: f64,
        external_revision: u64,
    ) -> bool {
        self.stats.queries += 1;
        let q_copy = quad.copied();
        let thresh = if dirty_threshold.is_finite() && dirty_threshold > 0.0 {
            dirty_threshold
        } else {
            0.0
        };
        if let Some(c) = self.caches.get(mirror_id) {
            if c.valid
                && c.revision == self.revision
                && c.external_revision == external_revision
                && c.center == center
                && c.quad == q_copy
            {
                let d = vec3_sub(eye, c.eye);
                let clean = if thresh <= 0.0 {
                    d[0] == 0.0 && d[1] == 0.0 && d[2] == 0.0
                } else {
                    vec3_dot(d, d) <= thresh * thresh
                };
                if clean {
                    self.stats.cache_hits += 1;
                    return c.result;
                }
            }
        }

        let prev = self.caches.get(mirror_id).cloned().unwrap_or_default();
        let mut ray_blockers = prev.ray_blockers;
        let mut last_blocker = prev.last_blocker;
        let mut last_open_ray = prev.last_open_ray;

        let mut occluded = false;
        if !self.occluders.is_empty() {
            let (u, v, ray_count) = if let Some(q) = q_copy {
                (vec3_sub(q.pb, q.pa), vec3_sub(q.pc, q.pa), 5usize)
            } else {
                ([0.0; 3], [0.0; 3], 1usize)
            };
            let start_ray = if last_open_ray < ray_count { last_open_ray } else { 0 };
            occluded = true;
            for step in 0..ray_count {
                let ri = (start_ray + step) % ray_count;
                let (su, sv) = MIRROR_OCCLUSION_QUAD_OFFSETS[ri];
                let rx = center[0] + u[0] * su + v[0] * sv - eye[0];
                let ry = center[1] + u[1] * su + v[1] * sv - eye[1];
                let rz = center[2] + u[2] * su + v[2] * sv - eye[2];
                let d = (rx * rx + ry * ry + rz * rz).sqrt();
                if d <= MIRROR_OCCLUSION_MIN_DIST {
                    last_open_ray = ri;
                    occluded = false;
                    break;
                }
                let inv_d = 1.0 / d;
                self.stats.rays_cast += 1;
                if let Some(hit) = self.find_ray_blocker(
                    mirror_id,
                    ray_blockers[ri],
                    last_blocker,
                    eye,
                    [rx * inv_d, ry * inv_d, rz * inv_d],
                    d - MIRROR_OCCLUSION_RAY_MARGIN,
                ) {
                    ray_blockers[ri] = Some(hit);
                    last_blocker = Some(hit);
                } else {
                    ray_blockers[ri] = None;
                    last_open_ray = ri;
                    occluded = false;
                    break;
                }
            }
        }

        self.caches.insert(
            mirror_id.to_string(),
            MirrorOccCacheEntry {
                valid: true,
                result: occluded,
                eye,
                center,
                quad: q_copy,
                revision: self.revision,
                external_revision,
                last_open_ray,
                last_blocker,
                ray_blockers,
            },
        );
        occluded
    }
}

/// Maximum parent hops walked when resolving inherited `noOcclusion` flags on glTF nodes.
pub const MAX_NO_OCCLUSION_ANCESTOR_DEPTH: usize = 64;

/// Maximum instance count for a solid opaque GPU-instanced mesh to participate in planar-mirror
/// occlusion; denser scatters (foliage sprigs, grass blades, crowds) are treated as non-occluding.
pub const MAX_OCCLUDER_INSTANCES: usize = 64;

/// Reads an explicit boolean `noOcclusion` flag from a glTF node's `extras`, `extras.xr`,
/// `extensions.ANDROID_xr_scenecore`, or referenced mesh's `extras` / `extras.xr`.
#[cfg(feature = "boa")]
pub fn read_gltf_node_own_no_occlusion(
    node: &serde_json::Value,
    meshes: &[serde_json::Value],
) -> Option<bool> {
    let check_obj = |obj: Option<&serde_json::Map<String, serde_json::Value>>| -> Option<bool> {
        let m = obj?;
        if let Some(b) = m.get("noOcclusion").and_then(serde_json::Value::as_bool) {
            return Some(b);
        }
        m.get("xr")
            .and_then(serde_json::Value::as_object)
            .and_then(|xr| xr.get("noOcclusion"))
            .and_then(serde_json::Value::as_bool)
    };
    if let Some(b) = check_obj(node.get("extras").and_then(serde_json::Value::as_object)) {
        return Some(b);
    }
    if let Some(b) = node
        .get("extensions")
        .and_then(|e| e.get("ANDROID_xr_scenecore"))
        .and_then(|sc| sc.get("noOcclusion"))
        .and_then(serde_json::Value::as_bool)
    {
        return Some(b);
    }
    let mi =
        node.get("mesh").and_then(serde_json::Value::as_u64).and_then(|v| usize::try_from(v).ok());
    if let Some(mesh) = mi.and_then(|i| meshes.get(i)) {
        if let Some(b) = check_obj(mesh.get("extras").and_then(serde_json::Value::as_object)) {
            return Some(b);
        }
    }
    None
}

/// Resolves `noOcclusion` on `node_idx` by walking up to [`MAX_NO_OCCLUSION_ANCESTOR_DEPTH`]
/// ancestors via `parents`. An explicit child `false` overrides an ancestor `true`.
#[cfg(feature = "boa")]
pub fn resolve_gltf_node_no_occlusion(
    nodes: &[serde_json::Value],
    meshes: &[serde_json::Value],
    parents: &[Option<usize>],
    node_idx: usize,
) -> bool {
    let mut cur = Some(node_idx);
    let mut depth = 0usize;
    while let Some(i) = cur {
        if i >= nodes.len() || depth >= MAX_NO_OCCLUSION_ANCESTOR_DEPTH {
            break;
        }
        if let Some(explicit) = read_gltf_node_own_no_occlusion(&nodes[i], meshes) {
            return explicit;
        }
        cur = parents.get(i).copied().flatten();
        depth += 1;
    }
    false
}

/// Returns `true` when `node` uses `EXT_mesh_gpu_instancing` and represents foliage, cutout,
/// translucent, or high-count scatter geometry (`MASK`/`BLEND`, `baseColorFactor[3] < 0.99`,
/// `KHR_materials_transmission > 0.01`, or instance count `> MAX_OCCLUDER_INSTANCES` / `== 0`).
#[cfg(feature = "boa")]
pub fn is_gltf_instanced_foliage_node(
    node: &serde_json::Value,
    meshes: &[serde_json::Value],
    materials: &[serde_json::Value],
    accessors: &[serde_json::Value],
) -> bool {
    let Some(inst_ext) = node
        .get("extensions")
        .and_then(|e| e.get("EXT_mesh_gpu_instancing"))
        .and_then(serde_json::Value::as_object)
    else {
        return false;
    };
    if let Some(attrs) = inst_ext.get("attributes").and_then(serde_json::Value::as_object) {
        let acc_idx = attrs
            .get("TRANSLATION")
            .or_else(|| attrs.get("ROTATION"))
            .or_else(|| attrs.get("SCALE"))
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| usize::try_from(v).ok());
        if let Some(cnt) = acc_idx
            .and_then(|ai| accessors.get(ai))
            .and_then(|a| a.get("count"))
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
        {
            if cnt == 0 || cnt > MAX_OCCLUDER_INSTANCES {
                return true;
            }
        }
    }
    let Some(mesh) = node
        .get("mesh")
        .and_then(serde_json::Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .and_then(|mi| meshes.get(mi))
    else {
        return false;
    };
    let Some(prims) = mesh.get("primitives").and_then(serde_json::Value::as_array) else {
        return false;
    };
    for prim in prims {
        let Some(mat) = prim
            .get("material")
            .and_then(serde_json::Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
            .and_then(|mi| materials.get(mi))
        else {
            continue;
        };
        let alpha_mode =
            mat.get("alphaMode").and_then(serde_json::Value::as_str).unwrap_or("OPAQUE");
        if matches!(alpha_mode, "MASK" | "BLEND") {
            return true;
        }
        // Per glTF 2.0, alpha channel of baseColorFactor is ignored when alphaMode is OPAQUE.
        if alpha_mode != "OPAQUE" {
            let alpha_factor = mat
                .get("pbrMetallicRoughness")
                .and_then(|p| p.get("baseColorFactor"))
                .and_then(serde_json::Value::as_array)
                .and_then(|a| a.get(3))
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(1.0);
            if alpha_factor < 0.99 {
                return true;
            }
        }
        let tx = mat
            .get("extensions")
            .and_then(|e| e.get("KHR_materials_transmission"))
            .and_then(|t| t.get("transmissionFactor"))
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0);
        if tx > 0.01 {
            return true;
        }
    }
    false
}

/// Returns `true` when `node_idx` should be excluded from planar-mirror occlusion via either
/// inherited `noOcclusion` or the `EXT_mesh_gpu_instancing` foliage/scatter guard.
#[cfg(feature = "boa")]
pub fn is_gltf_node_mirror_non_occluding(
    nodes: &[serde_json::Value],
    meshes: &[serde_json::Value],
    materials: &[serde_json::Value],
    accessors: &[serde_json::Value],
    parents: &[Option<usize>],
    node_idx: usize,
) -> bool {
    if resolve_gltf_node_no_occlusion(nodes, meshes, parents, node_idx) {
        return true;
    }
    nodes
        .get(node_idx)
        .is_some_and(|n| is_gltf_instanced_foliage_node(n, meshes, materials, accessors))
}

#[cfg(test)]
mod occlusion_tests {
    use super::*;

    fn translation_mat4(tx: f64, ty: f64, tz: f64) -> [f64; 16] {
        [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, tx, ty, tz, 1.0]
    }

    fn make_quad_bvh(w: f32, h: f32, slots: Option<&[u16]>) -> PlanarMirrorOcclusionBvh {
        let (hw, hh) = (0.5 * w, 0.5 * h);
        // +Z front-facing quad centered at origin.
        let pos = [-hw, -hh, 0.0, hw, -hh, 0.0, hw, hh, 0.0, -hw, hh, 0.0];
        let idx = [0u32, 1, 2, 0, 2, 3];
        PlanarMirrorOcclusionBvh::from_triangles(&pos, Some(&idx), slots)
    }

    fn make_grid_bvh(nx: usize, ny: usize, w: f32, h: f32) -> PlanarMirrorOcclusionBvh {
        let mut pos = Vec::with_capacity((nx + 1) * (ny + 1) * 3);
        let mut idx = Vec::with_capacity(nx * ny * 6);
        for j in 0..=ny {
            let y = (j as f32 / ny as f32 - 0.5) * h;
            for i in 0..=nx {
                let x = (i as f32 / nx as f32 - 0.5) * w;
                pos.extend_from_slice(&[x, y, 0.0]);
            }
        }
        for j in 0..ny {
            for i in 0..nx {
                let a = (j * (nx + 1) + i) as u32;
                let b = a + 1;
                let c = a + (nx + 1) as u32;
                let d = c + 1;
                idx.extend_from_slice(&[a, b, d, a, d, c]);
            }
        }
        PlanarMirrorOcclusionBvh::from_triangles(&pos, Some(&idx), None)
    }

    #[test]
    fn dirty_cache_last_blocker_tlas_and_blas_culling() {
        let mirror_q =
            MirrorQuad { pa: [-1.0, 0.5, 0.0], pb: [1.0, 0.5, 0.0], pc: [-1.0, 2.5, 0.0] };
        let mirror_c = [0.0, 1.5, 0.0];
        let eye = [0.0, 1.5, 4.0];

        // 200 distractor meshes + 1 dense 5,000-triangle Batch_*-like wall blocking the mirror.
        let mut meshes = Vec::with_capacity(202);
        let small = make_quad_bvh(0.5, 0.5, None);
        for i in 0..200 {
            let x = 20.0 + (i % 20) as f64 * 2.0;
            let z = -10.0 + (i / 20) as f64 * 2.0;
            meshes.push(PlanarMirrorOccluderMesh::new(
                format!("prop_{i}"),
                small.clone(),
                translation_mat4(x, 1.5, z),
            ));
        }
        // Self mirror must be skipped even when present in index.
        meshes.push(PlanarMirrorOccluderMesh::new(
            "bath_mirror",
            make_quad_bvh(2.0, 2.0, None),
            translation_mat4(0.0, 1.5, 0.0),
        ));
        let dense_wall = make_grid_bvh(50, 50, 20.0, 8.0); // 5,000 tris
        assert_eq!(dense_wall.tri_count(), 5_000);
        assert!(dense_wall.node_count() > 100);
        meshes.push(PlanarMirrorOccluderMesh::new(
            "Batch_Wall",
            dense_wall,
            translation_mat4(0.0, 1.5, 2.0),
        ));

        let mut idx = PlanarMirrorOcclusionIndex::new();
        idx.set_occluders(meshes);

        // Cold query: occluded by Batch_Wall with tiny fraction of 5,000 tris tested.
        assert!(idx.is_mirror_occluded("bath_mirror", eye, mirror_c, Some(&mirror_q), 0.002, 1));
        let s1 = idx.stats();
        assert_eq!(s1.tlas_builds, 1);
        assert_eq!(s1.rays_cast, 5);
        assert!(s1.blocker_hits >= 4, "rays 1..4 should hit mirror-wide last blocker: {s1:?}");
        assert!(s1.tri_tests < 250, "SAH BLAS should skip >99% of 25,000 ray-tris: {s1:?}");

        // Sub-threshold camera move -> dirty cache hit, zero rays cast.
        assert!(idx.is_mirror_occluded(
            "bath_mirror",
            [0.001, 1.5, 4.0],
            mirror_c,
            Some(&mirror_q),
            0.002,
            1
        ));
        let s2 = idx.stats();
        assert_eq!(s2.cache_hits, 1);
        assert_eq!(s2.rays_cast, s1.rays_cast);

        // Dragging camera past threshold -> all 5 rays hit cached per-ray blocker in 1 mesh test each!
        assert!(idx.is_mirror_occluded(
            "bath_mirror",
            [0.25, 1.5, 4.0],
            mirror_c,
            Some(&mirror_q),
            0.002,
            1
        ));
        let s3 = idx.stats();
        assert_eq!(s3.blocker_hits - s2.blocker_hits, 5);
        assert_eq!(s3.mesh_tests - s2.mesh_tests, 5);

        // Hiding wall invalidates dirty cache even at identical camera eye.
        assert!(idx.set_occluder_visible("Batch_Wall", false));
        assert!(!idx.is_mirror_occluded(
            "bath_mirror",
            [0.25, 1.5, 4.0],
            mirror_c,
            Some(&mirror_q),
            0.002,
            1
        ));
        assert!(idx.set_occluder_visible("Batch_Wall", true));
        assert!(idx.set_occluder_no_occlusion("Batch_Wall", true));
        assert!(!idx.is_mirror_occluded(
            "bath_mirror",
            [0.25, 1.5, 4.0],
            mirror_c,
            Some(&mirror_q),
            0.002,
            1
        ));
    }

    #[test]
    fn cull_modes_multimat_and_last_open_ray() {
        let mirror_q =
            MirrorQuad { pa: [-1.0, 0.5, 0.0], pb: [1.0, 0.5, 0.0], pc: [-1.0, 2.5, 0.0] };
        let mirror_c = [0.0, 1.5, 0.0];
        let eye = [0.0, 1.5, 4.0];

        // Multi-material quad: tri 0 = glass (slot 0), tri 1 = opaque frame (slot 1).
        let mut win = PlanarMirrorOccluderMesh::new(
            "window",
            make_quad_bvh(6.0, 4.0, Some(&[0, 1])),
            translation_mat4(0.0, 1.5, 2.0),
        );
        win.material_slots = Some(vec![
            PlanarMirrorOccluderSlot {
                opaque: false,
                cull_mode: PlanarMirrorOccluderCullMode::Front,
            },
            PlanarMirrorOccluderSlot {
                opaque: true,
                cull_mode: PlanarMirrorOccluderCullMode::Front,
            },
        ]);
        let mut idx = PlanarMirrorOcclusionIndex::new();
        idx.set_occluders(vec![win]);
        // Half the quad is glass -> unoccluded.
        assert!(!idx.is_mirror_occluded("m", eye, mirror_c, Some(&mirror_q), 0.002, 1));
        // Next frame after moving eye slightly -> tests last_open_ray FIRST and exits after 1 ray!
        let before_rays = idx.stats().rays_cast;
        assert!(!idx.is_mirror_occluded(
            "m",
            [0.05, 1.5, 4.0],
            mirror_c,
            Some(&mirror_q),
            0.002,
            1
        ));
        assert_eq!(idx.stats().rays_cast - before_rays, 1);

        // Flip glass slot to opaque BackSide -> camera hits +Z front face, culled -> still unoccluded.
        idx.set_occluder_material_slot(
            "window",
            0,
            PlanarMirrorOccluderSlot {
                opaque: true,
                cull_mode: PlanarMirrorOccluderCullMode::Back,
            },
        );
        assert!(!idx.is_mirror_occluded(
            "m",
            [0.05, 1.5, 4.0],
            mirror_c,
            Some(&mirror_q),
            0.002,
            1
        ));

        // Flip glass slot to opaque DoubleSide -> all 5 rays blocked!
        idx.set_occluder_material_slot(
            "window",
            0,
            PlanarMirrorOccluderSlot {
                opaque: true,
                cull_mode: PlanarMirrorOccluderCullMode::Double,
            },
        );
        assert!(idx.is_mirror_occluded("m", [0.05, 1.5, 4.0], mirror_c, Some(&mirror_q), 0.002, 1));

        // Narrow pillar blocking only center ray (non-uniform scale) -> unoccluded!
        let mut pillar = PlanarMirrorOccluderMesh::new(
            "pillar",
            make_quad_bvh(6.0, 4.0, None),
            [0.05, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.5, 2.0, 1.0],
        );
        pillar.cull_mode = PlanarMirrorOccluderCullMode::Front;
        idx.set_occluders(vec![pillar]);
        assert!(!idx.is_mirror_occluded("m", eye, mirror_c, Some(&mirror_q), 0.002, 1));
        let r0 = idx.stats().rays_cast;
        assert!(!idx.is_mirror_occluded(
            "m",
            [0.01, 1.5, 4.0],
            mirror_c,
            Some(&mirror_q),
            0.002,
            1
        ));
        assert_eq!(idx.stats().rays_cast - r0, 1);
    }

    #[test]
    fn bvh_raycast_closest_parity_and_filtered_pruning() {
        // Hollow batched multi-room grid (2,000 tris: vertical wall + floor + distant panels).
        let mut pos: Vec<f32> = Vec::new();
        let mut push_quad = |a: [f32; 3], b: [f32; 3], c: [f32; 3], d: [f32; 3]| {
            pos.extend_from_slice(&a);
            pos.extend_from_slice(&b);
            pos.extend_from_slice(&c);
            pos.extend_from_slice(&a);
            pos.extend_from_slice(&c);
            pos.extend_from_slice(&d);
        };
        // Subdivided vertical wall at y in [0, 3], z = -2 (10x10x2 = 200 tris)
        for iy in 0..10 {
            for ix in 0..10 {
                let x0 = -5.0 + ix as f32;
                let y0 = iy as f32 * 0.3;
                push_quad(
                    [x0, y0, -2.0],
                    [x0 + 1.0, y0, -2.0],
                    [x0 + 1.0, y0 + 0.3, -2.0],
                    [x0, y0 + 0.3, -2.0],
                );
            }
        }
        // Subdivided horizontal floor at y = 0, z in [-10, 10] (20x20x2 = 800 tris)
        for iz in 0..20 {
            for ix in 0..20 {
                let x0 = -10.0 + ix as f32;
                let z0 = -10.0 + iz as f32;
                push_quad(
                    [x0, 0.0, z0 + 1.0],
                    [x0 + 1.0, 0.0, z0 + 1.0],
                    [x0 + 1.0, 0.0, z0],
                    [x0, 0.0, z0],
                );
            }
        }
        // Extra distant wall panels across x in [20, 60] (1,000 tris) to verify pruning.
        for k in 0..500 {
            let x = 20.0 + k as f32 * 0.08;
            push_quad([x, 0.0, -5.0], [x, 0.0, -4.5], [x, 2.0, -4.5], [x, 2.0, -5.0]);
        }
        let bvh = PlanarMirrorOcclusionBvh::from_triangles(&pos, None, None);
        assert_eq!(bvh.tri_count(), 2000);
        assert!(bvh.node_count() > 1);

        // Angled ray hits the vertical wall first (z=-2, t~2.828) and floor behind it (y=0, t~4.243).
        let ro = [0.25, 3.0, 0.0];
        let inv_s2 = std::f64::consts::FRAC_1_SQRT_2;
        let rd = [0.0, -inv_s2, -inv_s2];
        let mut tests_all = 0u64;
        let hit_all = bvh
            .raycast_closest_filtered(
                ro,
                rd,
                1e-5,
                20.0,
                PlanarMirrorOccluderCullMode::Double,
                |_| true,
                Some(&mut tests_all),
            )
            .expect("should hit wall");
        assert!((hit_all.distance - 2.0 * std::f64::consts::SQRT_2).abs() < 1e-4);
        assert!(hit_all.local_normal[2].abs() > 0.99);
        assert!(tests_all < 150, "expected SAH pruning (got {tests_all} / 2000 tri tests)");

        // Filtered walkable query rejects the closer vertical wall and MUST still find the floor!
        let hit_floor = bvh
            .raycast_closest_filtered(
                ro,
                rd,
                1e-5,
                20.0,
                PlanarMirrorOccluderCullMode::Double,
                |h| h.local_normal[1].abs() > 0.65,
                None,
            )
            .expect("walkable filter must not be pruned by closer vertical wall");
        assert!((hit_floor.distance - 3.0 * std::f64::consts::SQRT_2).abs() < 1e-4);
        assert!(hit_floor.local_normal[1].abs() > 0.99);

        // Shared quad diagonal hit & ray strictly parallel to floor/wall slab (NaN safety).
        let diag = bvh
            .raycast_closest(
                [0.5, 2.0, 0.5],
                [0.0, -1.0, 0.0],
                1e-5,
                10.0,
                PlanarMirrorOccluderCullMode::Double,
            )
            .expect("watertight diagonal hit");
        assert!((diag.distance - 2.0).abs() < 1e-4);
        // Empty interior above wall & away from distant panels must miss (not hit bounding box).
        assert!(bvh
            .raycast_closest(
                [0.0, 2.5, 5.0],
                [1.0, 0.0, 0.0],
                1e-5,
                15.0,
                PlanarMirrorOccluderCullMode::Double
            )
            .is_none());

        // Audit regressions: t_max = INFINITY still prunes, NaN ray returns None,
        // negative t_min matches linear semantics, Front/Back culling & orig tri_index.
        let mut inf_tests = 0u64;
        let inf_miss = bvh.raycast_closest_filtered(
            [0.0, 2.5, 5.0],
            [0.0, 0.0, 1.0],
            1e-5,
            f64::INFINITY,
            PlanarMirrorOccluderCullMode::Double,
            |_| true,
            Some(&mut inf_tests),
        );
        assert!(inf_miss.is_none() && inf_tests < 50, "INFINITY miss must prune ({inf_tests})");
        assert!(bvh
            .raycast_closest(
                [f64::NAN, 0.0, 0.0],
                [0.0, 0.0, -1.0],
                1e-5,
                10.0,
                PlanarMirrorOccluderCullMode::Double
            )
            .is_none());
        let neg_hit = bvh
            .raycast_closest(
                [0.5, 0.5, -3.0],
                [0.0, 0.0, -1.0],
                -2.0,
                10.0,
                PlanarMirrorOccluderCullMode::Double,
            )
            .expect("negative t_min finds wall behind origin at t=-1");
        assert!((neg_hit.distance - (-1.0)).abs() < 1e-4 && neg_hit.tri_index < 200);
        // Wall faces +Z: ray toward -Z hits Front, misses Back.
        assert!(bvh
            .raycast_closest(
                [0.5, 1.0, 0.0],
                [0.0, 0.0, -1.0],
                1e-5,
                10.0,
                PlanarMirrorOccluderCullMode::Front
            )
            .is_some());
        assert!(bvh
            .raycast_closest(
                [0.5, 1.0, 0.0],
                [0.0, 0.0, -1.0],
                1e-5,
                10.0,
                PlanarMirrorOccluderCullMode::Back
            )
            .is_none());
    }

    #[cfg(feature = "boa")]
    #[test]
    fn gltf_ancestor_no_occlusion_and_instanced_foliage_guard() {
        use serde_json::json;
        let materials = vec![
            json!({ "name": "OpaqueWall", "alphaMode": "OPAQUE" }),
            json!({ "name": "LeafCutout", "alphaMode": "MASK", "alphaCutoff": 0.5 }),
            json!({ "name": "TranslucentLeaf", "alphaMode": "BLEND" }),
            json!({
                "name": "OpaqueWithLowAlphaFactor",
                "alphaMode": "OPAQUE",
                "pbrMetallicRoughness": { "baseColorFactor": [0.5, 0.5, 0.5, 0.4] }
            }),
        ];
        let meshes = vec![
            json!({ "primitives": [{ "material": 0 }] }),
            json!({ "primitives": [{ "material": 1 }] }),
            json!({ "primitives": [{ "material": 2 }] }),
            json!({ "primitives": [{ "material": 3 }] }),
        ];
        let accessors = vec![json!({ "count": 4 }), json!({ "count": 250 })];
        let nodes = vec![
            // 0: ancestor group with extras.xr.noOcclusion = true
            json!({ "name": "TreeGroup", "extras": { "xr": { "noOcclusion": true } }, "children": [1, 2] }),
            // 1: child inheriting noOcclusion = true
            json!({ "name": "Canopy", "mesh": 0 }),
            // 2: child explicitly overriding noOcclusion = false
            json!({ "name": "SolidTrunkOverride", "mesh": 0, "extras": { "noOcclusion": false } }),
            // 3: instanced MASK foliage (4 instances) -> non-occluding
            json!({
                "name": "InstancedMaskLeaves",
                "mesh": 1,
                "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 0 } } }
            }),
            // 4: instanced BLEND foliage (4 instances) -> non-occluding
            json!({
                "name": "InstancedBlendLeaves",
                "mesh": 2,
                "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 0 } } }
            }),
            // 5: solid opaque instanced wall (4 instances) -> occluding
            json!({
                "name": "InstancedSolidPanels",
                "mesh": 0,
                "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 0 } } }
            }),
            // 6: dense opaque instanced leaf scatter (250 instances > 64) -> non-occluding
            json!({
                "name": "InstancedOpaqueSprigs",
                "mesh": 0,
                "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 1 } } }
            }),
            // 7: OPAQUE material with baseColorFactor[3]=0.4 -> per glTF 2.0 alpha is ignored -> occluding
            json!({
                "name": "InstancedOpaqueAlphaFactorIgnored",
                "mesh": 3,
                "extensions": { "EXT_mesh_gpu_instancing": { "attributes": { "TRANSLATION": 0 } } }
            }),
        ];
        let parents = vec![None, Some(0), Some(0), None, None, None, None, None];
        assert!(resolve_gltf_node_no_occlusion(&nodes, &meshes, &parents, 1));
        assert!(!resolve_gltf_node_no_occlusion(&nodes, &meshes, &parents, 2));
        assert!(is_gltf_node_mirror_non_occluding(
            &nodes, &meshes, &materials, &accessors, &parents, 1
        ));
        assert!(!is_gltf_node_mirror_non_occluding(
            &nodes, &meshes, &materials, &accessors, &parents, 2
        ));
        assert!(is_gltf_node_mirror_non_occluding(
            &nodes, &meshes, &materials, &accessors, &parents, 3
        ));
        assert!(is_gltf_node_mirror_non_occluding(
            &nodes, &meshes, &materials, &accessors, &parents, 4
        ));
        assert!(!is_gltf_node_mirror_non_occluding(
            &nodes, &meshes, &materials, &accessors, &parents, 5
        ));
        assert!(is_gltf_node_mirror_non_occluding(
            &nodes, &meshes, &materials, &accessors, &parents, 6
        ));
        assert!(!is_gltf_node_mirror_non_occluding(
            &nodes, &meshes, &materials, &accessors, &parents, 7
        ));
    }
}
