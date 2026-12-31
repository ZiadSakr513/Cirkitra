import type { RoboticsScene } from "../lib/robotics/scene.ts";
import type { SceneGripperDriveInput, SceneJointDriveInput } from "../lib/robotics/scene-simulation.ts";

export type SceneClientMessage =
  | { type: "init"; scene: RoboticsScene; running: boolean; drives?: Record<string, SceneJointDriveInput>; gripperDrives?: Record<string, SceneGripperDriveInput> }
  | { type: "setJointDrives"; drives: Record<string, SceneJointDriveInput> }
  | { type: "setGripperDrives"; gripperDrives: Record<string, SceneGripperDriveInput> }
  | { type: "setRunning"; running: boolean }
  | { type: "reset" }
  | { type: "shutdown" };

export interface SceneReadyMetadata {
  name: string;
  timeStepSeconds: number;
  bodyKeys: string[];
  propIds: string[];
  jointKeys: string[];
  gripperKeys: string[];
}

export interface SceneStateMessage {
  type: "state";
  simTimeSec: number;
  contacts: number;
  stepsPerSecond: number;
  running: boolean;
  forceUpdate?: boolean;
  bodyPoseBuffer: Float64Array;
  propPoseBuffer: Float64Array;
  jointStateBuffer: Float64Array;
}

export type SceneWorkerMessage =
  | { type: "ready"; metadata: SceneReadyMetadata }
  | SceneStateMessage
  | { type: "error"; message: string };
