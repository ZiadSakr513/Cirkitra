import { clampNumber } from "./math.ts";
import {
  jointLimits,
  safeParseRoboticsProject,
  type RoboticsProject,
} from "./schema.ts";
import {
  RobotPhysicsSession,
  type MujocoRuntime,
  type RobotPhysicsSnapshot,
} from "./simulation.ts";

export const HEADLESS_OUTPUT_SCHEMA_VERSION = 1;
export const HEADLESS_DEFAULT_STEPS = 1000;
export const HEADLESS_MAX_TOTAL_STEPS = 1_000_000;
const ROUND_DIGITS = 6;

export class HeadlessInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeadlessInputError";
  }
}

export interface HeadlessSegment {
  steps: number;
  targets?: Record<string, number>;
  enabled?: Record<string, boolean>;
  servoPower?: boolean;
}

export interface HeadlessSequence {
  initialTargets?: Record<string, number>;
  initialEnabled?: Record<string, boolean>;
  servoPower: boolean;
  segments: HeadlessSegment[];
  sampleSteps: number[];
  includeBodies: boolean;
}

export interface HeadlessSample {
  step: number;
  timeSec: number;
  contacts: number;
  servoPower: boolean;
  joints: Record<string, { angleDeg: number; targetDeg: number; torqueNm: number; enabled: boolean }>;
  bodies?: Record<string, { position: [number, number, number]; quaternion: [number, number, number, number] }>;
}

export interface HeadlessSimulationResult {
  schemaVersion: typeof HEADLESS_OUTPUT_SCHEMA_VERSION;
  robot: { name: string; linkCount: number; jointCount: number; totalMassKg: number };
  timestepSeconds: number;
  totalSteps: number;
  sampleSteps: number[];
  samples: HeadlessSample[];
  final: HeadlessSample;
  summary: { finite: boolean; contacts: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function round(value: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** ROUND_DIGITS;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function parseTargets(value: unknown, label: string): Record<string, number> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new HeadlessInputError(`${label} must be an object mapping joint ids to degree targets.`);
  const result: Record<string, number> = {};
  for (const [jointId, target] of Object.entries(value)) {
    if (typeof target !== "number" || !Number.isFinite(target)) {
      throw new HeadlessInputError(`${label}.${jointId} must be a finite number.`);
    }
    result[jointId] = target;
  }
  return result;
}

function parseEnabled(value: unknown, label: string): Record<string, boolean> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new HeadlessInputError(`${label} must be an object mapping joint ids to booleans.`);
  const result: Record<string, boolean> = {};
  for (const [jointId, enabled] of Object.entries(value)) {
    if (typeof enabled !== "boolean") throw new HeadlessInputError(`${label}.${jointId} must be a boolean.`);
    result[jointId] = enabled;
  }
  return result;
}

function parseSteps(value: unknown, label: string, allowZero: boolean): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new HeadlessInputError(`${label} must be an integer ${allowZero ? "at least 0" : "greater than 0"}.`);
  }
  if (value > HEADLESS_MAX_TOTAL_STEPS) {
    throw new HeadlessInputError(`${label} cannot exceed ${HEADLESS_MAX_TOTAL_STEPS} steps.`);
  }
  return value;
}

function validateJointKeys(robot: RoboticsProject, map: Record<string, unknown> | undefined, label: string): void {
  if (!map) return;
  const known = new Set(robot.joints.filter((joint) => joint.actuator).map((joint) => joint.id));
  for (const jointId of Object.keys(map)) {
    if (!known.has(jointId)) {
      const exists = robot.joints.some((joint) => joint.id === jointId);
      throw new HeadlessInputError(exists
        ? `${label} references joint "${jointId}", which has no actuator.`
        : `${label} references unknown joint "${jointId}".`);
    }
  }
}

function parseSegment(value: unknown, index: number): HeadlessSegment {
  if (!isRecord(value)) throw new HeadlessInputError(`segments[${index}] must be an object.`);
  const allowed = new Set(["steps", "targets", "enabled", "servoPower"]);
  const unexpected = Object.keys(value).filter((key) => !allowed.has(key));
  if (unexpected.length) throw new HeadlessInputError(`segments[${index}] has unsupported field(s): ${unexpected.join(", ")}.`);
  if (value.steps === undefined) throw new HeadlessInputError(`segments[${index}].steps is required.`);
  if (value.servoPower !== undefined && typeof value.servoPower !== "boolean") {
    throw new HeadlessInputError(`segments[${index}].servoPower must be a boolean.`);
  }
  return {
    steps: parseSteps(value.steps, `segments[${index}].steps`, false),
    ...(value.targets !== undefined ? { targets: parseTargets(value.targets, `segments[${index}].targets`) } : {}),
    ...(value.enabled !== undefined ? { enabled: parseEnabled(value.enabled, `segments[${index}].enabled`) } : {}),
    ...(value.servoPower !== undefined ? { servoPower: value.servoPower } : {}),
  };
}

export function normalizeHeadlessSequence(robot: RoboticsProject, input?: unknown): HeadlessSequence {
  let raw: Record<string, unknown>;
  if (input === undefined || input === null) {
    raw = { steps: HEADLESS_DEFAULT_STEPS };
  } else if (Array.isArray(input)) {
    raw = { segments: input };
  } else if (isRecord(input)) {
    raw = input;
  } else {
    throw new HeadlessInputError("Target sequence must be a JSON object or an array of segments.");
  }

  const topAllowed = new Set(["steps", "targets", "enabled", "segments", "sampleSteps", "includeBodies", "servoPower", "initialTargets", "initialEnabled"]);
  const unexpectedTop = Object.keys(raw).filter((key) => !topAllowed.has(key));
  if (unexpectedTop.length) {
    throw new HeadlessInputError(`Target sequence has unsupported field(s): ${unexpectedTop.join(", ")}.`);
  }
  if (raw.sampleSteps !== undefined && (!Array.isArray(raw.sampleSteps) || raw.sampleSteps.some((value) => typeof value !== "number" || !Number.isInteger(value)))) {
    throw new HeadlessInputError("sampleSteps must be an array of integers.");
  }
  if (raw.includeBodies !== undefined && typeof raw.includeBodies !== "boolean") {
    throw new HeadlessInputError("includeBodies must be a boolean.");
  }
  if (raw.servoPower !== undefined && typeof raw.servoPower !== "boolean") {
    throw new HeadlessInputError("servoPower must be a boolean.");
  }

  const initialTargets = parseTargets(raw.initialTargets, "initialTargets");
  const initialEnabled = parseEnabled(raw.initialEnabled, "initialEnabled");
  let segments: HeadlessSegment[];
  if (raw.segments !== undefined) {
    if (raw.steps !== undefined || raw.targets !== undefined || raw.enabled !== undefined) {
      throw new HeadlessInputError('Target sequence cannot combine "segments" with top-level "steps", "targets", or "enabled".');
    }
    if (!Array.isArray(raw.segments) || raw.segments.length === 0) {
      throw new HeadlessInputError("segments must be a non-empty array.");
    }
    segments = raw.segments.map((segment, index) => parseSegment(segment, index));
  } else {
    const steps = raw.steps === undefined ? HEADLESS_DEFAULT_STEPS : parseSteps(raw.steps, "steps", true);
    segments = [{
      steps,
      ...(raw.targets !== undefined ? { targets: parseTargets(raw.targets, "targets") } : {}),
      ...(raw.enabled !== undefined ? { enabled: parseEnabled(raw.enabled, "enabled") } : {}),
      ...(raw.servoPower !== undefined ? { servoPower: raw.servoPower as boolean } : {}),
    }];
  }

  const totalSteps = segments.reduce((sum, segment) => sum + segment.steps, 0);
  if (totalSteps > HEADLESS_MAX_TOTAL_STEPS) {
    throw new HeadlessInputError(`Target sequence totals ${totalSteps} steps; the limit is ${HEADLESS_MAX_TOTAL_STEPS}.`);
  }

  validateJointKeys(robot, initialTargets, "initialTargets");
  validateJointKeys(robot, initialEnabled, "initialEnabled");
  for (const [index, segment] of segments.entries()) {
    validateJointKeys(robot, segment.targets, `segments[${index}].targets`);
    validateJointKeys(robot, segment.enabled, `segments[${index}].enabled`);
  }

  let sampleSteps: number[];
  if (raw.sampleSteps !== undefined) {
    sampleSteps = raw.sampleSteps as number[];
    if (sampleSteps.some((step) => step < 0 || step > totalSteps)) {
      throw new HeadlessInputError(`sampleSteps values must lie between 0 and ${totalSteps}.`);
    }
  } else {
    sampleSteps = [0];
    let cursor = 0;
    for (const segment of segments) {
      cursor += segment.steps;
      sampleSteps.push(cursor);
    }
  }
  sampleSteps = [...new Set(sampleSteps)].sort((a, b) => a - b);

  return {
    ...(initialTargets ? { initialTargets } : {}),
    ...(initialEnabled ? { initialEnabled } : {}),
    servoPower: raw.servoPower ?? true,
    segments,
    sampleSteps,
    includeBodies: raw.includeBodies === true,
  };
}

function drivesFor(targets?: Record<string, number>, enabled?: Record<string, boolean>): Record<string, { targetDeg?: number; enabled?: boolean }> {
  const result: Record<string, { targetDeg?: number; enabled?: boolean }> = {};
  for (const jointId of Object.keys(targets ?? {})) {
    result[jointId] = {
      targetDeg: targets![jointId]!,
      enabled: enabled?.[jointId] ?? true,
    };
  }
  for (const jointId of Object.keys(enabled ?? {})) {
    if (!result[jointId]) result[jointId] = { enabled: enabled![jointId]! };
  }
  return result;
}

function captureSample(
  robot: RoboticsProject,
  snapshot: RobotPhysicsSnapshot,
  step: number,
  includeBodies: boolean,
): HeadlessSample {
  const joints: HeadlessSample["joints"] = {};
  for (const joint of robot.joints) {
    const state = snapshot.joints[joint.id];
    if (!state) continue;
    joints[joint.id] = {
      angleDeg: round(state.angleDeg),
      targetDeg: round(state.targetDeg),
      torqueNm: round(state.torqueNm),
      enabled: state.enabled,
    };
  }
  const sample: HeadlessSample = {
    step,
    timeSec: round(snapshot.simTimeSec),
    contacts: snapshot.contacts,
    servoPower: snapshot.servoPower,
    joints,
  };
  if (includeBodies) {
    const bodies: NonNullable<HeadlessSample["bodies"]> = {};
    for (const link of robot.links) {
      const body = snapshot.bodies[link.id];
      if (!body) continue;
      bodies[link.id] = {
        position: [round(body.position[0]), round(body.position[1]), round(body.position[2])],
        quaternion: [
          round(body.quaternion[0]),
          round(body.quaternion[1]),
          round(body.quaternion[2]),
          round(body.quaternion[3]),
        ],
      };
    }
    sample.bodies = bodies;
  }
  return sample;
}

async function loadRuntime(): Promise<MujocoRuntime> {
  const mujocoModule = await import("@mujoco/mujoco");
  const load = (mujocoModule as unknown as { default?: () => Promise<unknown> }).default ?? (mujocoModule as unknown as () => Promise<unknown>);
  return await load() as MujocoRuntime;
}

/** Deterministically simulate a robot headlessly with a target/enable sequence. */
export async function runHeadlessSimulation(options: {
  robot: RoboticsProject;
  sequence?: unknown;
  runtime?: MujocoRuntime;
}): Promise<HeadlessSimulationResult> {
  const parsedRobot = safeParseRoboticsProject(options.robot);
  if (!parsedRobot.success) {
    const details = parsedRobot.issues.slice(0, 5).map((issue) => `${issue.path}: ${issue.message}`).join("; ");
    throw new HeadlessInputError(`Invalid robotics project: ${details}`);
  }
  const robot = parsedRobot.data;
  const sequence = normalizeHeadlessSequence(robot, options.sequence);
  const runtime = options.runtime ?? await loadRuntime();
  const session = new RobotPhysicsSession(runtime, robot, { servoPower: sequence.servoPower });
  try {
    const initialDrives = drivesFor(sequence.initialTargets, sequence.initialEnabled);
    if (Object.keys(initialDrives).length) session.setJointDrives(initialDrives);
    const sampleSet = new Set(sequence.sampleSteps);
    const samples: HeadlessSample[] = [];
    let currentStep = 0;
    if (sampleSet.has(0)) samples.push(captureSample(robot, session.getSnapshot(), 0, sequence.includeBodies));
    for (const segment of sequence.segments) {
      if (segment.servoPower !== undefined) session.setServoPower(segment.servoPower);
      const drives = drivesFor(segment.targets, segment.enabled);
      if (Object.keys(drives).length) session.setJointDrives(drives);
      for (let step = 0; step < segment.steps; step += 1) {
        session.step();
        currentStep += 1;
        if (sampleSet.has(currentStep)) {
          samples.push(captureSample(robot, session.getSnapshot(), currentStep, sequence.includeBodies));
        }
      }
    }
    const final = captureSample(robot, session.getSnapshot(), currentStep, sequence.includeBodies);
    const finite = [...Object.values(final.joints)].every((joint) =>
      Number.isFinite(joint.angleDeg) && Number.isFinite(joint.targetDeg) && Number.isFinite(joint.torqueNm))
      && (final.bodies === undefined || Object.values(final.bodies).every((body) =>
        body.position.every(Number.isFinite) && body.quaternion.every(Number.isFinite)));
    return {
      schemaVersion: HEADLESS_OUTPUT_SCHEMA_VERSION,
      robot: {
        name: robot.name,
        linkCount: robot.links.length,
        jointCount: robot.joints.length,
        totalMassKg: round(session.metadata.totalMassKg),
      },
      timestepSeconds: session.metadata.timeStepSeconds,
      totalSteps: currentStep,
      sampleSteps: sequence.sampleSteps,
      samples,
      final,
      summary: { finite, contacts: final.contacts },
    };
  } finally {
    session.dispose();
  }
}

export function clampHeadlessTarget(robot: RoboticsProject, jointId: string, value: number): number {
  const joint = robot.joints.find((candidate) => candidate.id === jointId);
  if (!joint) throw new HeadlessInputError(`Unknown joint "${jointId}".`);
  const limits = jointLimits(joint);
  return limits ? clampNumber(value, limits.min, limits.max) : value;
}
