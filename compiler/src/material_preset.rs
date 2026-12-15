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

//! Deterministic, seamlessly tiling PBR material presets (`THREE.ProceduralTexture.*`).
//!
//! Native accelerator for the JS kernels in `three-live/src/plugins/procedural.ts`. Both
//! implementations use only integer hashing and IEEE-754 `+ - * / floor sqrt` in the same
//! operation order, so their RGBA output is byte-identical across Web workers (V8), the Rust
//! CLI / MCP server, Android, and iOS (Boa). Keep the two in lockstep.

#[cfg(feature = "boa")]
use boa_engine::object::builtins::JsArray;
#[cfg(feature = "boa")]
use boa_engine::{js_string, Context, JsResult, JsValue, NativeFunction};

/// Preset names in kernel-index order (shared with the JS side).
pub const MATERIAL_PRESETS: [&str; 21] = [
    "checkerboard",
    "grid",
    "wood",
    "marble",
    "brushedMetal",
    "carbonFiber",
    "concrete",
    "brick",
    "fabric",
    "leather",
    "rust",
    "clapboard",
    "shiplap",
    "stucco",
    "shingle",
    "subwayTile",
    "stackedTile",
    "herringbone",
    "hexTile",
    "terrazzo",
    "bark",
];

/// Canonicalized kernel parameters (validated and clamped by the JS caller).
#[derive(Debug, Clone, Copy)]
pub struct PresetParams {
    pub kind: u32,
    pub size: usize,
    pub scale: i64,
    pub seed: u32,
    pub color: [f64; 3],
    pub color2: [f64; 3],
    pub roughness: f64,
    pub normal_strength: f64,
}

/// RGBA8 outputs: base color (sRGB), tangent-space normal (glTF / OpenGL convention), and
/// packed occlusion-roughness-metalness (R = cavity AO or 1, G = roughness, B = metalness).
pub struct PresetMaps {
    pub albedo: Vec<u8>,
    pub normal: Vec<u8>,
    pub orm: Vec<u8>,
}

#[inline]
fn hash(ix: i64, iy: i64, seed: u32) -> u32 {
    let mut h = (ix as u32).wrapping_mul(0x27d4_eb2d)
        ^ (iy as u32).wrapping_mul(0x1656_67b1)
        ^ seed.wrapping_mul(0x9e37_79b9);
    h ^= h >> 15;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^= h >> 16;
    h
}

#[inline]
fn rnd(ix: i64, iy: i64, seed: u32) -> f64 {
    hash(ix, iy, seed) as f64 / 4294967296.0
}

/// Periodic value noise on an integer lattice with periods `px` x `py`.
fn value_noise(x: f64, y: f64, px: i64, py: i64, seed: u32) -> f64 {
    let xf0 = x.floor();
    let yf0 = y.floor();
    let fx = x - xf0;
    let fy = y - yf0;
    let x0 = (xf0 as i64).rem_euclid(px);
    let y0 = (yf0 as i64).rem_euclid(py);
    let x1 = (x0 + 1).rem_euclid(px);
    let y1 = (y0 + 1).rem_euclid(py);
    let u = fx * fx * (3.0 - 2.0 * fx);
    let v = fy * fy * (3.0 - 2.0 * fy);
    let a = rnd(x0, y0, seed);
    let b = rnd(x1, y0, seed);
    let c = rnd(x0, y1, seed);
    let d = rnd(x1, y1, seed);
    a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/// Seamless fractal sum of `oct` octaves of periodic value noise over the unit square.
fn fbm(u: f64, v: f64, px: i64, py: i64, oct: u32, seed: u32) -> f64 {
    let mut sum = 0.0;
    let mut amp = 0.5;
    let mut norm = 0.0;
    let mut f = 1i64;
    for o in 0..oct {
        let pfx = px * f;
        let pfy = py * f;
        sum += amp * value_noise(u * pfx as f64, v * pfy as f64, pfx, pfy, seed.wrapping_add(o));
        norm += amp;
        amp *= 0.5;
        f *= 2;
    }
    sum / norm
}

#[inline]
fn frac(x: f64) -> f64 {
    x - x.floor()
}

#[inline]
fn tri(x: f64) -> f64 {
    (frac(x) * 2.0 - 1.0).abs()
}

#[inline]
fn smooth(e0: f64, e1: f64, x: f64) -> f64 {
    let t = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

#[inline]
fn to_byte(v: f64) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 1.0 {
        255
    } else {
        (v * 255.0 + 0.5).floor() as u8
    }
}

/// Evaluates one texel: returns `(r, g, b, height, roughness, metalness)`.
fn shade(
    p: &PresetParams,
    u: f64,
    v: f64,
    xi: i64,
    yi: i64,
    butt_joints: i64,
    board_aspect: f64,
) -> [f64; 6] {
    let s = p.scale;
    let sf = s as f64;
    let c = p.color;
    let c2 = p.color2;
    let seed = p.seed;
    let rough = p.roughness;
    let k = |m: f64| [c[0] * m, c[1] * m, c[2] * m];
    match p.kind {
        // checkerboard
        0 => {
            let cx = (u * sf).floor() as i64;
            let cy = (v * sf).floor() as i64;
            let col = if (cx + cy).rem_euclid(2) == 1 { c2 } else { c };
            [col[0], col[1], col[2], 0.5, rough, 0.0]
        }
        // grid
        1 => {
            let fu = frac(u * sf);
            let fv = frac(v * sf);
            let d = fu.min(1.0 - fu).min(fv).min(1.0 - fv);
            let lw = 0.035f64.max(sf / p.size as f64);
            let line = 1.0 - smooth(lw * 0.5, lw, d);
            [
                mix(c[0], c2[0], line),
                mix(c[1], c2[1], line),
                mix(c[2], c2[2], line),
                0.3 + 0.4 * line,
                rough,
                0.0,
            ]
        }
        // wood
        2 => {
            let dw = fbm(u, v, 1, 3, 2, seed.wrapping_add(41));
            let vw = v + (dw - 0.5) * 0.08;
            let dome = fbm(u, vw, 1, 3, 3, seed);
            let swell = fbm(u, vw, 1, 6, 3, seed.wrapping_add(5));
            let ripple = fbm(u, vw, 2, 14, 2, seed.wrapping_add(11));
            let kv = if s >= 4 { (s / 4) as f64 } else { 1.0 };
            let rad = v * kv + (dome * 1.55 + swell * 0.55 + ripple * 0.08) * sf;
            let phase = frac(rad);
            let ring = smooth(0.75, 0.93, phase) * (1.0 - smooth(0.93, 1.0, phase));
            let ring_var = fbm(u, vw, 1, 8, 2, seed.wrapping_add(23));
            let late = ring * (0.35 + 0.65 * ring_var);
            let broad = fbm(u, v, 1, 4, 3, seed.wrapping_add(17));
            let fiber_med = fbm(u, vw, 2, 36, 3, seed.wrapping_add(7));
            let fiber_fine = fbm(u, vw, 4, 80, 2, seed.wrapping_add(31));
            let fiber = fiber_med * 0.6 + fiber_fine * 0.4;
            let pore_n = fbm(u, vw, 8, 96, 2, seed.wrapping_add(13));
            let pore = smooth(0.7, 0.88, pore_n);
            let base = 1.03 + (broad - 0.5) * 0.12 + (fiber - 0.5) * 0.13;
            let dark = late * 0.15 + pore * 0.09;
            [
                c[0] * (base - dark * 0.82),
                c[1] * (base - dark * 0.98),
                c[2] * (base - dark * 1.18),
                0.55 + (fiber - 0.5) * 0.25 - late * 0.2 - pore * 0.35,
                rough + late * 0.06 + pore * 0.14 - (fiber - 0.5) * 0.04,
                0.0,
            ]
        }
        // marble
        3 => {
            let n = fbm(u, v, 3, 3, 5, seed);
            let t = (u + v) * sf + n * 2.5;
            let v1 = tri(t);
            let v2 = v1 * v1;
            let v4 = v2 * v2;
            let vein = v4 * v4;
            let cloud = 0.92 + 0.08 * n;
            let a = vein * 0.85;
            [
                mix(c[0], c2[0], a) * cloud,
                mix(c[1], c2[1], a) * cloud,
                mix(c[2], c2[2], a) * cloud,
                0.5 - vein * 0.2,
                rough + vein * 0.1,
                0.0,
            ]
        }
        // brushedMetal
        4 => {
            let n = fbm(u, v, 2, 96 * s, 2, seed);
            let fine = rnd(xi, yi, seed.wrapping_add(3));
            let m = 0.94 + 0.05 * n + 0.01 * fine;
            let col = k(m);
            [col[0], col[1], col[2], 0.48 + n * 0.035, rough + (n - 0.5) * 0.05, 1.0]
        }
        // carbonFiber
        5 => {
            let g = sf * 2.0;
            let gu = u * g;
            let gv = v * g;
            let i = gu.floor() as i64;
            let j = gv.floor() as i64;
            let fu = gu - gu.floor();
            let fv = gv - gv.floor();
            let horizontal = (i + j).rem_euclid(2) == 0;
            let q = if horizontal { fv * 2.0 - 1.0 } else { fu * 2.0 - 1.0 };
            let bump = 1.0 - q * q;
            let fibers = if horizontal { tri(fv * 8.0) } else { tri(fu * 8.0) };
            let m = 0.6 + 0.4 * bump;
            let sheen = 0.08 * fibers;
            [
                c[0] * m + sheen,
                c[1] * m + sheen,
                c[2] * m + sheen,
                bump * 0.8,
                rough + 0.1 * (1.0 - bump),
                0.0,
            ]
        }
        // concrete
        6 => {
            let n = fbm(u, v, s, s, 5, seed);
            let sp = rnd(xi, yi, seed.wrapping_add(31));
            let s16 = s * 16;
            let pit = smooth(
                0.82,
                0.9,
                value_noise(u * s16 as f64, v * s16 as f64, s16, s16, seed.wrapping_add(17)),
            );
            let m = (0.82 + 0.25 * n + 0.06 * (sp - 0.5)) * (1.0 - 0.35 * pit);
            let col = k(m);
            [col[0], col[1], col[2], 0.5 + 0.25 * (n - 0.5) - 0.3 * pit, rough - 0.05 * n, 0.0]
        }
        // brick
        7 => {
            let half = s / 2;
            let gv = v * sf;
            let row = gv.floor() as i64;
            let fv = gv - gv.floor();
            let off = if row.rem_euclid(2) == 1 { 0.5 } else { 0.0 };
            let bu = u * half as f64 + off;
            let bi = bu.floor() as i64;
            let fu = bu - bu.floor();
            let dx = fu.min(1.0 - fu) * 2.0;
            let dy = fv.min(1.0 - fv);
            let d = dx.min(dy);
            let mw = 0.075f64.max(2.8 * sf / p.size as f64);
            let mortar = 1.0 - smooth(mw * 0.1, mw * 1.45, d);
            let bx = bi.rem_euclid(half);
            let by = row.rem_euclid(s);
            let var = rnd(bx, by, seed);
            let kt = rnd(bx, by, seed.wrapping_add(19)) - 0.5;
            let n = fbm(u, v, s, s, 3, seed.wrapping_add(5));
            let bm = 0.8 + 0.25 * var + 0.15 * (n - 0.5);
            let mm = 0.9 + 0.1 * n;
            [
                mix(c[0] * bm * (1.0 + 0.08 * kt), c2[0] * mm, mortar),
                mix(c[1] * bm * (1.0 + 0.02 * kt), c2[1] * mm, mortar),
                mix(c[2] * bm * (1.0 - 0.06 * kt), c2[2] * mm, mortar),
                (1.0 - mortar) * (0.75 + 0.1 * n) + mortar * 0.2,
                mix(rough, 0.95, mortar),
                0.0,
            ]
        }
        // fabric
        8 => {
            let gu = u * sf;
            let gv = v * sf;
            let i = gu.floor() as i64;
            let j = gv.floor() as i64;
            let qu = (gu - gu.floor()) * 2.0 - 1.0;
            let qv = (gv - gv.floor()) * 2.0 - 1.0;
            let over = (i + j).rem_euclid(2) == 0;
            let h = if over { 1.0 - qu * qu } else { 1.0 - qv * qv };
            let n = fbm(u, v, 4, 4, 2, seed);
            let m = (0.75 + 0.25 * h) * (0.95 + 0.1 * (n - 0.5));
            let col = k(m);
            [col[0], col[1], col[2], h, rough, 0.0]
        }
        // leather
        9 => {
            let gu = u * sf;
            let gv = v * sf;
            let cx = gu.floor() as i64;
            let cy = gv.floor() as i64;
            let mut f1 = 1e9f64;
            let mut f2 = 1e9f64;
            for dy in -1..=1i64 {
                for dx in -1..=1i64 {
                    let nx = cx + dx;
                    let ny = cy + dy;
                    let wx = nx.rem_euclid(s);
                    let wy = ny.rem_euclid(s);
                    let fx = nx as f64 + rnd(wx, wy, seed) - gu;
                    let fy = ny as f64 + rnd(wx, wy, seed.wrapping_add(1)) - gv;
                    let d = fx * fx + fy * fy;
                    if d < f1 {
                        f2 = f1;
                        f1 = d;
                    } else if d < f2 {
                        f2 = d;
                    }
                }
            }
            let crease = 1.0 - smooth(0.0, 0.12, f2.sqrt() - f1.sqrt());
            let n = fbm(u, v, 4, 4, 3, seed.wrapping_add(3));
            let m = (0.85 + 0.2 * (n - 0.5)) * (1.0 - 0.3 * crease);
            let col = k(m);
            [
                col[0],
                col[1],
                col[2],
                0.6 - 0.4 * crease + 0.1 * (n - 0.5),
                rough + 0.15 * crease,
                0.0,
            ]
        }
        // clapboard
        11 => {
            let gv = v * sf;
            let row = gv.floor() as i64;
            let fv = gv - gv.floor();
            let lap = smooth(0.0, 0.08, fv);
            let grain = fbm(u, v, 3, s * 24, 2, seed.wrapping_add(7));
            let tone = rnd(0, row.rem_euclid(s), seed.wrapping_add(11));
            let m = (0.78 + 0.22 * lap) * (0.94 + 0.12 * (grain - 0.5)) * (0.97 + 0.06 * tone);
            let col = k(m);
            [col[0], col[1], col[2], 0.2 + 0.7 * fv, rough + 0.1 * (1.0 - lap), 0.0]
        }
        // shiplap
        12 => {
            let gv = v * sf;
            let row = gv.floor() as i64;
            let fv = gv - gv.floor();
            let gw = 0.04f64.max(1.5 * sf / p.size as f64);
            let (gap, var) = if butt_joints <= 0 {
                let g = 1.0 - smooth(gw * 0.5, gw, fv.min(1.0 - fv));
                (g, rnd(0, row.rem_euclid(s), seed))
            } else {
                let bj_f = butt_joints as f64;
                let bu = u * bj_f + rnd(0, row.rem_euclid(s), seed.wrapping_add(11));
                let bi = bu.floor() as i64;
                let fu = bu - bu.floor();
                let g = if butt_joints == 2 && board_aspect == 1.0 {
                    let d = (fu.min(1.0 - fu) * 0.5 * sf).min(fv.min(1.0 - fv));
                    1.0 - smooth(gw * 0.5, gw, d)
                } else {
                    let du = (fu.min(1.0 - fu) * sf * board_aspect) / bj_f;
                    let gw_u = gw.max(1.5 * sf * board_aspect / p.size as f64);
                    let gap_u = 1.0 - smooth(gw_u * 0.5, gw_u, du);
                    let gap_v = 1.0 - smooth(gw * 0.5, gw, fv.min(1.0 - fv));
                    gap_u.max(gap_v)
                };
                (g, rnd(bi.rem_euclid(butt_joints), row.rem_euclid(s), seed))
            };
            let grain = fbm(u, v, 4, s * 24, 2, seed.wrapping_add(7));
            let bm = 0.8 + 0.25 * var + 0.12 * (grain - 0.5);
            [
                mix(c[0] * bm, c2[0], gap),
                mix(c[1] * bm, c2[1], gap),
                mix(c[2] * bm, c2[2], gap),
                (1.0 - gap) * (0.7 + 0.1 * grain) + gap * 0.15,
                mix(rough, 0.95, gap),
                0.0,
            ]
        }
        // stucco
        13 => {
            let n = fbm(u, v, s, s, 5, seed);
            let sp = rnd(xi, yi, seed.wrapping_add(31));
            let trowel = fbm(u, v, s * 8, s * 8, 2, seed.wrapping_add(13));
            let col = k(0.9 + 0.14 * (n - 0.5) + 0.05 * (sp - 0.5));
            [
                col[0],
                col[1],
                col[2],
                0.5 + 0.3 * (trowel - 0.5) + 0.12 * (sp - 0.5),
                rough + 0.05 * (trowel - 0.5),
                0.0,
            ]
        }
        // shingle
        14 => {
            let half = s / 2;
            let gv = v * sf;
            let row = gv.floor() as i64;
            let fv = gv - gv.floor();
            let off = if row.rem_euclid(2) == 1 { 0.5 } else { 0.0 };
            let bu = u * half as f64 + off;
            let bi = bu.floor() as i64;
            let fu = bu - bu.floor();
            let gap = 1.0 - smooth(0.02, 0.05, fu.min(1.0 - fu));
            let var = rnd(bi.rem_euclid(half), row.rem_euclid(s), seed);
            let grit = fbm(u, v, s * 8, s * 8, 2, seed.wrapping_add(5));
            let bm = (0.8 + 0.3 * var + 0.1 * (grit - 0.5)) * (1.0 - 0.35 * smooth(0.85, 1.0, fv));
            [
                mix(c[0] * bm, c2[0], gap),
                mix(c[1] * bm, c2[1], gap),
                mix(c[2] * bm, c2[2], gap),
                (1.0 - gap) * (0.25 + 0.6 * fv) + gap * 0.1,
                mix(rough, 0.95, gap),
                0.0,
            ]
        }
        // subwayTile
        15 => {
            let half = s / 2;
            let gv = v * sf;
            let row = gv.floor() as i64;
            let fv = gv - gv.floor();
            let off = if row.rem_euclid(2) == 1 { 0.5 } else { 0.0 };
            let bu = u * half as f64 + off;
            let bi = bu.floor() as i64;
            let fu = bu - bu.floor();
            let dx = fu.min(1.0 - fu) * 2.0;
            let dy = fv.min(1.0 - fv);
            let d = dx.min(dy);
            let gw = 0.035f64.max(2.2 * sf / p.size as f64);
            let grout = 1.0 - smooth(gw * 0.25, gw * 1.25, d);
            let bevel = smooth(gw * 0.8, gw * 3.0, d);
            let var = rnd(bi.rem_euclid(half), row.rem_euclid(s), seed);
            let n = fbm(u, v, s, s, 2, seed.wrapping_add(7));
            let tm = 0.94 + 0.08 * var + 0.03 * (n - 0.5);
            let gm = 0.92 + 0.12 * n;
            [
                mix(c[0] * tm, c2[0] * gm, grout),
                mix(c[1] * tm, c2[1] * gm, grout),
                mix(c[2] * tm, c2[2] * gm, grout),
                (1.0 - grout) * (0.72 + 0.16 * bevel + 0.04 * (n - 0.5)) + grout * 0.15,
                mix(rough, 0.92, grout),
                0.0,
            ]
        }
        // stackedTile
        16 => {
            let half = (s / 2).max(1);
            let gu = u * half as f64;
            let gv = v * sf;
            let bi = gu.floor() as i64;
            let row = gv.floor() as i64;
            let fu = gu - gu.floor();
            let fv = gv - gv.floor();
            let dx = fu.min(1.0 - fu) * 2.0;
            let dy = fv.min(1.0 - fv);
            let d = dx.min(dy);
            let gw = 0.032f64.max(2.2 * sf / p.size as f64);
            let grout = 1.0 - smooth(gw * 0.25, gw * 1.25, d);
            let bevel = smooth(gw * 0.8, gw * 2.6, d);
            let var = rnd(bi.rem_euclid(half), row.rem_euclid(s), seed);
            let n = fbm(u, v, s, s, 3, seed.wrapping_add(11));
            let tm = 0.92 + 0.12 * var + 0.06 * (n - 0.5);
            let gm = 0.92 + 0.12 * n;
            [
                mix(c[0] * tm, c2[0] * gm, grout),
                mix(c[1] * tm, c2[1] * gm, grout),
                mix(c[2] * tm, c2[2] * gm, grout),
                (1.0 - grout) * (0.74 + 0.14 * bevel + 0.05 * (n - 0.5)) + grout * 0.12,
                mix(rough, 0.94, grout),
                0.0,
            ]
        }
        // herringbone
        17 => {
            let gu = u * sf;
            let gv = v * sf;
            let ix = gu.floor() as i64;
            let iy = gv.floor() as i64;
            let fx = gu - gu.floor();
            let fy = gv - gv.floor();
            let m = (ix - iy).rem_euclid(4);
            let (tx, ty, d) = if m == 0 {
                (ix, iy, fx.min(fy.min(1.0 - fy)))
            } else if m == 1 {
                (ix - 1, iy, (1.0 - fx).min(fy.min(1.0 - fy)))
            } else if m == 2 {
                (ix, iy - 1, (1.0 - fy).min(fx.min(1.0 - fx)))
            } else {
                (ix, iy, fy.min(fx.min(1.0 - fx)))
            };
            let gw = 0.03f64.max(1.8 * sf / p.size as f64);
            let grout = 1.0 - smooth(gw * 0.25, gw * 1.25, d);
            let var = rnd(tx.rem_euclid(s), ty.rem_euclid(s), seed);
            let grain = if m == 0 || m == 1 {
                fbm(u, v, s, s * 6, 2, seed.wrapping_add(5))
            } else {
                fbm(u, v, s * 6, s, 2, seed.wrapping_add(9))
            };
            let bm = 0.84 + 0.22 * var + 0.14 * (grain - 0.5);
            [
                mix(c[0] * bm, c2[0], grout),
                mix(c[1] * bm, c2[1], grout),
                mix(c[2] * bm, c2[2], grout),
                (1.0 - grout) * (0.72 + 0.14 * grain) + grout * 0.15,
                mix(rough, 0.92, grout),
                0.0,
            ]
        }
        // hexTile
        18 => {
            let gu = u * sf;
            let gv = v * sf;
            let cy0 = gv.floor() as i64;
            let mut f1 = 1e9f64;
            let mut f2 = 1e9f64;
            let mut bx = 0i64;
            let mut by = 0i64;
            for dy in -1..=1i64 {
                let ny = cy0 + dy;
                let wy = ny.rem_euclid(s);
                let row_off = if wy.rem_euclid(2) == 1 { 0.5 } else { 0.0 };
                let cx0 = (gu - row_off).floor() as i64;
                for dx in -1..=1i64 {
                    let nx = cx0 + dx;
                    let wx = nx.rem_euclid(s);
                    let px = nx as f64 + row_off - gu;
                    let py = ny as f64 - gv;
                    let dist2 = px * px + py * py;
                    if dist2 < f1 {
                        f2 = f1;
                        f1 = dist2;
                        bx = wx;
                        by = wy;
                    } else if dist2 < f2 {
                        f2 = dist2;
                    }
                }
            }
            let d = (f2.sqrt() - f1.sqrt()) * 0.5;
            let gw = 0.032f64.max(2.0 * sf / p.size as f64);
            let grout = 1.0 - smooth(gw * 0.25, gw * 1.25, d);
            let var = rnd(bx, by, seed);
            let n = fbm(u, v, s, s, 2, seed.wrapping_add(13));
            let tm = 0.92 + 0.12 * var + 0.04 * (n - 0.5);
            let gm = 0.92 + 0.1 * n;
            [
                mix(c[0] * tm, c2[0] * gm, grout),
                mix(c[1] * tm, c2[1] * gm, grout),
                mix(c[2] * tm, c2[2] * gm, grout),
                (1.0 - grout) * (0.76 + 0.08 * smooth(gw, gw * 2.5, d)) + grout * 0.14,
                mix(rough, 0.94, grout),
                0.0,
            ]
        }
        // terrazzo
        19 => {
            let gu = u * sf;
            let gv = v * sf;
            let cx = gu.floor() as i64;
            let cy = gv.floor() as i64;
            let mut f1 = 1e9f64;
            let mut f2 = 1e9f64;
            let mut bx = 0i64;
            let mut by = 0i64;
            for dy in -1..=1i64 {
                for dx in -1..=1i64 {
                    let nx = cx + dx;
                    let ny = cy + dy;
                    let wx = nx.rem_euclid(s);
                    let wy = ny.rem_euclid(s);
                    let px = nx as f64 + 0.15 + 0.7 * rnd(wx, wy, seed) - gu;
                    let py = ny as f64 + 0.15 + 0.7 * rnd(wx, wy, seed.wrapping_add(1)) - gv;
                    let dist2 = px * px + py * py;
                    if dist2 < f1 {
                        f2 = f1;
                        f1 = dist2;
                        bx = wx;
                        by = wy;
                    } else if dist2 < f2 {
                        f2 = dist2;
                    }
                }
            }
            let chip_present = rnd(bx, by, seed.wrapping_add(3));
            let chip_rad = 0.16 + 0.18 * rnd(bx, by, seed.wrapping_add(5));
            let d_edge = f2.sqrt() - f1.sqrt();
            let chip_mask = if chip_present > 0.42 {
                (1.0 - smooth(chip_rad * 0.85, chip_rad, f1.sqrt())) * smooth(0.02, 0.07, d_edge)
            } else {
                0.0
            };
            let s2 = s * 2;
            let gu2 = u * s2 as f64;
            let gv2 = v * s2 as f64;
            let cx2 = gu2.floor() as i64;
            let cy2 = gv2.floor() as i64;
            let mut g1 = 1e9f64;
            let mut bx2 = 0i64;
            let mut by2 = 0i64;
            for dy in -1..=1i64 {
                for dx in -1..=1i64 {
                    let nx = cx2 + dx;
                    let ny = cy2 + dy;
                    let wx = nx.rem_euclid(s2);
                    let wy = ny.rem_euclid(s2);
                    let px = nx as f64 + 0.15 + 0.7 * rnd(wx, wy, seed.wrapping_add(17)) - gu2;
                    let py = ny as f64 + 0.15 + 0.7 * rnd(wx, wy, seed.wrapping_add(19)) - gv2;
                    let dist2 = px * px + py * py;
                    if dist2 < g1 {
                        g1 = dist2;
                        bx2 = wx;
                        by2 = wy;
                    }
                }
            }
            let fleck_present = rnd(bx2, by2, seed.wrapping_add(23));
            let fleck_mask =
                if fleck_present > 0.58 { 1.0 - smooth(0.16, 0.22, g1.sqrt()) } else { 0.0 };
            let tone1 = 0.55 + 0.65 * rnd(bx, by, seed.wrapping_add(7));
            let tone2 = 0.45 + 0.75 * rnd(bx2, by2, seed.wrapping_add(29));
            let n = fbm(u, v, s * 2, s * 2, 3, seed.wrapping_add(11));
            let bm = 0.94 + 0.1 * (n - 0.5);
            let r0 = mix(c[0] * bm, c2[0] * tone2, fleck_mask * 0.85);
            let g0 = mix(c[1] * bm, c2[1] * tone2, fleck_mask * 0.85);
            let b0 = mix(c[2] * bm, c2[2] * tone2, fleck_mask * 0.85);
            [
                mix(r0, c2[0] * tone1, chip_mask),
                mix(g0, c2[1] * tone1, chip_mask),
                mix(b0, c2[2] * tone1, chip_mask),
                0.55 + 0.08 * (n - 0.5) + 0.1 * chip_mask + 0.04 * fleck_mask,
                mix(rough + 0.12, 0.08f64.max(rough - 0.1), chip_mask.max(fleck_mask)),
                0.0,
            ]
        }
        20 => shade_bark(p, u, v).0,
        // rust
        _ => {
            let n = fbm(u, v, s, s, 5, seed);
            let patch = smooth(0.45, 0.6, n);
            let detail = fbm(u, v, s * 8, s * 8, 3, seed.wrapping_add(9));
            let mm = 0.9 + 0.1 * detail;
            let rm = 0.7 + 0.5 * detail;
            [
                mix(c2[0] * mm, c[0] * rm, patch),
                mix(c2[1] * mm, c[1] * rm, patch),
                mix(c2[2] * mm, c[2] * rm, patch),
                0.4 + 0.4 * patch * detail + 0.1 * patch,
                mix(0.35, rough, patch),
                1.0 - patch,
            ]
        }
    }
}

/// Species-neutral braided furrowed bark kernel (`kind == 20`): returns
/// `([r, g, b, h, rough, metal], ao)`. Albedo is derived strictly from `color`
/// and `color2` with luminance variation only. Matches
/// `three-live/src/plugins/procedural.ts` `kind === 20` operation-for-operation.
fn shade_bark(p: &PresetParams, u: f64, v: f64) -> ([f64; 6], f64) {
    let sb = |o: u32| p.seed.wrapping_add(o);
    let px = p.scale;
    let py = ((p.scale + 3) / 4).max(1);
    let w_px = ((px + 2) / 3).max(1);
    let pxf = px as f64;
    let pyf = py as f64;
    let c = p.color;
    let c2 = p.color2;
    let rough = p.roughness;
    let w_slow = fbm(u, v, w_px, py, 2, sb(1)) - 0.5;
    let w_pinch = fbm(u, v, px, py * 2, 2, sb(5)) - 0.5;
    let w_jag = fbm(u, v, px * 3, py * 6, 2, sb(9)) - 0.5;
    let sh = w_slow * 1.15 + w_jag * 0.34;
    let ph_a = u * pxf + sh + w_pinch * 0.68;
    let ph_b = u * pxf + 0.5 + sh - w_pinch * 0.62;
    let wu = u + (sh + w_pinch * 0.28) / pxf;
    let d_a = 0.42 + 0.58 * smooth(0.28, 0.68, fbm(u, v, px, py, 2, sb(13)));
    let d_b = 0.28 + 0.72 * smooth(0.32, 0.7, fbm(u + 0.5 / pxf, v + 0.37, px, py, 2, sb(17)));
    let t_a = tri(ph_a);
    let t_b = tri(ph_b);
    let ridge = (1.0 - (1.0 - smooth(0.0, 0.36, t_a)) * d_a)
        * (1.0 - (1.0 - smooth(0.0, 0.32, t_b)) * d_b * 0.9);
    let dome = mix(1.0, 0.74 + 0.26 * smooth(0.0, 0.85, t_a.min(mix(1.0, t_b, d_b))), ridge);
    let sp_mod = smooth(0.38, 0.72, fbm(wu, v, px * 2, py * 3, 2, sb(21)));
    let split =
        (1.0 - smooth(0.0, 0.24, tri(wu * (px * 2) as f64 + w_jag * 0.6))) * sp_mod * 0.46 * ridge;
    let f_py = py * 5;
    let f_pyf = f_py as f64;
    let flk_v = v * f_pyf + value_noise(ph_a, v * pyf, px, py, sb(25)) * 2.9;
    let flk_gate = smooth(0.52, 0.84, value_noise(ph_a, v * f_pyf, px, f_py, sb(29))) * ridge;
    let flake = (1.0 - smooth(0.0, 0.13, tri(flk_v))) * flk_gate * 0.26;
    let flk_step = (value_noise(ph_a, flk_v, px, f_py, sb(31)) - 0.5) * flk_gate;
    let fiber = fbm(wu, v, px * 5, py * 6, 3, sb(35));
    let grit = fbm(u, v, px * 9, px * 5, 2, sb(41));
    let mottle = fbm(u, v, (px / 4).max(1), ((py + 1) / 2).max(1), 2, sb(47));
    let p_tone = value_noise(ph_a, v * (py * 2) as f64, px, py * 2, sb(53));
    let surf = (ridge - split - flake).max(0.0);
    let col_t = smooth(0.08, 0.8, surf);
    let p_lum = 0.8
        + 0.34 * (p_tone - 0.5)
        + 0.26 * (mottle - 0.5)
        + 0.36 * (fiber - 0.5)
        + 0.2 * (grit - 0.5)
        + 0.18 * dome
        + 0.18 * flk_step;
    let f_lum = 0.72 + 0.42 * fiber + 0.16 * (grit - 0.5);
    let h = 0.26
        + 0.18 * (surf * dome)
        + 0.04 * flk_step
        + 0.03 * (p_tone - 0.5) * ridge
        + 0.042 * (fiber - 0.5) * (0.35 + 0.65 * ridge)
        + 0.02 * (grit - 0.5);
    let ro = mix((rough + 0.06).min(0.99), (rough - 0.08).max(0.05), surf * (0.65 + 0.35 * fiber));
    (
        [
            mix(c2[0] * f_lum, c[0] * p_lum, col_t),
            mix(c2[1] * f_lum, c[1] * p_lum, col_t),
            mix(c2[2] * f_lum, c[2] * p_lum, col_t),
            h,
            ro,
            0.0,
        ],
        0.28 + 0.72 * smooth(0.0, 0.96, surf),
    )
}

#[inline]
fn shade_with_ao(
    p: &PresetParams,
    u: f64,
    v: f64,
    xi: i64,
    yi: i64,
    butt_joints: i64,
    board_aspect: f64,
) -> ([f64; 6], f64) {
    if p.kind == 20 {
        shade_bark(p, u, v)
    } else {
        (shade(p, u, v, xi, yi, butt_joints, board_aspect), 1.0)
    }
}

/// Generates the three RGBA8 maps for a canonicalized preset.
pub fn generate_material_preset(p: &PresetParams) -> PresetMaps {
    generate_material_preset_with_options(p, 2, 1.0)
}

/// Generates the three RGBA8 maps for a canonicalized preset with optional `shiplap` board layout
/// overrides (`butt_joints` in `0..=16`, `board_aspect` in `0.125..=16.0`).
pub fn generate_material_preset_with_options(
    p: &PresetParams,
    butt_joints: i64,
    board_aspect: f64,
) -> PresetMaps {
    let n = p.size;
    let nf = n as f64;
    let bj = butt_joints.clamp(0, 16);
    let aspect = if board_aspect.is_finite() && board_aspect > 0.0 {
        board_aspect.clamp(0.125, 16.0)
    } else {
        1.0
    };
    let mut albedo = vec![0u8; n * n * 4];
    let mut orm = vec![0u8; n * n * 4];
    let mut height = vec![0f64; n * n];
    for y in 0..n {
        let v = (y as f64 + 0.5) / nf;
        for x in 0..n {
            let u = (x as f64 + 0.5) / nf;
            let (t, ao) = shade_with_ao(p, u, v, x as i64, y as i64, bj, aspect);
            let o = (y * n + x) * 4;
            albedo[o] = to_byte(t[0]);
            albedo[o + 1] = to_byte(t[1]);
            albedo[o + 2] = to_byte(t[2]);
            albedo[o + 3] = 255;
            orm[o] = to_byte(ao);
            orm[o + 1] = to_byte(t[4]);
            orm[o + 2] = to_byte(t[5]);
            orm[o + 3] = 255;
            height[y * n + x] = t[3];
        }
    }
    let normal = height_to_normal(&height, n, p.normal_strength);
    PresetMaps { albedo, normal, orm }
}

/// Converts a seamlessly wrapping `n × n` height field into a tangent-space normal map (glTF /
/// OpenGL convention) using wrap-around central differences. Shared by the presets and by AI
/// textures (`crate::ai_texture`); mirrors `heightToNormal` in `procedural.ts`.
pub fn height_to_normal(height: &[f64], n: usize, normal_strength: f64) -> Vec<u8> {
    let nf = n as f64;
    let mut normal = vec![0u8; n * n * 4];
    let sscale = normal_strength * nf * 0.0625;
    for y in 0..n {
        let yu = (y + n - 1) % n;
        let yd = (y + 1) % n;
        for x in 0..n {
            let xl = (x + n - 1) % n;
            let xr = (x + 1) % n;
            let dx = height[y * n + xr] - height[y * n + xl];
            let dy = height[yd * n + x] - height[yu * n + x];
            let nx = -dx * sscale;
            let ny = dy * sscale;
            let inv = 1.0 / (nx * nx + ny * ny + 1.0).sqrt();
            let o = (y * n + x) * 4;
            normal[o] = to_byte(nx * inv * 0.5 + 0.5);
            normal[o + 1] = to_byte(ny * inv * 0.5 + 0.5);
            normal[o + 2] = to_byte(inv * 0.5 + 0.5);
            normal[o + 3] = 255;
        }
    }
    normal
}

/// Quantizes a `[0, 1]` channel value to a byte (round half up, clamped).
#[inline]
pub(crate) fn unit_to_byte(v: f64) -> u8 {
    to_byte(v)
}

#[cfg(feature = "boa")]
fn arg_f64(args: &[JsValue], i: usize, ctx: &mut Context) -> JsResult<f64> {
    Ok(args.get(i).map(|v| v.to_number(ctx)).transpose()?.unwrap_or(0.0))
}

#[cfg(feature = "boa")]
fn native_material_preset_impl(
    args: &[JsValue],
    context: &mut Context,
    with_ext: bool,
) -> JsResult<JsValue> {
    let mut a = [0f64; 12];
    for (i, slot) in a.iter_mut().enumerate() {
        *slot = arg_f64(args, i, context)?;
    }
    if a.iter().any(|v| !v.is_finite())
        || a[0] < 0.0
        || a[0] >= MATERIAL_PRESETS.len() as f64
        || !(4.0..=512.0).contains(&a[1])
        || !(1.0..=256.0).contains(&a[2])
        || a[0].fract() != 0.0
        || a[1].fract() != 0.0
        || a[2].fract() != 0.0
        || a[3] < 0.0
        || a[3] > u32::MAX as f64
        || a[3].fract() != 0.0
    {
        return Ok(JsValue::null());
    }
    let (butt_joints, board_aspect) = if with_ext {
        let bj = arg_f64(args, 12, context)?;
        let ba = arg_f64(args, 13, context)?;
        if !bj.is_finite()
            || !ba.is_finite()
            || bj.fract() != 0.0
            || !(0.0..=16.0).contains(&bj)
            || !(0.125..=16.0).contains(&ba)
        {
            return Ok(JsValue::null());
        }
        (bj as i64, ba)
    } else {
        (2, 1.0)
    };
    let p = PresetParams {
        kind: a[0] as u32,
        size: a[1] as usize,
        scale: a[2] as i64,
        seed: a[3] as u32,
        color: [a[4], a[5], a[6]],
        color2: [a[7], a[8], a[9]],
        roughness: a[10],
        normal_strength: a[11],
    };
    let maps = generate_material_preset_with_options(&p, butt_joints, board_aspect);
    let mk = |bytes: &[u8], ctx: &mut Context| -> JsResult<JsValue> {
        Ok(crate::usdz::js_uint8_array_from_slice(bytes, ctx)?.into())
    };
    let albedo = mk(&maps.albedo, context)?;
    let normal = mk(&maps.normal, context)?;
    let orm = mk(&maps.orm, context)?;
    Ok(JsArray::from_iter([albedo, normal, orm], context).into())
}

/// `__three_live_native_material_preset__(kind, size, scale, seed, r, g, b, r2, g2, b2,
/// roughness, normalStrength)` -> `[albedo, normal, orm]` RGBA8 `Uint8Array`s, or `null` when
/// the parameters are out of range (the JS caller then uses its own kernels).
#[cfg(feature = "boa")]
pub fn native_material_preset(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    native_material_preset_impl(args, context, false)
}

/// Extended variant accepting `(..., buttJoints, boardAspect)` for `shiplap` plank customization
/// without altering the ABI v1 12-argument kernel signature.
#[cfg(feature = "boa")]
pub fn native_material_preset_ext(
    _this: &JsValue,
    args: &[JsValue],
    context: &mut Context,
) -> JsResult<JsValue> {
    native_material_preset_impl(args, context, true)
}

/// Registers `__three_live_native_material_preset__` and `_ext__` on the global object.
#[cfg(feature = "boa")]
pub fn register_native_material_callables(context: &mut Context) -> JsResult<()> {
    context.register_global_builtin_callable(
        js_string!("__three_live_native_material_preset__"),
        12,
        NativeFunction::from_fn_ptr(native_material_preset),
    )?;
    context.register_global_builtin_callable(
        js_string!("__three_live_native_material_preset_ext__"),
        14,
        NativeFunction::from_fn_ptr(native_material_preset_ext),
    )
}

/// FNV-1a 32-bit checksum used by the cross-language parity tests.
pub fn fnv1a32(bytes: &[u8]) -> u32 {
    let mut h = 0x811c_9dc5u32;
    for &b in bytes {
        h ^= b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn params(kind: u32, size: usize, scale: i64) -> PresetParams {
        PresetParams {
            kind,
            size,
            scale,
            seed: 1,
            color: [0.55, 0.35, 0.17],
            color2: [0.9, 0.9, 0.88],
            roughness: 0.6,
            normal_strength: 1.0,
        }
    }

    #[test]
    fn presets_are_deterministic_seamless_and_in_range() {
        for kind in 0..MATERIAL_PRESETS.len() as u32 {
            let scale = if kind == 7 { 8 } else { 4 };
            let a = generate_material_preset(&params(kind, 32, scale));
            let b = generate_material_preset(&params(kind, 32, scale));
            assert_eq!(
                fnv1a32(&a.albedo),
                fnv1a32(&b.albedo),
                "{}",
                MATERIAL_PRESETS[kind as usize]
            );
            assert!(a.albedo.chunks_exact(4).all(|p| p[3] == 255));
            if kind == 20 {
                // bark packs genuine cavity AO into orm.R.
                assert!(a.orm.chunks_exact(4).all(|p| p[3] == 255));
                let min_ao = a.orm.chunks_exact(4).map(|p| p[0]).min().unwrap();
                let max_ao = a.orm.chunks_exact(4).map(|p| p[0]).max().unwrap();
                assert!(
                    min_ao < 140 && max_ao > 235,
                    "bark orm.R cavity range too narrow: {}..{}",
                    min_ao,
                    max_ao
                );
            } else {
                assert!(a.orm.chunks_exact(4).all(|p| p[0] == 255 && p[3] == 255));
            }
            // Normals point outward (blue >= 128) everywhere.
            assert!(a.normal.chunks_exact(4).all(|p| p[2] >= 128));
            // Seamless: shading (including cavity AO) is exactly periodic with period 1 in u and v.
            let p = params(kind, 32, scale);
            for (u, v) in [(0.013, 0.37), (0.37, 0.81), (0.81, 0.013), (0.5, 0.5)] {
                let (base, ao0) = shade_with_ao(&p, u, v, 3, 5, 2, 1.0);
                let (du, aou) = shade_with_ao(&p, u + 1.0, v, 3, 5, 2, 1.0);
                let (dv, aov) = shade_with_ao(&p, u, v + 1.0, 3, 5, 2, 1.0);
                for c in 0..6 {
                    assert!(
                        (base[c] - du[c]).abs() < 1e-6 && (base[c] - dv[c]).abs() < 1e-6,
                        "{} not periodic on channel {} at ({}, {})",
                        MATERIAL_PRESETS[kind as usize],
                        c,
                        u,
                        v
                    );
                }
                assert!(
                    (ao0 - aou).abs() < 1e-6 && (ao0 - aov).abs() < 1e-6,
                    "{} AO not periodic at ({}, {})",
                    MATERIAL_PRESETS[kind as usize],
                    u,
                    v
                );
            }
            // Seeds change the result (checkerboard, grid, and carbonFiber are seed-free).
            let mut q = params(kind, 32, scale);
            q.seed = 2;
            let c = generate_material_preset(&q);
            if kind >= 2 && kind != 5 {
                assert_ne!(fnv1a32(&a.albedo), fnv1a32(&c.albedo));
            }
        }
    }

    #[test]
    fn rust_preset_metalness_tracks_patches_and_brushed_metal_is_metal() {
        let m = generate_material_preset(&params(4, 16, 1));
        assert!(m.orm.chunks_exact(4).all(|p| p[2] == 255));
        let r = generate_material_preset(&params(10, 64, 4));
        let metal: Vec<u8> = r.orm.chunks_exact(4).map(|p| p[2]).collect();
        assert!(metal.iter().any(|&b| b > 200) && metal.iter().any(|&b| b < 50));
    }

    #[test]
    fn bark_is_species_neutral_has_cavity_ao_and_safe_normals() {
        // Grayscale inputs must yield strictly neutral grayscale albedo (no hardcoded hue tint).
        let mut gs = params(20, 64, 12);
        gs.color = [0.5, 0.5, 0.5];
        gs.color2 = [0.18, 0.18, 0.18];
        gs.roughness = 0.92;
        gs.normal_strength = 1.0;
        let gm = generate_material_preset(&gs);
        assert!(
            gm.albedo.chunks_exact(4).all(|px| px[0] == px[1] && px[1] == px[2]),
            "bark albedo must be strictly neutral for grayscale inputs"
        );
        // Packed cavity AO in orm.R has genuine furrow-to-ridge range; non-metallic; safe outward normals.
        let ao_min = gm.orm.chunks_exact(4).map(|px| px[0]).min().unwrap();
        let ao_max = gm.orm.chunks_exact(4).map(|px| px[0]).max().unwrap();
        let nz_min = gm.normal.chunks_exact(4).map(|px| px[2]).min().unwrap();
        assert!(
            ao_min < 120 && ao_max > 240,
            "expected bark cavity AO range, got {ao_min}..{ao_max}"
        );
        assert!(gm.orm.chunks_exact(4).all(|px| px[2] == 0), "bark must be non-metallic");
        assert!(nz_min > 140, "bark normal.z must stay safely outward, got min {nz_min}");
        // Edge-case scales (1, odd 3/7, max 256), u32::MAX seed, and rough 0/1 bounds stay periodic.
        for &(sc, ro) in &[(1, 0.0), (3, 0.92), (7, 1.0), (256, 0.5)] {
            let mut ep = params(20, 16, sc);
            ep.seed = u32::MAX;
            ep.roughness = ro;
            let (a, ao_a) = shade_with_ao(&ep, 0.17, 0.43, 0, 0, 2, 1.0);
            let (b, ao_b) = shade_with_ao(&ep, 1.17, 1.43, 0, 0, 2, 1.0);
            assert!((0.05..=0.99).contains(&a[4]), "bark roughness out of range: {}", a[4]);
            for c in 0..6 {
                assert!((a[c] - b[c]).abs() < 1e-6);
            }
            assert!((ao_a - ao_b).abs() < 1e-6);
        }
        let mut s1 = params(20, 32, 1);
        s1.seed = u32::MAX;
        assert_eq!(generate_material_preset(&s1).albedo.len(), 32 * 32 * 4);
    }

    #[test]
    fn shiplap_custom_butt_joints_and_aspect_are_periodic_and_distinct() {
        let p = params(12, 64, 8);
        let def = generate_material_preset(&p);
        let expl_def = generate_material_preset_with_options(&p, 2, 1.0);
        assert_eq!(fnv1a32(&def.albedo), fnv1a32(&expl_def.albedo));
        let no_butt = generate_material_preset_with_options(&p, 0, 1.0);
        let one_butt = generate_material_preset_with_options(&p, 1, 4.0);
        assert_ne!(fnv1a32(&def.albedo), fnv1a32(&no_butt.albedo));
        assert_ne!(fnv1a32(&def.albedo), fnv1a32(&one_butt.albedo));
        for &(bj, aspect) in &[(0i64, 1.0f64), (1, 4.0), (3, 0.5)] {
            for (u, v) in [(0.013, 0.37), (0.37, 0.81), (0.81, 0.013)] {
                let base = shade(&p, u, v, 3, 5, bj, aspect);
                let du = shade(&p, u + 1.0, v, 3, 5, bj, aspect);
                let dv = shade(&p, u, v + 1.0, 3, 5, bj, aspect);
                for c in 0..6 {
                    assert!(
                        (base[c] - du[c]).abs() < 1e-6 && (base[c] - dv[c]).abs() < 1e-6,
                        "shiplap(bj={}, aspect={}) not periodic on channel {}",
                        bj,
                        aspect,
                        c
                    );
                }
            }
        }
    }
}

/// FNV-1a hashes of `[albedo, normal, orm]` for [`parity_params`]. The JS kernels in
/// `three-live/tests/three_procedural_test.ts` assert the same constants, proving the Web
/// worker and Boa outputs are byte-identical.
#[cfg(test)]
pub(crate) const PARITY_HASHES: [[u32; 3]; 21] = [
    [1790197189, 3455663557, 2500509125],
    [1478526405, 1444740549, 2500509125],
    [1668455545, 1884747166, 1856858318],
    [3324647719, 2659050445, 2746743098],
    [2185805582, 4034745237, 2813262117],
    [1265016261, 4205602757, 4063555013],
    [2375540222, 4017094934, 479134790],
    [1449572113, 660517082, 1374078405],
    [2095234875, 3455663557, 2500509125],
    [716167143, 2720860795, 1956285490],
    [1433902205, 225922196, 1140331227],
    [2879227610, 86556101, 3183034821],
    [2228436477, 3962713919, 1688941221],
    [2992030057, 328505037, 1497047177],
    [99483332, 3581188677, 3709900229],
    [1532368117, 3730242301, 133661125],
    [2840381412, 608722092, 1357996229],
    [1148535115, 1932108236, 2503758469],
    [3795243846, 562294213, 26565061],
    [3285246919, 2819087971, 4232698287],
    [867345037, 558541436, 3920655910],
];

#[cfg(test)]
mod parity {
    use super::*;
    #[test]
    fn native_kernels_match_pinned_cross_language_hashes() {
        for kind in 0..MATERIAL_PRESETS.len() as u32 {
            let m = generate_material_preset(&parity_params(kind));
            let got = [fnv1a32(&m.albedo), fnv1a32(&m.normal), fnv1a32(&m.orm)];
            assert_eq!(got, PARITY_HASHES[kind as usize], "{}", MATERIAL_PRESETS[kind as usize]);
        }
    }
}

/// Fixed parameters shared with `three-live/tests/three_procedural_test.ts`
/// (`color: 0x996633`, `color2: 0xd9d9cc`, `seed: 7`, `size: 64`).
#[cfg(test)]
pub(crate) fn parity_params(kind: u32) -> PresetParams {
    PresetParams {
        kind,
        size: 64,
        scale: [8, 8, 10, 3, 1, 8, 4, 8, 32, 12, 4, 8, 8, 4, 8, 8, 8, 8, 8, 6, 12][kind as usize],
        seed: 7,
        color: [153.0 / 255.0, 102.0 / 255.0, 51.0 / 255.0],
        color2: [217.0 / 255.0, 217.0 / 255.0, 204.0 / 255.0],
        roughness: 0.5,
        normal_strength: 1.25,
    }
}
