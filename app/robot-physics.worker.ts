import loadMujoco from "@mujoco/mujoco";

import {
  ROBOT_STATE_FLOATS_PER_BODY,
  ROBOT_STATE_FLOATS_PER_GRIPPER,
  ROBOT_STATE_FLOATS_PER_JOINT,
  RobotPhysicsSession,
  type MujocoRuntime,
} from "../lib/robotics/simulation.ts";
import type {
  RobotGripperDriveCommand,
  RobotPhysicsClientMessage,
  RobotPhysicsStateMessage,
  RobotPhysicsWorkerMessage,
} from "./robot-physics-protocol.ts";

interface WorkerScope {
  onmessage: ((event: MessageEvent<RobotPhysicsClientMessage>) => void) | null;
  postMessage: (message: RobotPhysicsWorkerMessage, transfer?: Transferable[]) => void;
}

const scope = self as unknown as WorkerScope;

const TICK_INTERVAL_MS = 4;
const REPORT_INTERVAL_MS = 16;
const MAX_ELAPSED_SECONDS = 0.05;
const MAX_STEPS_PER_TICK = 250;

type MujocoModule = Awaited<ReturnType<typeof loadMujoco>>;

let mujoco: MujocoModule | null = null;
let session: RobotPhysicsSession | null = null;
let running = false;
let playbackSpeed = 1;
let timerId: ReturnType<typeof setTimeout> | null = null;
let previousTickAt = 0;
let previousReportAt = 0;
let accumulator = 0;
let stepsSinceReport = 0;
let stepWorkMsSinceReport = 0;
let lastGripperDrives: Record<string, RobotGripperDriveCommand> | undefined;

function validPlaybackSpeed(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 1;
  return Math.min(10, Math.max(0.1, number));
}

function post(message: RobotPhysicsWorkerMessage, transfer?: Transferable[]) {
  scope.postMessage(message, transfer);
}

function postError(error: unknown) {
  post({ type: "error", message: error instanceof Error ? error.message : String(error) });
}

function clearLoopTimer() {
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
}

function publishState(now = performance.now(), forceUpdate = false) {
  if (!session) return;
  const metadata = session.metadata;
  const bodyPoseBuffer = new Float64Array(metadata.bodies.length * ROBOT_STATE_FLOATS_PER_BODY);
  const jointStateBuffer = new Float64Array(metadata.joints.length * ROBOT_STATE_FLOATS_PER_JOINT);
  const propPoseBuffer = new Float64Array(metadata.props.length * ROBOT_STATE_FLOATS_PER_BODY);
  const gripperStateBuffer = new Float64Array(metadata.grippers.length * ROBOT_STATE_FLOATS_PER_GRIPPER);
  session.writeBodyPoseBuffer(bodyPoseBuffer);
  session.writeJointStateBuffer(jointStateBuffer);
  session.writePropPoseBuffer(propPoseBuffer);
  session.writeGripperStateBuffer(gripperStateBuffer);
  const elapsedSeconds = Math.max(0, now - previousReportAt) / 1000;
  const stepsPerSecond = running && elapsedSeconds > 0 ? stepsSinceReport / elapsedSeconds : 0;
  const avgStepMs = stepsSinceReport > 0 ? stepWorkMsSinceReport / stepsSinceReport : 0;
  previousReportAt = now;
  stepsSinceReport = 0;
  stepWorkMsSinceReport = 0;
  const message: RobotPhysicsStateMessage = {
    type: "state",
    simTimeSec: session.data.time,
    contacts: session.data.ncon,
    stepsPerSecond,
    avgStepMs,
    running,
    servoPower: session.servoPower,
    playbackSpeed,
    forceUpdate,
    bodyPoseBuffer,
    jointStateBuffer,
    propPoseBuffer,
    gripperStateBuffer,
  };
  post(message, [bodyPoseBuffer.buffer, jointStateBuffer.buffer, propPoseBuffer.buffer, gripperStateBuffer.buffer]);
}

function scheduleTick() {
  if (!running || !session || timerId !== null) return;
  timerId = setTimeout(tick, TICK_INTERVAL_MS);
}

function tick() {
  timerId = null;
  if (!running || !session) return;
  try {
    const now = performance.now();
    const elapsedSeconds = Math.max(0, Math.min(MAX_ELAPSED_SECONDS, (now - previousTickAt) / 1000)) * playbackSpeed;
    previousTickAt = now;
    accumulator += elapsedSeconds;
    const timestep = session.metadata.timeStepSeconds;
    let stepped = 0;
    const stepStart = performance.now();
    while (accumulator >= timestep && stepped < MAX_STEPS_PER_TICK) {
      session.step();
      accumulator -= timestep;
      stepped += 1;
      stepsSinceReport += 1;
    }
    if (stepped >= MAX_STEPS_PER_TICK) accumulator = 0;
    if (stepped > 0) stepWorkMsSinceReport += performance.now() - stepStart;
    if (now - previousReportAt >= REPORT_INTERVAL_MS) publishState(now);
    scheduleTick();
  } catch (error) {
    running = false;
    clearLoopTimer();
    postError(error);
  }
}

function disposeSession() {
  clearLoopTimer();
  if (session) {
    try {
      session.dispose();
    } catch {
      // WASM handles may already be gone after a failed init.
    }
    session = null;
  }
}

async function initialize(message: Extract<RobotPhysicsClientMessage, { type: "init" }>) {
  disposeSession();
  try {
    if (!mujoco) {
      mujoco = await loadMujoco();
    }
    const runtime = mujoco as unknown as MujocoRuntime;
    session = new RobotPhysicsSession(runtime, message.robot, {
      servoPower: message.servoPower,
      targets: message.targets,
      drives: message.drives,
      gripperDrives: message.gripperDrives,
    });
    lastGripperDrives = message.gripperDrives;
    playbackSpeed = validPlaybackSpeed(message.playbackSpeed);
    running = Boolean(message.running);
    accumulator = 0;
    stepsSinceReport = 0;
    stepWorkMsSinceReport = 0;
    previousTickAt = performance.now();
    previousReportAt = previousTickAt;
    post({ type: "ready", metadata: session.metadata });
    publishState(previousReportAt, true);
    scheduleTick();
  } catch (error) {
    session = null;
    running = false;
    clearLoopTimer();
    postError(error);
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") {
    void initialize(message);
    return;
  }
  if (message.type === "shutdown") {
    running = false;
    disposeSession();
    return;
  }
  if (!session) return;
  try {
    switch (message.type) {
      case "setTargets":
        session.setTargets(message.targets);
        break;
      case "setJointDrives":
        session.setJointDrives(message.drives);
        publishState(undefined, true);
        break;
      case "setGripperDrives":
        lastGripperDrives = message.gripperDrives;
        session.setGripperDrives(message.gripperDrives);
        publishState(undefined, true);
        break;
      case "setPlaybackSpeed": {
        playbackSpeed = validPlaybackSpeed(message.speed);
        accumulator = 0;
        stepsSinceReport = 0;
        stepWorkMsSinceReport = 0;
        previousTickAt = performance.now();
        previousReportAt = previousTickAt;
        publishState(previousReportAt, true);
        break;
      }
      case "setRunning": {
        running = Boolean(message.running);
        if (running) {
          accumulator = 0;
          stepsSinceReport = 0;
          stepWorkMsSinceReport = 0;
          previousTickAt = performance.now();
          previousReportAt = previousTickAt;
          scheduleTick();
        } else {
          clearLoopTimer();
        }
        publishState(undefined, true);
        break;
      }
      case "setServoPower":
        session.setServoPower(message.enabled);
        publishState(undefined, true);
        break;
      case "reset":
        session.reset(true);
        if (lastGripperDrives) session.setGripperDrives(lastGripperDrives);
        accumulator = 0;
        stepsSinceReport = 0;
        stepWorkMsSinceReport = 0;
        previousTickAt = performance.now();
        previousReportAt = previousTickAt;
        publishState(previousReportAt, true);
        break;
    }
  } catch (error) {
    postError(error);
  }
};
