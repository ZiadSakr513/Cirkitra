import loadMujoco, { type MjData, type MjModel } from "@mujoco/mujoco";

import {
  clamp,
  degreesToRadians,
  LAB_ARM,
  LAB_ARM_XML,
  radiansToDegrees,
  servoMotorTorque,
} from "../../../lib/robotics/lab-spike.ts";
import type {
  LabBodyState,
  LabClientMessage,
  LabJointState,
  LabStateSnapshot,
  LabWorkerMessage,
} from "./protocol.ts";

type MujocoModule = Awaited<ReturnType<typeof loadMujoco>>;

interface WorkerScope {
  onmessage: ((event: MessageEvent<LabClientMessage>) => void) | null;
  postMessage: (message: LabWorkerMessage) => void;
}

const scope = self as unknown as WorkerScope;

const MAX_ELAPSED_SECONDS = 0.05;
const MAX_STEPS_PER_TICK = 100;
const TICK_INTERVAL_MS = 4;
const REPORT_INTERVAL_MS = 16;

let mujoco: MujocoModule | null = null;
let model: MjModel | null = null;
let data: MjData | null = null;

let bodyRefs: Array<{ name: string; id: number }> = [];
let jointRefs: Array<{ name: "shoulder" | "elbow"; qposAdr: number; dofAdr: number; actuatorId: number }> = [];

const targets: { shoulderDeg: number; elbowDeg: number; torqueLimitNm: number } = {
  shoulderDeg: LAB_ARM.defaultTargetDeg.shoulder,
  elbowDeg: LAB_ARM.defaultTargetDeg.elbow,
  torqueLimitNm: LAB_ARM.torqueLimit.default,
};
let gravityEnabled = true;

let running = false;
let timerId: ReturnType<typeof setTimeout> | null = null;
let accumulator = 0;
let previousTickAt = 0;
let previousReportAt = 0;
let stepsSinceReport = 0;
let stepWorkMsSinceReport = 0;

function postMessage(message: LabWorkerMessage) {
  scope.postMessage(message);
}

function applyGravity() {
  if (!model) return;
  const gravity = model.opt.gravity as Float64Array;
  gravity.set([0, 0, gravityEnabled ? LAB_ARM.gravity : 0]);
}

function applyHomePose() {
  if (!mujoco || !model || !data) return;
  data.qpos.fill(0);
  data.qvel.fill(0);
  data.ctrl.fill(0);
  data.time = 0;
  for (const joint of jointRefs) {
    const homeDeg = joint.name === "shoulder" ? LAB_ARM.homeDeg.shoulder : LAB_ARM.homeDeg.elbow;
    data.qpos[joint.qposAdr] = degreesToRadians(homeDeg);
  }
  mujoco.mj_forward(model, data);
}

function buildState(now: number): LabStateSnapshot {
  if (!mujoco || !model || !data) {
    throw new Error("MuJoCo model is not ready.");
  }
  const bodies: Record<string, LabBodyState> = {};
  for (const body of bodyRefs) {
    const positionOffset = body.id * 3;
    const quaternionOffset = body.id * 4;
    bodies[body.name] = {
      position: [
        data.xpos[positionOffset],
        data.xpos[positionOffset + 1],
        data.xpos[positionOffset + 2],
      ],
      quaternion: [
        data.xquat[quaternionOffset],
        data.xquat[quaternionOffset + 1],
        data.xquat[quaternionOffset + 2],
        data.xquat[quaternionOffset + 3],
      ],
    };
  }
  const joints: Record<string, LabJointState> = {};
  for (const joint of jointRefs) {
    joints[joint.name] = {
      angleDeg: radiansToDegrees(data.qpos[joint.qposAdr]),
      targetDeg: joint.name === "shoulder" ? targets.shoulderDeg : targets.elbowDeg,
      torqueNm: data.ctrl[joint.actuatorId],
    };
  }
  const elapsedSeconds = Math.max(0, now - previousReportAt) / 1000;
  const stepsPerSecond = elapsedSeconds > 0 ? stepsSinceReport / elapsedSeconds : 0;
  const avgStepMs = stepsSinceReport > 0 ? stepWorkMsSinceReport / stepsSinceReport : 0;
  previousReportAt = now;
  stepsSinceReport = 0;
  stepWorkMsSinceReport = 0;
  return {
    simTimeSec: data.time,
    contacts: data.ncon,
    stepsPerSecond,
    avgStepMs,
    bodies,
    joints,
  };
}

function publishState(now = performance.now()) {
  if (!data) return;
  postMessage({ type: "state", ...buildState(now) });
}

function resetSimulation() {
  if (!mujoco || !model || !data) return;
  applyHomePose();
  applyGravity();
  accumulator = 0;
  previousTickAt = performance.now();
  previousReportAt = previousTickAt;
  stepsSinceReport = 0;
  stepWorkMsSinceReport = 0;
  publishState(previousReportAt);
}

function applyControls() {
  if (!mujoco || !model || !data) return;
  for (const joint of jointRefs) {
    const targetDeg = joint.name === "shoulder" ? targets.shoulderDeg : targets.elbowDeg;
    data.ctrl[joint.actuatorId] = servoMotorTorque({
      currentAngleRad: data.qpos[joint.qposAdr],
      angularVelocityRad: data.qvel[joint.dofAdr],
      targetDeg,
      torqueLimitNm: targets.torqueLimitNm,
    });
  }
}

function tick() {
  timerId = null;
  if (!running || !mujoco || !model || !data) return;
  const now = performance.now();
  const elapsedSeconds = clamp((now - previousTickAt) / 1000, 0, MAX_ELAPSED_SECONDS);
  previousTickAt = now;
  accumulator += elapsedSeconds;

  let stepped = 0;
  const stepStart = performance.now();
  while (accumulator >= LAB_ARM.timeStepSeconds && stepped < MAX_STEPS_PER_TICK) {
    applyControls();
    mujoco.mj_step(model, data);
    accumulator -= LAB_ARM.timeStepSeconds;
    stepped += 1;
    stepsSinceReport += 1;
  }
  if (stepped >= MAX_STEPS_PER_TICK) accumulator = 0;
  if (stepped > 0) stepWorkMsSinceReport += performance.now() - stepStart;
  if (now - previousReportAt >= REPORT_INTERVAL_MS) publishState(now);
  timerId = setTimeout(tick, TICK_INTERVAL_MS);
}

function shutdown() {
  running = false;
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
  try {
    data?.delete();
  } catch {
    // handle may already be released
  }
  try {
    model?.delete();
  } catch {
    // handle may already be released
  }
  data = null;
  model = null;
  mujoco = null;
}

function requireId(instance: MujocoModule, kind: { value: number }, name: string): number {
  if (!model) throw new Error("MuJoCo model is not ready.");
  const id = instance.mj_name2id(model, kind.value, name);
  if (id < 0) throw new Error(`Missing MuJoCo element: ${name}`);
  return id;
}

async function boot() {
  try {
    const loadStart = performance.now();
    mujoco = await loadMujoco();
    const loadMs = performance.now() - loadStart;

    const compileStart = performance.now();
    model = mujoco.MjModel.from_xml_string(LAB_ARM_XML);
    data = new mujoco.MjData(model);
    const compileMs = performance.now() - compileStart;

    const obj = mujoco.mjtObj;
    bodyRefs = [LAB_ARM.bodies.upperArm, LAB_ARM.bodies.forearm].map((name) => ({
      name,
      id: requireId(mujoco!, obj.mjOBJ_BODY, name),
    }));
    jointRefs = (
      [
        { name: "shoulder", jointName: LAB_ARM.joints.shoulder, actuatorName: LAB_ARM.actuators.shoulder },
        { name: "elbow", jointName: LAB_ARM.joints.elbow, actuatorName: LAB_ARM.actuators.elbow },
      ] as const
    ).map((entry) => {
      const jointId = requireId(mujoco!, obj.mjOBJ_JOINT, entry.jointName);
      const actuatorId = requireId(mujoco!, obj.mjOBJ_ACTUATOR, entry.actuatorName);
      return {
        name: entry.name,
        qposAdr: model!.jnt_qposadr[jointId],
        dofAdr: model!.jnt_dofadr[jointId],
        actuatorId,
      };
    });

    applyGravity();
    applyHomePose();
    postMessage({
      type: "ready",
      loadMs,
      compileMs,
      timeStepSeconds: LAB_ARM.timeStepSeconds,
      modelName: LAB_ARM.modelName,
    });

    const now = performance.now();
    previousTickAt = now;
    previousReportAt = now;
    stepsSinceReport = 0;
    stepWorkMsSinceReport = 0;
    publishState(now);

    running = true;
    timerId = setTimeout(tick, TICK_INTERVAL_MS);
  } catch (error) {
    postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  switch (message.type) {
    case "setTargets":
      targets.shoulderDeg = clamp(message.shoulderDeg, -LAB_ARM.jointLimitDeg, LAB_ARM.jointLimitDeg);
      targets.elbowDeg = clamp(message.elbowDeg, -LAB_ARM.jointLimitDeg, LAB_ARM.jointLimitDeg);
      targets.torqueLimitNm = clamp(message.torqueLimitNm, LAB_ARM.torqueLimit.min, LAB_ARM.torqueLimit.max);
      break;
    case "setGravity":
      gravityEnabled = Boolean(message.enabled);
      applyGravity();
      break;
    case "reset":
      resetSimulation();
      break;
    case "shutdown":
      shutdown();
      break;
  }
};

void boot();
