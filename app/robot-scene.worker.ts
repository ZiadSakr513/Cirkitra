import loadMujoco from "@mujoco/mujoco";
import { RobotScenePhysicsSession } from "../lib/robotics/scene-simulation.ts";
import type { MujocoRuntime } from "../lib/robotics/simulation.ts";
import type { SceneClientMessage, SceneWorkerMessage } from "./robot-scene-protocol.ts";

interface WorkerScope {
  onmessage: ((event: MessageEvent<SceneClientMessage>) => void) | null;
  postMessage: (message: SceneWorkerMessage, transfer?: Transferable[]) => void;
}
const scope = self as unknown as WorkerScope;
const TICK_MS = 4;
const REPORT_MS = 16;
let mujoco: Awaited<ReturnType<typeof loadMujoco>> | null = null;
let session: RobotScenePhysicsSession | null = null;
let running = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let previousTickAt = 0;
let previousReportAt = 0;
let accumulator = 0;
let stepsSinceReport = 0;

function clearTimer() {
  if (timer !== null) { clearTimeout(timer); timer = null; }
}

function publish(now = performance.now(), forceUpdate = false) {
  if (!session) return;
  const meta = session.compiled;
  const bodyPoseBuffer = new Float64Array(meta.bodies.length * 7);
  const propPoseBuffer = new Float64Array(meta.props.length * 7);
  const jointStateBuffer = new Float64Array(meta.joints.length * 4);
  session.writeBodyPoseBuffer(bodyPoseBuffer);
  session.writePropPoseBuffer(propPoseBuffer);
  session.writeJointStateBuffer(jointStateBuffer);
  const elapsed = Math.max(0, now - previousReportAt) / 1000;
  const stepsPerSecond = running && elapsed > 0 ? stepsSinceReport / elapsed : 0;
  previousReportAt = now;
  stepsSinceReport = 0;
  scope.postMessage(
    { type: "state", simTimeSec: session.data.time, contacts: session.data.ncon, stepsPerSecond, running, forceUpdate, bodyPoseBuffer, propPoseBuffer, jointStateBuffer },
    [bodyPoseBuffer.buffer, propPoseBuffer.buffer, jointStateBuffer.buffer],
  );
}

function tick() {
  timer = null;
  if (!running || !session) return;
  try {
    const now = performance.now();
    const elapsed = Math.max(0, Math.min(0.05, (now - previousTickAt) / 1000));
    previousTickAt = now;
    accumulator += elapsed;
    const dt = session.compiled.timeStepSeconds;
    let stepped = 0;
    while (accumulator >= dt && stepped < 250) {
      session.step();
      accumulator -= dt;
      stepped += 1;
      stepsSinceReport += 1;
    }
    if (stepped >= 250) accumulator = 0;
    if (now - previousReportAt >= REPORT_MS) publish(now);
    timer = setTimeout(tick, TICK_MS);
  } catch (error) {
    running = false;
    clearTimer();
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
}

function disposeSession() {
  clearTimer();
  if (session) {
    try { session.dispose(); } catch { /* already disposed */ }
    session = null;
  }
}

async function initialize(message: Extract<SceneClientMessage, { type: "init" }>) {
  disposeSession();
  try {
    if (!mujoco) mujoco = await loadMujoco();
    session = new RobotScenePhysicsSession(mujoco as unknown as MujocoRuntime, message.scene, {
      drives: message.drives,
      gripperDrives: message.gripperDrives,
    });
    running = Boolean(message.running);
    accumulator = 0;
    stepsSinceReport = 0;
    previousTickAt = performance.now();
    previousReportAt = previousTickAt;
    const meta = session.compiled;
    scope.postMessage({
      type: "ready",
      metadata: {
        name: meta.name,
        timeStepSeconds: meta.timeStepSeconds,
        bodyKeys: meta.bodies.map((body) => body.key),
        propIds: meta.props.map((prop) => prop.prop.id),
        jointKeys: meta.joints.map((joint) => joint.key),
        gripperKeys: meta.grippers.map((gripper) => gripper.key),
      },
    });
    publish(previousReportAt, true);
    if (running) timer = setTimeout(tick, TICK_MS);
  } catch (error) {
    session = null;
    running = false;
    clearTimer();
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") { void initialize(message); return; }
  if (message.type === "shutdown") { running = false; disposeSession(); return; }
  if (!session) return;
  try {
    if (message.type === "setJointDrives") { session.setJointDrives(message.drives); publish(undefined, true); }
    else if (message.type === "setGripperDrives") { session.setGripperDrives(message.gripperDrives); publish(undefined, true); }
    else if (message.type === "setRunning") {
      running = Boolean(message.running);
      accumulator = 0;
      stepsSinceReport = 0;
      previousTickAt = performance.now();
      previousReportAt = previousTickAt;
      if (running && timer === null) timer = setTimeout(tick, TICK_MS);
      if (!running) clearTimer();
      publish(previousReportAt, true);
    } else if (message.type === "reset") {
      session.reset();
      accumulator = 0;
      previousTickAt = performance.now();
      previousReportAt = previousTickAt;
      publish(previousReportAt, true);
    }
  } catch (error) {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
