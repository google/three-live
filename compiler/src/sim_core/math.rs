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

//! Small vector and quaternion helpers. Operation order matches the TypeScript, Kotlin, and Swift
//! versions so all of them agree to at least six decimals.

pub type Vec3 = [f64; 3];
/// `[x, y, z, w]`.
pub type Quat = [f64; 4];

pub const IDENTITY: Quat = [0.0, 0.0, 0.0, 1.0];
const TAU: f64 = std::f64::consts::PI * 2.0;

pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub fn len(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}

pub fn add(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/// `a + b * s`.
pub fn mul_add(a: Vec3, b: Vec3, s: f64) -> Vec3 {
    [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
}

pub fn scale(a: Vec3, s: f64) -> Vec3 {
    a.map(|x| x * s)
}

pub fn neg(a: Vec3) -> Vec3 {
    a.map(|x| -x)
}

pub fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Limits each speed component to 200 m/s.
pub fn clamp_speed(v: Vec3) -> Vec3 {
    v.map(|x| clamp(x, -200.0, 200.0))
}

/// `min`/`max` clamp that, unlike `f64::clamp`, never panics.
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    lo.max(hi.min(v))
}

pub fn quat_mul(a: Quat, b: Quat) -> Quat {
    [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ]
}

pub fn quat_normalize(q: Quat) -> Quat {
    let l = (q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]).sqrt();
    if l > 1e-9 {
        q.map(|x| x / l)
    } else {
        IDENTITY
    }
}

pub fn quat_from_axis_angle(axis: Vec3, rad: f64) -> Quat {
    let (s, c) = (rad * 0.5).sin_cos();
    [axis[0] * s, axis[1] * s, axis[2] * s, c]
}

pub fn quat_from_yaw(yaw: f64) -> Quat {
    quat_from_axis_angle([0.0, 1.0, 0.0], yaw)
}

pub fn quat_rotate(q: Quat, v: Vec3) -> Vec3 {
    let tx = 2.0 * (q[1] * v[2] - q[2] * v[1]);
    let ty = 2.0 * (q[2] * v[0] - q[0] * v[2]);
    let tz = 2.0 * (q[0] * v[1] - q[1] * v[0]);
    [
        v[0] + q[3] * tx + (q[1] * tz - q[2] * ty),
        v[1] + q[3] * ty + (q[2] * tx - q[0] * tz),
        v[2] + q[3] * tz + (q[0] * ty - q[1] * tx),
    ]
}

/// Heading of a quaternion about +Y.
pub fn yaw_of(q: Quat) -> f64 {
    let [x, y, z, w] = q;
    (2.0 * (w * y + x * z)).atan2(1.0 - 2.0 * (y * y + x * x))
}

/// Rotates `v` about +Y.
pub fn rotate_y(v: Vec3, yaw: f64) -> Vec3 {
    if yaw == 0.0 {
        return v;
    }
    let (s, c) = yaw.sin_cos();
    [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c]
}

/// Wraps an angle into `(-PI, PI]`.
pub fn wrap_angle(a: f64) -> f64 {
    let x = a % TAU;
    if x > std::f64::consts::PI {
        x - TAU
    } else if x <= -std::f64::consts::PI {
        x + TAU
    } else {
        x
    }
}

/// Moves `from` toward `to` by at most `max_step` radians along the shorter way round.
pub fn turn_toward(from: f64, to: f64, max_step: f64) -> f64 {
    wrap_angle(from + clamp(wrap_angle(to - from), -max_step, max_step))
}

/// Pushes a vertical cylinder out of a box on the XZ plane. Returns the corrected `(x, z)`, or
/// `None` when they do not overlap.
pub fn push_circle_out(p: Vec3, radius: f64, min: Vec3, max: Vec3) -> Option<(f64, f64)> {
    let cx = clamp(p[0], min[0], max[0]);
    let cz = clamp(p[2], min[2], max[2]);
    let dx = p[0] - cx;
    let dz = p[2] - cz;
    let d2 = dx * dx + dz * dz;
    if d2 >= radius * radius {
        return None;
    }
    if d2 > 1e-12 {
        let d = d2.sqrt();
        return Some((cx + dx / d * radius, cz + dz / d * radius));
    }
    // The center is inside the box: leave through the nearest face.
    let exits = [
        (p[0] - min[0], min[0] - radius, p[2]),
        (max[0] - p[0], max[0] + radius, p[2]),
        (p[2] - min[2], p[0], min[2] - radius),
        (max[2] - p[2], p[0], max[2] + radius),
    ];
    let mut best = exits[0];
    for e in exits {
        if e.0 < best.0 {
            best = e;
        }
    }
    Some((best.1, best.2))
}
