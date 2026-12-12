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
#[cfg(test)]
use crate::constants::{SECURITY_3D_MAX_INDICES, SECURITY_3D_MAX_VERTICES};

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
    let tri_cap = max_triangles.clamp(1, MAX_TRUSTED_BVH_TRIANGLES);
    let q_cap = max_query_vertices.clamp(1, MAX_TRUSTED_BVH_TRIANGLES);
    let q_count = (query_pos.len() / 3).min(query_norm.len() / 3).min(q_cap);
    let mut out = vec![1.0f32; q_count];
    if q_count == 0 || occ_pos.len() < 9 || occ_idx.len() < 3 {
        return out;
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
        return out;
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
    let mut r_stack = [0usize; 64];

    for (q, slot) in out.iter_mut().enumerate().take(q_count) {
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
                0.0,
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
                        if t > 0.0 && t < best_t {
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
                        0.0,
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
                        0.0,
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

    out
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
        return out;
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
        return out;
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
    let mut trav_stack = [0usize; 64];

    for q in 0..q_count {
        let px = query_pos[q * 3];
        let py = query_pos[q * 3 + 1];
        let pz = query_pos[q * 3 + 2];
        let mut nx = query_norm[q * 3];
        let mut ny = query_norm[q * 3 + 1];
        let mut nz = query_norm[q * 3 + 2];
        let nlen = (nx * nx + ny * ny + nz * nz).sqrt();
        if !px.is_finite() || !py.is_finite() || !pz.is_finite() || !nlen.is_finite() || nlen < 1e-6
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

        out[q * 4] = (1.0 - occ_sum * inv_s).clamp(0.0, 1.0);
        out[q * 4 + 1] = (irr[0] * inv_s).max(0.0);
        out[q * 4 + 2] = (irr[1] * inv_s).max(0.0);
        out[q * 4 + 3] = (irr[2] * inv_s).max(0.0);
    }

    out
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

/// Registers `__three_live_native_ao_bake__` and `__three_live_native_irradiance_bake__`
/// on the Boa global object.
#[cfg(feature = "boa")]
pub fn register_native_ao_callables(context: &mut Context) -> JsResult<()> {
    context.register_global_builtin_callable(
        js_string!("__three_live_native_ao_bake__"),
        7,
        NativeFunction::from_fn_ptr(native_ao_bake),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_irradiance_bake__"),
        10,
        NativeFunction::from_fn_ptr(native_irradiance_bake),
    )?;
    Ok(())
}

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
}
