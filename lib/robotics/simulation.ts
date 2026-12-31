import type { MjData, MjModel } from "@mujoco/mujoco";

import {
  compileRobotToMjcf,
  type CompiledRobot,
  type CompiledRobotJoint,
  type RobotCompilationMetadata,
} from "./compiler.ts";
import { clampNumber, degreesToRadians, radiansToDegrees } from "./math.ts";
import { servoControlForce, servoControlTorque, servoVelocityTorque } from "./servo-controller.ts";
import type { RoboticsProject, RobotJointType, Vec3 } from "./schema.ts";

/** Minimal surface of @mujoco/mujoco used by the simulation session. */
export interface MujocoRuntime {
  MjModel: { from_xml_string(xml: string): MjModel };
  MjData: new (model: MjModel) => MjData;
  mj_step(model: MjModel, data: MjData): void;
  mj_forward(model: MjModel, data: MjData): void;
  mj_resetData(model: MjModel, data: MjData): void;
  mj_resetDataKeyframe(model: MjModel, data: MjData, keyframe: number): void;
  mj_name2id(model: MjModel, type: number, name: string): number;
  mjtObj: { mjOBJ_BODY: { value: number } };
}

export interface RobotJointDriveInput {
  targetDeg?: number;
  /** Wheel/motor joints: target angular velocity in deg/s (DC motor drive). */
  targetVelocityDegPerSec?: number;
  enabled?: boolean;
  /** Supply-voltage torque multiplier (1 = rated, 0 = brownout/no torque). */
  torqueScale?: number;
  /** Supply-voltage no-load speed multiplier (1 = rated, 0 = stopped). */
  speedScale?: number;
}

export interface RobotPhysicsSessionOptions {
  servoPower?: boolean;
  targets?: Record<string, number>;
  /** Per-joint torque enable + target drives (inactive joints stay limp). */
  drives?: Record<string, RobotJointDriveInput>;
}

export interface RobotPhysicsSnapshot {
  simTimeSec: number;
  contacts: number;
  servoPower: boolean;
  targets: Record<string, number>;
  bodies: Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
  joints: Record<string, {
    /** Angular position in degrees (0 for prismatic joints). */
    angleDeg: number;
    /** Angular target in degrees (0 for prismatic joints). */
    targetDeg: number;
    torqueNm: number;
    enabled: boolean;
    angularVelocityRadPerSec: number;
    jointType?: RobotJointType;
    /** Linear position in meters for prismatic joints. */
    positionMeters?: number;
    /** Linear target in meters for prismatic joints. */
    targetMeters?: number;
    /** Linear velocity in meters/second for prismatic joints. */
    linearVelocityMPerSec?: number;
  }>;
}

export const ROBOT_STATE_FLOATS_PER_BODY = 7; // x y z qw qx qy qz
export const ROBOT_STATE_FLOATS_PER_JOINT = 5; // positionRadOrMeters targetRadOrMeters actuatorOutput enabled(0|1) velocityRadOrMPerSec

/** Native target clamp: degrees for angular joints (unbounded for continuous), meters for prismatic. */
function clampJointTargetDeg(joint: CompiledRobotJoint, value: number): number {
  if (joint.jointType === "prismatic") {
    const limits = joint.limitsMeters ?? { minMeters: value, maxMeters: value };
    return clampNumber(value, limits.minMeters, limits.maxMeters);
  }
  if (joint.jointType === "continuous") return value;
  return clampNumber(value, joint.limitsDeg.minDeg, joint.limitsDeg.maxDeg);
}

/**
 * Owns one compiled MuJoCo model + data pair and advances it with torque-limited
 * servo control. Pure JS wrapper around the WASM runtime; usable from the Web
 * Worker, Node tests, or future headless runners.
 */
export class RobotPhysicsSession {
  readonly compiled: CompiledRobot;
  readonly metadata: RobotCompilationMetadata;
  readonly model: MjModel;
  readonly data: MjData;
  private readonly runtime: MujocoRuntime;
  private readonly bodyMuJoCoIds: number[];
  private readonly targets = new Map<string, number>();
  private readonly velocityTargets = new Map<string, number>();
  private readonly jointEnabled = new Map<string, boolean>();
  private readonly jointTorqueScale = new Map<string, number>();
  private readonly jointSpeedScale = new Map<string, number>();
  private servoPowerEnabled: boolean;
  private disposed = false;

  constructor(
    runtime: MujocoRuntime,
    robot: RoboticsProject,
    options: RobotPhysicsSessionOptions = {},
  ) {
    this.runtime = runtime;
    this.compiled = compileRobotToMjcf(robot);
    this.metadata = this.compiled.metadata;
    this.model = runtime.MjModel.from_xml_string(this.compiled.xml);
    let data: MjData | null = null;
    try {
      data = new runtime.MjData(this.model);
      this.data = data;
      this.bodyMuJoCoIds = this.metadata.bodies.map((body) => {
        const id = runtime.mj_name2id(
          this.model,
          runtime.mjtObj.mjOBJ_BODY.value,
          body.bodyName,
        );
        if (id < 0) throw new Error(`Compiled model is missing body "${body.bodyName}".`);
        return id;
      });
      this.servoPowerEnabled = options.servoPower !== false;
      this.reset(true);
      if (options.targets) this.setTargets(options.targets);
      if (options.drives) this.setJointDrives(options.drives);
    } catch (error) {
      try {
        data?.delete();
      } finally {
        this.model.delete();
      }
      throw error;
    }
  }

  get servoPower(): boolean {
    return this.servoPowerEnabled;
  }

  getTarget(jointId: string): number | undefined {
    return this.targets.get(jointId);
  }

  setTargets(targets: Record<string, number>): void {
    this.assertAlive();
    for (const joint of this.metadata.joints) {
      const value = targets[joint.jointId];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      this.targets.set(joint.jointId, clampJointTargetDeg(joint, value));
    }
  }

  setTarget(jointId: string, targetDeg: number): void {
    this.setTargets({ [jointId]: targetDeg });
  }

  /**
   * Apply circuit/coupled joint drives. Each joint's torque is enabled only
   * while its drive is active; joints omitted from the map keep their state.
   */
  setJointDrives(drives: Record<string, RobotJointDriveInput>): void {
    this.assertAlive();
    for (const joint of this.metadata.joints) {
      if (!joint.actuator) continue;
      const drive = drives[joint.jointId];
      if (!drive) continue;
      if (typeof drive.targetDeg === "number" && Number.isFinite(drive.targetDeg)) {
        this.targets.set(joint.jointId, clampJointTargetDeg(joint, drive.targetDeg));
      }
      if (typeof drive.targetVelocityDegPerSec === "number" && Number.isFinite(drive.targetVelocityDegPerSec)) {
        this.velocityTargets.set(joint.jointId, drive.targetVelocityDegPerSec);
      }
      if (typeof drive.enabled === "boolean") {
        this.jointEnabled.set(joint.jointId, drive.enabled);
      }
      if (typeof drive.torqueScale === "number" && Number.isFinite(drive.torqueScale)) {
        this.jointTorqueScale.set(joint.jointId, clampNumber(drive.torqueScale, 0, 1.25));
      }
      if (typeof drive.speedScale === "number" && Number.isFinite(drive.speedScale)) {
        this.jointSpeedScale.set(joint.jointId, clampNumber(drive.speedScale, 0, 1.25));
      }
    }
  }

  isJointEnabled(jointId: string): boolean {
    return this.servoPowerEnabled && (this.jointEnabled.get(jointId) ?? true);
  }

  setServoPower(enabled: boolean): void {
    this.assertAlive();
    this.servoPowerEnabled = Boolean(enabled);
    if (!this.servoPowerEnabled) {
      for (const joint of this.metadata.joints) {
        if (joint.actuator) this.data.ctrl[joint.actuator.actuatorIndex] = 0;
      }
    }
  }

  /** Reset to the MJCF home keyframe (or zero state for jointless robots). */
  reset(resetTargets = true): void {
    this.assertAlive();
    if (this.metadata.keyframeName !== null) {
      this.runtime.mj_resetDataKeyframe(this.model, this.data, 0);
    } else {
      this.runtime.mj_resetData(this.model, this.data);
    }
    this.data.ctrl.fill(0);
    this.data.qvel.fill(0);
    this.jointTorqueScale.clear();
    this.jointSpeedScale.clear();
    this.velocityTargets.clear();
    this.runtime.mj_forward(this.model, this.data);
    if (resetTargets) {
      this.targets.clear();
      for (const joint of this.metadata.joints) {
        const home = joint.jointType === "prismatic" ? joint.homeMeters : joint.homeDeg;
        this.targets.set(joint.jointId, clampJointTargetDeg(joint, home));
      }
    }
  }

  /** Apply servo torques for the current targets and advance MuJoCo one step. */
  step(): void {
    this.assertAlive();
    for (const joint of this.metadata.joints) {
      const actuator = joint.actuator;
      if (!actuator) continue;
      const target = this.targets.get(joint.jointId) ?? (joint.jointType === "prismatic" ? joint.homeMeters : joint.homeDeg);
      const torqueScale = this.jointTorqueScale.get(joint.jointId) ?? 1;
      const speedScale = this.jointSpeedScale.get(joint.jointId) ?? 1;
      if (this.velocityTargets.has(joint.jointId)) {
        const targetVelocityDegPerSec = (this.velocityTargets.get(joint.jointId) ?? 0) * speedScale;
        this.data.ctrl[actuator.actuatorIndex] = servoVelocityTorque({
          currentAngularVelocityRadPerSec: this.data.qvel[joint.dofIndex],
          targetAngularVelocityRadPerSec: degreesToRadians(targetVelocityDegPerSec),
          maxTorqueNm: actuator.servo.maxTorqueNm * torqueScale,
          enabled: this.isJointEnabled(joint.jointId),
        });
      } else if (joint.jointType === "prismatic") {
        const noLoadSpeedMPerSec = (actuator.servo.noLoadSpeedDegPerSec * Math.PI / 180) * actuator.metersPerDeg;
        this.data.ctrl[actuator.actuatorIndex] = servoControlForce({
          currentMeters: this.data.qpos[joint.qposIndex],
          velocityMPerSec: this.data.qvel[joint.dofIndex],
          targetMeters: target,
          maxForceN: actuator.servo.maxTorqueNm * torqueScale,
          noLoadSpeedMPerSec: noLoadSpeedMPerSec * speedScale,
          enabled: this.isJointEnabled(joint.jointId),
        });
      } else {
        this.data.ctrl[actuator.actuatorIndex] = servoControlTorque({
          currentAngleRad: this.data.qpos[joint.qposIndex],
          angularVelocityRadPerSec: this.data.qvel[joint.dofIndex],
          targetDeg: target,
          maxTorqueNm: actuator.servo.maxTorqueNm * torqueScale,
          noLoadSpeedDegPerSec: actuator.servo.noLoadSpeedDegPerSec * speedScale,
          enabled: this.isJointEnabled(joint.jointId),
        });
      }
    }
    this.runtime.mj_step(this.model, this.data);
  }

  /** Fill [x,y,z,qw,qx,qy,qz] per body in metadata.bodies order. */
  writeBodyPoseBuffer(buffer: Float64Array): void {
    this.assertAlive();
    const required = this.metadata.bodies.length * ROBOT_STATE_FLOATS_PER_BODY;
    if (buffer.length < required) throw new Error(`Body pose buffer needs at least ${required} floats.`);
    const xpos = this.data.xpos;
    const xquat = this.data.xquat;
    for (let index = 0; index < this.metadata.bodies.length; index += 1) {
      const bodyId = this.bodyMuJoCoIds[index];
      const out = index * ROBOT_STATE_FLOATS_PER_BODY;
      const positionOffset = bodyId * 3;
      const quaternionOffset = bodyId * 4;
      buffer[out] = xpos[positionOffset];
      buffer[out + 1] = xpos[positionOffset + 1];
      buffer[out + 2] = xpos[positionOffset + 2];
      buffer[out + 3] = xquat[quaternionOffset];
      buffer[out + 4] = xquat[quaternionOffset + 1];
      buffer[out + 5] = xquat[quaternionOffset + 2];
      buffer[out + 6] = xquat[quaternionOffset + 3];
    }
  }

  /** Fill [positionNative, targetNative, actuatorOutput, enabled(0|1), velocityNative] per joint. */
  writeJointStateBuffer(buffer: Float64Array): void {
    this.assertAlive();
    const required = this.metadata.joints.length * ROBOT_STATE_FLOATS_PER_JOINT;
    if (buffer.length < required) throw new Error(`Joint state buffer needs at least ${required} floats.`);
    for (let index = 0; index < this.metadata.joints.length; index += 1) {
      const joint = this.metadata.joints[index];
      const out = index * ROBOT_STATE_FLOATS_PER_JOINT;
      const target = this.targets.get(joint.jointId) ?? (joint.jointType === "prismatic" ? joint.homeMeters : joint.homeDeg);
      if (joint.jointType === "prismatic") {
        buffer[out] = this.data.qpos[joint.qposIndex];
        buffer[out + 1] = target;
        buffer[out + 4] = this.data.qvel[joint.dofIndex];
      } else {
        buffer[out] = this.data.qpos[joint.qposIndex];
        buffer[out + 1] = degreesToRadians(target);
        buffer[out + 4] = this.data.qvel[joint.dofIndex];
      }
      buffer[out + 2] = joint.actuator ? this.data.ctrl[joint.actuator.actuatorIndex] : 0;
      buffer[out + 3] = joint.actuator && this.isJointEnabled(joint.jointId) ? 1 : 0;
    }
  }

  getSnapshot(): RobotPhysicsSnapshot {
    this.assertAlive();
    const bodyBuffer = new Float64Array(
      this.metadata.bodies.length * ROBOT_STATE_FLOATS_PER_BODY,
    );
    const jointBuffer = new Float64Array(
      this.metadata.joints.length * ROBOT_STATE_FLOATS_PER_JOINT,
    );
    this.writeBodyPoseBuffer(bodyBuffer);
    this.writeJointStateBuffer(jointBuffer);
    const bodies: RobotPhysicsSnapshot["bodies"] = {};
    for (let index = 0; index < this.metadata.bodies.length; index += 1) {
      const out = index * ROBOT_STATE_FLOATS_PER_BODY;
      bodies[this.metadata.bodies[index].linkId] = {
        position: [bodyBuffer[out], bodyBuffer[out + 1], bodyBuffer[out + 2]],
        quaternion: [bodyBuffer[out + 3], bodyBuffer[out + 4], bodyBuffer[out + 5], bodyBuffer[out + 6]],
      };
    }
    const joints: RobotPhysicsSnapshot["joints"] = {};
    for (let index = 0; index < this.metadata.joints.length; index += 1) {
      const joint = this.metadata.joints[index];
      const out = index * ROBOT_STATE_FLOATS_PER_JOINT;
      if (joint.jointType === "prismatic") {
        joints[joint.jointId] = {
          angleDeg: 0,
          targetDeg: 0,
          torqueNm: jointBuffer[out + 2],
          enabled: jointBuffer[out + 3] === 1,
          angularVelocityRadPerSec: 0,
          jointType: joint.jointType,
          positionMeters: jointBuffer[out],
          targetMeters: jointBuffer[out + 1],
          linearVelocityMPerSec: jointBuffer[out + 4],
        };
      } else {
        joints[joint.jointId] = {
          angleDeg: radiansToDegrees(jointBuffer[out]),
          targetDeg: radiansToDegrees(jointBuffer[out + 1]),
          torqueNm: jointBuffer[out + 2],
          enabled: jointBuffer[out + 3] === 1,
          angularVelocityRadPerSec: jointBuffer[out + 4],
          jointType: joint.jointType,
        };
      }
    }
    return {
      simTimeSec: this.data.time,
      contacts: this.data.ncon,
      servoPower: this.servoPowerEnabled,
      targets: Object.fromEntries(this.targets),
      bodies,
      joints,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.data.delete();
    } finally {
      this.model.delete();
    }
  }

  private assertAlive(): void {
    if (this.disposed) throw new Error("Robot physics session has been disposed.");
  }
}
