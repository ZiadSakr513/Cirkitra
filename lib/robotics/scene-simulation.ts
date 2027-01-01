import type { MjData, MjModel } from "@mujoco/mujoco";
import { compileSceneToMjcf, type CompiledScene, type RoboticsScene } from "./scene.ts";
import { clampNumber, degreesToRadians, radiansToDegrees } from "./math.ts";
import { GRIPPER_JAW_POSITION_KP, servoControlForce, servoControlTorque, servoVelocityTorque } from "./servo-controller.ts";
import type { MujocoRuntime } from "./simulation.ts";
import type { Vec3 } from "./schema.ts";

export interface SceneJointDriveInput {
  targetDeg?: number;
  targetVelocityDegPerSec?: number;
  enabled?: boolean;
  torqueScale?: number;
  speedScale?: number;
}
export interface SceneGripperDriveInput { openFraction?: number; enabled?: boolean }
export interface ScenePhysicsSessionOptions {
  drives?: Record<string, SceneJointDriveInput>;
  gripperDrives?: Record<string, SceneGripperDriveInput>;
}

export interface ScenePhysicsSnapshot {
  simTimeSec: number;
  contacts: number;
  bodies: Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
  props: Record<string, { position: Vec3; quaternion: [number, number, number, number] }>;
  joints: Record<string, { position: number; target: number; torqueNm: number; enabled: boolean; velocity: number; jointType: "revolute" | "continuous" | "prismatic" }>;
  grippers: Record<string, { openFraction: number; targetFraction: number; jawForceN: number; enabled: boolean }>;
}

export const SCENE_STATE_FLOATS_PER_JOINT = 4; // position (rad or m), target (rad or m), torque, enabled

/** Owns one compiled multi-robot scene model and advances all robots + props together. */
export class RobotScenePhysicsSession {
  readonly compiled: CompiledScene;
  readonly model: MjModel;
  readonly data: MjData;
  private readonly runtime: MujocoRuntime;
  private readonly bodyIds: number[];
  private readonly propIds: number[];
  private readonly targets = new Map<string, number>();
  private readonly velocityTargets = new Map<string, number>();
  private readonly jointEnabled = new Map<string, boolean>();
  private readonly torqueScale = new Map<string, number>();
  private readonly speedScale = new Map<string, number>();
  private readonly gripperTargets = new Map<string, number>();
  private readonly gripperEnabled = new Map<string, boolean>();
  private disposed = false;

  constructor(runtime: MujocoRuntime, scene: RoboticsScene, options: ScenePhysicsSessionOptions = {}) {
    this.runtime = runtime;
    this.compiled = compileSceneToMjcf(scene);
    this.model = runtime.MjModel.from_xml_string(this.compiled.xml);
    let data: MjData | null = null;
    try {
      data = new runtime.MjData(this.model);
      this.data = data;
      const bodyId = (name: string) => {
        const id = runtime.mj_name2id(this.model, runtime.mjtObj.mjOBJ_BODY.value, name);
        if (id < 0) throw new Error(`Compiled scene is missing body "${name}".`);
        return id;
      };
      this.bodyIds = this.compiled.bodies.map((body) => bodyId(body.bodyName));
      this.propIds = this.compiled.props.map((prop) => bodyId(prop.bodyName));
      this.reset();
      if (options.drives) this.setJointDrives(options.drives);
      if (options.gripperDrives) this.setGripperDrives(options.gripperDrives);
    } catch (error) {
      try { data?.delete(); } finally { this.model.delete(); }
      throw error;
    }
  }

  reset(): void {
    this.assertAlive();
    this.runtime.mj_resetDataKeyframe(this.model, this.data, 0);
    this.data.ctrl.fill(0);
    this.data.qvel.fill(0);
    this.torqueScale.clear();
    this.speedScale.clear();
    this.velocityTargets.clear();
    this.targets.clear();
    for (const joint of this.compiled.joints) this.targets.set(joint.key, joint.homeValue);
    this.gripperTargets.clear();
    this.gripperEnabled.clear();
    this.runtime.mj_forward(this.model, this.data);
  }

  setJointDrives(drives: Record<string, SceneJointDriveInput>): void {
    this.assertAlive();
    for (const joint of this.compiled.joints) {
      if (!joint.actuator) continue;
      const drive = drives[joint.key];
      if (!drive) continue;
      if (typeof drive.targetDeg === "number" && Number.isFinite(drive.targetDeg)) {
        if (joint.jointType === "prismatic") {
          const target = clampNumber(drive.targetDeg, joint.limitsMeters!.minMeters, joint.limitsMeters!.maxMeters);
          this.targets.set(joint.key, target);
        } else if (joint.jointType === "continuous") {
          this.targets.set(joint.key, degreesToRadians(drive.targetDeg));
        } else {
          const target = clampNumber(drive.targetDeg, joint.limitsDeg!.minDeg, joint.limitsDeg!.maxDeg);
          this.targets.set(joint.key, degreesToRadians(target));
        }
      }
      if (typeof drive.targetVelocityDegPerSec === "number" && Number.isFinite(drive.targetVelocityDegPerSec)) this.velocityTargets.set(joint.key, drive.targetVelocityDegPerSec);
      if (typeof drive.enabled === "boolean") this.jointEnabled.set(joint.key, drive.enabled);
      if (typeof drive.torqueScale === "number" && Number.isFinite(drive.torqueScale)) this.torqueScale.set(joint.key, clampNumber(drive.torqueScale, 0, 1.25));
      if (typeof drive.speedScale === "number" && Number.isFinite(drive.speedScale)) this.speedScale.set(joint.key, clampNumber(drive.speedScale, 0, 1.25));
    }
  }

  setGripperDrives(drives: Record<string, SceneGripperDriveInput>): void {
    this.assertAlive();
    for (const gripper of this.compiled.grippers) {
      const drive = drives[gripper.key];
      if (!drive) continue;
      if (typeof drive.openFraction === "number" && Number.isFinite(drive.openFraction)) this.gripperTargets.set(gripper.key, clampNumber(drive.openFraction, 0, 1));
      if (typeof drive.enabled === "boolean") this.gripperEnabled.set(gripper.key, drive.enabled);
    }
  }

  step(): void {
    this.assertAlive();
    for (const joint of this.compiled.joints) {
      const actuator = joint.actuator;
      if (!actuator) continue;
      const target = this.targets.get(joint.key) ?? joint.homeValue;
      const torqueScale = this.torqueScale.get(joint.key) ?? 1;
      const speedScale = this.speedScale.get(joint.key) ?? 1;
      const enabled = this.jointEnabled.get(joint.key) ?? true;
      const qpos = this.data.qpos[joint.qposIndex]!;
      const qvel = this.data.qvel[joint.dofIndex]!;
      if (this.velocityTargets.has(joint.key)) {
        this.data.ctrl[actuator.actuatorIndex] = servoVelocityTorque({
          currentAngularVelocityRadPerSec: qvel,
          targetAngularVelocityRadPerSec: degreesToRadians((this.velocityTargets.get(joint.key) ?? 0) * speedScale),
          maxTorqueNm: actuator.servo.maxTorqueNm * torqueScale,
          enabled,
        });
      } else if (joint.jointType === "prismatic") {
        this.data.ctrl[actuator.actuatorIndex] = servoControlForce({
          currentMeters: qpos,
          velocityMPerSec: qvel,
          targetMeters: target,
          maxForceN: actuator.servo.maxTorqueNm * torqueScale,
          noLoadSpeedMPerSec: actuator.servo.noLoadSpeedDegPerSec * actuator.metersPerDeg * speedScale,
          enabled,
        });
      } else {
        this.data.ctrl[actuator.actuatorIndex] = servoControlTorque({
          currentAngleRad: qpos,
          angularVelocityRadPerSec: qvel,
          targetDeg: radiansToDegrees(target),
          maxTorqueNm: actuator.servo.maxTorqueNm * torqueScale,
          noLoadSpeedDegPerSec: actuator.servo.noLoadSpeedDegPerSec * speedScale,
          enabled,
        });
      }
    }
    for (const gripper of this.compiled.grippers) {
      const targetMeters = (this.gripperTargets.get(gripper.key) ?? 1) * gripper.travelMeters;
      const enabled = this.gripperEnabled.get(gripper.key) ?? true;
      for (let jaw = 0; jaw < 2; jaw += 1) {
        this.data.ctrl[gripper.actuatorIndices[jaw]] = servoControlForce({
          currentMeters: this.data.qpos[gripper.jawQpos[jaw]]!,
          velocityMPerSec: this.data.qvel[gripper.jawDof[jaw]]!,
          targetMeters,
          maxForceN: gripper.jawForceLimitN,
          noLoadSpeedMPerSec: gripper.noLoadSpeedMPerSec,
          enabled,
          kp: GRIPPER_JAW_POSITION_KP,
          speedDamping: 8,
        });
      }
    }
    this.runtime.mj_step(this.model, this.data);
  }

  writeBodyPoseBuffer(buffer: Float64Array): void {
    this.assertAlive();
    const xpos = this.data.xpos;
    const xquat = this.data.xquat;
    for (let index = 0; index < this.bodyIds.length; index += 1) {
      const id = this.bodyIds[index]!;
      const out = index * 7;
      buffer[out] = xpos[id * 3]!;
      buffer[out + 1] = xpos[id * 3 + 1]!;
      buffer[out + 2] = xpos[id * 3 + 2]!;
      buffer[out + 3] = xquat[id * 4]!;
      buffer[out + 4] = xquat[id * 4 + 1]!;
      buffer[out + 5] = xquat[id * 4 + 2]!;
      buffer[out + 6] = xquat[id * 4 + 3]!;
    }
  }

  writePropPoseBuffer(buffer: Float64Array): void {
    this.assertAlive();
    const xpos = this.data.xpos;
    const xquat = this.data.xquat;
    for (let index = 0; index < this.propIds.length; index += 1) {
      const id = this.propIds[index]!;
      const out = index * 7;
      buffer[out] = xpos[id * 3]!;
      buffer[out + 1] = xpos[id * 3 + 1]!;
      buffer[out + 2] = xpos[id * 3 + 2]!;
      buffer[out + 3] = xquat[id * 4]!;
      buffer[out + 4] = xquat[id * 4 + 1]!;
      buffer[out + 5] = xquat[id * 4 + 2]!;
      buffer[out + 6] = xquat[id * 4 + 3]!;
    }
  }

  writeJointStateBuffer(buffer: Float64Array): void {
    this.assertAlive();
    for (let index = 0; index < this.compiled.joints.length; index += 1) {
      const joint = this.compiled.joints[index]!;
      const out = index * SCENE_STATE_FLOATS_PER_JOINT;
      buffer[out] = this.data.qpos[joint.qposIndex]!;
      buffer[out + 1] = this.targets.get(joint.key) ?? joint.homeValue;
      buffer[out + 2] = joint.actuator ? this.data.ctrl[joint.actuator.actuatorIndex]! : 0;
      buffer[out + 3] = (this.jointEnabled.get(joint.key) ?? true) ? 1 : 0;
    }
  }

  getSnapshot(): ScenePhysicsSnapshot {
    this.assertAlive();
    const bodies: ScenePhysicsSnapshot["bodies"] = {};
    for (let i = 0; i < this.compiled.bodies.length; i += 1) {
      const id = this.bodyIds[i]!;
      const x = this.data.xpos; const q = this.data.xquat;
      bodies[this.compiled.bodies[i]!.key] = {
        position: [x[id * 3]!, x[id * 3 + 1]!, x[id * 3 + 2]!],
        quaternion: [q[id * 4]!, q[id * 4 + 1]!, q[id * 4 + 2]!, q[id * 4 + 3]!],
      };
    }
    const props: ScenePhysicsSnapshot["props"] = {};
    for (let i = 0; i < this.compiled.props.length; i += 1) {
      const id = this.propIds[i]!;
      const x = this.data.xpos; const q = this.data.xquat;
      props[this.compiled.props[i]!.prop.id] = {
        position: [x[id * 3]!, x[id * 3 + 1]!, x[id * 3 + 2]!],
        quaternion: [q[id * 4]!, q[id * 4 + 1]!, q[id * 4 + 2]!, q[id * 4 + 3]!],
      };
    }
    const joints: ScenePhysicsSnapshot["joints"] = {};
    for (const joint of this.compiled.joints) {
      const qpos = this.data.qpos[joint.qposIndex]!;
      const target = this.targets.get(joint.key) ?? joint.homeValue;
      joints[joint.key] = {
        position: qpos,
        target,
        torqueNm: joint.actuator ? this.data.ctrl[joint.actuator.actuatorIndex]! : 0,
        enabled: this.jointEnabled.get(joint.key) ?? true,
        velocity: this.data.qvel[joint.dofIndex]!,
        jointType: joint.jointType,
      };
    }
    const grippers: ScenePhysicsSnapshot["grippers"] = {};
    for (const gripper of this.compiled.grippers) {
      const travel = gripper.travelMeters;
      const open = travel > 1e-9 ? (this.data.qpos[gripper.jawQpos[0]]! + this.data.qpos[gripper.jawQpos[1]]!) / (2 * travel) : 0;
      grippers[gripper.key] = {
        openFraction: clampNumber(open, 0, 1.25),
        targetFraction: clampNumber(this.gripperTargets.get(gripper.key) ?? 1, 0, 1),
        jawForceN: Math.max(Math.abs(this.data.ctrl[gripper.actuatorIndices[0]]!), Math.abs(this.data.ctrl[gripper.actuatorIndices[1]]!)),
        enabled: this.gripperEnabled.get(gripper.key) ?? true,
      };
    }
    return { simTimeSec: this.data.time, contacts: this.data.ncon, bodies, props, joints, grippers };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try { this.data.delete(); } finally { this.model.delete(); }
  }

  private assertAlive(): void {
    if (this.disposed) throw new Error("Scene physics session has been disposed.");
  }
}
