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

//! Native Rust flat-array 8-bin SAH BVH and cosine-weighted hemisphere ambient
//! occlusion baker (`__three_live_native_ao_bake__`).
//!
//! Matches `three-live/src/ao-baker.ts` (Duff et al. 2017 branchless ONB,
//! Halton base-2/3 + R2 per-vertex Cranley-Patterson jitter, and smooth
//! quadratic distance falloff `1 - (t / radius)^2`) so Android, iOS, and CLI
//! bake up to `100,000` vertices in milliseconds instead of running a tight
//! ray-tracing loop inside Boa's non-JIT interpreter.

use crate::constants::active_limits;
#[cfg(feature = "boa")]
use crate::constants::CompilerLimits;
#[cfg(test)]
use crate::constants::{SECURITY_3D_MAX_INDICES, SECURITY_3D_MAX_VERTICES};
#[cfg(feature = "boa")]
use crate::scene::SceneGraph;
#[cfg(feature = "boa")]
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

#[cfg(feature = "boa")]
use boa_engine::{js_string, Context, JsResult, JsValue, NativeFunction};

#[cfg(feature = "boa")]
use crate::geometry::{extract_f32_slice, extract_u32_slice, js_float32_array_from_slice};

#[cfg(test)]
const MAX_BVH_TRIANGLES: usize = SECURITY_3D_MAX_INDICES / 3;

/// Ceiling for trusted external `.glb` assets baked outside the untrusted JS sandbox.
pub const MAX_TRUSTED_BVH_TRIANGLES: usize = 2_000_000;
const MAX_BVH_DEPTH: usize = 32;
const LEAF_MAX_TRIS: usize = 4;
const SAH_BINS: usize = 8;
const EPS_DET: f32 = 1e-8;

#[derive(Clone, Copy)]
struct TriPrecomp {
    v0: [f32; 3],
    e1: [f32; 3],
    e2: [f32; 3],
    bmin: [f32; 3],
    bmax: [f32; 3],
    centroid: [f32; 3],
}

#[derive(Clone, Copy)]
struct BvhNode {
    bmin: [f32; 3],
    bmax: [f32; 3],
    left_first: u32,
    tri_count: u32,
}

#[inline]
fn ao_worker_threads(q_count: usize) -> usize {
    #[cfg(target_arch = "wasm32")]
    {
        let _ = q_count;
        1
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        if q_count < 256 {
            return 1;
        }
        std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).clamp(1, 16)
    }
}

#[inline]
fn halton(mut index: u32, base: u32) -> f32 {
    let mut f = 1.0f32;
    let mut r = 0.0f32;
    let bf = base as f32;
    while index > 0 {
        f /= bf;
        r += f * (index % base) as f32;
        index /= base;
    }
    r
}

#[inline]
fn ray_aabb_dist(
    bmin: &[f32; 3],
    bmax: &[f32; 3],
    ox: f32,
    oy: f32,
    oz: f32,
    inv_x: f32,
    inv_y: f32,
    inv_z: f32,
    t_min: f32,
    t_max: f32,
) -> f32 {
    let tx1 = (bmin[0] - ox) * inv_x;
    let tx2 = (bmax[0] - ox) * inv_x;
    let mut lo = tx1.min(tx2);
    let mut hi = tx1.max(tx2);

    let ty1 = (bmin[1] - oy) * inv_y;
    let ty2 = (bmax[1] - oy) * inv_y;
    lo = lo.max(ty1.min(ty2));
    hi = hi.min(ty1.max(ty2));

    let tz1 = (bmin[2] - oz) * inv_z;
    let tz2 = (bmax[2] - oz) * inv_z;
    lo = lo.max(tz1.min(tz2));
    hi = hi.min(tz1.max(tz2));

    if hi >= lo && hi >= t_min && lo <= t_max {
        if lo > t_min {
            lo
        } else {
            t_min
        }
    } else {
        1e30
    }
}

/// Computes deterministic per-vertex ambient occlusion in `[0.0, 1.0]` for
/// `query_pos` / `query_norm` against world-space occluders `(occ_pos, occ_idx)`,
/// enforcing the untrusted sandbox caps (`SECURITY_3D_MAX_INDICES / 3` triangles,
/// `SECURITY_3D_MAX_VERTICES` query vertices).
pub fn compute_vertex_ao_native(
    occ_pos: &[f32],
    occ_idx: &[u32],
    query_pos: &[f32],
    query_norm: &[f32],
    samples: u32,
    radius: f32,
    bias: f32,
) -> Vec<f32> {
    let lim = active_limits();
    compute_vertex_ao_native_with_limits(
        occ_pos,
        occ_idx,
        query_pos,
        query_norm,
        samples,
        radius,
        bias,
        lim.max_indices / 3,
        lim.max_vertices,
    )
}

/// Computes deterministic per-vertex ambient occlusion with caller-configured
/// triangle and query-vertex caps (clamped to `[1, MAX_TRUSTED_BVH_TRIANGLES]`),
/// intended for trusted host `.glb` loaders (whole-house scenes, foliage, CAD).
#[allow(clippy::too_many_arguments)]
pub fn compute_vertex_ao_native_with_limits(
    occ_pos: &[f32],
    occ_idx: &[u32],
    query_pos: &[f32],
    query_norm: &[f32],
    samples: u32,
    radius: f32,
    bias: f32,
    max_triangles: usize,
    max_query_vertices: usize,
) -> Vec<f32> {
    compute_vertex_ao_native_with_deadline(
        occ_pos,
        occ_idx,
        query_pos,
        query_norm,
        samples,
        radius,
        bias,
        max_triangles,
        max_query_vertices,
        None,
    )
    .unwrap_or_else(|_| vec![1.0f32; (query_pos.len() / 3).min(query_norm.len() / 3)])
}

/// Deadline-enforced variant of [`compute_vertex_ao_native_with_limits`] used by
/// `--engine node` deferred native AO so baking strictly respects compiler wall-clock limits.
#[allow(clippy::too_many_arguments)]
pub fn compute_vertex_ao_native_with_deadline(
    occ_pos: &[f32],
    occ_idx: &[u32],
    query_pos: &[f32],
    query_norm: &[f32],
    samples: u32,
    radius: f32,
    bias: f32,
    max_triangles: usize,
    max_query_vertices: usize,
    deadline: Option<Instant>,
) -> Result<Vec<f32>, String> {
    let tri_cap = max_triangles.clamp(1, MAX_TRUSTED_BVH_TRIANGLES);
    let q_cap = max_query_vertices.clamp(1, MAX_TRUSTED_BVH_TRIANGLES);
    let q_count = (query_pos.len() / 3).min(query_norm.len() / 3).min(q_cap);
    let mut out = vec![1.0f32; q_count];
    if q_count == 0 || occ_pos.len() < 9 || occ_idx.len() < 3 {
        return Ok(out);
    }
    if deadline.map(|d| Instant::now() >= d).unwrap_or(false) {
        return Err("3D AO bake exceeded execution time ceiling".to_string());
    }

    let s_count = samples.clamp(4, 128) as usize;
    let rad = if radius.is_finite() { radius.clamp(0.05, 10.0) } else { 0.6 };
    let ray_bias =
        if bias.is_finite() { bias.clamp(1e-5, rad * 0.25) } else { (rad * 0.01).max(0.002) };

    let v_count = occ_pos.len() / 3;
    let raw_tris = (occ_idx.len() / 3).min(tri_cap);
    let mut tris = Vec::with_capacity(raw_tris);

    for t in 0..raw_tris {
        let i0 = occ_idx[t * 3] as usize;
        let i1 = occ_idx[t * 3 + 1] as usize;
        let i2 = occ_idx[t * 3 + 2] as usize;
        if i0 >= v_count || i1 >= v_count || i2 >= v_count {
            continue;
        }
        let x0 = occ_pos[i0 * 3];
        let y0 = occ_pos[i0 * 3 + 1];
        let z0 = occ_pos[i0 * 3 + 2];
        let x1 = occ_pos[i1 * 3];
        let y1 = occ_pos[i1 * 3 + 1];
        let z1 = occ_pos[i1 * 3 + 2];
        let x2 = occ_pos[i2 * 3];
        let y2 = occ_pos[i2 * 3 + 1];
        let z2 = occ_pos[i2 * 3 + 2];
        if !(x0 + y0 + z0 + x1 + y1 + z1 + x2 + y2 + z2).is_finite() {
            continue;
        }
        let e1 = [x1 - x0, y1 - y0, z1 - z0];
        let e2 = [x2 - x0, y2 - y0, z2 - z0];
        let cx = e1[1] * e2[2] - e1[2] * e2[1];
        let cy = e1[2] * e2[0] - e1[0] * e2[2];
        let cz = e1[0] * e2[1] - e1[1] * e2[0];
        if cx * cx + cy * cy + cz * cz <= 1e-18 {
            continue;
        }
        tris.push(TriPrecomp {
            v0: [x0, y0, z0],
            e1,
            e2,
            bmin: [x0.min(x1).min(x2), y0.min(y1).min(y2), z0.min(z1).min(z2)],
            bmax: [x0.max(x1).max(x2), y0.max(y1).max(y2), z0.max(z1).max(z2)],
            centroid: [
                (x0 + x1 + x2) * (1.0 / 3.0),
                (y0 + y1 + y2) * (1.0 / 3.0),
                (z0 + z1 + z2) * (1.0 / 3.0),
            ],
        });
    }

    let valid_tris = tris.len();
    if valid_tris == 0 {
        return Ok(out);
    }

    let mut order: Vec<u32> = (0..valid_tris as u32).collect();
    let max_nodes = (valid_tris * 2).max(1);
    let mut nodes: Vec<BvhNode> = Vec::with_capacity(max_nodes.min(valid_tris * 2));

    let calc_bounds = |ord: &[u32], start: usize, count: usize| -> ([f32; 3], [f32; 3]) {
        let mut mn = [1e30f32; 3];
        let mut mx = [-1e30f32; 3];
        for &ti in &ord[start..start + count] {
            let tr = &tris[ti as usize];
            for a in 0..3 {
                if tr.bmin[a] < mn[a] {
                    mn[a] = tr.bmin[a];
                }
                if tr.bmax[a] > mx[a] {
                    mx[a] = tr.bmax[a];
                }
            }
        }
        (mn, mx)
    };

    let (root_min, root_max) = calc_bounds(&order, 0, valid_tris);
    nodes.push(BvhNode {
        bmin: root_min,
        bmax: root_max,
        left_first: 0,
        tri_count: valid_tris as u32,
    });

    let mut build_stack: Vec<(usize, usize)> = Vec::with_capacity(64);
    build_stack.push((0, 0));

    while let Some((node_idx, depth)) = build_stack.pop() {
        let first = nodes[node_idx].left_first as usize;
        let count = nodes[node_idx].tri_count as usize;
        if count <= LEAF_MAX_TRIS || depth >= MAX_BVH_DEPTH || nodes.len() + 2 > max_nodes {
            continue;
        }

        let mut cmin = [1e30f32; 3];
        let mut cmax = [-1e30f32; 3];
        for &ti in &order[first..first + count] {
            let c = &tris[ti as usize].centroid;
            for a in 0..3 {
                if c[a] < cmin[a] {
                    cmin[a] = c[a];
                }
                if c[a] > cmax[a] {
                    cmax[a] = c[a];
                }
            }
        }

        let pb = &nodes[node_idx];
        let pex = pb.bmax[0] - pb.bmin[0];
        let pey = pb.bmax[1] - pb.bmin[1];
        let pez = pb.bmax[2] - pb.bmin[2];
        let parent_cost = (count as f32) * (pex * pey + pey * pez + pez * pex);

        let mut best_axis: Option<usize> = None;
        let mut best_split = 0.0f32;
        let mut best_cost = 1e30f32;

        for axis in 0..3 {
            let extent = cmax[axis] - cmin[axis];
            if extent <= 1e-6 {
                continue;
            }
            let mut bin_counts = [0u32; SAH_BINS];
            let mut bin_min = [[1e30f32; 3]; SAH_BINS];
            let mut bin_max = [[-1e30f32; 3]; SAH_BINS];
            let scale = (SAH_BINS as f32) / extent;

            for &ti in &order[first..first + count] {
                let tr = &tris[ti as usize];
                let b = (((tr.centroid[axis] - cmin[axis]) * scale) as isize)
                    .clamp(0, (SAH_BINS - 1) as isize) as usize;
                bin_counts[b] += 1;
                for a in 0..3 {
                    if tr.bmin[a] < bin_min[b][a] {
                        bin_min[b][a] = tr.bmin[a];
                    }
                    if tr.bmax[a] > bin_max[b][a] {
                        bin_max[b][a] = tr.bmax[a];
                    }
                }
            }

            let mut left_area = [0.0f32; SAH_BINS - 1];
            let mut left_count = [0u32; SAH_BINS - 1];
            let mut lmin = [1e30f32; 3];
            let mut lmax = [-1e30f32; 3];
            let mut lsum = 0u32;
            for b in 0..(SAH_BINS - 1) {
                if bin_counts[b] > 0 {
                    lsum += bin_counts[b];
                    for a in 0..3 {
                        if bin_min[b][a] < lmin[a] {
                            lmin[a] = bin_min[b][a];
                        }
                        if bin_max[b][a] > lmax[a] {
                            lmax[a] = bin_max[b][a];
                        }
                    }
                }
                left_count[b] = lsum;
                if lsum > 0 {
                    let ex = lmax[0] - lmin[0];
                    let ey = lmax[1] - lmin[1];
                    let ez = lmax[2] - lmin[2];
                    left_area[b] = ex * ey + ey * ez + ez * ex;
                }
            }

            let mut rmin = [1e30f32; 3];
            let mut rmax = [-1e30f32; 3];
            let mut rsum = 0u32;
            for b in (0..(SAH_BINS - 1)).rev() {
                let rb = b + 1;
                if bin_counts[rb] > 0 {
                    rsum += bin_counts[rb];
                    for a in 0..3 {
                        if bin_min[rb][a] < rmin[a] {
                            rmin[a] = bin_min[rb][a];
                        }
                        if bin_max[rb][a] > rmax[a] {
                            rmax[a] = bin_max[rb][a];
                        }
                    }
                }
                if left_count[b] == 0 || rsum == 0 {
                    continue;
                }
                let rx = rmax[0] - rmin[0];
                let ry = rmax[1] - rmin[1];
                let rz = rmax[2] - rmin[2];
                let rarea = rx * ry + ry * rz + rz * rx;
                let cost = (left_count[b] as f32) * left_area[b] + (rsum as f32) * rarea;
                if cost < best_cost {
                    best_cost = cost;
                    best_axis = Some(axis);
                    best_split = cmin[axis] + ((b + 1) as f32) * extent / (SAH_BINS as f32);
                }
            }
        }

        let Some(axis) = best_axis else {
            continue;
        };
        if best_cost >= parent_cost && count <= 8 {
            continue;
        }

        let mut i = first;
        let mut j = first + count - 1;
        while i <= j {
            if tris[order[i] as usize].centroid[axis] < best_split {
                i += 1;
            } else {
                order.swap(i, j);
                if j == 0 {
                    break;
                }
                j -= 1;
            }
        }
        let mut left_num = i - first;
        if left_num == 0 || left_num == count {
            left_num = count / 2;
            if left_num == 0 {
                continue;
            }
        }

        let left_idx = nodes.len();
        let right_idx = left_idx + 1;
        nodes[node_idx].left_first = left_idx as u32;
        nodes[node_idx].tri_count = 0;

        let (lmin, lmax) = calc_bounds(&order, first, left_num);
        nodes.push(BvhNode {
            bmin: lmin,
            bmax: lmax,
            left_first: first as u32,
            tri_count: left_num as u32,
        });

        let (rmin, rmax) = calc_bounds(&order, first + left_num, count - left_num);
        nodes.push(BvhNode {
            bmin: rmin,
            bmax: rmax,
            left_first: (first + left_num) as u32,
            tri_count: (count - left_num) as u32,
        });

        build_stack.push((right_idx, depth + 1));
        build_stack.push((left_idx, depth + 1));
    }

    let h2: Vec<f32> = (0..s_count).map(|s| halton((s + 1) as u32, 2)).collect();
    let h3: Vec<f32> = (0..s_count).map(|s| halton((s + 1) as u32, 3)).collect();
    let inv_rad = 1.0 / rad;
    let two_pi = std::f32::consts::TAU;

    let timed_out = AtomicBool::new(false);
    let bake_chunk = |start_q: usize, slice: &mut [f32]| {
        let mut r_stack = [0usize; 64];
        for (local_i, slot) in slice.iter_mut().enumerate() {
            if (local_i & 31) == 0 {
                if timed_out.load(Ordering::Relaxed) {
                    return;
                }
                if let Some(d) = deadline {
                    if Instant::now() >= d {
                        timed_out.store(true, Ordering::Relaxed);
                        return;
                    }
                }
            }
            let q = start_q + local_i;
            let q3 = q * 3;
            let px = query_pos[q3];
            let py = query_pos[q3 + 1];
            let pz = query_pos[q3 + 2];
            let mut nx = query_norm[q3];
            let mut ny = query_norm[q3 + 1];
            let mut nz = query_norm[q3 + 2];
            let nl = (nx * nx + ny * ny + nz * nz).sqrt();
            if !(px + py + pz).is_finite() || !nl.is_finite() || nl < 1e-6 {
                *slot = 1.0;
                continue;
            }
            nx /= nl;
            ny /= nl;
            nz /= nl;

            // Duff et al. 2017 branchless ONB (identical to ao-baker.ts).
            let sign = if nz >= 0.0 { 1.0f32 } else { -1.0f32 };
            let a = -1.0 / (sign + nz);
            let b = nx * ny * a;
            let t1x = 1.0 + sign * nx * nx * a;
            let t1y = sign * b;
            let t1z = -sign * nx;
            let t2x = b;
            let t2y = sign + ny * ny * a;
            let t2z = -ny;

            let ox = px + nx * ray_bias;
            let oy = py + ny * ray_bias;
            let oz = pz + nz * ray_bias;

            let j1 = ((q as f64) * 0.7548776662466927_f64).fract() as f32;
            let j2 = ((q as f64) * 0.5698402909980532_f64).fract() as f32;

            let mut occ_sum = 0.0f32;
            for s in 0..s_count {
                let mut u1 = h2[s] + j1;
                if u1 >= 1.0 {
                    u1 -= 1.0;
                }
                let mut u2 = h3[s] + j2;
                if u2 >= 1.0 {
                    u2 -= 1.0;
                }
                let r = u1.sqrt();
                let phi = two_pi * u2;
                let lx = r * phi.cos();
                let ly = r * phi.sin();
                let lz = (1.0 - u1).max(0.0).sqrt();

                let dx = t1x * lx + t2x * ly + nx * lz;
                let dy = t1y * lx + t2y * ly + ny * lz;
                let dz = t1z * lx + t2z * ly + nz * lz;

                let inv_x = if dx != 0.0 {
                    1.0 / dx
                } else if dx >= 0.0 {
                    1e30
                } else {
                    -1e30
                };
                let inv_y = if dy != 0.0 {
                    1.0 / dy
                } else if dy >= 0.0 {
                    1e30
                } else {
                    -1e30
                };
                let inv_z = if dz != 0.0 {
                    1.0 / dz
                } else if dz >= 0.0 {
                    1e30
                } else {
                    -1e30
                };

                if ray_aabb_dist(
                    &nodes[0].bmin,
                    &nodes[0].bmax,
                    ox,
                    oy,
                    oz,
                    inv_x,
                    inv_y,
                    inv_z,
                    1e-5,
                    rad,
                ) >= 1e29
                {
                    continue;
                }

                let mut best_t = rad;
                let mut hit = false;
                let mut sp = 0usize;
                r_stack[sp] = 0;
                sp += 1;

                while sp > 0 {
                    sp -= 1;
                    let node = &nodes[r_stack[sp]];
                    if node.tri_count > 0 {
                        let start = node.left_first as usize;
                        let end = start + node.tri_count as usize;
                        for &ti in &order[start..end] {
                            let tr = &tris[ti as usize];
                            let pvx = dy * tr.e2[2] - dz * tr.e2[1];
                            let pvy = dz * tr.e2[0] - dx * tr.e2[2];
                            let pvz = dx * tr.e2[1] - dy * tr.e2[0];
                            let det = tr.e1[0] * pvx + tr.e1[1] * pvy + tr.e1[2] * pvz;
                            if det.abs() < EPS_DET {
                                continue;
                            }
                            let inv_det = 1.0 / det;
                            let tvx = ox - tr.v0[0];
                            let tvy = oy - tr.v0[1];
                            let tvz = oz - tr.v0[2];
                            let bu = (tvx * pvx + tvy * pvy + tvz * pvz) * inv_det;
                            if !(0.0..=1.0).contains(&bu) {
                                continue;
                            }
                            let qvx = tvy * tr.e1[2] - tvz * tr.e1[1];
                            let qvy = tvz * tr.e1[0] - tvx * tr.e1[2];
                            let qvz = tvx * tr.e1[1] - tvy * tr.e1[0];
                            let bv = (dx * qvx + dy * qvy + dz * qvz) * inv_det;
                            if bv < 0.0 || bu + bv > 1.0 {
                                continue;
                            }
                            let t = (tr.e2[0] * qvx + tr.e2[1] * qvy + tr.e2[2] * qvz) * inv_det;
                            if t > 1e-5 && t < best_t {
                                best_t = t;
                                hit = true;
                            }
                        }
                    } else {
                        let left = node.left_first as usize;
                        let right = left + 1;
                        let d_l = ray_aabb_dist(
                            &nodes[left].bmin,
                            &nodes[left].bmax,
                            ox,
                            oy,
                            oz,
                            inv_x,
                            inv_y,
                            inv_z,
                            1e-5,
                            best_t,
                        );
                        let d_r = ray_aabb_dist(
                            &nodes[right].bmin,
                            &nodes[right].bmax,
                            ox,
                            oy,
                            oz,
                            inv_x,
                            inv_y,
                            inv_z,
                            1e-5,
                            best_t,
                        );
                        if d_l < 1e29 && d_r < 1e29 {
                            if sp + 2 <= r_stack.len() {
                                if d_l <= d_r {
                                    r_stack[sp] = right;
                                    r_stack[sp + 1] = left;
                                } else {
                                    r_stack[sp] = left;
                                    r_stack[sp + 1] = right;
                                }
                                sp += 2;
                            }
                        } else if d_l < 1e29 {
                            if sp < r_stack.len() {
                                r_stack[sp] = left;
                                sp += 1;
                            }
                        } else if d_r < 1e29 && sp < r_stack.len() {
                            r_stack[sp] = right;
                            sp += 1;
                        }
                    }
                }

                if hit {
                    let ratio = best_t * inv_rad;
                    occ_sum += 1.0 - ratio * ratio;
                }
            }

            *slot = (1.0 - occ_sum / (s_count as f32)).clamp(0.0, 1.0);
        }
    };

    let threads = ao_worker_threads(q_count);
    #[cfg(not(target_arch = "wasm32"))]
    if threads > 1 {
        let chunk_size = q_count.div_ceil(threads).max(64);
        std::thread::scope(|s| {
            for (ci, chunk) in out[..q_count].chunks_mut(chunk_size).enumerate() {
                let start_q = ci * chunk_size;
                s.spawn(move || bake_chunk(start_q, chunk));
            }
        });
    } else {
        bake_chunk(0, &mut out[..q_count]);
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = threads;
        bake_chunk(0, &mut out[..q_count]);
    }

    if timed_out.load(Ordering::Relaxed) {
        return Err("3D AO bake exceeded execution time ceiling".to_string());
    }

    Ok(out)
}

#[cfg(feature = "boa")]
fn native_ao_bake(_this: &JsValue, args: &[JsValue], context: &mut Context) -> JsResult<JsValue> {
    let occ_pos = args.first().and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let occ_idx = args.get(1).and_then(|v| extract_u32_slice(v, context)).unwrap_or_default();
    let query_pos = args.get(2).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let query_norm = args.get(3).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let samples = args
        .get(4)
        .and_then(|v| v.to_number(context).ok())
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(4.0, 128.0) as u32)
        .unwrap_or(32);
    let radius = args
        .get(5)
        .and_then(|v| v.to_number(context).ok())
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(0.05, 10.0) as f32)
        .unwrap_or(0.6);
    let bias = args
        .get(6)
        .and_then(|v| v.to_number(context).ok())
        .filter(|n| n.is_finite())
        .map(|n| n as f32)
        .unwrap_or((radius * 0.01).max(0.002));

    let ao = compute_vertex_ao_native(
        &occ_pos,
        &occ_idx,
        &query_pos,
        &query_norm,
        samples,
        radius,
        bias,
    );
    let typed = js_float32_array_from_slice(&ao, context)?;
    Ok(JsValue::from(typed))
}

/// Computes deterministic per-vertex AO + 1-bounce diffuse & emissive irradiance
/// (packed as `[ao, irr_r, irr_g, irr_b]` per query vertex) against world-space
/// occluders `(occ_pos, occ_idx)` with per-triangle `tri_albedo` and `tri_emissive`.
#[allow(clippy::too_many_arguments)]
pub fn compute_vertex_irradiance_native(
    occ_pos: &[f32],
    occ_idx: &[u32],
    tri_albedo: &[f32],
    tri_emissive: &[f32],
    query_pos: &[f32],
    query_norm: &[f32],
    samples: u32,
    radius: f32,
    bias: f32,
    sun_dir: [f32; 3],
    sun_color: [f32; 3],
    sky_color: [f32; 3],
    bounce_intensity: f32,
    emissive_boost: f32,
) -> Vec<f32> {
    compute_vertex_irradiance_native_with_limits(
        occ_pos,
        occ_idx,
        tri_albedo,
        tri_emissive,
        query_pos,
        query_norm,
        samples,
        radius,
        bias,
        sun_dir,
        sun_color,
        sky_color,
        bounce_intensity,
        emissive_boost,
        active_limits().max_indices / 3,
        active_limits().max_vertices,
    )
}

/// Computes deterministic per-vertex AO + 1-bounce diffuse & emissive irradiance
/// with caller-configured triangle and query-vertex caps.
#[allow(clippy::too_many_arguments)]
pub fn compute_vertex_irradiance_native_with_limits(
    occ_pos: &[f32],
    occ_idx: &[u32],
    tri_albedo: &[f32],
    tri_emissive: &[f32],
    query_pos: &[f32],
    query_norm: &[f32],
    samples: u32,
    radius: f32,
    bias: f32,
    sun_dir: [f32; 3],
    sun_color: [f32; 3],
    sky_color: [f32; 3],
    bounce_intensity: f32,
    emissive_boost: f32,
    max_triangles: usize,
    max_query_vertices: usize,
) -> Vec<f32> {
    compute_vertex_irradiance_native_with_deadline(
        occ_pos,
        occ_idx,
        tri_albedo,
        tri_emissive,
        query_pos,
        query_norm,
        samples,
        radius,
        bias,
        sun_dir,
        sun_color,
        sky_color,
        bounce_intensity,
        emissive_boost,
        max_triangles,
        max_query_vertices,
        None,
    )
    .unwrap_or_default()
}

/// Deadline-enforced variant of [`compute_vertex_irradiance_native_with_limits`].
#[allow(clippy::too_many_arguments)]
pub fn compute_vertex_irradiance_native_with_deadline(
    occ_pos: &[f32],
    occ_idx: &[u32],
    tri_albedo: &[f32],
    tri_emissive: &[f32],
    query_pos: &[f32],
    query_norm: &[f32],
    samples: u32,
    radius: f32,
    bias: f32,
    sun_dir: [f32; 3],
    sun_color: [f32; 3],
    sky_color: [f32; 3],
    bounce_intensity: f32,
    emissive_boost: f32,
    max_triangles: usize,
    max_query_vertices: usize,
    deadline: Option<Instant>,
) -> Result<Vec<f32>, String> {
    let tri_cap = max_triangles.clamp(1, MAX_TRUSTED_BVH_TRIANGLES);
    let q_cap = max_query_vertices.clamp(1, MAX_TRUSTED_BVH_TRIANGLES);
    let q_count = (query_pos.len() / 3).min(query_norm.len() / 3).min(q_cap);
    let mut out = vec![0.0f32; q_count * 4];
    for q in 0..q_count {
        out[q * 4] = 1.0;
        out[q * 4 + 1] = sky_color[0].max(0.0);
        out[q * 4 + 2] = sky_color[1].max(0.0);
        out[q * 4 + 3] = sky_color[2].max(0.0);
    }
    if q_count == 0 || occ_pos.len() < 9 || occ_idx.len() < 3 {
        return Ok(out);
    }
    if deadline.map(|d| Instant::now() >= d).unwrap_or(false) {
        return Err("3D irradiance AO bake exceeded execution time ceiling".to_string());
    }

    let s_count = samples.clamp(4, 128) as usize;
    let rad = if radius.is_finite() { radius.clamp(0.05, 10.0) } else { 0.6 };
    let ray_bias =
        if bias.is_finite() { bias.clamp(1e-5, rad * 0.25) } else { (rad * 0.01).max(0.002) };
    let b_int = if bounce_intensity.is_finite() { bounce_intensity.clamp(0.0, 2.0) } else { 0.75 };
    let e_boost = if emissive_boost.is_finite() { emissive_boost.clamp(0.0, 4.0) } else { 1.0 };

    let s_len =
        (sun_dir[0] * sun_dir[0] + sun_dir[1] * sun_dir[1] + sun_dir[2] * sun_dir[2]).sqrt();
    let sdir = if s_len > 1e-6 && s_len.is_finite() {
        [sun_dir[0] / s_len, sun_dir[1] / s_len, sun_dir[2] / s_len]
    } else {
        [0.45, 0.82, 0.35]
    };
    let scol = [sun_color[0].max(0.0), sun_color[1].max(0.0), sun_color[2].max(0.0)];
    let sky = [sky_color[0].max(0.0), sky_color[1].max(0.0), sky_color[2].max(0.0)];

    let v_count = occ_pos.len() / 3;
    let raw_tris = (occ_idx.len() / 3).min(tri_cap);
    let mut tris = Vec::with_capacity(raw_tris);
    let mut tri_rad: Vec<[f32; 3]> = Vec::with_capacity(raw_tris);

    for t in 0..raw_tris {
        let i0 = occ_idx[t * 3] as usize;
        let i1 = occ_idx[t * 3 + 1] as usize;
        let i2 = occ_idx[t * 3 + 2] as usize;
        if i0 >= v_count || i1 >= v_count || i2 >= v_count {
            continue;
        }
        let x0 = occ_pos[i0 * 3];
        let y0 = occ_pos[i0 * 3 + 1];
        let z0 = occ_pos[i0 * 3 + 2];
        let x1 = occ_pos[i1 * 3];
        let y1 = occ_pos[i1 * 3 + 1];
        let z1 = occ_pos[i1 * 3 + 2];
        let x2 = occ_pos[i2 * 3];
        let y2 = occ_pos[i2 * 3 + 1];
        let z2 = occ_pos[i2 * 3 + 2];
        if !(x0.is_finite()
            && y0.is_finite()
            && z0.is_finite()
            && x1.is_finite()
            && y1.is_finite()
            && z1.is_finite()
            && x2.is_finite()
            && y2.is_finite()
            && z2.is_finite())
        {
            continue;
        }
        let e1 = [x1 - x0, y1 - y0, z1 - z0];
        let e2 = [x2 - x0, y2 - y0, z2 - z0];
        let nx = e1[1] * e2[2] - e1[2] * e2[1];
        let ny = e1[2] * e2[0] - e1[0] * e2[2];
        let nz = e1[0] * e2[1] - e1[1] * e2[0];
        let nlen = (nx * nx + ny * ny + nz * nz).sqrt();
        if nlen <= 1e-10 {
            continue;
        }
        let tnorm = [nx / nlen, ny / nlen, nz / nlen];
        let alb = if t * 3 + 2 < tri_albedo.len() {
            [
                tri_albedo[t * 3].clamp(0.0, 1.0),
                tri_albedo[t * 3 + 1].clamp(0.0, 1.0),
                tri_albedo[t * 3 + 2].clamp(0.0, 1.0),
            ]
        } else {
            [0.8, 0.8, 0.8]
        };
        let em = if t * 3 + 2 < tri_emissive.len() {
            [
                tri_emissive[t * 3].max(0.0),
                tri_emissive[t * 3 + 1].max(0.0),
                tri_emissive[t * 3 + 2].max(0.0),
            ]
        } else {
            [0.0, 0.0, 0.0]
        };
        let ndotl = (tnorm[0] * sdir[0] + tnorm[1] * sdir[1] + tnorm[2] * sdir[2]).abs().min(1.0);
        let bounce_r = em[0] * e_boost + alb[0] * scol[0] * ndotl;
        let bounce_g = em[1] * e_boost + alb[1] * scol[1] * ndotl;
        let bounce_b = em[2] * e_boost + alb[2] * scol[2] * ndotl;

        tris.push(TriPrecomp {
            v0: [x0, y0, z0],
            e1,
            e2,
            bmin: [x0.min(x1).min(x2), y0.min(y1).min(y2), z0.min(z1).min(z2)],
            bmax: [x0.max(x1).max(x2), y0.max(y1).max(y2), z0.max(z1).max(z2)],
            centroid: [
                (x0 + x1 + x2) * (1.0 / 3.0),
                (y0 + y1 + y2) * (1.0 / 3.0),
                (z0 + z1 + z2) * (1.0 / 3.0),
            ],
        });
        tri_rad.push([bounce_r, bounce_g, bounce_b]);
    }

    let tri_count = tris.len();
    if tri_count == 0 {
        return Ok(out);
    }

    // Build flat SAH BVH identically to compute_vertex_ao_native_with_limits.
    let mut order: Vec<usize> = (0..tri_count).collect();
    let mut nodes: Vec<BvhNode> = Vec::with_capacity(tri_count * 2);
    nodes.push(BvhNode {
        bmin: [0.0; 3],
        bmax: [0.0; 3],
        left_first: 0,
        tri_count: tri_count as u32,
    });

    let mut build_stack: Vec<(usize, usize, usize, usize)> = vec![(0, 0, tri_count, 0)];
    while let Some((node_idx, start, count, depth)) = build_stack.pop() {
        let mut bmin = [f32::INFINITY; 3];
        let mut bmax = [f32::NEG_INFINITY; 3];
        let mut cmin = [f32::INFINITY; 3];
        let mut cmax = [f32::NEG_INFINITY; 3];
        for &ti in &order[start..start + count] {
            let tr = &tris[ti];
            for a in 0..3 {
                bmin[a] = bmin[a].min(tr.bmin[a]);
                bmax[a] = bmax[a].max(tr.bmax[a]);
                cmin[a] = cmin[a].min(tr.centroid[a]);
                cmax[a] = cmax[a].max(tr.centroid[a]);
            }
        }
        nodes[node_idx].bmin = bmin;
        nodes[node_idx].bmax = bmax;
        if count <= LEAF_MAX_TRIS || depth >= MAX_BVH_DEPTH {
            nodes[node_idx].left_first = start as u32;
            nodes[node_idx].tri_count = count as u32;
            continue;
        }
        let mut best_axis = 0usize;
        let mut best_split = 0.0f32;
        let mut best_cost = f32::INFINITY;
        for axis in 0..3 {
            let ext = cmax[axis] - cmin[axis];
            if ext < 1e-6 {
                continue;
            }
            let inv_ext = (SAH_BINS as f32) / ext;
            let mut bin_counts = [0usize; SAH_BINS];
            let mut bin_min = [[f32::INFINITY; 3]; SAH_BINS];
            let mut bin_max = [[f32::NEG_INFINITY; 3]; SAH_BINS];
            for &ti in &order[start..start + count] {
                let tr = &tris[ti];
                let b = (((tr.centroid[axis] - cmin[axis]) * inv_ext) as usize).min(SAH_BINS - 1);
                bin_counts[b] += 1;
                for a in 0..3 {
                    bin_min[b][a] = bin_min[b][a].min(tr.bmin[a]);
                    bin_max[b][a] = bin_max[b][a].max(tr.bmax[a]);
                }
            }
            for s in 1..SAH_BINS {
                let mut lc = 0usize;
                let mut lmin = [f32::INFINITY; 3];
                let mut lmax = [f32::NEG_INFINITY; 3];
                for b in 0..s {
                    lc += bin_counts[b];
                    for a in 0..3 {
                        lmin[a] = lmin[a].min(bin_min[b][a]);
                        lmax[a] = lmax[a].max(bin_max[b][a]);
                    }
                }
                let rc = count - lc;
                if lc == 0 || rc == 0 {
                    continue;
                }
                let mut rmin = [f32::INFINITY; 3];
                let mut rmax = [f32::NEG_INFINITY; 3];
                for b in s..SAH_BINS {
                    for a in 0..3 {
                        rmin[a] = rmin[a].min(bin_min[b][a]);
                        rmax[a] = rmax[a].max(bin_max[b][a]);
                    }
                }
                let area = |mn: [f32; 3], mx: [f32; 3]| -> f32 {
                    let dx = (mx[0] - mn[0]).max(0.0);
                    let dy = (mx[1] - mn[1]).max(0.0);
                    let dz = (mx[2] - mn[2]).max(0.0);
                    dx * dy + dy * dz + dz * dx
                };
                let cost = (lc as f32) * area(lmin, lmax) + (rc as f32) * area(rmin, rmax);
                if cost < best_cost {
                    best_cost = cost;
                    best_axis = axis;
                    best_split = cmin[axis] + (s as f32) * (ext / SAH_BINS as f32);
                }
            }
        }
        let mut mid = start;
        let mut right = start + count;
        while mid < right {
            if tris[order[mid]].centroid[best_axis] < best_split {
                mid += 1;
            } else {
                right -= 1;
                order.swap(mid, right);
            }
        }
        let left_count = mid - start;
        if left_count == 0 || left_count == count {
            mid = start + count / 2;
        }
        let left_idx = nodes.len();
        nodes.push(BvhNode { bmin: [0.0; 3], bmax: [0.0; 3], left_first: 0, tri_count: 0 });
        nodes.push(BvhNode { bmin: [0.0; 3], bmax: [0.0; 3], left_first: 0, tri_count: 0 });
        nodes[node_idx].left_first = left_idx as u32;
        nodes[node_idx].tri_count = 0;
        build_stack.push((left_idx + 1, mid, start + count - mid, depth + 1));
        build_stack.push((left_idx, start, mid - start, depth + 1));
    }

    let ordered_tris: Vec<TriPrecomp> = order.iter().map(|&ti| tris[ti]).collect();
    let ordered_rad: Vec<[f32; 3]> = order.iter().map(|&ti| tri_rad[ti]).collect();

    let mut hemi_u = Vec::with_capacity(s_count);
    let mut hemi_v = Vec::with_capacity(s_count);
    for s in 0..s_count {
        hemi_u.push(halton((s + 1) as u32, 2));
        hemi_v.push(halton((s + 1) as u32, 3));
    }

    let inv_rad = 1.0 / rad;
    let inv_s = 1.0 / (s_count as f32);

    let timed_out = AtomicBool::new(false);
    let bake_irr_chunk = |start_q: usize, slice: &mut [f32]| {
        let mut trav_stack = [0usize; 64];
        let count = slice.len() / 4;
        for local_i in 0..count {
            if (local_i & 31) == 0 {
                if timed_out.load(Ordering::Relaxed) {
                    return;
                }
                if let Some(d) = deadline {
                    if Instant::now() >= d {
                        timed_out.store(true, Ordering::Relaxed);
                        return;
                    }
                }
            }
            let q = start_q + local_i;
            let px = query_pos[q * 3];
            let py = query_pos[q * 3 + 1];
            let pz = query_pos[q * 3 + 2];
            let mut nx = query_norm[q * 3];
            let mut ny = query_norm[q * 3 + 1];
            let mut nz = query_norm[q * 3 + 2];
            let nlen = (nx * nx + ny * ny + nz * nz).sqrt();
            if !px.is_finite()
                || !py.is_finite()
                || !pz.is_finite()
                || !nlen.is_finite()
                || nlen < 1e-6
            {
                continue;
            }
            nx /= nlen;
            ny /= nlen;
            nz /= nlen;

            // Duff et al. 2017 branchless ONB
            let sign = if nz >= 0.0 { 1.0f32 } else { -1.0f32 };
            let a = -1.0 / (sign + nz);
            let b = nx * ny * a;
            let b1 = [1.0 + sign * nx * nx * a, sign * b, -sign * nx];
            let b2 = [b, sign + ny * ny * a, -ny];

            let ox = px + nx * ray_bias;
            let oy = py + ny * ray_bias;
            let oz = pz + nz * ray_bias;

            let ju = ((q as f32) * 0.754877666).fract();
            let jv = ((q as f32) * 0.569840291).fract();

            let mut occ_sum = 0.0f32;
            let mut irr = [0.0f32; 3];

            for s in 0..s_count {
                let u1 = (hemi_u[s] + ju).fract();
                let u2 = (hemi_v[s] + jv).fract();
                let r = u1.sqrt();
                let phi = std::f32::consts::TAU * u2;
                let lx = r * phi.cos();
                let ly = r * phi.sin();
                let lz = (1.0 - u1).max(0.0).sqrt();

                let dx = b1[0] * lx + b2[0] * ly + nx * lz;
                let dy = b1[1] * lx + b2[1] * ly + ny * lz;
                let dz = b1[2] * lx + b2[2] * ly + nz * lz;

                let inv_x = if dx.abs() > 1e-12 { 1.0 / dx } else { 1e12 };
                let inv_y = if dy.abs() > 1e-12 { 1.0 / dy } else { 1e12 };
                let inv_z = if dz.abs() > 1e-12 { 1.0 / dz } else { 1e12 };

                let mut best_t = rad;
                let mut best_tri: Option<usize> = None;

                if ray_aabb_dist(
                    &nodes[0].bmin,
                    &nodes[0].bmax,
                    ox,
                    oy,
                    oz,
                    inv_x,
                    inv_y,
                    inv_z,
                    1e-5,
                    best_t,
                ) < best_t
                {
                    let mut sp = 0usize;
                    trav_stack[0] = 0;
                    sp += 1;
                    while sp > 0 {
                        sp -= 1;
                        let ni = trav_stack[sp];
                        let node = &nodes[ni];
                        if node.tri_count > 0 {
                            let first = node.left_first as usize;
                            let end = first + node.tri_count as usize;
                            for ti in first..end {
                                let tr = &ordered_tris[ti];
                                let px_t = dy * tr.e2[2] - dz * tr.e2[1];
                                let py_t = dz * tr.e2[0] - dx * tr.e2[2];
                                let pz_t = dx * tr.e2[1] - dy * tr.e2[0];
                                let det = tr.e1[0] * px_t + tr.e1[1] * py_t + tr.e1[2] * pz_t;
                                if det.abs() < EPS_DET {
                                    continue;
                                }
                                let inv_det = 1.0 / det;
                                let tx = ox - tr.v0[0];
                                let ty = oy - tr.v0[1];
                                let tz = oz - tr.v0[2];
                                let u = (tx * px_t + ty * py_t + tz * pz_t) * inv_det;
                                if !(0.0..=1.0).contains(&u) {
                                    continue;
                                }
                                let qx = ty * tr.e1[2] - tz * tr.e1[1];
                                let qy = tz * tr.e1[0] - tx * tr.e1[2];
                                let qz = tx * tr.e1[1] - ty * tr.e1[0];
                                let v = (dx * qx + dy * qy + dz * qz) * inv_det;
                                if v < 0.0 || u + v > 1.0 {
                                    continue;
                                }
                                let t = (tr.e2[0] * qx + tr.e2[1] * qy + tr.e2[2] * qz) * inv_det;
                                if t > 1e-5 && t < best_t {
                                    best_t = t;
                                    best_tri = Some(ti);
                                }
                            }
                        } else {
                            let li = node.left_first as usize;
                            let ri = li + 1;
                            let dl = ray_aabb_dist(
                                &nodes[li].bmin,
                                &nodes[li].bmax,
                                ox,
                                oy,
                                oz,
                                inv_x,
                                inv_y,
                                inv_z,
                                1e-5,
                                best_t,
                            );
                            let dr = ray_aabb_dist(
                                &nodes[ri].bmin,
                                &nodes[ri].bmax,
                                ox,
                                oy,
                                oz,
                                inv_x,
                                inv_y,
                                inv_z,
                                1e-5,
                                best_t,
                            );
                            if dl < best_t && dr < best_t {
                                if dl < dr {
                                    if sp + 2 <= trav_stack.len() {
                                        trav_stack[sp] = ri;
                                        trav_stack[sp + 1] = li;
                                        sp += 2;
                                    }
                                } else if sp + 2 <= trav_stack.len() {
                                    trav_stack[sp] = li;
                                    trav_stack[sp + 1] = ri;
                                    sp += 2;
                                }
                            } else if dl < best_t && sp < trav_stack.len() {
                                trav_stack[sp] = li;
                                sp += 1;
                            } else if dr < best_t && sp < trav_stack.len() {
                                trav_stack[sp] = ri;
                                sp += 1;
                            }
                        }
                    }
                }

                if let Some(hit_ti) = best_tri {
                    let ratio = best_t * inv_rad;
                    let weight = 1.0 - ratio * ratio;
                    occ_sum += weight;
                    let hr = ordered_rad[hit_ti];
                    irr[0] += hr[0] * weight * b_int;
                    irr[1] += hr[1] * weight * b_int;
                    irr[2] += hr[2] * weight * b_int;
                } else {
                    irr[0] += sky[0];
                    irr[1] += sky[1];
                    irr[2] += sky[2];
                }
            }

            slice[local_i * 4] = (1.0 - occ_sum * inv_s).clamp(0.0, 1.0);
            slice[local_i * 4 + 1] = (irr[0] * inv_s).max(0.0);
            slice[local_i * 4 + 2] = (irr[1] * inv_s).max(0.0);
            slice[local_i * 4 + 3] = (irr[2] * inv_s).max(0.0);
        }
    };

    let threads = ao_worker_threads(q_count);
    #[cfg(not(target_arch = "wasm32"))]
    if threads > 1 {
        let chunk_verts = q_count.div_ceil(threads).max(64);
        std::thread::scope(|s| {
            for (ci, chunk) in out[..q_count * 4].chunks_mut(chunk_verts * 4).enumerate() {
                let start_q = ci * chunk_verts;
                s.spawn(move || bake_irr_chunk(start_q, chunk));
            }
        });
    } else {
        bake_irr_chunk(0, &mut out[..q_count * 4]);
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = threads;
        bake_irr_chunk(0, &mut out[..q_count * 4]);
    }

    if timed_out.load(Ordering::Relaxed) {
        return Err("3D irradiance AO bake exceeded execution time ceiling".to_string());
    }

    Ok(out)
}

#[cfg(feature = "boa")]
fn native_irradiance_bake(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    let occ_pos = args.first().and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let occ_idx = args.get(1).and_then(|v| extract_u32_slice(v, context)).unwrap_or_default();
    let tri_albedo = args.get(2).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let tri_emissive = args.get(3).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let query_pos = args.get(4).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let query_norm = args.get(5).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let samples = args
        .get(6)
        .and_then(|v| v.to_number(context).ok())
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(4.0, 128.0) as u32)
        .unwrap_or(32);
    let radius = args
        .get(7)
        .and_then(|v| v.to_number(context).ok())
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(0.05, 10.0) as f32)
        .unwrap_or(0.6);
    let bias = args
        .get(8)
        .and_then(|v| v.to_number(context).ok())
        .filter(|n| n.is_finite())
        .map(|n| n as f32)
        .unwrap_or((radius * 0.01).max(0.002));
    let params = args.get(9).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let sun_dir =
        if params.len() >= 3 { [params[0], params[1], params[2]] } else { [0.45, 0.82, 0.35] };
    let sun_color =
        if params.len() >= 6 { [params[3], params[4], params[5]] } else { [1.0, 0.96, 0.88] };
    let sky_color =
        if params.len() >= 9 { [params[6], params[7], params[8]] } else { [0.45, 0.62, 0.85] };
    let bounce_intensity = params.get(9).copied().unwrap_or(0.75);
    let emissive_boost = params.get(10).copied().unwrap_or(1.0);

    let packed = compute_vertex_irradiance_native(
        &occ_pos,
        &occ_idx,
        &tri_albedo,
        &tri_emissive,
        &query_pos,
        &query_norm,
        samples,
        radius,
        bias,
        sun_dir,
        sun_color,
        sky_color,
        bounce_intensity,
        emissive_boost,
    );
    let typed = js_float32_array_from_slice(&packed, context)?;
    Ok(JsValue::from(typed))
}

/// Parameters for cross-mesh coplanar AO welding and per-mesh Laplacian smoothing.
#[derive(Debug, Clone, Copy)]
pub struct AoWeldSmoothParams {
    /// Average RGB vertex colors across vertices sharing quantized world position + normal.
    pub weld_coplanar: bool,
    /// Number of symmetric triangle-edge Laplacian smooth passes (`0..=16`).
    pub smooth_passes: u32,
    /// Retention weight on each vertex's own color per smooth pass (`0..=1`, default `0.55`).
    pub self_weight: f64,
    /// World-position quantization multiplier (default `50.0` → 2 cm grid).
    pub pos_scale: f64,
    /// Unit-normal quantization multiplier (default `4.0` → keeps 90° corners crisp).
    pub norm_scale: f64,
    /// Minimum vertex count for a mesh to receive Laplacian smoothing (default `9`).
    pub min_verts: usize,
    /// Maximum vertex count for a mesh to receive Laplacian smoothing (`0` = uncapped, default `8000`).
    pub max_verts: usize,
}

impl Default for AoWeldSmoothParams {
    fn default() -> Self {
        Self {
            weld_coplanar: true,
            smooth_passes: 1,
            self_weight: 0.55,
            pos_scale: 50.0,
            norm_scale: 4.0,
            min_verts: 9,
            max_verts: 8000,
        }
    }
}

impl AoWeldSmoothParams {
    /// Decodes `[weldCoplanar, smoothPasses, selfWeight, posScale, normScale, minVerts, maxVerts]`.
    pub fn from_f32_slice(p: &[f32]) -> Self {
        let def = Self::default();
        let fin = |i: usize, fb: f64| -> f64 {
            p.get(i).map(|&v| v as f64).filter(|v| v.is_finite()).unwrap_or(fb)
        };
        Self {
            weld_coplanar: fin(0, if def.weld_coplanar { 1.0 } else { 0.0 }) != 0.0,
            smooth_passes: fin(1, def.smooth_passes as f64).round().clamp(0.0, 16.0) as u32,
            self_weight: fin(2, def.self_weight).clamp(0.0, 1.0),
            pos_scale: fin(3, def.pos_scale).clamp(0.1, 10_000.0),
            norm_scale: fin(4, def.norm_scale).clamp(0.5, 1000.0),
            min_verts: fin(5, def.min_verts as f64).round().max(0.0) as usize,
            max_verts: fin(6, def.max_verts as f64).round().max(0.0) as usize,
        }
    }
}

/// Matches JS `Math.round(x)` (`floor(x + 0.5)`), including negative half-integers.
#[inline]
fn js_round_i32(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    (x + 0.5).floor().clamp(i32::MIN as f64, i32::MAX as f64) as i32
}

/// Welds vertex colors across coplanar same-normal vertices (eliminating seams between adjacent
/// wall/header/pier meshes while preserving 90° corners) and runs symmetric per-mesh triangle-edge
/// Laplacian smoothing, followed by a post-smooth re-weld when both are enabled.
///
/// Works identically for grayscale vertex AO and 3-channel RGB indirect irradiance.
/// `mesh_counts` holds interleaved `[vertCount, idxCount]` pairs referencing `local_idx`
/// (mesh-local triangle indices; `idxCount == 0` skips smoothing for that mesh while still
/// participating in coplanar welding).
pub fn weld_and_smooth_ao_native(
    w_pos: &[f32],
    w_norm: &[f32],
    colors: &[f32],
    local_idx: &[u32],
    mesh_counts: &[u32],
    params: &AoWeldSmoothParams,
) -> Vec<f32> {
    let total_verts = (w_pos.len() / 3).min(w_norm.len() / 3).min(colors.len() / 3);
    if total_verts == 0 {
        return Vec::new();
    }
    let n3 = total_verts * 3;
    let mut out = colors[..n3].to_vec();
    if !params.weld_coplanar && params.smooth_passes == 0 {
        return out;
    }

    // Build quantized (worldPos, worldNorm) weld equivalence classes once so the optional
    // post-smooth weld pass is a linear array sweep with zero HashMap lookups.
    let mut slot_of: Vec<u32> = Vec::new();
    let mut slots: Vec<(f64, f64, f64, u32)> = Vec::new();
    let mut any_welded = false;
    if params.weld_coplanar {
        let mut map: std::collections::HashMap<[i32; 6], u32> =
            std::collections::HashMap::with_capacity(total_verts);
        slot_of.resize(total_verts, 0);
        let ps = params.pos_scale;
        let ns = params.norm_scale;
        for v in 0..total_verts {
            let b = v * 3;
            let key = [
                js_round_i32(w_pos[b] as f64 * ps),
                js_round_i32(w_pos[b + 1] as f64 * ps),
                js_round_i32(w_pos[b + 2] as f64 * ps),
                js_round_i32(w_norm[b] as f64 * ns),
                js_round_i32(w_norm[b + 1] as f64 * ns),
                js_round_i32(w_norm[b + 2] as f64 * ns),
            ];
            let sid = match map.entry(key) {
                std::collections::hash_map::Entry::Occupied(e) => {
                    let id = *e.get();
                    let s = &mut slots[id as usize];
                    s.0 += out[b] as f64;
                    s.1 += out[b + 1] as f64;
                    s.2 += out[b + 2] as f64;
                    s.3 += 1;
                    any_welded = true;
                    id
                }
                std::collections::hash_map::Entry::Vacant(e) => {
                    let id = slots.len() as u32;
                    e.insert(id);
                    slots.push((out[b] as f64, out[b + 1] as f64, out[b + 2] as f64, 1));
                    id
                }
            };
            slot_of[v] = sid;
        }
        if any_welded {
            for v in 0..total_verts {
                let s = slots[slot_of[v] as usize];
                if s.3 > 1 {
                    let inv = 1.0 / (s.3 as f64);
                    let b = v * 3;
                    out[b] = (s.0 * inv) as f32;
                    out[b + 1] = (s.1 * inv) as f32;
                    out[b + 2] = (s.2 * inv) as f32;
                }
            }
        }
    }

    if params.smooth_passes > 0 && local_idx.len() >= 3 && mesh_counts.len() >= 2 {
        let self_w = params.self_weight;
        let nbr_w = 1.0 - self_w;
        let mut sum: Vec<[f64; 3]> = Vec::new();
        let mut cnt: Vec<u32> = Vec::new();
        let pairs = mesh_counts.as_chunks::<2>().0;
        for _pass in 0..params.smooth_passes {
            let mut v_off = 0usize;
            let mut i_off = 0usize;
            for &[vc_u, ic_u] in pairs {
                let vc = (vc_u as usize).min(total_verts.saturating_sub(v_off));
                let ic = (ic_u as usize).min(local_idx.len().saturating_sub(i_off));
                if ic >= 3
                    && vc >= params.min_verts
                    && (params.max_verts == 0 || vc <= params.max_verts)
                {
                    if sum.len() < vc {
                        sum.resize(vc, [0.0; 3]);
                        cnt.resize(vc, 0);
                    }
                    sum[..vc].fill([0.0; 3]);
                    cnt[..vc].fill(0);
                    let base3 = v_off * 3;
                    let tris = local_idx[i_off..i_off + ic].as_chunks::<3>().0;
                    let mut add_edge = |a: usize, b: usize| {
                        let ba = base3 + a * 3;
                        let bb = base3 + b * 3;
                        sum[a][0] += out[bb] as f64;
                        sum[a][1] += out[bb + 1] as f64;
                        sum[a][2] += out[bb + 2] as f64;
                        cnt[a] += 1;
                        sum[b][0] += out[ba] as f64;
                        sum[b][1] += out[ba + 1] as f64;
                        sum[b][2] += out[ba + 2] as f64;
                        cnt[b] += 1;
                    };
                    for &[a_u, b_u, c_u] in tris {
                        let (a, b, c) = (a_u as usize, b_u as usize, c_u as usize);
                        if a < vc && b < vc && c < vc {
                            add_edge(a, b);
                            add_edge(b, c);
                            add_edge(c, a);
                        }
                    }
                    for v in 0..vc {
                        let c = cnt[v];
                        if c == 0 {
                            continue;
                        }
                        let inv = 1.0 / (c as f64);
                        let bv = base3 + v * 3;
                        out[bv] = (self_w * (out[bv] as f64) + nbr_w * (sum[v][0] * inv)) as f32;
                        out[bv + 1] =
                            (self_w * (out[bv + 1] as f64) + nbr_w * (sum[v][1] * inv)) as f32;
                        out[bv + 2] =
                            (self_w * (out[bv + 2] as f64) + nbr_w * (sum[v][2] * inv)) as f32;
                    }
                }
                v_off += vc;
                i_off += ic;
            }
        }

        // Re-weld coplanar seams after smoothing.
        if any_welded {
            for s in &mut slots {
                s.0 = 0.0;
                s.1 = 0.0;
                s.2 = 0.0;
            }
            for v in 0..total_verts {
                let s = &mut slots[slot_of[v] as usize];
                if s.3 > 1 {
                    let b = v * 3;
                    s.0 += out[b] as f64;
                    s.1 += out[b + 1] as f64;
                    s.2 += out[b + 2] as f64;
                }
            }
            for v in 0..total_verts {
                let s = slots[slot_of[v] as usize];
                if s.3 > 1 {
                    let inv = 1.0 / (s.3 as f64);
                    let b = v * 3;
                    out[b] = (s.0 * inv) as f32;
                    out[b + 1] = (s.1 * inv) as f32;
                    out[b + 2] = (s.2 * inv) as f32;
                }
            }
        }
    }

    out
}

#[cfg(feature = "boa")]
fn native_ao_weld_smooth(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    let lim = active_limits();
    let w_pos = args.first().and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let w_norm = args.get(1).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let colors = args.get(2).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let local_idx = args.get(3).and_then(|v| extract_u32_slice(v, context)).unwrap_or_default();
    let mesh_counts = args.get(4).and_then(|v| extract_u32_slice(v, context)).unwrap_or_default();
    let params_raw = args.get(5).and_then(|v| extract_f32_slice(v, context)).unwrap_or_default();
    let total_verts = (w_pos.len() / 3).min(w_norm.len() / 3).min(colors.len() / 3);
    if total_verts == 0
        || total_verts > lim.max_vertices
        || local_idx.len() > lim.max_indices
        || mesh_counts.len() > lim.max_vertices.saturating_mul(2)
    {
        return js_float32_array_from_slice(&[], context).map(JsValue::from);
    }
    let params = AoWeldSmoothParams::from_f32_slice(&params_raw);
    let out =
        weld_and_smooth_ao_native(&w_pos, &w_norm, &colors, &local_idx, &mesh_counts, &params);
    js_float32_array_from_slice(&out, context).map(JsValue::from)
}

/// Registers `__three_live_native_ao_bake__`, `__three_live_native_ao_weld_smooth__`, and
/// `__three_live_native_irradiance_bake__` on the Boa global object.
#[cfg(feature = "boa")]
pub fn register_native_ao_callables(context: &mut Context) -> JsResult<()> {
    context.register_global_builtin_callable(
        js_string!("__three_live_native_ao_bake__"),
        7,
        NativeFunction::from_fn_ptr(native_ao_bake),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_ao_weld_smooth__"),
        6,
        NativeFunction::from_fn_ptr(native_ao_weld_smooth),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_irradiance_bake__"),
        10,
        NativeFunction::from_fn_ptr(native_irradiance_bake),
    )?;
    Ok(())
}

#[cfg(feature = "boa")]
mod deferred_ao {
    use super::*;

    /// Deferred native Rust AO request recorded by `--engine node` when a script invokes
    /// `THREE.AOBaker.bake(scene, options)`. Runs in parallel across CPU cores in Rust without
    /// exposing any host-realm JS functions inside `node:vm`.
    #[derive(Debug, Clone)]
    pub struct DeferredNativeAoRequest {
        pub samples: u32,
        pub radius: f32,
        pub intensity: f32,
        pub bias: f32,
        pub bounce: bool,
        pub bounce_intensity: f32,
        pub sun_dir: [f32; 3],
        pub sun_color: [f32; 3],
        pub sky_color: [f32; 3],
        pub emissive_boost: f32,
        pub max_triangles: Option<usize>,
        pub weld_smooth: Option<AoWeldSmoothParams>,
    }

    impl DeferredNativeAoRequest {
        pub fn from_json(val: &Value) -> Option<Self> {
            let obj = val.as_object()?;
            let num = |k: &str, fb: f32| -> f32 {
                obj.get(k)
                    .and_then(Value::as_f64)
                    .map(|v| v as f32)
                    .filter(|v| v.is_finite())
                    .unwrap_or(fb)
            };
            let vec3 = |k: &str, fb: [f32; 3]| -> [f32; 3] {
                let Some(arr) = obj.get(k).and_then(Value::as_array) else {
                    return fb;
                };
                if arr.len() < 3 {
                    return fb;
                }
                [
                    arr[0].as_f64().map(|v| v as f32).filter(|v| v.is_finite()).unwrap_or(fb[0]),
                    arr[1].as_f64().map(|v| v as f32).filter(|v| v.is_finite()).unwrap_or(fb[1]),
                    arr[2].as_f64().map(|v| v as f32).filter(|v| v.is_finite()).unwrap_or(fb[2]),
                ]
            };
            let samples = (num("samples", 32.0).round() as i64).clamp(4, 128) as u32;
            let radius = num("radius", 0.6).clamp(0.05, 10.0);
            let intensity = num("intensity", 1.0).clamp(0.0, 2.0);
            let bias = num("bias", (radius * 0.01).max(0.002)).clamp(1e-5, radius * 0.25);
            let bounce = obj.get("bounce").and_then(Value::as_bool).unwrap_or(false);
            let bounce_intensity = num("bounceIntensity", 0.75).clamp(0.0, 2.0);
            let emissive_boost = num("emissiveBoost", 1.0).clamp(0.0, 4.0);
            let max_triangles = obj
                .get("maxTriangles")
                .and_then(Value::as_u64)
                .filter(|&n| n >= 1)
                .map(|n| (n as usize).min(MAX_TRUSTED_BVH_TRIANGLES));
            let weld_coplanar = obj.get("weldCoplanar").and_then(Value::as_bool).unwrap_or(false);
            let smooth_passes = (num("smoothPasses", 0.0).round() as i64).clamp(0, 16) as u32;
            let weld_smooth = if weld_coplanar || smooth_passes > 0 {
                Some(AoWeldSmoothParams::from_f32_slice(&[
                    if weld_coplanar { 1.0 } else { 0.0 },
                    smooth_passes as f32,
                    num("smoothSelfWeight", 0.55),
                    num("weldPosScale", 50.0),
                    num("weldNormScale", 4.0),
                    num("smoothMinVerts", 9.0),
                    num("smoothMaxVerts", 8000.0),
                ]))
            } else {
                None
            };
            Some(Self {
                samples,
                radius,
                intensity,
                bias,
                bounce,
                bounce_intensity,
                sun_dir: vec3("sunDirection", [0.45, 0.82, 0.35]),
                sun_color: vec3("sunColor", [1.0, 0.96, 0.88]),
                sky_color: vec3("skyColor", [0.45, 0.62, 0.85]),
                emissive_boost,
                max_triangles,
                weld_smooth,
            })
        }
    }

    #[inline]
    fn transform_normal_mat4(m: &[f32; 16], n: [f32; 3]) -> [f32; 3] {
        let c0 = [m[0], m[1], m[2]];
        let c1 = [m[4], m[5], m[6]];
        let c2 = [m[8], m[9], m[10]];
        let k0 = [
            c1[1] * c2[2] - c1[2] * c2[1],
            c1[2] * c2[0] - c1[0] * c2[2],
            c1[0] * c2[1] - c1[1] * c2[0],
        ];
        let k1 = [
            c2[1] * c0[2] - c2[2] * c0[1],
            c2[2] * c0[0] - c2[0] * c0[2],
            c2[0] * c0[1] - c2[1] * c0[0],
        ];
        let k2 = [
            c0[1] * c1[2] - c0[2] * c1[1],
            c0[2] * c1[0] - c0[0] * c1[2],
            c0[0] * c1[1] - c0[1] * c1[0],
        ];
        let det = c0[0] * k0[0] + c0[1] * k0[1] + c0[2] * k0[2];
        let sign = if det < 0.0 { -1.0f32 } else { 1.0f32 };
        let nx = (k0[0] * n[0] + k1[0] * n[1] + k2[0] * n[2]) * sign;
        let ny = (k0[1] * n[0] + k1[1] * n[1] + k2[1] * n[2]) * sign;
        let nz = (k0[2] * n[0] + k1[2] * n[1] + k2[2] * n[2]) * sign;
        let len = (nx * nx + ny * ny + nz * nz).sqrt();
        if len > 1e-8 && len.is_finite() {
            [nx / len, ny / len, nz / len]
        } else {
            [0.0, 1.0, 0.0]
        }
    }

    fn compute_fallback_vertex_normals(pos: &[[f32; 3]], idx: &[u32]) -> Vec<[f32; 3]> {
        let mut acc = vec![[0.0f32; 3]; pos.len()];
        for tri in idx.chunks_exact(3) {
            let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
            if i0 >= pos.len() || i1 >= pos.len() || i2 >= pos.len() {
                continue;
            }
            let a = pos[i0];
            let b = pos[i1];
            let c = pos[i2];
            let e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let nx = e1[1] * e2[2] - e1[2] * e2[1];
            let ny = e1[2] * e2[0] - e1[0] * e2[2];
            let nz = e1[0] * e2[1] - e1[1] * e2[0];
            for vi in [i0, i1, i2] {
                acc[vi][0] += nx;
                acc[vi][1] += ny;
                acc[vi][2] += nz;
            }
        }
        for n in &mut acc {
            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            if len > 1e-8 && len.is_finite() {
                n[0] /= len;
                n[1] /= len;
                n[2] /= len;
            } else {
                *n = [0.0, 1.0, 0.0];
            }
        }
        acc
    }

    /// Applies a deferred native Rust parallel BVH AO / 1-bounce irradiance bake directly onto
    /// a decoded `SceneGraph` (used by `--engine node` `execute` / `execute_time_series`).
    pub fn bake_scene_graph_ao_parallel(
        scene: &mut SceneGraph,
        req: &DeferredNativeAoRequest,
        ao_targets: &[bool],
        lim: CompilerLimits,
        deadline: Option<Instant>,
    ) -> Result<(), String> {
        if !ao_targets.iter().any(|&b| b) {
            return Ok(());
        }
        let world_matrices = crate::spatial_lint::compute_node_world_matrices(scene);
        let mut seen_meshes = std::collections::HashSet::new();

        struct TargetMeshSpan {
            mesh_idx: usize,
            vert_offset: usize,
            vert_count: usize,
        }

        let max_tris = req
            .max_triangles
            .unwrap_or(lim.max_indices / 3)
            .min(lim.max_indices / 3)
            .min(MAX_TRUSTED_BVH_TRIANGLES);
        let max_verts = lim.max_vertices;

        let mut targets: Vec<TargetMeshSpan> = Vec::new();
        let mut all_pos: Vec<f32> = Vec::new();
        let mut all_norm: Vec<f32> = Vec::new();
        let mut all_idx: Vec<u32> = Vec::new();
        let mut tri_albedo: Vec<f32> = Vec::new();
        let mut tri_emissive: Vec<f32> = Vec::new();

        for (ni, node) in scene.nodes.iter().enumerate() {
            if !ao_targets.get(ni).copied().unwrap_or(false) {
                continue;
            }
            let Some(mi) = node.mesh else {
                continue;
            };
            if !seen_meshes.insert(mi) {
                continue;
            }
            let Some(mesh) = scene.meshes.get(mi) else {
                continue;
            };
            let vc = mesh.positions.len();
            if vc == 0 || (all_pos.len() / 3).saturating_add(vc) > max_verts {
                continue;
            }
            let world = world_matrices.get(ni).copied().unwrap_or([
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
            ]);
            let local_idx: Vec<u32> = if mesh.indices.is_empty() {
                (0..vc as u32).collect()
            } else {
                mesh.indices.clone()
            };
            if local_idx.len() < 3 {
                continue;
            }
            let fallback_norms;
            let norms: &[[f32; 3]] = if mesh.normals.len() >= vc {
                &mesh.normals[..vc]
            } else {
                fallback_norms = compute_fallback_vertex_normals(&mesh.positions, &local_idx);
                &fallback_norms
            };

            let vert_offset = all_pos.len() / 3;
            all_pos.reserve(vc * 3);
            all_norm.reserve(vc * 3);
            for vi in 0..vc {
                let wp = crate::spatial_lint::mat4_transform_point(&world, mesh.positions[vi]);
                let wn = transform_normal_mat4(&world, norms[vi]);
                all_pos.extend_from_slice(&wp);
                all_norm.extend_from_slice(&wn);
            }
            let tri_count = local_idx.len() / 3;
            for t in 0..tri_count {
                if all_idx.len() / 3 >= max_tris {
                    break;
                }
                let i0 = local_idx[t * 3] as usize;
                let i1 = local_idx[t * 3 + 1] as usize;
                let i2 = local_idx[t * 3 + 2] as usize;
                if i0 < vc && i1 < vc && i2 < vc {
                    all_idx.push((vert_offset + i0) as u32);
                    all_idx.push((vert_offset + i1) as u32);
                    all_idx.push((vert_offset + i2) as u32);
                    if req.bounce {
                        let tri_start = t * 3;
                        let mat_idx = mesh
                            .groups
                            .iter()
                            .find(|g| tri_start >= g.start && tri_start < g.start + g.count)
                            .and_then(|g| g.material_index)
                            .or(mesh.material_index);
                        let (alb, em) = mat_idx
                            .and_then(|idx| scene.materials.get(idx))
                            .map(|m| {
                                (
                                    [m.base_color[0], m.base_color[1], m.base_color[2]],
                                    m.emissive_factor,
                                )
                            })
                            .unwrap_or(([0.8, 0.8, 0.8], [0.0, 0.0, 0.0]));
                        tri_albedo.extend_from_slice(&alb);
                        tri_emissive.extend_from_slice(&em);
                    }
                }
            }
            targets.push(TargetMeshSpan { mesh_idx: mi, vert_offset, vert_count: vc });
        }

        if targets.is_empty() || all_idx.len() < 3 {
            return Ok(());
        }

        if req.bounce {
            let packed = compute_vertex_irradiance_native_with_deadline(
                &all_pos,
                &all_idx,
                &tri_albedo,
                &tri_emissive,
                &all_pos,
                &all_norm,
                req.samples,
                req.radius,
                req.bias,
                req.sun_dir,
                req.sun_color,
                req.sky_color,
                req.bounce_intensity,
                req.emissive_boost,
                max_tris,
                max_verts,
                deadline,
            )?;
            for span in &targets {
                let mesh = &mut scene.meshes[span.mesh_idx];
                let has_base = mesh.colors.len() >= span.vert_count;
                let mut baked = Vec::with_capacity(span.vert_count);
                for i in 0..span.vert_count {
                    let q = span.vert_offset + i;
                    let raw_ao = packed.get(q * 4).copied().unwrap_or(1.0);
                    let f = (1.0 - req.intensity * (1.0 - raw_ao)).clamp(0.0, 1.0);
                    let ir = packed.get(q * 4 + 1).copied().unwrap_or(0.0);
                    let ig = packed.get(q * 4 + 2).copied().unwrap_or(0.0);
                    let ib = packed.get(q * 4 + 3).copied().unwrap_or(0.0);
                    let cr = (f * 0.5 + ir).clamp(0.04, 1.0);
                    let cg = (f * 0.5 + ig).clamp(0.04, 1.0);
                    let cb = (f * 0.5 + ib).clamp(0.04, 1.0);
                    if has_base {
                        let base = mesh.colors[i];
                        baked.push([
                            (base[0] * cr).min(1.0),
                            (base[1] * cg).min(1.0),
                            (base[2] * cb).min(1.0),
                        ]);
                    } else {
                        baked.push([cr, cg, cb]);
                    }
                }
                mesh.colors = baked;
            }
        } else {
            let ao = compute_vertex_ao_native_with_deadline(
                &all_pos,
                &all_idx,
                &all_pos,
                &all_norm,
                req.samples,
                req.radius,
                req.bias,
                max_tris,
                max_verts,
                deadline,
            )?;
            for span in &targets {
                let mesh = &mut scene.meshes[span.mesh_idx];
                let has_base = mesh.colors.len() >= span.vert_count;
                let mut baked = Vec::with_capacity(span.vert_count);
                for i in 0..span.vert_count {
                    let raw_ao = ao.get(span.vert_offset + i).copied().unwrap_or(1.0);
                    let f = (1.0 - req.intensity * (1.0 - raw_ao)).clamp(0.0, 1.0);
                    if has_base {
                        let base = mesh.colors[i];
                        baked.push([base[0] * f, base[1] * f, base[2] * f]);
                    } else {
                        baked.push([f, f, f]);
                    }
                }
                mesh.colors = baked;
            }
        }
        if let Some(ws_params) = &req.weld_smooth {
            let mut flat_col = Vec::with_capacity(all_pos.len());
            let mut local_indices = Vec::new();
            let mut mesh_counts = Vec::with_capacity(targets.len() * 2);
            for span in &targets {
                let mesh = &scene.meshes[span.mesh_idx];
                for c in &mesh.colors[..span.vert_count] {
                    flat_col.extend_from_slice(c);
                }
                mesh_counts.push(span.vert_count as u32);
                mesh_counts.push(mesh.indices.len() as u32);
                local_indices.extend_from_slice(&mesh.indices);
            }
            let smoothed = weld_and_smooth_ao_native(
                &all_pos,
                &all_norm,
                &flat_col,
                &local_indices,
                &mesh_counts,
                ws_params,
            );
            for span in &targets {
                let mesh = &mut scene.meshes[span.mesh_idx];
                let b0 = span.vert_offset * 3;
                for i in 0..span.vert_count {
                    let b = b0 + i * 3;
                    mesh.colors[i] = [smoothed[b], smoothed[b + 1], smoothed[b + 2]];
                }
            }
        }
        Ok(())
    }

    fn gltf_node_local_mat4(node: &Value) -> [f32; 16] {
        if let Some(arr) = node.get("matrix").and_then(Value::as_array) {
            if arr.len() == 16 {
                let mut m = [0.0f32; 16];
                for (i, slot) in m.iter_mut().enumerate() {
                    *slot = arr[i].as_f64().unwrap_or(if i % 5 == 0 { 1.0 } else { 0.0 }) as f32;
                }
                return m;
            }
        }
        let read_arr = |k: &str, def: &[f32]| -> Vec<f32> {
            let mut out = def.to_vec();
            if let Some(a) = node.get(k).and_then(Value::as_array) {
                for (i, slot) in out.iter_mut().enumerate() {
                    if let Some(v) = a.get(i).and_then(Value::as_f64) {
                        if v.is_finite() {
                            *slot = v as f32;
                        }
                    }
                }
            }
            out
        };
        let t = read_arr("translation", &[0.0, 0.0, 0.0]);
        let r = read_arr("rotation", &[0.0, 0.0, 0.0, 1.0]);
        let s = read_arr("scale", &[1.0, 1.0, 1.0]);
        crate::spatial_lint::mat4_from_trs(
            [t[0], t[1], t[2]],
            [r[0], r[1], r[2], r[3]],
            [s[0], s[1], s[2]],
        )
    }

    fn read_gltf_accessor_f32_vec3(
        gltf: &Value,
        bin: &[u8],
        acc_idx: usize,
        max_elems: usize,
        allow_quantized: bool,
    ) -> Option<Vec<[f32; 3]>> {
        let acc = gltf.get("accessors")?.as_array()?.get(acc_idx)?;
        if acc.get("type")?.as_str()? != "VEC3" {
            return None;
        }
        let comp = acc.get("componentType")?.as_u64()?;
        let normalized = acc.get("normalized").and_then(Value::as_bool).unwrap_or(false);
        let elem_bytes = match comp {
            5126 => 12usize,
            5120 | 5121 if allow_quantized => 3usize,
            5122 | 5123 if allow_quantized => 6usize,
            5125 if allow_quantized => 12usize,
            _ => return None,
        };
        let count = usize::try_from(acc.get("count")?.as_u64()?).ok()?;
        if count > max_elems {
            return None;
        }
        if count == 0 {
            return Some(Vec::new());
        }
        let bv_idx = usize::try_from(acc.get("bufferView")?.as_u64()?).ok()?;
        let bv = gltf.get("bufferViews")?.as_array()?.get(bv_idx)?;
        if bv.get("extensions").is_some_and(|e| {
            e.get("EXT_meshopt_compression").is_some() || e.get("KHR_meshopt_compression").is_some()
        }) {
            return None;
        }
        let bv_off =
            usize::try_from(bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
        let bv_len = usize::try_from(bv.get("byteLength")?.as_u64()?).ok()?;
        if bv_off.checked_add(bv_len)? > bin.len() {
            return None;
        }
        let acc_off =
            usize::try_from(acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0)).ok()?;
        let stride = usize::try_from(
            bv.get("byteStride").and_then(Value::as_u64).unwrap_or(elem_bytes as u64),
        )
        .ok()?;
        if stride < elem_bytes {
            return None;
        }
        let rel_end =
            acc_off.checked_add((count - 1).checked_mul(stride)?)?.checked_add(elem_bytes)?;
        if rel_end > bv_len {
            return None;
        }
        let start = bv_off.checked_add(acc_off)?;
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let off = start + i * stride;
            let xyz = match comp {
                5126 => [
                    f32::from_le_bytes(bin[off..off + 4].try_into().ok()?),
                    f32::from_le_bytes(bin[off + 4..off + 8].try_into().ok()?),
                    f32::from_le_bytes(bin[off + 8..off + 12].try_into().ok()?),
                ],
                5125 => [
                    crate::glb::denormalize_accessor_value(
                        u32::from_le_bytes(bin[off..off + 4].try_into().ok()?) as f64,
                        5125,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        u32::from_le_bytes(bin[off + 4..off + 8].try_into().ok()?) as f64,
                        5125,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        u32::from_le_bytes(bin[off + 8..off + 12].try_into().ok()?) as f64,
                        5125,
                        normalized,
                    ) as f32,
                ],
                5120 => [
                    crate::glb::denormalize_accessor_value(
                        (bin[off] as i8) as f64,
                        5120,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        (bin[off + 1] as i8) as f64,
                        5120,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        (bin[off + 2] as i8) as f64,
                        5120,
                        normalized,
                    ) as f32,
                ],
                5121 => [
                    crate::glb::denormalize_accessor_value(bin[off] as f64, 5121, normalized)
                        as f32,
                    crate::glb::denormalize_accessor_value(bin[off + 1] as f64, 5121, normalized)
                        as f32,
                    crate::glb::denormalize_accessor_value(bin[off + 2] as f64, 5121, normalized)
                        as f32,
                ],
                5122 => [
                    crate::glb::denormalize_accessor_value(
                        i16::from_le_bytes([bin[off], bin[off + 1]]) as f64,
                        5122,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        i16::from_le_bytes([bin[off + 2], bin[off + 3]]) as f64,
                        5122,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        i16::from_le_bytes([bin[off + 4], bin[off + 5]]) as f64,
                        5122,
                        normalized,
                    ) as f32,
                ],
                5123 => [
                    crate::glb::denormalize_accessor_value(
                        u16::from_le_bytes([bin[off], bin[off + 1]]) as f64,
                        5123,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        u16::from_le_bytes([bin[off + 2], bin[off + 3]]) as f64,
                        5123,
                        normalized,
                    ) as f32,
                    crate::glb::denormalize_accessor_value(
                        u16::from_le_bytes([bin[off + 4], bin[off + 5]]) as f64,
                        5123,
                        normalized,
                    ) as f32,
                ],
                _ => return None,
            };
            out.push(xyz);
        }
        Some(out)
    }

    fn read_gltf_accessor_indices(
        gltf: &Value,
        bin: &[u8],
        acc_idx: usize,
        max_elems: usize,
    ) -> Option<Vec<u32>> {
        let acc = gltf.get("accessors")?.as_array()?.get(acc_idx)?;
        let comp = acc.get("componentType")?.as_u64()?;
        let count = acc.get("count")?.as_u64()? as usize;
        if count > max_elems {
            return None;
        }
        if count == 0 {
            return Some(Vec::new());
        }
        let bv_idx = acc.get("bufferView")?.as_u64()? as usize;
        let bv = gltf.get("bufferViews")?.as_array()?.get(bv_idx)?;
        let bv_off = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let acc_off = acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let elem = match comp {
            5121 => 1usize,
            5123 => 2usize,
            5125 => 4usize,
            _ => return None,
        };
        let stride = bv.get("byteStride").and_then(Value::as_u64).unwrap_or(elem as u64) as usize;
        if stride < elem {
            return None;
        }
        let start = bv_off.checked_add(acc_off)?;
        let last_end = start.checked_add((count - 1).checked_mul(stride)?)?.checked_add(elem)?;
        if last_end > bin.len() {
            return None;
        }
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let off = start + i * stride;
            let v = match comp {
                5121 => bin[off] as u32,
                5123 => u16::from_le_bytes([bin[off], bin[off + 1]]) as u32,
                5125 => u32::from_le_bytes(bin[off..off + 4].try_into().ok()?),
                _ => return None,
            };
            out.push(v);
        }
        Some(out)
    }

    /// Applies a deferred native Rust parallel BVH AO / 1-bounce irradiance bake directly onto
    /// a GLB binary's `COLOR_0` accessors in-place (used by `--engine node` `compile_glb`) and
    /// strips temporary `extras.__tlAOTarget` flags.
    pub fn bake_glb_ao_parallel(
        glb: Vec<u8>,
        req: &DeferredNativeAoRequest,
        max_tris: usize,
        max_verts: usize,
        deadline: Option<Instant>,
    ) -> Result<Vec<u8>, String> {
        if glb.len() < 20 || &glb[0..4] != b"glTF" {
            return Ok(glb);
        }
        let json_len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
        if &glb[16..20] != b"JSON" || 20 + json_len > glb.len() {
            return Ok(glb);
        }
        let mut gltf: Value = serde_json::from_slice(&glb[20..20 + json_len])
            .map_err(|e| format!("Failed to parse GLB JSON for deferred native AO: {}", e))?;
        let bin_hdr = 20 + json_len;
        if bin_hdr + 8 > glb.len() || &glb[bin_hdr + 4..bin_hdr + 8] != b"BIN\0" {
            return Ok(glb);
        }
        let bin_len = u32::from_le_bytes(glb[bin_hdr..bin_hdr + 4].try_into().unwrap()) as usize;
        let bin_start = bin_hdr + 8;
        let bin_end = (bin_start + bin_len).min(glb.len());
        let mut bin = glb[bin_start..bin_end].to_vec();

        let node_count = gltf.get("nodes").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
        if node_count == 0 {
            return Ok(glb);
        }

        // Compute world matrices across glTF scene node hierarchy.
        let ident =
            [1.0f32, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
        let mut world_mats = vec![ident; node_count];
        let mut visited = vec![false; node_count];
        let mut stack: Vec<(usize, [f32; 16])> = Vec::new();
        let default_scene = gltf.get("scene").and_then(Value::as_u64).unwrap_or(0) as usize;
        if let Some(roots) = gltf
            .get("scenes")
            .and_then(Value::as_array)
            .and_then(|s| s.get(default_scene))
            .and_then(|s| s.get("nodes"))
            .and_then(Value::as_array)
        {
            for r in roots {
                if let Some(ri) = r.as_u64().map(|v| v as usize).filter(|&i| i < node_count) {
                    stack.push((ri, ident));
                }
            }
        }
        if let Some(nodes_arr) = gltf.get("nodes").and_then(Value::as_array) {
            while let Some((ni, parent_m)) = stack.pop() {
                if visited[ni] {
                    continue;
                }
                visited[ni] = true;
                let local = gltf_node_local_mat4(&nodes_arr[ni]);
                let wm = crate::spatial_lint::mat4_mul(&parent_m, &local);
                world_mats[ni] = wm;
                if let Some(children) = nodes_arr[ni].get("children").and_then(Value::as_array) {
                    for c in children {
                        if let Some(ci) = c.as_u64().map(|v| v as usize).filter(|&i| i < node_count)
                        {
                            stack.push((ci, wm));
                        }
                    }
                }
            }
            // Fallback for any disconnected nodes.
            for ni in 0..node_count {
                if !visited[ni] {
                    world_mats[ni] = gltf_node_local_mat4(&nodes_arr[ni]);
                }
            }
        }

        // Collect target nodes and strip internal `__tlAOTarget` extras marker.
        let mut target_nodes: Vec<(usize, usize)> = Vec::new();
        let mut stripped_any = false;
        if let Some(nodes_arr) = gltf.get_mut("nodes").and_then(Value::as_array_mut) {
            for (ni, node) in nodes_arr.iter_mut().enumerate() {
                let mut is_target = false;
                if let Some(extras) = node.get_mut("extras").and_then(Value::as_object_mut) {
                    if let Some(v) = extras.remove("__tlAOTarget") {
                        stripped_any = true;
                        is_target = v.as_i64() == Some(1)
                            || v.as_u64() == Some(1)
                            || v.as_bool() == Some(true);
                    }
                }
                if node
                    .get("extras")
                    .and_then(Value::as_object)
                    .map(|o| o.is_empty())
                    .unwrap_or(false)
                {
                    if let Some(obj) = node.as_object_mut() {
                        obj.remove("extras");
                    }
                }
                if is_target {
                    if let Some(mi) = node.get("mesh").and_then(Value::as_u64).map(|v| v as usize) {
                        target_nodes.push((ni, mi));
                    }
                }
            }
        }
        if let Some(meshes_arr) = gltf.get_mut("meshes").and_then(Value::as_array_mut) {
            for mesh in meshes_arr.iter_mut() {
                if let Some(extras) = mesh.get_mut("extras").and_then(Value::as_object_mut) {
                    if extras.remove("__tlAOTarget").is_some() {
                        stripped_any = true;
                    }
                }
                if mesh
                    .get("extras")
                    .and_then(Value::as_object)
                    .map(|o| o.is_empty())
                    .unwrap_or(false)
                {
                    if let Some(obj) = mesh.as_object_mut() {
                        obj.remove("extras");
                    }
                }
            }
        }

        if target_nodes.is_empty() && !stripped_any {
            return Ok(glb);
        }

        let tri_cap =
            req.max_triangles.unwrap_or(max_tris).min(max_tris).min(MAX_TRUSTED_BVH_TRIANGLES);
        let max_idx_elems = tri_cap.saturating_mul(3);

        struct ColorPatchTarget {
            color_acc: usize,
            vert_offset: usize,
            vert_count: usize,
        }

        let mut patch_targets: Vec<ColorPatchTarget> = Vec::new();
        let mut seen_vertex_bufs: std::collections::HashMap<(usize, usize), usize> =
            std::collections::HashMap::new();
        let mut all_pos: Vec<f32> = Vec::new();
        let mut all_norm: Vec<f32> = Vec::new();
        let mut all_idx: Vec<u32> = Vec::new();
        let mut tri_albedo: Vec<f32> = Vec::new();
        let mut tri_emissive: Vec<f32> = Vec::new();
        // Per-span `(vert_count, local_indices)` collected only when post-bake weld/smooth is requested.
        let mut ws_spans: Vec<(usize, Vec<u32>)> = Vec::new();
        let mut ws_span_by_off: std::collections::HashMap<usize, usize> =
            std::collections::HashMap::new();

        for (ni, mi) in target_nodes {
            let Some(prims) = gltf
                .get("meshes")
                .and_then(Value::as_array)
                .and_then(|m| m.get(mi))
                .and_then(|m| m.get("primitives"))
                .and_then(Value::as_array)
            else {
                continue;
            };
            let world = world_mats[ni];

            // Pre-collect union of triangle indices per pos_acc so fallback normals cover all
            // primitives of multi-material meshes.
            let mut union_indices_by_pos: std::collections::HashMap<usize, Vec<u32>> =
                std::collections::HashMap::new();
            for prim in prims {
                if prim.get("mode").and_then(Value::as_u64).unwrap_or(4) != 4 {
                    continue;
                }
                let Some(attrs) = prim.get("attributes").and_then(Value::as_object) else {
                    continue;
                };
                let Some(pos_acc) =
                    attrs.get("POSITION").and_then(Value::as_u64).map(|v| v as usize)
                else {
                    continue;
                };
                if attrs.get("NORMAL").is_some() {
                    continue;
                }
                if let Some(idx_acc) =
                    prim.get("indices").and_then(Value::as_u64).map(|v| v as usize)
                {
                    if let Some(v) = read_gltf_accessor_indices(&gltf, &bin, idx_acc, max_idx_elems)
                    {
                        union_indices_by_pos.entry(pos_acc).or_default().extend_from_slice(&v);
                    }
                }
            }

            for prim in prims {
                if prim.get("mode").and_then(Value::as_u64).unwrap_or(4) != 4 {
                    continue;
                }
                let Some(attrs) = prim.get("attributes").and_then(Value::as_object) else {
                    continue;
                };
                let Some(pos_acc) =
                    attrs.get("POSITION").and_then(Value::as_u64).map(|v| v as usize)
                else {
                    continue;
                };
                let norm_acc = attrs.get("NORMAL").and_then(Value::as_u64).map(|v| v as usize);
                let col_acc = attrs.get("COLOR_0").and_then(Value::as_u64).map(|v| v as usize);

                let Some(positions) =
                    read_gltf_accessor_f32_vec3(&gltf, &bin, pos_acc, max_verts, true)
                else {
                    continue;
                };
                let vc = positions.len();
                if vc == 0 {
                    continue;
                }
                let local_idx = if let Some(idx_acc) =
                    prim.get("indices").and_then(Value::as_u64).map(|v| v as usize)
                {
                    match read_gltf_accessor_indices(&gltf, &bin, idx_acc, max_idx_elems) {
                        Some(v) => v,
                        None => continue,
                    }
                } else {
                    (0..vc as u32).collect()
                };
                if local_idx.len() < 3 {
                    continue;
                }

                let vert_offset = if let Some(&existing_off) = seen_vertex_bufs.get(&(ni, pos_acc))
                {
                    if let Some(ca) = col_acc {
                        patch_targets.push(ColorPatchTarget {
                            color_acc: ca,
                            vert_offset: existing_off,
                            vert_count: vc,
                        });
                    }
                    existing_off
                } else {
                    if (all_pos.len() / 3).saturating_add(vc) > max_verts {
                        continue;
                    }
                    let norms = norm_acc
                        .and_then(|na| {
                            read_gltf_accessor_f32_vec3(&gltf, &bin, na, max_verts, true)
                        })
                        .filter(|n| n.len() >= vc)
                        .unwrap_or_else(|| {
                            let fallback_idx = union_indices_by_pos
                                .get(&pos_acc)
                                .map(|v| v.as_slice())
                                .filter(|s| s.len() >= 3)
                                .unwrap_or(&local_idx);
                            compute_fallback_vertex_normals(&positions, fallback_idx)
                        });
                    let off = all_pos.len() / 3;
                    all_pos.reserve(vc * 3);
                    all_norm.reserve(vc * 3);
                    for vi in 0..vc {
                        let wp = crate::spatial_lint::mat4_transform_point(&world, positions[vi]);
                        let wn = transform_normal_mat4(&world, norms[vi]);
                        all_pos.extend_from_slice(&wp);
                        all_norm.extend_from_slice(&wn);
                    }
                    seen_vertex_bufs.insert((ni, pos_acc), off);
                    if req.weld_smooth.is_some() {
                        ws_span_by_off.insert(off, ws_spans.len());
                        ws_spans.push((vc, Vec::new()));
                    }
                    if let Some(ca) = col_acc {
                        patch_targets.push(ColorPatchTarget {
                            color_acc: ca,
                            vert_offset: off,
                            vert_count: vc,
                        });
                    }
                    off
                };

                let (alb, em) = if req.bounce {
                    let mat = prim.get("material").and_then(Value::as_u64).and_then(|idx| {
                        gltf.get("materials")
                            .and_then(Value::as_array)
                            .and_then(|a| a.get(idx as usize))
                    });
                    let base_col = mat
                        .and_then(|m| m.get("pbrMetallicRoughness"))
                        .and_then(|p| p.get("baseColorFactor"))
                        .and_then(Value::as_array)
                        .filter(|a| a.len() >= 3)
                        .map(|a| {
                            [
                                a[0].as_f64().unwrap_or(0.8) as f32,
                                a[1].as_f64().unwrap_or(0.8) as f32,
                                a[2].as_f64().unwrap_or(0.8) as f32,
                            ]
                        })
                        .unwrap_or([0.8, 0.8, 0.8]);
                    let em_strength = mat
                        .and_then(|m| m.get("extensions"))
                        .and_then(|e| e.get("KHR_materials_emissive_strength"))
                        .and_then(|e| e.get("emissiveStrength"))
                        .and_then(Value::as_f64)
                        .map(|v| v as f32)
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .unwrap_or(1.0);
                    let em_fac = mat
                        .and_then(|m| m.get("emissiveFactor"))
                        .and_then(Value::as_array)
                        .filter(|a| a.len() >= 3)
                        .map(|a| {
                            [
                                a[0].as_f64().unwrap_or(0.0) as f32 * em_strength,
                                a[1].as_f64().unwrap_or(0.0) as f32 * em_strength,
                                a[2].as_f64().unwrap_or(0.0) as f32 * em_strength,
                            ]
                        })
                        .unwrap_or([0.0, 0.0, 0.0]);
                    (base_col, em_fac)
                } else {
                    ([0.8, 0.8, 0.8], [0.0, 0.0, 0.0])
                };

                if req.weld_smooth.is_some() {
                    if let Some(&si) = ws_span_by_off.get(&vert_offset) {
                        ws_spans[si].1.extend_from_slice(&local_idx);
                    }
                }
                for tri in local_idx.chunks_exact(3) {
                    if all_idx.len() / 3 >= tri_cap {
                        break;
                    }
                    let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
                    if i0 < vc && i1 < vc && i2 < vc {
                        all_idx.push((vert_offset + i0) as u32);
                        all_idx.push((vert_offset + i1) as u32);
                        all_idx.push((vert_offset + i2) as u32);
                        if req.bounce {
                            tri_albedo.extend_from_slice(&alb);
                            tri_emissive.extend_from_slice(&em);
                        }
                    }
                }
            }
        }

        if !patch_targets.is_empty() && all_idx.len() >= 3 {
            let baked_ao;
            let baked_irr;
            if req.bounce {
                baked_irr = compute_vertex_irradiance_native_with_deadline(
                    &all_pos,
                    &all_idx,
                    &tri_albedo,
                    &tri_emissive,
                    &all_pos,
                    &all_norm,
                    req.samples,
                    req.radius,
                    req.bias,
                    req.sun_dir,
                    req.sun_color,
                    req.sky_color,
                    req.bounce_intensity,
                    req.emissive_boost,
                    tri_cap,
                    max_verts,
                    deadline,
                )?;
                baked_ao = Vec::new();
            } else {
                baked_ao = compute_vertex_ao_native_with_deadline(
                    &all_pos,
                    &all_idx,
                    &all_pos,
                    &all_norm,
                    req.samples,
                    req.radius,
                    req.bias,
                    tri_cap,
                    max_verts,
                    deadline,
                )?;
                baked_irr = Vec::new();
            }

            let mut patched_accs = std::collections::HashSet::new();
            let mut ws_flat_col: Vec<f32> =
                if req.weld_smooth.is_some() { vec![1.0; all_pos.len()] } else { Vec::new() };
            let mut ws_writebacks: Vec<(u64, usize, usize, usize, usize)> = Vec::new();
            for tgt in patch_targets {
                if !patched_accs.insert(tgt.color_acc) {
                    continue;
                }
                let Some(acc) = gltf
                    .get("accessors")
                    .and_then(Value::as_array)
                    .and_then(|a| a.get(tgt.color_acc))
                else {
                    continue;
                };
                let comp = acc.get("componentType").and_then(Value::as_u64).unwrap_or(0);
                let acc_type = acc.get("type").and_then(Value::as_str).unwrap_or("");
                if acc_type != "VEC3" || (comp != 5126 && comp != 5121 && comp != 5123) {
                    continue;
                }
                let elem_bytes = match comp {
                    5126 => 12usize,
                    5121 => 3usize,
                    5123 => 6usize,
                    _ => continue,
                };
                let default_stride = match comp {
                    5126 => 12usize,
                    5121 => 4usize,
                    5123 => 6usize,
                    _ => continue,
                };
                let Some(bv_idx) =
                    acc.get("bufferView").and_then(Value::as_u64).map(|v| v as usize)
                else {
                    continue;
                };
                let Some(bv) =
                    gltf.get("bufferViews").and_then(Value::as_array).and_then(|a| a.get(bv_idx))
                else {
                    continue;
                };
                let bv_off = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
                let acc_off = acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
                let stride =
                    bv.get("byteStride").and_then(Value::as_u64).unwrap_or(default_stride as u64)
                        as usize;
                if stride < elem_bytes {
                    continue;
                }
                let Some(start) = bv_off.checked_add(acc_off) else {
                    continue;
                };
                let count = (acc.get("count").and_then(Value::as_u64).unwrap_or(0) as usize)
                    .min(tgt.vert_count);
                if req.weld_smooth.is_some() {
                    ws_writebacks.push((comp, start, stride, count, tgt.vert_offset));
                }
                for i in 0..count {
                    let Some(off) = start.checked_add(i.saturating_mul(stride)) else {
                        break;
                    };
                    if off + elem_bytes > bin.len() {
                        break;
                    }
                    let (br, bg, bb) = match comp {
                        5126 => (
                            f32::from_le_bytes(bin[off..off + 4].try_into().unwrap()),
                            f32::from_le_bytes(bin[off + 4..off + 8].try_into().unwrap()),
                            f32::from_le_bytes(bin[off + 8..off + 12].try_into().unwrap()),
                        ),
                        5121 => (
                            bin[off] as f32 / 255.0,
                            bin[off + 1] as f32 / 255.0,
                            bin[off + 2] as f32 / 255.0,
                        ),
                        5123 => (
                            u16::from_le_bytes([bin[off], bin[off + 1]]) as f32 / 65535.0,
                            u16::from_le_bytes([bin[off + 2], bin[off + 3]]) as f32 / 65535.0,
                            u16::from_le_bytes([bin[off + 4], bin[off + 5]]) as f32 / 65535.0,
                        ),
                        _ => break,
                    };
                    let q = tgt.vert_offset + i;
                    let (nr, ng, nb) = if req.bounce {
                        let raw_ao = baked_irr.get(q * 4).copied().unwrap_or(1.0);
                        let f = (1.0 - req.intensity * (1.0 - raw_ao)).clamp(0.0, 1.0);
                        let ir = baked_irr.get(q * 4 + 1).copied().unwrap_or(0.0);
                        let ig = baked_irr.get(q * 4 + 2).copied().unwrap_or(0.0);
                        let ib = baked_irr.get(q * 4 + 3).copied().unwrap_or(0.0);
                        let cr = (f * 0.5 + ir).clamp(0.04, 1.0);
                        let cg = (f * 0.5 + ig).clamp(0.04, 1.0);
                        let cb = (f * 0.5 + ib).clamp(0.04, 1.0);
                        ((br * cr).min(1.0), (bg * cg).min(1.0), (bb * cb).min(1.0))
                    } else {
                        let raw_ao = baked_ao.get(q).copied().unwrap_or(1.0);
                        let f = (1.0 - req.intensity * (1.0 - raw_ao)).clamp(0.0, 1.0);
                        (br * f, bg * f, bb * f)
                    };
                    if !ws_flat_col.is_empty() {
                        ws_flat_col[q * 3] = nr;
                        ws_flat_col[q * 3 + 1] = ng;
                        ws_flat_col[q * 3 + 2] = nb;
                    } else {
                        match comp {
                            5126 => {
                                bin[off..off + 4].copy_from_slice(&nr.to_le_bytes());
                                bin[off + 4..off + 8].copy_from_slice(&ng.to_le_bytes());
                                bin[off + 8..off + 12].copy_from_slice(&nb.to_le_bytes());
                            }
                            5121 => {
                                bin[off] = (nr.clamp(0.0, 1.0) * 255.0).round() as u8;
                                bin[off + 1] = (ng.clamp(0.0, 1.0) * 255.0).round() as u8;
                                bin[off + 2] = (nb.clamp(0.0, 1.0) * 255.0).round() as u8;
                            }
                            5123 => {
                                let r16 = (nr.clamp(0.0, 1.0) * 65535.0).round() as u16;
                                let g16 = (ng.clamp(0.0, 1.0) * 65535.0).round() as u16;
                                let b16 = (nb.clamp(0.0, 1.0) * 65535.0).round() as u16;
                                bin[off..off + 2].copy_from_slice(&r16.to_le_bytes());
                                bin[off + 2..off + 4].copy_from_slice(&g16.to_le_bytes());
                                bin[off + 4..off + 6].copy_from_slice(&b16.to_le_bytes());
                            }
                            _ => {}
                        }
                    }
                }
            }
            if let Some(ws_params) = &req.weld_smooth {
                let mut local_indices = Vec::new();
                let mut mesh_counts = Vec::with_capacity(ws_spans.len() * 2);
                for (vc, li) in &ws_spans {
                    mesh_counts.push(*vc as u32);
                    mesh_counts.push(li.len() as u32);
                    local_indices.extend_from_slice(li);
                }
                let smoothed = weld_and_smooth_ao_native(
                    &all_pos,
                    &all_norm,
                    &ws_flat_col,
                    &local_indices,
                    &mesh_counts,
                    ws_params,
                );
                for (comp, start, stride, count, vert_offset) in ws_writebacks {
                    let elem_bytes = match comp {
                        5126 => 12usize,
                        5121 => 3usize,
                        5123 => 6usize,
                        _ => continue,
                    };
                    for i in 0..count {
                        let Some(off) = start.checked_add(i.saturating_mul(stride)) else {
                            break;
                        };
                        if off + elem_bytes > bin.len() {
                            break;
                        }
                        let q3 = (vert_offset + i) * 3;
                        let (nr, ng, nb) = (smoothed[q3], smoothed[q3 + 1], smoothed[q3 + 2]);
                        match comp {
                            5126 => {
                                bin[off..off + 4].copy_from_slice(&nr.to_le_bytes());
                                bin[off + 4..off + 8].copy_from_slice(&ng.to_le_bytes());
                                bin[off + 8..off + 12].copy_from_slice(&nb.to_le_bytes());
                            }
                            5121 => {
                                bin[off] = (nr.clamp(0.0, 1.0) * 255.0).round() as u8;
                                bin[off + 1] = (ng.clamp(0.0, 1.0) * 255.0).round() as u8;
                                bin[off + 2] = (nb.clamp(0.0, 1.0) * 255.0).round() as u8;
                            }
                            5123 => {
                                let r16 = (nr.clamp(0.0, 1.0) * 65535.0).round() as u16;
                                let g16 = (ng.clamp(0.0, 1.0) * 65535.0).round() as u16;
                                let b16 = (nb.clamp(0.0, 1.0) * 65535.0).round() as u16;
                                bin[off..off + 2].copy_from_slice(&r16.to_le_bytes());
                                bin[off + 2..off + 4].copy_from_slice(&g16.to_le_bytes());
                                bin[off + 4..off + 6].copy_from_slice(&b16.to_le_bytes());
                            }
                            _ => {}
                        }
                    }
                }
            }
        }

        // Re-frame GLB with cleaned JSON and patched BIN chunk.
        let mut new_json = serde_json::to_vec(&gltf)
            .map_err(|e| format!("Failed to serialize GLB JSON after deferred native AO: {}", e))?;
        while new_json.len() % 4 != 0 {
            new_json.push(b' ');
        }
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let total_len = 12 + 8 + new_json.len() + 8 + bin.len();
        let mut out = Vec::with_capacity(total_len);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total_len as u32).to_le_bytes());
        out.extend_from_slice(&(new_json.len() as u32).to_le_bytes());
        out.extend_from_slice(b"JSON");
        out.extend_from_slice(&new_json);
        out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
        out.extend_from_slice(b"BIN\0");
        out.extend_from_slice(&bin);
        Ok(out)
    }
}

#[cfg(feature = "boa")]
pub use deferred_ao::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_plane_is_unoccluded_and_corner_is_darkened() {
        // Floor quad at y=0 ([-1..1] x [-1..1]) + back wall at z=-1 (y=[0..2]).
        let pos: Vec<f32> = vec![
            // Floor (0..3)
            -1.0, 0.0, -1.0, // 0: corner
            1.0, 0.0, -1.0, // 1: corner
            1.0, 0.0, 1.0, // 2: open edge
            -1.0, 0.0, 1.0, // 3: open edge
            // Back wall (4..7)
            -1.0, 0.0, -1.0, // 4
            1.0, 0.0, -1.0, // 5
            1.0, 2.0, -1.0, // 6
            -1.0, 2.0, -1.0, // 7
        ];
        let idx: Vec<u32> = vec![0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7];

        // Query a point right near the wall-floor crease vs far out in the open.
        let q_pos: Vec<f32> = vec![
            0.0, 0.0, -0.95, // near crease
            0.0, 0.0, 0.95, // open floor
        ];
        let q_norm: Vec<f32> = vec![0.0, 1.0, 0.0, 0.0, 1.0, 0.0];

        let ao = compute_vertex_ao_native(&pos, &idx, &q_pos, &q_norm, 64, 0.8, 0.005);
        assert_eq!(ao.len(), 2);
        assert!(ao[0] < 0.75, "Wall-floor crease should be visibly occluded, got {}", ao[0]);
        assert!(
            ao[1] > 0.95,
            "Open floor far from wall should be nearly unoccluded, got {}",
            ao[1]
        );
        assert!(ao[0] < ao[1]);
    }

    #[test]
    fn handles_degenerate_and_non_finite_inputs_safely() {
        let pos = vec![f32::NAN, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let idx = vec![0, 1, 2];
        let q_pos = vec![0.0, 0.0, 0.0];
        let q_norm = vec![0.0, 0.0, 0.0];
        let ao = compute_vertex_ao_native(&pos, &idx, &q_pos, &q_norm, 16, 0.5, 0.005);
        assert_eq!(ao, vec![1.0]);
    }

    #[test]
    fn trusted_triangle_cap_supports_above_300k_while_default_stays_capped() {
        // 300,000 far-away filler triangles (at x=100..101) plus 2 ceiling occluder
        // triangles placed *after* the 300,000 sandbox boundary directly above (0, 0, 0).
        let pos: Vec<f32> = vec![
            // Far filler triangle (vertices 0..2)
            100.0, 0.0, 0.0, 101.0, 0.0, 0.0, 100.0, 1.0, 0.0,
            // Overhead ceiling quad at y=0.25 spanning [-2..2] x [-2..2] (vertices 3..6)
            -2.0, 0.25, -2.0, 2.0, 0.25, -2.0, 2.0, 0.25, 2.0, -2.0, 0.25, 2.0,
        ];
        let filler_tris = MAX_BVH_TRIANGLES + 10_000;
        let mut idx = Vec::with_capacity((filler_tris + 2) * 3);
        for _ in 0..filler_tris {
            idx.extend_from_slice(&[0u32, 1, 2]);
        }
        // Occluder quad sits past MAX_BVH_TRIANGLES (300,000).
        idx.extend_from_slice(&[3, 4, 5, 3, 5, 6]);

        let q_pos = vec![0.0f32, 0.0, 0.0];
        let q_norm = vec![0.0f32, 1.0, 0.0];

        let default_ao = compute_vertex_ao_native(&pos, &idx, &q_pos, &q_norm, 32, 1.0, 0.005);
        assert!(
            default_ao[0] > 0.99,
            "Default sandboxed cap must ignore triangles past 300k, got {}",
            default_ao[0]
        );

        let trusted_ao = compute_vertex_ao_native_with_limits(
            &pos,
            &idx,
            &q_pos,
            &q_norm,
            32,
            1.0,
            0.005,
            500_000,
            SECURITY_3D_MAX_VERTICES,
        );
        assert!(
            trusted_ao[0] < 0.35,
            "Trusted 500k cap should index occluder past 300k, got {}",
            trusted_ao[0]
        );
    }

    #[test]
    fn cove_emissive_lights_dark_room_and_sunlit_floor_bounces_fill() {
        // Overhead emissive strip at y=0.4 directly above query vertex at (0, 0, 0) facing +Y.
        let pos: Vec<f32> = vec![-1.0, 0.4, -1.0, 1.0, 0.4, -1.0, 1.0, 0.4, 1.0, -1.0, 0.4, 1.0];
        let idx: Vec<u32> = vec![0, 1, 2, 0, 2, 3];
        let q_pos: Vec<f32> = vec![0.0, 0.0, 0.0];
        let q_norm: Vec<f32> = vec![0.0, 1.0, 0.0];

        // 1. Cove-only night room (sun=0, sky=0, warm emissive strip)
        let alb = vec![0.2f32; 6];
        let em = vec![2.0, 1.4, 0.6, 2.0, 1.4, 0.6];
        let night_lit = compute_vertex_irradiance_native(
            &pos,
            &idx,
            &alb,
            &em,
            &q_pos,
            &q_norm,
            64,
            2.0,
            0.005,
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 0.0],
            1.0,
            1.0,
        );
        assert!(night_lit[1] > 0.4, "Emissive cove should light dark room R, got {}", night_lit[1]);
        assert!(night_lit[1] > night_lit[3], "Warm cove should have R > B");

        // 2. Unlit night room (emissive=0, sun=0, sky=0) -> 0 irradiance
        let zero_em = vec![0.0f32; 6];
        let night_dark = compute_vertex_irradiance_native(
            &pos,
            &idx,
            &alb,
            &zero_em,
            &q_pos,
            &q_norm,
            64,
            2.0,
            0.005,
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 0.0],
            1.0,
            1.0,
        );
        assert!(night_dark[1] < 1e-4 && night_dark[2] < 1e-4 && night_dark[3] < 1e-4);

        // 3. Daylight bounce: red-tinted sunlit surface bounces warm red fill onto query vertex
        let red_alb = vec![0.9, 0.1, 0.1, 0.9, 0.1, 0.1];
        let daylight = compute_vertex_irradiance_native(
            &pos,
            &idx,
            &red_alb,
            &zero_em,
            &q_pos,
            &q_norm,
            64,
            2.0,
            0.005,
            [0.0, 1.0, 0.0],
            [1.0, 1.0, 1.0],
            [0.0, 0.0, 0.0],
            1.0,
            1.0,
        );
        assert!(daylight[1] > daylight[2] * 3.0, "Sunlit red bounce should tint indirect fill red");
    }

    #[test]
    fn weld_and_smooth_merges_coplanar_preserves_corners_and_smooths_interior() {
        // Two coplanar +Z vertices at (1, 0, 0) (v0=0.4, v1=0.8 -> avg 0.6) plus an orthogonal
        // +X vertex at the exact same position (v2=0.2 -> stays 0.2, crisp 90-deg corner).
        let pos = [1.0, 0.0, 0.0, 1.005, 0.0, 0.0, 1.0, 0.0, 0.0];
        let norm = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0];
        let col = [0.4, 0.4, 0.4, 0.8, 0.8, 0.8, 0.2, 0.2, 0.2];
        let welded = weld_and_smooth_ao_native(
            &pos,
            &norm,
            &col,
            &[],
            &[1, 0, 2, 0],
            &AoWeldSmoothParams {
                weld_coplanar: true,
                smooth_passes: 0,
                ..AoWeldSmoothParams::default()
            },
        );
        assert!((welded[0] - 0.6).abs() < 1e-6);
        assert!((welded[3] - 0.6).abs() < 1e-6);
        assert!((welded[6] - 0.2).abs() < 1e-6);

        // Single triangle with min_verts=3, self_weight=0.55, RGB channels preserved:
        // v0=(1,0,0), v1=(0,1,0), v2=(0,0,1) -> neighbors of v0 avg (0, 0.5, 0.5).
        let tri_pos = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let tri_norm = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
        let tri_col = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let sm = weld_and_smooth_ao_native(
            &tri_pos,
            &tri_norm,
            &tri_col,
            &[0, 1, 2],
            &[3, 3],
            &AoWeldSmoothParams {
                weld_coplanar: false,
                smooth_passes: 1,
                self_weight: 0.55,
                min_verts: 3,
                max_verts: 8000,
                ..AoWeldSmoothParams::default()
            },
        );
        assert!((sm[0] - 0.55).abs() < 1e-6);
        assert!((sm[1] - 0.225).abs() < 1e-6);
        assert!((sm[2] - 0.225).abs() < 1e-6);

        // Post-smooth re-weld keeps two touching smoothed meshes identical at the seam.
        let seam_pos = [
            0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, // mesh A: v1 at (1,0,0)
            1.0, 0.0, 0.0, 2.0, 0.0, 0.0, 1.0, 1.0, 0.0, // mesh B: v0 at (1,0,0)
        ];
        let seam_norm = [0.0, 0.0, 1.0].repeat(6);
        let seam_col = [
            0.2, 0.2, 0.2, 0.5, 0.5, 0.5, 0.2, 0.2, 0.2, // mesh A dark
            0.5, 0.5, 0.5, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, // mesh B bright
        ];
        let both = weld_and_smooth_ao_native(
            &seam_pos,
            &seam_norm,
            &seam_col,
            &[0, 1, 2, 0, 1, 2],
            &[3, 3, 3, 3],
            &AoWeldSmoothParams {
                weld_coplanar: true,
                smooth_passes: 1,
                self_weight: 0.55,
                min_verts: 3,
                max_verts: 8000,
                ..AoWeldSmoothParams::default()
            },
        );
        assert_eq!(both[3].to_bits(), both[9].to_bits(), "seam vertices must match after re-weld");
    }
}
