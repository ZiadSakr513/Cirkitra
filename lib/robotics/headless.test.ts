import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createRoboticsArmDemoProject } from "./demo-project.ts";
import { ARM_3DOF, cloneRobotFixture } from "./fixtures.ts";
import {
  HEADLESS_DEFAULT_STEPS,
  HeadlessInputError,
  normalizeHeadlessSequence,
  runHeadlessSimulation,
} from "./headless.ts";

test("normalizes simple and segmented target sequences with strict validation", () => {
  const defaulted = normalizeHeadlessSequence(ARM_3DOF, undefined);
  assert.equal(defaulted.segments.length, 1);
  assert.equal(defaulted.segments[0]!.steps, HEADLESS_DEFAULT_STEPS);
  assert.deepEqual(defaulted.sampleSteps, [0, HEADLESS_DEFAULT_STEPS]);

  const simple = normalizeHeadlessSequence(ARM_3DOF, {
    steps: 200,
    targets: { waist: 30, elbow: 45 },
    enabled: { shoulder: false },
    sampleSteps: [200, 0, 100, 100],
    includeBodies: true,
  });
  assert.deepEqual(simple.sampleSteps, [0, 100, 200]);
  assert.equal(simple.includeBodies, true);
  assert.deepEqual(simple.segments[0], { steps: 200, targets: { waist: 30, elbow: 45 }, enabled: { shoulder: false } });

  const segmented = normalizeHeadlessSequence(ARM_3DOF, {
    initialTargets: { waist: 5 },
    servoPower: false,
    segments: [
      { steps: 10, targets: { waist: 20 } },
      { steps: 20, targets: { waist: -20 }, enabled: { shoulder: true }, servoPower: true },
    ],
  });
  assert.equal(segmented.servoPower, false);
  assert.deepEqual(segmented.initialTargets, { waist: 5 });
  assert.deepEqual(segmented.sampleSteps, [0, 10, 30]);

  const arrayForm = normalizeHeadlessSequence(ARM_3DOF, [{ steps: 5 }, { steps: 7 }]);
  assert.equal(arrayForm.segments.length, 2);
  assert.deepEqual(arrayForm.sampleSteps, [0, 5, 12]);

  for (const [input, pattern] of [
    [{ steps: -1 }, /at least 0/],
    [{ steps: 1.5 }, /integer/],
    [{ steps: 10, targets: { nope: 10 } }, /unknown joint "nope"/],
    [{ steps: 10, targets: { waist: "x" } }, /finite number/],
    [{ steps: 10, enabled: { waist: 1 } }, /boolean/],
    [{ steps: 10, sampleSteps: [20] }, /between 0 and 10/],
    [{ segments: [], }, /non-empty/],
    [{ segments: [{ steps: 10 }], steps: 5 }, /cannot combine/],
    [{ segments: [{ steps: 0 }] }, /greater than 0/],
    [{ steps: 10, bogus: true }, /unsupported field/],
    [{ steps: 10, targets: { elbow: 1 } }, /has no actuator/],
  ] as const) {
    assert.throws(() => normalizeHeadlessSequence({ ...cloneRobotFixture(ARM_3DOF), joints: cloneRobotFixture(ARM_3DOF).joints.map((joint) => joint.id === "elbow" ? { ...joint, actuator: undefined } : joint) }, input), (error: unknown) => {
      assert.ok(error instanceof HeadlessInputError);
      assert.match(error.message, pattern);
      return true;
    }, JSON.stringify(input));
  }
  assert.throws(() => normalizeHeadlessSequence(ARM_3DOF, "bad"), /must be a JSON object/);
});

test("headless simulation steps targets deterministically and reports joint/body state", async () => {
  const sequence = {
    segments: [
      { steps: 600, targets: { waist: 30, shoulder: -15, elbow: 60 } },
      { steps: 400, targets: { waist: -20, shoulder: -15, elbow: 0 }, enabled: { shoulder: false } },
    ],
    sampleSteps: [0, 600, 1000],
    includeBodies: true,
  };
  const first = await runHeadlessSimulation({ robot: ARM_3DOF, sequence });
  const second = await runHeadlessSimulation({ robot: cloneRobotFixture(ARM_3DOF), sequence });
  assert.deepEqual(first, second, "identical inputs yield identical JSON data");
  assert.equal(first.schemaVersion, 1);
  assert.equal(first.totalSteps, 1000);
  assert.equal(first.timestepSeconds, 0.001);
  assert.equal(first.robot.linkCount, 4);
  assert.equal(first.robot.jointCount, 3);
  assert.equal(first.robot.name, ARM_3DOF.name);
  assert.deepEqual(first.samples.map((sample) => sample.step), [0, 600, 1000]);
  assert.equal(first.samples[0]!.timeSec, 0);
  assert.equal(first.samples[1]!.timeSec, 0.6);
  assert.equal(first.samples[2]!.timeSec, 1);
  assert.equal(first.samples[0]!.joints.waist!.angleDeg, 0);
  const mid = first.samples[1]!;
  assert.ok(Math.abs(mid.joints.waist!.angleDeg - 30) < 2, JSON.stringify(mid.joints.waist));
  assert.ok(Math.abs(mid.joints.shoulder!.angleDeg - (-15)) < 2, JSON.stringify(mid.joints.shoulder));
  assert.ok(Math.abs(mid.joints.elbow!.angleDeg - 60) < 2, JSON.stringify(mid.joints.elbow));
  assert.equal(mid.joints.shoulder!.enabled, true);
  const final = first.final;
  assert.equal(final.step, 1000);
  // The wider reference-style links add rotational inertia on the light SG90 waist.
  assert.ok(Math.abs(final.joints.waist!.angleDeg - (-20)) < 4, JSON.stringify(final.joints.waist));
  assert.equal(final.joints.shoulder!.enabled, false);
  assert.equal(final.joints.elbow!.enabled, true);
  assert.ok(final.bodies);
  assert.equal(Object.keys(final.bodies).length, 4);
  assert.ok(final.bodies.base);
  assert.equal(first.summary.finite, true);
  // The disabled shoulder sags under gravity instead of holding -15 degrees.
  assert.ok(Math.abs(final.joints.shoulder!.angleDeg - (-15)) > 5);
  // Every numeric value is rounded to 6 decimals and no -0 values leak.
  assert.ok(JSON.stringify(first).indexOf("-0,") === -1);
  assert.ok(JSON.stringify(first).indexOf("NaN") === -1);
  assert.ok(JSON.stringify(first).indexOf("Infinity") === -1);

  const passive = cloneRobotFixture(ARM_3DOF);
  passive.joints[2]!.actuator = undefined;
  const passiveResult = await runHeadlessSimulation({
    robot: passive,
    sequence: { steps: 200, targets: { waist: 10, shoulder: 10 }, sampleSteps: [0, 200] },
  });
  assert.equal(passiveResult.final.joints.elbow!.enabled, false);
  assert.equal(passiveResult.final.joints.waist!.enabled, true);
  assert.equal(passiveResult.summary.finite, true);
});

test("headless simulation supports servo power cut and disabled initial drives", async () => {
  const result = await runHeadlessSimulation({
    robot: ARM_3DOF,
    sequence: {
      servoPower: true,
      initialEnabled: { waist: false },
      segments: [
        { steps: 200, targets: { waist: 30, elbow: 90 } },
        { steps: 200, servoPower: false, targets: { waist: 30, elbow: 90 } },
      ],
      sampleSteps: [0, 200, 400],
    } as Record<string, unknown>,
  });
  assert.equal(result.samples[0]!.joints.waist!.enabled, false);
  assert.equal(result.samples[1]!.joints.waist!.enabled, true, "explicitly driving a target re-enables it");
  assert.equal(result.samples[2]!.servoPower, false);
  assert.equal(result.samples[2]!.joints.elbow!.enabled, false);
  assert.equal(result.summary.finite, true);

  assert.equal(normalizeHeadlessSequence(cloneRobotFixture(ARM_3DOF), { steps: 10, targets: { waist: 20 } }).segments[0]!.steps, 10);
  const badRobot = structuredClone(ARM_3DOF);
  badRobot.schemaVersion = 2 as never;
  await assert.rejects(() => runHeadlessSimulation({ robot: badRobot, sequence: { steps: 1 } }), /Invalid robotics project/);
});

test("headless CLI writes deterministic JSON for projects, robot files, and sequences", () => {
  const dir = mkdtempSync(join(tmpdir(), "cirkitra-headless-"));
  try {
    const project = createRoboticsArmDemoProject();
    const projectPath = join(dir, "project.json");
    const robotPath = join(dir, "robot.json");
    const sequencePath = join(dir, "sequence.json");
    const outA = join(dir, "out-a.json");
    const outB = join(dir, "out-b.json");
    writeFileSync(projectPath, JSON.stringify(project));
    writeFileSync(robotPath, JSON.stringify(project.robotics));
    writeFileSync(sequencePath, JSON.stringify({
      segments: [{ steps: 300, targets: { waist: 25, elbow: 70 } }],
      sampleSteps: [0, 300],
      includeBodies: true,
    }));
    const script = join(process.cwd(), "scripts", "robot-simulate.ts");
    const run = (args: string[]) => spawnSync(process.execPath, ["--experimental-transform-types", script, ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
    });

    const first = run([projectPath, "--sequence", sequencePath, "--out", outA]);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, "");
    const second = run([robotPath, "--sequence", sequencePath, "--out", outB]);
    assert.equal(second.status, 0, second.stderr);
    const bytesA = readFileSync(outA);
    const bytesB = readFileSync(outB);
    assert.deepEqual(bytesA, bytesB, "CLI output is byte-identical across runs and input forms");
    const parsed = JSON.parse(bytesA.toString("utf8"));
    assert.equal(parsed.totalSteps, 300);
    assert.equal(parsed.samples.length, 2);
    assert.ok(parsed.final.bodies.base);
    assert.ok(Math.abs(parsed.final.joints.waist.angleDeg - 25) < 3);

    const inline = run([projectPath, "--steps", "120", "--targets", "{\"elbow\": 40}", "--samples", "0,60,120"]);
    assert.equal(inline.status, 0, inline.stderr);
    const inlineJson = JSON.parse(inline.stdout);
    assert.equal(inlineJson.totalSteps, 120);
    assert.deepEqual(inlineJson.sampleSteps, [0, 60, 120]);
    assert.equal(inlineJson.final.step, 120);
    assert.ok(Math.abs(inlineJson.final.joints.elbow.targetDeg - 40) < 1e-6);

    const help = run(["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /robot-simulate\.ts/);

    const badJoint = run([projectPath, "--steps", "10", "--targets", "{\"nope\": 1}"]);
    assert.notEqual(badJoint.status, 0);
    assert.match(badJoint.stderr, /unknown joint "nope"/i);
    const badFile = run([join(dir, "missing.json")]);
    assert.notEqual(badFile.status, 0);
    assert.match(badFile.stderr, /Error:/);
    const badCombo = run([projectPath, "--sequence", sequencePath, "--steps", "5"]);
    assert.notEqual(badCombo.status, 0);
    assert.match(badCombo.stderr, /cannot be combined/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
