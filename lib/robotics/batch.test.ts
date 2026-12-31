import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import loadMujoco from "@mujoco/mujoco";

import { BATCH_LIMITS, runRobotBatch, validateBatchSpec, type RobotBatchSpec } from "./batch.ts";
import { ARM_POSE_POLICY } from "./policy-samples.ts";
import type { MujocoRuntime } from "./simulation.ts";

const mujoco = await loadMujoco();
const runtime = mujoco as unknown as MujocoRuntime;

test("batch spec validation bounds jobs, steps, fixtures and policy placement", () => {
  assert.ok(validateBatchSpec({ schemaVersion: 1, jobs: [] }).some((issue) => /1\.\.16 entries/.test(issue.message)));
  const tooMany = Array.from({ length: BATCH_LIMITS.maxJobs + 1 }, (_, index) => ({ id: `job_${index}`, fixture: "ARM_3DOF", steps: 1 }));
  assert.ok(validateBatchSpec({ schemaVersion: 1, jobs: tooMany }).some((issue) => /1\.\.16 entries/.test(issue.message)));
  const issues = validateBatchSpec({
    schemaVersion: 1,
    jobs: [
      { id: "Bad-Id", fixture: "NOPE", steps: BATCH_LIMITS.maxSteps + 1 },
      { id: "same", fixture: "ARM_3DOF", robot: {}, steps: 10 },
      { id: "same", fixture: "TWO_ARM_WORKCELL_SCENE", steps: 10, policy: ARM_POSE_POLICY },
    ],
  });
  assert.ok(issues.some((issue) => issue.path === "$.jobs[0].id"));
  assert.ok(issues.some((issue) => issue.path === "$.jobs[0].fixture"));
  assert.ok(issues.some((issue) => issue.path === "$.jobs[0].steps"));
  assert.ok(issues.some((issue) => /exactly one of fixture, robot, or scene/.test(issue.message)));
  assert.ok(issues.some((issue) => /Duplicate job id/.test(issue.message)));
  assert.ok(issues.some((issue) => /Policy jobs require a robot or robot fixture/.test(issue.message)));
});

test("batch runner produces identical deterministic outputs and isolates job errors", () => {
  const spec: RobotBatchSpec = {
    schemaVersion: 1,
    name: "unit-batch",
    jobs: [
      { id: "arm_a", fixture: "ARM_3DOF", steps: 300, drives: { waist: { targetDeg: 15, enabled: true }, shoulder: { targetDeg: 20, enabled: true } } },
      { id: "scene_a", fixture: "TWO_ARM_WORKCELL_SCENE", steps: 250, drives: { "robot_left:shoulder": { targetDeg: 40, enabled: true }, "robot_right:shoulder": { targetDeg: 40, enabled: true } } },
      { id: "policy_a", fixture: "ARM_3DOF", steps: 400, policy: ARM_POSE_POLICY, policyRollout: { controlEverySteps: 20, recordEverySteps: 100 } },
      { id: "broken_robot", robot: { schemaVersion: 1, name: "Broken", links: [], joints: [] }, steps: 10 },
    ],
  };
  assert.deepEqual(validateBatchSpec(spec), []);
  const first = runRobotBatch(runtime, spec);
  const second = runRobotBatch(runtime, spec);
  assert.equal(JSON.stringify(first), JSON.stringify(second), "batch output is byte-for-byte deterministic");
  assert.equal(first.jobs, 4);
  assert.equal(first.passed, 3);
  assert.equal(first.failed, 1);
  assert.equal(first.results.find((result) => result.id === "broken_robot")?.ok, false);
  assert.match(first.results.find((result) => result.id === "broken_robot")?.error ?? "", /Invalid robot/);
  const policyResult = first.results.find((result) => result.id === "policy_a")!;
  assert.equal(policyResult.mode, "policy");
  assert.equal(policyResult.ok, true);
  assert.equal(policyResult.stable, true);
  assert.ok((policyResult.trajectory?.length ?? 0) >= 3);
  assert.match(policyResult.digest ?? "", /^fnv1a-[0-9a-f]{8}$/);
  assert.match(first.results.find((result) => result.id === "arm_a")?.digest ?? "", /^fnv1a-[0-9a-f]{8}$/);
});

test("sample batch spec and CLI run headlessly with bounded output", () => {
  const specPath = join(process.cwd(), "examples", "robot-batch.json");
  const raw = JSON.parse(readFileSync(specPath, "utf8")) as RobotBatchSpec;
  assert.deepEqual(validateBatchSpec(raw), []);
  const direct = runRobotBatch(runtime, raw);
  assert.equal(direct.failed, 0, JSON.stringify(direct.results.filter((result) => !result.ok)));
  assert.equal(direct.passed, 5);

  const dir = mkdtempSync(join(tmpdir(), "cirkitra-batch-"));
  try {
    const outPath = join(dir, "results.json");
    const run = spawnSync(process.execPath, ["--experimental-transform-types", "scripts/robot-batch.ts", "--spec", specPath, "--out", outPath], { cwd: process.cwd(), encoding: "utf8", timeout: 120_000 });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    const fromCli = JSON.parse(readFileSync(outPath, "utf8")) as ReturnType<typeof runRobotBatch>;
    assert.equal(fromCli.passed, 5);
    assert.equal(JSON.stringify(fromCli), JSON.stringify(direct), "CLI output matches in-process batch output");
    const missing = spawnSync(process.execPath, ["--experimental-transform-types", "scripts/robot-batch.ts", "--spec", join(dir, "missing.json")], { cwd: process.cwd(), encoding: "utf8", timeout: 30_000 });
    assert.notEqual(missing.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
