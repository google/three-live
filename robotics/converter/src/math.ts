/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Pure `f64` quaternion, matrix, Euler (URDF RPY), and color helpers.
 */

export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];
/** 4x4 column-major matrix (glTF / OpenGL convention). */
export type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/** Maps ROS REP-103 (+X fwd, +Y left, +Z up) -> glTF (+Z fwd, +X left, +Y up). */
export const Q_ROS_TO_GLTF_FRONT_Z: Vec4 = [-0.5, -0.5, -0.5, 0.5];

/** Maps ROS REP-103 (+X fwd, +Y left, +Z up) -> glTF (+X right/profile, -Z left, +Y up), matching Rx(-90 deg). */
export const Q_ROS_TO_GLTF_FRONT_X: Vec4 = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

export function mat4Identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16) as Mat4;
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

/** Converts a 16-element ROW-MAJOR matrix (COLLADA `<matrix>`) to column-major `Mat4`. */
export function mat4FromRowMajor(r: readonly number[]): Mat4 {
  return [
    r[0], r[4], r[8], r[12],
    r[1], r[5], r[9], r[13],
    r[2], r[6], r[10], r[14],
    r[3], r[7], r[11], r[15],
  ];
}

export function mat4Translation(x: number, y: number, z: number): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

export function mat4Scale(x: number, y: number, z: number): Mat4 {
  return [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
}

export function mat4FromQuat(q: Vec4): Mat4 {
  const [x, y, z, w] = quatNormalize(q);
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy + wz),     2 * (xz - wy),     0,
    2 * (xy - wz),     1 - 2 * (xx + zz), 2 * (yz + wx),     0,
    2 * (xz + wy),     2 * (yz - wx),     1 - 2 * (xx + yy), 0,
    0,                 0,                 0,                 1,
  ];
}

export function mat4FromTrs(
  t?: readonly number[],
  q?: readonly number[],
  s?: readonly number[],
): Mat4 {
  let m = mat4Identity();
  if (t && t.length >= 3) m = mat4Mul(m, mat4Translation(t[0], t[1], t[2]));
  if (q && q.length >= 4) m = mat4Mul(m, mat4FromQuat([q[0], q[1], q[2], q[3]]));
  if (s && s.length >= 3) m = mat4Mul(m, mat4Scale(s[0], s[1], s[2]));
  return m;
}

export function mat4FromAxisAngle(ax: number, ay: number, az: number, rad: number): Mat4 {
  const len = Math.hypot(ax, ay, az);
  if (len < 1e-12) return mat4Identity();
  const x = ax / len;
  const y = ay / len;
  const z = az / len;
  const s = Math.sin(rad);
  const c = Math.cos(rad);
  const t = 1 - c;
  return [
    x * x * t + c,     y * x * t + z * s, z * x * t - y * s, 0,
    x * y * t - z * s, y * y * t + c,     z * y * t + x * s, 0,
    x * z * t + y * s, y * z * t - x * s, z * z * t + c,     0,
    0,                 0,                 0,                 1,
  ];
}

export function mat4Upper3Det(m: Mat4): number {
  return (
    m[0] * (m[5] * m[10] - m[9] * m[6]) -
    m[4] * (m[1] * m[10] - m[9] * m[2]) +
    m[8] * (m[1] * m[6] - m[5] * m[2])
  );
}

/** Transforms a 3D point by column-major `Mat4`. */
export function mat4TransformPoint(m: Mat4, x: number, y: number, z: number): Vec3 {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/** Computes the inverse-transpose upper 3x3 (as 9 col-major floats) for normal transformation. */
export function mat4NormalMatrix(m: Mat4): [number, number, number, number, number, number, number, number, number] {
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c10 = -(a01 * a22 - a02 * a21);
  const c20 = a01 * a12 - a02 * a11;
  const c01 = -(a10 * a22 - a12 * a20);
  const c11 = a00 * a22 - a02 * a20;
  const c21 = -(a00 * a12 - a02 * a10);
  const c02 = a10 * a21 - a11 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c22 = a00 * a11 - a01 * a10;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  const inv = 1 / det;
  // Cofactor matrix divided by det is already the inverse-transpose!
  return [
    c00 * inv, c10 * inv, c20 * inv,
    c01 * inv, c11 * inv, c21 * inv,
    c02 * inv, c12 * inv, c22 * inv,
  ];
}

export function quatMul(a: Vec4, b: Vec4): Vec4 {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatNormalize(q: Vec4): Vec4 {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 0 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
}

export function quatFromAxisAngle(axis: Vec3, rad: number): Vec4 {
  const l = Math.hypot(axis[0], axis[1], axis[2]);
  if (l < 1e-12) return [0, 0, 0, 1];
  const s = Math.sin(0.5 * rad) / l;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(0.5 * rad)];
}

/**
 * Converts URDF `origin rpy="roll pitch yaw"` (extrinsic XYZ == intrinsic ZYX: Rz(y)*Ry(p)*Rx(r))
 * to a unit quaternion `[x, y, z, w]`.
 */
export function quatFromUrdfRpy(roll: number, pitch: number, yaw: number): Vec4 {
  const qr = quatFromAxisAngle([1, 0, 0], roll);
  const qp = quatFromAxisAngle([0, 1, 0], pitch);
  const qy = quatFromAxisAngle([0, 0, 1], yaw);
  return quatNormalize(quatMul(quatMul(qy, qp), qr));
}

export function quatRotate(q: Vec4, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

/** Converts a single sRGB channel `[0, 1]` to linear for glTF `baseColorFactor`. */
export function srgbToLinear(c: number): number {
  const x = Math.max(0, Math.min(1, c));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}
