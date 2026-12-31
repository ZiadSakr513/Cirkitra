import { ARM_3DOF, CARTESIAN_3DOF, GRIPPER_GRASP_TEST, QUADRUPED_8DOF, TWO_ARM_WORKCELL_SCENE } from "./fixtures.ts";
import { safeParsePolicy, runPolicyRollout, type RobotPolicy, type PolicyTrajectorySample } from "./policy.ts";
import { safeParseRoboticsScene, type RoboticsScene } from "./scene.ts";
import { RobotScenePhysicsSession, type SceneGripperDriveInput, type SceneJointDriveInput } from "./scene-simulation.ts";
import { safeParseRoboticsProject, type RoboticsProject } from "./schema.ts";
import { RobotPhysicsSession, type MujocoRuntime, type RobotJointDriveInput } from "./simulation.ts";

export const BATCH_SCHEMA_VERSION = 1 as const;
export const BATCH_LIMITS = {
  maxSpecBytes: 512 * 1024,
  maxJobs: 16,
  minSteps: 1,
  maxSteps: 20_000,
} as const;

export interface RobotBatchJob {
  id: string;
  fixture?: string;
  robot?: RoboticsProject;
  scene?: RoboticsScene;
  /** Simulation steps for simulate mode (1..20000). */
  steps: number;
  /** Joint drives keyed jointId (robot) or robotId:jointId (scene). */
  drives?: Record<string, SceneJointDriveInput>;
  gripperDrives?: Record<string, SceneGripperDriveInput>;
  /** Optional declarative MLP policy (robot jobs only); replaces drives with policy targets. */
  policy?: RobotPolicy;
  policyRollout?: { controlEverySteps?: number; recordEverySteps?: number };
}

export interface RobotBatchSpec {
  schemaVersion: typeof BATCH_SCHEMA_VERSION;
  name?: string;
  jobs: RobotBatchJob[];
}

export interface BatchValidationIssue { path: string; message: string }

export interface RobotBatchJobResult {
  id: string;
  ok: boolean;
  mode: "simulate" | "policy";
  steps: number;
  simTimeSec?: number;
  contacts?: number;
  stable?: boolean;
  digest?: string;
  final?: Record<string, unknown>;
  trajectory?: PolicyTrajectorySample[];
  error?: string;
}

export interface RobotBatchResult {
  schemaVersion: 1;
  name: string;
  deterministic: true;
  jobs: number;
  passed: number;
  failed: number;
  results: RobotBatchJobResult[];
}

const SLUG = /^[a-z][a-z0-9_]*$/;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const BATCH_FIXTURES: Readonly<Record<string, RoboticsProject | RoboticsScene>> = {
  ARM_3DOF,
  CARTESIAN_3DOF,
  GRIPPER_GRASP_TEST,
  QUADRUPED_8DOF,
  TWO_ARM_WORKCELL_SCENE,
};

function isScene(value: unknown): value is RoboticsScene {
  return isRec(value) && Array.isArray(value.robots);
}

export function validateBatchSpec(value: unknown): BatchValidationIssue[] {
  const issues: BatchValidationIssue[] = [];
  if (!isRec(value)) return [{ path: "$", message: "Expected a batch spec object." }];
  if (value.schemaVersion !== BATCH_SCHEMA_VERSION) issues.push({ path: "$.schemaVersion", message: "Expected batch schemaVersion 1." });
  if (value.name !== undefined && typeof value.name !== "string") issues.push({ path: "$.name", message: "name must be a string." });
  if (!Array.isArray(value.jobs) || value.jobs.length < 1 || value.jobs.length > BATCH_LIMITS.maxJobs) {
    issues.push({ path: "$.jobs", message: `jobs must contain 1..${BATCH_LIMITS.maxJobs} entries.` });
    return issues;
  }
  const ids = new Set<string>();
  value.jobs.forEach((raw, index) => {
    const path = `$.jobs[${index}]`;
    if (!isRec(raw)) { issues.push({ path, message: "Expected a job object." }); return; }
    if (typeof raw.id !== "string" || !SLUG.test(raw.id)) issues.push({ path: `${path}.id`, message: "Job id must be a lowercase slug." });
    else if (ids.has(raw.id)) issues.push({ path: `${path}.id`, message: `Duplicate job id "${raw.id}".` });
    else ids.add(raw.id);
    const sources = [raw.fixture, raw.robot, raw.scene].filter((item) => item !== undefined).length;
    if (sources !== 1) issues.push({ path: `${path}`, message: "Provide exactly one of fixture, robot, or scene." });
    if (raw.fixture !== undefined && (typeof raw.fixture !== "string" || !(raw.fixture in BATCH_FIXTURES))) {
      issues.push({ path: `${path}.fixture`, message: `Unknown batch fixture "${String(raw.fixture)}". Use one of: ${Object.keys(BATCH_FIXTURES).join(", ")}.` });
    }
    if (typeof raw.steps !== "number" || !Number.isInteger(raw.steps) || raw.steps < BATCH_LIMITS.minSteps || raw.steps > BATCH_LIMITS.maxSteps) {
      issues.push({ path: `${path}.steps`, message: `steps must be an integer between ${BATCH_LIMITS.minSteps} and ${BATCH_LIMITS.maxSteps}.` });
    }
    if (raw.policy !== undefined) {
      const fixtureSource = typeof raw.fixture === "string" ? BATCH_FIXTURES[raw.fixture] : undefined;
      const policyOnScene = raw.scene !== undefined
        || (fixtureSource !== undefined && isScene(fixtureSource))
        || (raw.robot === undefined && raw.fixture === undefined);
      if (policyOnScene) issues.push({ path: `${path}.policy`, message: "Policy jobs require a robot or robot fixture (scenes are not supported for policy playback yet)." });
      for (const issue of safeParsePolicy(raw.policy).success ? [] : (safeParsePolicy(raw.policy) as { issues: { path: string; message: string }[] }).issues) {
        issues.push({ path: `${path}.policy${issue.path.slice(1)}`, message: issue.message });
      }
    }
  });
  return issues;
}

function canonicalRound(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) ? Number(value.toFixed(5)) : 0;
  if (Array.isArray(value)) return value.map(canonicalRound);
  if (isRec(value)) return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonicalRound(item)]));
  return value;
}

export function stableDigest(value: unknown): string {
  const text = JSON.stringify(canonicalRound(value));
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function resolveJobSource(job: RobotBatchJob): RoboticsProject | RoboticsScene {
  if (job.fixture) {
    const fixture = BATCH_FIXTURES[job.fixture];
    if (!fixture) throw new Error(`Unknown fixture "${job.fixture}".`);
    return structuredClone(fixture);
  }
  if (job.robot) {
    const parsed = safeParseRoboticsProject(job.robot);
    if (!parsed.success) throw new Error(`Invalid robot: ${parsed.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
    return structuredClone(parsed.data);
  }
  if (job.scene) {
    const parsed = safeParseRoboticsScene(job.scene);
    if (!parsed.success) throw new Error(`Invalid scene: ${parsed.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
    return structuredClone(parsed.data);
  }
  throw new Error("Job has no fixture, robot, or scene.");
}

/** Execute a validated batch spec deterministically. Per-job errors are isolated and reported in results. */
export function runRobotBatch(runtime: MujocoRuntime, spec: RobotBatchSpec): RobotBatchResult {
  const issues = validateBatchSpec(spec);
  if (issues.length > 0) throw new Error(`Invalid batch spec: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  const results: RobotBatchJobResult[] = [];
  for (const job of spec.jobs) {
    try {
      const source = resolveJobSource(job);
      if (job.policy) {
        if (isScene(source)) throw new Error("Policy playback for scenes is not supported yet.");
        const rollout = runPolicyRollout(runtime, source, job.policy, {
          steps: job.steps,
          controlEverySteps: job.policyRollout?.controlEverySteps,
          recordEverySteps: job.policyRollout?.recordEverySteps,
        });
        results.push({
          id: job.id,
          ok: rollout.stable,
          mode: "policy",
          steps: rollout.steps,
          simTimeSec: rollout.simTimeSec,
          stable: rollout.stable,
          digest: rollout.digest,
          final: rollout.final as unknown as Record<string, unknown>,
          trajectory: rollout.trajectory,
          ...(rollout.stable ? {} : { error: rollout.issues.join(" ") || "Policy rollout became unstable." }),
        });
        continue;
      }
      if (isScene(source)) {
        const session = new RobotScenePhysicsSession(runtime, source);
        try {
          if (job.drives) session.setJointDrives(job.drives);
          if (job.gripperDrives) session.setGripperDrives(job.gripperDrives);
          for (let step = 0; step < job.steps; step += 1) session.step();
          const snapshot = session.getSnapshot();
          const finite = Object.values(snapshot.bodies).every((pose) => pose.position.every(Number.isFinite));
          const final = { contacts: snapshot.contacts, bodies: snapshot.bodies, joints: snapshot.joints, props: snapshot.props };
          results.push({
            id: job.id, ok: finite, mode: "simulate", steps: job.steps, simTimeSec: snapshot.simTimeSec, contacts: snapshot.contacts, stable: finite,
            digest: stableDigest(final), final: final as unknown as Record<string, unknown>,
            ...(finite ? {} : { error: "Non-finite scene state after simulation." }),
          });
        } finally {
          session.dispose();
        }
        continue;
      }
      const session = new RobotPhysicsSession(runtime, source);
      try {
        if (job.drives) session.setJointDrives(job.drives as Record<string, RobotJointDriveInput>);
        const gripperDrives = job.gripperDrives
          ? Object.fromEntries(Object.entries(job.gripperDrives).map(([key, drive]) => [key, { openFraction: drive.openFraction ?? 1, enabled: drive.enabled ?? true }]))
          : undefined;
        if (gripperDrives) session.setGripperDrives(gripperDrives);
        for (let step = 0; step < job.steps; step += 1) session.step();
        const snapshot = session.getSnapshot();
        const finite = Object.values(snapshot.bodies).every((pose) => pose.position.every(Number.isFinite)) && Object.values(snapshot.joints).every((joint) => Number.isFinite(joint.angleDeg));
        const final = { contacts: snapshot.contacts, bodies: snapshot.bodies, joints: snapshot.joints, props: snapshot.props, grippers: snapshot.grippers };
        results.push({
          id: job.id, ok: finite, mode: "simulate", steps: job.steps, simTimeSec: snapshot.simTimeSec, contacts: snapshot.contacts, stable: finite,
          digest: stableDigest(final), final: final as unknown as Record<string, unknown>,
          ...(finite ? {} : { error: "Non-finite robot state after simulation." }),
        });
      } finally {
        session.dispose();
      }
    } catch (error) {
      results.push({ id: job.id, ok: false, mode: job.policy ? "policy" : "simulate", steps: job.steps, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const passed = results.filter((result) => result.ok).length;
  return { schemaVersion: 1, name: spec.name ?? "robot-batch", deterministic: true, jobs: results.length, passed, failed: results.length - passed, results };
}
