export type Vec3Tuple = [number, number, number];
/** MuJoCo quaternion order: [w, x, y, z]. */
export type MuJoCoQuaternion = [number, number, number, number];

export interface LabBodyState {
  position: Vec3Tuple;
  quaternion: MuJoCoQuaternion;
}

export interface LabJointState {
  angleDeg: number;
  targetDeg: number;
  torqueNm: number;
}

export interface LabStateSnapshot {
  simTimeSec: number;
  contacts: number;
  stepsPerSecond: number;
  avgStepMs: number;
  bodies: Record<string, LabBodyState>;
  joints: Record<string, LabJointState>;
}

export interface LabReadyMessage {
  type: "ready";
  loadMs: number;
  compileMs: number;
  timeStepSeconds: number;
  modelName: string;
}

export interface LabStateMessage extends LabStateSnapshot {
  type: "state";
}

export interface LabErrorMessage {
  type: "error";
  message: string;
}

export type LabWorkerMessage = LabReadyMessage | LabStateMessage | LabErrorMessage;

export type LabClientMessage =
  | { type: "setTargets"; shoulderDeg: number; elbowDeg: number; torqueLimitNm: number }
  | { type: "setGravity"; enabled: boolean }
  | { type: "reset" }
  | { type: "shutdown" };
