import type { Vec3 } from "./schema.ts";

/** 3x3 matrix stored in row-major order. */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number];
/** Quaternion in MuJoCo order: [w, x, y, z]. */
export type Quat = readonly [number, number, number, number];

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function radiansToDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

export function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vecSub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vecScale(a: Vec3, scalar: number): Vec3 {
  return [a[0] * scalar, a[1] * scalar, a[2] * scalar];
}

export function mat3FromRows(
  rows: readonly [Vec3, Vec3, Vec3],
): Mat3 {
  return [
    rows[0][0], rows[0][1], rows[0][2],
    rows[1][0], rows[1][1], rows[1][2],
    rows[2][0], rows[2][1], rows[2][2],
  ];
}

export function mat3Identity(): Mat3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function mat3Transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function mat3Vec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** Rotation about +X by radians. */
export function mat3RotX(radians: number): Mat3 {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

/** Rotation about +Y by radians. */
export function mat3RotY(radians: number): Mat3 {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

/** Rotation about +Z by radians. */
export function mat3RotZ(radians: number): Mat3 {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/**
 * Fixed-axis XYZ Euler rotation in degrees: rotate about X, then Y, then Z.
 * Matrix form: R = Rz * Ry * Rx.
 */
export function mat3FromEulerDeg(rotationDeg: Vec3): Mat3 {
  const [rx, ry, rz] = rotationDeg;
  const rxRad = (rx * Math.PI) / 180;
  const ryRad = (ry * Math.PI) / 180;
  const rzRad = (rz * Math.PI) / 180;
  return mat3Mul(mat3RotZ(rzRad), mat3Mul(mat3RotY(ryRad), mat3RotX(rxRad)));
}

/** Convert a pure rotation matrix to a normalized [w, x, y, z] quaternion. */
export function quatFromMat3(m: Mat3): Quat {
  const m00 = m[0], m01 = m[1], m02 = m[2];
  const m10 = m[3], m11 = m[4], m12 = m[5];
  const m20 = m[6], m21 = m[7], m22 = m[8];
  const trace = m00 + m11 + m22;
  let w: number;
  let x: number;
  let y: number;
  let z: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const length = Math.hypot(w, x, y, z) || 1;
  return [w / length, x / length, y / length, z / length];
}

export function quatFromEulerDeg(rotationDeg: Vec3): Quat {
  return quatFromMat3(mat3FromEulerDeg(rotationDeg));
}

/** Convert a [w, x, y, z] quaternion to a 3x3 rotation matrix. */
export function mat3FromQuat(quat: Quat): Mat3 {
  const length = Math.hypot(quat[0], quat[1], quat[2], quat[3]) || 1;
  const w = quat[0] / length;
  const x = quat[1] / length;
  const y = quat[2] / length;
  const z = quat[3] / length;
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - z * w),
    2 * (x * z + y * w),
    2 * (x * y + z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z - x * w),
    2 * (x * z - y * w),
    2 * (y * z + x * w),
    1 - 2 * (x * x + y * y),
  ];
}

/** Convert a [w, x, y, z] quaternion to URDF fixed-axis XYZ (roll, pitch, yaw) radians. */
export function rpyRadFromQuat(quat: Quat): Vec3 {
  const m = mat3FromQuat(quat);
  const pitch = Math.asin(-clampNumber(m[6], -1, 1));
  if (Math.abs(m[6]) < 0.9999999) {
    return [Math.atan2(m[7], m[8]), pitch, Math.atan2(m[3], m[0])];
  }
  return [Math.atan2(-m[5], m[4]), pitch, 0];
}

/** Hamilton product a * b (apply b first, then a). */
export function quatMul(a: Quat, b: Quat): Quat {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  const w = aw * bw - ax * bx - ay * by - az * bz;
  const x = aw * bx + ax * bw + ay * bz - az * by;
  const y = aw * by - ax * bz + ay * bw + az * bx;
  const z = aw * bz + ax * by - ay * bx + az * bw;
  const length = Math.hypot(w, x, y, z) || 1;
  return [w / length, x / length, y / length, z / length];
}
