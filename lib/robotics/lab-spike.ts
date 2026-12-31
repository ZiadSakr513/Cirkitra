/**
 * Phase 1 MuJoCo spike: a small two-link arm compiled as MJCF and a simple
 * torque-limited servo controller. This is dev-lab code only; the product
 * robot schema/compiler arrives in Phase 2.
 */

export const LAB_ARM = {
  modelName: "cirkitra_lab_arm",
  bodies: {
    upperArm: "upper_arm",
    forearm: "forearm",
  },
  joints: {
    shoulder: "shoulder",
    elbow: "elbow",
  },
  actuators: {
    shoulder: "shoulder_motor",
    elbow: "elbow_motor",
  },
  timeStepSeconds: 0.001,
  jointLimitDeg: 110,
  homeDeg: {
    shoulder: 15,
    elbow: 20,
  },
  defaultTargetDeg: {
    shoulder: 35,
    elbow: 65,
  },
  torqueLimit: {
    min: 0,
    max: 6,
    default: 2.5,
  },
  controller: {
    kp: 30,
    kd: 1.2,
  },
  gravity: -9.81,
} as const;

export const LAB_ARM_XML = `<mujoco model="${LAB_ARM.modelName}">
  <compiler angle="degree" inertiafromgeom="auto"/>
  <option timestep="${LAB_ARM.timeStepSeconds}" gravity="0 0 ${LAB_ARM.gravity}" integrator="implicitfast"/>
  <worldbody>
    <geom name="floor" type="plane" size="1.2 1.2 0.05" contype="1" conaffinity="2" friction="1 0.005 0.0001" rgba="0.12 0.15 0.19 1"/>
    <geom name="pedestal" type="cylinder" pos="0 0 0.05" size="0.065 0.05" contype="2" conaffinity="1" mass="1.5" rgba="0.22 0.26 0.31 1"/>
    <body name="${LAB_ARM.bodies.upperArm}" pos="0 0 0.14">
      <joint name="${LAB_ARM.joints.shoulder}" type="hinge" axis="0 1 0" limited="true" range="-${LAB_ARM.jointLimitDeg} ${LAB_ARM.jointLimitDeg}" damping="0.02" armature="0.01" frictionloss="0.01"/>
      <geom name="upper_arm_geom" type="capsule" fromto="0 0 0 0 0 0.24" size="0.018" mass="0.35" contype="2" conaffinity="1" friction="0.6 0.005 0.0001" rgba="0.65 0.69 0.74 1"/>
      <body name="${LAB_ARM.bodies.forearm}" pos="0 0 0.24">
        <joint name="${LAB_ARM.joints.elbow}" type="hinge" axis="0 1 0" limited="true" range="-${LAB_ARM.jointLimitDeg} ${LAB_ARM.jointLimitDeg}" damping="0.015" armature="0.008" frictionloss="0.008"/>
        <geom name="forearm_geom" type="capsule" fromto="0 0 0 0 0 0.24" size="0.015" mass="0.25" contype="2" conaffinity="1" friction="0.6 0.005 0.0001" rgba="0.45 0.5 0.56 1"/>
        <geom name="tool_pad" type="sphere" pos="0 0 0.24" size="0.024" mass="0.05" contype="2" conaffinity="1" friction="0.8 0.005 0.0001" rgba="0.95 0.62 0.22 1"/>
      </body>
    </body>
  </worldbody>
  <actuator>
    <motor name="${LAB_ARM.actuators.shoulder}" joint="${LAB_ARM.joints.shoulder}" gear="1" ctrllimited="true" ctrlrange="-20 20"/>
    <motor name="${LAB_ARM.actuators.elbow}" joint="${LAB_ARM.joints.elbow}" gear="1" ctrllimited="true" ctrlrange="-20 20"/>
  </actuator>
</mujoco>`;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function radiansToDegrees(radians: number): number {
  return (radians * 180) / Math.PI;
}

export interface ServoTorqueInput {
  /** Current joint angle in radians. */
  currentAngleRad: number;
  /** Current joint angular velocity in radians/second. */
  angularVelocityRad: number;
  /** Commanded joint target in degrees. */
  targetDeg: number;
  /** Maximum absolute torque the servo can deliver (N·m). Zero means unpowered. */
  torqueLimitNm: number;
  kp?: number;
  kd?: number;
}

/**
 * Position controller with a hard torque limit, modelling a hobby servo well
 * enough for the Phase 1 proof: proportional stiffness, velocity damping and
 * saturation at the available torque.
 */
export function servoMotorTorque({
  currentAngleRad,
  angularVelocityRad,
  targetDeg,
  torqueLimitNm,
  kp = LAB_ARM.controller.kp,
  kd = LAB_ARM.controller.kd,
}: ServoTorqueInput): number {
  if (!Number.isFinite(currentAngleRad) || !Number.isFinite(angularVelocityRad) || !Number.isFinite(targetDeg)) {
    return 0;
  }
  const limit = Number.isFinite(torqueLimitNm) ? Math.max(0, torqueLimitNm) : 0;
  if (limit === 0) return 0;
  const raw = kp * (degreesToRadians(targetDeg) - currentAngleRad) - kd * angularVelocityRad;
  if (!Number.isFinite(raw)) return 0;
  return clamp(raw, -limit, limit);
}
