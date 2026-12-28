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

//! Solid poché caps for `section-cap="solid"` (cross-platform parity with
//! `three-live/src/section-cap.ts`, `SectionCap.kt`, and `SectionCap.swift`).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// Source-triangle budget per `build_section_caps` call.
pub const MAX_SECTION_CAP_SOURCE_TRIANGLES: usize = 300_000;
/// Loop-vertex budget per capped source.
pub const MAX_SECTION_CAP_LOOP_VERTICES: usize = 20_000;
/// Bridging / ear-clipping step budget per `build_section_caps` call.
pub const MAX_SECTION_CAP_WORK: i64 = 50_000_000;
/// Default fill color (`#6b7280`).
pub const DEFAULT_SECTION_CAP_COLOR: [f32; 3] =
    [0x6b as f32 / 255.0, 0x72 as f32 / 255.0, 0x80 as f32 / 255.0];

/// `section-cap` rendering mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SectionCapMode {
    None,
    Solid,
}

impl SectionCapMode {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("solid") => Self::Solid,
            _ => Self::None,
        }
    }
}

/// World-space section plane: points with `dot(p, normal) > constant` are cut away.
#[derive(Debug, Clone, Copy)]
pub struct SectionCapPlane {
    pub normal: [f64; 3],
    pub constant: f64,
}

/// One mesh (or instanced mesh) to cap.
pub struct SectionCapSource<'a> {
    pub positions: &'a [f32],
    pub indices: Option<&'a [u32]>,
    /// Column-major 4x4 world matrix (`None` = identity).
    pub matrix: Option<[f64; 16]>,
    /// Optional per-instance local matrices (column-major 4x4, multiplied as `matrix * inst`).
    pub instance_matrices: Option<&'a [[f64; 16]]>,
}

/// Flat cap triangles in world space (normals all equal the unit plane normal).
#[derive(Debug, Clone)]
pub struct SectionCapGeometry {
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub capped_meshes: usize,
    pub skipped_meshes: usize,
}

/// Parses `#rgb` or `#rrggbb` into normalized sRGB `[r, g, b]` in `[0..1]`.
pub fn parse_section_cap_color(raw: Option<&str>) -> Option<[f32; 3]> {
    let s = raw?.trim();
    let hex = s.strip_prefix('#')?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let expanded = match hex.len() {
        3 => {
            let b = hex.as_bytes();
            format!(
                "{}{}{}{}{}{}",
                b[0] as char, b[0] as char, b[1] as char, b[1] as char, b[2] as char, b[2] as char
            )
        }
        6 => hex.to_string(),
        _ => return None,
    };
    let n = u32::from_str_radix(&expanded, 16).ok()?;
    Some([
        ((n >> 16) & 255) as f32 / 255.0,
        ((n >> 8) & 255) as f32 / 255.0,
        (n & 255) as f32 / 255.0,
    ])
}

type Pt2 = [f64; 2];

/// Twice the signed area of a 2D loop (positive = CCW).
pub fn loop_area2(loop_pts: &[Pt2]) -> f64 {
    let mut a = 0.0;
    let n = loop_pts.len();
    for i in 0..n {
        let p = loop_pts[i];
        let q = loop_pts[(i + 1) % n];
        a += p[0] * q[1] - q[0] * p[1];
    }
    a
}

fn point_in_loop(p: Pt2, lp: &[Pt2]) -> bool {
    let mut inside = false;
    let n = lp.len();
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let a = lp[i];
        let b = lp[j];
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn cross2(a: Pt2, b: Pt2, c: Pt2) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn segments_cross(a: Pt2, b: Pt2, c: Pt2, d: Pt2) -> bool {
    let d1 = cross2(c, d, a);
    let d2 = cross2(c, d, b);
    let d3 = cross2(a, b, c);
    let d4 = cross2(a, b, d);
    d1 * d2 < 0.0 && d3 * d4 < 0.0
}

fn bridge_holes(outer: &[Pt2], holes: &[Vec<Pt2>]) -> Vec<Pt2> {
    let mut poly: Vec<Pt2> = outer.to_vec();
    let mut sorted: Vec<(usize, usize)> = holes
        .iter()
        .enumerate()
        .filter(|(_, h)| h.len() >= 3)
        .map(|(hi, h)| {
            let mut best = 0;
            for i in 1..h.len() {
                if h[i][0] > h[best][0] {
                    best = i;
                }
            }
            (hi, best)
        })
        .collect();
    sorted.sort_by(|a, b| {
        holes[b.0][b.1][0].partial_cmp(&holes[a.0][a.1][0]).unwrap_or(std::cmp::Ordering::Equal)
    });
    for &(hi, best) in &sorted {
        let h = &holes[hi];
        let m = h[best];
        let mut order: Vec<(usize, f64)> = poly
            .iter()
            .enumerate()
            .map(|(i, p)| (i, (p[0] - m[0]).powi(2) + (p[1] - m[1]).powi(2)))
            .collect();
        order.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
        let mut pick: Option<usize> = None;
        for &(i, _) in &order {
            let p = poly[i];
            let mut blocked = false;
            for k in 0..poly.len() {
                if blocked {
                    break;
                }
                let kn = (k + 1) % poly.len();
                if k == i || kn == i {
                    continue;
                }
                if segments_cross(m, p, poly[k], poly[kn]) {
                    blocked = true;
                }
            }
            for &(ohi, ob) in &sorted {
                if blocked {
                    break;
                }
                let other = &holes[ohi];
                for k in 0..other.len() {
                    let kn = (k + 1) % other.len();
                    if ohi == hi && (k == ob || kn == ob) {
                        continue;
                    }
                    if segments_cross(m, p, other[k], other[kn]) {
                        blocked = true;
                        break;
                    }
                }
            }
            if !blocked {
                pick = Some(i);
                break;
            }
        }
        let pick_idx = pick.or_else(|| order.first().map(|x| x.0)).unwrap_or(0);
        let mut next_poly = Vec::with_capacity(poly.len() + h.len() + 2);
        next_poly.extend_from_slice(&poly[..=pick_idx]);
        for k in 0..=h.len() {
            next_poly.push(h[(best + k) % h.len()]);
        }
        next_poly.push(poly[pick_idx]);
        next_poly.extend_from_slice(&poly[pick_idx + 1..]);
        poly = next_poly;
    }
    poly
}

fn triangulate_with_holes(
    outer: &[Pt2],
    holes: &[Vec<Pt2>],
    work_left: &mut i64,
) -> (Vec<Pt2>, Vec<usize>) {
    let n0 = outer.len() + holes.iter().map(|h| h.len() + 2).sum::<usize>();
    *work_left -= (n0 as i64) * (n0 as i64) * (holes.len() as i64 + 1);
    if *work_left < 0 {
        return (Vec::new(), Vec::new());
    }
    let verts = bridge_holes(outer, holes);
    let n = verts.len();
    let mut tris = Vec::new();
    if n < 3 {
        return (verts, tris);
    }
    let mut next: Vec<usize> = (0..n).map(|i| (i + 1) % n).collect();
    let mut prev: Vec<usize> = (0..n).map(|i| (i + n - 1) % n).collect();
    let mut remaining = n;
    let mut cur = 0;
    let mut fails = 0;
    let mut guard = 0;
    let max_guard = n * n + 16;
    while remaining > 3 && guard < max_guard {
        guard += 1;
        let a = prev[cur];
        let b = cur;
        let c = next[cur];
        let (pa, pb, pc) = (verts[a], verts[b], verts[c]);
        let mut ear = cross2(pa, pb, pc) > 0.0;
        if ear {
            *work_left -= remaining as i64;
            if *work_left < 0 {
                return (Vec::new(), Vec::new());
            }
            let mut k = next[c];
            while k != a {
                let p = verts[k];
                if !((p[0] == pa[0] && p[1] == pa[1])
                    || (p[0] == pb[0] && p[1] == pb[1])
                    || (p[0] == pc[0] && p[1] == pc[1]))
                    && cross2(pa, pb, p) >= 0.0
                    && cross2(pb, pc, p) >= 0.0
                    && cross2(pc, pa, p) >= 0.0
                {
                    ear = false;
                    break;
                }
                k = next[k];
            }
        }
        if ear {
            tris.push(a);
            tris.push(b);
            tris.push(c);
            next[a] = c;
            prev[c] = a;
            remaining -= 1;
            cur = c;
            fails = 0;
        } else {
            cur = next[cur];
            fails += 1;
            if fails > remaining {
                let pc_idx = prev[cur];
                let nc_idx = next[cur];
                next[pc_idx] = nc_idx;
                prev[nc_idx] = pc_idx;
                remaining -= 1;
                cur = nc_idx;
                fails = 0;
            }
        }
    }
    if remaining == 3 {
        let a = prev[cur];
        let c = next[cur];
        if cross2(verts[a], verts[cur], verts[c]) > 0.0 {
            tris.push(a);
            tris.push(cur);
            tris.push(c);
        }
    }
    (verts, tris)
}

/// Chains directed segments into closed simple loops (cancelling opposing
/// shared-seam segments, peeling open-sheet tails, isolating weakly connected
/// components, and splitting balanced multi-branch corners via sharpest CCW turn).
pub fn chain_segments(
    segs: &[(String, String)],
    pts2: Option<&HashMap<String, Pt2>>,
) -> Option<Vec<Vec<String>>> {
    let mut out: BTreeMap<String, BTreeMap<String, usize>> = BTreeMap::new();
    let mut inc: BTreeMap<String, BTreeMap<String, usize>> = BTreeMap::new();
    let mut indeg: BTreeMap<String, i64> = BTreeMap::new();
    let mut outdeg: BTreeMap<String, i64> = BTreeMap::new();

    fn bump(map: &mut BTreeMap<String, BTreeMap<String, usize>>, a: &str, b: &str, delta: i64) {
        if delta > 0 {
            let entry = map.entry(a.to_string()).or_default();
            *entry.entry(b.to_string()).or_insert(0) += delta as usize;
        } else if let Some(inner) = map.get_mut(a) {
            let rem = inner.get(b).copied().unwrap_or(0).saturating_sub((-delta) as usize);
            if rem == 0 {
                inner.remove(b);
                if inner.is_empty() {
                    map.remove(a);
                }
            } else {
                inner.insert(b.to_string(), rem);
            }
        }
    }

    let step_edge = |out: &mut BTreeMap<String, BTreeMap<String, usize>>,
                     inc: &mut BTreeMap<String, BTreeMap<String, usize>>,
                     outdeg: &mut BTreeMap<String, i64>,
                     indeg: &mut BTreeMap<String, i64>,
                     a: &str,
                     b: &str,
                     delta: i64| {
        bump(out, a, b, delta);
        bump(inc, b, a, delta);
        *outdeg.entry(a.to_string()).or_insert(0) += delta;
        *indeg.entry(b.to_string()).or_insert(0) += delta;
    };

    for (a, b) in segs {
        if a == b {
            continue;
        }
        let rev_count = out.get(b).and_then(|m| m.get(a)).copied().unwrap_or(0);
        if rev_count > 0 {
            step_edge(&mut out, &mut inc, &mut outdeg, &mut indeg, b, a, -1);
        } else {
            step_edge(&mut out, &mut inc, &mut outdeg, &mut indeg, a, b, 1);
        }
    }
    if out.is_empty() {
        return None;
    }

    // Peel dangling open-sheet vertices (inDeg == 0 || outDeg == 0).
    let mut queue: Vec<String> = Vec::new();
    let mut in_q: HashSet<String> = HashSet::new();
    let all_verts: BTreeSet<String> = outdeg.keys().chain(indeg.keys()).cloned().collect();
    for v in all_verts {
        if indeg.get(&v).copied().unwrap_or(0) == 0 || outdeg.get(&v).copied().unwrap_or(0) == 0 {
            in_q.insert(v.clone());
            queue.push(v);
        }
    }
    while let Some(v) = queue.pop() {
        in_q.remove(&v);
        if let Some(om) = out.get(&v).cloned() {
            for (u, c) in om {
                step_edge(&mut out, &mut inc, &mut outdeg, &mut indeg, &v, &u, -(c as i64));
                if !in_q.contains(&u)
                    && (indeg.get(&u).copied().unwrap_or(0) == 0
                        || outdeg.get(&u).copied().unwrap_or(0) == 0)
                {
                    in_q.insert(u.clone());
                    queue.push(u);
                }
            }
        }
        if let Some(im) = inc.get(&v).cloned() {
            for (u, c) in im {
                step_edge(&mut out, &mut inc, &mut outdeg, &mut indeg, &u, &v, -(c as i64));
                if !in_q.contains(&u)
                    && (indeg.get(&u).copied().unwrap_or(0) == 0
                        || outdeg.get(&u).copied().unwrap_or(0) == 0)
                {
                    in_q.insert(u.clone());
                    queue.push(u);
                }
            }
        }
    }
    if out.is_empty() {
        return None;
    }

    let pick_next = |prev: Option<&str>, cur: &str, tg: &BTreeMap<String, usize>| -> String {
        let first = tg.keys().next().unwrap().clone();
        if tg.len() == 1 {
            return first;
        }
        let (Some(p_key), Some(map2)) = (prev, pts2) else {
            return first;
        };
        let (Some(&p_prev), Some(&p_cur)) = (map2.get(p_key), map2.get(cur)) else {
            return first;
        };
        let bx = p_prev[0] - p_cur[0];
        let by = p_prev[1] - p_cur[1];
        if bx * bx + by * by < 1e-24 {
            return first;
        }
        let mut best = first;
        let mut best_ang = -1.0_f64;
        for cand in tg.keys() {
            if let Some(&p_next) = map2.get(cand) {
                let dx = p_next[0] - p_cur[0];
                let dy = p_next[1] - p_cur[1];
                if dx * dx + dy * dy < 1e-24 {
                    continue;
                }
                let mut ang = (bx * dy - by * dx).atan2(bx * dx + by * dy);
                if ang <= 0.0 {
                    ang += std::f64::consts::TAU;
                }
                if ang > best_ang {
                    best_ang = ang;
                    best = cand.clone();
                }
            }
        }
        best
    };

    let mut seen: HashSet<String> = HashSet::new();
    let mut loops: Vec<Vec<String>> = Vec::new();
    let seeds: Vec<String> = out.keys().cloned().collect();
    for seed in seeds {
        if seen.contains(&seed) {
            continue;
        }
        let mut comp: Vec<String> = Vec::new();
        let mut stk: Vec<String> = vec![seed.clone()];
        seen.insert(seed);
        let mut ok = true;
        while let Some(u) = stk.pop() {
            comp.push(u.clone());
            if outdeg.get(&u).copied().unwrap_or(0) != indeg.get(&u).copied().unwrap_or(0) {
                ok = false;
            }
            if let Some(m) = out.get(&u) {
                for v in m.keys() {
                    if seen.insert(v.clone()) {
                        stk.push(v.clone());
                    }
                }
            }
            if let Some(m) = inc.get(&u) {
                for v in m.keys() {
                    if seen.insert(v.clone()) {
                        stk.push(v.clone());
                    }
                }
            }
        }
        if !ok {
            continue;
        }
        for start in &comp {
            while out.contains_key(start) {
                let mut walk: Vec<String> = vec![start.clone()];
                let mut pos: HashMap<String, usize> = HashMap::new();
                pos.insert(start.clone(), 0);
                let mut prev: Option<String> = None;
                let mut cur = start.clone();
                let mut guard = comp.len() * 8 + 16;
                while guard > 0 {
                    guard -= 1;
                    let nxt = match out.get(&cur) {
                        Some(tg) if !tg.is_empty() => pick_next(prev.as_deref(), &cur, tg),
                        _ => break,
                    };
                    step_edge(&mut out, &mut inc, &mut outdeg, &mut indeg, &cur, &nxt, -1);
                    if let Some(&hit) = pos.get(&nxt) {
                        if walk.len() - hit >= 3 {
                            loops.push(walk[hit..].to_vec());
                        }
                        for rem in &walk[hit + 1..] {
                            pos.remove(rem);
                        }
                        walk.truncate(hit + 1);
                        prev = if hit > 0 { Some(walk[hit - 1].clone()) } else { None };
                        cur = nxt;
                        if hit == 0 && !out.contains_key(&cur) {
                            break;
                        }
                    } else {
                        pos.insert(nxt.clone(), walk.len());
                        walk.push(nxt.clone());
                        prev = Some(cur);
                        cur = nxt;
                    }
                }
            }
        }
    }
    if loops.is_empty() {
        None
    } else {
        Some(loops)
    }
}

fn plane_basis(n: [f64; 3]) -> ([f64; 3], [f64; 3]) {
    let a = if n[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let ux = a[1] * n[2] - a[2] * n[1];
    let uy = a[2] * n[0] - a[0] * n[2];
    let uz = a[0] * n[1] - a[1] * n[0];
    let ul = (ux * ux + uy * uy + uz * uz).sqrt().max(1e-12);
    let u = [ux / ul, uy / ul, uz / ul];
    let v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    (u, v)
}

fn mul_mat4(a: &[f64; 16], b: &[f64; 16]) -> [f64; 16] {
    let mut out = [0.0; 16];
    for c in 0..4 {
        let k = c * 4;
        for r in 0..4 {
            out[k + r] =
                a[r] * b[k] + a[4 + r] * b[k + 1] + a[8 + r] * b[k + 2] + a[12 + r] * b[k + 3];
        }
    }
    out
}

/// Builds flat poché section caps for `sources` cut by `plane`.
pub fn build_section_caps(
    sources: &[SectionCapSource<'_>],
    plane: SectionCapPlane,
    max_source_triangles: usize,
) -> SectionCapGeometry {
    let nl = (plane.normal[0].powi(2) + plane.normal[1].powi(2) + plane.normal[2].powi(2)).sqrt();
    let n = if nl > 1e-12 {
        [plane.normal[0] / nl, plane.normal[1] / nl, plane.normal[2] / nl]
    } else {
        [0.0, 1.0, 0.0]
    };
    let c = if nl > 1e-12 { plane.constant / nl } else { 0.0 };
    let (bu, bv) = plane_basis(n);

    let mut out_pos: Vec<f32> = Vec::new();
    let mut out_idx: Vec<u32> = Vec::new();
    let mut capped = 0usize;
    let mut skipped = 0usize;
    let mut max_span = 0.0_f64;
    let mut budget = max_source_triangles;
    let mut work_left = MAX_SECTION_CAP_WORK;

    let identity: [f64; 16] =
        [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];

    for src in sources {
        let v_count = src.positions.len() / 3;
        let tri_count = match src.indices {
            Some(idx) => idx.len() / 3,
            None => v_count / 3,
        };
        if v_count == 0 || tri_count == 0 {
            continue;
        }
        let base_mat = src.matrix.unwrap_or(identity);
        let matrices: Vec<[f64; 16]> = match src.instance_matrices {
            Some(insts) if !insts.is_empty() => {
                insts.iter().map(|im| mul_mat4(&base_mat, im)).collect()
            }
            _ => vec![base_mat],
        };

        for m in matrices {
            if tri_count > budget {
                skipped += 1;
                continue;
            }
            let mut w = vec![0.0_f64; v_count * 3];
            let mut lo = [f64::INFINITY; 3];
            let mut hi = [f64::NEG_INFINITY; 3];
            let mut has_neg = false;
            let mut has_pos = false;
            let mut d = vec![0.0_f64; v_count];
            for i in 0..v_count {
                let x = src.positions[i * 3] as f64;
                let y = src.positions[i * 3 + 1] as f64;
                let z = src.positions[i * 3 + 2] as f64;
                let wx = m[0] * x + m[4] * y + m[8] * z + m[12];
                let wy = m[1] * x + m[5] * y + m[9] * z + m[13];
                let wz = m[2] * x + m[6] * y + m[10] * z + m[14];
                w[i * 3] = wx;
                w[i * 3 + 1] = wy;
                w[i * 3 + 2] = wz;
                let dist = n[0] * wx + n[1] * wy + n[2] * wz - c;
                d[i] = dist;
                if dist < 0.0 {
                    has_neg = true;
                } else {
                    has_pos = true;
                }
                if wx < lo[0] {
                    lo[0] = wx;
                }
                if wx > hi[0] {
                    hi[0] = wx;
                }
                if wy < lo[1] {
                    lo[1] = wy;
                }
                if wy > hi[1] {
                    hi[1] = wy;
                }
                if wz < lo[2] {
                    lo[2] = wz;
                }
                if wz > hi[2] {
                    hi[2] = wz;
                }
            }
            if !has_neg || !has_pos {
                continue;
            }
            budget -= tri_count;
            let span = (hi[0] - lo[0]).max(hi[1] - lo[1]).max(hi[2] - lo[2]).max(1e-9);
            let q = 1e6 / span;
            let q2 = 2e5 / span;
            let u_ref = lo[0] * bu[0] + lo[1] * bu[1] + lo[2] * bu[2];
            let v_ref = lo[0] * bv[0] + lo[1] * bv[1] + lo[2] * bv[2];
            let keys: Vec<String> = (0..v_count)
                .map(|i| {
                    format!(
                        "{},{},{}",
                        ((w[i * 3] - lo[0]) * q).round() as i64,
                        ((w[i * 3 + 1] - lo[1]) * q).round() as i64,
                        ((w[i * 3 + 2] - lo[2]) * q).round() as i64
                    )
                })
                .collect();
            let mut pts2: HashMap<String, Pt2> = HashMap::new();
            let mut segs: Vec<(String, String)> = Vec::new();
            for t in 0..tri_count {
                let tri = match src.indices {
                    Some(idx) => {
                        [idx[t * 3] as usize, idx[t * 3 + 1] as usize, idx[t * 3 + 2] as usize]
                    }
                    None => [t * 3, t * 3 + 1, t * 3 + 2],
                };
                if tri.iter().any(|&vi| vi >= v_count) {
                    continue;
                }
                let s = [d[tri[0]] >= 0.0, d[tri[1]] >= 0.0, d[tri[2]] >= 0.0];
                if s[0] == s[1] && s[1] == s[2] {
                    continue;
                }
                if keys[tri[0]] == keys[tri[1]]
                    || keys[tri[1]] == keys[tri[2]]
                    || keys[tri[2]] == keys[tri[0]]
                {
                    continue;
                }
                let mut enter = String::new();
                let mut exit = String::new();
                for e in 0..3 {
                    let i = tri[e];
                    let j = tri[(e + 1) % 3];
                    if (d[i] >= 0.0) == (d[j] >= 0.0) {
                        continue;
                    }
                    let (a, b) = if keys[i] < keys[j] { (i, j) } else { (j, i) };
                    let frac = d[a] / (d[a] - d[b]);
                    let px = w[a * 3] + (w[b * 3] - w[a * 3]) * frac;
                    let py = w[a * 3 + 1] + (w[b * 3 + 1] - w[a * 3 + 1]) * frac;
                    let pz = w[a * 3 + 2] + (w[b * 3 + 2] - w[a * 3 + 2]) * frac;
                    let pu = px * bu[0] + py * bu[1] + pz * bu[2];
                    let pv = px * bv[0] + py * bv[1] + pz * bv[2];
                    let key = format!(
                        "{},{}",
                        ((pu - u_ref) * q2).round() as i64,
                        ((pv - v_ref) * q2).round() as i64
                    );
                    pts2.entry(key.clone()).or_insert([pu, pv]);
                    if d[i] < 0.0 {
                        exit = key;
                    } else {
                        enter = key;
                    }
                }
                if !enter.is_empty() && !exit.is_empty() && enter != exit {
                    segs.push((enter, exit));
                }
            }
            if segs.is_empty() {
                continue;
            }
            let Some(loops) = chain_segments(&segs, Some(&pts2)) else {
                skipped += 1;
                continue;
            };
            let tol = span * 1e-9;
            let mut loops2: Vec<Vec<Pt2>> = Vec::new();
            let mut total = 0usize;
            for lk in loops {
                let mut l2: Vec<Pt2> = Vec::new();
                for k in lk {
                    let q2p = pts2[&k];
                    if l2.last().map_or(true, |last| {
                        (last[0] - q2p[0]).abs() + (last[1] - q2p[1]).abs() > tol
                    }) {
                        l2.push(q2p);
                    }
                }
                while l2.len() > 1
                    && (l2[0][0] - l2[l2.len() - 1][0]).abs()
                        + (l2[0][1] - l2[l2.len() - 1][1]).abs()
                        <= tol
                {
                    l2.pop();
                }
                if l2.len() >= 3 {
                    total += l2.len();
                    loops2.push(l2);
                }
            }
            if total > MAX_SECTION_CAP_LOOP_VERTICES {
                skipped += 1;
                continue;
            }
            let mut areas: Vec<f64> = loops2.iter().map(|l| loop_area2(l)).collect();
            if areas.iter().sum::<f64>() < 0.0 {
                for l in &mut loops2 {
                    l.reverse();
                }
                for a in &mut areas {
                    *a = -*a;
                }
            }
            let mut outers: Vec<usize> = (0..loops2.len()).filter(|&i| areas[i] > 0.0).collect();
            outers.sort_by(|&a, &b| {
                areas[a].partial_cmp(&areas[b]).unwrap_or(std::cmp::Ordering::Equal)
            });
            let mut holes_of: HashMap<usize, Vec<usize>> = HashMap::new();
            for i in 0..loops2.len() {
                if areas[i] >= 0.0 {
                    continue;
                }
                if let Some(&host) =
                    outers.iter().find(|&&o| point_in_loop(loops2[i][0], &loops2[o]))
                {
                    holes_of.entry(host).or_default().push(i);
                }
            }
            let mut any = false;
            for o in outers {
                let hole_loops: Vec<Vec<Pt2>> = holes_of
                    .get(&o)
                    .map(|ids| ids.iter().map(|&h| loops2[h].clone()).collect())
                    .unwrap_or_default();
                let (verts, tris) = triangulate_with_holes(&loops2[o], &hole_loops, &mut work_left);
                if tris.is_empty() {
                    continue;
                }
                any = true;
                let base = (out_pos.len() / 3) as u32;
                for [x, y] in verts {
                    out_pos.push((x * bu[0] + y * bv[0] + c * n[0]) as f32);
                    out_pos.push((x * bu[1] + y * bv[1] + c * n[1]) as f32);
                    out_pos.push((x * bu[2] + y * bv[2] + c * n[2]) as f32);
                }
                for t in tris {
                    out_idx.push(base + t as u32);
                }
            }
            if any {
                capped += 1;
                if span > max_span {
                    max_span = span;
                }
            }
        }
    }

    if !out_pos.is_empty() {
        let nudge = (max_span * 1e-5).clamp(1e-4, 2e-3);
        let dx = (nudge * n[0]) as f32;
        let dy = (nudge * n[1]) as f32;
        let dz = (nudge * n[2]) as f32;
        for chunk in out_pos.chunks_exact_mut(3) {
            chunk[0] += dx;
            chunk[1] += dy;
            chunk[2] += dz;
        }
    }

    let mut normals = Vec::with_capacity(out_pos.len());
    for _ in 0..(out_pos.len() / 3) {
        normals.push(n[0] as f32);
        normals.push(n[1] as f32);
        normals.push(n[2] as f32);
    }

    SectionCapGeometry {
        positions: out_pos,
        normals,
        indices: out_idx,
        capped_meshes: capped,
        skipped_meshes: skipped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit_box(cx: f32, cy: f32, cz: f32, sx: f32, sy: f32, sz: f32) -> (Vec<f32>, Vec<u32>) {
        let (hx, hy, hz) = (sx * 0.5, sy * 0.5, sz * 0.5);
        let (x0, x1) = (cx - hx, cx + hx);
        let (y0, y1) = (cy - hy, cy + hy);
        let (z0, z1) = (cz - hz, cz + hz);
        let pos = vec![
            x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, // +Z
            x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0, // -Z
            x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1, // +X
            x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0, // -X
            x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0, // +Y
            x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z1, // -Y
        ];
        let mut idx = Vec::new();
        for f in 0..6u32 {
            let b = f * 4;
            idx.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
        }
        (pos, idx)
    }

    fn cap_signed_area(g: &SectionCapGeometry, n: [f64; 3]) -> f64 {
        let mut a = 0.0;
        for t in g.indices.chunks_exact(3) {
            let (i, j, k) = (t[0] as usize * 3, t[1] as usize * 3, t[2] as usize * 3);
            let u = [
                (g.positions[j] - g.positions[i]) as f64,
                (g.positions[j + 1] - g.positions[i + 1]) as f64,
                (g.positions[j + 2] - g.positions[i + 2]) as f64,
            ];
            let v = [
                (g.positions[k] - g.positions[i]) as f64,
                (g.positions[k + 1] - g.positions[i + 1]) as f64,
                (g.positions[k + 2] - g.positions[i + 2]) as f64,
            ];
            a += ((u[1] * v[2] - u[2] * v[1]) * n[0]
                + (u[2] * v[0] - u[0] * v[2]) * n[1]
                + (u[0] * v[1] - u[1] * v[0]) * n[2])
                * 0.5;
        }
        a
    }

    #[test]
    fn parse_mode_and_color_parity() {
        assert_eq!(SectionCapMode::parse(Some("solid")), SectionCapMode::Solid);
        assert_eq!(SectionCapMode::parse(Some(" SOLID ")), SectionCapMode::Solid);
        assert_eq!(SectionCapMode::parse(Some("none")), SectionCapMode::None);
        assert_eq!(SectionCapMode::parse(None), SectionCapMode::None);
        let c = parse_section_cap_color(Some("#f80")).unwrap();
        assert!(
            (c[0] - 1.0).abs() < 1e-5 && (c[1] - 0x88 as f32 / 255.0).abs() < 1e-5 && c[2] == 0.0
        );
        assert!(parse_section_cap_color(Some("none")).is_none());
    }

    #[test]
    fn batched_touching_boxes_and_open_sheet_hair_cap_cleanly() {
        // Two touching boxes of different depths merged into one batch + an open sheet attached at top.
        let (mut p, mut idx) = unit_box(0.0, 0.5, 0.5, 2.0, 1.0, 1.0);
        let (p2, i2) = unit_box(0.0, 0.5, 1.5, 4.0, 1.0, 1.0);
        let base2 = (p.len() / 3) as u32;
        p.extend_from_slice(&p2);
        idx.extend(i2.iter().map(|&x| x + base2));
        // Open single-sheet ceiling tail touching top edge (y=1.0, z=2.0..4.0)
        let base3 = (p.len() / 3) as u32;
        p.extend_from_slice(&[-2.0, 1.0, 2.0, 2.0, 1.0, 2.0, 2.0, 1.0, 4.0, -2.0, 1.0, 4.0]);
        idx.extend_from_slice(&[base3, base3 + 1, base3 + 2, base3, base3 + 2, base3 + 3]);

        let cap = build_section_caps(
            &[SectionCapSource {
                positions: &p,
                indices: Some(&idx),
                matrix: None,
                instance_matrices: None,
            }],
            SectionCapPlane { normal: [1.0, 0.0, 0.0], constant: 0.25 },
            MAX_SECTION_CAP_SOURCE_TRIANGLES,
        );
        assert_eq!(cap.capped_meshes, 1);
        assert!((cap_signed_area(&cap, [1.0, 0.0, 0.0]) - 2.0).abs() < 1e-3);
    }

    #[test]
    fn instanced_boxes_cap_intersecting_instances_only() {
        let (p, idx) = unit_box(0.0, 0.0, 0.0, 1.0, 1.0, 1.0);
        let insts = [
            [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 5.0, 0.0, 1.0],
            [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 3.0, 0.0, 0.0, 1.0],
        ];
        let cap = build_section_caps(
            &[SectionCapSource {
                positions: &p,
                indices: Some(&idx),
                matrix: None,
                instance_matrices: Some(&insts),
            }],
            SectionCapPlane { normal: [0.0, 1.0, 0.0], constant: 0.1 },
            MAX_SECTION_CAP_SOURCE_TRIANGLES,
        );
        assert_eq!(cap.capped_meshes, 2);
        assert!((cap_signed_area(&cap, [0.0, 1.0, 0.0]) - 2.0).abs() < 1e-3);
        // Uniform plane offset across both instances.
        let y0 = cap.positions[1];
        for c in cap.positions.chunks_exact(3) {
            assert!((c[1] - y0).abs() < 1e-6);
        }
    }
}
