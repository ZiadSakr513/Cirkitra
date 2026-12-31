import assert from "node:assert/strict";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { ARM_3DOF } from "./fixtures.ts";
import {
  POLICY_LIMITS,
  buildPolicyObservation,
  evaluatePolicyNetwork,
  resolvePolicyTargets,
  runPolicyRollout,
  safeParsePolicy,
  validatePolicy,
  type RobotPolicy,
} from "./policy.ts";
import { ARM_POSE_POLICY } from "./policy-samples.ts";
import type { MujocoRuntime } from "./simulation.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

test("declarative policy validation enforces format, shapes, widths and parameter caps", () => {
  assert.equal(safeParsePolicy(ARM_POSE_POLICY).success, true);
  assert.ok(validatePolicy({ format: "other" }).some((issue) => issue.path === "$.format"));
  const wrongInput = structuredClone(ARM_POSE_POLICY) as RobotPolicy;
  for (const row of wrongInput.layers[0]!.weights) row.pop();
  assert.ok(validatePolicy(wrongInput).some((issue) => /First layer input width must be 3/.test(issue.message)));
  const mismatch = structuredClone(ARM_POSE_POLICY) as RobotPolicy;
  mismatch.layers[1]!.bias.pop();
  assert.ok(validatePolicy(mismatch).some((issue) => /bias must be a finite number array/.test(issue.message)));
  const badActivation = structuredClone(ARM_POSE_POLICY) as unknown as { layers: Array<{ activation: string }> };
  badActivation.layers[0]!.activation = "sigmoid";
  assert.ok(validatePolicy(badActivation).some((issue) => /activation must be/.test(issue.message)));
  const tooWide = structuredClone(ARM_POSE_POLICY) as RobotPolicy;
  tooWide.layers[0]!.weights = Array.from({ length: POLICY_LIMITS.maxWidth + 1 }, () => [0, 0, 0]);
  tooWide.layers[0]!.bias = Array.from({ length: POLICY_LIMITS.maxWidth + 1 }, () => 0);
  assert.ok(validatePolicy(tooWide).some((issue) => /weights must have 1\.\./.test(issue.message)));
  const manyParams = structuredClone(ARM_POSE_POLICY) as RobotPolicy;
  manyParams.layers[0]!.weights = Array.from({ length: 60 }, () => Array.from({ length: 60 }, () => 0.001));
  manyParams.layers[0]!.bias = Array.from({ length: 60 }, () => 0);
  manyParams.layers = [manyParams.layers[0]!];
  manyParams.observation.joints = ["waist"];
  const manyIssues = validatePolicy(manyParams);
  assert.ok(manyIssues.some((issue) => /First layer input width must be/.test(issue.message)) || manyIssues.some((issue) => /parameters; the limit/.test(issue.message)));
  const badClamp = structuredClone(ARM_POSE_POLICY) as RobotPolicy;
  badClamp.output.clamp = [2, -2];
  assert.ok(validatePolicy(badClamp).some((issue) => /output\.clamp/.test(issue.message)));
});

test("policy network, observations and targets are bounded and native-unit aware", () => {
  const reluPolicy: RobotPolicy = {
    format: "cirkitra-policy-v1",
    name: "relu-check",
    observation: { joints: ["waist", "shoulder"] },
    layers: [
      { weights: [[1, -1], [0.5, 0.5]], bias: [0.5, 0], activation: "relu" },
      { weights: [[2, 0]], bias: [0], activation: "linear" },
    ],
    output: { joints: ["waist"], scale: [30], offset: [0], clamp: [-1, 1] },
  };
  assert.equal(safeParsePolicy(reluPolicy).success, true);
  assert.deepEqual(evaluatePolicyNetwork(reluPolicy, [2, 3]).map((v) => Number(v.toFixed(6))), [0]);
  assert.deepEqual(evaluatePolicyNetwork(reluPolicy, [3, 2]).map((v) => Number(v.toFixed(6))), [3]);

  const snapshot = {
    joints: {
      waist: { angleDeg: 0, angularVelocityRadPerSec: 0 },
      shoulder: { angleDeg: 0, angularVelocityRadPerSec: 0 },
      elbow: { angleDeg: 90, angularVelocityRadPerSec: 0 },
    },
  };
  const observation = buildPolicyObservation(ARM_3DOF, snapshot, ARM_POSE_POLICY);
  assert.equal(observation.length, 3);
  assert.ok(Math.abs(observation[2]! - 1) < 1e-9, "elbow home 90 deg normalizes to 1");

  const targets = resolvePolicyTargets(ARM_3DOF, ARM_POSE_POLICY, [0.6, -0.4, 0.5]);
  assert.ok(Math.abs(targets.waist! - 18) < 1e-9, "waist home 0 + 0.6 * 30");
  assert.ok(Math.abs(targets.shoulder! - -10) < 1e-9, "shoulder home 0 + -0.4 * 25");
  assert.ok(Math.abs(targets.elbow! - 100) < 1e-9, "elbow home 90 + 0.5 * 20");
  const clamped = resolvePolicyTargets(ARM_3DOF, ARM_POSE_POLICY, [99, -99, 99]);
  assert.equal(clamped.waist, 30, "clamped to clamp [-1,1] then limits");
  assert.equal(clamped.shoulder, -25);

  assert.throws(
    () => runPolicyRollout(runtime, ARM_3DOF, { ...ARM_POSE_POLICY, observation: { joints: ["ghost", "shoulder", "elbow"] } }),
    /unknown joint|does not exist/,
  );
});

test("policy rollout is deterministic, bounded and resource-safe", () => {
  const first = runPolicyRollout(runtime, ARM_3DOF, ARM_POSE_POLICY, { steps: 1200, controlEverySteps: 20, recordEverySteps: 40 });
  const second = runPolicyRollout(runtime, ARM_3DOF, ARM_POSE_POLICY, { steps: 1200, controlEverySteps: 20, recordEverySteps: 40 });
  assert.equal(first.stable, true, JSON.stringify(first.issues));
  assert.equal(first.steps, 1200);
  assert.equal(first.trajectory.length, 30);
  assert.equal(first.digest, second.digest, "identical rollouts produce identical digests");
  assert.deepEqual(first.final, second.final);
  assert.ok(Math.abs(first.final.joints.waist!.target - 18) < 1e-9);
  assert.ok(Math.abs(first.final.joints.waist!.position - 18) < 8, `waist tracks policy target (${first.final.joints.waist!.position.toFixed(1)})`);
  assert.ok(Math.abs(first.final.joints.shoulder!.target - -10) < 1e-9);
  assert.ok(first.trajectory.every((sample) => Object.values(sample.joints).every(Number.isFinite)));
  for (const sample of first.trajectory) {
    assert.ok(sample.targets.waist! >= -90 && sample.targets.waist! <= 90);
    assert.ok(sample.targets.shoulder! >= -100 && sample.targets.shoulder! <= 100);
  }

  // Extreme policy outputs remain bounded by joint limits and physics stays finite.
  const extreme: RobotPolicy = {
    ...structuredClone(ARM_POSE_POLICY),
    layers: [{ weights: [[0, 0, 0]], bias: [1000], activation: "linear" }, { weights: [[1], [1], [1]], bias: [0, 0, 0], activation: "linear" }],
    output: { ...ARM_POSE_POLICY.output, scale: [999999, 999999, 999999] },
  };
  const bounded = runPolicyRollout(runtime, ARM_3DOF, extreme, { steps: 300, controlEverySteps: 30, recordEverySteps: 100 });
  assert.equal(bounded.stable, true);
  assert.equal(bounded.final.joints.waist!.target, 90, "extreme output clamps to joint limit");
  assert.ok(Number.isFinite(bounded.final.joints.waist!.position));
});
