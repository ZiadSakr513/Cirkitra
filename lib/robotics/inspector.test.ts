import assert from "node:assert/strict";
import test from "node:test";

import { compileRobotToMjcf } from "./compiler.ts";
import { ARM_3DOF, cloneRobotFixture } from "./fixtures.ts";
import type { InspectorChangeResult } from "./inspector.ts";
import {
  commitJointDamping,
  commitJointHome,
  commitJointLimits,
  commitLinkFriction,
  commitLinkMass,
  commitLinkMaterial,
  commitServoMaxSpeed,
  commitServoMaxTorque,
  commitServoModel,
  commonLinkMaterial,
  derivedLinkFriction,
  derivedLinkMassKg,
  effectiveJointDamping,
  effectiveJointServoSpec,
  effectiveLinkFriction,
  effectiveLinkMassKg,
} from "./inspector.ts";
import { safeParseRoboticsProject } from "./schema.ts";

function expectOk(result: InspectorChangeResult): Extract<InspectorChangeResult, { ok: true }> {
  if (!result.ok) throw new Error(result.error);
  return result;
}

test("inspector reads derived and effective link values", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  // Basic derived values are finite/positive and material helpers summarize the link.
  for (const link of robot.links) {
    assert.ok(derivedLinkMassKg(link) > 0);
    assert.ok(effectiveLinkMassKg(link) > 0);
    assert.ok(Number.isFinite(derivedLinkFriction(link)));
    assert.ok(Number.isFinite(effectiveLinkFriction(link)));
  }
  const base = robot.links[0]!;
  assert.equal(commonLinkMaterial(base), undefined, "base has multiple materials");
  const tuned = expectOk(commitLinkMass(robot, "base", 2.5));
  assert.equal(tuned.changed, true);
  assert.equal(effectiveLinkMassKg(tuned.robot.links[0]!), 2.5);
  const cleared = expectOk(commitLinkMass(tuned.robot, "base", null));
  assert.equal(cleared.changed, true);
  assert.equal(cleared.robot.links[0]!.massKg, undefined);
  assert.equal(effectiveLinkMassKg(cleared.robot.links[0]!), derivedLinkMassKg(base));
});

test("link material edits apply to every part, validate, and stay immutable", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  const snapshot = structuredClone(robot);
  const result = expectOk(commitLinkMaterial(robot, "forearm", "plastic"));
  assert.equal(result.changed, true);
  assert.equal(commonLinkMaterial(result.robot.links.find((link) => link.id === "forearm")!), "plastic");
  assert.deepEqual(robot, snapshot, "source model is never mutated");
  assert.equal(safeParseRoboticsProject(result.robot).success, true);
  // Setting the same material twice is a no-op.
  const again = expectOk(commitLinkMaterial(result.robot, "forearm", "plastic"));
  assert.equal(again.changed, false);
  const invalid = commitLinkMaterial(robot, "forearm", "unobtainium");
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.error, /Material must be one of/);
  const missing = commitLinkMaterial(robot, "no_such_link", "steel");
  assert.equal(missing.ok, false);
});

test("link mass and friction overrides round-trip, clear at derived values, and recompile", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  const base = robot.links[0]!;
  const derivedMass = derivedLinkMassKg(base);
  const derivedFriction = derivedLinkFriction(base);

  const massEdit = expectOk(commitLinkMass(robot, "base", derivedMass * 1.4));
  assert.equal(massEdit.changed, true);
  const tuned = massEdit.robot.links[0]!;
  assert.ok(Math.abs(effectiveLinkMassKg(tuned) - derivedMass * 1.4) < 1e-9);
  const compiled = compileRobotToMjcf(massEdit.robot);
  assert.ok(Math.abs(compiled.metadata.bodies.find((body) => body.linkId === "base")!.massKg - derivedMass * 1.4) < 1e-9);
  // Setting the value back to derived clears the override cleanly.
  const resetMass = expectOk(commitLinkMass(massEdit.robot, "base", derivedMass));
  assert.equal(resetMass.robot.links[0]!.massKg, undefined);

  const frictionEdit = expectOk(commitLinkFriction(robot, "base", 1.25));
  assert.equal(effectiveLinkFriction(frictionEdit.robot.links[0]!), 1.25);
  assert.equal(compileRobotToMjcf(frictionEdit.robot).metadata.bodies[0]!.friction, 1.25);
  const resetFriction = expectOk(commitLinkFriction(frictionEdit.robot, "base", derivedFriction));
  assert.equal(resetFriction.robot.links[0]!.friction, undefined);
  const clearedFriction = expectOk(commitLinkFriction(frictionEdit.robot, "base", null));
  assert.equal(clearedFriction.robot.links[0]!.friction, undefined);

  for (const [value, pattern] of [[0, /Mass must be/], [-1, /Mass must be/], [1000, /Mass must be/]] as const) {
    const failed = commitLinkMass(robot, "base", value);
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.match(failed.error, pattern);
  }
  for (const value of [-0.1, 6]) {
    const failed = commitLinkFriction(robot, "base", value);
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.match(failed.error, /Friction must be/);
  }
});

test("joint limit and home edits validate ranges, spans, and home containment", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  const elbow = robot.joints.find((joint) => joint.id === "elbow")! as Extract<(typeof robot.joints)[number], { type: "revolute" }>;
  assert.equal(elbow.homeDeg, 90);

  const limits = expectOk(commitJointLimits(robot, "elbow", 0, 135));
  const next = limits.robot.joints.find((joint) => joint.id === "elbow") as Extract<(typeof robot.joints)[number], { type: "revolute" }>;
  assert.deepEqual(next.limits, { minDeg: 0, maxDeg: 135 });
  assert.equal(compileRobotToMjcf(limits.robot).metadata.joints.find((joint) => joint.jointId === "elbow")!.limitsDeg.maxDeg, 135);

  const invalidOrder = commitJointLimits(robot, "elbow", 50, 50);
  assert.equal(invalidOrder.ok, false);
  if (!invalidOrder.ok) assert.match(invalidOrder.error, /less than maximum/);
  const span = commitJointLimits(robot, "elbow", -360, 360);
  assert.equal(span.ok, false);
  if (!span.ok) assert.match(span.error, /span cannot exceed 360/);
  const homeOutside = commitJointLimits(robot, "elbow", 0, 60);
  assert.equal(homeOutside.ok, false);
  if (!homeOutside.ok) assert.match(homeOutside.error, /Home angle 90° must stay within/);

  const movedHome = expectOk(commitJointHome(robot, "elbow", 45));
  assert.equal((movedHome.robot.joints.find((joint) => joint.id === "elbow") as Extract<(typeof robot.joints)[number], { type: "revolute" }>).homeDeg, 45);
  const homeInvalid = commitJointHome(robot, "elbow", 200);
  assert.equal(homeInvalid.ok, false);
  if (!homeInvalid.ok) assert.match(homeInvalid.error, /Home angle must lie within/);
});

test("joint damping edits set/clear overrides and recompile", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  const shoulder = robot.joints.find((joint) => joint.id === "shoulder")!;
  assert.equal(effectiveJointDamping(shoulder), shoulder.damping);
  const damped = expectOk(commitJointDamping(robot, "shoulder", 1.1));
  const next = damped.robot.joints.find((joint) => joint.id === "shoulder")!;
  assert.equal(next.damping, 1.1);
  assert.equal(compileRobotToMjcf(damped.robot).metadata.joints.find((joint) => joint.jointId === "shoulder")!.damping, 1.1);
  const cleared = expectOk(commitJointDamping(damped.robot, "shoulder", null));
  assert.equal(cleared.robot.joints.find((joint) => joint.id === "shoulder")!.damping, undefined);
  assert.equal(effectiveJointDamping(cleared.robot.joints.find((joint) => joint.id === "shoulder")!), 0.02);
  const invalid = commitJointDamping(robot, "shoulder", -1);
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.error, /Damping must be/);
});

test("servo model switch resets torque/speed overrides; torque and speed overrides round-trip", () => {
  const robot = cloneRobotFixture(ARM_3DOF);
  const waist = robot.joints.find((joint) => joint.id === "waist")!;
  assert.equal(effectiveJointServoSpec(waist)?.maxTorqueNm, 0.18);

  const torqueEdit = expectOk(commitServoMaxTorque(robot, "waist", 0.42));
  assert.equal(effectiveJointServoSpec(torqueEdit.robot.joints.find((joint) => joint.id === "waist")!)!.maxTorqueNm, 0.42);
  assert.equal(effectiveJointServoSpec(torqueEdit.robot.joints.find((joint) => joint.id === "waist")!)!.torqueOverridden, true);
  const speedEdit = expectOk(commitServoMaxSpeed(torqueEdit.robot, "waist", 720));
  assert.equal(effectiveJointServoSpec(speedEdit.robot.joints.find((joint) => joint.id === "waist")!)!.noLoadSpeedDegPerSec, 720);
  assert.equal(compileRobotToMjcf(speedEdit.robot).metadata.joints.find((joint) => joint.jointId === "waist")!.actuator!.servo.maxTorqueNm, 0.42);

  const switched = expectOk(commitServoModel(speedEdit.robot, "waist", "mg996r"));
  const switchedActuator = switched.robot.joints.find((joint) => joint.id === "waist")!.actuator!;
  assert.equal(switchedActuator.servoModel, "mg996r");
  assert.equal(switchedActuator.maxTorqueNm, undefined, "model switch clears torque override");
  assert.equal(switchedActuator.maxSpeedDegPerSec, undefined, "model switch clears speed override");
  const switchedSpec = effectiveJointServoSpec(switched.robot.joints.find((joint) => joint.id === "waist")!)!;
  assert.equal(switchedSpec.maxTorqueNm, 0.92);
  assert.equal(switchedSpec.noLoadSpeedDegPerSec, 360);

  const resetTorque = expectOk(commitServoMaxTorque(torqueEdit.robot, "waist", 0.18));
  assert.equal(resetTorque.robot.joints.find((joint) => joint.id === "waist")!.actuator!.maxTorqueNm, undefined);
  const resetSpeed = expectOk(commitServoMaxSpeed(speedEdit.robot, "waist", 500));
  assert.equal(resetSpeed.robot.joints.find((joint) => joint.id === "waist")!.actuator!.maxSpeedDegPerSec, undefined);

  const invalidModel = commitServoModel(robot, "waist", "servo9000");
  assert.equal(invalidModel.ok, false);
  if (!invalidModel.ok) assert.match(invalidModel.error, /Servo model must be/);
  const invalidTorque = commitServoMaxTorque(robot, "waist", 500);
  assert.equal(invalidTorque.ok, false);
  const invalidSpeed = commitServoMaxSpeed(robot, "waist", 0);
  assert.equal(invalidSpeed.ok, false);
  const invalidDamping = commitServoMaxSpeed(robot, "waist", 5000);
  assert.equal(invalidDamping.ok, false);

  const passive = cloneRobotFixture(ARM_3DOF);
  delete passive.joints[0]!.actuator;
  assert.equal(commitServoModel(passive, "waist", "sg90").ok, false);
  assert.equal(commitServoMaxTorque(passive, "waist", 0.5).ok, false);
  assert.equal(commitServoMaxSpeed(passive, "waist", 500).ok, false);
});
