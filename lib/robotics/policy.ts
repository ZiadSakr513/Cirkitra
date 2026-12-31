import { jointLimits, safeParseRoboticsProject, type RoboticsProject, type RobotJoint } from "./schema.ts";
import { RobotPhysicsSession, type MujocoRuntime } from "./simulation.ts";

export const POLICY_FORMAT = "cirkitra-policy-v1" as const;
export const POLICY_LIMITS = {
  maxFileBytes: 256 * 1024,
  maxLayers: 6,
  maxWidth: 64,
  maxInputs: 64,
  maxOutputs: 16,
  maxParams: 5000,
  maxStepsPerRollout: 20000,
} as const;

export type PolicyActivation = "linear" | "relu" | "tanh";

export interface PolicyLayer {
  /** Row-major weights: weights[out][in]. */
  weights: number[][];
  bias: number[];
  activation: PolicyActivation;
}

export interface RobotPolicy {
  format: typeof POLICY_FORMAT;
  name: string;
  observation: {
    joints: string[];
    /** Optional second block: joint velocities in the same order. */
    includeVelocity?: boolean;
  };
  layers: PolicyLayer[];
  output: {
    joints: string[];
    /** Per-output native-unit scale applied to the clamped network output (degrees for angular joints, meters for prismatic). */
    scale: number[];
    /** Optional native-unit offset added after scaling (default 0). */
    offset?: number[];
    /** Network output clamp before scaling (default [-1, 1]). */
    clamp?: [number, number];
  };
}

export interface PolicyValidationIssue { path: string; message: string }

const isRec = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const finiteNumbers = (value: unknown): value is number[] => Array.isArray(value) && value.every((item) => typeof item === "number" && Number.isFinite(item));

export function validatePolicy(value: unknown): PolicyValidationIssue[] {
  const issues: PolicyValidationIssue[] = [];
  if (!isRec(value)) return [{ path: "$", message: "Expected a policy JSON object." }];
  if (value.format !== POLICY_FORMAT) issues.push({ path: "$.format", message: `format must be "${POLICY_FORMAT}".` });
  if (typeof value.name !== "string" || !value.name.trim()) issues.push({ path: "$.name", message: "Policy name is required." });
  const observation = value.observation;
  if (!isRec(observation) || !Array.isArray(observation.joints) || observation.joints.length === 0 || observation.joints.some((id) => typeof id !== "string")) {
    issues.push({ path: "$.observation.joints", message: "observation.joints must be a non-empty array of joint ids." });
  } else if (observation.joints.length * (observation.includeVelocity === true ? 2 : 1) > POLICY_LIMITS.maxInputs) {
    issues.push({ path: "$.observation.joints", message: `Observation exceeds ${POLICY_LIMITS.maxInputs} inputs.` });
  } else if (observation.includeVelocity !== undefined && typeof observation.includeVelocity !== "boolean") {
    issues.push({ path: "$.observation.includeVelocity", message: "includeVelocity must be boolean." });
  }
  let totalParams = 0;
  let expectedInputs = 0;
  if (isRec(observation) && Array.isArray(observation.joints)) expectedInputs = observation.joints.length * (observation.includeVelocity === true ? 2 : 1);
  if (!Array.isArray(value.layers) || value.layers.length < 1 || value.layers.length > POLICY_LIMITS.maxLayers) {
    issues.push({ path: "$.layers", message: `layers must contain 1..${POLICY_LIMITS.maxLayers} layers.` });
  } else {
    value.layers.forEach((rawLayer, layerIndex) => {
      const path = `$.layers[${layerIndex}]`;
      if (!isRec(rawLayer)) { issues.push({ path, message: "Expected a layer object." }); return; }
      if (!["linear", "relu", "tanh"].includes(String(rawLayer.activation))) issues.push({ path: `${path}.activation`, message: "activation must be linear, relu, or tanh." });
      if (!Array.isArray(rawLayer.weights) || rawLayer.weights.length === 0 || rawLayer.weights.length > POLICY_LIMITS.maxWidth) {
        issues.push({ path: `${path}.weights`, message: `weights must have 1..${POLICY_LIMITS.maxWidth} output rows.` });
        return;
      }
      if (!finiteNumbers(rawLayer.bias) || rawLayer.bias.length !== rawLayer.weights.length) {
        issues.push({ path: `${path}.bias`, message: "bias must be a finite number array matching weights rows." });
      }
      let inputWidth = -1;
      rawLayer.weights.forEach((row, rowIndex) => {
        if (!finiteNumbers(row) || row.length === 0 || row.length > POLICY_LIMITS.maxWidth) {
          issues.push({ path: `${path}.weights[${rowIndex}]`, message: `Row must be 1..${POLICY_LIMITS.maxWidth} finite numbers.` });
          return;
        }
        if (inputWidth < 0) inputWidth = row.length;
        else if (row.length !== inputWidth) issues.push({ path: `${path}.weights[${rowIndex}]`, message: "All weight rows in a layer must have the same length." });
        if (layerIndex === 0 && expectedInputs > 0 && row.length !== expectedInputs) {
          issues.push({ path: `${path}.weights[${rowIndex}]`, message: `First layer input width must be ${expectedInputs} to match the observation.` });
        }
        totalParams += row.length + 1;
      });
    });
  }
  if (totalParams > POLICY_LIMITS.maxParams) issues.push({ path: "$.layers", message: `Policy has ${totalParams} parameters; the limit is ${POLICY_LIMITS.maxParams}.` });
  const output = value.output;
  if (!isRec(output)) {
    issues.push({ path: "$.output", message: "output is required." });
  } else {
    if (!Array.isArray(output.joints) || output.joints.length === 0 || output.joints.some((id) => typeof id !== "string") || output.joints.length > POLICY_LIMITS.maxOutputs) {
      issues.push({ path: "$.output.joints", message: `output.joints must contain 1..${POLICY_LIMITS.maxOutputs} joint ids.` });
    }
    if (!finiteNumbers(output.scale) || (Array.isArray(output.joints) && output.scale.length !== output.joints.length)) {
      issues.push({ path: "$.output.scale", message: "output.scale must be a finite number array matching output.joints." });
    }
    if (output.offset !== undefined && (!finiteNumbers(output.offset) || (Array.isArray(output.joints) && output.offset.length !== output.joints.length))) {
      issues.push({ path: "$.output.offset", message: "output.offset must be a finite number array matching output.joints." });
    }
    if (output.clamp !== undefined && (!finiteNumbers(output.clamp) || output.clamp.length !== 2 || output.clamp[0]! > output.clamp[1]!)) {
      issues.push({ path: "$.output.clamp", message: "output.clamp must be [min, max] with min <= max." });
    }
  }
  return issues;
}

export function safeParsePolicy(value: unknown): { success: true; data: RobotPolicy } | { success: false; issues: PolicyValidationIssue[] } {
  const issues = validatePolicy(value);
  return issues.length === 0 ? { success: true, data: value as RobotPolicy } : { success: false, issues };
}

/** Evaluate the declarative MLP on one observation vector. Pure, bounded by POLICY_LIMITS. */
export function evaluatePolicyNetwork(policy: RobotPolicy, input: readonly number[]): number[] {
  let values = [...input];
  for (const layer of policy.layers) {
    const next: number[] = [];
    for (let row = 0; row < layer.weights.length; row += 1) {
      let sum = layer.bias[row] ?? 0;
      const weights = layer.weights[row]!;
      for (let col = 0; col < weights.length; col += 1) sum += weights[col]! * (values[col] ?? 0);
      next.push(layer.activation === "relu" ? Math.max(0, sum) : layer.activation === "tanh" ? Math.tanh(sum) : sum);
    }
    values = next;
  }
  return values;
}

function jointScaleForObservation(joint: RobotJoint): number {
  return joint.type === "prismatic" ? 0.05 : 90;
}

function jointScaleForVelocity(joint: RobotJoint): number {
  return joint.type === "prismatic" ? 0.5 : 5;
}

function nativeJointPosition(robot: RoboticsProject, snapshot: RobotPhysicsSnapshotLike, joint: RobotJoint): number {
  const sample = snapshot.joints[joint.id];
  if (!sample) return joint.type === "prismatic" ? joint.homeMeters : joint.homeDeg;
  if (joint.type === "prismatic") return sample.positionMeters ?? sample.angleDeg;
  return sample.angleDeg;
}

function nativeJointVelocity(robot: RoboticsProject, snapshot: RobotPhysicsSnapshotLike, joint: RobotJoint): number {
  const sample = snapshot.joints[joint.id];
  if (!sample) return 0;
  return joint.type === "prismatic" ? sample.linearVelocityMPerSec ?? 0 : sample.angularVelocityRadPerSec ?? 0;
}

interface RobotPhysicsSnapshotLike {
  joints: Record<string, {
    angleDeg: number;
    angularVelocityRadPerSec: number;
    positionMeters?: number;
    linearVelocityMPerSec?: number;
  }>;
}

/** Build the normalized observation vector expected by the policy. */
export function buildPolicyObservation(robot: RoboticsProject, snapshot: RobotPhysicsSnapshotLike, policy: RobotPolicy): number[] {
  const jointById = new Map(robot.joints.map((joint) => [joint.id, joint]));
  const positions: number[] = [];
  const velocities: number[] = [];
  for (const jointId of policy.observation.joints) {
    const joint = jointById.get(jointId);
    if (!joint) throw new Error(`Policy observation joint "${jointId}" does not exist on robot "${robot.name}".`);
    positions.push(nativeJointPosition(robot, snapshot, joint) / jointScaleForObservation(joint));
    if (policy.observation.includeVelocity) velocities.push(nativeJointVelocity(robot, snapshot, joint) / jointScaleForVelocity(joint));
  }
  return [...positions, ...velocities];
}

/** Resolve normalized policy outputs to clamped native joint targets (degrees or meters). */
export function resolvePolicyTargets(robot: RoboticsProject, policy: RobotPolicy, networkOutput: readonly number[]): Record<string, number> {
  const jointById = new Map(robot.joints.map((joint) => [joint.id, joint]));
  const clamp = policy.output.clamp ?? [-1, 1];
  const targets: Record<string, number> = {};
  policy.output.joints.forEach((jointId, index) => {
    const joint = jointById.get(jointId);
    if (!joint) throw new Error(`Policy output joint "${jointId}" does not exist on robot "${robot.name}".`);
    const raw = Number.isFinite(networkOutput[index]) ? networkOutput[index]! : 0;
    const clamped = Math.min(clamp[1], Math.max(clamp[0], raw));
    const offset = policy.output.offset?.[index] ?? 0;
    const delta = clamped * (policy.output.scale[index] ?? 0) + offset;
    if (joint.type === "prismatic") {
      targets[jointId] = Math.min(joint.limits.maxMeters, Math.max(joint.limits.minMeters, joint.homeMeters + delta));
    } else {
      const limits = jointLimits(joint);
      const value = joint.homeDeg + delta;
      targets[jointId] = limits ? Math.min(limits.max, Math.max(limits.min, value)) : value;
    }
  });
  return targets;
}

export interface PolicyTrajectorySample {
  step: number;
  timeSec: number;
  contacts: number;
  joints: Record<string, number>;
  targets: Record<string, number>;
}

export interface PolicyRolloutResult {
  policyName: string;
  robotName: string;
  steps: number;
  simTimeSec: number;
  stable: boolean;
  issues: string[];
  digest: string;
  final: { bodies: Record<string, { position: number[]; quaternion: number[] }>; joints: Record<string, { position: number; target: number }> };
  trajectory: PolicyTrajectorySample[];
}

function roundTrajectoryNumber(value: number, digits = 5): number {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : 0;
}

/** Deterministic FNV-1a-style digest over the rounded trajectory (for reproducible batch/policy comparisons). */
export function digestTrajectory(trajectory: readonly PolicyTrajectorySample[], final?: { contacts?: number }): string {
  const text = JSON.stringify({
    samples: trajectory.map((sample) => ({
      step: sample.step,
      contacts: sample.contacts,
      joints: Object.fromEntries(Object.entries(sample.joints).map(([key, value]) => [key, roundTrajectoryNumber(value)])),
      targets: Object.fromEntries(Object.entries(sample.targets).map(([key, value]) => [key, roundTrajectoryNumber(value)])),
    })),
    contacts: final?.contacts ?? null,
  });
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export interface PolicyRolloutOptions {
  steps?: number;
  /** Re-evaluate the policy every N simulation steps (default 20). */
  controlEverySteps?: number;
  /** Record a trajectory sample every N simulation steps (default 20). */
  recordEverySteps?: number;
  onSample?: (sample: PolicyTrajectorySample) => void;
}

/**
 * Headless policy playback: evaluates the declarative MLP every N steps from
 * physics observations and applies bounded native joint targets. Deterministic
 * and resource-safe (simulation session is always disposed).
 */
export function runPolicyRollout(
  runtime: MujocoRuntime,
  robot: RoboticsProject,
  policy: RobotPolicy,
  options: PolicyRolloutOptions = {},
): PolicyRolloutResult {
  const parsedRobot = safeParseRoboticsProject(robot);
  if (!parsedRobot.success) throw new Error(`Invalid robot for policy rollout: ${parsedRobot.issues.map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
  const parsedPolicy = safeParsePolicy(policy);
  if (!parsedPolicy.success) throw new Error(`Invalid policy: ${parsedPolicy.issues.map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
  const model = parsedRobot.data;
  const policyData = parsedPolicy.data;
  const jointIds = new Set(model.joints.map((joint) => joint.id));
  const issues: string[] = [];
  for (const jointId of [...policyData.observation.joints, ...policyData.output.joints]) {
    if (!jointIds.has(jointId)) issues.push(`Policy references unknown joint "${jointId}" on robot "${model.name}".`);
  }
  if (issues.length > 0) throw new Error(issues.join(" "));
  const steps = Math.max(1, Math.min(POLICY_LIMITS.maxStepsPerRollout, Math.floor(options.steps ?? 2000)));
  const controlEvery = Math.max(1, Math.floor(options.controlEverySteps ?? 20));
  const recordEvery = Math.max(1, Math.floor(options.recordEverySteps ?? 20));
  const trajectory: PolicyTrajectorySample[] = [];
  const session = new RobotPhysicsSession(runtime, model);
  let stable = true;
  try {
    let targets: Record<string, number> = {};
    for (let step = 0; step < steps; step += 1) {
      const snapshot = session.getSnapshot();
      if (step % controlEvery === 0) {
        const observation = buildPolicyObservation(model, snapshot, policyData);
        const output = evaluatePolicyNetwork(policyData, observation);
        targets = resolvePolicyTargets(model, policyData, output);
        const drives = Object.fromEntries(Object.entries(targets).map(([jointId, targetDeg]) => [jointId, { targetDeg, enabled: true }]));
        session.setJointDrives(drives);
      }
      session.step();
      if (step % recordEvery === 0) {
        const current = session.getSnapshot();
        const sample: PolicyTrajectorySample = {
          step,
          timeSec: current.simTimeSec,
          contacts: current.contacts,
          joints: Object.fromEntries(Object.entries(current.joints).map(([key, value]) => [key, value.jointType === "prismatic" ? value.positionMeters ?? 0 : value.angleDeg])),
          targets: { ...targets },
        };
        trajectory.push(sample);
        options.onSample?.(sample);
        const allFinite = Object.values(sample.joints).every((value) => Number.isFinite(value));
        if (!allFinite) {
          stable = false;
          issues.push(`Non-finite joint state at step ${step}.`);
          break;
        }
      }
    }
    const finalSnapshot = session.getSnapshot();
    const digest = digestTrajectory(trajectory, { contacts: finalSnapshot.contacts });
    return {
      policyName: policyData.name,
      robotName: model.name,
      steps,
      simTimeSec: finalSnapshot.simTimeSec,
      stable,
      issues,
      digest,
      final: {
        bodies: Object.fromEntries(Object.entries(finalSnapshot.bodies).map(([key, pose]) => [key, { position: [...pose.position], quaternion: [...pose.quaternion] }])),
        joints: Object.fromEntries(Object.entries(finalSnapshot.joints).map(([key, value]) => [key, { position: value.jointType === "prismatic" ? value.positionMeters ?? 0 : value.angleDeg, target: value.targetDeg }])),
      },
      trajectory,
    };
  } finally {
    session.dispose();
  }
}
