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
pub const MATERIAL_PRESETS: [&str; 24] = [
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
    "asphalt",
    "soil",
    "turf",
];

/// Bitmask of preset `kind` indices that pack cavity AO into `orm.R` (shared with JS).
/// Covers the 13 relief presets (`wood`, `concrete`, `brick`, `fabric`, `rust`, `clapboard`,
/// `shiplap`, `stucco`, `shingle`, `subwayTile`, `stackedTile`, `herringbone`, `hexTile`),
/// `bark`, and the 3 outdoor presets (`asphalt`, `soil`, `turf`).
pub const AO_PRESET_MASK: u32 = 0x00f7_fdc4;

/// Returns `true` when preset `kind` encodes cavity AO into `orm.R` (wired to `aoMap`).
#[inline]
pub const fn preset_has_ao(kind: u32) -> bool {
    kind < 32 && ((AO_PRESET_MASK >> kind) & 1) != 0
}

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

/// Optional per-preset layout and style knobs (M2; all default cleanly for backwards compatibility).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PresetOptions {
    /// `shiplap` (kind 12): staggered vertical butt joints per row (`0..=16`, default `2`).
    pub butt_joints: i64,
    /// `shiplap` (kind 12): tile aspect compensation (`0.125..=16.0`, default `1.0`).
    pub board_aspect: f64,
    /// `wood` (kind 2): `0` = `'cathedral'` (default), `1` = `'straight'`.
    pub grain: u8,
    /// `wood` (kind 2): ring wobble intensity (`0.0..=1.0`, default `0.45` cathedral / `0.12` straight).
    pub waviness: f64,
    /// `subwayTile` (15) / `stackedTile` (16): grout joint width (`0.005..=0.25`, default `0.024` / `0.022`).
    pub grout_width: f64,
    /// `subwayTile` (15) / `stackedTile` (16): edge bevel softness (`0.0..=1.0`, default `0.5`).
    pub bevel: f64,
    /// `subwayTile` (15) / `stackedTile` (16) / `fabric` (8) / `asphalt` (21): tone variation (`0.0..=1.0`, default `0.5`).
    pub variation: f64,
    /// `fabric` (kind 8): `0` = `'plain'` (default), `1` = `'twill'`, `2` = `'linen'`.
    pub weave: u8,
}

impl PresetOptions {
    /// Returns canonical default options for preset `kind`.
    #[inline]
    pub const fn default_for_kind(kind: u32) -> Self {
        Self {
            butt_joints: 2,
            board_aspect: 1.0,
            grain: 0,
            waviness: 0.45,
            grout_width: if kind == 16 { 0.022 } else { 0.024 },
            bevel: 0.5,
            variation: 0.5,
            weave: 0,
        }
    }
}

/// Default `normalStrength` per preset `kind` (calmer defaults on `concrete` and `stucco`).
#[inline]
pub const fn default_preset_normal_strength(kind: u32) -> f64 {
    match kind {
        6 => 0.5,
        13 => 0.45,
        _ => 1.0,
    }
}

/// Default `aoStrength` per preset `kind` (calmer defaults on `concrete` and `stucco`).
#[inline]
pub const fn default_preset_ao_strength(kind: u32) -> f64 {
    match kind {
        6 => 0.6,
        13 => 0.55,
        _ => 1.0,
    }
}

/// Default `groutWidth` for tile presets (`stackedTile` = 16 -> `0.022`, others -> `0.024`).
#[inline]
pub const fn default_preset_grout_width(kind: u32) -> f64 {
    if kind == 16 {
        0.022
    } else {
        0.024
    }
}

/// Default `waviness` for `wood` given `grain` (`0` = cathedral -> `0.45`, `1` = straight -> `0.12`).
#[inline]
pub const fn default_wood_waviness(grain: u8) -> f64 {
    if grain == 1 {
        0.12
    } else {
        0.45
    }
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

/// Seamless periodic jittered Voronoi on a `p × p` integer lattice.
/// Returns `(f1, f2, bx, by)` with Euclidean distances `f1 <= f2` and wrapped nearest cell.
fn voronoi(u: f64, v: f64, p: i64, jitter: f64, seed: u32) -> (f64, f64, i64, i64) {
    let pf = p as f64;
    let gu = u * pf;
    let gv = v * pf;
    let cx = gu.floor() as i64;
    let cy = gv.floor() as i64;
    let off = (1.0 - jitter) * 0.5;
    let s1 = seed.wrapping_add(1);
    let mut f1 = 1e9f64;
    let mut f2 = 1e9f64;
    let mut bx = 0i64;
    let mut by = 0i64;
    for dy in -1..=1i64 {
        for dx in -1..=1i64 {
            let nx = cx + dx;
            let ny = cy + dy;
            let wx = nx.rem_euclid(p);
            let wy = ny.rem_euclid(p);
            let px = nx as f64 + off + jitter * rnd(wx, wy, seed) - gu;
            let py = ny as f64 + off + jitter * rnd(wx, wy, s1) - gv;
            let d = px * px + py * py;
            if d < f1 {
                f2 = f1;
                f1 = d;
                bx = wx;
                by = wy;
            } else if d < f2 {
                f2 = d;
            }
        }
    }
    (f1.sqrt(), f2.sqrt(), bx, by)
}

/// Symmetric cap-lifted bisector distance between two relative Voronoi sites `(q1, q2)`:
/// vertical bisectors (`|mx| ≈ ml`) stay deep (`d_bis -> 0`), while horizontal cell caps
/// (`mx ≈ 0`) are lifted by `cap_lift`, opening closed Voronoi polygons into long vertical
/// furrows. Matches `pCapEd` in `three-live/src/plugins/procedural.ts` operation-for-operation.
#[inline]
fn bark_cap_edge(q1x: f64, q1y: f64, q2x: f64, q2y: f64, cap_lift: f64) -> f64 {
    let mx = q2x - q1x;
    let my = q2y - q1y;
    let ml = (mx * mx + my * my).sqrt();
    if ml <= 1e-6 {
        return 0.0;
    }
    let d_bis = ((q2x + q1x) * mx + (q2y + q1y) * my).abs() / (2.0 * ml);
    let iv = 1.0 - mx.abs() / ml;
    d_bis + iv * iv * cap_lift
}

/// Seamless periodic cap-lifted Voronoi evaluated over all unordered site pairs in the 3×3
/// cell neighborhood around `(floor(u * px - ro), floor(v * py))` on a dyadically row-staggered
/// `px × py` integer lattice (`0, 0.5, 0.25, 0.75`). Returns
/// `min_{i < j} (bark_cap_edge(q_i, q_j) + 2 * (min(r_i, r_j) - r_1))` (using exact sound
/// pruning when the penalty already exceeds the current minimum), staying C0-continuous across
/// every site-ranking transition within the 3×3 neighborhood while lifting horizontal cell caps
/// into long vertical furrows. Matches `pVorBark` in `three-live/src/plugins/procedural.ts`
/// operation-for-operation.
#[allow(clippy::too_many_arguments)]
fn voronoi_bark(
    u: f64,
    v: f64,
    px: i64,
    py: i64,
    jitter: f64,
    cap_lift: f64,
    seed: u32,
    s1: u32,
) -> f64 {
    let gu = u * px as f64;
    let gv = v * py as f64;
    let cy = gv.floor() as i64;
    let off = (1.0 - jitter) * 0.5;
    let mut qxs = [0.0f64; 9];
    let mut qys = [0.0f64; 9];
    let mut rs = [0.0f64; 9];
    let mut r1 = 1e9f64;
    let mut i1 = 0usize;
    let mut k = 0usize;
    for dy in -1..=1i64 {
        let ny = cy + dy;
        let wy = ny.rem_euclid(py);
        let ro = (((wy & 1) << 1) | ((wy >> 1) & 1)) as f64 * 0.25;
        let cx = (gu - ro).floor() as i64;
        for dx in -1..=1i64 {
            let nx = cx + dx;
            let wx = nx.rem_euclid(px);
            let qx = nx as f64 + ro + off + jitter * rnd(wx, wy, seed) - gu;
            let qy = ny as f64 + off + jitter * rnd(wx, wy, s1) - gv;
            let r = (qx * qx + qy * qy).sqrt();
            qxs[k] = qx;
            qys[k] = qy;
            rs[k] = r;
            if r < r1 {
                r1 = r;
                i1 = k;
            }
            k += 1;
        }
    }
    let q1x = qxs[i1];
    let q1y = qys[i1];
    let mut best = 1e9f64;
    for j in 0..9 {
        if j != i1 {
            let c = bark_cap_edge(q1x, q1y, qxs[j], qys[j], cap_lift);
            if c < best {
                best = c;
            }
        }
    }
    for i in 0..8 {
        if i == i1 {
            continue;
        }
        let ri = rs[i];
        let qix = qxs[i];
        let qiy = qys[i];
        for j in (i + 1)..9 {
            if j == i1 {
                continue;
            }
            let rj = rs[j];
            let pen = 2.0 * ((if ri < rj { ri } else { rj }) - r1);
            if pen < best {
                let c = bark_cap_edge(qix, qiy, qxs[j], qys[j], cap_lift) + pen;
                if c < best {
                    best = c;
                }
            }
        }
    }
    best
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

/// Evaluates one texel: returns `([r, g, b, height, roughness, metalness], ao)`.
fn shade_with_ao(
    p: &PresetParams,
    u: f64,
    v: f64,
    xi: i64,
    yi: i64,
    opts: &PresetOptions,
) -> ([f64; 6], f64) {
    let s = p.scale;
    let sf = s as f64;
    let c = p.color;
    let c2 = p.color2;
    let seed = p.seed;
    let rough = p.roughness;
    let butt_joints = opts.butt_joints;
    let board_aspect = opts.board_aspect;
    let k = |m: f64| [c[0] * m, c[1] * m, c[2] * m];
    match p.kind {
        // checkerboard
        0 => {
            let cx = (u * sf).floor() as i64;
            let cy = (v * sf).floor() as i64;
            let col = if (cx + cy).rem_euclid(2) == 1 { c2 } else { c };
            ([col[0], col[1], col[2], 0.5, rough, 0.0], 1.0)
        }
        // grid
        1 => {
            let fu = frac(u * sf);
            let fv = frac(v * sf);
            let d = fu.min(1.0 - fu).min(fv).min(1.0 - fv);
            let lw = 0.035f64.max(sf / p.size as f64);
            let line = 1.0 - smooth(lw * 0.5, lw, d);
            (
                [
                    mix(c[0], c2[0], line),
                    mix(c[1], c2[1], line),
                    mix(c[2], c2[2], line),
                    0.3 + 0.4 * line,
                    rough,
                    0.0,
                ],
                1.0,
            )
        }
        // wood
        2 => {
            let straight = opts.grain == 1;
            let w = opts.waviness.clamp(0.0, 1.0);
            let dw = fbm(u, v, 1, 3, 2, seed.wrapping_add(41));
            let vw = v + (dw - 0.5) * (0.045 * w);
            let dome = fbm(u, vw, 1, 3, 3, seed);
            let swell = fbm(u, vw, 1, 6, 3, seed.wrapping_add(5));
            let ripple = fbm(u, vw, 2, 14, 2, seed.wrapping_add(11));
            let kv = if straight {
                sf
            } else if s >= 2 {
                (s / 2) as f64
            } else {
                1.0
            };
            let wobble = (if straight {
                dome * 0.28 + swell * 0.14 + ripple * 0.04
            } else {
                dome * 0.85 + swell * 0.32 + ripple * 0.06
            }) * sf
                * w;
            let rad = v * kv + wobble;
            let phase = frac(rad);
            let ring = smooth(0.76, 0.93, phase) * (1.0 - smooth(0.93, 1.0, phase));
            let ring_var = fbm(u, vw, 1, 8, 2, seed.wrapping_add(23));
            let late =
                ring * (if straight { 0.3 + 0.5 * ring_var } else { 0.35 + 0.65 * ring_var });
            let broad = fbm(u, v, 1, 4, 3, seed.wrapping_add(17));
            let fiber_med = fbm(u, vw, 2, 36, 3, seed.wrapping_add(7));
            let fiber_fine = fbm(u, vw, 4, 80, 2, seed.wrapping_add(31));
            let fiber = fiber_med * 0.6 + fiber_fine * 0.4;
            let pore_n = fbm(u, vw, 12, 128, 2, seed.wrapping_add(13));
            let pore = smooth(0.68, 0.9, pore_n);
            let base = 1.02 + (broad - 0.5) * 0.08 + (fiber - 0.5) * 0.1;
            let dark = late * (if straight { 0.1 } else { 0.12 }) + pore * 0.055;
            (
                [
                    c[0] * (base - dark * 0.82),
                    c[1] * (base - dark * 0.98),
                    c[2] * (base - dark * 1.18),
                    0.52 + (fiber - 0.5) * 0.018 - late * 0.01 - pore * 0.008,
                    (rough + late * 0.035 + pore * 0.045 - (fiber - 0.5) * 0.02).clamp(0.05, 0.99),
                    0.0,
                ],
                (1.0 - 0.08 * pore - 0.035 * late - 0.02 * (1.0 - smooth(0.25, 0.72, fiber)))
                    .clamp(0.38, 1.0),
            )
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
            (
                [
                    mix(c[0], c2[0], a) * cloud,
                    mix(c[1], c2[1], a) * cloud,
                    mix(c[2], c2[2], a) * cloud,
                    0.5 - vein * 0.025,
                    rough + vein * 0.1,
                    0.0,
                ],
                1.0,
            )
        }
        // brushedMetal
        4 => {
            let n = fbm(u, v, 2, 96 * s, 2, seed);
            let fine = rnd(xi, yi, seed.wrapping_add(3));
            let m = 0.94 + 0.05 * n + 0.01 * fine;
            let col = k(m);
            ([col[0], col[1], col[2], 0.48 + n * 0.035, rough + (n - 0.5) * 0.05, 1.0], 1.0)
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
            (
                [
                    c[0] * m + sheen,
                    c[1] * m + sheen,
                    c[2] * m + sheen,
                    0.42 + bump * 0.12,
                    rough + 0.1 * (1.0 - bump),
                    0.0,
                ],
                1.0,
            )
        }
        // concrete
        6 => {
            let n = fbm(u, v, s, s, 4, seed);
            let fine = fbm(u, v, s * 6, s * 6, 2, seed.wrapping_add(7));
            let sp = rnd(xi, yi, seed.wrapping_add(31));
            let s16 = s * 16;
            let grain =
                value_noise(u * s16 as f64, v * s16 as f64, s16, s16, seed.wrapping_add(23));
            let pit = smooth(
                0.87,
                0.97,
                value_noise(u * s16 as f64, v * s16 as f64, s16, s16, seed.wrapping_add(17)),
            );
            let m = (1.0 + 0.085 * (n - 0.5) + 0.05 * (fine - 0.5) + 0.025 * (sp - 0.5))
                * (1.0 - 0.05 * pit);
            let col = k(m);
            (
                [
                    col[0],
                    col[1],
                    col[2],
                    0.5 + 0.08 * (n - 0.5) + 0.055 * (fine - 0.5) + 0.022 * (grain - 0.5)
                        - 0.016 * pit,
                    (rough + 0.04 * (0.5 - n) + 0.04 * pit).clamp(0.05, 0.99),
                    0.0,
                ],
                ((0.86 + 0.14 * smooth(0.24, 0.76, n * 0.55 + fine * 0.45)) * (1.0 - 0.06 * pit))
                    .clamp(0.38, 1.0),
            )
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
            let face_ao =
                0.93 + 0.07 * smooth(0.22, 0.8, n) - 0.05 * (1.0 - smooth(mw, mw * 2.6, d));
            (
                [
                    mix(c[0] * bm * (1.0 + 0.08 * kt), c2[0] * mm, mortar),
                    mix(c[1] * bm * (1.0 + 0.02 * kt), c2[1] * mm, mortar),
                    mix(c[2] * bm * (1.0 - 0.06 * kt), c2[2] * mm, mortar),
                    (1.0 - mortar) * (0.56 + 0.045 * n) + mortar * 0.44,
                    mix(rough, 0.95, mortar),
                    0.0,
                ],
                mix(face_ao, 0.5 + 0.1 * n, mortar).clamp(0.38, 1.0),
            )
        }
        // fabric
        8 => {
            let weave = opts.weave;
            let v_amt = opts.variation.clamp(0.0, 1.0);
            let st = if weave == 1 {
                (((s + 3) / 4) * 4).max(4)
            } else if s % 2 == 1 {
                s + 1
            } else {
                s
            };
            let stf = st as f64;
            let gu = u * stf;
            let gv = v * stf;
            let i = gu.floor() as i64;
            let j = gv.floor() as i64;
            let qu = (gu - gu.floor()) * 2.0 - 1.0;
            let qv = (gv - gv.floor()) * 2.0 - 1.0;
            let warp =
                if weave == 1 { (i + j).rem_euclid(4) < 2 } else { (i + j).rem_euclid(2) == 0 };
            let h0 = if warp { 1.0 - qu * qu } else { 1.0 - qv * qv };
            let cross = if warp { 1.0 - qv * qv } else { 1.0 - qu * qu };
            let n = fbm(u, v, 4, 4, 2, seed);
            let tr = if warp {
                rnd(i.rem_euclid(st), 0, seed.wrapping_add(7))
            } else {
                rnd(0, j.rem_euclid(st), seed.wrapping_add(13))
            };
            let (h, slub) = if weave == 2 {
                let half_st = (st / 2).max(2);
                let sl = if warp {
                    fbm(u, v, half_st, 2, 2, seed.wrapping_add(19))
                } else {
                    fbm(u, v, 2, half_st, 2, seed.wrapping_add(23))
                };
                ((h0 * (0.82 + 0.36 * sl)).clamp(0.0, 1.0), (sl - 0.5) * (0.14 + 0.1 * v_amt))
            } else {
                (h0, 0.0)
            };
            let base_c = if warp { c } else { c2 };
            let shade =
                (0.91 + 0.13 * h) * (1.0 + 0.05 * (n - 0.5) + (tr - 0.5) * (0.1 * v_amt) + slub);
            let height = 0.47 + 0.042 * h + 0.02 * (n - 0.5);
            (
                [base_c[0] * shade, base_c[1] * shade, base_c[2] * shade, height, rough, 0.0],
                (0.78 + 0.22 * (h * (0.75 + 0.25 * cross))).clamp(0.38, 1.0),
            )
        }
        // leather
        9 => {
            let s2 = s * 2;
            let n = fbm(u, v, 4, 4, 3, seed.wrapping_add(3));
            let w_u = ((fbm(u, v, s, s, 2, seed.wrapping_add(7)) - 0.5) * 0.35) / s2 as f64;
            let w_v = ((fbm(u, v, s, s, 2, seed.wrapping_add(11)) - 0.5) * 0.35) / s2 as f64;
            let (d1, d2, _, _) = voronoi(u + w_u, v + w_v, s2, 0.8, seed);
            let crease = 1.0 - smooth(0.0, 0.38, d2 - d1);
            let m = (0.92 + 0.12 * (n - 0.5)) * (1.0 - 0.08 * crease);
            let col = k(m);
            (
                [
                    col[0],
                    col[1],
                    col[2],
                    0.53 - 0.03 * crease + 0.018 * (n - 0.5),
                    rough + 0.08 * crease,
                    0.0,
                ],
                1.0,
            )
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
            let ao =
                (0.5 + 0.5 * smooth(0.03, 0.22, fv)) * (0.96 + 0.04 * smooth(0.25, 0.75, grain));
            (
                [col[0], col[1], col[2], 0.45 + 0.12 * fv, rough + 0.1 * (1.0 - lap), 0.0],
                ao.clamp(0.38, 1.0),
            )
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
            let face_ao = 0.96 + 0.04 * smooth(0.25, 0.75, grain)
                - 0.06 * (1.0 - smooth(gw, gw * 2.4, fv.min(1.0 - fv)));
            (
                [
                    mix(c[0] * bm, c2[0], gap),
                    mix(c[1] * bm, c2[1], gap),
                    mix(c[2] * bm, c2[2], gap),
                    (1.0 - gap) * (0.56 + 0.016 * grain) + gap * 0.44,
                    mix(rough, 0.95, gap),
                    0.0,
                ],
                mix(face_ao, 0.44 + 0.08 * grain, gap).clamp(0.38, 1.0),
            )
        }
        // stucco
        13 => {
            let n = fbm(u, v, s * 2, s * 2, 4, seed);
            let fine = fbm(u, v, s * 10, s * 10, 2, seed.wrapping_add(13));
            let s24 = s * 24;
            let grain =
                value_noise(u * s24 as f64, v * s24 as f64, s24, s24, seed.wrapping_add(23));
            let sp = rnd(xi, yi, seed.wrapping_add(31));
            let col = k(1.0 + 0.055 * (n - 0.5) + 0.036 * (fine - 0.5) + 0.02 * (sp - 0.5));
            (
                [
                    col[0],
                    col[1],
                    col[2],
                    0.5 + 0.075 * (fine - 0.5) + 0.028 * (n - 0.5) + 0.028 * (grain - 0.5),
                    (rough + 0.035 * (fine - 0.5)).clamp(0.05, 0.99),
                    0.0,
                ],
                (0.84 + 0.16 * smooth(0.2, 0.72, fine * 0.76 + n * 0.24)).clamp(0.38, 1.0),
            )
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
            let ov = smooth(0.76, 1.0, fv);
            let tab_ao = (0.95 + 0.05 * smooth(0.25, 0.75, grit)) * (1.0 - 0.48 * ov);
            (
                [
                    mix(c[0] * bm, c2[0], gap),
                    mix(c[1] * bm, c2[1], gap),
                    mix(c[2] * bm, c2[2], gap),
                    (1.0 - gap) * (0.46 + 0.12 * fv + 0.03 * (grit - 0.5)) + gap * 0.34,
                    mix(rough, 0.95, gap),
                    0.0,
                ],
                mix(tab_ao, 0.46 + 0.08 * grit, gap).clamp(0.38, 1.0),
            )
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
            let gw = opts.grout_width.clamp(0.005, 0.25).max(0.85 * sf / p.size as f64);
            let grout = 1.0 - smooth(gw * 0.25, gw * 1.25, d);
            let bev_amt = opts.bevel.clamp(0.0, 1.0);
            let bevel = smooth(gw * 0.8, gw * (1.2 + 2.4 * bev_amt), d);
            let var = rnd(bi.rem_euclid(half), row.rem_euclid(s), seed);
            let n = fbm(u, v, s, s, 2, seed.wrapping_add(7));
            let v_amt = opts.variation.clamp(0.0, 1.0);
            let tm = 1.0 + (var - 0.5) * (0.08 * v_amt) + 0.02 * (n - 0.5);
            let gm = 0.96 + 0.06 * n;
            let tile_ao = 1.0 - (0.02 + 0.04 * bev_amt) * (1.0 - bevel);
            (
                [
                    mix(c[0] * tm, c2[0] * gm, grout),
                    mix(c[1] * tm, c2[1] * gm, grout),
                    mix(c[2] * tm, c2[2] * gm, grout),
                    (1.0 - grout) * (0.56 + (0.015 + 0.045 * bev_amt) * bevel + 0.015 * (n - 0.5))
                        + grout * 0.46,
                    mix(rough, 0.88, grout),
                    0.0,
                ],
                mix(tile_ao, 0.68 + 0.06 * n, grout).clamp(0.38, 1.0),
            )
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
            let gw = opts.grout_width.clamp(0.005, 0.25).max(0.85 * sf / p.size as f64);
            let grout = 1.0 - smooth(gw * 0.25, gw * 1.25, d);
            let bev_amt = opts.bevel.clamp(0.0, 1.0);
            let bevel = smooth(gw * 0.8, gw * (1.2 + 2.2 * bev_amt), d);
            let var = rnd(bi.rem_euclid(half), row.rem_euclid(s), seed);
            let n = fbm(u, v, s, s, 3, seed.wrapping_add(11));
            let v_amt = opts.variation.clamp(0.0, 1.0);
            let tm = 1.0 + (var - 0.5) * (0.11 * v_amt) + 0.035 * (n - 0.5);
            let gm = 0.96 + 0.06 * n;
            let tile_ao = 1.0 - (0.02 + 0.04 * bev_amt) * (1.0 - bevel);
            (
                [
                    mix(c[0] * tm, c2[0] * gm, grout),
                    mix(c[1] * tm, c2[1] * gm, grout),
                    mix(c[2] * tm, c2[2] * gm, grout),
                    (1.0 - grout) * (0.57 + (0.015 + 0.04 * bev_amt) * bevel + 0.018 * (n - 0.5))
                        + grout * 0.46,
                    mix(rough, 0.9, grout),
                    0.0,
                ],
                mix(tile_ao, 0.68 + 0.06 * n, grout).clamp(0.38, 1.0),
            )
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
            let face_ao =
                (0.97 + 0.03 * smooth(0.25, 0.75, grain)) * (0.94 + 0.06 * smooth(gw, gw * 2.5, d));
            (
                [
                    mix(c[0] * bm, c2[0], grout),
                    mix(c[1] * bm, c2[1], grout),
                    mix(c[2] * bm, c2[2], grout),
                    (1.0 - grout) * (0.56 + 0.018 * grain) + grout * 0.45,
                    mix(rough, 0.92, grout),
                    0.0,
                ],
                mix(face_ao, 0.58 + 0.08 * grain, grout).clamp(0.38, 1.0),
            )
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
            let bevel = smooth(gw, gw * 2.5, d);
            (
                [
                    mix(c[0] * tm, c2[0] * gm, grout),
                    mix(c[1] * tm, c2[1] * gm, grout),
                    mix(c[2] * tm, c2[2] * gm, grout),
                    (1.0 - grout) * (0.56 + 0.03 * bevel) + grout * 0.45,
                    mix(rough, 0.94, grout),
                    0.0,
                ],
                mix(0.94 + 0.06 * bevel, 0.58 + 0.08 * n, grout).clamp(0.38, 1.0),
            )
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
            (
                [
                    mix(r0, c2[0] * tone1, chip_mask),
                    mix(g0, c2[1] * tone1, chip_mask),
                    mix(b0, c2[2] * tone1, chip_mask),
                    0.52 + 0.015 * (n - 0.5) + 0.015 * chip_mask + 0.008 * fleck_mask,
                    mix(rough + 0.12, 0.08f64.max(rough - 0.1), chip_mask.max(fleck_mask)),
                    0.0,
                ],
                1.0,
            )
        }
        20 => shade_bark(p, u, v),
        21 => shade_asphalt(p, u, v, opts),
        22 => shade_soil(p, u, v),
        23 => shade_turf(p, u, v),
        // rust (kind == 10)
        _ => {
            let n = fbm(u, v, s, s, 5, seed);
            let patch = smooth(0.45, 0.6, n);
            let detail = fbm(u, v, s * 8, s * 8, 3, seed.wrapping_add(9));
            let mm = 0.9 + 0.1 * detail;
            let rm = 0.7 + 0.5 * detail;
            let pit_ao = 1.0 - smooth(0.2, 0.72, detail);
            (
                [
                    mix(c2[0] * mm, c[0] * rm, patch),
                    mix(c2[1] * mm, c[1] * rm, patch),
                    mix(c2[2] * mm, c[2] * rm, patch),
                    0.48 + 0.12 * patch * detail + 0.03 * patch,
                    mix(0.35, rough, patch),
                    1.0 - patch,
                ],
                (1.0 - patch * (0.06 + 0.32 * pit_ao)).clamp(0.38, 1.0),
            )
        }
    }
}

/// Tile-stationary species-neutral stringy furrowed bark kernel (`kind == 20`):
/// returns `([r, g, b, h, rough, metal], ao)`. Albedo is derived strictly from `color`
/// and `color2` with luminance variation only, with a calm `0.50..1.00` cavity AO floor
/// in `orm.R`. Matches `three-live/src/plugins/procedural.ts` `kind === 20`
/// operation-for-operation.
fn shade_bark(p: &PresetParams, u: f64, v: f64) -> ([f64; 6], f64) {
    let sb = |o: u32| p.seed.wrapping_add(o);
    let px = ((p.scale * 4 + 1) / 3).max(1);
    let py = ((p.scale + 2) / 3).max(2);
    let wp_x = (px / 2).max(4);
    let wp_y = (py / 2).max(3);
    let pxf = px as f64;
    let pyf = py as f64;
    let c = p.color;
    let c2 = p.color2;
    let rough = p.roughness;
    let w_m = fbm(u, v, wp_x, py, 2, sb(1)) - 0.5;
    let w_s = fbm(u, v, px, py * 2, 2, sb(7)) - 0.5;
    let w_j = fbm(u, v, px * 2, py * 4, 2, sb(5)) - 0.5;
    let w_v = fbm(u, v, px, py, 2, sb(3)) - 0.5;
    let wu = u + (w_m + w_s * 0.36 + w_j * 0.22) / pxf;
    let wv = v + (w_v * 0.24 + w_j * 0.1) / pyf;
    let e1 = voronoi_bark(wu, wv, px, py, 0.82, 0.65, sb(11), sb(13));
    let e2 = voronoi_bark(wu + 0.5 / pxf, wv + 0.5 / pyf, px, py, 0.82, 0.65, sb(17), sb(19));
    let e3 =
        voronoi_bark(wu + 0.25 / pxf, wv + 0.37 / pyf, px * 2, py * 2, 0.82, 0.65, sb(21), sb(27));
    let fiber = fbm(wu, v, px * 4, py * 2, 3, sb(23));
    let fine_fib = fbm(wu, v, px * 8, py * 4, 2, sb(29));
    let grit = fbm(u, v, px * 6, py * 12, 2, sb(31));
    let f_pert = (fiber - 0.5) * 0.16 + (fine_fib - 0.5) * 0.06;
    let d1 = 0.74 + 0.26 * smooth(0.2, 0.8, fbm(u, v, px, py * 2, 2, sb(37)));
    let d2 = 0.66 + 0.26 * smooth(0.2, 0.8, fbm(u, v, px, py * 2, 2, sb(39)));
    let r1 = 1.0 - (1.0 - smooth(0.0, 0.16, e1 + f_pert * 0.45)) * d1;
    let r2 = 1.0 - (1.0 - smooth(0.0, 0.14, e2 + f_pert * 0.45)) * d2;
    let ridge = r1 * r2;
    let sp_depth = 0.68 + 0.32 * smooth(0.22, 0.78, fbm(wu, wv, px * 2, py * 2, 2, sb(41)));
    let split = (1.0 - smooth(0.0, 0.15, e3 + f_pert * 0.35)) * sp_depth * 0.4 * ridge;
    let fib_groove = (1.0 - smooth(0.2, 0.65, fiber)) * 0.2 * ridge;
    let dome = 0.76 + 0.24 * smooth(0.02, 0.42, (if e1 < e2 { e1 } else { e2 }) + f_pert * 0.25);
    let mottle = fbm(u, v, wp_x, wp_y, 2, sb(47));
    let r_tone = fbm(wu, v, px, py * 2, 2, sb(53));
    let surf = (ridge - split - fib_groove).clamp(0.0, 1.0);
    let col_t = smooth(0.03, 0.76, surf);
    let p_lum = 0.855
        + 0.06 * (r_tone - 0.5)
        + 0.05 * (mottle - 0.5)
        + 0.34 * (fiber - 0.5)
        + 0.16 * (fine_fib - 0.5)
        + 0.08 * (grit - 0.5)
        + 0.15 * dome;
    let f_lum = 0.82 + 0.34 * fiber + 0.08 * (grit - 0.5);
    let h = 0.24
        + 0.165 * (surf * dome)
        + 0.012 * (r_tone - 0.5) * ridge
        + 0.064 * (fiber - 0.5) * (0.35 + 0.65 * ridge)
        + 0.026 * (fine_fib - 0.5) * ridge
        + 0.012 * (grit - 0.5);
    let ro = mix(
        (rough + 0.06).clamp(0.05, 0.99),
        (rough - 0.08).max(0.05),
        surf * (0.65 + 0.35 * fiber),
    );
    (
        [
            mix(c2[0] * f_lum, c[0] * p_lum, col_t),
            mix(c2[1] * f_lum, c[1] * p_lum, col_t),
            mix(c2[2] * f_lum, c[2] * p_lum, col_t),
            h,
            ro,
            0.0,
        ],
        0.5 + 0.5 * smooth(0.0, 0.9, surf),
    )
}

/// Species/brand-neutral aged mineral asphalt pavement (`kind == 21`): dense rolled
/// bitumen binder packed with two-scale fine fractured mineral aggregate, subtle pale
/// quartz pinpoints, binder micro-pits, periodic-flattened macro wear, and cavity AO
/// in `orm.R`. Derived strictly from `color` & `color2`.
fn shade_asphalt(p: &PresetParams, u: f64, v: f64, opts: &PresetOptions) -> ([f64; 6], f64) {
    let sb = |o: u32| p.seed.wrapping_add(o);
    let s = p.scale;
    let sf = s as f64;
    let s2 = s * 2;
    let s3 = s * 3;
    let s4 = s * 4;
    let s6 = s * 6;
    let pm = (s / 6).max(1);
    let c = p.color;
    let c2 = p.color2;
    let rough = p.roughness;
    let v_amt = opts.variation.clamp(0.0, 1.0);
    let agg_c = 0.35 + 0.9 * v_amt;
    let wx = (value_noise(u * s3 as f64, v * s3 as f64, s3, s3, sb(1)) - 0.5) * 0.36 / sf;
    let wy = (value_noise(u * s3 as f64, v * s3 as f64, s3, s3, sb(2)) - 0.5) * 0.36 / sf;
    // Medium crushed stone embedded in rolled bitumen (tight radii & restrained peak tint
    // so no single bright pebble stamps a repeating spot across wide driveways).
    let (d1, d2, bx1, by1) = voronoi(u + wx, v + wy, s, 0.86, sb(3));
    let e1 = d2 - d1;
    let r1 = 0.28 + 0.16 * rnd(bx1, by1, sb(5));
    let stone1 = if rnd(bx1, by1, sb(7)) > 0.36 {
        smooth(0.04, 0.19, e1) * (1.0 - smooth(r1 * 0.62, r1 * 1.18, d1))
    } else {
        0.0
    };
    let crown1 = stone1 * (0.55 + 0.45 * smooth(0.04, 0.28, e1));
    let t1 = rnd(bx1, by1, sb(9));
    let am1 =
        ((if t1 > 0.84 { 0.38 + 0.24 * ((t1 - 0.84) / 0.16) } else { 0.05 + 0.3 * (t1 / 0.84) })
            * agg_c)
            .clamp(0.0, 1.0);
    let al1 = 0.9 + (0.14 + 0.16 * v_amt) * (rnd(bx1, by1, sb(11)) - 0.5);
    // Dense fine mineral aggregate packing the matrix between medium stones.
    let (f1, f2, bx2, by2) = voronoi(u + wx * 0.5, v + wy * 0.5, s2, 0.88, sb(15));
    let e2 = f2 - f1;
    let stone2 = if rnd(bx2, by2, sb(19)) > 0.22 {
        smooth(0.05, 0.2, e2) * (1.0 - smooth(0.24, 0.5, f1))
    } else {
        0.0
    };
    let t2 = rnd(bx2, by2, sb(21));
    let am2 =
        ((if t2 > 0.82 { 0.46 + 0.3 * ((t2 - 0.82) / 0.18) } else { 0.04 + 0.32 * (t2 / 0.82) })
            * agg_c)
            .clamp(0.0, 1.0);
    let al2 = 0.9 + (0.16 + 0.18 * v_amt) * (rnd(bx2, by2, sb(23)) - 0.5);
    // Fine sand-bitumen grain, crisp quartz pinpoints, and dark micro-pits.
    let grit = value_noise(u * s4 as f64, v * s4 as f64, s4, s4, sb(27));
    let fine = value_noise(u * s6 as f64, v * s6 as f64, s6, s6, sb(31));
    let spark = smooth(0.77, 0.93, fine);
    let gap = 1.0 - (stone1 * 0.92).max(stone2 * 0.78);
    let v_big = smooth(0.18, 0.82, gap)
        * smooth(0.48, 0.82, value_noise(u * s2 as f64, v * s2 as f64, s2, s2, sb(35)));
    let v_sm = (1.0 - stone1 * 0.45)
        * smooth(0.78, 0.93, value_noise(u * s4 as f64, v * s4 as f64, s4, s4, sb(39)));
    let pit = v_big.max(v_sm);
    let macro_v = fbm(u, v, pm, pm, 2, sb(43)) - 0.5;
    let b_lum = (0.88 + 0.2 * grit + 0.08 * (fine - 0.5) + 0.05 * macro_v) * (1.0 - 0.22 * pit);
    let g_mod = 0.93 + 0.14 * grit + 0.05 * macro_v;
    let sp_w = spark * (0.14 + 0.28 * v_amt);
    let mut col = [0.0; 3];
    for i in 0..3 {
        let base = c[i] * b_lum;
        let s2c = mix(c[i], c2[i], am2) * (al2 * g_mod);
        let s1c = mix(c[i], c2[i], am1) * (al1 * g_mod);
        let c_agg = mix(mix(base, s2c, stone2), s1c, stone1);
        col[i] = mix(c_agg, c2[i] * 1.02, sp_w);
    }
    let h = 0.46 + 0.014 * (grit - 0.5) + 0.008 * (fine - 0.5) + 0.022 * stone2 + 0.028 * crown1
        - 0.036 * pit;
    let crown = (crown1 * 0.72 + stone2 * 0.36).min(1.0);
    let ro = mix(
        (rough + 0.06).clamp(0.05, 0.99),
        (rough - 0.12).max(0.05),
        (crown * (1.0 - pit) + 0.08 * macro_v).clamp(0.0, 1.0),
    );
    let ao = (1.0 - 0.15 * gap * (0.45 + 0.55 * (1.0 - grit)) - 0.18 * pit).clamp(0.68, 1.0);
    ([col[0], col[1], col[2], h, ro, 0.0], ao)
}

/// Species/brand-neutral loose granular garden earth & organic mulch scatter (`kind == 22`):
/// crumbly multi-scale fbm earth bed, rounded irregular soil clods & crumbs (avoiding
/// cracked-mud polygon webs), pale mineral grit specks, scattered rotated organic chips/twigs,
/// seamless multi-harmonic macro variation, and porous crevice AO in `orm.R`.
fn shade_soil(p: &PresetParams, u: f64, v: f64) -> ([f64; 6], f64) {
    let sb = |o: u32| p.seed.wrapping_add(o);
    let s = p.scale;
    let sf = s as f64;
    let s2 = s * 2;
    let s3 = s * 3;
    let s4 = s * 4;
    let s8 = s * 8;
    let c = p.color;
    let c2 = p.color2;
    let rough = p.roughness;
    // Multi-harmonic low-frequency periodic variation (seamless on [0, 1)) breaks checkerboard tiling.
    let m_a = fbm(u, v, 2, 2, 2, sb(49)) - 0.5;
    let m_b = value_noise(u * 3.0, v * 2.0, 3, 2, sb(50)) - 0.5;
    let m_c = value_noise((u + v) * 2.0, (u - v) * 2.0, 2, 2, sb(51)) - 0.5;
    let macro_v = m_a * 0.5 + m_b * 0.3 + m_c * 0.2;
    // Multi-scale loose crumbly soil bed forms the organic porous base.
    let bed = fbm(u, v, s, s, 3, sb(1));
    let clump = fbm(u, v, s2, s2, 3, sb(5));
    let grain = fbm(u, v, s4, s4, 2, sb(41));
    let micro = value_noise(u * s8 as f64, v * s8 as f64, s8, s8, sb(45));
    let wx = ((clump - 0.5) * 0.56 + m_b * 0.35) / sf;
    let wy = ((grain - 0.5) * 0.42 + m_c * 0.35) / sf;
    // Discrete rounded crumbly clods scattered loosely (radial domes, not cracked polygons).
    let (d1, _d2, bx1, by1) = voronoi(u + wx, v + wy, s, 0.9, sb(9));
    let cr1 = 0.22 + 0.24 * rnd(bx1, by1, sb(12));
    let clod1 = if rnd(bx1, by1, sb(13)) > 0.34 {
        let m = 1.0 - smooth(cr1 * 0.3, cr1, d1 + 0.14 * (grain - 0.5));
        m * (0.55 + 0.45 * rnd(bx1, by1, sb(14)))
    } else {
        0.0
    };
    let ct1 = rnd(bx1, by1, sb(15));
    // Fine loose earth granules + sparse light mineral sand/perlite-like grit.
    let (e1, _e2, bx2, by2) = voronoi(u + wx * 0.35, v + wy * 0.35, s3, 0.92, sb(19));
    let cr2 = 0.22 + 0.22 * rnd(bx2, by2, sb(22));
    let crumb = (1.0 - smooth(cr2 * 0.25, cr2, e1 + 0.1 * (micro - 0.5)))
        * (0.4 + 0.6 * rnd(bx2, by2, sb(23)));
    let ct2 = rnd(bx2, by2, sb(25));
    let pebble = if rnd(bx2, by2, sb(27)) > 0.87 { 1.0 - smooth(0.08, 0.22, e1) } else { 0.0 };
    // Scattered small organic mulch chips and slender twig slivers (no trig).
    let gu = u * s2 as f64;
    let gv = v * s2 as f64;
    let cx = gu.floor() as i64;
    let cy = gv.floor() as i64;
    let mut chip_m = 0.0f64;
    let mut chip_t = 0.5f64;
    let mut chip_rib = 0.0f64;
    for dy in -1..=1i64 {
        for dx in -1..=1i64 {
            let nx = cx + dx;
            let ny = cy + dy;
            let wx0 = nx.rem_euclid(s2);
            let wy0 = ny.rem_euclid(s2);
            if rnd(wx0, wy0, sb(31)) <= 0.56 {
                continue;
            }
            let px = gu - (nx as f64 + 0.16 + 0.68 * rnd(wx0, wy0, sb(32)));
            if px.abs() > 0.56 {
                continue;
            }
            let py = gv - (ny as f64 + 0.16 + 0.68 * rnd(wx0, wy0, sb(33)));
            if px * px + py * py > 0.34 {
                continue;
            }
            let rx = rnd(wx0, wy0, sb(34)) * 2.0 - 1.0;
            let ry = rnd(wx0, wy0, sb(35)) * 2.0 - 1.0;
            let l2 = rx * rx + ry * ry;
            let (ax, ay) = if l2 < 1e-4 {
                (1.0, 0.0)
            } else {
                let inv = 1.0 / l2.sqrt();
                (rx * inv, ry * inv)
            };
            let hl = 0.22 + 0.3 * rnd(wx0, wy0, sb(36));
            let hw = 0.045 + 0.068 * rnd(wx0, wy0, sb(37));
            let al = (px * ax + py * ay).abs();
            let ac = (py * ax - px * ay).abs();
            let m = (1.0 - smooth(hl * 0.66, hl, al)) * (1.0 - smooth(hw * 0.35, hw, ac));
            if m > chip_m {
                chip_m = m;
                chip_t = rnd(wx0, wy0, sb(38));
                chip_rib = 1.0 - (ac / hw).min(1.0);
            }
        }
    }
    // Soft porous earth elevation: noisy crumble pockets + rounded protruding clods + granules.
    let base_e = (bed * 0.34 + clump * 0.34 + grain * 0.22 + micro * 0.1 - 0.16) * 1.45;
    let soil_h = (base_e + 0.38 * clod1 + 0.24 * crumb - 0.16 * smooth(0.62, 0.88, 1.0 - clump))
        .clamp(0.0, 1.0);
    let surf = soil_h.max(chip_m * (0.68 + 0.28 * chip_rib)).clamp(0.0, 1.0);
    let col_t = smooth(0.14, 0.78, (soil_h + 0.12 * macro_v).clamp(0.0, 1.0));
    let top_lum = 0.92
        + 0.16 * (ct1 - 0.5) * clod1
        + 0.14 * (ct2 - 0.5) * crumb
        + 0.2 * (grain - 0.5)
        + 0.13 * (micro - 0.5)
        + 0.08 * clod1
        + 0.11 * macro_v;
    let crev_lum = 0.82 + 0.24 * grain + 0.1 * (micro - 0.5) + 0.09 * macro_v;
    let chip_lum = (0.9 + 0.3 * chip_t) * (0.88 + 0.2 * chip_rib + 0.1 * (grain - 0.5));
    let mut col = [0.0; 3];
    for i in 0..3 {
        let base = mix(c2[i] * crev_lum, c[i] * top_lum, col_t);
        let gritty = mix(base, c[i] * (1.2 + 0.18 * ct2), pebble * 0.45);
        let ch = mix(c2[i], c[i], 0.38 + 0.62 * chip_t) * chip_lum;
        col[i] = mix(gritty, ch, chip_m * 0.84);
    }
    let h = 0.36
        + 0.1 * soil_h
        + 0.028 * clod1
        + 0.024 * crumb
        + 0.024 * (grain - 0.5)
        + 0.016 * (micro - 0.5)
        + 0.04 * chip_m * chip_rib
        + 0.022 * pebble;
    let ro = mix(
        (rough + 0.04).clamp(0.05, 0.99),
        (rough - 0.03).max(0.05),
        (surf * 0.65 + pebble * 0.35).clamp(0.0, 1.0),
    );
    let ao = (0.56 + 0.44 * smooth(0.06, 0.78, surf)).clamp(0.56, 1.0);
    ([col[0], col[1], col[2], h, ro, 0.0], ao)
}

/// Species/brand-neutral layered fine grass / meadow turf (`kind == 23`): four periodic
/// overlapping layers of lush tapered curved blades over a fibrous shaded thatch under-mat,
/// with seamless multi-harmonic macro variation and thatch-to-tip cavity AO in `orm.R`.
fn shade_turf(p: &PresetParams, u: f64, v: f64) -> ([f64; 6], f64) {
    let sb = |o: u32| p.seed.wrapping_add(o);
    let s = p.scale;
    let pf = (s / 4).max(1);
    let c = p.color;
    let c2 = p.color2;
    let rough = p.roughness;
    // Dense matted criss-cross under-grass & dry thatch base beneath overlapping blade layers.
    let th1 = value_noise(u * (s * 4) as f64, v * (s * 2) as f64, s * 4, s * 2, sb(1));
    let th2 = value_noise(u * (s * 2) as f64, v * (s * 4) as f64, s * 2, s * 4, sb(2));
    let th3 = value_noise((u + v) * (s * 3) as f64, (u - v) * (s * 3) as f64, s * 3, s * 3, sb(3));
    let thatch = (th1 + th2 + th3) * (1.0 / 3.0);
    // Seamless multi-harmonic low-frequency macro drift across [0, 1) breaks yard tiling.
    let m_a = fbm(u, v, 2, 2, 2, sb(11)) - 0.5;
    let m_b = value_noise(u * 3.0, v * 2.0, 3, 2, sb(12)) - 0.5;
    let m_c = value_noise((u + v) * 2.0, (u - v) * 2.0, 2, 2, sb(13)) - 0.5;
    let macro_v = m_a * 0.5 + m_b * 0.3 + m_c * 0.2;
    let flow_x =
        (value_noise(u * pf as f64, v * pf as f64, pf, pf, sb(9)) - 0.5) * 0.56 + m_b * 0.42;
    let flow_y =
        (value_noise(u * pf as f64, v * pf as f64, pf, pf, sb(10)) - 0.5) * 0.56 + m_c * 0.42;
    let mut best_h = 0.14 * thatch;
    let mut acc_mix = 0.24 + 0.22 * thatch + 0.12 * macro_v;
    let mut acc_lum = 0.68 + 0.26 * thatch + 0.09 * macro_v;
    let mut acc_ao = 0.52 + 0.18 * smooth(0.18, 0.82, thatch);
    for layer in 0..4i64 {
        let pg = s + if layer == 0 { 0 } else { ((s * layer) / 5).max(layer) };
        let pgf = pg as f64;
        let ls = sb(16 + (layer as u32) * 16);
        let lf = layer as f64 / 3.0;
        let gu = u * pgf;
        let gv = v * pgf;
        let cx = gu.floor() as i64;
        let cy = gv.floor() as i64;
        let mut lh = -1.0f64;
        let mut lcov = 0.0f64;
        let mut lmix = 0.0f64;
        let mut llum = 0.0f64;
        let mut lao = 0.0f64;
        for dy in -1..=1i64 {
            for dx in -1..=1i64 {
                let nx = cx + dx;
                let ny = cy + dy;
                let wx = nx.rem_euclid(pg);
                let wy = ny.rem_euclid(pg);
                let px = gu - (nx as f64 + 0.15 + 0.7 * rnd(wx, wy, ls));
                if px.abs() > 0.78 {
                    continue;
                }
                let py = gv - (ny as f64 + 0.15 + 0.7 * rnd(wx, wy, ls.wrapping_add(1)));
                if px * px + py * py > 0.62 {
                    continue;
                }
                let rx = rnd(wx, wy, ls.wrapping_add(2)) * 2.0 - 1.0 + flow_x;
                let ry = rnd(wx, wy, ls.wrapping_add(3)) * 2.0 - 1.0 + flow_y;
                let l2 = rx * rx + ry * ry;
                let (ax, ay) = if l2 < 1e-4 {
                    (1.0, 0.0)
                } else {
                    let inv = 1.0 / l2.sqrt();
                    (rx * inv, ry * inv)
                };
                let hl = 0.48 + 0.2 * rnd(wx, wy, ls.wrapping_add(4));
                let t = (px * ax + py * ay) / (2.0 * hl) + 0.5;
                if t <= 0.0 || t >= 1.0 {
                    continue;
                }
                let bend = (rnd(wx, wy, ls.wrapping_add(5)) - 0.5) * 0.3;
                let ac = (py * ax - px * ay - bend * (t * (1.0 - t) * 4.0 - 0.5)).abs();
                let hw = (0.21 + 0.09 * rnd(wx, wy, ls.wrapping_add(6)))
                    * (1.0 - 0.72 * t * t)
                    * smooth(0.0, 0.12, t);
                if ac >= hw || hw <= 1e-4 {
                    continue;
                }
                let cov = 1.0 - smooth(hw * 0.36, hw, ac);
                if cov <= 0.0 {
                    continue;
                }
                let rib = 1.0 - ac / hw;
                let tone = rnd(wx, wy, ls.wrapping_add(7));
                let dry = if rnd(wx, wy, ls.wrapping_add(8)) < 0.09 { 0.45 } else { 0.0 };
                let lift = smooth(0.0, 0.88, t);
                let bh = 0.2 + 0.52 * lf + 0.24 * lift + 0.04 * rib;
                let bmix = ((0.58 + 0.42 * t) * (1.0 - dry) + 0.1 * macro_v).clamp(0.0, 1.0);
                let blum = (0.78 + 0.3 * lift + 0.08 * rib)
                    * (0.91 + 0.18 * tone)
                    * (0.88 + 0.12 * lf)
                    * (1.0 + 0.14 * dry)
                    + 0.035 * (thatch - 0.5)
                    + 0.09 * macro_v;
                let bao = 0.64 + 0.36 * (0.44 * lf + 0.56 * lift);
                if bh > lh {
                    let keep = lcov * (1.0 - cov);
                    let ncov = cov + keep;
                    let w = cov / ncov;
                    lmix = mix(lmix, bmix, w);
                    llum = mix(llum, blum, w);
                    lao = mix(lao, bao, w);
                    lh = mix(if lh < 0.0 { bh } else { lh }, bh, w);
                    lcov = ncov;
                } else if lcov < 0.999 {
                    let add = (1.0 - lcov) * cov;
                    let ncov = lcov + add;
                    let w = add / ncov;
                    lmix = mix(lmix, bmix, w);
                    llum = mix(llum, blum, w);
                    lao = mix(lao, bao, w);
                    lh = mix(lh, bh, w);
                    lcov = ncov;
                }
            }
        }
        if lcov > 0.0 {
            let sh = 1.0 - 0.13 * lcov * (1.0 - lcov) * 4.0;
            best_h = mix(best_h, lh, lcov);
            acc_mix = mix(acc_mix, lmix, lcov);
            acc_lum = mix(acc_lum * sh, llum, lcov);
            acc_ao = mix(acc_ao * (0.88 + 0.12 * sh), lao, lcov);
        }
    }
    let m = acc_mix.clamp(0.0, 1.0);
    let col = [
        mix(c2[0], c[0], m) * acc_lum,
        mix(c2[1], c[1], m) * acc_lum,
        mix(c2[2], c[2], m) * acc_lum,
    ];
    let h = 0.34 + 0.14 * best_h;
    let ro =
        mix((rough + 0.08).clamp(0.05, 0.99), (rough - 0.1).max(0.05), smooth(0.24, 0.94, best_h));
    ([col[0], col[1], col[2], h, ro, 0.0], acc_ao.clamp(0.52, 1.0))
}

/// Generates the three RGBA8 maps for a canonicalized preset.
pub fn generate_material_preset(p: &PresetParams) -> PresetMaps {
    generate_material_preset_with_preset_options(p, &PresetOptions::default_for_kind(p.kind))
}

/// Generates the three RGBA8 maps for a canonicalized preset with optional `shiplap` board layout
/// overrides (`butt_joints` in `0..=16`, `board_aspect` in `0.125..=16.0`).
pub fn generate_material_preset_with_options(
    p: &PresetParams,
    butt_joints: i64,
    board_aspect: f64,
) -> PresetMaps {
    let mut opts = PresetOptions::default_for_kind(p.kind);
    opts.butt_joints = butt_joints;
    opts.board_aspect = board_aspect;
    generate_material_preset_with_preset_options(p, &opts)
}

/// Generates the three RGBA8 maps for a canonicalized preset with full [`PresetOptions`] knobs.
pub fn generate_material_preset_with_preset_options(
    p: &PresetParams,
    opts: &PresetOptions,
) -> PresetMaps {
    let n = p.size;
    let nf = n as f64;
    let clean = PresetOptions {
        butt_joints: opts.butt_joints.clamp(0, 16),
        board_aspect: if opts.board_aspect.is_finite() && opts.board_aspect > 0.0 {
            opts.board_aspect.clamp(0.125, 16.0)
        } else {
            1.0
        },
        grain: if opts.grain == 1 { 1 } else { 0 },
        waviness: if opts.waviness.is_finite() {
            opts.waviness.clamp(0.0, 1.0)
        } else {
            default_wood_waviness(opts.grain)
        },
        grout_width: if opts.grout_width.is_finite() && opts.grout_width > 0.0 {
            opts.grout_width.clamp(0.005, 0.25)
        } else {
            default_preset_grout_width(p.kind)
        },
        bevel: if opts.bevel.is_finite() { opts.bevel.clamp(0.0, 1.0) } else { 0.5 },
        variation: if opts.variation.is_finite() { opts.variation.clamp(0.0, 1.0) } else { 0.5 },
        weave: if opts.weave <= 2 { opts.weave } else { 0 },
    };
    let mut albedo = vec![0u8; n * n * 4];
    let mut orm = vec![0u8; n * n * 4];
    let mut height = vec![0f64; n * n];
    for y in 0..n {
        let v = (y as f64 + 0.5) / nf;
        for x in 0..n {
            let u = (x as f64 + 0.5) / nf;
            let (t, ao) = shade_with_ao(p, u, v, x as i64, y as i64, &clean);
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
    let kind = a[0] as u32;
    let mut opts = PresetOptions::default_for_kind(kind);
    if with_ext {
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
        opts.butt_joints = bj as i64;
        opts.board_aspect = ba;
        if args.len() > 14 {
            let grain = arg_f64(args, 14, context)?;
            let wav = arg_f64(args, 15, context)?;
            let gw = arg_f64(args, 16, context)?;
            let bev = arg_f64(args, 17, context)?;
            let var = arg_f64(args, 18, context)?;
            let weave = arg_f64(args, 19, context)?;
            if ![grain, wav, gw, bev, var, weave].iter().all(|v| v.is_finite())
                || grain.fract() != 0.0
                || !(0.0..=1.0).contains(&grain)
                || !(0.0..=1.0).contains(&wav)
                || !(0.005..=0.25).contains(&gw)
                || !(0.0..=1.0).contains(&bev)
                || !(0.0..=1.0).contains(&var)
                || weave.fract() != 0.0
                || !(0.0..=2.0).contains(&weave)
            {
                return Ok(JsValue::null());
            }
            opts.grain = grain as u8;
            opts.waviness = wav;
            opts.grout_width = gw;
            opts.bevel = bev;
            opts.variation = var;
            opts.weave = weave as u8;
        }
    }
    let p = PresetParams {
        kind,
        size: a[1] as usize,
        scale: a[2] as i64,
        seed: a[3] as u32,
        color: [a[4], a[5], a[6]],
        color2: [a[7], a[8], a[9]],
        roughness: a[10],
        normal_strength: a[11],
    };
    let maps = generate_material_preset_with_preset_options(&p, &opts);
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

/// Maximum unique deferred procedural material recipes materialized per GLB (DoS guard).
pub const MAX_DEFERRED_MATERIAL_RECIPES: usize = 128;

/// Maximum cumulative synthesized RGBA8 bytes across unique deferred recipes per GLB (128 MiB).
/// Also capped by `active_limits().max_heap_bytes` in Rust materializers.
pub const MAX_DEFERRED_SYNTH_BYTES: usize = 128 * 1024 * 1024;

/// Minimum allowed deferred procedural texture side length (pixels).
pub const MIN_DEFERRED_TEXTURE_SIZE: usize = 16;

/// Maximum allowed deferred procedural texture side length (pixels).
pub const MAX_DEFERRED_TEXTURE_SIZE: usize = 1024;

/// Default `(scale, color_hex, color2_hex_or_0, roughness)` per preset in kernel-index order.
/// Mirrors `PRESET_DEFAULTS` in `three-live/src/plugins/procedural.ts`.
pub const PRESET_DEFAULTS: [(i64, u32, u32, f64); 24] = [
    (8, 0x334155, 0xe2e8f0, 0.6),
    (8, 0xf8fafc, 0x64748b, 0.7),
    (10, 0x8b5a2b, 0, 0.6),
    (3, 0xf1f5f9, 0x475569, 0.25),
    (1, 0xb8bcc2, 0, 0.32),
    (8, 0x1f2328, 0, 0.35),
    (4, 0x9ca3af, 0, 0.9),
    (8, 0x9a3b2e, 0xc8c2b8, 0.85),
    (32, 0x3b5b8c, 0, 0.9),
    (12, 0x5a3a28, 0, 0.6),
    (4, 0x8b3a1a, 0x8a9099, 0.9),
    (8, 0xe8e4da, 0, 0.7),
    (8, 0xa47148, 0x3b2a1e, 0.6),
    (4, 0xe9dcc4, 0, 0.92),
    (8, 0x4b5563, 0x1f2937, 0.85),
    (8, 0xf4f5f7, 0xd2d6dc, 0.22),
    (8, 0xf2f0eb, 0xc9c6be, 0.35),
    (8, 0xc2a378, 0x7d654b, 0.52),
    (8, 0xf3f4f6, 0x9aa1ab, 0.28),
    (6, 0xeae5dc, 0x6b7280, 0.24),
    (12, 0x73695f, 0x2d2722, 0.92),
    (32, 0x3b3e43, 0x767a80, 0.9),
    (14, 0x6b523e, 0x2e2218, 0.95),
    (20, 0x648246, 0x525230, 0.88),
];

/// Canonicalizes a preset's tiling scale to match `makePreset` (even counts for alternating
/// layouts, multiples of 4 for `herringbone`).
#[inline]
pub fn canonical_preset_scale(kind: u32, raw: f64) -> i64 {
    let mut s = raw.round().clamp(1.0, 256.0) as i64;
    if matches!(kind, 0 | 7 | 8 | 14 | 15 | 18) && s % 2 == 1 {
        s = (s + 1).min(256);
    }
    if kind == 17 {
        s = (((s + 3) / 4) * 4).clamp(4, 256);
    }
    s
}

#[cfg(feature = "boa")]
#[inline]
fn hex_to_rgb_f64(hex: u32) -> [f64; 3] {
    [
        ((hex >> 16) & 255) as f64 / 255.0,
        ((hex >> 8) & 255) as f64 / 255.0,
        (hex & 255) as f64 / 255.0,
    ]
}

/// Validated canonical deferred procedural PBR recipe parsed from `material.extras.xr.material`.
#[cfg(feature = "boa")]
#[derive(Debug, Clone, PartialEq)]
pub struct DeferredMaterialRecipe {
    pub preset: String,
    pub kind: u32,
    pub size: usize,
    pub scale: i64,
    pub color_hex: String,
    pub color2_hex: String,
    pub color: [f64; 3],
    pub color2: [f64; 3],
    pub roughness: f64,
    pub normal_strength: f64,
    pub seed: u32,
    pub butt_joints: i64,
    pub board_aspect: f64,
    pub grain: String,
    pub waviness: f64,
    pub grout_width: f64,
    pub bevel: f64,
    pub variation: f64,
    pub weave: String,
    pub repeat: [f64; 2],
    pub offset: [f64; 2],
    pub rotation: f64,
    pub ao_strength: f64,
    pub include_ao: bool,
    pub slots: Vec<String>,
    pub base_tint: [f64; 3],
    pub base_roughness: f64,
    pub base_metalness: f64,
    pub normal_scale: f64,
    pub deferred: bool,
}

#[cfg(feature = "boa")]
impl DeferredMaterialRecipe {
    /// Canonical memoization key covering all pixel-affecting parameters.
    pub fn memo_key(&self) -> String {
        let nz = |v: f64| if v == 0.0 { 0.0 } else { v };
        let def_gw = default_preset_grout_width(self.kind);
        let tail = if self.kind == 2 && (self.grain != "cathedral" || self.waviness != 0.45) {
            format!("|g={}|w={}", self.grain, nz(self.waviness))
        } else if matches!(self.kind, 15 | 16)
            && (self.grout_width != def_gw || self.bevel != 0.5 || self.variation != 0.5)
        {
            format!("|gw={}|bv={}|vr={}", nz(self.grout_width), nz(self.bevel), nz(self.variation))
        } else if self.kind == 8 && (self.weave != "plain" || self.variation != 0.5) {
            format!("|wv={}|vr={}", self.weave, nz(self.variation))
        } else if self.kind == 21 && self.variation != 0.5 {
            format!("|vr={}", nz(self.variation))
        } else {
            String::new()
        };
        format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}|{}{}",
            self.preset,
            self.size,
            self.scale,
            self.color_hex,
            self.color2_hex,
            nz(self.roughness),
            nz(self.normal_strength),
            self.seed,
            self.butt_joints,
            nz(self.board_aspect),
            tail
        )
    }

    /// Returns `true` when `slot` (e.g. `"map"`, `"normalMap"`, `"aoMap"`) is owned by this recipe.
    pub fn has_slot(&self, slot: &str) -> bool {
        self.slots.iter().any(|s| s == slot)
    }

    /// Returns `true` when `orm.R` cavity AO should be wired to `occlusionTexture`.
    pub fn expects_occlusion_slot(&self) -> bool {
        preset_has_ao(self.kind) && self.include_ao && self.has_slot("aoMap")
    }

    /// Returns `[offset_x, offset_y, rotation, scale_x, scale_y]` when non-identity.
    pub fn uv_transform(&self) -> Option<[f32; 5]> {
        let is_id = self.offset[0] == 0.0
            && self.offset[1] == 0.0
            && self.rotation == 0.0
            && self.repeat[0] == 1.0
            && self.repeat[1] == 1.0;
        if is_id {
            None
        } else {
            Some([
                self.offset[0] as f32,
                self.offset[1] as f32,
                self.rotation as f32,
                self.repeat[0] as f32,
                self.repeat[1] as f32,
            ])
        }
    }

    /// Returns a glTF `KHR_texture_transform` JSON object when non-identity.
    pub fn khr_texture_transform(&self) -> Option<serde_json::Value> {
        let mut obj = serde_json::Map::new();
        if self.offset[0] != 0.0 || self.offset[1] != 0.0 {
            obj.insert("offset".to_string(), serde_json::json!([self.offset[0], self.offset[1]]));
        }
        if self.rotation != 0.0 {
            obj.insert("rotation".to_string(), serde_json::json!(self.rotation));
        }
        if self.repeat[0] != 1.0 || self.repeat[1] != 1.0 {
            obj.insert("scale".to_string(), serde_json::json!([self.repeat[0], self.repeat[1]]));
        }
        if obj.is_empty() {
            None
        } else {
            Some(serde_json::Value::Object(obj))
        }
    }

    /// Synthesizes the canonical `[albedo, normal, orm]` RGBA8 textures for this recipe.
    pub fn synthesize(&self) -> PresetMaps {
        let p = PresetParams {
            kind: self.kind,
            size: self.size,
            scale: self.scale,
            seed: self.seed,
            color: self.color,
            color2: self.color2,
            roughness: self.roughness,
            normal_strength: self.normal_strength,
        };
        let opts = PresetOptions {
            butt_joints: self.butt_joints,
            board_aspect: self.board_aspect,
            grain: if self.grain == "straight" { 1 } else { 0 },
            waviness: self.waviness,
            grout_width: self.grout_width,
            bevel: self.bevel,
            variation: self.variation,
            weave: match self.weave.as_str() {
                "twill" => 1,
                "linen" => 2,
                _ => 0,
            },
        };
        generate_material_preset_with_preset_options(&p, &opts)
    }
}

#[cfg(feature = "boa")]
fn parse_opt_finite(
    obj: &serde_json::Map<String, serde_json::Value>,
    key: &str,
    def: f64,
) -> Option<f64> {
    match obj.get(key) {
        None | Some(serde_json::Value::Null) => Some(def),
        Some(v) => v.as_f64().filter(|x| x.is_finite()),
    }
}

#[cfg(feature = "boa")]
fn parse_opt_hex(
    obj: &serde_json::Map<String, serde_json::Value>,
    key: &str,
    def: u32,
) -> Option<(String, u32, [f64; 3])> {
    match obj.get(key) {
        None | Some(serde_json::Value::Null) => {
            let h = def & 0x00ff_ffff;
            Some((format!("#{:06x}", h), h, hex_to_rgb_f64(h)))
        }
        Some(serde_json::Value::String(s)) => {
            let b = s.as_bytes();
            if b.len() != 7 || b[0] != b'#' || !b[1..].iter().all(|c| c.is_ascii_hexdigit()) {
                return None;
            }
            let h = u32::from_str_radix(&s[1..], 16).ok()?;
            Some((format!("#{:06x}", h), h, hex_to_rgb_f64(h)))
        }
        _ => None,
    }
}

#[cfg(feature = "boa")]
fn parse_opt_vec<const N: usize>(
    obj: &serde_json::Map<String, serde_json::Value>,
    key: &str,
    def: [f64; N],
) -> Option<[f64; N]> {
    match obj.get(key) {
        None | Some(serde_json::Value::Null) => Some(def),
        Some(serde_json::Value::Array(arr)) if arr.len() >= N => {
            let mut out = def;
            for i in 0..N {
                out[i] = arr[i].as_f64().filter(|x| x.is_finite())?;
            }
            Some(out)
        }
        _ => None,
    }
}

/// Parses and validates a deferred procedural PBR preset recipe from a glTF material's `extras`
/// object (`extras.xr.material` with `deferred: true`). Returns `None` when absent, non-deferred,
/// or malformed.
#[cfg(feature = "boa")]
pub fn parse_deferred_material_recipe(
    extras: &serde_json::Value,
) -> Option<DeferredMaterialRecipe> {
    const VALID_SLOTS: [&str; 5] = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap"];
    let raw = extras.get("xr")?.get("material")?.as_object()?;
    if raw.get("deferred").and_then(|v| v.as_bool()) != Some(true) {
        return None;
    }
    let preset = raw.get("preset")?.as_str()?;
    let kind_idx = MATERIAL_PRESETS.iter().position(|&n| n == preset)?;
    let kind = kind_idx as u32;
    let (def_scale, def_c1, def_c2, def_rough) = PRESET_DEFAULTS[kind_idx];
    let raw_size = parse_opt_finite(raw, "size", 256.0)?;
    let size =
        raw_size.round().clamp(MIN_DEFERRED_TEXTURE_SIZE as f64, MAX_DEFERRED_TEXTURE_SIZE as f64)
            as usize;
    let raw_scale = parse_opt_finite(raw, "scale", def_scale as f64)?;
    let scale = canonical_preset_scale(kind, raw_scale);
    let (color_hex, color_u32, color) = parse_opt_hex(raw, "color", def_c1)?;
    let c2_key = if raw.get("color2").is_some_and(|v| !v.is_null()) {
        "color2"
    } else if raw.get("groutColor").is_some_and(|v| !v.is_null()) {
        "groutColor"
    } else if raw.get("mortarColor").is_some_and(|v| !v.is_null()) {
        "mortarColor"
    } else {
        "color2"
    };
    let (color2_hex, _, color2) =
        parse_opt_hex(raw, c2_key, if def_c2 != 0 { def_c2 } else { color_u32 })?;
    let roughness = parse_opt_finite(raw, "roughness", def_rough)?.clamp(0.0, 1.0);
    let def_ns = default_preset_normal_strength(kind);
    let normal_strength = parse_opt_finite(raw, "normalStrength", def_ns)?.clamp(0.0, 8.0);
    let raw_seed = parse_opt_finite(raw, "seed", 1.0)?.abs().round();
    let seed = (raw_seed.rem_euclid(4294967296.0)) as u32;
    let butt_joints = if kind == 12 {
        parse_opt_finite(raw, "buttJoints", 2.0)?.round().clamp(0.0, 16.0) as i64
    } else {
        2
    };
    let board_aspect = if kind == 12 {
        let ba = parse_opt_finite(raw, "boardAspect", 1.0)?;
        if raw.get("boardAspect").is_some_and(|v| !v.is_null()) && ba <= 0.0 {
            return None;
        }
        ba.clamp(0.125, 16.0)
    } else {
        1.0
    };
    let grain = if kind == 2 {
        match raw.get("grain") {
            None | Some(serde_json::Value::Null) => "cathedral".to_string(),
            Some(serde_json::Value::String(s)) if s == "cathedral" || s == "straight" => s.clone(),
            _ => return None,
        }
    } else {
        "cathedral".to_string()
    };
    let def_wav = default_wood_waviness(if grain == "straight" { 1 } else { 0 });
    let waviness =
        if kind == 2 { parse_opt_finite(raw, "waviness", def_wav)?.clamp(0.0, 1.0) } else { 0.45 };
    let def_gw = default_preset_grout_width(kind);
    let grout_width = if matches!(kind, 15 | 16) {
        let gw = parse_opt_finite(raw, "groutWidth", def_gw)?;
        if raw.get("groutWidth").is_some_and(|v| !v.is_null()) && gw <= 0.0 {
            return None;
        }
        gw.clamp(0.005, 0.25)
    } else {
        def_gw
    };
    let bevel = if matches!(kind, 15 | 16) {
        parse_opt_finite(raw, "bevel", 0.5)?.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let variation = if matches!(kind, 8 | 15 | 16 | 21) {
        parse_opt_finite(raw, "variation", 0.5)?.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let weave = if kind == 8 {
        match raw.get("weave") {
            None | Some(serde_json::Value::Null) => "plain".to_string(),
            Some(serde_json::Value::String(s)) if s == "plain" || s == "twill" || s == "linen" => {
                s.clone()
            }
            _ => return None,
        }
    } else {
        "plain".to_string()
    };
    let has_ao = preset_has_ao(kind);
    let include_ao = raw.get("includeAo").and_then(|v| v.as_bool()) != Some(false);
    let def_ao = default_preset_ao_strength(kind);
    let ao_strength = if raw.get("aoMapIntensity").is_some_and(|v| !v.is_null()) {
        parse_opt_finite(raw, "aoMapIntensity", def_ao)?
    } else {
        parse_opt_finite(raw, "aoStrength", def_ao)?
    }
    .clamp(0.0, 1.0);
    let normal_scale = parse_opt_finite(raw, "normalScale", 1.0)?.max(0.0);
    let base_tint = parse_opt_vec(raw, "baseTint", [1.0, 1.0, 1.0])?;
    if base_tint.iter().any(|&c| c < 0.0) {
        return None;
    }
    let base_roughness = parse_opt_finite(raw, "baseRoughness", 1.0)?.clamp(0.0, 1.0);
    let base_metalness = parse_opt_finite(raw, "baseMetalness", 1.0)?.clamp(0.0, 1.0);
    let raw_repeat = parse_opt_vec(raw, "repeat", [1.0, 1.0])?;
    let repeat = [raw_repeat[0].clamp(1e-3, 1e4), raw_repeat[1].clamp(1e-3, 1e4)];
    let offset = parse_opt_vec(raw, "offset", [0.0, 0.0])?;
    let rotation = parse_opt_finite(raw, "rotation", 0.0)?;
    let slots: Vec<String> = match raw.get("slots") {
        Some(serde_json::Value::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                if let Some(s) = item.as_str() {
                    if VALID_SLOTS.contains(&s)
                        && (s != "aoMap" || (has_ao && include_ao))
                        && !out.iter().any(|x| x == s)
                    {
                        out.push(s.to_string());
                    }
                }
            }
            out
        }
        None | Some(serde_json::Value::Null) => {
            let mut out = vec!["map".to_string()];
            if normal_strength > 0.0 {
                out.push("normalMap".to_string());
            }
            out.push("roughnessMap".to_string());
            out.push("metalnessMap".to_string());
            if has_ao && include_ao {
                out.push("aoMap".to_string());
            }
            out
        }
        Some(_) => return None,
    };
    if slots.is_empty() {
        return None;
    }
    Some(DeferredMaterialRecipe {
        preset: preset.to_string(),
        kind,
        size,
        scale,
        color_hex,
        color2_hex,
        color,
        color2,
        roughness,
        normal_strength,
        seed,
        butt_joints,
        board_aspect,
        grain,
        waviness,
        grout_width,
        bevel,
        variation,
        weave,
        repeat,
        offset,
        rotation,
        ao_strength,
        include_ao,
        slots,
        base_tint,
        base_roughness,
        base_metalness,
        normal_scale,
        deferred: true,
    })
}

/// Returns `true` when `glb` contains at least one material with a valid deferred procedural
/// preset recipe (`extras.xr.material.deferred == true`).
#[cfg(feature = "boa")]
pub fn glb_has_deferred_procedural_textures(glb: &[u8]) -> bool {
    let Ok((gltf, _)) = crate::glb_compress::parse_glb_chunks(glb) else {
        return false;
    };
    gltf["materials"].as_array().is_some_and(|mats| {
        mats.iter().any(|m| parse_deferred_material_recipe(&m["extras"]).is_some())
    })
}

/// Materializes all `extras.xr.material.deferred == true` materials in a GLB into embedded PNG
/// bufferView textures (sharing the packed ORM texture across `metallicRoughnessTexture` and
/// `occlusionTexture`, deduplicating identical recipes via canonical memo key up to
/// [`MAX_DEFERRED_MATERIAL_RECIPES`] and [`MAX_DEFERRED_SYNTH_BYTES`] / `active_limits().max_heap_bytes`,
/// restoring original PBR factors clamped to `[0, 1]`, applying `KHR_texture_transform`, and
/// marking `deferred: false`).
///
/// Returns `(output_glb, materialized_material_count)`. When no deferred materials require new
/// textures, returns the input bytes unchanged with count `0` (creating no empty top-level arrays).
#[cfg(feature = "boa")]
pub fn materialize_deferred_glb_textures(glb: &[u8]) -> Result<(Vec<u8>, usize), String> {
    use serde_json::{json, Value};
    use std::collections::HashMap;

    let (mut gltf, mut bin) = crate::glb_compress::parse_glb_chunks(glb)?;
    struct PendingMat {
        mat_idx: usize,
        key: String,
        recipe: DeferredMaterialRecipe,
        need_albedo: bool,
        need_mr: bool,
        need_norm: bool,
        need_occ: bool,
    }
    let pending: Vec<PendingMat> = gltf["materials"]
        .as_array()
        .map(|mats| {
            mats.iter()
                .enumerate()
                .filter_map(|(i, m)| {
                    let recipe = parse_deferred_material_recipe(&m["extras"])?;
                    let has_base = m["pbrMetallicRoughness"]
                        .get("baseColorTexture")
                        .is_some_and(Value::is_object);
                    let has_mr = m["pbrMetallicRoughness"]
                        .get("metallicRoughnessTexture")
                        .is_some_and(Value::is_object);
                    let has_norm = m.get("normalTexture").is_some_and(Value::is_object);
                    let has_occ = m.get("occlusionTexture").is_some_and(Value::is_object);
                    let need_albedo = recipe.has_slot("map") && !has_base;
                    let need_mr = (recipe.has_slot("roughnessMap")
                        || recipe.has_slot("metalnessMap"))
                        && !has_mr;
                    let need_norm = recipe.has_slot("normalMap") && !has_norm;
                    let need_occ = recipe.expects_occlusion_slot() && !has_occ;
                    if !(need_albedo || need_mr || need_norm || need_occ) {
                        return None;
                    }
                    Some(PendingMat {
                        mat_idx: i,
                        key: recipe.memo_key(),
                        recipe,
                        need_albedo,
                        need_mr,
                        need_norm,
                        need_occ,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if pending.is_empty() {
        return Ok((glb.to_vec(), 0));
    }

    // Guard against appending BIN bytes to an external URI buffer or meshopt fallback buffer.
    if let Some(b0) = gltf["buffers"].get(0) {
        if b0.get("uri").is_some_and(|v| !v.is_null()) {
            return Err(
                "Cannot materialize deferred procedural textures into a GLB with external buffers[0].uri"
                    .to_string(),
            );
        }
        if b0["extensions"]["EXT_meshopt_compression"]["fallback"].as_bool() == Some(true) {
            return Err(
                "Cannot materialize deferred procedural textures into a GLB with EXT_meshopt_compression fallback buffer; decompress meshopt first"
                    .to_string(),
            );
        }
    }

    // Pre-aggregate required map roles per unique memo key so raw RGBA `PresetMaps` can be dropped
    // immediately after PNG encoding instead of residing in memory for the whole pass.
    let mut key_roles: HashMap<String, (bool, bool, bool)> = HashMap::new();
    for p in &pending {
        let e = key_roles.entry(p.key.clone()).or_insert((false, false, false));
        e.0 |= p.need_albedo;
        e.1 |= p.need_norm;
        e.2 |= p.need_mr || p.need_occ;
    }

    let root = gltf.as_object_mut().ok_or("GLB root JSON must be an object")?;
    let max_synth_bytes =
        MAX_DEFERRED_SYNTH_BYTES.min(crate::constants::active_limits().max_heap_bytes);
    let mut synth_bytes = 0usize;
    let mut sampler_idx: Option<usize> = None;

    // Lazily creates top-level arrays and the shared GL_REPEAT (10497) sampler on first PNG append.
    let append_png_texture = |root: &mut serde_json::Map<String, Value>,
                              bin: &mut Vec<u8>,
                              sampler_slot: &mut Option<usize>,
                              size: u32,
                              rgba: &[u8]|
     -> Result<usize, String> {
        let png = crate::kernels::encode_png_rgba_level(
            size,
            size,
            rgba,
            crate::kernels::TEXTURE_PNG_LEVEL,
        )?;
        for arr_key in ["bufferViews", "images", "samplers", "textures"] {
            if !root.get(arr_key).is_some_and(Value::is_array) {
                root.insert(arr_key.to_string(), Value::Array(Vec::new()));
            }
        }
        let s_idx = match *sampler_slot {
            Some(i) => i,
            None => {
                let samplers = root.get_mut("samplers").and_then(Value::as_array_mut).unwrap();
                let idx = samplers
                    .iter()
                    .position(|s| {
                        s["magFilter"].as_u64() == Some(9729)
                            && s["minFilter"].as_u64() == Some(9987)
                            && s["wrapS"].as_u64() == Some(10497)
                            && s["wrapT"].as_u64() == Some(10497)
                    })
                    .unwrap_or_else(|| {
                        let i = samplers.len();
                        samplers.push(json!({
                            "magFilter": 9729,
                            "minFilter": 9987,
                            "wrapS": 10497,
                            "wrapT": 10497
                        }));
                        i
                    });
                *sampler_slot = Some(idx);
                idx
            }
        };
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let byte_offset = bin.len();
        bin.extend_from_slice(&png);
        let bv_idx = {
            let bvs = root.get_mut("bufferViews").and_then(Value::as_array_mut).unwrap();
            let idx = bvs.len();
            bvs.push(json!({
                "buffer": 0,
                "byteOffset": byte_offset,
                "byteLength": png.len()
            }));
            idx
        };
        let img_idx = {
            let imgs = root.get_mut("images").and_then(Value::as_array_mut).unwrap();
            let idx = imgs.len();
            imgs.push(json!({
                "bufferView": bv_idx,
                "mimeType": "image/png"
            }));
            idx
        };
        let tex_idx = {
            let texs = root.get_mut("textures").and_then(Value::as_array_mut).unwrap();
            let idx = texs.len();
            texs.push(json!({
                "sampler": s_idx,
                "source": img_idx
            }));
            idx
        };
        Ok(tex_idx)
    };

    #[derive(Clone, Copy)]
    struct EncodedTexIndices {
        albedo_tex: Option<usize>,
        normal_tex: Option<usize>,
        orm_tex: Option<usize>,
    }
    let mut memo: HashMap<String, EncodedTexIndices> = HashMap::new();
    let mut used_khr_transform = false;
    let mut materialized_count = 0usize;

    for item in &pending {
        let recipe = &item.recipe;
        let indices = if let Some(&hit) = memo.get(&item.key) {
            hit
        } else {
            let need_bytes = recipe.size.saturating_mul(recipe.size).saturating_mul(12);
            if memo.len() >= MAX_DEFERRED_MATERIAL_RECIPES
                || synth_bytes.saturating_add(need_bytes) > max_synth_bytes
            {
                continue;
            }
            let (want_a, want_n, want_o) = key_roles[&item.key];
            let maps = recipe.synthesize();
            synth_bytes = synth_bytes.saturating_add(need_bytes);
            let dim = recipe.size as u32;
            let albedo_tex = if want_a {
                Some(append_png_texture(root, &mut bin, &mut sampler_idx, dim, &maps.albedo)?)
            } else {
                None
            };
            let normal_tex = if want_n {
                Some(append_png_texture(root, &mut bin, &mut sampler_idx, dim, &maps.normal)?)
            } else {
                None
            };
            let orm_tex = if want_o {
                Some(append_png_texture(root, &mut bin, &mut sampler_idx, dim, &maps.orm)?)
            } else {
                None
            };
            // `maps` drops here — zero raw RGBA buffers retained across recipes.
            let enc = EncodedTexIndices { albedo_tex, normal_tex, orm_tex };
            memo.insert(item.key.clone(), enc);
            enc
        };

        let xform = recipe.khr_texture_transform();
        let make_info = |tex_idx: usize, used_xf: &mut bool| -> Value {
            let mut info = serde_json::Map::new();
            info.insert("index".to_string(), json!(tex_idx));
            if let Some(ref xf) = xform {
                info.insert("extensions".to_string(), json!({ "KHR_texture_transform": xf }));
                *used_xf = true;
            }
            Value::Object(info)
        };

        let mats = root.get_mut("materials").and_then(Value::as_array_mut).unwrap();
        let mat_obj = mats[item.mat_idx].as_object_mut().ok_or("GLB material must be an object")?;
        if !mat_obj.get("pbrMetallicRoughness").is_some_and(Value::is_object) {
            mat_obj.insert("pbrMetallicRoughness".to_string(), json!({}));
        }
        {
            let pbr =
                mat_obj.get_mut("pbrMetallicRoughness").and_then(Value::as_object_mut).unwrap();
            if item.need_albedo {
                if let Some(ti) = indices.albedo_tex {
                    pbr.insert(
                        "baseColorTexture".to_string(),
                        make_info(ti, &mut used_khr_transform),
                    );
                    let alpha = pbr
                        .get("baseColorFactor")
                        .and_then(Value::as_array)
                        .and_then(|a| a.get(3))
                        .and_then(Value::as_f64)
                        .filter(|v| v.is_finite())
                        .unwrap_or(1.0)
                        .clamp(0.0, 1.0);
                    pbr.insert(
                        "baseColorFactor".to_string(),
                        json!([
                            recipe.base_tint[0].clamp(0.0, 1.0),
                            recipe.base_tint[1].clamp(0.0, 1.0),
                            recipe.base_tint[2].clamp(0.0, 1.0),
                            alpha
                        ]),
                    );
                }
            }
            if item.need_mr {
                if let Some(ti) = indices.orm_tex {
                    pbr.insert(
                        "metallicRoughnessTexture".to_string(),
                        make_info(ti, &mut used_khr_transform),
                    );
                }
                if recipe.has_slot("roughnessMap") {
                    pbr.insert(
                        "roughnessFactor".to_string(),
                        json!(recipe.base_roughness.clamp(0.0, 1.0)),
                    );
                }
                if recipe.has_slot("metalnessMap") {
                    pbr.insert(
                        "metallicFactor".to_string(),
                        json!(recipe.base_metalness.clamp(0.0, 1.0)),
                    );
                }
            }
        }
        if item.need_norm {
            if let Some(ti) = indices.normal_tex {
                let mut info = make_info(ti, &mut used_khr_transform);
                if (recipe.normal_scale - 1.0).abs() > 1e-6 {
                    info.as_object_mut()
                        .unwrap()
                        .insert("scale".to_string(), json!(recipe.normal_scale));
                }
                mat_obj.insert("normalTexture".to_string(), info);
            }
        }
        if item.need_occ {
            if let Some(ti) = indices.orm_tex {
                let mut info = make_info(ti, &mut used_khr_transform);
                if (recipe.ao_strength - 1.0).abs() > 1e-6 {
                    info.as_object_mut()
                        .unwrap()
                        .insert("strength".to_string(), json!(recipe.ao_strength));
                }
                mat_obj.insert("occlusionTexture".to_string(), info);
            }
        }
        if let Some(rec_obj) = mat_obj
            .get_mut("extras")
            .and_then(Value::as_object_mut)
            .and_then(|e| e.get_mut("xr"))
            .and_then(Value::as_object_mut)
            .and_then(|x| x.get_mut("material"))
            .and_then(Value::as_object_mut)
        {
            rec_obj.insert("deferred".to_string(), json!(false));
        }
        materialized_count += 1;
    }

    if materialized_count == 0 {
        return Ok((glb.to_vec(), 0));
    }

    if used_khr_transform {
        if !root.get("extensionsUsed").is_some_and(Value::is_array) {
            root.insert("extensionsUsed".to_string(), Value::Array(Vec::new()));
        }
        let exts = root.get_mut("extensionsUsed").and_then(Value::as_array_mut).unwrap();
        if !exts.iter().any(|v| v.as_str() == Some("KHR_texture_transform")) {
            exts.push(json!("KHR_texture_transform"));
        }
    }
    if !bin.is_empty() {
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        if !root.get("buffers").is_some_and(Value::is_array) {
            root.insert("buffers".to_string(), json!([{ "byteLength": bin.len() }]));
        } else {
            let bufs = root.get_mut("buffers").and_then(Value::as_array_mut).unwrap();
            if bufs.is_empty() {
                bufs.push(json!({ "byteLength": bin.len() }));
            } else if let Some(b0) = bufs[0].as_object_mut() {
                b0.insert("byteLength".to_string(), json!(bin.len()));
            }
        }
    }
    let out = crate::glb_compress::assemble_glb(&gltf, &bin)?;
    Ok((out, materialized_count))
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
            assert!(a.orm.chunks_exact(4).all(|p| p[3] == 255));
            if preset_has_ao(kind) {
                // Relief, bark, and outdoor presets pack genuine cavity AO into orm.R.
                let min_ao = a.orm.chunks_exact(4).map(|p| p[0]).min().unwrap();
                let max_ao = a.orm.chunks_exact(4).map(|p| p[0]).max().unwrap();
                let floor_ao = if kind == 20 { 115 } else { 96 };
                // At size=32, scale=8 (4 px/row) brick's feathered mortar fills the row;
                // full 1.0 brick-face AO is verified in `relief_presets_pack_expected_cavity_ao_ranges`.
                assert!(
                    min_ao >= floor_ao
                        && min_ao < 235
                        && (if kind == 7 { max_ao > min_ao } else { max_ao > 235 }),
                    "{} orm.R cavity range unexpected: {}..{}",
                    MATERIAL_PRESETS[kind as usize],
                    min_ao,
                    max_ao
                );
            } else {
                assert!(
                    a.orm.chunks_exact(4).all(|p| p[0] == 255),
                    "{} flat preset must leave orm.R == 255",
                    MATERIAL_PRESETS[kind as usize]
                );
            }
            // Normals point outward (blue >= 128) everywhere.
            assert!(a.normal.chunks_exact(4).all(|p| p[2] >= 128));
            // Seamless: shading (including cavity AO) is exactly periodic with period 1 in u and v.
            let p = params(kind, 32, scale);
            let def_opts = PresetOptions::default_for_kind(kind);
            for (u, v) in [(0.013, 0.37), (0.37, 0.81), (0.81, 0.013), (0.5, 0.5)] {
                let (base, ao0) = shade_with_ao(&p, u, v, 3, 5, &def_opts);
                let (du, aou) = shade_with_ao(&p, u + 1.0, v, 3, 5, &def_opts);
                let (dv, aov) = shade_with_ao(&p, u, v + 1.0, 3, 5, &def_opts);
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
        // Grayscale inputs (0xaaaaaa / 0x444444) must yield strictly neutral grayscale albedo.
        let mut gs = params(20, 256, 12);
        gs.color = [170.0 / 255.0; 3];
        gs.color2 = [68.0 / 255.0; 3];
        gs.roughness = 0.92;
        gs.normal_strength = 1.0;
        let gm = generate_material_preset(&gs);
        assert!(
            gm.albedo.chunks_exact(4).all(|px| px[0] == px[1] && px[1] == px[2]),
            "bark albedo must be strictly neutral for grayscale inputs"
        );
        // Packed cavity AO in orm.R has calm 0.50..1.00 furrow-to-ridge range; non-metallic; safe normals.
        let ao_min = gm.orm.chunks_exact(4).map(|px| px[0]).min().unwrap();
        let ao_max = gm.orm.chunks_exact(4).map(|px| px[0]).max().unwrap();
        let nz_min = gm.normal.chunks_exact(4).map(|px| px[2]).min().unwrap();
        assert!(
            (115..=165).contains(&ao_min) && ao_max >= 245,
            "expected calm bark cavity AO range (115..=165 min, >=245 max), got {ao_min}..{ao_max}"
        );
        assert!(gm.orm.chunks_exact(4).all(|px| px[2] == 0), "bark must be non-metallic");
        assert!(nz_min > 140, "bark normal.z must stay safely outward, got min {nz_min}");

        // Tile-stationarity metrics on default 256x256 bark (scale=12, seed=1, 0x73695f / 0x2d2722).
        let def_p = PresetParams {
            kind: 20,
            size: 256,
            scale: 12,
            seed: 1,
            color: [0x73 as f64 / 255.0, 0x69 as f64 / 255.0, 0x5f as f64 / 255.0],
            color2: [0x2d as f64 / 255.0, 0x27 as f64 / 255.0, 0x22 as f64 / 255.0],
            roughness: 0.92,
            normal_strength: 1.0,
        };
        let dm = generate_material_preset(&def_p);
        let n = 256usize;
        let nf = n as f64;
        let mut row_m = vec![0.0f64; n];
        let mut col_m = vec![0.0f64; n];
        let mut q_m = [0.0f64; 4];
        let mut mean_lum = 0.0f64;
        for y in 0..n {
            for x in 0..n {
                let o = (y * n + x) * 4;
                let l = (0.2126 * dm.albedo[o] as f64
                    + 0.7152 * dm.albedo[o + 1] as f64
                    + 0.0722 * dm.albedo[o + 2] as f64)
                    / 255.0;
                mean_lum += l / (nf * nf);
                row_m[y] += l / nf;
                col_m[x] += l / nf;
                q_m[(if y >= n / 2 { 2 } else { 0 }) + if x >= n / 2 { 1 } else { 0 }] +=
                    l / (nf * nf * 0.25);
            }
        }
        let row_std = (row_m.iter().map(|v| (v - mean_lum).powi(2)).sum::<f64>() / nf).sqrt();
        let col_std = (col_m.iter().map(|v| (v - mean_lum).powi(2)).sum::<f64>() / nf).sqrt();
        let q_dev = q_m.iter().map(|&q| (q - mean_lum).abs()).fold(0.0f64, f64::max);
        assert!(row_std < 0.025, "bark row-mean std-dev too high: {row_std:.4}");
        assert!(col_std < 0.035, "bark col-mean std-dev too high: {col_std:.4}");
        assert!(q_dev < 0.025, "bark max quadrant deviation too high: {q_dev:.4}");

        // Vertical-furrow anisotropy: stringy vertical ridges must have much steeper horizontal than vertical gradients.
        let lum_at = |x: usize, y: usize| -> f64 {
            let o = (y * n + x) * 4;
            (0.2126 * dm.albedo[o] as f64
                + 0.7152 * dm.albedo[o + 1] as f64
                + 0.0722 * dm.albedo[o + 2] as f64)
                / 255.0
        };
        let mut grad_x = 0.0f64;
        let mut grad_y = 0.0f64;
        for y in 0..n {
            let yn = (y + 1) % n;
            for x in 0..n {
                let l0 = lum_at(x, y);
                grad_x += (lum_at((x + 1) % n, y) - l0).abs();
                grad_y += (lum_at(x, yn) - l0).abs();
            }
        }
        let vert_aniso = grad_x / grad_y;
        assert!(vert_aniso >= 3.0, "bark vertical-furrow anisotropy too low: {vert_aniso:.3}");

        // Cross-language bit-exact parity across edge-case scales and seeds (pinned in three_procedural_test.ts).
        for &(sc, sd, exp) in &[
            (1i64, 0u32, [4216246415u32, 3242784633, 4256970713]),
            (2, 1, [2622406039, 3524982758, 744936722]),
            (6, 7, [2713620703, 1744318559, 2537856387]),
            (24, u32::MAX, [2438107316, 2430895066, 1547720302]),
            (12, 0, [1823015329, 3640396105, 3876600308]),
            (12, u32::MAX, [1704833394, 2321814767, 2850798305]),
        ] {
            let ep = PresetParams { size: 32, scale: sc, seed: sd, ..def_p };
            let em = generate_material_preset(&ep);
            assert_eq!(
                [fnv1a32(&em.albedo), fnv1a32(&em.normal), fnv1a32(&em.orm)],
                exp,
                "bark edge-case parity mismatch for scale={sc}, seed={sd}"
            );
        }

        // Neutral PR #401 calibration: 0xe2e0dc / 0x585552 keeps mean linear luminance in [0.55, 0.62].
        let neu_p = PresetParams {
            color: [0xe2 as f64 / 255.0, 0xe0 as f64 / 255.0, 0xdc as f64 / 255.0],
            color2: [0x58 as f64 / 255.0, 0x55 as f64 / 255.0, 0x52 as f64 / 255.0],
            ..def_p
        };
        let nm = generate_material_preset(&neu_p);
        let srgb_to_lin = |v: f64| {
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        };
        let neu_lin_mean: f64 = nm
            .albedo
            .chunks_exact(4)
            .map(|px| {
                0.2126 * srgb_to_lin(px[0] as f64 / 255.0)
                    + 0.7152 * srgb_to_lin(px[1] as f64 / 255.0)
                    + 0.0722 * srgb_to_lin(px[2] as f64 / 255.0)
            })
            .sum::<f64>()
            / (nf * nf);
        assert!(
            (0.55..=0.62).contains(&neu_lin_mean),
            "neutral bark mean linear luminance drifted: {neu_lin_mean:.4}"
        );

        // Edge-case scales (1, odd 3/7, max 256), u32::MAX seed, and rough 0/1 bounds stay periodic.
        for &(sc, ro) in &[(1, 0.0), (3, 0.92), (7, 1.0), (256, 0.5)] {
            let mut ep = params(20, 16, sc);
            ep.seed = u32::MAX;
            ep.roughness = ro;
            let def_opts = PresetOptions::default_for_kind(20);
            let (a, ao_a) = shade_with_ao(&ep, 0.17, 0.43, 0, 0, &def_opts);
            let (bu, ao_bu) = shade_with_ao(&ep, 1.17, 0.43, 0, 0, &def_opts);
            let (bv, ao_bv) = shade_with_ao(&ep, 0.17, 1.43, 0, 0, &def_opts);
            assert!((0.05..=0.99).contains(&a[4]), "bark roughness out of range: {}", a[4]);
            for c in 0..6 {
                assert!((a[c] - bu[c]).abs() < 1e-6 && (a[c] - bv[c]).abs() < 1e-6);
            }
            assert!((ao_a - ao_bu).abs() < 1e-6 && (ao_a - ao_bv).abs() < 1e-6);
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
            let mut sh_opts = PresetOptions::default_for_kind(12);
            sh_opts.butt_joints = bj;
            sh_opts.board_aspect = aspect;
            for (u, v) in [(0.013, 0.37), (0.37, 0.81), (0.81, 0.013)] {
                let (base, ao0) = shade_with_ao(&p, u, v, 3, 5, &sh_opts);
                let (du, aou) = shade_with_ao(&p, u + 1.0, v, 3, 5, &sh_opts);
                let (dv, aov) = shade_with_ao(&p, u, v + 1.0, 3, 5, &sh_opts);
                for c in 0..6 {
                    assert!(
                        (base[c] - du[c]).abs() < 1e-6 && (base[c] - dv[c]).abs() < 1e-6,
                        "shiplap(bj={}, aspect={}) not periodic on channel {}",
                        bj,
                        aspect,
                        c
                    );
                }
                assert!(
                    (ao0 - aou).abs() < 1e-6 && (ao0 - aov).abs() < 1e-6,
                    "shiplap(bj={}, aspect={}) AO not periodic",
                    bj,
                    aspect
                );
            }
        }
    }

    #[test]
    fn outdoor_presets_are_neutral_flat_periodic_with_cavity_ao_and_safe_normals() {
        // (kind, default_scale, default_rough, max_min_ao_byte, min_max_ao_byte)
        for &(kind, sc, def_rough, max_lo, min_hi) in &[
            (21u32, 32i64, 0.90f64, 185u8, 248u8),
            (22, 14, 0.95, 148, 250),
            (23, 20, 0.88, 142, 250),
        ] {
            let name = MATERIAL_PRESETS[kind as usize];
            let mut gs = params(kind, 128, sc);
            gs.color = [0.5, 0.5, 0.5];
            gs.color2 = [0.25, 0.25, 0.25];
            gs.roughness = def_rough;
            gs.normal_strength = 1.0;
            let gm = generate_material_preset(&gs);
            assert!(
                gm.albedo.chunks_exact(4).all(|px| px[0] == px[1] && px[1] == px[2]),
                "{name} albedo must be strictly neutral for grayscale inputs"
            );
            assert!(gm.orm.chunks_exact(4).all(|px| px[2] == 0), "{name} must be non-metallic");
            let ao_min = gm.orm.chunks_exact(4).map(|px| px[0]).min().unwrap();
            let ao_max = gm.orm.chunks_exact(4).map(|px| px[0]).max().unwrap();
            let nz_min = gm.normal.chunks_exact(4).map(|px| px[2]).min().unwrap();
            assert!(
                ao_min >= 97 && ao_min <= max_lo && ao_max >= min_hi,
                "{name} cavity AO range unexpected: {ao_min}..{ao_max}"
            );
            assert!(nz_min > 140, "{name} normal.z must stay safely outward, got min {nz_min}");
            // Periodic-flattened macro uniformity: quadrant mean luminance stays tightly clustered.
            let mut q = [0.0f64; 4];
            for y in 0..128usize {
                for x in 0..128usize {
                    let qi = if y >= 64 { 2 } else { 0 } + if x >= 64 { 1 } else { 0 };
                    q[qi] += gm.albedo[(y * 128 + x) * 4] as f64 / (255.0 * 64.0 * 64.0);
                }
            }
            let q_delta = q.iter().cloned().fold(f64::NEG_INFINITY, f64::max)
                - q.iter().cloned().fold(f64::INFINITY, f64::min);
            assert!(q_delta < 0.03, "{name} macro quadrant delta too high: {q_delta:.4}");
            // Strictly periodic across all edge-case scales (1, odd 3/7, max 256), u32::MAX seed,
            // and roughness endpoints [0, 1].
            for &(esc, ro) in &[(1, 0.0), (3, def_rough), (7, 1.0), (256, 0.5)] {
                let mut ep = params(kind, 16, esc);
                ep.seed = u32::MAX;
                ep.roughness = ro;
                let def_opts = PresetOptions::default_for_kind(kind);
                let (a, ao_a) = shade_with_ao(&ep, 0.17, 0.43, 0, 0, &def_opts);
                let (b, ao_b) = shade_with_ao(&ep, 1.17, 1.43, 0, 0, &def_opts);
                assert!((0.05..=0.99).contains(&a[4]), "{name} roughness out of range: {}", a[4]);
                for c in 0..6 {
                    assert!((a[c] - b[c]).abs() < 1e-6, "{name} scale {esc} ch {c} not periodic");
                }
                assert!((ao_a - ao_b).abs() < 1e-6, "{name} scale {esc} AO not periodic");
            }
        }
    }

    #[test]
    fn relief_presets_pack_expected_cavity_ao_ranges() {
        // Verify all 13 newly AO-bearing relief presets hit tasteful clamped cavity ranges.
        assert_eq!(AO_PRESET_MASK.count_ones(), 17);
        let cases: [(u32, i64, f64, f64); 13] = [
            (2, 10, 0.74, 0.90), // wood
            (6, 4, 0.76, 0.90),  // concrete
            (7, 8, 0.47, 0.62),  // brick
            (8, 16, 0.80, 0.88), // fabric
            (10, 4, 0.60, 0.72), // rust
            (11, 8, 0.47, 0.62), // clapboard
            (12, 8, 0.42, 0.58), // shiplap
            (13, 4, 0.74, 0.90), // stucco
            (14, 8, 0.44, 0.60), // shingle
            (15, 8, 0.57, 0.78), // subwayTile
            (16, 8, 0.57, 0.78), // stackedTile
            (17, 8, 0.54, 0.70), // herringbone
            (18, 8, 0.55, 0.70), // hexTile
        ];
        for (kind, sc, lo_min, lo_max) in cases {
            assert!(preset_has_ao(kind));
            let m = generate_material_preset(&params(kind, 128, sc));
            let min_ao = m.orm.chunks_exact(4).map(|p| p[0]).min().unwrap() as f64 / 255.0;
            let max_ao = m.orm.chunks_exact(4).map(|p| p[0]).max().unwrap() as f64 / 255.0;
            assert!(
                min_ao >= lo_min && min_ao <= lo_max && max_ao >= 0.98,
                "{} AO range {:.3}..{:.3} outside [{:.2}..{:.2}]..[0.98..1.00]",
                MATERIAL_PRESETS[kind as usize],
                min_ao,
                max_ao,
                lo_min,
                lo_max
            );
        }
    }

    #[test]
    fn wood_default_relief_is_calm_satin_for_architecture() {
        for (label, grain, wav, seed) in
            [("straight", 1u8, 0.12f64, 59u32), ("cathedral", 0u8, 0.45f64, 67u32)]
        {
            let p = PresetParams {
                kind: 2,
                size: 256,
                scale: 10,
                seed,
                color: [0.85, 0.78, 0.66],
                color2: [0.85, 0.78, 0.66],
                roughness: 0.56,
                normal_strength: 1.0,
            };
            let mut opts = PresetOptions::default_for_kind(2);
            opts.grain = grain;
            opts.waviness = wav;
            let m = generate_material_preset_with_preset_options(&p, &opts);
            let mut min_nz = 255u8;
            let mut max_tilt_deg = 0.0f64;
            let mut sum_tilt_deg = 0.0f64;
            let mut over_20 = 0usize;
            let n = (256 * 256) as f64;
            for px in m.normal.chunks_exact(4) {
                if px[2] < min_nz {
                    min_nz = px[2];
                }
                let nx = px[0] as f64 / 127.5 - 1.0;
                let ny = px[1] as f64 / 127.5 - 1.0;
                let nz = px[2] as f64 / 127.5 - 1.0;
                let tilt = nx.hypot(ny).atan2(nz.max(1e-6)).to_degrees();
                if tilt > max_tilt_deg {
                    max_tilt_deg = tilt;
                }
                sum_tilt_deg += tilt;
                if tilt > 20.0 {
                    over_20 += 1;
                }
            }
            let mean_tilt_deg = sum_tilt_deg / n;
            assert!(
                min_nz >= 244 && max_tilt_deg <= 18.0 && mean_tilt_deg <= 5.0 && over_20 == 0,
                "wood ({label}) default relief too steep: min_nz={min_nz}, mean={mean_tilt_deg:.2}°, max={max_tilt_deg:.2}°, >20°={over_20}"
            );
            let mut rough_p = p;
            rough_p.normal_strength = 3.0;
            let rm = generate_material_preset_with_preset_options(&rough_p, &opts);
            let r_min_nz = rm.normal.chunks_exact(4).map(|px| px[2]).min().unwrap();
            let r_max_tilt = rm
                .normal
                .chunks_exact(4)
                .map(|px| {
                    let nx = px[0] as f64 / 127.5 - 1.0;
                    let ny = px[1] as f64 / 127.5 - 1.0;
                    let nz = px[2] as f64 / 127.5 - 1.0;
                    nx.hypot(ny).atan2(nz.max(1e-6)).to_degrees()
                })
                .fold(0.0f64, f64::max);
            assert!(
                r_max_tilt > 20.0 && r_min_nz >= 180,
                "wood ({label}) rough normal_strength=3.0 out of range: min_nz={r_min_nz}, max_tilt={r_max_tilt:.2}°"
            );
        }
    }

    #[test]
    fn presets_have_natural_balanced_default_relief() {
        // Audit guard across calibrated architectural/surface presets at 256x256 with canonical
        // default scale & default_preset_normal_strength: prevents regressing back to extreme
        // blisters/craters (>45° on smooth architectural surfaces, >80° specular rails on
        // masonry/tiles) while also ensuring every material retains visible tactile texture.
        // (kind, scale, min_mean_deg, max_mean_deg, max_peak_deg, max_over45_pct)
        let cases: [(u32, i64, f64, f64, f64, f64); 18] = [
            (2, 10, 0.8, 5.0, 18.0, 0.0),     // wood
            (3, 3, 0.8, 5.0, 26.0, 0.0),      // marble
            (5, 8, 12.0, 34.0, 65.0, 20.0),   // carbonFiber
            (6, 4, 1.5, 8.0, 24.0, 0.0),      // concrete (ns=0.5)
            (7, 8, 8.0, 24.0, 66.0, 25.0),    // brick
            (8, 32, 6.0, 24.0, 38.0, 0.0),    // fabric
            (9, 12, 6.0, 22.0, 42.0, 0.0),    // leather
            (10, 4, 4.0, 16.0, 50.0, 2.0),    // rust
            (11, 8, 5.0, 18.0, 66.0, 12.0),   // clapboard
            (12, 8, 5.0, 20.0, 76.0, 20.0),   // shiplap
            (13, 4, 2.5, 11.0, 26.0, 0.0),    // stucco (ns=0.45)
            (14, 8, 8.0, 24.0, 80.0, 18.0),   // shingle
            (15, 8, 5.0, 18.0, 72.0, 22.0),   // subwayTile
            (16, 8, 5.0, 18.0, 72.0, 22.0),   // stackedTile
            (17, 8, 6.0, 22.0, 70.0, 24.0),   // herringbone
            (18, 8, 8.0, 25.0, 70.0, 26.0),   // hexTile
            (19, 6, 0.6, 5.0, 32.0, 0.0),     // terrazzo
            (21, 32, 12.0, 32.0, 68.0, 14.0), // asphalt
        ];
        for (kind, sc, min_mean, max_mean, max_peak, max_o45) in cases {
            let mut p = params(kind, 256, sc);
            p.normal_strength = default_preset_normal_strength(kind);
            let m = generate_material_preset(&p);
            let mut sum_tilt = 0.0f64;
            let mut max_tilt = 0.0f64;
            let mut over_45 = 0usize;
            let n = (256 * 256) as f64;
            for px in m.normal.chunks_exact(4) {
                let nx = px[0] as f64 / 127.5 - 1.0;
                let ny = px[1] as f64 / 127.5 - 1.0;
                let nz = (px[2] as f64 / 127.5 - 1.0).max(1e-6);
                let tilt = nx.hypot(ny).atan2(nz).to_degrees();
                sum_tilt += tilt;
                if tilt > max_tilt {
                    max_tilt = tilt;
                }
                if tilt > 45.0 {
                    over_45 += 1;
                }
            }
            let mean = sum_tilt / n;
            let o45_pct = 100.0 * over_45 as f64 / n;
            let name = MATERIAL_PRESETS[kind as usize];
            assert!(
                mean >= min_mean && mean <= max_mean && max_tilt <= max_peak && o45_pct <= max_o45,
                "{name} default relief out of balanced range: mean={mean:.2}° (want {min_mean}..{max_mean}), max={max_tilt:.2}° (<= {max_peak}), >45°={o45_pct:.2}% (<= {max_o45}%)"
            );
        }

        // Resolution-convergence guard: concrete (6) and stucco (13) must stay calm at 512x512
        // (UV-space grain only in height, no texel-indexed white noise that scales linearly with N).
        for &(kind, sc, max_mean_512, max_peak_512) in
            &[(6u32, 4i64, 6.0f64, 30.0f64), (13, 4, 9.0, 28.0)]
        {
            let mut p = params(kind, 512, sc);
            p.normal_strength = default_preset_normal_strength(kind);
            let m = generate_material_preset(&p);
            let mut sum_tilt = 0.0f64;
            let mut max_tilt = 0.0f64;
            let n = (512 * 512) as f64;
            for px in m.normal.chunks_exact(4) {
                let nx = px[0] as f64 / 127.5 - 1.0;
                let ny = px[1] as f64 / 127.5 - 1.0;
                let nz = (px[2] as f64 / 127.5 - 1.0).max(1e-6);
                let tilt = nx.hypot(ny).atan2(nz).to_degrees();
                sum_tilt += tilt;
                if tilt > max_tilt {
                    max_tilt = tilt;
                }
            }
            let mean = sum_tilt / n;
            let name = MATERIAL_PRESETS[kind as usize];
            assert!(
                mean <= max_mean_512 && max_tilt <= max_peak_512,
                "{name} 512px relief drifted (resolution-dependent noise?): mean={mean:.2}° (<= {max_mean_512}), max={max_tilt:.2}° (<= {max_peak_512})"
            );
        }
    }
}

/// FNV-1a hashes of `[albedo, normal, orm]` for [`parity_params`]. The JS kernels in
/// `three-live/tests/three_procedural_test.ts` assert the same constants, proving the Web
/// worker and Boa outputs are byte-identical.
#[cfg(test)]
pub(crate) const PARITY_HASHES: [[u32; 3]; 24] = [
    [1790197189, 3455663557, 2500509125],
    [1478526405, 1444740549, 2500509125],
    [1926636484, 3511963934, 4071856421],
    [3324647719, 3828115428, 2746743098],
    [2185805582, 4034745237, 2813262117],
    [1265016261, 1541639109, 4063555013],
    [1351893253, 923730661, 1881885726],
    [1449572113, 3287238289, 2958541695],
    [148628132, 983776479, 3261103557],
    [3292632923, 2966911867, 1221237490],
    [1433902205, 4205029101, 803529350],
    [2879227610, 3129091525, 1648758077],
    [2228436477, 3998216214, 1636560142],
    [781742410, 3479514428, 3688046820],
    [99483332, 4180493112, 2789299853],
    [3157221970, 3417515200, 247588143],
    [1586920228, 1140154924, 3835967949],
    [1148535115, 4239530170, 3768963407],
    [3795243846, 459048901, 3531871891],
    [3285246919, 3652825378, 4232698287],
    [206750410, 554836477, 443622050],
    [1286709244, 1839966362, 3988018614],
    [1321795160, 2105693139, 2751839398],
    [802945014, 604212647, 156378155],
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

    #[cfg(feature = "boa")]
    #[test]
    fn parse_deferred_recipe_validates_clamps_and_memo_keys() {
        use serde_json::json;

        // Rejects missing / false deferred, unknown preset, malformed hex, non-positive boardAspect
        assert!(parse_deferred_material_recipe(&json!({})).is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "wood", "deferred": false } }
        }))
        .is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "unknown", "deferred": true } }
        }))
        .is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "wood", "color": "#12345", "deferred": true } }
        }))
        .is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "wood", "color2": "blue", "deferred": true } }
        }))
        .is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "shiplap", "boardAspect": 0.0, "deferred": true } }
        }))
        .is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "wood", "baseTint": [-1.0, 1.0, 1.0], "deferred": true } }
        }))
        .is_none());

        // Clamps size & scale parity and lowercases hex
        let r = parse_deferred_material_recipe(&json!({
            "xr": { "material": {
                "preset": "brick",
                "size": 99999,
                "scale": -5,
                "color": "#AA5500",
                "aoStrength": 0.65,
                "baseTint": [0.5, 0.25, 0.125],
                "baseRoughness": 0.9,
                "baseMetalness": 0.0,
                "normalScale": 1.4,
                "repeat": [3, 2],
                "offset": [0.1, 0.2],
                "rotation": 0.5,
                "deferred": true
            }}
        }))
        .expect("valid deferred brick recipe");
        assert_eq!(r.size, 1024);
        assert_eq!(r.scale, 2);
        assert_eq!(r.color_hex, "#aa5500");
        assert!((r.ao_strength - 0.65).abs() < 1e-9);
        assert!(r.expects_occlusion_slot());
        assert_eq!(r.base_tint, [0.5, 0.25, 0.125]);
        assert!((r.base_metalness - 0.0).abs() < 1e-9);

        // Identical pixel params with different UV transform & tint share memo_key
        let r2 = parse_deferred_material_recipe(&json!({
            "xr": { "material": {
                "preset": "brick",
                "size": 1024,
                "scale": 2,
                "color": "#aa5500",
                "repeat": [1, 1],
                "includeAo": false,
                "deferred": true
            }}
        }))
        .expect("second brick recipe");
        assert_eq!(r.memo_key(), r2.memo_key());
        assert!(!r2.expects_occlusion_slot());

        // Shiplap buttJoints / boardAspect + all 24 presets accepted
        let ship = parse_deferred_material_recipe(&json!({
            "xr": { "material": {
                "preset": "shiplap",
                "size": 32,
                "buttJoints": 0,
                "boardAspect": 4,
                "deferred": true
            }}
        }))
        .expect("shiplap recipe");
        assert_eq!(ship.butt_joints, 0);
        assert!((ship.board_aspect - 4.0).abs() < 1e-9);
        for (idx, name) in MATERIAL_PRESETS.iter().enumerate() {
            let parsed = parse_deferred_material_recipe(&json!({
                "xr": { "material": { "preset": name, "size": 16, "deferred": true } }
            }))
            .expect(name);
            assert_eq!(parsed.kind, idx as u32);
            assert_eq!(parsed.expects_occlusion_slot(), preset_has_ao(idx as u32));
        }
    }

    #[cfg(feature = "boa")]
    #[test]
    fn materialize_deferred_glb_dedups_shares_orm_and_caps_at_128() {
        use serde_json::json;

        // 1. Two materials sharing asphalt recipe (second with repeat) -> 3 images total, shared ORM
        let gltf = json!({
            "asset": { "version": "2.0" },
            "materials": [
                {
                    "name": "road_a",
                    "pbrMetallicRoughness": {
                        "baseColorFactor": [0.1, 0.1, 0.1, 0.8],
                        "roughnessFactor": 0.8,
                        "metallicFactor": 0.0
                    },
                    "extras": { "xr": { "material": {
                        "preset": "asphalt", "size": 16, "scale": 32, "seed": 5,
                        "baseTint": [0.9, 0.8, 0.7], "baseRoughness": 1.0, "baseMetalness": 0.0,
                        "aoStrength": 0.7, "normalScale": 1.3, "deferred": true
                    }}}
                },
                {
                    "name": "road_b",
                    "pbrMetallicRoughness": {
                        "baseColorFactor": [0.1, 0.1, 0.1, 1.0],
                        "roughnessFactor": 0.8,
                        "metallicFactor": 0.0
                    },
                    "extras": { "xr": { "material": {
                        "preset": "asphalt", "size": 16, "scale": 32, "seed": 5,
                        "repeat": [4, 2], "baseMetalness": 0.0, "deferred": true
                    }}}
                }
            ]
        });
        let raw_glb = crate::glb_compress::assemble_glb(&gltf, &[]).expect("assemble");
        let (mat_glb, count) = materialize_deferred_glb_textures(&raw_glb).expect("materialize");
        assert_eq!(count, 2);
        let (out_json, _out_bin) = crate::glb_compress::parse_glb_chunks(&mat_glb).expect("parse");
        assert_eq!(out_json["images"].as_array().unwrap().len(), 3, "memo dedup across 2 mats");
        assert_eq!(out_json["samplers"][0]["wrapS"].as_u64(), Some(10497));
        let m0 = &out_json["materials"][0];
        assert_eq!(
            m0["pbrMetallicRoughness"]["metallicRoughnessTexture"]["index"],
            m0["occlusionTexture"]["index"],
            "shared ORM texture across MR & occlusion"
        );
        assert!((m0["occlusionTexture"]["strength"].as_f64().unwrap() - 0.7).abs() < 1e-6);
        assert!((m0["normalTexture"]["scale"].as_f64().unwrap() - 1.3).abs() < 1e-6);
        assert!(
            (m0["pbrMetallicRoughness"]["baseColorFactor"][0].as_f64().unwrap() - 0.9).abs() < 1e-6
        );
        assert!(
            (m0["pbrMetallicRoughness"]["baseColorFactor"][3].as_f64().unwrap() - 0.8).abs() < 1e-6
        );
        assert_eq!(m0["extras"]["xr"]["material"]["deferred"], json!(false));
        let m1 = &out_json["materials"][1];
        assert_eq!(
            m1["pbrMetallicRoughness"]["baseColorTexture"]["extensions"]["KHR_texture_transform"]
                ["scale"],
            json!([4.0, 2.0])
        );
        assert!(out_json["extensionsUsed"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v.as_str() == Some("KHR_texture_transform")));

        // Calling again on already-materialized GLB is a no-op
        let (noop_glb, noop_count) = materialize_deferred_glb_textures(&mat_glb).expect("noop");
        assert_eq!(noop_count, 0);
        assert_eq!(noop_glb, mat_glb);

        // 2. Cap at MAX_DEFERRED_MATERIAL_RECIPES (128) unique keys
        let mats: Vec<_> = (0..130u32)
            .map(|seed| {
                json!({
                    "name": format!("m_{seed}"),
                    "pbrMetallicRoughness": {},
                    "extras": { "xr": { "material": {
                        "preset": "checkerboard", "size": 16, "seed": seed,
                        "slots": ["map"], "deferred": true
                    }}}
                })
            })
            .collect();
        let big_glb = crate::glb_compress::assemble_glb(
            &json!({ "asset": { "version": "2.0" }, "materials": mats }),
            &[],
        )
        .expect("assemble big");
        let (big_out, big_count) = materialize_deferred_glb_textures(&big_glb).expect("mat big");
        assert_eq!(big_count, MAX_DEFERRED_MATERIAL_RECIPES);
        let (big_json, _) = crate::glb_compress::parse_glb_chunks(&big_out).expect("parse big");
        assert_eq!(big_json["images"].as_array().unwrap().len(), MAX_DEFERRED_MATERIAL_RECIPES);
    }

    #[cfg(feature = "boa")]
    #[test]
    fn deferred_audit_regressions_caps_buffers_clamping_and_parsing() {
        use serde_json::json;

        // P1-7: aoMapIntensity: null falls through to aoStrength
        let ao_rec = parse_deferred_material_recipe(&json!({
            "xr": { "material": {
                "preset": "brick", "aoMapIntensity": null, "aoStrength": 0.42, "deferred": true
            }}
        }))
        .expect("aoMapIntensity null falls through");
        assert!((ao_rec.ao_strength - 0.42).abs() < 1e-9);

        // P2: non-null non-array slots rejected
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "brick", "slots": "bad", "deferred": true }}
        }))
        .is_none());

        // P2: -0.0 normalizes to 0.0 in memo_key
        let mut r_pos = parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "shiplap", "roughness": 0.0, "normalStrength": 0.0, "deferred": true }}
        }))
        .unwrap();
        let mut r_neg = r_pos.clone();
        r_pos.roughness = 0.0;
        r_neg.roughness = -0.0;
        r_neg.normal_strength = -0.0;
        assert_eq!(r_pos.memo_key(), r_neg.memo_key());

        // P1-1 & P1-2: already-populated deferred material is a no-op with NO empty arrays created
        let filled_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "materials": [{
                    "name": "already_has_map",
                    "pbrMetallicRoughness": { "baseColorTexture": { "index": 0 } },
                    "extras": { "xr": { "material": {
                        "preset": "wood", "size": 16, "slots": ["map"], "deferred": true
                    }}}
                }]
            }),
            &[],
        )
        .unwrap();
        let (filled_out, filled_cnt) =
            materialize_deferred_glb_textures(&filled_glb).expect("already populated");
        assert_eq!(filled_cnt, 0);
        assert_eq!(filled_out, filled_glb);
        let (filled_json, _) = crate::glb_compress::parse_glb_chunks(&filled_out).unwrap();
        assert!(filled_json.get("bufferViews").is_none());
        assert!(filled_json.get("images").is_none());
        assert!(filled_json.get("samplers").is_none());
        assert!(filled_json.get("textures").is_none());

        // P1-1: cumulative byte ceiling bounded by max_heap_bytes (32x32x12 = 12288 B -> 25000 fits 2)
        let mut lim = crate::constants::CompilerLimits::strict();
        lim.max_heap_bytes = 25_000;
        let cap_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "materials": [
                    { "pbrMetallicRoughness": {}, "extras": { "xr": { "material": { "preset": "checkerboard", "size": 32, "seed": 1, "slots": ["map"], "deferred": true }}}},
                    { "pbrMetallicRoughness": {}, "extras": { "xr": { "material": { "preset": "checkerboard", "size": 32, "seed": 2, "slots": ["map"], "deferred": true }}}},
                    { "pbrMetallicRoughness": {}, "extras": { "xr": { "material": { "preset": "checkerboard", "size": 32, "seed": 3, "slots": ["map"], "deferred": true }}}},
                    { "pbrMetallicRoughness": {}, "extras": { "xr": { "material": { "preset": "checkerboard", "size": 32, "seed": 1, "slots": ["map"], "deferred": true }}}}
                ]
            }),
            &[],
        )
        .unwrap();
        let (cap_out, cap_cnt) =
            crate::constants::with_limits(lim, || materialize_deferred_glb_textures(&cap_glb))
                .expect("byte cap materialize");
        assert_eq!(cap_cnt, 3, "2 unique recipes (24576 B <= 25000 B) + 1 cached duplicate");
        let (cap_json, _) = crate::glb_compress::parse_glb_chunks(&cap_out).unwrap();
        assert_eq!(cap_json["images"].as_array().unwrap().len(), 2);
        assert!(cap_json["materials"][2]["pbrMetallicRoughness"].get("baseColorTexture").is_none());
        assert_eq!(
            cap_json["materials"][3]["pbrMetallicRoughness"]["baseColorTexture"]["index"],
            cap_json["materials"][0]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        );

        // P1-2: external buffers[0].uri and meshopt fallback buffer rejected
        let ext_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "buffers": [{ "byteLength": 16, "uri": "external.bin" }],
                "materials": [{
                    "pbrMetallicRoughness": {},
                    "extras": { "xr": { "material": { "preset": "wood", "size": 16, "slots": ["map"], "deferred": true }}}
                }]
            }),
            &[],
        )
        .unwrap();
        assert!(materialize_deferred_glb_textures(&ext_glb).is_err());

        let fb_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "buffers": [{ "byteLength": 16, "extensions": { "EXT_meshopt_compression": { "fallback": true } } }],
                "materials": [{
                    "pbrMetallicRoughness": {},
                    "extras": { "xr": { "material": { "preset": "wood", "size": 16, "slots": ["map"], "deferred": true }}}
                }]
            }),
            &[],
        )
        .unwrap();
        assert!(materialize_deferred_glb_textures(&fb_glb).is_err());

        // P1-3: baseTint and alpha clamped to [0, 1] on restore
        let clamp_glb = crate::glb_compress::assemble_glb(
            &json!({
                "asset": { "version": "2.0" },
                "materials": [{
                    "pbrMetallicRoughness": { "baseColorFactor": [0.1, 0.1, 0.1, 1.5] },
                    "extras": { "xr": { "material": {
                        "preset": "wood", "size": 16, "slots": ["map"],
                        "baseTint": [2.0, 0.5, 0.25], "deferred": true
                    }}}
                }]
            }),
            &[],
        )
        .unwrap();
        let (clamp_out, clamp_cnt) = materialize_deferred_glb_textures(&clamp_glb).unwrap();
        assert_eq!(clamp_cnt, 1);
        let (clamp_json, _) = crate::glb_compress::parse_glb_chunks(&clamp_out).unwrap();
        let bc = clamp_json["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"]
            .as_array()
            .unwrap();
        assert_eq!(bc[0].as_f64(), Some(1.0));
        assert_eq!(bc[1].as_f64(), Some(0.5));
        assert_eq!(bc[2].as_f64(), Some(0.25));
        assert_eq!(bc[3].as_f64(), Some(1.0));
        assert_eq!(MAX_DEFERRED_SYNTH_BYTES, 128 * 1024 * 1024);
    }

    #[test]
    fn calmed_defaults_and_optional_m2_knobs_are_periodic_and_distinct() {
        // 1. stucco & concrete defaults: centered luminance (~1.0, no darkening bias) & calmer defaults
        assert_eq!(default_preset_normal_strength(6), 0.5);
        assert_eq!(default_preset_normal_strength(13), 0.45);
        assert_eq!(default_preset_ao_strength(6), 0.6);
        assert_eq!(default_preset_ao_strength(13), 0.55);
        assert_eq!(default_preset_grout_width(16), 0.022);
        assert_eq!(default_preset_grout_width(15), 0.024);
        assert_eq!(default_preset_grout_width(2), 0.024);
        for (kind, sc) in [(6u32, 4i64), (13u32, 4i64)] {
            let p = PresetParams {
                kind,
                size: 64,
                scale: sc,
                seed: 1,
                color: [0.7, 0.7, 0.7],
                color2: [0.7, 0.7, 0.7],
                roughness: 0.9,
                normal_strength: default_preset_normal_strength(kind),
            };
            let m = generate_material_preset(&p);
            let mean = m.albedo.chunks_exact(4).map(|px| px[0] as f64 / 255.0).sum::<f64>()
                / (64.0 * 64.0);
            assert!(
                (mean - 0.7).abs() < 0.025,
                "{} mean luminance {mean:.4} drifted from neutral 0.70",
                MATERIAL_PRESETS[kind as usize]
            );
        }

        // 2. wood: grain straight vs cathedral & waviness periodicity + distinctiveness
        let wp = PresetParams {
            kind: 2,
            size: 32,
            scale: 10,
            seed: 5,
            color: [0.55, 0.35, 0.17],
            color2: [0.55, 0.35, 0.17],
            roughness: 0.6,
            normal_strength: 1.0,
        };
        let w_cat = generate_material_preset_with_preset_options(
            &wp,
            &PresetOptions { grain: 0, waviness: 0.45, ..PresetOptions::default_for_kind(2) },
        );
        let w_str = generate_material_preset_with_preset_options(
            &wp,
            &PresetOptions { grain: 1, waviness: 0.12, ..PresetOptions::default_for_kind(2) },
        );
        let w_wavy = generate_material_preset_with_preset_options(
            &wp,
            &PresetOptions { grain: 0, waviness: 0.95, ..PresetOptions::default_for_kind(2) },
        );
        assert_ne!(w_cat.albedo, w_str.albedo);
        assert_ne!(w_cat.albedo, w_wavy.albedo);

        // 3. subwayTile & stackedTile: groutWidth, bevel, variation
        for kind in [15u32, 16u32] {
            let tp = PresetParams {
                kind,
                size: 128,
                scale: 4,
                seed: 3,
                color: [0.95, 0.95, 0.94],
                color2: [0.75, 0.76, 0.78],
                roughness: 0.3,
                normal_strength: 1.0,
            };
            let base = generate_material_preset_with_preset_options(
                &tp,
                &PresetOptions::default_for_kind(kind),
            );
            let wide = generate_material_preset_with_preset_options(
                &tp,
                &PresetOptions { grout_width: 0.14, ..PresetOptions::default_for_kind(kind) },
            );
            let soft = generate_material_preset_with_preset_options(
                &tp,
                &PresetOptions { bevel: 1.0, ..PresetOptions::default_for_kind(kind) },
            );
            let varied = generate_material_preset_with_preset_options(
                &tp,
                &PresetOptions { variation: 1.0, ..PresetOptions::default_for_kind(kind) },
            );
            assert_ne!(base.albedo, wide.albedo);
            assert_ne!(base.normal, soft.normal);
            assert_ne!(base.albedo, varied.albedo);
        }

        // 4. fabric: weave plain|twill|linen, variation, color2, and odd-scale twill periodicity
        let fp = PresetParams {
            kind: 8,
            size: 32,
            scale: 22,
            seed: 4,
            color: [0.25, 0.38, 0.56],
            color2: [0.78, 0.75, 0.68],
            roughness: 0.9,
            normal_strength: 1.0,
        };
        let f_plain = generate_material_preset_with_preset_options(
            &fp,
            &PresetOptions { weave: 0, ..PresetOptions::default_for_kind(8) },
        );
        let f_twill = generate_material_preset_with_preset_options(
            &fp,
            &PresetOptions { weave: 1, ..PresetOptions::default_for_kind(8) },
        );
        let f_linen = generate_material_preset_with_preset_options(
            &fp,
            &PresetOptions { weave: 2, variation: 0.9, ..PresetOptions::default_for_kind(8) },
        );
        assert_ne!(f_plain.albedo, f_twill.albedo);
        assert_ne!(f_plain.albedo, f_linen.albedo);
        let tw_opts = PresetOptions { weave: 1, ..PresetOptions::default_for_kind(8) };
        let (ta, tao_a) = shade_with_ao(&fp, 0.19, 0.37, 0, 0, &tw_opts);
        let (tb, tao_b) = shade_with_ao(&fp, 1.19, 1.37, 0, 0, &tw_opts);
        for c in 0..6 {
            assert!((ta[c] - tb[c]).abs() < 1e-6, "fabric twill scale=22 ch {c} must be periodic");
        }
        assert!((tao_a - tao_b).abs() < 1e-6);

        // 5. asphalt: variation & color2
        let ap = PresetParams {
            kind: 21,
            size: 32,
            scale: 32,
            seed: 2,
            color: [0.23, 0.24, 0.26],
            color2: [0.65, 0.66, 0.68],
            roughness: 0.9,
            normal_strength: 1.0,
        };
        let a_low = generate_material_preset_with_preset_options(
            &ap,
            &PresetOptions { variation: 0.1, ..PresetOptions::default_for_kind(21) },
        );
        let a_high = generate_material_preset_with_preset_options(
            &ap,
            &PresetOptions { variation: 1.0, ..PresetOptions::default_for_kind(21) },
        );
        assert_ne!(a_low.albedo, a_high.albedo);
    }

    #[cfg(feature = "boa")]
    #[test]
    fn deferred_recipe_roundtrips_m2_knobs_aliases_and_rejects_invalid() {
        use serde_json::json;

        let stucco = parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "stucco", "deferred": true } }
        }))
        .unwrap();
        assert!((stucco.normal_strength - 0.45).abs() < 1e-9);
        assert!((stucco.ao_strength - 0.55).abs() < 1e-9);

        let concrete = parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "concrete", "deferred": true } }
        }))
        .unwrap();
        assert!((concrete.normal_strength - 0.5).abs() < 1e-9);
        assert!((concrete.ao_strength - 0.6).abs() < 1e-9);

        let wood_str = parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "wood", "grain": "straight", "deferred": true } }
        }))
        .unwrap();
        assert_eq!(wood_str.grain, "straight");
        assert!((wood_str.waviness - 0.12).abs() < 1e-9);
        assert!(wood_str.memo_key().ends_with("|g=straight|w=0.12"));

        let tile = parse_deferred_material_recipe(&json!({
            "xr": { "material": {
                "preset": "stackedTile",
                "groutColor": "#aab0b8",
                "groutWidth": 0.05,
                "bevel": 0.8,
                "variation": 0.9,
                "deferred": true
            } }
        }))
        .unwrap();
        assert_eq!(tile.color2_hex, "#aab0b8");
        assert!((tile.grout_width - 0.05).abs() < 1e-9);
        assert!((tile.bevel - 0.8).abs() < 1e-9);
        assert!((tile.variation - 0.9).abs() < 1e-9);
        assert!(tile.memo_key().ends_with("|gw=0.05|bv=0.8|vr=0.9"));

        let fab = parse_deferred_material_recipe(&json!({
            "xr": { "material": {
                "preset": "fabric",
                "color": "#556677",
                "weave": "twill",
                "variation": 0.7,
                "deferred": true
            } }
        }))
        .unwrap();
        assert_eq!(
            fab.color2_hex, "#556677",
            "monochrome fabric defaults color2 to resolved color"
        );
        assert_eq!(fab.weave, "twill");
        assert!(fab.memo_key().ends_with("|wv=twill|vr=0.7"));

        // Invalid knob values rejected cleanly
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "wood", "grain": "curly", "deferred": true } }
        }))
        .is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "fabric", "weave": "basket", "deferred": true } }
        }))
        .is_none());
        assert!(parse_deferred_material_recipe(&json!({
            "xr": { "material": { "preset": "subwayTile", "groutWidth": 0.0, "deferred": true } }
        }))
        .is_none());
    }
}

/// Fixed parameters shared with `three-live/tests/three_procedural_test.ts`
/// (`color: 0x996633`, `color2: 0xd9d9cc`, `seed: 7`, `size: 64`).
#[cfg(test)]
pub(crate) fn parity_params(kind: u32) -> PresetParams {
    PresetParams {
        kind,
        size: 64,
        scale: [8, 8, 10, 3, 1, 8, 4, 8, 32, 12, 4, 8, 8, 4, 8, 8, 8, 8, 8, 6, 12, 32, 14, 20]
            [kind as usize],
        seed: 7,
        color: [153.0 / 255.0, 102.0 / 255.0, 51.0 / 255.0],
        color2: [217.0 / 255.0, 217.0 / 255.0, 204.0 / 255.0],
        roughness: 0.5,
        normal_strength: 1.25,
    }
}
