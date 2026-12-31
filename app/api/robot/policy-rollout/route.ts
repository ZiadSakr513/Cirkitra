import loadMujoco from "@mujoco/mujoco";

import { ARM_3DOF, CARTESIAN_3DOF, GRIPPER_GRASP_TEST } from "../../../../lib/robotics/fixtures.ts";
import { POLICY_LIMITS, runPolicyRollout, safeParsePolicy } from "../../../../lib/robotics/policy.ts";
import type { MujocoRuntime } from "../../../../lib/robotics/simulation.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 300 * 1024;
const ROBOTS = {
  "arm-3dof": ARM_3DOF,
  "cartesian-3dof": CARTESIAN_3DOF,
  "gripper-grasp-test": GRIPPER_GRASP_TEST,
} as const;

function jsonError(status: number, message: string) {
  return Response.json({ error: message }, { status });
}

export async function POST(request: Request) {
  let text: string;
  try {
    text = await request.text();
  } catch {
    return jsonError(400, "Could not read request body.");
  }
  if (text.length > MAX_BODY_BYTES) return jsonError(413, `Request body exceeds ${MAX_BODY_BYTES} bytes.`);
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    return jsonError(400, "Request body must be JSON.");
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return jsonError(400, "Expected a JSON object.");
  const record = payload as Record<string, unknown>;
  const robotId = typeof record.robotId === "string" ? record.robotId : "arm-3dof";
  if (!(robotId in ROBOTS)) return jsonError(400, `Unknown robotId "${robotId}". Use one of: ${Object.keys(ROBOTS).join(", ")}.`);
  const parsedPolicy = safeParsePolicy(record.policy);
  if (!parsedPolicy.success) return jsonError(400, `Invalid policy: ${parsedPolicy.issues.map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
  const steps = typeof record.steps === "number" && Number.isFinite(record.steps) ? Math.floor(record.steps) : 1200;
  if (steps < 1 || steps > POLICY_LIMITS.maxStepsPerRollout) return jsonError(400, `steps must be 1..${POLICY_LIMITS.maxStepsPerRollout}.`);
  const controlEverySteps = typeof record.controlEverySteps === "number" ? record.controlEverySteps : 20;
  const recordEverySteps = typeof record.recordEverySteps === "number" ? record.recordEverySteps : 20;
  try {
    const mujoco = await loadMujoco();
    const result = runPolicyRollout(mujoco as unknown as MujocoRuntime, ROBOTS[robotId as keyof typeof ROBOTS], parsedPolicy.data, {
      steps,
      controlEverySteps,
      recordEverySteps,
    });
    return Response.json(result);
  } catch (error) {
    return jsonError(500, error instanceof Error ? error.message : "Policy rollout failed.");
  }
}
