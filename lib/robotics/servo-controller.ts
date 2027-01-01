import { clampNumber, degreesToRadians } from "./math.ts";

/** Gripper jaws use a stiff position controller so blocked jaws reach the pinch force limit (and stall current) instead of only a fraction of it. */
export const GRIPPER_JAW_POSITION_KP = 2400;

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

export interface LinearServoControlInput {
  currentMeters: number;
  velocityMPerSec: number;
  targetMeters: number;
  /** Maximum actuator force (N); uses the servo torque limit as a normalized force cap. */
  maxForceN: number;
  /** No-load linear speed in meters/second. */
  noLoadSpeedMPerSec: number;
  enabled?: boolean;
  kp?: number;
  kd?: number;
  speedDamping?: number;
}

/**
 * Pure PD force controller for prismatic axes (servo/lead-screw style):
 *   raw = kp * (target - position) - kd * velocity (+ extra above no-load speed)
 *   -> clamp to +/-maxForceN
 */
export function servoControlForce(input: LinearServoControlInput): number {
  if (input.enabled === false) return 0;
  const { currentMeters, velocityMPerSec, targetMeters, maxForceN, noLoadSpeedMPerSec } = input;
  if (!Number.isFinite(currentMeters) || !Number.isFinite(velocityMPerSec) || !Number.isFinite(targetMeters)) return 0;
  const limit = Number.isFinite(maxForceN) ? Math.max(0, maxForceN) : 0;
  if (limit === 0) return 0;
  const kp = Number.isFinite(input.kp) ? Math.max(0, input.kp!) : 500;
  const kd = Number.isFinite(input.kd) ? Math.max(0, input.kd!) : 25;
  const speedDamping = Number.isFinite(input.speedDamping) ? Math.max(0, input.speedDamping!) : 400;
  let raw = kp * (targetMeters - currentMeters) - kd * velocityMPerSec;
  const speedLimit = Number.isFinite(noLoadSpeedMPerSec) ? Math.max(0, noLoadSpeedMPerSec) : 0;
  if (speedLimit > 0) {
    const excess = Math.abs(velocityMPerSec) - speedLimit;
    if (excess > 0) raw -= Math.sign(velocityMPerSec) * excess * speedDamping;
  }
  if (!Number.isFinite(raw)) return 0;
  return clampNumber(raw, -limit, limit);
}

export interface VelocityServoControlInput {
  currentAngularVelocityRadPerSec: number;
  targetAngularVelocityRadPerSec: number;
  maxTorqueNm: number;
  enabled?: boolean;
  kp?: number;
}

/** Pure velocity controller for DC-motor wheels: torque = clamp(kp * (targetVel - vel), ±maxTorque). */
export function servoVelocityTorque(input: VelocityServoControlInput): number {
  if (input.enabled === false) return 0;
  const limit = Number.isFinite(input.maxTorqueNm) ? Math.max(0, input.maxTorqueNm) : 0;
  if (limit === 0) return 0;
  if (!Number.isFinite(input.currentAngularVelocityRadPerSec) || !Number.isFinite(input.targetAngularVelocityRadPerSec)) return 0;
  const kp = Number.isFinite(input.kp) ? Math.max(0, input.kp!) : 6;
  const raw = kp * (input.targetAngularVelocityRadPerSec - input.currentAngularVelocityRadPerSec);
  if (!Number.isFinite(raw)) return 0;
  return clampNumber(raw, -limit, limit);
}
