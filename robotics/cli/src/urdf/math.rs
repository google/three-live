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

//! Pure `f64` quaternion, matrix, URDF RPY Euler, and sRGB color helpers.

pub type Vec3 = [f64; 3];
pub type Vec4 = [f64; 4];
/// 4x4 column-major matrix (glTF / OpenGL convention).
pub type Mat4 = [f64; 16];

/// Maps ROS REP-103 (+X fwd, +Y left, +Z up) -> glTF (+Z fwd, +X left, +Y up).
pub const Q_ROS_TO_GLTF_FRONT_Z: Vec4 = [-0.5, -0.5, -0.5, 0.5];

/// Maps ROS REP-103 (+X fwd, +Y left, +Z up) -> glTF (+X profile, -Z left, +Y up), matching Rx(-90 deg).
pub const Q_ROS_TO_GLTF_FRONT_X: Vec4 =
    [-std::f64::consts::FRAC_1_SQRT_2, 0.0, 0.0, std::f64::consts::FRAC_1_SQRT_2];

#[inline]
pub fn mat4_identity() -> Mat4 {
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]
}

pub fn mat4_mul(a: Mat4, b: Mat4) -> Mat4 {
    let mut out = [0.0; 16];
    for col in 0..4 {
        let c = col * 4;
        let b0 = b[c];
        let b1 = b[c + 1];
        let b2 = b[c + 2];
        let b3 = b[c + 3];
        out[c] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
        out[c + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
        out[c + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
        out[c + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    out
}

/// Converts a 16-element ROW-MAJOR matrix (COLLADA `<matrix>`) to column-major `Mat4`.
#[inline]
pub fn mat4_from_row_major(r: &[f64; 16]) -> Mat4 {
    [
        r[0], r[4], r[8], r[12], r[1], r[5], r[9], r[13], r[2], r[6], r[10], r[14], r[3], r[7],
        r[11], r[15],
    ]
}

#[inline]
pub fn mat4_translation(x: f64, y: f64, z: f64) -> Mat4 {
    [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, x, y, z, 1.0]
}

#[inline]
pub fn mat4_scale(x: f64, y: f64, z: f64) -> Mat4 {
    [x, 0.0, 0.0, 0.0, 0.0, y, 0.0, 0.0, 0.0, 0.0, z, 0.0, 0.0, 0.0, 0.0, 1.0]
}

pub fn mat4_from_quat(q: Vec4) -> Mat4 {
    let [x, y, z, w] = quat_normalize(q);
    let xx = x * x;
    let yy = y * y;
    let zz = z * z;
    let xy = x * y;
    let xz = x * z;
    let yz = y * z;
    let wx = w * x;
    let wy = w * y;
    let wz = w * z;
    [
        1.0 - 2.0 * (yy + zz),
        2.0 * (xy + wz),
        2.0 * (xz - wy),
        0.0,
        2.0 * (xy - wz),
        1.0 - 2.0 * (xx + zz),
        2.0 * (yz + wx),
        0.0,
        2.0 * (xz + wy),
        2.0 * (yz - wx),
        1.0 - 2.0 * (xx + yy),
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
    ]
}

pub fn mat4_from_trs(t: Option<Vec3>, q: Option<Vec4>, s: Option<Vec3>) -> Mat4 {
    let mut m = mat4_identity();
    if let Some([tx, ty, tz]) = t {
        m = mat4_mul(m, mat4_translation(tx, ty, tz));
    }
    if let Some(qv) = q {
        m = mat4_mul(m, mat4_from_quat(qv));
    }
    if let Some([sx, sy, sz]) = s {
        m = mat4_mul(m, mat4_scale(sx, sy, sz));
    }
    m
}

/// Overflow-safe Euclidean norm of a 3D vector (matches IEEE `Math.hypot`).
#[inline]
pub fn hypot3(x: f64, y: f64, z: f64) -> f64 {
    let m = x.abs().max(y.abs()).max(z.abs());
    if !m.is_finite() || m == 0.0 {
        return m;
    }
    let (sx, sy, sz) = (x / m, y / m, z / m);
    m * (sx * sx + sy * sy + sz * sz).sqrt()
}

/// Overflow-safe Euclidean norm of a 4D vector.
#[inline]
pub fn hypot4(x: f64, y: f64, z: f64, w: f64) -> f64 {
    let m = x.abs().max(y.abs()).max(z.abs()).max(w.abs());
    if !m.is_finite() || m == 0.0 {
        return m;
    }
    let (sx, sy, sz, sw) = (x / m, y / m, z / m, w / m);
    m * (sx * sx + sy * sy + sz * sz + sw * sw).sqrt()
}

pub fn mat4_from_axis_angle(ax: f64, ay: f64, az: f64, rad: f64) -> Mat4 {
    let len = hypot3(ax, ay, az);
    if len < 1e-12 || !len.is_finite() {
        return mat4_identity();
    }
    let x = ax / len;
    let y = ay / len;
    let z = az / len;
    let (s, c) = rad.sin_cos();
    let t = 1.0 - c;
    [
        x * x * t + c,
        y * x * t + z * s,
        z * x * t - y * s,
        0.0,
        x * y * t - z * s,
        y * y * t + c,
        z * y * t + x * s,
        0.0,
        x * z * t + y * s,
        y * z * t - x * s,
        z * z * t + c,
        0.0,
        0.0,
        0.0,
        0.0,
        1.0,
    ]
}

#[inline]
pub fn mat4_upper3_det(m: Mat4) -> f64 {
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2])
        + m[8] * (m[1] * m[6] - m[5] * m[2])
}

#[inline]
pub fn mat4_transform_point(m: Mat4, x: f64, y: f64, z: f64) -> Vec3 {
    [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    ]
}

/// Computes the inverse-transpose upper 3x3 (as 9 col-major floats) for normal transformation.
pub fn mat4_normal_matrix(m: Mat4) -> [f64; 9] {
    let (a00, a10, a20) = (m[0], m[1], m[2]);
    let (a01, a11, a21) = (m[4], m[5], m[6]);
    let (a02, a12, a22) = (m[8], m[9], m[10]);
    let c00 = a11 * a22 - a12 * a21;
    let c10 = -(a01 * a22 - a02 * a21);
    let c20 = a01 * a12 - a02 * a11;
    let c01 = -(a10 * a22 - a12 * a20);
    let c11 = a00 * a22 - a02 * a20;
    let c21 = -(a00 * a12 - a02 * a10);
    let c02 = a10 * a21 - a11 * a20;
    let c12 = -(a00 * a21 - a01 * a20);
    let c22 = a00 * a11 - a01 * a10;
    let det = a00 * c00 + a01 * c01 + a02 * c02;
    if !det.is_finite() || det.abs() < 1e-18 {
        return [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    }
    let inv = 1.0 / det;
    [
        c00 * inv,
        c10 * inv,
        c20 * inv,
        c01 * inv,
        c11 * inv,
        c21 * inv,
        c02 * inv,
        c12 * inv,
        c22 * inv,
    ]
}

#[inline]
pub fn quat_mul(a: Vec4, b: Vec4) -> Vec4 {
    let [ax, ay, az, aw] = a;
    let [bx, by, bz, bw] = b;
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

#[inline]
pub fn quat_normalize(q: Vec4) -> Vec4 {
    let l = hypot4(q[0], q[1], q[2], q[3]);
    if l > 0.0 && l.is_finite() {
        [q[0] / l, q[1] / l, q[2] / l, q[3] / l]
    } else {
        [0.0, 0.0, 0.0, 1.0]
    }
}

#[inline]
pub fn quat_from_axis_angle(axis: Vec3, rad: f64) -> Vec4 {
    let l = hypot3(axis[0], axis[1], axis[2]);
    if l < 1e-12 || !l.is_finite() {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let (s, c) = (0.5 * rad).sin_cos();
    let k = s / l;
    [axis[0] * k, axis[1] * k, axis[2] * k, c]
}

/// Converts URDF `origin rpy="roll pitch yaw"` (extrinsic XYZ == intrinsic ZYX: `Rz(y)*Ry(p)*Rx(r)`)
/// to a unit quaternion `[x, y, z, w]`.
pub fn quat_from_urdf_rpy(roll: f64, pitch: f64, yaw: f64) -> Vec4 {
    let qr = quat_from_axis_angle([1.0, 0.0, 0.0], roll);
    let qp = quat_from_axis_angle([0.0, 1.0, 0.0], pitch);
    let qy = quat_from_axis_angle([0.0, 0.0, 1.0], yaw);
    quat_normalize(quat_mul(quat_mul(qy, qp), qr))
}

#[inline]
pub fn quat_rotate(q: Vec4, v: Vec3) -> Vec3 {
    let [qx, qy, qz, qw] = q;
    let [vx, vy, vz] = v;
    let tx = 2.0 * (qy * vz - qz * vy);
    let ty = 2.0 * (qz * vx - qx * vz);
    let tz = 2.0 * (qx * vy - qy * vx);
    [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ]
}

/// Converts a single sRGB channel `[0, 1]` to linear for glTF `baseColorFactor`.
#[inline]
pub fn srgb_to_linear(c: f64) -> f64 {
    let x = c.clamp(0.0, 1.0);
    if x <= 0.04045 {
        x / 12.92
    } else {
        ((x + 0.055) / 1.055).powf(2.4)
    }
}
