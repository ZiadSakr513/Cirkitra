import { clampNumber, degreesToRadians } from "./math.ts";

export const ROBOT_SERVO_CONTROLLER_DEFAULTS = {
  /** Proportional position gain (N·m/rad). */
  kp: 30,
  /** Velocity damping gain (N·m·s/rad). */
  kd: 1.2,
  /** Extra damping applied only above the no-load speed limit. */
  speedDamping: 24,
} as const;

export interface ServoControlInput {
  currentAngleRad: number;
  angularVelocityRadPerSec: number;
  targetDeg: number;
  /** Maximum torque available from the servo (N·m). */
  maxTorqueNm: number;
  /** No-load speed from the servo spec (deg/s). */
  noLoadSpeedDegPerSec: number;
  /** False models an unpowered/disabled servo: torque is exactly zero. */
  enabled?: boolean;
  kp?: number;
  kd?: number;
  speedDamping?: number;
}

/**
 * Pure torque controller for a position servo:
 *   raw = kp * (target - angle) - kd * velocity
 *   + extra damping above the no-load speed limit
 *   -> clamp to ±maxTorque
 *
 * The torque clamp models stall torque. The speed-dependent damping term only
 * engages above the rated no-load speed, so lowering against gravity is
 * actively braked instead of free-falling.
 */
export function servoControlTorque(input: ServoControlInput): number {
  if (input.enabled === false) return 0;
  const {
    currentAngleRad,
    angularVelocityRadPerSec,
    targetDeg,
    maxTorqueNm,
    noLoadSpeedDegPerSec,
  } = input;
  if (
    !Number.isFinite(currentAngleRad) ||
    !Number.isFinite(angularVelocityRadPerSec) ||
    !Number.isFinite(targetDeg)
  ) {
    return 0;
  }
  const limit = Number.isFinite(maxTorqueNm) ? Math.max(0, maxTorqueNm) : 0;
  if (limit === 0) return 0;

  const kp = Number.isFinite(input.kp) ? Math.max(0, input.kp!) : ROBOT_SERVO_CONTROLLER_DEFAULTS.kp;
  const kd = Number.isFinite(input.kd) ? Math.max(0, input.kd!) : ROBOT_SERVO_CONTROLLER_DEFAULTS.kd;
  const speedDamping = Number.isFinite(input.speedDamping)
    ? Math.max(0, input.speedDamping!)
    : ROBOT_SERVO_CONTROLLER_DEFAULTS.speedDamping;
  const targetRad = degreesToRadians(targetDeg);
  let raw = kp * (targetRad - currentAngleRad) - kd * angularVelocityRadPerSec;

  const speedLimitRad = Number.isFinite(noLoadSpeedDegPerSec)
    ? Math.max(0, degreesToRadians(noLoadSpeedDegPerSec))
    : 0;
  if (speedLimitRad > 0) {
    const excessSpeed = Math.abs(angularVelocityRadPerSec) - speedLimitRad;
    if (excessSpeed > 0) {
      // Oppose motion beyond the rated speed without affecting braking torque
      // that is already pointing against the current velocity.
      raw -= Math.sign(angularVelocityRadPerSec) * excessSpeed * speedDamping;
    }
  }

  if (!Number.isFinite(raw)) return 0;
  return clampNumber(raw, -limit, limit);
}
