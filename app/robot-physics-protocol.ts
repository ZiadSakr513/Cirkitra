import type { RobotCompilationMetadata } from "../lib/robotics/compiler.ts";
import type { RoboticsProject } from "../lib/robotics/schema.ts";

export interface RobotJointDriveCommand {
  targetDeg: number;
  targetVelocityDegPerSec?: number;
  enabled: boolean;
  torqueScale?: number;
  speedScale?: number;
}

export interface RobotGripperDriveCommand {
  openFraction: number;
  enabled?: boolean;
  torqueScale?: number;
  speedScale?: number;
}

export type RobotPhysicsClientMessage =
  | {
      type: "init";
      robot: RoboticsProject;
      running: boolean;
      servoPower: boolean;
      playbackSpeed: number;
      targets: Record<string, number>;
      drives?: Record<string, RobotJointDriveCommand>;
      gripperDrives?: Record<string, RobotGripperDriveCommand>;
    }
  | { type: "setTargets"; targets: Record<string, number> }
  | { type: "setJointDrives"; drives: Record<string, RobotJointDriveCommand> }
  | { type: "setGripperDrives"; gripperDrives: Record<string, RobotGripperDriveCommand> }
  | { type: "setRunning"; running: boolean }
  | { type: "setServoPower"; enabled: boolean }
  | { type: "setPlaybackSpeed"; speed: number }
  | { type: "reset" }
  | { type: "shutdown" };

export interface RobotPhysicsStateMessage {
  type: "state";
  simTimeSec: number;
  contacts: number;
  stepsPerSecond: number;
  avgStepMs: number;
  running: boolean;
  servoPower: boolean;
  playbackSpeed: number;
  /** True when published in response to a command (not a periodic tick). */
  forceUpdate?: boolean;
  /** [x,y,z,qw,qx,qy,qz] per body in metadata.bodies order. */
  bodyPoseBuffer: Float64Array;
  /** [angleRad,targetRad,torqueNm,enabled(0|1),angularVelocityRadPerSec] per joint in metadata.joints order. */
  jointStateBuffer: Float64Array;
  /** [x,y,z,qw,qx,qy,qz] per prop in metadata.props order. */
  propPoseBuffer: Float64Array;
  /** [openFraction,targetFraction,jawForceN,enabled(0|1)] per gripper in metadata.grippers order. */
  gripperStateBuffer: Float64Array;
}

export type RobotPhysicsWorkerMessage =
  | { type: "ready"; metadata: RobotCompilationMetadata }
  | RobotPhysicsStateMessage
  | { type: "error"; message: string };
