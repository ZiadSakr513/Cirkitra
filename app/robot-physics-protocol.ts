import type { RobotCompilationMetadata } from "../lib/robotics/compiler.ts";
import type { RoboticsProject } from "../lib/robotics/schema.ts";

export type RobotPhysicsClientMessage =
  | {
      type: "init";
      robot: RoboticsProject;
      running: boolean;
      servoPower: boolean;
      targets: Record<string, number>;
    }
  | { type: "setTargets"; targets: Record<string, number> }
  | { type: "setRunning"; running: boolean }
  | { type: "setServoPower"; enabled: boolean }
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
  /** [x,y,z,qw,qx,qy,qz] per body in metadata.bodies order. */
  bodyPoseBuffer: Float64Array;
  /** [angleRad,targetRad,torqueNm,enabled(0|1)] per joint in metadata.joints order. */
  jointStateBuffer: Float64Array;
}

export type RobotPhysicsWorkerMessage =
  | { type: "ready"; metadata: RobotCompilationMetadata }
  | RobotPhysicsStateMessage
  | { type: "error"; message: string };
